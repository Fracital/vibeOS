//! Reassembled MilkyTracker (`MilkyTracker.exe`, version 1.04.00, x86).
//!
//! Embeds the authentic Win32 `Win32_resources.rc` dialog (`IDD_PROPERTIES`, 102)
//! and system menu hooks (`IDM_FULLSCREEN`, `IDM_PREFERENCES`) from `Win32_main.cpp`,
//! together with MilkyTracker's `ControlIDs.h` / `TrackerInit.cpp` pattern editor,
//! order list, speed/BPM/octave bar, transport controls, instrument/sample lists,
//! and section dialogs (Instrument Editor, Sample Editor, Transpose, HD Recorder,
//! Zap, Configuration, About).

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, TextStyle};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (MilkyTracker.exe 1.04.00, x86)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "MilkyTracker.exe";
pub const PE_VERSION: &str = "1.04.00";
pub const PE_ARCH: &str = "x86";
pub const MAIN_WINDOW_CLASS: &str = "MILKYTRACKERMAINCLASS";

pub const PE_IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "COMCTL32.dll",
    "COMDLG32.dll",
    "WINMM.dll",
    "SHELL32.dll",
    "ADVAPI32.dll",
    "ole32.dll",
];

// ---------------------------------------------------------------------------
// Win32 message, style, notification, and accelerator constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_SYSCOMMAND: u32 = 0x0112;

pub const BN_CLICKED: u32 = 0;
pub const LBN_SELCHANGE: u32 = 1;
pub const CBN_SELCHANGE: u32 = 1;
pub const NM_CLICK: u32 = 0xFFFF_FFFE;
pub const NM_DBLCLK: u32 = 0xFFFF_FFFD;
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9;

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
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_POPUP: u32 = 0x8000_0000;

const DS_SYSMODAL: u32 = 0x0002;
const DS_MODALFRAME: u32 = 0x0080;
const DS_SETFOREGROUND: u32 = 0x0200;
const DS_SETFONT: u32 = 0x0040;

const BS_PUSHBUTTON: u32 = 0x0000;
const BS_DEFPUSHBUTTON: u32 = 0x0001;
const BS_AUTOCHECKBOX: u32 = 0x0003;
const BS_GROUPBOX: u32 = 0x0007;
const BS_AUTORADIOBUTTON: u32 = 0x0009;

const ES_AUTOHSCROLL: u32 = 0x0080;
const ES_NUMBER: u32 = 0x2000;
const SS_LEFT: u32 = 0x0000;
const LBS_NOTIFY: u32 = 0x0001;
const CBS_DROPDOWNLIST: u32 = 0x0003;
const TBS_BOTH: u32 = 0x0008;
const TBS_NOTICKS: u32 = 0x0010;

// ---------------------------------------------------------------------------
// Authentic MilkyTracker Win32 & ControlIDs.h identifiers
// ---------------------------------------------------------------------------

// Standard dialog button IDs
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const IDC_STATIC: u32 = 0xFFFF;

// Win32_main.cpp system menu command IDs
pub const IDM_FULLSCREEN: u32 = 0x0010;
pub const IDM_PREFERENCES: u32 = 0x0011;

// Dialog resource IDs (Win32_resource.h + MilkyTracker section container IDs)
pub const IDD_MAIN: u32 = 100;
pub const IDD_PROPERTIES: u32 = 102;
pub const IDD_ABOUT: u32 = 3005;
pub const IDD_CONFIG: u32 = 3025;
pub const IDD_TRANSPOSE: u32 = 3040;
pub const IDD_HD_RECORDER: u32 = 3048;
pub const IDD_INSTRUMENT_EDITOR: u32 = 3050;
pub const IDD_SAMPLE_EDITOR: u32 = 3051;
pub const IDD_ZAP: u32 = 20000;

// Win32_resource.h Preferences dialog control IDs (IDD_PROPERTIES = 102)
pub const IDC_COMBO_MIDIDEVICES: u32 = 1000;
pub const IDC_CHECK_SAVESETTINGS: u32 = 1001;
pub const IDC_CHECK_ENABLE_MIDI: u32 = 1002;
pub const IDC_BUTTON_OK: u32 = 1003;
pub const IDC_CHECK_RECORD_VELOCITY: u32 = 1004;
pub const IDC_BUTTON_CANCEL: u32 = 1005;
pub const IDC_SLIDER_MIDITHREADPRIORITY: u32 = 1006;
pub const IDC_SLIDER_AMPLIFYVELOCITY: u32 = 1007;

// ControlIDs.h: Application & scope controls
pub const BUTTON_APP_EXIT: u32 = 110;
pub const CONTAINER_SCOPECONTROL: u32 = 65536;
pub const BUTTON_SCOPECONTROL_MUTE: u32 = 65537;
pub const BUTTON_SCOPECONTROL_SOLO: u32 = 65538;
pub const BUTTON_SCOPECONTROL_REC: u32 = 65539;

// ControlIDs.h: Orderlist controls
pub const BUTTON_ORDERLIST_INSERT: u32 = 180;
pub const BUTTON_ORDERLIST_NEXT: u32 = 181;
pub const BUTTON_ORDERLIST_PREVIOUS: u32 = 182;
pub const BUTTON_ORDERLIST_DELETE: u32 = 184;
pub const BUTTON_ORDERLIST_SONGLENGTH_PLUS: u32 = 185;
pub const BUTTON_ORDERLIST_SONGLENGTH_MINUS: u32 = 186;
pub const BUTTON_ORDERLIST_REPEAT_PLUS: u32 = 187;
pub const BUTTON_ORDERLIST_REPEAT_MINUS: u32 = 188;
pub const BUTTON_ORDERLIST_EXTENT: u32 = 189;
pub const BUTTON_ORDERLIST_SEQENTRY: u32 = 190;
pub const BUTTON_ORDERLIST_CLNENTRY: u32 = 191;
pub const STATICTEXT_ORDERLIST_SONGLENGTH: u32 = 10200;
pub const STATICTEXT_ORDERLIST_REPEAT: u32 = 10201;

// ControlIDs.h: Speed / BPM / Add / Octave controls
pub const BUTTON_BPM_PLUS: u32 = 210;
pub const BUTTON_BPM_MINUS: u32 = 211;
pub const BUTTON_SPEED_PLUS: u32 = 212;
pub const BUTTON_SPEED_MINUS: u32 = 213;
pub const BUTTON_ADD_PLUS: u32 = 214;
pub const BUTTON_ADD_MINUS: u32 = 215;
pub const BUTTON_OCTAVE_PLUS: u32 = 216;
pub const BUTTON_OCTAVE_MINUS: u32 = 217;
pub const STATICTEXT_SPEED_BPM: u32 = 10305;
pub const STATICTEXT_SPEED_SPEED: u32 = 10306;
pub const STATICTEXT_SPEED_PATTERNADD: u32 = 10307;
pub const STATICTEXT_SPEED_OCTAVE: u32 = 10308;
pub const STATICTEXT_SPEED_MAINVOL: u32 = 10309;

// ControlIDs.h: Pattern controls
pub const BUTTON_PATTERN_PLUS: u32 = 20220;
pub const BUTTON_PATTERN_MINUS: u32 = 20221;
pub const BUTTON_PATTERN_SIZE_PLUS: u32 = 20222;
pub const BUTTON_PATTERN_SIZE_MINUS: u32 = 20223;
pub const BUTTON_PATTERN_EXPAND: u32 = 20224;
pub const BUTTON_PATTERN_SHRINK: u32 = 20225;
pub const BUTTON_MENU_ITEM_ADDCHANNELS: u32 = 560;
pub const BUTTON_MENU_ITEM_SUBCHANNELS: u32 = 561;
pub const STATICTEXT_PATTERN_INDEX: u32 = 10400;
pub const STATICTEXT_PATTERN_LENGTH: u32 = 10401;

// ControlIDs.h: Instrument & sample list controls
pub const BUTTON_INSTRUMENTS_PLUS: u32 = 230;
pub const BUTTON_INSTRUMENTS_MINUS: u32 = 231;
pub const BUTTON_SAMPLES_PLUS: u32 = 232;
pub const BUTTON_SAMPLES_MINUS: u32 = 233;
pub const STATICTEXT_SAMPLEHEADER: u32 = 492;
pub const BUTTON_SAMPLES_INVOKEHDRECORDER: u32 = 493;

// ControlIDs.h: Main menu & transport controls (BUTTON_MENU_ITEM_0 = 530)
pub const MAINMENU_ZAP: u32 = 530;
pub const MAINMENU_LOAD: u32 = 531;
pub const MAINMENU_SAVE: u32 = 532;
pub const MAINMENU_DISKMENU: u32 = 533;
pub const MAINMENU_SMPEDIT: u32 = 534;
pub const MAINMENU_INSEDIT: u32 = 535;
pub const MAINMENU_ADVEDIT: u32 = 536;
pub const MAINMENU_TRANSPOSE: u32 = 537;
pub const MAINMENU_ABOUT: u32 = 538;
pub const MAINMENU_OPTIMIZE: u32 = 539;
pub const MAINMENU_QUICKOPTIONS: u32 = 540;
pub const MAINMENU_CONFIG: u32 = 541;
pub const MAINMENU_PLAY_SONG: u32 = 542;
pub const MAINMENU_PLAY_PATTERN: u32 = 543;
pub const MAINMENU_STOP: u32 = 544;
pub const MAINMENU_PLAY_POSITION: u32 = 550;
pub const MAINMENU_SAVEAS: u32 = 551;
pub const MAINMENU_EDIT: u32 = 552;
pub const MAINMENU_HELP: u32 = 553;

// ControlIDs.h: About / options bar controls
pub const BUTTON_ABOUT_FOLLOWSONG: u32 = 603;
pub const BUTTON_ABOUT_PROSPECTIVE: u32 = 604;
pub const BUTTON_ABOUT_WRAPCURSOR: u32 = 605;
pub const STATICTEXT_ABOUT_HEADING: u32 = 610;
pub const STATICTEXT_ABOUT_TIME: u32 = 611;

// ControlIDs.h: Primary listboxes and custom tracker views
pub const LISTBOX_SONGTITLE: u32 = 2000;
pub const LISTBOX_ORDERLIST: u32 = 2001;
pub const LISTBOX_INSTRUMENTS: u32 = 2002;
pub const LISTBOX_SAMPLES: u32 = 2003;
pub const PATTERN_EDITOR: u32 = 10000;
pub const PIANO_CONTROL: u32 = 10001;
pub const SAMPLE_EDITOR: u32 = 10002;
pub const PEAKLEVEL_CONTROL: u32 = 10003;
pub const SCOPES_CONTROL: u32 = 10004;
pub const TABHEADER_CONTROL: u32 = 10005;

// ControlIDs.h: Instrument editor controls
pub const BUTTON_ENVELOPE_ADD: u32 = 240;
pub const BUTTON_ENVELOPE_DELETE: u32 = 241;
pub const BUTTON_ENVELOPE_VOLUME: u32 = 248;
pub const BUTTON_ENVELOPE_PANNING: u32 = 249;
pub const CHECKBOX_ENVELOPE_ON: u32 = 250;
pub const CHECKBOX_ENVELOPE_SUSTAIN: u32 = 251;
pub const CHECKBOX_ENVELOPE_LOOP: u32 = 252;
pub const SLIDER_SAMPLE_VOLUME: u32 = 253;
pub const SLIDER_SAMPLE_PANNING: u32 = 254;
pub const SLIDER_SAMPLE_FINETUNE: u32 = 255;
pub const SLIDER_SAMPLE_VOLFADE: u32 = 260;
pub const BUTTON_INSTRUMENTEDITOR_EXIT: u32 = 265;
pub const BUTTON_INSTRUMENTEDITOR_LOAD: u32 = 266;
pub const BUTTON_INSTRUMENTEDITOR_SAVE: u32 = 267;
pub const BUTTON_INSTRUMENTEDITOR_CLEAR: u32 = 270;

