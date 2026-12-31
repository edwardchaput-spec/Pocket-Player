use std::sync::Arc;

use tokio::sync::RwLock;

use crate::{
    credentials::CredentialStore, library_index::LibraryIndex, local_data::LocalDatabase,
    media_proxy::SharedClient, navidrome::NavidromeClient, profile::SafeProfile,
    scrobble::ScrobbleRegistry, session_core::SessionCore,
};

pub struct AppState {
    pub credentials: Arc<dyn CredentialStore>,
    pub active_client: SharedClient,
    pub active_profile: Arc<RwLock<Option<SafeProfile>>>,
    pub scrobbles: Arc<ScrobbleRegistry>,
    pub library_index: Arc<LibraryIndex>,
    pub database: Arc<LocalDatabase>,
    pub proxy_base_url: String,
    core: Arc<SessionCore>,
}

impl AppState {
    pub fn new(credentials: Arc<dyn CredentialStore>, core: Arc<SessionCore>) -> Self {
        Self {
            credentials,
            active_client: core.active_client.clone(),
            active_profile: core.library.active_profile.clone(),
            scrobbles: core.scrobbles.clone(),
            library_index: core.library.library_index.clone(),
            database: core.library.database.clone(),
            proxy_base_url: core.proxy_base_url.clone(),
            core,
        }
    }

    pub async fn client(&self) -> Option<NavidromeClient> {
        self.active_client.read().await.clone()
    }

    pub async fn set_session(&self, client: NavidromeClient, profile: SafeProfile) {
        self.core.set_session(client, profile).await;
    }

    pub async fn clear_session(&self) {
        self.core.clear_session().await;
    }

    pub fn shutdown_proxy(&self) {
        self.core.shutdown_proxy();
    }
}
