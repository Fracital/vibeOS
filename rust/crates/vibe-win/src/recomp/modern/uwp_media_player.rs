#![forbid(unsafe_code)]

//! Reassembled Windows 11 Media Player UWP (`Microsoft.Media.Player.exe`,
//! `Microsoft.ZuneMusic_8wekyb3d8bbwe`, v11.2409.5.0).
//!
//! Direct 1:1 Rust port of `recomp-c/uwp/uwp_media_player.c` covering:
//! - Mica sidebar navigation (Home, Music library, Video library, Play queue, Playlists, Settings)
//! - Music sub-views (Songs, Albums, Artists), Video library, Play queue, and Playlists
//! - Full-stage Now Playing view with procedural album art and live spectrum visualizer
//! - Bottom transport bar (Shuffle, Prev, Play/Pause, Next, Repeat, Seek bar, Volume, Mute, Speed)
//! - 5-band graphic equalizer drawer with presets and media properties modal
//! - `RecompDialogSpec` / `RecompMenuItem` / `RecompAccel` / `RecompDialogTree` resource tables
//! - Crisp Windows 11 WinUI 3 / Fluent RGBA32 rendering via `recomp::uxtheme`

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// PE / MSIX Package Metadata & Window Classes
// ---------------------------------------------------------------------------

pub const MP_PE_FILE_NAME: &str = "Microsoft.Media.Player.exe";
pub const MP_PACKAGE_FAMILY: &str = "Microsoft.ZuneMusic_8wekyb3d8bbwe";
pub const MP_APP_VERSION: &str = "11.2409.5.0";
pub const MP_MAIN_WND_CLASS: &str = "ApplicationFrameWindow";
pub const MP_CORE_WND_CLASS: &str = "Windows.UI.Core.CoreWindow";
pub const MP_XAML_ISLAND_CLASS: &str = "Windows.UI.Composition.DesktopWindowContentBridge";

// ---------------------------------------------------------------------------
// Dialog, Menu, and Accelerator Resource IDs
// ---------------------------------------------------------------------------

pub const IDD_MP_MAIN: u32 = 100;
pub const IDD_MP_EQUALIZER: u32 = 101;
pub const IDD_MP_PROPERTIES: u32 = 102;
pub const IDD_MP_SETTINGS: u32 = 103;

pub const IDM_MENU_MAIN: u32 = 200;
pub const IDM_MENU_TRACK_CTX: u32 = 201;
pub const IDA_MP_ACCEL: u32 = 300;

// ---------------------------------------------------------------------------
// Win32 Message & Virtual Key Constants
// ---------------------------------------------------------------------------

pub const WM_COMMAND: u32 = 0x0111;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_MOUSEWHEEL: u32 = 0x020A;

pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_SPACE: u32 = 0x20;
pub const VK_LEFT: u32 = 0x25;
pub const VK_UP: u32 = 0x26;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_DOWN: u32 = 0x28;
pub const VK_F11: u32 = 0x7A;
pub const VK_MEDIA_NEXT_TRACK: u32 = 0xB0;
pub const VK_MEDIA_PREV_TRACK: u32 = 0xB1;
pub const VK_MEDIA_STOP: u32 = 0xB2;
pub const VK_MEDIA_PLAY_PAUSE: u32 = 0xB3;
pub const VK_KEY_E: u32 = 0x45;
pub const VK_KEY_H: u32 = 0x48;
pub const VK_KEY_M: u32 = 0x4D;
pub const VK_KEY_P: u32 = 0x50;
pub const VK_KEY_Q: u32 = 0x51;
pub const VK_KEY_R: u32 = 0x52;

// ---------------------------------------------------------------------------
// Control & Command IDs (exact 1:1 with recomp-c/uwp/uwp_media_player.c)
// ---------------------------------------------------------------------------

pub const ID_OK: u32 = 1;
pub const ID_CANCEL: u32 = 2;

// Sidebar navigation controls
pub const ID_NAV_TOGGLE: u32 = 1001;
pub const ID_NAV_HOME: u32 = 1002;
pub const ID_NAV_MUSIC: u32 = 1003;
pub const ID_NAV_VIDEO: u32 = 1004;
pub const ID_NAV_QUEUE: u32 = 1005;
pub const ID_NAV_PLAYLISTS: u32 = 1006;
pub const ID_NAV_SETTINGS: u32 = 1007;
pub const ID_SEARCH_BOX: u32 = 1008;

// Music sub-tabs & header actions
pub const ID_SUBTAB_SONGS: u32 = 1101;
pub const ID_SUBTAB_ALBUMS: u32 = 1102;
pub const ID_SUBTAB_ARTISTS: u32 = 1103;
pub const ID_ACT_PLAY_ALL: u32 = 1104;
pub const ID_ACT_SHUFFLE_ALL: u32 = 1105;
pub const ID_ACT_THEME_TOGGLE: u32 = 1106;
pub const ID_ACT_PROPERTIES: u32 = 1107;
pub const ID_QUEUE_CLEAR: u32 = 1108;
pub const ID_QUEUE_RESTORE: u32 = 1109;

// Transport bar controls
pub const ID_TB_NOW_PLAYING: u32 = 1201;
pub const ID_TB_FAVORITE: u32 = 1202;
pub const ID_TB_SHUFFLE: u32 = 1203;
pub const ID_TB_PREV: u32 = 1204;
pub const ID_TB_PLAY_PAUSE: u32 = 1205;
pub const ID_TB_NEXT: u32 = 1206;
pub const ID_TB_REPEAT: u32 = 1207;
pub const ID_TB_SPEED: u32 = 1208;
pub const ID_TB_EQUALIZER: u32 = 1209;
pub const ID_TB_MUTE: u32 = 1210;
pub const ID_TB_FULLSCREEN: u32 = 1211;
pub const ID_SEEK_BAR: u32 = 1212;
pub const ID_VOLUME_SLIDER: u32 = 1213;

// Equalizer drawer controls
pub const ID_EQ_TOGGLE: u32 = 1301;
pub const ID_EQ_PRESET_FLAT: u32 = 1302;
pub const ID_EQ_PRESET_ROCK: u32 = 1303;
pub const ID_EQ_PRESET_POP: u32 = 1304;
pub const ID_EQ_PRESET_JAZZ: u32 = 1305;
pub const ID_EQ_PRESET_BASS: u32 = 1306;
pub const ID_EQ_RESET: u32 = 1307;
pub const ID_EQ_CLOSE: u32 = 1308;
pub const ID_EQ_BAND_INC_BASE: u32 = 1320;
pub const ID_EQ_BAND_DEC_BASE: u32 = 1330;

// Properties & Settings controls
pub const ID_PROP_CLOSE: u32 = 1401;
pub const ID_SET_THEME_DARK: u32 = 1501;
pub const ID_SET_THEME_LIGHT: u32 = 1502;
pub const ID_SET_VISUALIZER: u32 = 1503;
pub const ID_SET_AUTOPLAY: u32 = 1504;
pub const ID_SET_CLOSE: u32 = 1505;

// Dynamic list / card item ID bases
pub const ID_TRACK_ITEM_BASE: u32 = 2000;
pub const ID_VIDEO_ITEM_BASE: u32 = 2100;
pub const ID_QUEUE_ITEM_BASE: u32 = 2200;
pub const ID_PLAYLIST_ITEM_BASE: u32 = 2300;
pub const ID_RECENT_ITEM_BASE: u32 = 2400;

// ---------------------------------------------------------------------------
// Layout Constants (exact 1:1 with recomp-c/uwp/uwp_media_player.c)
// ---------------------------------------------------------------------------

pub const MP_MAX_TRACKS: usize = 16;
pub const MP_MAX_VIDEOS: usize = 8;
pub const MP_MAX_PLAYLISTS: usize = 6;
pub const MP_MAX_QUEUE: usize = 16;
pub const MP_EQ_BANDS: usize = 5;

pub const MP_TITLEBAR_H: i32 = 32;
pub const MP_HEADER_H: i32 = 56;
pub const MP_SIDEBAR_W_EXPANDED: i32 = 236;
pub const MP_SIDEBAR_W_COLLAPSED: i32 = 52;
pub const MP_EQ_DRAWER_W: i32 = 260;
pub const MP_TRANSPORT_H: i32 = 92;
pub const MP_SEEKBAR_H: i32 = 16;

pub const MP_TRACK_ROW_H: i32 = 44;
pub const MP_CARD_W: i32 = 168;
pub const MP_CARD_H: i32 = 192;
pub const MP_VIDEO_TILE_W: i32 = 204;
pub const MP_VIDEO_TILE_H: i32 = 148;
pub const MP_CONTENT_PAD: i32 = 20;
pub const MP_GRID_GAP: i32 = 14;

pub const MP_VOLUME_MIN: i32 = 0;
pub const MP_VOLUME_MAX: i32 = 100;
pub const MP_VOLUME_DEFAULT: i32 = 75;
pub const MP_VOLUME_STEP: i32 = 5;
pub const MP_SEEK_STEP_MS: i32 = 5000;
pub const MP_PREV_RESTART_MS: u32 = 3000;

pub const MP_EQ_DB_MIN: i32 = -12;
pub const MP_EQ_DB_MAX: i32 = 12;

// ---------------------------------------------------------------------------
// Win32 Style Flags for Resource Tables
// ---------------------------------------------------------------------------

const WS_CHILD: u32 = 0x4000_0000;
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_POPUP: u32 = 0x8000_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const BS_AUTORADIOBUTTON: u32 = 0x0000_0009;
const SS_LEFT: u32 = 0x0000_0000;

const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;

const FVIRTKEY: u16 = 0x0001;
const FCONTROL: u16 = 0x0008;

// ---------------------------------------------------------------------------
// Authentic PE / UWP Resource Tables
// ---------------------------------------------------------------------------

const MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_NAV_TOGGLE,
        class_name: "BUTTON",
        text: "Menu",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 24,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_NAV_HOME,
        class_name: "BUTTON",
        text: "Home",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 28,
        cx: 94,
        cy: 18,
    },
    RecompControlSpec {
        id: ID_NAV_MUSIC,
        class_name: "BUTTON",
        text: "Music library",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 50,
        cx: 94,
        cy: 18,
    },
    RecompControlSpec {
        id: ID_NAV_VIDEO,
        class_name: "BUTTON",
        text: "Video library",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 72,
        cx: 94,
        cy: 18,
    },
    RecompControlSpec {
        id: ID_NAV_QUEUE,
        class_name: "BUTTON",
        text: "Play queue",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 94,
        cx: 94,
        cy: 18,
    },
    RecompControlSpec {
        id: ID_NAV_PLAYLISTS,
        class_name: "BUTTON",
        text: "Playlists",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 116,
        cx: 94,
        cy: 18,
    },
    RecompControlSpec {
        id: ID_NAV_SETTINGS,
        class_name: "BUTTON",
        text: "Settings",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 6,
        y: 204,
        cx: 94,
        cy: 18,
    },
    RecompControlSpec {
        id: ID_TB_SHUFFLE,
        class_name: "BUTTON",
        text: "Shuffle",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 130,
        y: 238,
        cx: 32,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_TB_PREV,
        class_name: "BUTTON",
        text: "Prev",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 166,
        y: 238,
        cx: 28,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_TB_PLAY_PAUSE,
        class_name: "BUTTON",
        text: "Play",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 198,
        y: 236,
        cx: 36,
        cy: 20,
    },
    RecompControlSpec {
        id: ID_TB_NEXT,
        class_name: "BUTTON",
        text: "Next",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 238,
        y: 238,
        cx: 28,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_TB_REPEAT,
        class_name: "BUTTON",
        text: "Repeat",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 270,
        y: 238,
        cx: 32,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_TB_MUTE,
        class_name: "BUTTON",
        text: "Mute",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 342,
        y: 238,
        cx: 28,
        cy: 16,
    },
];

pub const DIALOG_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MP_MAIN,
    title: "Media Player",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 420,
    cy: 268,
    controls: MAIN_CONTROLS,
};

const EQUALIZER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_EQ_TOGGLE,
        class_name: "BUTTON",
        text: "Enable Equalizer",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 86,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_EQ_PRESET_FLAT,
        class_name: "BUTTON",
        text: "Flat",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 30,
        cx: 28,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_EQ_PRESET_ROCK,
        class_name: "BUTTON",
        text: "Rock",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 42,
        y: 30,
        cx: 28,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_EQ_PRESET_POP,
        class_name: "BUTTON",
        text: "Pop",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 74,
        y: 30,
        cx: 28,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_EQ_PRESET_JAZZ,
        class_name: "BUTTON",
        text: "Jazz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 106,
        y: 30,
        cx: 28,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_EQ_PRESET_BASS,
        class_name: "BUTTON",
        text: "Bass",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 138,
        y: 30,
        cx: 28,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_EQ_RESET,
        class_name: "BUTTON",
        text: "Reset",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 120,
        cx: 40,
        cy: 16,
    },
    RecompControlSpec {
        id: ID_EQ_CLOSE,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 120,
        cx: 40,
        cy: 16,
    },
];

pub const DIALOG_EQUALIZER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MP_EQUALIZER,
    title: "Equalizer",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 176,
    cy: 146,
    controls: EQUALIZER_CONTROLS,
};

const PROPERTIES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1410,
        class_name: "STATIC",
        text: "Media Properties",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 10,
        cx: 140,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_PROP_CLOSE,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 122,
        y: 118,
        cx: 44,
        cy: 16,
    },
];

pub const DIALOG_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MP_PROPERTIES,
    title: "Properties",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 176,
    cy: 144,
    controls: PROPERTIES_CONTROLS,
};

const SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: ID_SET_THEME_DARK,
        class_name: "BUTTON",
        text: "Dark Mica",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 12,
        y: 16,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_THEME_LIGHT,
        class_name: "BUTTON",
        text: "Light Mica",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 12,
        y: 34,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_VISUALIZER,
        class_name: "BUTTON",
        text: "Show Now Playing visualizer",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 56,
        cx: 140,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_AUTOPLAY,
        class_name: "BUTTON",
        text: "Autoplay next track in queue",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 12,
        y: 74,
        cx: 140,
        cy: 14,
    },
    RecompControlSpec {
        id: ID_SET_CLOSE,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 112,
        y: 98,
        cx: 48,
        cy: 16,
    },
];

pub const DIALOG_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MP_SETTINGS,
    title: "Media Player Settings",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 172,
    cy: 124,
    controls: SETTINGS_CONTROLS,
};

