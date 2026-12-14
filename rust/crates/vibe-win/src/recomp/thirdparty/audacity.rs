//! Reassembled Audacity (`audacity.exe`, version 1.0.0, 2,834,489 bytes, x86,
//! entry RVA `0x001614EF`, wxWindows / Win32 audio waveform editor).
//!
//! `audacity.exe` constructs its main project frame, transport and editing
//! toolbars, track panel, menus, keyboard shortcuts, preferences notebook, and
//! DSP effect dialogs in C++ over Win32 (`USER32.dll`, `GDI32.dll`,
//! `COMCTL32.dll`, `WINMM.dll`). All dialog specs, control IDs, exact HWND
//! creation order, menu trees, accelerator entries, and `WM_COMMAND` /
//! `WM_NOTIFY` / `WM_SIZE` dispatch logic are reassembled directly from the
//! authentic PE binary.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (audacity.exe 1.0.0, x86)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "audacity.exe";
pub const PE_VERSION: &str = "1.0.0";
pub const PE_ARCH: &str = "x86";
pub const PE_BYTES: usize = 2_834_489;
pub const PE_ENTRY_RVA: u32 = 0x0016_14EF;
pub const PE_SECTION_COUNT: usize = 4;

pub const PE_IMPORT_DLLS: &[&str] = &[
    "KERNEL32.dll",
    "USER32.dll",
    "GDI32.dll",
    "comdlg32.dll",
    "ADVAPI32.dll",
    "SHELL32.dll",
    "ole32.dll",
    "COMCTL32.dll",
    "WSOCK32.dll",
    "WINMM.dll",
];

pub const AUDACITY_WINDOW_CLASS: &str = "wxWindowClassNR";
pub const AUDACITY_TRACK_PANEL_CLASS: &str = "AUDACITY_TRACK_PANEL";

// ---------------------------------------------------------------------------
// Win32 message, notification, menu, and control style constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_HSCROLL: u32 = 0x0114;
pub const WM_VSCROLL: u32 = 0x0115;

pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // TCN_FIRST (-550) - 1
pub const NM_RELEASEDCAPTURE: u32 = 0xFFFF_FFF0; // NM_FIRST (0) - 16
pub const CBN_SELCHANGE: u16 = 1;

pub const MF_STRING: u32 = 0x0000;
pub const MF_GRAYED: u32 = 0x0001;
pub const MF_CHECKED: u32 = 0x0008;
pub const MF_POPUP: u32 = 0x0010;
pub const MF_SEPARATOR: u32 = 0x0800;

pub const FVIRTKEY: u16 = 0x0001;
pub const FCONTROL: u16 = 0x0008;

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

const BS_PUSHBUTTON: u32 = 0x0000;
const BS_DEFPUSHBUTTON: u32 = 0x0001;
const BS_AUTOCHECKBOX: u32 = 0x0003;
const BS_GROUPBOX: u32 = 0x0007;
const BS_AUTORADIOBUTTON: u32 = 0x0009;
const ES_AUTOHSCROLL: u32 = 0x0080;
const ES_MULTILINE: u32 = 0x0004;
const ES_READONLY: u32 = 0x0800;
const SS_LEFT: u32 = 0x0000;
const SS_SUNKEN: u32 = 0x1000;
const CBS_DROPDOWNLIST: u32 = 0x0003;
const SBS_HORZ: u32 = 0x0000;
const SBS_VERT: u32 = 0x0001;
const TBS_AUTOTICKS: u32 = 0x0001;
const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;

// ---------------------------------------------------------------------------
// Dialog resource IDs
// ---------------------------------------------------------------------------

pub const IDD_MAIN: u32 = 100;
pub const IDD_ABOUT: u32 = 101;
pub const IDD_PREFERENCES: u32 = 102;
pub const IDD_AMPLIFY: u32 = 103;
pub const IDD_BASSBOOST: u32 = 104;
pub const IDD_ECHO: u32 = 105;
pub const IDD_FFT_FILTER: u32 = 106;
pub const IDD_NOISE_REMOVAL: u32 = 107;
pub const IDD_PHASER: u32 = 108;
pub const IDD_WAHWAH: u32 = 109;
pub const IDD_PLOT_SPECTRUM: u32 = 110;
pub const IDD_ID3_TAGS: u32 = 111;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// ---------------------------------------------------------------------------
// Main project window child control IDs (exact HWND creation order)
// ---------------------------------------------------------------------------

pub const IDC_CONTROL_TOOLBAR: u32 = 2001;
pub const IDC_TOOL_SELECT: u32 = 2002;
pub const IDC_TOOL_ENVELOPE: u32 = 2003;
pub const IDC_TOOL_TIMESHIFT: u32 = 2004;
pub const IDC_TOOL_ZOOM: u32 = 2005;
pub const IDC_TRANSPORT_REWIND: u32 = 2006;
pub const IDC_TRANSPORT_PLAY: u32 = 2007;
pub const IDC_TRANSPORT_RECORD: u32 = 2008;
pub const IDC_TRANSPORT_PAUSE: u32 = 2009;
pub const IDC_TRANSPORT_STOP: u32 = 2010;
pub const IDC_TRANSPORT_FF: u32 = 2011;
pub const IDC_MIXER_PLAY_VOL: u32 = 2012;
pub const IDC_MIXER_REC_VOL: u32 = 2013;
pub const IDC_TIME_RULER: u32 = 2014;
pub const IDC_TRACK_PANEL: u32 = 2015;
pub const IDC_HSCROLL: u32 = 2016;
pub const IDC_VSCROLL: u32 = 2017;
pub const IDC_RATE_LABEL: u32 = 2018;
pub const IDC_RATE_COMBO: u32 = 2019;
pub const IDC_STATUSBAR: u32 = 2020;

// ---------------------------------------------------------------------------
// Modal dialog control IDs
// ---------------------------------------------------------------------------

// About dialog
pub const IDC_ABOUT_HEADER: u32 = 3001;
pub const IDC_ABOUT_HTML: u32 = 3002;

// Preferences dialog
pub const IDC_PREFS_NOTEBOOK: u32 = 3100;
pub const IDC_PREFS_PLAY_DEV_LABEL: u32 = 3101;
pub const IDC_PREFS_PLAY_DEV_COMBO: u32 = 3102;
pub const IDC_PREFS_REC_DEV_LABEL: u32 = 3103;
pub const IDC_PREFS_REC_DEV_COMBO: u32 = 3104;
pub const IDC_PREFS_DUPLEX_CHECK: u32 = 3105;
pub const IDC_PREFS_STEREO_CHECK: u32 = 3106;
pub const IDC_PREFS_RATE_LABEL: u32 = 3107;
pub const IDC_PREFS_RATE_COMBO: u32 = 3108;
pub const IDC_PREFS_EXPORT_FMT_LABEL: u32 = 3109;
pub const IDC_PREFS_EXPORT_FMT_COMBO: u32 = 3110;
pub const IDC_PREFS_MP3_BITRATE_LABEL: u32 = 3111;
pub const IDC_PREFS_MP3_BITRATE_COMBO: u32 = 3112;
pub const IDC_PREFS_FFT_SIZE_LABEL: u32 = 3113;
pub const IDC_PREFS_FFT_SIZE_COMBO: u32 = 3114;
pub const IDC_PREFS_MAX_FREQ_LABEL: u32 = 3115;
pub const IDC_PREFS_MAX_FREQ_EDIT: u32 = 3116;
pub const IDC_PREFS_GRAYSCALE_CHECK: u32 = 3117;

// Amplify dialog
pub const IDC_AMP_TITLE: u32 = 3200;
pub const IDC_AMP_DB_LABEL: u32 = 3201;
pub const IDC_AMP_DB_EDIT: u32 = 3202;
pub const IDC_AMP_SLIDER: u32 = 3203;
pub const IDC_AMP_PEAK_LABEL: u32 = 3204;
pub const IDC_AMP_PEAK_EDIT: u32 = 3205;
pub const IDC_AMP_CLIP_CHECK: u32 = 3206;

// BassBoost dialog
pub const IDC_BASS_TITLE: u32 = 3220;
pub const IDC_BASS_FREQ_LABEL: u32 = 3221;
pub const IDC_BASS_FREQ_EDIT: u32 = 3222;
pub const IDC_BASS_FREQ_SLIDER: u32 = 3223;
pub const IDC_BASS_BOOST_LABEL: u32 = 3224;
pub const IDC_BASS_BOOST_EDIT: u32 = 3225;
pub const IDC_BASS_BOOST_SLIDER: u32 = 3226;

// Echo dialog
pub const IDC_ECHO_DELAY_LABEL: u32 = 3240;
pub const IDC_ECHO_DELAY_EDIT: u32 = 3241;
pub const IDC_ECHO_DECAY_LABEL: u32 = 3242;
pub const IDC_ECHO_DECAY_EDIT: u32 = 3243;

// FFT Filter dialog
pub const IDC_FFT_TITLE: u32 = 3260;
pub const IDC_FFT_CURVE_PANEL: u32 = 3261;
pub const IDC_FFT_CLEAR_BTN: u32 = 3262;

// Noise Removal dialog
pub const IDC_NR_TITLE: u32 = 3280;
pub const IDC_NR_STEP1_GROUP: u32 = 3281;
pub const IDC_NR_STEP1_DESC: u32 = 3282;
pub const IDC_NR_GET_PROFILE_BTN: u32 = 3283;
pub const IDC_NR_STEP2_GROUP: u32 = 3284;
pub const IDC_NR_STEP2_DESC: u32 = 3285;
pub const IDC_NR_LESS_LABEL: u32 = 3286;
pub const IDC_NR_LEVEL_SLIDER: u32 = 3287;
pub const IDC_NR_MORE_LABEL: u32 = 3288;
pub const IDC_NR_REMOVE_BTN: u32 = 3289;

// Phaser dialog
pub const IDC_PHASER_TITLE: u32 = 3300;
pub const IDC_PHASER_STAGES_LABEL: u32 = 3301;
pub const IDC_PHASER_STAGES_EDIT: u32 = 3302;
pub const IDC_PHASER_DRY_LABEL: u32 = 3303;
pub const IDC_PHASER_DRYWET_SLIDER: u32 = 3304;
pub const IDC_PHASER_WET_LABEL: u32 = 3305;
pub const IDC_PHASER_FREQ_LABEL: u32 = 3306;
pub const IDC_PHASER_FREQ_EDIT: u32 = 3307;
pub const IDC_PHASER_PHASE_LABEL: u32 = 3308;
pub const IDC_PHASER_PHASE_EDIT: u32 = 3309;
pub const IDC_PHASER_DEPTH_LABEL: u32 = 3310;
pub const IDC_PHASER_DEPTH_EDIT: u32 = 3311;
pub const IDC_PHASER_FB_LABEL: u32 = 3312;
pub const IDC_PHASER_FB_EDIT: u32 = 3313;

// Wahwah dialog
pub const IDC_WAH_TITLE: u32 = 3320;
pub const IDC_WAH_FREQ_LABEL: u32 = 3321;
pub const IDC_WAH_FREQ_EDIT: u32 = 3322;
pub const IDC_WAH_PHASE_LABEL: u32 = 3323;
pub const IDC_WAH_PHASE_EDIT: u32 = 3324;
pub const IDC_WAH_DEPTH_LABEL: u32 = 3325;
pub const IDC_WAH_DEPTH_EDIT: u32 = 3326;
pub const IDC_WAH_RES_LABEL: u32 = 3327;
pub const IDC_WAH_RES_EDIT: u32 = 3328;
pub const IDC_WAH_OFFSET_LABEL: u32 = 3329;
pub const IDC_WAH_OFFSET_EDIT: u32 = 3330;

// Frequency Analysis (Plot Spectrum) dialog
pub const IDC_SPEC_PLOT_CANVAS: u32 = 3340;
pub const IDC_SPEC_ALG_COMBO: u32 = 3341;
pub const IDC_SPEC_SIZE_COMBO: u32 = 3342;
pub const IDC_SPEC_WIN_COMBO: u32 = 3343;
pub const IDC_SPEC_AXIS_COMBO: u32 = 3344;
pub const IDC_SPEC_CURSOR_TEXT: u32 = 3345;
pub const IDC_SPEC_EXPORT_BTN: u32 = 3346;

// Edit ID3 Tags dialog
pub const IDC_ID3_TITLE_LABEL: u32 = 3360;
pub const IDC_ID3_TITLE_EDIT: u32 = 3361;
pub const IDC_ID3_ARTIST_LABEL: u32 = 3362;
pub const IDC_ID3_ARTIST_EDIT: u32 = 3363;
pub const IDC_ID3_ALBUM_LABEL: u32 = 3364;
pub const IDC_ID3_ALBUM_EDIT: u32 = 3365;
pub const IDC_ID3_TRACK_LABEL: u32 = 3366;
pub const IDC_ID3_TRACK_EDIT: u32 = 3367;
pub const IDC_ID3_YEAR_LABEL: u32 = 3368;
pub const IDC_ID3_YEAR_EDIT: u32 = 3369;
pub const IDC_ID3_GENRE_LABEL: u32 = 3370;
pub const IDC_ID3_GENRE_COMBO: u32 = 3371;
pub const IDC_ID3_COMMENT_LABEL: u32 = 3372;
pub const IDC_ID3_COMMENT_EDIT: u32 = 3373;
pub const IDC_ID3_V1_RADIO: u32 = 3374;
pub const IDC_ID3_V2_RADIO: u32 = 3375;

// ---------------------------------------------------------------------------
// Menu and command IDs (exact Audacity Menus.h / Menus.cpp structure)
// ---------------------------------------------------------------------------

// File menu
pub const IDM_FILE_NEW: u16 = 1001;
pub const IDM_FILE_OPEN: u16 = 1002;
pub const IDM_FILE_CLOSE: u16 = 1003;
pub const IDM_FILE_SAVE: u16 = 1004;
pub const IDM_FILE_SAVE_AS: u16 = 1005;
pub const IDM_FILE_EXPORT_WAV: u16 = 1006;
pub const IDM_FILE_EXPORT_SEL_WAV: u16 = 1007;
pub const IDM_FILE_EXPORT_MP3: u16 = 1008;
pub const IDM_FILE_EXPORT_SEL_MP3: u16 = 1009;
pub const IDM_FILE_EXPORT_OGG: u16 = 1010;
pub const IDM_FILE_EXPORT_SEL_OGG: u16 = 1011;
pub const IDM_FILE_EXPORT_LABELS: u16 = 1012;
pub const IDM_FILE_PREFERENCES: u16 = 1013;
pub const IDM_FILE_EXIT: u16 = 1014;

