//! Reassembled Windows Media Player (`wmplayer.exe`, version 11.0.5721.5262,
//! Windows XP / Windows 7 era, x86, entry RVA `0x000018A0`).
//!
//! `wmplayer.exe` hosts the `WMPlayerApp` top-level frame, `WMP Skin Host`,
//! `WMPVideoWindow` stage, Now Playing / Library / Rip / Burn / Sync views,
//! transport controls, seek and volume trackbars, playlist pane, menus,
//! keyboard accelerators, and modal dialogs (`Open URL`, `Options`,
//! `Properties`, `Graphic Equalizer`, `Video Settings`, `Save Playlist As`,
//! `About Windows Media Player`) over Win32 (`USER32.dll`, `GDI32.dll`,
//! `COMCTL32.dll`, `WINMM.dll`, `wmp.dll`).

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (wmplayer.exe 11.0.5721.5262, x86)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "wmplayer.exe";
pub const PE_VERSION: &str = "11.0.5721.5262";
pub const PE_ARCH: &str = "x86";
pub const PE_BYTES: usize = 166_912;
pub const PE_ENTRY_RVA: u32 = 0x0000_18A0;
pub const PE_SECTION_COUNT: usize = 4;

pub const PE_IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "ADVAPI32.dll",
    "SHELL32.dll",
    "ole32.dll",
    "OLEAUT32.dll",
    "COMCTL32.dll",
    "COMDLG32.dll",
    "SHLWAPI.dll",
    "WINMM.dll",
    "wmp.dll",
];

pub const WMP_APP_CLASS: &str = "WMPlayerApp";
pub const WMP_SKIN_HOST_CLASS: &str = "WMP Skin Host";
pub const WMP_VIDEO_HOST_CLASS: &str = "WMPVideoWindow";
pub const WMP_PLAYLIST_CLASS: &str = "WMPPlaylist";

// ---------------------------------------------------------------------------
// Win32 message, notification, menu, accelerator, and control style constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_HSCROLL: u32 = 0x0114;
pub const WM_VSCROLL: u32 = 0x0115;

pub const NM_DBLCLK: u32 = 0xFFFF_FFFD; // NM_FIRST (0) - 3
pub const NM_RELEASEDCAPTURE: u32 = 0xFFFF_FFF0; // NM_FIRST (0) - 16
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B; // LVN_FIRST (-100) - 1
pub const LVN_COLUMNCLICK: u32 = 0xFFFF_FF94; // LVN_FIRST (-100) - 8
pub const TVN_SELCHANGEDW: u32 = 0xFFFF_FE3D; // TVN_FIRST (-400) - 51
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // TCN_FIRST (-550) - 1
pub const CBN_SELCHANGE: u16 = 1;
pub const EN_CHANGE: u16 = 0x0300;

pub const MF_STRING: u32 = 0x0000;
pub const MF_GRAYED: u32 = 0x0001;
pub const MF_CHECKED: u32 = 0x0008;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_SEPARATOR: u32 = 0x0800;

pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CHILD: u32 = 0x4000_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_THICKFRAME: u32 = 0x0004_0000;
const WS_MINIMIZEBOX: u32 = 0x0002_0000;
const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const DS_SETFONT: u32 = 0x0000_0040;

const BS_PUSHBUTTON: u32 = 0x0000;
const BS_DEFPUSHBUTTON: u32 = 0x0001;
const BS_AUTOCHECKBOX: u32 = 0x0003;
const BS_GROUPBOX: u32 = 0x0007;
const ES_AUTOHSCROLL: u32 = 0x0080;
const ES_READONLY: u32 = 0x0800;
const ES_NUMBER: u32 = 0x2000;
const SS_LEFT: u32 = 0x0000;
const SS_RIGHT: u32 = 0x0002;
const SS_SUNKEN: u32 = 0x1000;
const CBS_DROPDOWN: u32 = 0x0002;
const CBS_DROPDOWNLIST: u32 = 0x0003;
const LBS_NOTIFY: u32 = 0x0001;
const LVS_REPORT: u32 = 0x0001;
const LVS_SINGLESEL: u32 = 0x0004;
const LVS_SHOWSELALWAYS: u32 = 0x0008;
const TVS_HASBUTTONS: u32 = 0x0001;
const TVS_HASLINES: u32 = 0x0002;
const TVS_LINESATROOT: u32 = 0x0004;
const TVS_SHOWSELALWAYS: u32 = 0x0020;
const TBS_AUTOTICKS: u32 = 0x0001;
const TBS_VERT: u32 = 0x0002;
const TCS_TABS: u32 = 0x0000;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

// ---------------------------------------------------------------------------
// Dialog resource IDs
// ---------------------------------------------------------------------------

pub const IDD_MAIN: u32 = 100;
pub const IDD_OPEN_URL: u32 = 101;
pub const IDD_OPTIONS: u32 = 102;
pub const IDD_PROPERTIES: u32 = 103;
pub const IDD_EQUALIZER: u32 = 104;
pub const IDD_VIDEO_SETTINGS: u32 = 105;
pub const IDD_SAVE_PLAYLIST: u32 = 106;
pub const IDD_ABOUT: u32 = 107;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// ---------------------------------------------------------------------------
// Main WMPlayerApp child control IDs (exact HWND creation order)
// ---------------------------------------------------------------------------

pub const IDC_TASKBAR_TAB: u32 = 2001;
pub const IDC_NAV_BACK: u32 = 2002;
pub const IDC_NAV_FORWARD: u32 = 2003;
pub const IDC_SEARCH_EDIT: u32 = 2004;
pub const IDC_LIB_TREE: u32 = 2005;
pub const IDC_STAGE_HOST: u32 = 2006;
pub const IDC_LIB_LIST: u32 = 2007;
pub const IDC_PLAYLIST_HEADER: u32 = 2008;
pub const IDC_PLAYLIST_LIST: u32 = 2009;
pub const IDC_PLAYLIST_CLEAR: u32 = 2010;
pub const IDC_PLAYLIST_SAVE: u32 = 2011;
pub const IDC_SEEK_BAR: u32 = 2012;
pub const IDC_TIME_DISPLAY: u32 = 2013;
pub const IDC_BTN_SHUFFLE: u32 = 2014;
pub const IDC_BTN_REPEAT: u32 = 2015;
pub const IDC_BTN_STOP: u32 = 2016;
pub const IDC_BTN_PREV: u32 = 2017;
pub const IDC_BTN_PLAY_PAUSE: u32 = 2018;
pub const IDC_BTN_NEXT: u32 = 2019;
pub const IDC_BTN_MUTE: u32 = 2020;
pub const IDC_VOLUME_SLIDER: u32 = 2021;
pub const IDC_STATUSBAR: u32 = 2022;

// ---------------------------------------------------------------------------
// Modal dialog control IDs
// ---------------------------------------------------------------------------

// Open URL dialog (IDD_OPEN_URL)
pub const IDC_URL_PROMPT: u32 = 3001;
pub const IDC_URL_LABEL: u32 = 3002;
pub const IDC_URL_COMBO: u32 = 3003;
pub const IDC_URL_BROWSE: u32 = 3004;

// Options dialog (IDD_OPTIONS)
pub const IDC_OPT_TAB: u32 = 3100;
pub const IDC_OPT_AUTO_UPDATES: u32 = 3101;
pub const IDC_OPT_KEEP_ON_TOP: u32 = 3102;
pub const IDC_OPT_ADD_LOCAL_MEDIA: u32 = 3103;
pub const IDC_OPT_RETRIEVE_INFO: u32 = 3104;
pub const IDC_OPT_SAVE_HISTORY: u32 = 3105;
pub const IDC_OPT_BUFFER_GROUP: u32 = 3106;
pub const IDC_OPT_BUFFER_LABEL: u32 = 3107;
pub const IDC_OPT_BUFFER_EDIT: u32 = 3108;
pub const IDC_OPT_RIP_FORMAT_LABEL: u32 = 3109;
pub const IDC_OPT_RIP_FORMAT_COMBO: u32 = 3110;
pub const IDC_OPT_APPLY: u32 = 3111;

// Properties dialog (IDD_PROPERTIES)
pub const IDC_PROP_TAB: u32 = 3200;
pub const IDC_PROP_TITLE_LABEL: u32 = 3201;
pub const IDC_PROP_TITLE_EDIT: u32 = 3202;
pub const IDC_PROP_ARTIST_LABEL: u32 = 3203;
pub const IDC_PROP_ARTIST_EDIT: u32 = 3204;
pub const IDC_PROP_ALBUM_LABEL: u32 = 3205;
pub const IDC_PROP_ALBUM_EDIT: u32 = 3206;
pub const IDC_PROP_LENGTH_LABEL: u32 = 3207;
pub const IDC_PROP_LENGTH_VAL: u32 = 3208;
pub const IDC_PROP_BITRATE_LABEL: u32 = 3209;
pub const IDC_PROP_BITRATE_VAL: u32 = 3210;
pub const IDC_PROP_CODEC_LABEL: u32 = 3211;
pub const IDC_PROP_CODEC_VAL: u32 = 3212;
pub const IDC_PROP_LOCATION_LABEL: u32 = 3213;
pub const IDC_PROP_LOCATION_EDIT: u32 = 3214;

// Graphic Equalizer dialog (IDD_EQUALIZER)
pub const IDC_EQ_ENABLE: u32 = 3300;
pub const IDC_EQ_PRESET_LABEL: u32 = 3301;
pub const IDC_EQ_PRESET_COMBO: u32 = 3302;
pub const IDC_EQ_BAND_0: u32 = 3310;
pub const IDC_EQ_BAND_1: u32 = 3311;
pub const IDC_EQ_BAND_2: u32 = 3312;
pub const IDC_EQ_BAND_3: u32 = 3313;
pub const IDC_EQ_BAND_4: u32 = 3314;
pub const IDC_EQ_BAND_5: u32 = 3315;
pub const IDC_EQ_BAND_6: u32 = 3316;
pub const IDC_EQ_BAND_7: u32 = 3317;
pub const IDC_EQ_BAND_8: u32 = 3318;
pub const IDC_EQ_BAND_9: u32 = 3319;
pub const IDC_EQ_RESET: u32 = 3320;

// Video Settings dialog (IDD_VIDEO_SETTINGS)
pub const IDC_VID_HUE_LABEL: u32 = 3401;
pub const IDC_VID_HUE_SLIDER: u32 = 3402;
pub const IDC_VID_BRIGHT_LABEL: u32 = 3403;
pub const IDC_VID_BRIGHT_SLIDER: u32 = 3404;
pub const IDC_VID_CONTRAST_LABEL: u32 = 3405;
pub const IDC_VID_CONTRAST_SLIDER: u32 = 3406;
pub const IDC_VID_SAT_LABEL: u32 = 3407;
pub const IDC_VID_SAT_SLIDER: u32 = 3408;
pub const IDC_VID_RESET: u32 = 3409;

// Save Playlist As dialog (IDD_SAVE_PLAYLIST)
pub const IDC_PL_NAME_LABEL: u32 = 3501;
pub const IDC_PL_NAME_EDIT: u32 = 3502;
pub const IDC_PL_FORMAT_LABEL: u32 = 3503;
pub const IDC_PL_FORMAT_COMBO: u32 = 3504;

// About Windows Media Player dialog (IDD_ABOUT)
pub const IDC_ABOUT_TITLE: u32 = 3601;
pub const IDC_ABOUT_VERSION: u32 = 3602;
pub const IDC_ABOUT_COPYRIGHT: u32 = 3603;
pub const IDC_ABOUT_TECH_SUPPORT: u32 = 3604;

// ---------------------------------------------------------------------------
// Authentic wmplayer.exe WM_COMMAND IDs
// ---------------------------------------------------------------------------

// File menu
pub const IDM_FILE_OPEN: u16 = 18724;
pub const IDM_FILE_OPEN_URL: u16 = 18725;
pub const IDM_FILE_SAVE_NOW_PLAYING_AS: u16 = 18726;
pub const IDM_FILE_CLOSE: u16 = 18728;
pub const IDM_FILE_ADD_TO_LIBRARY: u16 = 18729;
pub const IDM_FILE_MANAGE_LIBRARIES: u16 = 18730;
pub const IDM_FILE_PROPERTIES: u16 = 18731;
pub const IDM_FILE_WORK_OFFLINE: u16 = 18732;
pub const IDM_FILE_EXIT: u16 = 18733;

// View menu
pub const IDM_VIEW_FULL_MODE: u16 = 18779;
pub const IDM_VIEW_SKIN_MODE: u16 = 18780;
pub const IDM_VIEW_FULL_SCREEN: u16 = 18782;
pub const IDM_VIEW_NOW_PLAYING: u16 = 18783;
pub const IDM_VIEW_LIBRARY: u16 = 18784;
pub const IDM_VIEW_RIP: u16 = 18785;
pub const IDM_VIEW_BURN: u16 = 18786;
pub const IDM_VIEW_SYNC: u16 = 18787;
pub const IDM_VIEW_LIST_PANE: u16 = 18788;
pub const IDM_VIEW_SHOW_MENU_BAR: u16 = 18789;
pub const IDM_VIEW_ENHANCEMENTS_EQ: u16 = 18790;
pub const IDM_VIEW_ENHANCEMENTS_VIDEO: u16 = 18791;
pub const IDM_VIEW_VIS_BARS: u16 = 18792;
pub const IDM_VIEW_VIS_ALCHEMY: u16 = 18793;
pub const IDM_VIEW_VIS_BATTERY: u16 = 18794;
pub const IDM_VIEW_VIS_NONE: u16 = 18795;
pub const IDM_VIEW_ZOOM_50: u16 = 18796;
pub const IDM_VIEW_ZOOM_100: u16 = 18797;
pub const IDM_VIEW_ZOOM_200: u16 = 18798;
pub const IDM_VIEW_ZOOM_FIT: u16 = 18799;
pub const IDM_VIEW_REFRESH: u16 = 18800;

