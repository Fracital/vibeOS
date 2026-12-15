//! Reassembled Windows 11 Weather UWP (`Microsoft.Msn.Weather.exe` /
//! `Microsoft.BingWeather_8wekyb3d8bbwe`).
//!
//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/uwp/uwp_weather.c`:
//! - NavigationView sidebar (Forecast, Maps & Radar, Hourly, Historical, Locations, Settings)
//! - Current conditions hero card with atmospheric sky gradient, weather icon, feels-like,
//!   high/low temperatures, and dismissible severe weather alert banner
//! - Scrollable 24-hour forecast strip (8 visible slots, selection, precipitation bars)
//! - 7-day forecast cards with proportional weekly temperature range bars and day selection
//! - Metrics grid: Humidity, Wind (speed + bearing), UV Index, Pressure, Visibility,
//!   Dew Point, Air Quality Index (AQI), and Sunrise/Sunset
//! - Interactive Maps & Radar view with 5 layers, zoom controls, and animation playback
//! - Saved Locations manager with city catalog, pin default, add/remove, and unit conversion
//! - `RecompDialogSpec` / `RecompMenuItem` / `RecompAccel` tables and `RecompDialogTree` sync
//! - WinUI 3 Dark / Light and Win10 Fluent RGBA32 rendering via `recomp::uxtheme`

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};
use crate::recomp::uxtheme::{
    draw_theme_background_rgba32, draw_theme_text_rgba32, ControlState, ThemeEra, ThemePart,
    ThemeRect,
};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompAccel, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
    RecompMenuItem,
};

// ---------------------------------------------------------------------------
// PE / MSIX Package Metadata & Window Classes
// ---------------------------------------------------------------------------

pub const WEATHER_PE_FILE_NAME: &str = "Microsoft.Msn.Weather.exe";
pub const WEATHER_PACKAGE_FAMILY: &str = "Microsoft.BingWeather_8wekyb3d8bbwe";
pub const WEATHER_APP_VERSION: &str = "4.53.61221.0";
pub const WEATHER_MAIN_WND_CLASS: &str = "ApplicationFrameWindow";
pub const WEATHER_CORE_WND_CLASS: &str = "Windows.UI.Core.CoreWindow";

// ---------------------------------------------------------------------------
// Win32 message and virtual key constants (1:1 with uwp_weather.c)
// ---------------------------------------------------------------------------

pub const UWP_WM_CREATE: u32 = 0x0001;
pub const UWP_WM_SIZE: u32 = 0x0005;
pub const UWP_WM_CLOSE: u32 = 0x0010;
pub const UWP_WM_KEYDOWN: u32 = 0x0100;
pub const UWP_WM_CHAR: u32 = 0x0102;
pub const UWP_WM_COMMAND: u32 = 0x0111;
pub const UWP_WM_TIMER: u32 = 0x0113;
pub const UWP_WM_MOUSEMOVE: u32 = 0x0200;
pub const UWP_WM_LBUTTONDOWN: u32 = 0x0201;

pub const UWP_VK_BACK: u32 = 0x08;
pub const UWP_VK_RETURN: u32 = 0x0D;
pub const UWP_VK_ESCAPE: u32 = 0x1B;
pub const UWP_VK_SPACE: u32 = 0x20;
pub const UWP_VK_LEFT: u32 = 0x25;
pub const UWP_VK_RIGHT: u32 = 0x27;
pub const UWP_VK_1: u32 = 0x31;
pub const UWP_VK_2: u32 = 0x32;
pub const UWP_VK_3: u32 = 0x33;
pub const UWP_VK_4: u32 = 0x34;
pub const UWP_VK_5: u32 = 0x35;
pub const UWP_VK_6: u32 = 0x36;
pub const UWP_VK_C: u32 = 0x43;
pub const UWP_VK_F: u32 = 0x46;
pub const UWP_VK_R: u32 = 0x52;
pub const UWP_VK_F5: u32 = 0x74;

pub const UWP_TIMER_ID_TICK: u32 = 1;

// ---------------------------------------------------------------------------
// Dialog, menu, and accelerator resource IDs
// ---------------------------------------------------------------------------

pub const IDD_WEATHER_FORECAST: u32 = 0x2401;
pub const IDD_WEATHER_MAPS: u32 = 0x2402;
pub const IDD_WEATHER_HOURLY: u32 = 0x2403;
pub const IDD_WEATHER_HISTORICAL: u32 = 0x2404;
pub const IDD_WEATHER_LOCATIONS: u32 = 0x2405;
pub const IDD_WEATHER_SETTINGS: u32 = 0x2406;

pub const IDM_WEATHER_MAIN: u32 = 0x2410;
pub const IDM_WEATHER_CONTEXT: u32 = 0x2411;
pub const IDA_WEATHER_ACCEL: u32 = 0x2420;

// ---------------------------------------------------------------------------
// NavigationView and top header control IDs (1:1 with uwp_weather.c)
// ---------------------------------------------------------------------------

pub const ID_NAV_TOGGLE: u32 = 3001;
pub const ID_NAV_FORECAST: u32 = 3002;
pub const ID_NAV_MAPS: u32 = 3003;
pub const ID_NAV_HOURLY: u32 = 3004;
pub const ID_NAV_HISTORICAL: u32 = 3005;
pub const ID_NAV_LOCATIONS: u32 = 3006;
pub const ID_NAV_SETTINGS: u32 = 3007;
pub const ID_PAGE_TITLE: u32 = 3008;

pub const ID_HDR_LOC_PREV: u32 = 3010;
pub const ID_HDR_LOC_NEXT: u32 = 3011;
pub const ID_HDR_LOC_PIN: u32 = 3012;
pub const ID_HDR_UNIT_F: u32 = 3013;
pub const ID_HDR_UNIT_C: u32 = 3014;
pub const ID_HDR_REFRESH: u32 = 3015;
pub const ID_HDR_CITY_LABEL: u32 = 3016;
pub const ID_HDR_UPDATED_LABEL: u32 = 3017;

// ---------------------------------------------------------------------------
// Forecast page control IDs
// ---------------------------------------------------------------------------

pub const ID_CUR_TEMP_LABEL: u32 = 3101;
pub const ID_CUR_COND_LABEL: u32 = 3102;
pub const ID_CUR_FEELS_LABEL: u32 = 3103;
pub const ID_CUR_HILO_LABEL: u32 = 3104;
pub const ID_ALERT_BANNER: u32 = 3105;
pub const ID_ALERT_DISMISS: u32 = 3106;

pub const ID_HOURLY_PREV: u32 = 3110;
pub const ID_HOURLY_NEXT: u32 = 3111;
pub const ID_HOURLY_SLOT_BASE: u32 = 3120; // +0..7

pub const ID_DAY_CARD_BASE: u32 = 3140; // +0..6

pub const ID_METRIC_HUMIDITY: u32 = 3160;
pub const ID_METRIC_WIND: u32 = 3161;
pub const ID_METRIC_UV: u32 = 3162;
pub const ID_METRIC_PRESSURE: u32 = 3163;
pub const ID_METRIC_VISIBILITY: u32 = 3164;
pub const ID_METRIC_DEWPOINT: u32 = 3165;
pub const ID_METRIC_AQI: u32 = 3166;
pub const ID_METRIC_SUN: u32 = 3167;

// ---------------------------------------------------------------------------
// Maps & Radar page control IDs
// ---------------------------------------------------------------------------

pub const ID_MAP_LAYER_PRECIP: u32 = 3201;
pub const ID_MAP_LAYER_TEMP: u32 = 3202;
pub const ID_MAP_LAYER_WIND: u32 = 3203;
pub const ID_MAP_LAYER_CLOUDS: u32 = 3204;
pub const ID_MAP_LAYER_RADAR: u32 = 3205;
pub const ID_MAP_ZOOM_IN: u32 = 3206;
pub const ID_MAP_ZOOM_OUT: u32 = 3207;
pub const ID_MAP_ZOOM_RESET: u32 = 3208;
pub const ID_MAP_PLAY_PAUSE: u32 = 3209;
pub const ID_MAP_STATUS_LABEL: u32 = 3210;

// ---------------------------------------------------------------------------
// Hourly detail & Historical page control IDs
// ---------------------------------------------------------------------------

pub const ID_HR_PAGE_PREV: u32 = 3301;
pub const ID_HR_PAGE_NEXT: u32 = 3302;
pub const ID_HR_METRIC_TEMP: u32 = 3303;
pub const ID_HR_METRIC_PRECIP: u32 = 3304;
pub const ID_HR_METRIC_WIND: u32 = 3305;

pub const ID_HIST_MONTH_PREV: u32 = 3351;
pub const ID_HIST_MONTH_NEXT: u32 = 3352;
pub const ID_HIST_MONTH_LABEL: u32 = 3353;

// ---------------------------------------------------------------------------
// Locations manager control IDs
// ---------------------------------------------------------------------------

pub const ID_LOC_ADD_NEXT: u32 = 3401;
pub const ID_LOC_SEARCH_BOX: u32 = 3402;
pub const ID_LOC_SEARCH_CLEAR: u32 = 3403;
pub const ID_LOC_SELECT_BASE: u32 = 3410; // +0..7
pub const ID_LOC_PIN_BASE: u32 = 3420; // +0..7
pub const ID_LOC_REMOVE_BASE: u32 = 3430; // +0..7

// ---------------------------------------------------------------------------
// Settings page control IDs
// ---------------------------------------------------------------------------

pub const ID_SET_UNIT_F: u32 = 3501;
pub const ID_SET_UNIT_C: u32 = 3502;
pub const ID_SET_WIND_MPH: u32 = 3503;
pub const ID_SET_WIND_KMH: u32 = 3504;
pub const ID_SET_WIND_MS: u32 = 3505;
pub const ID_SET_PRESS_INHG: u32 = 3506;
pub const ID_SET_PRESS_HPA: u32 = 3507;
pub const ID_SET_THEME_DARK: u32 = 3508;
pub const ID_SET_THEME_LIGHT: u32 = 3509;
pub const ID_SET_THEME_WIN10: u32 = 3510;
pub const ID_SET_AUTO_DETECT: u32 = 3511;
pub const ID_SET_ALERTS_TOGGLE: u32 = 3512;

// ---------------------------------------------------------------------------
// Capacities and default geometry constants (1:1 with uwp_weather.c)
// ---------------------------------------------------------------------------

pub const UWP_WEATHER_DEFAULT_W: i32 = 1024;
pub const UWP_WEATHER_DEFAULT_H: i32 = 720;
pub const UWP_WEATHER_MIN_W: i32 = 520;
pub const UWP_WEATHER_MIN_H: i32 = 420;
pub const UWP_WEATHER_NAV_EXPANDED: i32 = 204;
pub const UWP_WEATHER_NAV_COMPACT: i32 = 52;
pub const UWP_WEATHER_HEADER_H: i32 = 52;

pub const UWP_WEATHER_HOURS_COUNT: usize = 24;
pub const UWP_WEATHER_HOURS_VISIBLE: usize = 8;
pub const UWP_WEATHER_DAYS_COUNT: usize = 7;
pub const UWP_WEATHER_MAX_CITIES: usize = 8;
pub const UWP_WEATHER_CATALOG_COUNT: usize = 8;
pub const UWP_WEATHER_MAX_HITS: usize = 80;

pub const UWP_WEATHER_MAP_ZOOM_MIN: i32 = 1;
pub const UWP_WEATHER_MAP_ZOOM_MAX: i32 = 8;
pub const UWP_WEATHER_MAP_ZOOM_DEF: i32 = 4;

// Win32 style flags for resource tables
const WS_VISIBLE: u32 = 0x1000_0000;
const WS_CHILD: u32 = 0x4000_0000;
const WS_TABSTOP: u32 = 0x0001_0000;
const WS_OVERLAPPEDWINDOW: u32 = 0x00CF_0000;
const BS_PUSHBUTTON: u32 = 0x0000_0000;
const BS_AUTOCHECKBOX: u32 = 0x0000_0003;
const SS_LEFT: u32 = 0x0000_0000;

const MF_STRING: u32 = 0x0000;
const MF_POPUP: u32 = 0x0010;
const MF_SEPARATOR: u32 = 0x0800;
const FVIRTKEY: u16 = 0x0001;
const FCONTROL: u16 = 0x0008;

// ---------------------------------------------------------------------------
// RecompDialogSpec / RecompMenuItem / RecompAccel resource tables
// ---------------------------------------------------------------------------

const CONTROLS_FORECAST: &[RecompControlSpec] = &[
    RecompControlSpec { id: ID_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: ID_PAGE_TITLE, class_name: "STATIC", text: "Forecast", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 112, y: 6, cx: 96, cy: 14 },
    RecompControlSpec { id: ID_HDR_CITY_LABEL, class_name: "STATIC", text: "Seattle, Washington, US", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 212, y: 6, cx: 140, cy: 14 },
    RecompControlSpec { id: ID_HDR_UNIT_F, class_name: "BUTTON", text: "F", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 410, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: ID_HDR_UNIT_C, class_name: "BUTTON", text: "C", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 434, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: ID_HDR_REFRESH, class_name: "BUTTON", text: "Refresh", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 460, y: 4, cx: 44, cy: 16 },
    RecompControlSpec { id: ID_CUR_TEMP_LABEL, class_name: "STATIC", text: "56 F", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 118, y: 34, cx: 80, cy: 26 },
    RecompControlSpec { id: ID_CUR_COND_LABEL, class_name: "STATIC", text: "Partly cloudy", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 204, y: 36, cx: 140, cy: 14 },
    RecompControlSpec { id: ID_CUR_FEELS_LABEL, class_name: "STATIC", text: "Feels like 54 F", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 204, y: 52, cx: 120, cy: 12 },
    RecompControlSpec { id: ID_CUR_HILO_LABEL, class_name: "STATIC", text: "H: 61 F  L: 47 F", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 118, y: 66, cx: 140, cy: 12 },
    RecompControlSpec { id: ID_ALERT_BANNER, class_name: "STATIC", text: "Wind Advisory until 8:00 PM", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 118, y: 82, cx: 240, cy: 14 },
    RecompControlSpec { id: ID_ALERT_DISMISS, class_name: "BUTTON", text: "Dismiss", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 370, y: 80, cx: 46, cy: 16 },
    RecompControlSpec { id: ID_HOURLY_PREV, class_name: "BUTTON", text: "<", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 454, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: ID_HOURLY_NEXT, class_name: "BUTTON", text: ">", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 480, y: 108, cx: 22, cy: 16 },
    RecompControlSpec { id: ID_METRIC_HUMIDITY, class_name: "STATIC", text: "Humidity: 74%", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 118, y: 244, cx: 92, cy: 16 },
    RecompControlSpec { id: ID_METRIC_WIND, class_name: "STATIC", text: "Wind: 9 mph SW", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 218, y: 244, cx: 92, cy: 16 },
    RecompControlSpec { id: ID_METRIC_UV, class_name: "STATIC", text: "UV: 3 (Moderate)", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 318, y: 244, cx: 92, cy: 16 },
    RecompControlSpec { id: ID_METRIC_PRESSURE, class_name: "STATIC", text: "Pressure: 30.08 inHg", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 418, y: 244, cx: 92, cy: 16 },
    RecompControlSpec { id: ID_METRIC_VISIBILITY, class_name: "STATIC", text: "Visibility: 10 mi", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 118, y: 268, cx: 92, cy: 16 },
    RecompControlSpec { id: ID_METRIC_DEWPOINT, class_name: "STATIC", text: "Dew point: 48 F", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 218, y: 268, cx: 92, cy: 16 },
    RecompControlSpec { id: ID_METRIC_AQI, class_name: "STATIC", text: "AQI: 28 (Good)", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 318, y: 268, cx: 92, cy: 16 },
    RecompControlSpec { id: ID_METRIC_SUN, class_name: "STATIC", text: "6:52 AM / 7:48 PM", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 418, y: 268, cx: 92, cy: 16 },
];

const CONTROLS_MAPS: &[RecompControlSpec] = &[
    RecompControlSpec { id: ID_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: ID_PAGE_TITLE, class_name: "STATIC", text: "Maps & Radar", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 112, y: 6, cx: 120, cy: 14 },
    RecompControlSpec { id: ID_MAP_LAYER_RADAR, class_name: "BUTTON", text: "Radar", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 118, y: 30, cx: 48, cy: 18 },
    RecompControlSpec { id: ID_MAP_LAYER_PRECIP, class_name: "BUTTON", text: "Precip", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 172, y: 30, cx: 48, cy: 18 },
    RecompControlSpec { id: ID_MAP_LAYER_TEMP, class_name: "BUTTON", text: "Temp", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 226, y: 30, cx: 48, cy: 18 },
    RecompControlSpec { id: ID_MAP_LAYER_WIND, class_name: "BUTTON", text: "Wind", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 280, y: 30, cx: 48, cy: 18 },
    RecompControlSpec { id: ID_MAP_LAYER_CLOUDS, class_name: "BUTTON", text: "Clouds", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 334, y: 30, cx: 48, cy: 18 },
    RecompControlSpec { id: ID_MAP_PLAY_PAUSE, class_name: "BUTTON", text: "Play", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 118, y: 300, cx: 48, cy: 18 },
    RecompControlSpec { id: ID_MAP_STATUS_LABEL, class_name: "STATIC", text: "Radar | Zoom 4x", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 174, y: 302, cx: 140, cy: 14 },
    RecompControlSpec { id: ID_MAP_ZOOM_OUT, class_name: "BUTTON", text: "-", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 420, y: 300, cx: 24, cy: 18 },
    RecompControlSpec { id: ID_MAP_ZOOM_RESET, class_name: "BUTTON", text: "Reset", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 448, y: 300, cx: 34, cy: 18 },
    RecompControlSpec { id: ID_MAP_ZOOM_IN, class_name: "BUTTON", text: "+", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 486, y: 300, cx: 24, cy: 18 },
];

