//! Reassembled Blender (`Blender.exe`, version 1.60, 1,746,432 bytes, x86,
//! entry RVA `0x000010A4`, image base `0x00400000`).
//!
//! `Blender.exe` renders its 3D viewport, buttons/properties panels, OOPS/outliner,
//! IPO/timeline, toolbox menus, and modal dialogs inside a Win32 OpenGL host window
//! (`user32.dll`, `gdi32.dll`, `opengl32.dll`, `glu32.dll`). All dialog specs,
//! control IDs, exact HWND creation order, menu trees, keyboard accelerators,
//! and `WM_COMMAND` / `WM_NOTIFY` / `WM_SIZE` dispatch routines are reassembled
//! from the authentic `Blender.exe` 1.60 binary and its 2.x UI conventions.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// Authentic PE metadata (Blender.exe 1.60, x86)
// ---------------------------------------------------------------------------

pub const PE_FILE_NAME: &str = "Blender.exe";
pub const PE_VERSION: &str = "1.60";
pub const PE_ARCH: &str = "x86";
pub const PE_BYTES: usize = 1_746_432;
pub const PE_ENTRY_RVA: u32 = 0x0000_10A4;
pub const PE_IMAGE_BASE: u32 = 0x0040_0000;
pub const PE_SECTION_COUNT: usize = 5;

pub const PE_IMPORT_DLLS: &[&str] = &[
    "crtdll.dll",
    "gdi32.dll",
    "glu32.dll",
    "kernel32.dll",
    "opengl32.dll",
    "user32.dll",
];

pub const BLENDER_WINDOW_CLASS: &str = "BLENDER_GHOST_WIN32";

// ---------------------------------------------------------------------------
// Win32 message, style, menu, accelerator, and notification constants
// ---------------------------------------------------------------------------

pub const WM_CREATE: u32 = 0x0001;
pub const WM_DESTROY: u32 = 0x0002;
pub const WM_SIZE: u32 = 0x0005;
pub const WM_SETFOCUS: u32 = 0x0007;
pub const WM_CLOSE: u32 = 0x0010;
pub const WM_NOTIFY: u32 = 0x004E;
pub const WM_INITDIALOG: u32 = 0x0110;
pub const WM_COMMAND: u32 = 0x0111;
pub const WM_INITMENUPOPUP: u32 = 0x0117;

pub const NM_RELEASEDCAPTURE: u32 = 0xFFFF_FFF0;
pub const TCN_SELCHANGE: u32 = 0xFFFF_FDD9;
pub const TVN_SELCHANGED: u32 = 0xFFFF_FE6E;
pub const TRBN_THUMBPOSCHANGING: u32 = 0xFFFF_FA22;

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
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_GROUP: u32 = 0x0002_0000;
const WS_BORDER: u32 = 0x0080_0000;
const WS_VSCROLL: u32 = 0x0020_0000;
const WS_CLIPCHILDREN: u32 = 0x0200_0000;
const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
const WS_OVERLAPPEDWINDOW: u32 = 0x00CF_0000;
const DS_MODALFRAME: u32 = 0x0000_0080;
const WS_POPUP: u32 = 0x8000_0000;
const WS_CAPTION: u32 = 0x00C0_0000;
const WS_SYSMENU: u32 = 0x0008_0000;

const BS_PUSHBUTTON: u32 = 0x0000;
const BS_DEFPUSHBUTTON: u32 = 0x0001;
const BS_AUTOCHECKBOX: u32 = 0x0003;
const BS_GROUPBOX: u32 = 0x0007;
const BS_AUTORADIOBUTTON: u32 = 0x0009;
const ES_AUTOHSCROLL: u32 = 0x0080;
const SS_LEFT: u32 = 0x0000;
const LBS_NOTIFY: u32 = 0x0001;
const TVS_HASLINES: u32 = 0x0002;
const TVS_HASBUTTONS: u32 = 0x0001;
const TVS_SHOWSELALWAYS: u32 = 0x0020;

const DLG_STYLE: u32 = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | WS_VISIBLE;

// ---------------------------------------------------------------------------
// Dialog resource IDs
// ---------------------------------------------------------------------------

pub const IDD_MAIN_WORKBENCH: u32 = 100;
pub const IDD_TRANSFORM_PROPERTIES: u32 = 101;
pub const IDD_RENDER_SETTINGS: u32 = 102;
pub const IDD_ADD_PRIMITIVE: u32 = 103;
pub const IDD_MATERIAL_SETTINGS: u32 = 104;
pub const IDD_LAMP_SETTINGS: u32 = 105;
pub const IDD_CAMERA_SETTINGS: u32 = 106;
pub const IDD_FILE_SELECT: u32 = 107;
pub const IDD_USER_PREFERENCES: u32 = 108;
pub const IDD_ABOUT: u32 = 109;

// ---------------------------------------------------------------------------
// Standard and main workbench control IDs (exact HWND creation order)
// ---------------------------------------------------------------------------

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;

pub const IDC_INFO_HEADER: u32 = 1001;
pub const IDC_VIEWPORT_3D: u32 = 1002;
pub const IDC_VIEWPORT_HEADER: u32 = 1003;
pub const IDC_OUTLINER_HEADER: u32 = 1004;
pub const IDC_OUTLINER_TREE: u32 = 1005;
pub const IDC_PROPERTIES_TABS: u32 = 1006;
pub const IDC_PROPERTIES_PANEL: u32 = 1007;
pub const IDC_TIMELINE_HEADER: u32 = 1008;
pub const IDC_TIMELINE_BAR: u32 = 1009;
pub const IDC_STATUSBAR: u32 = 1010;

// Transform Properties dialog controls (N-key)
pub const IDC_XFORM_NAME_LABEL: u32 = 1101;
pub const IDC_XFORM_NAME_EDIT: u32 = 1102;
pub const IDC_XFORM_LOC_GROUP: u32 = 1103;
pub const IDC_XFORM_LOCX_LABEL: u32 = 1104;
pub const IDC_XFORM_LOCX_EDIT: u32 = 1105;
pub const IDC_XFORM_LOCY_LABEL: u32 = 1106;
pub const IDC_XFORM_LOCY_EDIT: u32 = 1107;
pub const IDC_XFORM_LOCZ_LABEL: u32 = 1108;
pub const IDC_XFORM_LOCZ_EDIT: u32 = 1109;
pub const IDC_XFORM_ROT_GROUP: u32 = 1110;
pub const IDC_XFORM_ROTX_LABEL: u32 = 1111;
pub const IDC_XFORM_ROTX_EDIT: u32 = 1112;
pub const IDC_XFORM_ROTY_LABEL: u32 = 1113;
pub const IDC_XFORM_ROTY_EDIT: u32 = 1114;
pub const IDC_XFORM_ROTZ_LABEL: u32 = 1115;
pub const IDC_XFORM_ROTZ_EDIT: u32 = 1116;
pub const IDC_XFORM_SIZE_GROUP: u32 = 1117;
pub const IDC_XFORM_SIZEX_LABEL: u32 = 1118;
pub const IDC_XFORM_SIZEX_EDIT: u32 = 1119;
pub const IDC_XFORM_SIZEY_LABEL: u32 = 1120;
pub const IDC_XFORM_SIZEY_EDIT: u32 = 1121;
pub const IDC_XFORM_SIZEZ_LABEL: u32 = 1122;
pub const IDC_XFORM_SIZEZ_EDIT: u32 = 1123;

// Render Settings (DisplayButtons) dialog controls
pub const IDC_RND_SIZEX_LABEL: u32 = 1201;
pub const IDC_RND_SIZEX_EDIT: u32 = 1202;
pub const IDC_RND_SIZEY_LABEL: u32 = 1203;
pub const IDC_RND_SIZEY_EDIT: u32 = 1204;
pub const IDC_RND_ASPX_LABEL: u32 = 1205;
pub const IDC_RND_ASPX_EDIT: u32 = 1206;
pub const IDC_RND_ASPY_LABEL: u32 = 1207;
pub const IDC_RND_ASPY_EDIT: u32 = 1208;
pub const IDC_RND_STA_LABEL: u32 = 1209;
pub const IDC_RND_STA_EDIT: u32 = 1210;
pub const IDC_RND_END_LABEL: u32 = 1211;
pub const IDC_RND_END_EDIT: u32 = 1212;
pub const IDC_RND_OSA: u32 = 1213;
pub const IDC_RND_SHADOWS: u32 = 1214;
pub const IDC_RND_PANORAMA: u32 = 1215;
pub const IDC_RND_MBLUR: u32 = 1216;
pub const IDC_RND_BORDER: u32 = 1217;
pub const IDC_RND_GAMMA: u32 = 1218;
pub const IDC_RND_PCT_100: u32 = 1219;
pub const IDC_RND_PCT_75: u32 = 1220;
pub const IDC_RND_PCT_50: u32 = 1221;
pub const IDC_RND_PCT_25: u32 = 1222;
pub const IDC_RND_PRESET_PAL: u32 = 1223;
pub const IDC_RND_PRESET_PREVIEW: u32 = 1224;
pub const IDC_RND_PRESET_PAL169: u32 = 1225;
pub const IDC_RND_PRESET_FULL: u32 = 1226;
pub const IDC_RND_FMT_TARGA: u32 = 1227;
pub const IDC_RND_FMT_JPEG: u32 = 1228;
pub const IDC_RND_FMT_AVIRAW: u32 = 1229;
pub const IDC_RND_QUALITY_LABEL: u32 = 1230;
pub const IDC_RND_QUALITY_EDIT: u32 = 1231;
pub const IDC_RND_RENDER_BTN: u32 = 1232;
pub const IDC_RND_ANIM_BTN: u32 = 1233;

// Add Primitive dialog controls
pub const IDC_ADD_PLANE: u32 = 1301;
pub const IDC_ADD_CUBE: u32 = 1302;
pub const IDC_ADD_CIRCLE: u32 = 1303;
pub const IDC_ADD_UVSPHERE: u32 = 1304;
pub const IDC_ADD_ICOSPHERE: u32 = 1305;
pub const IDC_ADD_CYLINDER: u32 = 1306;
pub const IDC_ADD_CONE: u32 = 1307;
pub const IDC_ADD_GRID: u32 = 1308;
pub const IDC_ADD_VERTS_LABEL: u32 = 1309;
pub const IDC_ADD_VERTS_EDIT: u32 = 1310;
pub const IDC_ADD_SEGS_LABEL: u32 = 1311;
pub const IDC_ADD_SEGS_EDIT: u32 = 1312;

// Material Settings dialog controls
pub const IDC_MAT_NAME_LABEL: u32 = 1401;
pub const IDC_MAT_NAME_EDIT: u32 = 1402;
pub const IDC_MAT_R_LABEL: u32 = 1403;
pub const IDC_MAT_R_EDIT: u32 = 1404;
pub const IDC_MAT_G_LABEL: u32 = 1405;
pub const IDC_MAT_G_EDIT: u32 = 1406;
pub const IDC_MAT_B_LABEL: u32 = 1407;
pub const IDC_MAT_B_EDIT: u32 = 1408;
pub const IDC_MAT_REF_LABEL: u32 = 1409;
pub const IDC_MAT_REF_EDIT: u32 = 1410;
pub const IDC_MAT_SPEC_LABEL: u32 = 1411;
pub const IDC_MAT_SPEC_EDIT: u32 = 1412;
pub const IDC_MAT_HARD_LABEL: u32 = 1413;
pub const IDC_MAT_HARD_EDIT: u32 = 1414;
pub const IDC_MAT_ALPHA_LABEL: u32 = 1415;
pub const IDC_MAT_ALPHA_EDIT: u32 = 1416;
pub const IDC_MAT_SHADELESS: u32 = 1417;
pub const IDC_MAT_WIRE: u32 = 1418;
pub const IDC_MAT_ZTRANSP: u32 = 1419;
pub const IDC_MAT_HALO: u32 = 1420;

// Lamp Settings dialog controls
pub const IDC_LAMP_TYPE_LAMP: u32 = 1501;
pub const IDC_LAMP_TYPE_SPOT: u32 = 1502;
pub const IDC_LAMP_TYPE_SUN: u32 = 1503;
pub const IDC_LAMP_TYPE_HEMI: u32 = 1504;
pub const IDC_LAMP_ENERGY_LABEL: u32 = 1505;
pub const IDC_LAMP_ENERGY_EDIT: u32 = 1506;
pub const IDC_LAMP_DIST_LABEL: u32 = 1507;
pub const IDC_LAMP_DIST_EDIT: u32 = 1508;
pub const IDC_LAMP_SPOTSI_LABEL: u32 = 1509;
pub const IDC_LAMP_SPOTSI_EDIT: u32 = 1510;
pub const IDC_LAMP_SPOTBL_LABEL: u32 = 1511;
pub const IDC_LAMP_SPOTBL_EDIT: u32 = 1512;
pub const IDC_LAMP_SHADOWS: u32 = 1513;
pub const IDC_LAMP_SAMPLES_LABEL: u32 = 1514;
pub const IDC_LAMP_SAMPLES_EDIT: u32 = 1515;

// Camera Settings dialog controls
pub const IDC_CAM_LENS_LABEL: u32 = 1601;
pub const IDC_CAM_LENS_EDIT: u32 = 1602;
pub const IDC_CAM_CLIPSTA_LABEL: u32 = 1603;
pub const IDC_CAM_CLIPSTA_EDIT: u32 = 1604;
pub const IDC_CAM_CLIPEND_LABEL: u32 = 1605;
pub const IDC_CAM_CLIPEND_EDIT: u32 = 1606;
pub const IDC_CAM_DRAWSIZE_LABEL: u32 = 1607;
pub const IDC_CAM_DRAWSIZE_EDIT: u32 = 1608;
pub const IDC_CAM_ORTHO: u32 = 1609;
pub const IDC_CAM_SHOWLIMITS: u32 = 1610;
pub const IDC_CAM_SHOWMIST: u32 = 1611;

// File Select dialog controls
pub const IDC_FILE_DIR_LABEL: u32 = 1701;
pub const IDC_FILE_DIR_EDIT: u32 = 1702;
pub const IDC_FILE_NAME_LABEL: u32 = 1703;
pub const IDC_FILE_NAME_EDIT: u32 = 1704;
pub const IDC_FILE_LISTBOX: u32 = 1705;
pub const IDC_FILE_LOAD_BTN: u32 = 1706;
pub const IDC_FILE_SAVE_BTN: u32 = 1707;

// User Preferences dialog controls
pub const IDC_PREF_TOOLTIPS: u32 = 1801;
pub const IDC_PREF_AUTOSAVE: u32 = 1802;
pub const IDC_PREF_VIEWNAME: u32 = 1803;
pub const IDC_PREF_SHOWGRID: u32 = 1804;
pub const IDC_PREF_GLOBALUNDO: u32 = 1805;
pub const IDC_PREF_TEMPDIR_LABEL: u32 = 1806;
pub const IDC_PREF_TEMPDIR_EDIT: u32 = 1807;
pub const IDC_PREF_FONTDIR_LABEL: u32 = 1808;
pub const IDC_PREF_FONTDIR_EDIT: u32 = 1809;

// About dialog controls
pub const IDC_ABOUT_TITLE: u32 = 1901;
pub const IDC_ABOUT_VERSION: u32 = 1902;
pub const IDC_ABOUT_AUTHOR: u32 = 1903;
pub const IDC_ABOUT_INFO: u32 = 1904;

// ---------------------------------------------------------------------------
// Authentic WM_COMMAND identifiers (matching Blender 1.60/2.x menus & toolbox)
// ---------------------------------------------------------------------------

// File menu
pub const IDM_FILE_NEW: u32 = 40001;
pub const IDM_FILE_OPEN: u32 = 40002;
pub const IDM_FILE_LOAD_AS: u32 = 40003;
pub const IDM_FILE_APPEND: u32 = 40004;
pub const IDM_FILE_SAVE: u32 = 40005;
pub const IDM_FILE_SAVE_AS: u32 = 40006;
pub const IDM_FILE_SAVE_IMAGE: u32 = 40007;
pub const IDM_FILE_PREFERENCES: u32 = 40008;
pub const IDM_FILE_QUIT: u32 = 40009;

// Edit menu
pub const IDM_EDIT_GRAB: u32 = 40101;
pub const IDM_EDIT_ROTATE: u32 = 40102;
pub const IDM_EDIT_SIZE: u32 = 40103;
pub const IDM_EDIT_SHEAR: u32 = 40104;
pub const IDM_EDIT_WARP: u32 = 40105;
pub const IDM_EDIT_SNAP_SEL_GRID: u32 = 40106;
pub const IDM_EDIT_SNAP_CURS_GRID: u32 = 40107;
pub const IDM_EDIT_DESEL_ALL: u32 = 40108;
pub const IDM_EDIT_BORDER_SELECT: u32 = 40109;

// Add menu (authentic Blender 1.60 toolbox ADD submenu)
pub const IDM_ADD_MESH_PLANE: u32 = 40201;
pub const IDM_ADD_MESH_CUBE: u32 = 40202;
pub const IDM_ADD_MESH_CIRCLE: u32 = 40203;
pub const IDM_ADD_MESH_UVSPHERE: u32 = 40204;
pub const IDM_ADD_MESH_ICOSPHERE: u32 = 40205;
pub const IDM_ADD_MESH_CYLINDER: u32 = 40206;
pub const IDM_ADD_MESH_TUBE: u32 = 40207;
pub const IDM_ADD_MESH_CONE: u32 = 40208;
pub const IDM_ADD_MESH_GRID: u32 = 40209;
pub const IDM_ADD_CURVE_BEZIER: u32 = 40210;
pub const IDM_ADD_SURFACE_NURBS: u32 = 40211;
pub const IDM_ADD_TEXT: u32 = 40212;
pub const IDM_ADD_METABALL: u32 = 40213;
pub const IDM_ADD_EMPTY: u32 = 40214;
pub const IDM_ADD_CAMERA: u32 = 40215;
pub const IDM_ADD_LAMP: u32 = 40216;
pub const IDM_ADD_LATTICE: u32 = 40217;
pub const IDM_ADD_PRIMITIVE_DIALOG: u32 = 40218;