// ControlIDs.h: Sample editor controls
pub const BUTTON_SAMPLE_PLAY_STOP: u32 = 280;
pub const BUTTON_SAMPLE_PLAY_WAVE: u32 = 283;
pub const BUTTON_SAMPLE_PLAY_RANGE: u32 = 284;
pub const BUTTON_SAMPLE_EDIT_CUT: u32 = 292;
pub const BUTTON_SAMPLE_EDIT_COPY: u32 = 293;
pub const BUTTON_SAMPLE_EDIT_PASTE: u32 = 294;
pub const BUTTON_SAMPLE_EDIT_CROP: u32 = 295;
pub const BUTTON_SAMPLE_EDIT_VOL: u32 = 296;
pub const BUTTON_SAMPLEEDITOR_EXIT: u32 = 300;
pub const BUTTON_SAMPLE_LOAD: u32 = 301;
pub const BUTTON_SAMPLE_SAVE: u32 = 302;
pub const BUTTON_SAMPLE_EDIT_CLEAR: u32 = 303;
pub const BUTTON_SAMPLE_UNDO: u32 = 310;
pub const BUTTON_SAMPLE_REDO: u32 = 311;
pub const BUTTON_SAMPLE_ZOOM_PLUS: u32 = 312;
pub const BUTTON_SAMPLE_ZOOM_MINUS: u32 = 313;

// Section dialog control IDs: Transpose, HD Recorder, Zap, Config
pub const IDC_TRANSPOSE_NOTE_UP: u32 = 4001;
pub const IDC_TRANSPOSE_NOTE_DN: u32 = 4002;
pub const IDC_TRANSPOSE_OCT_UP: u32 = 4003;
pub const IDC_TRANSPOSE_OCT_DN: u32 = 4004;
pub const IDC_TRANSPOSE_SCOPE_TRACK: u32 = 4010;
pub const IDC_TRANSPOSE_SCOPE_PATTERN: u32 = 4011;
pub const IDC_TRANSPOSE_SCOPE_SONG: u32 = 4012;
pub const IDC_TRANSPOSE_ALL_INS: u32 = 4013;

pub const IDC_HDREC_RATE_COMBO: u32 = 4101;
pub const IDC_HDREC_FROM_ORDER: u32 = 4102;
pub const IDC_HDREC_TO_ORDER: u32 = 4103;
pub const IDC_HDREC_OUTPUT_EDIT: u32 = 4104;
pub const IDC_HDREC_ALLOW_MUTING: u32 = 4105;
pub const IDC_HDREC_START: u32 = 4106;

pub const IDC_ZAP_ALL: u32 = 4201;
pub const IDC_ZAP_SONG: u32 = 4202;
pub const IDC_ZAP_PATTERNS: u32 = 4203;
pub const IDC_ZAP_INSTRUMENTS: u32 = 4204;

pub const IDC_CFG_AUDIO_DRIVER: u32 = 4301;
pub const IDC_CFG_MIX_FREQ: u32 = 4302;
pub const IDC_CFG_BUFFER_SIZE: u32 = 4303;
pub const IDC_CFG_INTERPOLATION: u32 = 4304;
pub const IDC_CFG_FT2_EDIT_MODE: u32 = 4305;
pub const IDC_CFG_FOLLOW_SONG: u32 = 4306;
pub const IDC_CFG_WRAP_CURSOR: u32 = 4307;

// ---------------------------------------------------------------------------
// Authentic Dialog Specs (Win32_resources.rc + MilkyTracker TrackerInit/Sections)
// ---------------------------------------------------------------------------

/// Main MilkyTracker tracker window layout (480x320 DLU).
pub const DIALOG_MAIN_CONTROLS: &[RecompControlSpec] = &[
    // Song title & tab bar
    RecompControlSpec {
        id: TABHEADER_CONTROL,
        class_name: "SysTabControl32",
        text: "Untitled.xm",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 2,
        y: 2,
        cx: 476,
        cy: 12,
    },
    RecompControlSpec {
        id: LISTBOX_SONGTITLE,
        class_name: "EDIT",
        text: "Untitled",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 2,
        y: 16,
        cx: 150,
        cy: 12,
    },
    // Orderlist section
    RecompControlSpec {
        id: LISTBOX_ORDERLIST,
        class_name: "LISTBOX",
        text: "00:00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP | LBS_NOTIFY,
        ex_style: 0,
        x: 2,
        y: 30,
        cx: 46,
        cy: 64,
    },
    RecompControlSpec {
        id: BUTTON_ORDERLIST_INSERT,
        class_name: "BUTTON",
        text: "Ins",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 50,
        y: 30,
        cx: 24,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_ORDERLIST_DELETE,
        class_name: "BUTTON",
        text: "Del",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 75,
        y: 30,
        cx: 24,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_ORDERLIST_NEXT,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 50,
        y: 42,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_ORDERLIST_PREVIOUS,
        class_name: "BUTTON",
        text: "-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 62,
        y: 42,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_ORDERLIST_CLNENTRY,
        class_name: "BUTTON",
        text: "Cln",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 75,
        y: 42,
        cx: 24,
        cy: 11,
    },
    RecompControlSpec {
        id: STATICTEXT_ORDERLIST_SONGLENGTH,
        class_name: "STATIC",
        text: "Len 04",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 50,
        y: 56,
        cx: 26,
        cy: 10,
    },
    RecompControlSpec {
        id: BUTTON_ORDERLIST_SONGLENGTH_PLUS,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 76,
        y: 55,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_ORDERLIST_SONGLENGTH_MINUS,
        class_name: "BUTTON",
        text: "-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 88,
        y: 55,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: STATICTEXT_ORDERLIST_REPEAT,
        class_name: "STATIC",
        text: "Rep 00",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 50,
        y: 69,
        cx: 26,
        cy: 10,
    },
    RecompControlSpec {
        id: BUTTON_ORDERLIST_REPEAT_PLUS,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 76,
        y: 68,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_ORDERLIST_REPEAT_MINUS,
        class_name: "BUTTON",
        text: "-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 88,
        y: 68,
        cx: 11,
        cy: 11,
    },
    // Speed / BPM / Add / Octave section
    RecompControlSpec {
        id: STATICTEXT_SPEED_BPM,
        class_name: "STATIC",
        text: "BPM 125",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 104,
        y: 31,
        cx: 34,
        cy: 10,
    },
    RecompControlSpec {
        id: BUTTON_BPM_PLUS,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 139,
        y: 30,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_BPM_MINUS,
        class_name: "BUTTON",
        text: "-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 151,
        y: 30,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: STATICTEXT_SPEED_SPEED,
        class_name: "STATIC",
        text: "Spd 06",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 104,
        y: 43,
        cx: 34,
        cy: 10,
    },
    RecompControlSpec {
        id: BUTTON_SPEED_PLUS,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 139,
        y: 42,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_SPEED_MINUS,
        class_name: "BUTTON",
        text: "-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 151,
        y: 42,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: STATICTEXT_SPEED_PATTERNADD,
        class_name: "STATIC",
        text: "Add 01",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 104,
        y: 55,
        cx: 34,
        cy: 10,
    },
    RecompControlSpec {
        id: BUTTON_ADD_PLUS,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 139,
        y: 54,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_ADD_MINUS,
        class_name: "BUTTON",
        text: "-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 151,
        y: 54,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: STATICTEXT_SPEED_OCTAVE,
        class_name: "STATIC",
        text: "Oct 04",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 104,
        y: 67,
        cx: 34,
        cy: 10,
    },
    RecompControlSpec {
        id: BUTTON_OCTAVE_PLUS,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 139,
        y: 66,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_OCTAVE_MINUS,
        class_name: "BUTTON",
        text: "-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 151,
        y: 66,
        cx: 11,
        cy: 11,
    },
    // Pattern control section
    RecompControlSpec {
        id: STATICTEXT_PATTERN_INDEX,
        class_name: "STATIC",
        text: "Pat 00",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 166,
        y: 31,
        cx: 30,
        cy: 10,
    },
    RecompControlSpec {
        id: BUTTON_PATTERN_PLUS,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 197,
        y: 30,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_PATTERN_MINUS,
        class_name: "BUTTON",
        text: "-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 209,
        y: 30,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: STATICTEXT_PATTERN_LENGTH,
        class_name: "STATIC",
        text: "Len 64",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 166,
        y: 43,
        cx: 30,
        cy: 10,
    },
    RecompControlSpec {
        id: BUTTON_PATTERN_SIZE_PLUS,
        class_name: "BUTTON",
        text: "+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 197,
        y: 42,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_PATTERN_SIZE_MINUS,
        class_name: "BUTTON",
        text: "-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 209,
        y: 42,
        cx: 11,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_PATTERN_EXPAND,
        class_name: "BUTTON",
        text: "Expd.",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 166,
        y: 54,
        cx: 26,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_PATTERN_SHRINK,
        class_name: "BUTTON",
        text: "Shnk.",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 194,
        y: 54,
        cx: 26,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_MENU_ITEM_ADDCHANNELS,
        class_name: "BUTTON",
        text: "Ch+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 166,
        y: 66,
        cx: 26,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_MENU_ITEM_SUBCHANNELS,
        class_name: "BUTTON",
        text: "Ch-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 194,
        y: 66,
        cx: 26,
        cy: 11,
    },
    // Main Menu & Transport buttons (TrackerInit.cpp)
    RecompControlSpec {
        id: MAINMENU_PLAY_SONG,
        class_name: "BUTTON",
        text: "Play Sng",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 224,
        y: 16,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_PLAY_PATTERN,
        class_name: "BUTTON",
        text: "Play Pat",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 264,
        y: 16,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_PLAY_POSITION,
        class_name: "BUTTON",
        text: "Pos",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 304,
        y: 16,
        cx: 22,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_STOP,
        class_name: "BUTTON",
        text: "Stop",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 224,
        y: 30,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_EDIT,
        class_name: "BUTTON",
        text: "Rec",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 264,
        y: 30,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_ZAP,
        class_name: "BUTTON",
        text: "Zap",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 224,
        y: 44,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_LOAD,
        class_name: "BUTTON",
        text: "Load",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 264,
        y: 44,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_SAVE,
        class_name: "BUTTON",
        text: "Save",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 224,
        y: 58,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_INSEDIT,
        class_name: "BUTTON",
        text: "Ins. Ed.",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 264,
        y: 58,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_SMPEDIT,
        class_name: "BUTTON",
        text: "Smp. Ed.",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 224,
        y: 72,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_TRANSPOSE,
        class_name: "BUTTON",
        text: "Transpose",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 264,
        y: 72,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_CONFIG,
        class_name: "BUTTON",
        text: "Config",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 224,
        y: 86,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: MAINMENU_ABOUT,
        class_name: "BUTTON",
        text: "About",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 264,
        y: 86,
        cx: 38,
        cy: 12,
    },
    // Instrument & Sample lists
    RecompControlSpec {
        id: LISTBOX_INSTRUMENTS,
        class_name: "LISTBOX",
        text: "01 Lead Saw",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP | LBS_NOTIFY,
        ex_style: 0,
        x: 330,
        y: 16,
        cx: 148,
        cy: 42,
    },
    RecompControlSpec {
        id: BUTTON_INSTRUMENTS_PLUS,
        class_name: "BUTTON",
        text: "Ins+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 330,
        y: 60,
        cx: 22,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_INSTRUMENTS_MINUS,
        class_name: "BUTTON",
        text: "Ins-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 354,
        y: 60,
        cx: 22,
        cy: 11,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLES_INVOKEHDRECORDER,
        class_name: "BUTTON",
        text: "HD Rec",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 438,
        y: 60,
        cx: 40,
        cy: 11,
    },
    RecompControlSpec {
        id: LISTBOX_SAMPLES,
        class_name: "LISTBOX",
        text: "00 Sawtooth 16-bit",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP | LBS_NOTIFY,
        ex_style: 0,
        x: 330,
        y: 73,
        cx: 148,
        cy: 26,
    },
    // Scopes, peak meter, elapsed time, and pattern editor grid
    RecompControlSpec {
        id: SCOPES_CONTROL,
        class_name: "STATIC",
        text: "Scopes: 8 ch active",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | SS_LEFT,
        ex_style: 0,
        x: 2,
        y: 102,
        cx: 396,
        cy: 16,
    },
    RecompControlSpec {
        id: PEAKLEVEL_CONTROL,
        class_name: "STATIC",
        text: "Peak: 0 dB",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | SS_LEFT,
        ex_style: 0,
        x: 400,
        y: 102,
        cx: 42,
        cy: 16,
    },
    RecompControlSpec {
        id: STATICTEXT_ABOUT_TIME,
        class_name: "STATIC",
        text: "00:00",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 444,
        y: 105,
        cx: 34,
        cy: 10,
    },
    RecompControlSpec {
        id: PATTERN_EDITOR,
        class_name: "SysListView32",
        text: "Pattern 00 (64 rows, 8 ch)",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | WS_TABSTOP,
        ex_style: 0,
        x: 2,
        y: 120,
        cx: 476,
        cy: 198,
    },
];