const CONTROLS_HOURLY: &[RecompControlSpec] = &[
    RecompControlSpec { id: ID_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: ID_PAGE_TITLE, class_name: "STATIC", text: "Hourly", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 112, y: 6, cx: 120, cy: 14 },
    RecompControlSpec { id: ID_HR_METRIC_TEMP, class_name: "BUTTON", text: "Temperature", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 118, y: 30, cx: 64, cy: 18 },
    RecompControlSpec { id: ID_HR_METRIC_PRECIP, class_name: "BUTTON", text: "Precipitation", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 188, y: 30, cx: 64, cy: 18 },
    RecompControlSpec { id: ID_HR_METRIC_WIND, class_name: "BUTTON", text: "Wind", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 258, y: 30, cx: 48, cy: 18 },
    RecompControlSpec { id: ID_HR_PAGE_PREV, class_name: "BUTTON", text: "Prev", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 430, y: 30, cx: 36, cy: 18 },
    RecompControlSpec { id: ID_HR_PAGE_NEXT, class_name: "BUTTON", text: "Next", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 472, y: 30, cx: 36, cy: 18 },
];

const CONTROLS_HISTORICAL: &[RecompControlSpec] = &[
    RecompControlSpec { id: ID_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: ID_PAGE_TITLE, class_name: "STATIC", text: "Historical", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 112, y: 6, cx: 120, cy: 14 },
    RecompControlSpec { id: ID_HIST_MONTH_PREV, class_name: "BUTTON", text: "< Prev", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 118, y: 32, cx: 48, cy: 18 },
    RecompControlSpec { id: ID_HIST_MONTH_LABEL, class_name: "STATIC", text: "April", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 174, y: 35, cx: 80, cy: 14 },
    RecompControlSpec { id: ID_HIST_MONTH_NEXT, class_name: "BUTTON", text: "Next >", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 260, y: 32, cx: 48, cy: 18 },
];

const CONTROLS_LOCATIONS: &[RecompControlSpec] = &[
    RecompControlSpec { id: ID_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: ID_PAGE_TITLE, class_name: "STATIC", text: "Locations", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 112, y: 6, cx: 120, cy: 14 },
    RecompControlSpec { id: ID_LOC_ADD_NEXT, class_name: "BUTTON", text: "+ Add location", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 118, y: 32, cx: 84, cy: 18 },
];

const CONTROLS_SETTINGS: &[RecompControlSpec] = &[
    RecompControlSpec { id: ID_NAV_TOGGLE, class_name: "BUTTON", text: "=", style: WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON, ex_style: 0, x: 4, y: 4, cx: 20, cy: 16 },
    RecompControlSpec { id: ID_PAGE_TITLE, class_name: "STATIC", text: "Settings", style: WS_CHILD | WS_VISIBLE | SS_LEFT, ex_style: 0, x: 112, y: 6, cx: 120, cy: 14 },
    RecompControlSpec { id: ID_SET_UNIT_F, class_name: "BUTTON", text: "Fahrenheit (F)", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 118, y: 40, cx: 76, cy: 18 },
    RecompControlSpec { id: ID_SET_UNIT_C, class_name: "BUTTON", text: "Celsius (C)", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 200, y: 40, cx: 76, cy: 18 },
    RecompControlSpec { id: ID_SET_WIND_MPH, class_name: "BUTTON", text: "mph", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 118, y: 74, cx: 52, cy: 18 },
    RecompControlSpec { id: ID_SET_WIND_KMH, class_name: "BUTTON", text: "km/h", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 176, y: 74, cx: 52, cy: 18 },
    RecompControlSpec { id: ID_SET_WIND_MS, class_name: "BUTTON", text: "m/s", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 234, y: 74, cx: 52, cy: 18 },
    RecompControlSpec { id: ID_SET_PRESS_INHG, class_name: "BUTTON", text: "inHg", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 118, y: 108, cx: 70, cy: 18 },
    RecompControlSpec { id: ID_SET_PRESS_HPA, class_name: "BUTTON", text: "hPa", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 194, y: 108, cx: 70, cy: 18 },
    RecompControlSpec { id: ID_SET_THEME_DARK, class_name: "BUTTON", text: "Win11 Dark", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 118, y: 142, cx: 68, cy: 18 },
    RecompControlSpec { id: ID_SET_THEME_LIGHT, class_name: "BUTTON", text: "Win11 Light", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 192, y: 142, cx: 68, cy: 18 },
    RecompControlSpec { id: ID_SET_THEME_WIN10, class_name: "BUTTON", text: "Win10 Fluent", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON, ex_style: 0, x: 266, y: 142, cx: 68, cy: 18 },
    RecompControlSpec { id: ID_SET_AUTO_DETECT, class_name: "BUTTON", text: "Always detect my location", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 118, y: 174, cx: 140, cy: 16 },
    RecompControlSpec { id: ID_SET_ALERTS_TOGGLE, class_name: "BUTTON", text: "Show severe weather alerts", style: WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_AUTOCHECKBOX, ex_style: 0, x: 118, y: 198, cx: 140, cy: 16 },
];

pub const DIALOG_FORECAST: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WEATHER_FORECAST,
    title: "Weather",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 540,
    cy: 340,
    controls: CONTROLS_FORECAST,
};

pub const DIALOG_MAPS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WEATHER_MAPS,
    title: "Weather",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 540,
    cy: 340,
    controls: CONTROLS_MAPS,
};

pub const DIALOG_HOURLY: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WEATHER_HOURLY,
    title: "Weather",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 540,
    cy: 340,
    controls: CONTROLS_HOURLY,
};

pub const DIALOG_HISTORICAL: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WEATHER_HISTORICAL,
    title: "Weather",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 540,
    cy: 340,
    controls: CONTROLS_HISTORICAL,
};

pub const DIALOG_LOCATIONS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WEATHER_LOCATIONS,
    title: "Weather",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 540,
    cy: 340,
    controls: CONTROLS_LOCATIONS,
};

pub const DIALOG_SETTINGS: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_WEATHER_SETTINGS,
    title: "Weather",
    font_name: "Segoe UI",
    font_size: 9,
    style: WS_OVERLAPPEDWINDOW,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 540,
    cy: 340,
    controls: CONTROLS_SETTINGS,
};

pub const ALL_DIALOG_SPECS: &[&RecompDialogSpec] = &[
    &DIALOG_FORECAST,
    &DIALOG_MAPS,
    &DIALOG_HOURLY,
    &DIALOG_HISTORICAL,
    &DIALOG_LOCATIONS,
    &DIALOG_SETTINGS,
];

const NAV_SUBITEMS: &[RecompMenuItem] = &[
    RecompMenuItem { id: ID_NAV_FORECAST, flags: MF_STRING, text: "Forecast", children: &[] },
    RecompMenuItem { id: ID_NAV_MAPS, flags: MF_STRING, text: "Maps & Radar", children: &[] },
    RecompMenuItem { id: ID_NAV_HOURLY, flags: MF_STRING, text: "Hourly", children: &[] },
    RecompMenuItem { id: ID_NAV_HISTORICAL, flags: MF_STRING, text: "Historical", children: &[] },
    RecompMenuItem { id: ID_NAV_LOCATIONS, flags: MF_STRING, text: "Locations", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: ID_NAV_SETTINGS, flags: MF_STRING, text: "Settings", children: &[] },
];

pub const MENU_NAV_SIDEBAR: &[RecompMenuItem] = &[RecompMenuItem {
    id: ID_NAV_TOGGLE,
    flags: MF_POPUP,
    text: "Navigation",
    children: NAV_SUBITEMS,
}];

pub const MENU_WEATHER_CONTEXT: &[RecompMenuItem] = &[
    RecompMenuItem { id: ID_HDR_REFRESH, flags: MF_STRING, text: "Refresh forecast", children: &[] },
    RecompMenuItem { id: ID_HDR_UNIT_F, flags: MF_STRING, text: "Use Fahrenheit", children: &[] },
    RecompMenuItem { id: ID_HDR_UNIT_C, flags: MF_STRING, text: "Use Celsius", children: &[] },
    RecompMenuItem { id: 0, flags: MF_SEPARATOR, text: "", children: &[] },
    RecompMenuItem { id: ID_LOC_ADD_NEXT, flags: MF_STRING, text: "Add location", children: &[] },
];

pub const ALL_MENU_TREES: &[&[RecompMenuItem]] = &[MENU_NAV_SIDEBAR, MENU_WEATHER_CONTEXT];

pub const UWP_WEATHER_ACCELERATORS: &[RecompAccel] = &[
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_1 as u16, cmd: ID_NAV_FORECAST as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_2 as u16, cmd: ID_NAV_MAPS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_3 as u16, cmd: ID_NAV_HOURLY as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_4 as u16, cmd: ID_NAV_HISTORICAL as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_5 as u16, cmd: ID_NAV_LOCATIONS as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_6 as u16, cmd: ID_NAV_SETTINGS as u16 },
    RecompAccel { virt: FVIRTKEY, key: UWP_VK_F5 as u16, cmd: ID_HDR_REFRESH as u16 },
    RecompAccel { virt: FVIRTKEY | FCONTROL, key: UWP_VK_R as u16, cmd: ID_HDR_REFRESH as u16 },
    RecompAccel { virt: FVIRTKEY, key: UWP_VK_ESCAPE as u16, cmd: ID_ALERT_DISMISS as u16 },
];

// ---------------------------------------------------------------------------
// Enums and data structures (1:1 with uwp_weather.c)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum WeatherPage {
    Forecast = 0,
    Maps = 1,
    Hourly = 2,
    Historical = 3,
    Locations = 4,
    Settings = 5,
}

