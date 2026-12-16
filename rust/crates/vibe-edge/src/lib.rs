//! `vibe-edge`: Faithful line-by-line Rust port of `Generalkidd/LegacyEdge` (MIT)
//! for vibeOS, targeting both native `x86_64` and `wasm32-unknown-unknown` with zero
//! `unsafe` code.

#![forbid(unsafe_code)]

pub mod app;
pub mod devtools;
pub mod models;
pub mod services;
pub mod stomp_bridge;
pub mod theme;
pub mod ui;
pub mod util;

pub use app::{EdgeAppSnapshot, EdgeCommand, EdgeDispatchResponse, LegacyEdgeApp};
pub use devtools::{
    BuiltinJsBridge, ConsoleEntry, ConsoleLevel, DevToolsPanel, EdgeDevTools, EmulationState,
    JsEvalResult, JsRuntimeBridge, NetworkRecord, NetworkTiming,
};
pub use models::{
    BrowserItem, BrowserTab, DownloadItem, LegacyDownloadState, OmniboxSuggestion, StorageFileRef,
    Visibility,
};
pub use services::{
    BackgroundTransferStatus, BrowserDataStore, DownloadCoordinator, DownloadOperationHandle,
    DownloadProgress, DownloadSnapshotsChangedEvent, DownloadTransport, FutureAccessRegistry,
    InMemoryDownloadTransport, InMemoryFutureAccessRegistry, InMemoryStorageBackend, SettingValue,
    StorageBackend, WebErrorStatus,
};
pub use stomp_bridge::{
    EdgeLaunchDescriptor, MockStompTransport, StompCodec, StompConfig, StompCookie,
    StompCookieJar, StompDownloadTransport, StompError, StompFetchBridge, StompRequest,
    StompResponse, StompTransport, VibeDosLaunchChannel,
};
pub use theme::{
    AcrylicBrush, AppActivation, AppLifecycle, EDGE_BLUE, EDGE_PDF_CANVAS_BG,
    EDGE_PDF_TOOLBAR_BG, EDGE_SECURE_LOCK_GREEN, EdgeChromeMetrics, EdgePalette, RgbaColor,
    ThemeMode, WindowsCompatEra,
};
pub use util::{Clock, FixedClock, Guid, SystemClock};