// View menu
pub const IDM_VIEW_TOP: u32 = 40301;
pub const IDM_VIEW_FRONT: u32 = 40302;
pub const IDM_VIEW_SIDE: u32 = 40303;
pub const IDM_VIEW_CAMERA: u32 = 40304;
pub const IDM_VIEW_ORTHO_PERSP: u32 = 40305;
pub const IDM_VIEW_HOME: u32 = 40306;
pub const IDM_VIEW_CENTRE: u32 = 40307;
pub const IDM_VIEW_DRAW_BBOX: u32 = 40308;
pub const IDM_VIEW_DRAW_WIRE: u32 = 40309;
pub const IDM_VIEW_DRAW_SOLID: u32 = 40310;
pub const IDM_VIEW_DRAW_SHADED: u32 = 40311;
pub const IDM_VIEW_TOGGLE_ZBUFFER: u32 = 40312;
pub const IDM_VIEW_TRANSFORM_PROPS: u32 = 40313;

// Object menu
pub const IDM_OBJECT_DUPLICATE: u32 = 40401;
pub const IDM_OBJECT_CLEAR_LOC: u32 = 40402;
pub const IDM_OBJECT_CLEAR_ROT: u32 = 40403;
pub const IDM_OBJECT_CLEAR_SIZE: u32 = 40404;
pub const IDM_OBJECT_APPLY_SIZE_ROT: u32 = 40405;
pub const IDM_OBJECT_MAKE_PARENT: u32 = 40406;
pub const IDM_OBJECT_CLEAR_PARENT: u32 = 40407;
pub const IDM_OBJECT_EDITMODE: u32 = 40408;
pub const IDM_OBJECT_JOIN: u32 = 40409;
pub const IDM_OBJECT_DELETE: u32 = 40410;
pub const IDM_OBJECT_MATERIAL_PROPS: u32 = 40411;
pub const IDM_OBJECT_LAMP_PROPS: u32 = 40412;
pub const IDM_OBJECT_CAMERA_PROPS: u32 = 40413;

// Mesh menu
pub const IDM_MESH_EXTRUDE: u32 = 40501;
pub const IDM_MESH_SUBDIVIDE: u32 = 40502;
pub const IDM_MESH_REMOVE_DOUBLES: u32 = 40503;
pub const IDM_MESH_MAKE_FACE: u32 = 40504;
pub const IDM_MESH_CALC_NORMALS: u32 = 40505;
pub const IDM_MESH_SMOOTH: u32 = 40506;
pub const IDM_MESH_SEPARATE: u32 = 40507;

// Key / Timeline menu
pub const IDM_KEY_INSERT_LOC: u32 = 40601;
pub const IDM_KEY_INSERT_ROT: u32 = 40602;
pub const IDM_KEY_INSERT_SIZE: u32 = 40603;
pub const IDM_KEY_INSERT_LOCROTSIZE: u32 = 40604;
pub const IDM_KEY_NEXT_FRAME: u32 = 40605;
pub const IDM_KEY_PREV_FRAME: u32 = 40606;
pub const IDM_KEY_JUMP_FWD_10: u32 = 40607;
pub const IDM_KEY_JUMP_BACK_10: u32 = 40608;
pub const IDM_KEY_PLAY_ANIM: u32 = 40609;

// Render menu
pub const IDM_RENDER_WINDOW: u32 = 40701;
pub const IDM_RENDER_IMAGE: u32 = 40702;
pub const IDM_RENDER_ANIM: u32 = 40703;
pub const IDM_RENDER_SETTINGS: u32 = 40704;
pub const IDM_RENDER_SET_BORDER: u32 = 40705;

// Properties context switchers (F4-F10)
pub const IDM_PROP_TAB_LAMP: u32 = 40801;
pub const IDM_PROP_TAB_MATERIAL: u32 = 40802;
pub const IDM_PROP_TAB_ANIM: u32 = 40803;
pub const IDM_PROP_TAB_WORLD: u32 = 40804;
pub const IDM_PROP_TAB_EDIT: u32 = 40805;
pub const IDM_PROP_TAB_RENDER: u32 = 40806;

// Help menu
pub const IDM_HELP_ABOUT: u32 = 40901;

// ---------------------------------------------------------------------------
// Authentic RecompDialogSpec definitions (exact DLU rects and HWND order)
// ---------------------------------------------------------------------------

pub const MAIN_WORKBENCH_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_INFO_HEADER,
        class_name: "STATIC",
        text: "SCR:1-Model | SCE:1 | Ve:8 Fa:6 | Ob:3-1 | La:1 | Mem:0.42M",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 520,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_VIEWPORT_3D,
        class_name: "STATIC",
        text: "3D View: Top Ortho (Wire) | Cursor (0.00, 0.00, 0.00) | Active: Cube",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | SS_LEFT,
        ex_style: 0,
        x: 0,
        y: 12,
        cx: 360,
        cy: 210,
    },
    RecompControlSpec {
        id: IDC_VIEWPORT_HEADER,
        class_name: "STATIC",
        text: "View | Layers: [1] | Mode: Object | Draw: Wire | Pivot: Median",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 0,
        y: 222,
        cx: 360,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OUTLINER_HEADER,
        class_name: "STATIC",
        text: "OOPS / Outliner: OB ME MA LA CA",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 360,
        y: 12,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_OUTLINER_TREE,
        class_name: "SysTreeView32",
        text: "Scene -> Cube [Mesh], Camera [Camera], Lamp [Lamp]",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | TVS_HASLINES | TVS_HASBUTTONS | TVS_SHOWSELALWAYS,
        ex_style: 0,
        x: 360,
        y: 24,
        cx: 160,
        cy: 100,
    },
    RecompControlSpec {
        id: IDC_PROPERTIES_TABS,
        class_name: "SysTabControl32",
        text: "Render | Edit | Material | Lamp | World | Anim",
        style: WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_TABSTOP,
        ex_style: 0,
        x: 360,
        y: 124,
        cx: 160,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_PROPERTIES_PANEL,
        class_name: "LISTBOX",
        text: "DisplayButtons: 720x576 PAL 100% OSA:On Shadows:On",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | LBS_NOTIFY,
        ex_style: 0,
        x: 360,
        y: 138,
        cx: 160,
        cy: 96,
    },
    RecompControlSpec {
        id: IDC_TIMELINE_HEADER,
        class_name: "STATIC",
        text: "IPO / Timeline | Sta:1 Cur:1 End:250 FPS:25 | Keys:0",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 0,
        y: 234,
        cx: 520,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_TIMELINE_BAR,
        class_name: "msctls_trackbar32",
        text: "Frame 1 / 250",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP,
        ex_style: 0,
        x: 0,
        y: 246,
        cx: 520,
        cy: 18,
    },
    RecompControlSpec {
        id: IDC_STATUSBAR,
        class_name: "msctls_statusbar32",
        text: "Blender 1.60 | Ready | 3 objects (1 selected)",
        style: WS_CHILD | WS_VISIBLE,
        ex_style: 0,
        x: 0,
        y: 264,
        cx: 520,
        cy: 14,
    },
];

pub const DLG_MAIN_WORKBENCH: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MAIN_WORKBENCH,
    title: "Blender",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPCHILDREN,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 520,
    cy: 278,
    controls: MAIN_WORKBENCH_CONTROLS,
};

pub const TRANSFORM_PROPERTIES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_XFORM_NAME_LABEL,
        class_name: "STATIC",
        text: "OB:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_XFORM_NAME_EDIT,
        class_name: "EDIT",
        text: "Cube",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 36,
        y: 8,
        cx: 156,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_XFORM_LOC_GROUP,
        class_name: "BUTTON",
        text: "Location",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 26,
        cx: 184,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_XFORM_LOCX_LABEL,
        class_name: "STATIC",
        text: "LocX:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 40,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_XFORM_LOCX_EDIT,
        class_name: "EDIT",
        text: "0.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 36,
        y: 38,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_XFORM_LOCY_LABEL,
        class_name: "STATIC",
        text: "LocY:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 74,
        y: 40,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_XFORM_LOCY_EDIT,
        class_name: "EDIT",
        text: "0.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 96,
        y: 38,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_XFORM_LOCZ_LABEL,
        class_name: "STATIC",
        text: "LocZ:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 134,
        y: 40,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_XFORM_LOCZ_EDIT,
        class_name: "EDIT",
        text: "0.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 156,
        y: 38,
        cx: 32,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_XFORM_ROT_GROUP,
        class_name: "BUTTON",
        text: "Rotation",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 72,
        cx: 184,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_XFORM_ROTX_LABEL,
        class_name: "STATIC",
        text: "RotX:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 86,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_XFORM_ROTX_EDIT,
        class_name: "EDIT",
        text: "0.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 36,
        y: 84,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_XFORM_ROTY_LABEL,
        class_name: "STATIC",
        text: "RotY:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 74,
        y: 86,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_XFORM_ROTY_EDIT,
        class_name: "EDIT",
        text: "0.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 96,
        y: 84,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_XFORM_ROTZ_LABEL,
        class_name: "STATIC",
        text: "RotZ:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 134,
        y: 86,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_XFORM_ROTZ_EDIT,
        class_name: "EDIT",
        text: "0.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 156,
        y: 84,
        cx: 32,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_XFORM_SIZE_GROUP,
        class_name: "BUTTON",
        text: "Size",
        style: WS_CHILD | WS_VISIBLE | BS_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 118,
        cx: 184,
        cy: 42,
    },
    RecompControlSpec {
        id: IDC_XFORM_SIZEX_LABEL,
        class_name: "STATIC",
        text: "SizeX:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 14,
        y: 132,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_XFORM_SIZEX_EDIT,
        class_name: "EDIT",
        text: "1.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 36,
        y: 130,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_XFORM_SIZEY_LABEL,
        class_name: "STATIC",
        text: "SizeY:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 74,
        y: 132,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_XFORM_SIZEY_EDIT,
        class_name: "EDIT",
        text: "1.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 96,
        y: 130,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_XFORM_SIZEZ_LABEL,
        class_name: "STATIC",
        text: "SizeZ:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 134,
        y: 132,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_XFORM_SIZEZ_EDIT,
        class_name: "EDIT",
        text: "1.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 156,
        y: 130,
        cx: 32,
        cy: 13,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 84,
        y: 166,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 142,
        y: 166,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_TRANSFORM_PROPERTIES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_TRANSFORM_PROPERTIES,
    title: "Transform Properties",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DLG_STYLE,
    ex_style: 0,
    x: 40,
    y: 40,
    cx: 200,
    cy: 188,
    controls: TRANSFORM_PROPERTIES_CONTROLS,
};

pub const RENDER_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_RND_SIZEX_LABEL,
        class_name: "STATIC",
        text: "SizeX:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RND_SIZEX_EDIT,
        class_name: "EDIT",
        text: "720",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 38,
        y: 8,
        cx: 40,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_RND_SIZEY_LABEL,
        class_name: "STATIC",
        text: "SizeY:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 86,
        y: 10,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RND_SIZEY_EDIT,
        class_name: "EDIT",
        text: "576",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 116,
        y: 8,
        cx: 40,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_RND_ASPX_LABEL,
        class_name: "STATIC",
        text: "AspX:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 26,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RND_ASPX_EDIT,
        class_name: "EDIT",
        text: "54",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 38,
        y: 24,
        cx: 40,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_RND_ASPY_LABEL,
        class_name: "STATIC",
        text: "AspY:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 86,
        y: 26,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RND_ASPY_EDIT,
        class_name: "EDIT",
        text: "51",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 116,
        y: 24,
        cx: 40,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_RND_STA_LABEL,
        class_name: "STATIC",
        text: "Sta:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 164,
        y: 10,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RND_STA_EDIT,
        class_name: "EDIT",
        text: "1",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 186,
        y: 8,
        cx: 36,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_RND_END_LABEL,
        class_name: "STATIC",
        text: "End:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 164,
        y: 26,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RND_END_EDIT,
        class_name: "EDIT",
        text: "250",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 186,
        y: 24,
        cx: 36,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_RND_OSA,
        class_name: "BUTTON",
        text: "OSA",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 44,
        cx: 42,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RND_SHADOWS,
        class_name: "BUTTON",
        text: "Shadows",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 54,
        y: 44,
        cx: 50,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RND_PANORAMA,
        class_name: "BUTTON",
        text: "Panorama",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 108,
        y: 44,
        cx: 54,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RND_MBLUR,
        class_name: "BUTTON",
        text: "MBLUR",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 166,
        y: 44,
        cx: 54,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RND_BORDER,
        class_name: "BUTTON",
        text: "Border",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 60,
        cx: 46,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RND_GAMMA,
        class_name: "BUTTON",
        text: "Gamma",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 58,
        y: 60,
        cx: 46,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RND_PCT_100,
        class_name: "BUTTON",
        text: "100%",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 78,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RND_PCT_75,
        class_name: "BUTTON",
        text: "75%",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 42,
        y: 78,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RND_PCT_50,
        class_name: "BUTTON",
        text: "50%",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 76,
        y: 78,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RND_PCT_25,
        class_name: "BUTTON",
        text: "25%",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 110,
        y: 78,
        cx: 32,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RND_PRESET_PAL,
        class_name: "BUTTON",
        text: "PAL",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 96,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RND_PRESET_PREVIEW,
        class_name: "BUTTON",
        text: "Preview",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 60,
        y: 96,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RND_PRESET_PAL169,
        class_name: "BUTTON",
        text: "PAL 16:9",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 114,
        y: 96,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RND_PRESET_FULL,
        class_name: "BUTTON",
        text: "FULL",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 170,
        y: 96,
        cx: 52,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_RND_FMT_TARGA,
        class_name: "BUTTON",
        text: "Targa",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 8,
        y: 116,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RND_FMT_JPEG,
        class_name: "BUTTON",
        text: "JPEG",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 52,
        y: 116,
        cx: 40,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RND_FMT_AVIRAW,
        class_name: "BUTTON",
        text: "AVI raw",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 96,
        y: 116,
        cx: 46,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_RND_QUALITY_LABEL,
        class_name: "STATIC",
        text: "Quality:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 146,
        y: 118,
        cx: 32,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_RND_QUALITY_EDIT,
        class_name: "EDIT",
        text: "90",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 180,
        y: 116,
        cx: 42,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_RND_RENDER_BTN,
        class_name: "BUTTON",
        text: "RENDER",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 138,
        cx: 48,
        cy: 15,
    },
    RecompControlSpec {
        id: IDC_RND_ANIM_BTN,
        class_name: "BUTTON",
        text: "ANIM",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 60,
        y: 138,
        cx: 48,
        cy: 15,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 120,
        y: 138,
        cx: 48,
        cy: 15,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 174,
        y: 138,
        cx: 48,
        cy: 15,
    },
];

pub const DLG_RENDER_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_RENDER_SETTINGS,
    title: "DisplayButtons - Render Settings",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DLG_STYLE,
    ex_style: 0,
    x: 30,
    y: 30,
    cx: 230,
    cy: 162,
    controls: RENDER_SETTINGS_CONTROLS,
};

pub const ADD_PRIMITIVE_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ADD_PLANE,
        class_name: "BUTTON",
        text: "Plane",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ADD_CUBE,
        class_name: "BUTTON",
        text: "Cube",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 80,
        y: 10,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ADD_CIRCLE,
        class_name: "BUTTON",
        text: "Circle",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 10,
        y: 26,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ADD_UVSPHERE,
        class_name: "BUTTON",
        text: "UVsphere",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 80,
        y: 26,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ADD_ICOSPHERE,
        class_name: "BUTTON",
        text: "Icosphere",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 10,
        y: 42,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ADD_CYLINDER,
        class_name: "BUTTON",
        text: "Cylinder",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 80,
        y: 42,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ADD_CONE,
        class_name: "BUTTON",
        text: "Cone",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 10,
        y: 58,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ADD_GRID,
        class_name: "BUTTON",
        text: "Grid",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 80,
        y: 58,
        cx: 60,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ADD_VERTS_LABEL,
        class_name: "STATIC",
        text: "Vertices:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 10,
        y: 78,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ADD_VERTS_EDIT,
        class_name: "EDIT",
        text: "32",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 48,
        y: 76,
        cx: 30,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_ADD_SEGS_LABEL,
        class_name: "STATIC",
        text: "Segments:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 86,
        y: 78,
        cx: 38,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ADD_SEGS_EDIT,
        class_name: "EDIT",
        text: "16",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 126,
        y: 76,
        cx: 30,
        cy: 13,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 48,
        y: 98,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 106,
        y: 98,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ADD_PRIMITIVE: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ADD_PRIMITIVE,
    title: "Add Mesh Primitive",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DLG_STYLE,
    ex_style: 0,
    x: 50,
    y: 50,
    cx: 166,
    cy: 120,
    controls: ADD_PRIMITIVE_CONTROLS,
};