impl WeatherPage {
    pub const fn title(self) -> &'static str {
        match self {
            Self::Forecast => "Forecast",
            Self::Maps => "Maps & Radar",
            Self::Hourly => "Hourly",
            Self::Historical => "Historical",
            Self::Locations => "Locations",
            Self::Settings => "Settings",
        }
    }

    pub const fn nav_id(self) -> u32 {
        match self {
            Self::Forecast => ID_NAV_FORECAST,
            Self::Maps => ID_NAV_MAPS,
            Self::Hourly => ID_NAV_HOURLY,
            Self::Historical => ID_NAV_HISTORICAL,
            Self::Locations => ID_NAV_LOCATIONS,
            Self::Settings => ID_NAV_SETTINGS,
        }
    }

    pub const fn dialog_spec(self) -> &'static RecompDialogSpec {
        match self {
            Self::Forecast => &DIALOG_FORECAST,
            Self::Maps => &DIALOG_MAPS,
            Self::Hourly => &DIALOG_HOURLY,
            Self::Historical => &DIALOG_HISTORICAL,
            Self::Locations => &DIALOG_LOCATIONS,
            Self::Settings => &DIALOG_SETTINGS,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum WeatherTheme {
    Win11Dark = 0,
    Win11Light = 1,
    Win10Light = 2,
}

impl WeatherTheme {
    pub const fn theme_era(self) -> ThemeEra {
        match self {
            Self::Win11Dark | Self::Win11Light => ThemeEra::Win11WinUi3,
            Self::Win10Light => ThemeEra::Win10Fluent,
        }
    }

    pub const fn is_dark(self) -> bool {
        matches!(self, Self::Win11Dark)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TempUnit {
    Fahrenheit = 0,
    Celsius = 1,
}

impl TempUnit {
    pub const fn suffix(self) -> &'static str {
        match self {
            Self::Fahrenheit => "F",
            Self::Celsius => "C",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum WindUnit {
    Mph = 0,
    Kmh = 1,
    Ms = 2,
}

impl WindUnit {
    pub const fn suffix(self) -> &'static str {
        match self {
            Self::Mph => "mph",
            Self::Kmh => "km/h",
            Self::Ms => "m/s",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PressureUnit {
    InHg = 0,
    HPa = 1,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum WeatherCondition {
    Sunny = 0,
    PartlyCloudy = 1,
    Cloudy = 2,
    Rain = 3,
    Thunderstorm = 4,
    Snow = 5,
    Fog = 6,
    ClearNight = 7,
}

impl WeatherCondition {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Sunny => "Sunny",
            Self::PartlyCloudy => "Partly cloudy",
            Self::Cloudy => "Mostly cloudy",
            Self::Rain => "Light rain",
            Self::Thunderstorm => "Thunderstorms",
            Self::Snow => "Light snow",
            Self::Fog => "Foggy",
            Self::ClearNight => "Clear",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MapLayer {
    Precip = 0,
    Temp = 1,
    Wind = 2,
    Clouds = 3,
    Radar = 4,
}

impl MapLayer {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Precip => "Precipitation",
            Self::Temp => "Temperature",
            Self::Wind => "Wind",
            Self::Clouds => "Clouds",
            Self::Radar => "Radar",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum HourlyMetric {
    Temp = 0,
    Precip = 1,
    Wind = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UwpWeatherRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl UwpWeatherRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }

    pub const fn to_theme_rect(self) -> ThemeRect {
        ThemeRect::new(self.x, self.y, self.w, self.h)
    }

    pub const fn to_px_rect(self) -> PxRect {
        PxRect {
            x: self.x,
            y: self.y,
            w: self.w,
            h: self.h,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UwpWeatherHitRegion {
    pub control_id: u32,
    pub rect: UwpWeatherRect,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UwpWeatherLayout {
    pub width: i32,
    pub height: i32,
    pub sidebar: UwpWeatherRect,
    pub header: UwpWeatherRect,
    pub content: UwpWeatherRect,
    pub current_card: UwpWeatherRect,
    pub hourly_strip: UwpWeatherRect,
    pub forecast_strip: UwpWeatherRect,
    pub metrics_grid: UwpWeatherRect,
    pub hits: Vec<UwpWeatherHitRegion>,
}

impl UwpWeatherLayout {
    fn add_hit(&mut self, control_id: u32, x: i32, y: i32, w: i32, h: i32) {
        if self.hits.len() >= UWP_WEATHER_MAX_HITS || w <= 0 || h <= 0 {
            return;
        }
        self.hits.push(UwpWeatherHitRegion {
            control_id,
            rect: UwpWeatherRect::new(x, y, w, h),
        });
    }

    pub fn hit_test(&self, x: i32, y: i32) -> u32 {
        for r in self.hits.iter().rev() {
            if r.rect.contains(x, y) {
                return r.control_id;
            }
        }
        0
    }

    pub fn hit_rect(&self, control_id: u32) -> Option<UwpWeatherRect> {
        self.hits
            .iter()
            .rev()
            .find(|r| r.control_id == control_id)
            .map(|r| r.rect)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WeatherHour {
    pub hour_24: u8,
    pub temp_f: i16,
    pub precip_pct: u8,
    pub humidity_pct: u8,
    pub wind_mph: u8,
    pub uv_index: u8,
    pub cond: WeatherCondition,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WeatherDay {
    pub label: String,
    pub high_f: i16,
    pub low_f: i16,
    pub precip_pct: u8,
    pub humidity_pct: u8,
    pub wind_mph: u8,
    pub uv_max: u8,
    pub cond: WeatherCondition,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WeatherCity {
    pub id: u32,
    pub name: String,
    pub region: String,
    pub current_temp_f: i16,
    pub feels_like_f: i16,
    pub high_f: i16,
    pub low_f: i16,
    pub cond: WeatherCondition,
    pub humidity_pct: u8,
    pub wind_mph: u8,
    pub wind_dir: String,
    pub uv_index: u8,
    pub pressure_inhg_x100: u16,
    pub visibility_mi: u8,
    pub dew_point_f: i16,
    pub aqi: u16,
    pub sunrise: String,
    pub sunset: String,
    pub has_alert: bool,
    pub alert_title: String,
    pub pinned: bool,
    pub hourly: [WeatherHour; UWP_WEATHER_HOURS_COUNT],
    pub days: [WeatherDay; UWP_WEATHER_DAYS_COUNT],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WeatherSettings {
    pub temp_unit: TempUnit,
    pub wind_unit: WindUnit,
    pub pressure_unit: PressureUnit,
    pub theme: WeatherTheme,
    pub auto_detect_location: bool,
    pub severe_alerts_enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UwpWeatherApp {
    pub width: i32,
    pub height: i32,
    pub sidebar_expanded: bool,
    pub closed: bool,
    pub page: WeatherPage,

    pub cities: Vec<WeatherCity>,
    pub active_city: usize,
    pub next_catalog_idx: usize,

    pub hourly_scroll: usize,
    pub selected_hour: usize,
    pub selected_day: usize,
    pub alert_dismissed: bool,

    pub map_layer: MapLayer,
    pub map_zoom: i32,
    pub map_playing: bool,
    pub map_frame: u32,

    pub hourly_metric: HourlyMetric,
    pub hist_month: usize,

    pub refresh_count: u32,
    pub mins_since_update: u32,
    pub tick_ms: u64,

    pub settings: WeatherSettings,
    pub location_search: String,
    pub location_search_focused: bool,
    pub hovered_id: u32,
    pub account_name: &'static str,
    pub account_email: &'static str,
}

// ---------------------------------------------------------------------------
// Conversion and formatting helpers (1:1 with uwp_weather.c)
// ---------------------------------------------------------------------------

pub const fn temp_convert(temp_f: i16, unit: TempUnit) -> i32 {
    match unit {
        TempUnit::Fahrenheit => temp_f as i32,
        TempUnit::Celsius => {
            let num = (temp_f as i32 - 32) * 5;
            if num >= 0 {
                (num + 4) / 9
            } else {
                (num - 4) / 9
            }
        }
    }
}

pub const fn wind_convert(mph: u8, unit: WindUnit) -> u32 {
    match unit {
        WindUnit::Mph => mph as u32,
        WindUnit::Kmh => ((mph as u32) * 1609 + 500) / 1000,
        WindUnit::Ms => ((mph as u32) * 447 + 500) / 1000,
    }
}

pub const fn pressure_hpa(inhg_x100: u16) -> u32 {
    ((inhg_x100 as u32) * 3386 + 5000) / 10000
}

pub const fn uv_label(uv: u8) -> &'static str {
    if uv <= 2 {
        "Low"
    } else if uv <= 5 {
        "Moderate"
    } else if uv <= 7 {
        "High"
    } else if uv <= 10 {
        "Very High"
    } else {
        "Extreme"
    }
}

pub const fn aqi_label(aqi: u16) -> &'static str {
    if aqi <= 50 {
        "Good"
    } else if aqi <= 100 {
        "Moderate"
    } else if aqi <= 150 {
        "Sensitive"
    } else if aqi <= 200 {
        "Unhealthy"
    } else {
        "Hazardous"
    }
}

pub const fn month_name(month: usize) -> &'static str {
    const MONTHS: [&str; 12] = [
        "January", "February", "March", "April",
        "May", "June", "July", "August",
        "September", "October", "November", "December",
    ];
    MONTHS[month % 12]
}

pub fn format_hour_12(hour_24: u8) -> String {
    let h = hour_24 % 24;
    match h {
        0 => "12 AM".to_string(),
        1..=11 => format!("{h} AM"),
        12 => "12 PM".to_string(),
        _ => format!("{} PM", h - 12),
    }
}

pub fn format_pressure(inhg_x100: u16, unit: PressureUnit) -> String {
    match unit {
        PressureUnit::InHg => format!("{}.{:02} inHg", inhg_x100 / 100, inhg_x100 % 100),
        PressureUnit::HPa => format!("{} hPa", pressure_hpa(inhg_x100)),
    }
}

// ---------------------------------------------------------------------------
// Seeded city catalog (1:1 with g_city_catalog in uwp_weather.c)
// ---------------------------------------------------------------------------

struct CitySeed {
    id: u32,
    name: &'static str,
    region: &'static str,
    temp_f: i16,
    feels_f: i16,
    high_f: i16,
    low_f: i16,
    cond: WeatherCondition,
    humidity: u8,
    wind_mph: u8,
    wind_dir: &'static str,
    uv: u8,
    pressure_x100: u16,
    visibility_mi: u8,
    dew_point_f: i16,
    aqi: u16,
    sunrise: &'static str,
    sunset: &'static str,
    has_alert: bool,
    alert_title: &'static str,
}

const CITY_CATALOG: [CitySeed; UWP_WEATHER_CATALOG_COUNT] = [
    CitySeed {
        id: 1, name: "Seattle", region: "Washington, US",
        temp_f: 56, feels_f: 54, high_f: 61, low_f: 47, cond: WeatherCondition::PartlyCloudy,
        humidity: 74, wind_mph: 9, wind_dir: "SW", uv: 3, pressure_x100: 3008, visibility_mi: 10,
        dew_point_f: 48, aqi: 28, sunrise: "6:52 AM", sunset: "7:48 PM",
        has_alert: true, alert_title: "Wind Advisory until 8:00 PM",
    },
    CitySeed {
        id: 2, name: "New York", region: "New York, US",
        temp_f: 72, feels_f: 74, high_f: 77, low_f: 62, cond: WeatherCondition::Sunny,
        humidity: 52, wind_mph: 11, wind_dir: "NW", uv: 7, pressure_x100: 3015, visibility_mi: 10,
        dew_point_f: 53, aqi: 42, sunrise: "6:24 AM", sunset: "7:32 PM",
        has_alert: false, alert_title: "",
    },
    CitySeed {
        id: 3, name: "London", region: "United Kingdom",
        temp_f: 59, feels_f: 57, high_f: 63, low_f: 50, cond: WeatherCondition::Rain,
        humidity: 82, wind_mph: 14, wind_dir: "W", uv: 2, pressure_x100: 2984, visibility_mi: 6,
        dew_point_f: 53, aqi: 31, sunrise: "6:18 AM", sunset: "7:44 PM",
        has_alert: true, alert_title: "Yellow Rain Warning",
    },
    CitySeed {
        id: 4, name: "Tokyo", region: "Japan",
        temp_f: 68, feels_f: 69, high_f: 73, low_f: 58, cond: WeatherCondition::Cloudy,
        humidity: 64, wind_mph: 8, wind_dir: "SE", uv: 5, pressure_x100: 3002, visibility_mi: 9,
        dew_point_f: 55, aqi: 48, sunrise: "5:31 AM", sunset: "6:12 PM",
        has_alert: false, alert_title: "",
    },
    CitySeed {
        id: 5, name: "San Francisco", region: "California, US",
        temp_f: 63, feels_f: 62, high_f: 67, low_f: 53, cond: WeatherCondition::Fog,
        humidity: 79, wind_mph: 13, wind_dir: "W", uv: 4, pressure_x100: 3011, visibility_mi: 5,
        dew_point_f: 56, aqi: 24, sunrise: "6:48 AM", sunset: "7:39 PM",
        has_alert: false, alert_title: "",
    },
    CitySeed {
        id: 6, name: "Austin", region: "Texas, US",
        temp_f: 88, feels_f: 92, high_f: 93, low_f: 71, cond: WeatherCondition::Sunny,
        humidity: 46, wind_mph: 10, wind_dir: "S", uv: 9, pressure_x100: 2996, visibility_mi: 10,
        dew_point_f: 65, aqi: 58, sunrise: "7:05 AM", sunset: "7:55 PM",
        has_alert: true, alert_title: "Heat Advisory in effect",
    },
    CitySeed {
        id: 7, name: "Reykjavik", region: "Iceland",
        temp_f: 38, feels_f: 31, high_f: 41, low_f: 30, cond: WeatherCondition::Snow,
        humidity: 86, wind_mph: 18, wind_dir: "NE", uv: 1, pressure_x100: 2948, visibility_mi: 4,
        dew_point_f: 34, aqi: 14, sunrise: "8:12 AM", sunset: "6:05 PM",
        has_alert: true, alert_title: "Winter Weather Advisory",
    },
    CitySeed {
        id: 8, name: "Sydney", region: "Australia",
        temp_f: 75, feels_f: 76, high_f: 79, low_f: 64, cond: WeatherCondition::PartlyCloudy,
        humidity: 58, wind_mph: 12, wind_dir: "E", uv: 8, pressure_x100: 3019, visibility_mi: 10,
        dew_point_f: 59, aqi: 21, sunrise: "6:36 AM", sunset: "6:04 PM",
        has_alert: false, alert_title: "",
    },
];

fn populate_city_from_seed(seed: &CitySeed, pinned: bool) -> WeatherCity {
    const DAY_NAMES: [&str; UWP_WEATHER_DAYS_COUNT] = [
        "Today", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun",
    ];
    const HOUR_DELTA: [i16; UWP_WEATHER_HOURS_COUNT] = [
        0, 1, 2, 3, 4, 4, 3, 2, 1, 0, -2, -4,
        -5, -6, -7, -8, -8, -7, -6, -5, -3, -2, -1, 0,
    ];
    const DAY_HI_DELTA: [i16; UWP_WEATHER_DAYS_COUNT] = [0, 2, -3, -1, 4, 3, -2];
    const DAY_LO_DELTA: [i16; UWP_WEATHER_DAYS_COUNT] = [0, 1, -2, -1, 2, 2, -1];

    let hourly = std::array::from_fn(|i| {
        let hour_24 = ((12 + i) % 24) as u8;
        let temp_f = seed.temp_f + HOUR_DELTA[i];
        let base_precip: u32 = if matches!(
            seed.cond,
            WeatherCondition::Rain | WeatherCondition::Snow | WeatherCondition::Thunderstorm
        ) {
            65
        } else {
            15
        };
        let precip_pct = ((base_precip + ((i as u32) * 7) % 30) % 100) as u8;
        let hum = (seed.humidity as u32) + ((i as u32) % 5) * 2;
        let humidity_pct = hum.min(100) as u8;
        let wind_mph = seed.wind_mph + (i % 4) as u8;
        let uv_index = if (8..=17).contains(&hour_24) {
            let dist = hour_24.abs_diff(13);
            if seed.uv > dist {
                seed.uv - dist
            } else {
                1
            }
        } else {
            0
        };
        let cond = if hour_24 >= 20 || hour_24 <= 5 {
            if seed.cond == WeatherCondition::Sunny {
                WeatherCondition::ClearNight
            } else {
                seed.cond
            }
        } else {
            seed.cond
        };
        WeatherHour {
            hour_24,
            temp_f,
            precip_pct,
            humidity_pct,
            wind_mph,
            uv_index,
            cond,
        }
    });

    let days = std::array::from_fn(|d| {
        let base_p: u32 = if matches!(seed.cond, WeatherCondition::Rain | WeatherCondition::Snow) {
            60
        } else {
            10
        };
        let precip_pct = ((base_p + (d as u32) * 11) % 95) as u8;
        let humidity_pct = (((seed.humidity as u32) + (d as u32) * 3) % 98) as u8;
        let wind_mph = seed.wind_mph + (d % 4) as u8;
        let cond = if d == 0 {
            seed.cond
        } else if precip_pct >= 55 {
            if seed.cond == WeatherCondition::Snow {
                WeatherCondition::Snow
            } else {
                WeatherCondition::Rain
            }
        } else if precip_pct >= 30 {
            WeatherCondition::PartlyCloudy
        } else {
            WeatherCondition::Sunny
        };
        WeatherDay {
            label: DAY_NAMES[d].to_string(),
            high_f: seed.high_f + DAY_HI_DELTA[d],
            low_f: seed.low_f + DAY_LO_DELTA[d],
            precip_pct,
            humidity_pct,
            wind_mph,
            uv_max: seed.uv,
            cond,
        }
    });

    WeatherCity {
        id: seed.id,
        name: seed.name.to_string(),
        region: seed.region.to_string(),
        current_temp_f: seed.temp_f,
        feels_like_f: seed.feels_f,
        high_f: seed.high_f,
        low_f: seed.low_f,
        cond: seed.cond,
        humidity_pct: seed.humidity,
        wind_mph: seed.wind_mph,
        wind_dir: seed.wind_dir.to_string(),
        uv_index: seed.uv,
        pressure_inhg_x100: seed.pressure_x100,
        visibility_mi: seed.visibility_mi,
        dew_point_f: seed.dew_point_f,
        aqi: seed.aqi,
        sunrise: seed.sunrise.to_string(),
        sunset: seed.sunset.to_string(),
        has_alert: seed.has_alert,
        alert_title: seed.alert_title.to_string(),
        pinned,
        hourly,
        days,
    }
}

impl Default for UwpWeatherApp {
    fn default() -> Self {
        Self::new()
    }
}

impl UwpWeatherApp {
    pub fn new() -> Self {
        let mut cities = Vec::with_capacity(UWP_WEATHER_MAX_CITIES);
        for (i, seed) in CITY_CATALOG.iter().take(4).enumerate() {
            cities.push(populate_city_from_seed(seed, i == 0));
        }
        Self {
            width: UWP_WEATHER_DEFAULT_W,
            height: UWP_WEATHER_DEFAULT_H,
            sidebar_expanded: true,
            closed: false,
            page: WeatherPage::Forecast,
            cities,
            active_city: 0,
            next_catalog_idx: 4,
            hourly_scroll: 0,
            selected_hour: 0,
            selected_day: 0,
            alert_dismissed: false,
            map_layer: MapLayer::Radar,
            map_zoom: UWP_WEATHER_MAP_ZOOM_DEF,
            map_playing: false,
            map_frame: 0,
            hourly_metric: HourlyMetric::Temp,
            hist_month: 3,
            refresh_count: 1,
            mins_since_update: 0,
            tick_ms: 0,
            settings: WeatherSettings {
                temp_unit: TempUnit::Fahrenheit,
                wind_unit: WindUnit::Mph,
                pressure_unit: PressureUnit::InHg,
                theme: WeatherTheme::Win11Dark,
                auto_detect_location: true,
                severe_alerts_enabled: true,
            },
            location_search: String::new(),
            location_search_focused: false,
            hovered_id: 0,
            account_name: "Darcy Reed",
            account_email: "darcy.reed@vibeos.local",
        }
    }

    pub fn filtered_city_indices(&self) -> Vec<usize> {
        let q = self.location_search.trim().to_ascii_lowercase();
        if q.is_empty() {
            return (0..self.cities.len()).collect();
        }
        self.cities
            .iter()
            .enumerate()
            .filter(|(_, c)| {
                c.name.to_ascii_lowercase().contains(&q)
                    || c.region.to_ascii_lowercase().contains(&q)
            })
            .map(|(i, _)| i)
            .collect()
    }

    pub fn current_city(&self) -> &WeatherCity {
        &self.cities[self.active_city.min(self.cities.len().saturating_sub(1))]
    }

    // -----------------------------------------------------------------------
    // Layout geometry (1:1 with uwp_weather_compute_layout)
    // -----------------------------------------------------------------------

    pub fn compute_layout(&self) -> UwpWeatherLayout {
        let w = self.width.max(UWP_WEATHER_MIN_W);
        let h = self.height.max(UWP_WEATHER_MIN_H);
        let nav_w = if self.sidebar_expanded && w >= 680 {
            UWP_WEATHER_NAV_EXPANDED
        } else {
            UWP_WEATHER_NAV_COMPACT
        };

        let sidebar = UwpWeatherRect::new(0, 0, nav_w, h);
        let header = UwpWeatherRect::new(nav_w, 0, w - nav_w, UWP_WEATHER_HEADER_H);
        let content = UwpWeatherRect::new(nav_w, UWP_WEATHER_HEADER_H, w - nav_w, h - UWP_WEATHER_HEADER_H);

        let mut out = UwpWeatherLayout {
            width: w,
            height: h,
            sidebar,
            header,
            content,
            current_card: UwpWeatherRect::new(0, 0, 0, 0),
            hourly_strip: UwpWeatherRect::new(0, 0, 0, 0),
            forecast_strip: UwpWeatherRect::new(0, 0, 0, 0),
            metrics_grid: UwpWeatherRect::new(0, 0, 0, 0),
            hits: Vec::with_capacity(UWP_WEATHER_MAX_HITS),
        };

        // Sidebar hit regions
        out.add_hit(ID_NAV_TOGGLE, 8, 10, 36, 32);
        const NAV_IDS: [u32; 5] = [
            ID_NAV_FORECAST,
            ID_NAV_MAPS,
            ID_NAV_HOURLY,
            ID_NAV_HISTORICAL,
            ID_NAV_LOCATIONS,
        ];
        for (i, &id) in NAV_IDS.iter().enumerate() {
            out.add_hit(id, 6, 56 + (i as i32) * 44, nav_w - 12, 38);
        }
        out.add_hit(ID_NAV_SETTINGS, 6, h - 50, nav_w - 12, 38);

        // Header hit regions
        let hx = out.header.x;
        let hr_right = hx + out.header.w - 16;
        out.add_hit(ID_HDR_LOC_PREV, hx + 16, 12, 28, 28);
        out.add_hit(ID_HDR_LOC_NEXT, hx + 48, 12, 28, 28);
        out.add_hit(ID_HDR_REFRESH, hr_right - 76, 12, 76, 28);
        out.add_hit(ID_HDR_UNIT_C, hr_right - 114, 12, 32, 28);
        out.add_hit(ID_HDR_UNIT_F, hr_right - 150, 12, 32, 28);
        out.add_hit(ID_HDR_LOC_PIN, hr_right - 208, 12, 52, 28);

        let cx = out.content.x + 16;
        let cy = out.content.y + 12;
        let cw = out.content.w - 32;

        match self.page {
            WeatherPage::Forecast => {
                let cur_h = 152;
                out.current_card = UwpWeatherRect::new(cx, cy, cw, cur_h);

                if !self.cities.is_empty()
                    && self.current_city().has_alert
                    && self.settings.severe_alerts_enabled
                    && !self.alert_dismissed
                {
                    out.add_hit(ID_ALERT_DISMISS, cx + cw - 86, cy + cur_h - 34, 74, 24);
                }

                // Hourly strip
                let hy = cy + cur_h + 12;
                let hh = 114;
                out.hourly_strip = UwpWeatherRect::new(cx, hy, cw, hh);
                out.add_hit(ID_HOURLY_PREV, cx + cw - 68, hy + 6, 28, 24);
                out.add_hit(ID_HOURLY_NEXT, cx + cw - 36, hy + 6, 28, 24);

                let slot_gap = 6;
                let inner_w = cw - 16;
                let slot_w = ((inner_w - slot_gap * 7) / 8).max(36);
                for i in 0..UWP_WEATHER_HOURS_VISIBLE {
                    let sx = cx + 8 + (i as i32) * (slot_w + slot_gap);
                    out.add_hit(ID_HOURLY_SLOT_BASE + i as u32, sx, hy + 34, slot_w, hh - 42);
                }

                // 7-day forecast strip
                let fy = hy + hh + 12;
                let fh = 128;
                out.forecast_strip = UwpWeatherRect::new(cx, fy, cw, fh);

                let day_gap = 6;
                let day_w = ((inner_w - day_gap * 6) / 7).max(44);
                for d in 0..UWP_WEATHER_DAYS_COUNT {
                    let dx = cx + 8 + (d as i32) * (day_w + day_gap);
                    out.add_hit(ID_DAY_CARD_BASE + d as u32, dx, fy + 32, day_w, fh - 40);
                }

                // Metrics grid (2x4)
                let my = fy + fh + 12;
                let mh = (h - my - 12).max(120);
                out.metrics_grid = UwpWeatherRect::new(cx, my, cw, mh);

                let mgap = 8;
                let cell_w = (cw - mgap * 3) / 4;
                let cell_h = (mh - mgap) / 2;
                const METRIC_IDS: [u32; 8] = [
                    ID_METRIC_HUMIDITY,
                    ID_METRIC_WIND,
                    ID_METRIC_UV,
                    ID_METRIC_PRESSURE,
                    ID_METRIC_VISIBILITY,
                    ID_METRIC_DEWPOINT,
                    ID_METRIC_AQI,
                    ID_METRIC_SUN,
                ];
                for (idx, &mid) in METRIC_IDS.iter().enumerate() {
                    let col = (idx % 4) as i32;
                    let row = (idx / 4) as i32;
                    out.add_hit(
                        mid,
                        cx + col * (cell_w + mgap),
                        my + row * (cell_h + mgap),
                        cell_w,
                        cell_h,
                    );
                }
            }
            WeatherPage::Maps => {
                const LAYER_IDS: [u32; 5] = [
                    ID_MAP_LAYER_RADAR,
                    ID_MAP_LAYER_PRECIP,
                    ID_MAP_LAYER_TEMP,
                    ID_MAP_LAYER_WIND,
                    ID_MAP_LAYER_CLOUDS,
                ];
                for (i, &lid) in LAYER_IDS.iter().enumerate() {
                    out.add_hit(lid, cx + (i as i32) * 98, cy, 90, 32);
                }
                let by = h - 52;
                out.add_hit(ID_MAP_PLAY_PAUSE, cx, by, 84, 32);
                out.add_hit(ID_MAP_ZOOM_OUT, cx + cw - 140, by, 38, 32);
                out.add_hit(ID_MAP_ZOOM_RESET, cx + cw - 96, by, 52, 32);
                out.add_hit(ID_MAP_ZOOM_IN, cx + cw - 38, by, 38, 32);
            }
            WeatherPage::Hourly => {
                out.add_hit(ID_HR_METRIC_TEMP, cx, cy, 108, 32);
                out.add_hit(ID_HR_METRIC_PRECIP, cx + 116, cy, 108, 32);
                out.add_hit(ID_HR_METRIC_WIND, cx + 232, cy, 108, 32);
                out.add_hit(ID_HR_PAGE_PREV, cx + cw - 120, cy, 56, 32);
                out.add_hit(ID_HR_PAGE_NEXT, cx + cw - 56, cy, 56, 32);
            }
            WeatherPage::Historical => {
                out.add_hit(ID_HIST_MONTH_PREV, cx, cy, 80, 32);
                out.add_hit(ID_HIST_MONTH_NEXT, cx + 220, cy, 80, 32);
            }
            WeatherPage::Locations => {
                out.add_hit(ID_LOC_ADD_NEXT, cx, cy, 136, 34);
                let search_x = cx + 148;
                let search_w = (cw - 148).max(120);
                out.add_hit(ID_LOC_SEARCH_BOX, search_x, cy, search_w, 34);
                if !self.location_search.is_empty() {
                    out.add_hit(ID_LOC_SEARCH_CLEAR, search_x + search_w - 28, cy + 5, 24, 24);
                }
                for (row_idx, city_idx) in self.filtered_city_indices().into_iter().enumerate() {
                    let ry = cy + 48 + (row_idx as i32) * 64;
                    out.add_hit(ID_LOC_SELECT_BASE + city_idx as u32, cx, ry, cw - 156, 56);
                    out.add_hit(ID_LOC_PIN_BASE + city_idx as u32, cx + cw - 148, ry + 12, 66, 32);
                    out.add_hit(ID_LOC_REMOVE_BASE + city_idx as u32, cx + cw - 74, ry + 12, 66, 32);
                }
            }
            WeatherPage::Settings => {
                out.add_hit(ID_SET_UNIT_F, cx, cy + 28, 120, 34);
                out.add_hit(ID_SET_UNIT_C, cx + 130, cy + 28, 120, 34);

                out.add_hit(ID_SET_WIND_MPH, cx, cy + 96, 92, 34);
                out.add_hit(ID_SET_WIND_KMH, cx + 100, cy + 96, 92, 34);
                out.add_hit(ID_SET_WIND_MS, cx + 200, cy + 96, 92, 34);

                out.add_hit(ID_SET_PRESS_INHG, cx, cy + 164, 120, 34);
                out.add_hit(ID_SET_PRESS_HPA, cx + 130, cy + 164, 120, 34);

                out.add_hit(ID_SET_THEME_DARK, cx, cy + 232, 110, 34);
                out.add_hit(ID_SET_THEME_LIGHT, cx + 118, cy + 232, 110, 34);
                out.add_hit(ID_SET_THEME_WIN10, cx + 236, cy + 232, 110, 34);

                out.add_hit(ID_SET_AUTO_DETECT, cx, cy + 292, 260, 28);
                out.add_hit(ID_SET_ALERTS_TOGGLE, cx, cy + 328, 260, 28);
            }
        }

        out
    }

    // -----------------------------------------------------------------------
    // State transitions (1:1 with uwp_weather.c)
    // -----------------------------------------------------------------------

    fn select_city(&mut self, idx: usize) {
        if self.cities.is_empty() || idx >= self.cities.len() {
            return;
        }
        self.active_city = idx;
        self.selected_day = 0;
        self.selected_hour = 0;
        self.hourly_scroll = 0;
        self.alert_dismissed = false;
    }

    fn pin_city(&mut self, idx: usize) {
        if idx >= self.cities.len() {
            return;
        }
        for (i, city) in self.cities.iter_mut().enumerate() {
            city.pinned = i == idx;
        }
    }

    fn add_next_city(&mut self) -> bool {
        if self.cities.len() >= UWP_WEATHER_MAX_CITIES {
            return false;
        }
        for tries in 0..UWP_WEATHER_CATALOG_COUNT {
            let cat_idx = (self.next_catalog_idx + tries) % UWP_WEATHER_CATALOG_COUNT;
            let seed = &CITY_CATALOG[cat_idx];
            if !self.cities.iter().any(|c| c.id == seed.id) {
                self.cities.push(populate_city_from_seed(seed, false));
                self.next_catalog_idx = (cat_idx + 1) % UWP_WEATHER_CATALOG_COUNT;
                return true;
            }
        }
        false
    }

    fn remove_city(&mut self, idx: usize) -> bool {
        if self.cities.len() <= 1 || idx >= self.cities.len() {
            return false;
        }
        let was_pinned = self.cities[idx].pinned;
        self.cities.remove(idx);
        if self.active_city >= self.cities.len() {
            self.active_city = self.cities.len() - 1;
        }
        if was_pinned && !self.cities.is_empty() {
            self.cities[0].pinned = true;
        }
        true
    }

    pub fn dispatch_command(&mut self, cmd_id: u32) -> bool {
        match cmd_id {
            ID_NAV_TOGGLE => {
                self.sidebar_expanded = !self.sidebar_expanded;
                true
            }
            ID_NAV_FORECAST => {
                self.page = WeatherPage::Forecast;
                true
            }
            ID_NAV_MAPS => {
                self.page = WeatherPage::Maps;
                true
            }
            ID_NAV_HOURLY => {
                self.page = WeatherPage::Hourly;
                true
            }
            ID_NAV_HISTORICAL => {
                self.page = WeatherPage::Historical;
                true
            }
            ID_NAV_LOCATIONS => {
                self.page = WeatherPage::Locations;
                true
            }
            ID_NAV_SETTINGS => {
                self.page = WeatherPage::Settings;
                true
            }

            ID_HDR_LOC_PREV => {
                if self.cities.len() > 1 {
                    let next = (self.active_city + self.cities.len() - 1) % self.cities.len();
                    self.select_city(next);
                }
                true
            }
            ID_HDR_LOC_NEXT => {
                if self.cities.len() > 1 {
                    let next = (self.active_city + 1) % self.cities.len();
                    self.select_city(next);
                }
                true
            }
            ID_HDR_LOC_PIN => {
                self.pin_city(self.active_city);
                true
            }
            ID_HDR_UNIT_F | ID_SET_UNIT_F => {
                self.settings.temp_unit = TempUnit::Fahrenheit;
                true
            }
            ID_HDR_UNIT_C | ID_SET_UNIT_C => {
                self.settings.temp_unit = TempUnit::Celsius;
                true
            }
            ID_HDR_REFRESH => {
                self.refresh_count = self.refresh_count.saturating_add(1);
                self.mins_since_update = 0;
                true
            }

            ID_ALERT_DISMISS => {
                self.alert_dismissed = true;
                true
            }

            ID_HOURLY_PREV | ID_HR_PAGE_PREV => {
                self.hourly_scroll = self.hourly_scroll.saturating_sub(4);
                true
            }
            ID_HOURLY_NEXT | ID_HR_PAGE_NEXT => {
                let max_scroll = UWP_WEATHER_HOURS_COUNT - UWP_WEATHER_HOURS_VISIBLE;
                self.hourly_scroll = (self.hourly_scroll + 4).min(max_scroll);
                true
            }

            ID_MAP_LAYER_PRECIP => {
                self.map_layer = MapLayer::Precip;
                true
            }
            ID_MAP_LAYER_TEMP => {
                self.map_layer = MapLayer::Temp;
                true
            }
            ID_MAP_LAYER_WIND => {
                self.map_layer = MapLayer::Wind;
                true
            }
            ID_MAP_LAYER_CLOUDS => {
                self.map_layer = MapLayer::Clouds;
                true
            }
            ID_MAP_LAYER_RADAR => {
                self.map_layer = MapLayer::Radar;
                true
            }
            ID_MAP_ZOOM_IN => {
                if self.map_zoom < UWP_WEATHER_MAP_ZOOM_MAX {
                    self.map_zoom += 1;
                }
                true
            }
            ID_MAP_ZOOM_OUT => {
                if self.map_zoom > UWP_WEATHER_MAP_ZOOM_MIN {
                    self.map_zoom -= 1;
                }
                true
            }
            ID_MAP_ZOOM_RESET => {
                self.map_zoom = UWP_WEATHER_MAP_ZOOM_DEF;
                true
            }
            ID_MAP_PLAY_PAUSE => {
                self.map_playing = !self.map_playing;
                true
            }

            ID_HR_METRIC_TEMP => {
                self.hourly_metric = HourlyMetric::Temp;
                true
            }
            ID_HR_METRIC_PRECIP => {
                self.hourly_metric = HourlyMetric::Precip;
                true
            }
            ID_HR_METRIC_WIND => {
                self.hourly_metric = HourlyMetric::Wind;
                true
            }

            ID_HIST_MONTH_PREV => {
                self.hist_month = (self.hist_month + 11) % 12;
                true
            }
            ID_HIST_MONTH_NEXT => {
                self.hist_month = (self.hist_month + 1) % 12;
                true
            }

            ID_LOC_ADD_NEXT => self.add_next_city(),
            ID_LOC_SEARCH_BOX => {
                self.location_search_focused = true;
                true
            }
            ID_LOC_SEARCH_CLEAR => {
                self.location_search.clear();
                true
            }

            ID_SET_WIND_MPH => {
                self.settings.wind_unit = WindUnit::Mph;
                true
            }
            ID_SET_WIND_KMH => {
                self.settings.wind_unit = WindUnit::Kmh;
                true
            }
            ID_SET_WIND_MS => {
                self.settings.wind_unit = WindUnit::Ms;
                true
            }
            ID_SET_PRESS_INHG => {
                self.settings.pressure_unit = PressureUnit::InHg;
                true
            }
            ID_SET_PRESS_HPA => {
                self.settings.pressure_unit = PressureUnit::HPa;
                true
            }
            ID_SET_THEME_DARK => {
                self.settings.theme = WeatherTheme::Win11Dark;
                true
            }
            ID_SET_THEME_LIGHT => {
                self.settings.theme = WeatherTheme::Win11Light;
                true
            }
            ID_SET_THEME_WIN10 => {
                self.settings.theme = WeatherTheme::Win10Light;
                true
            }
            ID_SET_AUTO_DETECT => {
                self.settings.auto_detect_location = !self.settings.auto_detect_location;
                true
            }
            ID_SET_ALERTS_TOGGLE => {
                self.settings.severe_alerts_enabled = !self.settings.severe_alerts_enabled;
                true
            }

            id if (ID_HOURLY_SLOT_BASE..ID_HOURLY_SLOT_BASE + UWP_WEATHER_HOURS_VISIBLE as u32)
                .contains(&id) =>
            {
                let slot = (id - ID_HOURLY_SLOT_BASE) as usize;
                let hour_idx = self.hourly_scroll + slot;
                if hour_idx < UWP_WEATHER_HOURS_COUNT {
                    self.selected_hour = hour_idx;
                    true
                } else {
                    false
                }
            }
            id if (ID_DAY_CARD_BASE..ID_DAY_CARD_BASE + UWP_WEATHER_DAYS_COUNT as u32)
                .contains(&id) =>
            {
                self.selected_day = (id - ID_DAY_CARD_BASE) as usize;
                true
            }
            id if (ID_LOC_SELECT_BASE..ID_LOC_SELECT_BASE + UWP_WEATHER_MAX_CITIES as u32)
                .contains(&id) =>
            {
                let idx = (id - ID_LOC_SELECT_BASE) as usize;
                if idx < self.cities.len() {
                    self.select_city(idx);
                    self.page = WeatherPage::Forecast;
                    true
                } else {
                    false
                }
            }
            id if (ID_LOC_PIN_BASE..ID_LOC_PIN_BASE + UWP_WEATHER_MAX_CITIES as u32)
                .contains(&id) =>
            {
                let idx = (id - ID_LOC_PIN_BASE) as usize;
                if idx < self.cities.len() {
                    self.pin_city(idx);
                    true
                } else {
                    false
                }
            }
            id if (ID_LOC_REMOVE_BASE..ID_LOC_REMOVE_BASE + UWP_WEATHER_MAX_CITIES as u32)
                .contains(&id) =>
            {
                let idx = (id - ID_LOC_REMOVE_BASE) as usize;
                self.remove_city(idx)
            }
            _ => false,
        }
    }

    pub fn dispatch_keydown(&mut self, vk: u32) -> bool {
        if self.location_search_focused {
            return match vk {
                UWP_VK_BACK => self.location_search.pop().is_some(),
                UWP_VK_ESCAPE => {
                    if !self.location_search.is_empty() {
                        self.location_search.clear();
                    } else {
                        self.location_search_focused = false;
                    }
                    true
                }
                UWP_VK_RETURN => {
                    self.location_search_focused = false;
                    true
                }
                _ => false,
            };
        }
        match vk {
            UWP_VK_1 => self.dispatch_command(ID_NAV_FORECAST),
            UWP_VK_2 => self.dispatch_command(ID_NAV_MAPS),
            UWP_VK_3 => self.dispatch_command(ID_NAV_HOURLY),
            UWP_VK_4 => self.dispatch_command(ID_NAV_HISTORICAL),
            UWP_VK_5 => self.dispatch_command(ID_NAV_LOCATIONS),
            UWP_VK_6 => self.dispatch_command(ID_NAV_SETTINGS),
            UWP_VK_F => self.dispatch_command(ID_HDR_UNIT_F),
            UWP_VK_C => self.dispatch_command(ID_HDR_UNIT_C),
            UWP_VK_R | UWP_VK_F5 => self.dispatch_command(ID_HDR_REFRESH),
            UWP_VK_LEFT => match self.page {
                WeatherPage::Forecast | WeatherPage::Hourly => self.dispatch_command(ID_HOURLY_PREV),
                WeatherPage::Historical => self.dispatch_command(ID_HIST_MONTH_PREV),
                _ => false,
            },
            UWP_VK_RIGHT => match self.page {
                WeatherPage::Forecast | WeatherPage::Hourly => self.dispatch_command(ID_HOURLY_NEXT),
                WeatherPage::Historical => self.dispatch_command(ID_HIST_MONTH_NEXT),
                _ => false,
            },
            UWP_VK_SPACE => {
                if self.page == WeatherPage::Maps {
                    self.dispatch_command(ID_MAP_PLAY_PAUSE)
                } else {
                    false
                }
            }
            UWP_VK_ESCAPE => self.dispatch_command(ID_ALERT_DISMISS),
            _ => false,
        }
    }

    pub fn tick(&mut self, delta_ms: u32) {
        self.tick_ms = self.tick_ms.saturating_add(delta_ms as u64);
        if self.map_playing && delta_ms >= 250 {
            self.map_frame = (self.map_frame + (delta_ms / 250)) % 24;
        }
        self.mins_since_update = (self.tick_ms / 60_000) as u32;
    }

    pub fn wnd_proc(&mut self, msg: u32, wparam: u32, lparam: i32) -> i32 {
        match msg {
            UWP_WM_CREATE => {
                *self = Self::new();
                0
            }
            UWP_WM_SIZE => {
                let nw = lparam & 0xFFFF;
                let nh = (lparam >> 16) & 0xFFFF;
                if nw > 0 {
                    self.width = nw.max(UWP_WEATHER_MIN_W);
                }
                if nh > 0 {
                    self.height = nh.max(UWP_WEATHER_MIN_H);
                }
                0
            }
            UWP_WM_COMMAND => {
                if self.dispatch_command(wparam & 0xFFFF) {
                    0
                } else {
                    1
                }
            }
            UWP_WM_KEYDOWN => {
                if self.dispatch_keydown(wparam) {
                    0
                } else {
                    1
                }
            }
            UWP_WM_CHAR => {
                if self.location_search_focused && (0x20..=0x7E).contains(&wparam) {
                    if let Some(ch) = char::from_u32(wparam) {
                        if self.location_search.len() < 48 {
                            self.location_search.push(ch);
                            return 0;
                        }
                    }
                }
                1
            }
            UWP_WM_MOUSEMOVE => {
                let mx = (lparam & 0xFFFF) as i16 as i32;
                let my = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                let layout = self.compute_layout();
                let hit = layout.hit_test(mx, my);
                if self.hovered_id != hit {
                    self.hovered_id = hit;
                    0
                } else {
                    1
                }
            }
            UWP_WM_TIMER => {
                if wparam == UWP_TIMER_ID_TICK {
                    let dt = if lparam > 0 { lparam as u32 } else { 500 };
                    self.tick(dt);
                    0
                } else {
                    1
                }
            }
            UWP_WM_LBUTTONDOWN => {
                let mx = (lparam & 0xFFFF) as i16 as i32;
                let my = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                let layout = self.compute_layout();
                let hit = layout.hit_test(mx, my);
                let had_focus = self.location_search_focused;
                if hit != ID_LOC_SEARCH_BOX && hit != ID_LOC_SEARCH_CLEAR {
                    self.location_search_focused = false;
                }
                if hit != 0 && self.dispatch_command(hit) {
                    0
                } else if had_focus {
                    0
                } else {
                    1
                }
            }
            UWP_WM_CLOSE => {
                self.closed = true;
                0
            }
            _ => 1,
        }
    }

    // -----------------------------------------------------------------------
    // RecompDialogTree synchronization
    // -----------------------------------------------------------------------

    pub fn dialog_tree(&self) -> RecompDialogTree {
        let mut tree = RecompDialogTree::from_spec(
            self.page.dialog_spec(),
            0x2400_0000,
            DialogBaseUnits::SEGOE_UI_9,
        );
        tree.set_dlg_item_text(ID_PAGE_TITLE, self.page.title());
        let city = self.current_city();
        let tu = self.settings.temp_unit;
        let wu = self.settings.wind_unit;
        let pu = self.settings.pressure_unit;

        match self.page {
            WeatherPage::Forecast => {
                tree.set_dlg_item_text(ID_HDR_CITY_LABEL, format!("{}, {}", city.name, city.region));
                tree.set_dlg_item_text(
                    ID_CUR_TEMP_LABEL,
                    format!("{} {}", temp_convert(city.current_temp_f, tu), tu.suffix()),
                );
                tree.set_dlg_item_text(ID_CUR_COND_LABEL, city.cond.name());
                tree.set_dlg_item_text(
                    ID_CUR_FEELS_LABEL,
                    format!("Feels like {} {}", temp_convert(city.feels_like_f, tu), tu.suffix()),
                );
                tree.set_dlg_item_text(
                    ID_CUR_HILO_LABEL,
                    format!(
                        "H: {} {}  L: {} {}",
                        temp_convert(city.high_f, tu),
                        tu.suffix(),
                        temp_convert(city.low_f, tu),
                        tu.suffix()
                    ),
                );
                tree.set_dlg_item_text(
                    ID_ALERT_BANNER,
                    if city.has_alert && self.settings.severe_alerts_enabled && !self.alert_dismissed {
                        city.alert_title.as_str()
                    } else {
                        "No active alerts"
                    },
                );
                tree.set_dlg_item_text(ID_METRIC_HUMIDITY, format!("Humidity: {}%", city.humidity_pct));
                tree.set_dlg_item_text(
                    ID_METRIC_WIND,
                    format!("Wind: {} {} {}", wind_convert(city.wind_mph, wu), wu.suffix(), city.wind_dir),
                );
                tree.set_dlg_item_text(
                    ID_METRIC_UV,
                    format!("UV: {} ({})", city.uv_index, uv_label(city.uv_index)),
                );
                tree.set_dlg_item_text(
                    ID_METRIC_PRESSURE,
                    format!("Pressure: {}", format_pressure(city.pressure_inhg_x100, pu)),
                );
                tree.set_dlg_item_text(ID_METRIC_VISIBILITY, format!("Visibility: {} mi", city.visibility_mi));
                tree.set_dlg_item_text(
                    ID_METRIC_DEWPOINT,
                    format!("Dew point: {} {}", temp_convert(city.dew_point_f, tu), tu.suffix()),
                );
                tree.set_dlg_item_text(ID_METRIC_AQI, format!("AQI: {} ({})", city.aqi, aqi_label(city.aqi)));
                tree.set_dlg_item_text(ID_METRIC_SUN, format!("{} / {}", city.sunrise, city.sunset));
            }
            WeatherPage::Maps => {
                tree.set_dlg_item_text(
                    ID_MAP_PLAY_PAUSE,
                    if self.map_playing { "Pause" } else { "Play" },
                );
                tree.set_dlg_item_text(
                    ID_MAP_STATUS_LABEL,
                    format!("{} | Zoom {}x | Frame {}", self.map_layer.name(), self.map_zoom, self.map_frame),
                );
            }
            WeatherPage::Historical => {
                tree.set_dlg_item_text(ID_HIST_MONTH_LABEL, month_name(self.hist_month));
            }
            WeatherPage::Settings => {
                for c in &mut tree.children {
                    match c.control_id {
                        ID_SET_AUTO_DETECT => c.checked = self.settings.auto_detect_location,
                        ID_SET_ALERTS_TOGGLE => c.checked = self.settings.severe_alerts_enabled,
                        _ => {}
                    }
                }
            }
            WeatherPage::Hourly | WeatherPage::Locations => {}
        }
        tree
    }

    // -----------------------------------------------------------------------
    // WinUI 3 / Fluent RGBA32 rendering
    // -----------------------------------------------------------------------

    pub fn render_rgba32(&self) -> (u32, u32, Vec<u8>) {
        let w = self.width.max(UWP_WEATHER_MIN_W) as u32;
        let h = self.height.max(UWP_WEATHER_MIN_H) as u32;
        let buf = self.render_rgba32_sized(w, h);
        (w, h, buf)
    }

    pub fn render_rgba32_sized(&self, width: u32, height: u32) -> Vec<u8> {
        let mut sized = self.clone();
        sized.width = width as i32;
        sized.height = height as i32;
        let layout = sized.compute_layout();
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w * h * 4];
        if w == 0 || h == 0 {
            return buf;
        }

        let dark = self.settings.theme.is_dark();
        let era = self.settings.theme.theme_era();
        let bg = if dark { [0x1C, 0x20, 0x29, 0xFF] } else { [0xF0, 0xF4, 0xF9, 0xFF] };
        let sidebar_bg = if dark { [0x15, 0x18, 0x20, 0xFF] } else { [0xE5, 0xEC, 0xF5, 0xFF] };
        let card_bg = if dark { [0x25, 0x2A, 0x36, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] };
        let card_border = if dark { [0x38, 0x40, 0x52, 0xFF] } else { [0xD4, 0xDC, 0xE8, 0xFF] };
        let text_primary = if dark { [0xF5, 0xF7, 0xFA, 0xFF] } else { [0x18, 0x1D, 0x26, 0xFF] };
        let text_secondary = if dark { [0xA4, 0xAE, 0xC0, 0xFF] } else { [0x54, 0x5F, 0x70, 0xFF] };
        let accent = if dark { [0x60, 0xCD, 0xFF, 0xFF] } else { [0x00, 0x67, 0xC0, 0xFF] };
        let accent_text = if dark { [0x0E, 0x14, 0x1B, 0xFF] } else { [0xFF, 0xFF, 0xFF, 0xFF] };
        let track_bg = if dark { [0x36, 0x3D, 0x4D, 0xFF] } else { [0xE0, 0xE6, 0xF0, 0xFF] };

        // Background and sidebar
        fill_rect_rgba32(&mut buf, w, h, UwpWeatherRect::new(0, 0, width as i32, height as i32), bg);
        fill_rect_rgba32(&mut buf, w, h, layout.sidebar, sidebar_bg);
        fill_rect_rgba32(
            &mut buf,
            w,
            h,
            UwpWeatherRect::new(layout.sidebar.w - 1, 0, 1, height as i32),
            card_border,
        );

        // Hamburger toggle
        let toggle_rect = UwpWeatherRect::new(8, 10, 36, 32);
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            era,
            ThemePart::Button,
            ControlState::Normal,
            toggle_rect.to_theme_rect(),
            Some("="),
            0,
        );

        // Sidebar navigation items
        let nav_items = [
            (ID_NAV_FORECAST, WeatherPage::Forecast, "Forecast", "F"),
            (ID_NAV_MAPS, WeatherPage::Maps, "Maps & Radar", "M"),
            (ID_NAV_HOURLY, WeatherPage::Hourly, "Hourly", "H"),
            (ID_NAV_HISTORICAL, WeatherPage::Historical, "Historical", "Y"),
            (ID_NAV_LOCATIONS, WeatherPage::Locations, "Locations", "L"),
        ];
        let nav_w = layout.sidebar.w;
        for (i, &(nav_id, pg, label, short_lbl)) in nav_items.iter().enumerate() {
            let item_rect = UwpWeatherRect::new(6, 56 + (i as i32) * 44, nav_w - 12, 38);
            let selected = self.page == pg;
            let hovered = self.hovered_id == nav_id;
            if selected {
                let sel_bg = if dark { [0x2E, 0x36, 0x46, 0xFF] } else { [0xD5, 0xE3, 0xF5, 0xFF] };
                fill_rect_rgba32(&mut buf, w, h, item_rect, sel_bg);
                fill_rect_rgba32(
                    &mut buf,
                    w,
                    h,
                    UwpWeatherRect::new(item_rect.x + 2, item_rect.y + 9, 3, 20),
                    accent,
                );
            } else if hovered {
                let hov_bg = if dark { [0x24, 0x2B, 0x38, 0xFF] } else { [0xE2, 0xEC, 0xF8, 0xFF] };
                fill_rect_rgba32(&mut buf, w, h, item_rect, hov_bg);
            }
            let txt = if nav_w > 100 { label } else { short_lbl };
            draw_text_rgba32(
                &mut buf,
                w,
                item_rect.x + 14,
                item_rect.y + 12,
                txt,
                text_primary,
                if selected { TextStyle::bold(12.0) } else { TextStyle::regular(12.0) },
                item_rect.x + item_rect.w - 6,
            );
        }

        // Settings pinned to bottom of sidebar
        let set_rect = UwpWeatherRect::new(6, (height as i32) - 50, nav_w - 12, 38);
        if self.page == WeatherPage::Settings {
            let sel_bg = if dark { [0x2E, 0x36, 0x46, 0xFF] } else { [0xD5, 0xE3, 0xF5, 0xFF] };
            fill_rect_rgba32(&mut buf, w, h, set_rect, sel_bg);
            fill_rect_rgba32(
                &mut buf,
                w,
                h,
                UwpWeatherRect::new(set_rect.x + 2, set_rect.y + 9, 3, 20),
                accent,
            );
        }
        draw_text_rgba32(
            &mut buf,
            w,
            set_rect.x + 14,
            set_rect.y + 12,
            if nav_w > 100 { "Settings" } else { "*" },
            text_primary,
            TextStyle::regular(12.0),
            set_rect.x + set_rect.w - 6,
        );

        // Top header bar
        let city = self.current_city();
        let hx = layout.header.x;
        let hr_right = hx + layout.header.w - 16;
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            era,
            ThemePart::Button,
            ControlState::Normal,
            UwpWeatherRect::new(hx + 16, 12, 28, 28).to_theme_rect(),
            Some("<"),
            0,
        );
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            era,
            ThemePart::Button,
            ControlState::Normal,
            UwpWeatherRect::new(hx + 48, 12, 28, 28).to_theme_rect(),
            Some(">"),
            0,
        );
        let title_str = format!("{} - {}, {}", self.page.title(), city.name, city.region);
        draw_text_rgba32(
            &mut buf,
            w,
            hx + 86,
            18,
            &title_str,
            text_primary,
            TextStyle::bold(14.0),
            hr_right - 216,
        );

        let pin_rect = UwpWeatherRect::new(hr_right - 208, 12, 52, 28);
        draw_pill_button(
            &mut buf,
            w,
            h,
            pin_rect,
            if city.pinned { "Pinned" } else { "Pin" },
            city.pinned,
            accent,
            accent_text,
            card_bg,
            card_border,
            text_primary,
        );
        let f_rect = UwpWeatherRect::new(hr_right - 150, 12, 32, 28);
        draw_pill_button(
            &mut buf,
            w,
            h,
            f_rect,
            "F",
            self.settings.temp_unit == TempUnit::Fahrenheit,
            accent,
            accent_text,
            card_bg,
            card_border,
            text_primary,
        );
        let c_rect = UwpWeatherRect::new(hr_right - 114, 12, 32, 28);
        draw_pill_button(
            &mut buf,
            w,
            h,
            c_rect,
            "C",
            self.settings.temp_unit == TempUnit::Celsius,
            accent,
            accent_text,
            card_bg,
            card_border,
            text_primary,
        );
        let ref_rect = UwpWeatherRect::new(hr_right - 76, 12, 76, 28);
        draw_theme_background_rgba32(
            &mut buf,
            w,
            h,
            era,
            ThemePart::Button,
            ControlState::Normal,
            ref_rect.to_theme_rect(),
            Some("Refresh"),
            0,
        );
        draw_theme_text_rgba32(
            &mut buf,
            w,
            era,
            ControlState::Normal,
            ref_rect.x + 12,
            ref_rect.y + 8,
            "Refresh",
            Some(text_primary),
            ref_rect.x + ref_rect.w - 4,
        );

        // Page body
        match self.page {
            WeatherPage::Forecast => {
                self.render_forecast_page(
                    &mut buf,
                    w,
                    h,
                    &layout,
                    dark,
                    card_bg,
                    card_border,
                    text_primary,
                    text_secondary,
                    accent,
                    accent_text,
                    track_bg,
                );
            }
            WeatherPage::Maps => {
                self.render_maps_page(
                    &mut buf,
                    w,
                    h,
                    &layout,
                    card_bg,
                    card_border,
                    text_primary,
                    text_secondary,
                    accent,
                    accent_text,
                );
            }
            WeatherPage::Hourly => {
                self.render_hourly_page(
                    &mut buf,
                    w,
                    h,
                    &layout,
                    card_bg,
                    card_border,
                    text_primary,
                    text_secondary,
                    accent,
                    accent_text,
                    track_bg,
                );
            }
            WeatherPage::Historical => {
                self.render_historical_page(
                    &mut buf,
                    w,
                    h,
                    &layout,
                    card_bg,
                    card_border,
                    text_primary,
                    text_secondary,
                    accent,
                    accent_text,
                    track_bg,
                );
            }
            WeatherPage::Locations => {
                self.render_locations_page(
                    &mut buf,
                    w,
                    h,
                    &layout,
                    card_bg,
                    card_border,
                    text_primary,
                    text_secondary,
                    accent,
                    accent_text,
                );
            }
            WeatherPage::Settings => {
                self.render_settings_page(
                    &mut buf,
                    w,
                    h,
                    &layout,
                    card_bg,
                    card_border,
                    text_primary,
                    text_secondary,
                    accent,
                    accent_text,
                );
            }
        }

        buf
    }

    #[allow(clippy::too_many_arguments)]
    fn render_forecast_page(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &UwpWeatherLayout,
        dark: bool,
        card_bg: [u8; 4],
        card_border: [u8; 4],
        text_primary: [u8; 4],
        text_secondary: [u8; 4],
        accent: [u8; 4],
        accent_text: [u8; 4],
        track_bg: [u8; 4],
    ) {
        let city = self.current_city();
        let tu = self.settings.temp_unit;
        let wu = self.settings.wind_unit;
        let pu = self.settings.pressure_unit;

        // 1. Current conditions hero card with atmospheric sky gradient
        let cc = layout.current_card;
        let (grad_top, grad_bot) = condition_sky_gradient(city.cond, dark);
        fill_vgradient_rgba32(buf, w, h, cc, grad_top, grad_bot);
        stroke_rect_rgba32(buf, w, h, cc, card_border);

        let hero_text = [0xF8, 0xFA, 0xFC, 0xFF];
        let hero_sub = [0xD6, 0xE2, 0xF0, 0xFF];

        draw_weather_icon(buf, w, h, cc.x + 48, cc.y + 56, 26, city.cond);

        let temp_str = format!("{} {}", temp_convert(city.current_temp_f, tu), tu.suffix());
        draw_text_rgba32(buf, w, cc.x + 96, cc.y + 24, &temp_str, hero_text, TextStyle::bold(34.0), cc.x + 260);
        draw_text_rgba32(buf, w, cc.x + 96, cc.y + 68, city.cond.name(), hero_text, TextStyle::bold(15.0), cc.x + 340);

        let feels_str = format!(
            "Feels like {} {}   |   H: {} {}  L: {} {}",
            temp_convert(city.feels_like_f, tu),
            tu.suffix(),
            temp_convert(city.high_f, tu),
            tu.suffix(),
            temp_convert(city.low_f, tu),
            tu.suffix()
        );
        draw_text_rgba32(buf, w, cc.x + 96, cc.y + 92, &feels_str, hero_sub, TextStyle::regular(12.0), cc.x + cc.w - 20);

        let updated_str = if self.mins_since_update == 0 {
            format!("Updated just now (refresh #{})", self.refresh_count)
        } else {
            format!("Updated {}m ago", self.mins_since_update)
        };
        draw_text_rgba32(buf, w, cc.x + cc.w - 220, cc.y + 16, &updated_str, hero_sub, TextStyle::regular(11.0), cc.x + cc.w - 14);

        // Alert banner inside hero card
        if city.has_alert && self.settings.severe_alerts_enabled && !self.alert_dismissed {
            let banner = UwpWeatherRect::new(cc.x + 12, cc.y + cc.h - 36, cc.w - 24, 28);
            fill_rect_rgba32(buf, w, h, banner, [0x92, 0x40, 0x0E, 0xFF]);
            draw_text_rgba32(
                buf,
                w,
                banner.x + 12,
                banner.y + 8,
                &format!("ALERT: {}", city.alert_title),
                [0xFF, 0xF3, 0xC4, 0xFF],
                TextStyle::bold(11.0),
                banner.x + banner.w - 86,
            );
            let dis = UwpWeatherRect::new(cc.x + cc.w - 86, cc.y + cc.h - 34, 74, 24);
            fill_rect_rgba32(buf, w, h, dis, [0xB4, 0x53, 0x09, 0xFF]);
            draw_text_rgba32(buf, w, dis.x + 14, dis.y + 6, "Dismiss", hero_text, TextStyle::bold(11.0), dis.x + dis.w - 4);
        }

        // 2. Hourly forecast strip
        let hs = layout.hourly_strip;
        draw_card_rgba32(buf, w, h, hs, card_bg, card_border);
        draw_text_rgba32(buf, w, hs.x + 12, hs.y + 10, "Hourly forecast", text_primary, TextStyle::bold(12.0), hs.x + 200);

        let hp_prev = UwpWeatherRect::new(hs.x + hs.w - 68, hs.y + 6, 28, 24);
        let hp_next = UwpWeatherRect::new(hs.x + hs.w - 36, hs.y + 6, 28, 24);
        draw_pill_button(buf, w, h, hp_prev, "<", false, accent, accent_text, track_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, hp_next, ">", false, accent, accent_text, track_bg, card_border, text_primary);

        let slot_gap = 6;
        let inner_w = hs.w - 16;
        let slot_w = ((inner_w - slot_gap * 7) / 8).max(36);
        for i in 0..UWP_WEATHER_HOURS_VISIBLE {
            let hidx = self.hourly_scroll + i;
            if hidx >= UWP_WEATHER_HOURS_COUNT {
                break;
            }
            let hr = &city.hourly[hidx];
            let srect = UwpWeatherRect::new(hs.x + 8 + (i as i32) * (slot_w + slot_gap), hs.y + 34, slot_w, hs.h - 42);
            let selected = hidx == self.selected_hour;
            let sbg = if selected {
                if dark { [0x2B, 0x42, 0x5E, 0xFF] } else { [0xD9, 0xEB, 0xFF, 0xFF] }
            } else if dark {
                [0x1E, 0x23, 0x2E, 0xFF]
            } else {
                [0xF4, 0xF7, 0xFB, 0xFF]
            };
            draw_card_rgba32(buf, w, h, srect, sbg, if selected { accent } else { card_border });

            let tlbl = if hidx == 0 { "Now".to_string() } else { format_hour_12(hr.hour_24) };
            draw_text_rgba32(buf, w, srect.x + 6, srect.y + 6, &tlbl, text_secondary, TextStyle::regular(10.0), srect.x + srect.w - 4);
            let tmp = format!("{} {}", temp_convert(hr.temp_f, tu), tu.suffix());
            draw_text_rgba32(buf, w, srect.x + 6, srect.y + 24, &tmp, text_primary, TextStyle::bold(13.0), srect.x + srect.w - 4);
            let pstr = format!("{}%", hr.precip_pct);
            draw_text_rgba32(buf, w, srect.x + 6, srect.y + 44, &pstr, accent, TextStyle::regular(10.0), srect.x + srect.w - 4);

            // Precip mini bar
            let bar_w = (srect.w - 12).max(8);
            let fill_w = (bar_w * hr.precip_pct as i32) / 100;
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(srect.x + 6, srect.y + srect.h - 10, bar_w, 4), track_bg);
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(srect.x + 6, srect.y + srect.h - 10, fill_w, 4), accent);
        }

        // 3. 7-day forecast strip
        let fs = layout.forecast_strip;
        draw_card_rgba32(buf, w, h, fs, card_bg, card_border);
        let sel_day_label = format!("7-day forecast (Selected: {})", city.days[self.selected_day].label);
        draw_text_rgba32(buf, w, fs.x + 12, fs.y + 10, &sel_day_label, text_primary, TextStyle::bold(12.0), fs.x + fs.w - 16);

        let week_min = city.days.iter().map(|d| d.low_f).min().unwrap_or(32);
        let week_max = city.days.iter().map(|d| d.high_f).max().unwrap_or(80);
        let week_span = (week_max - week_min).max(1) as i32;

        let day_gap = 6;
        let day_w = ((inner_w - day_gap * 6) / 7).max(44);
        for d in 0..UWP_WEATHER_DAYS_COUNT {
            let day = &city.days[d];
            let drect = UwpWeatherRect::new(fs.x + 8 + (d as i32) * (day_w + day_gap), fs.y + 32, day_w, fs.h - 40);
            let selected = d == self.selected_day;
            let dbg = if selected {
                if dark { [0x2B, 0x42, 0x5E, 0xFF] } else { [0xD9, 0xEB, 0xFF, 0xFF] }
            } else if dark {
                [0x1E, 0x23, 0x2E, 0xFF]
            } else {
                [0xF4, 0xF7, 0xFB, 0xFF]
            };
            draw_card_rgba32(buf, w, h, drect, dbg, if selected { accent } else { card_border });

            draw_text_rgba32(buf, w, drect.x + 8, drect.y + 8, &day.label, text_primary, TextStyle::bold(12.0), drect.x + drect.w - 6);
            draw_weather_icon(buf, w, h, drect.x + drect.w - 22, drect.y + 22, 10, day.cond);

            let hi_lo = format!(
                "{} / {}",
                temp_convert(day.high_f, tu),
                temp_convert(day.low_f, tu)
            );
            draw_text_rgba32(buf, w, drect.x + 8, drect.y + 34, &hi_lo, text_primary, TextStyle::bold(12.0), drect.x + drect.w - 6);
            draw_text_rgba32(
                buf,
                w,
                drect.x + 8,
                drect.y + 52,
                &format!("Rain {}%", day.precip_pct),
                text_secondary,
                TextStyle::regular(10.0),
                drect.x + drect.w - 6,
            );

            // Proportional weekly temperature range bar
            let bar_x = drect.x + 8;
            let bar_y = drect.y + drect.h - 14;
            let bar_w = (drect.w - 16).max(12);
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(bar_x, bar_y, bar_w, 5), track_bg);
            let lo_off = ((day.low_f - week_min) as i32 * bar_w) / week_span;
            let hi_off = ((day.high_f - week_min) as i32 * bar_w) / week_span;
            let seg_w = (hi_off - lo_off).max(6).min(bar_w - lo_off);
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(bar_x + lo_off, bar_y, seg_w, 5), [0xF5, 0x9E, 0x0B, 0xFF]);
        }

        // 4. Metrics grid (2x4: Humidity, Wind, UV, Pressure, Visibility, Dew Point, AQI, Sun)
        let mg = layout.metrics_grid;
        let mgap = 8;
        let cell_w = (mg.w - mgap * 3) / 4;
        let cell_h = (mg.h - mgap) / 2;

        let metrics: [(&str, String, String, Option<(u32, [u8; 4])>); 8] = [
            (
                "Humidity",
                format!("{}%", city.humidity_pct),
                format!("Dew point {} {}", temp_convert(city.dew_point_f, tu), tu.suffix()),
                Some((city.humidity_pct as u32, [0x38, 0xBD, 0xF8, 0xFF])),
            ),
            (
                "Wind",
                format!("{} {}", wind_convert(city.wind_mph, wu), wu.suffix()),
                format!("Direction {}", city.wind_dir),
                Some((((city.wind_mph as u32) * 3).min(100), [0x60, 0xCD, 0xFF, 0xFF])),
            ),
            (
                "UV Index",
                format!("{} ({})", city.uv_index, uv_label(city.uv_index)),
                "Peak midday UV".to_string(),
                Some((((city.uv_index as u32) * 100) / 11, uv_color(city.uv_index))),
            ),
            (
                "Pressure",
                format_pressure(city.pressure_inhg_x100, pu),
                "Steady barometer".to_string(),
                None,
            ),
            (
                "Visibility",
                format!("{} mi", city.visibility_mi),
                if city.visibility_mi >= 9 { "Clear view".to_string() } else { "Reduced haze".to_string() },
                Some((((city.visibility_mi as u32) * 10).min(100), [0x34, 0xD3, 0x99, 0xFF])),
            ),
            (
                "Dew Point",
                format!("{} {}", temp_convert(city.dew_point_f, tu), tu.suffix()),
                "Moisture comfort".to_string(),
                None,
            ),
            (
                "Air Quality",
                format!("{} ({})", city.aqi, aqi_label(city.aqi)),
                "US EPA AQI".to_string(),
                Some(((city.aqi as u32 / 2).min(100), aqi_color(city.aqi))),
            ),
            (
                "Sun",
                format!("Rise {}", city.sunrise),
                format!("Set {}", city.sunset),
                None,
            ),
        ];

        for (idx, (title, value, sub, bar)) in metrics.iter().enumerate() {
            let col = (idx % 4) as i32;
            let row = (idx / 4) as i32;
            let mrect = UwpWeatherRect::new(
                mg.x + col * (cell_w + mgap),
                mg.y + row * (cell_h + mgap),
                cell_w,
                cell_h,
            );
            draw_card_rgba32(buf, w, h, mrect, card_bg, card_border);
            draw_text_rgba32(buf, w, mrect.x + 10, mrect.y + 8, title, text_secondary, TextStyle::regular(11.0), mrect.x + mrect.w - 8);
            draw_text_rgba32(buf, w, mrect.x + 10, mrect.y + 24, value, text_primary, TextStyle::bold(14.0), mrect.x + mrect.w - 8);
            draw_text_rgba32(buf, w, mrect.x + 10, mrect.y + 44, sub, text_secondary, TextStyle::regular(10.0), mrect.x + mrect.w - 8);
            if let Some((pct, col_rgba)) = *bar {
                let bw = (mrect.w - 20).max(16);
                let fw = (bw * pct.min(100) as i32) / 100;
                fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(mrect.x + 10, mrect.y + mrect.h - 10, bw, 4), track_bg);
                fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(mrect.x + 10, mrect.y + mrect.h - 10, fw, 4), col_rgba);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_maps_page(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &UwpWeatherLayout,
        card_bg: [u8; 4],
        card_border: [u8; 4],
        text_primary: [u8; 4],
        text_secondary: [u8; 4],
        accent: [u8; 4],
        accent_text: [u8; 4],
    ) {
        let cx = layout.content.x + 16;
        let cy = layout.content.y + 12;
        let cw = layout.content.w - 32;

        let layers = [
            (MapLayer::Radar, "Radar"),
            (MapLayer::Precip, "Precip"),
            (MapLayer::Temp, "Temp"),
            (MapLayer::Wind, "Wind"),
            (MapLayer::Clouds, "Clouds"),
        ];
        for (i, &(layer, label)) in layers.iter().enumerate() {
            let r = UwpWeatherRect::new(cx + (i as i32) * 98, cy, 90, 32);
            draw_pill_button(
                buf, w, h, r, label, self.map_layer == layer, accent, accent_text, card_bg, card_border, text_primary,
            );
        }

        // Radar canvas
        let map_rect = UwpWeatherRect::new(cx, cy + 44, cw, (layout.height - cy - 110).max(160));
        let map_bg = match self.map_layer {
            MapLayer::Radar => [0x12, 0x22, 0x38, 0xFF],
            MapLayer::Precip => [0x11, 0x28, 0x3D, 0xFF],
            MapLayer::Temp => [0x2B, 0x1D, 0x26, 0xFF],
            MapLayer::Wind => [0x15, 0x29, 0x2F, 0xFF],
            MapLayer::Clouds => [0x22, 0x27, 0x31, 0xFF],
        };
        draw_card_rgba32(buf, w, h, map_rect, map_bg, card_border);

        // Grid lines scaled by map_zoom
        let step = (24 + self.map_zoom * 8).max(24);
        let grid_col = [0x2B, 0x3E, 0x58, 0xFF];
        let mut gx = map_rect.x + step;
        while gx < map_rect.x + map_rect.w {
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(gx, map_rect.y + 1, 1, map_rect.h - 2), grid_col);
            gx += step;
        }
        let mut gy = map_rect.y + step;
        while gy < map_rect.y + map_rect.h {
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(map_rect.x + 1, gy, map_rect.w - 2, 1), grid_col);
            gy += step;
        }

        // Animated weather cell overlay
        let drift = (self.map_frame as i32) * 10;
        let blob_x = map_rect.x + 80 + (drift % (map_rect.w - 160).max(40));
        let blob_y = map_rect.y + map_rect.h / 2 - 28;
        let blob_col = match self.map_layer {
            MapLayer::Radar | MapLayer::Precip => [0x22, 0xC5, 0x5E, 0xFF],
            MapLayer::Temp => [0xF9, 0x73, 0x16, 0xFF],
            MapLayer::Wind => [0x38, 0xBD, 0xF8, 0xFF],
            MapLayer::Clouds => [0x94, 0xA3, 0xB8, 0xFF],
        };
        fill_circle_rgba32(buf, w, h, blob_x, blob_y, 32 + self.map_zoom * 3, blob_col);

        // Active city center pin
        let pin_x = map_rect.x + map_rect.w / 2;
        let pin_y = map_rect.y + map_rect.h / 2;
        fill_circle_rgba32(buf, w, h, pin_x, pin_y, 7, [0xEF, 0x44, 0x44, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            pin_x + 12,
            pin_y - 6,
            &self.current_city().name,
            [0xF8, 0xFA, 0xFC, 0xFF],
            TextStyle::bold(12.0),
            map_rect.x + map_rect.w - 12,
        );

        // Bottom controls
        let by = layout.height - 52;
        draw_pill_button(
            buf, w, h, UwpWeatherRect::new(cx, by, 84, 32),
            if self.map_playing { "Pause" } else { "Play" },
            self.map_playing, accent, accent_text, card_bg, card_border, text_primary,
        );
        let status = format!("Layer: {} | Zoom {}x | Frame {:02}/24", self.map_layer.name(), self.map_zoom, self.map_frame);
        draw_text_rgba32(buf, w, cx + 96, by + 10, &status, text_secondary, TextStyle::regular(12.0), cx + cw - 150);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + cw - 140, by, 38, 32), "-", false, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + cw - 96, by, 52, 32), "Reset", false, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + cw - 38, by, 38, 32), "+", false, accent, accent_text, card_bg, card_border, text_primary);
    }

    #[allow(clippy::too_many_arguments)]
    fn render_hourly_page(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &UwpWeatherLayout,
        card_bg: [u8; 4],
        card_border: [u8; 4],
        text_primary: [u8; 4],
        text_secondary: [u8; 4],
        accent: [u8; 4],
        accent_text: [u8; 4],
        track_bg: [u8; 4],
    ) {
        let cx = layout.content.x + 16;
        let cy = layout.content.y + 12;
        let cw = layout.content.w - 32;
        let city = self.current_city();
        let tu = self.settings.temp_unit;
        let wu = self.settings.wind_unit;

        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx, cy, 108, 32), "Temperature", self.hourly_metric == HourlyMetric::Temp, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + 116, cy, 108, 32), "Precipitation", self.hourly_metric == HourlyMetric::Precip, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + 232, cy, 108, 32), "Wind", self.hourly_metric == HourlyMetric::Wind, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + cw - 120, cy, 56, 32), "Prev", false, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + cw - 56, cy, 56, 32), "Next", false, accent, accent_text, card_bg, card_border, text_primary);

        let chart = UwpWeatherRect::new(cx, cy + 44, cw, (layout.height - cy - 72).max(180));
        draw_card_rgba32(buf, w, h, chart, card_bg, card_border);

        let col_w = ((chart.w - 32) / UWP_WEATHER_HOURS_VISIBLE as i32).max(44);
        for i in 0..UWP_WEATHER_HOURS_VISIBLE {
            let idx = self.hourly_scroll + i;
            if idx >= UWP_WEATHER_HOURS_COUNT {
                break;
            }
            let hr = &city.hourly[idx];
            let bx = chart.x + 16 + (i as i32) * col_w;
            let bar_max_h = (chart.h - 90).max(40);
            let (val_norm, val_str, bar_col) = match self.hourly_metric {
                HourlyMetric::Temp => (
                    ((hr.temp_f as i32 - 20).clamp(5, 90) * bar_max_h) / 90,
                    format!("{} {}", temp_convert(hr.temp_f, tu), tu.suffix()),
                    [0xF5, 0x9E, 0x0B, 0xFF],
                ),
                HourlyMetric::Precip => (
                    ((hr.precip_pct as i32).max(4) * bar_max_h) / 100,
                    format!("{}%", hr.precip_pct),
                    accent,
                ),
                HourlyMetric::Wind => (
                    ((hr.wind_mph as i32).clamp(2, 30) * bar_max_h) / 30,
                    format!("{} {}", wind_convert(hr.wind_mph, wu), wu.suffix()),
                    [0x34, 0xD3, 0x99, 0xFF],
                ),
            };
            let by = chart.y + chart.h - 40 - val_norm;
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(bx + 8, chart.y + 36, col_w - 20, bar_max_h), track_bg);
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(bx + 8, by, col_w - 20, val_norm), bar_col);
            draw_text_rgba32(buf, w, bx + 6, by - 16, &val_str, text_primary, TextStyle::bold(11.0), bx + col_w - 4);
            draw_text_rgba32(buf, w, bx + 6, chart.y + chart.h - 26, &format_hour_12(hr.hour_24), text_secondary, TextStyle::regular(10.0), bx + col_w - 4);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_historical_page(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &UwpWeatherLayout,
        card_bg: [u8; 4],
        card_border: [u8; 4],
        text_primary: [u8; 4],
        text_secondary: [u8; 4],
        accent: [u8; 4],
        accent_text: [u8; 4],
        track_bg: [u8; 4],
    ) {
        let cx = layout.content.x + 16;
        let cy = layout.content.y + 12;
        let cw = layout.content.w - 32;
        let city = self.current_city();
        let tu = self.settings.temp_unit;

        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx, cy, 80, 32), "< Prev", false, accent, accent_text, card_bg, card_border, text_primary);
        draw_text_rgba32(buf, w, cx + 96, cy + 8, month_name(self.hist_month), text_primary, TextStyle::bold(15.0), cx + 216);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + 220, cy, 80, 32), "Next >", false, accent, accent_text, card_bg, card_border, text_primary);

        let card = UwpWeatherRect::new(cx, cy + 48, cw, 220);
        draw_card_rgba32(buf, w, h, card, card_bg, card_border);
        let seasonal_offset: i16 = match self.hist_month {
            0 | 1 | 11 => -12,
            2 | 3 | 10 => -2,
            5 | 6 | 7 => 14,
            _ => 4,
        };
        let avg_hi = city.high_f + seasonal_offset;
        let avg_lo = city.low_f + seasonal_offset;
        let rec_hi = avg_hi + 18;
        let rec_lo = avg_lo - 16;

        draw_text_rgba32(buf, w, card.x + 16, card.y + 16, &format!("{} Climate Averages - {}", month_name(self.hist_month), city.name), text_primary, TextStyle::bold(14.0), card.x + card.w - 16);
        draw_text_rgba32(
            buf, w, card.x + 16, card.y + 52,
            &format!("Average High: {} {}    Average Low: {} {}", temp_convert(avg_hi, tu), tu.suffix(), temp_convert(avg_lo, tu), tu.suffix()),
            text_primary, TextStyle::regular(13.0), card.x + card.w - 16,
        );
        draw_text_rgba32(
            buf, w, card.x + 16, card.y + 82,
            &format!("Record High: {} {}     Record Low: {} {}", temp_convert(rec_hi, tu), tu.suffix(), temp_convert(rec_lo, tu), tu.suffix()),
            text_secondary, TextStyle::regular(12.0), card.x + card.w - 16,
        );

        // 12-month bar strip
        let bw = ((card.w - 32) / 12).max(20);
        for m in 0..12 {
            let mh = 28 + ((m as i32 - 6).abs() * -8 + 56).max(16);
            let mx = card.x + 16 + (m as i32) * bw;
            let my = card.y + card.h - 24 - mh;
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(mx + 4, my, bw - 8, mh), if m == self.hist_month { accent } else { track_bg });
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_locations_page(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &UwpWeatherLayout,
        card_bg: [u8; 4],
        card_border: [u8; 4],
        text_primary: [u8; 4],
        text_secondary: [u8; 4],
        accent: [u8; 4],
        accent_text: [u8; 4],
    ) {
        let cx = layout.content.x + 16;
        let cy = layout.content.y + 12;
        let cw = layout.content.w - 32;
        let tu = self.settings.temp_unit;

        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx, cy, 136, 34), "+ Add location", true, accent, accent_text, card_bg, card_border, text_primary);

        // Live city search/filter input
        let search_rect = UwpWeatherRect::new(cx + 148, cy, (cw - 148).max(120), 34);
        draw_card_rgba32(
            buf,
            w,
            h,
            search_rect,
            card_bg,
            if self.location_search_focused { accent } else { card_border },
        );
        let search_txt = if self.location_search.is_empty() {
            "Filter saved locations..."
        } else {
            self.location_search.as_str()
        };
        draw_text_rgba32(
            buf,
            w,
            search_rect.x + 12,
            search_rect.y + 10,
            search_txt,
            if self.location_search.is_empty() { text_secondary } else { text_primary },
            TextStyle::regular(11.5),
            search_rect.x + search_rect.w - 30,
        );
        if self.location_search_focused {
            let caret_w = if self.location_search.is_empty() {
                0
            } else {
                measure_text_px(&self.location_search, TextStyle::regular(11.5))
            };
            let caret_x = (search_rect.x + 12 + caret_w + 1).min(search_rect.x + search_rect.w - 32);
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(caret_x, search_rect.y + 8, 1, 18), accent);
        }
        if !self.location_search.is_empty() {
            let clr = UwpWeatherRect::new(search_rect.x + search_rect.w - 28, cy + 5, 24, 24);
            draw_card_rgba32(buf, w, h, clr, card_bg, card_border);
            draw_text_rgba32(buf, w, clr.x + 8, clr.y + 6, "X", text_secondary, TextStyle::bold(10.0), clr.x + clr.w);
        }

        for (row_idx, city_idx) in self.filtered_city_indices().into_iter().enumerate() {
            let city = &self.cities[city_idx];
            let ry = cy + 48 + (row_idx as i32) * 64;
            let row_rect = UwpWeatherRect::new(cx, ry, cw - 156, 56);
            let active = city_idx == self.active_city;
            draw_card_rgba32(buf, w, h, row_rect, card_bg, if active { accent } else { card_border });
            draw_text_rgba32(
                buf, w, row_rect.x + 12, row_rect.y + 10,
                &format!("{}, {}{}", city.name, city.region, if city.pinned { " [Pinned]" } else { "" }),
                text_primary, TextStyle::bold(13.0), row_rect.x + row_rect.w - 90,
            );
            draw_text_rgba32(buf, w, row_rect.x + 12, row_rect.y + 32, city.cond.name(), text_secondary, TextStyle::regular(11.0), row_rect.x + row_rect.w - 90);
            draw_text_rgba32(
                buf, w, row_rect.x + row_rect.w - 72, row_rect.y + 18,
                &format!("{} {}", temp_convert(city.current_temp_f, tu), tu.suffix()),
                text_primary, TextStyle::bold(15.0), row_rect.x + row_rect.w - 8,
            );

            draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + cw - 148, ry + 12, 66, 32), if city.pinned { "Pinned" } else { "Pin" }, city.pinned, accent, accent_text, card_bg, card_border, text_primary);
            draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + cw - 74, ry + 12, 66, 32), "Remove", false, accent, accent_text, card_bg, card_border, text_primary);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn render_settings_page(
        &self,
        buf: &mut [u8],
        w: usize,
        h: usize,
        layout: &UwpWeatherLayout,
        card_bg: [u8; 4],
        card_border: [u8; 4],
        text_primary: [u8; 4],
        text_secondary: [u8; 4],
        accent: [u8; 4],
        accent_text: [u8; 4],
    ) {
        let cx = layout.content.x + 16;
        let cy = layout.content.y + 12;

        draw_text_rgba32(buf, w, cx, cy + 6, "Temperature unit", text_secondary, TextStyle::bold(12.0), cx + 300);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx, cy + 28, 120, 34), "Fahrenheit (F)", self.settings.temp_unit == TempUnit::Fahrenheit, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + 130, cy + 28, 120, 34), "Celsius (C)", self.settings.temp_unit == TempUnit::Celsius, accent, accent_text, card_bg, card_border, text_primary);

        draw_text_rgba32(buf, w, cx, cy + 74, "Wind speed unit", text_secondary, TextStyle::bold(12.0), cx + 300);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx, cy + 96, 92, 34), "mph", self.settings.wind_unit == WindUnit::Mph, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + 100, cy + 96, 92, 34), "km/h", self.settings.wind_unit == WindUnit::Kmh, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + 200, cy + 96, 92, 34), "m/s", self.settings.wind_unit == WindUnit::Ms, accent, accent_text, card_bg, card_border, text_primary);

        draw_text_rgba32(buf, w, cx, cy + 142, "Pressure unit", text_secondary, TextStyle::bold(12.0), cx + 300);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx, cy + 164, 120, 34), "inHg", self.settings.pressure_unit == PressureUnit::InHg, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + 130, cy + 164, 120, 34), "hPa", self.settings.pressure_unit == PressureUnit::HPa, accent, accent_text, card_bg, card_border, text_primary);

        draw_text_rgba32(buf, w, cx, cy + 210, "App theme", text_secondary, TextStyle::bold(12.0), cx + 300);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx, cy + 232, 110, 34), "Win11 Dark", self.settings.theme == WeatherTheme::Win11Dark, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + 118, cy + 232, 110, 34), "Win11 Light", self.settings.theme == WeatherTheme::Win11Light, accent, accent_text, card_bg, card_border, text_primary);
        draw_pill_button(buf, w, h, UwpWeatherRect::new(cx + 236, cy + 232, 110, 34), "Win10 Fluent", self.settings.theme == WeatherTheme::Win10Light, accent, accent_text, card_bg, card_border, text_primary);

        draw_checkbox_row(buf, w, h, UwpWeatherRect::new(cx, cy + 292, 260, 28), "Always detect my location", self.settings.auto_detect_location, accent, card_bg, card_border, text_primary);
        draw_checkbox_row(buf, w, h, UwpWeatherRect::new(cx, cy + 328, 260, 28), "Show severe weather alerts", self.settings.severe_alerts_enabled, accent, card_bg, card_border, text_primary);

        // Signed-in account profile card
        let acct_y = cy + 370;
        let cw = layout.content.w - 32;
        if acct_y + 64 <= (h as i32) - 8 {
            draw_card_rgba32(buf, w, h, UwpWeatherRect::new(cx, acct_y, cw, 62), card_bg, card_border);
            let hdr = format!("Account: {}", self.account_name);
            draw_text_rgba32(buf, w, cx + 14, acct_y + 10, &hdr, text_primary, TextStyle::bold(12.5), cx + cw - 14);
            let sub = format!("{}  |  Profile: C:\\Users\\user", self.account_email);
            draw_text_rgba32(buf, w, cx + 14, acct_y + 34, &sub, text_secondary, TextStyle::regular(11.0), cx + cw - 14);
        }
    }
}