// Play menu (authentic WMP transport command IDs)
pub const IDM_PLAY_PAUSE: u16 = 18808;
pub const IDM_PLAY_STOP: u16 = 18809;
pub const IDM_PLAY_PREVIOUS: u16 = 18810;
pub const IDM_PLAY_NEXT: u16 = 18811;
pub const IDM_PLAY_FAST_FORWARD: u16 = 18812;
pub const IDM_PLAY_REWIND: u16 = 18813;
pub const IDM_PLAY_VOLUME_UP: u16 = 18815;
pub const IDM_PLAY_VOLUME_DOWN: u16 = 18816;
pub const IDM_PLAY_VOLUME_MUTE: u16 = 18817;
pub const IDM_PLAY_EJECT: u16 = 18818;
pub const IDM_PLAY_CAPTIONS: u16 = 18819;
pub const IDM_PLAY_SPEED_FAST: u16 = 18834;
pub const IDM_PLAY_SPEED_NORMAL: u16 = 18835;
pub const IDM_PLAY_SPEED_SLOW: u16 = 18836;
pub const IDM_PLAY_SHUFFLE: u16 = 18842;
pub const IDM_PLAY_REPEAT: u16 = 18843;

// Tools menu
pub const IDM_TOOLS_DOWNLOAD_VIS: u16 = 18850;
pub const IDM_TOOLS_PLUGINS_OPTIONS: u16 = 18851;
pub const IDM_TOOLS_APPLY_MEDIA_INFO: u16 = 18852;
pub const IDM_TOOLS_RESTORE_LIBRARY: u16 = 18853;
pub const IDM_TOOLS_OPTIONS: u16 = 18854;

// Help menu
pub const IDM_HELP_TOPICS: u16 = 18860;
pub const IDM_HELP_CHECK_UPDATES: u16 = 18861;
pub const IDM_HELP_PRIVACY: u16 = 18862;
pub const IDM_HELP_ABOUT: u16 = 18863;

// Context menu commands
pub const IDM_CTX_PLAY: u16 = 18900;
pub const IDM_CTX_ADD_TO_NOW_PLAYING: u16 = 18901;
pub const IDM_CTX_REMOVE_FROM_LIST: u16 = 18902;
pub const IDM_CTX_MOVE_UP: u16 = 18903;
pub const IDM_CTX_MOVE_DOWN: u16 = 18904;
pub const IDM_CTX_CLEAR_LIST: u16 = 18905;
pub const IDM_CTX_SAVE_LIST: u16 = 18906;
pub const IDM_CTX_RATE_1: u16 = 18911;
pub const IDM_CTX_RATE_2: u16 = 18912;
pub const IDM_CTX_RATE_3: u16 = 18913;
pub const IDM_CTX_RATE_4: u16 = 18914;
pub const IDM_CTX_RATE_5: u16 = 18915;
pub const IDM_CTX_PROPERTIES: u16 = 18916;

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec definitions (exact DLU rects and HWND order)
// ---------------------------------------------------------------------------

pub const DLG_MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_TASKBAR_TAB,
        class_name: "SysTabControl32",
        text: "Now Playing",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | TCS_TABS,
        ex_style: 0,
        x: 4,
        y: 2,
        cx: 260,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NAV_BACK,
        class_name: "BUTTON",
        text: "<",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 268,
        y: 2,
        cx: 16,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_NAV_FORWARD,
        class_name: "BUTTON",
        text: ">",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 286,
        y: 2,
        cx: 16,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_SEARCH_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 310,
        y: 2,
        cx: 126,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_LIB_TREE,
        class_name: "SysTreeView32",
        text: "Library",
        style: WS_CHILD
            | WS_VISIBLE
            | WS_TABSTOP
            | WS_BORDER
            | TVS_HASBUTTONS
            | TVS_HASLINES
            | TVS_LINESATROOT
            | TVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 4,
        y: 22,
        cx: 92,
        cy: 214,
    },
    RecompControlSpec {
        id: IDC_STAGE_HOST,
        class_name: WMP_VIDEO_HOST_CLASS,
        text: "Now Playing",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_BORDER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 100,
        y: 22,
        cx: 218,
        cy: 214,
    },
    RecompControlSpec {
        id: IDC_LIB_LIST,
        class_name: "SysListView32",
        text: "All Music",
        style: WS_CHILD
            | WS_TABSTOP
            | WS_BORDER
            | LVS_REPORT
            | LVS_SINGLESEL
            | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 100,
        y: 22,
        cx: 218,
        cy: 214,
    },
    RecompControlSpec {
        id: IDC_PLAYLIST_HEADER,
        class_name: "STATIC",
        text: "Now Playing List",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 322,
        y: 22,
        cx: 114,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_PLAYLIST_LIST,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_VSCROLL | WS_BORDER | LBS_NOTIFY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 322,
        y: 35,
        cx: 114,
        cy: 182,
    },
    RecompControlSpec {
        id: IDC_PLAYLIST_CLEAR,
        class_name: "BUTTON",
        text: "Clear",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 322,
        y: 221,
        cx: 54,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_PLAYLIST_SAVE,
        class_name: "BUTTON",
        text: "Save",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 382,
        y: 221,
        cx: 54,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_SEEK_BAR,
        class_name: "msctls_trackbar32",
        text: "Seek",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 4,
        y: 240,
        cx: 368,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TIME_DISPLAY,
        class_name: "STATIC",
        text: "00:00 / 00:00",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 376,
        y: 242,
        cx: 60,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_BTN_SHUFFLE,
        class_name: "BUTTON",
        text: "Shuffle",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 258,
        cx: 38,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_REPEAT,
        class_name: "BUTTON",
        text: "Repeat",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 46,
        y: 258,
        cx: 38,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_STOP,
        class_name: "BUTTON",
        text: "Stop",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 258,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_PREV,
        class_name: "BUTTON",
        text: "|<<",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 156,
        y: 258,
        cx: 30,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_PLAY_PAUSE,
        class_name: "BUTTON",
        text: "Play",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 190,
        y: 256,
        cx: 48,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_BTN_NEXT,
        class_name: "BUTTON",
        text: ">>|",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 242,
        y: 258,
        cx: 30,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_MUTE,
        class_name: "BUTTON",
        text: "Mute",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 318,
        y: 258,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_VOLUME_SLIDER,
        class_name: "msctls_trackbar32",
        text: "Volume",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 356,
        y: 259,
        cx: 80,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "Ready",
        style: WS_CHILD | WS_VISIBLE | SS_SUNKEN,
        ex_style: 0,
        x: 0,
        y: 280,
        cx: 440,
        cy: 14,
    },
];

pub const DLG_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN,
    title: "Windows Media Player",
    font_name: "Tahoma",
    font_size: 8,
    style: WS_VISIBLE | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 440,
    cy: 294,
    controls: DLG_MAIN_CONTROLS,
};

pub const DLG_OPEN_URL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_URL_PROMPT,
        class_name: "STATIC",
        text: "Type the Internet address of a media file or playlist, and Windows Media Player will open it for you.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 240,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_URL_LABEL,
        class_name: "STATIC",
        text: "&Open:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 38,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_URL_COMBO,
        class_name: "COMBOBOX",
        text: "mms://",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWN | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 42,
        y: 36,
        cx: 208,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 92,
        y: 62,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 146,
        y: 62,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_URL_BROWSE,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 200,
        y: 62,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_OPEN_URL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPEN_URL,
    title: "Open URL",
    font_name: "Tahoma",
    font_size: 8,
    style: WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 260,
    cy: 86,
    controls: DLG_OPEN_URL_CONTROLS,
};

pub const DLG_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_OPT_TAB,
        class_name: "SysTabControl32",
        text: "Player",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TCS_TABS,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 266,
        cy: 186,
    },
    RecompControlSpec {
        id: IDC_OPT_AUTO_UPDATES,
        class_name: "BUTTON",
        text: "Check for Player &updates automatically",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 18,
        y: 30,
        cx: 230,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPT_KEEP_ON_TOP,
        class_name: "BUTTON",
        text: "&Keep Now Playing on top of other windows",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 18,
        y: 46,
        cx: 230,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPT_ADD_LOCAL_MEDIA,
        class_name: "BUTTON",
        text: "&Add local media files to library when played",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 18,
        y: 62,
        cx: 230,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPT_RETRIEVE_INFO,
        class_name: "BUTTON",
        text: "&Retrieve additional information from the Internet",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 18,
        y: 78,
        cx: 230,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPT_SAVE_HISTORY,
        class_name: "BUTTON",
        text: "&Save file and URL history in the Player",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 18,
        y: 94,
        cx: 230,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPT_BUFFER_GROUP,
        class_name: "BUTTON",
        text: "Network buffering and ripping",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX,
        ex_style: 0,
        x: 16,
        y: 112,
        cx: 248,
        cy: 70,
    },
    RecompControlSpec {
        id: IDC_OPT_BUFFER_LABEL,
        class_name: "STATIC",
        text: "&Buffer content (seconds):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 26,
        y: 130,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_BUFFER_EDIT,
        class_name: "EDIT",
        text: "5",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 134,
        y: 128,
        cx: 40,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_OPT_RIP_FORMAT_LABEL,
        class_name: "STATIC",
        text: "Rip &format:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 26,
        y: 152,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_RIP_FORMAT_COMBO,
        class_name: "COMBOBOX",
        text: "Windows Media Audio",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: WS_EX_CLIENTEDGE,
        x: 134,
        y: 150,
        cx: 120,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 115,
        y: 200,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 169,
        y: 200,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_OPT_APPLY,
        class_name: "BUTTON",
        text: "&Apply",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 223,
        y: 200,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPTIONS,
    title: "Options",
    font_name: "Tahoma",
    font_size: 8,
    style: WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 280,
    cy: 222,
    controls: DLG_OPTIONS_CONTROLS,
};

pub const DLG_PROPERTIES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PROP_TAB,
        class_name: "SysTabControl32",
        text: "File",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TCS_TABS,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 236,
        cy: 170,
    },
    RecompControlSpec {
        id: IDC_PROP_TITLE_LABEL,
        class_name: "STATIC",
        text: "Title:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 30,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_TITLE_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 28,
        cx: 164,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PROP_ARTIST_LABEL,
        class_name: "STATIC",
        text: "Artist:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 48,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_ARTIST_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 46,
        cx: 164,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PROP_ALBUM_LABEL,
        class_name: "STATIC",
        text: "Album:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 66,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_ALBUM_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 64,
        cx: 164,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PROP_LENGTH_LABEL,
        class_name: "STATIC",
        text: "Length:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 88,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_LENGTH_VAL,
        class_name: "STATIC",
        text: "00:00",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 68,
        y: 88,
        cx: 164,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_BITRATE_LABEL,
        class_name: "STATIC",
        text: "Bit rate:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 104,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_BITRATE_VAL,
        class_name: "STATIC",
        text: "192 kbps",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 68,
        y: 104,
        cx: 164,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_CODEC_LABEL,
        class_name: "STATIC",
        text: "Audio codec:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 120,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_CODEC_VAL,
        class_name: "STATIC",
        text: "Windows Media Audio 9.2",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 68,
        y: 120,
        cx: 164,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_LOCATION_LABEL,
        class_name: "STATIC",
        text: "Location:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 138,
        cx: 48,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PROP_LOCATION_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | ES_AUTOHSCROLL | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 68,
        y: 136,
        cx: 164,
        cy: 13,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 139,
        y: 184,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 193,
        y: 184,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPERTIES,
    title: "Properties",
    font_name: "Tahoma",
    font_size: 8,
    style: WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 250,
    cy: 206,
    controls: DLG_PROPERTIES_CONTROLS,
};

pub const DLG_EQUALIZER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_EQ_ENABLE,
        class_name: "BUTTON",
        text: "Turn &on",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_EQ_PRESET_LABEL,
        class_name: "STATIC",
        text: "&Preset:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 84,
        y: 11,
        cx: 32,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_EQ_PRESET_COMBO,
        class_name: "COMBOBOX",
        text: "Default",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: WS_EX_CLIENTEDGE,
        x: 120,
        y: 9,
        cx: 100,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_EQ_BAND_0,
        class_name: "msctls_trackbar32",
        text: "31Hz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_VERT | TBS_AUTOTICKS,
        ex_style: 0,
        x: 12,
        y: 30,
        cx: 18,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_EQ_BAND_1,
        class_name: "msctls_trackbar32",
        text: "62Hz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_VERT | TBS_AUTOTICKS,
        ex_style: 0,
        x: 34,
        y: 30,
        cx: 18,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_EQ_BAND_2,
        class_name: "msctls_trackbar32",
        text: "125Hz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_VERT | TBS_AUTOTICKS,
        ex_style: 0,
        x: 56,
        y: 30,
        cx: 18,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_EQ_BAND_3,
        class_name: "msctls_trackbar32",
        text: "250Hz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_VERT | TBS_AUTOTICKS,
        ex_style: 0,
        x: 78,
        y: 30,
        cx: 18,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_EQ_BAND_4,
        class_name: "msctls_trackbar32",
        text: "500Hz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_VERT | TBS_AUTOTICKS,
        ex_style: 0,
        x: 100,
        y: 30,
        cx: 18,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_EQ_BAND_5,
        class_name: "msctls_trackbar32",
        text: "1kHz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_VERT | TBS_AUTOTICKS,
        ex_style: 0,
        x: 122,
        y: 30,
        cx: 18,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_EQ_BAND_6,
        class_name: "msctls_trackbar32",
        text: "2kHz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_VERT | TBS_AUTOTICKS,
        ex_style: 0,
        x: 144,
        y: 30,
        cx: 18,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_EQ_BAND_7,
        class_name: "msctls_trackbar32",
        text: "4kHz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_VERT | TBS_AUTOTICKS,
        ex_style: 0,
        x: 166,
        y: 30,
        cx: 18,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_EQ_BAND_8,
        class_name: "msctls_trackbar32",
        text: "8kHz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_VERT | TBS_AUTOTICKS,
        ex_style: 0,
        x: 188,
        y: 30,
        cx: 18,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_EQ_BAND_9,
        class_name: "msctls_trackbar32",
        text: "16kHz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_VERT | TBS_AUTOTICKS,
        ex_style: 0,
        x: 210,
        y: 30,
        cx: 18,
        cy: 76,
    },
    RecompControlSpec {
        id: IDC_EQ_RESET,
        class_name: "BUTTON",
        text: "&Reset",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 114,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 180,
        y: 114,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_EQUALIZER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_EQUALIZER,
    title: "Graphic Equalizer",
    font_name: "Tahoma",
    font_size: 8,
    style: WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 136,
    controls: DLG_EQUALIZER_CONTROLS,
};

