//! Resource tables, command IDs, 16-tool definitions, 6-menu bar, and 28-color
//! NT 5.1 palette ported 1:1 from `mspaint.rc`, `resource.h`, `toolbox.cpp`,
//! and `colorsrc.cpp`.

// PORT-REF: mspaint.exe:resource.h:IDMB_*
pub const IDMB_ARROW: u16 = 599;
pub const IDMB_PICKTOOL: u16 = 620;
pub const IDMB_PICKRGNTOOL: u16 = 621;
pub const IDMB_FREEHANDTOOL: u16 = IDMB_PICKRGNTOOL;
pub const IDMX_TEXTTOOL: u16 = 622;
pub const IDMB_TEXTTOOL: u16 = IDMX_TEXTTOOL;
pub const IDMB_FILLTOOL: u16 = 623;
pub const IDMB_LINETOOL: u16 = 624;
pub const IDMB_AIRBSHTOOL: u16 = 627;
pub const IDMB_AIRBTOOL: u16 = IDMB_AIRBSHTOOL;
pub const IDMB_CURVETOOL: u16 = 628;
pub const IDMB_POLYGONTOOL: u16 = 632;
pub const IDMB_RNDRECTTOOL: u16 = 634;
pub const IDMB_FRNDRECTTOOL: u16 = 635;
pub const IDMB_PENCILTOOL: u16 = 636;
pub const IDMB_ERASERTOOL: u16 = 637;
pub const IDMB_ZOOMTOOL: u16 = 638;
pub const IDMY_PICKCOLOR: u16 = 639;
pub const IDMB_CBRUSHTOOL: u16 = 640;
pub const IDMB_BRUSHTOOL: u16 = IDMB_CBRUSHTOOL;
pub const IDMB_RECTTOOL: u16 = 641;
pub const IDMB_FRECTTOOL: u16 = 642;
pub const IDMB_ELLIPSETOOL: u16 = 643;
pub const IDMB_FELLIPSETOOL: u16 = 644;

// PORT-REF: mspaint.exe:toolbox.cpp:rgidm
/// Exact 2-column by 8-row toolbox ordering from NT 5.1 `toolbox.cpp`.
pub const TOOLBOX_TOOL_IDS: [u16; 16] = [
    IDMB_PICKRGNTOOL,
    IDMB_PICKTOOL,
    IDMB_ERASERTOOL,
    IDMB_FILLTOOL,
    IDMY_PICKCOLOR,
    IDMB_ZOOMTOOL,
    IDMB_PENCILTOOL,
    IDMB_CBRUSHTOOL,
    IDMB_AIRBSHTOOL,
    IDMX_TEXTTOOL,
    IDMB_LINETOOL,
    IDMB_CURVETOOL,
    IDMB_RECTTOOL,
    IDMB_POLYGONTOOL,
    IDMB_ELLIPSETOOL,
    IDMB_RNDRECTTOOL,
];

// PORT-REF: mspaint.exe:resource.h:ID_*
// Standard MFC / afxres.h command IDs used in ID_MAINFRAME menu.
pub const ID_FILE_NEW: u16 = 0xE100;
pub const ID_FILE_OPEN: u16 = 0xE101;
pub const ID_FILE_SAVE: u16 = 0xE103;
pub const ID_FILE_SAVE_AS: u16 = 0xE104;
pub const ID_FILE_PAGE_SETUP: u16 = 0xE105;
pub const ID_FILE_PRINT: u16 = 0xE107;
pub const ID_FILE_PRINT_PREVIEW: u16 = 0xE109;
pub const ID_FILE_MRU_FILE1: u16 = 0xE110;
pub const ID_APP_ABOUT: u16 = 0xE140;
pub const ID_APP_EXIT: u16 = 0xE141;
pub const ID_HELP: u16 = 0xE146;
pub const ID_EDIT_CLEAR: u16 = 0xE120;
pub const ID_EDIT_COPY: u16 = 0xE122;
pub const ID_EDIT_CUT: u16 = 0xE123;
pub const ID_EDIT_PASTE: u16 = 0xE125;
pub const ID_EDIT_SELECT_ALL: u16 = 0xE12A;
pub const ID_EDIT_UNDO: u16 = 0xE12B;
pub const ID_EDIT_REDO: u16 = 0xE12C;
pub const ID_VIEW_STATUS_BAR: u16 = 0xE801;