const MENU_PLAYBACK_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_TB_PLAY_PAUSE,
        text: "Play / Pause\tSpace",
        flags: MF_STRING,
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_PREV,
        text: "Previous Track",
        flags: MF_STRING,
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_NEXT,
        text: "Next Track",
        flags: MF_STRING,
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        text: "",
        flags: MF_SEPARATOR,
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_SHUFFLE,
        text: "Shuffle\tCtrl+H",
        flags: MF_STRING,
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_REPEAT,
        text: "Repeat\tCtrl+R",
        flags: MF_STRING,
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_MUTE,
        text: "Mute\tCtrl+M",
        flags: MF_STRING,
        children: &[],
    },
];

const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_TB_NOW_PLAYING,
        text: "Now Playing\tF11",
        flags: MF_STRING,
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_EQUALIZER,
        text: "Equalizer\tCtrl+E",
        flags: MF_STRING,
        children: &[],
    },
    RecompMenuItem {
        id: ID_ACT_PROPERTIES,
        text: "Properties",
        flags: MF_STRING,
        children: &[],
    },
    RecompMenuItem {
        id: ID_ACT_THEME_TOGGLE,
        text: "Toggle Dark/Light Theme",
        flags: MF_STRING,
        children: &[],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        text: "&Playback",
        flags: MF_POPUP,
        children: MENU_PLAYBACK_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        text: "&View",
        flags: MF_POPUP,
        children: MENU_VIEW_ITEMS,
    },
];

pub const MENU_TRACK_CTX: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: ID_TB_PLAY_PAUSE,
        text: "Play",
        flags: MF_STRING,
        children: &[],
    },
    RecompMenuItem {
        id: ID_TB_FAVORITE,
        text: "Toggle Favorite",
        flags: MF_STRING,
        children: &[],
    },
    RecompMenuItem {
        id: ID_ACT_PROPERTIES,
        text: "Properties",
        flags: MF_STRING,
        children: &[],
    },
];

pub const ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_SPACE as u16,
        cmd: ID_TB_PLAY_PAUSE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_KEY_P as u16,
        cmd: ID_TB_PLAY_PAUSE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_KEY_H as u16,
        cmd: ID_TB_SHUFFLE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_KEY_R as u16,
        cmd: ID_TB_REPEAT as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_KEY_M as u16,
        cmd: ID_TB_MUTE as u16,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: VK_KEY_E as u16,
        cmd: ID_TB_EQUALIZER as u16,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: VK_F11 as u16,
        cmd: ID_TB_FULLSCREEN as u16,
    },
];

pub fn dialog_spec_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    match res_id {
        IDD_MP_MAIN => Some(&DIALOG_MAIN),
        IDD_MP_EQUALIZER => Some(&DIALOG_EQUALIZER),
        IDD_MP_PROPERTIES => Some(&DIALOG_PROPERTIES),
        IDD_MP_SETTINGS => Some(&DIALOG_SETTINGS),
        _ => None,
    }
}

pub fn build_dialog_tree(res_id: u32, base_hwnd: u32) -> Option<RecompDialogTree> {
    let spec = dialog_spec_by_id(res_id)?;
    Some(RecompDialogTree::from_spec(
        spec,
        base_hwnd,
        DialogBaseUnits::SEGOE_UI_9,
    ))
}

