//! Reassembled Windows XP DirectX Diagnostic Tool (`dxdiag.exe`).
//!
//! All 22 `RT_DIALOG` templates (328 controls), 0 `RT_MENU` trees,
//! 0 `RT_ACCELERATOR` entries, and 188 `RT_STRING` entries are embedded verbatim
//! from the authentic Windows XP x86 `dxdiag.exe` `.rsrc` section.
//!
//! Decompiled entry and dispatch routines (imagebase `0x01000000`):
//! - `WinMainCRTStartup` (`0x01026B1D`, entry RVA `0x26B1D`) -> `WinMain` (`0x0101E3F5`)
//! - UI thread `StartAddress` (`0x0101DEE0`): desktop size check (`< 800x600` selects
//!   compact dialog `6100` + pages `6101..6108`; otherwise standard `6200` + `6201..6208`)
//! - Main dialog proc `sub_101D146` (`0x0101D146`): `WM_INITDIALOG`, `WM_NOTIFY`,
//!   `WM_COMMAND` (queued through `WM_APP + 2` = `0x8002`), `WM_HSCROLL`, `WM_TIMER`, `WM_CLOSE`
//! - Tab page forwarder `sub_1014CCA` (`0x01014CCA`): forwards `WM_NOTIFY`, `WM_COMMAND`,
//!   and `WM_HSCROLL` to the main dialog
//! - Tab switcher `sub_101C7AE` (`0x0101C7AE`): creates the active tab dialog and enables or
//!   disables Next Page (`5000`)
//! - Modal sub-dialogs: `6001` (`sub_1019828` Override DirectDraw Refresh Rate), `6003`
//!   (`DialogFunc` `0x01014943` Adjust Inactive Display Devices), `6004` (`sub_101A484`
//!   Gathering Information progress), and `6109` (`sub_1019E2C` DirectPlay Voice).

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata and Win32 resource/message/command identifiers
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "dxdiag.exe";
pub const PE_BYTES: usize = 1_298_432;
pub const PE_ENTRY_RVA: u32 = 0x26B1D;
pub const PE_IMAGE_BASE: u32 = 0x0100_0000;

// Win32 window and dialog messages
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_QUIT: u32 = 0x0012;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_TIMER: u32 = 0x0113;
pub const WM_HSCROLL: u32 = 0x0114;
pub const WM_APP_COMMAND_DISPATCH: u32 = 0x8002;
pub const WM_APP_UPDATE_PROGRESS: u32 = 0x800A;
pub const WM_APP_REGISTRY_CHANGE: u32 = 0x800B;

// Common control notification codes
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9; // -551
pub const TCN_SELCHANGING: u32 = 0xFFFF_FDD8; // -552
pub const LVN_COLUMNCLICK: u32 = 0xFFFF_FF94; // -108

// RT_DIALOG resource IDs
pub const IDD_OVERRIDE_REFRESH: u32 = 6001;
pub const IDD_GHOST_DEVICES: u32 = 6003;
pub const IDD_PROGRESS: u32 = 6004;
pub const IDD_MAIN_COMPACT: u32 = 6100;
pub const IDD_SYSTEM_COMPACT: u32 = 6101;
pub const IDD_DXFILES_COMPACT: u32 = 6102;
pub const IDD_DISPLAY_COMPACT: u32 = 6103;
pub const IDD_SOUND_COMPACT: u32 = 6104;
pub const IDD_MUSIC_COMPACT: u32 = 6105;
pub const IDD_INPUT_COMPACT: u32 = 6106;
pub const IDD_NETWORK_COMPACT: u32 = 6107;
pub const IDD_HELP_COMPACT: u32 = 6108;
pub const IDD_DPLAY_VOICE: u32 = 6109;
pub const IDD_MAIN_STANDARD: u32 = 6200;
pub const IDD_SYSTEM_STANDARD: u32 = 6201;
pub const IDD_DXFILES_STANDARD: u32 = 6202;
pub const IDD_DISPLAY_STANDARD: u32 = 6203;
pub const IDD_SOUND_STANDARD: u32 = 6204;
pub const IDD_MUSIC_STANDARD: u32 = 6205;
pub const IDD_INPUT_STANDARD: u32 = 6206;
pub const IDD_NETWORK_STANDARD: u32 = 6207;
pub const IDD_HELP_STANDARD: u32 = 6208;

// Control and WM_COMMAND identifiers (verified in sub_101D146, sub_1019828, sub_1019E2C, DialogFunc)
pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

// Main window controls (6100 / 6200)
pub const IDC_NEXTPAGE: u32 = 5000;
pub const IDC_SAVEINFO: u32 = 5001;
pub const IDC_TABCTRL: u32 = 5002;
pub const IDC_EXIT: u32 = 5055;
pub const IDC_HELP_BTN: u32 = 5085;
pub const IDM_NEXT_TAB_ACCEL: u32 = 5131;
pub const IDM_PREV_TAB_ACCEL: u32 = 5132;

// Shared tab controls
pub const IDC_LISTVIEW: u32 = 5003;
pub const IDC_INPUT_TREE: u32 = 5004;
pub const IDC_NOTES: u32 = 5008;
pub const IDC_PROGRESS_BAR: u32 = 5141;
pub const IDC_PROGRESS_TEXT: u32 = 5142;

// System tab controls (6101 / 6201)
pub const IDC_SYS_TIME: u32 = 5030;
pub const IDC_SYS_MACHINE: u32 = 5031;
pub const IDC_SYS_OS: u32 = 5032;
pub const IDC_SYS_PROCESSOR: u32 = 5033;
pub const IDC_SYS_MEMORY: u32 = 5034;
pub const IDC_SYS_PAGEFILE: u32 = 5035;
pub const IDC_SYS_LANGUAGE: u32 = 5036;
pub const IDC_SYS_DXVERSION: u32 = 5037;
pub const IDC_SYS_WHQL_CHECK: u32 = 5151;
pub const IDC_SYS_MANUFACTURER: u32 = 5152;
pub const IDC_SYS_MODEL: u32 = 5153;
pub const IDC_SYS_BIOS: u32 = 5154;

// Display tab controls (6103 / 6203)
pub const IDC_TEST_DDRAW: u32 = 5011;
pub const IDC_DISP_NAME: u32 = 5015;
pub const IDC_DISP_MFR: u32 = 5016;
pub const IDC_DISP_CHIP: u32 = 5017;
pub const IDC_DISP_DAC: u32 = 5018;
pub const IDC_DISP_MEM: u32 = 5019;
pub const IDC_DISP_MODE: u32 = 5022;
pub const IDC_DDRAW_STATUS: u32 = 5024;
pub const IDC_D3D_STATUS: u32 = 5025;
pub const IDC_TOGGLE_DDRAW: u32 = 5029;
pub const IDC_TOGGLE_D3D: u32 = 5037;
pub const IDC_TEST_D3D: u32 = 5038;
pub const IDC_DISP_MONITOR: u32 = 5092;
pub const IDC_TOGGLE_AGP: u32 = 5120;
pub const IDC_AGP_STATUS: u32 = 5121;

// Sound tab controls (6104 / 6204)
pub const IDC_TEST_DSOUND: u32 = 5013;
pub const IDC_SOUND_NAME: u32 = 5044;
pub const IDC_SOUND_SLIDER: u32 = 5116;
pub const IDC_SOUND_ACCEL_LABEL: u32 = 5117;

// Music tab controls (6105 / 6205)
pub const IDC_MUSIC_DLS: u32 = 5087;
pub const IDC_TEST_DMUSIC: u32 = 5088;
pub const IDC_MUSIC_PORT_LIST: u32 = 5091;
pub const IDC_TOGGLE_DMUSIC: u32 = 5122;
pub const IDC_MUSIC_ACCEL_STATUS: u32 = 5123;

// Network tab controls (6107 / 6207) and DirectPlay Voice dialog (6109)
pub const IDC_NET_PROVIDERS: u32 = 5104;
pub const IDC_NET_APPS: u32 = 5105;
pub const IDC_TEST_DPLAY: u32 = 5106;
pub const IDC_DPLAY_VOICE_BTN: u32 = 5150;
pub const IDC_VOICE_WIZARD: u32 = 5145;
pub const IDC_VOICE_TROUBLESHOOT: u32 = 5146;
pub const IDC_VOICE_STATUS_1: u32 = 5147;
pub const IDC_VOICE_STATUS_2: u32 = 5148;
pub const IDC_VOICE_STATUS_3: u32 = 5149;

// More Help tab controls (6108 / 6208) and modal dialogs (6001 / 6003)
pub const IDC_TROUBLESHOOT_DX: u32 = 5010;
pub const IDC_TROUBLESHOOT_SOUND: u32 = 5012;
pub const IDC_MSINFO: u32 = 5058;
pub const IDC_OVERRIDE_RADIO_DEFAULT: u32 = 5080;
pub const IDC_OVERRIDE_RADIO_VALUE: u32 = 5081;
pub const IDC_OVERRIDE_EDIT_HZ: u32 = 5082;
pub const IDC_OVERRIDE_BTN: u32 = 5084;
pub const IDC_GHOST_BTN: u32 = 5124;
pub const IDC_GHOST_COPY: u32 = 5127;
pub const IDC_GHOST_RESTORE: u32 = 5128;
pub const IDC_GHOST_INACTIVE_LIST: u32 = 5129;
pub const IDC_GHOST_ACTIVE_LIST: u32 = 5130;

// Key RT_STRING identifiers
pub const IDS_APPTITLE: u32 = 100;
pub const IDS_TAB_SYSTEM: u32 = 800;
pub const IDS_TAB_DXFILES: u32 = 801;
pub const IDS_TAB_DISPLAY: u32 = 802;
pub const IDS_TAB_SOUND: u32 = 804;
pub const IDS_TAB_INPUT: u32 = 806;
pub const IDS_TAB_HELP: u32 = 807;
pub const IDS_TAB_MUSIC: u32 = 808;
pub const IDS_TAB_NETWORK: u32 = 809;
pub const IDS_BTN_ENABLE_DD: u32 = 1004;
pub const IDS_BTN_DISABLE_DD: u32 = 1005;
pub const IDS_BTN_ENABLE_D3D: u32 = 1006;
pub const IDS_BTN_DISABLE_D3D: u32 = 1007;
pub const IDS_BTN_ENABLE_AGP: u32 = 1008;
pub const IDS_BTN_DISABLE_AGP: u32 = 1009;
pub const IDS_SND_ACCEL_NONE: u32 = 1100;
pub const IDS_SND_ACCEL_BASIC: u32 = 1101;
pub const IDS_SND_ACCEL_STANDARD: u32 = 1102;
pub const IDS_SND_ACCEL_FULL: u32 = 1103;
pub const IDS_STATUS_ENABLED: u32 = 1204;
pub const IDS_STATUS_DISABLED: u32 = 1205;
pub const IDS_STATUS_NA: u32 = 1206;
pub const IDS_BTN_ENABLE_MUSIC: u32 = 1500;
pub const IDS_BTN_DISABLE_MUSIC: u32 = 1501;

// ---------------------------------------------------------------------------
// Extracted PE RT_MENU and RT_ACCELERATOR tables (authentic dxdiag.exe has 0)
// ---------------------------------------------------------------------------

pub const MENUS: &[RecompMenuItem] = &[];
pub const ACCELS: &[RecompAccel] = &[];

// ---------------------------------------------------------------------------
// Extracted PE RT_DIALOG templates (exact DLU coords, IDs, styles, classes, text)
// ---------------------------------------------------------------------------

pub const DLG_6001_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 35,
        y: 146,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancel",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 101,
        y: 146,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Refresh Rate",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 167,
        cy: 61,
    },
    RecompControlSpec {
        id: 5080,
        class_name: "BUTTON",
        text: "&Default",
        style: 0x50010009,
        ex_style: 0x00000000,
        x: 17,
        y: 22,
        cx: 83,
        cy: 10,
    },
    RecompControlSpec {
        id: 5081,
        class_name: "BUTTON",
        text: "&Override Value:",
        style: 0x50000009,
        ex_style: 0x00000000,
        x: 17,
        y: 43,
        cx: 70,
        cy: 10,
    },
    RecompControlSpec {
        id: 5082,
        class_name: "EDIT",
        text: "",
        style: 0x50810080,
        ex_style: 0x00000000,
        x: 92,
        y: 41,
        cx: 40,
        cy: 14,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Warning: Only advanced users should change this setting.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 72,
        cx: 167,
        cy: 21,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Click Default to use default DirectDraw refresh behavior, or click Override Value and enter the desired refresh rate.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 98,
        cx: 167,
        cy: 42,
    },
];

pub const DLG_6001: RecompDialogSpec = RecompDialogSpec {
    res_id: 6001,
    title: "Override DirectDraw Refresh Behavior",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C808C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 181,
    cy: 167,
    controls: DLG_6001_CONTROLS,
};

pub const DLG_6003_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "The display devices listed below are believed to be inactive. In some cases their presence in the Registry may cause problems.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 344,
        cy: 25,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Select devices from Inactive Devices and click Copy to move their Registry entries to a backup location.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 35,
        cx: 344,
        cy: 25,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Select devices from Backed-Up Devices and click Restore to return their Registry entries to the original location.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 64,
        cx: 344,
        cy: 25,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Warning: Using this tool without guidance from technical support may cause system issues.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 93,
        cx: 344,
        cy: 25,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Inactive Devices",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 122,
        cx: 142,
        cy: 80,
    },
    RecompControlSpec {
        id: 5130,
        class_name: "LISTBOX",
        text: "",
        style: 0x50B10903,
        ex_style: 0x00000000,
        x: 12,
        y: 133,
        cx: 132,
        cy: 63,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "Backed-Up Inactive Devices",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 208,
        y: 122,
        cx: 143,
        cy: 80,
    },
    RecompControlSpec {
        id: 5129,
        class_name: "LISTBOX",
        text: "",
        style: 0x50B10903,
        ex_style: 0x00000000,
        x: 213,
        y: 133,
        cx: 133,
        cy: 63,
    },
    RecompControlSpec {
        id: 5127,
        class_name: "BUTTON",
        text: "&Copy >>",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 154,
        y: 143,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 5128,
        class_name: "BUTTON",
        text: "<< &Restore",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 154,
        y: 165,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "&Close",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 154,
        y: 205,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_6003: RecompDialogSpec = RecompDialogSpec {
    res_id: 6003,
    title: "Adjust Inactive Display Devices",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C808C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 358,
    cy: 226,
    controls: DLG_6003_CONTROLS,
};

pub const DLG_6004_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 2,
        class_name: "BUTTON",
        text: "Cancelar",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 99,
        y: 49,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 5142,
        class_name: "STATIC",
        text: "x",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 236,
        cy: 18,
    },
    RecompControlSpec {
        id: 5141,
        class_name: "msctls_progress32",
        text: "Progress1",
        style: 0x50800000,
        ex_style: 0x00000000,
        x: 7,
        y: 31,
        cx: 236,
        cy: 8,
    },
];

pub const DLG_6004: RecompDialogSpec = RecompDialogSpec {
    res_id: 6004,
    title: "Obteniendo información...",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x90C808C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 250,
    cy: 70,
    controls: DLG_6004_CONTROLS,
};

