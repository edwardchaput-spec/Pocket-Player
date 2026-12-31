//! JNI entry points for `com.pocketplayer.playback.CarCore`. Each call blocks,
//! so Kotlin makes them from background threads. Failures return null and never
//! carry details that could hold server addresses or credentials.

use std::path::PathBuf;

use jni::{
    Env, EnvUnowned,
    errors::{Error, LogErrorAndDefault},
    objects::{JObject, JString},
};
use zeroize::Zeroizing;

use crate::{android_tls, car, session_core::SessionCore};

/// Starts or joins the session core. Returns the remembered account whose
/// password Kotlin should pass to `signIn`.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_pocketplayer_playback_CarCore_rememberedAccount<'local>(
    mut env: EnvUnowned<'local>,
    _this: JObject<'local>,
    context: JObject<'local>,
    data_dir: JString<'local>,
) -> JString<'local> {
    env.with_env(|env| -> Result<_, Error> {
        android_tls::initialize_with(env, context)?;
        let data_dir = PathBuf::from(data_dir.try_to_string(env)?);
        let account = car::remembered_profile(&data_dir).map(|profile| profile.profile_id);
        string_or_null(env, account)
    })
    .resolve::<LogErrorAndDefault>()
}

/// Returns the loopback proxy's base URL once signed in.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_pocketplayer_playback_CarCore_signIn<'local>(
    mut env: EnvUnowned<'local>,
    _this: JObject<'local>,
    data_dir: JString<'local>,
    password: JString<'local>,
) -> JString<'local> {
    env.with_env(|env| -> Result<_, Error> {
        let data_dir = PathBuf::from(data_dir.try_to_string(env)?);
        let password = Zeroizing::new(password.try_to_string(env)?);
        let base_url = car::remembered_profile(&data_dir).and_then(|profile| {
            let core = SessionCore::shared(&data_dir).ok()?;
            tauri::async_runtime::block_on(car::sign_in(&core, profile, password)).ok()?;
            Some(core.proxy_base_url.clone())
        });
        string_or_null(env, base_url)
    })
    .resolve::<LogErrorAndDefault>()
}

/// Runs a [`car::CarRequest`] and returns its JSON result.
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_pocketplayer_playback_CarCore_call<'local>(
    mut env: EnvUnowned<'local>,
    _this: JObject<'local>,
    data_dir: JString<'local>,
    request: JString<'local>,
) -> JString<'local> {
    env.with_env(|env| -> Result<_, Error> {
        let data_dir = PathBuf::from(data_dir.try_to_string(env)?);
        let request = request.try_to_string(env)?;
        let result = serde_json::from_str(&request).ok().and_then(|request| {
            let core = SessionCore::shared(&data_dir).ok()?;
            tauri::async_runtime::block_on(car::handle(&core, request)).ok()
        });
        string_or_null(env, result.map(|value| value.to_string()))
    })
    .resolve::<LogErrorAndDefault>()
}

fn string_or_null<'local>(
    env: &mut Env<'local>,
    value: Option<String>,
) -> Result<JString<'local>, Error> {
    value.map_or_else(|| Ok(JString::default()), |value| env.new_string(value))
}