// ---------------------------------------------------------------------------
// RGBA32 drawing helpers (pure safe Rust)
// ---------------------------------------------------------------------------

fn condition_sky_gradient(cond: WeatherCondition, dark: bool) -> ([u8; 4], [u8; 4]) {
    match cond {
        WeatherCondition::Sunny => {
            if dark {
                ([0x1E, 0x4E, 0x8C, 0xFF], [0x15, 0x32, 0x5B, 0xFF])
            } else {
                ([0x25, 0x74, 0xC9, 0xFF], [0x4E, 0x9A, 0xE8, 0xFF])
            }
        }
        WeatherCondition::PartlyCloudy => ([0x25, 0x4B, 0x7A, 0xFF], [0x1A, 0x2F, 0x4D, 0xFF]),
        WeatherCondition::Cloudy | WeatherCondition::Fog => ([0x37, 0x41, 0x51, 0xFF], [0x1F, 0x29, 0x37, 0xFF]),
        WeatherCondition::Rain | WeatherCondition::Thunderstorm => ([0x1E, 0x29, 0x3B, 0xFF], [0x0F, 0x17, 0x2A, 0xFF]),
        WeatherCondition::Snow => ([0x33, 0x4E, 0x68, 0xFF], [0x24, 0x3B, 0x53, 0xFF]),
        WeatherCondition::ClearNight => ([0x0F, 0x17, 0x2A, 0xFF], [0x1E, 0x1B, 0x4B, 0xFF]),
    }
}