pub const DLG_6100_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 5000,
        class_name: "BUTTON",
        text: "&Pág. sig.",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 134,
        y: 228,
        cx: 85,
        cy: 14,
    },
    RecompControlSpec {
        id: 5001,
        class_name: "BUTTON",
        text: "&Guardar la información...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 224,
        y: 228,
        cx: 85,
        cy: 14,
    },
    RecompControlSpec {
        id: 5055,
        class_name: "BUTTON",
        text: "&Salir",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 314,
        y: 228,
        cx: 85,
        cy: 14,
    },
    RecompControlSpec {
        id: 5085,
        class_name: "BUTTON",
        text: "Ay&uda",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 2,
        y: 228,
        cx: 85,
        cy: 14,
    },
    RecompControlSpec {
        id: 5002,
        class_name: "SysTabControl32",
        text: "Tab1",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 2,
        y: 0,
        cx: 398,
        cy: 224,
    },
];

pub const DLG_6100: RecompDialogSpec = RecompDialogSpec {
    res_id: 6100,
    title: "Herramienta de diagnóstico de DirectX",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x10CA0841,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 402,
    cy: 247,
    controls: DLG_6100_CONTROLS,
};

pub const DLG_6101_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Esta herramienta informa detalladamente acerca de los componentes y controladores de DirectX instalados en su sistema. Le permite probar la funcionalidad, diagnosticar problemas y cambiar la configuración de su sistema para un mejor funcionamiento.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 9,
        y: 11,
        cx: 380,
        cy: 26,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Si sabe cuál es la causa del problema, haga clic en la ficha apropiada de arriba. De lo contrario, puede usar el botón \"Página siguiente\" de abajo para visitar las páginas secuencialmente.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 9,
        y: 41,
        cx: 380,
        cy: 17,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "La página \"Más ayuda\" enumera otras herramientas que pueden ayudarle a resolver el problema que está experimentando.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 9,
        y: 65,
        cx: 380,
        cy: 18,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Información del sistema",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 86,
        cx: 390,
        cy: 106,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Fecha y hora actuales:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 15,
        y: 94,
        cx: 165,
        cy: 8,
    },
    RecompControlSpec {
        id: 5030,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 185,
        y: 94,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Nombre del equipo:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 15,
        y: 104,
        cx: 165,
        cy: 8,
    },
    RecompControlSpec {
        id: 5031,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 185,
        y: 104,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Sistema operativo:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 15,
        y: 114,
        cx: 165,
        cy: 8,
    },
    RecompControlSpec {
        id: 5032,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 185,
        y: 114,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Idioma:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 15,
        y: 124,
        cx: 165,
        cy: 8,
    },
    RecompControlSpec {
        id: 5036,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 185,
        y: 124,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Procesador:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 15,
        y: 134,
        cx: 165,
        cy: 8,
    },
    RecompControlSpec {
        id: 5033,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 185,
        y: 134,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Memoria:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 15,
        y: 144,
        cx: 165,
        cy: 8,
    },
    RecompControlSpec {
        id: 5034,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 185,
        y: 144,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Archivo de paginación:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 15,
        y: 154,
        cx: 165,
        cy: 8,
    },
    RecompControlSpec {
        id: 5035,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 185,
        y: 154,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Versión de DirectX:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 15,
        y: 164,
        cx: 165,
        cy: 8,
    },
    RecompControlSpec {
        id: 5037,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 185,
        y: 164,
        cx: 200,
        cy: 8,
    },
    RecompControlSpec {
        id: 5056,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 75,
        y: 196,
        cx: 314,
        cy: 8,
    },
    RecompControlSpec {
        id: 5141,
        class_name: "msctls_progress32",
        text: "Progress1",
        style: 0x50800000,
        ex_style: 0x00000000,
        x: 3,
        y: 196,
        cx: 60,
        cy: 8,
    },
    RecompControlSpec {
        id: 5151,
        class_name: "BUTTON",
        text: "Comprobar firmas digitales de los Laboratorios de calidad de hardware de Windows (WHQL)",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 10,
        y: 176,
        cx: 316,
        cy: 10,
    },
];

pub const DLG_6101: RecompDialogSpec = RecompDialogSpec {
    res_id: 6101,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000040,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 395,
    cy: 209,
    controls: DLG_6101_CONTROLS,
};

pub const DLG_6102_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 5003,
        class_name: "SysListView32",
        text: "List1",
        style: 0x50810041,
        ex_style: 0x00000000,
        x: 7,
        y: 6,
        cx: 382,
        cy: 148,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 158,
        cx: 390,
        cy: 49,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20W",
        text: "",
        style: 0x50A10844,
        ex_style: 0x00000000,
        x: 7,
        y: 167,
        cx: 382,
        cy: 36,
    },
];

pub const DLG_6102: RecompDialogSpec = RecompDialogSpec {
    res_id: 6102,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000040,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 395,
    cy: 209,
    controls: DLG_6102_CONTROLS,
};

pub const DLG_6103_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Dispositivo",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 3,
        cx: 230,
        cy: 100,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Nombre:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 17,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5015,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 17,
        cx: 137,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Fabricante:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 28,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5016,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 28,
        cx: 137,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Tipo de chip:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 39,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5017,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 39,
        cx: 137,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Tipo de DAC:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 50,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5018,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 50,
        cx: 137,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Memoria total aprox.:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 61,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5019,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 61,
        cx: 137,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Modo present. actual:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 72,
        cx: 70,
        cy: 8,
    },
    RecompControlSpec {
        id: 5022,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 72,
        cx: 137,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Monitor:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 83,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5092,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 83,
        cx: 137,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Controladores",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 239,
        y: 3,
        cx: 153,
        cy: 100,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Contr. principal:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 246,
        y: 17,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5042,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 303,
        y: 17,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Versión:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 246,
        y: 28,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5041,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 303,
        y: 28,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Con log. WHQL:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 246,
        y: 39,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5060,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 303,
        y: 39,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "VDD pequeño:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 246,
        y: 50,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5040,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 303,
        y: 50,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "VDD:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 246,
        y: 61,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5039,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 303,
        y: 61,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Características de DirectX",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 105,
        cx: 389,
        cy: 50,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Aceleración DirectDraw:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 9,
        y: 115,
        cx: 89,
        cy: 8,
    },
    RecompControlSpec {
        id: 5024,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 107,
        y: 115,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5029,
        class_name: "BUTTON",
        text: "x",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 170,
        y: 111,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Aceleración Direct3D:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 9,
        y: 128,
        cx: 89,
        cy: 8,
    },
    RecompControlSpec {
        id: 5025,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 107,
        y: 128,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5037,
        class_name: "BUTTON",
        text: "x",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 170,
        y: 125,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Aceleración de textura AGP:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 9,
        y: 141,
        cx: 89,
        cy: 8,
    },
    RecompControlSpec {
        id: 5121,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 107,
        y: 141,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5120,
        class_name: "BUTTON",
        text: "x",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 170,
        y: 139,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 5011,
        class_name: "BUTTON",
        text: "Probar DirectDra&w",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 269,
        y: 111,
        cx: 107,
        cy: 14,
    },
    RecompControlSpec {
        id: 5038,
        class_name: "BUTTON",
        text: "Probar Direct&3D",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 269,
        y: 125,
        cx: 107,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 158,
        cx: 389,
        cy: 49,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20W",
        text: "",
        style: 0x50A10844,
        ex_style: 0x00000000,
        x: 7,
        y: 167,
        cx: 382,
        cy: 36,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "DDI:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 246,
        y: 72,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5143,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 303,
        y: 72,
        cx: 83,
        cy: 8,
    },
];

pub const DLG_6103: RecompDialogSpec = RecompDialogSpec {
    res_id: 6103,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000040,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 395,
    cy: 209,
    controls: DLG_6103_CONTROLS,
};

pub const DLG_6104_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Dispositivo",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 3,
        cx: 230,
        cy: 100,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Nombre:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 17,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5044,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 17,
        cx: 143,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Id. de dispositivo:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 28,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5093,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 28,
        cx: 143,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Id. del fabricante:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 39,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5095,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 39,
        cx: 143,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Id. del producto:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 50,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5096,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 50,
        cx: 143,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Tipo:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 61,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5094,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 61,
        cx: 143,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Dispositivo predeterm.:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 71,
        cx: 73,
        cy: 8,
    },
    RecompControlSpec {
        id: 5144,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 88,
        y: 71,
        cx: 143,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Controlador",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 240,
        y: 3,
        cx: 153,
        cy: 100,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Nombre:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 246,
        y: 17,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5042,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 303,
        y: 17,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Versión:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 246,
        y: 28,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5041,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 303,
        y: 28,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Con log. WHQL:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 246,
        y: 39,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5060,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 303,
        y: 39,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Otros archivos:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 246,
        y: 50,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5097,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 303,
        y: 50,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Proveedor:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 246,
        y: 61,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5098,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 303,
        y: 61,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Características de DirectX",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 105,
        cx: 390,
        cy: 50,
    },
    RecompControlSpec {
        id: 5118,
        class_name: "STATIC",
        text: "Nivel de aceleración de sonido de hardware:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 9,
        y: 124,
        cx: 91,
        cy: 20,
    },
    RecompControlSpec {
        id: 5117,
        class_name: "STATIC",
        text: "x",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 102,
        y: 119,
        cx: 77,
        cy: 8,
    },
    RecompControlSpec {
        id: 5116,
        class_name: "msctls_trackbar32",
        text: "Slider1",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 104,
        y: 127,
        cx: 71,
        cy: 18,
    },
    RecompControlSpec {
        id: 5013,
        class_name: "BUTTON",
        text: "Pro&bar DirectSound",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 269,
        y: 125,
        cx: 107,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 158,
        cx: 390,
        cy: 49,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20W",
        text: "",
        style: 0x50A00844,
        ex_style: 0x00000000,
        x: 7,
        y: 167,
        cx: 382,
        cy: 36,
    },
];

pub const DLG_6104: RecompDialogSpec = RecompDialogSpec {
    res_id: 6104,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000040,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 395,
    cy: 210,
    controls: DLG_6104_CONTROLS,
};

pub const DLG_6105_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Colección MIDI DLS general:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 6,
        y: 9,
        cx: 112,
        cy: 8,
    },
    RecompControlSpec {
        id: 5087,
        class_name: "EDIT",
        text: "",
        style: 0x50010880,
        ex_style: 0x00000000,
        x: 123,
        y: 9,
        cx: 262,
        cy: 12,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Puertos de música",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 23,
        cx: 390,
        cy: 81,
    },
    RecompControlSpec {
        id: 5003,
        class_name: "SysListView32",
        text: "List1",
        style: 0x50810041,
        ex_style: 0x00000000,
        x: 7,
        y: 34,
        cx: 382,
        cy: 64,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Características de DirectX",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 105,
        cx: 390,
        cy: 50,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Aceler. predet. de puerto: ",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 13,
        y: 119,
        cx: 83,
        cy: 8,
    },
    RecompControlSpec {
        id: 5123,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 101,
        y: 119,
        cx: 64,
        cy: 8,
    },
    RecompControlSpec {
        id: 5122,
        class_name: "BUTTON",
        text: "x",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 101,
        y: 130,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 5088,
        class_name: "BUTTON",
        text: "Pro&bar DirectMusic",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 269,
        y: 139,
        cx: 107,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Pr&obar usando este puerto:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 168,
        y: 112,
        cx: 90,
        cy: 8,
    },
    RecompControlSpec {
        id: 5091,
        class_name: "LISTBOX",
        text: "",
        style: 0x50B10101,
        ex_style: 0x00000000,
        x: 259,
        y: 112,
        cx: 127,
        cy: 25,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 158,
        cx: 390,
        cy: 49,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20W",
        text: "",
        style: 0x50A10844,
        ex_style: 0x00000000,
        x: 7,
        y: 167,
        cx: 382,
        cy: 36,
    },
];

pub const DLG_6105: RecompDialogSpec = RecompDialogSpec {
    res_id: 6105,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000040,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 395,
    cy: 209,
    controls: DLG_6105_CONTROLS,
};

pub const DLG_6106_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Dispositivos de DirectInput",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 1,
        cx: 390,
        cy: 78,
    },
    RecompControlSpec {
        id: 5003,
        class_name: "SysListView32",
        text: "List1",
        style: 0x50810041,
        ex_style: 0x00000000,
        x: 7,
        y: 11,
        cx: 382,
        cy: 63,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Dispositivos de entrada",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 81,
        cx: 390,
        cy: 73,
    },
    RecompControlSpec {
        id: 5004,
        class_name: "SysTreeView32",
        text: "",
        style: 0x50810037,
        ex_style: 0x00000200,
        x: 7,
        y: 91,
        cx: 382,
        cy: 56,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 158,
        cx: 390,
        cy: 49,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20W",
        text: "",
        style: 0x50A10844,
        ex_style: 0x00000000,
        x: 7,
        y: 167,
        cx: 382,
        cy: 36,
    },
];

pub const DLG_6106: RecompDialogSpec = RecompDialogSpec {
    res_id: 6106,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000040,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 395,
    cy: 209,
    controls: DLG_6106_CONTROLS,
};

pub const DLG_6107_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Proveedores de servicio DirectPlay registrados",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 7,
        cx: 194,
        cy: 116,
    },
    RecompControlSpec {
        id: 5104,
        class_name: "SysListView32",
        text: "List1",
        style: 0x50810041,
        ex_style: 0x00000000,
        x: 8,
        y: 18,
        cx: 184,
        cy: 99,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Aplic. registradas de DirectPlay con soporte multijugador",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 201,
        y: 7,
        cx: 191,
        cy: 116,
    },
    RecompControlSpec {
        id: 5105,
        class_name: "SysListView32",
        text: "List1",
        style: 0x50810041,
        ex_style: 0x00000000,
        x: 206,
        y: 17,
        cx: 180,
        cy: 99,
    },
    RecompControlSpec {
        id: 5150,
        class_name: "BUTTON",
        text: "Opciones de &voz de DirectPlay",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 52,
        y: 134,
        cx: 121,
        cy: 14,
    },
    RecompControlSpec {
        id: 5106,
        class_name: "BUTTON",
        text: "Pro&bar DirectPlay",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 223,
        y: 135,
        cx: 121,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Características de DirectX",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 125,
        cx: 390,
        cy: 30,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 3,
        y: 158,
        cx: 390,
        cy: 49,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20W",
        text: "",
        style: 0x50A10844,
        ex_style: 0x00000000,
        x: 7,
        y: 167,
        cx: 382,
        cy: 36,
    },
];

pub const DLG_6107: RecompDialogSpec = RecompDialogSpec {
    res_id: 6107,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000040,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 395,
    cy: 210,
    controls: DLG_6107_CONTROLS,
};

pub const DLG_6108_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Si no pudo resolver el problema con esta herramienta, puede tratar de hacer lo siguiente:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 8,
        y: 15,
        cx: 352,
        cy: 15,
    },
    RecompControlSpec {
        id: 5057,
        class_name: "STATIC",
        text: "Haga clic en este botón para probar el solucionador de problemas DirectX de la Ayuda:",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 8,
        y: 35,
        cx: 258,
        cy: 19,
    },
    RecompControlSpec {
        id: 5010,
        class_name: "BUTTON",
        text: "S&olucionar problemas...",
        style: 0x40010000,
        ex_style: 0x00000000,
        x: 278,
        y: 32,
        cx: 87,
        cy: 14,
    },
    RecompControlSpec {
        id: 5119,
        class_name: "STATIC",
        text: "Haga clic en este botón para usar el solucionador de problemas de sonido de la Ayuda de Windows:",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 8,
        y: 55,
        cx: 258,
        cy: 19,
    },
    RecompControlSpec {
        id: 5012,
        class_name: "BUTTON",
        text: "Soni&do...",
        style: 0x40010000,
        ex_style: 0x00000000,
        x: 278,
        y: 52,
        cx: 87,
        cy: 14,
    },
    RecompControlSpec {
        id: 5059,
        class_name: "STATIC",
        text: "Haga clic en este botón para iniciar la herramienta de información del sistema de Microsoft:",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 8,
        y: 75,
        cx: 258,
        cy: 19,
    },
    RecompControlSpec {
        id: 5058,
        class_name: "BUTTON",
        text: "&MSInfo...",
        style: 0x40010000,
        ex_style: 0x00000000,
        x: 278,
        y: 72,
        cx: 87,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Haga clic en este botón para suplantar la frecuencia de actualización de DirectDraw (sólo para usuarios con experiencia):",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 8,
        y: 95,
        cx: 258,
        cy: 19,
    },
    RecompControlSpec {
        id: 5084,
        class_name: "BUTTON",
        text: "Reempla&zar...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 278,
        y: 92,
        cx: 87,
        cy: 14,
    },
    RecompControlSpec {
        id: 5087,
        class_name: "STATIC",
        text: "Haga clic en este botón para solucionar problemas relacionados con dispositivos de pantalla inactivos:",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 8,
        y: 155,
        cx: 258,
        cy: 19,
    },
    RecompControlSpec {
        id: 5124,
        class_name: "BUTTON",
        text: "&Inactivos...",
        style: 0x40010000,
        ex_style: 0x00000000,
        x: 278,
        y: 152,
        cx: 87,
        cy: 14,
    },
];