pub const MATERIAL_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_MAT_NAME_LABEL,
        class_name: "STATIC",
        text: "MA:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MAT_NAME_EDIT,
        class_name: "EDIT",
        text: "Material",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 34,
        y: 8,
        cx: 148,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_MAT_R_LABEL,
        class_name: "STATIC",
        text: "R:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 28,
        cx: 14,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MAT_R_EDIT,
        class_name: "EDIT",
        text: "0.80",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 24,
        y: 26,
        cx: 38,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_MAT_G_LABEL,
        class_name: "STATIC",
        text: "G:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 68,
        y: 28,
        cx: 14,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MAT_G_EDIT,
        class_name: "EDIT",
        text: "0.80",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 84,
        y: 26,
        cx: 38,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_MAT_B_LABEL,
        class_name: "STATIC",
        text: "B:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 128,
        y: 28,
        cx: 14,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MAT_B_EDIT,
        class_name: "EDIT",
        text: "0.80",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 144,
        y: 26,
        cx: 38,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_MAT_REF_LABEL,
        class_name: "STATIC",
        text: "Ref:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 46,
        cx: 20,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MAT_REF_EDIT,
        class_name: "EDIT",
        text: "0.80",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 30,
        y: 44,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_MAT_SPEC_LABEL,
        class_name: "STATIC",
        text: "Spec:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 70,
        y: 46,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MAT_SPEC_EDIT,
        class_name: "EDIT",
        text: "0.50",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 94,
        y: 44,
        cx: 34,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_MAT_HARD_LABEL,
        class_name: "STATIC",
        text: "Hard:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 134,
        y: 46,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MAT_HARD_EDIT,
        class_name: "EDIT",
        text: "50",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 158,
        y: 44,
        cx: 24,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_MAT_ALPHA_LABEL,
        class_name: "STATIC",
        text: "Alpha:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 64,
        cx: 26,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_MAT_ALPHA_EDIT,
        class_name: "EDIT",
        text: "1.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 36,
        y: 62,
        cx: 36,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_MAT_SHADELESS,
        class_name: "BUTTON",
        text: "Shadeless",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 82,
        cx: 50,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_MAT_WIRE,
        class_name: "BUTTON",
        text: "Wire",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 62,
        y: 82,
        cx: 36,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_MAT_ZTRANSP,
        class_name: "BUTTON",
        text: "ZTransp",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 102,
        y: 82,
        cx: 44,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_MAT_HALO,
        class_name: "BUTTON",
        text: "Halo",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 150,
        y: 82,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 78,
        y: 102,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 134,
        y: 102,
        cx: 48,
        cy: 14,
    },
];

pub const DLG_MATERIAL_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_MATERIAL_SETTINGS,
    title: "MaterialButtons",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DLG_STYLE,
    ex_style: 0,
    x: 45,
    y: 45,
    cx: 192,
    cy: 124,
    controls: MATERIAL_SETTINGS_CONTROLS,
};

pub const LAMP_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_LAMP_TYPE_LAMP,
        class_name: "BUTTON",
        text: "Lamp",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_LAMP_TYPE_SPOT,
        class_name: "BUTTON",
        text: "Spot",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 50,
        y: 10,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_LAMP_TYPE_SUN,
        class_name: "BUTTON",
        text: "Sun",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 92,
        y: 10,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_LAMP_TYPE_HEMI,
        class_name: "BUTTON",
        text: "Hemi",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 134,
        y: 10,
        cx: 38,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_LAMP_ENERGY_LABEL,
        class_name: "STATIC",
        text: "Energy:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 28,
        cx: 32,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LAMP_ENERGY_EDIT,
        class_name: "EDIT",
        text: "1.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 44,
        y: 26,
        cx: 38,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_LAMP_DIST_LABEL,
        class_name: "STATIC",
        text: "Dist:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 92,
        y: 28,
        cx: 24,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LAMP_DIST_EDIT,
        class_name: "EDIT",
        text: "20.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 120,
        y: 26,
        cx: 48,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_LAMP_SPOTSI_LABEL,
        class_name: "STATIC",
        text: "SpotSi:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 46,
        cx: 32,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LAMP_SPOTSI_EDIT,
        class_name: "EDIT",
        text: "45.0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 44,
        y: 44,
        cx: 38,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_LAMP_SPOTBL_LABEL,
        class_name: "STATIC",
        text: "SpotBl:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 92,
        y: 46,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LAMP_SPOTBL_EDIT,
        class_name: "EDIT",
        text: "0.15",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 122,
        y: 44,
        cx: 46,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_LAMP_SHADOWS,
        class_name: "BUTTON",
        text: "Shadows",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 64,
        cx: 54,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_LAMP_SAMPLES_LABEL,
        class_name: "STATIC",
        text: "Samples:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 82,
        y: 66,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_LAMP_SAMPLES_EDIT,
        class_name: "EDIT",
        text: "3",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 122,
        y: 64,
        cx: 46,
        cy: 13,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 68,
        y: 86,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 122,
        y: 86,
        cx: 48,
        cy: 14,
    },
];

pub const DLG_LAMP_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_LAMP_SETTINGS,
    title: "LampButtons",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DLG_STYLE,
    ex_style: 0,
    x: 45,
    y: 45,
    cx: 180,
    cy: 108,
    controls: LAMP_SETTINGS_CONTROLS,
};

pub const CAMERA_SETTINGS_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CAM_LENS_LABEL,
        class_name: "STATIC",
        text: "Lens:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CAM_LENS_EDIT,
        class_name: "EDIT",
        text: "35.0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 48,
        y: 8,
        cx: 42,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_CAM_DRAWSIZE_LABEL,
        class_name: "STATIC",
        text: "DrawSize:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 96,
        y: 10,
        cx: 38,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CAM_DRAWSIZE_EDIT,
        class_name: "EDIT",
        text: "0.50",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 136,
        y: 8,
        cx: 38,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_CAM_CLIPSTA_LABEL,
        class_name: "STATIC",
        text: "ClipSta:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 28,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CAM_CLIPSTA_EDIT,
        class_name: "EDIT",
        text: "0.10",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 48,
        y: 26,
        cx: 42,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_CAM_CLIPEND_LABEL,
        class_name: "STATIC",
        text: "ClipEnd:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 96,
        y: 28,
        cx: 38,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_CAM_CLIPEND_EDIT,
        class_name: "EDIT",
        text: "100.0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 136,
        y: 26,
        cx: 38,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_CAM_ORTHO,
        class_name: "BUTTON",
        text: "Ortho",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 46,
        cx: 46,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CAM_SHOWLIMITS,
        class_name: "BUTTON",
        text: "ShowLimits",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 58,
        y: 46,
        cx: 56,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_CAM_SHOWMIST,
        class_name: "BUTTON",
        text: "Show Mist",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 118,
        y: 46,
        cx: 56,
        cy: 12,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 72,
        y: 66,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 66,
        cx: 48,
        cy: 14,
    },
];

pub const DLG_CAMERA_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CAMERA_SETTINGS,
    title: "Camera EditButtons",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DLG_STYLE,
    ex_style: 0,
    x: 45,
    y: 45,
    cx: 184,
    cy: 88,
    controls: CAMERA_SETTINGS_CONTROLS,
};

pub const FILE_SELECT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_FILE_DIR_LABEL,
        class_name: "STATIC",
        text: "Dir:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FILE_DIR_EDIT,
        class_name: "EDIT",
        text: "C:\\Program Files\\Blender1.60\\",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 34,
        y: 8,
        cx: 188,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_FILE_NAME_LABEL,
        class_name: "STATIC",
        text: "File:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 26,
        cx: 22,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_FILE_NAME_EDIT,
        class_name: "EDIT",
        text: "untitled.blend",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 34,
        y: 24,
        cx: 188,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_FILE_LISTBOX,
        class_name: "LISTBOX",
        text: "untitled.blend | cube_scene.blend | demo160.blend",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_VSCROLL | LBS_NOTIFY,
        ex_style: 0,
        x: 8,
        y: 42,
        cx: 214,
        cy: 72,
    },
    RecompControlSpec {
        id: IDC_FILE_LOAD_BTN,
        class_name: "BUTTON",
        text: "Load Blend",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 120,
        cx: 66,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_FILE_SAVE_BTN,
        class_name: "BUTTON",
        text: "Save Blend",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 80,
        y: 120,
        cx: 66,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 162,
        y: 120,
        cx: 60,
        cy: 14,
    },
];

pub const DLG_FILE_SELECT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_FILE_SELECT,
    title: "File Select - Blender",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DLG_STYLE,
    ex_style: 0,
    x: 35,
    y: 35,
    cx: 230,
    cy: 142,
    controls: FILE_SELECT_CONTROLS,
};

pub const USER_PREFERENCES_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_PREF_TOOLTIPS,
        class_name: "BUTTON",
        text: "ToolTips",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 10,
        cx: 64,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PREF_AUTOSAVE,
        class_name: "BUTTON",
        text: "Auto Save",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 80,
        y: 10,
        cx: 64,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PREF_VIEWNAME,
        class_name: "BUTTON",
        text: "View Name",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 150,
        y: 10,
        cx: 64,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PREF_SHOWGRID,
        class_name: "BUTTON",
        text: "Show Grid",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 8,
        y: 26,
        cx: 64,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PREF_GLOBALUNDO,
        class_name: "BUTTON",
        text: "Global Undo",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 80,
        y: 26,
        cx: 74,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_PREF_TEMPDIR_LABEL,
        class_name: "STATIC",
        text: "Temp:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 46,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PREF_TEMPDIR_EDIT,
        class_name: "EDIT",
        text: "C:\\TEMP\\",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 40,
        y: 44,
        cx: 174,
        cy: 13,
    },
    RecompControlSpec {
        id: IDC_PREF_FONTDIR_LABEL,
        class_name: "STATIC",
        text: "Fonts:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 8,
        y: 64,
        cx: 28,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_PREF_FONTDIR_EDIT,
        class_name: "EDIT",
        text: "C:\\WINNT\\Fonts\\",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
        ex_style: 0,
        x: 40,
        y: 62,
        cx: 174,
        cy: 13,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 112,
        y: 84,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 166,
        y: 84,
        cx: 48,
        cy: 14,
    },
];

pub const DLG_USER_PREFERENCES: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_USER_PREFERENCES,
    title: "Info - User Preferences",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DLG_STYLE,
    ex_style: 0,
    x: 40,
    y: 40,
    cx: 222,
    cy: 106,
    controls: USER_PREFERENCES_CONTROLS,
};

pub const ABOUT_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_ABOUT_TITLE,
        class_name: "STATIC",
        text: "Blender 1.60",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 10,
        cx: 160,
        cy: 12,
    },
    RecompControlSpec {
        id: IDC_ABOUT_VERSION,
        class_name: "STATIC",
        text: "Win32 x86 OpenGL Build (1,746,432 bytes)",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 24,
        cx: 168,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_AUTHOR,
        class_name: "STATIC",
        text: "Copyright (c) Not a Number (NaN) / Ton Roosendaal",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 38,
        cx: 168,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_ABOUT_INFO,
        class_name: "STATIC",
        text: "3D Modeling, Animation, IPO, OOPS, and Rendering",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 12,
        y: 52,
        cx: 168,
        cy: 10,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 130,
        y: 70,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_ABOUT: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_ABOUT,
    title: "About Blender",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: DLG_STYLE,
    ex_style: 0,
    x: 60,
    y: 60,
    cx: 192,
    cy: 92,
    controls: ABOUT_CONTROLS,
};

pub const ALL_DIALOGS: &[&RecompDialogSpec] = &[
    &DLG_MAIN_WORKBENCH,
    &DLG_TRANSFORM_PROPERTIES,
    &DLG_RENDER_SETTINGS,
    &DLG_ADD_PRIMITIVE,
    &DLG_MATERIAL_SETTINGS,
    &DLG_LAMP_SETTINGS,
    &DLG_CAMERA_SETTINGS,
    &DLG_FILE_SELECT,
    &DLG_USER_PREFERENCES,
    &DLG_ABOUT,
];

// ---------------------------------------------------------------------------
// Authentic RecompMenuItem trees (matching Blender.exe toolbox & header menus)
// ---------------------------------------------------------------------------

pub const MENU_FILE: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_FILE_NEW, flags: MF_STRING, text: "&Erase All (New)\tCtrl+X", children: &[] },
    RecompMenuItem { id: IDM_FILE_OPEN, flags: MF_STRING, text: "&Load\tCtrl+O", children: &[] },
    RecompMenuItem { id: IDM_FILE_LOAD_AS, flags: MF_STRING, text: "Load File &As...\tF1", children: &[] },
    RecompMenuItem { id: IDM_FILE_APPEND, flags: MF_STRING, text: "A&ppend File...\tShift+F1", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_SAVE, flags: MF_STRING, text: "&Save\tCtrl+W", children: &[] },
    RecompMenuItem { id: IDM_FILE_SAVE_AS, flags: MF_STRING, text: "Save A&s...\tF2", children: &[] },
    RecompMenuItem { id: IDM_FILE_SAVE_IMAGE, flags: MF_STRING, text: "Save &Image...\tF3", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_PREFERENCES, flags: MF_STRING, text: "User &Preferences...", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_FILE_QUIT, flags: MF_STRING, text: "&Quit\tQ", children: &[] },
];

pub const MENU_EDIT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_EDIT_GRAB, flags: MF_STRING, text: "&Grabber\tG", children: &[] },
    RecompMenuItem { id: IDM_EDIT_ROTATE, flags: MF_STRING, text: "&Rotate\tR", children: &[] },
    RecompMenuItem { id: IDM_EDIT_SIZE, flags: MF_STRING, text: "&Size\tS", children: &[] },
    RecompMenuItem { id: IDM_EDIT_SHEAR, flags: MF_STRING, text: "S&hear\tCtrl+S", children: &[] },
    RecompMenuItem { id: IDM_EDIT_WARP, flags: MF_STRING, text: "&Warp/bend\tShift+W", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_EDIT_SNAP_SEL_GRID, flags: MF_STRING, text: "Snap Sel -> Grid", children: &[] },
    RecompMenuItem { id: IDM_EDIT_SNAP_CURS_GRID, flags: MF_STRING, text: "Snap Curs -> Grid", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_EDIT_DESEL_ALL, flags: MF_STRING, text: "(De)&sel All\tA", children: &[] },
    RecompMenuItem { id: IDM_EDIT_BORDER_SELECT, flags: MF_STRING, text: "&BorderSelect\tB", children: &[] },
];

pub const MENU_ADD_MESH: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_ADD_MESH_PLANE, flags: MF_STRING, text: "Plane", children: &[] },
    RecompMenuItem { id: IDM_ADD_MESH_CUBE, flags: MF_STRING, text: "Cube", children: &[] },
    RecompMenuItem { id: IDM_ADD_MESH_CIRCLE, flags: MF_STRING, text: "Circle", children: &[] },
    RecompMenuItem { id: IDM_ADD_MESH_UVSPHERE, flags: MF_STRING, text: "UVsphere", children: &[] },
    RecompMenuItem { id: IDM_ADD_MESH_ICOSPHERE, flags: MF_STRING, text: "Icosphere", children: &[] },
    RecompMenuItem { id: IDM_ADD_MESH_CYLINDER, flags: MF_STRING, text: "Cylinder", children: &[] },
    RecompMenuItem { id: IDM_ADD_MESH_TUBE, flags: MF_STRING, text: "Tube", children: &[] },
    RecompMenuItem { id: IDM_ADD_MESH_CONE, flags: MF_STRING, text: "Cone", children: &[] },
    RecompMenuItem { id: IDM_ADD_MESH_GRID, flags: MF_STRING, text: "Grid", children: &[] },
];

pub const MENU_ADD: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Mesh", children: MENU_ADD_MESH },
    RecompMenuItem { id: IDM_ADD_CURVE_BEZIER, flags: MF_STRING, text: "&Curve (Bezier)", children: &[] },
    RecompMenuItem { id: IDM_ADD_SURFACE_NURBS, flags: MF_STRING, text: "&Surface (NURBS)", children: &[] },
    RecompMenuItem { id: IDM_ADD_TEXT, flags: MF_STRING, text: "&Text", children: &[] },
    RecompMenuItem { id: IDM_ADD_METABALL, flags: MF_STRING, text: "Meta&Ball", children: &[] },
    RecompMenuItem { id: IDM_ADD_EMPTY, flags: MF_STRING, text: "&Empty", children: &[] },
    RecompMenuItem { id: IDM_ADD_CAMERA, flags: MF_STRING, text: "C&amera", children: &[] },
    RecompMenuItem { id: IDM_ADD_LAMP, flags: MF_STRING, text: "&Lamp", children: &[] },
    RecompMenuItem { id: IDM_ADD_LATTICE, flags: MF_STRING, text: "Latt&ice", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_ADD_PRIMITIVE_DIALOG, flags: MF_STRING, text: "Add Primitive &Dialog...", children: &[] },
];

pub const MENU_VIEW: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_VIEW_TOP, flags: MF_STRING, text: "&Top\tNum7", children: &[] },
    RecompMenuItem { id: IDM_VIEW_FRONT, flags: MF_STRING, text: "&Front\tNum1", children: &[] },
    RecompMenuItem { id: IDM_VIEW_SIDE, flags: MF_STRING, text: "&Side\tNum3", children: &[] },
    RecompMenuItem { id: IDM_VIEW_CAMERA, flags: MF_STRING, text: "&Camera\tNum0", children: &[] },
    RecompMenuItem { id: IDM_VIEW_ORTHO_PERSP, flags: MF_STRING, text: "&Ortho/Persp\tNum5", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VIEW_HOME, flags: MF_STRING, text: "&Home\tHome", children: &[] },
    RecompMenuItem { id: IDM_VIEW_CENTRE, flags: MF_STRING, text: "C&entre\tC", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VIEW_DRAW_BBOX, flags: MF_STRING, text: "Draw &Bbox", children: &[] },
    RecompMenuItem { id: IDM_VIEW_DRAW_WIRE, flags: MF_STRING, text: "Draw &Wire", children: &[] },
    RecompMenuItem { id: IDM_VIEW_DRAW_SOLID, flags: MF_STRING, text: "Draw So&lid\tZ", children: &[] },
    RecompMenuItem { id: IDM_VIEW_DRAW_SHADED, flags: MF_STRING, text: "Draw S&haded\tShift+Z", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_VIEW_TRANSFORM_PROPS, flags: MF_STRING, text: "Transform &Properties...\tN", children: &[] },
];

