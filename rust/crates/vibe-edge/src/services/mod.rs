//! 1:1 Rust ports of `LegacyEdge/Services/*.cs`.

pub mod browser_data_store;
pub mod download_coordinator;

pub use browser_data_store::{
    BrowserDataStore, InMemoryStorageBackend, SettingValue, StorageBackend,
};
pub use download_coordinator::{
    BackgroundTransferStatus, DownloadCoordinator, DownloadOperationHandle, DownloadProgress,
    DownloadSnapshotsChangedEvent, DownloadTransport, FutureAccessRegistry,
    InMemoryDownloadTransport, InMemoryFutureAccessRegistry, WebErrorStatus,
};