pub const DLG_6108: RecompDialogSpec = RecompDialogSpec {
    res_id: 6108,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000040,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 396,
    cy: 197,
    controls: DLG_6108_CONTROLS,
};

pub const DLG_6109_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 65535,
        class_name: "BUTTON",
        text: "DirectPlay Voice Wizard",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 213,
        cy: 75,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Full-Duplex Sound Test:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 25,
        y: 18,
        cx: 122,
        cy: 8,
    },
    RecompControlSpec {
        id: 5147,
        class_name: "STATIC",
        text: "Not Run",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 150,
        y: 18,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Half-Duplex Sound Test:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 34,
        y: 29,
        cx: 112,
        cy: 8,
    },
    RecompControlSpec {
        id: 5148,
        class_name: "STATIC",
        text: "Not Run",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 150,
        y: 29,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 65535,
        class_name: "STATIC",
        text: "Microphone Test:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 39,
        y: 40,
        cx: 107,
        cy: 8,
    },
    RecompControlSpec {
        id: 5149,
        class_name: "STATIC",
        text: "Not Run",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 150,
        y: 40,
        cx: 40,
        cy: 8,
    },
    RecompControlSpec {
        id: 5145,
        class_name: "BUTTON",
        text: "Run &Wizard...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 20,
        y: 57,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 5146,
        class_name: "BUTTON",
        text: "&Troubleshoot...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 120,
        y: 57,
        cx: 90,
        cy: 14,
    },
    RecompControlSpec {
        id: 1,
        class_name: "BUTTON",
        text: "OK",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 170,
        y: 89,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_6109: RecompDialogSpec = RecompDialogSpec {
    res_id: 6109,
    title: "DirectPlay Voice",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C808C0,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 227,
    cy: 108,
    controls: DLG_6109_CONTROLS,
};

pub const DLG_6200_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 5002,
        class_name: "SysTabControl32",
        text: "Tab1",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 469,
        cy: 273,
    },
    RecompControlSpec {
        id: 5085,
        class_name: "BUTTON",
        text: "Ay&uda",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 7,
        y: 287,
        cx: 85,
        cy: 14,
    },
    RecompControlSpec {
        id: 5000,
        class_name: "BUTTON",
        text: "&Pág. sig.",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 213,
        y: 287,
        cx: 85,
        cy: 14,
    },
    RecompControlSpec {
        id: 5001,
        class_name: "BUTTON",
        text: "&Guardar la información...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 302,
        y: 287,
        cx: 85,
        cy: 14,
    },
    RecompControlSpec {
        id: 5055,
        class_name: "BUTTON",
        text: "&Salir",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 391,
        y: 287,
        cx: 85,
        cy: 14,
    },
];

pub const DLG_6200: RecompDialogSpec = RecompDialogSpec {
    res_id: 6200,
    title: "Herramienta de diagnóstico de DirectX",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x10CA0841,
    ex_style: 0x00000000,
    x: 0,
    y: 0,
    cx: 484,
    cy: 308,
    controls: DLG_6200_CONTROLS,
};

pub const DLG_6201_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Esta herramienta informa detalladamente acerca de los componentes y controladores de DirectX instalados en su sistema. Le permite probar la funcionalidad, diagnosticar problemas y cambiar la configuración de su sistema para un mejor funcionamiento.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 450,
        cy: 24,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Si sabe cuál es la causa del problema, haga clic en la ficha superior apropiada. Si no es así, utilice el botón inferior \"Página siguiente\" para visitar las páginas secuencialmente.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 31,
        cx: 450,
        cy: 24,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "La página \"Más ayuda\" lista otras herramientas que pueden ayudarle a resolver su problema que está experimentando.",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 55,
        cx: 450,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Información del sistema",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 69,
        cx: 450,
        cy: 173,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Fecha y hora actuales:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 84,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 5030,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 180,
        y: 84,
        cx: 269,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Nombre del equipo:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 96,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 5031,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 180,
        y: 96,
        cx: 269,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Sistema operativo:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 108,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 5032,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 180,
        y: 108,
        cx: 269,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Idioma:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 120,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 5036,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 180,
        y: 120,
        cx: 269,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Fabricante del sistema:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 132,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 5152,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 180,
        y: 132,
        cx: 269,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Modelo del sistema:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 144,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 5153,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 180,
        y: 144,
        cx: 269,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "BIOS:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 156,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 5154,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 180,
        y: 156,
        cx: 269,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Procesador:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 168,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 5033,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 180,
        y: 168,
        cx: 269,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Memoria:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 180,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 5034,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 180,
        y: 180,
        cx: 269,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Archivo de paginación:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 192,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 5035,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 180,
        y: 192,
        cx: 269,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Versión de DirectX:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 14,
        y: 204,
        cx: 162,
        cy: 8,
    },
    RecompControlSpec {
        id: 5037,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 180,
        y: 204,
        cx: 269,
        cy: 8,
    },
    RecompControlSpec {
        id: 5151,
        class_name: "BUTTON",
        text: "Comprobar firmas digitales de los Laboratorios de calidad de hardware de Windows (WHQL)",
        style: 0x50010003,
        ex_style: 0x00000000,
        x: 14,
        y: 225,
        cx: 316,
        cy: 10,
    },
    RecompControlSpec {
        id: 5056,
        class_name: "STATIC",
        text: "Static",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 81,
        y: 246,
        cx: 375,
        cy: 8,
    },
    RecompControlSpec {
        id: 5141,
        class_name: "msctls_progress32",
        text: "Progress1",
        style: 0x50800000,
        ex_style: 0x00000000,
        x: 7,
        y: 246,
        cx: 67,
        cy: 8,
    },
];

pub const DLG_6201: RecompDialogSpec = RecompDialogSpec {
    res_id: 6201,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 464,
    cy: 258,
    controls: DLG_6201_CONTROLS,
};

pub const DLG_6202_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 5003,
        class_name: "SysListView32",
        text: "List1",
        style: 0x50810041,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 451,
        cy: 189,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 199,
        cx: 451,
        cy: 51,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20A",
        text: "",
        style: 0x50A10844,
        ex_style: 0x00000000,
        x: 13,
        y: 209,
        cx: 439,
        cy: 35,
    },
];

pub const DLG_6202: RecompDialogSpec = RecompDialogSpec {
    res_id: 6202,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 464,
    cy: 258,
    controls: DLG_6202_CONTROLS,
};

pub const DLG_6203_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Dispositivo",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 6,
        cx: 258,
        cy: 113,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Nombre:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 18,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5015,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 18,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Fabricante:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 30,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5016,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 30,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Tipo de chip:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 42,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5017,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 42,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Tipo de DAC:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 54,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5018,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 54,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Memoria total aprox.:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 66,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5019,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 66,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Modo de present. actual:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 78,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5022,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 78,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Monitor:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 90,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5092,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 90,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Controladores",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 272,
        y: 6,
        cx: 186,
        cy: 114,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Contr. principal:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 18,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5042,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 18,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Versión:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 30,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5041,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 30,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Fecha:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 42,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5155,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 42,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Con log. WHQL:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 54,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5060,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 54,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "VDD pequeño:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 66,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5040,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 66,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "VDD:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 78,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5039,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 78,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Versión de DDI:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 90,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5143,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 90,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Características de DirectX",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 123,
        cx: 451,
        cy: 72,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Aceleración DirectDraw:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 29,
        y: 138,
        cx: 89,
        cy: 8,
    },
    RecompControlSpec {
        id: 5024,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 126,
        y: 138,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5029,
        class_name: "BUTTON",
        text: "x",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 189,
        y: 135,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 5011,
        class_name: "BUTTON",
        text: "Probar DirectDra&w",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 279,
        y: 135,
        cx: 107,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Aceleración Direct3D:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 29,
        y: 156,
        cx: 89,
        cy: 8,
    },
    RecompControlSpec {
        id: 5025,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 126,
        y: 156,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5037,
        class_name: "BUTTON",
        text: "x",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 189,
        y: 153,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 5038,
        class_name: "BUTTON",
        text: "Probar Direct&3D",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 279,
        y: 153,
        cx: 107,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Aceleración de textura AGP:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 29,
        y: 174,
        cx: 89,
        cy: 8,
    },
    RecompControlSpec {
        id: 5121,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 126,
        y: 174,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5120,
        class_name: "BUTTON",
        text: "x",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 189,
        y: 171,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 199,
        cx: 451,
        cy: 51,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20A",
        text: "",
        style: 0x50A10844,
        ex_style: 0x00000000,
        x: 13,
        y: 209,
        cx: 439,
        cy: 35,
    },
];

pub const DLG_6203: RecompDialogSpec = RecompDialogSpec {
    res_id: 6203,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 464,
    cy: 267,
    controls: DLG_6203_CONTROLS,
};

pub const DLG_6204_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Dispositivo",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 6,
        cx: 258,
        cy: 113,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Nombre:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 18,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5044,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 18,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Id. de dispositivo:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 30,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5093,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 30,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Id. del fabricante:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 42,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5095,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 42,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Id. del producto:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 54,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5096,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 54,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Tipo:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 11,
        y: 66,
        cx: 80,
        cy: 8,
    },
    RecompControlSpec {
        id: 5094,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 66,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Dispositivo predeterm.:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 19,
        y: 78,
        cx: 72,
        cy: 8,
    },
    RecompControlSpec {
        id: 5144,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 95,
        y: 78,
        cx: 161,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Controladores",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 272,
        y: 6,
        cx: 186,
        cy: 114,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Nombre:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 18,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5042,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 18,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Versión:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 30,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5041,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 30,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Fecha:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 42,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5155,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 42,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Con log. WHQL:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 54,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5060,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 54,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Otros archivos:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 66,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5097,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 66,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Proveedor:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 278,
        y: 78,
        cx: 53,
        cy: 8,
    },
    RecompControlSpec {
        id: 5098,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 335,
        y: 78,
        cx: 118,
        cy: 8,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Características de DirectX",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 123,
        cx: 451,
        cy: 72,
    },
    RecompControlSpec {
        id: 5118,
        class_name: "STATIC",
        text: "Nivel de aceleración de sonido de hardware:",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 9,
        y: 152,
        cx: 91,
        cy: 20,
    },
    RecompControlSpec {
        id: 5117,
        class_name: "STATIC",
        text: "x",
        style: 0x50020001,
        ex_style: 0x00000000,
        x: 102,
        y: 146,
        cx: 77,
        cy: 8,
    },
    RecompControlSpec {
        id: 5116,
        class_name: "msctls_trackbar32",
        text: "Slider1",
        style: 0x50010001,
        ex_style: 0x00000000,
        x: 104,
        y: 154,
        cx: 71,
        cy: 18,
    },
    RecompControlSpec {
        id: 5013,
        class_name: "BUTTON",
        text: "Pro&bar DirectSound",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 279,
        y: 153,
        cx: 107,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 199,
        cx: 451,
        cy: 51,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20A",
        text: "",
        style: 0x50A10844,
        ex_style: 0x00000000,
        x: 13,
        y: 209,
        cx: 439,
        cy: 35,
    },
];

pub const DLG_6204: RecompDialogSpec = RecompDialogSpec {
    res_id: 6204,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 464,
    cy: 267,
    controls: DLG_6204_CONTROLS,
};

pub const DLG_6205_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Colección MIDI DLS general:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 112,
        cy: 8,
    },
    RecompControlSpec {
        id: 5087,
        class_name: "EDIT",
        text: "",
        style: 0x50010880,
        ex_style: 0x00000000,
        x: 123,
        y: 7,
        cx: 342,
        cy: 12,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Puertos de música",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 22,
        cx: 451,
        cy: 84,
    },
    RecompControlSpec {
        id: 5003,
        class_name: "SysListView32",
        text: "List1",
        style: 0x50810041,
        ex_style: 0x00000000,
        x: 13,
        y: 32,
        cx: 439,
        cy: 68,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Características de DirectX",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 110,
        cx: 451,
        cy: 85,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Aceleración predet. de puerto: ",
        style: 0x50020002,
        ex_style: 0x00000000,
        x: 17,
        y: 142,
        cx: 101,
        cy: 8,
    },
    RecompControlSpec {
        id: 5123,
        class_name: "STATIC",
        text: "x",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 122,
        y: 142,
        cx: 84,
        cy: 8,
    },
    RecompControlSpec {
        id: 5122,
        class_name: "BUTTON",
        text: "x",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 122,
        y: 155,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Pr&obar usando este puerto:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 216,
        y: 122,
        cx: 165,
        cy: 8,
    },
    RecompControlSpec {
        id: 5091,
        class_name: "LISTBOX",
        text: "",
        style: 0x50B10101,
        ex_style: 0x00000000,
        x: 216,
        y: 134,
        cx: 233,
        cy: 35,
    },
    RecompControlSpec {
        id: 5088,
        class_name: "BUTTON",
        text: "Pro&bar DirectMusic",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 278,
        y: 173,
        cx: 107,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 199,
        cx: 451,
        cy: 51,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20A",
        text: "",
        style: 0x50A10844,
        ex_style: 0x00000000,
        x: 13,
        y: 209,
        cx: 439,
        cy: 35,
    },
];

pub const DLG_6205: RecompDialogSpec = RecompDialogSpec {
    res_id: 6205,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 464,
    cy: 267,
    controls: DLG_6205_CONTROLS,
};

pub const DLG_6206_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Dispositivos de DirectInput",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 451,
        cy: 89,
    },
    RecompControlSpec {
        id: 5003,
        class_name: "SysListView32",
        text: "List1",
        style: 0x50810041,
        ex_style: 0x00000000,
        x: 13,
        y: 17,
        cx: 439,
        cy: 71,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Dispositivos de entrada relacionados",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 100,
        cx: 451,
        cy: 95,
    },
    RecompControlSpec {
        id: 5004,
        class_name: "SysTreeView32",
        text: "",
        style: 0x50810037,
        ex_style: 0x00000200,
        x: 13,
        y: 110,
        cx: 439,
        cy: 78,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 199,
        cx: 451,
        cy: 51,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20A",
        text: "",
        style: 0x50A10844,
        ex_style: 0x00000000,
        x: 13,
        y: 209,
        cx: 439,
        cy: 35,
    },
];

pub const DLG_6206: RecompDialogSpec = RecompDialogSpec {
    res_id: 6206,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000040,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 464,
    cy: 267,
    controls: DLG_6206_CONTROLS,
};