pub const DLG_VIDEO_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_VID_HUE_LABEL,
        class_name: "STATIC",
        text: "&Hue:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 14,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VID_HUE_SLIDER,
        class_name: "msctls_trackbar32",
        text: "Hue",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 68,
        y: 11,
        cx: 140,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_VID_BRIGHT_LABEL,
        class_name: "STATIC",
        text: "&Brightness:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 34,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VID_BRIGHT_SLIDER,
        class_name: "msctls_trackbar32",
        text: "Brightness",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 68,
        y: 31,
        cx: 140,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_VID_CONTRAST_LABEL,
        class_name: "STATIC",
        text: "&Contrast:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 54,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VID_CONTRAST_SLIDER,
        class_name: "msctls_trackbar32",
        text: "Contrast",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 68,
        y: 51,
        cx: 140,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_VID_SAT_LABEL,
        class_name: "STATIC",
        text: "&Saturation:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 74,
        cx: 52,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_VID_SAT_SLIDER,
        class_name: "msctls_trackbar32",
        text: "Saturation",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 68,
        y: 71,
        cx: 140,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_VID_RESET,
        class_name: "BUTTON",
        text: "&Reset",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 12,
        y: 98,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 98,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_VIDEO_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_VIDEO_SETTINGS,
    title: "Video Settings",
    font_name: "Tahoma",
    font_size: 8,
    style: WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 220,
    cy: 120,
    controls: DLG_VIDEO_SETTINGS_CONTROLS,
};

pub const DLG_SAVE_PLAYLIST_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PL_NAME_LABEL,
        class_name: "STATIC",
        text: "Playlist &name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 14,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PL_NAME_EDIT,
        class_name: "EDIT",
        text: "Untitled Playlist",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_BORDER | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 12,
        cx: 150,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PL_FORMAT_LABEL,
        class_name: "STATIC",
        text: "Save as &type:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 34,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PL_FORMAT_COMBO,
        class_name: "COMBOBOX",
        text: "Windows Media Playlist (*.wpl)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 32,
        cx: 150,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Save",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 114,
        y: 56,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 170,
        y: 56,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_SAVE_PLAYLIST: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SAVE_PLAYLIST,
    title: "Save Playlist As",
    font_name: "Tahoma",
    font_size: 8,
    style: WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 230,
    cy: 80,
    controls: DLG_SAVE_PLAYLIST_CONTROLS,
};

pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ABOUT_TITLE,
        class_name: "STATIC",
        text: "Windows Media Player",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 12,
        cx: 212,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_VERSION,
        class_name: "STATIC",
        text: "Version 11.0.5721.5262",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 28,
        cx: 212,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_COPYRIGHT,
        class_name: "STATIC",
        text: "Copyright (C) Microsoft Corporation. All rights reserved.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 44,
        cx: 212,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_TECH_SUPPORT,
        class_name: "BUTTON",
        text: "&Technical Support Information",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 14,
        y: 66,
        cx: 122,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 176,
        y: 66,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About Windows Media Player",
    font_name: "Tahoma",
    font_size: 8,
    style: WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 90,
    controls: DLG_ABOUT_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MAIN,
    &DLG_OPEN_URL,
    &DLG_OPTIONS,
    &DLG_PROPERTIES,
    &DLG_EQUALIZER,
    &DLG_VIDEO_SETTINGS,
    &DLG_SAVE_PLAYLIST,
    &DLG_ABOUT,
];

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem trees (File / View / Play / Tools / Help + Context)
// ---------------------------------------------------------------------------

const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_FILE_OPEN as u32,
        flags: MF_STRING,
        text: "&Open...\tCtrl+O",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_OPEN_URL as u32,
        flags: MF_STRING,
        text: "Open &URL...\tCtrl+U",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_SAVE_NOW_PLAYING_AS as u32,
        flags: MF_STRING,
        text: "&Save Now Playing List As...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_CLOSE as u32,
        flags: MF_STRING,
        text: "&Close\tCtrl+W",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_ADD_TO_LIBRARY as u32,
        flags: MF_STRING,
        text: "&Add to Library...\tF3",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_MANAGE_LIBRARIES as u32,
        flags: MF_STRING,
        text: "&Manage Libraries...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_PROPERTIES as u32,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_WORK_OFFLINE as u32,
        flags: MF_STRING,
        text: "Work &Offline",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_FILE_EXIT as u32,
        flags: MF_STRING,
        text: "E&xit\tAlt+F4",
        children: &[],
    },
];

const MENU_VIEW_VIS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_VIS_BARS as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "&Bars and Waves",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_VIS_ALCHEMY as u32,
        flags: MF_STRING,
        text: "&Alchemy",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_VIS_BATTERY as u32,
        flags: MF_STRING,
        text: "Ba&ttery",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_VIS_NONE as u32,
        flags: MF_STRING,
        text: "&No Visualization",
        children: &[],
    },
];

const MENU_VIEW_ZOOM_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_50 as u32,
        flags: MF_STRING,
        text: "&50%",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_100 as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "&100%",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_200 as u32,
        flags: MF_STRING,
        text: "&200%",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ZOOM_FIT as u32,
        flags: MF_STRING,
        text: "&Fit Video to Player on Resize",
        children: &[],
    },
];

const MENU_VIEW_ENHANCEMENTS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_ENHANCEMENTS_EQ as u32,
        flags: MF_STRING,
        text: "&Graphic Equalizer",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_ENHANCEMENTS_VIDEO as u32,
        flags: MF_STRING,
        text: "&Video Settings",
        children: &[],
    },
];

const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_VIEW_FULL_MODE as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "&Full Mode\tCtrl+1",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_SKIN_MODE as u32,
        flags: MF_STRING,
        text: "&Skin Mode\tCtrl+2",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_FULL_SCREEN as u32,
        flags: MF_STRING,
        text: "Full &Screen\tAlt+Enter",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_NOW_PLAYING as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "&Now Playing",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_LIBRARY as u32,
        flags: MF_STRING,
        text: "&Library",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_RIP as u32,
        flags: MF_STRING,
        text: "&Rip",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_BURN as u32,
        flags: MF_STRING,
        text: "&Burn",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_SYNC as u32,
        flags: MF_STRING,
        text: "S&ync",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_LIST_PANE as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "Show &List Pane",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_VIEW_SHOW_MENU_BAR as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "Show &Menu Bar\tCtrl+M",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Visualizations",
        children: MENU_VIEW_VIS_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Video &Size",
        children: MENU_VIEW_ZOOM_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Enhancements",
        children: MENU_VIEW_ENHANCEMENTS_ITEMS,
    },
    RecompMenuItem {
        id: IDM_VIEW_REFRESH as u32,
        flags: MF_STRING,
        text: "R&efresh\tF5",
        children: &[],
    },
];

const MENU_PLAY_SPEED_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_PLAY_SPEED_FAST as u32,
        flags: MF_STRING,
        text: "&Fast\tCtrl+Shift+G",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PLAY_SPEED_NORMAL as u32,
        flags: MF_STRING | MF_CHECKED,
        text: "&Normal\tCtrl+Shift+N",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PLAY_SPEED_SLOW as u32,
        flags: MF_STRING,
        text: "&Slow\tCtrl+Shift+S",
        children: &[],
    },
];

const MENU_PLAY_VOLUME_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_PLAY_VOLUME_UP as u32,
        flags: MF_STRING,
        text: "&Up\tF9",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PLAY_VOLUME_DOWN as u32,
        flags: MF_STRING,
        text: "&Down\tF8",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PLAY_VOLUME_MUTE as u32,
        flags: MF_STRING,
        text: "&Mute\tF7",
        children: &[],
    },
];

const MENU_PLAY_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_PLAY_PAUSE as u32,
        flags: MF_STRING,
        text: "&Play/Pause\tCtrl+P",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PLAY_STOP as u32,
        flags: MF_STRING,
        text: "&Stop\tCtrl+S",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PLAY_PREVIOUS as u32,
        flags: MF_STRING,
        text: "P&revious\tCtrl+B",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PLAY_NEXT as u32,
        flags: MF_STRING,
        text: "&Next\tCtrl+F",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PLAY_FAST_FORWARD as u32,
        flags: MF_STRING,
        text: "Fast &Forward\tCtrl+Shift+F",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PLAY_REWIND as u32,
        flags: MF_STRING,
        text: "Re&wind\tCtrl+Shift+B",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "Play Sp&eed",
        children: MENU_PLAY_SPEED_ITEMS,
    },
    RecompMenuItem {
        id: IDM_PLAY_SHUFFLE as u32,
        flags: MF_STRING,
        text: "S&huffle\tCtrl+H",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PLAY_REPEAT as u32,
        flags: MF_STRING,
        text: "R&epeat\tCtrl+T",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Volume",
        children: MENU_PLAY_VOLUME_ITEMS,
    },
    RecompMenuItem {
        id: IDM_PLAY_EJECT as u32,
        flags: MF_STRING,
        text: "&Eject\tCtrl+J",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_PLAY_CAPTIONS as u32,
        flags: MF_STRING,
        text: "&Lyrics, Captions, and Subtitles\tCtrl+Shift+C",
        children: &[],
    },
];

const MENU_TOOLS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_TOOLS_DOWNLOAD_VIS as u32,
        flags: MF_STRING,
        text: "&Download Visualizations...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_PLUGINS_OPTIONS as u32,
        flags: MF_STRING,
        text: "&Plug-ins Options...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_APPLY_MEDIA_INFO as u32,
        flags: MF_STRING,
        text: "&Apply Media Information Changes",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_RESTORE_LIBRARY as u32,
        flags: MF_STRING,
        text: "&Restore Deleted Library Items",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_TOOLS_OPTIONS as u32,
        flags: MF_STRING,
        text: "&Options...",
        children: &[],
    },
];

const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_HELP_TOPICS as u32,
        flags: MF_STRING,
        text: "&Windows Media Player Help\tF1",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_CHECK_UPDATES as u32,
        flags: MF_STRING,
        text: "&Check for Updates...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_PRIVACY as u32,
        flags: MF_STRING,
        text: "&Privacy Statement",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_HELP_ABOUT as u32,
        flags: MF_STRING,
        text: "&About Windows Media Player",
        children: &[],
    },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&File",
        children: MENU_FILE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&View",
        children: MENU_VIEW_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Play",
        children: MENU_PLAY_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Tools",
        children: MENU_TOOLS_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "&Help",
        children: MENU_HELP_ITEMS,
    },
];

const MENU_RATE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CTX_RATE_1 as u32,
        flags: MF_STRING,
        text: "&1 Star",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_RATE_2 as u32,
        flags: MF_STRING,
        text: "&2 Stars",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_RATE_3 as u32,
        flags: MF_STRING,
        text: "&3 Stars",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_RATE_4 as u32,
        flags: MF_STRING,
        text: "&4 Stars",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_RATE_5 as u32,
        flags: MF_STRING,
        text: "&5 Stars",
        children: &[],
    },
];

pub const MENU_PLAYLIST_CTX: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CTX_PLAY as u32,
        flags: MF_STRING,
        text: "&Play",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_REMOVE_FROM_LIST as u32,
        flags: MF_STRING,
        text: "&Remove from List",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_MOVE_UP as u32,
        flags: MF_STRING,
        text: "Move &Up",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_MOVE_DOWN as u32,
        flags: MF_STRING,
        text: "Move &Down",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_CLEAR_LIST as u32,
        flags: MF_STRING,
        text: "&Clear List",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_SAVE_LIST as u32,
        flags: MF_STRING,
        text: "&Save List As...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "R&ate",
        children: MENU_RATE_ITEMS,
    },
    RecompMenuItem {
        id: IDM_CTX_PROPERTIES as u32,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
];

pub const MENU_LIBRARY_CTX: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CTX_PLAY as u32,
        flags: MF_STRING,
        text: "&Play",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_ADD_TO_NOW_PLAYING as u32,
        flags: MF_STRING,
        text: "&Add to Now Playing List",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: MF_POPUP,
        text: "R&ate",
        children: MENU_RATE_ITEMS,
    },
    RecompMenuItem {
        id: 0,
        flags: MF_SEPARATOR,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CTX_PROPERTIES as u32,
        flags: MF_STRING,
        text: "P&roperties",
        children: &[],
    },
];

pub const ALL_MENUS: &[&[RecompMenuItem]] = &[MENU_MAIN, MENU_PLAYLIST_CTX, MENU_LIBRARY_CTX];