// Paint-specific command IDs from resource.h.
pub const IDM_TGLOPAQUE: u16 = 6868;
pub const IDM_EDITCOLORS: u16 = 6869;
pub const IDM_LOADCOLORS: u16 = 6870;
pub const IDM_SAVECOLORS: u16 = 6871;
pub const ID_FILE_SEND: u16 = 37662;
pub const ID_EDIT_COPY_TO: u16 = 37663;
pub const ID_EDIT_PASTE_FROM: u16 = 37664;
pub const ID_FILE_SCAN_NEW: u16 = 37666;
pub const ID_VIEW_ZOOM_100: u16 = 37670;
pub const ID_VIEW_ZOOM_400: u16 = 37671;
pub const ID_VIEW_ZOOM: u16 = 37672;
pub const ID_VIEW_VIEW_PICTURE: u16 = 37673;
pub const ID_VIEW_THUMBNAIL: u16 = 37676;
pub const ID_VIEW_GRID: u16 = 37677;
pub const ID_VIEW_TEXT_TOOLBAR: u16 = 37678;
pub const ID_IMAGE_FLIP_ROTATE: u16 = 37680;
pub const ID_IMAGE_STRETCH_SKEW: u16 = 37681;
pub const ID_IMAGE_INVERT_COLORS: u16 = 37682;
pub const ID_IMAGE_ATTRIBUTES: u16 = 37683;
pub const ID_IMAGE_CLEAR_IMAGE: u16 = 37684;
pub const ID_FILE_SETASWALLPAPER_C: u16 = 57675;
pub const ID_FILE_SETASWALLPAPER_T: u16 = 57677;
pub const ID_VIEW_TOOL_BOX: u16 = 59415;
pub const ID_VIEW_COLOR_BOX: u16 = 59416;

// PORT-REF: mspaint.exe:colorsrc.cpp:colorColorsDef
/// Exact 28-color NT 5.1 default RGB palette (2 rows of 14 swatches).
pub const COLOR_COLORS_DEF: [(u8, u8, u8); 28] = [
    // Row 0 (dark / primary)
    (0, 0, 0),       // Black
    (128, 128, 128), // Dark Gray
    (128, 0, 0),     // Dark Red
    (128, 128, 0),   // Pea Green
    (0, 128, 0),     // Dark Green
    (0, 128, 128),   // Slate
    (0, 0, 128),     // Dark Blue
    (128, 0, 128),   // Lavender
    (128, 128, 64),  // Olive
    (0, 64, 64),     // Dark Teal
    (0, 128, 255),   // Azure
    (0, 64, 128),    // Deep Blue
    (128, 0, 255),   // Violet
    (128, 64, 0),    // Brown
    // Row 1 (light / bright)
    (255, 255, 255), // White
    (192, 192, 192), // Light Gray
    (255, 0, 0),     // Bright Red
    (255, 255, 0),   // Yellow
    (0, 255, 0),     // Bright Green
    (0, 255, 255),   // Cyan
    (0, 0, 255),     // Bright Blue
    (255, 0, 255),   // Magenta
    (255, 255, 128), // Pale Yellow
    (0, 255, 128),   // Spring Green
    (128, 255, 255), // Pale Cyan
    (128, 128, 255), // Periwinkle
    (255, 0, 128),   // Rose
    (255, 128, 64),  // Orange
];

// PORT-REF: mspaint.exe:colorsrc.cpp:colorColors16
/// 16-color VGA palette from `colorsrc.cpp`.
pub const COLOR_COLORS_16: [(u8, u8, u8); 16] = [
    (0, 0, 0),
    (128, 128, 128),
    (128, 0, 0),
    (128, 128, 0),
    (0, 128, 0),
    (0, 128, 128),
    (0, 0, 128),
    (128, 0, 128),
    (255, 255, 255),
    (192, 192, 192),
    (255, 0, 0),
    (255, 255, 0),
    (0, 255, 0),
    (0, 255, 255),
    (64, 0, 255),
    (255, 0, 255),
];