pub const DLG_6207_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Proveedores de servicio DirectPlay registrados",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 451,
        cy: 74,
    },
    RecompControlSpec {
        id: 5104,
        class_name: "SysListView32",
        text: "List1",
        style: 0x50810041,
        ex_style: 0x00000000,
        x: 13,
        y: 17,
        cx: 439,
        cy: 56,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Aplicaciones registradas de DirectPlay con soporte multijugador",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 85,
        cx: 451,
        cy: 70,
    },
    RecompControlSpec {
        id: 5105,
        class_name: "SysListView32",
        text: "List1",
        style: 0x50810041,
        ex_style: 0x00000000,
        x: 13,
        y: 95,
        cx: 439,
        cy: 53,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Características de DirectX",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 159,
        cx: 451,
        cy: 36,
    },
    RecompControlSpec {
        id: 5150,
        class_name: "BUTTON",
        text: "Opciones de &voz de DirectPlay",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 86,
        y: 171,
        cx: 121,
        cy: 14,
    },
    RecompControlSpec {
        id: 5106,
        class_name: "BUTTON",
        text: "Pro&bar DirectPlay",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 270,
        y: 171,
        cx: 121,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "BUTTON",
        text: "Notas",
        style: 0x50000007,
        ex_style: 0x00000000,
        x: 7,
        y: 199,
        cx: 451,
        cy: 51,
    },
    RecompControlSpec {
        id: 5008,
        class_name: "RichEdit20A",
        text: "",
        style: 0x50A10844,
        ex_style: 0x00000000,
        x: 13,
        y: 209,
        cx: 439,
        cy: 35,
    },
];

pub const DLG_6207: RecompDialogSpec = RecompDialogSpec {
    res_id: 6207,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000040,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 464,
    cy: 267,
    controls: DLG_6207_CONTROLS,
};

pub const DLG_6208_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Si no pudo resolver el problema con esta herramienta, puede tratar de hacer lo siguiente:",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 7,
        cx: 450,
        cy: 16,
    },
    RecompControlSpec {
        id: 5057,
        class_name: "STATIC",
        text: "Haga clic en este botón para probar el solucionador de problemas DirectX de la Ayuda:",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 7,
        y: 33,
        cx: 264,
        cy: 16,
    },
    RecompControlSpec {
        id: 5010,
        class_name: "BUTTON",
        text: "S&olucionar problemas...",
        style: 0x40010000,
        ex_style: 0x00000000,
        x: 278,
        y: 30,
        cx: 87,
        cy: 14,
    },
    RecompControlSpec {
        id: 5119,
        class_name: "STATIC",
        text: "Haga clic en este botón para usar el solucionador de problemas de sonido de la Ayuda de Windows:",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 7,
        y: 54,
        cx: 264,
        cy: 16,
    },
    RecompControlSpec {
        id: 5012,
        class_name: "BUTTON",
        text: "Soni&do...",
        style: 0x40010000,
        ex_style: 0x00000000,
        x: 278,
        y: 51,
        cx: 87,
        cy: 14,
    },
    RecompControlSpec {
        id: 5059,
        class_name: "STATIC",
        text: "Haga clic en este botón para iniciar la herramienta de información del sistema de Microsoft:",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 7,
        y: 75,
        cx: 264,
        cy: 16,
    },
    RecompControlSpec {
        id: 5058,
        class_name: "BUTTON",
        text: "&MSInfo...",
        style: 0x40010000,
        ex_style: 0x00000000,
        x: 278,
        y: 72,
        cx: 87,
        cy: 14,
    },
    RecompControlSpec {
        id: 4294967295,
        class_name: "STATIC",
        text: "Haga clic en este botón para suplantar la frecuencia de actualización de DirectDraw (sólo para usuarios con experiencia):",
        style: 0x50020000,
        ex_style: 0x00000000,
        x: 7,
        y: 96,
        cx: 264,
        cy: 16,
    },
    RecompControlSpec {
        id: 5084,
        class_name: "BUTTON",
        text: "Reempla&zar...",
        style: 0x50010000,
        ex_style: 0x00000000,
        x: 278,
        y: 93,
        cx: 87,
        cy: 14,
    },
    RecompControlSpec {
        id: 5087,
        class_name: "STATIC",
        text: "Haga clic en este botón para solucionar problemas relacionados con dispositivos de pantalla inactivos:",
        style: 0x40020000,
        ex_style: 0x00000000,
        x: 7,
        y: 117,
        cx: 264,
        cy: 16,
    },
    RecompControlSpec {
        id: 5124,
        class_name: "BUTTON",
        text: "&Inactivos...",
        style: 0x40010000,
        ex_style: 0x00000000,
        x: 278,
        y: 114,
        cx: 87,
        cy: 14,
    },
];

pub const DLG_6208: RecompDialogSpec = RecompDialogSpec {
    res_id: 6208,
    title: "",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x40000048,
    ex_style: 0x00010000,
    x: 0,
    y: 0,
    cx: 464,
    cy: 267,
    controls: DLG_6208_CONTROLS,
};

pub const DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_6001,
    &DLG_6003,
    &DLG_6004,
    &DLG_6100,
    &DLG_6101,
    &DLG_6102,
    &DLG_6103,
    &DLG_6104,
    &DLG_6105,
    &DLG_6106,
    &DLG_6107,
    &DLG_6108,
    &DLG_6109,
    &DLG_6200,
    &DLG_6201,
    &DLG_6202,
    &DLG_6203,
    &DLG_6204,
    &DLG_6205,
    &DLG_6206,
    &DLG_6207,
    &DLG_6208,
];

pub fn dialog_by_id(res_id: u32) -> Option<&'static RecompDialogSpec> {
    DIALOGS.iter().copied().find(|d| d.res_id == res_id)
}

// ---------------------------------------------------------------------------
// Extracted PE RT_STRING table (all 188 authentic entries)
// ---------------------------------------------------------------------------

pub const STRINGS: &[(u32, &str)] = &[
    (100, "DirectX Diagnostic Tool"),
    (101, "Este programa requiere Windows 98, Windows 2000, Windows XP o una versión más reciente de Windows."),
    (102, "Uso: dxdiag [/x archivo] [/t archivo] [/whql:on | /whql:off]\r\n/x archivo\t- guarda la información XML en el <archivo> en modo silencioso\r\n              y se cierra\r\n/t archivo\t- guarda la información de texto en el <archivo> en modo silencioso\r\n              y se cierra\r\n/whql:on\t- permite a dxdiag comprobar las firmas digitales WHQL\r\n/whql:off\t- no permite a dxdiag comprobar firmas digitales WHQL\r\nNota: la comprobación de firmas digitales WHQL puede efectuar una conexión a Internet para actualizar los certificados WHQL."),
    (103, "Problema al buscar los archivos del componente"),
    (104, "La versión de Winsock instalada está desactualizada y puede ocasionar problemas con juegos en red.\r\n"),
    (105, "NetMeeting se está ejecutando. Es posible que la aceleración por hardware de Direct3D no funcione hasta que se cierre NetMeeting.\r\n"),
    (106, "Debe volver a instalar DirectX para obtener la última versión.\r\n"),
    (107, "Ésta es la versión Unicode de DxDiag, que sólo puede ejecutarse en Windows 2000 o Windows XP.  Utilice la versión no Unicode de DxDiag en Windows 95, Windows 98 y Windows ME."),
    (108, "Advertencia: parece que la versión instalada de DirectX (%s) es más reciente que esta versión de DxDiag (%s). Algunas informaciones pueden no ser exactas. Debe usar una versión más reciente de DxDiag."),
    (109, "DxDiag no puede ejecutarse en Windows NT 4.0. DxDiag se cerrará."),
    (110, "Debe tener instalado Internet Explorer 5.01 o posterior."),
    (111, "No se encontró DXDIAGN.DLL"),
    (112, "No se pudo cargar DXDIAGN.DLL"),
    (113, "DXDIAGN.DLL no está actualizado"),
    (114, "Únicamente pueden realizar esta operación los administradores del sistema. Póngase en contacto con el administrador del sistema para poder realizarla."),
    (115, "¿Desea que DxDiag compruebe si sus controladores están firmados digitalmente con el logotipo de los laboratorios de calidad de hardware para Windows de Microsoft (WHQL)? Esto puede hacer que Windows se conecte a Internet para descargar nuevos certificados WHQL. No se ha recuperado ninguna información del sistema. Se recomienda que responda \"Sí\" para que DxDiag disponga de una información más completa del sistema."),
    (200, "No se encontró o no se pudo abrir el archivo de ayuda de DxDiag."),
    (201, "No se pudo cargar RICHED32.DLL"),
    (202, "No se pudo crear una lista de imágenes"),
    (203, "No se pudo cargar el icono"),
    (204, "No se pudo iniciar la herramienta de solución de problemas de DirectX."),
    (205, "No se pudo iniciar MSInfo."),
    (300, "No se pudo obtener la información básica de pantalla"),
    (301, "No se pudo obtener la información básica de sonido."),
    (302, "Problema al obtener información adicional acerca de la pantalla"),
    (303, "Problema al obtener información adicional acerca del sonido"),
    (304, "Problema al obtener información de entrada"),
    (305, "Problema al obtener información de entrada del controlador"),
    (306, "No se pudo obtener información básica de DirectMusic."),
    (307, "No se pudo obtener información adicional de DirectMusic."),
    (308, "Se ha detectado un problema al obtener la información de red"),
    (309, "Problema al obtener la información de DirectShow"),
    (310, "Problema al examinar los dispositivos del sistema"),
    (400, "Error: %s, código resultante = 0x%08x (%s)"),
    (401, "Error: %s"),
    (402, "Error de DxDiag"),
    (500, "Archivo de texto (*.txt)#*.txt#Archivo XML (*.xml)#*.xml#"),
    (501, "DxDiag"),
    (502, "txt"),
    (503, "Archivo guardado. Finalizará DxDiag."),
    (504, "Se produjo un problema al guardar el archivo."),
    (505, "Espere a que DxDiag obtenga la información de %s..."),
    (600, "DxDiag ha detectado que posiblemente hubo un problema al tener acceso a %s la última vez que se usó este programa. ¿Desea desviar  %s esta vez?"),
    (601, "Sí"),
    (602, "No"),
    (603, "no disponible"),
    (700, "Direct3D"),
    (701, "DirectSound"),
    (702, "DirectMusic"),
    (703, "DirectInput"),
    (704, "DirectPlay"),
    (705, "Sistema"),
    (706, "la información del sistema"),
    (707, "DirectShow"),
    (708, "dispositivo del sistema"),
    (800, "System"),
    (801, "DirectX Files"),
    (802, "Display"),
    (803, "Display %d"),
    (804, "Sound"),
    (805, "Sound %d"),
    (806, "Input"),
    (807, "More Help"),
    (808, "Music"),
    (809, "Network"),
    (900, "DxDiag %s %s  Copyright © 1998-2003 Microsoft Corporation. Reservados todos los derechos."),
    (901, "Unicode"),
    (1000, "Esto deshabilitará la aceleración del hardware de DirectDraw para TODOS los dispositivos de pantalla de su sistema. También hará que la aceleración de Direct3D no esté disponible."),
    (1001, "Esto volverá a habilitar la aceleración del hardware de DirectDraw para TODOS los dispositivos de pantalla de su sistema. También hará que la aceleración de Direct3D vuelva a estar disponible."),
    (1002, "Esto deshabilitará la aceleración de Direct3D para TODOS los dispositivos de pantalla de su sistema."),
    (1003, "Esto habilitará la aceleración de Direct3D para TODOS los dispositivos de pantalla de su sistema."),
    (1004, "&Enable"),
    (1005, "&Disable"),
    (1006, "&Enable"),
    (1007, "&Disable"),
    (1008, "&Enable"),
    (1009, "&Disable"),
    (1010, "Se volverá a habilitar el uso de AGP (Puerto de gráficos acelerado) para TODOS los dispositivos de presentación del sistema que lo admitan."),
    (1011, "Se deshabilitará el uso de AGP (Puerto de gráficos acelerado) para TODOS los dispositivos de presentación del sistema que lo admitan."),
    (1100, "No acceleration"),
    (1101, "Basic acceleration"),
    (1102, "Standard acceleration"),
    (1103, "Full acceleration"),
    (1204, "Enabled"),
    (1205, "Disabled"),
    (1206, "Not Available"),
    (1300, "Descripción"),
    (1301, "Tipo"),
    (1302, "Modo de núcleo"),
    (1303, "Entrada/Salida"),
    (1304, "Compatible con DLS"),
    (1305, "Externo"),
    (1306, "Puerto predeterminado"),
    (1401, "Salida"),
    (1402, "Entrada"),
    (1403, "Software"),
    (1404, "Hardware"),
    (1405, "%s (versión %s)"),
    (1500, "&Enable"),
    (1501, "&Disable"),
    (1502, "Esto evitará que DirectMusic use un puerto de música acelerado por hardware como puerto predeterminado."),
    (1503, "Esto permitirá que DirectMusic use un puerto de música acelerado por hardware, si existe, como puerto predeterminado."),
    (1600, "Nombre del dispositivo"),
    (1601, "Id. del proveedor"),
    (1602, "Estado"),
    (1603, "Id. de la controladora"),
    (1604, "Adjunto"),
    (1605, "No adjunto"),
    (1606, "Id. del producto"),
    (1607, "Controlador de Force Feedback"),
    (1609, "Id. del proveedor e Id. del producto: 0x%04X, 0x%04X"),
    (1610, "Servicio: %s"),
    (1611, "Filtros superiores: %s"),
    (1612, "Filtros inferiores: %s"),
    (1613, "Controlador: %s, %s"),
    (1614, "Dispositivos USB"),
    (1615, "Dispositivos PS/2"),
    (1616, "Dispositivos de puerto de juegos"),
    (1617, "Id. de dispositivo coincidente: %s"),
    (1702, "Versión"),
    (1703, "Atributos"),
    (1704, "Firmado digitalmente"),
    (1705, "Idioma"),
    (1706, "Fecha"),
    (1707, "Tamaño"),
    (1900, "Nombre"),
    (1901, "Registro"),
    (1902, "Archivo"),
    (1903, "GUID"),
    (1904, "Aceptar"),
    (1905, "Error"),
    (1906, "El asistente prueba el hardware de sonido y registra el resultado de la prueba. Si borra este resultado el asistente volverá a efectuar la prueba, lo que a veces puede ser de ayuda. ¿Desea borrar el resultado de la prueba del Asistente de Voz de DirectPlay?"),
    (1907, "Pasar completamente por alto el asistente puede ser de ayuda en situaciones muy concretas en caso de producirse errores en el asistente. ¿Desea pasar por alto el asistente y actuar como si las pruebas de hardware se hubieran efectuado satisfactoriamente?"),
    (1908, "Este solucionador de problemas no puede resolver el suyo."),
    (1909, "Error del Asistente de Voz de DirectPlay con código 0x%08x."),
    (1910, "No hay instalada ninguna tarjeta de sonido, por lo que no se puede ejecutar el Asistente de Voz de DirectPlay."),
    (2000, "El valor de la frecuencia de actualización debe estar comprendido entre 40 y 120."),
    (2001, "(frec. de act. predet.)"),
    (2002, "(frec. de act. óptima)"),
    (2103, "Esta prueba requiere que al menos DirectX 8.0 esté instalado."),
    (2200, "Ya existe un dispositivo con ese  Id. ¿Desea sobrescribirlo?"),
    (2300, "Argumentos no válidos"),
    (2301, "Error genérico"),
    (2302, "Error inesperado"),
    (2303, "No implementado"),
    (2304, "Memoria insuficiente"),
    (2305, "Sin interfaz"),
    (2306, "Clase no registrada"),
    (2307, "código de error"),
    (2400, "Modo no válido"),
    (2401, "Formato de píxel no válido"),
    (2402, "No se puede crear DC"),
    (2403, "No se encuentra"),
    (2404, "No es compatible con DirectDraw"),
    (2405, "Sin 3D"),
    (2500, "Dispositivo no válido"),
    (2501, "Error al inicializar"),
    (2502, "Error al crear el material"),
    (2503, "Error al establecer la luz"),
    (2504, "No hay memoria de vídeo"),
    (2505, "3D no está disponible"),
    (2600, "Control no disponible"),
    (2601, "Formato incorrecto"),
    (2602, "Búfer perdido"),
    (2603, "Sin controlador"),
    (2604, "Error de solicitud porque otra llamada estaba usando recursos de DirectSound, como el nivel de prioridad."),
    (2700, "Error de controlador"),
    (2701, "Puertos libres"),
    (2702, "Dispositivo en uso"),
    (2703, "Búfer insuficiente"),
    (2704, "No se encuentra el campo"),
    (2705, "Instrumento no válido"),
    (2706, "No se puede leer"),
    (2707, "Cargador: ruta de acceso errónea"),
    (2708, "Cargador: error al abrir"),
    (2709, "Cargador: formato no compatible"),
    (2710, "Objeto no encontrado"),
    (2800, "Acceso denegado"),
    (2801, "No se puede agregar un jugador"),
    (2802, "No se puede crear una sesión"),
    (2803, "Error de excepción"),
    (2804, "Objeto no válido"),
    (2805, "Sin conexión"),
    (2806, "Tiempo de espera"),
    (2807, "Ocupado"),
    (2808, "Se perdió la conexión"),
    (2809, "No hay proveedor de servicios"),
    (2810, "No disponible"),
];

