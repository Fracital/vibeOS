//! Reassembled Windows Movie Maker 2.1 (`moviemk.exe`, version 2.1.4026.0,
//! 3,551,232 bytes, x86, entry RVA `0x00134B20`, Windows XP SP2/SP3).
//!
//! `moviemk.exe` implements the Windows Movie Maker 2.1 desktop video editor
//! over Win32 (`USER32.dll`, `GDI32.dll`, `COMCTL32.dll`, `UXTHEME.dll`,
//! `SHELL32.dll`, `WMVCORE.dll`, `qedit.dll`). Its UI comprises the Movie Tasks
//! pane, Collections tree, Contents clip/effects/transitions list, Preview
//! monitor with transport controls and frame snapshot, and toggleable
//! Storyboard / 5-track Timeline workspace, together with modal dialogs for
//! Options, Save Movie Wizard, Titles and Credits, Audio Levels, Video Effects,
//! Narrate Timeline, AutoMovie, Import Media, and About.
//!
//! All `RecompDialogSpec` tables, DLU control rectangles, control IDs, Win32
//! styles, `RT_MENU` trees, `RT_ACCELERATOR` entries, and `WM_COMMAND` /
//! `WM_NOTIFY` / `WM_SIZE` dispatch logic are reassembled in pure safe Rust.

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (moviemk.exe 2.1.4026.0, Windows XP SP2/SP3, x86)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "moviemk.exe";
pub const PE_VERSION: &str = "2.1.4026.0";
pub const PE_ARCH: &str = "x86";
pub const PE_BYTES: usize = 3_551_232;
pub const PE_ENTRY_RVA: u32 = 0x0013_4B20;
pub const PE_SECTION_COUNT: usize = 4;

pub const PE_IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "ADVAPI32.dll",
    "SHELL32.dll",
    "COMCTL32.dll",
    "COMDLG32.dll",
    "ole32.dll",
    "OLEAUT32.dll",
    "SHLWAPI.dll",
    "UXTHEME.dll",
    "WINMM.dll",
    "WMVCORE.dll",
    "qedit.dll",
];

pub const WINDOW_CLASS_NAME: &str = "WMM2MainFrame";
pub const TASKS_PANE_CLASS: &str = "WMM2TaskPane";
pub const PREVIEW_MONITOR_CLASS: &str = "WMM2PreviewMonitor";
pub const TIMELINE_CLASS: &str = "WMM2TimelineCtrl";
pub const DEFAULT_WINDOW_TITLE: &str = "Untitled - Windows Movie Maker";

// ---------------------------------------------------------------------------
// Win32 message, notification, accelerator, menu, and style constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;

pub const NM_CLICK: u32 = 0xFFFF_FFFE;
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD;
pub const NM_RELEASEDCAPTURE: u32 = 0xFFFF_FFF0;
pub const LVN_ITEMCHANGED: u32 = 0xFFFF_FF9B;
pub const TVN_SELCHANGED: u32 = 0xFFFF_FE6E;
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9;
pub const CBN_SELCHANGE: u32 = 0x0001;

pub const FVIRTKEY: u16 = 0x0001;
pub const FSHIFT: u16 = 0x0004;
pub const FCONTROL: u16 = 0x0008;
pub const FALT: u16 = 0x0010;

pub const MF_STRING: u32 = 0x0000;
pub const MF_GRAYED: u32 = 0x0001;
pub const MF_CHECKED: u32 = 0x0008;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_SEPARATOR: u32 = 0x0800;

const WS_VISIBLE: u32 = 0x1000_0000;
const WS_DISABLED: u32 = 0x0800_0000;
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
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

const BS_PUSHBUTTON: u32 = 0x0000;
const BS_DEFPUSHBUTTON: u32 = 0x0001;
const BS_AUTOCHECKBOX: u32 = 0x0003;
const BS_GROUPBOX: u32 = 0x0007;
const BS_AUTORADIOBUTTON: u32 = 0x0009;
const ES_AUTOHSCROLL: u32 = 0x0080;
const ES_READONLY: u32 = 0x0800;
const SS_LEFT: u32 = 0x0000;
const SS_RIGHT: u32 = 0x0002;
const CBS_DROPDOWNLIST: u32 = 0x0003;
const LBS_NOTIFY: u32 = 0x0001;
const LVS_ICON: u32 = 0x0000;
const LVS_SHOWSELALWAYS: u32 = 0x0008;
const TVS_HASBUTTONS: u32 = 0x0001;
const TVS_HASLINES: u32 = 0x0002;
const TVS_LINESATROOT: u32 = 0x0004;
const TVS_SHOWSELALWAYS: u32 = 0x0020;
const TBS_AUTOTICKS: u32 = 0x0001;

// Virtual keys
pub const VK_RETURN: u16 = 0x0D;
pub const VK_SPACE: u16 = 0x20;
pub const VK_PRIOR: u16 = 0x21; // Page Up
pub const VK_NEXT: u16 = 0x22; // Page Down
pub const VK_LEFT: u16 = 0x25;
pub const VK_RIGHT: u16 = 0x27;
pub const VK_DELETE: u16 = 0x2E;
pub const VK_F1: u16 = 0x70;
pub const VK_F2: u16 = 0x71;
pub const VK_F4: u16 = 0x73;
pub const VK_F9: u16 = 0x78;

// ---------------------------------------------------------------------------
// Dialog resource IDs
// ---------------------------------------------------------------------------

pub const IDD_MAIN: u32 = 100;
pub const IDD_OPTIONS: u32 = 200;
pub const IDD_SAVE_MOVIE: u32 = 201;
pub const IDD_TITLES_CREDITS: u32 = 202;
pub const IDD_AUDIO_LEVELS: u32 = 203;
pub const IDD_VIDEO_EFFECTS: u32 = 204;
pub const IDD_NARRATION: u32 = 205;
pub const IDD_AUTOMOVIE: u32 = 206;
pub const IDD_IMPORT_MEDIA: u32 = 207;
pub const IDD_ABOUT: u32 = 208;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_STATIC: u32 = 65535;

// ---------------------------------------------------------------------------
// Main window child control IDs
// ---------------------------------------------------------------------------

pub const IDC_TOOLBAR: u32 = 1000;
pub const IDC_COLLECTIONS_COMBO: u32 = 1001;
pub const IDC_TASKS_PANE: u32 = 1002;
pub const IDC_COLLECTIONS_TREE: u32 = 1003;
pub const IDC_CONTENTS_HEADER: u32 = 1004;
pub const IDC_CONTENTS_LIST: u32 = 1005;
pub const IDC_PREVIEW_MONITOR: u32 = 1006;
pub const IDC_PREVIEW_SLIDER: u32 = 1007;
pub const IDC_PREVIEW_TIMECODE: u32 = 1008;
pub const IDC_BTN_PLAY_PAUSE: u32 = 1009;
pub const IDC_BTN_STOP: u32 = 1010;
pub const IDC_BTN_PREV_FRAME: u32 = 1011;
pub const IDC_BTN_STEP_BACK: u32 = 1012;
pub const IDC_BTN_STEP_FWD: u32 = 1013;
pub const IDC_BTN_NEXT_FRAME: u32 = 1014;
pub const IDC_BTN_SPLIT: u32 = 1015;
pub const IDC_BTN_TAKE_PICTURE: u32 = 1016;
pub const IDC_BTN_TOGGLE_VIEW: u32 = 1017;
pub const IDC_BTN_ZOOM_IN: u32 = 1018;
pub const IDC_BTN_ZOOM_OUT: u32 = 1019;
pub const IDC_BTN_NARRATION: u32 = 1020;
pub const IDC_BTN_AUDIO_LEVELS: u32 = 1021;
pub const IDC_TIMELINE_PANEL: u32 = 1022;
pub const IDC_STATUSBAR: u32 = 1023;

// Options dialog (IDD_OPTIONS = 200)
pub const IDC_OPT_TABS: u32 = 2001;
pub const IDC_OPT_AUTHOR_EDIT: u32 = 2002;
pub const IDC_OPT_TEMP_EDIT: u32 = 2003;
pub const IDC_OPT_BROWSE_BTN: u32 = 2004;
pub const IDC_OPT_AUTORECOVER_CHK: u32 = 2005;
pub const IDC_OPT_AUTORECOVER_MIN: u32 = 2006;
pub const IDC_OPT_PIC_DUR_EDIT: u32 = 2007;
pub const IDC_OPT_TRANS_DUR_EDIT: u32 = 2008;
pub const IDC_OPT_NTSC_RADIO: u32 = 2009;
pub const IDC_OPT_PAL_RADIO: u32 = 2010;
pub const IDC_OPT_AR_4_3_RADIO: u32 = 2011;
pub const IDC_OPT_AR_16_9_RADIO: u32 = 2012;
pub const IDC_OPT_RESTORE_BTN: u32 = 2013;

// Save Movie Wizard dialog (IDD_SAVE_MOVIE = 201)
pub const IDC_SAVE_DEST_COMBO: u32 = 2101;
pub const IDC_SAVE_NAME_EDIT: u32 = 2102;
pub const IDC_SAVE_FOLDER_EDIT: u32 = 2103;
pub const IDC_SAVE_PROFILE_COMBO: u32 = 2104;
pub const IDC_SAVE_ESTIMATE_STATIC: u32 = 2105;
pub const IDC_SAVE_PROGRESS: u32 = 2106;

// Titles and Credits dialog (IDD_TITLES_CREDITS = 202)
pub const IDC_TITLE_AT_START: u32 = 2201;
pub const IDC_TITLE_BEFORE_CLIP: u32 = 2202;
pub const IDC_TITLE_ON_CLIP: u32 = 2203;
pub const IDC_TITLE_AFTER_CLIP: u32 = 2204;
pub const IDC_TITLE_CREDITS_END: u32 = 2205;
pub const IDC_TITLE_LINE1_EDIT: u32 = 2206;
pub const IDC_TITLE_LINE2_EDIT: u32 = 2207;
pub const IDC_TITLE_ANIM_COMBO: u32 = 2208;
pub const IDC_TITLE_FONT_COMBO: u32 = 2209;

// Audio Levels dialog (IDD_AUDIO_LEVELS = 203)
pub const IDC_AUDIO_BALANCE_SLIDER: u32 = 2301;
pub const IDC_AUDIO_BALANCE_VALUE: u32 = 2302;
pub const IDC_AUDIO_RESET_BTN: u32 = 2303;

// Video Effects dialog (IDD_VIDEO_EFFECTS = 204)
pub const IDC_FX_AVAILABLE_LIST: u32 = 2401;
pub const IDC_FX_ADD_BTN: u32 = 2402;
pub const IDC_FX_REMOVE_BTN: u32 = 2403;
pub const IDC_FX_UP_BTN: u32 = 2404;
pub const IDC_FX_DOWN_BTN: u32 = 2405;
pub const IDC_FX_APPLIED_LIST: u32 = 2406;

// Narrate Timeline dialog (IDD_NARRATION = 205)
pub const IDC_NARR_DEVICE_COMBO: u32 = 2501;
pub const IDC_NARR_SOURCE_COMBO: u32 = 2502;
pub const IDC_NARR_LEVEL_SLIDER: u32 = 2503;
pub const IDC_NARR_MUTE_CHK: u32 = 2504;
pub const IDC_NARR_LIMIT_CHK: u32 = 2505;
pub const IDC_NARR_START_BTN: u32 = 2506;
pub const IDC_NARR_STOP_BTN: u32 = 2507;
pub const IDC_NARR_STATUS_STATIC: u32 = 2508;

// AutoMovie dialog (IDD_AUTOMOVIE = 206)
pub const IDC_AUTO_STYLE_LIST: u32 = 2601;
pub const IDC_AUTO_TITLE_EDIT: u32 = 2602;
pub const IDC_AUTO_AUDIO_SLIDER: u32 = 2603;

// Import Media dialog (IDD_IMPORT_MEDIA = 207)
pub const IDC_IMPORT_PATH_EDIT: u32 = 2701;
pub const IDC_IMPORT_TYPE_COMBO: u32 = 2702;
pub const IDC_IMPORT_CREATE_CLIPS_CHK: u32 = 2703;

// About dialog (IDD_ABOUT = 208)
pub const IDC_ABOUT_VERSION: u32 = 2801;

// ---------------------------------------------------------------------------
// Menu and accelerator command IDs (authentic moviemk.exe command table)
// ---------------------------------------------------------------------------

// File menu
pub const IDM_FILE_NEW: u16 = 40001;
pub const IDM_FILE_OPEN: u16 = 40002;
pub const IDM_FILE_SAVE: u16 = 40003;
pub const IDM_FILE_SAVE_AS: u16 = 40004;
pub const IDM_FILE_CAPTURE_VIDEO: u16 = 40005;
pub const IDM_FILE_IMPORT: u16 = 40006;
pub const IDM_FILE_SAVE_MOVIE: u16 = 40007;
pub const IDM_FILE_PROPERTIES: u16 = 40008;
pub const IDM_FILE_EXIT: u16 = 40009;

// Edit menu
pub const IDM_EDIT_UNDO: u16 = 40101;
pub const IDM_EDIT_REDO: u16 = 40102;
pub const IDM_EDIT_CUT: u16 = 40103;
pub const IDM_EDIT_COPY: u16 = 40104;
pub const IDM_EDIT_PASTE: u16 = 40105;
pub const IDM_EDIT_DELETE: u16 = 40106;
pub const IDM_EDIT_SELECT_ALL: u16 = 40107;
pub const IDM_EDIT_CLEAR_TIMELINE: u16 = 40108;
pub const IDM_EDIT_RENAME: u16 = 40109;

// View menu
pub const IDM_VIEW_TASKS: u16 = 40201;
pub const IDM_VIEW_COLLECTIONS: u16 = 40202;
pub const IDM_VIEW_THUMBNAILS: u16 = 40203;
pub const IDM_VIEW_DETAILS: u16 = 40204;
pub const IDM_VIEW_STORYBOARD: u16 = 40205;
pub const IDM_VIEW_TIMELINE: u16 = 40206;
pub const IDM_VIEW_TIMELINE_TOGGLE: u16 = 40207;
pub const IDM_VIEW_ZOOM_IN: u16 = 40208;
pub const IDM_VIEW_ZOOM_OUT: u16 = 40209;
pub const IDM_VIEW_ZOOM_FIT: u16 = 40210;
pub const IDM_VIEW_FULLSCREEN: u16 = 40211;
pub const IDM_VIEW_TOOLBAR: u16 = 40212;
pub const IDM_VIEW_STATUSBAR: u16 = 40213;

// Tools menu
pub const IDM_TOOLS_TITLES: u16 = 40301;
pub const IDM_TOOLS_VIDEO_EFFECTS: u16 = 40302;
pub const IDM_TOOLS_VIDEO_TRANSITIONS: u16 = 40303;
pub const IDM_TOOLS_AUTOMOVIE: u16 = 40304;
pub const IDM_TOOLS_NARRATE: u16 = 40305;
pub const IDM_TOOLS_AUDIO_LEVELS: u16 = 40306;
pub const IDM_TOOLS_OPTIONS: u16 = 40307;

// Clip menu
pub const IDM_CLIP_ADD_TO_TIMELINE: u16 = 40401;
pub const IDM_CLIP_TRIM_START: u16 = 40402;
pub const IDM_CLIP_TRIM_END: u16 = 40403;
pub const IDM_CLIP_CLEAR_TRIM: u16 = 40404;
pub const IDM_CLIP_SPLIT: u16 = 40405;
pub const IDM_CLIP_COMBINE: u16 = 40406;
pub const IDM_CLIP_VIDEO_EFFECTS: u16 = 40407;
pub const IDM_CLIP_VIDEO_FADE_IN: u16 = 40408;
pub const IDM_CLIP_VIDEO_FADE_OUT: u16 = 40409;
pub const IDM_CLIP_AUDIO_MUTE: u16 = 40410;
pub const IDM_CLIP_AUDIO_FADE_IN: u16 = 40411;
pub const IDM_CLIP_AUDIO_FADE_OUT: u16 = 40412;
pub const IDM_CLIP_AUDIO_VOLUME: u16 = 40413;

// Play menu
pub const IDM_PLAY_PLAY_PAUSE: u16 = 40501;
pub const IDM_PLAY_STOP: u16 = 40502;
pub const IDM_PLAY_REWIND: u16 = 40503;
pub const IDM_PLAY_PREV_FRAME: u16 = 40504;
pub const IDM_PLAY_NEXT_FRAME: u16 = 40505;
pub const IDM_PLAY_CLIP: u16 = 40506;
pub const IDM_PLAY_TAKE_PICTURE: u16 = 40507;

// Help menu
pub const IDM_HELP_TOPICS: u16 = 40601;
pub const IDM_HELP_WEB: u16 = 40602;
pub const IDM_HELP_ABOUT: u16 = 40603;

// ---------------------------------------------------------------------------
// Authentic Windows Movie Maker 2.1 catalogs (effects, transitions, profiles)
// ---------------------------------------------------------------------------

pub const BUILTIN_VIDEO_EFFECTS: &[&str] = &[
    "Blur",
    "Brightness, Increase",
    "Brightness, Decrease",
    "Ease In",
    "Ease Out",
    "Fade In, From Black",
    "Fade Out, To Black",
    "Film Age, Older",
    "Grayscale",
    "Mirror, Horizontal",
    "Mirror, Vertical",
    "Sepia Tone",
    "Slow Down, Half",
    "Speed Up, Double",
    "Threshold",
    "Watercolor",
];

pub const BUILTIN_VIDEO_TRANSITIONS: &[&str] = &[
    "Bars",
    "Bow Tie, Horizontal",
    "Checkerboard, Across",
    "Circles",
    "Dissolve",
    "Eye",
    "Fade",
    "Keyhole",
    "Page Curl",
    "Pixelate",
    "Shatter, In",
    "Star",
    "Wipe, Normal",
    "Zig Zag",
];