// PORT-REF: mspaint.exe:colorsrc.cpp:bwColorsDef
/// 28-entry monochrome grayscale palette from `colorsrc.cpp`.
pub const BW_COLORS_DEF: [(u8, u8, u8); 28] = [
    (0, 0, 0),
    (9, 9, 9),
    (18, 18, 18),
    (27, 27, 27),
    (37, 37, 37),
    (46, 46, 46),
    (55, 55, 55),
    (63, 63, 63),
    (73, 73, 73),
    (82, 82, 82),
    (92, 92, 92),
    (101, 101, 101),
    (110, 110, 110),
    (119, 119, 119),
    (255, 255, 255),
    (250, 250, 250),
    (242, 242, 242),
    (212, 212, 212),
    (201, 201, 201),
    (191, 191, 191),
    (182, 182, 182),
    (159, 159, 159),
    (128, 128, 128),
    (173, 173, 173),
    (164, 164, 164),
    (155, 155, 155),
    (146, 146, 146),
    (137, 137, 137),
];

/// Menu entry node matching Win32 `.rc` `MENUITEM` / `POPUP` / `SEPARATOR`.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum MenuEntry {
    Item {
        label: &'static str,
        shortcut: &'static str,
        cmd_id: u16,
        grayed: bool,
    },
    Popup {
        label: &'static str,
        items: &'static [MenuEntry],
    },
    Separator,
}

/// Top-level popup menu in `ID_MAINFRAME`.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct TopMenu {
    pub title: &'static str,
    pub items: &'static [MenuEntry],
}