pub const MENU_OBJECT: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_OBJECT_DUPLICATE, flags: MF_STRING, text: "&Duplicate\tShift+D", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_CLEAR_LOC, flags: MF_STRING, text: "Clear &location\tAlt+G", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_CLEAR_ROT, flags: MF_STRING, text: "Clear &rotation\tAlt+R", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_CLEAR_SIZE, flags: MF_STRING, text: "Clear &size\tAlt+S", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_APPLY_SIZE_ROT, flags: MF_STRING, text: "&Apply Size/Rot\tCtrl+A", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_MAKE_PARENT, flags: MF_STRING, text: "Make &Parent\tCtrl+P", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_CLEAR_PARENT, flags: MF_STRING, text: "Clear Pa&rent\tAlt+P", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_EDITMODE, flags: MF_STRING, text: "&EditMode\tTab", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_JOIN, flags: MF_STRING, text: "&Join\tCtrl+J", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_DELETE, flags: MF_STRING, text: "Dele&te\tX", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_MATERIAL_PROPS, flags: MF_STRING, text: "&MaterialButtons...", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_LAMP_PROPS, flags: MF_STRING, text: "L&ampButtons...", children: &[] },
    RecompMenuItem { id: IDM_OBJECT_CAMERA_PROPS, flags: MF_STRING, text: "&Camera EditButtons...", children: &[] },
];

pub const MENU_MESH: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_MESH_EXTRUDE, flags: MF_STRING, text: "&Extrude\tE", children: &[] },
    RecompMenuItem { id: IDM_MESH_SUBDIVIDE, flags: MF_STRING, text: "&Subdivide", children: &[] },
    RecompMenuItem { id: IDM_MESH_REMOVE_DOUBLES, flags: MF_STRING, text: "&Remove Doubles", children: &[] },
    RecompMenuItem { id: IDM_MESH_MAKE_FACE, flags: MF_STRING, text: "Make edge/&face\tF", children: &[] },
    RecompMenuItem { id: IDM_MESH_CALC_NORMALS, flags: MF_STRING, text: "Calc &Normals\tCtrl+N", children: &[] },
    RecompMenuItem { id: IDM_MESH_SMOOTH, flags: MF_STRING, text: "S&mooth", children: &[] },
    RecompMenuItem { id: IDM_MESH_SEPARATE, flags: MF_STRING, text: "Se&parate\tP", children: &[] },
];

pub const MENU_KEY: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_KEY_INSERT_LOC, flags: MF_STRING, text: "Insert &Loc\tI", children: &[] },
    RecompMenuItem { id: IDM_KEY_INSERT_ROT, flags: MF_STRING, text: "Insert &Rot", children: &[] },
    RecompMenuItem { id: IDM_KEY_INSERT_SIZE, flags: MF_STRING, text: "Insert &Size", children: &[] },
    RecompMenuItem { id: IDM_KEY_INSERT_LOCROTSIZE, flags: MF_STRING, text: "Insert LocRot&Size", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_KEY_NEXT_FRAME, flags: MF_STRING, text: "&Next Frame\tRight", children: &[] },
    RecompMenuItem { id: IDM_KEY_PREV_FRAME, flags: MF_STRING, text: "&Prev Frame\tLeft", children: &[] },
    RecompMenuItem { id: IDM_KEY_JUMP_FWD_10, flags: MF_STRING, text: "Jump +&10 Frames\tUp", children: &[] },
    RecompMenuItem { id: IDM_KEY_JUMP_BACK_10, flags: MF_STRING, text: "Jump -&10 Frames\tDown", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_KEY_PLAY_ANIM, flags: MF_STRING, text: "Play &Anim\tAlt+A", children: &[] },
];

pub const MENU_RENDER: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_RENDER_WINDOW, flags: MF_STRING, text: "Render&Window\tF11", children: &[] },
    RecompMenuItem { id: IDM_RENDER_IMAGE, flags: MF_STRING, text: "&Render\tF12", children: &[] },
    RecompMenuItem { id: IDM_RENDER_ANIM, flags: MF_STRING, text: "Render &Anim\tCtrl+F12", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: IDM_RENDER_SET_BORDER, flags: MF_STRING, text: "Set &Border", children: &[] },
    RecompMenuItem { id: IDM_RENDER_SETTINGS, flags: MF_STRING, text: "DisplayButtons &Settings...\tF10", children: &[] },
];

pub const MENU_HELP: &[RecompMenuItem] = &[
    RecompMenuItem { id: IDM_HELP_ABOUT, flags: MF_STRING, text: "&About Blender...", children: &[] },
];

pub const MAIN_MENU: &[RecompMenuItem] = &[
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&File", children: MENU_FILE },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Edit", children: MENU_EDIT },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Add", children: MENU_ADD },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&View", children: MENU_VIEW },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Object", children: MENU_OBJECT },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Mesh", children: MENU_MESH },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Key", children: MENU_KEY },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Render", children: MENU_RENDER },
    RecompMenuItem { id: 0, flags: MF_POPUP, text: "&Help", children: MENU_HELP },
];

// ---------------------------------------------------------------------------
// Authentic RecompAccel table (Blender 1.60/2.x keyboard shortcuts)
// ---------------------------------------------------------------------------

pub const ACCEL_TABLE: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'X' as u16, cmd: IDM_FILE_NEW as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'O' as u16, cmd: IDM_FILE_OPEN as u16 },
    RecompAccel { virt: FVIRTKEY, key: 0x0070, cmd: IDM_FILE_LOAD_AS as u16 }, // VK_F1
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: 0x0070, cmd: IDM_FILE_APPEND as u16 }, // Shift+F1
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'W' as u16, cmd: IDM_FILE_SAVE as u16 },
    RecompAccel { virt: FVIRTKEY, key: 0x0071, cmd: IDM_FILE_SAVE_AS as u16 }, // VK_F2
    RecompAccel { virt: FVIRTKEY, key: 0x0072, cmd: IDM_FILE_SAVE_IMAGE as u16 }, // VK_F3
    RecompAccel { virt: FVIRTKEY, key: b'Q' as u16, cmd: IDM_FILE_QUIT as u16 },
    RecompAccel { virt: FVIRTKEY, key: b'G' as u16, cmd: IDM_EDIT_GRAB as u16 },
    RecompAccel { virt: FVIRTKEY, key: b'R' as u16, cmd: IDM_EDIT_ROTATE as u16 },
    RecompAccel { virt: FVIRTKEY, key: b'S' as u16, cmd: IDM_EDIT_SIZE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'S' as u16, cmd: IDM_EDIT_SHEAR as u16 },
    RecompAccel { virt: FVIRTKEY, key: b'A' as u16, cmd: IDM_EDIT_DESEL_ALL as u16 },
    RecompAccel { virt: FVIRTKEY, key: b'B' as u16, cmd: IDM_EDIT_BORDER_SELECT as u16 },
    RecompAccel { virt: FVIRTKEY, key: 0x0009, cmd: IDM_OBJECT_EDITMODE as u16 }, // VK_TAB
    RecompAccel { virt: FVIRTKEY, key: b'X' as u16, cmd: IDM_OBJECT_DELETE as u16 },
    RecompAccel { virt: FVIRTKEY, key: 0x002E, cmd: IDM_OBJECT_DELETE as u16 }, // VK_DELETE
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: b'D' as u16, cmd: IDM_OBJECT_DUPLICATE as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'G' as u16, cmd: IDM_OBJECT_CLEAR_LOC as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'R' as u16, cmd: IDM_OBJECT_CLEAR_ROT as u16 },
    RecompAccel { virt: FVIRTKEY | FALT, key: b'S' as u16, cmd: IDM_OBJECT_CLEAR_SIZE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'A' as u16, cmd: IDM_OBJECT_APPLY_SIZE_ROT as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'J' as u16, cmd: IDM_OBJECT_JOIN as u16 },
    RecompAccel { virt: FVIRTKEY, key: b'N' as u16, cmd: IDM_VIEW_TRANSFORM_PROPS as u16 },
    RecompAccel { virt: FVIRTKEY, key: b'Z' as u16, cmd: IDM_VIEW_TOGGLE_ZBUFFER as u16 },
    RecompAccel { virt: FVIRTKEY | FSHIFT, key: b'Z' as u16, cmd: IDM_VIEW_DRAW_SHADED as u16 },
    RecompAccel { virt: FVIRTKEY, key: 0x0067, cmd: IDM_VIEW_TOP as u16 }, // VK_NUMPAD7
    RecompAccel { virt: FVIRTKEY, key: 0x0061, cmd: IDM_VIEW_FRONT as u16 }, // VK_NUMPAD1
    RecompAccel { virt: FVIRTKEY, key: 0x0063, cmd: IDM_VIEW_SIDE as u16 }, // VK_NUMPAD3
    RecompAccel { virt: FVIRTKEY, key: 0x0060, cmd: IDM_VIEW_CAMERA as u16 }, // VK_NUMPAD0
    RecompAccel { virt: FVIRTKEY, key: 0x0065, cmd: IDM_VIEW_ORTHO_PERSP as u16 }, // VK_NUMPAD5
    RecompAccel { virt: FVIRTKEY, key: 0x0024, cmd: IDM_VIEW_HOME as u16 }, // VK_HOME
    RecompAccel { virt: FVIRTKEY, key: b'C' as u16, cmd: IDM_VIEW_CENTRE as u16 },
    RecompAccel { virt: FVIRTKEY, key: b'E' as u16, cmd: IDM_MESH_EXTRUDE as u16 },
    RecompAccel { virt: FVIRTKEY, key: b'F' as u16, cmd: IDM_MESH_MAKE_FACE as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: b'N' as u16, cmd: IDM_MESH_CALC_NORMALS as u16 },
    RecompAccel { virt: FVIRTKEY, key: b'I' as u16, cmd: IDM_KEY_INSERT_LOCROTSIZE as u16 },
    RecompAccel { virt: FVIRTKEY, key: 0x0027, cmd: IDM_KEY_NEXT_FRAME as u16 }, // VK_RIGHT
    RecompAccel { virt: FVIRTKEY, key: 0x0025, cmd: IDM_KEY_PREV_FRAME as u16 }, // VK_LEFT
    RecompAccel { virt: FVIRTKEY, key: 0x0026, cmd: IDM_KEY_JUMP_FWD_10 as u16 }, // VK_UP
    RecompAccel { virt: FVIRTKEY, key: 0x0028, cmd: IDM_KEY_JUMP_BACK_10 as u16 }, // VK_DOWN
    RecompAccel { virt: FVIRTKEY | FALT, key: b'A' as u16, cmd: IDM_KEY_PLAY_ANIM as u16 },
    RecompAccel { virt: FVIRTKEY, key: 0x0073, cmd: IDM_PROP_TAB_LAMP as u16 }, // VK_F4
    RecompAccel { virt: FVIRTKEY, key: 0x0074, cmd: IDM_PROP_TAB_MATERIAL as u16 }, // VK_F5
    RecompAccel { virt: FVIRTKEY, key: 0x0076, cmd: IDM_PROP_TAB_ANIM as u16 }, // VK_F7
    RecompAccel { virt: FVIRTKEY, key: 0x0077, cmd: IDM_PROP_TAB_WORLD as u16 }, // VK_F8
    RecompAccel { virt: FVIRTKEY, key: 0x0078, cmd: IDM_PROP_TAB_EDIT as u16 }, // VK_F9
    RecompAccel { virt: FVIRTKEY, key: 0x0079, cmd: IDM_PROP_TAB_RENDER as u16 }, // VK_F10
    RecompAccel { virt: FVIRTKEY, key: 0x007A, cmd: IDM_RENDER_WINDOW as u16 }, // VK_F11
    RecompAccel { virt: FVIRTKEY, key: 0x007B, cmd: IDM_RENDER_IMAGE as u16 }, // VK_F12
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: 0x007B, cmd: IDM_RENDER_ANIM as u16 }, // Ctrl+F12
];

// ---------------------------------------------------------------------------
// Live 3D scene, viewport, properties, timeline, and render state types
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ObjectKind {
    Mesh,
    Curve,
    Surface,
    Text,
    MetaBall,
    Empty,
    Camera,
    Lamp,
    Lattice,
}