pub const DIALOG_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN,
    title: "MilkyTracker - Untitled.xm",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_VISIBLE | WS_CAPTION | WS_SYSMENU | WS_CLIPCHILDREN,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 480,
    cy: 320,
    controls: DIALOG_MAIN_CONTROLS,
};

/// Exact verbatim `IDD_PROPERTIES` (102) from `src/tracker/win32/Win32_resources.rc`.
pub const DIALOG_PROPERTIES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "MIDI input device",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 4,
        cx: 57,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_COMBO_MIDIDEVICES,
        class_name: "COMBOBOX",
        text: "Microsoft MIDI Mapper",
        style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
        ex_style: 0,
        x: 5,
        y: 15,
        cx: 160,
        cy: 100,
    },
    RecompControlSpec {
        id: IDC_CHECK_SAVESETTINGS,
        class_name: "BUTTON",
        text: "Save MIDI settings",
        style: WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX | WS_TABSTOP,
        ex_style: 0,
        x: 91,
        y: 106,
        cx: 76,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CHECK_ENABLE_MIDI,
        class_name: "BUTTON",
        text: "Enable MIDI device",
        style: WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX | WS_TABSTOP,
        ex_style: 0,
        x: 5,
        y: 106,
        cx: 79,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Ok",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 59,
        y: 124,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 115,
        y: 124,
        cx: 50,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_SLIDER_MIDITHREADPRIORITY,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | TBS_BOTH | WS_TABSTOP,
        ex_style: 0,
        x: 32,
        y: 44,
        cx: 113,
        cy: 19,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "MIDI recording thread priority",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 5,
        y: 33,
        cx: 92,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Lowest",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 51,
        cx: 24,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Highest",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 145,
        y: 52,
        cx: 25,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_CHECK_RECORD_VELOCITY,
        class_name: "BUTTON",
        text: "Record velocity",
        style: WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX | WS_TABSTOP,
        ex_style: 0,
        x: 5,
        y: 68,
        cx: 161,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SLIDER_AMPLIFYVELOCITY,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | TBS_BOTH | TBS_NOTICKS | WS_TABSTOP,
        ex_style: 0,
        x: 43,
        y: 80,
        cx: 102,
        cy: 19,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Amplify  0%",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 6,
        y: 83,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "200%",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 148,
        y: 83,
        cx: 18,
        cy: 8,
    },
];

pub const DIALOG_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PROPERTIES,
    title: "Preferences",
    font_name: "MS Sans Serif",
    font_size: 8,
    style: DS_SYSMODAL | DS_SETFOREGROUND | DS_SETFONT | WS_VISIBLE | WS_CAPTION,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 173,
    cy: 149,
    controls: DIALOG_PROPERTIES_CONTROLS,
};

/// Instrument Editor section dialog (`CONTAINER_ENTIREINSSECTION = 3050`).
pub const DIALOG_INSTRUMENT_EDITOR_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: CHECKBOX_ENVELOPE_ON,
        class_name: "BUTTON",
        text: "Volume envelope",
        style: WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX | WS_TABSTOP,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: CHECKBOX_ENVELOPE_SUSTAIN,
        class_name: "BUTTON",
        text: "Sustain",
        style: WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX | WS_TABSTOP,
        ex_style: 0,
        x: 88,
        y: 8,
        cx: 44,
        cy: 10,
    },
    RecompControlSpec {
        id: CHECKBOX_ENVELOPE_LOOP,
        class_name: "BUTTON",
        text: "Loop",
        style: WS_CHILD | WS_VISIBLE | BS_AUTOCHECKBOX | WS_TABSTOP,
        ex_style: 0,
        x: 138,
        y: 8,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: BUTTON_ENVELOPE_VOLUME,
        class_name: "BUTTON",
        text: "Vol",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 184,
        y: 6,
        cx: 26,
        cy: 12,
    },
    RecompControlSpec {
        id: BUTTON_ENVELOPE_PANNING,
        class_name: "BUTTON",
        text: "Pan",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 214,
        y: 6,
        cx: 26,
        cy: 12,
    },
    RecompControlSpec {
        id: BUTTON_ENVELOPE_ADD,
        class_name: "BUTTON",
        text: "Add Pt",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 24,
        cx: 36,
        cy: 12,
    },
    RecompControlSpec {
        id: BUTTON_ENVELOPE_DELETE,
        class_name: "BUTTON",
        text: "Del Pt",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 48,
        y: 24,
        cx: 36,
        cy: 12,
    },
    RecompControlSpec {
        id: SLIDER_SAMPLE_VOLUME,
        class_name: "msctls_trackbar32",
        text: "Vol 64",
        style: WS_CHILD | WS_VISIBLE | TBS_BOTH | WS_TABSTOP,
        ex_style: 0,
        x: 8,
        y: 44,
        cx: 110,
        cy: 16,
    },
    RecompControlSpec {
        id: SLIDER_SAMPLE_PANNING,
        class_name: "msctls_trackbar32",
        text: "Pan 128",
        style: WS_CHILD | WS_VISIBLE | TBS_BOTH | WS_TABSTOP,
        ex_style: 0,
        x: 126,
        y: 44,
        cx: 110,
        cy: 16,
    },
    RecompControlSpec {
        id: SLIDER_SAMPLE_FINETUNE,
        class_name: "msctls_trackbar32",
        text: "Fine 0",
        style: WS_CHILD | WS_VISIBLE | TBS_BOTH | WS_TABSTOP,
        ex_style: 0,
        x: 8,
        y: 66,
        cx: 110,
        cy: 16,
    },
    RecompControlSpec {
        id: SLIDER_SAMPLE_VOLFADE,
        class_name: "msctls_trackbar32",
        text: "Fadeout 256",
        style: WS_CHILD | WS_VISIBLE | TBS_BOTH | WS_TABSTOP,
        ex_style: 0,
        x: 126,
        y: 66,
        cx: 110,
        cy: 16,
    },
    RecompControlSpec {
        id: PIANO_CONTROL,
        class_name: "STATIC",
        text: "Piano C-0..B-7",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 88,
        cx: 232,
        cy: 26,
    },
    RecompControlSpec {
        id: BUTTON_INSTRUMENTEDITOR_LOAD,
        class_name: "BUTTON",
        text: "Load XI",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 120,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: BUTTON_INSTRUMENTEDITOR_SAVE,
        class_name: "BUTTON",
        text: "Save XI",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 56,
        y: 120,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: BUTTON_INSTRUMENTEDITOR_CLEAR,
        class_name: "BUTTON",
        text: "Clear",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 104,
        y: 120,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: BUTTON_INSTRUMENTEDITOR_EXIT,
        class_name: "BUTTON",
        text: "Exit",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 196,
        y: 120,
        cx: 44,
        cy: 14,
    },
];

pub const DIALOG_INSTRUMENT_EDITOR: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_INSTRUMENT_EDITOR,
    title: "Instrument Editor",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 248,
    cy: 142,
    controls: DIALOG_INSTRUMENT_EDITOR_CONTROLS,
};

/// Sample Editor section dialog (`CONTAINER_ENTIRESMPSECTION = 3051`).
pub const DIALOG_SAMPLE_EDITOR_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: SAMPLE_EDITOR,
        class_name: "STATIC",
        text: "Sample Waveform View",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 8,
        cx: 244,
        cy: 64,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_PLAY_WAVE,
        class_name: "BUTTON",
        text: "Play Wave",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 78,
        cx: 46,
        cy: 13,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_PLAY_RANGE,
        class_name: "BUTTON",
        text: "Play Rng",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 58,
        y: 78,
        cx: 44,
        cy: 13,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_PLAY_STOP,
        class_name: "BUTTON",
        text: "Stop",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 106,
        y: 78,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_ZOOM_PLUS,
        class_name: "BUTTON",
        text: "Zoom+",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 170,
        y: 78,
        cx: 38,
        cy: 13,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_ZOOM_MINUS,
        class_name: "BUTTON",
        text: "Zoom-",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 212,
        y: 78,
        cx: 40,
        cy: 13,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_EDIT_CUT,
        class_name: "BUTTON",
        text: "Cut",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 96,
        cx: 32,
        cy: 13,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_EDIT_COPY,
        class_name: "BUTTON",
        text: "Copy",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 44,
        y: 96,
        cx: 32,
        cy: 13,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_EDIT_PASTE,
        class_name: "BUTTON",
        text: "Paste",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 80,
        y: 96,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_EDIT_CROP,
        class_name: "BUTTON",
        text: "Crop",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 118,
        y: 96,
        cx: 32,
        cy: 13,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_EDIT_VOL,
        class_name: "BUTTON",
        text: "Volume",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 154,
        y: 96,
        cx: 40,
        cy: 13,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_EDIT_CLEAR,
        class_name: "BUTTON",
        text: "Clear",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 198,
        y: 96,
        cx: 54,
        cy: 13,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_LOAD,
        class_name: "BUTTON",
        text: "Load WAV",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 116,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_SAVE,
        class_name: "BUTTON",
        text: "Save WAV",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 58,
        y: 116,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_UNDO,
        class_name: "BUTTON",
        text: "Undo",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 112,
        y: 116,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLE_REDO,
        class_name: "BUTTON",
        text: "Redo",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 152,
        y: 116,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: BUTTON_SAMPLEEDITOR_EXIT,
        class_name: "BUTTON",
        text: "Exit",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 204,
        y: 116,
        cx: 48,
        cy: 14,
    },
];

pub const DIALOG_SAMPLE_EDITOR: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_SAMPLE_EDITOR,
    title: "Sample Editor",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 260,
    cy: 138,
    controls: DIALOG_SAMPLE_EDITOR_CONTROLS,
};

/// Transpose section dialog (`CONTAINER_TRANSPOSE = 3040`).
pub const DIALOG_TRANSPOSE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "BUTTON",
        text: "Scope",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 6,
        y: 6,
        cx: 156,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_TRANSPOSE_SCOPE_TRACK,
        class_name: "BUTTON",
        text: "Track",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 14,
        y: 20,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TRANSPOSE_SCOPE_PATTERN,
        class_name: "BUTTON",
        text: "Pattern",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 60,
        y: 20,
        cx: 46,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TRANSPOSE_SCOPE_SONG,
        class_name: "BUTTON",
        text: "Song",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 112,
        y: 20,
        cx: 42,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TRANSPOSE_ALL_INS,
        class_name: "BUTTON",
        text: "All instruments",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 46,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_TRANSPOSE_NOTE_UP,
        class_name: "BUTTON",
        text: "Note +1",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 62,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TRANSPOSE_NOTE_DN,
        class_name: "BUTTON",
        text: "Note -1",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 48,
        y: 62,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TRANSPOSE_OCT_UP,
        class_name: "BUTTON",
        text: "Oct +12",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 88,
        y: 62,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TRANSPOSE_OCT_DN,
        class_name: "BUTTON",
        text: "Oct -12",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 128,
        y: 62,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 114,
        y: 84,
        cx: 50,
        cy: 14,
    },
];