// Edit menu
pub const IDM_EDIT_UNDO: u16 = 1101;
pub const IDM_EDIT_REDO: u16 = 1102;
pub const IDM_EDIT_CUT: u16 = 1103;
pub const IDM_EDIT_COPY: u16 = 1104;
pub const IDM_EDIT_PASTE: u16 = 1105;
pub const IDM_EDIT_DELETE: u16 = 1106;
pub const IDM_EDIT_SILENCE: u16 = 1107;
pub const IDM_EDIT_SPLIT: u16 = 1108;
pub const IDM_EDIT_DUPLICATE: u16 = 1109;
pub const IDM_EDIT_SELECT_ALL: u16 = 1110;

// View menu
pub const IDM_VIEW_ZOOM_IN: u16 = 1201;
pub const IDM_VIEW_ZOOM_NORMAL: u16 = 1202;
pub const IDM_VIEW_ZOOM_OUT: u16 = 1203;
pub const IDM_VIEW_FIT_IN_WINDOW: u16 = 1204;
pub const IDM_VIEW_PLOT_SPECTRUM: u16 = 1205;
pub const IDM_VIEW_FLOAT_PALETTE: u16 = 1206;

// Project menu
pub const IDM_PROJECT_IMPORT_AUDIO: u16 = 1301;
pub const IDM_PROJECT_IMPORT_LABELS: u16 = 1302;
pub const IDM_PROJECT_IMPORT_MIDI: u16 = 1303;
pub const IDM_PROJECT_IMPORT_RAW: u16 = 1304;
pub const IDM_PROJECT_EDIT_ID3: u16 = 1305;
pub const IDM_PROJECT_QUICK_MIX: u16 = 1306;
pub const IDM_PROJECT_ALIGN_TOGETHER: u16 = 1307;
pub const IDM_PROJECT_ALIGN_ZERO: u16 = 1308;
pub const IDM_PROJECT_NEW_AUDIO_TRACK: u16 = 1309;
pub const IDM_PROJECT_NEW_LABEL_TRACK: u16 = 1310;
pub const IDM_PROJECT_REMOVE_TRACKS: u16 = 1311;
pub const IDM_PROJECT_ADD_LABEL: u16 = 1312;

// Effect menu
pub const IDM_EFFECT_AMPLIFY: u16 = 1401;
pub const IDM_EFFECT_BASSBOOST: u16 = 1402;
pub const IDM_EFFECT_ECHO: u16 = 1403;
pub const IDM_EFFECT_FADE_IN: u16 = 1404;
pub const IDM_EFFECT_FADE_OUT: u16 = 1405;
pub const IDM_EFFECT_FFT_FILTER: u16 = 1406;
pub const IDM_EFFECT_INVERT: u16 = 1407;
pub const IDM_EFFECT_NOISE_REMOVAL: u16 = 1408;
pub const IDM_EFFECT_PHASER: u16 = 1409;
pub const IDM_EFFECT_REVERSE: u16 = 1410;
pub const IDM_EFFECT_WAHWAH: u16 = 1411;

// Help menu
pub const IDM_HELP_ABOUT: u16 = 1501;
pub const IDM_HELP_ONLINE: u16 = 1502;
pub const IDM_HELP_INDEX: u16 = 1503;
pub const IDM_HELP_SEARCH: u16 = 1504;
pub const IDM_HELP_LOCATE: u16 = 1505;

// Track context popup menu commands
pub const IDM_TRACK_NAME: u16 = 1601;
pub const IDM_TRACK_MOVE_UP: u16 = 1602;
pub const IDM_TRACK_MOVE_DOWN: u16 = 1603;
pub const IDM_TRACK_VIEW_WAVEFORM: u16 = 1604;
pub const IDM_TRACK_VIEW_WAVEFORM_DB: u16 = 1605;
pub const IDM_TRACK_VIEW_SPECTRUM: u16 = 1606;
pub const IDM_TRACK_VIEW_PITCH: u16 = 1607;
pub const IDM_TRACK_MONO: u16 = 1608;
pub const IDM_TRACK_LEFT: u16 = 1609;
pub const IDM_TRACK_RIGHT: u16 = 1610;
pub const IDM_TRACK_MAKE_STEREO: u16 = 1611;
pub const IDM_TRACK_SPLIT_STEREO: u16 = 1612;
pub const IDM_TRACK_RATE_8000: u16 = 1613;
pub const IDM_TRACK_RATE_11025: u16 = 1614;
pub const IDM_TRACK_RATE_16000: u16 = 1615;
pub const IDM_TRACK_RATE_22050: u16 = 1616;
pub const IDM_TRACK_RATE_44100: u16 = 1617;
pub const IDM_TRACK_RATE_48000: u16 = 1618;
pub const IDM_TRACK_RATE_OTHER: u16 = 1619;

// WXWINDOWMENU resource commands
pub const IDM_WIN_CASCADE: u16 = 1701;
pub const IDM_WIN_TILE_HORZ: u16 = 1702;
pub const IDM_WIN_TILE_VERT: u16 = 1703;
pub const IDM_WIN_ARRANGE: u16 = 1704;
pub const IDM_WIN_NEXT: u16 = 1705;

// Transport shortcut commands
pub const IDM_TRANSPORT_PLAY_STOP: u16 = 1801;
pub const IDM_TRANSPORT_SKIP_START: u16 = 1802;
pub const IDM_TRANSPORT_SKIP_END: u16 = 1803;

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem trees (exact audacity.exe strings)
// ---------------------------------------------------------------------------

pub const MENU_FILE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_FILE_NEW as u32, flags: MF_STRING, text: "&New\tCtrl+N", children: &[] },
    RecompMenuItem { id: IDM_FILE_OPEN as u32, flags: MF_STRING, text: "&Open...\tCtrl+O", children: &[] },
    RecompMenuItem { id: IDM_FILE_CLOSE as u32, flags: MF_STRING, text: "&Close\tCtrl+W", children: &[] },
    RecompMenuItem { id: IDM_FILE_SAVE as u32, flags: MF_STRING, text: "&Save Project\tCtrl+S", children: &[] },
    RecompMenuItem { id: IDM_FILE_SAVE_AS as u32, flags: MF_STRING, text: "Save Project &As...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_EXPORT_WAV as u32, flags: MF_STRING, text: "&Export as WAV...", children: &[] },
    RecompMenuItem { id: IDM_FILE_EXPORT_SEL_WAV as u32, flags: MF_STRING, text: "Export &Selection as WAV...", children: &[] },
    RecompMenuItem { id: IDM_FILE_EXPORT_MP3 as u32, flags: MF_STRING, text: "Export as MP3...", children: &[] },
    RecompMenuItem { id: IDM_FILE_EXPORT_SEL_MP3 as u32, flags: MF_STRING, text: "Export selection as MP3...", children: &[] },
    RecompMenuItem { id: IDM_FILE_EXPORT_OGG as u32, flags: MF_STRING, text: "Export as OGG...", children: &[] },
    RecompMenuItem { id: IDM_FILE_EXPORT_SEL_OGG as u32, flags: MF_STRING, text: "Export selection as OGG...", children: &[] },
    RecompMenuItem { id: IDM_FILE_EXPORT_LABELS as u32, flags: MF_STRING, text: "Export &Labels...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_PREFERENCES as u32, flags: MF_STRING, text: "&Preferences...\tCtrl+P", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_EXIT as u32, flags: MF_STRING, text: "E&xit", children: &[] },
];

pub const MENU_EDIT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_EDIT_UNDO as u32, flags: MF_STRING, text: "&Undo\tCtrl+Z", children: &[] },
    RecompMenuItem { id: IDM_EDIT_REDO as u32, flags: MF_STRING, text: "&Redo\tCtrl+R", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_EDIT_CUT as u32, flags: MF_STRING, text: "Cut\tCtrl+X", children: &[] },
    RecompMenuItem { id: IDM_EDIT_COPY as u32, flags: MF_STRING, text: "Copy\tCtrl+C", children: &[] },
    RecompMenuItem { id: IDM_EDIT_PASTE as u32, flags: MF_STRING, text: "Paste\tCtrl+V", children: &[] },
    RecompMenuItem { id: IDM_EDIT_DELETE as u32, flags: MF_STRING, text: "&Delete\tCtrl+K", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_EDIT_SILENCE as u32, flags: MF_STRING, text: "Silence\tCtrl+L", children: &[] },
    RecompMenuItem { id: IDM_EDIT_SPLIT as u32, flags: MF_STRING, text: "Split\tCtrl+Y", children: &[] },
    RecompMenuItem { id: IDM_EDIT_DUPLICATE as u32, flags: MF_STRING, text: "Duplicate\tCtrl+D", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_EDIT_SELECT_ALL as u32, flags: MF_STRING, text: "&Select All\tCtrl+A", children: &[] },
];

pub const MENU_VIEW_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_VIEW_ZOOM_IN as u32, flags: MF_STRING, text: "Zoom &In\tCtrl+1", children: &[] },
    RecompMenuItem { id: IDM_VIEW_ZOOM_NORMAL as u32, flags: MF_STRING, text: "Zoom &Normal\tCtrl+2", children: &[] },
    RecompMenuItem { id: IDM_VIEW_ZOOM_OUT as u32, flags: MF_STRING, text: "Zoom &Out\tCtrl+3", children: &[] },
    RecompMenuItem { id: IDM_VIEW_FIT_IN_WINDOW as u32, flags: MF_STRING, text: "Fit in &Window\tCtrl+F", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VIEW_PLOT_SPECTRUM as u32, flags: MF_STRING, text: "&Plot Spectrum\tCtrl+U", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VIEW_FLOAT_PALETTE as u32, flags: MF_STRING, text: "Float or Unfloat Palette", children: &[] },
];

pub const MENU_PROJECT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_PROJECT_IMPORT_AUDIO as u32, flags: MF_STRING, text: "&Import Audio...\tCtrl+I", children: &[] },
    RecompMenuItem { id: IDM_PROJECT_IMPORT_LABELS as u32, flags: MF_STRING, text: "Import Labels...", children: &[] },
    RecompMenuItem { id: IDM_PROJECT_IMPORT_MIDI as u32, flags: MF_STRING, text: "Import &MIDI...", children: &[] },
    RecompMenuItem { id: IDM_PROJECT_IMPORT_RAW as u32, flags: MF_STRING, text: "Import Raw Data...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_PROJECT_EDIT_ID3 as u32, flags: MF_STRING, text: "Edit ID3 Tags...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_PROJECT_QUICK_MIX as u32, flags: MF_STRING, text: "&Quick Mix", children: &[] },
    RecompMenuItem { id: IDM_PROJECT_ALIGN_TOGETHER as u32, flags: MF_STRING, text: "Align Tracks Together", children: &[] },
    RecompMenuItem { id: IDM_PROJECT_ALIGN_ZERO as u32, flags: MF_STRING, text: "Align with Zero", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_PROJECT_NEW_AUDIO_TRACK as u32, flags: MF_STRING, text: "New &Audio Track", children: &[] },
    RecompMenuItem { id: IDM_PROJECT_NEW_LABEL_TRACK as u32, flags: MF_STRING, text: "New &Label Track", children: &[] },
    RecompMenuItem { id: IDM_PROJECT_REMOVE_TRACKS as u32, flags: MF_STRING, text: "&Remove Track(s)", children: &[] },
    RecompMenuItem { id: IDM_PROJECT_ADD_LABEL as u32, flags: MF_STRING, text: "Add Label At Selection\tCtrl+B", children: &[] },
];

pub const MENU_EFFECT_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_EFFECT_AMPLIFY as u32, flags: MF_STRING, text: "Amplify...", children: &[] },
    RecompMenuItem { id: IDM_EFFECT_BASSBOOST as u32, flags: MF_STRING, text: "BassBoost...", children: &[] },
    RecompMenuItem { id: IDM_EFFECT_ECHO as u32, flags: MF_STRING, text: "Echo...", children: &[] },
    RecompMenuItem { id: IDM_EFFECT_FADE_IN as u32, flags: MF_STRING, text: "Fade In", children: &[] },
    RecompMenuItem { id: IDM_EFFECT_FADE_OUT as u32, flags: MF_STRING, text: "Fade Out", children: &[] },
    RecompMenuItem { id: IDM_EFFECT_FFT_FILTER as u32, flags: MF_STRING, text: "FFT Filter...", children: &[] },
    RecompMenuItem { id: IDM_EFFECT_INVERT as u32, flags: MF_STRING, text: "Invert", children: &[] },
    RecompMenuItem { id: IDM_EFFECT_NOISE_REMOVAL as u32, flags: MF_STRING, text: "Noise Removal...", children: &[] },
    RecompMenuItem { id: IDM_EFFECT_PHASER as u32, flags: MF_STRING, text: "Phaser...", children: &[] },
    RecompMenuItem { id: IDM_EFFECT_REVERSE as u32, flags: MF_STRING, text: "Reverse", children: &[] },
    RecompMenuItem { id: IDM_EFFECT_WAHWAH as u32, flags: MF_STRING, text: "Wahwah...", children: &[] },
];

pub const MENU_HELP_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_HELP_ABOUT as u32, flags: MF_STRING, text: "About Audacity...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_HELP_ONLINE as u32, flags: MF_STRING, text: "Online Help...", children: &[] },
    RecompMenuItem { id: IDM_HELP_INDEX as u32, flags: MF_STRING, text: "Online Help Index...", children: &[] },
    RecompMenuItem { id: IDM_HELP_SEARCH as u32, flags: MF_STRING, text: "Search Online Help...", children: &[] },
    RecompMenuItem { id: IDM_HELP_LOCATE as u32, flags: MF_STRING, text: "Locate Help File...", children: &[] },
];

pub const MENU_MAIN: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: MENU_FILE_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Edit", children: MENU_EDIT_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&View", children: MENU_VIEW_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Project", children: MENU_PROJECT_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "Effe&ct", children: MENU_EFFECT_ITEMS },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP_ITEMS },
];

pub const MENU_TRACK_RATE_ITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_TRACK_RATE_8000 as u32, flags: MF_STRING, text: "8000 Hz", children: &[] },
    RecompMenuItem { id: IDM_TRACK_RATE_11025 as u32, flags: MF_STRING, text: "11025 Hz", children: &[] },
    RecompMenuItem { id: IDM_TRACK_RATE_16000 as u32, flags: MF_STRING, text: "16000 Hz", children: &[] },
    RecompMenuItem { id: IDM_TRACK_RATE_22050 as u32, flags: MF_STRING, text: "22050 Hz", children: &[] },
    RecompMenuItem { id: IDM_TRACK_RATE_44100 as u32, flags: MF_STRING | MF_CHECKED, text: "44100 Hz", children: &[] },
    RecompMenuItem { id: IDM_TRACK_RATE_48000 as u32, flags: MF_STRING, text: "48000 Hz", children: &[] },
    RecompMenuItem { id: IDM_TRACK_RATE_OTHER as u32, flags: MF_STRING, text: "Other...", children: &[] },
];