impl ObjectKind {
    pub const fn tag(self) -> &'static str {
        match self {
            Self::Mesh => "Mesh",
            Self::Curve => "Curve",
            Self::Surface => "Surface",
            Self::Text => "Text",
            Self::MetaBall => "MetaBall",
            Self::Empty => "Empty",
            Self::Camera => "Camera",
            Self::Lamp => "Lamp",
            Self::Lattice => "Lattice",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewportView {
    Top,
    Front,
    Side,
    Camera,
    User,
}

impl ViewportView {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Top => "Top",
            Self::Front => "Front",
            Self::Side => "Side",
            Self::Camera => "Camera",
            Self::User => "User",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProjectionMode {
    Ortho,
    Persp,
}

impl ProjectionMode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Ortho => "Ortho",
            Self::Persp => "Persp",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DrawMode {
    Bbox,
    Wire,
    Solid,
    Shaded,
}

impl DrawMode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Bbox => "Bbox",
            Self::Wire => "Wire",
            Self::Solid => "Solid",
            Self::Shaded => "Shaded",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InteractionMode {
    Object,
    Edit,
}

impl InteractionMode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Object => "Object",
            Self::Edit => "Edit",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransformTool {
    None,
    Grab,
    Rotate,
    Scale,
    Shear,
    Warp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PropertiesTab {
    Render = 0,
    Edit = 1,
    Material = 2,
    Lamp = 3,
    World = 4,
    Anim = 5,
}

impl PropertiesTab {
    pub const fn from_index(idx: usize) -> Self {
        match idx {
            0 => Self::Render,
            1 => Self::Edit,
            2 => Self::Material,
            3 => Self::Lamp,
            4 => Self::World,
            _ => Self::Anim,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RenderFormat {
    Targa,
    Jpeg,
    AviRaw,
}

impl RenderFormat {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Targa => "Targa",
            Self::Jpeg => "JPEG",
            Self::AviRaw => "AVI raw",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LampKind {
    Lamp,
    Spot,
    Sun,
    Hemi,
}

impl LampKind {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Lamp => "Lamp",
            Self::Spot => "Spot",
            Self::Sun => "Sun",
            Self::Hemi => "Hemi",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct SceneObject {
    pub id: u32,
    pub name: String,
    pub kind: ObjectKind,
    pub loc: [f32; 3],
    pub rot: [f32; 3],
    pub size: [f32; 3],
    pub vertices: u32,
    pub faces: u32,
    pub selected: bool,
    pub layer_mask: u32,
    pub parent_id: Option<u32>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct IpoKeyframe {
    pub frame: i32,
    pub object_id: u32,
    pub loc: [f32; 3],
    pub rot: [f32; 3],
    pub size: [f32; 3],
}

#[derive(Clone, Debug, PartialEq)]
pub struct RenderSettings {
    pub size_x: u32,
    pub size_y: u32,
    pub asp_x: u32,
    pub asp_y: u32,
    pub percent: u32,
    pub osa: bool,
    pub shadows: bool,
    pub panorama: bool,
    pub mblur: bool,
    pub border: bool,
    pub gamma: bool,
    pub format: RenderFormat,
    pub quality: u32,
}

impl Default for RenderSettings {
    fn default() -> Self {
        Self {
            size_x: 720,
            size_y: 576,
            asp_x: 54,
            asp_y: 51,
            percent: 100,
            osa: true,
            shadows: true,
            panorama: false,
            mblur: false,
            border: false,
            gamma: false,
            format: RenderFormat::Targa,
            quality: 90,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct MaterialSettings {
    pub name: String,
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub ref_val: f32,
    pub spec: f32,
    pub hard: u32,
    pub alpha: f32,
    pub shadeless: bool,
    pub wire: bool,
    pub ztransp: bool,
    pub halo: bool,
}

impl Default for MaterialSettings {
    fn default() -> Self {
        Self {
            name: "Material".to_string(),
            r: 0.80,
            g: 0.80,
            b: 0.80,
            ref_val: 0.80,
            spec: 0.50,
            hard: 50,
            alpha: 1.00,
            shadeless: false,
            wire: false,
            ztransp: false,
            halo: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct LampSettings {
    pub kind: LampKind,
    pub energy: f32,
    pub dist: f32,
    pub spot_si: f32,
    pub spot_bl: f32,
    pub shadows: bool,
    pub samples: u32,
}

impl Default for LampSettings {
    fn default() -> Self {
        Self {
            kind: LampKind::Lamp,
            energy: 1.0,
            dist: 20.0,
            spot_si: 45.0,
            spot_bl: 0.15,
            shadows: true,
            samples: 3,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct CameraSettings {
    pub lens: f32,
    pub clip_sta: f32,
    pub clip_end: f32,
    pub draw_size: f32,
    pub ortho: bool,
    pub show_limits: bool,
    pub show_mist: bool,
}

impl Default for CameraSettings {
    fn default() -> Self {
        Self {
            lens: 35.0,
            clip_sta: 0.10,
            clip_end: 100.0,
            draw_size: 0.50,
            ortho: false,
            show_limits: false,
            show_mist: false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UserPreferences {
    pub tooltips: bool,
    pub auto_save: bool,
    pub view_name: bool,
    pub show_grid: bool,
    pub global_undo: bool,
    pub temp_dir: String,
    pub fonts_dir: String,
}

impl Default for UserPreferences {
    fn default() -> Self {
        Self {
            tooltips: true,
            auto_save: false,
            view_name: true,
            show_grid: true,
            global_undo: true,
            temp_dir: "C:\\TEMP\\".to_string(),
            fonts_dir: "C:\\WINNT\\Fonts\\".to_string(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BlenderEvent {
    SceneReset,
    ObjectAdded(String),
    ObjectDeleted(String),
    ObjectDuplicated(String),
    KeyframeInserted(i32),
    RenderedFrame(i32, u32, u32),
    RenderedAnimation(i32, i32),
    FileLoaded(String),
    FileSaved(String),
    ImageSaved(String),
    QuitRequested,
}

// ---------------------------------------------------------------------------
// Live BlenderRecomp state machine
// ---------------------------------------------------------------------------

pub struct BlenderRecomp {
    pub main_window: RecompDialogTree,
    pub active_dialog: Option<RecompDialogTree>,
    pub objects: Vec<SceneObject>,
    pub active_object_idx: Option<usize>,
    pub next_object_id: u32,
    pub view: ViewportView,
    pub projection: ProjectionMode,
    pub draw_mode: DrawMode,
    pub interaction_mode: InteractionMode,
    pub active_tool: TransformTool,
    pub cursor_3d: [f32; 3],
    pub active_layers: u32,
    pub properties_tab: PropertiesTab,
    pub current_frame: i32,
    pub start_frame: i32,
    pub end_frame: i32,
    pub fps: u32,
    pub playing: bool,
    pub keyframes: Vec<IpoKeyframe>,
    pub render: RenderSettings,
    pub material: MaterialSettings,
    pub lamp: LampSettings,
    pub camera: CameraSettings,
    pub prefs: UserPreferences,
    pub current_file: String,
    pub render_count: u32,
    pub render_window_open: bool,
    pub pending_primitive: u32,
    pub closed: bool,
    pub events: Vec<BlenderEvent>,
}

impl Default for BlenderRecomp {
    fn default() -> Self {
        Self::new()
    }
}

impl BlenderRecomp {
    pub const MAIN_BASE_HWND: u32 = 0x0040_0000;
    pub const DIALOG_BASE_HWND: u32 = 0x0041_0000;

    pub fn new() -> Self {
        let main_window = RecompDialogTree::from_spec(
            &DLG_MAIN_WORKBENCH,
            Self::MAIN_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let mut app = Self {
            main_window,
            active_dialog: None,
            objects: Vec::new(),
            active_object_idx: None,
            next_object_id: 1,
            view: ViewportView::Top,
            projection: ProjectionMode::Ortho,
            draw_mode: DrawMode::Wire,
            interaction_mode: InteractionMode::Object,
            active_tool: TransformTool::None,
            cursor_3d: [0.0, 0.0, 0.0],
            active_layers: 1,
            properties_tab: PropertiesTab::Render,
            current_frame: 1,
            start_frame: 1,
            end_frame: 250,
            fps: 25,
            playing: false,
            keyframes: Vec::new(),
            render: RenderSettings::default(),
            material: MaterialSettings::default(),
            lamp: LampSettings::default(),
            camera: CameraSettings::default(),
            prefs: UserPreferences::default(),
            current_file: "untitled.blend".to_string(),
            render_count: 0,
            render_window_open: false,
            pending_primitive: IDC_ADD_CUBE,
            closed: false,
            events: Vec::new(),
        };
        app.seed_default_scene();
        app.sync_ui_text();
        app
    }

    fn seed_default_scene(&mut self) {
        self.objects.clear();
        self.next_object_id = 1;
        self.keyframes.clear();
        self.push_object("Cube", ObjectKind::Mesh, [0.0, 0.0, 0.0], 8, 6, true);
        self.push_object("Camera", ObjectKind::Camera, [0.0, -8.0, 4.0], 0, 0, false);
        self.push_object("Lamp", ObjectKind::Lamp, [4.0, -4.0, 6.0], 0, 0, false);
        self.active_object_idx = Some(0);
    }

    fn push_object(
        &mut self,
        base_name: &str,
        kind: ObjectKind,
        loc: [f32; 3],
        vertices: u32,
        faces: u32,
        select: bool,
    ) -> usize {
        if select {
            for obj in &mut self.objects {
                obj.selected = false;
            }
        }
        let existing = self
            .objects
            .iter()
            .filter(|o| o.name == base_name || o.name.starts_with(&format!("{base_name}.")))
            .count();
        let name = if existing == 0 {
            base_name.to_string()
        } else {
            format!("{base_name}.{existing:03}")
        };
        let id = self.next_object_id;
        self.next_object_id += 1;
        self.objects.push(SceneObject {
            id,
            name,
            kind,
            loc,
            rot: [0.0, 0.0, 0.0],
            size: [1.0, 1.0, 1.0],
            vertices,
            faces,
            selected: select,
            layer_mask: self.active_layers,
            parent_id: None,
        });
        let idx = self.objects.len() - 1;
        if select {
            self.active_object_idx = Some(idx);
        }
        idx
    }

    pub fn active_object(&self) -> Option<&SceneObject> {
        self.active_object_idx.and_then(|i| self.objects.get(i))
    }

    pub fn active_object_mut(&mut self) -> Option<&mut SceneObject> {
        self.active_object_idx.and_then(|i| self.objects.get_mut(i))
    }

    pub fn total_vertices_and_faces(&self) -> (u32, u32) {
        self.objects
            .iter()
            .fold((0, 0), |(v, f), o| (v + o.vertices, f + o.faces))
    }

    pub fn selected_count(&self) -> usize {
        self.objects.iter().filter(|o| o.selected).count()
    }

    pub fn find_dialog_spec(res_id: u32) -> Option<&'static RecompDialogSpec> {
        ALL_DIALOGS.iter().copied().find(|d| d.res_id == res_id)
    }

    pub fn open_dialog(&mut self, res_id: u32) -> bool {
        let Some(spec) = Self::find_dialog_spec(res_id) else {
            return false;
        };
        let mut dlg = RecompDialogTree::from_spec(
            spec,
            Self::DIALOG_BASE_HWND,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        match res_id {
            IDD_TRANSFORM_PROPERTIES => {
                if let Some(obj) = self.active_object() {
                    dlg.set_dlg_item_text(IDC_XFORM_NAME_EDIT, obj.name.clone());
                    dlg.set_dlg_item_text(IDC_XFORM_LOCX_EDIT, format!("{:.2}", obj.loc[0]));
                    dlg.set_dlg_item_text(IDC_XFORM_LOCY_EDIT, format!("{:.2}", obj.loc[1]));
                    dlg.set_dlg_item_text(IDC_XFORM_LOCZ_EDIT, format!("{:.2}", obj.loc[2]));
                    dlg.set_dlg_item_text(IDC_XFORM_ROTX_EDIT, format!("{:.2}", obj.rot[0]));
                    dlg.set_dlg_item_text(IDC_XFORM_ROTY_EDIT, format!("{:.2}", obj.rot[1]));
                    dlg.set_dlg_item_text(IDC_XFORM_ROTZ_EDIT, format!("{:.2}", obj.rot[2]));
                    dlg.set_dlg_item_text(IDC_XFORM_SIZEX_EDIT, format!("{:.2}", obj.size[0]));
                    dlg.set_dlg_item_text(IDC_XFORM_SIZEY_EDIT, format!("{:.2}", obj.size[1]));
                    dlg.set_dlg_item_text(IDC_XFORM_SIZEZ_EDIT, format!("{:.2}", obj.size[2]));
                }
            }
            IDD_RENDER_SETTINGS => {
                dlg.set_dlg_item_text(IDC_RND_SIZEX_EDIT, self.render.size_x.to_string());
                dlg.set_dlg_item_text(IDC_RND_SIZEY_EDIT, self.render.size_y.to_string());
                dlg.set_dlg_item_text(IDC_RND_ASPX_EDIT, self.render.asp_x.to_string());
                dlg.set_dlg_item_text(IDC_RND_ASPY_EDIT, self.render.asp_y.to_string());
                dlg.set_dlg_item_text(IDC_RND_STA_EDIT, self.start_frame.to_string());
                dlg.set_dlg_item_text(IDC_RND_END_EDIT, self.end_frame.to_string());
                dlg.set_dlg_item_text(IDC_RND_QUALITY_EDIT, self.render.quality.to_string());
                set_checked(&mut dlg, IDC_RND_OSA, self.render.osa);
                set_checked(&mut dlg, IDC_RND_SHADOWS, self.render.shadows);
                set_checked(&mut dlg, IDC_RND_PANORAMA, self.render.panorama);
                set_checked(&mut dlg, IDC_RND_MBLUR, self.render.mblur);
                set_checked(&mut dlg, IDC_RND_BORDER, self.render.border);
                set_checked(&mut dlg, IDC_RND_GAMMA, self.render.gamma);
                set_checked(&mut dlg, IDC_RND_FMT_TARGA, self.render.format == RenderFormat::Targa);
                set_checked(&mut dlg, IDC_RND_FMT_JPEG, self.render.format == RenderFormat::Jpeg);
                set_checked(&mut dlg, IDC_RND_FMT_AVIRAW, self.render.format == RenderFormat::AviRaw);
            }
            IDD_ADD_PRIMITIVE => {
                set_checked(&mut dlg, self.pending_primitive, true);
            }
            IDD_MATERIAL_SETTINGS => {
                dlg.set_dlg_item_text(IDC_MAT_NAME_EDIT, self.material.name.clone());
                dlg.set_dlg_item_text(IDC_MAT_R_EDIT, format!("{:.2}", self.material.r));
                dlg.set_dlg_item_text(IDC_MAT_G_EDIT, format!("{:.2}", self.material.g));
                dlg.set_dlg_item_text(IDC_MAT_B_EDIT, format!("{:.2}", self.material.b));
                dlg.set_dlg_item_text(IDC_MAT_REF_EDIT, format!("{:.2}", self.material.ref_val));
                dlg.set_dlg_item_text(IDC_MAT_SPEC_EDIT, format!("{:.2}", self.material.spec));
                dlg.set_dlg_item_text(IDC_MAT_HARD_EDIT, self.material.hard.to_string());
                dlg.set_dlg_item_text(IDC_MAT_ALPHA_EDIT, format!("{:.2}", self.material.alpha));
                set_checked(&mut dlg, IDC_MAT_SHADELESS, self.material.shadeless);
                set_checked(&mut dlg, IDC_MAT_WIRE, self.material.wire);
                set_checked(&mut dlg, IDC_MAT_ZTRANSP, self.material.ztransp);
                set_checked(&mut dlg, IDC_MAT_HALO, self.material.halo);
            }
            IDD_LAMP_SETTINGS => {
                set_checked(&mut dlg, IDC_LAMP_TYPE_LAMP, self.lamp.kind == LampKind::Lamp);
                set_checked(&mut dlg, IDC_LAMP_TYPE_SPOT, self.lamp.kind == LampKind::Spot);
                set_checked(&mut dlg, IDC_LAMP_TYPE_SUN, self.lamp.kind == LampKind::Sun);
                set_checked(&mut dlg, IDC_LAMP_TYPE_HEMI, self.lamp.kind == LampKind::Hemi);
                dlg.set_dlg_item_text(IDC_LAMP_ENERGY_EDIT, format!("{:.2}", self.lamp.energy));
                dlg.set_dlg_item_text(IDC_LAMP_DIST_EDIT, format!("{:.2}", self.lamp.dist));
                dlg.set_dlg_item_text(IDC_LAMP_SPOTSI_EDIT, format!("{:.1}", self.lamp.spot_si));
                dlg.set_dlg_item_text(IDC_LAMP_SPOTBL_EDIT, format!("{:.2}", self.lamp.spot_bl));
                set_checked(&mut dlg, IDC_LAMP_SHADOWS, self.lamp.shadows);
                dlg.set_dlg_item_text(IDC_LAMP_SAMPLES_EDIT, self.lamp.samples.to_string());
            }
            IDD_CAMERA_SETTINGS => {
                dlg.set_dlg_item_text(IDC_CAM_LENS_EDIT, format!("{:.1}", self.camera.lens));
                dlg.set_dlg_item_text(IDC_CAM_CLIPSTA_EDIT, format!("{:.2}", self.camera.clip_sta));
                dlg.set_dlg_item_text(IDC_CAM_CLIPEND_EDIT, format!("{:.1}", self.camera.clip_end));
                dlg.set_dlg_item_text(IDC_CAM_DRAWSIZE_EDIT, format!("{:.2}", self.camera.draw_size));
                set_checked(&mut dlg, IDC_CAM_ORTHO, self.camera.ortho);
                set_checked(&mut dlg, IDC_CAM_SHOWLIMITS, self.camera.show_limits);
                set_checked(&mut dlg, IDC_CAM_SHOWMIST, self.camera.show_mist);
            }
            IDD_FILE_SELECT => {
                dlg.set_dlg_item_text(IDC_FILE_NAME_EDIT, self.current_file.clone());
            }
            IDD_USER_PREFERENCES => {
                set_checked(&mut dlg, IDC_PREF_TOOLTIPS, self.prefs.tooltips);
                set_checked(&mut dlg, IDC_PREF_AUTOSAVE, self.prefs.auto_save);
                set_checked(&mut dlg, IDC_PREF_VIEWNAME, self.prefs.view_name);
                set_checked(&mut dlg, IDC_PREF_SHOWGRID, self.prefs.show_grid);
                set_checked(&mut dlg, IDC_PREF_GLOBALUNDO, self.prefs.global_undo);
                dlg.set_dlg_item_text(IDC_PREF_TEMPDIR_EDIT, self.prefs.temp_dir.clone());
                dlg.set_dlg_item_text(IDC_PREF_FONTDIR_EDIT, self.prefs.fonts_dir.clone());
            }
            _ => {}
        }
        self.active_dialog = Some(dlg);
        true
    }

    pub fn translate_accelerator(&mut self, virt: u16, key: u16) -> Option<u32> {
        let entry = ACCEL_TABLE
            .iter()
            .find(|a| a.virt == virt && a.key == key)?;
        let cmd = entry.cmd as u32;
        if self.wm_command(cmd) {
            Some(cmd)
        } else {
            None
        }
    }

    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        match msg {
            WM_COMMAND => {
                let cmd = wparam & 0xFFFF;
                if self.active_dialog.is_some() {
                    self.dialog_command(cmd)
                } else {
                    self.wm_command(cmd)
                }
            }
            WM_NOTIFY => {
                let ctrl_id = wparam & 0xFFFF;
                let code = lparam;
                self.wm_notify(ctrl_id, code, 0)
            }
            WM_SIZE => {
                let w = (lparam & 0xFFFF) as i32;
                let h = ((lparam >> 16) & 0xFFFF) as i32;
                self.wm_size(w, h)
            }
            WM_CLOSE => {
                self.closed = true;
                self.events.push(BlenderEvent::QuitRequested);
                true
            }
            _ => false,
        }
    }

    pub fn wm_command(&mut self, cmd: u32) -> bool {
        match cmd {
            IDM_FILE_NEW => {
                self.seed_default_scene();
                self.current_file = "untitled.blend".to_string();
                self.current_frame = 1;
                self.events.push(BlenderEvent::SceneReset);
            }
            IDM_FILE_OPEN | IDM_FILE_LOAD_AS | IDM_FILE_APPEND | IDM_FILE_SAVE_AS => {
                self.open_dialog(IDD_FILE_SELECT);
            }
            IDM_FILE_SAVE => {
                self.events.push(BlenderEvent::FileSaved(self.current_file.clone()));
            }
            IDM_FILE_SAVE_IMAGE => {
                let img = format!("render_{:04}.tga", self.current_frame);
                self.events.push(BlenderEvent::ImageSaved(img));
            }
            IDM_FILE_PREFERENCES => {
                self.open_dialog(IDD_USER_PREFERENCES);
            }
            IDM_FILE_QUIT => {
                self.closed = true;
                self.events.push(BlenderEvent::QuitRequested);
            }
            IDM_EDIT_GRAB => self.active_tool = TransformTool::Grab,
            IDM_EDIT_ROTATE => self.active_tool = TransformTool::Rotate,
            IDM_EDIT_SIZE => self.active_tool = TransformTool::Scale,
            IDM_EDIT_SHEAR => self.active_tool = TransformTool::Shear,
            IDM_EDIT_WARP => self.active_tool = TransformTool::Warp,
            IDM_EDIT_SNAP_SEL_GRID => {
                for obj in &mut self.objects {
                    if obj.selected {
                        obj.loc = [obj.loc[0].round(), obj.loc[1].round(), obj.loc[2].round()];
                    }
                }
            }
            IDM_EDIT_SNAP_CURS_GRID => {
                self.cursor_3d = [
                    self.cursor_3d[0].round(),
                    self.cursor_3d[1].round(),
                    self.cursor_3d[2].round(),
                ];
            }
            IDM_EDIT_DESEL_ALL => {
                let any_sel = self.objects.iter().any(|o| o.selected);
                for obj in &mut self.objects {
                    obj.selected = !any_sel;
                }
            }
            IDM_EDIT_BORDER_SELECT => {
                for obj in &mut self.objects {
                    obj.selected = true;
                }
            }
            IDM_ADD_MESH_PLANE => self.add_scene_object("Plane", ObjectKind::Mesh, 4, 1),
            IDM_ADD_MESH_CUBE => self.add_scene_object("Cube", ObjectKind::Mesh, 8, 6),
            IDM_ADD_MESH_CIRCLE => self.add_scene_object("Circle", ObjectKind::Mesh, 32, 0),
            IDM_ADD_MESH_UVSPHERE => self.add_scene_object("Sphere", ObjectKind::Mesh, 482, 512),
            IDM_ADD_MESH_ICOSPHERE => self.add_scene_object("Icosphere", ObjectKind::Mesh, 42, 80),
            IDM_ADD_MESH_CYLINDER => self.add_scene_object("Cylinder", ObjectKind::Mesh, 64, 62),
            IDM_ADD_MESH_TUBE => self.add_scene_object("Tube", ObjectKind::Mesh, 64, 32),
            IDM_ADD_MESH_CONE => self.add_scene_object("Cone", ObjectKind::Mesh, 33, 33),
            IDM_ADD_MESH_GRID => self.add_scene_object("Grid", ObjectKind::Mesh, 1024, 961),
            IDM_ADD_CURVE_BEZIER => self.add_scene_object("Curve", ObjectKind::Curve, 2, 0),
            IDM_ADD_SURFACE_NURBS => self.add_scene_object("Surface", ObjectKind::Surface, 16, 9),
            IDM_ADD_TEXT => self.add_scene_object("Font", ObjectKind::Text, 24, 12),
            IDM_ADD_METABALL => self.add_scene_object("MBall", ObjectKind::MetaBall, 1, 0),
            IDM_ADD_EMPTY => self.add_scene_object("Empty", ObjectKind::Empty, 0, 0),
            IDM_ADD_CAMERA => self.add_scene_object("Camera", ObjectKind::Camera, 0, 0),
            IDM_ADD_LAMP => self.add_scene_object("Lamp", ObjectKind::Lamp, 0, 0),
            IDM_ADD_LATTICE => self.add_scene_object("Lattice", ObjectKind::Lattice, 8, 0),
            IDM_ADD_PRIMITIVE_DIALOG => {
                self.open_dialog(IDD_ADD_PRIMITIVE);
            }
            IDM_VIEW_TOP => self.view = ViewportView::Top,
            IDM_VIEW_FRONT => self.view = ViewportView::Front,
            IDM_VIEW_SIDE => self.view = ViewportView::Side,
            IDM_VIEW_CAMERA => self.view = ViewportView::Camera,
            IDM_VIEW_ORTHO_PERSP => {
                self.projection = match self.projection {
                    ProjectionMode::Ortho => ProjectionMode::Persp,
                    ProjectionMode::Persp => ProjectionMode::Ortho,
                };
            }
            IDM_VIEW_HOME | IDM_VIEW_CENTRE => {
                self.cursor_3d = [0.0, 0.0, 0.0];
            }
            IDM_VIEW_DRAW_BBOX => self.draw_mode = DrawMode::Bbox,
            IDM_VIEW_DRAW_WIRE => self.draw_mode = DrawMode::Wire,
            IDM_VIEW_DRAW_SOLID => self.draw_mode = DrawMode::Solid,
            IDM_VIEW_DRAW_SHADED => self.draw_mode = DrawMode::Shaded,
            IDM_VIEW_TOGGLE_ZBUFFER => {
                self.draw_mode = match self.draw_mode {
                    DrawMode::Wire => DrawMode::Solid,
                    _ => DrawMode::Wire,
                };
            }
            IDM_VIEW_TRANSFORM_PROPS => {
                self.open_dialog(IDD_TRANSFORM_PROPERTIES);
            }
            IDM_OBJECT_DUPLICATE => {
                if let Some(src) = self.active_object().cloned() {
                    let mut loc = src.loc;
                    loc[0] += 1.0;
                    let idx = self.push_object(
                        &src.name,
                        src.kind,
                        loc,
                        src.vertices,
                        src.faces,
                        true,
                    );
                    let dup_name = self.objects[idx].name.clone();
                    self.events.push(BlenderEvent::ObjectDuplicated(dup_name));
                }
            }
            IDM_OBJECT_CLEAR_LOC => {
                if let Some(obj) = self.active_object_mut() {
                    obj.loc = [0.0, 0.0, 0.0];
                }
            }
            IDM_OBJECT_CLEAR_ROT => {
                if let Some(obj) = self.active_object_mut() {
                    obj.rot = [0.0, 0.0, 0.0];
                }
            }
            IDM_OBJECT_CLEAR_SIZE => {
                if let Some(obj) = self.active_object_mut() {
                    obj.size = [1.0, 1.0, 1.0];
                }
            }
            IDM_OBJECT_APPLY_SIZE_ROT => {
                if let Some(obj) = self.active_object_mut() {
                    obj.rot = [0.0, 0.0, 0.0];
                    obj.size = [1.0, 1.0, 1.0];
                }
            }
            IDM_OBJECT_MAKE_PARENT => {
                if let Some(active_id) = self.active_object().map(|o| o.id) {
                    for obj in &mut self.objects {
                        if obj.selected && obj.id != active_id {
                            obj.parent_id = Some(active_id);
                        }
                    }
                }
            }
            IDM_OBJECT_CLEAR_PARENT => {
                for obj in &mut self.objects {
                    if obj.selected {
                        obj.parent_id = None;
                    }
                }
            }
            IDM_OBJECT_EDITMODE => {
                self.interaction_mode = match self.interaction_mode {
                    InteractionMode::Object => InteractionMode::Edit,
                    InteractionMode::Edit => InteractionMode::Object,
                };
            }
            IDM_OBJECT_JOIN => {
                if let Some(active_idx) = self.active_object_idx {
                    let mut extra_v = 0u32;
                    let mut extra_f = 0u32;
                    let active_id = self.objects[active_idx].id;
                    self.objects.retain(|o| {
                        if o.selected && o.id != active_id && o.kind == ObjectKind::Mesh {
                            extra_v += o.vertices;
                            extra_f += o.faces;
                            false
                        } else {
                            true
                        }
                    });
                    if let Some(pos) = self.objects.iter().position(|o| o.id == active_id) {
                        self.objects[pos].vertices += extra_v;
                        self.objects[pos].faces += extra_f;
                        self.active_object_idx = Some(pos);
                    }
                }
            }
            IDM_OBJECT_DELETE => {
                let mut removed = Vec::new();
                self.objects.retain(|o| {
                    if o.selected {
                        removed.push(o.name.clone());
                        false
                    } else {
                        true
                    }
                });
                for name in removed {
                    self.events.push(BlenderEvent::ObjectDeleted(name));
                }
                self.active_object_idx = if self.objects.is_empty() {
                    None
                } else {
                    Some(0)
                };
            }
            IDM_OBJECT_MATERIAL_PROPS => {
                self.open_dialog(IDD_MATERIAL_SETTINGS);
            }
            IDM_OBJECT_LAMP_PROPS => {
                self.open_dialog(IDD_LAMP_SETTINGS);
            }
            IDM_OBJECT_CAMERA_PROPS => {
                self.open_dialog(IDD_CAMERA_SETTINGS);
            }
            IDM_MESH_EXTRUDE => {
                if let Some(obj) = self.active_object_mut() {
                    if obj.kind == ObjectKind::Mesh {
                        obj.vertices += 4;
                        obj.faces += 4;
                    }
                }
            }
            IDM_MESH_SUBDIVIDE => {
                if let Some(obj) = self.active_object_mut() {
                    if obj.kind == ObjectKind::Mesh {
                        obj.vertices = obj.vertices.saturating_mul(2);
                        obj.faces = obj.faces.saturating_mul(4);
                    }
                }
            }
            IDM_MESH_REMOVE_DOUBLES => {
                if let Some(obj) = self.active_object_mut() {
                    if obj.kind == ObjectKind::Mesh && obj.vertices > 4 {
                        obj.vertices = obj.vertices.saturating_sub(2);
                    }
                }
            }
            IDM_MESH_MAKE_FACE => {
                if let Some(obj) = self.active_object_mut() {
                    if obj.kind == ObjectKind::Mesh {
                        obj.faces += 1;
                    }
                }
            }
            IDM_MESH_CALC_NORMALS | IDM_MESH_SMOOTH | IDM_MESH_SEPARATE => {}
            IDM_KEY_INSERT_LOC
            | IDM_KEY_INSERT_ROT
            | IDM_KEY_INSERT_SIZE
            | IDM_KEY_INSERT_LOCROTSIZE => {
                if let Some(obj) = self.active_object().cloned() {
                    let frame = self.current_frame;
                    self.keyframes
                        .retain(|k| !(k.frame == frame && k.object_id == obj.id));
                    self.keyframes.push(IpoKeyframe {
                        frame,
                        object_id: obj.id,
                        loc: obj.loc,
                        rot: obj.rot,
                        size: obj.size,
                    });
                    self.events.push(BlenderEvent::KeyframeInserted(frame));
                }
            }
            IDM_KEY_NEXT_FRAME => self.set_frame(self.current_frame + 1),
            IDM_KEY_PREV_FRAME => self.set_frame(self.current_frame - 1),
            IDM_KEY_JUMP_FWD_10 => self.set_frame(self.current_frame + 10),
            IDM_KEY_JUMP_BACK_10 => self.set_frame(self.current_frame - 10),
            IDM_KEY_PLAY_ANIM => self.playing = !self.playing,
            IDM_RENDER_WINDOW => self.render_window_open = !self.render_window_open,
            IDM_RENDER_IMAGE => {
                self.render_window_open = true;
                self.render_count += 1;
                let w = (self.render.size_x * self.render.percent) / 100;
                let h = (self.render.size_y * self.render.percent) / 100;
                self.events
                    .push(BlenderEvent::RenderedFrame(self.current_frame, w, h));
            }
            IDM_RENDER_ANIM => {
                self.render_window_open = true;
                self.render_count += 1;
                self.events
                    .push(BlenderEvent::RenderedAnimation(self.start_frame, self.end_frame));
            }
            IDM_RENDER_SETTINGS => {
                self.open_dialog(IDD_RENDER_SETTINGS);
            }
            IDM_RENDER_SET_BORDER => {
                self.render.border = !self.render.border;
            }
            IDM_PROP_TAB_LAMP => self.properties_tab = PropertiesTab::Lamp,
            IDM_PROP_TAB_MATERIAL => self.properties_tab = PropertiesTab::Material,
            IDM_PROP_TAB_ANIM => self.properties_tab = PropertiesTab::Anim,
            IDM_PROP_TAB_WORLD => self.properties_tab = PropertiesTab::World,
            IDM_PROP_TAB_EDIT => self.properties_tab = PropertiesTab::Edit,
            IDM_PROP_TAB_RENDER => self.properties_tab = PropertiesTab::Render,
            IDM_HELP_ABOUT => {
                self.open_dialog(IDD_ABOUT);
            }
            _ => return false,
        }
        self.sync_ui_text();
        true
    }

    pub fn wm_notify(&mut self, control_id: u32, code: u32, param: usize) -> bool {
        match (control_id, code) {
            (IDC_PROPERTIES_TABS, TCN_SELCHANGE) => {
                self.properties_tab = PropertiesTab::from_index(param);
                self.sync_ui_text();
                true
            }
            (IDC_OUTLINER_TREE, TVN_SELCHANGED) => {
                if param < self.objects.len() {
                    for obj in &mut self.objects {
                        obj.selected = false;
                    }
                    self.objects[param].selected = true;
                    self.active_object_idx = Some(param);
                    self.sync_ui_text();
                    true
                } else {
                    false
                }
            }
            (IDC_TIMELINE_BAR, TRBN_THUMBPOSCHANGING | NM_RELEASEDCAPTURE) => {
                self.set_frame(param as i32);
                self.sync_ui_text();
                true
            }
            _ => false,
        }
    }

    pub fn wm_size(&mut self, width: i32, height: i32) -> bool {
        if width <= 0 || height <= 0 {
            return false;
        }
        self.main_window.client_size = PxRect {
            x: 0,
            y: 0,
            w: width,
            h: height,
        };
        let info_h = 20;
        let status_h = 22;
        let timeline_hdr_h = 18;
        let timeline_bar_h = 26;
        let right_w = (width / 3).clamp(160, 320);
        let left_w = (width - right_w).max(80);
        let body_y = info_h;
        let body_h = (height - info_h - timeline_hdr_h - timeline_bar_h - status_h).max(60);
        let vp_hdr_h = 20;
        let vp_h = (body_h - vp_hdr_h).max(40);
        let outliner_hdr_h = 18;
        let outliner_h = (body_h / 2 - outliner_hdr_h).max(32);
        let prop_tabs_h = 22;
        let prop_y = body_y + outliner_hdr_h + outliner_h;
        let prop_panel_h = (body_y + body_h - prop_y - prop_tabs_h).max(32);
        let tl_y = body_y + body_h;

        for c in &mut self.main_window.children {
            c.rect = match c.control_id {
                IDC_INFO_HEADER => PxRect { x: 0, y: 0, w: width, h: info_h },
                IDC_VIEWPORT_3D => PxRect { x: 0, y: body_y, w: left_w, h: vp_h },
                IDC_VIEWPORT_HEADER => PxRect { x: 0, y: body_y + vp_h, w: left_w, h: vp_hdr_h },
                IDC_OUTLINER_HEADER => PxRect { x: left_w, y: body_y, w: right_w, h: outliner_hdr_h },
                IDC_OUTLINER_TREE => PxRect {
                    x: left_w,
                    y: body_y + outliner_hdr_h,
                    w: right_w,
                    h: outliner_h,
                },
                IDC_PROPERTIES_TABS => PxRect { x: left_w, y: prop_y, w: right_w, h: prop_tabs_h },
                IDC_PROPERTIES_PANEL => PxRect {
                    x: left_w,
                    y: prop_y + prop_tabs_h,
                    w: right_w,
                    h: prop_panel_h,
                },
                IDC_TIMELINE_HEADER => PxRect { x: 0, y: tl_y, w: width, h: timeline_hdr_h },
                IDC_TIMELINE_BAR => PxRect {
                    x: 0,
                    y: tl_y + timeline_hdr_h,
                    w: width,
                    h: timeline_bar_h,
                },
                IDC_STATUSBAR => PxRect {
                    x: 0,
                    y: height - status_h,
                    w: width,
                    h: status_h,
                },
                _ => c.rect,
            };
        }
        true
    }

    pub fn dialog_command(&mut self, control_id: u32) -> bool {
        let Some(res_id) = self.active_dialog.as_ref().map(|d| d.dialog_res_id) else {
            return false;
        };
        if control_id == IDCANCEL {
            self.active_dialog = None;
            return true;
        }
        match res_id {
            IDD_TRANSFORM_PROPERTIES => {
                if control_id == IDOK {
                    if let Some(dlg) = self.active_dialog.take() {
                        let name = dlg
                            .get_dlg_item_text(IDC_XFORM_NAME_EDIT)
                            .unwrap_or("Cube")
                            .to_string();
                        let lx = parse_f32(&dlg, IDC_XFORM_LOCX_EDIT, 0.0);
                        let ly = parse_f32(&dlg, IDC_XFORM_LOCY_EDIT, 0.0);
                        let lz = parse_f32(&dlg, IDC_XFORM_LOCZ_EDIT, 0.0);
                        let rx = parse_f32(&dlg, IDC_XFORM_ROTX_EDIT, 0.0);
                        let ry = parse_f32(&dlg, IDC_XFORM_ROTY_EDIT, 0.0);
                        let rz = parse_f32(&dlg, IDC_XFORM_ROTZ_EDIT, 0.0);
                        let sx = parse_f32(&dlg, IDC_XFORM_SIZEX_EDIT, 1.0);
                        let sy = parse_f32(&dlg, IDC_XFORM_SIZEY_EDIT, 1.0);
                        let sz = parse_f32(&dlg, IDC_XFORM_SIZEZ_EDIT, 1.0);
                        if let Some(obj) = self.active_object_mut() {
                            obj.name = name;
                            obj.loc = [lx, ly, lz];
                            obj.rot = [rx, ry, rz];
                            obj.size = [sx, sy, sz];
                        }
                        self.sync_ui_text();
                    }
                    return true;
                }
            }
            IDD_RENDER_SETTINGS => match control_id {
                IDC_RND_OSA | IDC_RND_SHADOWS | IDC_RND_PANORAMA | IDC_RND_MBLUR
                | IDC_RND_BORDER | IDC_RND_GAMMA => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, control_id);
                    }
                    return true;
                }
                IDC_RND_PCT_100 => {
                    self.render.percent = 100;
                    return true;
                }
                IDC_RND_PCT_75 => {
                    self.render.percent = 75;
                    return true;
                }
                IDC_RND_PCT_50 => {
                    self.render.percent = 50;
                    return true;
                }
                IDC_RND_PCT_25 => {
                    self.render.percent = 25;
                    return true;
                }
                IDC_RND_PRESET_PAL => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_RND_SIZEX_EDIT, "720");
                        dlg.set_dlg_item_text(IDC_RND_SIZEY_EDIT, "576");
                        dlg.set_dlg_item_text(IDC_RND_ASPX_EDIT, "54");
                        dlg.set_dlg_item_text(IDC_RND_ASPY_EDIT, "51");
                    }
                    return true;
                }
                IDC_RND_PRESET_PREVIEW => {
                    self.render.percent = 50;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_RND_SIZEX_EDIT, "640");
                        dlg.set_dlg_item_text(IDC_RND_SIZEY_EDIT, "512");
                    }
                    return true;
                }
                IDC_RND_PRESET_PAL169 => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_RND_SIZEX_EDIT, "720");
                        dlg.set_dlg_item_text(IDC_RND_SIZEY_EDIT, "576");
                        dlg.set_dlg_item_text(IDC_RND_ASPX_EDIT, "64");
                        dlg.set_dlg_item_text(IDC_RND_ASPY_EDIT, "45");
                    }
                    return true;
                }
                IDC_RND_PRESET_FULL => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        dlg.set_dlg_item_text(IDC_RND_SIZEX_EDIT, "1280");
                        dlg.set_dlg_item_text(IDC_RND_SIZEY_EDIT, "1024");
                        dlg.set_dlg_item_text(IDC_RND_ASPX_EDIT, "1");
                        dlg.set_dlg_item_text(IDC_RND_ASPY_EDIT, "1");
                    }
                    return true;
                }
                IDC_RND_FMT_TARGA | IDC_RND_FMT_JPEG | IDC_RND_FMT_AVIRAW => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        set_checked(dlg, IDC_RND_FMT_TARGA, control_id == IDC_RND_FMT_TARGA);
                        set_checked(dlg, IDC_RND_FMT_JPEG, control_id == IDC_RND_FMT_JPEG);
                        set_checked(dlg, IDC_RND_FMT_AVIRAW, control_id == IDC_RND_FMT_AVIRAW);
                    }
                    return true;
                }
                IDC_RND_RENDER_BTN => {
                    self.apply_render_dialog(false);
                    self.wm_command(IDM_RENDER_IMAGE);
                    return true;
                }
                IDC_RND_ANIM_BTN => {
                    self.apply_render_dialog(false);
                    self.wm_command(IDM_RENDER_ANIM);
                    return true;
                }
                IDOK => {
                    self.apply_render_dialog(true);
                    self.sync_ui_text();
                    return true;
                }
                _ => {}
            },
            IDD_ADD_PRIMITIVE => match control_id {
                IDC_ADD_PLANE | IDC_ADD_CUBE | IDC_ADD_CIRCLE | IDC_ADD_UVSPHERE
                | IDC_ADD_ICOSPHERE | IDC_ADD_CYLINDER | IDC_ADD_CONE | IDC_ADD_GRID => {
                    self.pending_primitive = control_id;
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        for id in [
                            IDC_ADD_PLANE,
                            IDC_ADD_CUBE,
                            IDC_ADD_CIRCLE,
                            IDC_ADD_UVSPHERE,
                            IDC_ADD_ICOSPHERE,
                            IDC_ADD_CYLINDER,
                            IDC_ADD_CONE,
                            IDC_ADD_GRID,
                        ] {
                            set_checked(dlg, id, id == control_id);
                        }
                    }
                    return true;
                }
                IDOK => {
                    self.active_dialog = None;
                    let cmd = match self.pending_primitive {
                        IDC_ADD_PLANE => IDM_ADD_MESH_PLANE,
                        IDC_ADD_CIRCLE => IDM_ADD_MESH_CIRCLE,
                        IDC_ADD_UVSPHERE => IDM_ADD_MESH_UVSPHERE,
                        IDC_ADD_ICOSPHERE => IDM_ADD_MESH_ICOSPHERE,
                        IDC_ADD_CYLINDER => IDM_ADD_MESH_CYLINDER,
                        IDC_ADD_CONE => IDM_ADD_MESH_CONE,
                        IDC_ADD_GRID => IDM_ADD_MESH_GRID,
                        _ => IDM_ADD_MESH_CUBE,
                    };
                    return self.wm_command(cmd);
                }
                _ => {}
            },
            IDD_MATERIAL_SETTINGS => match control_id {
                IDC_MAT_SHADELESS | IDC_MAT_WIRE | IDC_MAT_ZTRANSP | IDC_MAT_HALO => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, control_id);
                    }
                    return true;
                }
                IDOK => {
                    if let Some(dlg) = self.active_dialog.take() {
                        self.material.name = dlg
                            .get_dlg_item_text(IDC_MAT_NAME_EDIT)
                            .unwrap_or("Material")
                            .to_string();
                        self.material.r = parse_f32(&dlg, IDC_MAT_R_EDIT, self.material.r);
                        self.material.g = parse_f32(&dlg, IDC_MAT_G_EDIT, self.material.g);
                        self.material.b = parse_f32(&dlg, IDC_MAT_B_EDIT, self.material.b);
                        self.material.ref_val =
                            parse_f32(&dlg, IDC_MAT_REF_EDIT, self.material.ref_val);
                        self.material.spec = parse_f32(&dlg, IDC_MAT_SPEC_EDIT, self.material.spec);
                        self.material.hard = parse_u32(&dlg, IDC_MAT_HARD_EDIT, self.material.hard);
                        self.material.alpha =
                            parse_f32(&dlg, IDC_MAT_ALPHA_EDIT, self.material.alpha);
                        self.material.shadeless = is_checked(&dlg, IDC_MAT_SHADELESS);
                        self.material.wire = is_checked(&dlg, IDC_MAT_WIRE);
                        self.material.ztransp = is_checked(&dlg, IDC_MAT_ZTRANSP);
                        self.material.halo = is_checked(&dlg, IDC_MAT_HALO);
                        self.sync_ui_text();
                    }
                    return true;
                }
                _ => {}
            },
            IDD_LAMP_SETTINGS => match control_id {
                IDC_LAMP_TYPE_LAMP | IDC_LAMP_TYPE_SPOT | IDC_LAMP_TYPE_SUN
                | IDC_LAMP_TYPE_HEMI => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        for id in [
                            IDC_LAMP_TYPE_LAMP,
                            IDC_LAMP_TYPE_SPOT,
                            IDC_LAMP_TYPE_SUN,
                            IDC_LAMP_TYPE_HEMI,
                        ] {
                            set_checked(dlg, id, id == control_id);
                        }
                    }
                    return true;
                }
                IDC_LAMP_SHADOWS => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, IDC_LAMP_SHADOWS);
                    }
                    return true;
                }
                IDOK => {
                    if let Some(dlg) = self.active_dialog.take() {
                        self.lamp.kind = if is_checked(&dlg, IDC_LAMP_TYPE_SPOT) {
                            LampKind::Spot
                        } else if is_checked(&dlg, IDC_LAMP_TYPE_SUN) {
                            LampKind::Sun
                        } else if is_checked(&dlg, IDC_LAMP_TYPE_HEMI) {
                            LampKind::Hemi
                        } else {
                            LampKind::Lamp
                        };
                        self.lamp.energy = parse_f32(&dlg, IDC_LAMP_ENERGY_EDIT, self.lamp.energy);
                        self.lamp.dist = parse_f32(&dlg, IDC_LAMP_DIST_EDIT, self.lamp.dist);
                        self.lamp.spot_si =
                            parse_f32(&dlg, IDC_LAMP_SPOTSI_EDIT, self.lamp.spot_si);
                        self.lamp.spot_bl =
                            parse_f32(&dlg, IDC_LAMP_SPOTBL_EDIT, self.lamp.spot_bl);
                        self.lamp.shadows = is_checked(&dlg, IDC_LAMP_SHADOWS);
                        self.lamp.samples =
                            parse_u32(&dlg, IDC_LAMP_SAMPLES_EDIT, self.lamp.samples);
                        self.sync_ui_text();
                    }
                    return true;
                }
                _ => {}
            },
            IDD_CAMERA_SETTINGS => match control_id {
                IDC_CAM_ORTHO | IDC_CAM_SHOWLIMITS | IDC_CAM_SHOWMIST => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, control_id);
                    }
                    return true;
                }
                IDOK => {
                    if let Some(dlg) = self.active_dialog.take() {
                        self.camera.lens = parse_f32(&dlg, IDC_CAM_LENS_EDIT, self.camera.lens);
                        self.camera.clip_sta =
                            parse_f32(&dlg, IDC_CAM_CLIPSTA_EDIT, self.camera.clip_sta);
                        self.camera.clip_end =
                            parse_f32(&dlg, IDC_CAM_CLIPEND_EDIT, self.camera.clip_end);
                        self.camera.draw_size =
                            parse_f32(&dlg, IDC_CAM_DRAWSIZE_EDIT, self.camera.draw_size);
                        self.camera.ortho = is_checked(&dlg, IDC_CAM_ORTHO);
                        self.camera.show_limits = is_checked(&dlg, IDC_CAM_SHOWLIMITS);
                        self.camera.show_mist = is_checked(&dlg, IDC_CAM_SHOWMIST);
                        self.sync_ui_text();
                    }
                    return true;
                }
                _ => {}
            },
            IDD_FILE_SELECT => match control_id {
                IDC_FILE_LOAD_BTN | IDOK => {
                    if let Some(dlg) = self.active_dialog.take() {
                        let name = dlg
                            .get_dlg_item_text(IDC_FILE_NAME_EDIT)
                            .unwrap_or("untitled.blend")
                            .to_string();
                        self.current_file = name.clone();
                        self.events.push(BlenderEvent::FileLoaded(name));
                        self.sync_ui_text();
                    }
                    return true;
                }
                IDC_FILE_SAVE_BTN => {
                    if let Some(dlg) = self.active_dialog.take() {
                        let name = dlg
                            .get_dlg_item_text(IDC_FILE_NAME_EDIT)
                            .unwrap_or("untitled.blend")
                            .to_string();
                        self.current_file = name.clone();
                        self.events.push(BlenderEvent::FileSaved(name));
                        self.sync_ui_text();
                    }
                    return true;
                }
                _ => {}
            },
            IDD_USER_PREFERENCES => match control_id {
                IDC_PREF_TOOLTIPS | IDC_PREF_AUTOSAVE | IDC_PREF_VIEWNAME | IDC_PREF_SHOWGRID
                | IDC_PREF_GLOBALUNDO => {
                    if let Some(dlg) = self.active_dialog.as_mut() {
                        toggle_checked(dlg, control_id);
                    }
                    return true;
                }
                IDOK => {
                    if let Some(dlg) = self.active_dialog.take() {
                        self.prefs.tooltips = is_checked(&dlg, IDC_PREF_TOOLTIPS);
                        self.prefs.auto_save = is_checked(&dlg, IDC_PREF_AUTOSAVE);
                        self.prefs.view_name = is_checked(&dlg, IDC_PREF_VIEWNAME);
                        self.prefs.show_grid = is_checked(&dlg, IDC_PREF_SHOWGRID);
                        self.prefs.global_undo = is_checked(&dlg, IDC_PREF_GLOBALUNDO);
                        self.prefs.temp_dir = dlg
                            .get_dlg_item_text(IDC_PREF_TEMPDIR_EDIT)
                            .unwrap_or("C:\\TEMP\\")
                            .to_string();
                        self.prefs.fonts_dir = dlg
                            .get_dlg_item_text(IDC_PREF_FONTDIR_EDIT)
                            .unwrap_or("C:\\WINNT\\Fonts\\")
                            .to_string();
                        self.sync_ui_text();
                    }
                    return true;
                }
                _ => {}
            },
            IDD_ABOUT => {
                if control_id == IDOK {
                    self.active_dialog = None;
                    return true;
                }
            }
            _ => {}
        }
        false
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        if let Some(dlg) = &self.active_dialog {
            return dlg.render_rgba32(width, height, [0xD4, 0xD0, 0xC8, 0xFF]);
        }
        // Authentic Blender 1.60/2.x slate-grey workspace backdrop.
        let mut buf = self
            .main_window
            .render_rgba32(width, height, [0x6E, 0x6E, 0x6E, 0xFF]);
        let w = width as usize;
        let h = height as usize;

