//! Legacy Edge UI layer (`MainPage.xaml` layout and `MainPage.xaml.cs` controllers).

pub mod hub_reading_pdf;
pub mod layout;
pub mod notes_print_settings;
pub mod tabs_and_navigation;

pub use hub_reading_pdf::{
    DevToolsIntegrationHooks, FavoriteFlyoutState, FindMatchResult, FindOnPageController,
    HubController, HubItemAction, HubPresentation, HubSection, LegacySupportBannerState,
    OmniboxActivation, OmniboxController, PdfLayoutMode, PdfPageDimensions, PdfSearchMatch,
    PdfTocEntry, PdfToolbarState, PdfViewerController, PdfZoomMode, ReadAloudController,
    ReadingFontSize, ReadingFontStyle, ReadingTheme, ReadingViewAction, ReadingViewController,
    ReadingViewOptions, SecurityFlyoutState, SpeechVoice, ZoomController,
};
pub use layout::{
    ChromeElementSpec, ChromeRects, ChromeRegion, CommandButtonSpec, GridLength, HubSectionSpec,
    LayoutVisibilityState, MainPageLayout, MoreMenuEntrySpec, Rect, SettingsSectionSpec,
    ShortcutBinding, ShortcutModifiers, Thickness, VectorIconSpec, XamlStyleSpec, glyphs, metrics,
};
pub use notes_print_settings::{
    AboutEdgeInfo, AcceleratorAction, AcceleratorContext, AcceleratorModifiers,
    AdaptiveChromeState, AdvancedSettingsState, ClearBrowsingDataSelection, CookiesPolicy,
    DebugActivationCommand, DialogController, DialogKind, DialogResult, DialogSpec,
    DispatchedPrintJob, DownloadPromptState, EscapeAction, EscapeContext, FullScreenState,
    NotesPrintSettingsController, PrintController, PrintJobSettings, PrintMargins,
    PrintOrientation, PrintPageLayout, PrintPageRange, PrintScaleMode, SavePagePlan,
    SettingsPaneState, SettingsPatch, SettingsSaveOutcome, SettingsSection, SharePayload,
    SourceViewerDocument, StartPageData, StartPageStory, StartPageTile, TransientStatusState,
    WebNoteSaveResult, WebNoteSaveTarget, WebNoteState, WebNoteStroke, WebNoteStrokePoint,
    WebNoteTool, WebNoteTypedNote,
};
pub use tabs_and_navigation::{
    ChromeState, ContextMenuItem, DropCueSide, FavoritesBarItemSpec, OmniboxKey,
    PageContextSnapshot, PageScrollBarState, PdfPageVisual, ReadingBlock, ReadingContent,
    SessionRegistry, SpeechSegment, TabDragState, TabHeaderSpec, TabPreviewCaptureTarget,
    TabsAndNavigationController, TitleBarThemeColors, UiEffect, WebViewState, WindowLaunchOptions,
};