// ---------------------------------------------------------------------------
// Enumerations & Data Structures (exact 1:1 with recomp-c/uwp/uwp_media_player.c)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MpSection {
    Home = 0,
    Music = 1,
    Video = 2,
    Queue = 3,
    Playlists = 4,
    Settings = 5,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MpMusicSubTab {
    Songs = 0,
    Albums = 1,
    Artists = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MpRepeatMode {
    Off = 0,
    All = 1,
    One = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MpTheme {
    Dark = 0,
    Light = 1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MpEqPreset {
    Flat = 0,
    Rock = 1,
    Pop = 2,
    Jazz = 3,
    Bass = 4,
    Custom = 5,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MpRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl MpRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            x,
            y,
            w: if w < 0 { 0 } else { w },
            h: if h < 0 { 0 } else { h },
        }
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        self.w > 0 && self.h > 0 && px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }

    pub const fn to_theme_rect(self) -> ThemeRect {
        ThemeRect {
            x: self.x,
            y: self.y,
            w: self.w,
            h: self.h,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MpTrack {
    pub id: u32,
    pub title: &'static str,
    pub artist: &'static str,
    pub album: &'static str,
    pub genre: &'static str,
    pub format: &'static str,
    pub path: &'static str,
    pub year: u32,
    pub bitrate_kbps: u32,
    pub duration_ms: u32,
    pub art_color_a: u32,
    pub art_color_b: u32,
    pub art_pattern: u8,
    pub favorite: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MpVideo {
    pub id: u32,
    pub title: &'static str,
    pub resolution: &'static str,
    pub codec: &'static str,
    pub path: &'static str,
    pub duration_ms: u32,
    pub thumb_color_a: u32,
    pub thumb_color_b: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MpPlaylist {
    pub id: u32,
    pub name: &'static str,
    pub subtitle: &'static str,
    pub accent_color: u32,
    pub track_indices: [u32; MP_MAX_TRACKS],
    pub track_count: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MpLayout {
    pub width: i32,
    pub height: i32,
    pub titlebar: MpRect,
    pub sidebar: MpRect,
    pub header: MpRect,
    pub content: MpRect,
    pub eq_drawer: MpRect,
    pub transport: MpRect,
    pub seek_track: MpRect,
    pub volume_track: MpRect,
    pub art_thumb: MpRect,
    pub now_playing_art: MpRect,
    pub prop_modal: MpRect,
}

#[derive(Clone, Debug)]
pub struct MpState {
    pub section: MpSection,
    pub music_subtab: MpMusicSubTab,
    pub theme: MpTheme,
    pub sidebar_expanded: bool,
    pub now_playing_open: bool,
    pub eq_drawer_open: bool,
    pub eq_enabled: bool,
    pub properties_open: bool,
    pub show_visualizer: bool,
    pub autoplay_next: bool,

    pub tracks: Vec<MpTrack>,
    pub videos: Vec<MpVideo>,
    pub playlists: Vec<MpPlaylist>,
    pub selected_playlist: u32,

    pub queue: Vec<u32>,
    pub queue_pos: u32,

    pub is_playing: bool,
    pub playing_video: bool,
    pub active_video_index: u32,
    pub position_ms: u32,
    pub volume: i32,
    pub muted: bool,
    pub shuffle: bool,
    pub repeat_mode: MpRepeatMode,
    pub speed_index: u32,

    pub eq_preset: MpEqPreset,
    pub eq_bands: [i32; MP_EQ_BANDS],

    pub scroll_y: i32,
    pub anim_tick: u32,
}

// ---------------------------------------------------------------------------
// Utility Helpers (1:1 with C11)
// ---------------------------------------------------------------------------

pub const fn mp_clamp_i32(v: i32, lo: i32, hi: i32) -> i32 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

pub const fn mp_speed_percent(speed_index: u32) -> u32 {
    const SPEEDS: [u32; 5] = [50, 100, 125, 150, 200];
    SPEEDS[(speed_index % 5) as usize]
}

pub const fn mp_speed_label(speed_index: u32) -> &'static str {
    const LABELS: [&str; 5] = ["0.5x", "1.0x", "1.25x", "1.5x", "2.0x"];
    LABELS[(speed_index % 5) as usize]
}

pub fn mp_format_time(ms: u32) -> String {
    let total_sec = ms / 1000;
    let mins = total_sec / 60;
    let secs = total_sec % 60;
    format!("{mins}:{secs:02}")
}

pub fn mp_active_duration_ms(st: &MpState) -> u32 {
    if st.playing_video {
        if let Some(v) = st.videos.get(st.active_video_index as usize) {
            return v.duration_ms;
        }
    }
    if let Some(&tidx) = st.queue.get(st.queue_pos as usize) {
        if let Some(t) = st.tracks.get(tidx as usize) {
            return t.duration_ms;
        }
    }
    0
}

pub fn mp_active_track_index(st: &MpState) -> Option<usize> {
    if st.playing_video {
        return None;
    }
    let &tidx = st.queue.get(st.queue_pos as usize)?;
    if (tidx as usize) < st.tracks.len() {
        Some(tidx as usize)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Equalizer Presets
// ---------------------------------------------------------------------------

pub fn mp_apply_eq_preset(st: &mut MpState, preset: MpEqPreset) {
    const PRESETS: [[i32; MP_EQ_BANDS]; 5] = [
        [0, 0, 0, 0, 0],   // Flat
        [5, 3, -1, 4, 6],  // Rock
        [-1, 3, 5, 3, -1], // Pop
        [3, 2, -2, 3, 4],  // Jazz
        [8, 6, 1, 0, 0],   // Bass
    ];
    st.eq_preset = preset;
    let idx = preset as usize;
    if idx < PRESETS.len() {
        st.eq_bands = PRESETS[idx];
    }
}

// ---------------------------------------------------------------------------
// Initialization & Sample Library (1:1 with C11)
// ---------------------------------------------------------------------------

pub fn mp_init() -> MpState {
    let tracks = vec![
        MpTrack {
            id: 0,
            title: "Midnight Circuit",
            artist: "Aether Pulse",
            album: "Neon Horizon",
            genre: "Synthwave",
            format: "FLAC 24-bit",
            path: "C:\\Users\\User\\Music\\Neon Horizon\\01 Midnight Circuit.flac",
            year: 2024,
            bitrate_kbps: 1411,
            duration_ms: 234_000,
            art_color_a: 0x1E3A8A,
            art_color_b: 0x9333EA,
            art_pattern: 0,
            favorite: true,
        },
        MpTrack {
            id: 1,
            title: "Glass Rain",
            artist: "Velvet Static",
            album: "Mica Reflections",
            genre: "Ambient",
            format: "FLAC 16-bit",
            path: "C:\\Users\\User\\Music\\Mica Reflections\\02 Glass Rain.flac",
            year: 2023,
            bitrate_kbps: 982,
            duration_ms: 198_000,
            art_color_a: 0x0F766E,
            art_color_b: 0x38BDF8,
            art_pattern: 1,
            favorite: true,
        },
        MpTrack {
            id: 2,
            title: "Cobalt Drift",
            artist: "Aether Pulse",
            album: "Neon Horizon",
            genre: "Synthwave",
            format: "FLAC 24-bit",
            path: "C:\\Users\\User\\Music\\Neon Horizon\\03 Cobalt Drift.flac",
            year: 2024,
            bitrate_kbps: 1411,
            duration_ms: 261_000,
            art_color_a: 0x1D4ED8,
            art_color_b: 0x06B6D4,
            art_pattern: 2,
            favorite: false,
        },
        MpTrack {
            id: 3,
            title: "Sunlit Terrace",
            artist: "Miro & Co.",
            album: "Morning Coffee",
            genre: "Lo-Fi Jazz",
            format: "AAC 320k",
            path: "C:\\Users\\User\\Music\\Morning Coffee\\01 Sunlit Terrace.m4a",
            year: 2022,
            bitrate_kbps: 320,
            duration_ms: 185_000,
            art_color_a: 0xB45309,
            art_color_b: 0xF59E0B,
            art_pattern: 3,
            favorite: true,
        },
        MpTrack {
            id: 4,
            title: "Parallel Lines",
            artist: "Kestrel",
            album: "Telemetry",
            genre: "Electronic",
            format: "MP3 320k",
            path: "C:\\Users\\User\\Music\\Telemetry\\04 Parallel Lines.mp3",
            year: 2024,
            bitrate_kbps: 320,
            duration_ms: 247_000,
            art_color_a: 0x6D28D9,
            art_color_b: 0xEC4899,
            art_pattern: 0,
            favorite: false,
        },
        MpTrack {
            id: 5,
            title: "Harbor Fog",
            artist: "Velvet Static",
            album: "Mica Reflections",
            genre: "Ambient",
            format: "FLAC 16-bit",
            path: "C:\\Users\\User\\Music\\Mica Reflections\\05 Harbor Fog.flac",
            year: 2023,
            bitrate_kbps: 940,
            duration_ms: 212_000,
            art_color_a: 0x334155,
            art_color_b: 0x64748B,
            art_pattern: 1,
            favorite: false,
        },
        MpTrack {
            id: 6,
            title: "Vector Sky",
            artist: "Kestrel",
            album: "Telemetry",
            genre: "Electronic",
            format: "MP3 320k",
            path: "C:\\Users\\User\\Music\\Telemetry\\07 Vector Sky.mp3",
            year: 2024,
            bitrate_kbps: 320,
            duration_ms: 226_000,
            art_color_a: 0x047857,
            art_color_b: 0x10B981,
            art_pattern: 2,
            favorite: true,
        },
        MpTrack {
            id: 7,
            title: "Velvet Echoes",
            artist: "Miro & Co.",
            album: "Morning Coffee",
            genre: "Lo-Fi Jazz",
            format: "AAC 320k",
            path: "C:\\Users\\User\\Music\\Morning Coffee\\06 Velvet Echoes.m4a",
            year: 2022,
            bitrate_kbps: 320,
            duration_ms: 204_000,
            art_color_a: 0x9F1239,
            art_color_b: 0xFB7185,
            art_pattern: 3,
            favorite: false,
        },
    ];

    let videos = vec![
        MpVideo {
            id: 0,
            title: "Seattle_Sunset_Timelapse.mp4",
            resolution: "4K UHD",
            codec: "HEVC",
            path: "C:\\Users\\User\\Videos\\Seattle_Sunset_Timelapse.mp4",
            duration_ms: 142_000,
            thumb_color_a: 0x1E293B,
            thumb_color_b: 0xF97316,
        },
        MpVideo {
            id: 1,
            title: "Fluent_Design_Demo.mp4",
            resolution: "1080p",
            codec: "H.264",
            path: "C:\\Users\\User\\Videos\\Fluent_Design_Demo.mp4",
            duration_ms: 96_000,
            thumb_color_a: 0x0F172A,
            thumb_color_b: 0x38BDF8,
        },
        MpVideo {
            id: 2,
            title: "Alpine_Drone_Flight.mkv",
            resolution: "4K UHD",
            codec: "AV1",
            path: "C:\\Users\\User\\Videos\\Alpine_Drone_Flight.mkv",
            duration_ms: 215_000,
            thumb_color_a: 0x14532D,
            thumb_color_b: 0x22C55E,
        },
        MpVideo {
            id: 3,
            title: "Synth_Live_Session.mp4",
            resolution: "1080p",
            codec: "H.264",
            path: "C:\\Users\\User\\Videos\\Synth_Live_Session.mp4",
            duration_ms: 318_000,
            thumb_color_a: 0x3B0764,
            thumb_color_b: 0xE879F9,
        },
    ];

    let mut p0_idx = [0u32; MP_MAX_TRACKS];
    p0_idx[0] = 0;
    p0_idx[1] = 1;
    p0_idx[2] = 3;
    p0_idx[3] = 6;

    let mut p1_idx = [0u32; MP_MAX_TRACKS];
    p1_idx[0] = 0;
    p1_idx[1] = 2;
    p1_idx[2] = 4;

    let mut p2_idx = [0u32; MP_MAX_TRACKS];
    p2_idx[0] = 1;
    p2_idx[1] = 3;
    p2_idx[2] = 5;

    let playlists = vec![
        MpPlaylist {
            id: 0,
            name: "Favorites",
            subtitle: "4 tracks - Auto collection",
            accent_color: 0xE11D48,
            track_indices: p0_idx,
            track_count: 4,
        },
        MpPlaylist {
            id: 1,
            name: "Late Night Synth",
            subtitle: "3 tracks - High energy",
            accent_color: 0x7C3AED,
            track_indices: p1_idx,
            track_count: 3,
        },
        MpPlaylist {
            id: 2,
            name: "Deep Focus",
            subtitle: "3 tracks - Ambient & Lo-Fi",
            accent_color: 0x0EA5E9,
            track_indices: p2_idx,
            track_count: 3,
        },
    ];

    let queue: Vec<u32> = (0..tracks.len() as u32).collect();

    MpState {
        section: MpSection::Home,
        music_subtab: MpMusicSubTab::Songs,
        theme: MpTheme::Dark,
        sidebar_expanded: true,
        now_playing_open: false,
        eq_drawer_open: false,
        eq_enabled: true,
        properties_open: false,
        show_visualizer: true,
        autoplay_next: true,
        tracks,
        videos,
        playlists,
        selected_playlist: 0,
        queue,
        queue_pos: 0,
        is_playing: false,
        playing_video: false,
        active_video_index: 0,
        position_ms: 42_000,
        volume: MP_VOLUME_DEFAULT,
        muted: false,
        shuffle: false,
        repeat_mode: MpRepeatMode::All,
        speed_index: 1,
        eq_preset: MpEqPreset::Flat,
        eq_bands: [0; MP_EQ_BANDS],
        scroll_y: 0,
        anim_tick: 0,
    }
}

// ---------------------------------------------------------------------------
// Playback & Queue Control (1:1 with C11)
// ---------------------------------------------------------------------------

pub fn mp_play_track(st: &mut MpState, track_idx: u32) {
    if (track_idx as usize) >= st.tracks.len() {
        return;
    }
    st.playing_video = false;
    if let Some(pos) = st.queue.iter().position(|&id| id == track_idx) {
        st.queue_pos = pos as u32;
    } else if st.queue.len() < MP_MAX_QUEUE {
        st.queue_pos = st.queue.len() as u32;
        st.queue.push(track_idx);
    } else {
        st.queue[0] = track_idx;
        st.queue_pos = 0;
    }
    st.position_ms = 0;
    st.is_playing = true;
}

pub fn mp_play_video(st: &mut MpState, video_idx: u32) {
    if (video_idx as usize) >= st.videos.len() {
        return;
    }
    st.playing_video = true;
    st.active_video_index = video_idx;
    st.position_ms = 0;
    st.is_playing = true;
    st.now_playing_open = true;
}

pub fn mp_load_playlist_to_queue(st: &mut MpState, playlist_idx: u32, auto_play: bool) {
    let Some(pl) = st.playlists.get(playlist_idx as usize).cloned() else {
        return;
    };
    st.selected_playlist = playlist_idx;
    st.queue.clear();
    for i in 0..(pl.track_count as usize).min(MP_MAX_QUEUE) {
        st.queue.push(pl.track_indices[i]);
    }
    st.queue_pos = 0;
    st.playing_video = false;
    st.position_ms = 0;
    if auto_play && !st.queue.is_empty() {
        st.is_playing = true;
    }
}

pub fn mp_restore_all_to_queue(st: &mut MpState) {
    st.queue = (0..st.tracks.len().min(MP_MAX_QUEUE) as u32).collect();
    st.queue_pos = 0;
    st.playing_video = false;
    st.position_ms = 0;
}

pub fn mp_next_track(st: &mut MpState) {
    if st.playing_video {
        if !st.videos.is_empty() {
            st.active_video_index = (st.active_video_index + 1) % (st.videos.len() as u32);
            st.position_ms = 0;
        }
        return;
    }
    let qlen = st.queue.len() as u32;
    if qlen == 0 {
        st.is_playing = false;
        st.position_ms = 0;
        return;
    }
    if st.shuffle && qlen > 1 {
        let step = (st.anim_tick % (qlen - 1)) + 1;
        st.queue_pos = (st.queue_pos + step) % qlen;
    } else if st.queue_pos + 1 < qlen {
        st.queue_pos += 1;
    } else if st.repeat_mode == MpRepeatMode::All {
        st.queue_pos = 0;
    } else {
        st.is_playing = false;
        st.position_ms = mp_active_duration_ms(st);
        return;
    }
    st.position_ms = 0;
}

pub fn mp_prev_track(st: &mut MpState) {
    if st.position_ms > MP_PREV_RESTART_MS {
        st.position_ms = 0;
        return;
    }
    if st.playing_video {
        if !st.videos.is_empty() {
            let vlen = st.videos.len() as u32;
            st.active_video_index = if st.active_video_index == 0 {
                vlen - 1
            } else {
                st.active_video_index - 1
            };
            st.position_ms = 0;
        }
        return;
    }
    let qlen = st.queue.len() as u32;
    if qlen == 0 {
        return;
    }
    if st.queue_pos > 0 {
        st.queue_pos -= 1;
    } else if st.repeat_mode == MpRepeatMode::All {
        st.queue_pos = qlen - 1;
    }
    st.position_ms = 0;
}

pub fn mp_seek_relative(st: &mut MpState, delta_ms: i32) {
    let dur = mp_active_duration_ms(st);
    if dur == 0 {
        return;
    }
    let next = (st.position_ms as i64 + delta_ms as i64).clamp(0, dur as i64);
    st.position_ms = next as u32;
}

pub fn mp_seek_to_pixel(st: &mut MpState, seek_track: MpRect, px: i32) {
    let dur = mp_active_duration_ms(st);
    if dur == 0 || seek_track.w <= 0 {
        return;
    }
    let rel = mp_clamp_i32(px - seek_track.x, 0, seek_track.w);
    st.position_ms = ((rel as u64 * dur as u64) / seek_track.w as u64) as u32;
}

pub fn mp_set_volume_from_pixel(st: &mut MpState, vol_track: MpRect, px: i32) {
    if vol_track.w <= 0 {
        return;
    }
    let rel = mp_clamp_i32(px - vol_track.x, 0, vol_track.w);
    st.volume = (rel * MP_VOLUME_MAX) / vol_track.w;
    if st.volume > 0 {
        st.muted = false;
    }
}

pub fn mp_tick(st: &mut MpState, delta_ms: u32) {
    st.anim_tick = st.anim_tick.wrapping_add(1);
    if !st.is_playing || delta_ms == 0 {
        return;
    }
    let dur = mp_active_duration_ms(st);
    if dur == 0 {
        st.is_playing = false;
        return;
    }
    let scaled = ((delta_ms as u64 * mp_speed_percent(st.speed_index) as u64) / 100).max(1) as u32;
    if st.position_ms.saturating_add(scaled) < dur {
        st.position_ms += scaled;
    } else if st.repeat_mode == MpRepeatMode::One {
        st.position_ms = 0;
    } else if st.autoplay_next {
        mp_next_track(st);
    } else {
        st.position_ms = dur;
        st.is_playing = false;
    }
}

// ---------------------------------------------------------------------------
// Layout Geometry Computation (1:1 with C11)
// ---------------------------------------------------------------------------

pub fn mp_compute_layout(st: &MpState, width: i32, height: i32) -> MpLayout {
    let w = width.max(320);
    let h = height.max(240);

    let titlebar = MpRect::new(0, 0, w, MP_TITLEBAR_H);
    let transport_y = h - MP_TRANSPORT_H;
    let transport = MpRect::new(0, transport_y, w, MP_TRANSPORT_H);

    let body_y = MP_TITLEBAR_H;
    let body_h = (transport_y - body_y).max(0);

    let mut sidebar_w = 0;
    if !st.now_playing_open {
        sidebar_w = if st.sidebar_expanded {
            MP_SIDEBAR_W_EXPANDED
        } else {
            MP_SIDEBAR_W_COLLAPSED
        };
        if sidebar_w > w / 2 {
            sidebar_w = MP_SIDEBAR_W_COLLAPSED;
        }
    }
    let sidebar = MpRect::new(0, body_y, sidebar_w, body_h);

    let mut eq_w = if st.eq_drawer_open { MP_EQ_DRAWER_W } else { 0 };
    if eq_w > w - sidebar_w - 220 {
        eq_w = 0;
    }
    let eq_drawer = MpRect::new(w - eq_w, body_y, eq_w, body_h);

    let main_x = sidebar_w;
    let main_w = (w - sidebar_w - eq_w).max(0);

    let header_h = if st.now_playing_open { 44 } else { MP_HEADER_H };
    let header = MpRect::new(main_x, body_y, main_w, header_h);
    let content = MpRect::new(main_x, body_y + header_h, main_w, (body_h - header_h).max(0));

    let seek_track = MpRect::new(60, transport_y + 8, w - 120, MP_SEEKBAR_H);
    let art_thumb = MpRect::new(14, transport_y + 28, 52, 52);

    let (vol_x, vol_w) = if w - 144 < w / 2 + 120 {
        (w - 108, 64)
    } else {
        (w - 144, 96)
    };
    let volume_track = MpRect::new(vol_x, transport_y + 48, vol_w, 16);

    let art_size = mp_clamp_i32((content.h - 140).min(content.w - 80), 96, 260);
    let now_playing_art = MpRect::new(
        content.x + (content.w - art_size) / 2,
        content.y + 20,
        art_size,
        art_size,
    );

    let pm_w = 380.min(w - 32);
    let pm_h = 280.min(h - 32);
    let prop_modal = MpRect::new((w - pm_w) / 2, (h - pm_h) / 2, pm_w, pm_h);

    MpLayout {
        width: w,
        height: h,
        titlebar,
        sidebar,
        header,
        content,
        eq_drawer,
        transport,
        seek_track,
        volume_track,
        art_thumb,
        now_playing_art,
        prop_modal,
    }
}

pub const fn mp_transport_button_rect(lay: &MpLayout, cmd_id: u32) -> MpRect {
    let cx = lay.transport.x + lay.transport.w / 2;
    let cy = lay.transport.y + 38;
    match cmd_id {
        ID_TB_SHUFFLE => MpRect::new(cx - 112, cy + 4, 32, 28),
        ID_TB_PREV => MpRect::new(cx - 72, cy + 4, 32, 28),
        ID_TB_PLAY_PAUSE => MpRect::new(cx - 22, cy - 2, 44, 40),
        ID_TB_NEXT => MpRect::new(cx + 40, cy + 4, 32, 28),
        ID_TB_REPEAT => MpRect::new(cx + 80, cy + 4, 32, 28),
        ID_TB_FAVORITE => MpRect::new(lay.art_thumb.x + lay.art_thumb.w + 150, cy + 4, 28, 28),
        ID_TB_SPEED => MpRect::new(lay.volume_track.x - 116, cy + 4, 36, 28),
        ID_TB_EQUALIZER => MpRect::new(lay.volume_track.x - 74, cy + 4, 32, 28),
        ID_TB_MUTE => MpRect::new(lay.volume_track.x - 36, cy + 4, 30, 28),
        ID_TB_FULLSCREEN => MpRect::new(lay.volume_track.x + lay.volume_track.w + 10, cy + 4, 30, 28),
        _ => MpRect::new(0, 0, 0, 0),
    }
}

pub const fn mp_sidebar_item_rect(lay: &MpLayout, index: u32) -> MpRect {
    if lay.sidebar.w <= 0 {
        return MpRect::new(0, 0, 0, 0);
    }
    let x = lay.sidebar.x + 8;
    let w = lay.sidebar.w - 16;
    if index == 0 {
        return MpRect::new(x, lay.sidebar.y + 8, 36, 32);
    }
    if index == 6 {
        return MpRect::new(x, lay.sidebar.y + lay.sidebar.h - 44, w, 36);
    }
    let y = lay.sidebar.y + 52 + (index as i32 - 1) * 40;
    MpRect::new(x, y, w, 36)
}

pub const fn mp_track_row_rect(lay: &MpLayout, row_index: u32, scroll_y: i32) -> MpRect {
    let x = lay.content.x + MP_CONTENT_PAD;
    let w = lay.content.w - MP_CONTENT_PAD * 2;
    let y = lay.content.y + 12 + row_index as i32 * (MP_TRACK_ROW_H + 4) - scroll_y;
    MpRect::new(x, y, w, MP_TRACK_ROW_H)
}

pub fn mp_video_tile_rect(lay: &MpLayout, tile_index: u32, scroll_y: i32) -> MpRect {
    let avail_w = lay.content.w - MP_CONTENT_PAD * 2;
    let cols = (avail_w / (MP_VIDEO_TILE_W + MP_GRID_GAP)).max(1);
    let col = tile_index as i32 % cols;
    let row = tile_index as i32 / cols;
    let x = lay.content.x + MP_CONTENT_PAD + col * (MP_VIDEO_TILE_W + MP_GRID_GAP);
    let y = lay.content.y + 12 + row * (MP_VIDEO_TILE_H + MP_GRID_GAP) - scroll_y;
    MpRect::new(x, y, MP_VIDEO_TILE_W, MP_VIDEO_TILE_H)
}

pub const fn mp_home_card_rect(lay: &MpLayout, card_index: u32) -> MpRect {
    let x = lay.content.x + MP_CONTENT_PAD + card_index as i32 * (MP_CARD_W + MP_GRID_GAP);
    let y = lay.content.y + 38;
    MpRect::new(x, y, MP_CARD_W, MP_CARD_H)
}

// ---------------------------------------------------------------------------
// Hit-Testing (1:1 with C11)
// ---------------------------------------------------------------------------

pub fn mp_hit_test(st: &MpState, lay: &MpLayout, px: i32, py: i32) -> u32 {
    if st.properties_open {
        let close_btn = MpRect::new(
            lay.prop_modal.x + lay.prop_modal.w - 78,
            lay.prop_modal.y + lay.prop_modal.h - 38,
            64,
            26,
        );
        return if close_btn.contains(px, py) {
            ID_PROP_CLOSE
        } else {
            0
        };
    }

    if lay.transport.contains(px, py) {
        if lay.seek_track.contains(px, py) {
            return ID_SEEK_BAR;
        }
        if lay.volume_track.contains(px, py) {
            return ID_VOLUME_SLIDER;
        }
        if lay.art_thumb.contains(px, py) {
            return ID_TB_NOW_PLAYING;
        }
        const TB_IDS: [u32; 10] = [
            ID_TB_SHUFFLE,
            ID_TB_PREV,
            ID_TB_PLAY_PAUSE,
            ID_TB_NEXT,
            ID_TB_REPEAT,
            ID_TB_FAVORITE,
            ID_TB_SPEED,
            ID_TB_EQUALIZER,
            ID_TB_MUTE,
            ID_TB_FULLSCREEN,
        ];
        for id in TB_IDS {
            if mp_transport_button_rect(lay, id).contains(px, py) {
                return id;
            }
        }
        return 0;
    }

    if st.eq_drawer_open && lay.eq_drawer.contains(px, py) {
        let close_btn = MpRect::new(lay.eq_drawer.x + lay.eq_drawer.w - 34, lay.eq_drawer.y + 10, 24, 24);
        if close_btn.contains(px, py) {
            return ID_EQ_CLOSE;
        }
        let tog_btn = MpRect::new(lay.eq_drawer.x + 14, lay.eq_drawer.y + 44, 90, 26);
        if tog_btn.contains(px, py) {
            return ID_EQ_TOGGLE;
        }
        let rst_btn = MpRect::new(lay.eq_drawer.x + 114, lay.eq_drawer.y + 44, 68, 26);
        if rst_btn.contains(px, py) {
            return ID_EQ_RESET;
        }
        const PRESET_IDS: [u32; 5] = [
            ID_EQ_PRESET_FLAT,
            ID_EQ_PRESET_ROCK,
            ID_EQ_PRESET_POP,
            ID_EQ_PRESET_JAZZ,
            ID_EQ_PRESET_BASS,
        ];
        for (i, &id) in PRESET_IDS.iter().enumerate() {
            let pb = MpRect::new(lay.eq_drawer.x + 14 + i as i32 * 46, lay.eq_drawer.y + 80, 42, 24);
            if pb.contains(px, py) {
                return id;
            }
        }
        for b in 0..MP_EQ_BANDS {
            let bx = lay.eq_drawer.x + 18 + b as i32 * 46;
            let inc_r = MpRect::new(bx, lay.eq_drawer.y + 118, 36, 22);
            let dec_r = MpRect::new(bx, lay.eq_drawer.y + 236, 36, 22);
            if inc_r.contains(px, py) {
                return ID_EQ_BAND_INC_BASE + b as u32;
            }
            if dec_r.contains(px, py) {
                return ID_EQ_BAND_DEC_BASE + b as u32;
            }
        }
        return 0;
    }

    if !st.now_playing_open && lay.sidebar.contains(px, py) {
        const NAV_IDS: [u32; 7] = [
            ID_NAV_TOGGLE,
            ID_NAV_HOME,
            ID_NAV_MUSIC,
            ID_NAV_VIDEO,
            ID_NAV_QUEUE,
            ID_NAV_PLAYLISTS,
            ID_NAV_SETTINGS,
        ];
        for (i, &id) in NAV_IDS.iter().enumerate() {
            if mp_sidebar_item_rect(lay, i as u32).contains(px, py) {
                return id;
            }
        }
        return 0;
    }

    if lay.header.contains(px, py) {
        let theme_btn = MpRect::new(lay.header.x + lay.header.w - 84, lay.header.y + 12, 70, 28);
        if theme_btn.contains(px, py) {
            return ID_ACT_THEME_TOGGLE;
        }
        let prop_btn = MpRect::new(lay.header.x + lay.header.w - 166, lay.header.y + 12, 74, 28);
        if prop_btn.contains(px, py) {
            return ID_ACT_PROPERTIES;
        }
        if st.now_playing_open {
            let back_btn = MpRect::new(lay.header.x + 14, lay.header.y + 8, 72, 28);
            if back_btn.contains(px, py) {
                return ID_TB_NOW_PLAYING;
            }
            return 0;
        }
        if st.section == MpSection::Music {
            let play_all = MpRect::new(lay.header.x + 170, lay.header.y + 12, 76, 28);
            let shuf_all = MpRect::new(lay.header.x + 254, lay.header.y + 12, 86, 28);
            if play_all.contains(px, py) {
                return ID_ACT_PLAY_ALL;
            }
            if shuf_all.contains(px, py) {
                return ID_ACT_SHUFFLE_ALL;
            }
        } else if st.section == MpSection::Queue {
            let clr = MpRect::new(lay.header.x + 170, lay.header.y + 12, 86, 28);
            let rst = MpRect::new(lay.header.x + 264, lay.header.y + 12, 92, 28);
            if clr.contains(px, py) {
                return ID_QUEUE_CLEAR;
            }
            if rst.contains(px, py) {
                return ID_QUEUE_RESTORE;
            }
        }
        return 0;
    }

    if lay.content.contains(px, py) && !st.now_playing_open {
        match st.section {
            MpSection::Home => {
                for i in 0..4usize.min(st.tracks.len()) {
                    if mp_home_card_rect(lay, i as u32).contains(px, py) {
                        return ID_RECENT_ITEM_BASE + i as u32;
                    }
                }
            }
            MpSection::Music => {
                const SUB_IDS: [u32; 3] = [ID_SUBTAB_SONGS, ID_SUBTAB_ALBUMS, ID_SUBTAB_ARTISTS];
                for (t, &id) in SUB_IDS.iter().enumerate() {
                    let tr = MpRect::new(
                        lay.content.x + MP_CONTENT_PAD + t as i32 * 88,
                        lay.content.y + 4,
                        80,
                        26,
                    );
                    if tr.contains(px, py) {
                        return id;
                    }
                }
                for i in 0..st.tracks.len() {
                    if mp_track_row_rect(lay, i as u32, st.scroll_y - 32).contains(px, py) {
                        return ID_TRACK_ITEM_BASE + i as u32;
                    }
                }
            }
            MpSection::Video => {
                for i in 0..st.videos.len() {
                    if mp_video_tile_rect(lay, i as u32, st.scroll_y).contains(px, py) {
                        return ID_VIDEO_ITEM_BASE + i as u32;
                    }
                }
            }
            MpSection::Queue => {
                for i in 0..st.queue.len() {
                    if mp_track_row_rect(lay, i as u32, st.scroll_y).contains(px, py) {
                        return ID_QUEUE_ITEM_BASE + i as u32;
                    }
                }
            }
            MpSection::Playlists => {
                for i in 0..st.playlists.len() {
                    let pr = MpRect::new(
                        lay.content.x + MP_CONTENT_PAD + i as i32 * 184,
                        lay.content.y + 12,
                        170,
                        92,
                    );
                    if pr.contains(px, py) {
                        return ID_PLAYLIST_ITEM_BASE + i as u32;
                    }
                }
            }
            MpSection::Settings => {
                let dark_r = MpRect::new(lay.content.x + 24, lay.content.y + 48, 130, 30);
                let light_r = MpRect::new(lay.content.x + 166, lay.content.y + 48, 130, 30);
                let vis_r = MpRect::new(lay.content.x + 24, lay.content.y + 98, 220, 28);
                let auto_r = MpRect::new(lay.content.x + 24, lay.content.y + 136, 220, 28);
                if dark_r.contains(px, py) {
                    return ID_SET_THEME_DARK;
                }
                if light_r.contains(px, py) {
                    return ID_SET_THEME_LIGHT;
                }
                if vis_r.contains(px, py) {
                    return ID_SET_VISUALIZER;
                }
                if auto_r.contains(px, py) {
                    return ID_SET_AUTOPLAY;
                }
            }
        }
    }

    0
}

// ---------------------------------------------------------------------------
// Command Dispatch & WndProc (1:1 with C11)
// ---------------------------------------------------------------------------

pub fn mp_dispatch_command(st: &mut MpState, cmd_id: u32) -> bool {
    if cmd_id >= ID_TRACK_ITEM_BASE && cmd_id < ID_TRACK_ITEM_BASE + st.tracks.len() as u32 {
        mp_play_track(st, cmd_id - ID_TRACK_ITEM_BASE);
        return true;
    }
    if cmd_id >= ID_RECENT_ITEM_BASE && cmd_id < ID_RECENT_ITEM_BASE + st.tracks.len() as u32 {
        mp_play_track(st, cmd_id - ID_RECENT_ITEM_BASE);
        return true;
    }
    if cmd_id >= ID_VIDEO_ITEM_BASE && cmd_id < ID_VIDEO_ITEM_BASE + st.videos.len() as u32 {
        mp_play_video(st, cmd_id - ID_VIDEO_ITEM_BASE);
        return true;
    }
    if cmd_id >= ID_QUEUE_ITEM_BASE && cmd_id < ID_QUEUE_ITEM_BASE + st.queue.len() as u32 {
        st.playing_video = false;
        st.queue_pos = cmd_id - ID_QUEUE_ITEM_BASE;
        st.position_ms = 0;
        st.is_playing = true;
        return true;
    }
    if cmd_id >= ID_PLAYLIST_ITEM_BASE && cmd_id < ID_PLAYLIST_ITEM_BASE + st.playlists.len() as u32 {
        mp_load_playlist_to_queue(st, cmd_id - ID_PLAYLIST_ITEM_BASE, true);
        return true;
    }
    if cmd_id >= ID_EQ_BAND_INC_BASE && cmd_id < ID_EQ_BAND_INC_BASE + MP_EQ_BANDS as u32 {
        let b = (cmd_id - ID_EQ_BAND_INC_BASE) as usize;
        st.eq_bands[b] = mp_clamp_i32(st.eq_bands[b] + 2, MP_EQ_DB_MIN, MP_EQ_DB_MAX);
        st.eq_preset = MpEqPreset::Custom;
        return true;
    }
    if cmd_id >= ID_EQ_BAND_DEC_BASE && cmd_id < ID_EQ_BAND_DEC_BASE + MP_EQ_BANDS as u32 {
        let b = (cmd_id - ID_EQ_BAND_DEC_BASE) as usize;
        st.eq_bands[b] = mp_clamp_i32(st.eq_bands[b] - 2, MP_EQ_DB_MIN, MP_EQ_DB_MAX);
        st.eq_preset = MpEqPreset::Custom;
        return true;
    }

    match cmd_id {
        ID_NAV_TOGGLE => {
            st.sidebar_expanded = !st.sidebar_expanded;
            true
        }
        ID_NAV_HOME => {
            st.section = MpSection::Home;
            st.now_playing_open = false;
            st.scroll_y = 0;
            true
        }
        ID_NAV_MUSIC => {
            st.section = MpSection::Music;
            st.now_playing_open = false;
            st.scroll_y = 0;
            true
        }
        ID_NAV_VIDEO => {
            st.section = MpSection::Video;
            st.now_playing_open = false;
            st.scroll_y = 0;
            true
        }
        ID_NAV_QUEUE => {
            st.section = MpSection::Queue;
            st.now_playing_open = false;
            st.scroll_y = 0;
            true
        }
        ID_NAV_PLAYLISTS => {
            st.section = MpSection::Playlists;
            st.now_playing_open = false;
            st.scroll_y = 0;
            true
        }
        ID_NAV_SETTINGS => {
            st.section = MpSection::Settings;
            st.now_playing_open = false;
            st.scroll_y = 0;
            true
        }

        ID_SUBTAB_SONGS => {
            st.music_subtab = MpMusicSubTab::Songs;
            true
        }
        ID_SUBTAB_ALBUMS => {
            st.music_subtab = MpMusicSubTab::Albums;
            true
        }
        ID_SUBTAB_ARTISTS => {
            st.music_subtab = MpMusicSubTab::Artists;
            true
        }

        ID_ACT_PLAY_ALL => {
            mp_restore_all_to_queue(st);
            st.is_playing = !st.queue.is_empty();
            true
        }
        ID_ACT_SHUFFLE_ALL => {
            mp_restore_all_to_queue(st);
            st.shuffle = true;
            st.is_playing = !st.queue.is_empty();
            true
        }
        ID_ACT_THEME_TOGGLE => {
            st.theme = if st.theme == MpTheme::Dark {
                MpTheme::Light
            } else {
                MpTheme::Dark
            };
            true
        }
        ID_ACT_PROPERTIES => {
            st.properties_open = !st.properties_open;
            true
        }
        ID_PROP_CLOSE => {
            st.properties_open = false;
            true
        }
        ID_QUEUE_CLEAR => {
            st.queue.clear();
            st.queue_pos = 0;
            st.is_playing = false;
            st.position_ms = 0;
            true
        }
        ID_QUEUE_RESTORE => {
            mp_restore_all_to_queue(st);
            true
        }

        ID_TB_NOW_PLAYING | ID_TB_FULLSCREEN => {
            st.now_playing_open = !st.now_playing_open;
            true
        }
        ID_TB_FAVORITE => {
            if let Some(tidx) = mp_active_track_index(st) {
                st.tracks[tidx].favorite = !st.tracks[tidx].favorite;
                true
            } else {
                false
            }
        }
        ID_TB_SHUFFLE => {
            st.shuffle = !st.shuffle;
            true
        }
        ID_TB_PREV => {
            mp_prev_track(st);
            true
        }
        ID_TB_PLAY_PAUSE => {
            if !st.playing_video && st.queue.is_empty() && !st.tracks.is_empty() {
                mp_restore_all_to_queue(st);
            }
            st.is_playing = !st.is_playing;
            true
        }
        ID_TB_NEXT => {
            mp_next_track(st);
            true
        }
        ID_TB_REPEAT => {
            st.repeat_mode = match st.repeat_mode {
                MpRepeatMode::Off => MpRepeatMode::All,
                MpRepeatMode::All => MpRepeatMode::One,
                MpRepeatMode::One => MpRepeatMode::Off,
            };
            true
        }
        ID_TB_SPEED => {
            st.speed_index = (st.speed_index + 1) % 5;
            true
        }
        ID_TB_EQUALIZER => {
            st.eq_drawer_open = !st.eq_drawer_open;
            true
        }
        ID_TB_MUTE => {
            st.muted = !st.muted;
            true
        }

        ID_EQ_TOGGLE => {
            st.eq_enabled = !st.eq_enabled;
            true
        }
        ID_EQ_PRESET_FLAT => {
            mp_apply_eq_preset(st, MpEqPreset::Flat);
            true
        }
        ID_EQ_PRESET_ROCK => {
            mp_apply_eq_preset(st, MpEqPreset::Rock);
            true
        }
        ID_EQ_PRESET_POP => {
            mp_apply_eq_preset(st, MpEqPreset::Pop);
            true
        }
        ID_EQ_PRESET_JAZZ => {
            mp_apply_eq_preset(st, MpEqPreset::Jazz);
            true
        }
        ID_EQ_PRESET_BASS => {
            mp_apply_eq_preset(st, MpEqPreset::Bass);
            true
        }
        ID_EQ_RESET => {
            mp_apply_eq_preset(st, MpEqPreset::Flat);
            true
        }
        ID_EQ_CLOSE => {
            st.eq_drawer_open = false;
            true
        }

        ID_SET_THEME_DARK => {
            st.theme = MpTheme::Dark;
            true
        }
        ID_SET_THEME_LIGHT => {
            st.theme = MpTheme::Light;
            true
        }
        ID_SET_VISUALIZER => {
            st.show_visualizer = !st.show_visualizer;
            true
        }
        ID_SET_AUTOPLAY => {
            st.autoplay_next = !st.autoplay_next;
            true
        }
        ID_SET_CLOSE => {
            st.section = MpSection::Home;
            true
        }

        _ => false,
    }
}

pub fn mp_wnd_proc(
    st: &mut MpState,
    msg: u32,
    wparam: usize,
    lparam: isize,
    width: i32,
    height: i32,
) -> isize {
    let lay = mp_compute_layout(st, width, height);

    match msg {
        WM_COMMAND => i32::from(mp_dispatch_command(st, (wparam & 0xFFFF) as u32)) as isize,
        WM_TIMER => {
            let delta = if wparam > 0 { wparam as u32 } else { 100 };
            mp_tick(st, delta);
            1
        }
        WM_LBUTTONDOWN => {
            let px = (lparam & 0xFFFF) as i16 as i32;
            let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            let hit = mp_hit_test(st, &lay, px, py);
            if hit == ID_SEEK_BAR {
                mp_seek_to_pixel(st, lay.seek_track, px);
                return 1;
            }
            if hit == ID_VOLUME_SLIDER {
                mp_set_volume_from_pixel(st, lay.volume_track, px);
                return 1;
            }
            if hit != 0 {
                return i32::from(mp_dispatch_command(st, hit)) as isize;
            }
            0
        }
        WM_MOUSEWHEEL => {
            let delta = ((wparam >> 16) & 0xFFFF) as i16;
            let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
            if py >= lay.transport.y {
                let step = if delta > 0 { MP_VOLUME_STEP } else { -MP_VOLUME_STEP };
                st.volume = mp_clamp_i32(st.volume + step, MP_VOLUME_MIN, MP_VOLUME_MAX);
                if st.volume > 0 {
                    st.muted = false;
                }
            } else {
                st.scroll_y = mp_clamp_i32(st.scroll_y - if delta > 0 { 44 } else { -44 }, 0, 480);
            }
            1
        }
        WM_KEYDOWN => match wparam as u32 {
            VK_SPACE | VK_MEDIA_PLAY_PAUSE | VK_KEY_P => {
                i32::from(mp_dispatch_command(st, ID_TB_PLAY_PAUSE)) as isize
            }
            VK_MEDIA_NEXT_TRACK => i32::from(mp_dispatch_command(st, ID_TB_NEXT)) as isize,
            VK_MEDIA_PREV_TRACK => i32::from(mp_dispatch_command(st, ID_TB_PREV)) as isize,
            VK_MEDIA_STOP => {
                st.is_playing = false;
                st.position_ms = 0;
                1
            }
            VK_LEFT => {
                mp_seek_relative(st, -MP_SEEK_STEP_MS);
                1
            }
            VK_RIGHT => {
                mp_seek_relative(st, MP_SEEK_STEP_MS);
                1
            }
            VK_UP => {
                st.volume = mp_clamp_i32(st.volume + MP_VOLUME_STEP, MP_VOLUME_MIN, MP_VOLUME_MAX);
                if st.volume > 0 {
                    st.muted = false;
                }
                1
            }
            VK_DOWN => {
                st.volume = mp_clamp_i32(st.volume - MP_VOLUME_STEP, MP_VOLUME_MIN, MP_VOLUME_MAX);
                1
            }
            VK_KEY_M => i32::from(mp_dispatch_command(st, ID_TB_MUTE)) as isize,
            VK_KEY_H => i32::from(mp_dispatch_command(st, ID_TB_SHUFFLE)) as isize,
            VK_KEY_R => i32::from(mp_dispatch_command(st, ID_TB_REPEAT)) as isize,
            VK_KEY_E => i32::from(mp_dispatch_command(st, ID_TB_EQUALIZER)) as isize,
            VK_KEY_Q => i32::from(mp_dispatch_command(st, ID_NAV_QUEUE)) as isize,
            VK_F11 => i32::from(mp_dispatch_command(st, ID_TB_FULLSCREEN)) as isize,
            VK_ESCAPE => {
                if st.properties_open {
                    st.properties_open = false;
                    return 1;
                }
                if st.eq_drawer_open {
                    st.eq_drawer_open = false;
                    return 1;
                }
                if st.now_playing_open {
                    st.now_playing_open = false;
                    return 1;
                }
                0
            }
            _ => 0,
        },
        _ => 0,
    }
}

// ---------------------------------------------------------------------------
// Ergonomic Methods & Windows 11 Mica / Fluent RGBA32 Renderer
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct MpPalette {
    mica_bg: [u8; 4],
    mica_sidebar_top: [u8; 4],
    mica_sidebar_bot: [u8; 4],
    surface: [u8; 4],
    card: [u8; 4],
    card_active: [u8; 4],
    transport_bg: [u8; 4],
    border: [u8; 4],
    text: [u8; 4],
    text_muted: [u8; 4],
    accent: [u8; 4],
    accent_text: [u8; 4],
    slider_bg: [u8; 4],
}

impl MpTheme {
    const fn palette(self) -> MpPalette {
        match self {
            MpTheme::Dark => MpPalette {
                mica_bg: [0x1C, 0x1C, 0x20, 0xFF],
                mica_sidebar_top: [0x20, 0x21, 0x27, 0xFF],
                mica_sidebar_bot: [0x1A, 0x1B, 0x20, 0xFF],
                surface: [0x23, 0x23, 0x29, 0xFF],
                card: [0x2B, 0x2B, 0x33, 0xFF],
                card_active: [0x35, 0x35, 0x42, 0xFF],
                transport_bg: [0x24, 0x24, 0x2B, 0xFF],
                border: [0x3B, 0x3B, 0x46, 0xFF],
                text: [0xF5, 0xF5, 0xF8, 0xFF],
                text_muted: [0xA4, 0xA6, 0xB3, 0xFF],
                accent: [0xF9, 0x73, 0x16, 0xFF], // Windows 11 Media Player signature warm orange
                accent_text: [0x10, 0x10, 0x12, 0xFF],
                slider_bg: [0x45, 0x45, 0x52, 0xFF],
            },
            MpTheme::Light => MpPalette {
                mica_bg: [0xF3, 0xF4, 0xF7, 0xFF],
                mica_sidebar_top: [0xEC, 0xEF, 0xF5, 0xFF],
                mica_sidebar_bot: [0xE6, 0xEA, 0xF2, 0xFF],
                surface: [0xFA, 0xFA, 0xFC, 0xFF],
                card: [0xFF, 0xFF, 0xFF, 0xFF],
                card_active: [0xFD, 0xED, 0xE2, 0xFF],
                transport_bg: [0xF8, 0xF8, 0xFB, 0xFF],
                border: [0xD6, 0xD8, 0xE0, 0xFF],
                text: [0x18, 0x19, 0x1E, 0xFF],
                text_muted: [0x5E, 0x61, 0x6D, 0xFF],
                accent: [0xD9, 0x5A, 0x0B, 0xFF],
                accent_text: [0xFF, 0xFF, 0xFF, 0xFF],
                slider_bg: [0xCE, 0xD0, 0xDA, 0xFF],
            },
        }
    }
}

fn rgb24_to_rgba(c: u32) -> [u8; 4] {
    [((c >> 16) & 0xFF) as u8, ((c >> 8) & 0xFF) as u8, (c & 0xFF) as u8, 0xFF]
}

fn lerp_rgba(a: [u8; 4], b: [u8; 4], num: i32, den: i32) -> [u8; 4] {
    let den = den.max(1);
    let t = num.clamp(0, den);
    let inv = den - t;
    [
        ((a[0] as i32 * inv + b[0] as i32 * t) / den) as u8,
        ((a[1] as i32 * inv + b[1] as i32 * t) / den) as u8,
        ((a[2] as i32 * inv + b[2] as i32 * t) / den) as u8,
        0xFF,
    ]
}

fn fill_rect_rgba(buf: &mut [u8], stride: usize, height: usize, r: MpRect, color: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 || stride == 0 || height == 0 {
        return;
    }
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).min(stride as i32).max(0) as usize;
    let y1 = (r.y + r.h).min(height as i32).max(0) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for y in y0..y1 {
        let row = y * stride * 4;
        for x in x0..x1 {
            let idx = row + x * 4;
            if color[3] == 0xFF {
                buf[idx..idx + 4].copy_from_slice(&color);
            } else {
                let a = color[3] as u32;
                let inv = 255 - a;
                buf[idx] = ((color[0] as u32 * a + buf[idx] as u32 * inv) / 255) as u8;
                buf[idx + 1] = ((color[1] as u32 * a + buf[idx + 1] as u32 * inv) / 255) as u8;
                buf[idx + 2] = ((color[2] as u32 * a + buf[idx + 2] as u32 * inv) / 255) as u8;
                buf[idx + 3] = 0xFF;
            }
        }
    }
}

fn fill_vgrad_rgba(
    buf: &mut [u8],
    stride: usize,
    height: usize,
    r: MpRect,
    top: [u8; 4],
    bot: [u8; 4],
) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    for dy in 0..r.h {
        let c = lerp_rgba(top, bot, dy, r.h - 1);
        fill_rect_rgba(buf, stride, height, MpRect::new(r.x, r.y + dy, r.w, 1), c);
    }
}

fn stroke_rect_rgba(buf: &mut [u8], stride: usize, height: usize, r: MpRect, t: i32, color: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 || t <= 0 {
        return;
    }
    fill_rect_rgba(buf, stride, height, MpRect::new(r.x, r.y, r.w, t), color);
    fill_rect_rgba(buf, stride, height, MpRect::new(r.x, r.y + r.h - t, r.w, t), color);
    fill_rect_rgba(buf, stride, height, MpRect::new(r.x, r.y, t, r.h), color);
    fill_rect_rgba(buf, stride, height, MpRect::new(r.x + r.w - t, r.y, t, r.h), color);
}

fn draw_album_art(
    buf: &mut [u8],
    stride: usize,
    height: usize,
    r: MpRect,
    color_a: u32,
    color_b: u32,
    pattern: u8,
) {
    let ca = rgb24_to_rgba(color_a);
    let cb = rgb24_to_rgba(color_b);
    fill_vgrad_rgba(buf, stride, height, r, ca, cb);
    let inner = MpRect::new(
        r.x + r.w / 5,
        r.y + r.h / 5,
        (r.w * 3) / 5,
        (r.h * 3) / 5,
    );
    match pattern % 4 {
        0 => {
            stroke_rect_rgba(buf, stride, height, inner, 2, [0xFF, 0xFF, 0xFF, 0x88]);
            let core = MpRect::new(r.x + r.w / 3, r.y + r.h / 3, r.w / 3, r.h / 3);
            fill_rect_rgba(buf, stride, height, core, [0xFF, 0xFF, 0xFF, 0x44]);
        }
        1 => {
            for k in 0..4 {
                let sy = r.y + (r.h * (k + 1)) / 5;
                fill_rect_rgba(buf, stride, height, MpRect::new(r.x + 6, sy, r.w - 12, 2), [0xFF, 0xFF, 0xFF, 0x66]);
            }
        }
        2 => {
            fill_rect_rgba(buf, stride, height, inner, [0x10, 0x10, 0x18, 0x55]);
            stroke_rect_rgba(buf, stride, height, inner, 2, [0xFF, 0xFF, 0xFF, 0xAA]);
        }
        _ => {
            let diag = MpRect::new(r.x + r.w / 6, r.y + r.h / 2 - 4, (r.w * 2) / 3, 8);
            fill_rect_rgba(buf, stride, height, diag, [0xFF, 0xFF, 0xFF, 0x77]);
        }
    }
    stroke_rect_rgba(buf, stride, height, r, 1, [0xFF, 0xFF, 0xFF, 0x30]);
}

impl MpState {
    pub fn new() -> Self {
        mp_init()
    }

    pub fn compute_layout(&self, width: i32, height: i32) -> MpLayout {
        mp_compute_layout(self, width, height)
    }

    pub fn dispatch_command(&mut self, cmd_id: u32) -> bool {
        mp_dispatch_command(self, cmd_id)
    }

    pub fn wnd_proc(
        &mut self,
        msg: u32,
        wparam: usize,
        lparam: isize,
        width: i32,
        height: i32,
    ) -> isize {
        mp_wnd_proc(self, msg, wparam, lparam, width, height)
    }

    pub fn render_rgba32(&self, width: usize, height: usize) -> Vec<u8> {
        let w = width.max(1);
        let h = height.max(1);
        let mut buf = vec![0u8; w * h * 4];
        let pal = self.theme.palette();
        let lay = self.compute_layout(w as i32, h as i32);

        // Background Mica fill
        fill_rect_rgba(&mut buf, w, h, MpRect::new(0, 0, w as i32, h as i32), pal.mica_bg);

        // Titlebar
        fill_rect_rgba(&mut buf, w, h, lay.titlebar, pal.mica_sidebar_top);
        let title_str = if self.now_playing_open {
            "Media Player - Now Playing"
        } else {
            "Media Player"
        };
        draw_text_rgba32(
            &mut buf,
            w,
            14,
            9,
            title_str,
            pal.text,
            TextStyle::regular(12.0),
            lay.titlebar.w - 20,
        );
        fill_rect_rgba(
            &mut buf,
            w,
            h,
            MpRect::new(0, lay.titlebar.y + lay.titlebar.h - 1, lay.titlebar.w, 1),
            pal.border,
        );

        // Mica Sidebar
        if lay.sidebar.w > 0 {
            fill_vgrad_rgba(&mut buf, w, h, lay.sidebar, pal.mica_sidebar_top, pal.mica_sidebar_bot);
            fill_rect_rgba(
                &mut buf,
                w,
                h,
                MpRect::new(lay.sidebar.x + lay.sidebar.w - 1, lay.sidebar.y, 1, lay.sidebar.h),
                pal.border,
            );
            let nav_items: [(u32, &str, &str, Option<MpSection>); 7] = [
                (ID_NAV_TOGGLE, "=", "=", None),
                (ID_NAV_HOME, "H", "Home", Some(MpSection::Home)),
                (ID_NAV_MUSIC, "M", "Music library", Some(MpSection::Music)),
                (ID_NAV_VIDEO, "V", "Video library", Some(MpSection::Video)),
                (ID_NAV_QUEUE, "Q", "Play queue", Some(MpSection::Queue)),
                (ID_NAV_PLAYLISTS, "P", "Playlists", Some(MpSection::Playlists)),
                (ID_NAV_SETTINGS, "S", "Settings", Some(MpSection::Settings)),
            ];
            for (idx, &(_, glyph, label, sec_opt)) in nav_items.iter().enumerate() {
                let r = mp_sidebar_item_rect(&lay, idx as u32);
                let active = sec_opt.is_some_and(|s| s == self.section);
                if active {
                    fill_rect_rgba(&mut buf, w, h, r, pal.card_active);
                    fill_rect_rgba(&mut buf, w, h, MpRect::new(r.x, r.y + 8, 3, r.h - 16), pal.accent);
                } else if idx == 0 {
                    fill_rect_rgba(&mut buf, w, h, r, pal.card);
                }
                let txt = if self.sidebar_expanded && idx != 0 {
                    label
                } else {
                    glyph
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    r.x + 12,
                    r.y + 11,
                    txt,
                    if active { pal.text } else { pal.text_muted },
                    TextStyle::regular(12.0),
                    r.x + r.w - 6,
                );
            }
        }

        // Header bar
        fill_rect_rgba(&mut buf, w, h, lay.header, pal.surface);
        let heading = if self.now_playing_open {
            "Now Playing"
        } else {
            match self.section {
                MpSection::Home => "Home",
                MpSection::Music => "Music",
                MpSection::Video => "Videos",
                MpSection::Queue => "Play queue",
                MpSection::Playlists => "Playlists",
                MpSection::Settings => "Settings",
            }
        };
        let heading_x = if self.now_playing_open {
            lay.header.x + 98
        } else {
            lay.header.x + MP_CONTENT_PAD
        };
        draw_theme_text_rgba32(
            &mut buf,
            w,
            ThemeEra::Win11WinUi3,
            ControlState::Normal,
            heading_x,
            lay.header.y + 16,
            heading,
            Some(pal.text),
            lay.header.x + lay.header.w - 180,
        );

        if self.now_playing_open {
            let back_btn = MpRect::new(lay.header.x + 14, lay.header.y + 8, 72, 28);
            fill_rect_rgba(&mut buf, w, h, back_btn, pal.card);
            stroke_rect_rgba(&mut buf, w, h, back_btn, 1, pal.border);
            draw_text_rgba32(&mut buf, w, back_btn.x + 14, back_btn.y + 8, "< Back", pal.text, TextStyle::regular(11.0), back_btn.x + back_btn.w - 4);
        } else if self.section == MpSection::Music {
            let play_all = MpRect::new(lay.header.x + 170, lay.header.y + 12, 76, 28);
            let shuf_all = MpRect::new(lay.header.x + 254, lay.header.y + 12, 86, 28);
            fill_rect_rgba(&mut buf, w, h, play_all, pal.accent);
            draw_text_rgba32(&mut buf, w, play_all.x + 12, play_all.y + 8, "Play all", pal.accent_text, TextStyle::regular(11.0), play_all.x + play_all.w - 4);
            fill_rect_rgba(&mut buf, w, h, shuf_all, pal.card);
            stroke_rect_rgba(&mut buf, w, h, shuf_all, 1, pal.border);
            draw_text_rgba32(&mut buf, w, shuf_all.x + 10, shuf_all.y + 8, "Shuffle all", pal.text, TextStyle::regular(11.0), shuf_all.x + shuf_all.w - 4);
        } else if self.section == MpSection::Queue {
            let clr = MpRect::new(lay.header.x + 170, lay.header.y + 12, 86, 28);
            let rst = MpRect::new(lay.header.x + 264, lay.header.y + 12, 92, 28);
            fill_rect_rgba(&mut buf, w, h, clr, pal.card);
            stroke_rect_rgba(&mut buf, w, h, clr, 1, pal.border);
            draw_text_rgba32(&mut buf, w, clr.x + 10, clr.y + 8, "Clear queue", pal.text, TextStyle::regular(11.0), clr.x + clr.w - 4);
            fill_rect_rgba(&mut buf, w, h, rst, pal.card);
            stroke_rect_rgba(&mut buf, w, h, rst, 1, pal.border);
            draw_text_rgba32(&mut buf, w, rst.x + 10, rst.y + 8, "Restore all", pal.text, TextStyle::regular(11.0), rst.x + rst.w - 4);
        }

        // Properties & Theme buttons in header right
        let prop_btn = MpRect::new(lay.header.x + lay.header.w - 166, lay.header.y + 12, 74, 28);
        let theme_btn = MpRect::new(lay.header.x + lay.header.w - 84, lay.header.y + 12, 70, 28);
        for (btn, lbl) in [
            (prop_btn, "Info"),
            (theme_btn, if self.theme == MpTheme::Dark { "Light" } else { "Dark" }),
        ] {
            if self.theme == MpTheme::Light {
                draw_theme_background_rgba32(
                    &mut buf,
                    w,
                    h,
                    ThemeEra::Win11WinUi3,
                    ThemePart::Button,
                    ControlState::Normal,
                    btn.to_theme_rect(),
                    Some(lbl),
                    0,
                );
            } else {
                fill_rect_rgba(&mut buf, w, h, btn, pal.card);
                stroke_rect_rgba(&mut buf, w, h, btn, 1, pal.border);
                draw_text_rgba32(&mut buf, w, btn.x + 16, btn.y + 8, lbl, pal.text, TextStyle::regular(11.0), btn.x + btn.w - 4);
            }
        }

        // Main Content Area
        if self.now_playing_open {
            self.render_now_playing(&mut buf, w, h, &lay, &pal);
        } else {
            match self.section {
                MpSection::Home => self.render_home(&mut buf, w, h, &lay, &pal),
                MpSection::Music => self.render_music(&mut buf, w, h, &lay, &pal),
                MpSection::Video => self.render_video(&mut buf, w, h, &lay, &pal),
                MpSection::Queue => self.render_queue(&mut buf, w, h, &lay, &pal),
                MpSection::Playlists => self.render_playlists(&mut buf, w, h, &lay, &pal),
                MpSection::Settings => self.render_settings(&mut buf, w, h, &lay, &pal),
            }
        }

        // Equalizer Drawer
        if lay.eq_drawer.w > 0 {
            self.render_eq_drawer(&mut buf, w, h, &lay, &pal);
        }

        // Bottom Transport Bar
        self.render_transport(&mut buf, w, h, &lay, &pal);

        // Properties Modal Overlay
        if self.properties_open {
            self.render_properties_modal(&mut buf, w, h, &lay, &pal);
        }

        buf
    }

    fn render_home(&self, buf: &mut [u8], w: usize, h: usize, lay: &MpLayout, pal: &MpPalette) {
        draw_text_rgba32(
            buf,
            w,
            lay.content.x + MP_CONTENT_PAD,
            lay.content.y + 12,
            "Recent media",
            pal.text,
            TextStyle::regular(13.0),
            lay.content.x + lay.content.w - 12,
        );
        let active_idx = mp_active_track_index(self);
        for (i, tr) in self.tracks.iter().take(4).enumerate() {
            let cr = mp_home_card_rect(lay, i as u32);
            if cr.x + cr.w > lay.content.x + lay.content.w {
                break;
            }
            let is_cur = active_idx == Some(i);
            fill_rect_rgba(buf, w, h, cr, if is_cur { pal.card_active } else { pal.card });
            stroke_rect_rgba(buf, w, h, cr, 1, if is_cur { pal.accent } else { pal.border });
            let art_r = MpRect::new(cr.x + 12, cr.y + 12, cr.w - 24, 116);
            draw_album_art(buf, w, h, art_r, tr.art_color_a, tr.art_color_b, tr.art_pattern);
            draw_text_rgba32(buf, w, cr.x + 12, cr.y + 138, tr.title, pal.text, TextStyle::regular(12.0), cr.x + cr.w - 8);
            draw_text_rgba32(buf, w, cr.x + 12, cr.y + 158, tr.artist, pal.text_muted, TextStyle::regular(10.0), cr.x + cr.w - 8);
        }

        let pl_y = lay.content.y + 252;
        if pl_y + 70 < lay.content.y + lay.content.h {
            draw_text_rgba32(
                buf,
                w,
                lay.content.x + MP_CONTENT_PAD,
                pl_y,
                "Pinned playlists",
                pal.text,
                TextStyle::regular(13.0),
                lay.content.x + lay.content.w - 12,
            );
            for (i, pl) in self.playlists.iter().enumerate() {
                let pr = MpRect::new(lay.content.x + MP_CONTENT_PAD + i as i32 * 184, pl_y + 24, 170, 62);
                if pr.x + pr.w > lay.content.x + lay.content.w {
                    break;
                }
                fill_rect_rgba(buf, w, h, pr, pal.card);
                fill_rect_rgba(buf, w, h, MpRect::new(pr.x, pr.y, 6, pr.h), rgb24_to_rgba(pl.accent_color));
                stroke_rect_rgba(buf, w, h, pr, 1, pal.border);
                draw_text_rgba32(buf, w, pr.x + 14, pr.y + 14, pl.name, pal.text, TextStyle::regular(12.0), pr.x + pr.w - 8);
                draw_text_rgba32(buf, w, pr.x + 14, pr.y + 34, pl.subtitle, pal.text_muted, TextStyle::regular(10.0), pr.x + pr.w - 8);
            }
        }
    }

    fn render_music(&self, buf: &mut [u8], w: usize, h: usize, lay: &MpLayout, pal: &MpPalette) {
        let tabs = [
            (MpMusicSubTab::Songs, "Songs"),
            (MpMusicSubTab::Albums, "Albums"),
            (MpMusicSubTab::Artists, "Artists"),
        ];
        for (i, (tab, lbl)) in tabs.iter().enumerate() {
            let tr = MpRect::new(lay.content.x + MP_CONTENT_PAD + i as i32 * 88, lay.content.y + 4, 80, 26);
            let active = self.music_subtab == *tab;
            draw_text_rgba32(buf, w, tr.x + 10, tr.y + 6, lbl, if active { pal.text } else { pal.text_muted }, TextStyle::regular(12.0), tr.x + tr.w - 4);
            if active {
                fill_rect_rgba(buf, w, h, MpRect::new(tr.x + 8, tr.y + tr.h - 3, tr.w - 16, 3), pal.accent);
            }
        }

        let active_idx = mp_active_track_index(self);
        for (i, tr) in self.tracks.iter().enumerate() {
            let r = mp_track_row_rect(lay, i as u32, self.scroll_y - 32);
            if r.y + r.h < lay.content.y + 32 || r.y >= lay.content.y + lay.content.h {
                continue;
            }
            let is_cur = active_idx == Some(i);
            fill_rect_rgba(buf, w, h, r, if is_cur { pal.card_active } else { pal.card });
            if is_cur {
                fill_rect_rgba(buf, w, h, MpRect::new(r.x, r.y + 8, 3, r.h - 16), pal.accent);
            }
            let sw = MpRect::new(r.x + 10, r.y + 6, 32, 32);
            draw_album_art(buf, w, h, sw, tr.art_color_a, tr.art_color_b, tr.art_pattern);
            draw_text_rgba32(buf, w, r.x + 52, r.y + 8, tr.title, if is_cur { pal.accent } else { pal.text }, TextStyle::regular(12.0), r.x + r.w / 2);
            let sub = format!("{} - {}", tr.artist, tr.album);
            draw_text_rgba32(buf, w, r.x + 52, r.y + 24, &sub, pal.text_muted, TextStyle::regular(10.0), r.x + r.w - 110);
            let dur = mp_format_time(tr.duration_ms);
            draw_text_rgba32(buf, w, r.x + r.w - 52, r.y + 15, &dur, pal.text_muted, TextStyle::regular(11.0), r.x + r.w - 8);
        }
    }

    fn render_video(&self, buf: &mut [u8], w: usize, h: usize, lay: &MpLayout, pal: &MpPalette) {
        for (i, v) in self.videos.iter().enumerate() {
            let r = mp_video_tile_rect(lay, i as u32, self.scroll_y);
            if r.y + r.h < lay.content.y || r.y >= lay.content.y + lay.content.h {
                continue;
            }
            fill_rect_rgba(buf, w, h, r, pal.card);
            stroke_rect_rgba(buf, w, h, r, 1, pal.border);
            let thumb = MpRect::new(r.x + 8, r.y + 8, r.w - 16, 94);
            fill_vgrad_rgba(buf, w, h, thumb, rgb24_to_rgba(v.thumb_color_a), rgb24_to_rgba(v.thumb_color_b));
            let badge = MpRect::new(thumb.x + thumb.w - 54, thumb.y + 6, 48, 18);
            fill_rect_rgba(buf, w, h, badge, [0x00, 0x00, 0x00, 0xB0]);
            draw_text_rgba32(buf, w, badge.x + 6, badge.y + 4, v.resolution, [0xFF, 0xFF, 0xFF, 0xFF], TextStyle::regular(9.0), badge.x + badge.w - 2);
            draw_text_rgba32(buf, w, r.x + 10, r.y + 108, v.title, pal.text, TextStyle::regular(11.0), r.x + r.w - 8);
            let meta = format!("{} - {}", v.codec, mp_format_time(v.duration_ms));
            draw_text_rgba32(buf, w, r.x + 10, r.y + 126, &meta, pal.text_muted, TextStyle::regular(10.0), r.x + r.w - 8);
        }
    }

    fn render_queue(&self, buf: &mut [u8], w: usize, h: usize, lay: &MpLayout, pal: &MpPalette) {
        if self.queue.is_empty() {
            draw_text_rgba32(
                buf,
                w,
                lay.content.x + MP_CONTENT_PAD,
                lay.content.y + 28,
                "Play queue is empty. Click Restore all or pick a track.",
                pal.text_muted,
                TextStyle::regular(12.0),
                lay.content.x + lay.content.w - 20,
            );
            return;
        }
        for (i, &tidx) in self.queue.iter().enumerate() {
            let Some(tr) = self.tracks.get(tidx as usize) else {
                continue;
            };
            let r = mp_track_row_rect(lay, i as u32, self.scroll_y);
            if r.y + r.h < lay.content.y || r.y >= lay.content.y + lay.content.h {
                continue;
            }
            let is_cur = !self.playing_video && self.queue_pos as usize == i;
            fill_rect_rgba(buf, w, h, r, if is_cur { pal.card_active } else { pal.card });
            if is_cur {
                fill_rect_rgba(buf, w, h, MpRect::new(r.x, r.y + 8, 3, r.h - 16), pal.accent);
            }
            let idx_str = format!("{}", i + 1);
            draw_text_rgba32(buf, w, r.x + 12, r.y + 15, &idx_str, pal.text_muted, TextStyle::regular(11.0), r.x + 36);
            draw_text_rgba32(buf, w, r.x + 40, r.y + 8, tr.title, if is_cur { pal.accent } else { pal.text }, TextStyle::regular(12.0), r.x + r.w - 80);
            draw_text_rgba32(buf, w, r.x + 40, r.y + 24, tr.artist, pal.text_muted, TextStyle::regular(10.0), r.x + r.w - 80);
            let dur = mp_format_time(tr.duration_ms);
            draw_text_rgba32(buf, w, r.x + r.w - 52, r.y + 15, &dur, pal.text_muted, TextStyle::regular(11.0), r.x + r.w - 8);
        }
    }

    fn render_playlists(&self, buf: &mut [u8], w: usize, h: usize, lay: &MpLayout, pal: &MpPalette) {
        for (i, pl) in self.playlists.iter().enumerate() {
            let pr = MpRect::new(lay.content.x + MP_CONTENT_PAD + i as i32 * 184, lay.content.y + 12, 170, 92);
            if pr.x + pr.w > lay.content.x + lay.content.w {
                break;
            }
            let selected = self.selected_playlist as usize == i;
            fill_rect_rgba(buf, w, h, pr, if selected { pal.card_active } else { pal.card });
            fill_rect_rgba(buf, w, h, MpRect::new(pr.x, pr.y, pr.w, 6), rgb24_to_rgba(pl.accent_color));
            stroke_rect_rgba(buf, w, h, pr, 1, if selected { pal.accent } else { pal.border });
            draw_text_rgba32(buf, w, pr.x + 12, pr.y + 20, pl.name, pal.text, TextStyle::regular(13.0), pr.x + pr.w - 8);
            draw_text_rgba32(buf, w, pr.x + 12, pr.y + 44, pl.subtitle, pal.text_muted, TextStyle::regular(10.0), pr.x + pr.w - 8);
        }
    }

    fn render_settings(&self, buf: &mut [u8], w: usize, h: usize, lay: &MpLayout, pal: &MpPalette) {
        draw_text_rgba32(buf, w, lay.content.x + 24, lay.content.y + 20, "App theme (Mica)", pal.text, TextStyle::regular(13.0), lay.content.x + lay.content.w - 20);
        let dark_r = MpRect::new(lay.content.x + 24, lay.content.y + 48, 130, 30);
        let light_r = MpRect::new(lay.content.x + 166, lay.content.y + 48, 130, 30);
        for (r, lbl, active) in [
            (dark_r, "Dark Mica", self.theme == MpTheme::Dark),
            (light_r, "Light Mica", self.theme == MpTheme::Light),
        ] {
            fill_rect_rgba(buf, w, h, r, if active { pal.accent } else { pal.card });
            stroke_rect_rgba(buf, w, h, r, 1, pal.border);
            draw_text_rgba32(buf, w, r.x + 18, r.y + 9, lbl, if active { pal.accent_text } else { pal.text }, TextStyle::regular(11.0), r.x + r.w - 6);
        }
        let vis_lbl = if self.show_visualizer { "[x] Now Playing visualizer" } else { "[ ] Now Playing visualizer" };
        let auto_lbl = if self.autoplay_next { "[x] Autoplay next track" } else { "[ ] Autoplay next track" };
        draw_text_rgba32(buf, w, lay.content.x + 24, lay.content.y + 104, vis_lbl, pal.text, TextStyle::regular(12.0), lay.content.x + 300);
        draw_text_rgba32(buf, w, lay.content.x + 24, lay.content.y + 142, auto_lbl, pal.text, TextStyle::regular(12.0), lay.content.x + 300);
        let ver = format!("{} v{}", MP_PE_FILE_NAME, MP_APP_VERSION);
        draw_text_rgba32(buf, w, lay.content.x + 24, lay.content.y + 190, &ver, pal.text_muted, TextStyle::regular(10.0), lay.content.x + 360);
    }

    fn render_now_playing(&self, buf: &mut [u8], w: usize, h: usize, lay: &MpLayout, pal: &MpPalette) {
        let art = lay.now_playing_art;
        if self.playing_video {
            if let Some(v) = self.videos.get(self.active_video_index as usize) {
                fill_vgrad_rgba(buf, w, h, art, rgb24_to_rgba(v.thumb_color_a), rgb24_to_rgba(v.thumb_color_b));
                stroke_rect_rgba(buf, w, h, art, 2, pal.accent);
                draw_text_rgba32(buf, w, art.x, art.y + art.h + 14, v.title, pal.text, TextStyle::regular(14.0), lay.content.x + lay.content.w - 20);
                let sub = format!("Video - {} - {}", v.resolution, v.codec);
                draw_text_rgba32(buf, w, art.x, art.y + art.h + 36, &sub, pal.text_muted, TextStyle::regular(11.0), lay.content.x + lay.content.w - 20);
            }
        } else if let Some(tidx) = mp_active_track_index(self) {
            let tr = &self.tracks[tidx];
            draw_album_art(buf, w, h, art, tr.art_color_a, tr.art_color_b, tr.art_pattern);
            draw_text_rgba32(buf, w, art.x, art.y + art.h + 14, tr.title, pal.text, TextStyle::regular(15.0), lay.content.x + lay.content.w - 20);
            let sub = format!("{} - {} ({})", tr.artist, tr.album, tr.format);
            draw_text_rgba32(buf, w, art.x, art.y + art.h + 38, &sub, pal.text_muted, TextStyle::regular(11.0), lay.content.x + lay.content.w - 20);
        }

        if self.show_visualizer {
            let vis_y = art.y + art.h + 68;
            let bar_count = 16i32;
            let bar_w = 10;
            let gap = 5;
            let total_w = bar_count * (bar_w + gap);
            let start_x = lay.content.x + (lay.content.w - total_w) / 2;
            for b in 0..bar_count {
                let phase = (self.anim_tick.wrapping_add(b as u32 * 7)) % 12;
                let bh = if self.is_playing { 8 + (phase as i32 * 3) } else { 6 };
                let br = MpRect::new(start_x + b * (bar_w + gap), vis_y + (44 - bh), bar_w, bh);
                fill_rect_rgba(buf, w, h, br, pal.accent);
            }
        }
    }

    fn render_eq_drawer(&self, buf: &mut [u8], w: usize, h: usize, lay: &MpLayout, pal: &MpPalette) {
        let eq = lay.eq_drawer;
        fill_rect_rgba(buf, w, h, eq, pal.surface);
        fill_rect_rgba(buf, w, h, MpRect::new(eq.x, eq.y, 1, eq.h), pal.border);
        draw_text_rgba32(buf, w, eq.x + 14, eq.y + 14, "Equalizer", pal.text, TextStyle::regular(13.0), eq.x + eq.w - 40);
        let close_btn = MpRect::new(eq.x + eq.w - 34, eq.y + 10, 24, 24);
        fill_rect_rgba(buf, w, h, close_btn, pal.card);
        draw_text_rgba32(buf, w, close_btn.x + 8, close_btn.y + 6, "X", pal.text, TextStyle::regular(11.0), close_btn.x + 22);

        let tog_btn = MpRect::new(eq.x + 14, eq.y + 44, 90, 26);
        fill_rect_rgba(buf, w, h, tog_btn, if self.eq_enabled { pal.accent } else { pal.card });
        draw_text_rgba32(buf, w, tog_btn.x + 14, tog_btn.y + 7, if self.eq_enabled { "EQ: On" } else { "EQ: Off" }, if self.eq_enabled { pal.accent_text } else { pal.text }, TextStyle::regular(11.0), tog_btn.x + tog_btn.w - 4);

        let rst_btn = MpRect::new(eq.x + 114, eq.y + 44, 68, 26);
        fill_rect_rgba(buf, w, h, rst_btn, pal.card);
        stroke_rect_rgba(buf, w, h, rst_btn, 1, pal.border);
        draw_text_rgba32(buf, w, rst_btn.x + 14, rst_btn.y + 7, "Reset", pal.text, TextStyle::regular(11.0), rst_btn.x + rst_btn.w - 4);

        const PRESET_LABELS: [(MpEqPreset, &str); 5] = [
            (MpEqPreset::Flat, "Flat"),
            (MpEqPreset::Rock, "Rock"),
            (MpEqPreset::Pop, "Pop"),
            (MpEqPreset::Jazz, "Jazz"),
            (MpEqPreset::Bass, "Bass"),
        ];
        for (i, &(preset, lbl)) in PRESET_LABELS.iter().enumerate() {
            let pb = MpRect::new(eq.x + 14 + i as i32 * 46, eq.y + 80, 42, 24);
            let active = self.eq_preset == preset;
            fill_rect_rgba(buf, w, h, pb, if active { pal.accent } else { pal.card });
            draw_text_rgba32(buf, w, pb.x + 6, pb.y + 6, lbl, if active { pal.accent_text } else { pal.text }, TextStyle::regular(10.0), pb.x + pb.w - 2);
        }

        const FREQ_LABELS: [&str; MP_EQ_BANDS] = ["60Hz", "230", "910", "3.6k", "14k"];
        for b in 0..MP_EQ_BANDS {
            let bx = eq.x + 18 + b as i32 * 46;
            let inc_r = MpRect::new(bx, eq.y + 118, 36, 22);
            let dec_r = MpRect::new(bx, eq.y + 236, 36, 22);
            fill_rect_rgba(buf, w, h, inc_r, pal.card);
            draw_text_rgba32(buf, w, inc_r.x + 13, inc_r.y + 5, "+", pal.text, TextStyle::regular(11.0), inc_r.x + 34);

            let track = MpRect::new(bx + 15, eq.y + 146, 6, 84);
            fill_rect_rgba(buf, w, h, track, pal.slider_bg);
            let norm = (self.eq_bands[b] - MP_EQ_DB_MIN) as i32; // 0..24
            let fill_h = (norm * track.h) / 24;
            fill_rect_rgba(buf, w, h, MpRect::new(track.x, track.y + track.h - fill_h, track.w, fill_h), pal.accent);

            fill_rect_rgba(buf, w, h, dec_r, pal.card);
            draw_text_rgba32(buf, w, dec_r.x + 14, dec_r.y + 5, "-", pal.text, TextStyle::regular(11.0), dec_r.x + 34);
            draw_text_rgba32(buf, w, bx + 2, eq.y + 264, FREQ_LABELS[b], pal.text_muted, TextStyle::regular(9.0), bx + 42);
        }
    }

    fn render_transport(&self, buf: &mut [u8], w: usize, h: usize, lay: &MpLayout, pal: &MpPalette) {
        fill_rect_rgba(buf, w, h, lay.transport, pal.transport_bg);
        fill_rect_rgba(buf, w, h, MpRect::new(0, lay.transport.y, lay.transport.w, 1), pal.border);

        // Seek bar + timestamps
        let dur = mp_active_duration_ms(self);
        let cur_str = mp_format_time(self.position_ms);
        let dur_str = mp_format_time(dur);
        draw_text_rgba32(buf, w, 14, lay.seek_track.y + 2, &cur_str, pal.text_muted, TextStyle::regular(10.0), 56);
        draw_text_rgba32(buf, w, lay.seek_track.x + lay.seek_track.w + 8, lay.seek_track.y + 2, &dur_str, pal.text_muted, TextStyle::regular(10.0), lay.width - 8);

        let bar_y = lay.seek_track.y + 6;
        fill_rect_rgba(buf, w, h, MpRect::new(lay.seek_track.x, bar_y, lay.seek_track.w, 4), pal.slider_bg);
        let progress_w = if dur > 0 {
            ((self.position_ms.min(dur) as u64 * lay.seek_track.w as u64) / dur as u64) as i32
        } else {
            0
        };
        fill_rect_rgba(buf, w, h, MpRect::new(lay.seek_track.x, bar_y, progress_w, 4), pal.accent);
        fill_rect_rgba(buf, w, h, MpRect::new(lay.seek_track.x + progress_w - 5, bar_y - 4, 10, 12), pal.accent);

        // Left zone: Album art thumbnail + track metadata
        if self.playing_video {
            if let Some(v) = self.videos.get(self.active_video_index as usize) {
                fill_vgrad_rgba(buf, w, h, lay.art_thumb, rgb24_to_rgba(v.thumb_color_a), rgb24_to_rgba(v.thumb_color_b));
                draw_text_rgba32(buf, w, lay.art_thumb.x + 62, lay.art_thumb.y + 8, v.title, pal.text, TextStyle::regular(12.0), lay.art_thumb.x + 200);
                draw_text_rgba32(buf, w, lay.art_thumb.x + 62, lay.art_thumb.y + 26, v.resolution, pal.text_muted, TextStyle::regular(10.0), lay.art_thumb.x + 200);
            }
        } else if let Some(tidx) = mp_active_track_index(self) {
            let tr = &self.tracks[tidx];
            draw_album_art(buf, w, h, lay.art_thumb, tr.art_color_a, tr.art_color_b, tr.art_pattern);
            draw_text_rgba32(buf, w, lay.art_thumb.x + 62, lay.art_thumb.y + 8, tr.title, pal.text, TextStyle::regular(12.0), lay.art_thumb.x + 200);
            draw_text_rgba32(buf, w, lay.art_thumb.x + 62, lay.art_thumb.y + 26, tr.artist, pal.text_muted, TextStyle::regular(10.0), lay.art_thumb.x + 200);
        }

        // Transport buttons
        let buttons = [
            (ID_TB_SHUFFLE, "SHF", self.shuffle),
            (ID_TB_PREV, "|<", false),
            (ID_TB_PLAY_PAUSE, if self.is_playing { "||" } else { ">" }, true),
            (ID_TB_NEXT, ">|", false),
            (
                ID_TB_REPEAT,
                match self.repeat_mode {
                    MpRepeatMode::Off => "R0",
                    MpRepeatMode::All => "RA",
                    MpRepeatMode::One => "R1",
                },
                self.repeat_mode != MpRepeatMode::Off,
            ),
            (ID_TB_SPEED, mp_speed_label(self.speed_index), self.speed_index != 1),
            (ID_TB_EQUALIZER, "EQ", self.eq_drawer_open),
            (ID_TB_MUTE, if self.muted { "X" } else { "V" }, self.muted),
            (ID_TB_FULLSCREEN, "[]", self.now_playing_open),
        ];
        for (id, lbl, active) in buttons {
            let br = mp_transport_button_rect(lay, id);
            let fill = if active { pal.accent } else { pal.card };
            let fg = if active { pal.accent_text } else { pal.text };
            fill_rect_rgba(buf, w, h, br, fill);
            stroke_rect_rgba(buf, w, h, br, 1, pal.border);
            draw_text_rgba32(buf, w, br.x + 6, br.y + (br.h / 2) - 5, lbl, fg, TextStyle::regular(10.0), br.x + br.w - 2);
        }

        // Volume slider
        let vy = lay.volume_track.y + 6;
        fill_rect_rgba(buf, w, h, MpRect::new(lay.volume_track.x, vy, lay.volume_track.w, 4), pal.slider_bg);
        let eff_vol = if self.muted { 0 } else { self.volume };
        let vw = (eff_vol * lay.volume_track.w) / MP_VOLUME_MAX;
        fill_rect_rgba(buf, w, h, MpRect::new(lay.volume_track.x, vy, vw, 4), pal.accent);
        fill_rect_rgba(buf, w, h, MpRect::new(lay.volume_track.x + vw - 4, vy - 3, 8, 10), pal.accent);
    }

    fn render_properties_modal(&self, buf: &mut [u8], w: usize, h: usize, lay: &MpLayout, pal: &MpPalette) {
        fill_rect_rgba(buf, w, h, MpRect::new(0, 0, lay.width, lay.height), [0x00, 0x00, 0x00, 0x88]);
        let pm = lay.prop_modal;
        fill_rect_rgba(buf, w, h, pm, pal.surface);
        stroke_rect_rgba(buf, w, h, pm, 1, pal.accent);
        draw_text_rgba32(buf, w, pm.x + 16, pm.y + 14, "Media Properties", pal.text, TextStyle::regular(14.0), pm.x + pm.w - 16);

        if let Some(tidx) = mp_active_track_index(self) {
            let tr = &self.tracks[tidx];
            let rows = [
                format!("Title: {}", tr.title),
                format!("Artist: {}", tr.artist),
                format!("Album: {} ({})", tr.album, tr.year),
                format!("Genre: {}", tr.genre),
                format!("Format: {} ({} kbps)", tr.format, tr.bitrate_kbps),
                format!("Duration: {}", mp_format_time(tr.duration_ms)),
                format!("Path: {}", tr.path),
            ];
            for (i, line) in rows.iter().enumerate() {
                draw_text_rgba32(buf, w, pm.x + 16, pm.y + 46 + i as i32 * 24, line, pal.text_muted, TextStyle::regular(11.0), pm.x + pm.w - 16);
            }
        }

        let close_btn = MpRect::new(pm.x + pm.w - 78, pm.y + pm.h - 38, 64, 26);
        fill_rect_rgba(buf, w, h, close_btn, pal.accent);
        draw_text_rgba32(buf, w, close_btn.x + 14, close_btn.y + 7, "Close", pal.accent_text, TextStyle::regular(11.0), close_btn.x + close_btn.w - 4);
    }
}

impl Default for MpState {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_tables_and_dialog_tree_build() {
        assert_eq!(MP_PE_FILE_NAME, "Microsoft.Media.Player.exe");
        assert_eq!(MP_PACKAGE_FAMILY, "Microsoft.ZuneMusic_8wekyb3d8bbwe");
        assert!(dialog_spec_by_id(IDD_MP_MAIN).is_some());
        assert!(dialog_spec_by_id(IDD_MP_EQUALIZER).is_some());
        assert!(dialog_spec_by_id(IDD_MP_PROPERTIES).is_some());
        assert!(dialog_spec_by_id(IDD_MP_SETTINGS).is_some());
        assert!(dialog_spec_by_id(9999).is_none());

        let tree = build_dialog_tree(IDD_MP_MAIN, 0x3000).expect("main dialog tree");
        assert_eq!(tree.children.len(), MAIN_CONTROLS.len());
        assert!(!MENU_MAIN.is_empty());
        assert!(!MENU_TRACK_CTX.is_empty());
        assert!(!ACCEL_TABLE.is_empty());
    }

    #[test]
    fn sidebar_navigation_and_sections() {
        let mut st = mp_init();
        assert_eq!(st.section, MpSection::Home);
        assert!(st.sidebar_expanded);

        assert!(mp_dispatch_command(&mut st, ID_NAV_TOGGLE));
        assert!(!st.sidebar_expanded);

        assert!(mp_dispatch_command(&mut st, ID_NAV_MUSIC));
        assert_eq!(st.section, MpSection::Music);
        assert!(mp_dispatch_command(&mut st, ID_SUBTAB_ALBUMS));
        assert_eq!(st.music_subtab, MpMusicSubTab::Albums);
        assert!(mp_dispatch_command(&mut st, ID_SUBTAB_ARTISTS));
        assert_eq!(st.music_subtab, MpMusicSubTab::Artists);

        assert!(mp_dispatch_command(&mut st, ID_NAV_VIDEO));
        assert_eq!(st.section, MpSection::Video);
        assert!(mp_dispatch_command(&mut st, ID_NAV_QUEUE));
        assert_eq!(st.section, MpSection::Queue);
        assert!(mp_dispatch_command(&mut st, ID_NAV_PLAYLISTS));
        assert_eq!(st.section, MpSection::Playlists);
        assert!(mp_dispatch_command(&mut st, ID_NAV_SETTINGS));
        assert_eq!(st.section, MpSection::Settings);
    }

    #[test]
    fn playback_transport_tick_repeat_and_speed() {
        let mut st = mp_init();
        assert!(!st.is_playing);
        assert_eq!(st.queue_pos, 0);

        // Start playback
        assert!(mp_dispatch_command(&mut st, ID_TB_PLAY_PAUSE));
        assert!(st.is_playing);

        // Prev restarts current track when position > 3000ms
        st.position_ms = 12_000;
        assert!(mp_dispatch_command(&mut st, ID_TB_PREV));
        assert_eq!(st.queue_pos, 0);
        assert_eq!(st.position_ms, 0);

        // Next advances track
        assert!(mp_dispatch_command(&mut st, ID_TB_NEXT));
        assert_eq!(st.queue_pos, 1);

        // Speed cycle (1.0x -> 1.25x -> 1.5x -> 2.0x)
        assert!(mp_dispatch_command(&mut st, ID_TB_SPEED));
        assert_eq!(mp_speed_percent(st.speed_index), 125);
        mp_tick(&mut st, 1000);
        assert_eq!(st.position_ms, 1250);

        // Repeat One loops same track on completion
        st.repeat_mode = MpRepeatMode::One;
        st.position_ms = mp_active_duration_ms(&st) - 500;
        mp_tick(&mut st, 1000);
        assert_eq!(st.queue_pos, 1);
        assert_eq!(st.position_ms, 0);

        // Repeat Off advances then stops at end of queue
        st.repeat_mode = MpRepeatMode::Off;
        st.queue_pos = (st.queue.len() - 1) as u32;
        st.position_ms = mp_active_duration_ms(&st) - 200;
        mp_tick(&mut st, 1000);
        assert!(!st.is_playing);
    }

    #[test]
    fn seek_volume_mute_favorite_and_equalizer() {
        let mut st = mp_init();
        let lay = st.compute_layout(1280, 720);

        // Click midpoint of seek bar
        let mid_x = lay.seek_track.x + lay.seek_track.w / 2;
        mp_seek_to_pixel(&mut st, lay.seek_track, mid_x);
        let dur = mp_active_duration_ms(&st);
        assert!((st.position_ms as i32 - (dur / 2) as i32).abs() <= 2000);

        // Volume slider & mute
        assert!(mp_dispatch_command(&mut st, ID_TB_MUTE));
        assert!(st.muted);
        mp_set_volume_from_pixel(&mut st, lay.volume_track, lay.volume_track.x + lay.volume_track.w);
        assert_eq!(st.volume, 100);
        assert!(!st.muted);

        // Favorite toggle
        let orig_fav = st.tracks[0].favorite;
        assert!(mp_dispatch_command(&mut st, ID_TB_FAVORITE));
        assert_eq!(st.tracks[0].favorite, !orig_fav);

        // Equalizer presets & band adjustment
        assert!(mp_dispatch_command(&mut st, ID_TB_EQUALIZER));
        assert!(st.eq_drawer_open);
        assert!(mp_dispatch_command(&mut st, ID_EQ_PRESET_BASS));
        assert_eq!(st.eq_preset, MpEqPreset::Bass);
        assert_eq!(st.eq_bands[0], 8);
        assert!(mp_dispatch_command(&mut st, ID_EQ_BAND_INC_BASE));
        assert_eq!(st.eq_bands[0], 10);
        assert_eq!(st.eq_preset, MpEqPreset::Custom);
        assert!(mp_dispatch_command(&mut st, ID_EQ_RESET));
        assert_eq!(st.eq_preset, MpEqPreset::Flat);
        assert_eq!(st.eq_bands, [0; MP_EQ_BANDS]);
    }

    #[test]
    fn hit_testing_and_wndproc_routing() {
        let mut st = mp_init();
        let lay = st.compute_layout(1280, 720);

        // Hit-test Music nav item
        let music_r = mp_sidebar_item_rect(&lay, 2);
        assert_eq!(mp_hit_test(&st, &lay, music_r.x + 10, music_r.y + 10), ID_NAV_MUSIC);
        let lp_music = (((music_r.y + 10) as isize) << 16) | ((music_r.x + 10) as isize & 0xFFFF);
        assert_eq!(st.wnd_proc(WM_LBUTTONDOWN, 0, lp_music, 1280, 720), 1);
        assert_eq!(st.section, MpSection::Music);

        // Click Play/Pause button via WM_LBUTTONDOWN
        let play_r = mp_transport_button_rect(&lay, ID_TB_PLAY_PAUSE);
        assert_eq!(mp_hit_test(&st, &lay, play_r.x + 10, play_r.y + 10), ID_TB_PLAY_PAUSE);
        let lp_play = (((play_r.y + 10) as isize) << 16) | ((play_r.x + 10) as isize & 0xFFFF);
        assert_eq!(st.wnd_proc(WM_LBUTTONDOWN, 0, lp_play, 1280, 720), 1);
        assert!(st.is_playing);

        // Timer tick advances position
        let pos_before = st.position_ms;
        assert_eq!(st.wnd_proc(WM_TIMER, 1000, 0, 1280, 720), 1);
        assert_eq!(st.position_ms, pos_before + 1000);

        // Mouse wheel over transport bar changes volume
        let wheel_up = (120i16 as u16 as usize) << 16;
        let lp_tb = ((lay.transport.y + 20) as isize) << 16;
        assert_eq!(st.wnd_proc(WM_MOUSEWHEEL, wheel_up, lp_tb, 1280, 720), 1);
        assert_eq!(st.volume, MP_VOLUME_DEFAULT + MP_VOLUME_STEP);

        // Keyboard shortcuts & Escape cascade
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_KEY_E as usize, 0, 1280, 720), 1);
        assert!(st.eq_drawer_open);
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_F11 as usize, 0, 1280, 720), 1);
        assert!(st.now_playing_open);
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_ESCAPE as usize, 0, 1280, 720), 1);
        assert!(!st.eq_drawer_open);
        assert_eq!(st.wnd_proc(WM_KEYDOWN, VK_ESCAPE as usize, 0, 1280, 720), 1);
        assert!(!st.now_playing_open);
    }

    #[test]
    fn playlists_video_and_queue_commands() {
        let mut st = mp_init();
        assert!(mp_dispatch_command(&mut st, ID_PLAYLIST_ITEM_BASE + 1));
        assert_eq!(st.selected_playlist, 1);
        assert_eq!(st.queue.len(), 3);
        assert!(st.is_playing);

        assert!(mp_dispatch_command(&mut st, ID_QUEUE_CLEAR));
        assert!(st.queue.is_empty());
        assert!(!st.is_playing);

        assert!(mp_dispatch_command(&mut st, ID_QUEUE_RESTORE));
        assert_eq!(st.queue.len(), st.tracks.len());

        assert!(mp_dispatch_command(&mut st, ID_VIDEO_ITEM_BASE + 2));
        assert!(st.playing_video);
        assert_eq!(st.active_video_index, 2);
        assert!(st.now_playing_open);
    }

    #[test]
    fn rgba32_renders_all_views_and_themes() {
        let mut st = mp_init();
        let dark_home = st.render_rgba32(960, 600);
        assert_eq!(dark_home.len(), 960 * 600 * 4);

        assert!(mp_dispatch_command(&mut st, ID_ACT_THEME_TOGGLE));
        let light_home = st.render_rgba32(960, 600);
        assert_ne!(dark_home, light_home);

        assert!(mp_dispatch_command(&mut st, ID_NAV_MUSIC));
        let music_frame = st.render_rgba32(960, 600);
        assert_ne!(light_home, music_frame);

        assert!(mp_dispatch_command(&mut st, ID_NAV_VIDEO));
        let video_frame = st.render_rgba32(960, 600);
        assert_ne!(music_frame, video_frame);

        assert!(mp_dispatch_command(&mut st, ID_TB_EQUALIZER));
        assert!(mp_dispatch_command(&mut st, ID_TB_NOW_PLAYING));
        let np_eq_frame = st.render_rgba32(960, 600);
        assert_ne!(video_frame, np_eq_frame);

        assert!(mp_dispatch_command(&mut st, ID_ACT_PROPERTIES));
        let prop_frame = st.render_rgba32(960, 600);
        assert_ne!(np_eq_frame, prop_frame);

        // Narrow viewport sanity check
        let narrow = st.render_rgba32(360, 320);
        assert_eq!(narrow.len(), 360 * 320 * 4);
    }
}