const fn uv_color(uv: u8) -> [u8; 4] {
    if uv <= 2 {
        [0x22, 0xC5, 0x5E, 0xFF]
    } else if uv <= 5 {
        [0xEA, 0xB3, 0x08, 0xFF]
    } else if uv <= 7 {
        [0xF9, 0x73, 0x16, 0xFF]
    } else {
        [0xEF, 0x44, 0x44, 0xFF]
    }
}

const fn aqi_color(aqi: u16) -> [u8; 4] {
    if aqi <= 50 {
        [0x22, 0xC5, 0x5E, 0xFF]
    } else if aqi <= 100 {
        [0xEA, 0xB3, 0x08, 0xFF]
    } else if aqi <= 150 {
        [0xF9, 0x73, 0x16, 0xFF]
    } else {
        [0xEF, 0x44, 0x44, 0xFF]
    }
}

fn fill_rect_rgba32(buf: &mut [u8], w: usize, h: usize, rect: UwpWeatherRect, rgba: [u8; 4]) {
    let x0 = rect.x.max(0).min(w as i32) as usize;
    let y0 = rect.y.max(0).min(h as i32) as usize;
    let x1 = (rect.x + rect.w).max(0).min(w as i32) as usize;
    let y1 = (rect.y + rect.h).max(0).min(h as i32) as usize;
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let off = row + x * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn fill_vgradient_rgba32(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: UwpWeatherRect,
    top: [u8; 4],
    bot: [u8; 4],
) {
    let x0 = rect.x.max(0).min(w as i32) as usize;
    let y0 = rect.y.max(0).min(h as i32) as usize;
    let x1 = (rect.x + rect.w).max(0).min(w as i32) as usize;
    let y1 = (rect.y + rect.h).max(0).min(h as i32) as usize;
    let span = (y1.saturating_sub(y0)).max(1);
    for y in y0..y1 {
        let t = y - y0;
        let c = [
            ((top[0] as usize * (span - t) + bot[0] as usize * t) / span) as u8,
            ((top[1] as usize * (span - t) + bot[1] as usize * t) / span) as u8,
            ((top[2] as usize * (span - t) + bot[2] as usize * t) / span) as u8,
            0xFF,
        ];
        let row = y * w * 4;
        for x in x0..x1 {
            let off = row + x * 4;
            buf[off..off + 4].copy_from_slice(&c);
        }
    }
}

fn stroke_rect_rgba32(buf: &mut [u8], w: usize, h: usize, rect: UwpWeatherRect, rgba: [u8; 4]) {
    if rect.w <= 0 || rect.h <= 0 {
        return;
    }
    fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(rect.x, rect.y, rect.w, 1), rgba);
    fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(rect.x, rect.y + rect.h - 1, rect.w, 1), rgba);
    fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(rect.x, rect.y, 1, rect.h), rgba);
    fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(rect.x + rect.w - 1, rect.y, 1, rect.h), rgba);
}