// ---------------------------------------------------------------------------
// Authentic RecompAccel keyboard shortcuts
// ---------------------------------------------------------------------------

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'O' as u16,
        cmd: IDM_FILE_OPEN,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'U' as u16,
        cmd: IDM_FILE_OPEN_URL,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'W' as u16,
        cmd: IDM_FILE_CLOSE,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x0072, // VK_F3
        cmd: IDM_FILE_ADD_TO_LIBRARY,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: 0x0073, // VK_F4
        cmd: IDM_FILE_EXIT,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'1' as u16,
        cmd: IDM_VIEW_FULL_MODE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'2' as u16,
        cmd: IDM_VIEW_SKIN_MODE,
    },
    RecompAccel {
        virt: FVIRTKEY | FALT,
        key: 0x000D, // VK_RETURN
        cmd: IDM_VIEW_FULL_SCREEN,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'M' as u16,
        cmd: IDM_VIEW_SHOW_MENU_BAR,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x0074, // VK_F5
        cmd: IDM_VIEW_REFRESH,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'P' as u16,
        cmd: IDM_PLAY_PAUSE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'S' as u16,
        cmd: IDM_PLAY_STOP,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'B' as u16,
        cmd: IDM_PLAY_PREVIOUS,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'F' as u16,
        cmd: IDM_PLAY_NEXT,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: b'F' as u16,
        cmd: IDM_PLAY_FAST_FORWARD,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: b'B' as u16,
        cmd: IDM_PLAY_REWIND,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: b'G' as u16,
        cmd: IDM_PLAY_SPEED_FAST,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: b'N' as u16,
        cmd: IDM_PLAY_SPEED_NORMAL,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: b'S' as u16,
        cmd: IDM_PLAY_SPEED_SLOW,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'H' as u16,
        cmd: IDM_PLAY_SHUFFLE,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'T' as u16,
        cmd: IDM_PLAY_REPEAT,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x0076, // VK_F7
        cmd: IDM_PLAY_VOLUME_MUTE,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x0077, // VK_F8
        cmd: IDM_PLAY_VOLUME_DOWN,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x0078, // VK_F9
        cmd: IDM_PLAY_VOLUME_UP,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL,
        key: b'J' as u16,
        cmd: IDM_PLAY_EJECT,
    },
    RecompAccel {
        virt: FVIRTKEY | FCONTROL | FSHIFT,
        key: b'C' as u16,
        cmd: IDM_PLAY_CAPTIONS,
    },
    RecompAccel {
        virt: FVIRTKEY,
        key: 0x0070, // VK_F1
        cmd: IDM_HELP_TOPICS,
    },
];

// ---------------------------------------------------------------------------
// WMP domain types
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WmpTab {
    NowPlaying,
    Library,
    Rip,
    Burn,
    Sync,
}