pub const DIALOG_TRANSPOSE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TRANSPOSE,
    title: "Transpose",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 170,
    cy: 106,
    controls: DIALOG_TRANSPOSE_CONTROLS,
};

/// HD Recorder / WAV export dialog (`CONTAINER_HDRECORDER = 3048`).
pub const DIALOG_HD_RECORDER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Sample rate (Hz):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 66,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_HDREC_RATE_COMBO,
        class_name: "COMBOBOX",
        text: "44100",
        style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
        ex_style: 0,
        x: 78,
        y: 8,
        cx: 70,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "From order:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 28,
        cx: 44,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_HDREC_FROM_ORDER,
        class_name: "EDIT",
        text: "00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_NUMBER,
        ex_style: 0,
        x: 56,
        y: 26,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "To order:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 92,
        y: 28,
        cx: 34,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_HDREC_TO_ORDER,
        class_name: "EDIT",
        text: "03",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_NUMBER,
        ex_style: 0,
        x: 128,
        y: 26,
        cx: 28,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Output WAV:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 46,
        cx: 48,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_HDREC_OUTPUT_EDIT,
        class_name: "EDIT",
        text: "Untitled.wav",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 58,
        y: 44,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_HDREC_ALLOW_MUTING,
        class_name: "BUTTON",
        text: "Allow channel muting",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 62,
        cx: 100,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_HDREC_START,
        class_name: "BUTTON",
        text: "Export WAV",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 72,
        y: 80,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 128,
        y: 80,
        cx: 50,
        cy: 14,
    },
];

pub const DIALOG_HD_RECORDER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_HD_RECORDER,
    title: "HD Recorder",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 186,
    cy: 102,
    controls: DIALOG_HD_RECORDER_CONTROLS,
};

/// Zap confirmation dialog (`MESSAGEBOXZAP_CONTAINER = 20000`).
pub const DIALOG_ZAP_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "What do you want to zap?",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 140,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ZAP_ALL,
        class_name: "BUTTON",
        text: "All",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 28,
        cx: 34,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ZAP_SONG,
        class_name: "BUTTON",
        text: "Song",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 48,
        y: 28,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ZAP_PATTERNS,
        class_name: "BUTTON",
        text: "Patterns",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 88,
        y: 28,
        cx: 42,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ZAP_INSTRUMENTS,
        class_name: "BUTTON",
        text: "Instr.",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 134,
        y: 28,
        cx: 36,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 120,
        y: 50,
        cx: 50,
        cy: 14,
    },
];

pub const DIALOG_ZAP: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ZAP,
    title: "Zap",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 180,
    cy: 72,
    controls: DIALOG_ZAP_CONTROLS,
};

/// Configuration dialog (`CONTAINER_SETTINGS = 3025`).
pub const DIALOG_CONFIG_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Audio driver:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_CFG_AUDIO_DRIVER,
        class_name: "COMBOBOX",
        text: "WaveOut (Win32)",
        style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
        ex_style: 0,
        x: 68,
        y: 8,
        cx: 112,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Mix frequency:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 28,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_CFG_MIX_FREQ,
        class_name: "COMBOBOX",
        text: "44100 Hz",
        style: WS_CHILD | WS_VISIBLE | CBS_DROPDOWNLIST | WS_VSCROLL | WS_TABSTOP,
        ex_style: 0,
        x: 68,
        y: 26,
        cx: 112,
        cy: 60,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "Buffer size:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 46,
        cx: 54,
        cy: 8,
    },
    RecompControlSpec {
        id: IDC_CFG_BUFFER_SIZE,
        class_name: "EDIT",
        text: "2048",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_NUMBER,
        ex_style: 0,
        x: 68,
        y: 44,
        cx: 48,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CFG_INTERPOLATION,
        class_name: "BUTTON",
        text: "Cubic interpolation",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 64,
        cx: 90,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CFG_FT2_EDIT_MODE,
        class_name: "BUTTON",
        text: "FastTracker II edit mode",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 78,
        cx: 110,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CFG_FOLLOW_SONG,
        class_name: "BUTTON",
        text: "Follow song",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 92,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CFG_WRAP_CURSOR,
        class_name: "BUTTON",
        text: "Wrap cursor",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 86,
        y: 92,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 74,
        y: 112,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 130,
        y: 112,
        cx: 50,
        cy: 14,
    },
];

pub const DIALOG_CONFIG: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CONFIG,
    title: "Configuration",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 188,
    cy: 134,
    controls: DIALOG_CONFIG_CONTROLS,
};

/// About dialog (`CONTAINER_ABOUT = 3005`).
pub const DIALOG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: STATICTEXT_ABOUT_HEADING,
        class_name: "STATIC",
        text: "MilkyTracker v1.04.00 (FastTracker II compatible XM/MOD tracker)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 200,
        cy: 12,
    },
    RecompControlSpec {
        id: BUTTON_ABOUT_FOLLOWSONG,
        class_name: "BUTTON",
        text: "Follow song",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 28,
        cx: 72,
        cy: 10,
    },
    RecompControlSpec {
        id: BUTTON_ABOUT_PROSPECTIVE,
        class_name: "BUTTON",
        text: "Prospective view",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 42,
        cx: 86,
        cy: 10,
    },
    RecompControlSpec {
        id: BUTTON_ABOUT_WRAPCURSOR,
        class_name: "BUTTON",
        text: "Wrap cursor",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 56,
        cx: 72,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 158,
        y: 72,
        cx: 50,
        cy: 14,
    },
];

pub const DIALOG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About MilkyTracker",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_VISIBLE | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_SETFONT,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 216,
    cy: 94,
    controls: DIALOG_ABOUT_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DIALOG_MAIN,
    &DIALOG_PROPERTIES,
    &DIALOG_INSTRUMENT_EDITOR,
    &DIALOG_SAMPLE_EDITOR,
    &DIALOG_TRANSPOSE,
    &DIALOG_HD_RECORDER,
    &DIALOG_ZAP,
    &DIALOG_CONFIG,
    &DIALOG_ABOUT,
];

// ---------------------------------------------------------------------------
// Authentic Menu Trees (Main Menu + Win32_main.cpp System Menu)
// ---------------------------------------------------------------------------

const FILE_MENU_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: MAINMENU_ZAP, flags: MF_STRING, text: "&New / Zap...\tCtrl+N", children: &[] },
    RecompMenuItem { id: MAINMENU_LOAD, flags: MF_STRING, text: "&Load Module...\tCtrl+O", children: &[] },
    RecompMenuItem { id: MAINMENU_SAVE, flags: MF_STRING, text: "&Save Module\tCtrl+S", children: &[] },
    RecompMenuItem { id: MAINMENU_SAVEAS, flags: MF_STRING, text: "Save &As...\tCtrl+Shift+S", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: BUTTON_SAMPLES_INVOKEHDRECORDER, flags: MF_STRING, text: "&Export WAV (HD Recorder)...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: BUTTON_APP_EXIT, flags: MF_STRING, text: "E&xit\tCtrl+Q", children: &[] },
];

const EDIT_MENU_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: MAINMENU_EDIT, flags: MF_STRING, text: "Toggle &Record Mode\tSpace", children: &[] },
    RecompMenuItem { id: MAINMENU_TRANSPOSE, flags: MF_STRING, text: "&Transpose...\tCtrl+T", children: &[] },
    RecompMenuItem { id: BUTTON_PATTERN_EXPAND, flags: MF_STRING, text: "&Expand Pattern", children: &[] },
    RecompMenuItem { id: BUTTON_PATTERN_SHRINK, flags: MF_STRING, text: "&Shrink Pattern", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: BUTTON_MENU_ITEM_ADDCHANNELS, flags: MF_STRING, text: "&Add Channel", children: &[] },
    RecompMenuItem { id: BUTTON_MENU_ITEM_SUBCHANNELS, flags: MF_STRING, text: "&Remove Channel", children: &[] },
];

const PLAY_MENU_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: MAINMENU_PLAY_SONG, flags: MF_STRING, text: "Play &Song\tF5", children: &[] },
    RecompMenuItem { id: MAINMENU_PLAY_PATTERN, flags: MF_STRING, text: "Play &Pattern\tF6", children: &[] },
    RecompMenuItem { id: MAINMENU_PLAY_POSITION, flags: MF_STRING, text: "Play from P&osition\tF7", children: &[] },
    RecompMenuItem { id: MAINMENU_STOP, flags: MF_STRING, text: "S&top\tEsc", children: &[] },
];

const EDITORS_MENU_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: MAINMENU_INSEDIT, flags: MF_STRING, text: "&Instrument Editor...\tF4", children: &[] },
    RecompMenuItem { id: MAINMENU_SMPEDIT, flags: MF_STRING, text: "&Sample Editor...\tF3", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: MAINMENU_CONFIG, flags: MF_STRING, text: "&Configuration...\tCtrl+K", children: &[] },
    RecompMenuItem { id: IDM_PREFERENCES, flags: MF_STRING, text: "MIDI &Preferences...\tCtrl+P", children: &[] },
    RecompMenuItem { id: IDM_FULLSCREEN, flags: MF_STRING, text: "&Fullscreen\tAlt+Enter", children: &[] },
];

const HELP_MENU_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: MAINMENU_ABOUT, flags: MF_STRING, text: "&About MilkyTracker...", children: &[] },
];

pub const MAIN_MENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: FILE_MENU_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Edit", children: EDIT_MENU_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Play", children: PLAY_MENU_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "E&ditors", children: EDITORS_MENU_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: HELP_MENU_ITEMS },
];

/// Authentic Win32 system menu additions appended in `Win32_main.cpp`.
pub const SYSTEM_MENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FULLSCREEN, flags: MF_STRING, text: "Fullscreen\tALT+RETURN", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_PREFERENCES, flags: MF_STRING, text: "Preferences...", children: &[] },
];

// ---------------------------------------------------------------------------
// Authentic Keyboard Accelerators
// ---------------------------------------------------------------------------

pub const ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FALT, key: 0x000D, cmd: IDM_FULLSCREEN as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'P' as u16, cmd: IDM_PREFERENCES as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'N' as u16, cmd: MAINMENU_ZAP as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'O' as u16, cmd: MAINMENU_LOAD as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'S' as u16, cmd: MAINMENU_SAVE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL | FSHIFT, key: b'S' as u16, cmd: MAINMENU_SAVEAS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'T' as u16, cmd: MAINMENU_TRANSPOSE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'K' as u16, cmd: MAINMENU_CONFIG as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Q' as u16, cmd: BUTTON_APP_EXIT as u16 },
    RecompAccel { virt: FVIRTKEY, key: 0x0074, cmd: MAINMENU_PLAY_SONG as u16 }, // F5
    RecompAccel { virt: FVIRTKEY, key: 0x0075, cmd: MAINMENU_PLAY_PATTERN as u16 }, // F6
    RecompAccel { virt: FVIRTKEY, key: 0x0076, cmd: MAINMENU_PLAY_POSITION as u16 }, // F7
    RecompAccel { virt: FVIRTKEY, key: 0x001B, cmd: MAINMENU_STOP as u16 }, // Esc
    RecompAccel { virt: FVIRTKEY, key: 0x0020, cmd: MAINMENU_EDIT as u16 }, // Space
    RecompAccel { virt: FVIRTKEY, key: 0x0072, cmd: MAINMENU_SMPEDIT as u16 }, // F3
    RecompAccel { virt: FVIRTKEY, key: 0x0073, cmd: MAINMENU_INSEDIT as u16 }, // F4
];

