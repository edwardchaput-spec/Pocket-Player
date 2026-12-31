//! Android Auto without the app's interface (ADR-013).
//!
//! When the car starts the process, the Kotlin media service signs in with the
//! remembered login and does the webview's share of the work through these
//! calls. They run in process, so the loopback proxy stays read-only.

use std::path::Path;

use serde::Deserialize;
use zeroize::Zeroizing;

use crate::{
    error::{AppError, AppResult},
    local_data::PlaybackEventInput,
    mix::{MixInput, generate_mix},
    navidrome::NavidromeClient,
    profile::{SafeProfile, normalize_server_url},
    session_core::SessionCore,
};

const MIX_LENGTH: usize = 50;

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum CarRequest {
    Favourite {
        song_id: String,
        favourite: bool,
    },
    Mix {
        song_id: String,
    },
    Report {
        playback_session_id: String,
        song_id: String,
        event_type: String,
        position: f64,
        listened_ms: u64,
    },
}

/// The profile to restore, when its owner chose to stay signed in.
pub fn remembered_profile(data_dir: &Path) -> Option<SafeProfile> {
    let settings = std::fs::read(data_dir.join(crate::persistence::STORE_FILE)).ok()?;
    let settings: serde_json::Value = serde_json::from_slice(&settings).ok()?;
    let profile = settings.get(crate::persistence::PROFILE_KEY)?.clone();
    serde_json::from_value::<SafeProfile>(profile)
        .ok()
        .filter(|profile| profile.remember_credential)
}

/// Uses the remembered login. Every Navidrome request authenticates itself, so
/// there is no need to wait for a server round trip first.
pub async fn sign_in(
    core: &SessionCore,
    profile: SafeProfile,
    password: Zeroizing<String>,
) -> AppResult<()> {
    let url = normalize_server_url(&profile.server_url, true)?.url;
    let client = NavidromeClient::new(url, profile.username.clone(), password)?;
    core.set_session_if_absent(client, profile).await;
    Ok(())
}

pub async fn handle(core: &SessionCore, request: CarRequest) -> AppResult<serde_json::Value> {
    let client = core
        .active_client
        .read()
        .await
        .clone()
        .ok_or_else(AppError::no_session)?;
    let profile_id = core
        .library
        .active_profile
        .read()
        .await
        .as_ref()
        .map(|profile| profile.profile_id.clone())
        .ok_or_else(AppError::no_session)?;
    match request {
        CarRequest::Favourite { song_id, favourite } => {
            client.set_starred(&song_id, "song", favourite).await?;
            Ok(serde_json::Value::Null)
        }
        CarRequest::Mix { song_id } => {
            let (songs, history) = tokio::try_join!(
                core.library.library_index.all_songs(&client, &profile_id),
                core.library.database.track_history(&profile_id),
            )?;
            let input = MixInput {
                seed_track_id: Some(song_id),
                ..MixInput::for_recipe("songRadio", MIX_LENGTH)
            };
            let mix = generate_mix(songs, &history, input)?;
            let songs: Vec<_> = mix.items.into_iter().map(|item| item.track).collect();
            Ok(serde_json::json!(songs))
        }
        CarRequest::Report {
            playback_session_id,
            song_id,
            event_type,
            position,
            listened_ms,
        } => {
            let submission = match event_type.as_str() {
                "now_playing" => Some(false),
                "completed" => Some(true),
                _ => None,
            };
            if let Some(submission) = submission {
                core.scrobbles
                    .report(&client, &playback_session_id, &song_id, submission)
                    .await?;
            }
            core.library
                .database
                .record_event(PlaybackEventInput {
                    event_id: uuid::Uuid::new_v4().to_string(),
                    profile_id,
                    playback_session_id,
                    track_id: song_id,
                    event_type,
                    position,
                    listened_ms,
                    source_context: Some("car".to_owned()),
                })
                .await?;
            Ok(serde_json::Value::Null)
        }
    }
}

#[cfg(test)]
mod tests {
    use httpmock::prelude::*;

    use super::*;

    fn temporary_dir() -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("pocket-player-car-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn write_profile(dir: &Path, server_url: &str, remember: bool) {
        let settings = serde_json::json!({ "currentProfile": {
            "profileId": "profile", "serverUrl": server_url, "username": "tester",
            "rememberCredential": remember, "lastSuccessfulConnection": "2026-01-01T00:00:00Z",
            "server": { "serverType": "navidrome", "serverVersion": "0.54.0",
                "protocolVersion": "1.16.1", "openSubsonic": true, "openSubsonicCapabilities": [] }
        }});
        std::fs::write(dir.join("settings.json"), settings.to_string()).unwrap();
    }

    #[test]
    fn restores_only_a_login_the_user_chose_to_remember() {
        let dir = temporary_dir();
        assert!(remembered_profile(&dir).is_none());
        write_profile(&dir, "https://music.example.com/", false);
        assert!(remembered_profile(&dir).is_none());
        write_profile(&dir, "https://music.example.com/", true);
        assert_eq!(remembered_profile(&dir).unwrap().username, "tester");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn signs_in_once_and_saves_a_favourite() {
        let server = MockServer::start_async().await;
        let star = server
            .mock_async(|when, then| {
                when.path("/rest/star.view");
                then.status(200).json_body(serde_json::json!({
                    "subsonic-response": { "status": "ok", "version": "1.16.1" }
                }));
            })
            .await;
        let dir = temporary_dir();
        write_profile(&dir, &server.base_url(), true);
        let core = SessionCore::start(&dir).await.unwrap();
        let favourite = || {
            serde_json::from_str(r#"{"action":"favourite","songId":"song-1","favourite":true}"#)
                .unwrap()
        };
        assert!(handle(&core, favourite()).await.is_err());

        let profile = remembered_profile(&dir).unwrap();
        sign_in(&core, profile.clone(), Zeroizing::new("secret".to_owned()))
            .await
            .unwrap();
        handle(&core, favourite()).await.unwrap();
        star.assert_async().await;

        // A second, late restore must not replace the active account.
        let other = SafeProfile {
            username: "someone else".to_owned(),
            ..profile
        };
        sign_in(&core, other, Zeroizing::new("secret".to_owned()))
            .await
            .unwrap();
        let active = core.library.active_profile.read().await.clone();
        assert_eq!(active.unwrap().username, "tester");
        core.shutdown_proxy();
        let _ = std::fs::remove_dir_all(dir);
    }
}