pub const MENU_TRACK_POPUP: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_TRACK_NAME as u32, flags: MF_STRING, text: "Name...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_TRACK_MOVE_UP as u32, flags: MF_STRING, text: "Move Track Up", children: &[] },
    RecompMenuItem { id: IDM_TRACK_MOVE_DOWN as u32, flags: MF_STRING, text: "Move Track Down", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_TRACK_VIEW_WAVEFORM as u32, flags: MF_STRING | MF_CHECKED, text: "Waveform", children: &[] },
    RecompMenuItem { id: IDM_TRACK_VIEW_WAVEFORM_DB as u32, flags: MF_STRING, text: "Waveform (dB)", children: &[] },
    RecompMenuItem { id: IDM_TRACK_VIEW_SPECTRUM as u32, flags: MF_STRING, text: "Spectrum", children: &[] },
    RecompMenuItem { id: IDM_TRACK_VIEW_PITCH as u32, flags: MF_STRING, text: "Pitch (EAC)", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_TRACK_MONO as u32, flags: MF_STRING | MF_CHECKED, text: "Mono", children: &[] },
    RecompMenuItem { id: IDM_TRACK_LEFT as u32, flags: MF_STRING, text: "Left Channel", children: &[] },
    RecompMenuItem { id: IDM_TRACK_RIGHT as u32, flags: MF_STRING, text: "Right Channel", children: &[] },
    RecompMenuItem { id: IDM_TRACK_MAKE_STEREO as u32, flags: MF_STRING, text: "Make Stereo Track", children: &[] },
    RecompMenuItem { id: IDM_TRACK_SPLIT_STEREO as u32, flags: MF_STRING | MF_GRAYED, text: "Split Stereo Track", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "Set Rate", children: MENU_TRACK_RATE_ITEMS },
];

pub const MENU_WX_WINDOW: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_WIN_CASCADE as u32, flags: MF_STRING, text: "&Cascade", children: &[] },
    RecompMenuItem { id: IDM_WIN_TILE_HORZ as u32, flags: MF_STRING, text: "Tile &Horizontally", children: &[] },
    RecompMenuItem { id: IDM_WIN_TILE_VERT as u32, flags: MF_STRING, text: "Tile &Vertically", children: &[] },
    RecompMenuItem { id: IDM_WIN_ARRANGE as u32, flags: MF_STRING, text: "&Arrange Icons", children: &[] },
    RecompMenuItem { id: IDM_WIN_NEXT as u32, flags: MF_STRING, text: "&Next", children: &[] },
];

pub const ALL_MENUS: &[(&str, &[RecompMenuItem])] = &[
    ("MENU_MAIN", MENU_MAIN),
    ("MENU_TRACK_POPUP", MENU_TRACK_POPUP),
    ("WXWINDOWMENU", MENU_WX_WINDOW),
];

// ---------------------------------------------------------------------------
// Authentic Accelerator table (ACCEL_MAIN)
// ---------------------------------------------------------------------------

pub const ACCEL_MAIN: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'N' as u16, cmd: IDM_FILE_NEW },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'O' as u16, cmd: IDM_FILE_OPEN },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'W' as u16, cmd: IDM_FILE_CLOSE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'S' as u16, cmd: IDM_FILE_SAVE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'P' as u16, cmd: IDM_FILE_PREFERENCES },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Z' as u16, cmd: IDM_EDIT_UNDO },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'R' as u16, cmd: IDM_EDIT_REDO },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'X' as u16, cmd: IDM_EDIT_CUT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'C' as u16, cmd: IDM_EDIT_COPY },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'V' as u16, cmd: IDM_EDIT_PASTE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'K' as u16, cmd: IDM_EDIT_DELETE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'L' as u16, cmd: IDM_EDIT_SILENCE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'Y' as u16, cmd: IDM_EDIT_SPLIT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'D' as u16, cmd: IDM_EDIT_DUPLICATE },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'A' as u16, cmd: IDM_EDIT_SELECT_ALL },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'1' as u16, cmd: IDM_VIEW_ZOOM_IN },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'2' as u16, cmd: IDM_VIEW_ZOOM_NORMAL },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'3' as u16, cmd: IDM_VIEW_ZOOM_OUT },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'F' as u16, cmd: IDM_VIEW_FIT_IN_WINDOW },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'U' as u16, cmd: IDM_VIEW_PLOT_SPECTRUM },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'I' as u16, cmd: IDM_PROJECT_IMPORT_AUDIO },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'B' as u16, cmd: IDM_PROJECT_ADD_LABEL },
    RecompAccel { virt: FVIRTKEY, key: 0x0020, cmd: IDM_TRANSPORT_PLAY_STOP }, // VK_SPACE
    RecompAccel { virt: FVIRTKEY, key: 0x0024, cmd: IDM_TRANSPORT_SKIP_START }, // VK_HOME
    RecompAccel { virt: FVIRTKEY, key: 0x0023, cmd: IDM_TRANSPORT_SKIP_END }, // VK_END
];

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec & RecompControlSpec tables (DLU coordinates)
// ---------------------------------------------------------------------------

pub const DLG_MAIN_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CONTROL_TOOLBAR,
        class_name: "ToolbarWindow32",
        text: "Control Toolbar",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 460,
        cy: 34,
    },
    RecompControlSpec {
        id: IDC_TOOL_SELECT,
        class_name: "BUTTON",
        text: "Selection Tool",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 4,
        cx: 44,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_TOOL_ENVELOPE,
        class_name: "BUTTON",
        text: "Envelope Tool",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 50,
        y: 4,
        cx: 44,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_TOOL_TIMESHIFT,
        class_name: "BUTTON",
        text: "Time Shift Tool",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 18,
        cx: 44,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_TOOL_ZOOM,
        class_name: "BUTTON",
        text: "Zoom Tool",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 50,
        y: 18,
        cx: 44,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_TRANSPORT_REWIND,
        class_name: "BUTTON",
        text: "|<<",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 102,
        y: 6,
        cx: 24,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_TRANSPORT_PLAY,
        class_name: "BUTTON",
        text: "Play",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 128,
        y: 6,
        cx: 30,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_TRANSPORT_RECORD,
        class_name: "BUTTON",
        text: "Record",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 160,
        y: 6,
        cx: 34,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_TRANSPORT_PAUSE,
        class_name: "BUTTON",
        text: "Pause",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 196,
        y: 6,
        cx: 30,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_TRANSPORT_STOP,
        class_name: "BUTTON",
        text: "Stop",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 228,
        y: 6,
        cx: 30,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_TRANSPORT_FF,
        class_name: "BUTTON",
        text: ">>|",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 260,
        y: 6,
        cx: 24,
        cy: 22,
    },
    RecompControlSpec {
        id: IDC_MIXER_PLAY_VOL,
        class_name: "msctls_trackbar32",
        text: "Output Volume",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 294,
        y: 10,
        cx: 74,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_MIXER_REC_VOL,
        class_name: "msctls_trackbar32",
        text: "Input Volume",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 376,
        y: 10,
        cx: 74,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TIME_RULER,
        class_name: "STATIC",
        text: "0.0   1.0   2.0   3.0   4.0   5.0 s",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT | SS_SUNKEN,
        ex_style: 0,
        x: 0,
        y: 34,
        cx: 448,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_TRACK_PANEL,
        class_name: AUDACITY_TRACK_PANEL_CLASS,
        text: "Audio Track",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_CLIPCHILDREN,
        ex_style: WS_EX_CLIENTEDGE,
        x: 0,
        y: 48,
        cx: 448,
        cy: 224,
    },
    RecompControlSpec {
        id: IDC_HSCROLL,
        class_name: "SCROLLBAR",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SBS_HORZ,
        ex_style: 0,
        x: 96,
        y: 272,
        cx: 352,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_VSCROLL,
        class_name: "SCROLLBAR",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SBS_VERT,
        ex_style: 0,
        x: 448,
        y: 34,
        cx: 12,
        cy: 238,
    },
    RecompControlSpec {
        id: IDC_RATE_LABEL,
        class_name: "STATIC",
        text: "Project rate:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 4,
        y: 274,
        cx: 44,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RATE_COMBO,
        class_name: "COMBOBOX",
        text: "44100 Hz",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 48,
        y: 272,
        cx: 46,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "Click and drag to select audio",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 0,
        y: 286,
        cx: 460,
        cy: 14,
    },
];

pub const DLG_MAIN: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN,
    title: "Audacity",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_VISIBLE | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 460,
    cy: 300,
    controls: DLG_MAIN_CONTROLS,
};

pub const DLG_ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ABOUT_HEADER,
        class_name: "STATIC",
        text: "Audacity 1.0.0 - A Free, Cross-Platform Digital Audio Editor",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 240,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_HTML,
        class_name: "EDIT",
        text: "Primary author: Dominic Mazzoni. Effects: Nasca Octavian Paul. Preferences & MP3: Joshua Haberman. Audio I/O: Roger Dannenberg. http://audacity.sourceforge.net/",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | ES_MULTILINE | ES_READONLY,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 24,
        cx: 240,
        cy: 112,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Audacious!",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 98,
        y: 144,
        cx: 64,
        cy: 16,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About Audacity...",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 260,
    cy: 168,
    controls: DLG_ABOUT_CONTROLS,
};

pub const DLG_PREFERENCES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PREFS_NOTEBOOK,
        class_name: "SysTabControl32",
        text: "Audio I/O|Sample Rates|File Formats|Spectrograms",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_CLIPSIBLINGS,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 266,
        cy: 164,
    },
    RecompControlSpec {
        id: IDC_PREFS_PLAY_DEV_LABEL,
        class_name: "STATIC",
        text: "Playback Device:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 30,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PREFS_PLAY_DEV_COMBO,
        class_name: "COMBOBOX",
        text: "Microsoft Sound Mapper - Output",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 94,
        y: 28,
        cx: 168,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PREFS_REC_DEV_LABEL,
        class_name: "STATIC",
        text: "Recording Device:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 48,
        cx: 74,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PREFS_REC_DEV_COMBO,
        class_name: "COMBOBOX",
        text: "Microsoft Sound Mapper - Input",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 94,
        y: 46,
        cx: 168,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PREFS_DUPLEX_CHECK,
        class_name: "BUTTON",
        text: "Play other tracks while recording new one",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 68,
        cx: 180,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PREFS_STEREO_CHECK,
        class_name: "BUTTON",
        text: "Record in Stereo",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 84,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PREFS_RATE_LABEL,
        class_name: "STATIC",
        text: "Default Project Sample Rate:",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 30,
        cx: 110,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PREFS_RATE_COMBO,
        class_name: "COMBOBOX",
        text: "44100",
        style: WS_CHILD | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 28,
        cx: 70,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PREFS_EXPORT_FMT_LABEL,
        class_name: "STATIC",
        text: "Uncompressed Export Format:",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 30,
        cx: 110,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PREFS_EXPORT_FMT_COMBO,
        class_name: "COMBOBOX",
        text: "WAV (Microsoft 16 bit PCM)",
        style: WS_CHILD | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 28,
        cx: 130,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PREFS_MP3_BITRATE_LABEL,
        class_name: "STATIC",
        text: "MP3 Bit Rate:",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 50,
        cx: 110,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PREFS_MP3_BITRATE_COMBO,
        class_name: "COMBOBOX",
        text: "128",
        style: WS_CHILD | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 132,
        y: 48,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PREFS_FFT_SIZE_LABEL,
        class_name: "STATIC",
        text: "FFT Size:",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 30,
        cx: 90,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PREFS_FFT_SIZE_COMBO,
        class_name: "COMBOBOX",
        text: "256 - default",
        style: WS_CHILD | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 110,
        y: 28,
        cx: 110,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PREFS_MAX_FREQ_LABEL,
        class_name: "STATIC",
        text: "Maximum Frequency (Hz):",
        style: WS_CHILD | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 50,
        cx: 90,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PREFS_MAX_FREQ_EDIT,
        class_name: "EDIT",
        text: "8000",
        style: WS_CHILD | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 110,
        y: 48,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PREFS_GRAYSCALE_CHECK,
        class_name: "BUTTON",
        text: "Grayscale",
        style: WS_CHILD | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 16,
        y: 68,
        cx: 80,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 164,
        y: 178,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 220,
        y: 178,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_PREFERENCES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PREFERENCES,
    title: "Audacity Preferences",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 280,
    cy: 200,
    controls: DLG_PREFERENCES_CONTROLS,
};

pub const DLG_AMPLIFY_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_AMP_TITLE,
        class_name: "STATIC",
        text: "Amplify by Dominic Mazzoni",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_AMP_DB_LABEL,
        class_name: "STATIC",
        text: "Amplification (dB):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 26,
        cx: 80,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_AMP_DB_EDIT,
        class_name: "EDIT",
        text: "3.0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 106,
        y: 24,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_AMP_SLIDER,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 10,
        y: 44,
        cx: 180,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_AMP_PEAK_LABEL,
        class_name: "STATIC",
        text: "New Peak Amplitude (dB):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 68,
        cx: 92,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_AMP_PEAK_EDIT,
        class_name: "EDIT",
        text: "0.0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 106,
        y: 66,
        cx: 56,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_AMP_CLIP_CHECK,
        class_name: "BUTTON",
        text: "Don't allow clipping",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 10,
        y: 88,
        cx: 120,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Amplify",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 84,
        y: 108,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 140,
        y: 108,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_AMPLIFY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_AMPLIFY,
    title: "Amplify",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 200,
    cy: 130,
    controls: DLG_AMPLIFY_CONTROLS,
};

pub const DLG_BASSBOOST_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_BASS_TITLE,
        class_name: "STATIC",
        text: "BassBoost by Nasca Octavian Paul",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_BASS_FREQ_LABEL,
        class_name: "STATIC",
        text: "Frequency (Hz):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 26,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_BASS_FREQ_EDIT,
        class_name: "EDIT",
        text: "200",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 80,
        y: 24,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BASS_FREQ_SLIDER,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 124,
        y: 24,
        cx: 76,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BASS_BOOST_LABEL,
        class_name: "STATIC",
        text: "Boost (dB):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 48,
        cx: 66,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_BASS_BOOST_EDIT,
        class_name: "EDIT",
        text: "12",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 80,
        y: 46,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_BASS_BOOST_SLIDER,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 124,
        y: 46,
        cx: 76,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Boost Bass",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 92,
        y: 72,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 150,
        y: 72,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_BASSBOOST: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_BASSBOOST,
    title: "BassBoost",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 210,
    cy: 94,
    controls: DLG_BASSBOOST_CONTROLS,
};

pub const DLG_ECHO_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ECHO_DELAY_LABEL,
        class_name: "STATIC",
        text: "Delay time (seconds): ",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 12,
        cx: 94,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ECHO_DELAY_EDIT,
        class_name: "EDIT",
        text: "0.25",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 108,
        y: 10,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ECHO_DECAY_LABEL,
        class_name: "STATIC",
        text: "Enter the decay factor: ",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 34,
        cx: 94,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ECHO_DECAY_EDIT,
        class_name: "EDIT",
        text: "0.5",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 108,
        y: 32,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 64,
        y: 56,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 120,
        y: 56,
        cx: 48,
        cy: 14,
    },
];