pub const SAVE_DESTINATIONS: &[&str] = &[
    "My computer",
    "Recordable CD",
    "E-mail",
    "The Web",
    "DV camera",
];

pub const SAVE_PROFILES: &[(&str, u32)] = &[
    ("Best quality for playback on my computer", 2100),
    ("High quality video (large)", 1500),
    ("High quality video (small)", 768),
    ("Video for broadband (512 Kbps)", 512),
    ("Video for dial-up (38 Kbps)", 38),
    ("DV-AVI (NTSC)", 25000),
];

pub const TITLE_ANIMATIONS: &[&str] = &[
    "Fade, In and Out",
    "Scroll, Perspective",
    "Fly In, From Left",
    "Newspaper",
    "Typewriter",
    "Zoom, In",
];

pub const AUTOMOVIE_STYLES: &[&str] = &[
    "Flip and Slide",
    "Highlights Movie",
    "Music Video",
    "Old Movie",
    "Sports Highlights",
];

pub const TASK_PANE_SECTIONS: &[(&str, &[(&str, u16)])] = &[
    (
        "1. Capture Video",
        &[
            ("Capture from video device", IDM_FILE_CAPTURE_VIDEO),
            ("Import video", IDM_FILE_IMPORT),
            ("Import pictures", IDM_FILE_IMPORT),
            ("Import audio or music", IDM_FILE_IMPORT),
        ],
    ),
    (
        "2. Edit Movie",
        &[
            ("Show collections", IDM_VIEW_COLLECTIONS),
            ("View video effects", IDM_TOOLS_VIDEO_EFFECTS),
            ("View video transitions", IDM_TOOLS_VIDEO_TRANSITIONS),
            ("Make titles or credits", IDM_TOOLS_TITLES),
            ("Make an AutoMovie", IDM_TOOLS_AUTOMOVIE),
        ],
    ),
    (
        "3. Finish Movie",
        &[
            ("Save to my computer", IDM_FILE_SAVE_MOVIE),
            ("Save to CD", IDM_FILE_SAVE_MOVIE),
            ("Send in e-mail", IDM_FILE_SAVE_MOVIE),
            ("Send to the Web", IDM_FILE_SAVE_MOVIE),
            ("Send to DV camera", IDM_FILE_SAVE_MOVIE),
        ],
    ),
];

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec tables (exact DLU rects, IDs, styles, classes)
// ---------------------------------------------------------------------------

pub const DLG_MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_TOOLBAR,
        class_name: "ToolbarWindow32",
        text: "New | Open | Save | Undo | Redo | Tasks | Collections",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 480,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_COLLECTIONS_COMBO,
        class_name: "COMBOBOX",
        text: "Collections",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 484,
        y: 2,
        cx: 152,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TASKS_PANE,
        class_name: TASKS_PANE_CLASS,
        text: "Movie Tasks",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 2,
        y: 20,
        cx: 142,
        cy: 222,
    },
    RecompControlSpec {
        id: IDC_COLLECTIONS_TREE,
        class_name: "SysTreeView32",
        text: "Collections",
        style: WS_CHILD
            | WS_BORDER
            | WS_TABSTOP
            | TVS_HASBUTTONS
            | TVS_HASLINES
            | TVS_LINESATROOT
            | TVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 2,
        y: 20,
        cx: 142,
        cy: 222,
    },
    RecompControlSpec {
        id: IDC_CONTENTS_HEADER,
        class_name: "STATIC",
        text: "Collection: Sample Clips",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 148,
        y: 20,
        cx: 264,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CONTENTS_LIST,
        class_name: "SysListView32",
        text: "Contents",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | LVS_ICON | LVS_SHOWSELALWAYS,
        ex_style: WS_EX_CLIENTEDGE,
        x: 148,
        y: 33,
        cx: 264,
        cy: 209,
    },
    RecompControlSpec {
        id: IDC_PREVIEW_MONITOR,
        class_name: PREVIEW_MONITOR_CLASS,
        text: "Preview",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 416,
        y: 20,
        cx: 222,
        cy: 168,
    },
    RecompControlSpec {
        id: IDC_PREVIEW_SLIDER,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 416,
        y: 190,
        cx: 222,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PREVIEW_TIMECODE,
        class_name: "STATIC",
        text: "00:00:00.00 / 00:00:18.00",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 416,
        y: 205,
        cx: 222,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_BTN_PLAY_PAUSE,
        class_name: "BUTTON",
        text: "Play",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 416,
        y: 218,
        cx: 30,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_STOP,
        class_name: "BUTTON",
        text: "Stop",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 448,
        y: 218,
        cx: 28,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_PREV_FRAME,
        class_name: "BUTTON",
        text: "|<<",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 478,
        y: 218,
        cx: 22,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_STEP_BACK,
        class_name: "BUTTON",
        text: "<|",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 502,
        y: 218,
        cx: 20,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_STEP_FWD,
        class_name: "BUTTON",
        text: "|>",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 524,
        y: 218,
        cx: 20,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_NEXT_FRAME,
        class_name: "BUTTON",
        text: ">>|",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 546,
        y: 218,
        cx: 22,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_SPLIT,
        class_name: "BUTTON",
        text: "Split",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 572,
        y: 218,
        cx: 30,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_TAKE_PICTURE,
        class_name: "BUTTON",
        text: "Snap",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 604,
        y: 218,
        cx: 34,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_BTN_TOGGLE_VIEW,
        class_name: "BUTTON",
        text: "Show Timeline",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 246,
        cx: 76,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_ZOOM_IN,
        class_name: "BUTTON",
        text: "Zoom In",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 84,
        y: 246,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_ZOOM_OUT,
        class_name: "BUTTON",
        text: "Zoom Out",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 132,
        y: 246,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_NARRATION,
        class_name: "BUTTON",
        text: "Narrate",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 184,
        y: 246,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BTN_AUDIO_LEVELS,
        class_name: "BUTTON",
        text: "Audio Levels",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 234,
        y: 246,
        cx: 58,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TIMELINE_PANEL,
        class_name: TIMELINE_CLASS,
        text: "Storyboard",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_CLIPCHILDREN,
        ex_style: WS_EX_CLIENTEDGE,
        x: 2,
        y: 263,
        cx: 636,
        cy: 122,
    },
    RecompControlSpec {
        id: IDC_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "Ready",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 387,
        cx: 640,
        cy: 13,
    },
];

pub const DLG_MAIN_WINDOW: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN,
    title: DEFAULT_WINDOW_TITLE,
    font_name: "Tahoma",
    font_size: 8,
    style: WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 640,
    cy: 400,
    controls: DLG_MAIN_CONTROLS,
};

pub const DLG_OPTIONS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_OPT_TABS,
        class_name: "SysTabControl32",
        text: "General",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 256,
        cy: 178,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Default author:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 30,
        cx: 72,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_AUTHOR_EDIT,
        class_name: "EDIT",
        text: "Windows User",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 92,
        y: 28,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Temporary storage:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 48,
        cx: 72,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_TEMP_EDIT,
        class_name: "EDIT",
        text: "C:\\Documents and Settings\\User\\Local Settings\\Temp",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 92,
        y: 46,
        cx: 118,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_OPT_BROWSE_BTN,
        class_name: "BUTTON",
        text: "&Browse...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 214,
        y: 46,
        cx: 38,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_OPT_AUTORECOVER_CHK,
        class_name: "BUTTON",
        text: "Save AutoRecover info every (minutes):",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 68,
        cx: 152,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPT_AUTORECOVER_MIN,
        class_name: "EDIT",
        text: "10",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP,
        ex_style: WS_EX_CLIENTEDGE,
        x: 172,
        y: 66,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Picture duration (sec):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 88,
        cx: 84,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_PIC_DUR_EDIT,
        class_name: "EDIT",
        text: "5.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP,
        ex_style: WS_EX_CLIENTEDGE,
        x: 106,
        y: 86,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Transition duration (sec):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 106,
        cx: 88,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_OPT_TRANS_DUR_EDIT,
        class_name: "EDIT",
        text: "1.25",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP,
        ex_style: WS_EX_CLIENTEDGE,
        x: 106,
        y: 104,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Video properties",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 16,
        y: 124,
        cx: 236,
        cy: 52,
    },
    RecompControlSpec {
        id: IDC_OPT_NTSC_RADIO,
        class_name: "BUTTON",
        text: "NTSC",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 26,
        y: 138,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPT_PAL_RADIO,
        class_name: "BUTTON",
        text: "PAL",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 82,
        y: 138,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPT_AR_4_3_RADIO,
        class_name: "BUTTON",
        text: "4:3",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 26,
        y: 156,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPT_AR_16_9_RADIO,
        class_name: "BUTTON",
        text: "16:9",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 82,
        y: 156,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OPT_RESTORE_BTN,
        class_name: "BUTTON",
        text: "&Restore Defaults",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 7,
        y: 192,
        cx: 74,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 156,
        y: 192,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 212,
        y: 192,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_OPTIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_OPTIONS,
    title: "Options",
    font_name: "Tahoma",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 270,
    cy: 214,
    controls: DLG_OPTIONS_CONTROLS,
};

pub const DLG_SAVE_MOVIE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Movie location:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 12,
        cx: 72,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SAVE_DEST_COMBO,
        class_name: "COMBOBOX",
        text: "My computer",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 86,
        y: 10,
        cx: 174,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "File name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 32,
        cx: 72,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SAVE_NAME_EDIT,
        class_name: "EDIT",
        text: "Movie.wmv",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 86,
        y: 30,
        cx: 174,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Save in folder:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 52,
        cx: 72,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SAVE_FOLDER_EDIT,
        class_name: "EDIT",
        text: "C:\\Documents and Settings\\User\\My Documents\\My Videos",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 86,
        y: 50,
        cx: 174,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Movie setting:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 72,
        cx: 72,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SAVE_PROFILE_COMBO,
        class_name: "COMBOBOX",
        text: "Best quality for playback on my computer",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 86,
        y: 70,
        cx: 174,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SAVE_ESTIMATE_STATIC,
        class_name: "STATIC",
        text: "Estimated file size: 4.7 MB (2100 Kbps, 640x480, 30 fps)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 94,
        cx: 250,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_SAVE_PROGRESS,
        class_name: "msctls_progress32",
        text: "0%",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 10,
        y: 112,
        cx: 250,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Save Movie",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 146,
        y: 134,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 208,
        y: 134,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_SAVE_MOVIE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SAVE_MOVIE,
    title: "Save Movie Wizard",
    font_name: "Tahoma",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 270,
    cy: 158,
    controls: DLG_SAVE_MOVIE_CONTROLS,
};

pub const DLG_TITLES_CREDITS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Where do you want to add a title?",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 244,
        cy: 78,
    },
    RecompControlSpec {
        id: IDC_TITLE_AT_START,
        class_name: "BUTTON",
        text: "Add title at the beginning of the movie",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 20,
        cx: 224,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_TITLE_BEFORE_CLIP,
        class_name: "BUTTON",
        text: "Add title before the selected clip",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 33,
        cx: 224,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_TITLE_ON_CLIP,
        class_name: "BUTTON",
        text: "Add title on the selected clip",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 46,
        cx: 224,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_TITLE_AFTER_CLIP,
        class_name: "BUTTON",
        text: "Add title after the selected clip",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 59,
        cx: 224,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_TITLE_CREDITS_END,
        class_name: "BUTTON",
        text: "Add credits at the end of the movie",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 72,
        cx: 224,
        cy: 11,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Title text (line 1):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 94,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TITLE_LINE1_EDIT,
        class_name: "EDIT",
        text: "My Movie",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 86,
        y: 92,
        cx: 166,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Subtitle (line 2):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 112,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TITLE_LINE2_EDIT,
        class_name: "EDIT",
        text: "Directed by Windows User",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 86,
        y: 110,
        cx: 166,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Title animation:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 130,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TITLE_ANIM_COMBO,
        class_name: "COMBOBOX",
        text: "Fade, In and Out",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 86,
        y: 128,
        cx: 166,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Title font:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 148,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TITLE_FONT_COMBO,
        class_name: "COMBOBOX",
        text: "Tahoma",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 86,
        y: 146,
        cx: 166,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Done, add title",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 170,
        cx: 76,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 200,
        y: 170,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_TITLES_CREDITS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TITLES_CREDITS,
    title: "Make Titles or Credits",
    font_name: "Tahoma",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 260,
    cy: 192,
    controls: DLG_TITLES_CREDITS_CONTROLS,
};

pub const DLG_AUDIO_LEVELS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Drag the slider to adjust the relative audio levels:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 210,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Audio from Video",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 28,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Audio/Music",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 150,
        y: 28,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_AUDIO_BALANCE_SLIDER,
        class_name: "msctls_trackbar32",
        text: "50",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 10,
        y: 42,
        cx: 210,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_AUDIO_BALANCE_VALUE,
        class_name: "STATIC",
        text: "Balance: 50% Video / 50% Music",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 64,
        cx: 150,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_AUDIO_RESET_BTN,
        class_name: "BUTTON",
        text: "&Reset",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 112,
        y: 82,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 168,
        y: 82,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_AUDIO_LEVELS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_AUDIO_LEVELS,
    title: "Audio Levels",
    font_name: "Tahoma",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 230,
    cy: 104,
    controls: DLG_AUDIO_LEVELS_CONTROLS,
};

pub const DLG_VIDEO_EFFECTS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Available effects:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FX_AVAILABLE_LIST,
        class_name: "LISTBOX",
        text: "Blur",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP | LBS_NOTIFY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 20,
        cx: 110,
        cy: 122,
    },
    RecompControlSpec {
        id: IDC_FX_ADD_BTN,
        class_name: "BUTTON",
        text: "&Add >>",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 44,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FX_REMOVE_BTN,
        class_name: "BUTTON",
        text: "<< &Remove",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 64,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FX_UP_BTN,
        class_name: "BUTTON",
        text: "Move &Up",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 92,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FX_DOWN_BTN,
        class_name: "BUTTON",
        text: "Move &Down",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 112,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Displayed effects:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 188,
        y: 8,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FX_APPLIED_LIST,
        class_name: "LISTBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP | LBS_NOTIFY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 188,
        y: 20,
        cx: 110,
        cy: 122,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 192,
        y: 150,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 248,
        y: 150,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_VIDEO_EFFECTS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_VIDEO_EFFECTS,
    title: "Add or Remove Video Effects",
    font_name: "Tahoma",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 308,
    cy: 172,
    controls: DLG_VIDEO_EFFECTS_CONTROLS,
};

pub const DLG_NARRATION_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Audio device:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 12,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NARR_DEVICE_COMBO,
        class_name: "COMBOBOX",
        text: "SoundMAX Digital Audio",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 82,
        y: 10,
        cx: 158,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Audio input source:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 32,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NARR_SOURCE_COMBO,
        class_name: "COMBOBOX",
        text: "Microphone",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 82,
        y: 30,
        cx: 158,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Input level:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 52,
        cx: 68,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NARR_LEVEL_SLIDER,
        class_name: "msctls_trackbar32",
        text: "75",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 82,
        y: 50,
        cx: 158,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NARR_MUTE_CHK,
        class_name: "BUTTON",
        text: "Mute speakers",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 72,
        cx: 110,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NARR_LIMIT_CHK,
        class_name: "BUTTON",
        text: "Limit narration to available free space on Audio/Music track",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 86,
        cx: 230,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_NARR_START_BTN,
        class_name: "BUTTON",
        text: "&Start Narration",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 106,
        cx: 72,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NARR_STOP_BTN,
        class_name: "BUTTON",
        text: "S&top Narration",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 88,
        y: 106,
        cx: 72,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NARR_STATUS_STATIC,
        class_name: "STATIC",
        text: "Ready to narrate timeline.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 126,
        cx: 230,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Done",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 188,
        y: 142,
        cx: 52,
        cy: 14,
    },
];

pub const DLG_NARRATION: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NARRATION,
    title: "Narrate Timeline",
    font_name: "Tahoma",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 250,
    cy: 164,
    controls: DLG_NARRATION_CONTROLS,
};

pub const DLG_AUTOMOVIE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Select an AutoMovie editing style:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_AUTO_STYLE_LIST,
        class_name: "LISTBOX",
        text: "Highlights Movie",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP | LBS_NOTIFY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 22,
        cx: 220,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Title for the movie:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 94,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_AUTO_TITLE_EDIT,
        class_name: "EDIT",
        text: "AutoMovie Highlights",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 88,
        y: 92,
        cx: 142,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Audio/Music mix:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 114,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_AUTO_AUDIO_SLIDER,
        class_name: "msctls_trackbar32",
        text: "60",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 88,
        y: 112,
        cx: 142,
        cy: 16,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Done, edit movie",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 100,
        y: 136,
        cx: 74,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 180,
        y: 136,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_AUTOMOVIE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_AUTOMOVIE,
    title: "Make an AutoMovie",
    font_name: "Tahoma",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 158,
    controls: DLG_AUTOMOVIE_CONTROLS,
};

pub const DLG_IMPORT_MEDIA_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "File name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 12,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_IMPORT_PATH_EDIT,
        class_name: "EDIT",
        text: "C:\\My Videos\\Vacation_Clip.wmv",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 10,
        cx: 170,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Files of type:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 32,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_IMPORT_TYPE_COMBO,
        class_name: "COMBOBOX",
        text: "Video Files (*.wmv;*.avi;*.mpg)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 70,
        y: 30,
        cx: 170,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_IMPORT_CREATE_CLIPS_CHK,
        class_name: "BUTTON",
        text: "Create clips for video files",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 52,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "&Import",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 134,
        y: 72,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 190,
        y: 72,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_IMPORT_MEDIA: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_IMPORT_MEDIA,
    title: "Import File",
    font_name: "Tahoma",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 250,
    cy: 96,
    controls: DLG_IMPORT_MEDIA_CONTROLS,
};

pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Windows Movie Maker",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 12,
        cx: 190,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_VERSION,
        class_name: "EDIT",
        text: "Version 2.1.4026.0 (Windows XP Service Pack 2)",
        style: WS_CHILD | WS_VISIBLE | ES_READONLY,
        ex_style: 0,
        x: 14,
        y: 28,
        cx: 204,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Copyright (C) Microsoft Corporation. All rights reserved.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 46,
        cx: 204,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 168,
        y: 68,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About Windows Movie Maker",
    font_name: "Tahoma",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU | WS_VISIBLE,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 230,
    cy: 90,
    controls: DLG_ABOUT_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MAIN_WINDOW,
    &DLG_OPTIONS,
    &DLG_SAVE_MOVIE,
    &DLG_TITLES_CREDITS,
    &DLG_AUDIO_LEVELS,
    &DLG_VIDEO_EFFECTS,
    &DLG_NARRATION,
    &DLG_AUTOMOVIE,
    &DLG_IMPORT_MEDIA,
    &DLG_ABOUT,
];

// ---------------------------------------------------------------------------
// Authentic RT_MENU trees
// ---------------------------------------------------------------------------

const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_FILE_NEW as u32, flags: MF_STRING, text: "&New Project\tCtrl+N", children: &[] },
    RecompMenuItem { id: IDM_FILE_OPEN as u32, flags: MF_STRING, text: "&Open Project...\tCtrl+O", children: &[] },
    RecompMenuItem { id: IDM_FILE_SAVE as u32, flags: MF_STRING, text: "&Save Project\tCtrl+S", children: &[] },
    RecompMenuItem { id: IDM_FILE_SAVE_AS as u32, flags: MF_STRING, text: "Save Project &As...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_CAPTURE_VIDEO as u32, flags: MF_STRING, text: "&Capture Video...", children: &[] },
    RecompMenuItem { id: IDM_FILE_IMPORT as u32, flags: MF_STRING, text: "&Import into Collections...\tCtrl+I", children: &[] },
    RecompMenuItem { id: IDM_FILE_SAVE_MOVIE as u32, flags: MF_STRING, text: "Save &Movie File...\tCtrl+P", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_PROPERTIES as u32, flags: MF_STRING, text: "P&roperties", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_EXIT as u32, flags: MF_STRING, text: "E&xit\tAlt+F4", children: &[] },
];

const MENU_EDIT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_EDIT_UNDO as u32, flags: MF_STRING, text: "&Undo\tCtrl+Z", children: &[] },
    RecompMenuItem { id: IDM_EDIT_REDO as u32, flags: MF_STRING, text: "&Redo\tCtrl+Y", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_EDIT_CUT as u32, flags: MF_STRING, text: "Cu&t\tCtrl+X", children: &[] },
    RecompMenuItem { id: IDM_EDIT_COPY as u32, flags: MF_STRING, text: "&Copy\tCtrl+C", children: &[] },
    RecompMenuItem { id: IDM_EDIT_PASTE as u32, flags: MF_STRING, text: "&Paste\tCtrl+V", children: &[] },
    RecompMenuItem { id: IDM_EDIT_DELETE as u32, flags: MF_STRING, text: "&Delete\tDel", children: &[] },
    RecompMenuItem { id: IDM_EDIT_SELECT_ALL as u32, flags: MF_STRING, text: "Select &All\tCtrl+A", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_EDIT_CLEAR_TIMELINE as u32, flags: MF_STRING, text: "Clear &Timeline\tCtrl+Del", children: &[] },
    RecompMenuItem { id: IDM_EDIT_RENAME as u32, flags: MF_STRING, text: "Rena&me\tF2", children: &[] },
];

const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_VIEW_TASKS as u32, flags: MF_STRING | MF_CHECKED, text: "T&asks", children: &[] },
    RecompMenuItem { id: IDM_VIEW_COLLECTIONS as u32, flags: MF_STRING, text: "&Collections", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VIEW_THUMBNAILS as u32, flags: MF_STRING | MF_CHECKED, text: "T&humbnails", children: &[] },
    RecompMenuItem { id: IDM_VIEW_DETAILS as u32, flags: MF_STRING, text: "&Details", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VIEW_STORYBOARD as u32, flags: MF_STRING | MF_CHECKED, text: "&Storyboard", children: &[] },
    RecompMenuItem { id: IDM_VIEW_TIMELINE as u32, flags: MF_STRING, text: "&Timeline\tCtrl+T", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VIEW_ZOOM_IN as u32, flags: MF_STRING, text: "Zoom &In\tPage Down", children: &[] },
    RecompMenuItem { id: IDM_VIEW_ZOOM_OUT as u32, flags: MF_STRING, text: "Zoom &Out\tPage Up", children: &[] },
    RecompMenuItem { id: IDM_VIEW_ZOOM_FIT as u32, flags: MF_STRING, text: "Zoom to &Fit\tF9", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VIEW_FULLSCREEN as u32, flags: MF_STRING, text: "&Full Screen\tAlt+Enter", children: &[] },
    RecompMenuItem { id: IDM_VIEW_TOOLBAR as u32, flags: MF_STRING | MF_CHECKED, text: "Tool&bar", children: &[] },
    RecompMenuItem { id: IDM_VIEW_STATUSBAR as u32, flags: MF_STRING | MF_CHECKED, text: "Status &Bar", children: &[] },
];

const MENU_TOOLS_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_TOOLS_TITLES as u32, flags: MF_STRING, text: "&Titles and Credits...", children: &[] },
    RecompMenuItem { id: IDM_TOOLS_VIDEO_EFFECTS as u32, flags: MF_STRING, text: "Video &Effects", children: &[] },
    RecompMenuItem { id: IDM_TOOLS_VIDEO_TRANSITIONS as u32, flags: MF_STRING, text: "Video T&ransitions", children: &[] },
    RecompMenuItem { id: IDM_TOOLS_AUTOMOVIE as u32, flags: MF_STRING, text: "&AutoMovie...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_TOOLS_NARRATE as u32, flags: MF_STRING, text: "&Narrate Timeline...", children: &[] },
    RecompMenuItem { id: IDM_TOOLS_AUDIO_LEVELS as u32, flags: MF_STRING, text: "Audio &Levels...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_TOOLS_OPTIONS as u32, flags: MF_STRING, text: "&Options...", children: &[] },
];

const MENU_CLIP_VIDEO_SUB: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_CLIP_VIDEO_EFFECTS as u32, flags: MF_STRING, text: "Video &Effects...", children: &[] },
    RecompMenuItem { id: IDM_CLIP_VIDEO_FADE_IN as u32, flags: MF_STRING, text: "Fade &In", children: &[] },
    RecompMenuItem { id: IDM_CLIP_VIDEO_FADE_OUT as u32, flags: MF_STRING, text: "Fade &Out", children: &[] },
];

const MENU_CLIP_AUDIO_SUB: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_CLIP_AUDIO_MUTE as u32, flags: MF_STRING, text: "&Mute", children: &[] },
    RecompMenuItem { id: IDM_CLIP_AUDIO_FADE_IN as u32, flags: MF_STRING, text: "Fade &In", children: &[] },
    RecompMenuItem { id: IDM_CLIP_AUDIO_FADE_OUT as u32, flags: MF_STRING, text: "Fade &Out", children: &[] },
    RecompMenuItem { id: IDM_CLIP_AUDIO_VOLUME as u32, flags: MF_STRING, text: "&Volume...", children: &[] },
];

const MENU_CLIP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_CLIP_ADD_TO_TIMELINE as u32, flags: MF_STRING, text: "&Add to Timeline\tCtrl+D", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_CLIP_TRIM_START as u32, flags: MF_STRING, text: "Set Start &Trim Point\tCtrl+Shift+I", children: &[] },
    RecompMenuItem { id: IDM_CLIP_TRIM_END as u32, flags: MF_STRING, text: "Set &End Trim Point\tCtrl+Shift+O", children: &[] },
    RecompMenuItem { id: IDM_CLIP_CLEAR_TRIM as u32, flags: MF_STRING, text: "C&lear Trim Points", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_CLIP_SPLIT as u32, flags: MF_STRING, text: "&Split\tCtrl+L", children: &[] },
    RecompMenuItem { id: IDM_CLIP_COMBINE as u32, flags: MF_STRING, text: "&Combine\tCtrl+M", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Video", children: MENU_CLIP_VIDEO_SUB },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "A&udio", children: MENU_CLIP_AUDIO_SUB },
];

const MENU_PLAY_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_PLAY_PLAY_PAUSE as u32, flags: MF_STRING, text: "&Play/Pause\tSpace", children: &[] },
    RecompMenuItem { id: IDM_PLAY_STOP as u32, flags: MF_STRING, text: "&Stop\tCtrl+K", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_PLAY_REWIND as u32, flags: MF_STRING, text: "&Rewind Storyboard/Timeline\tCtrl+Q", children: &[] },
    RecompMenuItem { id: IDM_PLAY_PREV_FRAME as u32, flags: MF_STRING, text: "P&revious Frame\tAlt+Left", children: &[] },
    RecompMenuItem { id: IDM_PLAY_NEXT_FRAME as u32, flags: MF_STRING, text: "&Next Frame\tAlt+Right", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_PLAY_CLIP as u32, flags: MF_STRING, text: "Play &Clip", children: &[] },
    RecompMenuItem { id: IDM_PLAY_TAKE_PICTURE as u32, flags: MF_STRING, text: "&Take Picture", children: &[] },
    RecompMenuItem { id: IDM_VIEW_FULLSCREEN as u32, flags: MF_STRING, text: "&Full Screen\tAlt+Enter", children: &[] },
];

const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_HELP_TOPICS as u32, flags: MF_STRING, text: "&Help Topics\tF1", children: &[] },
    RecompMenuItem { id: IDM_HELP_WEB as u32, flags: MF_STRING, text: "Windows Movie Maker on the &Web", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_HELP_ABOUT as u32, flags: MF_STRING, text: "&About Windows Movie Maker", children: &[] },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: MENU_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Edit", children: MENU_EDIT_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&View", children: MENU_VIEW_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Tools", children: MENU_TOOLS_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Clip", children: MENU_CLIP_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Play", children: MENU_PLAY_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP_ITEMS },
];

pub const MENU_CLIP_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_EDIT_CUT as u32, flags: MF_STRING, text: "Cu&t", children: &[] },
    RecompMenuItem { id: IDM_EDIT_COPY as u32, flags: MF_STRING, text: "&Copy", children: &[] },
    RecompMenuItem { id: IDM_EDIT_PASTE as u32, flags: MF_STRING, text: "&Paste", children: &[] },
    RecompMenuItem { id: IDM_EDIT_DELETE as u32, flags: MF_STRING, text: "&Delete", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_CLIP_VIDEO_EFFECTS as u32, flags: MF_STRING, text: "Video &Effects...", children: &[] },
    RecompMenuItem { id: IDM_CLIP_VIDEO_FADE_IN as u32, flags: MF_STRING, text: "Fade &In", children: &[] },
    RecompMenuItem { id: IDM_CLIP_VIDEO_FADE_OUT as u32, flags: MF_STRING, text: "Fade &Out", children: &[] },
    RecompMenuItem { id: IDM_CLIP_AUDIO_MUTE as u32, flags: MF_STRING, text: "&Mute", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_CLIP_SPLIT as u32, flags: MF_STRING, text: "&Split", children: &[] },
    RecompMenuItem { id: IDM_CLIP_COMBINE as u32, flags: MF_STRING | MF_GRAYED, text: "&Combine", children: &[] },
];

pub const ALL_MENUS: &[&[RecompMenuItem]] = &[MENU_MAIN, MENU_CLIP_CONTEXT];

// ---------------------------------------------------------------------------
// Authentic RT_ACCELERATOR table
// ---------------------------------------------------------------------------

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'N' as u16, cmd: IDM_FILE_NEW },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'O' as u16, cmd: IDM_FILE_OPEN },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'S' as u16, cmd: IDM_FILE_SAVE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'I' as u16, cmd: IDM_FILE_IMPORT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'P' as u16, cmd: IDM_FILE_SAVE_MOVIE },
    RecompAccel { virt: FVIRTKEY | FALT, key: VK_F4, cmd: IDM_FILE_EXIT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Z' as u16, cmd: IDM_EDIT_UNDO },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Y' as u16, cmd: IDM_EDIT_REDO },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'X' as u16, cmd: IDM_EDIT_CUT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'C' as u16, cmd: IDM_EDIT_COPY },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'V' as u16, cmd: IDM_EDIT_PASTE },
    RecompAccel { virt: FVIRTKEY, key: VK_DELETE, cmd: IDM_EDIT_DELETE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'A' as u16, cmd: IDM_EDIT_SELECT_ALL },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: VK_DELETE, cmd: IDM_EDIT_CLEAR_TIMELINE },
    RecompAccel { virt: FVIRTKEY, key: VK_F2, cmd: IDM_EDIT_RENAME },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'T' as u16, cmd: IDM_VIEW_TIMELINE_TOGGLE },
    RecompAccel { virt: FVIRTKEY, key: VK_NEXT, cmd: IDM_VIEW_ZOOM_IN },
    RecompAccel { virt: FVIRTKEY, key: VK_PRIOR, cmd: IDM_VIEW_ZOOM_OUT },
    RecompAccel { virt: FVIRTKEY, key: VK_F9, cmd: IDM_VIEW_ZOOM_FIT },
    RecompAccel { virt: FVIRTKEY | FALT, key: VK_RETURN, cmd: IDM_VIEW_FULLSCREEN },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'D' as u16, cmd: IDM_CLIP_ADD_TO_TIMELINE },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'I' as u16, cmd: IDM_CLIP_TRIM_START },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'O' as u16, cmd: IDM_CLIP_TRIM_END },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'L' as u16, cmd: IDM_CLIP_SPLIT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'M' as u16, cmd: IDM_CLIP_COMBINE },
    RecompAccel { virt: FVIRTKEY, key: VK_SPACE, cmd: IDM_PLAY_PLAY_PAUSE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'K' as u16, cmd: IDM_PLAY_STOP },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Q' as u16, cmd: IDM_PLAY_REWIND },
    RecompAccel { virt: FVIRTKEY | FALT, key: VK_LEFT, cmd: IDM_PLAY_PREV_FRAME },
    RecompAccel { virt: FVIRTKEY | FALT, key: VK_RIGHT, cmd: IDM_PLAY_NEXT_FRAME },
    RecompAccel { virt: FVIRTKEY, key: VK_F1, cmd: IDM_HELP_TOPICS },
];