pub fn load_string(id: u32) -> Option<&'static str> {
    STRINGS.iter().find(|(k, _)| *k == id).map(|(_, v)| *v)
}

// ---------------------------------------------------------------------------
// Reassembled dxdiag.exe runtime state and WinMain/DlgProc dispatch
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DxDiagTab {
    System = 0,
    DirectXFiles = 1,
    Display = 2,
    Sound = 3,
    Music = 4,
    Input = 5,
    Network = 6,
    MoreHelp = 7,
}

impl DxDiagTab {
    pub const ALL: [DxDiagTab; 8] = [
        DxDiagTab::System,
        DxDiagTab::DirectXFiles,
        DxDiagTab::Display,
        DxDiagTab::Sound,
        DxDiagTab::Music,
        DxDiagTab::Input,
        DxDiagTab::Network,
        DxDiagTab::MoreHelp,
    ];

    pub const fn index(self) -> usize {
        self as usize
    }

    pub const fn from_index(idx: usize) -> Option<Self> {
        match idx {
            0 => Some(Self::System),
            1 => Some(Self::DirectXFiles),
            2 => Some(Self::Display),
            3 => Some(Self::Sound),
            4 => Some(Self::Music),
            5 => Some(Self::Input),
            6 => Some(Self::Network),
            7 => Some(Self::MoreHelp),
            _ => None,
        }
    }

    /// Maps each tab to its exact PE dialog template ID (`sub_101C7AE` at `0x0101C7AE`).
    pub const fn dialog_res_id(self, compact_640x480: bool) -> u32 {
        match (compact_640x480, self) {
            (true, Self::System) => IDD_SYSTEM_COMPACT,
            (true, Self::DirectXFiles) => IDD_DXFILES_COMPACT,
            (true, Self::Display) => IDD_DISPLAY_COMPACT,
            (true, Self::Sound) => IDD_SOUND_COMPACT,
            (true, Self::Music) => IDD_MUSIC_COMPACT,
            (true, Self::Input) => IDD_INPUT_COMPACT,
            (true, Self::Network) => IDD_NETWORK_COMPACT,
            (true, Self::MoreHelp) => IDD_HELP_COMPACT,
            (false, Self::System) => IDD_SYSTEM_STANDARD,
            (false, Self::DirectXFiles) => IDD_DXFILES_STANDARD,
            (false, Self::Display) => IDD_DISPLAY_STANDARD,
            (false, Self::Sound) => IDD_SOUND_STANDARD,
            (false, Self::Music) => IDD_MUSIC_STANDARD,
            (false, Self::Input) => IDD_INPUT_STANDARD,
            (false, Self::Network) => IDD_NETWORK_STANDARD,
            (false, Self::MoreHelp) => IDD_HELP_STANDARD,
        }
    }

    pub const fn title_string_id(self) -> u32 {
        match self {
            Self::System => IDS_TAB_SYSTEM,
            Self::DirectXFiles => IDS_TAB_DXFILES,
            Self::Display => IDS_TAB_DISPLAY,
            Self::Sound => IDS_TAB_SOUND,
            Self::Music => IDS_TAB_MUSIC,
            Self::Input => IDS_TAB_INPUT,
            Self::Network => IDS_TAB_NETWORK,
            Self::MoreHelp => IDS_TAB_HELP,
        }
    }

    pub const fn base_hwnd(self) -> u32 {
        0x2000 + (self as u32) * 0x100
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DxDiagEvent {
    TabChanged(DxDiagTab),
    SaveInfoRequested { xml_mode: bool, path: String },
    HelpLaunched,
    WhqlChecksToggled(bool),
    DirectDrawToggled(bool),
    Direct3DToggled(bool),
    AgpTextureToggled(bool),
    DirectDrawTested,
    Direct3DTested,
    DirectSoundTested,
    SoundAccelChanged(u8),
    DirectMusicToggled(bool),
    DirectMusicPortSelected(usize),
    DirectMusicTested,
    DirectPlayTested,
    DirectPlayVoiceOpened,
    DirectPlayVoiceWizardRun,
    DirectPlayVoiceTroubleshooted,
    TroubleshooterLaunched { sound: bool },
    MsInfoLaunched,
    OverrideDialogOpened,
    OverrideRefreshApplied(Option<u32>),
    GhostDevicesDialogOpened,
    FilesColumnSorted { column: i32, ascending: bool },
    ExitRequested,
}

/// Live reassembled Windows XP `dxdiag.exe` session driving `RecompDialogTree`
/// in exact `DLGTEMPLATE` child `HWND` order.
#[derive(Clone, Debug)]
pub struct WinXpDxDiagRecomp {
    pub compact_mode: bool,
    pub main_dialog: RecompDialogTree,
    pub active_tab: DxDiagTab,
    pub active_page: RecompDialogTree,
    pub active_modal: Option<RecompDialogTree>,
    pub allow_whql_checks: bool,
    pub xml_output_mode: bool,
    pub output_filename: String,
    pub ddraw_accel_enabled: bool,
    pub d3d_accel_enabled: bool,
    pub agp_accel_enabled: bool,
    pub sound_accel_level: u8,
    pub music_accel_enabled: bool,
    pub selected_music_port: usize,
    pub override_refresh_hz: Option<u32>,
    pub files_sort_column: i32,
    pub files_sort_direction: i32,
    pub ghost_active_devices: Vec<String>,
    pub ghost_inactive_devices: Vec<String>,
    pub closed: bool,
    pub events: Vec<DxDiagEvent>,
}

impl Default for WinXpDxDiagRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl WinXpDxDiagRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x1000;
    pub const MODAL_BASE_HWND: u32 = 0x3000;

    /// Initializes `dxdiag.exe` in standard (>= 800x600) desktop mode (`IDD_MAIN_STANDARD = 6200`),
    /// matching `StartAddress` (`0x0101DEE0`).
    pub fn new() -> Self {
        Self::for_desktop_size(1024, 768)
    }

    /// Initializes `dxdiag.exe` for a given desktop resolution (`StartAddress` `0x0101DEE0`):
    /// if width < 800 or height < 600, selects compact `6100` (`dword_103608C = 1`);
    /// otherwise selects standard `6200` (`dword_103608C = 0`).
    pub fn for_desktop_size(desktop_w: i32, desktop_h: i32) -> Self {
        let compact_mode = desktop_w < 800 || desktop_h < 600;
        let main_spec = if compact_mode {
            &DLG_6100
        } else {
            &DLG_6200
        };
        let main_dialog = RecompDialogTree::from_spec(
            main_spec,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let initial_tab = DxDiagTab::System;
        let page_spec = dialog_by_id(initial_tab.dialog_res_id(compact_mode))
            .expect("system tab dialog template must exist");
        let active_page = RecompDialogTree::from_spec(
            page_spec,
            initial_tab.base_hwnd(),
            DialogBaseUnits::MS_SHELL_DLG_8,
        );

        let mut app = Self {
            compact_mode,
            main_dialog,
            active_tab: initial_tab,
            active_page,
            active_modal: None,
            allow_whql_checks: true,
            xml_output_mode: false,
            output_filename: "dxdiag.txt".to_string(),
            ddraw_accel_enabled: true,
            d3d_accel_enabled: true,
            agp_accel_enabled: true,
            sound_accel_level: 3,
            music_accel_enabled: true,
            selected_music_port: 0,
            override_refresh_hz: None,
            files_sort_column: -1,
            files_sort_direction: 1,
            ghost_active_devices: vec!["Primary Display Driver".to_string()],
            ghost_inactive_devices: Vec::new(),
            closed: false,
            events: Vec::new(),
        };
        app.populate_active_page();
        app.sync_next_page_button();
        app
    }

    /// Parses authentic `WinMain` (`0x0101E3F5`) command-line flags (`/x`, `/t`, `/whql:on`, `/whql:off`).
    pub fn parse_command_line(&mut self, cmdline: &str) {
        let mut custom_file: Option<String> = None;
        for token in cmdline.split_whitespace() {
            let lower = token.to_ascii_lowercase();
            if lower == "/x" || lower == "-x" {
                self.xml_output_mode = true;
            } else if lower == "/t" || lower == "-t" {
                self.xml_output_mode = false;
            } else if lower == "/whql:off" || lower == "-whql:off" {
                self.allow_whql_checks = false;
            } else if lower == "/whql:on" || lower == "-whql:on" {
                self.allow_whql_checks = true;
            } else if !token.starts_with('/') && !token.starts_with('-') {
                custom_file = Some(token.to_string());
            }
        }
        if let Some(mut name) = custom_file {
            if !name.contains('.') {
                if self.xml_output_mode {
                    name.push_str(".xml");
                } else {
                    name.push_str(".txt");
                }
            }
            self.output_filename = name;
        } else {
            self.output_filename = if self.xml_output_mode {
                "dxdiag.xml".to_string()
            } else {
                "dxdiag.txt".to_string()
            };
        }
    }

    /// Reassembled `sub_101C7AE` (`0x0101C7AE`): switches the active tab dialog in exact PE order.
    pub fn select_tab(&mut self, tab: DxDiagTab) -> bool {
        let res_id = tab.dialog_res_id(self.compact_mode);
        let Some(spec) = dialog_by_id(res_id) else {
            return false;
        };
        self.active_tab = tab;
        self.active_page = RecompDialogTree::from_spec(
            spec,
            tab.base_hwnd(),
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        self.populate_active_page();
        self.sync_next_page_button();
        self.events.push(DxDiagEvent::TabChanged(tab));
        true
    }

    fn sync_next_page_button(&mut self) {
        let is_last = self.active_tab.index() == DxDiagTab::ALL.len() - 1;
        if let Some(btn) = self
            .main_dialog
            .children
            .iter_mut()
            .find(|c| c.control_id == IDC_NEXTPAGE)
        {
            btn.enabled = !is_last;
        }
    }

    fn populate_active_page(&mut self) {
        let enabled_str = load_string(IDS_STATUS_ENABLED).unwrap_or("Enabled");
        let disabled_str = load_string(IDS_STATUS_DISABLED).unwrap_or("Disabled");

        match self.active_tab {
            DxDiagTab::System => {
                self.active_page.set_dlg_item_text(IDC_SYS_MACHINE, "VIBEOS-PC");
                self.active_page
                    .set_dlg_item_text(IDC_SYS_OS, "Microsoft Windows XP Professional (5.1, Build 2600)");
                self.active_page
                    .set_dlg_item_text(IDC_SYS_LANGUAGE, "English (Regional Setting: English)");
                self.active_page.set_dlg_item_text(IDC_SYS_MANUFACTURER, "vibeOS");
                self.active_page.set_dlg_item_text(IDC_SYS_MODEL, "vibeBox x86");
                self.active_page.set_dlg_item_text(IDC_SYS_BIOS, "vibeBIOS 1.0");
                self.active_page.set_dlg_item_text(IDC_SYS_PROCESSOR, "x86 Family 6");
                self.active_page.set_dlg_item_text(IDC_SYS_MEMORY, "512MB RAM");
                self.active_page.set_dlg_item_text(IDC_SYS_DXVERSION, "DirectX 9.0c (4.09.0000.0904)");
                if let Some(chk) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_SYS_WHQL_CHECK)
                {
                    chk.checked = self.allow_whql_checks;
                }
            }
            DxDiagTab::Display => {
                self.active_page.set_dlg_item_text(IDC_DISP_NAME, "vibeOS Standard VGA");
                self.active_page.set_dlg_item_text(IDC_DISP_MFR, "vibeOS");
                self.active_page.set_dlg_item_text(IDC_DISP_CHIP, "Bochs VBE");
                self.active_page.set_dlg_item_text(IDC_DISP_DAC, "Internal RAMDAC");
                self.active_page.set_dlg_item_text(IDC_DISP_MEM, "16.0 MB");
                self.active_page
                    .set_dlg_item_text(IDC_DISP_MODE, "1024 x 768 (32 bit) (60Hz)");
                self.active_page.set_dlg_item_text(IDC_DISP_MONITOR, "Default Monitor");

                self.active_page.set_dlg_item_text(
                    IDC_DDRAW_STATUS,
                    if self.ddraw_accel_enabled { enabled_str } else { disabled_str },
                );
                self.active_page.set_dlg_item_text(
                    IDC_TOGGLE_DDRAW,
                    if self.ddraw_accel_enabled {
                        load_string(IDS_BTN_DISABLE_DD).unwrap_or("&Disable")
                    } else {
                        load_string(IDS_BTN_ENABLE_DD).unwrap_or("&Enable")
                    },
                );
                self.active_page.set_dlg_item_text(
                    IDC_D3D_STATUS,
                    if self.d3d_accel_enabled { enabled_str } else { disabled_str },
                );
                self.active_page.set_dlg_item_text(
                    IDC_TOGGLE_D3D,
                    if self.d3d_accel_enabled {
                        load_string(IDS_BTN_DISABLE_D3D).unwrap_or("&Disable")
                    } else {
                        load_string(IDS_BTN_ENABLE_D3D).unwrap_or("&Enable")
                    },
                );
                self.active_page.set_dlg_item_text(
                    IDC_AGP_STATUS,
                    if self.agp_accel_enabled { enabled_str } else { disabled_str },
                );
                self.active_page.set_dlg_item_text(
                    IDC_TOGGLE_AGP,
                    if self.agp_accel_enabled {
                        load_string(IDS_BTN_DISABLE_AGP).unwrap_or("&Disable")
                    } else {
                        load_string(IDS_BTN_ENABLE_AGP).unwrap_or("&Enable")
                    },
                );
            }
            DxDiagTab::Sound => {
                self.active_page.set_dlg_item_text(IDC_SOUND_NAME, "vibeOS Sound Blaster 16");
                let label = Self::sound_accel_label(self.sound_accel_level);
                self.active_page.set_dlg_item_text(IDC_SOUND_ACCEL_LABEL, label);
            }
            DxDiagTab::Music => {
                self.active_page.set_dlg_item_text(
                    IDC_MUSIC_ACCEL_STATUS,
                    if self.music_accel_enabled { enabled_str } else { disabled_str },
                );
                self.active_page.set_dlg_item_text(
                    IDC_TOGGLE_DMUSIC,
                    if self.music_accel_enabled {
                        load_string(IDS_BTN_DISABLE_MUSIC).unwrap_or("&Disable")
                    } else {
                        load_string(IDS_BTN_ENABLE_MUSIC).unwrap_or("&Enable")
                    },
                );
            }
            _ => {}
        }
    }

    pub fn sound_accel_label(level: u8) -> &'static str {
        let sid = match level {
            0 => IDS_SND_ACCEL_NONE,
            1 => IDS_SND_ACCEL_BASIC,
            2 => IDS_SND_ACCEL_STANDARD,
            _ => IDS_SND_ACCEL_FULL,
        };
        load_string(sid).unwrap_or("Full acceleration")
    }

    /// Reassembled `sub_1014CCA` (`0x01014CCA`): tab-page DlgProc forwards `WM_NOTIFY`,
    /// `WM_COMMAND`, and `WM_HSCROLL` to the main dialog proc (`sub_101D146`).
    pub fn tab_page_dlg_proc(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_NOTIFY | WM_COMMAND | WM_HSCROLL => self.main_dlg_proc(msg, wparam, lparam),
            _ => false,
        }
    }