fn draw_card_rgba32(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: UwpWeatherRect,
    bg: [u8; 4],
    border: [u8; 4],
) {
    fill_rect_rgba32(buf, w, h, rect, bg);
    stroke_rect_rgba32(buf, w, h, rect, border);
}

fn fill_circle_rgba32(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, radius: i32, rgba: [u8; 4]) {
    let r2 = radius * radius;
    let y0 = (cy - radius).max(0);
    let y1 = (cy + radius).min(h as i32 - 1);
    let x0 = (cx - radius).max(0);
    let x1 = (cx + radius).min(w as i32 - 1);
    for y in y0..=y1 {
        let dy = y - cy;
        let row = (y as usize) * w * 4;
        for x in x0..=x1 {
            let dx = x - cx;
            if dx * dx + dy * dy <= r2 {
                let off = row + (x as usize) * 4;
                buf[off..off + 4].copy_from_slice(&rgba);
            }
        }
    }
}

fn draw_weather_icon(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, r: i32, cond: WeatherCondition) {
    let sun_col = [0xFB, 0xBF, 0x24, 0xFF];
    let cloud_col = [0xE2, 0xE8, 0xF0, 0xFF];
    let rain_col = [0x38, 0xBD, 0xF8, 0xFF];
    let snow_col = [0xF8, 0xFA, 0xFC, 0xFF];
    match cond {
        WeatherCondition::Sunny => {
            fill_circle_rgba32(buf, w, h, cx, cy, (r * 3) / 4, sun_col);
        }
        WeatherCondition::PartlyCloudy => {
            fill_circle_rgba32(buf, w, h, cx - r / 3, cy - r / 4, r / 2, sun_col);
            fill_circle_rgba32(buf, w, h, cx + r / 6, cy + r / 6, r / 2, cloud_col);
            fill_circle_rgba32(buf, w, h, cx - r / 4, cy + r / 4, (r * 2) / 5, cloud_col);
        }
        WeatherCondition::Cloudy | WeatherCondition::Fog => {
            fill_circle_rgba32(buf, w, h, cx, cy, r / 2, cloud_col);
            fill_circle_rgba32(buf, w, h, cx - r / 3, cy + r / 5, (r * 2) / 5, cloud_col);
            fill_circle_rgba32(buf, w, h, cx + r / 3, cy + r / 5, (r * 2) / 5, cloud_col);
        }
        WeatherCondition::Rain | WeatherCondition::Thunderstorm => {
            fill_circle_rgba32(buf, w, h, cx, cy - r / 6, r / 2, cloud_col);
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(cx - r / 3, cy + r / 3, 2, r / 2), rain_col);
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(cx, cy + r / 3, 2, r / 2), rain_col);
            fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(cx + r / 3, cy + r / 3, 2, r / 2), rain_col);
        }
        WeatherCondition::Snow => {
            fill_circle_rgba32(buf, w, h, cx, cy - r / 6, r / 2, cloud_col);
            fill_circle_rgba32(buf, w, h, cx - r / 3, cy + r / 2, 2, snow_col);
            fill_circle_rgba32(buf, w, h, cx, cy + (r * 2) / 3, 2, snow_col);
            fill_circle_rgba32(buf, w, h, cx + r / 3, cy + r / 2, 2, snow_col);
        }
        WeatherCondition::ClearNight => {
            fill_circle_rgba32(buf, w, h, cx, cy, (r * 3) / 5, [0xFD, 0xE6, 0x8A, 0xFF]);
            fill_circle_rgba32(buf, w, h, cx + r / 4, cy - r / 5, r / 2, [0x14, 0x1B, 0x33, 0xFF]);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_pill_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: UwpWeatherRect,
    label: &str,
    active: bool,
    accent: [u8; 4],
    accent_text: [u8; 4],
    card_bg: [u8; 4],
    card_border: [u8; 4],
    text_primary: [u8; 4],
) {
    draw_card_rgba32(
        buf,
        w,
        h,
        rect,
        if active { accent } else { card_bg },
        if active { accent } else { card_border },
    );
    draw_text_rgba32(
        buf,
        w,
        rect.x + 8,
        rect.y + (rect.h - 12) / 2,
        label,
        if active { accent_text } else { text_primary },
        if active { TextStyle::bold(11.0) } else { TextStyle::regular(11.0) },
        rect.x + rect.w - 4,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_checkbox_row(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: UwpWeatherRect,
    label: &str,
    checked: bool,
    accent: [u8; 4],
    card_bg: [u8; 4],
    card_border: [u8; 4],
    text_primary: [u8; 4],
) {
    let box_rect = UwpWeatherRect::new(rect.x, rect.y + 5, 18, 18);
    draw_card_rgba32(buf, w, h, box_rect, if checked { accent } else { card_bg }, if checked { accent } else { card_border });
    if checked {
        fill_rect_rgba32(buf, w, h, UwpWeatherRect::new(box_rect.x + 4, box_rect.y + 4, 10, 10), [0xFF, 0xFF, 0xFF, 0xFF]);
    }
    draw_text_rgba32(buf, w, rect.x + 26, rect.y + 8, label, text_primary, TextStyle::regular(12.0), rect.x + rect.w);
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resource_tables_and_dialog_specs() {
        assert_eq!(ALL_DIALOG_SPECS.len(), 6);
        assert_eq!(ALL_MENU_TREES.len(), 2);
        assert!(UWP_WEATHER_ACCELERATORS.len() >= 8);
        assert_eq!(DIALOG_FORECAST.res_id, IDD_WEATHER_FORECAST);
        assert_eq!(DIALOG_MAPS.res_id, IDD_WEATHER_MAPS);
        assert_eq!(DIALOG_SETTINGS.res_id, IDD_WEATHER_SETTINGS);
        assert_eq!(WEATHER_PE_FILE_NAME, "Microsoft.Msn.Weather.exe");
    }

    #[test]
    fn test_unit_conversions_and_labels() {
        assert_eq!(temp_convert(32, TempUnit::Fahrenheit), 32);
        assert_eq!(temp_convert(32, TempUnit::Celsius), 0);
        assert_eq!(temp_convert(68, TempUnit::Celsius), 20);
        assert_eq!(temp_convert(212, TempUnit::Celsius), 100);
        assert_eq!(temp_convert(14, TempUnit::Celsius), -10);

        assert_eq!(wind_convert(10, WindUnit::Mph), 10);
        assert_eq!(wind_convert(10, WindUnit::Kmh), 16);
        assert_eq!(wind_convert(10, WindUnit::Ms), 4);

        assert_eq!(pressure_hpa(3000), 1016);
        assert_eq!(format_pressure(3008, PressureUnit::InHg), "30.08 inHg");
        assert_eq!(format_pressure(3008, PressureUnit::HPa), "1019 hPa");

        assert_eq!(uv_label(1), "Low");
        assert_eq!(uv_label(4), "Moderate");
        assert_eq!(uv_label(7), "High");
        assert_eq!(uv_label(9), "Very High");
        assert_eq!(uv_label(11), "Extreme");

        assert_eq!(aqi_label(28), "Good");
        assert_eq!(aqi_label(75), "Moderate");
        assert_eq!(aqi_label(130), "Sensitive");
        assert_eq!(aqi_label(180), "Unhealthy");
        assert_eq!(aqi_label(250), "Hazardous");
    }

    #[test]
    fn test_navigation_and_unit_toggles() {
        let mut app = UwpWeatherApp::new();
        assert_eq!(app.page, WeatherPage::Forecast);
        assert_eq!(app.current_city().name, "Seattle");

        assert!(app.dispatch_command(ID_NAV_MAPS));
        assert_eq!(app.page, WeatherPage::Maps);
        assert!(app.dispatch_command(ID_NAV_HOURLY));
        assert_eq!(app.page, WeatherPage::Hourly);
        assert!(app.dispatch_command(ID_NAV_HISTORICAL));
        assert_eq!(app.page, WeatherPage::Historical);
        assert!(app.dispatch_command(ID_NAV_LOCATIONS));
        assert_eq!(app.page, WeatherPage::Locations);
        assert!(app.dispatch_command(ID_NAV_SETTINGS));
        assert_eq!(app.page, WeatherPage::Settings);
        assert!(app.dispatch_command(ID_NAV_FORECAST));
        assert_eq!(app.page, WeatherPage::Forecast);

        assert!(app.dispatch_command(ID_HDR_UNIT_C));
        assert_eq!(app.settings.temp_unit, TempUnit::Celsius);
        assert!(app.dispatch_command(ID_SET_WIND_KMH));
        assert_eq!(app.settings.wind_unit, WindUnit::Kmh);
        assert!(app.dispatch_command(ID_SET_PRESS_HPA));
        assert_eq!(app.settings.pressure_unit, PressureUnit::HPa);
        assert!(app.dispatch_command(ID_SET_THEME_LIGHT));
        assert_eq!(app.settings.theme, WeatherTheme::Win11Light);
    }

    #[test]
    fn test_hourly_scroll_and_day_selection() {
        let mut app = UwpWeatherApp::new();
        assert_eq!(app.hourly_scroll, 0);
        assert!(app.dispatch_command(ID_HOURLY_NEXT));
        assert_eq!(app.hourly_scroll, 4);
        assert!(app.dispatch_command(ID_HOURLY_SLOT_BASE + 2));
        assert_eq!(app.selected_hour, 6);
        assert!(app.dispatch_command(ID_HOURLY_PREV));
        assert_eq!(app.hourly_scroll, 0);

        assert!(app.dispatch_command(ID_DAY_CARD_BASE + 5));
        assert_eq!(app.selected_day, 5);

        assert!(!app.alert_dismissed);
        assert!(app.dispatch_command(ID_ALERT_DISMISS));
        assert!(app.alert_dismissed);
    }

    #[test]
    fn test_locations_add_pin_remove_and_cycle() {
        let mut app = UwpWeatherApp::new();
        assert_eq!(app.cities.len(), 4);
        assert!(app.cities[0].pinned);

        assert!(app.dispatch_command(ID_HDR_LOC_NEXT));
        assert_eq!(app.active_city, 1);
        assert_eq!(app.current_city().name, "New York");

        assert!(app.dispatch_command(ID_HDR_LOC_PIN));
        assert!(!app.cities[0].pinned);
        assert!(app.cities[1].pinned);

        assert!(app.dispatch_command(ID_LOC_ADD_NEXT));
        assert_eq!(app.cities.len(), 5);
        assert_eq!(app.cities[4].name, "San Francisco");

        assert!(app.dispatch_command(ID_LOC_REMOVE_BASE + 1));
        assert_eq!(app.cities.len(), 4);
        assert!(app.cities[0].pinned);
    }

    #[test]
    fn test_maps_layers_zoom_and_tick() {
        let mut app = UwpWeatherApp::new();
        assert!(app.dispatch_command(ID_NAV_MAPS));
        assert!(app.dispatch_command(ID_MAP_LAYER_PRECIP));
        assert_eq!(app.map_layer, MapLayer::Precip);

        assert!(app.dispatch_command(ID_MAP_ZOOM_IN));
        assert_eq!(app.map_zoom, UWP_WEATHER_MAP_ZOOM_DEF + 1);
        assert!(app.dispatch_command(ID_MAP_ZOOM_RESET));
        assert_eq!(app.map_zoom, UWP_WEATHER_MAP_ZOOM_DEF);

        assert!(app.dispatch_command(ID_MAP_PLAY_PAUSE));
        assert!(app.map_playing);
        assert_eq!(app.wnd_proc(UWP_WM_TIMER, UWP_TIMER_ID_TICK, 500), 0);
        assert_eq!(app.map_frame, 2);
    }

    #[test]
    fn test_layout_hit_testing_and_wndproc_clicks() {
        let mut app = UwpWeatherApp::new();
        let layout = app.compute_layout();
        assert!(layout.hits.len() >= 25);

        let nav_maps = layout.hit_rect(ID_NAV_MAPS).expect("maps nav hit rect");
        let lparam = ((nav_maps.y + 10) << 16) | ((nav_maps.x + 10) & 0xFFFF);
        assert_eq!(app.wnd_proc(UWP_WM_LBUTTONDOWN, 0, lparam), 0);
        assert_eq!(app.page, WeatherPage::Maps);

        assert_eq!(app.wnd_proc(UWP_WM_KEYDOWN, UWP_VK_1, 0), 0);
        assert_eq!(app.page, WeatherPage::Forecast);

        let layout_fc = app.compute_layout();
        let day3 = layout_fc.hit_rect(ID_DAY_CARD_BASE + 3).expect("day 3 hit rect");
        let lp_day = ((day3.y + 10) << 16) | ((day3.x + 10) & 0xFFFF);
        assert_eq!(app.wnd_proc(UWP_WM_LBUTTONDOWN, 0, lp_day), 0);
        assert_eq!(app.selected_day, 3);

        assert_eq!(app.wnd_proc(UWP_WM_CLOSE, 0, 0), 0);
        assert!(app.closed);
    }

    #[test]
    fn test_dialog_tree_synchronization() {
        let mut app = UwpWeatherApp::new();
        let tree_f = app.dialog_tree();
        assert_eq!(tree_f.get_dlg_item_text(ID_CUR_TEMP_LABEL), Some("56 F"));
        assert_eq!(tree_f.get_dlg_item_text(ID_METRIC_HUMIDITY), Some("Humidity: 74%"));

        app.dispatch_command(ID_HDR_UNIT_C);
        let tree_c = app.dialog_tree();
        assert_eq!(tree_c.get_dlg_item_text(ID_CUR_TEMP_LABEL), Some("13 C"));

        app.dispatch_command(ID_NAV_SETTINGS);
        let tree_s = app.dialog_tree();
        assert_eq!(tree_s.get_dlg_item_text(ID_PAGE_TITLE), Some("Settings"));
    }

    #[test]
    fn test_rgba32_rendering_all_pages_and_themes() {
        let mut app = UwpWeatherApp::new();
        let pages = [
            WeatherPage::Forecast,
            WeatherPage::Maps,
            WeatherPage::Hourly,
            WeatherPage::Historical,
            WeatherPage::Locations,
            WeatherPage::Settings,
        ];
        let themes = [
            WeatherTheme::Win11Dark,
            WeatherTheme::Win11Light,
            WeatherTheme::Win10Light,
        ];
        for theme in themes {
            app.settings.theme = theme;
            for page in pages {
                app.page = page;
                let (w, h, rgba) = app.render_rgba32();
                assert_eq!(w, UWP_WEATHER_DEFAULT_W as u32);
                assert_eq!(h, UWP_WEATHER_DEFAULT_H as u32);
                assert_eq!(rgba.len(), (w * h * 4) as usize);
                assert!(rgba.chunks_exact(4).any(|px| px[3] == 0xFF && px[0] != px[2]));
            }
        }
    }

    #[test]
    fn interactive_location_search_hover_units_darcy_identity_and_host_truetype_render() {
        use std::cell::Cell;
        use crate::ported::text_render::install_host_text_renderer;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = UwpWeatherApp::new();
        assert_eq!(app.account_name, "Darcy Reed");
        assert_eq!(app.account_email, "darcy.reed@vibeos.local");
        assert_eq!(app.wnd_proc(UWP_WM_SIZE, 0, (640 << 16) | 960), 0);

        let fb_idle = app.render_rgba32_sized(960, 640);

        // Hover Locations nav item via UWP_WM_MOUSEMOVE -> updates hovered_id and pixels
        let layout = app.compute_layout();
        let loc_nav = layout.hit_rect(ID_NAV_LOCATIONS).expect("locations nav");
        let lp_nav = ((loc_nav.y + 10) << 16) | (loc_nav.x + 12);
        assert_eq!(app.wnd_proc(UWP_WM_MOUSEMOVE, 0, lp_nav), 0);
        assert_eq!(app.hovered_id, ID_NAV_LOCATIONS);
        let fb_hover = app.render_rgba32_sized(960, 640);
        assert_ne!(fb_idle, fb_hover);

        // Click Locations nav item
        assert_eq!(app.wnd_proc(UWP_WM_LBUTTONDOWN, 0, lp_nav), 0);
        assert_eq!(app.page, WeatherPage::Locations);
        let fb_loc = app.render_rgba32_sized(960, 640);
        assert_ne!(fb_hover, fb_loc);

        // Click location search box, type "New" via UWP_WM_CHAR, verify filtering + pixel diff
        let loc_layout = app.compute_layout();
        let search_r = loc_layout.hit_rect(ID_LOC_SEARCH_BOX).expect("search box");
        let lp_search = ((search_r.y + 12) << 16) | (search_r.x + 20);
        assert_eq!(app.wnd_proc(UWP_WM_LBUTTONDOWN, 0, lp_search), 0);
        assert!(app.location_search_focused);
        for ch in "New".chars() {
            assert_eq!(app.wnd_proc(UWP_WM_CHAR, ch as u32, 0), 0);
        }
        assert_eq!(app.location_search, "New");
        let filtered = app.filtered_city_indices();
        assert_eq!(filtered.len(), 1);
        let fb_filtered = app.render_rgba32_sized(960, 640);
        assert_ne!(fb_loc, fb_filtered);

        // Verify host TrueType text renderer draw & measure callbacks fire while focused with text
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32_sized(960, 640);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
        drop(_guard);

        // Click clear button and verify filter resets
        let clr_layout = app.compute_layout();
        let clr_r = clr_layout.hit_rect(ID_LOC_SEARCH_CLEAR).expect("clear btn");
        let lp_clr = ((clr_r.y + 10) << 16) | (clr_r.x + 10);
        assert_eq!(app.wnd_proc(UWP_WM_LBUTTONDOWN, 0, lp_clr), 0);
        assert!(app.location_search.is_empty());
        assert_eq!(app.filtered_city_indices().len(), app.cities.len());

        // Press Enter to unfocus, then 'C' to toggle Celsius with pixel diff on Forecast
        assert_eq!(app.wnd_proc(UWP_WM_KEYDOWN, UWP_VK_RETURN, 0), 0);
        assert!(!app.location_search_focused);
        assert_eq!(app.wnd_proc(UWP_WM_KEYDOWN, UWP_VK_1, 0), 0);
        let fb_f = app.render_rgba32_sized(960, 640);
        assert_eq!(app.wnd_proc(UWP_WM_KEYDOWN, UWP_VK_C, 0), 0);
        assert_eq!(app.settings.temp_unit, TempUnit::Celsius);
        let fb_c = app.render_rgba32_sized(960, 640);
        assert_ne!(fb_f, fb_c);
    }
}
