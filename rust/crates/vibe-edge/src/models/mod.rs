//! 1:1 Rust ports of `LegacyEdge/Models/*.cs`.

pub mod browser_item;
pub mod browser_tab;
pub mod download_item;
pub mod omnibox_suggestion;

pub use browser_item::BrowserItem;
pub use browser_tab::{BrowserTab, PdfPageImage, PreviewBitmap, StorageFileRef};
pub use download_item::{DownloadItem, LegacyDownloadState, Visibility};
pub use omnibox_suggestion::OmniboxSuggestion;