    /// Reassembled `sub_101D146` (`0x0101D146`): main dialog procedure.
    pub fn main_dlg_proc(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_INITDIALOG => {
                self.select_tab(DxDiagTab::System);
                true
            }
            WM_CLOSE | WM_DESTROY => {
                self.closed = true;
                self.events.push(DxDiagEvent::ExitRequested);
                true
            }
            WM_NOTIFY => self.handle_notify(wparam, lparam),
            WM_COMMAND | WM_APP_COMMAND_DISPATCH => self.handle_command(wparam),
            WM_HSCROLL => {
                // sub_101B943: Sound hardware acceleration slider (IDC_SOUND_SLIDER = 5116)
                let pos = ((wparam >> 16) & 0xFFFF).min(3) as u8;
                self.sound_accel_level = pos;
                let label = Self::sound_accel_label(pos);
                self.active_page.set_dlg_item_text(IDC_SOUND_ACCEL_LABEL, label);
                self.events.push(DxDiagEvent::SoundAccelChanged(pos));
                true
            }
            WM_APP_UPDATE_PROGRESS => true,
            WM_APP_REGISTRY_CHANGE => {
                self.populate_active_page();
                true
            }
            _ => false,
        }
    }

    /// Dispatches `WM_NOTIFY` (`TCN_SELCHANGE` = -551 on `IDC_TABCTRL`, `LVN_COLUMNCLICK` = -108
    /// on DirectX Files listview `IDC_LISTVIEW`).
    pub fn handle_notify(&mut self, code: u32, param: u32) -> bool {
        match code {
            TCN_SELCHANGING => true,
            TCN_SELCHANGE => {
                if let Some(tab) = DxDiagTab::from_index(param as usize) {
                    return self.select_tab(tab);
                }
                false
            }
            LVN_COLUMNCLICK if self.active_tab == DxDiagTab::DirectXFiles => {
                let col = param as i32;
                if self.files_sort_column == col {
                    self.files_sort_direction = -self.files_sort_direction;
                } else {
                    self.files_sort_direction = 1;
                    self.files_sort_column = col;
                }
                self.events.push(DxDiagEvent::FilesColumnSorted {
                    column: col,
                    ascending: self.files_sort_direction > 0,
                });
                true
            }
            _ => false,
        }
    }

    /// Reassembled `sub_101D146` `WM_COMMAND` / `0x8002` dispatch table.
    pub fn handle_command(&mut self, wparam: u32) -> bool {
        let cmd_id = wparam & 0xFFFF;
        let notify_code = (wparam >> 16) & 0xFFFF;

        match cmd_id {
            IDC_NEXTPAGE | IDM_NEXT_TAB_ACCEL => {
                let count = DxDiagTab::ALL.len();
                let next = (self.active_tab.index() + 1) % count;
                if let Some(tab) = DxDiagTab::from_index(next) {
                    self.select_tab(tab);
                }
                true
            }
            IDM_PREV_TAB_ACCEL => {
                let count = DxDiagTab::ALL.len();
                let prev = (self.active_tab.index() + count - 1) % count;
                if let Some(tab) = DxDiagTab::from_index(prev) {
                    self.select_tab(tab);
                }
                true
            }
            IDC_SAVEINFO => {
                self.events.push(DxDiagEvent::SaveInfoRequested {
                    xml_mode: self.xml_output_mode,
                    path: self.output_filename.clone(),
                });
                true
            }
            IDC_EXIT => {
                self.closed = true;
                self.events.push(DxDiagEvent::ExitRequested);
                true
            }
            IDC_HELP_BTN => {
                self.events.push(DxDiagEvent::HelpLaunched);
                true
            }
            IDC_SYS_WHQL_CHECK => {
                self.allow_whql_checks = !self.allow_whql_checks;
                if let Some(chk) = self
                    .active_page
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_SYS_WHQL_CHECK)
                {
                    chk.checked = self.allow_whql_checks;
                }
                self.events
                    .push(DxDiagEvent::WhqlChecksToggled(self.allow_whql_checks));
                true
            }
            IDC_TOGGLE_DDRAW => {
                self.ddraw_accel_enabled = !self.ddraw_accel_enabled;
                self.populate_active_page();
                self.events
                    .push(DxDiagEvent::DirectDrawToggled(self.ddraw_accel_enabled));
                true
            }
            IDC_TEST_DDRAW => {
                self.events.push(DxDiagEvent::DirectDrawTested);
                true
            }
            IDC_TOGGLE_D3D => {
                self.d3d_accel_enabled = !self.d3d_accel_enabled;
                self.populate_active_page();
                self.events
                    .push(DxDiagEvent::Direct3DToggled(self.d3d_accel_enabled));
                true
            }
            IDC_TEST_D3D => {
                self.events.push(DxDiagEvent::Direct3DTested);
                true
            }
            IDC_TOGGLE_AGP => {
                self.agp_accel_enabled = !self.agp_accel_enabled;
                self.populate_active_page();
                self.events
                    .push(DxDiagEvent::AgpTextureToggled(self.agp_accel_enabled));
                true
            }
            IDC_TEST_DSOUND => {
                self.events.push(DxDiagEvent::DirectSoundTested);
                true
            }
            IDC_TOGGLE_DMUSIC => {
                self.music_accel_enabled = !self.music_accel_enabled;
                self.populate_active_page();
                self.events
                    .push(DxDiagEvent::DirectMusicToggled(self.music_accel_enabled));
                true
            }
            IDC_MUSIC_PORT_LIST => {
                if notify_code == 1 {
                    self.events
                        .push(DxDiagEvent::DirectMusicPortSelected(self.selected_music_port));
                }
                true
            }
            IDC_TEST_DMUSIC => {
                self.events.push(DxDiagEvent::DirectMusicTested);
                true
            }
            IDC_TEST_DPLAY => {
                self.events.push(DxDiagEvent::DirectPlayTested);
                true
            }
            IDC_DPLAY_VOICE_BTN => {
                let modal = RecompDialogTree::from_spec(
                    &DLG_6109,
                    Self::MODAL_BASE_HWND,
                    DialogBaseUnits::MS_SHELL_DLG_8,
                );
                self.active_modal = Some(modal);
                self.events.push(DxDiagEvent::DirectPlayVoiceOpened);
                true
            }
            IDC_TROUBLESHOOT_DX => {
                self.events
                    .push(DxDiagEvent::TroubleshooterLaunched { sound: false });
                true
            }
            IDC_TROUBLESHOOT_SOUND => {
                self.events
                    .push(DxDiagEvent::TroubleshooterLaunched { sound: true });
                true
            }
            IDC_MSINFO => {
                self.events.push(DxDiagEvent::MsInfoLaunched);
                true
            }
            IDC_OVERRIDE_BTN => {
                let mut modal = RecompDialogTree::from_spec(
                    &DLG_6001,
                    Self::MODAL_BASE_HWND,
                    DialogBaseUnits::MS_SHELL_DLG_8,
                );
                if let Some(hz) = self.override_refresh_hz {
                    if let Some(r) = modal
                        .children
                        .iter_mut()
                        .find(|c| c.control_id == IDC_OVERRIDE_RADIO_VALUE)
                    {
                        r.checked = true;
                    }
                    modal.set_dlg_item_text(IDC_OVERRIDE_EDIT_HZ, hz.to_string());
                } else if let Some(r) = modal
                    .children
                    .iter_mut()
                    .find(|c| c.control_id == IDC_OVERRIDE_RADIO_DEFAULT)
                {
                    r.checked = true;
                }
                self.active_modal = Some(modal);
                self.events.push(DxDiagEvent::OverrideDialogOpened);
                true
            }
            IDC_GHOST_BTN => {
                let modal = RecompDialogTree::from_spec(
                    &DLG_6003,
                    Self::MODAL_BASE_HWND,
                    DialogBaseUnits::MS_SHELL_DLG_8,
                );
                self.active_modal = Some(modal);
                self.events.push(DxDiagEvent::GhostDevicesDialogOpened);
                true
            }
            _ => false,
        }
    }

    /// Reassembled `sub_1019828` (`0x01019828`): Override DirectDraw Refresh Rate (`IDD_OVERRIDE_REFRESH = 6001`).
    /// Validates override values in the exact range `40..=120` (`0x28..=0x78`).
    pub fn override_dlg_proc(&mut self, msg: u32, wparam: u32) -> bool {
        if msg != WM_COMMAND {
            return msg == WM_INITDIALOG;
        }
        let cmd_id = wparam & 0xFFFF;
        match cmd_id {
            IDC_OVERRIDE_RADIO_DEFAULT => {
                if let Some(modal) = &mut self.active_modal {
                    for c in &mut modal.children {
                        if c.control_id == IDC_OVERRIDE_RADIO_DEFAULT {
                            c.checked = true;
                        } else if c.control_id == IDC_OVERRIDE_RADIO_VALUE {
                            c.checked = false;
                        }
                    }
                }
                true
            }
            IDC_OVERRIDE_RADIO_VALUE => {
                if let Some(modal) = &mut self.active_modal {
                    for c in &mut modal.children {
                        if c.control_id == IDC_OVERRIDE_RADIO_DEFAULT {
                            c.checked = false;
                        } else if c.control_id == IDC_OVERRIDE_RADIO_VALUE {
                            c.checked = true;
                        }
                    }
                }
                true
            }
            IDOK => {
                let use_default = self
                    .active_modal
                    .as_ref()
                    .and_then(|m| {
                        m.children
                            .iter()
                            .find(|c| c.control_id == IDC_OVERRIDE_RADIO_DEFAULT)
                            .map(|c| c.checked)
                    })
                    .unwrap_or(true);
                if use_default {
                    self.override_refresh_hz = None;
                    self.active_modal = None;
                    self.events.push(DxDiagEvent::OverrideRefreshApplied(None));
                    return true;
                }
                let hz = self
                    .active_modal
                    .as_ref()
                    .and_then(|m| m.get_dlg_item_text(IDC_OVERRIDE_EDIT_HZ))
                    .and_then(|s| s.trim().parse::<u32>().ok());
                if let Some(val) = hz {
                    if (40..=120).contains(&val) {
                        self.override_refresh_hz = Some(val);
                        self.active_modal = None;
                        self.events
                            .push(DxDiagEvent::OverrideRefreshApplied(Some(val)));
                        return true;
                    }
                }
                false
            }
            IDCANCEL => {
                self.active_modal = None;
                true
            }
            _ => false,
        }
    }

    /// Reassembled `sub_1019E2C` (`0x01019E2C`): DirectPlay Voice dialog (`IDD_DPLAY_VOICE = 6109`).
    pub fn voice_dlg_proc(&mut self, msg: u32, wparam: u32) -> bool {
        if msg != WM_COMMAND {
            return msg == WM_INITDIALOG;
        }
        let cmd_id = wparam & 0xFFFF;
        match cmd_id {
            IDOK | IDCANCEL => {
                self.active_modal = None;
                true
            }
            IDC_VOICE_WIZARD => {
                self.events.push(DxDiagEvent::DirectPlayVoiceWizardRun);
                true
            }
            IDC_VOICE_TROUBLESHOOT => {
                self.events.push(DxDiagEvent::DirectPlayVoiceTroubleshooted);
                true
            }
            _ => false,
        }
    }

    /// Reassembled `DialogFunc` (`0x01014943`): Adjust Inactive Display Devices (`IDD_GHOST_DEVICES = 6003`).
    pub fn ghost_devices_dlg_proc(&mut self, msg: u32, wparam: u32) -> bool {
        if msg != WM_COMMAND {
            return msg == WM_INITDIALOG;
        }
        let cmd_id = wparam & 0xFFFF;
        match cmd_id {
            IDOK | IDCANCEL => {
                self.active_modal = None;
                true
            }
            IDC_GHOST_COPY => {
                if let Some(dev) = self.ghost_active_devices.first().cloned() {
                    self.ghost_inactive_devices.push(dev);
                }
                true
            }
            IDC_GHOST_RESTORE => {
                if let Some(dev) = self.ghost_inactive_devices.pop() {
                    self.ghost_active_devices.push(dev);
                }
                true
            }
            _ => false,
        }
    }

    /// Returns `(x, y, w, h)` of top tab `index` (`0..8`) in client coordinates.
    pub fn tab_rect(index: usize, width: u32) -> (i32, i32, i32, i32) {
        let count = 8i32;
        let avail = (width as i32 - 16).max(240);
        let tw = (avail / count).max(48);
        (8 + (index as i32) * tw, 8, tw - 2, 22)
    }

    /// Returns `(x, y, w, h)` of footer button `index` (`0`=Help, `1`=Next Page, `2`=Save All, `3`=Exit).
    pub fn footer_button_rect(index: usize, width: u32, height: u32) -> (i32, i32, i32, i32) {
        let y = (height as i32 - 32).max(120);
        let widths = [74i32, 88, 134, 68];
        let total_w: i32 = widths.iter().sum::<i32>() + 18;
        let mut x = (width as i32 - 10 - total_w).max(8);
        for w in widths.iter().take(index) {
            x += *w + 6;
        }
        (x, y, widths[index.min(3)], 23)
    }

    /// Returns `(x, y, w, h)` of the Sound Hardware Acceleration slider groove on the Sound tab.
    pub fn sound_slider_rect(width: u32) -> (i32, i32, i32, i32) {
        (24, 152, (width as i32 - 160).clamp(120, 280), 18)
    }

    /// Returns `(x, y, w, h)` of interactive action button `row` (`0..3`) on Display/Sound/Music/Network/MoreHelp tabs.
    pub fn page_action_button_rect(row: usize, col: usize) -> (i32, i32, i32, i32) {
        (24 + (col as i32) * 144, 128 + (row as i32) * 28, 136, 22)
    }

    /// Returns `(x, y, w, h)` of the WHQL digital signature checkbox on the System tab.
    pub fn whql_checkbox_rect() -> (i32, i32, i32, i32) {
        (24, 174, 240, 18)
    }

    /// Handles a left mouse click on modals, tabs, active-page controls, or footer buttons.
    pub fn wm_lbuttondown(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        if self.closed {
            return false;
        }
        if let Some(modal) = &self.active_modal {
            let dlg_id = modal.dialog_res_id;
            let clicked_cmd = modal
                .children
                .iter()
                .rev()
                .find(|c| {
                    c.control_id != 65535
                        && x >= c.rect.x
                        && x < c.rect.x + c.rect.w
                        && y >= c.rect.y
                        && y < c.rect.y + c.rect.h
                })
                .map(|c| c.control_id);
            if let Some(cmd) = clicked_cmd {
                return match dlg_id {
                    IDD_OVERRIDE_REFRESH => self.override_dlg_proc(WM_COMMAND, cmd),
                    IDD_DPLAY_VOICE => self.voice_dlg_proc(WM_COMMAND, cmd),
                    IDD_GHOST_DEVICES => self.ghost_devices_dlg_proc(WM_COMMAND, cmd),
                    _ => {
                        if cmd == IDOK || cmd == IDCANCEL {
                            self.active_modal = None;
                            true
                        } else {
                            false
                        }
                    }
                };
            }
            return false;
        }
        for i in 0..8 {
            let (tx, ty, tw, th) = Self::tab_rect(i, width);
            if x >= tx && x < tx + tw && y >= ty && y < ty + th {
                return self.main_dlg_proc(WM_NOTIFY, TCN_SELCHANGE, i as u32);
            }
        }
        let footer_cmds = [IDC_HELP_BTN, IDC_NEXTPAGE, IDC_SAVEINFO, IDC_EXIT];
        for (i, &cmd) in footer_cmds.iter().enumerate() {
            let (bx, by, bw, bh) = Self::footer_button_rect(i, width, height);
            if x >= bx && x < bx + bw && y >= by && y < by + bh {
                return self.main_dlg_proc(WM_COMMAND, cmd, 0);
            }
        }
        match self.active_tab {
            DxDiagTab::System => {
                let (cx, cy, cw, ch) = Self::whql_checkbox_rect();
                if x >= cx && x < cx + cw && y >= cy && y < cy + ch {
                    return self.tab_page_dlg_proc(WM_COMMAND, IDC_SYS_WHQL_CHECK, 0);
                }
            }
            DxDiagTab::Display => {
                let btns = [
                    (0, 0, IDC_TOGGLE_DDRAW),
                    (0, 1, IDC_TEST_DDRAW),
                    (1, 0, IDC_TOGGLE_D3D),
                    (1, 1, IDC_TEST_D3D),
                    (2, 0, IDC_TOGGLE_AGP),
                ];
                for (r, c, cmd) in btns {
                    let (bx, by, bw, bh) = Self::page_action_button_rect(r, c);
                    if x >= bx && x < bx + bw && y >= by && y < by + bh {
                        return self.tab_page_dlg_proc(WM_COMMAND, cmd, 0);
                    }
                }
            }
            DxDiagTab::Sound => {
                let (sx, sy, sw, sh) = Self::sound_slider_rect(width);
                if x >= sx - 4 && x <= sx + sw + 4 && y >= sy - 4 && y <= sy + sh + 4 {
                    let rel = (x - sx).clamp(0, sw) as u32;
                    let level = ((rel * 3 + (sw as u32) / 2) / (sw as u32).max(1)).min(3);
                    return self.tab_page_dlg_proc(WM_HSCROLL, level << 16, 0);
                }
                let (bx, by, bw, bh) = Self::page_action_button_rect(2, 0);
                if x >= bx && x < bx + bw && y >= by && y < by + bh {
                    return self.tab_page_dlg_proc(WM_COMMAND, IDC_TEST_DSOUND, 0);
                }
            }
            DxDiagTab::Music => {
                let (bx, by, bw, bh) = Self::page_action_button_rect(1, 0);
                if x >= bx && x < bx + bw && y >= by && y < by + bh {
                    return self.tab_page_dlg_proc(WM_COMMAND, IDC_TEST_DMUSIC, 0);
                }
            }
            DxDiagTab::Network => {
                let (bx, by, bw, bh) = Self::page_action_button_rect(1, 0);
                if x >= bx && x < bx + bw && y >= by && y < by + bh {
                    return self.tab_page_dlg_proc(WM_COMMAND, IDC_TEST_DPLAY, 0);
                }
                let (vx, vy, vw, vh) = Self::page_action_button_rect(1, 1);
                if x >= vx && x < vx + vw && y >= vy && y < vy + vh {
                    return self.tab_page_dlg_proc(WM_COMMAND, IDC_DPLAY_VOICE_BTN, 0);
                }
            }
            DxDiagTab::MoreHelp => {
                let btns = [
                    (1, 0, IDC_OVERRIDE_BTN),
                    (1, 1, IDC_TROUBLESHOOT_DX),
                    (2, 0, IDC_MSINFO),
                ];
                for (r, c, cmd) in btns {
                    let (bx, by, bw, bh) = Self::page_action_button_rect(r, c);
                    if x >= bx && x < bx + bw && y >= by && y < by + bh {
                        return self.tab_page_dlg_proc(WM_COMMAND, cmd, 0);
                    }
                }
            }
            _ => {}
        }
        false
    }

    /// Handles keyboard navigation (`Left`/`Right` tabs, `Tab` next page, `F1` help, `Esc` close).
    pub fn wm_keydown(&mut self, vk: u32) -> bool {
        if self.closed {
            return false;
        }
        if self.active_modal.is_some() {
            if vk == 0x1B {
                self.active_modal = None;
                return true;
            }
            return false;
        }
        match vk {
            0x25 => {
                // VK_LEFT -> previous tab
                let prev = self.active_tab.index().saturating_sub(1);
                self.main_dlg_proc(WM_NOTIFY, TCN_SELCHANGE, prev as u32)
            }
            0x27 => {
                // VK_RIGHT -> next tab
                let next = (self.active_tab.index() + 1).min(7);
                self.main_dlg_proc(WM_NOTIFY, TCN_SELCHANGE, next as u32)
            }
            0x09 => self.main_dlg_proc(WM_COMMAND, IDC_NEXTPAGE, 0),
            0x70 => self.main_dlg_proc(WM_COMMAND, IDC_HELP_BTN, 0),
            0x1B => self.main_dlg_proc(WM_COMMAND, IDC_EXIT, 0),
            _ => false,
        }
    }

    /// Renders either the active modal dialog or the interactive 8-tab DirectX Diagnostic Tool to RGBA32.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let bg = [0xD4, 0xD0, 0xC8, 0xFF];
        if let Some(modal) = &self.active_modal {
            return modal.render_rgba32(width, height, bg);
        }
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }

        let c_white = [0xFF, 0xFF, 0xFF, 0xFF];
        let c_shadow = [0x80, 0x80, 0x80, 0xFF];
        let c_dark = [0x40, 0x40, 0x40, 0xFF];
        let c_black = [0x00, 0x00, 0x00, 0xFF];
        let c_accent = [0x0A, 0x24, 0x6A, 0xFF];

        // 1. 8-tab strip.
        let tab_labels = [
            "System", "DX Files", "Display", "Sound", "Music", "Input", "Network", "Help",
        ];
        for (i, label) in tab_labels.iter().enumerate() {
            let (tx, ty, tw, th) = Self::tab_rect(i, width);
            let active = self.active_tab.index() == i;
            let y_adj = if active { ty - 2 } else { ty };
            let h_adj = if active { th + 3 } else { th };
            let face = if active { [0xEC, 0xE9, 0xD8, 0xFF] } else { bg };
            dxdiag_draw_raised(&mut buf, w, h, tx, y_adj, tw, h_adj, face, c_white, c_dark);
            if active {
                dxdiag_fill_rect(&mut buf, w, h, tx + 1, y_adj + h_adj - 1, tw - 2, 2, face);
            }
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                tx + 5,
                y_adj + 5,
                label,
                c_black,
                if active {
                    crate::ported::text_render::TextStyle::bold(10.0)
                } else {
                    crate::ported::text_render::TextStyle::regular(10.0)
                },
                (tx + tw - 3).max(tx + 5),
            );
        }

        // 2. Main tab page container.
        let page_x = 8i32;
        let page_y = 30i32;
        let page_w = (w as i32 - 16).max(160);
        let page_h = (h as i32 - 70).max(120);
        let page_bg = [0xEC, 0xE9, 0xD8, 0xFF];
        dxdiag_draw_raised(&mut buf, w, h, page_x, page_y, page_w, page_h, page_bg, c_white, c_dark);

        let max_x = page_x + page_w - 12;
        let heading = match self.active_tab {
            DxDiagTab::System => "System Information",
            DxDiagTab::DirectXFiles => "DirectX Files",
            DxDiagTab::Display => "DirectX Features - Display",
            DxDiagTab::Sound => "DirectX Features - Sound",
            DxDiagTab::Music => "DirectMusic Ports & Synthesizer",
            DxDiagTab::Input => "DirectInput Devices",
            DxDiagTab::Network => "DirectPlay Service Providers",
            DxDiagTab::MoreHelp => "DirectX Diagnostic Tools",
        };
        crate::ported::text_render::draw_text_rgba32(
            &mut buf,
            w,
            page_x + 14,
            page_y + 12,
            heading,
            c_accent,
            crate::ported::text_render::TextStyle::bold(12.0),
            max_x,
        );
        dxdiag_fill_rect(&mut buf, w, h, page_x + 14, page_y + 30, page_w - 28, 1, c_shadow);

        match self.active_tab {
            DxDiagTab::System => {
                let rows = [
                    "Operating System: Microsoft Windows XP Professional (5.1, Build 2600)",
                    "System Manufacturer: vibeOS Virtual Machine",
                    "Processor: x86 Family 6 Model 15, ~2400 MHz",
                    "Memory: 512MB RAM",
                    "DirectX Version: DirectX 9.0c (4.09.0000.0904)",
                ];
                for (i, line) in rows.iter().enumerate() {
                    crate::ported::text_render::draw_text_rgba32(
                        &mut buf,
                        w,
                        page_x + 16,
                        page_y + 42 + (i as i32) * 18,
                        line,
                        c_black,
                        crate::ported::text_render::TextStyle::regular(10.5),
                        max_x,
                    );
                }
                // Interactive WHQL digital signatures checkbox
                let (cx, cy, _, _) = Self::whql_checkbox_rect();
                dxdiag_fill_rect(&mut buf, w, h, cx, cy + 2, 13, 13, c_white);
                dxdiag_draw_sunken(&mut buf, w, h, cx, cy + 2, 13, 13, c_dark, c_white);
                if self.allow_whql_checks {
                    dxdiag_fill_rect(&mut buf, w, h, cx + 3, cy + 5, 7, 7, c_accent);
                }
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    cx + 18,
                    cy + 3,
                    "Check for WHQL digital signatures",
                    c_black,
                    crate::ported::text_render::TextStyle::regular(10.0),
                    max_x,
                );
            }
            DxDiagTab::DirectXFiles => {
                let files = [
                    "ddraw.dll      5.03.2600.5512  Final Retail  Signed",
                    "d3d9.dll       5.03.2600.5512  Final Retail  Signed",
                    "dsound.dll     5.03.2600.5512  Final Retail  Signed",
                    "dinput8.dll    5.03.2600.5512  Final Retail  Signed",
                    "dplayx.dll     5.03.2600.5512  Final Retail  Signed",
                ];
                dxdiag_fill_rect(&mut buf, w, h, page_x + 14, page_y + 38, page_w - 28, 110, c_white);
                dxdiag_draw_sunken(&mut buf, w, h, page_x + 14, page_y + 38, page_w - 28, 110, c_dark, c_white);
                for (i, line) in files.iter().enumerate() {
                    crate::ported::text_render::draw_text_rgba32(
                        &mut buf,
                        w,
                        page_x + 20,
                        page_y + 46 + (i as i32) * 18,
                        line,
                        c_black,
                        crate::ported::text_render::TextStyle::regular(10.0),
                        max_x - 8,
                    );
                }
            }
            DxDiagTab::Display => {
                let status_line = format!(
                    "DirectDraw: {}   Direct3D: {}   AGP Texture: {}",
                    if self.ddraw_accel_enabled { "Enabled" } else { "Disabled" },
                    if self.d3d_accel_enabled { "Enabled" } else { "Disabled" },
                    if self.agp_accel_enabled { "Enabled" } else { "Disabled" },
                );
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    page_x + 16,
                    page_y + 44,
                    &status_line,
                    c_black,
                    crate::ported::text_render::TextStyle::regular(10.5),
                    max_x,
                );
                let btns = [
                    (0, 0, if self.ddraw_accel_enabled { "Disable DirectDraw" } else { "Enable DirectDraw" }),
                    (0, 1, "Test DirectDraw"),
                    (1, 0, if self.d3d_accel_enabled { "Disable Direct3D" } else { "Enable Direct3D" }),
                    (1, 1, "Test Direct3D"),
                    (2, 0, if self.agp_accel_enabled { "Disable AGP" } else { "Enable AGP" }),
                ];
                for (r, c, lbl) in btns {
                    let (bx, by, bw, bh) = Self::page_action_button_rect(r, c);
                    dxdiag_draw_raised(&mut buf, w, h, bx, by, bw, bh, bg, c_white, c_dark);
                    crate::ported::text_render::draw_text_rgba32(
                        &mut buf,
                        w,
                        bx + 8,
                        by + 5,
                        lbl,
                        c_black,
                        crate::ported::text_render::TextStyle::regular(10.0),
                        (bx + bw - 4).max(bx + 8),
                    );
                }
            }
            DxDiagTab::Sound => {
                let level_name = match self.sound_accel_level {
                    0 => "No acceleration",
                    1 => "Basic acceleration",
                    2 => "Standard acceleration",
                    _ => "Full acceleration",
                };
                let lbl = format!("Hardware Sound Acceleration Level: {}", level_name);
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    page_x + 16,
                    page_y + 44,
                    &lbl,
                    c_black,
                    crate::ported::text_render::TextStyle::regular(10.5),
                    max_x,
                );
                let (sx, sy, sw, sh) = Self::sound_slider_rect(width);
                dxdiag_draw_sunken(&mut buf, w, h, sx, sy + sh / 2 - 2, sw, 4, c_shadow, c_white);
                for tick in 0..=3 {
                    let tx = sx + (tick * (sw - 1)) / 3;
                    dxdiag_fill_rect(&mut buf, w, h, tx, sy + sh - 3, 1, 4, c_dark);
                }
                let thumb_x = sx + ((self.sound_accel_level.min(3) as i32) * (sw - 10).max(1)) / 3;
                dxdiag_draw_raised(&mut buf, w, h, thumb_x, sy + 1, 10, sh - 2, bg, c_white, c_dark);

                let (bx, by, bw, bh) = Self::page_action_button_rect(2, 0);
                dxdiag_draw_raised(&mut buf, w, h, bx, by, bw, bh, bg, c_white, c_dark);
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    bx + 8,
                    by + 5,
                    "Test DirectSound",
                    c_black,
                    crate::ported::text_render::TextStyle::regular(10.0),
                    (bx + bw - 4).max(bx + 8),
                );
            }
            DxDiagTab::Music => {
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    page_x + 16,
                    page_y + 44,
                    "Default Port: Microsoft Synthesizer (Software)",
                    c_black,
                    crate::ported::text_render::TextStyle::regular(10.5),
                    max_x,
                );
                let (bx, by, bw, bh) = Self::page_action_button_rect(1, 0);
                dxdiag_draw_raised(&mut buf, w, h, bx, by, bw, bh, bg, c_white, c_dark);
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    bx + 8,
                    by + 5,
                    "Test DirectMusic",
                    c_black,
                    crate::ported::text_render::TextStyle::regular(10.0),
                    (bx + bw - 4).max(bx + 8),
                );
            }
            DxDiagTab::Input => {
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    page_x + 16,
                    page_y + 44,
                    "Attached Devices: Mouse (PS/2), Keyboard (Enhanced 101/102-Key)",
                    c_black,
                    crate::ported::text_render::TextStyle::regular(10.5),
                    max_x,
                );
            }
            DxDiagTab::Network => {
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    page_x + 16,
                    page_y + 44,
                    "Registered DirectPlay Service Providers: TCP/IP, Serial, Modem",
                    c_black,
                    crate::ported::text_render::TextStyle::regular(10.5),
                    max_x,
                );
                for (c, lbl) in [(0, "Test DirectPlay"), (1, "DirectPlay Voice")] {
                    let (bx, by, bw, bh) = Self::page_action_button_rect(1, c);
                    dxdiag_draw_raised(&mut buf, w, h, bx, by, bw, bh, bg, c_white, c_dark);
                    crate::ported::text_render::draw_text_rgba32(
                        &mut buf,
                        w,
                        bx + 8,
                        by + 5,
                        lbl,
                        c_black,
                        crate::ported::text_render::TextStyle::regular(10.0),
                        (bx + bw - 4).max(bx + 8),
                    );
                }
            }
            DxDiagTab::MoreHelp => {
                let hz_line = match self.override_refresh_hz {
                    Some(hz) => format!("DirectDraw Refresh Rate Override: {} Hz", hz),
                    None => "DirectDraw Refresh Rate Override: Default".to_string(),
                };
                crate::ported::text_render::draw_text_rgba32(
                    &mut buf,
                    w,
                    page_x + 16,
                    page_y + 44,
                    &hz_line,
                    c_black,
                    crate::ported::text_render::TextStyle::regular(10.5),
                    max_x,
                );
                for (r, c, lbl) in [
                    (1, 0, "Override..."),
                    (1, 1, "Troubleshoot..."),
                    (2, 0, "MSInfo..."),
                ] {
                    let (bx, by, bw, bh) = Self::page_action_button_rect(r, c);
                    dxdiag_draw_raised(&mut buf, w, h, bx, by, bw, bh, bg, c_white, c_dark);
                    crate::ported::text_render::draw_text_rgba32(
                        &mut buf,
                        w,
                        bx + 8,
                        by + 5,
                        lbl,
                        c_black,
                        crate::ported::text_render::TextStyle::regular(10.0),
                        (bx + bw - 4).max(bx + 8),
                    );
                }
            }
        }

        // 3. Notes box inside bottom of tab page.
        let notes_y = page_y + page_h - 54;
        if notes_y > page_y + 60 {
            dxdiag_fill_rect(&mut buf, w, h, page_x + 14, notes_y, page_w - 28, 42, c_white);
            dxdiag_draw_sunken(&mut buf, w, h, page_x + 14, notes_y, page_w - 28, 42, c_dark, c_white);
            let note = if let Some(ev) = self.events.last() {
                format!("Notes: Last diagnostic event: {:?}", ev)
            } else {
                "Notes: No problems found.".to_string()
            };
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                page_x + 20,
                notes_y + 10,
                &note,
                c_black,
                crate::ported::text_render::TextStyle::regular(10.0),
                max_x - 8,
            );
        }

        // 4. Footer command buttons.
        let next_enabled = self.active_tab != DxDiagTab::MoreHelp;
        let footer_labels = [
            ("Help", true),
            ("Next Page", next_enabled),
            ("Save All Information...", true),
            ("Exit", true),
        ];
        for (i, (lbl, enabled)) in footer_labels.iter().enumerate() {
            let (bx, by, bw, bh) = Self::footer_button_rect(i, width, height);
            dxdiag_draw_raised(&mut buf, w, h, bx, by, bw, bh, bg, c_white, c_dark);
            let fg = if *enabled { c_black } else { c_shadow };
            crate::ported::text_render::draw_text_rgba32(
                &mut buf,
                w,
                bx + 8,
                by + 6,
                lbl,
                fg,
                crate::ported::text_render::TextStyle::regular(10.5),
                (bx + bw - 4).max(bx + 8),
            );
        }

        buf
    }
}

