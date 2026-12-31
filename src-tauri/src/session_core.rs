//! The parts of a signed-in session that outlive the interface.
//!
//! On Android the car can start this process without the app's activity, so
//! whichever side starts first creates the core and the other one joins it
//! (ADR-013). There is one proxy, one Navidrome client, and one database.

use std::{
    path::Path,
    sync::{Arc, Mutex},
};

use tokio::sync::{RwLock, RwLockWriteGuard};

use crate::{
    auto_catalog::MixSource,
    library_index::LibraryIndex,
    local_data::LocalDatabase,
    media_proxy::{self, ProxyHandle, SharedClient},
    navidrome::NavidromeClient,
    profile::SafeProfile,
    scrobble::ScrobbleRegistry,
};

pub struct SessionCore {
    pub active_client: SharedClient,
    pub library: MixSource,
    pub scrobbles: Arc<ScrobbleRegistry>,
    pub proxy_base_url: String,
    proxy: Mutex<Option<ProxyHandle>>,
}

static SHARED: Mutex<Option<Arc<SessionCore>>> = Mutex::new(None);

impl SessionCore {
    /// The process-wide core, started on first use. Blocking; call it from
    /// outside the async runtime.
    pub fn shared(data_dir: &Path) -> Result<Arc<Self>, Box<dyn std::error::Error>> {
        let mut shared = SHARED
            .lock()
            .map_err(|_| std::io::Error::other("The session core is unavailable."))?;
        if let Some(core) = shared.as_ref() {
            return Ok(core.clone());
        }
        let core = Arc::new(tauri::async_runtime::block_on(Self::start(data_dir))?);
        *shared = Some(core.clone());
        Ok(core)
    }

    pub async fn start(data_dir: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let active_client: SharedClient = Arc::new(RwLock::new(None));
        let database = Arc::new(LocalDatabase::open(data_dir.join("library.sqlite3"))?);
        let library = MixSource {
            library_index: Arc::new(LibraryIndex::new(database.clone())),
            database,
            active_profile: Arc::new(RwLock::new(None)),
        };
        let proxy = media_proxy::start(active_client.clone(), Some(library.clone())).await?;
        Ok(Self {
            active_client,
            library,
            scrobbles: ScrobbleRegistry::new(),
            proxy_base_url: proxy.base_url.clone(),
            proxy: Mutex::new(Some(proxy)),
        })
    }

    pub async fn set_session(&self, client: NavidromeClient, profile: SafeProfile) {
        let active = self.active_client.write().await;
        self.activate(active, client, profile).await;
    }

    /// Signs in only when nobody has, so a slow background restore never
    /// replaces the account the user just chose. Returns whether it did.
    #[cfg(any(target_os = "android", test))]
    pub async fn set_session_if_absent(
        &self,
        client: NavidromeClient,
        profile: SafeProfile,
    ) -> bool {
        let active = self.active_client.write().await;
        if active.is_some() {
            return false;
        }
        self.activate(active, client, profile).await;
        true
    }

    async fn activate(
        &self,
        mut active: RwLockWriteGuard<'_, Option<NavidromeClient>>,
        client: NavidromeClient,
        profile: SafeProfile,
    ) {
        self.library.library_index.clear().await;
        let _ = self
            .library
            .library_index
            .activate(&profile.profile_id)
            .await;
        *active = Some(client);
        *self.library.active_profile.write().await = Some(profile);
    }

    pub async fn clear_session(&self) {
        *self.active_client.write().await = None;
        *self.library.active_profile.write().await = None;
        self.scrobbles.clear().await;
        self.library.library_index.clear().await;
    }

    pub fn shutdown_proxy(&self) {
        if let Ok(mut guard) = self.proxy.lock()
            && let Some(mut proxy) = guard.take()
        {
            proxy.shutdown();
        }
    }
}