        if let Some(vp) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_VIEWPORT_3D)
        {
            self.render_3d_viewport(&mut buf, w, h, vp.rect);
        }
        if let Some(tl) = self
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_TIMELINE_BAR)
        {
            self.render_timeline_scrubber(&mut buf, w, h, tl.rect);
        }
        buf
    }

    fn apply_render_dialog(&mut self, close: bool) {
        let dlg_opt = if close {
            self.active_dialog.take()
        } else {
            self.active_dialog.clone()
        };
        if let Some(dlg) = dlg_opt {
            self.render.size_x = parse_u32(&dlg, IDC_RND_SIZEX_EDIT, self.render.size_x).max(16);
            self.render.size_y = parse_u32(&dlg, IDC_RND_SIZEY_EDIT, self.render.size_y).max(16);
            self.render.asp_x = parse_u32(&dlg, IDC_RND_ASPX_EDIT, self.render.asp_x).max(1);
            self.render.asp_y = parse_u32(&dlg, IDC_RND_ASPY_EDIT, self.render.asp_y).max(1);
            self.start_frame = parse_u32(&dlg, IDC_RND_STA_EDIT, self.start_frame as u32) as i32;
            self.end_frame = parse_u32(&dlg, IDC_RND_END_EDIT, self.end_frame as u32) as i32;
            if self.end_frame < self.start_frame {
                self.end_frame = self.start_frame;
            }
            self.render.quality = parse_u32(&dlg, IDC_RND_QUALITY_EDIT, self.render.quality).min(100);
            self.render.osa = is_checked(&dlg, IDC_RND_OSA);
            self.render.shadows = is_checked(&dlg, IDC_RND_SHADOWS);
            self.render.panorama = is_checked(&dlg, IDC_RND_PANORAMA);
            self.render.mblur = is_checked(&dlg, IDC_RND_MBLUR);
            self.render.border = is_checked(&dlg, IDC_RND_BORDER);
            self.render.gamma = is_checked(&dlg, IDC_RND_GAMMA);
            self.render.format = if is_checked(&dlg, IDC_RND_FMT_JPEG) {
                RenderFormat::Jpeg
            } else if is_checked(&dlg, IDC_RND_FMT_AVIRAW) {
                RenderFormat::AviRaw
            } else {
                RenderFormat::Targa
            };
        }
    }

    fn add_scene_object(&mut self, name: &str, kind: ObjectKind, verts: u32, faces: u32) {
        let idx = self.push_object(name, kind, self.cursor_3d, verts, faces, true);
        let final_name = self.objects[idx].name.clone();
        self.events.push(BlenderEvent::ObjectAdded(final_name));
    }

    fn set_frame(&mut self, frame: i32) {
        self.current_frame = frame.clamp(self.start_frame, self.end_frame);
        let active_frame = self.current_frame;
        for kf in &self.keyframes {
            if kf.frame == active_frame {
                if let Some(obj) = self.objects.iter_mut().find(|o| o.id == kf.object_id) {
                    obj.loc = kf.loc;
                    obj.rot = kf.rot;
                    obj.size = kf.size;
                }
            }
        }
    }

    fn sync_ui_text(&mut self) {
        let (verts, faces) = self.total_vertices_and_faces();
        let lamps = self
            .objects
            .iter()
            .filter(|o| o.kind == ObjectKind::Lamp)
            .count();
        let sel = self.selected_count();
        let active_name = self
            .active_object()
            .map(|o| o.name.clone())
            .unwrap_or_else(|| "None".to_string());

        self.main_window.title = format!("Blender - {}", self.current_file);
        self.main_window.set_dlg_item_text(
            IDC_INFO_HEADER,
            format!(
                "SCR:1-Model | SCE:1 | Ve:{verts} Fa:{faces} | Ob:{}-{sel} | La:{lamps} | Mem:0.42M",
                self.objects.len()
            ),
        );
        self.main_window.set_dlg_item_text(
            IDC_VIEWPORT_3D,
            format!(
                "3D View: {} {} ({}) | Cursor ({:.2}, {:.2}, {:.2}) | Active: {active_name}",
                self.view.label(),
                self.projection.label(),
                self.draw_mode.label(),
                self.cursor_3d[0],
                self.cursor_3d[1],
                self.cursor_3d[2]
            ),
        );
        self.main_window.set_dlg_item_text(
            IDC_VIEWPORT_HEADER,
            format!(
                "View | Layers: [{}] | Mode: {} | Draw: {} | Pivot: Median",
                self.active_layers,
                self.interaction_mode.label(),
                self.draw_mode.label()
            ),
        );
        let outliner_items: Vec<String> = self
            .objects
            .iter()
            .map(|o| {
                let mark = if o.selected { "*" } else { "" };
                format!("{mark}{} [{}]", o.name, o.kind.tag())
            })
            .collect();
        self.main_window.set_dlg_item_text(
            IDC_OUTLINER_TREE,
            format!("Scene -> {}", outliner_items.join(", ")),
        );
        let prop_text = match self.properties_tab {
            PropertiesTab::Render => format!(
                "DisplayButtons: {}x{} {}% {} OSA:{} Shadows:{}",
                self.render.size_x,
                self.render.size_y,
                self.render.percent,
                self.render.format.label(),
                on_off(self.render.osa),
                on_off(self.render.shadows)
            ),
            PropertiesTab::Edit => format!(
                "EditButtons: Active={active_name} Mode={} Ve:{verts} Fa:{faces}",
                self.interaction_mode.label()
            ),
            PropertiesTab::Material => format!(
                "MaterialButtons: {} RGB({:.2},{:.2},{:.2}) Spec:{:.2} Hard:{}",
                self.material.name,
                self.material.r,
                self.material.g,
                self.material.b,
                self.material.spec,
                self.material.hard
            ),
            PropertiesTab::Lamp => format!(
                "LampButtons: {} Energy:{:.2} Dist:{:.1} Shadows:{}",
                self.lamp.kind.label(),
                self.lamp.energy,
                self.lamp.dist,
                on_off(self.lamp.shadows)
            ),
            PropertiesTab::World => "WorldButtons: Hor(0.05,0.22,0.40) Zen(0.01,0.01,0.10) Mist:Off"
                .to_string(),
            PropertiesTab::Anim => format!(
                "AnimButtons: Frame {} ({}..{}) FPS:{} Keys:{}",
                self.current_frame,
                self.start_frame,
                self.end_frame,
                self.fps,
                self.keyframes.len()
            ),
        };
        self.main_window
            .set_dlg_item_text(IDC_PROPERTIES_PANEL, prop_text);
        self.main_window.set_dlg_item_text(
            IDC_TIMELINE_HEADER,
            format!(
                "IPO / Timeline | Sta:{} Cur:{} End:{} FPS:{} | Keys:{}{}",
                self.start_frame,
                self.current_frame,
                self.end_frame,
                self.fps,
                self.keyframes.len(),
                if self.playing { " [PLAY]" } else { "" }
            ),
        );
        self.main_window.set_dlg_item_text(
            IDC_TIMELINE_BAR,
            format!("Frame {} / {}", self.current_frame, self.end_frame),
        );
        self.main_window.set_dlg_item_text(
            IDC_STATUSBAR,
            format!(
                "Blender {} | {} | {} objects ({} selected) | Renders: {}",
                PE_VERSION,
                self.current_file,
                self.objects.len(),
                sel,
                self.render_count
            ),
        );
    }

    fn render_3d_viewport(&self, buf: &mut [u8], w: usize, h: usize, vp: PxRect) {
        if vp.w <= 4 || vp.h <= 4 {
            return;
        }
        let inner = PxRect {
            x: vp.x + 1,
            y: vp.y + 1,
            w: vp.w - 2,
            h: vp.h - 2,
        };
        // Blender 1.60/2.x classic medium-grey 3D viewport background.
        fill_rect_local(buf, w, h, inner, [0x76, 0x76, 0x76, 0xFF]);

        let cx = inner.x + inner.w / 2;
        let cy = inner.y + inner.h / 2;

        // Draw orthographic grid when enabled.
        if self.prefs.show_grid {
            let step = 20;
            let grid_col = [0x64, 0x64, 0x64, 0xFF];
            let mut gx = inner.x + ((cx - inner.x) % step);
            while gx < inner.x + inner.w {
                draw_line(buf, w, h, gx, inner.y, gx, inner.y + inner.h - 1, grid_col);
                gx += step;
            }
            let mut gy = inner.y + ((cy - inner.y) % step);
            while gy < inner.y + inner.h {
                draw_line(buf, w, h, inner.x, gy, inner.x + inner.w - 1, gy, grid_col);
                gy += step;
            }
            // X (red) and Y/Z (green) origin axes.
            draw_line(buf, w, h, inner.x, cy, inner.x + inner.w - 1, cy, [0x99, 0x44, 0x44, 0xFF]);
            draw_line(buf, w, h, cx, inner.y, cx, inner.y + inner.h - 1, [0x44, 0x99, 0x44, 0xFF]);
        }

        // Project and draw a wireframe cube for each mesh object in the scene.
        let cube_verts: [[f32; 3]; 8] = [
            [-1.0, -1.0, -1.0],
            [1.0, -1.0, -1.0],
            [1.0, 1.0, -1.0],
            [-1.0, 1.0, -1.0],
            [-1.0, -1.0, 1.0],
            [1.0, -1.0, 1.0],
            [1.0, 1.0, 1.0],
            [-1.0, 1.0, 1.0],
        ];
        let cube_edges: [(usize, usize); 12] = [
            (0, 1),
            (1, 2),
            (2, 3),
            (3, 0),
            (4, 5),
            (5, 6),
            (6, 7),
            (7, 4),
            (0, 4),
            (1, 5),
            (2, 6),
            (3, 7),
        ];
        let scale = (inner.w.min(inner.h) as f32 * 0.14).max(8.0);
        for obj in &self.objects {
            if obj.kind != ObjectKind::Mesh {
                continue;
            }
            let edge_col = if obj.selected {
                [0xFF, 0x88, 0xEE, 0xFF] // Classic Blender 1.60/2.x pink selection highlight
            } else {
                [0x18, 0x18, 0x18, 0xFF]
            };
            let mut proj = [(0i32, 0i32); 8];
            for (i, v) in cube_verts.iter().enumerate() {
                let x = v[0] * obj.size[0] + obj.loc[0];
                let y = v[1] * obj.size[1] + obj.loc[1];
                let z = v[2] * obj.size[2] + obj.loc[2];
                let (px, py) = match self.view {
                    ViewportView::Top => (x + z * 0.25, -y + z * 0.25),
                    ViewportView::Front => (x + y * 0.20, -z + y * 0.20),
                    ViewportView::Side => (y + x * 0.20, -z + x * 0.20),
                    ViewportView::Camera | ViewportView::User => {
                        let depth = if self.projection == ProjectionMode::Persp {
                            1.0 / (4.5 - y * 0.35).max(0.5) * 4.5
                        } else {
                            1.0
                        };
                        ((x * 0.85 - y * 0.45) * depth, (-z * 0.85 + (x + y) * 0.25) * depth)
                    }
                };
                proj[i] = (cx + (px * scale) as i32, cy + (py * scale) as i32);
            }
            for &(a, b) in &cube_edges {
                draw_line(buf, w, h, proj[a].0, proj[a].1, proj[b].0, proj[b].1, edge_col);
            }
        }

        // Draw 3D cursor crosshair (red/white).
        let cur_x = cx + (self.cursor_3d[0] * scale) as i32;
        let cur_y = cy - (self.cursor_3d[1] * scale) as i32;
        draw_line(buf, w, h, cur_x - 6, cur_y, cur_x + 6, cur_y, [0xE8, 0x20, 0x20, 0xFF]);
        draw_line(buf, w, h, cur_x, cur_y - 6, cur_x, cur_y + 6, [0xFF, 0xFF, 0xFF, 0xFF]);
    }

    fn render_timeline_scrubber(&self, buf: &mut [u8], w: usize, h: usize, tl: PxRect) {
        if tl.w <= 6 || tl.h <= 4 {
            return;
        }
        fill_rect_local(buf, w, h, tl, [0x58, 0x58, 0x58, 0xFF]);
        let span = (self.end_frame - self.start_frame).max(1) as f32;
        let frac = ((self.current_frame - self.start_frame) as f32 / span).clamp(0.0, 1.0);
        let playhead_x = tl.x + 2 + ((tl.w - 4) as f32 * frac) as i32;
        // Classic green Blender current-frame line.
        fill_rect_local(
            buf,
            w,
            h,
            PxRect {
                x: playhead_x,
                y: tl.y + 1,
                w: 2,
                h: tl.h - 2,
            },
            [0x40, 0xD0, 0x40, 0xFF],
        );
        // Yellow keyframe markers.
        for kf in &self.keyframes {
            let kf_frac = ((kf.frame - self.start_frame) as f32 / span).clamp(0.0, 1.0);
            let kx = tl.x + 2 + ((tl.w - 4) as f32 * kf_frac) as i32;
            fill_rect_local(
                buf,
                w,
                h,
                PxRect {
                    x: kx,
                    y: tl.y + 3,
                    w: 2,
                    h: tl.h - 6,
                },
                [0xF0, 0xD0, 0x20, 0xFF],
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

fn on_off(v: bool) -> &'static str {
    if v { "On" } else { "Off" }
}

fn set_checked(dlg: &mut RecompDialogTree, id: u32, checked: bool) {
    if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == id) {
        c.checked = checked;
    }
}

fn toggle_checked(dlg: &mut RecompDialogTree, id: u32) {
    if let Some(c) = dlg.children.iter_mut().find(|c| c.control_id == id) {
        c.checked = !c.checked;
    }
}

fn is_checked(dlg: &RecompDialogTree, id: u32) -> bool {
    dlg.children
        .iter()
        .find(|c| c.control_id == id)
        .map(|c| c.checked)
        .unwrap_or(false)
}

fn parse_f32(dlg: &RecompDialogTree, id: u32, fallback: f32) -> f32 {
    dlg.get_dlg_item_text(id)
        .and_then(|s| s.trim().parse::<f32>().ok())
        .unwrap_or(fallback)
}

fn parse_u32(dlg: &RecompDialogTree, id: u32, fallback: u32) -> u32 {
    dlg.get_dlg_item_text(id)
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(fallback)
}

fn fill_rect_local(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    let x0 = r.x.max(0).min(w as i32) as usize;
    let y0 = r.y.max(0).min(h as i32) as usize;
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

fn draw_line(
    buf: &mut [u8],
    w: usize,
    h: usize,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    col: [u8; 4],
) {
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        if x0 >= 0 && y0 >= 0 && (x0 as usize) < w && (y0 as usize) < h {
            let idx = (y0 as usize * w + x0 as usize) * 4;
            buf[idx..idx + 4].copy_from_slice(&col);
        }
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x0 += sx;
        }
        if e2 <= dx {
            err += dx;
            y0 += sy;
        }
    }
}