// PORT-REF: mspaint.exe:mspaint.rc:ID_MAINFRAME
const MENU_FILE: &[MenuEntry] = &[
    MenuEntry::Item { label: "&New", shortcut: "Ctrl+N", cmd_id: ID_FILE_NEW, grayed: false },
    MenuEntry::Item { label: "&Open...", shortcut: "Ctrl+O", cmd_id: ID_FILE_OPEN, grayed: false },
    MenuEntry::Item { label: "&Save", shortcut: "Ctrl+S", cmd_id: ID_FILE_SAVE, grayed: false },
    MenuEntry::Item { label: "Save &As...", shortcut: "", cmd_id: ID_FILE_SAVE_AS, grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { label: "From Scanner or &Camera...", shortcut: "", cmd_id: ID_FILE_SCAN_NEW, grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { label: "Print Pre&view", shortcut: "", cmd_id: ID_FILE_PRINT_PREVIEW, grayed: false },
    MenuEntry::Item { label: "Page Set&up...", shortcut: "", cmd_id: ID_FILE_PAGE_SETUP, grayed: false },
    MenuEntry::Item { label: "&Print...", shortcut: "Ctrl+P", cmd_id: ID_FILE_PRINT, grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { label: "S&end...", shortcut: "", cmd_id: ID_FILE_SEND, grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { label: "Set As &Background (Tiled)", shortcut: "", cmd_id: ID_FILE_SETASWALLPAPER_T, grayed: false },
    MenuEntry::Item { label: "Set As Bac&kground (Centered)", shortcut: "", cmd_id: ID_FILE_SETASWALLPAPER_C, grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { label: "Recent File", shortcut: "", cmd_id: ID_FILE_MRU_FILE1, grayed: true },
    MenuEntry::Separator,
    MenuEntry::Item { label: "E&xit", shortcut: "Alt+F4", cmd_id: ID_APP_EXIT, grayed: false },
];

const MENU_EDIT: &[MenuEntry] = &[
    MenuEntry::Item { label: "&Undo", shortcut: "Ctrl+Z", cmd_id: ID_EDIT_UNDO, grayed: false },
    MenuEntry::Item { label: "&Repeat", shortcut: "Ctrl+Y", cmd_id: ID_EDIT_REDO, grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { label: "Cu&t", shortcut: "Ctrl+X", cmd_id: ID_EDIT_CUT, grayed: false },
    MenuEntry::Item { label: "&Copy", shortcut: "Ctrl+C", cmd_id: ID_EDIT_COPY, grayed: false },
    MenuEntry::Item { label: "&Paste", shortcut: "Ctrl+V", cmd_id: ID_EDIT_PASTE, grayed: false },
    MenuEntry::Item { label: "C&lear Selection", shortcut: "Del", cmd_id: ID_EDIT_CLEAR, grayed: false },
    MenuEntry::Item { label: "Select &All", shortcut: "Ctrl+A", cmd_id: ID_EDIT_SELECT_ALL, grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { label: "C&opy To...", shortcut: "", cmd_id: ID_EDIT_COPY_TO, grayed: false },
    MenuEntry::Item { label: "Paste &From...", shortcut: "", cmd_id: ID_EDIT_PASTE_FROM, grayed: false },
];

const MENU_VIEW_ZOOM: &[MenuEntry] = &[
    MenuEntry::Item { label: "&Normal Size", shortcut: "Ctrl+PgUp", cmd_id: ID_VIEW_ZOOM_100, grayed: false },
    MenuEntry::Item { label: "&Large Size", shortcut: "Ctrl+PgDn", cmd_id: ID_VIEW_ZOOM_400, grayed: false },
    MenuEntry::Item { label: "C&ustom...", shortcut: "", cmd_id: ID_VIEW_ZOOM, grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { label: "Show &Grid", shortcut: "Ctrl+G", cmd_id: ID_VIEW_GRID, grayed: false },
    MenuEntry::Item { label: "Show T&humbnail", shortcut: "", cmd_id: ID_VIEW_THUMBNAIL, grayed: false },
];

const MENU_VIEW: &[MenuEntry] = &[
    MenuEntry::Item { label: "&Tool Box", shortcut: "Ctrl+T", cmd_id: ID_VIEW_TOOL_BOX, grayed: false },
    MenuEntry::Item { label: "&Color Box", shortcut: "Ctrl+L", cmd_id: ID_VIEW_COLOR_BOX, grayed: false },
    MenuEntry::Item { label: "&Status Bar", shortcut: "", cmd_id: ID_VIEW_STATUS_BAR, grayed: false },
    MenuEntry::Item { label: "T&ext Toolbar", shortcut: "", cmd_id: ID_VIEW_TEXT_TOOLBAR, grayed: false },
    MenuEntry::Separator,
    MenuEntry::Popup { label: "&Zoom", items: MENU_VIEW_ZOOM },
    MenuEntry::Item { label: "&View Bitmap", shortcut: "Ctrl+F", cmd_id: ID_VIEW_VIEW_PICTURE, grayed: false },
];

const MENU_IMAGE: &[MenuEntry] = &[
    MenuEntry::Item { label: "&Flip/Rotate...", shortcut: "Ctrl+R", cmd_id: ID_IMAGE_FLIP_ROTATE, grayed: false },
    MenuEntry::Item { label: "&Stretch/Skew...", shortcut: "Ctrl+W", cmd_id: ID_IMAGE_STRETCH_SKEW, grayed: false },
    MenuEntry::Item { label: "&Invert Colors", shortcut: "Ctrl+I", cmd_id: ID_IMAGE_INVERT_COLORS, grayed: false },
    MenuEntry::Item { label: "&Attributes...", shortcut: "Ctrl+E", cmd_id: ID_IMAGE_ATTRIBUTES, grayed: false },
    MenuEntry::Item { label: "&Clear Image", shortcut: "Ctrl+Shft+N", cmd_id: ID_IMAGE_CLEAR_IMAGE, grayed: false },
    MenuEntry::Item { label: "&Draw Opaque", shortcut: "", cmd_id: IDM_TGLOPAQUE, grayed: false },
];

const MENU_COLORS: &[MenuEntry] = &[
    MenuEntry::Item { label: "&Edit Colors...", shortcut: "", cmd_id: IDM_EDITCOLORS, grayed: false },
];

const MENU_HELP: &[MenuEntry] = &[
    MenuEntry::Item { label: "&Help Topics", shortcut: "", cmd_id: ID_HELP, grayed: false },
    MenuEntry::Separator,
    MenuEntry::Item { label: "&About Paint", shortcut: "", cmd_id: ID_APP_ABOUT, grayed: false },
];

// PORT-REF: mspaint.exe:mspaint.rc:ID_MAINFRAME
/// Exact 6-menu structure (`File`, `Edit`, `View`, `Image`, `Colors`, `Help`).
pub const MAIN_MENUS: [TopMenu; 6] = [
    TopMenu { title: "&File", items: MENU_FILE },
    TopMenu { title: "&Edit", items: MENU_EDIT },
    TopMenu { title: "&View", items: MENU_VIEW },
    TopMenu { title: "&Image", items: MENU_IMAGE },
    TopMenu { title: "&Colors", items: MENU_COLORS },
    TopMenu { title: "&Help", items: MENU_HELP },
];

// PORT-REF: mspaint.exe:imgsuprt.h:roundBrush
pub const ROUND_BRUSH: u8 = 0;
pub const SQUARE_BRUSH: u8 = 1;
pub const SLANTED_LEFT_BRUSH: u8 = 2;
pub const SLANTED_RIGHT_BRUSH: u8 = 3;