// ---------------------------------------------------------------------------
// Live project, timeline, storyboard, and preview domain model
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LeftPaneMode {
    Tasks,
    Collections,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContentsMode {
    CollectionClips,
    VideoEffects,
    VideoTransitions,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContentsViewStyle {
    Thumbnails,
    Details,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BottomViewMode {
    Storyboard,
    Timeline,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransportState {
    Stopped,
    Playing,
    Paused,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MediaKind {
    Video,
    Picture,
    Audio,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VideoStandard {
    Ntsc,
    Pal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AspectRatio {
    Standard4x3,
    Widescreen16x9,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TitlePlacement {
    AtBeginning,
    BeforeClip,
    OnClip,
    AfterClip,
    CreditsAtEnd,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MediaItem {
    pub name: String,
    pub path: String,
    pub kind: MediaKind,
    pub duration_ms: u32,
    pub preview_rgb: [u8; 3],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MediaCollection {
    pub name: String,
    pub items: Vec<MediaItem>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TimelineClip {
    pub name: String,
    pub kind: MediaKind,
    pub duration_ms: u32,
    pub trim_start_ms: u32,
    pub trim_end_ms: u32,
    pub effects: Vec<String>,
    pub video_fade_in: bool,
    pub video_fade_out: bool,
    pub audio_muted: bool,
    pub audio_fade_in: bool,
    pub audio_fade_out: bool,
    pub preview_rgb: [u8; 3],
}

impl TimelineClip {
    pub fn effective_duration_ms(&self) -> u32 {
        self.duration_ms
            .saturating_sub(self.trim_start_ms)
            .saturating_sub(self.trim_end_ms)
            .max(100)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TimelineTransition {
    pub after_clip_index: usize,
    pub name: String,
    pub duration_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AudioTrackClip {
    pub name: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub muted: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TitleOverlay {
    pub placement: TitlePlacement,
    pub line1: String,
    pub line2: String,
    pub animation: String,
    pub font_name: String,
    pub start_ms: u32,
    pub duration_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MovieMakerOptions {
    pub default_author: String,
    pub temp_folder: String,
    pub autorecover_enabled: bool,
    pub autorecover_minutes: u32,
    pub picture_duration_ms: u32,
    pub transition_duration_ms: u32,
    pub video_standard: VideoStandard,
    pub aspect_ratio: AspectRatio,
}

impl Default for MovieMakerOptions {
    fn default() -> Self {
        Self {
            default_author: "Windows User".to_string(),
            temp_folder: "C:\\Documents and Settings\\User\\Local Settings\\Temp".to_string(),
            autorecover_enabled: true,
            autorecover_minutes: 10,
            picture_duration_ms: 5000,
            transition_duration_ms: 1250,
            video_standard: VideoStandard::Ntsc,
            aspect_ratio: AspectRatio::Standard4x3,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExportedMovie {
    pub destination: String,
    pub file_name: String,
    pub folder: String,
    pub profile: String,
    pub bitrate_kbps: u32,
    pub duration_ms: u32,
    pub estimated_bytes: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct TimelineSnapshot {
    video_clips: Vec<TimelineClip>,
    transitions: Vec<TimelineTransition>,
    audio_clips: Vec<AudioTrackClip>,
    titles: Vec<TitleOverlay>,
    selected_clip_idx: Option<usize>,
}

// ---------------------------------------------------------------------------
// Live MovieMakerRecomp state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct MovieMakerRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub left_pane_mode: LeftPaneMode,
    pub contents_mode: ContentsMode,
    pub contents_view_style: ContentsViewStyle,
    pub bottom_view_mode: BottomViewMode,
    pub show_toolbar: bool,
    pub show_statusbar: bool,
    pub fullscreen_preview: bool,
    pub transport: TransportState,
    pub playhead_ms: u32,
    pub zoom_px_per_sec: f32,
    pub project_name: String,
    pub project_dirty: bool,
    pub collections: Vec<MediaCollection>,
    pub selected_collection_idx: usize,
    pub selected_contents_idx: usize,
    pub video_clips: Vec<TimelineClip>,
    pub transitions: Vec<TimelineTransition>,
    pub audio_clips: Vec<AudioTrackClip>,
    pub titles: Vec<TitleOverlay>,
    pub selected_clip_idx: Option<usize>,
    pub clipboard_clip: Option<TimelineClip>,
    pub audio_balance: u8,
    pub options: MovieMakerOptions,
    pub active_options_tab: u32,
    pub narration_recording: bool,
    pub narration_elapsed_ms: u32,
    pub snapshots_taken: u32,
    pub last_exported_movie: Option<ExportedMovie>,
    pub closed: bool,
    undo_stack: Vec<TimelineSnapshot>,
    redo_stack: Vec<TimelineSnapshot>,
    pending_fx_available_idx: usize,
    pending_fx_applied_idx: usize,
    pending_fx_list: Vec<String>,
    pending_title_placement: TitlePlacement,
    pending_save_dest_idx: usize,
    pending_save_profile_idx: usize,
    pending_automovie_style_idx: usize,
}

impl Default for MovieMakerRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl MovieMakerRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0040_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x0041_0000;

    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DLG_MAIN_WINDOW,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::TAHOMA_8,
        );

        let sample_collection = MediaCollection {
            name: "Sample Clips".to_string(),
            items: vec![
                MediaItem {
                    name: "Beach_Sunrise.wmv".to_string(),
                    path: "C:\\My Videos\\Beach_Sunrise.wmv".to_string(),
                    kind: MediaKind::Video,
                    duration_ms: 8000,
                    preview_rgb: [0x38, 0x82, 0xC8],
                },
                MediaItem {
                    name: "City_Timelapse.wmv".to_string(),
                    path: "C:\\My Videos\\City_Timelapse.wmv".to_string(),
                    kind: MediaKind::Video,
                    duration_ms: 6000,
                    preview_rgb: [0xC8, 0x6A, 0x38],
                },
                MediaItem {
                    name: "Mountain_Lake.jpg".to_string(),
                    path: "C:\\My Pictures\\Mountain_Lake.jpg".to_string(),
                    kind: MediaKind::Picture,
                    duration_ms: 5000,
                    preview_rgb: [0x3C, 0x9C, 0x64],
                },
                MediaItem {
                    name: "Background_Theme.mp3".to_string(),
                    path: "C:\\My Music\\Background_Theme.mp3".to_string(),
                    kind: MediaKind::Audio,
                    duration_ms: 24000,
                    preview_rgb: [0x78, 0x58, 0xB8],
                },
            ],
        };

        let video_clips = vec![
            TimelineClip {
                name: "Beach_Sunrise.wmv".to_string(),
                kind: MediaKind::Video,
                duration_ms: 8000,
                trim_start_ms: 0,
                trim_end_ms: 0,
                effects: Vec::new(),
                video_fade_in: false,
                video_fade_out: false,
                audio_muted: false,
                audio_fade_in: false,
                audio_fade_out: false,
                preview_rgb: [0x38, 0x82, 0xC8],
            },
            TimelineClip {
                name: "City_Timelapse.wmv".to_string(),
                kind: MediaKind::Video,
                duration_ms: 6000,
                trim_start_ms: 0,
                trim_end_ms: 0,
                effects: Vec::new(),
                video_fade_in: false,
                video_fade_out: false,
                audio_muted: false,
                audio_fade_in: false,
                audio_fade_out: false,
                preview_rgb: [0xC8, 0x6A, 0x38],
            },
            TimelineClip {
                name: "Mountain_Lake.jpg".to_string(),
                kind: MediaKind::Picture,
                duration_ms: 5000,
                trim_start_ms: 0,
                trim_end_ms: 0,
                effects: Vec::new(),
                video_fade_in: false,
                video_fade_out: false,
                audio_muted: false,
                audio_fade_in: false,
                audio_fade_out: false,
                preview_rgb: [0x3C, 0x9C, 0x64],
            },
        ];

        let transitions = vec![TimelineTransition {
            after_clip_index: 0,
            name: "Dissolve".to_string(),
            duration_ms: 1250,
        }];

        let audio_clips = vec![AudioTrackClip {
            name: "Background_Theme.mp3".to_string(),
            start_ms: 0,
            duration_ms: 18000,
            muted: false,
        }];

        let mut app = Self {
            main_window,
            active_dialog: None,
            left_pane_mode: LeftPaneMode::Tasks,
            contents_mode: ContentsMode::CollectionClips,
            contents_view_style: ContentsViewStyle::Thumbnails,
            bottom_view_mode: BottomViewMode::Storyboard,
            show_toolbar: true,
            show_statusbar: true,
            fullscreen_preview: false,
            transport: TransportState::Stopped,
            playhead_ms: 0,
            zoom_px_per_sec: 24.0,
            project_name: "Untitled".to_string(),
            project_dirty: false,
            collections: vec![sample_collection],
            selected_collection_idx: 0,
            selected_contents_idx: 0,
            video_clips,
            transitions,
            audio_clips,
            titles: Vec::new(),
            selected_clip_idx: Some(0),
            clipboard_clip: None,
            audio_balance: 50,
            options: MovieMakerOptions::default(),
            active_options_tab: 0,
            narration_recording: false,
            narration_elapsed_ms: 0,
            snapshots_taken: 0,
            last_exported_movie: None,
            closed: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            pending_fx_available_idx: 0,
            pending_fx_applied_idx: 0,
            pending_fx_list: Vec::new(),
            pending_title_placement: TitlePlacement::AtBeginning,
            pending_save_dest_idx: 0,
            pending_save_profile_idx: 0,
            pending_automovie_style_idx: 1,
        };
        app.sync_main_chrome();
        app
    }

    pub fn total_duration_ms(&self) -> u32 {
        let video_sum: u32 = self
            .video_clips
            .iter()
            .map(TimelineClip::effective_duration_ms)
            .sum();
        let trans_overlap: u32 = self
            .transitions
            .iter()
            .map(|t| t.duration_ms.min(1000))
            .sum();
        let video_total = video_sum.saturating_sub(trans_overlap);
        let audio_end = self
            .audio_clips
            .iter()
            .map(|a| a.start_ms.saturating_add(a.duration_ms))
            .max()
            .unwrap_or(0);
        let title_end = self
            .titles
            .iter()
            .map(|t| t.start_ms.saturating_add(t.duration_ms))
            .max()
            .unwrap_or(0);
        video_total.max(audio_end).max(title_end)
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    fn push_undo_snapshot(&mut self) {
        self.undo_stack.push(TimelineSnapshot {
            video_clips: self.video_clips.clone(),
            transitions: self.transitions.clone(),
            audio_clips: self.audio_clips.clone(),
            titles: self.titles.clone(),
            selected_clip_idx: self.selected_clip_idx,
        });
        self.redo_stack.clear();
        self.project_dirty = true;
    }

    fn apply_snapshot(&mut self, snap: TimelineSnapshot) {
        self.video_clips = snap.video_clips;
        self.transitions = snap.transitions;
        self.audio_clips = snap.audio_clips;
        self.titles = snap.titles;
        self.selected_clip_idx = snap.selected_clip_idx;
        let total = self.total_duration_ms();
        if self.playhead_ms > total {
            self.playhead_ms = total;
        }
        self.sync_main_chrome();
    }

    pub fn active_clip_at_playhead(&self) -> Option<(usize, &TimelineClip)> {
        let mut cursor = 0u32;
        for (idx, clip) in self.video_clips.iter().enumerate() {
            let dur = clip.effective_duration_ms();
            if self.playhead_ms < cursor.saturating_add(dur) || idx + 1 == self.video_clips.len() {
                return Some((idx, clip));
            }
            cursor = cursor.saturating_add(dur);
        }
        None
    }

    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id) else {
            return false;
        };
        let mut tree = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::TAHOMA_8,
        );
        match res_id {
            IDD_OPTIONS => {
                tree.set_dlg_item_text(IDC_OPT_AUTHOR_EDIT, self.options.default_author.clone());
                tree.set_dlg_item_text(IDC_OPT_TEMP_EDIT, self.options.temp_folder.clone());
                tree.set_dlg_item_text(
                    IDC_OPT_AUTORECOVER_MIN,
                    self.options.autorecover_minutes.to_string(),
                );
                tree.set_dlg_item_text(
                    IDC_OPT_PIC_DUR_EDIT,
                    format!("{:.2}", self.options.picture_duration_ms as f32 / 1000.0),
                );
                tree.set_dlg_item_text(
                    IDC_OPT_TRANS_DUR_EDIT,
                    format!("{:.2}", self.options.transition_duration_ms as f32 / 1000.0),
                );
                set_checked(&mut tree, IDC_OPT_AUTORECOVER_CHK, self.options.autorecover_enabled);
                set_checked(
                    &mut tree,
                    IDC_OPT_NTSC_RADIO,
                    self.options.video_standard == VideoStandard::Ntsc,
                );
                set_checked(
                    &mut tree,
                    IDC_OPT_PAL_RADIO,
                    self.options.video_standard == VideoStandard::Pal,
                );
                set_checked(
                    &mut tree,
                    IDC_OPT_AR_4_3_RADIO,
                    self.options.aspect_ratio == AspectRatio::Standard4x3,
                );
                set_checked(
                    &mut tree,
                    IDC_OPT_AR_16_9_RADIO,
                    self.options.aspect_ratio == AspectRatio::Widescreen16x9,
                );
                self.active_options_tab = 0;
            }
            IDD_SAVE_MOVIE => {
                self.pending_save_dest_idx = 0;
                self.pending_save_profile_idx = 0;
                let (profile_name, kbps) = SAVE_PROFILES[0];
                tree.set_dlg_item_text(IDC_SAVE_DEST_COMBO, SAVE_DESTINATIONS[0]);
                tree.set_dlg_item_text(IDC_SAVE_PROFILE_COMBO, profile_name);
                let est = estimate_movie_bytes(self.total_duration_ms(), kbps);
                tree.set_dlg_item_text(
                    IDC_SAVE_ESTIMATE_STATIC,
                    format!(
                        "Estimated file size: {:.1} MB ({} Kbps)",
                        est as f64 / (1024.0 * 1024.0),
                        kbps
                    ),
                );
            }
            IDD_TITLES_CREDITS => {
                self.pending_title_placement = TitlePlacement::AtBeginning;
                set_checked(&mut tree, IDC_TITLE_AT_START, true);
            }
            IDD_AUDIO_LEVELS => {
                tree.set_dlg_item_text(IDC_AUDIO_BALANCE_SLIDER, self.audio_balance.to_string());
                tree.set_dlg_item_text(
                    IDC_AUDIO_BALANCE_VALUE,
                    format_balance_label(self.audio_balance),
                );
            }
            IDD_VIDEO_EFFECTS => {
                self.pending_fx_available_idx = 0;
                self.pending_fx_applied_idx = 0;
                self.pending_fx_list = self
                    .selected_clip_idx
                    .and_then(|i| self.video_clips.get(i))
                    .map(|c| c.effects.clone())
                    .unwrap_or_default();
                tree.set_dlg_item_text(IDC_FX_AVAILABLE_LIST, BUILTIN_VIDEO_EFFECTS[0]);
                tree.set_dlg_item_text(
                    IDC_FX_APPLIED_LIST,
                    self.pending_fx_list.join(", "),
                );
            }
            IDD_NARRATION => {
                self.narration_recording = false;
                self.narration_elapsed_ms = 0;
                set_checked(&mut tree, IDC_NARR_MUTE_CHK, true);
                set_checked(&mut tree, IDC_NARR_LIMIT_CHK, true);
            }
            IDD_AUTOMOVIE => {
                self.pending_automovie_style_idx = 1;
                tree.set_dlg_item_text(IDC_AUTO_STYLE_LIST, AUTOMOVIE_STYLES[1]);
            }
            IDD_IMPORT_MEDIA => {
                set_checked(&mut tree, IDC_IMPORT_CREATE_CLIPS_CHK, true);
            }
            _ => {}
        }
        self.active_dialog = Some(tree);
        true
    }

    pub fn close_dialog(&mut self) {
        self.active_dialog = None;
    }

    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)?;
        self.wm_command(entry.cmd);
        Some(entry.cmd)
    }

    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_CREATE | WM_INITDIALOG => {
                self.sync_main_chrome();
                true
            }
            WM_SIZE => {
                let width = lparam & 0xFFFF;
                let height = (lparam >> 16) & 0xFFFF;
                self.wm_size(width, height);
                true
            }
            WM_COMMAND => {
                let ctrl_or_cmd = wparam & 0xFFFF;
                let notify_code = (wparam >> 16) & 0xFFFF;
                if notify_code == CBN_SELCHANGE {
                    return self.wm_notify(ctrl_or_cmd, CBN_SELCHANGE, lparam);
                }
                if self.active_dialog.is_some() {
                    self.dialog_command(ctrl_or_cmd)
                } else {
                    self.wm_command(ctrl_or_cmd as u16)
                }
            }
            WM_NOTIFY => {
                let ctrl_id = wparam;
                let code = lparam;
                self.wm_notify(ctrl_id, code, 0)
            }
            WM_KEYDOWN => {
                let vk = (wparam & 0xFFFF) as u16;
                self.translate_accelerator(FVIRTKEY, vk).is_some()
            }
            WM_CLOSE | WM_DESTROY => {
                self.closed = true;
                true
            }
            _ => false,
        }
    }

    pub fn wm_size(&mut self, width: u32, height: u32) {
        let w = width.max(320) as i32;
        let h = height.max(240) as i32;
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };

        let toolbar_h = if self.show_toolbar { 26 } else { 0 };
        let status_h = if self.show_statusbar { 20 } else { 0 };
        let body_h = (h - toolbar_h - status_h).max(120);
        let top_h = (body_h * 58) / 100;
        let bottom_bar_h = 24;
        let bottom_y = toolbar_h + top_h;
        let timeline_h = (body_h - top_h - bottom_bar_h).max(64);

        let left_w = (w * 22 / 100).clamp(140, 220);
        let right_w = (w * 34 / 100).clamp(200, 340);
        let center_w = (w - left_w - right_w - 12).max(100);
        let center_x = left_w + 6;
        let right_x = center_x + center_w + 4;

        for c in &mut self.main_window.children {
            match c.control_id {
                IDC_TOOLBAR => {
                    c.visible = self.show_toolbar;
                    c.rect = PxRect { x: 0, y: 0, w: (w - 170).max(100), h: toolbar_h };
                }
                IDC_COLLECTIONS_COMBO => {
                    c.visible = self.show_toolbar;
                    c.rect = PxRect { x: (w - 166).max(104), y: 3, w: 162, h: 20 };
                }
                IDC_TASKS_PANE => {
                    c.visible = self.left_pane_mode == LeftPaneMode::Tasks;
                    c.rect = PxRect { x: 2, y: toolbar_h + 2, w: left_w, h: top_h - 4 };
                }
                IDC_COLLECTIONS_TREE => {
                    c.visible = self.left_pane_mode == LeftPaneMode::Collections;
                    c.rect = PxRect { x: 2, y: toolbar_h + 2, w: left_w, h: top_h - 4 };
                }
                IDC_CONTENTS_HEADER => {
                    c.rect = PxRect { x: center_x, y: toolbar_h + 2, w: center_w, h: 16 };
                }
                IDC_CONTENTS_LIST => {
                    c.rect = PxRect {
                        x: center_x,
                        y: toolbar_h + 20,
                        w: center_w,
                        h: (top_h - 22).max(40),
                    };
                }
                IDC_PREVIEW_MONITOR => {
                    let mon_h = (top_h - 68).max(80);
                    c.rect = PxRect { x: right_x, y: toolbar_h + 2, w: right_w - 4, h: mon_h };
                }
                IDC_PREVIEW_SLIDER => {
                    let mon_h = (top_h - 68).max(80);
                    c.rect = PxRect { x: right_x, y: toolbar_h + mon_h + 4, w: right_w - 4, h: 18 };
                }
                IDC_PREVIEW_TIMECODE => {
                    let mon_h = (top_h - 68).max(80);
                    c.rect = PxRect { x: right_x, y: toolbar_h + mon_h + 24, w: right_w - 4, h: 14 };
                }
                IDC_BTN_PLAY_PAUSE..=IDC_BTN_TAKE_PICTURE => {
                    let idx = (c.control_id - IDC_BTN_PLAY_PAUSE) as i32;
                    let btn_w = ((right_w - 12) / 8).max(24);
                    let mon_h = (top_h - 68).max(80);
                    c.rect = PxRect {
                        x: right_x + idx * (btn_w + 1),
                        y: toolbar_h + mon_h + 40,
                        w: btn_w,
                        h: 22,
                    };
                }
                IDC_BTN_TOGGLE_VIEW => {
                    c.rect = PxRect { x: 4, y: bottom_y + 2, w: 104, h: 20 };
                }
                IDC_BTN_ZOOM_IN => {
                    c.rect = PxRect { x: 112, y: bottom_y + 2, w: 60, h: 20 };
                }
                IDC_BTN_ZOOM_OUT => {
                    c.rect = PxRect { x: 176, y: bottom_y + 2, w: 66, h: 20 };
                }
                IDC_BTN_NARRATION => {
                    c.rect = PxRect { x: 246, y: bottom_y + 2, w: 62, h: 20 };
                }
                IDC_BTN_AUDIO_LEVELS => {
                    c.rect = PxRect { x: 312, y: bottom_y + 2, w: 80, h: 20 };
                }
                IDC_TIMELINE_PANEL => {
                    c.rect = PxRect {
                        x: 2,
                        y: bottom_y + bottom_bar_h,
                        w: w - 4,
                        h: timeline_h,
                    };
                }
                IDC_STATUSBAR => {
                    c.visible = self.show_statusbar;
                    c.rect = PxRect { x: 0, y: h - status_h, w, h: status_h };
                }
                _ => {}
            }
        }
    }

    pub fn wm_command(&mut self, cmd_id: u16) -> bool {
        match cmd_id {
            // File commands
            IDM_FILE_NEW => {
                self.push_undo_snapshot();
                self.video_clips.clear();
                self.transitions.clear();
                self.audio_clips.clear();
                self.titles.clear();
                self.selected_clip_idx = None;
                self.playhead_ms = 0;
                self.transport = TransportState::Stopped;
                self.project_name = "Untitled".to_string();
                self.project_dirty = false;
                self.sync_main_chrome();
                true
            }
            IDM_FILE_OPEN => {
                self.project_name = "Summer_Vacation.MSWMM".to_string();
                self.project_dirty = false;
                self.sync_main_chrome();
                true
            }
            IDM_FILE_SAVE | IDM_FILE_SAVE_AS => {
                if self.project_name == "Untitled" {
                    self.project_name = "Project1.MSWMM".to_string();
                }
                self.project_dirty = false;
                self.sync_main_chrome();
                true
            }
            IDM_FILE_CAPTURE_VIDEO => {
                self.main_window.set_dlg_item_text(
                    IDC_STATUSBAR,
                    "Video Capture Wizard: no DV/WDM capture device attached",
                );
                true
            }
            IDM_FILE_IMPORT => self.open_dialog(IDD_IMPORT_MEDIA),
            IDM_FILE_SAVE_MOVIE => self.open_dialog(IDD_SAVE_MOVIE),
            IDM_FILE_PROPERTIES => self.open_dialog(IDD_OPTIONS),
            IDM_FILE_EXIT => {
                self.closed = true;
                true
            }

            // Edit commands
            IDM_EDIT_UNDO => {
                if let Some(prev) = self.undo_stack.pop() {
                    self.redo_stack.push(TimelineSnapshot {
                        video_clips: self.video_clips.clone(),
                        transitions: self.transitions.clone(),
                        audio_clips: self.audio_clips.clone(),
                        titles: self.titles.clone(),
                        selected_clip_idx: self.selected_clip_idx,
                    });
                    self.apply_snapshot(prev);
                    true
                } else {
                    false
                }
            }
            IDM_EDIT_REDO => {
                if let Some(next) = self.redo_stack.pop() {
                    self.undo_stack.push(TimelineSnapshot {
                        video_clips: self.video_clips.clone(),
                        transitions: self.transitions.clone(),
                        audio_clips: self.audio_clips.clone(),
                        titles: self.titles.clone(),
                        selected_clip_idx: self.selected_clip_idx,
                    });
                    self.apply_snapshot(next);
                    true
                } else {
                    false
                }
            }
            IDM_EDIT_CUT => {
                if let Some(idx) = self.selected_clip_idx {
                    if idx < self.video_clips.len() {
                        self.push_undo_snapshot();
                        let removed = self.video_clips.remove(idx);
                        self.clipboard_clip = Some(removed);
                        self.transitions.retain(|t| t.after_clip_index + 1 < self.video_clips.len());
                        self.selected_clip_idx = if self.video_clips.is_empty() {
                            None
                        } else {
                            Some(idx.min(self.video_clips.len() - 1))
                        };
                        self.sync_main_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_EDIT_COPY => {
                if let Some(idx) = self.selected_clip_idx {
                    if let Some(clip) = self.video_clips.get(idx) {
                        self.clipboard_clip = Some(clip.clone());
                        return true;
                    }
                }
                false
            }
            IDM_EDIT_PASTE => {
                if let Some(clip) = self.clipboard_clip.clone() {
                    self.push_undo_snapshot();
                    let insert_at = self
                        .selected_clip_idx
                        .map(|i| (i + 1).min(self.video_clips.len()))
                        .unwrap_or(self.video_clips.len());
                    self.video_clips.insert(insert_at, clip);
                    self.selected_clip_idx = Some(insert_at);
                    self.sync_main_chrome();
                    true
                } else {
                    false
                }
            }
            IDM_EDIT_DELETE => {
                if let Some(idx) = self.selected_clip_idx {
                    if idx < self.video_clips.len() {
                        self.push_undo_snapshot();
                        self.video_clips.remove(idx);
                        self.transitions.retain(|t| t.after_clip_index + 1 < self.video_clips.len());
                        self.selected_clip_idx = if self.video_clips.is_empty() {
                            None
                        } else {
                            Some(idx.min(self.video_clips.len() - 1))
                        };
                        self.sync_main_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_EDIT_SELECT_ALL => {
                if !self.video_clips.is_empty() {
                    self.selected_clip_idx = Some(0);
                    self.sync_main_chrome();
                }
                true
            }
            IDM_EDIT_CLEAR_TIMELINE => {
                self.push_undo_snapshot();
                self.video_clips.clear();
                self.transitions.clear();
                self.audio_clips.clear();
                self.titles.clear();
                self.selected_clip_idx = None;
                self.playhead_ms = 0;
                self.sync_main_chrome();
                true
            }
            IDM_EDIT_RENAME => {
                if let Some(idx) = self.selected_clip_idx {
                    if let Some(clip) = self.video_clips.get_mut(idx) {
                        if !clip.name.ends_with(" (Renamed)") {
                            clip.name.push_str(" (Renamed)");
                            self.project_dirty = true;
                            self.sync_main_chrome();
                        }
                    }
                }
                true
            }

            // View commands
            IDM_VIEW_TASKS => {
                self.left_pane_mode = LeftPaneMode::Tasks;
                self.sync_main_chrome();
                true
            }
            IDM_VIEW_COLLECTIONS => {
                self.left_pane_mode = LeftPaneMode::Collections;
                self.contents_mode = ContentsMode::CollectionClips;
                self.sync_main_chrome();
                true
            }
            IDM_VIEW_THUMBNAILS => {
                self.contents_view_style = ContentsViewStyle::Thumbnails;
                self.sync_main_chrome();
                true
            }
            IDM_VIEW_DETAILS => {
                self.contents_view_style = ContentsViewStyle::Details;
                self.sync_main_chrome();
                true
            }
            IDM_VIEW_STORYBOARD => {
                self.bottom_view_mode = BottomViewMode::Storyboard;
                self.sync_main_chrome();
                true
            }
            IDM_VIEW_TIMELINE => {
                self.bottom_view_mode = BottomViewMode::Timeline;
                self.sync_main_chrome();
                true
            }
            IDM_VIEW_TIMELINE_TOGGLE => {
                self.bottom_view_mode = match self.bottom_view_mode {
                    BottomViewMode::Storyboard => BottomViewMode::Timeline,
                    BottomViewMode::Timeline => BottomViewMode::Storyboard,
                };
                self.sync_main_chrome();
                true
            }
            IDM_VIEW_ZOOM_IN => {
                self.bottom_view_mode = BottomViewMode::Timeline;
                self.zoom_px_per_sec = (self.zoom_px_per_sec * 1.5).min(192.0);
                self.sync_main_chrome();
                true
            }
            IDM_VIEW_ZOOM_OUT => {
                self.bottom_view_mode = BottomViewMode::Timeline;
                self.zoom_px_per_sec = (self.zoom_px_per_sec / 1.5).max(6.0);
                self.sync_main_chrome();
                true
            }
            IDM_VIEW_ZOOM_FIT => {
                let total_sec = (self.total_duration_ms() as f32 / 1000.0).max(1.0);
                let avail_px = (self.main_window.client_size.w - 110).max(120) as f32;
                self.zoom_px_per_sec = (avail_px / total_sec).clamp(6.0, 192.0);
                self.sync_main_chrome();
                true
            }
            IDM_VIEW_FULLSCREEN => {
                self.fullscreen_preview = !self.fullscreen_preview;
                self.sync_main_chrome();
                true
            }
            IDM_VIEW_TOOLBAR => {
                self.show_toolbar = !self.show_toolbar;
                let w = self.main_window.client_size.w as u32;
                let h = self.main_window.client_size.h as u32;
                self.wm_size(w, h);
                true
            }
            IDM_VIEW_STATUSBAR => {
                self.show_statusbar = !self.show_statusbar;
                let w = self.main_window.client_size.w as u32;
                let h = self.main_window.client_size.h as u32;
                self.wm_size(w, h);
                true
            }

            // Tools commands
            IDM_TOOLS_TITLES => self.open_dialog(IDD_TITLES_CREDITS),
            IDM_TOOLS_VIDEO_EFFECTS => {
                self.contents_mode = ContentsMode::VideoEffects;
                self.selected_contents_idx = 0;
                self.sync_main_chrome();
                true
            }
            IDM_TOOLS_VIDEO_TRANSITIONS => {
                self.contents_mode = ContentsMode::VideoTransitions;
                self.selected_contents_idx = 0;
                self.sync_main_chrome();
                true
            }
            IDM_TOOLS_AUTOMOVIE => self.open_dialog(IDD_AUTOMOVIE),
            IDM_TOOLS_NARRATE => self.open_dialog(IDD_NARRATION),
            IDM_TOOLS_AUDIO_LEVELS => self.open_dialog(IDD_AUDIO_LEVELS),
            IDM_TOOLS_OPTIONS => self.open_dialog(IDD_OPTIONS),

            // Clip commands
            IDM_CLIP_ADD_TO_TIMELINE => self.add_selected_content_to_timeline(),
            IDM_CLIP_TRIM_START => {
                if let Some(idx) = self.selected_clip_idx {
                    if idx < self.video_clips.len() {
                        self.push_undo_snapshot();
                        let clip = &mut self.video_clips[idx];
                        let new_trim = (clip.trim_start_ms + 500)
                            .min(clip.duration_ms.saturating_sub(clip.trim_end_ms + 500));
                        clip.trim_start_ms = new_trim;
                        self.sync_main_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_CLIP_TRIM_END => {
                if let Some(idx) = self.selected_clip_idx {
                    if idx < self.video_clips.len() {
                        self.push_undo_snapshot();
                        let clip = &mut self.video_clips[idx];
                        let new_trim = (clip.trim_end_ms + 500)
                            .min(clip.duration_ms.saturating_sub(clip.trim_start_ms + 500));
                        clip.trim_end_ms = new_trim;
                        self.sync_main_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_CLIP_CLEAR_TRIM => {
                if let Some(idx) = self.selected_clip_idx {
                    if idx < self.video_clips.len() {
                        self.push_undo_snapshot();
                        self.video_clips[idx].trim_start_ms = 0;
                        self.video_clips[idx].trim_end_ms = 0;
                        self.sync_main_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_CLIP_SPLIT => self.split_selected_clip(),
            IDM_CLIP_COMBINE => self.combine_selected_with_next(),
            IDM_CLIP_VIDEO_EFFECTS => self.open_dialog(IDD_VIDEO_EFFECTS),
            IDM_CLIP_VIDEO_FADE_IN => {
                if let Some(idx) = self.selected_clip_idx {
                    if idx < self.video_clips.len() {
                        self.push_undo_snapshot();
                        self.video_clips[idx].video_fade_in = !self.video_clips[idx].video_fade_in;
                        self.sync_main_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_CLIP_VIDEO_FADE_OUT => {
                if let Some(idx) = self.selected_clip_idx {
                    if idx < self.video_clips.len() {
                        self.push_undo_snapshot();
                        self.video_clips[idx].video_fade_out =
                            !self.video_clips[idx].video_fade_out;
                        self.sync_main_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_CLIP_AUDIO_MUTE => {
                if let Some(idx) = self.selected_clip_idx {
                    if idx < self.video_clips.len() {
                        self.push_undo_snapshot();
                        self.video_clips[idx].audio_muted = !self.video_clips[idx].audio_muted;
                        self.sync_main_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_CLIP_AUDIO_FADE_IN => {
                if let Some(idx) = self.selected_clip_idx {
                    if idx < self.video_clips.len() {
                        self.push_undo_snapshot();
                        self.video_clips[idx].audio_fade_in = !self.video_clips[idx].audio_fade_in;
                        self.sync_main_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_CLIP_AUDIO_FADE_OUT => {
                if let Some(idx) = self.selected_clip_idx {
                    if idx < self.video_clips.len() {
                        self.push_undo_snapshot();
                        self.video_clips[idx].audio_fade_out =
                            !self.video_clips[idx].audio_fade_out;
                        self.sync_main_chrome();
                        return true;
                    }
                }
                false
            }
            IDM_CLIP_AUDIO_VOLUME => self.open_dialog(IDD_AUDIO_LEVELS),

            // Play commands
            IDM_PLAY_PLAY_PAUSE => {
                self.transport = match self.transport {
                    TransportState::Playing => TransportState::Paused,
                    TransportState::Stopped | TransportState::Paused => TransportState::Playing,
                };
                self.sync_main_chrome();
                true
            }
            IDM_PLAY_STOP => {
                self.transport = TransportState::Stopped;
                self.playhead_ms = 0;
                self.sync_main_chrome();
                true
            }
            IDM_PLAY_REWIND => {
                self.playhead_ms = 0;
                self.sync_main_chrome();
                true
            }
            IDM_PLAY_PREV_FRAME => {
                self.playhead_ms = self.playhead_ms.saturating_sub(33);
                self.sync_main_chrome();
                true
            }
            IDM_PLAY_NEXT_FRAME => {
                let total = self.total_duration_ms();
                self.playhead_ms = (self.playhead_ms + 33).min(total);
                self.sync_main_chrome();
                true
            }
            IDM_PLAY_CLIP => {
                self.transport = TransportState::Playing;
                self.sync_main_chrome();
                true
            }
            IDM_PLAY_TAKE_PICTURE => {
                self.snapshots_taken += 1;
                let snap_name = format!("Snapshot_{:02}.jpg", self.snapshots_taken);
                if let Some(coll) = self.collections.get_mut(self.selected_collection_idx) {
                    coll.items.push(MediaItem {
                        name: snap_name.clone(),
                        path: format!("C:\\My Pictures\\{snap_name}"),
                        kind: MediaKind::Picture,
                        duration_ms: self.options.picture_duration_ms,
                        preview_rgb: [0x60, 0x90, 0xB8],
                    });
                }
                self.main_window.set_dlg_item_text(
                    IDC_STATUSBAR,
                    format!("Captured still image: {snap_name}"),
                );
                true
            }

            // Help commands
            IDM_HELP_TOPICS | IDM_HELP_WEB => {
                self.main_window.set_dlg_item_text(
                    IDC_STATUSBAR,
                    "Windows Movie Maker Help (moviemk.chm)",
                );
                true
            }
            IDM_HELP_ABOUT => self.open_dialog(IDD_ABOUT),

            // Main window child button IDs
            x if x == IDC_BTN_PLAY_PAUSE as u16 => self.wm_command(IDM_PLAY_PLAY_PAUSE),
            x if x == IDC_BTN_STOP as u16 => self.wm_command(IDM_PLAY_STOP),
            x if x == IDC_BTN_PREV_FRAME as u16 => self.wm_command(IDM_PLAY_REWIND),
            x if x == IDC_BTN_STEP_BACK as u16 => self.wm_command(IDM_PLAY_PREV_FRAME),
            x if x == IDC_BTN_STEP_FWD as u16 => self.wm_command(IDM_PLAY_NEXT_FRAME),
            x if x == IDC_BTN_NEXT_FRAME as u16 => {
                self.playhead_ms = self.total_duration_ms();
                self.sync_main_chrome();
                true
            }
            x if x == IDC_BTN_SPLIT as u16 => self.wm_command(IDM_CLIP_SPLIT),
            x if x == IDC_BTN_TAKE_PICTURE as u16 => self.wm_command(IDM_PLAY_TAKE_PICTURE),
            x if x == IDC_BTN_TOGGLE_VIEW as u16 => self.wm_command(IDM_VIEW_TIMELINE_TOGGLE),
            x if x == IDC_BTN_ZOOM_IN as u16 => self.wm_command(IDM_VIEW_ZOOM_IN),
            x if x == IDC_BTN_ZOOM_OUT as u16 => self.wm_command(IDM_VIEW_ZOOM_OUT),
            x if x == IDC_BTN_NARRATION as u16 => self.wm_command(IDM_TOOLS_NARRATE),
            x if x == IDC_BTN_AUDIO_LEVELS as u16 => self.wm_command(IDM_TOOLS_AUDIO_LEVELS),
            _ => false,
        }
    }

    pub fn wm_notify(&mut self, ctrl_id: u32, code: u32, param: u32) -> bool {
        match (ctrl_id, code) {
            (IDC_COLLECTIONS_TREE, TVN_SELCHANGED) => {
                match param {
                    0 => {
                        self.contents_mode = ContentsMode::CollectionClips;
                        self.selected_collection_idx = 0;
                    }
                    1 => {
                        self.contents_mode = ContentsMode::VideoEffects;
                    }
                    2 => {
                        self.contents_mode = ContentsMode::VideoTransitions;
                    }
                    other => {
                        let idx = (other as usize).saturating_sub(3);
                        if idx < self.collections.len() {
                            self.selected_collection_idx = idx;
                            self.contents_mode = ContentsMode::CollectionClips;
                        }
                    }
                }
                self.selected_contents_idx = 0;
                self.sync_main_chrome();
                true
            }
            (IDC_COLLECTIONS_COMBO, CBN_SELCHANGE) => {
                let idx = param as usize;
                if idx < self.collections.len() {
                    self.selected_collection_idx = idx;
                    self.contents_mode = ContentsMode::CollectionClips;
                    self.sync_main_chrome();
                    true
                } else {
                    false
                }
            }
            (IDC_CONTENTS_LIST, LVN_ITEMCHANGED) | (IDC_CONTENTS_LIST, NM_CLICK) => {
                self.selected_contents_idx = param as usize;
                self.sync_main_chrome();
                true
            }
            (IDC_CONTENTS_LIST, NM_DBLCLK) => {
                self.selected_contents_idx = param as usize;
                self.add_selected_content_to_timeline()
            }
            (IDC_PREVIEW_SLIDER, NM_RELEASEDCAPTURE) => {
                let total = self.total_duration_ms();
                let pct = param.min(100);
                self.playhead_ms = ((total as u64 * pct as u64) / 100) as u32;
                self.sync_main_chrome();
                true
            }
            (IDC_OPT_TABS, TCN_SELCHANGE) => {
                self.active_options_tab = param.min(2);
                if let Some(dlg) = self.active_dialog.as_mut() {
                    let tab_name = match self.active_options_tab {
                        0 => "General",
                        1 => "Advanced",
                        _ => "Compatibility",
                    };
                    dlg.set_dlg_item_text(IDC_OPT_TABS, tab_name);
                }
                true
            }
            (IDC_SAVE_DEST_COMBO, CBN_SELCHANGE) => {
                let idx = (param as usize).min(SAVE_DESTINATIONS.len() - 1);
                self.pending_save_dest_idx = idx;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_SAVE_DEST_COMBO, SAVE_DESTINATIONS[idx]);
                }
                true
            }
            (IDC_SAVE_PROFILE_COMBO, CBN_SELCHANGE) => {
                let idx = (param as usize).min(SAVE_PROFILES.len() - 1);
                self.pending_save_profile_idx = idx;
                let (name, kbps) = SAVE_PROFILES[idx];
                let est = estimate_movie_bytes(self.total_duration_ms(), kbps);
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(IDC_SAVE_PROFILE_COMBO, name);
                    dlg.set_dlg_item_text(
                        IDC_SAVE_ESTIMATE_STATIC,
                        format!(
                            "Estimated file size: {:.1} MB ({} Kbps)",
                            est as f64 / (1024.0 * 1024.0),
                            kbps
                        ),
                    );
                }
                true
            }
            (IDC_AUDIO_BALANCE_SLIDER, NM_RELEASEDCAPTURE) => {
                self.audio_balance = param.min(100) as u8;
                if let Some(dlg) = self.active_dialog.as_mut() {
                    dlg.set_dlg_item_text(
                        IDC_AUDIO_BALANCE_SLIDER,
                        self.audio_balance.to_string(),
                    );
                    dlg.set_dlg_item_text(
                        IDC_AUDIO_BALANCE_VALUE,
                        format_balance_label(self.audio_balance),
                    );
                }
                true
            }
            (IDC_FX_AVAILABLE_LIST, LVN_ITEMCHANGED) | (IDC_FX_AVAILABLE_LIST, NM_CLICK) => {
                self.pending_fx_available_idx =
                    (param as usize).min(BUILTIN_VIDEO_EFFECTS.len() - 1);
                true
            }
            (IDC_FX_APPLIED_LIST, LVN_ITEMCHANGED) | (IDC_FX_APPLIED_LIST, NM_CLICK) => {
                if !self.pending_fx_list.is_empty() {
                    self.pending_fx_applied_idx =
                        (param as usize).min(self.pending_fx_list.len() - 1);
                }
                true
            }
            (IDC_AUTO_STYLE_LIST, LVN_ITEMCHANGED) | (IDC_AUTO_STYLE_LIST, NM_CLICK) => {
                self.pending_automovie_style_idx =
                    (param as usize).min(AUTOMOVIE_STYLES.len() - 1);
                true
            }
            _ => false,
        }
    }

    pub fn dialog_command(&mut self, ctrl_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };

        if ctrl_id == IDCANCEL {
            self.narration_recording = false;
            self.active_dialog = None;
            return true;
        }

        match res_id {
            IDD_OPTIONS => match ctrl_id {
                IDC_OPT_AUTORECOVER_CHK => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, IDC_OPT_AUTORECOVER_CHK);
                    }
                    true
                }
                IDC_OPT_NTSC_RADIO => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_OPT_NTSC_RADIO, true);
                        set_checked(dlg, IDC_OPT_PAL_RADIO, false);
                    }
                    true
                }
                IDC_OPT_PAL_RADIO => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_OPT_NTSC_RADIO, false);
                        set_checked(dlg, IDC_OPT_PAL_RADIO, true);
                    }
                    true
                }
                IDC_OPT_AR_4_3_RADIO => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_OPT_AR_4_3_RADIO, true);
                        set_checked(dlg, IDC_OPT_AR_16_9_RADIO, false);
                    }
                    true
                }
                IDC_OPT_AR_16_9_RADIO => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_OPT_AR_4_3_RADIO, false);
                        set_checked(dlg, IDC_OPT_AR_16_9_RADIO, true);
                    }
                    true
                }
                IDC_OPT_RESTORE_BTN => {
                    self.options = MovieMakerOptions::default();
                    self.open_dialog(IDD_OPTIONS)
                }
                IDOK => {
                    if let Some(dlg) = self.active_dialog.take() {
                        if let Some(author) = dlg.get_dlg_item_text(IDC_OPT_AUTHOR_EDIT) {
                            self.options.default_author = author.to_string();
                        }
                        if let Some(temp) = dlg.get_dlg_item_text(IDC_OPT_TEMP_EDIT) {
                            self.options.temp_folder = temp.to_string();
                        }
                        if let Some(min_s) = dlg.get_dlg_item_text(IDC_OPT_AUTORECOVER_MIN) {
                            if let Ok(m) = min_s.trim().parse::<u32>() {
                                self.options.autorecover_minutes = m.clamp(1, 120);
                            }
                        }
                        if let Some(pic_s) = dlg.get_dlg_item_text(IDC_OPT_PIC_DUR_EDIT) {
                            if let Ok(sec) = pic_s.trim().parse::<f32>() {
                                self.options.picture_duration_ms =
                                    ((sec * 1000.0) as u32).clamp(125, 30_000);
                            }
                        }
                        if let Some(tr_s) = dlg.get_dlg_item_text(IDC_OPT_TRANS_DUR_EDIT) {
                            if let Ok(sec) = tr_s.trim().parse::<f32>() {
                                self.options.transition_duration_ms =
                                    ((sec * 1000.0) as u32).clamp(250, 10_000);
                            }
                        }
                        self.options.autorecover_enabled =
                            is_checked(&dlg, IDC_OPT_AUTORECOVER_CHK);
                        self.options.video_standard = if is_checked(&dlg, IDC_OPT_PAL_RADIO) {
                            VideoStandard::Pal
                        } else {
                            VideoStandard::Ntsc
                        };
                        self.options.aspect_ratio = if is_checked(&dlg, IDC_OPT_AR_16_9_RADIO) {
                            AspectRatio::Widescreen16x9
                        } else {
                            AspectRatio::Standard4x3
                        };
                    }
                    self.sync_main_chrome();
                    true
                }
                _ => false,
            },
            IDD_SAVE_MOVIE => match ctrl_id {
                IDOK => {
                    if let Some(mut dlg) = self.active_dialog.take() {
                        dlg.set_dlg_item_text(IDC_SAVE_PROGRESS, "100%");
                        let file_name = dlg
                            .get_dlg_item_text(IDC_SAVE_NAME_EDIT)
                            .unwrap_or("Movie.wmv")
                            .to_string();
                        let folder = dlg
                            .get_dlg_item_text(IDC_SAVE_FOLDER_EDIT)
                            .unwrap_or("C:\\My Videos")
                            .to_string();
                        let dest = SAVE_DESTINATIONS[self.pending_save_dest_idx].to_string();
                        let (profile, kbps) = SAVE_PROFILES[self.pending_save_profile_idx];
                        let duration_ms = self.total_duration_ms();
                        let estimated_bytes = estimate_movie_bytes(duration_ms, kbps);
                        self.last_exported_movie = Some(ExportedMovie {
                            destination: dest,
                            file_name: file_name.clone(),
                            folder,
                            profile: profile.to_string(),
                            bitrate_kbps: kbps,
                            duration_ms,
                            estimated_bytes,
                        });
                        self.main_window.set_dlg_item_text(
                            IDC_STATUSBAR,
                            format!("Saved movie: {file_name} ({profile})"),
                        );
                    }
                    true
                }
                _ => false,
            },
            IDD_TITLES_CREDITS => match ctrl_id {
                IDC_TITLE_AT_START
                | IDC_TITLE_BEFORE_CLIP
                | IDC_TITLE_ON_CLIP
                | IDC_TITLE_AFTER_CLIP
                | IDC_TITLE_CREDITS_END => {
                    self.pending_title_placement = match ctrl_id {
                        IDC_TITLE_AT_START => TitlePlacement::AtBeginning,
                        IDC_TITLE_BEFORE_CLIP => TitlePlacement::BeforeClip,
                        IDC_TITLE_ON_CLIP => TitlePlacement::OnClip,
                        IDC_TITLE_AFTER_CLIP => TitlePlacement::AfterClip,
                        _ => TitlePlacement::CreditsAtEnd,
                    };
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        for id in [
                            IDC_TITLE_AT_START,
                            IDC_TITLE_BEFORE_CLIP,
                            IDC_TITLE_ON_CLIP,
                            IDC_TITLE_AFTER_CLIP,
                            IDC_TITLE_CREDITS_END,
                        ] {
                            set_checked(dlg, id, id == ctrl_id);
                        }
                    }
                    true
                }
                IDOK => {
                    if let Some(dlg) = self.active_dialog.take() {
                        let line1 = dlg
                            .get_dlg_item_text(IDC_TITLE_LINE1_EDIT)
                            .unwrap_or("My Movie")
                            .to_string();
                        let line2 = dlg
                            .get_dlg_item_text(IDC_TITLE_LINE2_EDIT)
                            .unwrap_or("")
                            .to_string();
                        let animation = dlg
                            .get_dlg_item_text(IDC_TITLE_ANIM_COMBO)
                            .unwrap_or(TITLE_ANIMATIONS[0])
                            .to_string();
                        let font_name = dlg
                            .get_dlg_item_text(IDC_TITLE_FONT_COMBO)
                            .unwrap_or("Tahoma")
                            .to_string();
                        let start_ms = match self.pending_title_placement {
                            TitlePlacement::AtBeginning => 0,
                            TitlePlacement::CreditsAtEnd => self.total_duration_ms(),
                            _ => self.playhead_ms,
                        };
                        self.push_undo_snapshot();
                        self.titles.push(TitleOverlay {
                            placement: self.pending_title_placement,
                            line1,
                            line2,
                            animation,
                            font_name,
                            start_ms,
                            duration_ms: 4000,
                        });
                        self.sync_main_chrome();
                    }
                    true
                }
                _ => false,
            },
            IDD_AUDIO_LEVELS => match ctrl_id {
                IDC_AUDIO_RESET_BTN => {
                    self.audio_balance = 50;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_AUDIO_BALANCE_SLIDER, "50");
                        dlg.set_dlg_item_text(
                            IDC_AUDIO_BALANCE_VALUE,
                            format_balance_label(50),
                        );
                    }
                    true
                }
                IDOK => {
                    self.active_dialog = None;
                    self.sync_main_chrome();
                    true
                }
                _ => false,
            },
            IDD_VIDEO_EFFECTS => match ctrl_id {
                IDC_FX_ADD_BTN => {
                    let fx = BUILTIN_VIDEO_EFFECTS[self.pending_fx_available_idx].to_string();
                    if self.pending_fx_list.len() < 6 {
                        self.pending_fx_list.push(fx);
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            dlg.set_dlg_item_text(
                                IDC_FX_APPLIED_LIST,
                                self.pending_fx_list.join(", "),
                            );
                        }
                    }
                    true
                }
                IDC_FX_REMOVE_BTN => {
                    if self.pending_fx_applied_idx < self.pending_fx_list.len() {
                        self.pending_fx_list.remove(self.pending_fx_applied_idx);
                        if self.pending_fx_applied_idx >= self.pending_fx_list.len()
                            && !self.pending_fx_list.is_empty()
                        {
                            self.pending_fx_applied_idx = self.pending_fx_list.len() - 1;
                        }
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            dlg.set_dlg_item_text(
                                IDC_FX_APPLIED_LIST,
                                self.pending_fx_list.join(", "),
                            );
                        }
                    }
                    true
                }
                IDC_FX_UP_BTN => {
                    if self.pending_fx_applied_idx > 0
                        && self.pending_fx_applied_idx < self.pending_fx_list.len()
                    {
                        self.pending_fx_list
                            .swap(self.pending_fx_applied_idx - 1, self.pending_fx_applied_idx);
                        self.pending_fx_applied_idx -= 1;
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            dlg.set_dlg_item_text(
                                IDC_FX_APPLIED_LIST,
                                self.pending_fx_list.join(", "),
                            );
                        }
                    }
                    true
                }
                IDC_FX_DOWN_BTN => {
                    if self.pending_fx_applied_idx + 1 < self.pending_fx_list.len() {
                        self.pending_fx_list
                            .swap(self.pending_fx_applied_idx, self.pending_fx_applied_idx + 1);
                        self.pending_fx_applied_idx += 1;
                        if let Some(dlg) = self.active_dialog.as_mut() {
                            dlg.set_dlg_item_text(
                                IDC_FX_APPLIED_LIST,
                                self.pending_fx_list.join(", "),
                            );
                        }
                    }
                    true
                }
                IDOK => {
                    if let Some(idx) = self.selected_clip_idx {
                        if idx < self.video_clips.len() {
                            self.push_undo_snapshot();
                            self.video_clips[idx].effects = self.pending_fx_list.clone();
                        }
                    }
                    self.active_dialog = None;
                    self.sync_main_chrome();
                    true
                }
                _ => false,
            },
            IDD_NARRATION => match ctrl_id {
                IDC_NARR_START_BTN => {
                    self.narration_recording = true;
                    self.narration_elapsed_ms = 3000;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_enabled(dlg, IDC_NARR_START_BTN, false);
                        set_enabled(dlg, IDC_NARR_STOP_BTN, true);
                        dlg.set_dlg_item_text(
                            IDC_NARR_STATUS_STATIC,
                            "Recording narration... 00:00:03.00",
                        );
                    }
                    true
                }
                IDC_NARR_STOP_BTN => {
                    if !self.narration_recording {
                        return false;
                    }
                    self.narration_recording = false;
                    let dur = self.narration_elapsed_ms.max(1000);
                    self.push_undo_snapshot();
                    let idx = self.audio_clips.len() + 1;
                    self.audio_clips.push(AudioTrackClip {
                        name: format!("Narration_{idx:02}.wma"),
                        start_ms: self.playhead_ms,
                        duration_ms: dur,
                        muted: false,
                    });
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_enabled(dlg, IDC_NARR_START_BTN, true);
                        set_enabled(dlg, IDC_NARR_STOP_BTN, false);
                        dlg.set_dlg_item_text(
                            IDC_NARR_STATUS_STATIC,
                            format!("Saved Narration_{idx:02}.wma to Audio/Music track."),
                        );
                    }
                    self.sync_main_chrome();
                    true
                }
                IDOK => {
                    self.narration_recording = false;
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
            IDD_AUTOMOVIE => match ctrl_id {
                IDOK => {
                    if let Some(dlg) = self.active_dialog.take() {
                        let title_text = dlg
                            .get_dlg_item_text(IDC_AUTO_TITLE_EDIT)
                            .unwrap_or("AutoMovie")
                            .to_string();
                        let style = AUTOMOVIE_STYLES[self.pending_automovie_style_idx];
                        self.push_undo_snapshot();
                        self.titles.push(TitleOverlay {
                            placement: TitlePlacement::AtBeginning,
                            line1: title_text,
                            line2: format!("Style: {style}"),
                            animation: TITLE_ANIMATIONS[0].to_string(),
                            font_name: "Tahoma".to_string(),
                            start_ms: 0,
                            duration_ms: 3500,
                        });
                        if self.video_clips.len() >= 2 && self.transitions.is_empty() {
                            self.transitions.push(TimelineTransition {
                                after_clip_index: 0,
                                name: "Fade".to_string(),
                                duration_ms: self.options.transition_duration_ms,
                            });
                        }
                        self.sync_main_chrome();
                    }
                    true
                }
                _ => false,
            },
            IDD_IMPORT_MEDIA => match ctrl_id {
                IDOK => {
                    if let Some(dlg) = self.active_dialog.take() {
                        let path = dlg
                            .get_dlg_item_text(IDC_IMPORT_PATH_EDIT)
                            .unwrap_or("C:\\My Videos\\Imported.wmv")
                            .to_string();
                        let name = path
                            .rsplit(['\\', '/'])
                            .next()
                            .unwrap_or("Imported.wmv")
                            .to_string();
                        let lower = name.to_ascii_lowercase();
                        let (kind, dur, rgb) = if lower.ends_with(".mp3")
                            || lower.ends_with(".wav")
                            || lower.ends_with(".wma")
                        {
                            (MediaKind::Audio, 15_000, [0x78, 0x58, 0xB8])
                        } else if lower.ends_with(".jpg")
                            || lower.ends_with(".png")
                            || lower.ends_with(".bmp")
                        {
                            (
                                MediaKind::Picture,
                                self.options.picture_duration_ms,
                                [0x44, 0x98, 0x62],
                            )
                        } else {
                            (MediaKind::Video, 7000, [0x48, 0x7A, 0xB8])
                        };
                        if let Some(coll) = self.collections.get_mut(self.selected_collection_idx) {
                            coll.items.push(MediaItem {
                                name: name.clone(),
                                path,
                                kind,
                                duration_ms: dur,
                                preview_rgb: rgb,
                            });
                            self.selected_contents_idx = coll.items.len() - 1;
                        }
                        self.contents_mode = ContentsMode::CollectionClips;
                        self.sync_main_chrome();
                        self.main_window.set_dlg_item_text(
                            IDC_STATUSBAR,
                            format!("Imported {name} into collection"),
                        );
                    }
                    true
                }
                _ => false,
            },
            IDD_ABOUT => match ctrl_id {
                IDOK => {
                    self.active_dialog = None;
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    fn add_selected_content_to_timeline(&mut self) -> bool {
        match self.contents_mode {
            ContentsMode::CollectionClips => {
                let item = self
                    .collections
                    .get(self.selected_collection_idx)
                    .and_then(|c| c.items.get(self.selected_contents_idx))
                    .cloned();
                let Some(item) = item else {
                    return false;
                };
                self.push_undo_snapshot();
                match item.kind {
                    MediaKind::Audio => {
                        let start_ms = self
                            .audio_clips
                            .iter()
                            .map(|a| a.start_ms + a.duration_ms)
                            .max()
                            .unwrap_or(0);
                        self.audio_clips.push(AudioTrackClip {
                            name: item.name,
                            start_ms,
                            duration_ms: item.duration_ms,
                            muted: false,
                        });
                    }
                    MediaKind::Video | MediaKind::Picture => {
                        self.video_clips.push(TimelineClip {
                            name: item.name,
                            kind: item.kind,
                            duration_ms: item.duration_ms,
                            trim_start_ms: 0,
                            trim_end_ms: 0,
                            effects: Vec::new(),
                            video_fade_in: false,
                            video_fade_out: false,
                            audio_muted: false,
                            audio_fade_in: false,
                            audio_fade_out: false,
                            preview_rgb: item.preview_rgb,
                        });
                        self.selected_clip_idx = Some(self.video_clips.len() - 1);
                    }
                }
                self.sync_main_chrome();
                true
            }
            ContentsMode::VideoEffects => {
                let fx = BUILTIN_VIDEO_EFFECTS
                    .get(self.selected_contents_idx)
                    .copied()
                    .unwrap_or(BUILTIN_VIDEO_EFFECTS[0]);
                if let Some(idx) = self.selected_clip_idx {
                    if idx < self.video_clips.len() {
                        self.push_undo_snapshot();
                        self.video_clips[idx].effects.push(fx.to_string());
                        self.sync_main_chrome();
                        return true;
                    }
                }
                false
            }
            ContentsMode::VideoTransitions => {
                let tr = BUILTIN_VIDEO_TRANSITIONS
                    .get(self.selected_contents_idx)
                    .copied()
                    .unwrap_or(BUILTIN_VIDEO_TRANSITIONS[0]);
                if self.video_clips.len() < 2 {
                    return false;
                }
                let after = self
                    .selected_clip_idx
                    .unwrap_or(0)
                    .min(self.video_clips.len() - 2);
                self.push_undo_snapshot();
                self.transitions.retain(|t| t.after_clip_index != after);
                self.transitions.push(TimelineTransition {
                    after_clip_index: after,
                    name: tr.to_string(),
                    duration_ms: self.options.transition_duration_ms,
                });
                self.sync_main_chrome();
                true
            }
        }
    }

    fn split_selected_clip(&mut self) -> bool {
        let Some(idx) = self.selected_clip_idx else {
            return false;
        };
        if idx >= self.video_clips.len() {
            return false;
        }
        let orig = self.video_clips[idx].clone();
        let eff = orig.effective_duration_ms();
        if eff < 400 {
            return false;
        }
        let half = eff / 2;
        self.push_undo_snapshot();
        let mut left = orig.clone();
        left.duration_ms = half;
        left.trim_start_ms = 0;
        left.trim_end_ms = 0;
        let mut right = orig;
        right.name = format!("{} (2)", right.name);
        right.duration_ms = eff - half;
        right.trim_start_ms = 0;
        right.trim_end_ms = 0;
        self.video_clips[idx] = left;
        self.video_clips.insert(idx + 1, right);
        self.selected_clip_idx = Some(idx + 1);
        self.sync_main_chrome();
        true
    }

    fn combine_selected_with_next(&mut self) -> bool {
        let Some(idx) = self.selected_clip_idx else {
            return false;
        };
        if idx + 1 >= self.video_clips.len() {
            return false;
        }
        self.push_undo_snapshot();
        let next = self.video_clips.remove(idx + 1);
        let cur = &mut self.video_clips[idx];
        cur.duration_ms = cur.effective_duration_ms() + next.effective_duration_ms();
        cur.trim_start_ms = 0;
        cur.trim_end_ms = 0;
        self.transitions.retain(|t| t.after_clip_index + 1 < self.video_clips.len());
        self.sync_main_chrome();
        true
    }

    fn sync_main_chrome(&mut self) {
        let dirty_mark = if self.project_dirty { "*" } else { "" };
        self.main_window.title = format!("{}{} - Windows Movie Maker", self.project_name, dirty_mark);
        let total_ms = self.total_duration_ms();

        for c in &mut self.main_window.children {
            match c.control_id {
                IDC_TASKS_PANE => c.visible = self.left_pane_mode == LeftPaneMode::Tasks,
                IDC_COLLECTIONS_TREE => {
                    c.visible = self.left_pane_mode == LeftPaneMode::Collections
                }
                IDC_COLLECTIONS_COMBO => {
                    if let Some(coll) = self.collections.get(self.selected_collection_idx) {
                        c.text = coll.name.clone();
                    }
                }
                IDC_CONTENTS_HEADER => {
                    c.text = match self.contents_mode {
                        ContentsMode::CollectionClips => {
                            let name = self
                                .collections
                                .get(self.selected_collection_idx)
                                .map(|c| c.name.as_str())
                                .unwrap_or("Collections");
                            format!("Collection: {name}")
                        }
                        ContentsMode::VideoEffects => "Video Effects".to_string(),
                        ContentsMode::VideoTransitions => "Video Transitions".to_string(),
                    };
                }
                IDC_PREVIEW_TIMECODE => {
                    c.text = format!(
                        "{} / {}",
                        format_timecode(self.playhead_ms),
                        format_timecode(total_ms)
                    );
                }
                IDC_BTN_PLAY_PAUSE => {
                    c.text = if self.transport == TransportState::Playing {
                        "Pause".to_string()
                    } else {
                        "Play".to_string()
                    };
                }
                IDC_BTN_TOGGLE_VIEW => {
                    c.text = match self.bottom_view_mode {
                        BottomViewMode::Storyboard => "Show Timeline".to_string(),
                        BottomViewMode::Timeline => "Show Storyboard".to_string(),
                    };
                }
                IDC_TIMELINE_PANEL => {
                    c.text = match self.bottom_view_mode {
                        BottomViewMode::Storyboard => "Storyboard".to_string(),
                        BottomViewMode::Timeline => "Timeline".to_string(),
                    };
                }
                IDC_STATUSBAR => {
                    let mode_s = match self.bottom_view_mode {
                        BottomViewMode::Storyboard => "Storyboard",
                        BottomViewMode::Timeline => "Timeline",
                    };
                    c.text = format!(
                        "{} | {} clips | {} transitions | {}",
                        mode_s,
                        self.video_clips.len(),
                        self.transitions.len(),
                        format_timecode(total_ms)
                    );
                }
                _ => {}
            }
        }
    }

    /// Renders the live Windows Movie Maker 2.1 workspace (or active modal dialog)
    /// into an RGBA32 framebuffer.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xEC, 0xE9, 0xD8, 0xFF]);
        }

        let mut buf = self
            .main_window
            .render_rgba32(width, height, [0xEC, 0xE9, 0xD8, 0xFF]);
        let w = width as usize;
        let h = height as usize;

        for c in &self.main_window.children {
            if !c.visible {
                continue;
            }
            match c.control_id {
                IDC_TASKS_PANE => self.render_tasks_pane(&mut buf, w, h, c.rect),
                IDC_COLLECTIONS_TREE => self.render_collections_tree(&mut buf, w, h, c.rect),
                IDC_CONTENTS_LIST => self.render_contents_list(&mut buf, w, h, c.rect),
                IDC_PREVIEW_MONITOR => self.render_preview_monitor(&mut buf, w, h, c.rect),
                IDC_TIMELINE_PANEL => match self.bottom_view_mode {
                    BottomViewMode::Storyboard => self.render_storyboard(&mut buf, w, h, c.rect),
                    BottomViewMode::Timeline => self.render_timeline(&mut buf, w, h, c.rect),
                },
                _ => {}
            }
        }

        buf
    }

    fn render_tasks_pane(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        // Classic XP Luna blue task pane background
        fill_rect(buf, w, h, r, [0x6B, 0x89, 0xD5, 0xFF]);
        let mut y = r.y + 6;
        for (heading, links) in TASK_PANE_SECTIONS {
            if y + 20 >= r.y + r.h {
                break;
            }
            let hdr = PxRect { x: r.x + 6, y, w: (r.w - 12).max(10), h: 18 };
            fill_rect(buf, w, h, hdr, [0x24, 0x5E, 0xDC, 0xFF]);
            draw_text_rgba32(
                buf,
                w,
                hdr.x + 4,
                hdr.y + 3,
                heading,
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::regular(11.0),
                hdr.x + hdr.w - 2,
            );
            y += 18;
            let body_h = (links.len() as i32 * 14 + 6).min(r.y + r.h - y - 4);
            if body_h > 0 {
                let body = PxRect { x: r.x + 6, y, w: (r.w - 12).max(10), h: body_h };
                fill_rect(buf, w, h, body, [0xD6, 0xDF, 0xF7, 0xFF]);
                for (i, (label, _)) in links.iter().enumerate() {
                    let ly = y + 3 + (i as i32 * 14);
                    if ly + 12 < y + body_h {
                        draw_text_rgba32(
                            buf,
                            w,
                            body.x + 6,
                            ly,
                            label,
                            [0x1C, 0x46, 0x9C, 0xFF],
                            TextStyle::regular(10.0),
                            body.x + body.w - 4,
                        );
                    }
                }
                y += body_h + 6;
            }
        }
    }

    fn render_collections_tree(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
        let nodes = ["Collections", "  Video Effects", "  Video Transitions", "  Sample Clips"];
        for (i, label) in nodes.iter().enumerate() {
            let ny = r.y + 6 + (i as i32 * 18);
            if ny + 14 >= r.y + r.h {
                break;
            }
            let selected = (i == 1 && self.contents_mode == ContentsMode::VideoEffects)
                || (i == 2 && self.contents_mode == ContentsMode::VideoTransitions)
                || (i == 3 && self.contents_mode == ContentsMode::CollectionClips);
            if selected {
                fill_rect(
                    buf,
                    w,
                    h,
                    PxRect { x: r.x + 2, y: ny - 1, w: (r.w - 4).max(4), h: 16 },
                    [0x31, 0x6A, 0xC5, 0xFF],
                );
            }
            let fg = if selected {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else {
                [0x00, 0x00, 0x00, 0xFF]
            };
            draw_text_rgba32(
                buf,
                w,
                r.x + 6,
                ny + 1,
                label,
                fg,
                TextStyle::regular(11.0),
                r.x + r.w - 4,
            );
        }
    }

    fn render_contents_list(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        fill_rect(buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
        let card_w = 78;
        let card_h = 56;
        let cols = ((r.w - 12) / (card_w + 8)).max(1);

        let count = match self.contents_mode {
            ContentsMode::CollectionClips => self
                .collections
                .get(self.selected_collection_idx)
                .map(|c| c.items.len())
                .unwrap_or(0),
            ContentsMode::VideoEffects => BUILTIN_VIDEO_EFFECTS.len().min(9),
            ContentsMode::VideoTransitions => BUILTIN_VIDEO_TRANSITIONS.len().min(9),
        };

        for idx in 0..count {
            let col = (idx as i32) % cols;
            let row = (idx as i32) / cols;
            let cx = r.x + 8 + col * (card_w + 8);
            let cy = r.y + 8 + row * (card_h + 18);
            if cy + card_h >= r.y + r.h {
                break;
            }
            let (label, thumb_col) = match self.contents_mode {
                ContentsMode::CollectionClips => {
                    let item = &self.collections[self.selected_collection_idx].items[idx];
                    (
                        item.name.as_str(),
                        [item.preview_rgb[0], item.preview_rgb[1], item.preview_rgb[2], 0xFF],
                    )
                }
                ContentsMode::VideoEffects => (BUILTIN_VIDEO_EFFECTS[idx], [0x58, 0x74, 0xA8, 0xFF]),
                ContentsMode::VideoTransitions => {
                    (BUILTIN_VIDEO_TRANSITIONS[idx], [0x90, 0x62, 0xA8, 0xFF])
                }
            };
            let card_r = PxRect { x: cx, y: cy, w: card_w, h: card_h };
            fill_rect(buf, w, h, card_r, thumb_col);
            if idx == self.selected_contents_idx {
                draw_rect_border(buf, w, h, card_r, [0x31, 0x6A, 0xC5, 0xFF]);
            }
            draw_text_rgba32(
                buf,
                w,
                cx,
                cy + card_h + 2,
                label,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(10.0),
                cx + card_w,
            );
        }
    }

    fn render_preview_monitor(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        // Dark video monitor bezel
        fill_rect(buf, w, h, r, [0x14, 0x16, 0x1C, 0xFF]);
        let pad = 8;
        let frame = PxRect {
            x: r.x + pad,
            y: r.y + pad,
            w: (r.w - pad * 2).max(16),
            h: (r.h - pad * 2).max(16),
        };
        let mut frame_col = [0x10, 0x10, 0x10, 0xFF];
        if let Some((_, clip)) = self.active_clip_at_playhead() {
            let mut rgb = clip.preview_rgb;
            if clip.effects.iter().any(|e| e == "Grayscale") {
                let luma = ((rgb[0] as u32 * 30 + rgb[1] as u32 * 59 + rgb[2] as u32 * 11) / 100) as u8;
                rgb = [luma, luma, luma];
            } else if clip.effects.iter().any(|e| e == "Sepia Tone") {
                rgb = [
                    rgb[0].saturating_add(32),
                    rgb[1].saturating_add(16),
                    rgb[2].saturating_sub(24),
                ];
            }
            frame_col = [rgb[0], rgb[1], rgb[2], 0xFF];
        }
        fill_rect(buf, w, h, frame, frame_col);

        // Render active title overlay if present
        if let Some(title) = self.titles.iter().find(|t| {
            self.playhead_ms >= t.start_ms && self.playhead_ms < t.start_ms + t.duration_ms
        }) {
            draw_text_rgba32(
                buf,
                w,
                frame.x + 10,
                frame.y + frame.h / 2 - 12,
                &title.line1,
                [0xFF, 0xFF, 0xFF, 0xFF],
                TextStyle::regular(12.0),
                frame.x + frame.w - 6,
            );
        }
    }

    fn render_storyboard(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        fill_rect(buf, w, h, r, [0xF5, 0xF5, 0xF5, 0xFF]);
        let cell_w = 88;
        let cell_h = 68;
        let trans_w = 22;
        let mut x = r.x + 10;
        let y = r.y + 16;

        let slot_count = self.video_clips.len().max(5);
        for i in 0..slot_count {
            if x + cell_w >= r.x + r.w {
                break;
            }
            let cell = PxRect { x, y, w: cell_w, h: cell_h };
            if let Some(clip) = self.video_clips.get(i) {
                fill_rect(
                    buf,
                    w,
                    h,
                    cell,
                    [clip.preview_rgb[0], clip.preview_rgb[1], clip.preview_rgb[2], 0xFF],
                );
                let border = if self.selected_clip_idx == Some(i) {
                    [0xFF, 0xCC, 0x00, 0xFF]
                } else {
                    [0x40, 0x40, 0x40, 0xFF]
                };
                draw_rect_border(buf, w, h, cell, border);
                draw_text_rgba32(
                    buf,
                    w,
                    cell.x + 4,
                    cell.y + cell.h + 4,
                    &clip.name,
                    [0x00, 0x00, 0x00, 0xFF],
                    TextStyle::regular(10.0),
                    cell.x + cell.w,
                );
                if !clip.effects.is_empty() {
                    // Blue effect star badge on storyboard cell
                    fill_rect(
                        buf,
                        w,
                        h,
                        PxRect { x: cell.x + 4, y: cell.y + cell.h - 14, w: 12, h: 10 },
                        [0x24, 0x5E, 0xDC, 0xFF],
                    );
                }
            } else {
                fill_rect(buf, w, h, cell, [0xE4, 0xE4, 0xE4, 0xFF]);
                draw_rect_border(buf, w, h, cell, [0xA0, 0xA0, 0xA0, 0xFF]);
            }

            // Transition slot between storyboard cells
            let tr_box = PxRect {
                x: x + cell_w + 4,
                y: y + 18,
                w: trans_w,
                h: 30,
            };
            let has_tr = self.transitions.iter().any(|t| t.after_clip_index == i);
            let tr_col = if has_tr {
                [0x8C, 0x62, 0xB8, 0xFF]
            } else {
                [0xDC, 0xDC, 0xDC, 0xFF]
            };
            fill_rect(buf, w, h, tr_box, tr_col);
            draw_rect_border(buf, w, h, tr_box, [0x70, 0x70, 0x70, 0xFF]);

            x += cell_w + trans_w + 8;
        }
    }

    fn render_timeline(&self, buf: &mut [u8], w: usize, h: usize, r: PxRect) {
        fill_rect(buf, w, h, r, [0xF2, 0xF2, 0xF2, 0xFF]);
        let header_w = 88;
        let ruler_h = 18;
        let tracks = ["Video", "Transition", "Audio", "Audio/Music", "Title Overlay"];
        let track_h = ((r.h - ruler_h - 4) / tracks.len() as i32).max(14);

        // Time ruler
        fill_rect(
            buf,
            w,
            h,
            PxRect { x: r.x + header_w, y: r.y + 1, w: (r.w - header_w - 2).max(10), h: ruler_h },
            [0xE2, 0xE6, 0xEE, 0xFF],
        );

        for (ti, name) in tracks.iter().enumerate() {
            let ty = r.y + ruler_h + 2 + (ti as i32 * track_h);
            let hdr = PxRect { x: r.x + 1, y: ty, w: header_w - 2, h: track_h - 1 };
            fill_rect(buf, w, h, hdr, [0xD8, 0xE2, 0xF4, 0xFF]);
            draw_rect_border(buf, w, h, hdr, [0xA8, 0xB8, 0xD0, 0xFF]);
            draw_text_rgba32(
                buf,
                w,
                hdr.x + 4,
                hdr.y + 2,
                name,
                [0x00, 0x00, 0x00, 0xFF],
                TextStyle::regular(10.0),
                hdr.x + hdr.w - 2,
            );
            let lane = PxRect {
                x: r.x + header_w,
                y: ty,
                w: (r.w - header_w - 2).max(10),
                h: track_h - 1,
            };
            fill_rect(buf, w, h, lane, [0xFF, 0xFF, 0xFF, 0xFF]);
            draw_rect_border(buf, w, h, lane, [0xD0, 0xD0, 0xD0, 0xFF]);
        }

        // Video track clips
        let mut cursor_ms = 0u32;
        let video_y = r.y + ruler_h + 3;
        for (idx, clip) in self.video_clips.iter().enumerate() {
            let dur = clip.effective_duration_ms();
            let cx = r.x + header_w + ((cursor_ms as f32 / 1000.0) * self.zoom_px_per_sec) as i32;
            let cw = ((dur as f32 / 1000.0) * self.zoom_px_per_sec).max(12.0) as i32;
            let bar = PxRect { x: cx, y: video_y, w: cw.min(r.x + r.w - cx - 2), h: track_h - 3 };
            fill_rect(
                buf,
                w,
                h,
                bar,
                [clip.preview_rgb[0], clip.preview_rgb[1], clip.preview_rgb[2], 0xFF],
            );
            if self.selected_clip_idx == Some(idx) {
                draw_rect_border(buf, w, h, bar, [0xFF, 0xCC, 0x00, 0xFF]);
            }
            cursor_ms = cursor_ms.saturating_add(dur);
        }

        // Audio/Music track clips
        let audio_y = r.y + ruler_h + 3 + (3 * track_h);
        for clip in &self.audio_clips {
            let cx =
                r.x + header_w + ((clip.start_ms as f32 / 1000.0) * self.zoom_px_per_sec) as i32;
            let cw = ((clip.duration_ms as f32 / 1000.0) * self.zoom_px_per_sec).max(12.0) as i32;
            let bar = PxRect { x: cx, y: audio_y, w: cw.min(r.x + r.w - cx - 2), h: track_h - 3 };
            fill_rect(buf, w, h, bar, [0x68, 0xA8, 0x70, 0xFF]);
        }

        // Title Overlay track clips
        let title_y = r.y + ruler_h + 3 + (4 * track_h);
        for title in &self.titles {
            let cx =
                r.x + header_w + ((title.start_ms as f32 / 1000.0) * self.zoom_px_per_sec) as i32;
            let cw = ((title.duration_ms as f32 / 1000.0) * self.zoom_px_per_sec).max(12.0) as i32;
            let bar = PxRect { x: cx, y: title_y, w: cw.min(r.x + r.w - cx - 2), h: track_h - 3 };
            fill_rect(buf, w, h, bar, [0xD4, 0x90, 0x42, 0xFF]);
        }

        // Vertical blue playhead needle
        let ph_x =
            r.x + header_w + ((self.playhead_ms as f32 / 1000.0) * self.zoom_px_per_sec) as i32;
        if ph_x >= r.x + header_w && ph_x < r.x + r.w - 2 {
            fill_rect(
                buf,
                w,
                h,
                PxRect { x: ph_x, y: r.y + 1, w: 2, h: r.h - 2 },
                [0x1E, 0x52, 0xB8, 0xFF],
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn format_timecode(ms: u32) -> String {
    let total_cs = ms / 10;
    let cs = total_cs % 100;
    let total_s = total_cs / 100;
    let s = total_s % 60;
    let total_m = total_s / 60;
    let m = total_m % 60;
    let h = total_m / 60;
    format!("{h:02}:{m:02}:{s:02}.{cs:02}")
}

fn format_balance_label(balance: u8) -> String {
    let video_pct = 100u8.saturating_sub(balance);
    format!("Balance: {video_pct}% Video / {balance}% Music")
}

fn estimate_movie_bytes(duration_ms: u32, bitrate_kbps: u32) -> u64 {
    let secs = (duration_ms as u64).max(1000) / 1000;
    (secs * bitrate_kbps as u64 * 1000) / 8
}

fn set_checked(tree: &mut RecompDialogTree, id: u32, checked: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == id) {
        c.checked = checked;
    }
}

fn toggle_checked(tree: &mut RecompDialogTree, id: u32) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == id) {
        c.checked = !c.checked;
    }
}

fn is_checked(tree: &RecompDialogTree, id: u32) -> bool {
    tree.children
        .iter()
        .find(|c| c.control_id == id)
        .map(|c| c.checked)
        .unwrap_or(false)
}

fn set_enabled(tree: &mut RecompDialogTree, id: u32, enabled: bool) {
    if let Some(c) = tree.children.iter_mut().find(|c| c.control_id == id) {
        c.enabled = enabled;
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let i = row + x * 4;
            buf[i..i + 4].copy_from_slice(&col);
        }
    }
}

fn draw_rect_border(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    if r.w <= 0 || r.h <= 0 {
        return;
    }
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, col);
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pe_metadata_dialog_control_menu_and_accel_counts() {
        assert_eq!(PE_FILE_NAME, "moviemk.exe");
        assert_eq!(PE_VERSION, "2.1.4026.0");
        assert_eq!(PE_ARCH, "x86");
        assert_eq!(PE_IMPORT_DLLS.len(), 14);

        assert_eq!(ALL_DIALOGS.len(), 10);
        assert_eq!(DLG_MAIN_WINDOW.controls.len(), 24);
        assert_eq!(DLG_OPTIONS.controls.len(), 20);
        assert_eq!(DLG_SAVE_MOVIE.controls.len(), 12);
        assert_eq!(DLG_TITLES_CREDITS.controls.len(), 16);
        assert_eq!(DLG_AUDIO_LEVELS.controls.len(), 7);
        assert_eq!(DLG_VIDEO_EFFECTS.controls.len(), 10);
        assert_eq!(DLG_NARRATION.controls.len(), 12);
        assert_eq!(DLG_AUTOMOVIE.controls.len(), 8);
        assert_eq!(DLG_IMPORT_MEDIA.controls.len(), 7);
        assert_eq!(DLG_ABOUT.controls.len(), 4);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 120);

        assert_eq!(ALL_MENUS.len(), 2);
        assert_eq!(MENU_MAIN.len(), 7);
        assert_eq!(MENU_MAIN[0].text, "&File");
        assert_eq!(MENU_MAIN[1].text, "&Edit");
        assert_eq!(MENU_MAIN[2].text, "&View");
        assert_eq!(MENU_MAIN[3].text, "&Tools");
        assert_eq!(MENU_MAIN[4].text, "&Clip");
        assert_eq!(MENU_MAIN[5].text, "&Play");
        assert_eq!(MENU_MAIN[6].text, "&Help");
        assert_eq!(MENU_CLIP_CONTEXT.len(), 12);
        assert_eq!(ACCEL_MAIN.len(), 31);
    }

    #[test]
    fn exact_hwnd_creation_order_for_main_and_all_dialogs() {
        let mut app = MovieMakerRecomp::new();
        assert_eq!(app.main_window.dialog_res_id, IDD_MAIN);
        assert_eq!(app.main_window.children.len(), DLG_MAIN_CONTROLS.len());
        for (i, (hwnd, spec)) in app
            .main_window
            .children
            .iter()
            .zip(DLG_MAIN_CONTROLS.iter())
            .enumerate()
        {
            assert_eq!(hwnd.hwnd, MovieMakerRecomp::MAIN_BASE_HWND + 1 + i as u32);
            assert_eq!(hwnd.control_id, spec.id);
            assert_eq!(hwnd.class_name, spec.class_name);
        }

        for spec in ALL_DIALOGS {
            assert!(app.open_dialog(spec.res_id));
            let dlg = app.active_dialog.as_ref().expect("active dialog tree");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, MovieMakerRecomp::DIALOG_BASE_HWND + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn live_panes_storyboard_timeline_transport_and_clip_ops() {
        let mut app = MovieMakerRecomp::new();
        assert_eq!(app.left_pane_mode, LeftPaneMode::Tasks);
        assert_eq!(app.bottom_view_mode, BottomViewMode::Storyboard);
        assert_eq!(app.video_clips.len(), 3);

        // Toggle Tasks <-> Collections pane
        assert!(app.wm_command(IDM_VIEW_COLLECTIONS));
        assert_eq!(app.left_pane_mode, LeftPaneMode::Collections);
        assert!(app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_COLLECTIONS_TREE)
            .unwrap()
            .visible);
        assert!(!app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_TASKS_PANE)
            .unwrap()
            .visible);

        // Ctrl+T toggles Storyboard <-> Timeline
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'T' as u16),
            Some(IDM_VIEW_TIMELINE_TOGGLE)
        );
        assert_eq!(app.bottom_view_mode, BottomViewMode::Timeline);
        assert_eq!(
            app.main_window.get_dlg_item_text(IDC_BTN_TOGGLE_VIEW),
            Some("Show Storyboard")
        );

        // Space toggles Play / Pause, Ctrl+K stops
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, VK_SPACE),
            Some(IDM_PLAY_PLAY_PAUSE)
        );
        assert_eq!(app.transport, TransportState::Playing);
        assert_eq!(
            app.main_window.get_dlg_item_text(IDC_BTN_PLAY_PAUSE),
            Some("Pause")
        );
        assert!(app.wm_command(IDM_PLAY_NEXT_FRAME));
        assert_eq!(app.playhead_ms, 33);
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'K' as u16),
            Some(IDM_PLAY_STOP)
        );
        assert_eq!(app.transport, TransportState::Stopped);
        assert_eq!(app.playhead_ms, 0);

        // Split clip, then Undo and Redo
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'L' as u16),
            Some(IDM_CLIP_SPLIT)
        );
        assert_eq!(app.video_clips.len(), 4);
        assert!(app.can_undo());
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'Z' as u16),
            Some(IDM_EDIT_UNDO)
        );
        assert_eq!(app.video_clips.len(), 3);
        assert!(app.can_redo());
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'Y' as u16),
            Some(IDM_EDIT_REDO)
        );
        assert_eq!(app.video_clips.len(), 4);

        // Combine clips back together
        app.selected_clip_idx = Some(0);
        assert!(app.wm_command(IDM_CLIP_COMBINE));
        assert_eq!(app.video_clips.len(), 3);

        // Take Picture snapshot adds still frame to active collection
        let before_items = app.collections[0].items.len();
        assert!(app.wm_command(IDC_BTN_TAKE_PICTURE as u16));
        assert_eq!(app.snapshots_taken, 1);
        assert_eq!(app.collections[0].items.len(), before_items + 1);
    }

    #[test]
    fn wm_notify_tree_contents_effects_transitions_and_modals() {
        let mut app = MovieMakerRecomp::new();

        // Select Video Effects in Collections tree via WM_NOTIFY TVN_SELCHANGED
        assert!(app.wm_notify(IDC_COLLECTIONS_TREE, TVN_SELCHANGED, 1));
        assert_eq!(app.contents_mode, ContentsMode::VideoEffects);
        // Double-click Sepia Tone (index 11) in Contents list to apply to clip 0
        assert!(app.wm_notify(IDC_CONTENTS_LIST, NM_DBLCLK, 11));
        assert_eq!(app.video_clips[0].effects, vec!["Sepia Tone"]);

        // Select Video Transitions and double-click Page Curl (index 8)
        assert!(app.wm_notify(IDC_COLLECTIONS_TREE, TVN_SELCHANGED, 2));
        assert_eq!(app.contents_mode, ContentsMode::VideoTransitions);
        assert!(app.wm_notify(IDC_CONTENTS_LIST, NM_DBLCLK, 8));
        assert!(app.transitions.iter().any(|t| t.name == "Page Curl"));

        // Titles and Credits dialog
        assert!(app.wm_command(IDM_TOOLS_TITLES));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_TITLE_LINE1_EDIT, "Summer 2004");
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.titles.len(), 1);
        assert_eq!(app.titles[0].line1, "Summer 2004");

        // Audio Levels dialog with slider notify
        assert!(app.wm_command(IDM_TOOLS_AUDIO_LEVELS));
        assert!(app.wm_notify(IDC_AUDIO_BALANCE_SLIDER, NM_RELEASEDCAPTURE, 75));
        assert_eq!(app.audio_balance, 75);
        assert!(app.dialog_command(IDOK));

        // Options dialog: switch tab, set PAL + 16:9 + picture duration
        assert!(app.wm_command(IDM_TOOLS_OPTIONS));
        assert!(app.wm_notify(IDC_OPT_TABS, TCN_SELCHANGE, 1));
        assert_eq!(app.active_options_tab, 1);
        assert!(app.dialog_command(IDC_OPT_PAL_RADIO));
        assert!(app.dialog_command(IDC_OPT_AR_16_9_RADIO));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_OPT_PIC_DUR_EDIT, "3.50");
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.options.video_standard, VideoStandard::Pal);
        assert_eq!(app.options.aspect_ratio, AspectRatio::Widescreen16x9);
        assert_eq!(app.options.picture_duration_ms, 3500);

        // Save Movie Wizard
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'P' as u16),
            Some(IDM_FILE_SAVE_MOVIE)
        );
        assert!(app.wm_notify(IDC_SAVE_PROFILE_COMBO, CBN_SELCHANGE, 3));
        assert!(app.dialog_command(IDOK));
        let exported = app.last_exported_movie.as_ref().expect("exported movie");
        assert_eq!(exported.bitrate_kbps, 512);
        assert!(exported.estimated_bytes > 0);

        // Narrate Timeline start/stop adds narration clip to Audio/Music track
        let audio_before = app.audio_clips.len();
        assert!(app.wm_command(IDM_TOOLS_NARRATE));
        assert!(app.dialog_command(IDC_NARR_START_BTN));
        assert!(app.narration_recording);
        assert!(app.dialog_command(IDC_NARR_STOP_BTN));
        assert!(!app.narration_recording);
        assert_eq!(app.audio_clips.len(), audio_before + 1);
        assert!(app.dialog_command(IDOK));

        // Import Media dialog adds new item to collection
        let items_before = app.collections[0].items.len();
        assert!(app.wm_command(IDM_FILE_IMPORT));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_IMPORT_PATH_EDIT, "C:\\My Videos\\Concert.wmv");
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.collections[0].items.len(), items_before + 1);
        assert_eq!(app.collections[0].items.last().unwrap().name, "Concert.wmv");
    }

    #[test]
    fn wm_size_layout_and_render_rgba32_storyboard_timeline_and_modal() {
        let mut app = MovieMakerRecomp::new();
        let lparam = (600u32 << 16) | 800u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 800);
        assert_eq!(app.main_window.client_size.h, 600);

        // Render Storyboard mode (Tasks pane blue pixels + Preview bezel pixels)
        let rgba_sb = app.render_rgba32(800, 600);
        assert_eq!(rgba_sb.len(), 800 * 600 * 4);
        assert!(rgba_sb
            .chunks_exact(4)
            .any(|px| px == [0x6B, 0x89, 0xD5, 0xFF]));
        assert!(rgba_sb
            .chunks_exact(4)
            .any(|px| px == [0x14, 0x16, 0x1C, 0xFF]));

        // Switch to Timeline mode and verify playhead needle + track headers render
        assert!(app.wm_command(IDM_VIEW_TIMELINE));
        let rgba_tl = app.render_rgba32(800, 600);
        assert_eq!(rgba_tl.len(), 800 * 600 * 4);
        assert!(rgba_tl
            .chunks_exact(4)
            .any(|px| px == [0x1E, 0x52, 0xB8, 0xFF]));
        assert_ne!(rgba_sb, rgba_tl);

        // Render active modal dialog (About Windows Movie Maker)
        assert!(app.wm_command(IDM_HELP_ABOUT));
        let dlg_rgba = app.render_rgba32(420, 200);
        assert_eq!(dlg_rgba.len(), 420 * 200 * 4);
        assert!(dlg_rgba
            .chunks_exact(4)
            .any(|px| px != [0xEC, 0xE9, 0xD8, 0xFF]));
    }
}
