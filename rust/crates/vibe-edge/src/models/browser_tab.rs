//! Faithful 1:1 port of `LegacyEdge/Models/BrowserTab.cs` (lines 1-53).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::util::Guid;

/// Lightweight reference to a host/virtual storage file (mirrors `Windows.Storage.StorageFile`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StorageFileRef {
    pub name: String,
    pub path: String,
    pub content_type: String,
}

/// Lightweight handle for a rendered tab preview bitmap (mirrors `BitmapImage`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreviewBitmap {
    pub width: u32,
    pub height: u32,
    /// Optional encoded PNG/data-URI or cache handle.
    pub data_uri: String,
}

/// Cached rasterized PDF page image (mirrors `Dictionary<uint, BitmapImage> PdfPageImages`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PdfPageImage {
    pub width: u32,
    pub height: u32,
    pub raster_scale_milli: u32,
    pub data_uri: String,
}

/// Metadata for an open PDF document (mirrors `Windows.Data.Pdf.PdfDocument`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PdfDocumentMeta {
    pub page_count: u32,
    pub is_password_protected: bool,
}

/// Complete per-tab state model.
///
/// Mirrors `LegacyEdge.Models.BrowserTab` (L10-L52). Every field from the upstream
/// C# class is preserved 1:1, plus `is_muted` and `is_aside` flags for vibeOS tab strip UX.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrowserTab {
    /// `public Guid Id { get; } = Guid.NewGuid();` (L12)
    pub id: Guid,
    /// Logical handle to the backing WebView / Stomp iframe (mirrors `public WebView View`, L13).
    pub view_id: Option<u64>,
    /// `public int ViewGeneration { get; set; }` (L14)
    pub view_generation: i32,
    /// `public int NavigationGeneration { get; set; }` (L15)
    pub navigation_generation: i32,
    /// `public string PendingAddress { get; set; }` (L16)
    pub pending_address: Option<String>,
    /// `public string Title { get; set; } = "New tab";` (L17)
    pub title: String,
    /// `public string Address { get; set; } = string.Empty;` (L18)
    pub address: String,
    /// `public string IconUrl { get; set; }` (L19)
    pub icon_url: Option<String>,
    /// `public string OriginalAddress { get; set; }` (L20)
    pub original_address: Option<String>,
    /// `public string PreviousAddress { get; set; }` (L21)
    pub previous_address: Option<String>,
    /// `public string PreviousTitle { get; set; }` (L22)
    pub previous_title: Option<String>,
    /// `public StorageFile LocalFile { get; set; }` (L23)
    pub local_file: Option<StorageFileRef>,
    /// `public string LocalFileToken { get; set; }` (L24)
    pub local_file_token: Option<String>,
    /// `public bool IsLoading { get; set; }` (L25)
    pub is_loading: bool,
    /// `public bool LastNavigationSucceeded { get; set; }` (L26)
    pub last_navigation_succeeded: bool,
    /// `public bool IsReadingView { get; set; }` (L27)
    pub is_reading_view: bool,
    /// `public bool IsPrivate { get; set; }` (L28)
    pub is_private: bool,
    /// `public bool IsPinned { get; set; }` (L29)
    pub is_pinned: bool,
    /// Tab audio mute state (vibeOS extension alongside LegacyEdge tab flags).
    pub is_muted: bool,
    /// Tab set-aside marker (vibeOS extension).
    pub is_aside: bool,
    /// `public BitmapImage PreviewImage { get; set; }` (L30)
    pub preview_image: Option<PreviewBitmap>,
    /// `public bool IsPdfView { get; set; }` (L31)
    pub is_pdf_view: bool,
    /// `public string PdfSourceAddress { get; set; }` (L32)
    pub pdf_source_address: Option<String>,
    /// `public string PdfReturnAddress { get; set; }` (L33)
    pub pdf_return_address: Option<String>,
    /// `public string PdfReturnTitle { get; set; }` (L34)
    pub pdf_return_title: Option<String>,
    /// `public StorageFile PdfFile { get; set; }` (L35)
    pub pdf_file: Option<StorageFileRef>,
    /// `public PdfDocument PdfDocument { get; set; }` (L36)
    pub pdf_document: Option<PdfDocumentMeta>,
    /// `public Dictionary<uint, BitmapImage> PdfPageImages { get; }` (L37)
    pub pdf_page_images: BTreeMap<u32, PdfPageImage>,
    /// `public double PdfRasterScale { get; set; } = 1;` (L38)
    pub pdf_raster_scale: f64,
    /// `public double PdfZoom { get; set; } = 1;` (L39)
    pub pdf_zoom: f64,
    /// `public bool PdfFitWidth { get; set; } = true;` (L40)
    pub pdf_fit_width: bool,
    /// `public int PdfRotation { get; set; }` (L41)
    pub pdf_rotation: i32,
    /// `public uint PdfCurrentPage { get; set; } = 1;` (L42)
    pub pdf_current_page: u32,
    /// `public double PdfVerticalOffset { get; set; }` (L43)
    pub pdf_vertical_offset: f64,
    /// `public int PdfLoadGeneration { get; set; }` (L44)
    pub pdf_load_generation: i32,
    /// `public bool PdfReturnNeedsReload { get; set; }` (L45)
    pub pdf_return_needs_reload: bool,
    /// `public double ZoomPercent { get; set; } = 100;` (L46)
    pub zoom_percent: f64,
    /// `public bool HasPageScrollMetrics { get; set; }` (L47)
    pub has_page_scroll_metrics: bool,
    /// `public bool PageScrollBarVisible { get; set; }` (L48)
    pub page_scroll_bar_visible: bool,
    /// `public double PageScrollMaximum { get; set; }` (L49)
    pub page_scroll_maximum: f64,
    /// `public double PageScrollViewport { get; set; }` (L50)
    pub page_scroll_viewport: f64,
    /// `public double PageScrollOffset { get; set; }` (L51)
    pub page_scroll_offset: f64,
}