impl WmpTab {
    pub fn from_index(idx: usize) -> Self {
        match idx {
            0 => Self::NowPlaying,
            1 => Self::Library,
            2 => Self::Rip,
            3 => Self::Burn,
            4 => Self::Sync,
            _ => Self::NowPlaying,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::NowPlaying => "Now Playing",
            Self::Library => "Library",
            Self::Rip => "Rip",
            Self::Burn => "Burn",
            Self::Sync => "Sync",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewMode {
    Full,
    Skin,
    FullScreen,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlaybackState {
    Stopped,
    Playing,
    Paused,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlaySpeed {
    Slow,
    Normal,
    Fast,
}

impl PlaySpeed {
    pub fn rate_percent(self) -> u32 {
        match self {
            Self::Slow => 50,
            Self::Normal => 100,
            Self::Fast => 140,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VisualizationMode {
    BarsAndWaves,
    Alchemy,
    Battery,
    None,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VideoZoom {
    Pct50,
    Pct100,
    Pct200,
    FitToPlayer,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MediaKind {
    Audio,
    Video,
    Stream,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LibraryCategory {
    AllMedia,
    Music,
    Videos,
    Playlists,
    HighRated,
}

impl LibraryCategory {
    pub fn from_tree_index(idx: usize) -> Self {
        match idx {
            0 => Self::AllMedia,
            1 => Self::Music,
            2 => Self::Videos,
            3 => Self::Playlists,
            4 => Self::HighRated,
            _ => Self::AllMedia,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::AllMedia => "All Media",
            Self::Music => "All Music",
            Self::Videos => "All Videos",
            Self::Playlists => "Playlists",
            Self::HighRated => "4+ Stars",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LibrarySortColumn {
    Title,
    Artist,
    Album,
    Length,
    Rating,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MediaItem {
    pub id: u32,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub genre: String,
    pub duration_secs: u32,
    pub bitrate_kbps: u32,
    pub codec: String,
    pub location: String,
    pub kind: MediaKind,
    pub rating: u8,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SavedPlaylist {
    pub name: String,
    pub format: String,
    pub item_ids: Vec<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WmpOptions {
    pub auto_updates: bool,
    pub keep_on_top: bool,
    pub add_local_media: bool,
    pub retrieve_media_info: bool,
    pub save_history: bool,
    pub buffer_seconds: u32,
    pub rip_format: String,
}

impl Default for WmpOptions {
    fn default() -> Self {
        Self {
            auto_updates: true,
            keep_on_top: false,
            add_local_media: true,
            retrieve_media_info: true,
            save_history: true,
            buffer_seconds: 5,
            rip_format: "Windows Media Audio".to_string(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EqualizerState {
    pub enabled: bool,
    pub preset: String,
    pub bands: [i8; 10], // -12..=12 dB
}

impl Default for EqualizerState {
    fn default() -> Self {
        Self {
            enabled: false,
            preset: "Default".to_string(),
            bands: [0; 10],
        }
    }
}

impl EqualizerState {
    pub fn apply_preset(&mut self, name: &str) {
        self.preset = name.to_string();
        self.bands = match name {
            "Rock" => [4, 3, 1, -1, -2, 0, 2, 4, 5, 5],
            "Pop" => [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2],
            "Jazz" => [2, 2, 1, 2, -1, -1, 0, 1, 2, 3],
            "Classical" => [0, 0, 0, 0, 0, 0, -2, -2, -2, -4],
            "Bass Boost" => [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
            _ => [0; 10],
        };
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VideoSettingsState {
    pub hue: i32,        // -50..=50
    pub brightness: i32, // -50..=50
    pub contrast: i32,   // -50..=50
    pub saturation: i32, // -50..=50
}

impl Default for VideoSettingsState {
    fn default() -> Self {
        Self {
            hue: 0,
            brightness: 0,
            contrast: 0,
            saturation: 0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WmpEvent {
    PlaybackChanged(PlaybackState),
    TrackChanged(u32),
    OpenedUrl(String),
    SavedPlaylist(String),
    RatedItem(u32, u8),
    RefreshedLibrary,
    EjectedMedia,
    Closed,
}

// ---------------------------------------------------------------------------
// Live WmpRecomp state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct WmpRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub active_tab: WmpTab,
    pub view_mode: ViewMode,
    pub show_list_pane: bool,
    pub show_menu_bar: bool,
    pub work_offline: bool,
    pub captions_enabled: bool,
    pub visualization: VisualizationMode,
    pub video_zoom: VideoZoom,
    pub playback_state: PlaybackState,
    pub play_speed: PlaySpeed,
    pub shuffle: bool,
    pub repeat: bool,
    pub volume: u8,
    pub muted: bool,
    pub position_secs: u32,
    pub vis_phase: u32,
    pub library: Vec<MediaItem>,
    pub library_category: LibraryCategory,
    pub library_search: String,
    pub library_sort: LibrarySortColumn,
    pub library_sort_asc: bool,
    pub filtered_library_ids: Vec<u32>,
    pub selected_library_idx: usize,
    pub playlist_ids: Vec<u32>,
    pub active_playlist_idx: Option<usize>,
    pub saved_playlists: Vec<SavedPlaylist>,
    pub nav_history: Vec<WmpTab>,
    pub nav_cursor: usize,
    pub options: WmpOptions,
    pub active_options_tab: usize,
    pub active_props_tab: usize,
    pub equalizer: EqualizerState,
    pub video_settings: VideoSettingsState,
    pub next_media_id: u32,
    pub closed: bool,
    pub events: Vec<WmpEvent>,
}

impl WmpRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x001A_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x001B_0000;

    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DLG_MAIN,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::TAHOMA_8,
        );
        let library = default_sample_library();
        let playlist_ids: Vec<u32> = library.iter().map(|m| m.id).collect();
        let next_media_id = library.len() as u32 + 1;

        let mut app = Self {
            main_window,
            active_dialog: None,
            active_tab: WmpTab::NowPlaying,
            view_mode: ViewMode::Full,
            show_list_pane: true,
            show_menu_bar: true,
            work_offline: false,
            captions_enabled: false,
            visualization: VisualizationMode::BarsAndWaves,
            video_zoom: VideoZoom::Pct100,
            playback_state: PlaybackState::Stopped,
            play_speed: PlaySpeed::Normal,
            shuffle: false,
            repeat: false,
            volume: 75,
            muted: false,
            position_secs: 0,
            vis_phase: 0,
            library,
            library_category: LibraryCategory::AllMedia,
            library_search: String::new(),
            library_sort: LibrarySortColumn::Title,
            library_sort_asc: true,
            filtered_library_ids: Vec::new(),
            selected_library_idx: 0,
            playlist_ids,
            active_playlist_idx: Some(0),
            saved_playlists: Vec::new(),
            nav_history: vec![WmpTab::NowPlaying],
            nav_cursor: 0,
            options: WmpOptions::default(),
            active_options_tab: 0,
            active_props_tab: 0,
            equalizer: EqualizerState::default(),
            video_settings: VideoSettingsState::default(),
            next_media_id,
            closed: false,
            events: Vec::new(),
        };
        app.rebuild_library_view();
        app.sync_main_controls();
        app
    }

    pub fn current_item(&self) -> Option<&MediaItem> {
        let idx = self.active_playlist_idx?;
        let id = *self.playlist_ids.get(idx)?;
        self.library.iter().find(|m| m.id == id)
    }

    pub fn current_item_mut(&mut self) -> Option<&mut MediaItem> {
        let idx = self.active_playlist_idx?;
        let id = *self.playlist_ids.get(idx)?;
        self.library.iter_mut().find(|m| m.id == id)
    }

    pub fn filtered_library(&self) -> Vec<&MediaItem> {
        self.filtered_library_ids
            .iter()
            .filter_map(|id| self.library.iter().find(|m| m.id == *id))
            .collect()
    }

    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id) else {
            return false;
        };
        let mut tree =
            RecompDialogTree::from_spec(spec, Self::DIALOG_BASE_HWND, DialogBaseUnits::TAHOMA_8);

        match res_id {
            IDD_OPTIONS => {
                self.active_options_tab = 0;
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_OPT_AUTO_UPDATES => c.checked = self.options.auto_updates,
                        IDC_OPT_KEEP_ON_TOP => c.checked = self.options.keep_on_top,
                        IDC_OPT_ADD_LOCAL_MEDIA => c.checked = self.options.add_local_media,
                        IDC_OPT_RETRIEVE_INFO => c.checked = self.options.retrieve_media_info,
                        IDC_OPT_SAVE_HISTORY => c.checked = self.options.save_history,
                        IDC_OPT_BUFFER_EDIT => c.text = self.options.buffer_seconds.to_string(),
                        IDC_OPT_RIP_FORMAT_COMBO => c.text = self.options.rip_format.clone(),
                        _ => {}
                    }
                }
            }
            IDD_PROPERTIES => {
                self.active_props_tab = 0;
                if let Some(item) = self.current_item().cloned() {
                    tree.set_dlg_item_text(IDC_PROP_TITLE_EDIT, item.title);
                    tree.set_dlg_item_text(IDC_PROP_ARTIST_EDIT, item.artist);
                    tree.set_dlg_item_text(IDC_PROP_ALBUM_EDIT, item.album);
                    tree.set_dlg_item_text(
                        IDC_PROP_LENGTH_VAL,
                        format_mm_ss(item.duration_secs),
                    );
                    tree.set_dlg_item_text(
                        IDC_PROP_BITRATE_VAL,
                        format!("{} kbps", item.bitrate_kbps),
                    );
                    tree.set_dlg_item_text(IDC_PROP_CODEC_VAL, item.codec);
                    tree.set_dlg_item_text(IDC_PROP_LOCATION_EDIT, item.location);
                }
            }
            IDD_EQUALIZER => {
                for c in &mut tree.children {
                    if c.control_id == IDC_EQ_ENABLE {
                        c.checked = self.equalizer.enabled;
                    } else if c.control_id == IDC_EQ_PRESET_COMBO {
                        c.text = self.equalizer.preset.clone();
                    }
                }
            }
            _ => {}
        }

        self.active_dialog = Some(tree);
        true
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    pub fn switch_tab(&mut self, tab: WmpTab, record_history: bool) {
        if self.active_tab != tab {
            self.active_tab = tab;
            if record_history {
                self.nav_history.truncate(self.nav_cursor + 1);
                self.nav_history.push(tab);
                self.nav_cursor = self.nav_history.len() - 1;
            }
        }
        self.sync_main_controls();
    }

    pub fn set_library_search(&mut self, query: &str) {
        self.library_search = query.to_string();
        self.main_window.set_dlg_item_text(IDC_SEARCH_EDIT, query);
        self.rebuild_library_view();
        self.sync_main_controls();
    }

    pub fn tick_playback(&mut self, delta_secs: u32) {
        if self.playback_state != PlaybackState::Playing {
            return;
        }
        self.vis_phase = self.vis_phase.wrapping_add(delta_secs.max(1));
        let duration = self
            .current_item()
            .map(|m| m.duration_secs)
            .unwrap_or(0);
        if duration == 0 {
            return;
        }
        let next_pos = self.position_secs.saturating_add(delta_secs);
        if next_pos >= duration {
            self.advance_track(true);
        } else {
            self.position_secs = next_pos;
            self.sync_main_controls();
        }
    }

    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u16;
                let notify_code = ((wparam >> 16) & 0xFFFF) as u16;
                if notify_code == EN_CHANGE && cmd_id as u32 == IDC_SEARCH_EDIT {
                    let q = self
                        .main_window
                        .get_dlg_item_text(IDC_SEARCH_EDIT)
                        .unwrap_or("")
                        .to_string();
                    self.library_search = q;
                    self.rebuild_library_view();
                    self.sync_main_controls();
                    return true;
                }
                if self.active_dialog.is_some() {
                    return self.dialog_command(cmd_id as u32);
                }
                self.wm_command(cmd_id)
            }
            WM_NOTIFY => {
                let control_id = wparam;
                let code = lparam;
                self.wm_notify(control_id, code, 0)
            }
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i32;
                self.wm_size(width, height)
            }
            WM_HSCROLL => {
                let control_id = wparam;
                let pos = lparam as i32;
                self.wm_hscroll(control_id, pos)
            }
            WM_TIMER => {
                self.tick_playback(1);
                true
            }
            WM_CLOSE => {
                self.closed = true;
                self.events.push(WmpEvent::Closed);
                true
            }
            _ => false,
        }
    }

    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        let id32 = cmd_id as u32;
        match id32 {
            IDC_NAV_BACK => {
                if self.nav_cursor > 0 {
                    self.nav_cursor -= 1;
                    let tab = self.nav_history[self.nav_cursor];
                    self.switch_tab(tab, false);
                }
                return true;
            }
            IDC_NAV_FORWARD => {
                if self.nav_cursor + 1 < self.nav_history.len() {
                    self.nav_cursor += 1;
                    let tab = self.nav_history[self.nav_cursor];
                    self.switch_tab(tab, false);
                }
                return true;
            }
            IDC_PLAYLIST_CLEAR => return self.wm_command(IDM_CTX_CLEAR_LIST),
            IDC_PLAYLIST_SAVE => return self.wm_command(IDM_FILE_SAVE_NOW_PLAYING_AS),
            IDC_BTN_SHUFFLE => return self.wm_command(IDM_PLAY_SHUFFLE),
            IDC_BTN_REPEAT => return self.wm_command(IDM_PLAY_REPEAT),
            IDC_BTN_STOP => return self.wm_command(IDM_PLAY_STOP),
            IDC_BTN_PREV => return self.wm_command(IDM_PLAY_PREVIOUS),
            IDC_BTN_PLAY_PAUSE => return self.wm_command(IDM_PLAY_PAUSE),
            IDC_BTN_NEXT => return self.wm_command(IDM_PLAY_NEXT),
            IDC_BTN_MUTE => return self.wm_command(IDM_PLAY_VOLUME_MUTE),
            _ => {}
        }

        match cmd_id {
            IDM_FILE_OPEN => {
                if !self.playlist_ids.is_empty() {
                    self.active_playlist_idx = Some(0);
                    self.position_secs = 0;
                    self.set_playback_state(PlaybackState::Playing);
                }
                true
            }
            IDM_FILE_OPEN_URL => self.open_dialog(IDD_OPEN_URL),
            IDM_FILE_SAVE_NOW_PLAYING_AS | IDM_CTX_SAVE_LIST => {
                self.open_dialog(IDD_SAVE_PLAYLIST)
            }
            IDM_FILE_CLOSE => {
                self.position_secs = 0;
                self.set_playback_state(PlaybackState::Stopped);
                true
            }
            IDM_FILE_ADD_TO_LIBRARY => {
                self.events.push(WmpEvent::RefreshedLibrary);
                self.rebuild_library_view();
                self.sync_main_controls();
                true
            }
            IDM_FILE_MANAGE_LIBRARIES | IDM_TOOLS_OPTIONS | IDM_TOOLS_PLUGINS_OPTIONS => {
                self.open_dialog(IDD_OPTIONS)
            }
            IDM_FILE_PROPERTIES | IDM_CTX_PROPERTIES => self.open_dialog(IDD_PROPERTIES),
            IDM_FILE_WORK_OFFLINE => {
                self.work_offline = !self.work_offline;
                self.sync_main_controls();
                true
            }
            IDM_FILE_EXIT => {
                self.closed = true;
                self.events.push(WmpEvent::Closed);
                true
            }

            IDM_VIEW_FULL_MODE => {
                self.view_mode = ViewMode::Full;
                self.sync_main_controls();
                true
            }
            IDM_VIEW_SKIN_MODE => {
                self.view_mode = ViewMode::Skin;
                self.sync_main_controls();
                true
            }
            IDM_VIEW_FULL_SCREEN => {
                self.view_mode = if self.view_mode == ViewMode::FullScreen {
                    ViewMode::Full
                } else {
                    ViewMode::FullScreen
                };
                self.sync_main_controls();
                true
            }
            IDM_VIEW_NOW_PLAYING => {
                self.switch_tab(WmpTab::NowPlaying, true);
                true
            }
            IDM_VIEW_LIBRARY => {
                self.switch_tab(WmpTab::Library, true);
                true
            }
            IDM_VIEW_RIP => {
                self.switch_tab(WmpTab::Rip, true);
                true
            }
            IDM_VIEW_BURN => {
                self.switch_tab(WmpTab::Burn, true);
                true
            }
            IDM_VIEW_SYNC => {
                self.switch_tab(WmpTab::Sync, true);
                true
            }
            IDM_VIEW_LIST_PANE => {
                self.show_list_pane = !self.show_list_pane;
                self.sync_main_controls();
                true
            }
            IDM_VIEW_SHOW_MENU_BAR => {
                self.show_menu_bar = !self.show_menu_bar;
                self.sync_main_controls();
                true
            }
            IDM_VIEW_ENHANCEMENTS_EQ => self.open_dialog(IDD_EQUALIZER),
            IDM_VIEW_ENHANCEMENTS_VIDEO => self.open_dialog(IDD_VIDEO_SETTINGS),
            IDM_VIEW_VIS_BARS => {
                self.visualization = VisualizationMode::BarsAndWaves;
                self.sync_main_controls();
                true
            }
            IDM_VIEW_VIS_ALCHEMY => {
                self.visualization = VisualizationMode::Alchemy;
                self.sync_main_controls();
                true
            }
            IDM_VIEW_VIS_BATTERY => {
                self.visualization = VisualizationMode::Battery;
                self.sync_main_controls();
                true
            }
            IDM_VIEW_VIS_NONE => {
                self.visualization = VisualizationMode::None;
                self.sync_main_controls();
                true
            }
            IDM_VIEW_ZOOM_50 => {
                self.video_zoom = VideoZoom::Pct50;
                true
            }
            IDM_VIEW_ZOOM_100 => {
                self.video_zoom = VideoZoom::Pct100;
                true
            }
            IDM_VIEW_ZOOM_200 => {
                self.video_zoom = VideoZoom::Pct200;
                true
            }
            IDM_VIEW_ZOOM_FIT => {
                self.video_zoom = VideoZoom::FitToPlayer;
                true
            }
            IDM_VIEW_REFRESH => {
                self.rebuild_library_view();
                self.events.push(WmpEvent::RefreshedLibrary);
                self.sync_main_controls();
                true
            }

            IDM_PLAY_PAUSE => {
                if self.playlist_ids.is_empty() {
                    return true;
                }
                if self.active_playlist_idx.is_none() {
                    self.active_playlist_idx = Some(0);
                }
                match self.playback_state {
                    PlaybackState::Playing => self.set_playback_state(PlaybackState::Paused),
                    PlaybackState::Paused | PlaybackState::Stopped => {
                        self.set_playback_state(PlaybackState::Playing)
                    }
                }
                true
            }
            IDM_PLAY_STOP => {
                self.position_secs = 0;
                self.set_playback_state(PlaybackState::Stopped);
                true
            }
            IDM_PLAY_PREVIOUS => {
                if self.position_secs > 3 {
                    self.position_secs = 0;
                    self.sync_main_controls();
                } else {
                    self.previous_track();
                }
                true
            }
            IDM_PLAY_NEXT => {
                self.advance_track(false);
                true
            }
            IDM_PLAY_FAST_FORWARD => {
                let dur = self.current_item().map(|m| m.duration_secs).unwrap_or(0);
                self.position_secs = self.position_secs.saturating_add(10).min(dur);
                self.sync_main_controls();
                true
            }
            IDM_PLAY_REWIND => {
                self.position_secs = self.position_secs.saturating_sub(10);
                self.sync_main_controls();
                true
            }
            IDM_PLAY_SPEED_FAST => {
                self.play_speed = PlaySpeed::Fast;
                self.sync_main_controls();
                true
            }
            IDM_PLAY_SPEED_NORMAL => {
                self.play_speed = PlaySpeed::Normal;
                self.sync_main_controls();
                true
            }
            IDM_PLAY_SPEED_SLOW => {
                self.play_speed = PlaySpeed::Slow;
                self.sync_main_controls();
                true
            }
            IDM_PLAY_SHUFFLE => {
                self.shuffle = !self.shuffle;
                self.sync_main_controls();
                true
            }
            IDM_PLAY_REPEAT => {
                self.repeat = !self.repeat;
                self.sync_main_controls();
                true
            }
            IDM_PLAY_VOLUME_UP => {
                self.muted = false;
                self.volume = self.volume.saturating_add(10).min(100);
                self.sync_main_controls();
                true
            }
            IDM_PLAY_VOLUME_DOWN => {
                self.volume = self.volume.saturating_sub(10);
                self.sync_main_controls();
                true
            }
            IDM_PLAY_VOLUME_MUTE => {
                self.muted = !self.muted;
                self.sync_main_controls();
                true
            }
            IDM_PLAY_EJECT => {
                self.position_secs = 0;
                self.set_playback_state(PlaybackState::Stopped);
                self.events.push(WmpEvent::EjectedMedia);
                true
            }
            IDM_PLAY_CAPTIONS => {
                self.captions_enabled = !self.captions_enabled;
                self.sync_main_controls();
                true
            }

            IDM_TOOLS_APPLY_MEDIA_INFO
            | IDM_TOOLS_RESTORE_LIBRARY
            | IDM_TOOLS_DOWNLOAD_VIS => {
                self.events.push(WmpEvent::RefreshedLibrary);
                self.sync_main_controls();
                true
            }

            IDM_HELP_TOPICS | IDM_HELP_CHECK_UPDATES | IDM_HELP_PRIVACY => {
                self.sync_main_controls();
                true
            }
            IDM_HELP_ABOUT => self.open_dialog(IDD_ABOUT),

            IDM_CTX_PLAY => {
                if let Some(&id) = self.filtered_library_ids.get(self.selected_library_idx) {
                    if let Some(pos) = self.playlist_ids.iter().position(|&pid| pid == id) {
                        self.active_playlist_idx = Some(pos);
                    } else {
                        self.playlist_ids.push(id);
                        self.active_playlist_idx = Some(self.playlist_ids.len() - 1);
                    }
                    self.position_secs = 0;
                    self.set_playback_state(PlaybackState::Playing);
                    self.events.push(WmpEvent::TrackChanged(id));
                }
                true
            }
            IDM_CTX_ADD_TO_NOW_PLAYING => {
                if let Some(&id) = self.filtered_library_ids.get(self.selected_library_idx) {
                    self.playlist_ids.push(id);
                    if self.active_playlist_idx.is_none() {
                        self.active_playlist_idx = Some(0);
                    }
                    self.sync_main_controls();
                }
                true
            }
            IDM_CTX_REMOVE_FROM_LIST => {
                if let Some(idx) = self.active_playlist_idx {
                    if idx < self.playlist_ids.len() {
                        self.playlist_ids.remove(idx);
                        if self.playlist_ids.is_empty() {
                            self.active_playlist_idx = None;
                            self.position_secs = 0;
                            self.set_playback_state(PlaybackState::Stopped);
                        } else {
                            self.active_playlist_idx = Some(idx.min(self.playlist_ids.len() - 1));
                            self.sync_main_controls();
                        }
                    }
                }
                true
            }
            IDM_CTX_MOVE_UP => {
                if let Some(idx) = self.active_playlist_idx {
                    if idx > 0 && idx < self.playlist_ids.len() {
                        self.playlist_ids.swap(idx, idx - 1);
                        self.active_playlist_idx = Some(idx - 1);
                        self.sync_main_controls();
                    }
                }
                true
            }
            IDM_CTX_MOVE_DOWN => {
                if let Some(idx) = self.active_playlist_idx {
                    if idx + 1 < self.playlist_ids.len() {
                        self.playlist_ids.swap(idx, idx + 1);
                        self.active_playlist_idx = Some(idx + 1);
                        self.sync_main_controls();
                    }
                }
                true
            }
            IDM_CTX_CLEAR_LIST => {
                self.playlist_ids.clear();
                self.active_playlist_idx = None;
                self.position_secs = 0;
                self.set_playback_state(PlaybackState::Stopped);
                true
            }
            IDM_CTX_RATE_1..=IDM_CTX_RATE_5 => {
                let stars = (cmd_id - IDM_CTX_RATE_1 + 1) as u8;
                if let Some(item) = self.current_item_mut() {
                    let id = item.id;
                    item.rating = stars;
                    self.events.push(WmpEvent::RatedItem(id, stars));
                }
                self.rebuild_library_view();
                self.sync_main_controls();
                true
            }

            _ => false,
        }
    }

    pub fn wm_notify(&mut self, control_id: u32, code: u32, item_index: usize) -> bool {
        match (control_id, code) {
            (IDC_TASKBAR_TAB, TCN_SELCHANGE) => {
                self.switch_tab(WmpTab::from_index(item_index), true);
                true
            }
            (IDC_LIB_TREE, TVN_SELCHANGEDW) => {
                self.library_category = LibraryCategory::from_tree_index(item_index);
                self.rebuild_library_view();
                self.sync_main_controls();
                true
            }
            (IDC_LIB_LIST, LVN_ITEMCHANGED) => {
                if item_index < self.filtered_library_ids.len() {
                    self.selected_library_idx = item_index;
                    self.sync_main_controls();
                    return true;
                }
                false
            }
            (IDC_LIB_LIST, NM_DBLCLK) => {
                if item_index < self.filtered_library_ids.len() {
                    self.selected_library_idx = item_index;
                    return self.wm_command(IDM_CTX_PLAY);
                }
                false
            }
            (IDC_LIB_LIST, LVN_COLUMNCLICK) => {
                let col = match item_index {
                    0 => LibrarySortColumn::Title,
                    1 => LibrarySortColumn::Artist,
                    2 => LibrarySortColumn::Album,
                    3 => LibrarySortColumn::Length,
                    4 => LibrarySortColumn::Rating,
                    _ => LibrarySortColumn::Title,
                };
                if self.library_sort == col {
                    self.library_sort_asc = !self.library_sort_asc;
                } else {
                    self.library_sort = col;
                    self.library_sort_asc = true;
                }
                self.rebuild_library_view();
                self.sync_main_controls();
                true
            }
            (IDC_PLAYLIST_LIST, NM_DBLCLK) => {
                if item_index < self.playlist_ids.len() {
                    self.active_playlist_idx = Some(item_index);
                    self.position_secs = 0;
                    self.set_playback_state(PlaybackState::Playing);
                    let id = self.playlist_ids[item_index];
                    self.events.push(WmpEvent::TrackChanged(id));
                    return true;
                }
                false
            }
            (IDC_OPT_TAB, TCN_SELCHANGE) => {
                self.active_options_tab = item_index.min(11);
                true
            }
            (IDC_PROP_TAB, TCN_SELCHANGE) => {
                self.active_props_tab = item_index.min(1);
                true
            }
            (IDC_SEEK_BAR, NM_RELEASEDCAPTURE) => {
                let dur = self.current_item().map(|m| m.duration_secs).unwrap_or(0);
                self.position_secs = (item_index as u32).min(dur);
                self.sync_main_controls();
                true
            }
            _ => false,
        }
    }

    pub fn wm_hscroll(&mut self, control_id: u32, pos: i32) -> bool {
        match control_id {
            IDC_SEEK_BAR => {
                let dur = self.current_item().map(|m| m.duration_secs).unwrap_or(0);
                self.position_secs = (pos.max(0) as u32).min(dur);
                self.sync_main_controls();
                true
            }
            IDC_VOLUME_SLIDER => {
                self.volume = pos.clamp(0, 100) as u8;
                if self.volume > 0 {
                    self.muted = false;
                }
                self.sync_main_controls();
                true
            }
            IDC_EQ_BAND_0..=IDC_EQ_BAND_9 => {
                let band = (control_id - IDC_EQ_BAND_0) as usize;
                self.equalizer.bands[band] = pos.clamp(-12, 12) as i8;
                self.equalizer.preset = "Custom".to_string();
                if let Some(dlg) = &mut self.active_dialog {
                    dlg.set_dlg_item_text(IDC_EQ_PRESET_COMBO, "Custom");
                }
                true
            }
            IDC_VID_HUE_SLIDER => {
                self.video_settings.hue = pos.clamp(-50, 50);
                true
            }
            IDC_VID_BRIGHT_SLIDER => {
                self.video_settings.brightness = pos.clamp(-50, 50);
                true
            }
            IDC_VID_CONTRAST_SLIDER => {
                self.video_settings.contrast = pos.clamp(-50, 50);
                true
            }
            IDC_VID_SAT_SLIDER => {
                self.video_settings.saturation = pos.clamp(-50, 50);
                true
            }
            _ => false,
        }
    }

    pub fn wm_size(&mut self, width: i32, height: i32) -> bool {
        let w = width.max(320);
        let h = height.max(240);
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };

        let top_h = 28;
        let status_h = 22;
        let transport_h = 44;
        let seek_h = 20;
        let body_y = top_h + 4;
        let body_h = (h - body_y - seek_h - transport_h - status_h - 6).max(60);

        let tree_w = (w / 5).clamp(110, 180);
        let list_pane_w = if self.show_list_pane {
            (w / 4).clamp(130, 220)
        } else {
            0
        };
        let stage_x = tree_w + 8;
        let stage_w = (w - stage_x - list_pane_w - if self.show_list_pane { 12 } else { 8 }).max(80);
        let pane_x = stage_x + stage_w + 6;
        let seek_y = body_y + body_h + 4;
        let transport_y = seek_y + seek_h + 4;
        let status_y = h - status_h;

        for c in &mut self.main_window.children {
            match c.control_id {
                IDC_TASKBAR_TAB => {
                    c.rect = PxRect {
                        x: 4,
                        y: 2,
                        w: (w - 220).max(160),
                        h: 24,
                    };
                }
                IDC_NAV_BACK => {
                    c.rect = PxRect {
                        x: (w - 210).max(168),
                        y: 3,
                        w: 22,
                        h: 22,
                    };
                }
                IDC_NAV_FORWARD => {
                    c.rect = PxRect {
                        x: (w - 186).max(192),
                        y: 3,
                        w: 22,
                        h: 22,
                    };
                }
                IDC_SEARCH_EDIT => {
                    c.rect = PxRect {
                        x: (w - 158).max(218),
                        y: 4,
                        w: 152,
                        h: 20,
                    };
                }
                IDC_LIB_TREE => {
                    c.rect = PxRect {
                        x: 4,
                        y: body_y,
                        w: tree_w,
                        h: body_h,
                    };
                }
                IDC_STAGE_HOST | IDC_LIB_LIST => {
                    c.rect = PxRect {
                        x: stage_x,
                        y: body_y,
                        w: stage_w,
                        h: body_h,
                    };
                }
                IDC_PLAYLIST_HEADER => {
                    c.rect = PxRect {
                        x: pane_x,
                        y: body_y,
                        w: list_pane_w,
                        h: 16,
                    };
                }
                IDC_PLAYLIST_LIST => {
                    c.rect = PxRect {
                        x: pane_x,
                        y: body_y + 18,
                        w: list_pane_w,
                        h: (body_h - 44).max(30),
                    };
                }
                IDC_PLAYLIST_CLEAR => {
                    c.rect = PxRect {
                        x: pane_x,
                        y: body_y + body_h - 22,
                        w: (list_pane_w / 2 - 3).max(40),
                        h: 22,
                    };
                }
                IDC_PLAYLIST_SAVE => {
                    c.rect = PxRect {
                        x: pane_x + list_pane_w / 2 + 3,
                        y: body_y + body_h - 22,
                        w: (list_pane_w / 2 - 3).max(40),
                        h: 22,
                    };
                }
                IDC_SEEK_BAR => {
                    c.rect = PxRect {
                        x: 6,
                        y: seek_y,
                        w: (w - 104).max(120),
                        h: seek_h,
                    };
                }
                IDC_TIME_DISPLAY => {
                    c.rect = PxRect {
                        x: w - 92,
                        y: seek_y + 2,
                        w: 86,
                        h: 16,
                    };
                }
                IDC_BTN_SHUFFLE => {
                    c.rect = PxRect {
                        x: 6,
                        y: transport_y + 6,
                        w: 54,
                        h: 24,
                    };
                }
                IDC_BTN_REPEAT => {
                    c.rect = PxRect {
                        x: 64,
                        y: transport_y + 6,
                        w: 54,
                        h: 24,
                    };
                }
                IDC_BTN_STOP => {
                    let cx = w / 2;
                    c.rect = PxRect {
                        x: cx - 108,
                        y: transport_y + 6,
                        w: 44,
                        h: 24,
                    };
                }
                IDC_BTN_PREV => {
                    let cx = w / 2;
                    c.rect = PxRect {
                        x: cx - 60,
                        y: transport_y + 6,
                        w: 38,
                        h: 24,
                    };
                }
                IDC_BTN_PLAY_PAUSE => {
                    let cx = w / 2;
                    c.rect = PxRect {
                        x: cx - 18,
                        y: transport_y + 2,
                        w: 58,
                        h: 32,
                    };
                }
                IDC_BTN_NEXT => {
                    let cx = w / 2;
                    c.rect = PxRect {
                        x: cx + 44,
                        y: transport_y + 6,
                        w: 38,
                        h: 24,
                    };
                }
                IDC_BTN_MUTE => {
                    c.rect = PxRect {
                        x: w - 166,
                        y: transport_y + 6,
                        w: 46,
                        h: 24,
                    };
                }
                IDC_VOLUME_SLIDER => {
                    c.rect = PxRect {
                        x: w - 116,
                        y: transport_y + 8,
                        w: 110,
                        h: 20,
                    };
                }
                IDC_STATUSBAR => {
                    c.rect = PxRect {
                        x: 0,
                        y: status_y,
                        w,
                        h: status_h,
                    };
                }
                _ => {}
            }
        }
        true
    }

    pub fn dialog_command(&mut self, control_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };

        match res_id {
            IDD_OPEN_URL => match control_id {
                IDOK => {
                    let url = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_URL_COMBO))
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if !url.is_empty() {
                        let id = self.next_media_id;
                        self.next_media_id += 1;
                        let title = url
                            .rsplit('/')
                            .next()
                            .filter(|s| !s.is_empty())
                            .unwrap_or(&url)
                            .to_string();
                        self.library.push(MediaItem {
                            id,
                            title,
                            artist: "Internet Stream".to_string(),
                            album: "Network".to_string(),
                            genre: "Stream".to_string(),
                            duration_secs: 240,
                            bitrate_kbps: 128,
                            codec: "Windows Media Audio Stream".to_string(),
                            location: url.clone(),
                            kind: MediaKind::Stream,
                            rating: 3,
                        });
                        self.playlist_ids.push(id);
                        self.active_playlist_idx = Some(self.playlist_ids.len() - 1);
                        self.position_secs = 0;
                        self.rebuild_library_view();
                        self.set_playback_state(PlaybackState::Playing);
                        self.events.push(WmpEvent::OpenedUrl(url));
                    }
                    self.close_dialog();
                    true
                }
                IDC_URL_BROWSE => {
                    if let Some(dlg) = &mut self.active_dialog {
                        dlg.set_dlg_item_text(
                            IDC_URL_COMBO,
                            "C:\\Users\\Public\\Music\\Sample Music\\Kalimba.mp3",
                        );
                    }
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_OPTIONS => match control_id {
                IDC_OPT_AUTO_UPDATES
                | IDC_OPT_KEEP_ON_TOP
                | IDC_OPT_ADD_LOCAL_MEDIA
                | IDC_OPT_RETRIEVE_INFO
                | IDC_OPT_SAVE_HISTORY => {
                    if let Some(dlg) = &mut self.active_dialog {
                        if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == control_id)
                        {
                            c.checked = !c.checked;
                        }
                    }
                    true
                }
                IDC_OPT_APPLY => {
                    self.apply_options_from_dialog();
                    true
                }
                IDOK => {
                    self.apply_options_from_dialog();
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_PROPERTIES => match control_id {
                IDOK => {
                    let updates = self.active_dialog.as_ref().map(|d| {
                        (
                            d.get_dlg_item_text(IDC_PROP_TITLE_EDIT)
                                .unwrap_or("")
                                .to_string(),
                            d.get_dlg_item_text(IDC_PROP_ARTIST_EDIT)
                                .unwrap_or("")
                                .to_string(),
                            d.get_dlg_item_text(IDC_PROP_ALBUM_EDIT)
                                .unwrap_or("")
                                .to_string(),
                        )
                    });
                    if let Some((title, artist, album)) = updates {
                        if let Some(item) = self.current_item_mut() {
                            if !title.is_empty() {
                                item.title = title;
                            }
                            item.artist = artist;
                            item.album = album;
                        }
                    }
                    self.rebuild_library_view();
                    self.sync_main_controls();
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_EQUALIZER => match control_id {
                IDC_EQ_ENABLE => {
                    self.equalizer.enabled = !self.equalizer.enabled;
                    if let Some(dlg) = &mut self.active_dialog {
                        if let Some(c) = dlg
                            .children
                            .iter_mut()
                            .find(|c| c.control_id == IDC_EQ_ENABLE)
                        {
                            c.checked = self.equalizer.enabled;
                        }
                    }
                    true
                }
                IDC_EQ_PRESET_COMBO => {
                    if let Some(preset) = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_EQ_PRESET_COMBO))
                        .map(|s| s.to_string())
                    {
                        self.equalizer.apply_preset(&preset);
                    }
                    true
                }
                IDC_EQ_RESET => {
                    self.equalizer.apply_preset("Default");
                    if let Some(dlg) = &mut self.active_dialog {
                        dlg.set_dlg_item_text(IDC_EQ_PRESET_COMBO, "Default");
                    }
                    true
                }
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_VIDEO_SETTINGS => match control_id {
                IDC_VID_RESET => {
                    self.video_settings = VideoSettingsState::default();
                    true
                }
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_SAVE_PLAYLIST => match control_id {
                IDOK => {
                    let (name, format) = self
                        .active_dialog
                        .as_ref()
                        .map(|d| {
                            (
                                d.get_dlg_item_text(IDC_PL_NAME_EDIT)
                                    .unwrap_or("Untitled Playlist")
                                    .trim()
                                    .to_string(),
                                d.get_dlg_item_text(IDC_PL_FORMAT_COMBO)
                                    .unwrap_or("Windows Media Playlist (*.wpl)")
                                    .to_string(),
                            )
                        })
                        .unwrap_or_else(|| {
                            (
                                "Untitled Playlist".to_string(),
                                "Windows Media Playlist (*.wpl)".to_string(),
                            )
                        });
                    let final_name = if name.is_empty() {
                        "Untitled Playlist".to_string()
                    } else {
                        name
                    };
                    self.saved_playlists.push(SavedPlaylist {
                        name: final_name.clone(),
                        format,
                        item_ids: self.playlist_ids.clone(),
                    });
                    self.events.push(WmpEvent::SavedPlaylist(final_name));
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_ABOUT => match control_id {
                IDC_ABOUT_TECH_SUPPORT => {
                    if let Some(dlg) = &mut self.active_dialog {
                        dlg.set_dlg_item_text(
                            IDC_ABOUT_COPYRIGHT,
                            "WMPlayerApp / wmp.dll 11.0.5721.5262 (x86)",
                        );
                    }
                    true
                }
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)?;
        self.wm_command(entry.cmd);
        Some(entry.cmd)
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xEC, 0xE9, 0xD8, 0xFF]);
        }

        // Classic Windows XP / WMP 11 slate chrome backdrop.
        let mut buf = self
            .main_window
            .render_rgba32(width, height, [0x22, 0x30, 0x48, 0xFF]);

        let w = width as usize;
        let h = height as usize;

        // Render live visualization stage inside IDC_STAGE_HOST when visible.
        if let Some(stage) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_STAGE_HOST && c.visible)
        {
            let r = stage.rect;
            let x0 = (r.x + 2).max(0).min(width as i32);
            let y0 = (r.y + 2).max(0).min(height as i32);
            let sw = (r.w - 4).max(0);
            let sh = (r.h - 4).max(0);
            fill_rect_rgba(&mut buf, w, h, x0, y0, sw, sh, [0x0A, 0x10, 0x1E, 0xFF]);

            if self.visualization != VisualizationMode::None && sw > 24 && sh > 24 {
                let bars = 16i32;
                let gap = 3i32;
                let bar_w = ((sw - gap * (bars + 1)) / bars).max(3);
                let base_y = y0 + sh - 8;
                let max_h = (sh - 20).max(8);
                let active_boost = if self.playback_state == PlaybackState::Playing {
                    1.0f32
                } else {
                    0.28f32
                };
                for i in 0..bars {
                    let phase = (self.vis_phase as i32 + i * 3) % 12;
                    let wave = (12 - (phase - 6).abs()) as f32 / 12.0;
                    let eq_gain = if self.equalizer.enabled {
                        let b = self.equalizer.bands[(i as usize * 10) / (bars as usize)];
                        (1.0 + (b as f32) * 0.04).clamp(0.5, 1.4)
                    } else {
                        1.0
                    };
                    let bh = ((max_h as f32) * wave * active_boost * eq_gain) as i32;
                    let bh = bh.clamp(4, max_h);
                    let bx = x0 + gap + i * (bar_w + gap);
                    let col = match self.visualization {
                        VisualizationMode::BarsAndWaves => [0x24, 0xC8, 0x6A, 0xFF],
                        VisualizationMode::Alchemy => [0x40, 0x98, 0xFF, 0xFF],
                        VisualizationMode::Battery => [0xE0, 0x88, 0x20, 0xFF],
                        VisualizationMode::None => [0x0A, 0x10, 0x1E, 0xFF],
                    };
                    fill_rect_rgba(&mut buf, w, h, bx, base_y - bh, bar_w, bh, col);
                    // Classic WMP peak cap
                    fill_rect_rgba(
                        &mut buf,
                        w,
                        h,
                        bx,
                        (base_y - bh - 3).max(y0 + 2),
                        bar_w,
                        2,
                        [0xD8, 0xF8, 0xFF, 0xFF],
                    );
                }
            }
        }

        // Render live seek progress fill inside IDC_SEEK_BAR.
        if let Some(seek) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_SEEK_BAR && c.visible)
        {
            let r = seek.rect;
            let track_y = r.y + (r.h / 2) - 2;
            fill_rect_rgba(&mut buf, w, h, r.x + 2, track_y, (r.w - 4).max(0), 5, [0x14, 0x1D, 0x2D, 0xFF]);
            let dur = self.current_item().map(|m| m.duration_secs).unwrap_or(0);
            if dur > 0 && r.w > 6 {
                let fill_w = (((self.position_secs.min(dur) as i64) * ((r.w - 6) as i64))
                    / (dur as i64)) as i32;
                fill_rect_rgba(
                    &mut buf,
                    w,
                    h,
                    r.x + 3,
                    track_y + 1,
                    fill_w.max(2),
                    3,
                    [0x36, 0x9E, 0xF5, 0xFF],
                );
            }
        }

        buf
    }

    fn set_playback_state(&mut self, state: PlaybackState) {
        self.playback_state = state;
        self.events.push(WmpEvent::PlaybackChanged(state));
        self.sync_main_controls();
    }

    fn advance_track(&mut self, from_end: bool) {
        if self.playlist_ids.is_empty() {
            self.active_playlist_idx = None;
            self.position_secs = 0;
            self.set_playback_state(PlaybackState::Stopped);
            return;
        }
        let len = self.playlist_ids.len();
        let cur = self.active_playlist_idx.unwrap_or(0);
        let next = if self.shuffle && len > 1 {
            (cur + 2) % len
        } else if cur + 1 < len {
            cur + 1
        } else if self.repeat || !from_end {
            0
        } else {
            self.position_secs = 0;
            self.set_playback_state(PlaybackState::Stopped);
            return;
        };
        self.active_playlist_idx = Some(next);
        self.position_secs = 0;
        let id = self.playlist_ids[next];
        self.events.push(WmpEvent::TrackChanged(id));
        self.sync_main_controls();
    }

    fn previous_track(&mut self) {
        if self.playlist_ids.is_empty() {
            return;
        }
        let len = self.playlist_ids.len();
        let cur = self.active_playlist_idx.unwrap_or(0);
        let prev = if cur > 0 { cur - 1 } else { len - 1 };
        self.active_playlist_idx = Some(prev);
        self.position_secs = 0;
        let id = self.playlist_ids[prev];
        self.events.push(WmpEvent::TrackChanged(id));
        self.sync_main_controls();
    }

    fn apply_options_from_dialog(&mut self) {
        let Some(dlg) = &self.active_dialog else {
            return;
        };
        for c in &dlg.children {
            match c.control_id {
                IDC_OPT_AUTO_UPDATES => self.options.auto_updates = c.checked,
                IDC_OPT_KEEP_ON_TOP => self.options.keep_on_top = c.checked,
                IDC_OPT_ADD_LOCAL_MEDIA => self.options.add_local_media = c.checked,
                IDC_OPT_RETRIEVE_INFO => self.options.retrieve_media_info = c.checked,
                IDC_OPT_SAVE_HISTORY => self.options.save_history = c.checked,
                IDC_OPT_BUFFER_EDIT => {
                    if let Ok(sec) = c.text.trim().parse::<u32>() {
                        self.options.buffer_seconds = sec.clamp(1, 60);
                    }
                }
                IDC_OPT_RIP_FORMAT_COMBO => {
                    if !c.text.trim().is_empty() {
                        self.options.rip_format = c.text.trim().to_string();
                    }
                }
                _ => {}
            }
        }
    }

    fn rebuild_library_view(&mut self) {
        let query = self.library_search.trim().to_lowercase();
        let mut items: Vec<&MediaItem> = self
            .library
            .iter()
            .filter(|m| match self.library_category {
                LibraryCategory::AllMedia => true,
                LibraryCategory::Music => m.kind == MediaKind::Audio,
                LibraryCategory::Videos => m.kind == MediaKind::Video,
                LibraryCategory::Playlists => true,
                LibraryCategory::HighRated => m.rating >= 4,
            })
            .filter(|m| {
                if query.is_empty() {
                    return true;
                }
                m.title.to_lowercase().contains(&query)
                    || m.artist.to_lowercase().contains(&query)
                    || m.album.to_lowercase().contains(&query)
                    || m.genre.to_lowercase().contains(&query)
            })
            .collect();

        items.sort_by(|a, b| {
            let ord = match self.library_sort {
                LibrarySortColumn::Title => a.title.to_lowercase().cmp(&b.title.to_lowercase()),
                LibrarySortColumn::Artist => a.artist.to_lowercase().cmp(&b.artist.to_lowercase()),
                LibrarySortColumn::Album => a.album.to_lowercase().cmp(&b.album.to_lowercase()),
                LibrarySortColumn::Length => a.duration_secs.cmp(&b.duration_secs),
                LibrarySortColumn::Rating => a.rating.cmp(&b.rating),
            };
            if self.library_sort_asc {
                ord
            } else {
                ord.reverse()
            }
        });

        self.filtered_library_ids = items.into_iter().map(|m| m.id).collect();
        if self.selected_library_idx >= self.filtered_library_ids.len() {
            self.selected_library_idx = 0;
        }
    }

    fn sync_main_controls(&mut self) {
        let is_now_playing = self.active_tab == WmpTab::NowPlaying;
        let show_pane = self.show_list_pane;
        let tab_label = self.active_tab.label().to_string();
        let cat_label = self.library_category.label().to_string();
        let play_btn_text = if self.playback_state == PlaybackState::Playing {
            "Pause"
        } else {
            "Play"
        };
        let mute_btn_text = if self.muted { "Unmute" } else { "Mute" };
        let shuffle_text = if self.shuffle { "Shuffle*" } else { "Shuffle" };
        let repeat_text = if self.repeat { "Repeat*" } else { "Repeat" };

        let (track_title, duration) = self
            .current_item()
            .map(|m| (format!("{} - {}", m.artist, m.title), m.duration_secs))
            .unwrap_or_else(|| ("No media loaded".to_string(), 0));

        let time_text = format!(
            "{} / {}",
            format_mm_ss(self.position_secs),
            format_mm_ss(duration)
        );
        let state_str = match self.playback_state {
            PlaybackState::Stopped => "Stopped",
            PlaybackState::Playing => "Playing",
            PlaybackState::Paused => "Paused",
        };
        let status_text = format!(
            "{}: {} | {} items | Vol {}%{}",
            state_str,
            track_title,
            self.playlist_ids.len(),
            self.volume,
            if self.muted { " (Muted)" } else { "" }
        );

        let playlist_summary = self
            .playlist_ids
            .iter()
            .enumerate()
            .filter_map(|(i, id)| {
                let item = self.library.iter().find(|m| m.id == *id)?;
                let marker = if self.active_playlist_idx == Some(i) {
                    "> "
                } else {
                    "  "
                };
                Some(format!("{}{}", marker, item.title))
            })
            .collect::<Vec<_>>()
            .join("\n");

        let lib_summary = format!(
            "{} ({} items)",
            cat_label,
            self.filtered_library_ids.len()
        );

        self.main_window.title = if self.playback_state == PlaybackState::Stopped {
            "Windows Media Player".to_string()
        } else {
            format!("{} - Windows Media Player", track_title)
        };

        for c in &mut self.main_window.children {
            match c.control_id {
                IDC_TASKBAR_TAB => c.text = tab_label.clone(),
                IDC_LIB_TREE => c.text = cat_label.clone(),
                IDC_STAGE_HOST => {
                    c.visible = is_now_playing;
                    c.text = track_title.clone();
                }
                IDC_LIB_LIST => {
                    c.visible = !is_now_playing;
                    c.text = lib_summary.clone();
                }
                IDC_PLAYLIST_HEADER | IDC_PLAYLIST_CLEAR | IDC_PLAYLIST_SAVE => {
                    c.visible = show_pane;
                }
                IDC_PLAYLIST_LIST => {
                    c.visible = show_pane;
                    c.text = playlist_summary.clone();
                }
                IDC_TIME_DISPLAY => c.text = time_text.clone(),
                IDC_BTN_SHUFFLE => {
                    c.text = shuffle_text.to_string();
                    c.checked = self.shuffle;
                }
                IDC_BTN_REPEAT => {
                    c.text = repeat_text.to_string();
                    c.checked = self.repeat;
                }
                IDC_BTN_PLAY_PAUSE => c.text = play_btn_text.to_string(),
                IDC_BTN_MUTE => {
                    c.text = mute_btn_text.to_string();
                    c.checked = self.muted;
                }
                IDC_STATUSBAR => c.text = status_text.clone(),
                _ => {}
            }
        }
    }
}

impl Default for WmpRecomp {
    fn default() -> Self {
        Self::new()
    }
}

fn default_sample_library() -> Vec<MediaItem> {
    vec![
        MediaItem {
            id: 1,
            title: "Symphony No. 9 (Scherzo)".to_string(),
            artist: "Ludwig van Beethoven".to_string(),
            album: "Sample Music".to_string(),
            genre: "Classical".to_string(),
            duration_secs: 75,
            bitrate_kbps: 192,
            codec: "Windows Media Audio 9.2".to_string(),
            location: "C:\\Documents and Settings\\All Users\\Documents\\My Music\\Sample Music\\Beethoven's Symphony No. 9 (Scherzo).wma".to_string(),
            kind: MediaKind::Audio,
            rating: 5,
        },
        MediaItem {
            id: 2,
            title: "Like Humans Do".to_string(),
            artist: "David Byrne".to_string(),
            album: "Look into the Eyeball".to_string(),
            genre: "Rock".to_string(),
            duration_secs: 213,
            bitrate_kbps: 128,
            codec: "Windows Media Audio 9.2".to_string(),
            location: "C:\\Documents and Settings\\All Users\\Documents\\My Music\\Sample Music\\David Byrne - Like Humans Do.wma".to_string(),
            kind: MediaKind::Audio,
            rating: 4,
        },
        MediaItem {
            id: 3,
            title: "Highway Blues".to_string(),
            artist: "New Stories".to_string(),
            album: "Speakin' Out".to_string(),
            genre: "Jazz".to_string(),
            duration_secs: 93,
            bitrate_kbps: 192,
            codec: "Windows Media Audio 9.2".to_string(),
            location: "C:\\Documents and Settings\\All Users\\Documents\\My Music\\Sample Music\\New Stories (Highway Blues).wma".to_string(),
            kind: MediaKind::Audio,
            rating: 4,
        },
        MediaItem {
            id: 4,
            title: "Kalimba".to_string(),
            artist: "Mr. Scruff".to_string(),
            album: "Ninja Tuna".to_string(),
            genre: "Electronic".to_string(),
            duration_secs: 348,
            bitrate_kbps: 192,
            codec: "MPEG Layer-3".to_string(),
            location: "C:\\Users\\Public\\Music\\Sample Music\\Kalimba.mp3".to_string(),
            kind: MediaKind::Audio,
            rating: 5,
        },
        MediaItem {
            id: 5,
            title: "Sleep Away".to_string(),
            artist: "Bob Acri".to_string(),
            album: "Bob Acri".to_string(),
            genre: "Jazz".to_string(),
            duration_secs: 200,
            bitrate_kbps: 192,
            codec: "MPEG Layer-3".to_string(),
            location: "C:\\Users\\Public\\Music\\Sample Music\\Sleep Away.mp3".to_string(),
            kind: MediaKind::Audio,
            rating: 3,
        },
        MediaItem {
            id: 6,
            title: "Wildlife".to_string(),
            artist: "Microsoft".to_string(),
            album: "Sample Videos".to_string(),
            genre: "Documentary".to_string(),
            duration_secs: 30,
            bitrate_kbps: 5942,
            codec: "Windows Media Video 9".to_string(),
            location: "C:\\Users\\Public\\Videos\\Sample Videos\\Wildlife.wmv".to_string(),
            kind: MediaKind::Video,
            rating: 4,
        },
    ]
}

fn format_mm_ss(total_secs: u32) -> String {
    let mins = total_secs / 60;
    let secs = total_secs % 60;
    format!("{:02}:{:02}", mins, secs)
}

fn fill_rect_rgba(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    col: [u8; 4],
) {
    if rw <= 0 || rh <= 0 {
        return;
    }
    let x0 = x.max(0).min(w as i32) as usize;
    let y0 = y.max(0).min(h as i32) as usize;
    let x1 = (x + rw).max(0).min(w as i32) as usize;
    let y1 = (y + rh).max(0).min(h as i32) as usize;
    for py in y0..y1 {
        let row = py * w * 4;
        for px in x0..x1 {
            let i = row + px * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn count_menu_items(items: &[RecompMenuItem]) -> usize {
        items
            .iter()
            .map(|item| 1 + count_menu_items(item.children))
            .sum()
    }

    #[test]
    fn pe_metadata_dialogs_controls_menus_and_accels() {
        assert_eq!(PE_FILE_NAME, "wmplayer.exe");
        assert_eq!(PE_VERSION, "11.0.5721.5262");
        assert_eq!(PE_ARCH, "x86");
        assert_eq!(PE_BYTES, 166_912);
        assert_eq!(PE_ENTRY_RVA, 0x0000_18A0);
        assert_eq!(PE_SECTION_COUNT, 4);
        assert_eq!(PE_IMPORT_DLLS.len(), 12);
        assert_eq!(WMP_APP_CLASS, "WMPlayerApp");

        assert_eq!(ALL_DIALOGS.len(), 8);
        assert_eq!(DLG_MAIN.controls.len(), 22);
        assert_eq!(DLG_OPEN_URL.controls.len(), 6);
        assert_eq!(DLG_OPTIONS.controls.len(), 14);
        assert_eq!(DLG_PROPERTIES.controls.len(), 17);
        assert_eq!(DLG_EQUALIZER.controls.len(), 15);
        assert_eq!(DLG_VIDEO_SETTINGS.controls.len(), 10);
        assert_eq!(DLG_SAVE_PLAYLIST.controls.len(), 6);
        assert_eq!(DLG_ABOUT.controls.len(), 5);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 95);

        assert_eq!(ALL_MENUS.len(), 3);
        assert_eq!(MENU_MAIN.len(), 5);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[1].text, "&View");
        assert_eq!(MENU_MAIN[2].text, "&Play");
        assert_eq!(MENU_MAIN[3].text, "&Tools");
        assert_eq!(MENU_MAIN[4].text, "&Help");
        assert_eq!(count_menu_items(MENU_MAIN), 5 + 13 + 26 + 21 + 7 + 5);
        assert_eq!(count_menu_items(MENU_PLAYLIST_CTX), 15);
        assert_eq!(count_menu_items(MENU_LIBRARY_CTX), 11);
        assert_eq!(ACCEL_MAIN.len(), 27);
    }

    #[test]
    fn exact_hwnd_order_main_window_and_all_modal_dialogs() {
        let mut app = WmpRecomp::new();
        assert_eq!(app.main_window.root_hwnd, WmpRecomp::MAIN_BASE_HWND);
        assert_eq!(app.main_window.children.len(), DLG_MAIN_CONTROLS.len());

        let ids: Vec<u32> = app
            .main_window
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(
            ids,
            vec![
                IDC_TASKBAR_TAB,
                IDC_NAV_BACK,
                IDC_NAV_FORWARD,
                IDC_SEARCH_EDIT,
                IDC_LIB_TREE,
                IDC_STAGE_HOST,
                IDC_LIB_LIST,
                IDC_PLAYLIST_HEADER,
                IDC_PLAYLIST_LIST,
                IDC_PLAYLIST_CLEAR,
                IDC_PLAYLIST_SAVE,
                IDC_SEEK_BAR,
                IDC_TIME_DISPLAY,
                IDC_BTN_SHUFFLE,
                IDC_BTN_REPEAT,
                IDC_BTN_STOP,
                IDC_BTN_PREV,
                IDC_BTN_PLAY_PAUSE,
                IDC_BTN_NEXT,
                IDC_BTN_MUTE,
                IDC_VOLUME_SLIDER,
                IDC_STATUSBAR,
            ]
        );
        for (i, child) in app.main_window.children.iter().enumerate() {
            assert_eq!(child.hwnd, WmpRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        for spec in ALL_DIALOGS {
            assert!(app.open_dialog(spec.res_id));
            let dlg = app.active_dialog.as_ref().expect("active dialog tree");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, WmpRecomp::DIALOG_BASE_HWND + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn live_transport_playback_tick_volume_and_accelerators() {
        let mut app = WmpRecomp::new();
        assert_eq!(app.playback_state, PlaybackState::Stopped);
        assert_eq!(app.active_playlist_idx, Some(0));

        // Ctrl+P toggles Play / Pause.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'P' as u16),
            Some(IDM_PLAY_PAUSE)
        );
        assert_eq!(app.playback_state, PlaybackState::Playing);
        assert_eq!(
            app.main_window.get_dlg_item_text(IDC_BTN_PLAY_PAUSE),
            Some("Pause")
        );

        // Tick playback forward and verify time display + auto-advance.
        app.tick_playback(15);
        assert_eq!(app.position_secs, 15);
        assert_eq!(
            app.main_window.get_dlg_item_text(IDC_TIME_DISPLAY),
            Some("00:15 / 01:15")
        );
        app.tick_playback(65);
        assert_eq!(app.active_playlist_idx, Some(1));
        assert_eq!(app.position_secs, 0);

        // Shuffle, Repeat, Volume Up/Down/Mute via accelerators.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'H' as u16),
            Some(IDM_PLAY_SHUFFLE)
        );
        assert!(app.shuffle);
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'T' as u16),
            Some(IDM_PLAY_REPEAT)
        );
        assert!(app.repeat);

        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0078),
            Some(IDM_PLAY_VOLUME_UP)
        );
        assert_eq!(app.volume, 85);
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0077),
            Some(IDM_PLAY_VOLUME_DOWN)
        );
        assert_eq!(app.volume, 75);
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0076),
            Some(IDM_PLAY_VOLUME_MUTE)
        );
        assert!(app.muted);

        // Speed and Stop.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL | FSHIFT, b'G' as u16),
            Some(IDM_PLAY_SPEED_FAST)
        );
        assert_eq!(app.play_speed.rate_percent(), 140);
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'S' as u16),
            Some(IDM_PLAY_STOP)
        );
        assert_eq!(app.playback_state, PlaybackState::Stopped);
        assert_eq!(app.position_secs, 0);
    }

    #[test]
    fn live_library_navigation_search_sort_and_playlist_management() {
        let mut app = WmpRecomp::new();
        assert_eq!(app.active_tab, WmpTab::NowPlaying);

        // Switch to Library tab via WM_NOTIFY TCN_SELCHANGE.
        assert!(app.wm_notify(IDC_TASKBAR_TAB, TCN_SELCHANGE, 1));
        assert_eq!(app.active_tab, WmpTab::Library);
        assert!(!app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_STAGE_HOST)
            .unwrap()
            .visible);
        assert!(app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_LIB_LIST)
            .unwrap()
            .visible);

        // Back / Forward navigation buttons.
        assert!(app.wm_command(IDC_NAV_BACK as u16));
        assert_eq!(app.active_tab, WmpTab::NowPlaying);
        assert!(app.wm_command(IDC_NAV_FORWARD as u16));
        assert_eq!(app.active_tab, WmpTab::Library);

        // Filter Library tree to Videos.
        assert!(app.wm_notify(IDC_LIB_TREE, TVN_SELCHANGEDW, 2));
        assert_eq!(app.filtered_library().len(), 1);
        assert_eq!(app.filtered_library()[0].title, "Wildlife");

        // Switch back to All Media and search by query.
        assert!(app.wm_notify(IDC_LIB_TREE, TVN_SELCHANGEDW, 0));
        app.set_library_search("jazz");
        assert_eq!(app.filtered_library().len(), 2);

        // Sort by Length via LVN_COLUMNCLICK.
        assert!(app.wm_notify(IDC_LIB_LIST, LVN_COLUMNCLICK, 3));
        assert_eq!(app.filtered_library()[0].title, "Highway Blues");
        assert!(app.wm_notify(IDC_LIB_LIST, LVN_COLUMNCLICK, 3));
        assert_eq!(app.filtered_library()[0].title, "Sleep Away");

        // Playlist reorder, remove, and clear.
        let first_id = app.playlist_ids[0];
        let second_id = app.playlist_ids[1];
        app.active_playlist_idx = Some(0);
        assert!(app.wm_command(IDM_CTX_MOVE_DOWN));
        assert_eq!(app.playlist_ids[0], second_id);
        assert_eq!(app.playlist_ids[1], first_id);
        assert!(app.wm_command(IDM_CTX_MOVE_UP));
        assert_eq!(app.playlist_ids[0], first_id);

        let before = app.playlist_ids.len();
        assert!(app.wm_command(IDM_CTX_REMOVE_FROM_LIST));
        assert_eq!(app.playlist_ids.len(), before - 1);
        assert!(app.wm_command(IDC_PLAYLIST_CLEAR as u16));
        assert!(app.playlist_ids.is_empty());
    }

    #[test]
    fn live_modal_dialogs_url_options_properties_eq_video_and_save_playlist() {
        let mut app = WmpRecomp::new();

        // Open URL adds a new streaming item and starts playing it.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'U' as u16),
            Some(IDM_FILE_OPEN_URL)
        );
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_URL_COMBO, "http://radio.example/live.wma");
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
        assert_eq!(app.playback_state, PlaybackState::Playing);
        assert_eq!(app.current_item().unwrap().title, "live.wma");

        // Properties dialog edits current track metadata.
        assert!(app.wm_command(IDM_FILE_PROPERTIES));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_PROP_TITLE_EDIT, "Live Radio Stream");
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.current_item().unwrap().title, "Live Radio Stream");