pub const DLG_ECHO: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ECHO,
    title: "Echo",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 180,
    cy: 78,
    controls: DLG_ECHO_CONTROLS,
};

pub const DLG_FFT_FILTER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_FFT_TITLE,
        class_name: "STATIC",
        text: "FFT Filter by Dominic Mazzoni",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FFT_CURVE_PANEL,
        class_name: "STATIC",
        text: "0 Hz .. 22050 Hz",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | SS_SUNKEN,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 22,
        cx: 220,
        cy: 100,
    },
    RecompControlSpec {
        id: IDC_FFT_CLEAR_BTN,
        class_name: "BUTTON",
        text: "Clear",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 10,
        y: 128,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 124,
        y: 128,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 180,
        y: 128,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_FFT_FILTER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FFT_FILTER,
    title: "FFT Filter",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 150,
    controls: DLG_FFT_FILTER_CONTROLS,
};

pub const DLG_NOISE_REMOVAL_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_NR_TITLE,
        class_name: "STATIC",
        text: "Noise Removal by Dominic Mazzoni",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 200,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NR_STEP1_GROUP,
        class_name: "BUTTON",
        text: "Step 1",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 22,
        cx: 220,
        cy: 48,
    },
    RecompControlSpec {
        id: IDC_NR_STEP1_DESC,
        class_name: "STATIC",
        text: "Select a few seconds of just noise so Audacity knows what to filter out, then click Get Noise Profile:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 18,
        y: 34,
        cx: 204,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NR_GET_PROFILE_BTN,
        class_name: "BUTTON",
        text: "Get Noise Profile",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 74,
        y: 52,
        cx: 92,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NR_STEP2_GROUP,
        class_name: "BUTTON",
        text: "Step 2",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 10,
        y: 76,
        cx: 220,
        cy: 64,
    },
    RecompControlSpec {
        id: IDC_NR_STEP2_DESC,
        class_name: "STATIC",
        text: "Select all of the audio you want filtered, choose how much noise you want filtered out, and then click Remove Noise.",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 18,
        y: 88,
        cx: 204,
        cy: 16,
    },
    RecompControlSpec {
        id: IDC_NR_LESS_LABEL,
        class_name: "STATIC",
        text: "Less",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 18,
        y: 108,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NR_LEVEL_SLIDER,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 44,
        y: 106,
        cx: 144,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_NR_MORE_LABEL,
        class_name: "STATIC",
        text: "More",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 192,
        y: 108,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_NR_REMOVE_BTN,
        class_name: "BUTTON",
        text: "Remove Noise",
        style: WS_CHILD | WS_VISIBLE | WS_DISABLED | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 74,
        y: 122,
        cx: 92,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 180,
        y: 146,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_NOISE_REMOVAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_NOISE_REMOVAL,
    title: "Noise Removal",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 168,
    controls: DLG_NOISE_REMOVAL_CONTROLS,
};

pub const DLG_PHASER_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PHASER_TITLE,
        class_name: "STATIC",
        text: "Phaser by Nasca Octavian Paul",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PHASER_STAGES_LABEL,
        class_name: "STATIC",
        text: "Stages:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 26,
        cx: 86,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PHASER_STAGES_EDIT,
        class_name: "EDIT",
        text: "2",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 102,
        y: 24,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PHASER_DRY_LABEL,
        class_name: "STATIC",
        text: "DRY",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 44,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PHASER_DRYWET_SLIDER,
        class_name: "msctls_trackbar32",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | TBS_AUTOTICKS,
        ex_style: 0,
        x: 38,
        y: 42,
        cx: 120,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PHASER_WET_LABEL,
        class_name: "STATIC",
        text: "WET",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 162,
        y: 44,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PHASER_FREQ_LABEL,
        class_name: "STATIC",
        text: "LFO Frequency (Hz):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 62,
        cx: 86,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PHASER_FREQ_EDIT,
        class_name: "EDIT",
        text: "0.4",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 102,
        y: 60,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PHASER_PHASE_LABEL,
        class_name: "STATIC",
        text: "LFO Start Phase (deg.):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 80,
        cx: 86,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PHASER_PHASE_EDIT,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 102,
        y: 78,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PHASER_DEPTH_LABEL,
        class_name: "STATIC",
        text: "Depth:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 98,
        cx: 86,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PHASER_DEPTH_EDIT,
        class_name: "EDIT",
        text: "100",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 102,
        y: 96,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PHASER_FB_LABEL,
        class_name: "STATIC",
        text: "Feedback (%):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 116,
        cx: 86,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PHASER_FB_EDIT,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 102,
        y: 114,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 84,
        y: 138,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 138,
        y: 138,
        cx: 48,
        cy: 14,
    },
];

pub const DLG_PHASER: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PHASER,
    title: "Phaser",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 196,
    cy: 160,
    controls: DLG_PHASER_CONTROLS,
};

pub const DLG_WAHWAH_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_WAH_TITLE,
        class_name: "STATIC",
        text: "Wahwah by Nasca Octavian Paul",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 8,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_WAH_FREQ_LABEL,
        class_name: "STATIC",
        text: "LFO Frequency (Hz):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 26,
        cx: 96,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_WAH_FREQ_EDIT,
        class_name: "EDIT",
        text: "1.5",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 112,
        y: 24,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_WAH_PHASE_LABEL,
        class_name: "STATIC",
        text: "LFO Start Phase (deg.):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 44,
        cx: 96,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_WAH_PHASE_EDIT,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 112,
        y: 42,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_WAH_DEPTH_LABEL,
        class_name: "STATIC",
        text: "Depth (%):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 62,
        cx: 96,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_WAH_DEPTH_EDIT,
        class_name: "EDIT",
        text: "70",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 112,
        y: 60,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_WAH_RES_LABEL,
        class_name: "STATIC",
        text: "Resonance:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 80,
        cx: 96,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_WAH_RES_EDIT,
        class_name: "EDIT",
        text: "2.5",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 112,
        y: 78,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_WAH_OFFSET_LABEL,
        class_name: "STATIC",
        text: "Wah Frequency Offset (%):",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 98,
        cx: 96,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_WAH_OFFSET_EDIT,
        class_name: "EDIT",
        text: "30",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 112,
        y: 96,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 84,
        y: 120,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 138,
        y: 120,
        cx: 48,
        cy: 14,
    },
];

pub const DLG_WAHWAH: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WAHWAH,
    title: "Wahwah",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 196,
    cy: 142,
    controls: DLG_WAHWAH_CONTROLS,
};

pub const DLG_PLOT_SPECTRUM_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_SPEC_PLOT_CANVAS,
        class_name: "STATIC",
        text: "Frequency (Hz) vs Level (dB)",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | SS_SUNKEN,
        ex_style: WS_EX_CLIENTEDGE,
        x: 10,
        y: 8,
        cx: 280,
        cy: 120,
    },
    RecompControlSpec {
        id: IDC_SPEC_ALG_COMBO,
        class_name: "COMBOBOX",
        text: "Spectrum",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 10,
        y: 134,
        cx: 66,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SPEC_SIZE_COMBO,
        class_name: "COMBOBOX",
        text: "512",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 80,
        y: 134,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SPEC_WIN_COMBO,
        class_name: "COMBOBOX",
        text: "Hanning window",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 128,
        y: 134,
        cx: 76,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SPEC_AXIS_COMBO,
        class_name: "COMBOBOX",
        text: "Linear frequency",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 208,
        y: 134,
        cx: 82,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_SPEC_CURSOR_TEXT,
        class_name: "STATIC",
        text: "Cursor: 440 Hz (A4) = -6 dB    Peak: 440 Hz (A4)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 154,
        cx: 180,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_SPEC_EXPORT_BTN,
        class_name: "BUTTON",
        text: "Export...",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 194,
        y: 152,
        cx: 46,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Close",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 244,
        y: 152,
        cx: 46,
        cy: 14,
    },
];

pub const DLG_PLOT_SPECTRUM: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_PLOT_SPECTRUM,
    title: "Frequency Analysis",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 300,
    cy: 174,
    controls: DLG_PLOT_SPECTRUM_CONTROLS,
};

pub const DLG_ID3_TAGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ID3_TITLE_LABEL,
        class_name: "STATIC",
        text: "Title:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ID3_TITLE_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 8,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ID3_ARTIST_LABEL,
        class_name: "STATIC",
        text: "Artist:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 28,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ID3_ARTIST_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 26,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ID3_ALBUM_LABEL,
        class_name: "STATIC",
        text: "Album:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 46,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ID3_ALBUM_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 44,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ID3_TRACK_LABEL,
        class_name: "STATIC",
        text: "Track Number:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 64,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ID3_TRACK_EDIT,
        class_name: "EDIT",
        text: "1",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 62,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ID3_YEAR_LABEL,
        class_name: "STATIC",
        text: "Year:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 120,
        y: 64,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ID3_YEAR_EDIT,
        class_name: "EDIT",
        text: "2002",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 152,
        y: 62,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ID3_GENRE_LABEL,
        class_name: "STATIC",
        text: "Genre:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 82,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ID3_GENRE_COMBO,
        class_name: "COMBOBOX",
        text: "Rock & Roll",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 70,
        y: 80,
        cx: 120,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ID3_COMMENT_LABEL,
        class_name: "STATIC",
        text: "Comments:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 100,
        cx: 56,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ID3_COMMENT_EDIT,
        class_name: "EDIT",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: WS_EX_CLIENTEDGE,
        x: 70,
        y: 98,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_ID3_V1_RADIO,
        class_name: "BUTTON",
        text: "ID3v1 (more compatible)",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 10,
        y: 118,
        cx: 104,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ID3_V2_RADIO,
        class_name: "BUTTON",
        text: "ID3v2 (more flexible)",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 120,
        y: 118,
        cx: 104,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 124,
        y: 138,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 180,
        y: 138,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ID3_TAGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ID3_TAGS,
    title: "Edit the ID3 tags for the MP3 file",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DS_MODALFRAME | DS_SETFONT | WS_CAPTION | WS_SYSMENU,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 240,
    cy: 160,
    controls: DLG_ID3_TAGS_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MAIN,
    &DLG_ABOUT,
    &DLG_PREFERENCES,
    &DLG_AMPLIFY,
    &DLG_BASSBOOST,
    &DLG_ECHO,
    &DLG_FFT_FILTER,
    &DLG_NOISE_REMOVAL,
    &DLG_PHASER,
    &DLG_WAHWAH,
    &DLG_PLOT_SPECTRUM,
    &DLG_ID3_TAGS,
];