impl Default for BrowserTab {
    fn default() -> Self {
        Self::new()
    }
}

impl BrowserTab {
    /// Creates a new tab with the exact upstream C# field defaults.
    pub fn new() -> Self {
        Self {
            id: Guid::new_v4(),
            view_id: None,
            view_generation: 0,
            navigation_generation: 0,
            pending_address: None,
            title: "New tab".to_string(),
            address: String::new(),
            icon_url: None,
            original_address: None,
            previous_address: None,
            previous_title: None,
            local_file: None,
            local_file_token: None,
            is_loading: false,
            last_navigation_succeeded: false,
            is_reading_view: false,
            is_private: false,
            is_pinned: false,
            is_muted: false,
            is_aside: false,
            preview_image: None,
            is_pdf_view: false,
            pdf_source_address: None,
            pdf_return_address: None,
            pdf_return_title: None,
            pdf_file: None,
            pdf_document: None,
            pdf_page_images: BTreeMap::new(),
            pdf_raster_scale: 1.0,
            pdf_zoom: 1.0,
            pdf_fit_width: true,
            pdf_rotation: 0,
            pdf_current_page: 1,
            pdf_vertical_offset: 0.0,
            pdf_load_generation: 0,
            pdf_return_needs_reload: false,
            zoom_percent: 100.0,
            has_page_scroll_metrics: false,
            page_scroll_bar_visible: false,
            page_scroll_maximum: 0.0,
            page_scroll_viewport: 0.0,
            page_scroll_offset: 0.0,
        }
    }

    /// Creates a new InPrivate tab.
    pub fn new_private() -> Self {
        let mut tab = Self::new();
        tab.is_private = true;
        tab
    }

    /// Clears PDF state on this tab, resetting PDF viewer fields to their defaults.
    pub fn clear_pdf_state(&mut self) {
        self.is_pdf_view = false;
        self.pdf_source_address = None;
        self.pdf_return_address = None;
        self.pdf_return_title = None;
        self.pdf_file = None;
        self.pdf_document = None;
        self.pdf_page_images.clear();
        self.pdf_raster_scale = 1.0;
        self.pdf_zoom = 1.0;
        self.pdf_fit_width = true;
        self.pdf_rotation = 0;
        self.pdf_current_page = 1;
        self.pdf_vertical_offset = 0.0;
        self.pdf_load_generation = self.pdf_load_generation.wrapping_add(1);
        self.pdf_return_needs_reload = false;
    }

    /// Clears local file attachment fields.
    pub fn clear_local_file_state(&mut self) {
        self.local_file = None;
        self.local_file_token = None;
    }
}