        // Options dialog toggles settings and changes buffer seconds.
        assert!(app.wm_command(IDM_TOOLS_OPTIONS));
        assert!(app.wm_notify(IDC_OPT_TAB, TCN_SELCHANGE, 4));
        assert_eq!(app.active_options_tab, 4);
        assert!(app.dialog_command(IDC_OPT_KEEP_ON_TOP));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_OPT_BUFFER_EDIT, "12");
        assert!(app.dialog_command(IDOK));
        assert!(app.options.keep_on_top);
        assert_eq!(app.options.buffer_seconds, 12);

        // Graphic Equalizer dialog enables EQ, adjusts band via WM_HSCROLL, and resets.
        assert!(app.wm_command(IDM_VIEW_ENHANCEMENTS_EQ));
        assert!(app.dialog_command(IDC_EQ_ENABLE));
        assert!(app.equalizer.enabled);
        assert!(app.wm_hscroll(IDC_EQ_BAND_0, 6));
        assert_eq!(app.equalizer.bands[0], 6);
        assert_eq!(app.equalizer.preset, "Custom");
        assert!(app.dialog_command(IDC_EQ_RESET));
        assert_eq!(app.equalizer.bands[0], 0);
        assert!(app.dialog_command(IDOK));

        // Video Settings dialog adjusts brightness and resets.
        assert!(app.wm_command(IDM_VIEW_ENHANCEMENTS_VIDEO));
        assert!(app.wm_hscroll(IDC_VID_BRIGHT_SLIDER, 25));
        assert_eq!(app.video_settings.brightness, 25);
        assert!(app.dialog_command(IDC_VID_RESET));
        assert_eq!(app.video_settings.brightness, 0);
        assert!(app.dialog_command(IDOK));

        // Save Playlist As dialog saves current playlist.
        assert!(app.wm_command(IDM_FILE_SAVE_NOW_PLAYING_AS));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_PL_NAME_EDIT, "XP Favorites");
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.saved_playlists.len(), 1);
        assert_eq!(app.saved_playlists[0].name, "XP Favorites");

        // About dialog tech support button + close.
        assert!(app.wm_command(IDM_HELP_ABOUT));
        assert!(app.dialog_command(IDC_ABOUT_TECH_SUPPORT));
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
    }

    #[test]
    fn wm_size_hscroll_and_render_rgba32() {
        let mut app = WmpRecomp::new();
        let lparam = (520u32 << 16) | 760u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 760);
        assert_eq!(app.main_window.client_size.h, 520);

        let status = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_STATUSBAR)
            .expect("status bar");
        assert_eq!(status.rect.y, 520 - 22);
        assert_eq!(status.rect.w, 760);

        // Start playback and seek to 30 seconds.
        assert!(app.wm_command(IDM_PLAY_PAUSE));
        assert!(app.dispatch_message(WM_HSCROLL, IDC_SEEK_BAR, 30));
        assert_eq!(app.position_secs, 30);

        // Render main window and verify green Bars and Waves visualization + blue seek fill.
        let rgba = app.render_rgba32(760, 520);
        assert_eq!(rgba.len(), 760 * 520 * 4);
        assert!(rgba
            .chunks_exact(4)
            .any(|px| px == [0x24, 0xC8, 0x6A, 0xFF]));
        assert!(rgba
            .chunks_exact(4)
            .any(|px| px == [0x36, 0x9E, 0xF5, 0xFF]));

        // Verify modal dialog render path.
        assert!(app.wm_command(IDM_HELP_ABOUT));
        let dlg_rgba = app.render_rgba32(360, 180);
        assert_eq!(dlg_rgba.len(), 360 * 180 * 4);
        assert!(dlg_rgba
            .chunks_exact(4)
            .any(|px| px != [0xEC, 0xE9, 0xD8, 0xFF]));
    }
}