// ---------------------------------------------------------------------------
// Tracker Data Model
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransportState {
    Stopped,
    PlayingSong,
    PlayingPattern,
    PlayingPosition,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransposeScope {
    Track,
    Pattern,
    Song,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct PatternCell {
    /// 0 = empty, 1..=96 = C-0..B-7, 97 = Key Off (`===`).
    pub note: u8,
    /// 0 = none, 1..=128 = instrument index.
    pub instrument: u8,
    /// 0 = empty, 0x10..=0x50 = volume 0..64.
    pub volume: u8,
    /// XM/MOD effect command (0..=35).
    pub effect: u8,
    /// Effect parameter byte.
    pub effect_param: u8,
}

impl PatternCell {
    pub fn format_note(self) -> String {
        const NAMES: [&str; 12] = [
            "C-", "C#", "D-", "D#", "E-", "F-", "F#", "G-", "G#", "A-", "A#", "B-",
        ];
        if self.note == 0 {
            "---".to_string()
        } else if self.note == 97 {
            "===".to_string()
        } else {
            let idx = (self.note - 1) as usize;
            let semi = idx % 12;
            let oct = idx / 12;
            format!("{}{}", NAMES[semi], oct)
        }
    }

    pub fn format_cell(self) -> String {
        let note = self.format_note();
        let ins = if self.instrument == 0 {
            "..".to_string()
        } else {
            format!("{:02X}", self.instrument)
        };
        let vol = if self.volume == 0 {
            "..".to_string()
        } else {
            format!("{:02X}", self.volume)
        };
        let fx = if self.effect == 0 && self.effect_param == 0 {
            "...".to_string()
        } else {
            format!("{:X}{:02X}", self.effect & 0x0F, self.effect_param)
        };
        format!("{} {} {} {}", note, ins, vol, fx)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackerPattern {
    pub num_rows: u16,
    pub num_channels: u8,
    pub cells: Vec<PatternCell>,
}

impl TrackerPattern {
    pub fn new(num_rows: u16, num_channels: u8) -> Self {
        let count = (num_rows as usize) * (num_channels as usize);
        Self {
            num_rows,
            num_channels,
            cells: vec![PatternCell::default(); count],
        }
    }

    pub fn cell(&self, row: u16, ch: u8) -> Option<&PatternCell> {
        if row < self.num_rows && ch < self.num_channels {
            let idx = (row as usize) * (self.num_channels as usize) + (ch as usize);
            self.cells.get(idx)
        } else {
            None
        }
    }

    pub fn cell_mut(&mut self, row: u16, ch: u8) -> Option<&mut PatternCell> {
        if row < self.num_rows && ch < self.num_channels {
            let idx = (row as usize) * (self.num_channels as usize) + (ch as usize);
            self.cells.get_mut(idx)
        } else {
            None
        }
    }

    pub fn resize_rows(&mut self, new_rows: u16) {
        let clamped = new_rows.clamp(1, 256);
        let chs = self.num_channels as usize;
        let mut next = vec![PatternCell::default(); (clamped as usize) * chs];
        let copy_rows = (self.num_rows.min(clamped)) as usize;
        next[..copy_rows * chs].copy_from_slice(&self.cells[..copy_rows * chs]);
        self.num_rows = clamped;
        self.cells = next;
    }

    pub fn resize_channels(&mut self, new_channels: u8) {
        let clamped = new_channels.clamp(2, 32);
        let old_ch = self.num_channels as usize;
        let new_ch = clamped as usize;
        let copy_ch = old_ch.min(new_ch);
        let mut next = vec![PatternCell::default(); (self.num_rows as usize) * new_ch];
        for r in 0..(self.num_rows as usize) {
            next[r * new_ch..r * new_ch + copy_ch]
                .copy_from_slice(&self.cells[r * old_ch..r * old_ch + copy_ch]);
        }
        self.num_channels = clamped;
        self.cells = next;
    }

    pub fn expand(&mut self) {
        let target = (self.num_rows.saturating_mul(2)).min(256);
        let chs = self.num_channels as usize;
        let mut next = vec![PatternCell::default(); (target as usize) * chs];
        for r in 0..(self.num_rows as usize) {
            let dst = r * 2;
            if dst < target as usize {
                next[dst * chs..(dst + 1) * chs]
                    .copy_from_slice(&self.cells[r * chs..(r + 1) * chs]);
            }
        }
        self.num_rows = target;
        self.cells = next;
    }

    pub fn shrink(&mut self) {
        let target = (self.num_rows / 2).max(1);
        let chs = self.num_channels as usize;
        let mut next = vec![PatternCell::default(); (target as usize) * chs];
        for r in 0..(target as usize) {
            let src = r * 2;
            if src < self.num_rows as usize {
                next[r * chs..(r + 1) * chs]
                    .copy_from_slice(&self.cells[src * chs..(src + 1) * chs]);
            }
        }
        self.num_rows = target;
        self.cells = next;
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackerSample {
    pub name: String,
    pub length: u32,
    pub volume: u8,
    pub panning: u8,
    pub finetune: i8,
    pub loop_enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackerInstrument {
    pub name: String,
    pub volume_env_on: bool,
    pub volume_env_sustain: bool,
    pub volume_env_loop: bool,
    pub samples: Vec<TrackerSample>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MidiPreferences {
    pub device_name: String,
    pub enable_midi: bool,
    pub save_settings: bool,
    pub record_velocity: bool,
    pub thread_priority: i32,
    pub amplify_velocity: i32,
}

impl Default for MidiPreferences {
    fn default() -> Self {
        Self {
            device_name: "Microsoft MIDI Mapper".to_string(),
            enable_midi: false,
            save_settings: true,
            record_velocity: true,
            thread_priority: 0,
            amplify_velocity: 100,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MilkyTrackerEvent {
    TransportChanged(TransportState),
    DialogOpened(u32),
    DialogClosed(u32),
    ExportedWav(String),
    Transposed(i8),
    Zapped(&'static str),
    FullscreenToggled(bool),
    SavedModule(String),
}

// ---------------------------------------------------------------------------
// Live MilkyTrackerRecomp State Machine
// ---------------------------------------------------------------------------

pub struct MilkyTrackerRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub song_title: String,
    pub orders: Vec<u8>,
    pub current_order: usize,
    pub repeat_pos: usize,
    pub patterns: Vec<TrackerPattern>,
    pub current_pattern: usize,
    pub cursor_row: u16,
    pub cursor_channel: u8,
    pub bpm: u16,
    pub speed: u8,
    pub pattern_add: u8,
    pub octave: u8,
    pub main_volume: u8,
    pub transport: TransportState,
    pub edit_mode: bool,
    pub follow_song: bool,
    pub wrap_cursor: bool,
    pub prospective_mode: bool,
    pub fullscreen: bool,
    pub channel_muted: Vec<bool>,
    pub instruments: Vec<TrackerInstrument>,
    pub selected_instrument: usize,
    pub selected_sample: usize,
    pub transpose_scope: TransposeScope,
    pub transpose_all_instruments: bool,
    pub midi_prefs: MidiPreferences,
    pub events: Vec<MilkyTrackerEvent>,
    pub closed: bool,
}

impl MilkyTrackerRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0002_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x0003_0000;

    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DIALOG_MAIN,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let mut pat0 = TrackerPattern::new(64, 8);
        // Seed pattern 0 with an authentic 4-bar XM lead/bass/drum groove.
        if let Some(c) = pat0.cell_mut(0, 0) {
            *c = PatternCell { note: 49, instrument: 1, volume: 0x40, effect: 0, effect_param: 0 };
        }
        if let Some(c) = pat0.cell_mut(0, 1) {
            *c = PatternCell { note: 25, instrument: 2, volume: 0x40, effect: 0, effect_param: 0 };
        }
        if let Some(c) = pat0.cell_mut(0, 2) {
            *c = PatternCell { note: 49, instrument: 3, volume: 0x48, effect: 0, effect_param: 0 };
        }
        if let Some(c) = pat0.cell_mut(4, 0) {
            *c = PatternCell { note: 52, instrument: 1, volume: 0x3C, effect: 0x04, effect_param: 0x42 };
        }
        if let Some(c) = pat0.cell_mut(4, 3) {
            *c = PatternCell { note: 49, instrument: 4, volume: 0x44, effect: 0, effect_param: 0 };
        }
        if let Some(c) = pat0.cell_mut(8, 0) {
            *c = PatternCell { note: 56, instrument: 1, volume: 0x40, effect: 0, effect_param: 0 };
        }

        let pat1 = TrackerPattern::new(64, 8);
        let pat2 = TrackerPattern::new(64, 8);

        let instruments = vec![
            TrackerInstrument {
                name: "Lead Saw".to_string(),
                volume_env_on: true,
                volume_env_sustain: true,
                volume_env_loop: false,
                samples: vec![TrackerSample {
                    name: "Sawtooth 16-bit".to_string(),
                    length: 2048,
                    volume: 64,
                    panning: 128,
                    finetune: 0,
                    loop_enabled: true,
                }],
            },
            TrackerInstrument {
                name: "Bass Sub".to_string(),
                volume_env_on: true,
                volume_env_sustain: false,
                volume_env_loop: false,
                samples: vec![TrackerSample {
                    name: "Sub Sine".to_string(),
                    length: 1024,
                    volume: 64,
                    panning: 128,
                    finetune: 0,
                    loop_enabled: true,
                }],
            },
            TrackerInstrument {
                name: "Kick 909".to_string(),
                volume_env_on: false,
                volume_env_sustain: false,
                volume_env_loop: false,
                samples: vec![TrackerSample {
                    name: "BD909.wav".to_string(),
                    length: 4096,
                    volume: 64,
                    panning: 128,
                    finetune: 0,
                    loop_enabled: false,
                }],
            },
            TrackerInstrument {
                name: "Snare 808".to_string(),
                volume_env_on: false,
                volume_env_sustain: false,
                volume_env_loop: false,
                samples: vec![TrackerSample {
                    name: "SD808.wav".to_string(),
                    length: 3072,
                    volume: 60,
                    panning: 128,
                    finetune: 0,
                    loop_enabled: false,
                }],
            },
        ];

        let mut app = Self {
            main_window,
            active_dialog: None,
            song_title: "Untitled".to_string(),
            orders: vec![0, 1, 0, 2],
            current_order: 0,
            repeat_pos: 0,
            patterns: vec![pat0, pat1, pat2],
            current_pattern: 0,
            cursor_row: 0,
            cursor_channel: 0,
            bpm: 125,
            speed: 6,
            pattern_add: 1,
            octave: 4,
            main_volume: 100,
            transport: TransportState::Stopped,
            edit_mode: false,
            follow_song: true,
            wrap_cursor: true,
            prospective_mode: false,
            fullscreen: false,
            channel_muted: vec![false; 8],
            instruments,
            selected_instrument: 0,
            selected_sample: 0,
            transpose_scope: TransposeScope::Pattern,
            transpose_all_instruments: true,
            midi_prefs: MidiPreferences::default(),
            events: Vec::new(),
            closed: false,
        };
        app.sync_main_controls();
        app
    }

    pub fn current_pattern_ref(&self) -> &TrackerPattern {
        &self.patterns[self.current_pattern]
    }

    pub fn current_pattern_mut(&mut self) -> &mut TrackerPattern {
        &mut self.patterns[self.current_pattern]
    }

    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = ALL_DIALOGS.iter().copied().find(|s| s.res_id == res_id) else {
            return false;
        };
        let mut dlg = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        // Populate initial checkbox state for modal dialogs.
        match res_id {
            IDD_PROPERTIES => {
                set_checked(&mut dlg, IDC_CHECK_ENABLE_MIDI, self.midi_prefs.enable_midi);
                set_checked(&mut dlg, IDC_CHECK_SAVESETTINGS, self.midi_prefs.save_settings);
                set_checked(&mut dlg, IDC_CHECK_RECORD_VELOCITY, self.midi_prefs.record_velocity);
            }
            IDD_INSTRUMENT_EDITOR => {
                if let Some(ins) = self.instruments.get(self.selected_instrument) {
                    set_checked(&mut dlg, CHECKBOX_ENVELOPE_ON, ins.volume_env_on);
                    set_checked(&mut dlg, CHECKBOX_ENVELOPE_SUSTAIN, ins.volume_env_sustain);
                    set_checked(&mut dlg, CHECKBOX_ENVELOPE_LOOP, ins.volume_env_loop);
                }
            }
            IDD_TRANSPOSE => {
                set_checked(
                    &mut dlg,
                    IDC_TRANSPOSE_SCOPE_TRACK,
                    self.transpose_scope == TransposeScope::Track,
                );
                set_checked(
                    &mut dlg,
                    IDC_TRANSPOSE_SCOPE_PATTERN,
                    self.transpose_scope == TransposeScope::Pattern,
                );
                set_checked(
                    &mut dlg,
                    IDC_TRANSPOSE_SCOPE_SONG,
                    self.transpose_scope == TransposeScope::Song,
                );
                set_checked(&mut dlg, IDC_TRANSPOSE_ALL_INS, self.transpose_all_instruments);
            }
            IDD_CONFIG => {
                set_checked(&mut dlg, IDC_CFG_FOLLOW_SONG, self.follow_song);
                set_checked(&mut dlg, IDC_CFG_WRAP_CURSOR, self.wrap_cursor);
            }
            IDD_ABOUT => {
                set_checked(&mut dlg, BUTTON_ABOUT_FOLLOWSONG, self.follow_song);
                set_checked(&mut dlg, BUTTON_ABOUT_PROSPECTIVE, self.prospective_mode);
                set_checked(&mut dlg, BUTTON_ABOUT_WRAPCURSOR, self.wrap_cursor);
            }
            _ => {}
        }
        self.active_dialog = Some(dlg);
        self.events.push(MilkyTrackerEvent::DialogOpened(res_id));
        true
    }

    pub fn close_dialog(&mut self) {
        if let Some(dlg) = self.active_dialog.take() {
            self.events
                .push(MilkyTrackerEvent::DialogClosed(dlg.dialog_res_id));
        }
    }

    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_COMMAND => {
                let cmd_id = wparam & 0xFFFF;
                if self.active_dialog.is_some() {
                    self.dialog_command(cmd_id)
                } else {
                    self.wm_command(cmd_id)
                }
            }
            WM_SYSCOMMAND => match wparam {
                IDM_FULLSCREEN => self.wm_command(IDM_FULLSCREEN),
                IDM_PREFERENCES => self.wm_command(IDM_PREFERENCES),
                _ => false,
            },
            WM_NOTIFY => {
                let control_id = wparam;
                let code = lparam;
                self.wm_notify(control_id, code, 0)
            }
            WM_SIZE => {
                let width = lparam & 0xFFFF;
                let height = (lparam >> 16) & 0xFFFF;
                self.wm_size(width, height)
            }
            WM_CLOSE | WM_DESTROY => {
                self.transport = TransportState::Stopped;
                self.closed = true;
                true
            }
            _ => false,
        }
    }

    pub fn wm_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            MAINMENU_PLAY_SONG => {
                self.transport = TransportState::PlayingSong;
                self.current_order = 0;
                self.current_pattern = self.orders[0] as usize;
                self.cursor_row = 0;
                self.events
                    .push(MilkyTrackerEvent::TransportChanged(self.transport));
            }
            MAINMENU_PLAY_PATTERN => {
                self.transport = TransportState::PlayingPattern;
                self.cursor_row = 0;
                self.events
                    .push(MilkyTrackerEvent::TransportChanged(self.transport));
            }
            MAINMENU_PLAY_POSITION => {
                self.transport = TransportState::PlayingPosition;
                self.events
                    .push(MilkyTrackerEvent::TransportChanged(self.transport));
            }
            MAINMENU_STOP => {
                self.transport = TransportState::Stopped;
                self.events
                    .push(MilkyTrackerEvent::TransportChanged(self.transport));
            }
            MAINMENU_EDIT => {
                self.edit_mode = !self.edit_mode;
            }
            BUTTON_BPM_PLUS => {
                self.bpm = (self.bpm + 1).min(255);
            }
            BUTTON_BPM_MINUS => {
                self.bpm = self.bpm.saturating_sub(1).max(32);
            }
            BUTTON_SPEED_PLUS => {
                self.speed = (self.speed + 1).min(31);
            }
            BUTTON_SPEED_MINUS => {
                self.speed = self.speed.saturating_sub(1).max(1);
            }
            BUTTON_ADD_PLUS => {
                self.pattern_add = (self.pattern_add + 1).min(16);
            }
            BUTTON_ADD_MINUS => {
                self.pattern_add = self.pattern_add.saturating_sub(1);
            }
            BUTTON_OCTAVE_PLUS => {
                self.octave = (self.octave + 1).min(7);
            }
            BUTTON_OCTAVE_MINUS => {
                self.octave = self.octave.saturating_sub(1);
            }
            BUTTON_PATTERN_PLUS => {
                if self.current_pattern + 1 >= self.patterns.len() {
                    let chs = self.patterns[0].num_channels;
                    self.patterns.push(TrackerPattern::new(64, chs));
                }
                self.current_pattern += 1;
                self.cursor_row = self.cursor_row.min(self.patterns[self.current_pattern].num_rows - 1);
            }
            BUTTON_PATTERN_MINUS => {
                if self.current_pattern > 0 {
                    self.current_pattern -= 1;
                    self.cursor_row =
                        self.cursor_row.min(self.patterns[self.current_pattern].num_rows - 1);
                }
            }
            BUTTON_PATTERN_SIZE_PLUS => {
                let pat = self.current_pattern_mut();
                let next = pat.num_rows.saturating_add(16).min(256);
                pat.resize_rows(next);
            }
            BUTTON_PATTERN_SIZE_MINUS => {
                let pat = self.current_pattern_mut();
                let next = pat.num_rows.saturating_sub(16).max(16);
                pat.resize_rows(next);
                self.cursor_row = self.cursor_row.min(next - 1);
            }
            BUTTON_PATTERN_EXPAND => {
                self.current_pattern_mut().expand();
            }
            BUTTON_PATTERN_SHRINK => {
                self.current_pattern_mut().shrink();
                let max_row = self.current_pattern_ref().num_rows - 1;
                self.cursor_row = self.cursor_row.min(max_row);
            }
            BUTTON_MENU_ITEM_ADDCHANNELS => {
                let new_ch = (self.patterns[0].num_channels + 2).min(32);
                for p in &mut self.patterns {
                    p.resize_channels(new_ch);
                }
                self.channel_muted.resize(new_ch as usize, false);
            }
            BUTTON_MENU_ITEM_SUBCHANNELS => {
                let new_ch = self.patterns[0].num_channels.saturating_sub(2).max(2);
                for p in &mut self.patterns {
                    p.resize_channels(new_ch);
                }
                self.channel_muted.truncate(new_ch as usize);
                if self.cursor_channel >= new_ch {
                    self.cursor_channel = new_ch - 1;
                }
            }
            BUTTON_ORDERLIST_INSERT => {
                let pat_id = self.current_pattern as u8;
                let pos = (self.current_order + 1).min(self.orders.len());
                self.orders.insert(pos, pat_id);
                self.current_order = pos;
            }
            BUTTON_ORDERLIST_DELETE => {
                if self.orders.len() > 1 {
                    self.orders.remove(self.current_order);
                    if self.current_order >= self.orders.len() {
                        self.current_order = self.orders.len() - 1;
                    }
                    self.repeat_pos = self.repeat_pos.min(self.orders.len() - 1);
                    self.current_pattern = self.orders[self.current_order] as usize;
                }
            }
            BUTTON_ORDERLIST_NEXT => {
                let next_pat = (self.orders[self.current_order] as usize + 1).min(255);
                while self.patterns.len() <= next_pat {
                    let chs = self.patterns[0].num_channels;
                    self.patterns.push(TrackerPattern::new(64, chs));
                }
                self.orders[self.current_order] = next_pat as u8;
                self.current_pattern = next_pat;
            }
            BUTTON_ORDERLIST_PREVIOUS => {
                let prev_pat = self.orders[self.current_order].saturating_sub(1);
                self.orders[self.current_order] = prev_pat;
                self.current_pattern = prev_pat as usize;
            }
            BUTTON_ORDERLIST_CLNENTRY => {
                let cloned = self.patterns[self.current_pattern].clone();
                let new_idx = self.patterns.len();
                self.patterns.push(cloned);
                let pos = (self.current_order + 1).min(self.orders.len());
                self.orders.insert(pos, new_idx as u8);
                self.current_order = pos;
                self.current_pattern = new_idx;
            }
            BUTTON_ORDERLIST_SONGLENGTH_PLUS => {
                let last = *self.orders.last().unwrap_or(&0);
                self.orders.push(last);
            }
            BUTTON_ORDERLIST_SONGLENGTH_MINUS => {
                if self.orders.len() > 1 {
                    self.orders.pop();
                    self.current_order = self.current_order.min(self.orders.len() - 1);
                    self.repeat_pos = self.repeat_pos.min(self.orders.len() - 1);
                }
            }
            BUTTON_ORDERLIST_REPEAT_PLUS => {
                if self.repeat_pos + 1 < self.orders.len() {
                    self.repeat_pos += 1;
                }
            }
            BUTTON_ORDERLIST_REPEAT_MINUS => {
                self.repeat_pos = self.repeat_pos.saturating_sub(1);
            }
            BUTTON_INSTRUMENTS_PLUS => {
                if self.selected_instrument + 1 < self.instruments.len() {
                    self.selected_instrument += 1;
                    self.selected_sample = 0;
                }
            }
            BUTTON_INSTRUMENTS_MINUS => {
                if self.selected_instrument > 0 {
                    self.selected_instrument -= 1;
                    self.selected_sample = 0;
                }
            }
            MAINMENU_INSEDIT => return self.open_dialog(IDD_INSTRUMENT_EDITOR),
            MAINMENU_SMPEDIT => return self.open_dialog(IDD_SAMPLE_EDITOR),
            MAINMENU_TRANSPOSE => return self.open_dialog(IDD_TRANSPOSE),
            BUTTON_SAMPLES_INVOKEHDRECORDER => return self.open_dialog(IDD_HD_RECORDER),
            MAINMENU_ZAP => return self.open_dialog(IDD_ZAP),
            MAINMENU_CONFIG => return self.open_dialog(IDD_CONFIG),
            MAINMENU_ABOUT => return self.open_dialog(IDD_ABOUT),
            IDM_PREFERENCES => return self.open_dialog(IDD_PROPERTIES),
            IDM_FULLSCREEN => {
                self.fullscreen = !self.fullscreen;
                self.events
                    .push(MilkyTrackerEvent::FullscreenToggled(self.fullscreen));
            }
            MAINMENU_SAVE | MAINMENU_SAVEAS => {
                self.events.push(MilkyTrackerEvent::SavedModule(format!(
                    "{}.xm",
                    self.song_title
                )));
            }
            BUTTON_APP_EXIT => {
                self.transport = TransportState::Stopped;
                self.closed = true;
            }
            _ => return false,
        }
        self.sync_main_controls();
        true
    }

    pub fn dialog_command(&mut self, ctrl_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match res_id {
            IDD_PROPERTIES => match ctrl_id {
                IDC_CHECK_ENABLE_MIDI
                | IDC_CHECK_SAVESETTINGS
                | IDC_CHECK_RECORD_VELOCITY => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, ctrl_id);
                    }
                    true
                }
                IDOK | IDC_BUTTON_OK => {
                    if let Some(dlg) = &self.active_dialog {
                        self.midi_prefs.enable_midi = is_checked(dlg, IDC_CHECK_ENABLE_MIDI);
                        self.midi_prefs.save_settings = is_checked(dlg, IDC_CHECK_SAVESETTINGS);
                        self.midi_prefs.record_velocity = is_checked(dlg, IDC_CHECK_RECORD_VELOCITY);
                    }
                    self.close_dialog();
                    true
                }
                IDCANCEL | IDC_BUTTON_CANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_INSTRUMENT_EDITOR => match ctrl_id {
                CHECKBOX_ENVELOPE_ON | CHECKBOX_ENVELOPE_SUSTAIN | CHECKBOX_ENVELOPE_LOOP => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, ctrl_id);
                        if let Some(ins) = self.instruments.get_mut(self.selected_instrument) {
                            ins.volume_env_on = is_checked(dlg, CHECKBOX_ENVELOPE_ON);
                            ins.volume_env_sustain = is_checked(dlg, CHECKBOX_ENVELOPE_SUSTAIN);
                            ins.volume_env_loop = is_checked(dlg, CHECKBOX_ENVELOPE_LOOP);
                        }
                    }
                    true
                }
                BUTTON_INSTRUMENTEDITOR_CLEAR => {
                    if let Some(ins) = self.instruments.get_mut(self.selected_instrument) {
                        ins.name.clear();
                        ins.samples.clear();
                    }
                    self.sync_main_controls();
                    true
                }
                BUTTON_INSTRUMENTEDITOR_EXIT | IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_SAMPLE_EDITOR => match ctrl_id {
                BUTTON_SAMPLE_EDIT_CLEAR => {
                    if let Some(ins) = self.instruments.get_mut(self.selected_instrument) {
                        if let Some(smp) = ins.samples.get_mut(self.selected_sample) {
                            smp.length = 0;
                        }
                    }
                    true
                }
                BUTTON_SAMPLEEDITOR_EXIT | IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_TRANSPOSE => match ctrl_id {
                IDC_TRANSPOSE_SCOPE_TRACK => {
                    self.transpose_scope = TransposeScope::Track;
                    true
                }
                IDC_TRANSPOSE_SCOPE_PATTERN => {
                    self.transpose_scope = TransposeScope::Pattern;
                    true
                }
                IDC_TRANSPOSE_SCOPE_SONG => {
                    self.transpose_scope = TransposeScope::Song;
                    true
                }
                IDC_TRANSPOSE_ALL_INS => {
                    self.transpose_all_instruments = !self.transpose_all_instruments;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_TRANSPOSE_ALL_INS, self.transpose_all_instruments);
                    }
                    true
                }
                IDC_TRANSPOSE_NOTE_UP => {
                    self.transpose_current_pattern(1);
                    true
                }
                IDC_TRANSPOSE_NOTE_DN => {
                    self.transpose_current_pattern(-1);
                    true
                }
                IDC_TRANSPOSE_OCT_UP => {
                    self.transpose_current_pattern(12);
                    true
                }
                IDC_TRANSPOSE_OCT_DN => {
                    self.transpose_current_pattern(-12);
                    true
                }
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_HD_RECORDER => match ctrl_id {
                IDC_HDREC_START | IDOK => {
                    let filename = self
                        .active_dialog
                        .as_ref()
                        .and_then(|d| d.get_dlg_item_text(IDC_HDREC_OUTPUT_EDIT))
                        .unwrap_or("Untitled.wav")
                        .to_string();
                    self.events.push(MilkyTrackerEvent::ExportedWav(filename));
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_ZAP => match ctrl_id {
                IDC_ZAP_ALL => {
                    let chs = self.patterns[0].num_channels;
                    self.patterns = vec![TrackerPattern::new(64, chs)];
                    self.orders = vec![0];
                    self.current_order = 0;
                    self.current_pattern = 0;
                    self.cursor_row = 0;
                    self.instruments.clear();
                    self.selected_instrument = 0;
                    self.events.push(MilkyTrackerEvent::Zapped("all"));
                    self.close_dialog();
                    self.sync_main_controls();
                    true
                }
                IDC_ZAP_PATTERNS | IDC_ZAP_SONG => {
                    let chs = self.patterns[0].num_channels;
                    self.patterns = vec![TrackerPattern::new(64, chs)];
                    self.orders = vec![0];
                    self.current_order = 0;
                    self.current_pattern = 0;
                    self.cursor_row = 0;
                    self.events.push(MilkyTrackerEvent::Zapped("patterns"));
                    self.close_dialog();
                    self.sync_main_controls();
                    true
                }
                IDC_ZAP_INSTRUMENTS => {
                    self.instruments.clear();
                    self.selected_instrument = 0;
                    self.events.push(MilkyTrackerEvent::Zapped("instruments"));
                    self.close_dialog();
                    self.sync_main_controls();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_CONFIG => match ctrl_id {
                IDC_CFG_FOLLOW_SONG | IDC_CFG_WRAP_CURSOR | IDC_CFG_INTERPOLATION | IDC_CFG_FT2_EDIT_MODE => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, ctrl_id);
                    }
                    true
                }
                IDOK => {
                    if let Some(dlg) = &self.active_dialog {
                        self.follow_song = is_checked(dlg, IDC_CFG_FOLLOW_SONG);
                        self.wrap_cursor = is_checked(dlg, IDC_CFG_WRAP_CURSOR);
                    }
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_ABOUT => match ctrl_id {
                BUTTON_ABOUT_FOLLOWSONG | BUTTON_ABOUT_PROSPECTIVE | BUTTON_ABOUT_WRAPCURSOR => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, ctrl_id);
                        self.follow_song = is_checked(dlg, BUTTON_ABOUT_FOLLOWSONG);
                        self.prospective_mode = is_checked(dlg, BUTTON_ABOUT_PROSPECTIVE);
                        self.wrap_cursor = is_checked(dlg, BUTTON_ABOUT_WRAPCURSOR);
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

    pub fn wm_notify(&mut self, control_id: u32, code: u32, item_index: u32) -> bool {
        match (control_id, code) {
            (LISTBOX_ORDERLIST, LBN_SELCHANGE | NM_CLICK | NM_DBLCLK) => {
                let idx = item_index as usize;
                if idx < self.orders.len() {
                    self.current_order = idx;
                    self.current_pattern = self.orders[idx] as usize;
                    self.sync_main_controls();
                    return true;
                }
                false
            }
            (LISTBOX_INSTRUMENTS, LBN_SELCHANGE | NM_CLICK | NM_DBLCLK) => {
                let idx = item_index as usize;
                if idx < self.instruments.len() {
                    self.selected_instrument = idx;
                    self.selected_sample = 0;
                    self.sync_main_controls();
                    return true;
                }
                false
            }
            (LISTBOX_SAMPLES, LBN_SELCHANGE | NM_CLICK) => {
                let idx = item_index as usize;
                if let Some(ins) = self.instruments.get(self.selected_instrument) {
                    if idx < ins.samples.len() {
                        self.selected_sample = idx;
                        self.sync_main_controls();
                        return true;
                    }
                }
                false
            }
            (SCOPES_CONTROL, NM_CLICK) => {
                let ch = item_index as usize;
                if ch < self.channel_muted.len() {
                    self.channel_muted[ch] = !self.channel_muted[ch];
                    self.sync_main_controls();
                    return true;
                }
                false
            }
            _ => false,
        }
    }

    pub fn wm_size(&mut self, width: u32, height: u32) -> bool {
        let w = width as i32;
        let h = height as i32;
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };

        let tab_h = 20;
        let scope_y = 166.min((h - 48).max(40));
        let scope_h = 22;
        let pat_y = scope_y + scope_h + 2;
        let pat_h = (h - pat_y - 4).max(24);

        for c in &mut self.main_window.children {
            match c.control_id {
                TABHEADER_CONTROL => {
                    c.rect = PxRect { x: 2, y: 2, w: (w - 4).max(16), h: tab_h };
                }
                SCOPES_CONTROL => {
                    c.rect = PxRect {
                        x: 2,
                        y: scope_y,
                        w: (w - 140).max(80),
                        h: scope_h,
                    };
                }
                PEAKLEVEL_CONTROL => {
                    c.rect = PxRect {
                        x: (w - 136).max(84),
                        y: scope_y,
                        w: 70,
                        h: scope_h,
                    };
                }
                STATICTEXT_ABOUT_TIME => {
                    c.rect = PxRect {
                        x: (w - 62).max(158),
                        y: scope_y + 4,
                        w: 58,
                        h: 14,
                    };
                }
                PATTERN_EDITOR => {
                    c.rect = PxRect {
                        x: 2,
                        y: pat_y,
                        w: (w - 4).max(80),
                        h: pat_h,
                    };
                }
                _ => {}
            }
        }
        true
    }

    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        for acc in ACCEL_TABLE {
            if acc.virt == virt && acc.key == key {
                self.wm_command(acc.cmd as u32);
                return Some(acc.cmd);
            }
        }
        None
    }

    pub fn enter_note(&mut self, note: u8) -> bool {
        if !self.edit_mode {
            return false;
        }
        let ins_id = (self.selected_instrument + 1).min(128) as u8;
        let row = self.cursor_row;
        let ch = self.cursor_channel;
        let add = self.pattern_add as u16;
        let wrap = self.wrap_cursor;
        let pat = self.current_pattern_mut();
        if let Some(cell) = pat.cell_mut(row, ch) {
            cell.note = note;
            cell.instrument = ins_id;
            let next = row + add;
            self.cursor_row = if wrap {
                next % pat.num_rows
            } else {
                next.min(pat.num_rows - 1)
            };
            self.sync_main_controls();
            return true;
        }
        false
    }

    pub fn transpose_current_pattern(&mut self, semitones: i8) {
        let pat = self.current_pattern_mut();
        for cell in &mut pat.cells {
            if cell.note >= 1 && cell.note <= 96 {
                let shifted = (cell.note as i16) + (semitones as i16);
                cell.note = shifted.clamp(1, 96) as u8;
            }
        }
        self.events.push(MilkyTrackerEvent::Transposed(semitones));
    }

    pub fn tick_playback(&mut self) {
        if self.transport == TransportState::Stopped {
            return;
        }
        let rows = self.current_pattern_ref().num_rows;
        if self.cursor_row + 1 < rows {
            self.cursor_row += 1;
        } else {
            self.cursor_row = 0;
            if self.transport == TransportState::PlayingSong
                || self.transport == TransportState::PlayingPosition
            {
                if self.current_order + 1 < self.orders.len() {
                    self.current_order += 1;
                } else {
                    self.current_order = self.repeat_pos.min(self.orders.len() - 1);
                }
                self.current_pattern = self.orders[self.current_order] as usize;
            }
        }
        self.sync_main_controls();
    }

    fn sync_main_controls(&mut self) {
        let pat = &self.patterns[self.current_pattern];
        let pat_rows = pat.num_rows;
        let pat_ch = pat.num_channels;
        let active_ch = self.channel_muted.iter().filter(|m| !**m).count();

        self.main_window.title = format!("MilkyTracker - {}.xm", self.song_title);
        self.main_window
            .set_dlg_item_text(LISTBOX_SONGTITLE, self.song_title.clone());
        self.main_window.set_dlg_item_text(
            LISTBOX_ORDERLIST,
            format!("{:02X}:{:02X}", self.current_order, self.orders[self.current_order]),
        );
        self.main_window.set_dlg_item_text(
            STATICTEXT_ORDERLIST_SONGLENGTH,
            format!("Len {:02X}", self.orders.len()),
        );
        self.main_window.set_dlg_item_text(
            STATICTEXT_ORDERLIST_REPEAT,
            format!("Rep {:02X}", self.repeat_pos),
        );
        self.main_window
            .set_dlg_item_text(STATICTEXT_SPEED_BPM, format!("BPM {}", self.bpm));
        self.main_window
            .set_dlg_item_text(STATICTEXT_SPEED_SPEED, format!("Spd {:02}", self.speed));
        self.main_window
            .set_dlg_item_text(STATICTEXT_SPEED_PATTERNADD, format!("Add {:02}", self.pattern_add));
        self.main_window
            .set_dlg_item_text(STATICTEXT_SPEED_OCTAVE, format!("Oct {:02}", self.octave));
        self.main_window.set_dlg_item_text(
            STATICTEXT_PATTERN_INDEX,
            format!("Pat {:02X}", self.current_pattern),
        );
        self.main_window
            .set_dlg_item_text(STATICTEXT_PATTERN_LENGTH, format!("Len {:02}", pat_rows));
        self.main_window.set_dlg_item_text(
            SCOPES_CONTROL,
            format!("Scopes: {}/{} ch active", active_ch, pat_ch),
        );
        self.main_window.set_dlg_item_text(
            PATTERN_EDITOR,
            format!(
                "Pattern {:02X} (row {:02X}/{:02X}, {} ch)",
                self.current_pattern, self.cursor_row, pat_rows, pat_ch
            ),
        );

        let ins_label = self
            .instruments
            .get(self.selected_instrument)
            .map(|i| format!("{:02X} {}", self.selected_instrument + 1, i.name))
            .unwrap_or_else(|| "01 (empty)".to_string());
        self.main_window
            .set_dlg_item_text(LISTBOX_INSTRUMENTS, ins_label);

        let smp_label = self
            .instruments
            .get(self.selected_instrument)
            .and_then(|i| i.samples.get(self.selected_sample))
            .map(|s| format!("{:02X} {}", self.selected_sample, s.name))
            .unwrap_or_else(|| "00 (no sample)".to_string());
        self.main_window
            .set_dlg_item_text(LISTBOX_SAMPLES, smp_label);
    }

    /// Renders either the active modal dialog or the live MilkyTracker window with
    /// pattern editor hex rows to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let mut buf = self
            .main_window
            .render_rgba32(width, height, [0x22, 0x2A, 0x38, 0xFF]);

        // Overlay MilkyTracker's dark pattern editor grid inside PATTERN_EDITOR.
        if let Some(pat_ctrl) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == PATTERN_EDITOR)
        {
            let r = pat_ctrl.rect;
            let w = width as usize;
            let h = height as usize;
            fill_rgba_rect(&mut buf, w, h, r, [0x10, 0x16, 0x22, 0xFF]);

            let pat = self.current_pattern_ref();
            let row_h = 13i32;
            let visible_rows = ((r.h - 6) / row_h).max(0) as u16;
            let start_row = self.cursor_row.saturating_sub(visible_rows / 2);
            let max_ch = (pat.num_channels as usize).min(4);

            for i in 0..visible_rows {
                let row = start_row + i;
                if row >= pat.num_rows {
                    break;
                }
                let py = r.y + 3 + (i as i32) * row_h;
                if row == self.cursor_row {
                    let bar_col = if self.edit_mode {
                        [0x5C, 0x1F, 0x1F, 0xFF]
                    } else {
                        [0x28, 0x3C, 0x5C, 0xFF]
                    };
                    fill_rgba_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: r.x + 2,
                            y: py,
                            w: (r.w - 4).max(0),
                            h: row_h,
                        },
                        bar_col,
                    );
                }
                let mut line = format!("{:02X} |", row);
                for ch in 0..max_ch {
                    if let Some(cell) = pat.cell(row, ch as u8) {
                        line.push(' ');
                        line.push_str(&cell.format_cell());
                        line.push_str(" |");
                    }
                }
                let text_col = if row % 4 == 0 {
                    [0xFF, 0xE8, 0x78, 0xFF]
                } else {
                    [0xD8, 0xE2, 0xF0, 0xFF]
                };
                draw_text_rgba32(
                    &mut buf,
                    w,
                    r.x + 4,
                    py + 1,
                    &line,
                    text_col,
                    TextStyle::regular(10.0),
                    r.x + r.w - 4,
                );
            }
        }

        buf
    }
}