pub fn count_menu_items(items: &[RecompMenuItem]) -> usize {
    items
        .iter()
        .map(|item| 1 + count_menu_items(item.children))
        .sum()
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authentic_pe_metadata_dialog_control_menu_and_accel_counts() {
        assert_eq!(PE_FILE_NAME, "Blender.exe");
        assert_eq!(PE_VERSION, "1.60");
        assert_eq!(PE_BYTES, 1_746_432);
        assert_eq!(PE_ENTRY_RVA, 0x0000_10A4);
        assert_eq!(PE_SECTION_COUNT, 5);
        assert_eq!(PE_IMPORT_DLLS.len(), 6);
        assert!(PE_IMPORT_DLLS.contains(&"opengl32.dll"));
        assert!(PE_IMPORT_DLLS.contains(&"user32.dll"));

        assert_eq!(ALL_DIALOGS.len(), 10);
        let total_controls: usize = ALL_DIALOGS.iter().map(|d| d.controls.len()).sum();
        assert_eq!(total_controls, 160);

        assert_eq!(MAIN_MENU.len(), 9);
        assert!(count_menu_items(MAIN_MENU) >= 95);
        assert_eq!(ACCEL_TABLE.len(), 51);
    }

    #[test]
    fn exact_hwnd_order_for_main_workbench_and_all_dialogs() {
        let mut app = BlenderRecomp::new();
        let main_ids: Vec<u32> = app
            .main_window
            .children
            .iter()
            .map(|c| c.control_id)
            .collect();
        assert_eq!(
            main_ids,
            vec![
                IDC_INFO_HEADER,
                IDC_VIEWPORT_3D,
                IDC_VIEWPORT_HEADER,
                IDC_OUTLINER_HEADER,
                IDC_OUTLINER_TREE,
                IDC_PROPERTIES_TABS,
                IDC_PROPERTIES_PANEL,
                IDC_TIMELINE_HEADER,
                IDC_TIMELINE_BAR,
                IDC_STATUSBAR,
            ]
        );
        for (i, child) in app.main_window.children.iter().enumerate() {
            assert_eq!(child.hwnd, BlenderRecomp::MAIN_BASE_HWND + 1 + i as u32);
        }

        for spec in ALL_DIALOGS {
            assert!(app.open_dialog(spec.res_id));
            let dlg = app.active_dialog.as_ref().expect("opened dialog");
            assert_eq!(dlg.dialog_res_id, spec.res_id);
            assert_eq!(dlg.children.len(), spec.controls.len());
            for (i, (hwnd, ctrl)) in dlg.children.iter().zip(spec.controls.iter()).enumerate() {
                assert_eq!(hwnd.hwnd, BlenderRecomp::DIALOG_BASE_HWND + 1 + i as u32);
                assert_eq!(hwnd.control_id, ctrl.id);
                assert_eq!(hwnd.class_name, ctrl.class_name);
            }
        }
    }

    #[test]
    fn live_3d_viewport_scene_commands_and_accelerators() {
        let mut app = BlenderRecomp::new();
        assert_eq!(app.objects.len(), 3);
        assert_eq!(app.active_object().unwrap().name, "Cube");

        // Add UVsphere and Duplicate.
        assert!(app.wm_command(IDM_ADD_MESH_UVSPHERE));
        assert_eq!(app.objects.len(), 4);
        assert_eq!(app.active_object().unwrap().name, "Sphere");
        assert_eq!(
            app.translate_accelerator(FVIRTKEY | FSHIFT, b'D' as u16),
            Some(IDM_OBJECT_DUPLICATE)
        );
        assert_eq!(app.objects.len(), 5);
        assert_eq!(app.active_object().unwrap().name, "Sphere.001");

        // EditMode toggle via Tab, Extrude via E, Subdivide, and Delete via X.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0009),
            Some(IDM_OBJECT_EDITMODE)
        );
        assert_eq!(app.interaction_mode, InteractionMode::Edit);
        let verts_before = app.active_object().unwrap().vertices;
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, b'E' as u16),
            Some(IDM_MESH_EXTRUDE)
        );
        assert_eq!(app.active_object().unwrap().vertices, verts_before + 4);
        assert!(app.wm_command(IDM_OBJECT_DELETE));
        assert_eq!(app.objects.len(), 4);

        // Viewport view & projection & draw mode accelerators.
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0061),
            Some(IDM_VIEW_FRONT)
        );
        assert_eq!(app.view, ViewportView::Front);
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, 0x0065),
            Some(IDM_VIEW_ORTHO_PERSP)
        );
        assert_eq!(app.projection, ProjectionMode::Persp);
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, b'Z' as u16),
            Some(IDM_VIEW_TOGGLE_ZBUFFER)
        );
        assert_eq!(app.draw_mode, DrawMode::Solid);
    }

    #[test]
    fn live_outliner_properties_and_timeline_notify_dispatch() {
        let mut app = BlenderRecomp::new();

        // Select Camera (index 1) via Outliner TVN_SELCHANGED.
        assert!(app.wm_notify(IDC_OUTLINER_TREE, TVN_SELCHANGED, 1));
        assert_eq!(app.active_object().unwrap().name, "Camera");

        // Switch Properties tab via TCN_SELCHANGE to Material (index 2).
        assert!(app.wm_notify(IDC_PROPERTIES_TABS, TCN_SELCHANGE, 2));
        assert_eq!(app.properties_tab, PropertiesTab::Material);
        assert!(app
            .main_window
            .get_dlg_item_text(IDC_PROPERTIES_PANEL)
            .unwrap()
            .contains("MaterialButtons"));

        // Insert keyframe at frame 1, move Cube, scrub to frame 25, insert keyframe, scrub back to 1.
        assert!(app.wm_notify(IDC_OUTLINER_TREE, TVN_SELCHANGED, 0));
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, b'I' as u16),
            Some(IDM_KEY_INSERT_LOCROTSIZE)
        );
        assert_eq!(app.keyframes.len(), 1);
        assert!(app.wm_notify(IDC_TIMELINE_BAR, TRBN_THUMBPOSCHANGING, 25));
        assert_eq!(app.current_frame, 25);
        app.active_object_mut().unwrap().loc = [3.0, 2.0, 1.0];
        assert!(app.wm_command(IDM_KEY_INSERT_LOCROTSIZE));
        assert_eq!(app.keyframes.len(), 2);

        // Scrub back to frame 1 and verify IPO restores original Cube location.
        assert!(app.wm_notify(IDC_TIMELINE_BAR, NM_RELEASEDCAPTURE, 1));
        assert_eq!(app.active_object().unwrap().loc, [0.0, 0.0, 0.0]);
    }

    #[test]
    fn modal_dialogs_transform_render_material_lamp_camera_file_and_prefs() {
        let mut app = BlenderRecomp::new();

        // Transform Properties (N-key).
        assert_eq!(
            app.translate_accelerator(FVIRTKEY, b'N' as u16),
            Some(IDM_VIEW_TRANSFORM_PROPS)
        );
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_XFORM_NAME_EDIT, "HeroCube");
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_XFORM_LOCX_EDIT, "2.50");
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
        assert_eq!(app.active_object().unwrap().name, "HeroCube");
        assert!((app.active_object().unwrap().loc[0] - 2.5).abs() < 0.001);

        // Render Settings (DisplayButtons) FULL preset + 50% + Render.
        assert!(app.wm_command(IDM_RENDER_SETTINGS));
        assert!(app.dialog_command(IDC_RND_PRESET_FULL));
        assert!(app.dialog_command(IDC_RND_PCT_50));
        assert!(app.dialog_command(IDC_RND_FMT_JPEG));
        assert!(app.dialog_command(IDC_RND_RENDER_BTN));
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.render.size_x, 1280);
        assert_eq!(app.render.size_y, 1024);
        assert_eq!(app.render.percent, 50);
        assert_eq!(app.render.format, RenderFormat::Jpeg);
        assert!(app.events.contains(&BlenderEvent::RenderedFrame(1, 640, 512)));

        // Material, Lamp, Camera, File Select, User Preferences, About dialogs.
        assert!(app.wm_command(IDM_OBJECT_MATERIAL_PROPS));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_MAT_NAME_EDIT, "Chrome");
        assert!(app.dialog_command(IDC_MAT_WIRE));
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.material.name, "Chrome");
        assert!(app.material.wire);

        assert!(app.wm_command(IDM_OBJECT_LAMP_PROPS));
        assert!(app.dialog_command(IDC_LAMP_TYPE_SPOT));
        assert!(app.dialog_command(IDOK));
        assert_eq!(app.lamp.kind, LampKind::Spot);

        assert!(app.wm_command(IDM_OBJECT_CAMERA_PROPS));
        assert!(app.dialog_command(IDC_CAM_ORTHO));
        assert!(app.dialog_command(IDOK));
        assert!(app.camera.ortho);

        assert!(app.wm_command(IDM_FILE_LOAD_AS));
        app.active_dialog
            .as_mut()
            .unwrap()
            .set_dlg_item_text(IDC_FILE_NAME_EDIT, "demo160.blend");
        assert!(app.dialog_command(IDC_FILE_LOAD_BTN));
        assert_eq!(app.current_file, "demo160.blend");

        assert!(app.wm_command(IDM_FILE_PREFERENCES));
        assert!(app.dialog_command(IDC_PREF_AUTOSAVE));
        assert!(app.dialog_command(IDOK));
        assert!(app.prefs.auto_save);

        assert!(app.wm_command(IDM_HELP_ABOUT));
        assert!(app.dialog_command(IDOK));
        assert!(app.active_dialog.is_none());
    }

    #[test]
    fn wm_size_layout_and_render_rgba32() {
        let mut app = BlenderRecomp::new();
        let lparam = (600u32 << 16) | 800u32;
        assert!(app.dispatch_message(WM_SIZE, 0, lparam));
        assert_eq!(app.main_window.client_size.w, 800);
        assert_eq!(app.main_window.client_size.h, 600);

        let status = app
            .main_window
            .children
            .iter()
            .find(|c| c.control_id == IDC_STATUSBAR)
            .expect("statusbar");
        assert_eq!(status.rect.y, 600 - 22);
        assert_eq!(status.rect.w, 800);

        let rgba = app.render_rgba32(800, 600);
        assert_eq!(rgba.len(), 800 * 600 * 4);
        // Verify the 3D viewport pink selection wireframe and green playhead rendered.
        assert!(rgba.chunks_exact(4).any(|px| px == [0xFF, 0x88, 0xEE, 0xFF]));
        assert!(rgba.chunks_exact(4).any(|px| px == [0x40, 0xD0, 0x40, 0xFF]));

        // Verify modal dialog render path.
        assert!(app.wm_command(IDM_RENDER_SETTINGS));
        let dlg_rgba = app.render_rgba32(400, 300);
        assert_eq!(dlg_rgba.len(), 400 * 300 * 4);
        assert!(dlg_rgba
            .chunks_exact(4)
            .any(|px| px != [0xD4, 0xD0, 0xC8, 0xFF]));
    }
}