fn dxdiag_fill_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    rgba: [u8; 4],
) {
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + rw).clamp(0, w as i32) as usize;
    let y1 = (y + rh).clamp(0, h as i32) as usize;
    for py in y0..y1 {
        let row = py * w * 4;
        for px in x0..x1 {
            let idx = row + px * 4;
            buf[idx..idx + 4].copy_from_slice(&rgba);
        }
    }
}

fn dxdiag_draw_raised(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    face: [u8; 4],
    light: [u8; 4],
    dark: [u8; 4],
) {
    dxdiag_fill_rect(buf, w, h, x, y, rw, rh, face);
    dxdiag_fill_rect(buf, w, h, x, y, rw, 1, light);
    dxdiag_fill_rect(buf, w, h, x, y, 1, rh, light);
    dxdiag_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, dark);
    dxdiag_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, dark);
}

fn dxdiag_draw_sunken(
    buf: &mut [u8],
    w: usize,
    h: usize,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    dark: [u8; 4],
    light: [u8; 4],
) {
    dxdiag_fill_rect(buf, w, h, x, y, rw, 1, dark);
    dxdiag_fill_rect(buf, w, h, x, y, 1, rh, dark);
    dxdiag_fill_rect(buf, w, h, x, y + rh - 1, rw, 1, light);
    dxdiag_fill_rect(buf, w, h, x + rw - 1, y, 1, rh, light);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_rsrc_counts_and_metadata() {
        assert_eq!(PE_FILE_NAME, "dxdiag.exe");
        assert_eq!(PE_BYTES, 1_298_432);
        assert_eq!(PE_ENTRY_RVA, 0x26B1D);
        assert_eq!(DIALOGS.len(), 22);
        let total_controls: usize = DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 328);
        assert_eq!(MENUS.len(), 0);
        assert_eq!(ACCELS.len(), 0);
        assert_eq!(STRINGS.len(), 188);
        assert_eq!(
            load_string(IDS_APPTITLE),
            Some("DirectX Diagnostic Tool")
        );
        assert_eq!(load_string(IDS_TAB_SYSTEM), Some("System"));
        assert_eq!(load_string(IDS_SND_ACCEL_FULL), Some("Full acceleration"));
    }

    #[test]
    fn exact_hwnd_creation_order_standard_and_compact() {
        let mut app = WinXpDxDiagRecomp::new();
        assert!(!app.compact_mode);
        assert_eq!(app.main_dialog.dialog_res_id, IDD_MAIN_STANDARD);
        let main_ids: Vec<u32> = app.main_dialog.children.iter().map(|c| c.control_id).collect();
        assert_eq!(main_ids, vec![5002, 5085, 5000, 5001, 5055]);
        for (i, child) in app.main_dialog.children.iter().enumerate() {
            assert_eq!(child.hwnd, WinXpDxDiagRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        // System tab (6201): 29 controls in exact DLGTEMPLATE order.
        assert_eq!(app.active_page.dialog_res_id, IDD_SYSTEM_STANDARD);
        assert_eq!(app.active_page.children.len(), 29);
        for (i, child) in app.active_page.children.iter().enumerate() {
            assert_eq!(child.hwnd, DxDiagTab::System.base_hwnd() + 1 + i as u32);
        }

        // Switch through all 8 tabs and verify exact dialog IDs and HWND order.
        let expected_std = [
            (DxDiagTab::System, 6201u32, 29usize),
            (DxDiagTab::DirectXFiles, 6202, 3),
            (DxDiagTab::Display, 6203, 44),
            (DxDiagTab::Sound, 6204, 33),
            (DxDiagTab::Music, 6205, 13),
            (DxDiagTab::Input, 6206, 6),
            (DxDiagTab::Network, 6207, 9),
            (DxDiagTab::MoreHelp, 6208, 11),
        ];
        for (tab, dlg_id, ctrl_count) in expected_std {
            assert!(app.main_dlg_proc(WM_NOTIFY, TCN_SELCHANGE, tab.index() as u32));
            assert_eq!(app.active_page.dialog_res_id, dlg_id);
            assert_eq!(app.active_page.children.len(), ctrl_count);
            for (i, child) in app.active_page.children.iter().enumerate() {
                assert_eq!(child.hwnd, tab.base_hwnd() + 1 + i as u32);
            }
        }

        // Compact 640x480 desktop selects IDD_MAIN_COMPACT (6100) and 6101..6108.
        let compact = WinXpDxDiagRecomp::for_desktop_size(640, 480);
        assert!(compact.compact_mode);
        assert_eq!(compact.main_dialog.dialog_res_id, IDD_MAIN_COMPACT);
        assert_eq!(compact.active_page.dialog_res_id, IDD_SYSTEM_COMPACT);
        assert_eq!(compact.active_page.children.len(), 23);
    }

    #[test]
    fn live_wm_command_hscroll_and_modal_dispatch() {
        let mut app = WinXpDxDiagRecomp::new();

        // Next Page button (5000) advances from System -> DirectXFiles -> Display.
        assert!(app.main_dlg_proc(WM_COMMAND, IDC_NEXTPAGE, 0));
        assert_eq!(app.active_tab, DxDiagTab::DirectXFiles);
        assert!(app.tab_page_dlg_proc(WM_NOTIFY, LVN_COLUMNCLICK, 0));
        assert_eq!(app.files_sort_column, 0);
        assert_eq!(app.files_sort_direction, 1);
        assert!(app.tab_page_dlg_proc(WM_NOTIFY, LVN_COLUMNCLICK, 0));
        assert_eq!(app.files_sort_direction, -1);

        // Advance to Display tab and toggle DirectDraw / Direct3D / AGP acceleration.
        assert!(app.main_dlg_proc(WM_COMMAND, IDC_NEXTPAGE, 0));
        assert_eq!(app.active_tab, DxDiagTab::Display);
        assert!(app.tab_page_dlg_proc(WM_COMMAND, IDC_TOGGLE_DDRAW, 0));
        assert!(!app.ddraw_accel_enabled);
        assert_eq!(
            app.active_page.get_dlg_item_text(IDC_DDRAW_STATUS),
            Some("Disabled")
        );
        assert!(app.tab_page_dlg_proc(WM_COMMAND, IDC_TEST_DDRAW, 0));
        assert!(app.tab_page_dlg_proc(WM_COMMAND, IDC_TOGGLE_D3D, 0));
        assert!(!app.d3d_accel_enabled);
        assert!(app.tab_page_dlg_proc(WM_COMMAND, IDC_TEST_D3D, 0));
        assert!(app.tab_page_dlg_proc(WM_COMMAND, IDC_TOGGLE_AGP, 0));
        assert!(!app.agp_accel_enabled);

        // Advance to Sound tab and move acceleration slider via WM_HSCROLL.
        assert!(app.main_dlg_proc(WM_COMMAND, IDC_NEXTPAGE, 0));
        assert_eq!(app.active_tab, DxDiagTab::Sound);
        assert!(app.tab_page_dlg_proc(WM_HSCROLL, 1u32 << 16, 0));
        assert_eq!(app.sound_accel_level, 1);
        assert_eq!(
            app.active_page.get_dlg_item_text(IDC_SOUND_ACCEL_LABEL),
            Some("Basic acceleration")
        );
        assert!(app.tab_page_dlg_proc(WM_COMMAND, IDC_TEST_DSOUND, 0));

        // More Help tab: open Override Refresh Rate modal (6001) and apply 75 Hz.
        assert!(app.select_tab(DxDiagTab::MoreHelp));
        let next_btn = app
            .main_dialog
            .children
            .iter()
            .find(|c| c.control_id == IDC_NEXTPAGE)
            .expect("next page button");
        assert!(!next_btn.enabled);

        assert!(app.tab_page_dlg_proc(WM_COMMAND, IDC_OVERRIDE_BTN, 0));
        assert_eq!(
            app.active_modal.as_ref().map(|m| m.dialog_res_id),
            Some(IDD_OVERRIDE_REFRESH)
        );
        assert!(app.override_dlg_proc(WM_COMMAND, IDC_OVERRIDE_RADIO_VALUE));
        app.active_modal
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_OVERRIDE_EDIT_HZ, "75");
        assert!(app.override_dlg_proc(WM_COMMAND, IDOK));
        assert_eq!(app.override_refresh_hz, Some(75));
        assert!(app.active_modal.is_none());

        // DirectPlay Voice modal (6109) and Save Info / Exit commands.
        assert!(app.select_tab(DxDiagTab::Network));
        assert!(app.tab_page_dlg_proc(WM_COMMAND, IDC_DPLAY_VOICE_BTN, 0));
        assert_eq!(
            app.active_modal.as_ref().map(|m| m.dialog_res_id),
            Some(IDD_DPLAY_VOICE)
        );
        assert!(app.voice_dlg_proc(WM_COMMAND, IDC_VOICE_WIZARD));
        assert!(app.voice_dlg_proc(WM_COMMAND, IDOK));
        assert!(app.active_modal.is_none());

        app.parse_command_line("/x /whql:off report");
        assert!(app.xml_output_mode);
        assert!(!app.allow_whql_checks);
        assert_eq!(app.output_filename, "report.xml");

        assert!(app.main_dlg_proc(WM_COMMAND, IDC_SAVEINFO, 0));
        assert!(app.main_dlg_proc(WM_COMMAND, IDC_EXIT, 0));
        assert!(app.closed);
        assert!(app.events.contains(&DxDiagEvent::ExitRequested));
    }

    #[test]
    fn interactive_dxdiag_tabs_sliders_buttons_and_rgba32_frame_diff() {
        let mut app = WinXpDxDiagRecomp::new();
        let (w, h) = (560, 360);
        let sys_frame = app.render_rgba32(w, h);
        assert_eq!(sys_frame.len(), (w * h * 4) as usize);

        // Toggle WHQL checkbox on System tab via mouse click.
        let (wx, wy, _, _) = WinXpDxDiagRecomp::whql_checkbox_rect();
        assert!(app.wm_lbuttondown(wx + 6, wy + 6, w, h));
        assert!(!app.allow_whql_checks);

        // Click Display tab (index 2).
        let (tx, ty, _, _) = WinXpDxDiagRecomp::tab_rect(2, w);
        assert!(app.wm_lbuttondown(tx + 8, ty + 8, w, h));
        assert_eq!(app.active_tab, DxDiagTab::Display);
        let disp_frame = app.render_rgba32(w, h);
        assert_ne!(sys_frame, disp_frame, "clicking Display tab must change RGBA32 output");

        // Toggle DirectDraw acceleration via button click.
        let (bx, by, _, _) = WinXpDxDiagRecomp::page_action_button_rect(0, 0);
        assert!(app.wm_lbuttondown(bx + 10, by + 8, w, h));
        assert!(!app.ddraw_accel_enabled);

        // Press Right arrow to switch to Sound tab, then click Sound acceleration slider near Basic (level 1).
        assert!(app.wm_keydown(0x27));
        assert_eq!(app.active_tab, DxDiagTab::Sound);
        let snd_before = app.render_rgba32(w, h);
        let (sx, sy, sw, sh) = WinXpDxDiagRecomp::sound_slider_rect(w);
        assert!(app.wm_lbuttondown(sx + sw / 3, sy + sh / 2, w, h));
        assert_eq!(app.sound_accel_level, 1);
        let snd_after = app.render_rgba32(w, h);
        assert_ne!(snd_before, snd_after, "moving sound acceleration slider must change RGBA32 output");

        // Click Next Page footer button (index 1) -> advances to Music tab.
        let (nx, ny, _, _) = WinXpDxDiagRecomp::footer_button_rect(1, w, h);
        assert!(app.wm_lbuttondown(nx + 10, ny + 8, w, h));
        assert_eq!(app.active_tab, DxDiagTab::Music);

        // Press Escape -> exits cleanly.
        assert!(app.wm_keydown(0x1B));
        assert!(app.closed);
    }
}