impl Default for MilkyTrackerRecomp {
    fn default() -> Self {
        Self::new()
    }
}

fn set_checked(dlg: &mut RecompDialogTree, control_id: u32, checked: bool) {
    if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = checked;
    }
}

fn toggle_checked(dlg: &mut RecompDialogTree, control_id: u32) {
    if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == control_id) {
        c.checked = !c.checked;
    }
}

fn is_checked(dlg: &RecompDialogTree, control_id: u32) -> bool {
    dlg.children
        .iter()
        .find(|c| c.control_id == control_id)
        .map(|c| c.checked)
        .unwrap_or(false)
}

fn fill_rgba_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let idx = row + x * 4;
            buf[idx..idx + 4].copy_from_slice(&col);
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
    fn dialog_control_menu_and_accel_counts_match_specs() {
        assert_eq!(ALL_DIALOGS.len(), 9);
        assert_eq!(DIALOG_PROPERTIES.res_id, 102);
        assert_eq!(DIALOG_PROPERTIES.cx, 173);
        assert_eq!(DIALOG_PROPERTIES.cy, 149);
        assert_eq!(DIALOG_PROPERTIES.controls.len(), 14);
        assert_eq!(DIALOG_MAIN.controls.len(), 58);

        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 149);

        assert_eq!(MAIN_MENU.len(), 5);
        assert_eq!(count_menu_items(MAIN_MENU), 31);
        assert_eq!(SYSTEM_MENU.len(), 4);
        assert_eq!(ACCEL_TABLE.len(), 16);
    }

    #[test]
    fn hwnd_creation_order_matches_dlgtemplate_exactly() {
        let mut app = MilkyTrackerRecomp::new();
        assert_eq!(app.main_window.dialog_res_id, IDD_MAIN);
        assert_eq!(app.main_window.children.len(), DIALOG_MAIN.controls.len());
        for (i, (hwnd, ctrl)) in app
            .main_window
            .children
            .iter()
            .zip(DIALOG_MAIN.controls.iter())
            .enumerate()
        {
            assert_eq!(hwnd.hwnd, MilkyTrackerRecomp::MAIN_BASE_HWND + 1 + i as u32);
            assert_eq!(hwnd.control_id, ctrl.id);
            assert_eq!(hwnd.class_name, ctrl.class_name);
        }

        for spec in ALL_DIALOGS {
            assert!(app.open_dialog(spec.res_id));
            let dlg = app.active_dialog.as_ref().expect("active dialog");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(
                    hwnd.hwnd,
                    MilkyTrackerRecomp::DIALOG_BASE_HWND + 1 + i as u32
                );
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn live_transport_tempo_pattern_and_note_editing() {
        let mut app = MilkyTrackerRecomp::new();
        assert_eq!(app.transport, TransportState::Stopped);
        assert_eq!(app.bpm, 125);
        assert_eq!(app.speed, 6);

        // Start playback via F5 accelerator and step rows.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0074),
            Some(MAINMENU_PLAY_SONG as u16)
        );
        assert_eq!(app.transport, TransportState::PlayingSong);
        app.tick_playback();
        assert_eq!(app.cursor_row, 1);

        // Stop playback via Escape accelerator.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x001B),
            Some(MAINMENU_STOP as u16)
        );
        assert_eq!(app.transport, TransportState::Stopped);

        // Adjust BPM, Speed, Octave, Pattern Size, and Channels.
        assert!(app.wm_command(BUTTON_BPM_PLUS));
        assert_eq!(app.bpm, 126);
        assert_eq!(
            app.main_window.get_dlg_item_text(STATICTEXT_SPEED_BPM),
            Some("BPM 126")
        );
        assert!(app.wm_command(BUTTON_SPEED_MINUS));
        assert_eq!(app.speed, 5);
        assert!(app.wm_command(BUTTON_OCTAVE_PLUS));
        assert_eq!(app.octave, 5);
        assert!(app.wm_command(BUTTON_MENU_ITEM_ADDCHANNELS));
        assert_eq!(app.current_pattern_ref().num_channels, 10);

        // Enable record mode via Space and enter a note.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0020),
            Some(MAINMENU_EDIT as u16)
        );
        assert!(app.edit_mode);
        app.cursor_row = 2;
        app.cursor_channel = 0;
        assert!(app.enter_note(61)); // C-5
        assert_eq!(app.cursor_row, 3);
        let cell = app.current_pattern_ref().cell(2, 0).expect("cell");
        assert_eq!(cell.format_note(), "C-5");
        assert_eq!(cell.instrument, 1);

        // Expand and shrink pattern rows.
        assert!(app.wm_command(BUTTON_PATTERN_EXPAND));
        assert_eq!(app.current_pattern_ref().num_rows, 128);
        assert!(app.wm_command(BUTTON_PATTERN_SHRINK));
        assert_eq!(app.current_pattern_ref().num_rows, 64);
    }

    #[test]
    fn live_orderlist_instrument_list_and_wm_notify_dispatch() {
        let mut app = MilkyTrackerRecomp::new();
        assert_eq!(app.orders, vec![0, 1, 0, 2]);

        assert!(app.wm_notify(LISTBOX_ORDERLIST, LBN_SELCHANGE, 1));
        assert_eq!(app.current_order, 1);
        assert_eq!(app.current_pattern, 1);

        assert!(app.wm_command(BUTTON_ORDERLIST_CLNENTRY));
        assert_eq!(app.orders.len(), 5);
        assert_eq!(app.current_order, 2);
        assert_eq!(app.current_pattern, 3);

        assert!(app.wm_notify(LISTBOX_INSTRUMENTS, LBN_SELCHANGE, 2));
        assert_eq!(app.selected_instrument, 2);
        assert_eq!(
            app.main_window.get_dlg_item_text(LISTBOX_INSTRUMENTS),
            Some("03 Kick 909")
        );

        // Mute channel 0 via scope click notification.
        assert!(app.wm_notify(SCOPES_CONTROL, NM_CLICK, 0));
        assert!(app.channel_muted[0]);
        assert!(app
            .main_window
            .get_dlg_item_text(SCOPES_CONTROL)
            .unwrap()
            .contains("7/8"));
    }

    #[test]
    fn modal_dialogs_preferences_transpose_hd_recorder_and_zap() {
        let mut app = MilkyTrackerRecomp::new();

        // Win32 Preferences dialog via WM_SYSCOMMAND IDM_PREFERENCES.
        assert!(app.dispatch_message(WM_SYSCOMMAND, IDM_PREFERENCES, 0));
        assert_eq!(
            app.active_dialog.as_ref().map(|d| d.dialog_res_id),
            Some(IDD_PROPERTIES)
        );
        assert!(app.dispatch_message(WM_COMMAND, IDC_CHECK_ENABLE_MIDI, 0));
        assert!(app.dispatch_message(WM_COMMAND, IDOK, 0));
        assert!(app.active_dialog.is_none());
        assert!(app.midi_prefs.enable_midi);

        // Transpose dialog shifts notes up by +1 semitone.
        let before_note = app.current_pattern_ref().cell(0, 0).unwrap().note;
        assert!(app.wm_command(MAINMENU_TRANSPOSE));
        assert!(app.dialog_command(IDC_TRANSPOSE_NOTE_UP));
        assert!(app.dialog_command(IDOK));
        assert_eq!(
            app.current_pattern_ref().cell(0, 0).unwrap().note,
            before_note + 1
        );

        // HD Recorder WAV export.
        assert!(app.wm_command(BUTTON_SAMPLES_INVOKEHDRECORDER));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_HDREC_OUTPUT_EDIT, "track01.wav");
        assert!(app.dialog_command(IDC_HDREC_START));
        assert!(app
            .events
            .contains(&MilkyTrackerEvent::ExportedWav("track01.wav".to_string())));

        // Zap patterns resets orders and patterns.
        assert!(app.wm_command(MAINMENU_ZAP));
        assert!(app.dialog_command(IDC_ZAP_PATTERNS));
        assert_eq!(app.orders, vec![0]);
        assert_eq!(app.patterns.len(), 1);
    }

    #[test]
    fn wm_size_layout_and_render_rgba32() {
        let mut app = MilkyTrackerRecomp::new();
        let lparam = (540u32 << 16) | 800u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 800);
        assert_eq!(app.main_window.client_size.h, 540);

        let pat_ctrl = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == PATTERN_EDITOR)
            .expect("pattern editor");
        assert_eq!(pat_ctrl.rect.w, 796);
        assert!(pat_ctrl.rect.h > 300);

        let rgba = app.render_rgba32(800, 540);
        assert_eq!(rgba.len(), 800 * 540 * 4);
        assert!(rgba.chunks_exact(4).any(|px| px == [0x10, 0x16, 0x22, 0xFF]));

        // Render modal Preferences dialog.
        assert!(app.open_dialog(IDD_PROPERTIES));
        let dlg_rgba = app.render_rgba32(320, 260);
        assert_eq!(dlg_rgba.len(), 320 * 260 * 4);
        assert!(dlg_rgba
            .chunks_exact(4)
            .any(|px| px != [0xD4, 0xD0, 0xC8, 0xFF]));
    }
}