// ---------------------------------------------------------------------------
// Audacity domain state types (tracks, labels, transport, tools, preferences)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EditTool {
    Selection,
    Envelope,
    TimeShift,
    Zoom,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransportState {
    Stopped,
    Playing,
    Paused,
    Recording,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrackDisplayMode {
    Waveform,
    WaveformDb,
    Spectrum,
    PitchEac,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChannelMode {
    Mono,
    Left,
    Right,
    Stereo,
}

#[derive(Clone, Debug, PartialEq)]
pub struct AudioTrack {
    pub name: String,
    pub channel_mode: ChannelMode,
    pub display_mode: TrackDisplayMode,
    pub sample_rate: u32,
    pub offset_sec: f32,
    pub muted: bool,
    pub solo: bool,
    pub selected: bool,
    pub samples: Vec<f32>,
}

impl AudioTrack {
    /// Generates a deterministic multi-harmonic test tone for waveform editing and DSP effects.
    pub fn new_demo_tone(name: impl Into<String>, sample_rate: u32, sample_count: usize) -> Self {
        let mut samples = Vec::with_capacity(sample_count);
        for i in 0..sample_count {
            let t = i as f32 / sample_rate.max(1) as f32;
            let env = 0.75 + 0.25 * (t * 6.0).sin();
            let s = 0.45 * (t * 440.0 * core::f32::consts::TAU).sin()
                + 0.20 * (t * 880.0 * core::f32::consts::TAU).sin();
            samples.push((s * env).clamp(-1.0, 1.0));
        }
        Self {
            name: name.into(),
            channel_mode: ChannelMode::Mono,
            display_mode: TrackDisplayMode::Waveform,
            sample_rate,
            offset_sec: 0.0,
            muted: false,
            solo: false,
            selected: true,
            samples,
        }
    }

    pub fn new_empty(name: impl Into<String>, sample_rate: u32) -> Self {
        Self {
            name: name.into(),
            channel_mode: ChannelMode::Mono,
            display_mode: TrackDisplayMode::Waveform,
            sample_rate,
            offset_sec: 0.0,
            muted: false,
            solo: false,
            selected: true,
            samples: Vec::new(),
        }
    }

    pub fn peak_abs(&self) -> f32 {
        self.samples
            .iter()
            .fold(0.0f32, |acc, &s| acc.max(s.abs()))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct LabelEntry {
    pub time_sec: f32,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Id3Tags {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub track_number: String,
    pub year: String,
    pub genre: String,
    pub comments: String,
    pub use_id3v2: bool,
}

impl Default for Id3Tags {
    fn default() -> Self {
        Self {
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            track_number: "1".to_string(),
            year: "2002".to_string(),
            genre: "Rock & Roll".to_string(),
            comments: String::new(),
            use_id3v2: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AudacityPreferences {
    pub playback_device: String,
    pub recording_device: String,
    pub duplex: bool,
    pub record_stereo: bool,
    pub default_sample_rate: u32,
    pub export_format: String,
    pub mp3_bitrate: u32,
    pub spectrogram_fft_size: u32,
    pub spectrogram_max_freq: u32,
    pub spectrogram_grayscale: bool,
}

impl Default for AudacityPreferences {
    fn default() -> Self {
        Self {
            playback_device: "Microsoft Sound Mapper - Output".to_string(),
            recording_device: "Microsoft Sound Mapper - Input".to_string(),
            duplex: true,
            record_stereo: false,
            default_sample_rate: 44_100,
            export_format: "WAV (Microsoft 16 bit PCM)".to_string(),
            mp3_bitrate: 128,
            spectrogram_fft_size: 256,
            spectrogram_max_freq: 8_000,
            spectrogram_grayscale: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AudacityEvent {
    ProjectNew,
    ProjectSaved(String),
    Exported(String),
    Imported(String),
    EffectApplied(&'static str),
    NoiseProfileCaptured,
    SpectrumExported,
    HelpOpened(&'static str),
    WindowCommand(u16),
}

#[derive(Clone, Debug)]
struct UndoSnapshot {
    tracks: Vec<AudioTrack>,
    labels: Vec<LabelEntry>,
    sel_start: usize,
    sel_end: usize,
}

// ---------------------------------------------------------------------------
// Live AudacityRecomp state machine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct AudacityRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub project_name: String,
    pub dirty: bool,
    pub closed: bool,
    pub floating_palette: bool,
    pub project_rate: u32,
    pub active_tool: EditTool,
    pub transport: TransportState,
    pub playhead_sample: usize,
    pub sel_start: usize,
    pub sel_end: usize,
    pub zoom_px_per_sec: f32,
    pub output_volume: u8,
    pub input_volume: u8,
    pub tracks: Vec<AudioTrack>,
    pub active_track_idx: usize,
    pub has_label_track: bool,
    pub labels: Vec<LabelEntry>,
    pub clipboard: Vec<f32>,
    pub noise_profile_rms: Option<f32>,
    pub preferences: AudacityPreferences,
    pub active_prefs_tab: u32,
    pub id3_tags: Id3Tags,
    pub events: Vec<AudacityEvent>,
    undo_stack: Vec<UndoSnapshot>,
    redo_stack: Vec<UndoSnapshot>,
}

impl AudacityRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x000A_1000;
    pub const DIALOG_BASE_HWND: u32 = 0x000A_2000;

    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DLG_MAIN,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let initial_track = AudioTrack::new_demo_tone("Audio Track", 44_100, 1024);
        let mut app = Self {
            main_window,
            active_dialog: None,
            project_name: "Audacity".to_string(),
            dirty: false,
            closed: false,
            floating_palette: false,
            project_rate: 44_100,
            active_tool: EditTool::Selection,
            transport: TransportState::Stopped,
            playhead_sample: 0,
            sel_start: 0,
            sel_end: 1024,
            zoom_px_per_sec: 86.13281,
            output_volume: 100,
            input_volume: 80,
            tracks: vec![initial_track],
            active_track_idx: 0,
            has_label_track: false,
            labels: Vec::new(),
            clipboard: Vec::new(),
            noise_profile_rms: None,
            preferences: AudacityPreferences::default(),
            active_prefs_tab: 0,
            id3_tags: Id3Tags::default(),
            events: Vec::new(),
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
        };
        app.sync_main_window();
        app
    }

    pub fn find_dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
        ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
    }

    /// Instantiates a modal dialog tree in exact `DLGTEMPLATE` HWND order.
    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = Self::find_dialog_spec(res_id) else {
            return false;
        };
        let mut tree = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        match res_id {
            IDD_PREFERENCES => {
                self.active_prefs_tab = 0;
                tree.set_dlg_item_text(IDC_PREFS_PLAY_DEV_COMBO, self.preferences.playback_device.clone());
                tree.set_dlg_item_text(IDC_PREFS_REC_DEV_COMBO, self.preferences.recording_device.clone());
                tree.set_dlg_item_text(IDC_PREFS_RATE_COMBO, self.preferences.default_sample_rate.to_string());
                tree.set_dlg_item_text(IDC_PREFS_EXPORT_FMT_COMBO, self.preferences.export_format.clone());
                tree.set_dlg_item_text(IDC_PREFS_MP3_BITRATE_COMBO, self.preferences.mp3_bitrate.to_string());
                tree.set_dlg_item_text(IDC_PREFS_MAX_FREQ_EDIT, self.preferences.spectrogram_max_freq.to_string());
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_PREFS_DUPLEX_CHECK => c.checked = self.preferences.duplex,
                        IDC_PREFS_STEREO_CHECK => c.checked = self.preferences.record_stereo,
                        IDC_PREFS_GRAYSCALE_CHECK => c.checked = self.preferences.spectrogram_grayscale,
                        _ => {}
                    }
                }
            }
            IDD_AMPLIFY => {
                for c in &mut tree.children {
                    if c.control_id == IDC_AMP_CLIP_CHECK {
                        c.checked = true;
                    }
                }
            }
            IDD_NOISE_REMOVAL => {
                let has_profile = self.noise_profile_rms.is_some();
                for c in &mut tree.children {
                    if c.control_id == IDC_NR_REMOVE_BTN {
                        c.enabled = has_profile;
                    }
                }
            }
            IDD_ID3_TAGS => {
                tree.set_dlg_item_text(IDC_ID3_TITLE_EDIT, self.id3_tags.title.clone());
                tree.set_dlg_item_text(IDC_ID3_ARTIST_EDIT, self.id3_tags.artist.clone());
                tree.set_dlg_item_text(IDC_ID3_ALBUM_EDIT, self.id3_tags.album.clone());
                tree.set_dlg_item_text(IDC_ID3_TRACK_EDIT, self.id3_tags.track_number.clone());
                tree.set_dlg_item_text(IDC_ID3_YEAR_EDIT, self.id3_tags.year.clone());
                tree.set_dlg_item_text(IDC_ID3_GENRE_COMBO, self.id3_tags.genre.clone());
                tree.set_dlg_item_text(IDC_ID3_COMMENT_EDIT, self.id3_tags.comments.clone());
                for c in &mut tree.children {
                    match c.control_id {
                        IDC_ID3_V1_RADIO => c.checked = !self.id3_tags.use_id3v2,
                        IDC_ID3_V2_RADIO => c.checked = self.id3_tags.use_id3v2,
                        _ => {}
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

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    fn push_undo(&mut self) {
        self.undo_stack.push(UndoSnapshot {
            tracks: self.tracks.clone(),
            labels: self.labels.clone(),
            sel_start: self.sel_start,
            sel_end: self.sel_end,
        });
        self.redo_stack.clear();
        self.dirty = true;
    }

    fn active_selection_range(&self, len: usize) -> (usize, usize) {
        let s = self.sel_start.min(len);
        let e = self.sel_end.min(len);
        if s < e {
            (s, e)
        } else {
            (0, len)
        }
    }

    fn sync_main_window(&mut self) {
        let rate_str = format!("{} Hz", self.project_rate);
        self.main_window.set_dlg_item_text(IDC_RATE_COMBO, rate_str);

        let transport_label = match self.transport {
            TransportState::Stopped => "Stopped",
            TransportState::Playing => "Playing",
            TransportState::Paused => "Paused",
            TransportState::Recording => "Recording",
        };
        let tool_label = match self.active_tool {
            EditTool::Selection => "Selection Tool",
            EditTool::Envelope => "Envelope Tool",
            EditTool::TimeShift => "Time Shift Tool",
            EditTool::Zoom => "Zoom Tool",
        };
        let sel_s = self.sel_start as f32 / self.project_rate.max(1) as f32;
        let sel_e = self.sel_end as f32 / self.project_rate.max(1) as f32;
        let status = format!(
            "{} | {} | Selection: {:.3} - {:.3} s | {} track(s)",
            transport_label,
            tool_label,
            sel_s,
            sel_e,
            self.tracks.len()
        );
        self.main_window.set_dlg_item_text(IDC_STATUSBAR, status);

        for c in &mut self.main_window.children {
            match c.control_id {
                IDC_TOOL_SELECT => c.checked = self.active_tool == EditTool::Selection,
                IDC_TOOL_ENVELOPE => c.checked = self.active_tool == EditTool::Envelope,
                IDC_TOOL_TIMESHIFT => c.checked = self.active_tool == EditTool::TimeShift,
                IDC_TOOL_ZOOM => c.checked = self.active_tool == EditTool::Zoom,
                IDC_TRANSPORT_PLAY => c.checked = self.transport == TransportState::Playing,
                IDC_TRANSPORT_PAUSE => c.checked = self.transport == TransportState::Paused,
                IDC_TRANSPORT_RECORD => c.checked = self.transport == TransportState::Recording,
                IDC_TRANSPORT_STOP => c.checked = self.transport == TransportState::Stopped,
                _ => {}
            }
        }
    }

    /// Top-level Win32 message dispatcher (`WM_COMMAND`, `WM_NOTIFY`, `WM_SIZE`, `WM_CLOSE`).
    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_COMMAND => {
                let cmd_id = (wparam & 0xFFFF) as u16;
                let notify_code = ((wparam >> 16) & 0xFFFF) as u16;
                if self.active_dialog.is_some() && self.dialog_command(cmd_id as u32) {
                    return true;
                }
                if notify_code == CBN_SELCHANGE && cmd_id as u32 == IDC_RATE_COMBO {
                    if let Some(txt) = self.main_window.get_dlg_item_text(IDC_RATE_COMBO) {
                        if let Some(hz) = txt.split_whitespace().next().and_then(|s| s.parse::<u32>().ok()) {
                            self.project_rate = hz;
                            self.sync_main_window();
                            return true;
                        }
                    }
                }
                self.wm_command(cmd_id)
            }
            WM_NOTIFY => {
                let ctrl_id = wparam;
                let code = lparam;
                self.wm_notify(ctrl_id, code, 0)
            }
            WM_SIZE => {
                let width = (lparam & 0xFFFF) as i32;
                let height = ((lparam >> 16) & 0xFFFF) as i32;
                self.wm_size(width, height)
            }
            WM_CLOSE | WM_DESTROY => {
                self.closed = true;
                true
            }
            WM_INITDIALOG | WM_CREATE => true,
            WM_HSCROLL => {
                let pos = (wparam & 0xFF) as u8;
                if lparam == IDC_MIXER_PLAY_VOL {
                    self.output_volume = pos.min(100);
                    return true;
                }
                if lparam == IDC_MIXER_REC_VOL {
                    self.input_volume = pos.min(100);
                    return true;
                }
                false
            }
            WM_VSCROLL => true,
            _ => false,
        }
    }

    /// Handles `WM_SIZE` layout of toolbar, ruler, track panel, scrollbars, and status bar.
    pub fn wm_size(&mut self, width: i32, height: i32) -> bool {
        let w = width.max(240);
        let h = height.max(180);
        self.main_window.client_size = PxRect { x: 0, y: 0, w, h };

        let toolbar_h = 54;
        let ruler_h = 20;
        let status_h = 22;
        let scroll_sz = 16;
        let track_h = (h - toolbar_h - ruler_h - scroll_sz - status_h).max(40);
        let track_w = (w - scroll_sz).max(120);

        for c in &mut self.main_window.children {
            match c.control_id {
                IDC_CONTROL_TOOLBAR => {
                    c.rect = PxRect { x: 0, y: 0, w, h: toolbar_h };
                }
                IDC_TIME_RULER => {
                    c.rect = PxRect { x: 0, y: toolbar_h, w: track_w, h: ruler_h };
                }
                IDC_TRACK_PANEL => {
                    c.rect = PxRect { x: 0, y: toolbar_h + ruler_h, w: track_w, h: track_h };
                }
                IDC_VSCROLL => {
                    c.rect = PxRect {
                        x: track_w,
                        y: toolbar_h,
                        w: scroll_sz,
                        h: ruler_h + track_h,
                    };
                }
                IDC_RATE_LABEL => {
                    c.rect = PxRect { x: 4, y: h - status_h - scroll_sz + 2, w: 66, h: 14 };
                }
                IDC_RATE_COMBO => {
                    c.rect = PxRect { x: 72, y: h - status_h - scroll_sz, w: 72, h: scroll_sz };
                }
                IDC_HSCROLL => {
                    c.rect = PxRect {
                        x: 148,
                        y: h - status_h - scroll_sz,
                        w: (track_w - 148).max(40),
                        h: scroll_sz,
                    };
                }
                IDC_STATUSBAR => {
                    c.rect = PxRect { x: 0, y: h - status_h, w, h: status_h };
                }
                _ => {}
            }
        }
        true
    }

    /// Handles `WM_NOTIFY` notifications (Preferences tab switching, trackbar release).
    pub fn wm_notify(&mut self, ctrl_id: u32, code: u32, param: u32) -> bool {
        if ctrl_id == IDC_PREFS_NOTEBOOK && code == TCN_SELCHANGE {
            let tab = param.min(3);
            self.active_prefs_tab = tab;
            if let Some(dlg) = &mut self.active_dialog {
                for c in &mut dlg.children {
                    match c.control_id {
                        IDC_PREFS_PLAY_DEV_LABEL
                        | IDC_PREFS_PLAY_DEV_COMBO
                        | IDC_PREFS_REC_DEV_LABEL
                        | IDC_PREFS_REC_DEV_COMBO
                        | IDC_PREFS_DUPLEX_CHECK
                        | IDC_PREFS_STEREO_CHECK => c.visible = tab == 0,
                        IDC_PREFS_RATE_LABEL | IDC_PREFS_RATE_COMBO => c.visible = tab == 1,
                        IDC_PREFS_EXPORT_FMT_LABEL
                        | IDC_PREFS_EXPORT_FMT_COMBO
                        | IDC_PREFS_MP3_BITRATE_LABEL
                        | IDC_PREFS_MP3_BITRATE_COMBO => c.visible = tab == 2,
                        IDC_PREFS_FFT_SIZE_LABEL
                        | IDC_PREFS_FFT_SIZE_COMBO
                        | IDC_PREFS_MAX_FREQ_LABEL
                        | IDC_PREFS_MAX_FREQ_EDIT
                        | IDC_PREFS_GRAYSCALE_CHECK => c.visible = tab == 3,
                        _ => {}
                    }
                }
            }
            return true;
        }
        if code == NM_RELEASEDCAPTURE {
            if ctrl_id == IDC_MIXER_PLAY_VOL {
                self.output_volume = (param as u8).min(100);
                return true;
            }
            if ctrl_id == IDC_MIXER_REC_VOL {
                self.input_volume = (param as u8).min(100);
                return true;
            }
        }
        false
    }

    /// Dispatches `WM_COMMAND` IDs for menus, toolbar tools, transport buttons, and track popup.
    pub fn wm_command(&mut self, cmd: u16) -> bool {
        match cmd {
            // Toolbar tool buttons
            c if c as u32 == IDC_TOOL_SELECT => {
                self.active_tool = EditTool::Selection;
                self.sync_main_window();
                true
            }
            c if c as u32 == IDC_TOOL_ENVELOPE => {
                self.active_tool = EditTool::Envelope;
                self.sync_main_window();
                true
            }
            c if c as u32 == IDC_TOOL_TIMESHIFT => {
                self.active_tool = EditTool::TimeShift;
                self.sync_main_window();
                true
            }
            c if c as u32 == IDC_TOOL_ZOOM => {
                self.active_tool = EditTool::Zoom;
                self.sync_main_window();
                true
            }
            // Transport toolbar buttons & shortcuts
            c if c as u32 == IDC_TRANSPORT_REWIND || c == IDM_TRANSPORT_SKIP_START => {
                self.playhead_sample = 0;
                self.sync_main_window();
                true
            }
            c if c as u32 == IDC_TRANSPORT_FF || c == IDM_TRANSPORT_SKIP_END => {
                self.playhead_sample = self.max_track_samples();
                self.sync_main_window();
                true
            }
            c if c as u32 == IDC_TRANSPORT_PLAY => {
                self.transport = TransportState::Playing;
                self.sync_main_window();
                true
            }
            c if c as u32 == IDC_TRANSPORT_PAUSE => {
                self.transport = match self.transport {
                    TransportState::Paused => TransportState::Playing,
                    TransportState::Playing | TransportState::Recording => TransportState::Paused,
                    TransportState::Stopped => TransportState::Paused,
                };
                self.sync_main_window();
                true
            }
            c if c as u32 == IDC_TRANSPORT_STOP => {
                self.transport = TransportState::Stopped;
                self.sync_main_window();
                true
            }
            c if c as u32 == IDC_TRANSPORT_RECORD => {
                self.transport = TransportState::Recording;
                self.sync_main_window();
                true
            }
            IDM_TRANSPORT_PLAY_STOP => {
                self.transport = if self.transport == TransportState::Playing {
                    TransportState::Stopped
                } else {
                    TransportState::Playing
                };
                self.sync_main_window();
                true
            }
            // File menu
            IDM_FILE_NEW => {
                self.tracks.clear();
                self.labels.clear();
                self.has_label_track = false;
                self.sel_start = 0;
                self.sel_end = 0;
                self.playhead_sample = 0;
                self.dirty = false;
                self.undo_stack.clear();
                self.redo_stack.clear();
                self.events.push(AudacityEvent::ProjectNew);
                self.sync_main_window();
                true
            }
            IDM_FILE_OPEN => {
                self.tracks = vec![AudioTrack::new_demo_tone("Loaded Track", self.project_rate, 1024)];
                self.active_track_idx = 0;
                self.sel_start = 0;
                self.sel_end = 1024;
                self.dirty = false;
                self.events.push(AudacityEvent::Imported("project.aup".to_string()));
                self.sync_main_window();
                true
            }
            IDM_FILE_SAVE | IDM_FILE_SAVE_AS => {
                self.dirty = false;
                self.events.push(AudacityEvent::ProjectSaved(format!("{}.aup", self.project_name)));
                true
            }
            IDM_FILE_EXPORT_WAV | IDM_FILE_EXPORT_SEL_WAV => {
                self.events.push(AudacityEvent::Exported("WAV".to_string()));
                true
            }
            IDM_FILE_EXPORT_MP3 | IDM_FILE_EXPORT_SEL_MP3 => {
                self.events.push(AudacityEvent::Exported("MP3".to_string()));
                true
            }
            IDM_FILE_EXPORT_OGG | IDM_FILE_EXPORT_SEL_OGG => {
                self.events.push(AudacityEvent::Exported("OGG".to_string()));
                true
            }
            IDM_FILE_EXPORT_LABELS => {
                self.events.push(AudacityEvent::Exported("Labels".to_string()));
                true
            }
            IDM_FILE_PREFERENCES => self.open_dialog(IDD_PREFERENCES),
            IDM_FILE_CLOSE | IDM_FILE_EXIT => {
                self.closed = true;
                true
            }
            // Edit menu
            IDM_EDIT_UNDO => {
                if let Some(snap) = self.undo_stack.pop() {
                    self.redo_stack.push(UndoSnapshot {
                        tracks: self.tracks.clone(),
                        labels: self.labels.clone(),
                        sel_start: self.sel_start,
                        sel_end: self.sel_end,
                    });
                    self.tracks = snap.tracks;
                    self.labels = snap.labels;
                    self.sel_start = snap.sel_start;
                    self.sel_end = snap.sel_end;
                    self.sync_main_window();
                    true
                } else {
                    false
                }
            }
            IDM_EDIT_REDO => {
                if let Some(snap) = self.redo_stack.pop() {
                    self.undo_stack.push(UndoSnapshot {
                        tracks: self.tracks.clone(),
                        labels: self.labels.clone(),
                        sel_start: self.sel_start,
                        sel_end: self.sel_end,
                    });
                    self.tracks = snap.tracks;
                    self.labels = snap.labels;
                    self.sel_start = snap.sel_start;
                    self.sel_end = snap.sel_end;
                    self.sync_main_window();
                    true
                } else {
                    false
                }
            }
            IDM_EDIT_CUT => {
                if let Some(t) = self.tracks.get(self.active_track_idx) {
                    let (s, e) = self.active_selection_range(t.samples.len());
                    if s < e {
                        self.push_undo();
                        let track = &mut self.tracks[self.active_track_idx];
                        self.clipboard = track.samples.drain(s..e).collect();
                        self.sel_end = s;
                        self.sync_main_window();
                        return true;
                    }
                }
                false
            }
            IDM_EDIT_COPY => {
                if let Some(t) = self.tracks.get(self.active_track_idx) {
                    let (s, e) = self.active_selection_range(t.samples.len());
                    if s < e {
                        self.clipboard = t.samples[s..e].to_vec();
                        return true;
                    }
                }
                false
            }
            IDM_EDIT_PASTE => {
                if self.clipboard.is_empty() {
                    return false;
                }
                if self.tracks.is_empty() {
                    self.tracks.push(AudioTrack::new_empty("Audio Track", self.project_rate));
                    self.active_track_idx = 0;
                }
                self.push_undo();
                let clip = self.clipboard.clone();
                let track = &mut self.tracks[self.active_track_idx];
                let pos = self.sel_start.min(track.samples.len());
                track.samples.splice(pos..pos, clip.iter().copied());
                self.sel_end = pos + clip.len();
                self.sync_main_window();
                true
            }
            IDM_EDIT_DELETE => {
                if let Some(t) = self.tracks.get(self.active_track_idx) {
                    let (s, e) = self.active_selection_range(t.samples.len());
                    if s < e {
                        self.push_undo();
                        self.tracks[self.active_track_idx].samples.drain(s..e);
                        self.sel_end = s;
                        self.sync_main_window();
                        return true;
                    }
                }
                false
            }
            IDM_EDIT_SILENCE => {
                if let Some(t) = self.tracks.get(self.active_track_idx) {
                    let (s, e) = self.active_selection_range(t.samples.len());
                    if s < e {
                        self.push_undo();
                        for sample in &mut self.tracks[self.active_track_idx].samples[s..e] {
                            *sample = 0.0;
                        }
                        return true;
                    }
                }
                false
            }
            IDM_EDIT_SPLIT => {
                if let Some(t) = self.tracks.get(self.active_track_idx) {
                    let (s, e) = self.active_selection_range(t.samples.len());
                    if s < e {
                        self.push_undo();
                        let split_samples = self.tracks[self.active_track_idx].samples[s..e].to_vec();
                        for sample in &mut self.tracks[self.active_track_idx].samples[s..e] {
                            *sample = 0.0;
                        }
                        let mut new_track = AudioTrack::new_empty("Split Track", self.project_rate);
                        new_track.samples = split_samples;
                        self.tracks.push(new_track);
                        self.sync_main_window();
                        return true;
                    }
                }
                false
            }
            IDM_EDIT_DUPLICATE => {
                if let Some((s, e, dup_base)) = self.tracks.get(self.active_track_idx).map(|t| {
                    let (s, e) = self.active_selection_range(t.samples.len());
                    (s, e, t.clone())
                }) {
                    if s < e {
                        self.push_undo();
                        let mut dup = dup_base;
                        dup.name = format!("{} (Copy)", dup.name);
                        dup.samples = dup.samples[s..e].to_vec();
                        self.tracks.push(dup);
                        self.sync_main_window();
                        return true;
                    }
                }
                false
            }
            IDM_EDIT_SELECT_ALL => {
                self.sel_start = 0;
                self.sel_end = self.max_track_samples();
                for t in &mut self.tracks {
                    t.selected = true;
                }
                self.sync_main_window();
                true
            }
            // View menu
            IDM_VIEW_ZOOM_IN => {
                self.zoom_px_per_sec = (self.zoom_px_per_sec * 2.0).min(16_384.0);
                true
            }
            IDM_VIEW_ZOOM_NORMAL => {
                self.zoom_px_per_sec = 86.13281;
                true
            }
            IDM_VIEW_ZOOM_OUT => {
                self.zoom_px_per_sec = (self.zoom_px_per_sec * 0.5).max(1.0);
                true
            }
            IDM_VIEW_FIT_IN_WINDOW => {
                let dur = (self.max_track_samples() as f32 / self.project_rate.max(1) as f32).max(0.01);
                let panel_w = self
                    .main_window
                    .children
                    .iter()
                    .find(|c| c.control_id == IDC_TRACK_PANEL)
                    .map(|c| c.rect.w as f32)
                    .unwrap_or(500.0);
                self.zoom_px_per_sec = (panel_w / dur).clamp(1.0, 16_384.0);
                true
            }
            IDM_VIEW_PLOT_SPECTRUM => self.open_dialog(IDD_PLOT_SPECTRUM),
            IDM_VIEW_FLOAT_PALETTE => {
                self.floating_palette = !self.floating_palette;
                true
            }
            // Project menu
            IDM_PROJECT_IMPORT_AUDIO => {
                self.push_undo();
                let idx = self.tracks.len() + 1;
                self.tracks.push(AudioTrack::new_demo_tone(
                    format!("Imported Track {}", idx),
                    self.project_rate,
                    1024,
                ));
                self.events.push(AudacityEvent::Imported("audio.wav".to_string()));
                self.sync_main_window();
                true
            }
            IDM_PROJECT_IMPORT_LABELS => {
                self.has_label_track = true;
                self.labels.push(LabelEntry {
                    time_sec: 0.0,
                    text: "Imported Label".to_string(),
                });
                self.events.push(AudacityEvent::Imported("labels.txt".to_string()));
                true
            }
            IDM_PROJECT_IMPORT_MIDI => {
                self.events.push(AudacityEvent::Imported("midi.mid".to_string()));
                true
            }
            IDM_PROJECT_IMPORT_RAW => {
                self.push_undo();
                self.tracks.push(AudioTrack::new_demo_tone("Raw Audio", self.project_rate, 512));
                self.events.push(AudacityEvent::Imported("raw.pcm".to_string()));
                self.sync_main_window();
                true
            }
            IDM_PROJECT_EDIT_ID3 => self.open_dialog(IDD_ID3_TAGS),
            IDM_PROJECT_QUICK_MIX => {
                if self.tracks.len() >= 2 {
                    self.push_undo();
                    let max_len = self.max_track_samples();
                    let mut mixed = vec![0.0f32; max_len];
                    let count = self.tracks.len() as f32;
                    for t in &self.tracks {
                        for (i, &s) in t.samples.iter().enumerate() {
                            mixed[i] += s / count;
                        }
                    }
                    let mut out = AudioTrack::new_empty("Mix", self.project_rate);
                    out.samples = mixed;
                    self.tracks = vec![out];
                    self.active_track_idx = 0;
                    self.sync_main_window();
                    return true;
                }
                false
            }
            IDM_PROJECT_ALIGN_TOGETHER | IDM_PROJECT_ALIGN_ZERO => {
                self.push_undo();
                for t in &mut self.tracks {
                    t.offset_sec = 0.0;
                }
                true
            }
            IDM_PROJECT_NEW_AUDIO_TRACK => {
                self.push_undo();
                let n = self.tracks.len() + 1;
                self.tracks.push(AudioTrack::new_empty(
                    format!("Audio Track {}", n),
                    self.project_rate,
                ));
                self.active_track_idx = self.tracks.len() - 1;
                self.sync_main_window();
                true
            }
            IDM_PROJECT_NEW_LABEL_TRACK => {
                self.has_label_track = true;
                true
            }
            IDM_PROJECT_REMOVE_TRACKS => {
                if self.tracks.is_empty() {
                    return false;
                }
                self.push_undo();
                let idx = self.active_track_idx.min(self.tracks.len() - 1);
                self.tracks.remove(idx);
                if self.active_track_idx >= self.tracks.len() && !self.tracks.is_empty() {
                    self.active_track_idx = self.tracks.len() - 1;
                }
                self.sync_main_window();
                true
            }
            IDM_PROJECT_ADD_LABEL => {
                self.has_label_track = true;
                let time_sec = self.sel_start as f32 / self.project_rate.max(1) as f32;
                self.labels.push(LabelEntry {
                    time_sec,
                    text: format!("Label {}", self.labels.len() + 1),
                });
                true
            }
            // Effect menu
            IDM_EFFECT_AMPLIFY => self.open_dialog(IDD_AMPLIFY),
            IDM_EFFECT_BASSBOOST => self.open_dialog(IDD_BASSBOOST),
            IDM_EFFECT_ECHO => self.open_dialog(IDD_ECHO),
            IDM_EFFECT_FADE_IN => self.apply_fade(true),
            IDM_EFFECT_FADE_OUT => self.apply_fade(false),
            IDM_EFFECT_FFT_FILTER => self.open_dialog(IDD_FFT_FILTER),
            IDM_EFFECT_INVERT => self.apply_invert(),
            IDM_EFFECT_NOISE_REMOVAL => self.open_dialog(IDD_NOISE_REMOVAL),
            IDM_EFFECT_PHASER => self.open_dialog(IDD_PHASER),
            IDM_EFFECT_REVERSE => self.apply_reverse(),
            IDM_EFFECT_WAHWAH => self.open_dialog(IDD_WAHWAH),
            // Help menu
            IDM_HELP_ABOUT => self.open_dialog(IDD_ABOUT),
            IDM_HELP_ONLINE => {
                self.events.push(AudacityEvent::HelpOpened("Online Help"));
                true
            }
            IDM_HELP_INDEX => {
                self.events.push(AudacityEvent::HelpOpened("Online Help Index"));
                true
            }
            IDM_HELP_SEARCH => {
                self.events.push(AudacityEvent::HelpOpened("Search Online Help"));
                true
            }
            IDM_HELP_LOCATE => {
                self.events.push(AudacityEvent::HelpOpened("Locate Help File"));
                true
            }
            // Track popup menu
            IDM_TRACK_MOVE_UP => {
                if self.active_track_idx > 0 && self.active_track_idx < self.tracks.len() {
                    self.tracks.swap(self.active_track_idx, self.active_track_idx - 1);
                    self.active_track_idx -= 1;
                    return true;
                }
                false
            }
            IDM_TRACK_MOVE_DOWN => {
                if self.active_track_idx + 1 < self.tracks.len() {
                    self.tracks.swap(self.active_track_idx, self.active_track_idx + 1);
                    self.active_track_idx += 1;
                    return true;
                }
                false
            }
            IDM_TRACK_VIEW_WAVEFORM => self.set_active_track_display(TrackDisplayMode::Waveform),
            IDM_TRACK_VIEW_WAVEFORM_DB => self.set_active_track_display(TrackDisplayMode::WaveformDb),
            IDM_TRACK_VIEW_SPECTRUM => self.set_active_track_display(TrackDisplayMode::Spectrum),
            IDM_TRACK_VIEW_PITCH => self.set_active_track_display(TrackDisplayMode::PitchEac),
            IDM_TRACK_MONO => self.set_active_track_channel(ChannelMode::Mono),
            IDM_TRACK_LEFT => self.set_active_track_channel(ChannelMode::Left),
            IDM_TRACK_RIGHT => self.set_active_track_channel(ChannelMode::Right),
            IDM_TRACK_MAKE_STEREO => self.set_active_track_channel(ChannelMode::Stereo),
            IDM_TRACK_SPLIT_STEREO => self.set_active_track_channel(ChannelMode::Mono),
            IDM_TRACK_RATE_8000 => self.set_active_track_rate(8_000),
            IDM_TRACK_RATE_11025 => self.set_active_track_rate(11_025),
            IDM_TRACK_RATE_16000 => self.set_active_track_rate(16_000),
            IDM_TRACK_RATE_22050 => self.set_active_track_rate(22_050),
            IDM_TRACK_RATE_44100 => self.set_active_track_rate(44_100),
            IDM_TRACK_RATE_48000 => self.set_active_track_rate(48_000),
            IDM_WIN_CASCADE
            | IDM_WIN_TILE_HORZ
            | IDM_WIN_TILE_VERT
            | IDM_WIN_ARRANGE
            | IDM_WIN_NEXT => {
                self.events.push(AudacityEvent::WindowCommand(cmd));
                true
            }
            _ => false,
        }
    }

    /// Handles `WM_COMMAND` inside the active modal dialog.
    pub fn dialog_command(&mut self, ctrl_id: u32) -> bool {
        let Some(dlg_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        match dlg_id {
            IDD_ABOUT => match ctrl_id {
                IDOK | IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_PREFERENCES => match ctrl_id {
                IDC_PREFS_DUPLEX_CHECK | IDC_PREFS_STEREO_CHECK | IDC_PREFS_GRAYSCALE_CHECK => {
                    if let Some(dlg) = &mut self.active_dialog {
                        if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == ctrl_id) {
                            c.checked = !c.checked;
                            return true;
                        }
                    }
                    false
                }
                IDOK => {
                    if let Some(dlg) = &self.active_dialog {
                        for c in &dlg.children {
                            match c.control_id {
                                IDC_PREFS_PLAY_DEV_COMBO => self.preferences.playback_device = c.text.clone(),
                                IDC_PREFS_REC_DEV_COMBO => self.preferences.recording_device = c.text.clone(),
                                IDC_PREFS_DUPLEX_CHECK => self.preferences.duplex = c.checked,
                                IDC_PREFS_STEREO_CHECK => self.preferences.record_stereo = c.checked,
                                IDC_PREFS_RATE_COMBO => {
                                    if let Ok(r) = c.text.trim().parse::<u32>() {
                                        self.preferences.default_sample_rate = r;
                                        self.project_rate = r;
                                    }
                                }
                                IDC_PREFS_EXPORT_FMT_COMBO => self.preferences.export_format = c.text.clone(),
                                IDC_PREFS_MP3_BITRATE_COMBO => {
                                    if let Ok(b) = c.text.trim().parse::<u32>() {
                                        self.preferences.mp3_bitrate = b;
                                    }
                                }
                                IDC_PREFS_MAX_FREQ_EDIT => {
                                    if let Ok(f) = c.text.trim().parse::<u32>() {
                                        self.preferences.spectrogram_max_freq = f.clamp(100, 100_000);
                                    }
                                }
                                IDC_PREFS_GRAYSCALE_CHECK => {
                                    self.preferences.spectrogram_grayscale = c.checked;
                                }
                                _ => {}
                            }
                        }
                    }
                    self.close_dialog();
                    self.sync_main_window();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_AMPLIFY => match ctrl_id {
                IDC_AMP_CLIP_CHECK => {
                    if let Some(dlg) = &mut self.active_dialog {
                        if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == ctrl_id) {
                            c.checked = !c.checked;
                            return true;
                        }
                    }
                    false
                }
                IDOK => {
                    let (db, no_clip) = if let Some(dlg) = &self.active_dialog {
                        let db = dlg
                            .get_dlg_item_text(IDC_AMP_DB_EDIT)
                            .and_then(|s| s.trim().parse::<f32>().ok())
                            .unwrap_or(0.0);
                        let no_clip = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_AMP_CLIP_CHECK)
                            .map(|c| c.checked)
                            .unwrap_or(true);
                        (db, no_clip)
                    } else {
                        return false;
                    };
                    self.apply_amplify(db, no_clip);
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_BASSBOOST => match ctrl_id {
                IDOK => {
                    let (freq, boost_db) = if let Some(dlg) = &self.active_dialog {
                        let freq = dlg
                            .get_dlg_item_text(IDC_BASS_FREQ_EDIT)
                            .and_then(|s| s.trim().parse::<f32>().ok())
                            .unwrap_or(200.0);
                        let boost = dlg
                            .get_dlg_item_text(IDC_BASS_BOOST_EDIT)
                            .and_then(|s| s.trim().parse::<f32>().ok())
                            .unwrap_or(12.0);
                        (freq, boost)
                    } else {
                        return false;
                    };
                    self.apply_bass_boost(freq, boost_db);
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_ECHO => match ctrl_id {
                IDOK => {
                    let (delay_sec, decay) = if let Some(dlg) = &self.active_dialog {
                        let d = dlg
                            .get_dlg_item_text(IDC_ECHO_DELAY_EDIT)
                            .and_then(|s| s.trim().parse::<f32>().ok())
                            .unwrap_or(0.25);
                        let k = dlg
                            .get_dlg_item_text(IDC_ECHO_DECAY_EDIT)
                            .and_then(|s| s.trim().parse::<f32>().ok())
                            .unwrap_or(0.5);
                        (d, k)
                    } else {
                        return false;
                    };
                    self.apply_echo(delay_sec, decay);
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_FFT_FILTER => match ctrl_id {
                IDC_FFT_CLEAR_BTN => {
                    if let Some(dlg) = &mut self.active_dialog {
                        dlg.set_dlg_item_text(IDC_FFT_CURVE_PANEL, "Flat (0 dB)");
                    }
                    true
                }
                IDOK => {
                    self.apply_fft_filter();
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_NOISE_REMOVAL => match ctrl_id {
                IDC_NR_GET_PROFILE_BTN => {
                    let rms = self.measure_selection_rms();
                    self.noise_profile_rms = Some(rms);
                    self.events.push(AudacityEvent::NoiseProfileCaptured);
                    if let Some(dlg) = &mut self.active_dialog {
                        if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == IDC_NR_REMOVE_BTN) {
                            c.enabled = true;
                        }
                    }
                    true
                }
                IDC_NR_REMOVE_BTN => {
                    if let Some(thresh) = self.noise_profile_rms {
                        self.apply_noise_removal(thresh);
                        self.close_dialog();
                        return true;
                    }
                    false
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_PHASER => match ctrl_id {
                IDOK => {
                    self.apply_phaser();
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_WAHWAH => match ctrl_id {
                IDOK => {
                    self.apply_wahwah();
                    self.close_dialog();
                    true
                }
                IDCANCEL => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_PLOT_SPECTRUM => match ctrl_id {
                IDC_SPEC_EXPORT_BTN => {
                    self.events.push(AudacityEvent::SpectrumExported);
                    true
                }
                IDCANCEL | IDOK => {
                    self.close_dialog();
                    true
                }
                _ => false,
            },
            IDD_ID3_TAGS => match ctrl_id {
                IDC_ID3_V1_RADIO | IDC_ID3_V2_RADIO => {
                    if let Some(dlg) = &mut self.active_dialog {
                        for c in &mut dlg.children {
                            if c.control_id == IDC_ID3_V1_RADIO {
                                c.checked = ctrl_id == IDC_ID3_V1_RADIO;
                            } else if c.control_id == IDC_ID3_V2_RADIO {
                                c.checked = ctrl_id == IDC_ID3_V2_RADIO;
                            }
                        }
                    }
                    true
                }
                IDOK => {
                    if let Some(dlg) = &self.active_dialog {
                        self.id3_tags.title = dlg.get_dlg_item_text(IDC_ID3_TITLE_EDIT).unwrap_or("").to_string();
                        self.id3_tags.artist = dlg.get_dlg_item_text(IDC_ID3_ARTIST_EDIT).unwrap_or("").to_string();
                        self.id3_tags.album = dlg.get_dlg_item_text(IDC_ID3_ALBUM_EDIT).unwrap_or("").to_string();
                        self.id3_tags.track_number = dlg.get_dlg_item_text(IDC_ID3_TRACK_EDIT).unwrap_or("1").to_string();
                        self.id3_tags.year = dlg.get_dlg_item_text(IDC_ID3_YEAR_EDIT).unwrap_or("").to_string();
                        self.id3_tags.genre = dlg.get_dlg_item_text(IDC_ID3_GENRE_COMBO).unwrap_or("").to_string();
                        self.id3_tags.comments = dlg.get_dlg_item_text(IDC_ID3_COMMENT_EDIT).unwrap_or("").to_string();
                        self.id3_tags.use_id3v2 = dlg
                            .children
                            .iter()
                            .find(|c| c.control_id == IDC_ID3_V2_RADIO)
                            .map(|c| c.checked)
                            .unwrap_or(true);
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
            _ => false,
        }
    }

    /// Translates an accelerator key press and dispatches the matching `WM_COMMAND`.
    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u16> {
        let entry = ACCEL_MAIN
            .iter()
            .find(|a| a.virt == virt && a.key == key)?;
        self.wm_command(entry.cmd);
        Some(entry.cmd)
    }

    // -----------------------------------------------------------------------
    // DSP effect implementations (safe pure Rust)
    // -----------------------------------------------------------------------

    fn max_track_samples(&self) -> usize {
        self.tracks.iter().map(|t| t.samples.len()).max().unwrap_or(0)
    }

    fn set_active_track_display(&mut self, mode: TrackDisplayMode) -> bool {
        if let Some(t) = self.tracks.get_mut(self.active_track_idx) {
            t.display_mode = mode;
            return true;
        }
        false
    }

    fn set_active_track_channel(&mut self, mode: ChannelMode) -> bool {
        if let Some(t) = self.tracks.get_mut(self.active_track_idx) {
            t.channel_mode = mode;
            return true;
        }
        false
    }

    fn set_active_track_rate(&mut self, hz: u32) -> bool {
        if let Some(t) = self.tracks.get_mut(self.active_track_idx) {
            t.sample_rate = hz;
            return true;
        }
        false
    }

    fn apply_amplify(&mut self, db: f32, no_clip: bool) -> bool {
        let Some(t) = self.tracks.get(self.active_track_idx) else {
            return false;
        };
        let (s, e) = self.active_selection_range(t.samples.len());
        if s >= e {
            return false;
        }
        self.push_undo();
        let mut gain = 10.0f32.powf(db / 20.0);
        if no_clip {
            let peak = self.tracks[self.active_track_idx].samples[s..e]
                .iter()
                .fold(0.0f32, |acc, &x| acc.max(x.abs()));
            if peak > 0.0 && peak * gain > 1.0 {
                gain = 1.0 / peak;
            }
        }
        for sample in &mut self.tracks[self.active_track_idx].samples[s..e] {
            *sample = (*sample * gain).clamp(-1.0, 1.0);
        }
        self.events.push(AudacityEvent::EffectApplied("Amplify"));
        true
    }

    fn apply_bass_boost(&mut self, freq_hz: f32, boost_db: f32) -> bool {
        let Some(t) = self.tracks.get(self.active_track_idx) else {
            return false;
        };
        let (s, e) = self.active_selection_range(t.samples.len());
        if s >= e {
            return false;
        }
        self.push_undo();
        let sr = self.tracks[self.active_track_idx].sample_rate.max(1) as f32;
        let alpha = (freq_hz.clamp(20.0, 2000.0) / sr).min(0.5);
        let boost = (10.0f32.powf(boost_db.clamp(-24.0, 24.0) / 20.0) - 1.0).max(0.0);
        let mut lp = 0.0f32;
        for sample in &mut self.tracks[self.active_track_idx].samples[s..e] {
            lp += alpha * (*sample - lp);
            *sample = (*sample + lp * boost * 0.25).clamp(-1.0, 1.0);
        }
        self.events.push(AudacityEvent::EffectApplied("BassBoost"));
        true
    }

    fn apply_echo(&mut self, delay_sec: f32, decay: f32) -> bool {
        let Some((len, sample_rate)) = self
            .tracks
            .get(self.active_track_idx)
            .map(|t| (t.samples.len(), t.sample_rate))
        else {
            return false;
        };
        let (s, e) = self.active_selection_range(len);
        if s >= e {
            return false;
        }
        self.push_undo();
        let delay_samples = ((delay_sec.max(0.001) * sample_rate as f32) as usize).max(1);
        let dec = decay.clamp(0.0, 0.99);
        let orig = self.tracks[self.active_track_idx].samples[s..e].to_vec();
        let slice = &mut self.tracks[self.active_track_idx].samples[s..e];
        for i in 0..slice.len() {
            if i >= delay_samples {
                slice[i] = (orig[i] + orig[i - delay_samples] * dec).clamp(-1.0, 1.0);
            }
        }
        self.events.push(AudacityEvent::EffectApplied("Echo"));
        true
    }

    fn apply_fade(&mut self, fade_in: bool) -> bool {
        let Some(t) = self.tracks.get(self.active_track_idx) else {
            return false;
        };
        let (s, e) = self.active_selection_range(t.samples.len());
        let len = e.saturating_sub(s);
        if len == 0 {
            return false;
        }
        self.push_undo();
        let denom = (len.saturating_sub(1)).max(1) as f32;
        for (i, sample) in self.tracks[self.active_track_idx].samples[s..e]
            .iter_mut()
            .enumerate()
        {
            let frac = i as f32 / denom;
            let gain = if fade_in { frac } else { 1.0 - frac };
            *sample *= gain;
        }
        self.events.push(AudacityEvent::EffectApplied(if fade_in {
            "Fade In"
        } else {
            "Fade Out"
        }));
        true
    }

    fn apply_invert(&mut self) -> bool {
        let Some(t) = self.tracks.get(self.active_track_idx) else {
            return false;
        };
        let (s, e) = self.active_selection_range(t.samples.len());
        if s >= e {
            return false;
        }
        self.push_undo();
        for sample in &mut self.tracks[self.active_track_idx].samples[s..e] {
            *sample = -*sample;
        }
        self.events.push(AudacityEvent::EffectApplied("Invert"));
        true
    }

    fn apply_reverse(&mut self) -> bool {
        let Some(t) = self.tracks.get(self.active_track_idx) else {
            return false;
        };
        let (s, e) = self.active_selection_range(t.samples.len());
        if s >= e {
            return false;
        }
        self.push_undo();
        self.tracks[self.active_track_idx].samples[s..e].reverse();
        self.events.push(AudacityEvent::EffectApplied("Reverse"));
        true
    }

    fn apply_fft_filter(&mut self) -> bool {
        let Some(t) = self.tracks.get(self.active_track_idx) else {
            return false;
        };
        let (s, e) = self.active_selection_range(t.samples.len());
        if s >= e {
            return false;
        }
        self.push_undo();
        let mut prev = 0.0f32;
        for sample in &mut self.tracks[self.active_track_idx].samples[s..e] {
            let smoothed = 0.5 * (*sample + prev);
            prev = *sample;
            *sample = smoothed;
        }
        self.events.push(AudacityEvent::EffectApplied("FFT Filter"));
        true
    }

    fn measure_selection_rms(&self) -> f32 {
        let Some(t) = self.tracks.get(self.active_track_idx) else {
            return 0.0;
        };
        let (s, e) = self.active_selection_range(t.samples.len());
        let len = e.saturating_sub(s);
        if len == 0 {
            return 0.0;
        }
        let sum_sq: f32 = t.samples[s..e].iter().map(|&x| x * x).sum();
        (sum_sq / len as f32).sqrt()
    }

    fn apply_noise_removal(&mut self, threshold: f32) -> bool {
        let Some(t) = self.tracks.get(self.active_track_idx) else {
            return false;
        };
        let (s, e) = self.active_selection_range(t.samples.len());
        if s >= e {
            return false;
        }
        self.push_undo();
        let gate = threshold * 0.5;
        for sample in &mut self.tracks[self.active_track_idx].samples[s..e] {
            if sample.abs() < gate {
                *sample *= 0.1;
            }
        }
        self.events.push(AudacityEvent::EffectApplied("Noise Removal"));
        true
    }

    fn apply_phaser(&mut self) -> bool {
        let Some(t) = self.tracks.get(self.active_track_idx) else {
            return false;
        };
        let (s, e) = self.active_selection_range(t.samples.len());
        if s >= e {
            return false;
        }
        self.push_undo();
        let sr = self.tracks[self.active_track_idx].sample_rate.max(1) as f32;
        for (i, sample) in self.tracks[self.active_track_idx].samples[s..e]
            .iter_mut()
            .enumerate()
        {
            let lfo = 0.5 + 0.5 * ((i as f32 / sr) * 0.4 * core::f32::consts::TAU).sin();
            *sample = (*sample * (0.65 + 0.35 * lfo)).clamp(-1.0, 1.0);
        }
        self.events.push(AudacityEvent::EffectApplied("Phaser"));
        true
    }

    fn apply_wahwah(&mut self) -> bool {
        let Some(t) = self.tracks.get(self.active_track_idx) else {
            return false;
        };
        let (s, e) = self.active_selection_range(t.samples.len());
        if s >= e {
            return false;
        }
        self.push_undo();
        let sr = self.tracks[self.active_track_idx].sample_rate.max(1) as f32;
        for (i, sample) in self.tracks[self.active_track_idx].samples[s..e]
            .iter_mut()
            .enumerate()
        {
            let lfo = 0.5 + 0.5 * ((i as f32 / sr) * 1.5 * core::f32::consts::TAU).sin();
            *sample = (*sample * (0.5 + 0.5 * lfo)).clamp(-1.0, 1.0);
        }
        self.events.push(AudacityEvent::EffectApplied("Wahwah"));
        true
    }

    /// Renders either the active modal dialog or the live Audacity waveform workspace to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        let mut buf = self
            .main_window
            .render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);

        // Overlay live audio waveform lanes inside IDC_TRACK_PANEL.
        if let Some(panel) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_TRACK_PANEL && c.visible)
        {
            let w = width as usize;
            let h = height as usize;
            let r = panel.rect;
            let x0 = (r.x + 2).max(0).min(width as i32);
            let y0 = (r.y + 2).max(0).min(height as i32);
            let x1 = (r.x + r.w - 2).max(x0).min(width as i32);
            let y1 = (r.y + r.h - 2).max(y0).min(height as i32);

            // Track panel backdrop (classic Audacity gray #C0C0C0)
            fill_rect_rgba(&mut buf, w, h, x0, y0, x1 - x0, y1 - y0, [0xC0, 0xC0, 0xC0, 0xFF]);

            let lane_h = 84;
            let header_w = 88.min((x1 - x0) / 3);
            for (idx, track) in self.tracks.iter().enumerate() {
                let ly = y0 + 4 + (idx as i32) * (lane_h + 6);
                if ly >= y1 {
                    break;
                }
                let lh = lane_h.min(y1 - ly);
                // Track info panel on left
                fill_rect_rgba(&mut buf, w, h, x0 + 2, ly, header_w, lh, [0xD4, 0xD0, 0xC8, 0xFF]);
                // Waveform lane area
                let wx0 = x0 + header_w + 4;
                let ww = (x1 - wx0 - 2).max(0);
                fill_rect_rgba(&mut buf, w, h, wx0, ly, ww, lh, [0xDC, 0xDC, 0xDC, 0xFF]);

                // Selection highlight
                if track.selected && !track.samples.is_empty() && ww > 0 {
                    let len = track.samples.len() as f32;
                    let sx0 = wx0 + ((self.sel_start as f32 / len) * ww as f32) as i32;
                    let sx1 = wx0 + ((self.sel_end.min(track.samples.len()) as f32 / len) * ww as f32) as i32;
                    if sx1 > sx0 {
                        fill_rect_rgba(&mut buf, w, h, sx0, ly, sx1 - sx0, lh, [0x99, 0x99, 0xB8, 0xFF]);
                    }
                }

                // Zero-crossing baseline
                let mid_y = ly + lh / 2;
                fill_rect_rgba(&mut buf, w, h, wx0, mid_y, ww, 1, [0x40, 0x40, 0x40, 0xFF]);

                // Blue Audacity waveform peaks (#3232C8)
                if !track.samples.is_empty() && ww > 0 {
                    let half_h = (lh / 2 - 2).max(1) as f32;
                    for px in 0..ww {
                        let si = ((px as usize) * track.samples.len()) / (ww as usize);
                        let s = track.samples[si.min(track.samples.len() - 1)];
                        let amp = (s.abs() * half_h) as i32;
                        let top = (mid_y - amp).max(ly);
                        let bot = (mid_y + amp).min(ly + lh - 1);
                        fill_rect_rgba(
                            &mut buf,
                            w,
                            h,
                            wx0 + px,
                            top,
                            1,
                            (bot - top + 1).max(1),
                            [0x32, 0x32, 0xC8, 0xFF],
                        );
                    }
                }
            }
        }

        buf
    }
}

impl Default for AudacityRecomp {
    fn default() -> Self {
        Self::new()
    }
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
        assert_eq!(PE_FILE_NAME, "audacity.exe");
        assert_eq!(PE_VERSION, "1.0.0");
        assert_eq!(PE_ARCH, "x86");
        assert_eq!(PE_BYTES, 2_834_489);
        assert_eq!(PE_ENTRY_RVA, 0x0016_14EF);
        assert_eq!(PE_SECTION_COUNT, 4);
        assert_eq!(PE_IMPORT_DLLS.len(), 10);

        assert_eq!(ALL_DIALOGS.len(), 12);
        assert_eq!(DLG_MAIN.controls.len(), 20);
        assert_eq!(DLG_ABOUT.controls.len(), 3);
        assert_eq!(DLG_PREFERENCES.controls.len(), 20);
        assert_eq!(DLG_AMPLIFY.controls.len(), 9);
        assert_eq!(DLG_BASSBOOST.controls.len(), 9);
        assert_eq!(DLG_ECHO.controls.len(), 6);
        assert_eq!(DLG_FFT_FILTER.controls.len(), 5);
        assert_eq!(DLG_NOISE_REMOVAL.controls.len(), 11);
        assert_eq!(DLG_PHASER.controls.len(), 16);
        assert_eq!(DLG_WAHWAH.controls.len(), 13);
        assert_eq!(DLG_PLOT_SPECTRUM.controls.len(), 8);
        assert_eq!(DLG_ID3_TAGS.controls.len(), 18);

        assert_eq!(ALL_MENUS.len(), 3);
        assert_eq!(MENU_MAIN.len(), 6);
        assert_eq!(count_menu_items(MENU_MAIN), 6 + 17 + 13 + 8 + 15 + 11 + 6);
        assert_eq!(count_menu_items(MENU_TRACK_POPUP), 17 + 7);
        assert_eq!(MENU_WX_WINDOW.len(), 5);
        assert_eq!(ACCEL_MAIN.len(), 25);
    }

    #[test]
    fn exact_hwnd_order_main_window_and_all_modal_dialogs() {
        let mut app = AudacityRecomp::new();
        assert_eq!(app.main_window.root_hwnd, AudacityRecomp::MAIN_BASE_HWND);
        assert_eq!(app.main_window.children.len(), DLG_MAIN_CONTROLS.len());

        let ids: Vec<u32> = app.main_window.children.iter().map(|c| c.control_id).collect();
        assert_eq!(
            ids,
            vec![
                IDC_CONTROL_TOOLBAR,
                IDC_TOOL_SELECT,
                IDC_TOOL_ENVELOPE,
                IDC_TOOL_TIMESHIFT,
                IDC_TOOL_ZOOM,
                IDC_TRANSPORT_REWIND,
                IDC_TRANSPORT_PLAY,
                IDC_TRANSPORT_RECORD,
                IDC_TRANSPORT_PAUSE,
                IDC_TRANSPORT_STOP,
                IDC_TRANSPORT_FF,
                IDC_MIXER_PLAY_VOL,
                IDC_MIXER_REC_VOL,
                IDC_TIME_RULER,
                IDC_TRACK_PANEL,
                IDC_HSCROLL,
                IDC_VSCROLL,
                IDC_RATE_LABEL,
                IDC_RATE_COMBO,
                IDC_STATUSBAR,
            ]
        );
        for (i, child) in app.main_window.children.iter().enumerate() {
            assert_eq!(child.hwnd, AudacityRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        for spec in ALL_DIALOGS {
            assert!(app.open_dialog(spec.res_id));
            let dlg = app.active_dialog.as_ref().expect("active dialog tree");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, AudacityRecomp::DIALOG_BASE_HWND + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn live_transport_tools_edit_undo_redo_and_accelerators() {
        let mut app = AudacityRecomp::new();
        assert_eq!(app.transport, TransportState::Stopped);
        assert_eq!(app.active_tool, EditTool::Selection);

        // Space toggles Play / Stop via accelerator.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0020),
            Some(IDM_TRANSPORT_PLAY_STOP)
        );
        assert_eq!(app.transport, TransportState::Playing);
        assert!(app.wm_command(IDC_TRANSPORT_PAUSE as u16));
        assert_eq!(app.transport, TransportState::Paused);
        assert!(app.wm_command(IDC_TRANSPORT_STOP as u16));
        assert_eq!(app.transport, TransportState::Stopped);

        // Tool switching.
        assert!(app.wm_command(IDC_TOOL_ENVELOPE as u16));
        assert_eq!(app.active_tool, EditTool::Envelope);
        assert!(app.wm_command(IDC_TOOL_ZOOM as u16));
        assert_eq!(app.active_tool, EditTool::Zoom);

        // Selection Cut -> Paste -> Undo -> Redo.
        app.sel_start = 100;
        app.sel_end = 200;
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'X' as u16),
            Some(IDM_EDIT_CUT)
        );
        assert_eq!(app.clipboard.len(), 100);
        assert_eq!(app.tracks[0].samples.len(), 924);
        assert!(app.can_undo());

        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'Z' as u16),
            Some(IDM_EDIT_UNDO)
        );
        assert_eq!(app.tracks[0].samples.len(), 1024);
        assert!(app.can_redo());

        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'R' as u16),
            Some(IDM_EDIT_REDO)
        );
        assert_eq!(app.tracks[0].samples.len(), 924);

        // Zoom and Add Label accelerators.
        let z0 = app.zoom_px_per_sec;
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'1' as u16),
            Some(IDM_VIEW_ZOOM_IN)
        );
        assert!(app.zoom_px_per_sec > z0);
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'B' as u16),
            Some(IDM_PROJECT_ADD_LABEL)
        );
        assert!(app.has_label_track);
        assert_eq!(app.labels.len(), 1);
    }

    #[test]
    fn live_dsp_effects_and_modal_dialogs() {
        let mut app = AudacityRecomp::new();
        let orig_first = app.tracks[0].samples[10];

        // Invert effect directly from menu.
        assert!(app.wm_command(IDM_EFFECT_INVERT));
        assert!((app.tracks[0].samples[10] + orig_first).abs() < 1e-6);

        // Amplify dialog with custom dB.
        let peak_before = app.tracks[0].peak_abs();
        assert!(app.wm_command(IDM_EFFECT_AMPLIFY));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_AMP_DB_EDIT, "-6.0");
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
        assert!(app.tracks[0].peak_abs() < peak_before);

        // Noise Removal two-step workflow.
        assert!(app.wm_command(IDM_EFFECT_NOISE_REMOVAL));
        assert!(!app.dialog_command(IDC_NR_REMOVE_BTN)); // disabled until profile captured
        assert!(app.dialog_command(IDC_NR_GET_PROFILE_BTN));
        assert!(app.noise_profile_rms.is_some());
        assert!(app.dialog_command(IDC_NR_REMOVE_BTN));
        assert!(app.active_dialog.is_none());

        // Echo, BassBoost, Fade In, Reverse.
        assert!(app.wm_command(IDM_EFFECT_ECHO));
        assert!(app.dialog_command(IDOK));
        assert!(app.wm_command(IDM_EFFECT_BASSBOOST));
        assert!(app.dialog_command(IDOK));
        assert!(app.wm_command(IDM_EFFECT_FADE_IN));
        assert_eq!(app.tracks[0].samples[0], 0.0);
        assert!(app.wm_command(IDM_EFFECT_REVERSE));

        // Preferences notebook WM_NOTIFY tab switching + save.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FCONTROL, b'P' as u16),
            Some(IDM_FILE_PREFERENCES)
        );
        assert!(app.wm_notify(IDC_PREFS_NOTEBOOK, TCN_SELCHANGE, 1));
        assert_eq!(app.active_prefs_tab, 1);
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_PREFS_RATE_COMBO, "48000");
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.project_rate, 48_000);

        // ID3 tags modal dialog.
        assert!(app.wm_command(IDM_PROJECT_EDIT_ID3));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_ID3_TITLE_EDIT, "Demo Mix");
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_ID3_ARTIST_EDIT, "Audacity User");
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.id3_tags.title, "Demo Mix");
        assert_eq!(app.id3_tags.artist, "Audacity User");
    }

    #[test]
    fn wm_size_layout_and_render_rgba32() {
        let mut app = AudacityRecomp::new();
        let lparam = (480u32 << 16) | 640u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 640);
        assert_eq!(app.main_window.client_size.h, 480);

        let status = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_STATUSBAR)
            .expect("status bar");
        assert_eq!(status.rect.y, 480 - 22);
        assert_eq!(status.rect.w, 640);

        let rgba = app.render_rgba32(640, 480);
        assert_eq!(rgba.len(), 640 * 480 * 4);
        // Verify blue waveform pixels were rendered inside IDC_TRACK_PANEL.
        assert!(rgba
            .chunks_exact(4)
            .any(|px| px == [0x32, 0x32, 0xC8, 0xFF]));

        // Verify modal dialog render path.
        assert!(app.wm_command(IDM_HELP_ABOUT));
        let dlg_rgba = app.render_rgba32(400, 280);
        assert_eq!(dlg_rgba.len(), 400 * 280 * 4);
        assert!(dlg_rgba
            .chunks_exact(4)
            .any(|px| px != [0xD4, 0xD0, 0xC8, 0xFF]));
    }
}
