//! Reassembled `comdlg32.dll` standard dialogs: `ChooseColorW` (dialog ID 10)
//! and `PrintDlgW` (`PRINTDLGORD`, dialog ID 1538).
//!
//! Provides authentic NT 5.1 `RT_DIALOG` `RecompDialogSpec` templates,
//! `RecompDialogTree` instantiation, Win32 `CHOOSECOLORW` / `PRINTDLGW` /
//! `DEVMODEW` / `DEVNAMES` data structures, 0..240 integer HLS-to-RGB and
//! RGB-to-HLS conversion, interactive state machines, `CommDlgExtendedError`
//! reporting, and classic Windows RGBA32 rendering.

#![forbid(unsafe_code)]

use crate::ported::text_render::{TextStyle, draw_text_rgba32};
use crate::recomp::{
    DialogBaseUnits, PxRect, RecompControlSpec, RecompDialogSpec, RecompDialogTree,
};

// ============================================================================
// Common Win32 Window Styles, Dialog Styles, and Messages
// ============================================================================

pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_DISABLED: u32 = 0x0800_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const WS_CLIPCHILDREN: u32 = 0x0200_0000;
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_BORDER: u32 = 0x0080_0000;
pub const WS_DLGFRAME: u32 = 0x0040_0000;
pub const WS_VSCROLL: u32 = 0x0020_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
pub const WS_GROUP: u32 = 0x0002_0000;
pub const WS_TABSTOP: u32 = 0x0001_0000;
pub const WS_POPUP: u32 = 0x8000_0000;

pub const DS_MODALFRAME: u32 = 0x0080;
pub const DS_3DLOOK: u32 = 0x0004;
pub const DS_SETFONT: u32 = 0x0040;
pub const DS_CONTEXTHELP: u32 = 0x2000;

pub const WS_EX_CLIENTEDGE: u32 = 0x0000_0200;
pub const WS_EX_STATICEDGE: u32 = 0x0002_0000;

pub const BS_PUSHBUTTON: u32 = 0x0000;
pub const BS_DEFPUSHBUTTON: u32 = 0x0001;
pub const BS_AUTOCHECKBOX: u32 = 0x0003;
pub const BS_GROUPBOX: u32 = 0x0007;
pub const BS_AUTORADIOBUTTON: u32 = 0x0009;

pub const SS_LEFT: u32 = 0x0000;
pub const SS_RIGHT: u32 = 0x0002;
pub const SS_ICON: u32 = 0x0003;
pub const SS_SIMPLE: u32 = 0x000B;
pub const SS_SUNKEN: u32 = 0x1000;

pub const ES_LEFT: u32 = 0x0000;
pub const ES_AUTOHSCROLL: u32 = 0x0080;
pub const ES_NUMBER: u32 = 0x2000;

pub const CBS_DROPDOWNLIST: u32 = 0x0003;
pub const CBS_SORT: u32 = 0x0100;

pub const BN_CLICKED: u16 = 0;
pub const EN_CHANGE: u16 = 0x0300;
pub const CBN_SELCHANGE: u16 = 1;

pub const IDOK: u32 = 1;
pub const IDCANCEL: u32 = 2;
pub const PSH_HELP: u32 = 1038;
pub const IDC_STATIC: u32 = 0xFFFF;

// ============================================================================
// CommDlgExtendedError Constants (cderr.h)
// ============================================================================

pub const CDERR_NONE: u32 = 0x0000;
pub const CDERR_STRUCTSIZE: u32 = 0x0001;
pub const CDERR_INITIALIZATION: u32 = 0x0002;
pub const CDERR_NOTEMPLATE: u32 = 0x0003;
pub const CDERR_NOHINSTANCE: u32 = 0x0004;
pub const CDERR_LOADSTRFAILURE: u32 = 0x0005;
pub const CDERR_FINDRESFAILURE: u32 = 0x0006;
pub const CDERR_LOADRESFAILURE: u32 = 0x0007;
pub const CDERR_LOCKRESFAILURE: u32 = 0x0008;
pub const CDERR_MEMALLOCFAILURE: u32 = 0x0009;
pub const CDERR_MEMLOCKFAILURE: u32 = 0x000A;
pub const CDERR_NOHOOK: u32 = 0x000B;

pub const PDERR_PRINTERCODES: u32 = 0x1000;
pub const PDERR_SETUPFAILURE: u32 = 0x1001;
pub const PDERR_PARSEFAILURE: u32 = 0x1002;
pub const PDERR_RETDEFFAILURE: u32 = 0x1003;
pub const PDERR_LOADDRVFAILURE: u32 = 0x1004;
pub const PDERR_GETDEVMODEFAIL: u32 = 0x1005;
pub const PDERR_INITFAILURE: u32 = 0x1006;
pub const PDERR_NODEVICES: u32 = 0x1007;
pub const PDERR_NODEFAULTPRN: u32 = 0x1008;
pub const PDERR_DNDMMISMATCH: u32 = 0x1009;
pub const PDERR_CREATEICFAILURE: u32 = 0x100A;
pub const PDERR_PRINTERNOTFOUND: u32 = 0x100B;
pub const PDERR_DEFAULTDIFFERENT: u32 = 0x100C;

/// Modal dialog termination state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DialogOutcome {
    Pending,
    Ok,
    Cancel,
    Error(u32),
}

// ============================================================================
// Color Helpers & Authentic Win32 0..240 HLS/RGB Math (comdlg32.dll)
// ============================================================================

/// Win32 `HLSMAX` range (0..240). Hue wraps at 240 (0..239).
pub const HLSMAX: i32 = 240;
/// Win32 `RGBMAX` range (0..255).
pub const RGBMAX: i32 = 255;
/// Win32 `UNDEFINED` hue value for achromatic colors (`HLSMAX * 2 / 3 = 160`).
pub const UNDEFINED_HUE: u16 = 160;

/// Packs `(r, g, b)` into a Win32 `COLORREF` (`0x00BBGGRR`).
pub const fn rgb_to_colorref(r: u8, g: u8, b: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

/// Unpacks a Win32 `COLORREF` (`0x00BBGGRR`) into `(r, g, b)`.
pub const fn colorref_to_rgb(colorref: u32) -> (u8, u8, u8) {
    (
        (colorref & 0xFF) as u8,
        ((colorref >> 8) & 0xFF) as u8,
        ((colorref >> 16) & 0xFF) as u8,
    )
}

/// Unpacks a Win32 `COLORREF` into opaque `[R, G, B, 0xFF]` RGBA bytes.
pub const fn colorref_to_rgba(colorref: u32) -> [u8; 4] {
    let (r, g, b) = colorref_to_rgb(colorref);
    [r, g, b, 0xFF]
}

/// Win32 HLS triple in the `comdlg32.dll` 0..240 scale.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HlsColor {
    pub hue: u16,
    pub lum: u16,
    pub sat: u16,
}

/// Converts `(r, g, b)` to Win32 `comdlg32.dll` 0..240 HLS using exact integer
/// arithmetic matching Microsoft's `RGBtoHLS` implementation.
pub fn rgb_to_hls(r: u8, g: u8, b: u8) -> HlsColor {
    let ri = r as i32;
    let gi = g as i32;
    let bi = b as i32;

    let c_max = ri.max(gi).max(bi);
    let c_min = ri.min(gi).min(bi);

    let lum = (((c_max + c_min) * HLSMAX) + RGBMAX) / (2 * RGBMAX);

    if c_max == c_min {
        return HlsColor {
            hue: UNDEFINED_HUE,
            lum: lum.clamp(0, HLSMAX) as u16,
            sat: 0,
        };
    }

    let delta = c_max - c_min;
    let sat = if lum <= (HLSMAX / 2) {
        ((delta * HLSMAX) + ((c_max + c_min) / 2)) / (c_max + c_min)
    } else {
        let denom = 2 * RGBMAX - c_max - c_min;
        if denom == 0 {
            0
        } else {
            ((delta * HLSMAX) + (denom / 2)) / denom
        }
    };

    let r_delta = (((c_max - ri) * (HLSMAX / 6)) + (delta / 2)) / delta;
    let g_delta = (((c_max - gi) * (HLSMAX / 6)) + (delta / 2)) / delta;
    let b_delta = (((c_max - bi) * (HLSMAX / 6)) + (delta / 2)) / delta;

    let mut hue = if ri == c_max {
        b_delta - g_delta
    } else if gi == c_max {
        (HLSMAX / 3) + r_delta - b_delta
    } else {
        ((2 * HLSMAX) / 3) + g_delta - r_delta
    };

    if hue < 0 {
        hue += HLSMAX;
    }
    if hue >= HLSMAX {
        hue -= HLSMAX;
    }

    HlsColor {
        hue: hue.clamp(0, HLSMAX - 1) as u16,
        lum: lum.clamp(0, HLSMAX) as u16,
        sat: sat.clamp(0, HLSMAX) as u16,
    }
}

fn hue_to_rgb_component(n1: i32, n2: i32, mut hue: i32) -> i32 {
    if hue < 0 {
        hue += HLSMAX;
    }
    if hue > HLSMAX {
        hue -= HLSMAX;
    }

    if hue < (HLSMAX / 6) {
        n1 + (((n2 - n1) * hue + (HLSMAX / 12)) / (HLSMAX / 6))
    } else if hue < (HLSMAX / 2) {
        n2
    } else if hue < ((HLSMAX * 2) / 3) {
        n1 + (((n2 - n1) * (((HLSMAX * 2) / 3) - hue) + (HLSMAX / 12)) / (HLSMAX / 6))
    } else {
        n1
    }
}

/// Converts Win32 0..240 HLS to `(r, g, b)` using exact integer arithmetic
/// matching Microsoft's `HLStoRGB` implementation in `comdlg32.dll`.
pub fn hls_to_rgb(hue: u16, lum: u16, sat: u16) -> (u8, u8, u8) {
    let h = (hue as i32).rem_euclid(HLSMAX);
    let l = (lum as i32).clamp(0, HLSMAX);
    let s = (sat as i32).clamp(0, HLSMAX);

    if s == 0 {
        let gray = ((l * RGBMAX) + (HLSMAX / 2)) / HLSMAX;
        let g = gray.clamp(0, RGBMAX) as u8;
        return (g, g, g);
    }

    let magic2 = if l <= (HLSMAX / 2) {
        (l * (HLSMAX + s) + (HLSMAX / 2)) / HLSMAX
    } else {
        l + s - ((l * s) + (HLSMAX / 2)) / HLSMAX
    };
    let magic1 = 2 * l - magic2;

    let r = (hue_to_rgb_component(magic1, magic2, h + (HLSMAX / 3)) * RGBMAX + (HLSMAX / 2))
        / HLSMAX;
    let g = (hue_to_rgb_component(magic1, magic2, h) * RGBMAX + (HLSMAX / 2)) / HLSMAX;
    let b = (hue_to_rgb_component(magic1, magic2, h - (HLSMAX / 3)) * RGBMAX + (HLSMAX / 2))
        / HLSMAX;

    (
        r.clamp(0, RGBMAX) as u8,
        g.clamp(0, RGBMAX) as u8,
        b.clamp(0, RGBMAX) as u8,
    )
}

/// Standard 20-color Windows VGA static palette used for `CC_SOLIDCOLOR`
/// nearest-solid snapping and the right half of the `Color|Solid` preview.
pub const WIN32_SOLID_PALETTE_20: [u32; 20] = [
    rgb_to_colorref(0x00, 0x00, 0x00),
    rgb_to_colorref(0x80, 0x00, 0x00),
    rgb_to_colorref(0x00, 0x80, 0x00),
    rgb_to_colorref(0x80, 0x80, 0x00),
    rgb_to_colorref(0x00, 0x00, 0x80),
    rgb_to_colorref(0x80, 0x00, 0x80),
    rgb_to_colorref(0x00, 0x80, 0x80),
    rgb_to_colorref(0xC0, 0xC0, 0xC0),
    rgb_to_colorref(0xC0, 0xDC, 0xC0),
    rgb_to_colorref(0xA6, 0xCA, 0xF0),
    rgb_to_colorref(0xFF, 0xFB, 0xF0),
    rgb_to_colorref(0xA0, 0xA0, 0xA4),
    rgb_to_colorref(0x80, 0x80, 0x80),
    rgb_to_colorref(0xFF, 0x00, 0x00),
    rgb_to_colorref(0x00, 0xFF, 0x00),
    rgb_to_colorref(0xFF, 0xFF, 0x00),
    rgb_to_colorref(0x00, 0x00, 0xFF),
    rgb_to_colorref(0xFF, 0x00, 0xFF),
    rgb_to_colorref(0x00, 0xFF, 0xFF),
    rgb_to_colorref(0xFF, 0xFF, 0xFF),
];

/// Returns the nearest solid color in the classic 20-color Windows system
/// palette using squared Euclidean RGB distance.
pub fn nearest_solid_color(colorref: u32) -> u32 {
    let (r, g, b) = colorref_to_rgb(colorref);
    let mut best = WIN32_SOLID_PALETTE_20[0];
    let mut best_dist = u32::MAX;
    for &entry in &WIN32_SOLID_PALETTE_20 {
        let (er, eg, eb) = colorref_to_rgb(entry);
        let dr = r as i32 - er as i32;
        let dg = g as i32 - eg as i32;
        let db = b as i32 - eb as i32;
        let dist = (dr * dr + dg * dg + db * db) as u32;
        if dist < best_dist {
            best_dist = dist;
            best = entry;
        }
    }
    best
}

// ============================================================================
// ChooseColorW Constants, Basic Palette, and ID 10 RecompDialogSpec
// ============================================================================

pub const CHOOSECOLOR_DLG_ID: u32 = 10;
pub const CHOOSECOLORW_SIZE_32: u32 = 36;
pub const CHOOSECOLORW_SIZE_64: u32 = 72;

// ChooseColorW flags (commdlg.h)
pub const CC_RGBINIT: u32 = 0x0000_0001;
pub const CC_FULLOPEN: u32 = 0x0000_0002;
pub const CC_PREVENTFULLOPEN: u32 = 0x0000_0004;
pub const CC_SHOWHELP: u32 = 0x0000_0008;
pub const CC_ENABLEHOOK: u32 = 0x0000_0010;
pub const CC_ENABLETEMPLATE: u32 = 0x0000_0020;
pub const CC_ENABLETEMPLATEHANDLE: u32 = 0x0000_0040;
pub const CC_SOLIDCOLOR: u32 = 0x0000_0080;
pub const CC_ANYCOLOR: u32 = 0x0000_0100;

// ChooseColor control IDs (colordlg.h)
pub const COLOR_HUESCROLL: u32 = 700;
pub const COLOR_SATSCROLL: u32 = 701;
pub const COLOR_LUMSCROLL: u32 = 702;
pub const COLOR_HUE: u32 = 703;
pub const COLOR_SAT: u32 = 704;
pub const COLOR_LUM: u32 = 705;
pub const COLOR_RED: u32 = 706;
pub const COLOR_GREEN: u32 = 707;
pub const COLOR_BLUE: u32 = 708;
pub const COLOR_CURRENT: u32 = 709;
pub const COLOR_RAINBOW: u32 = 710;
pub const COLOR_SAVE: u32 = 711;
pub const COLOR_ADD: u32 = 712;
pub const COLOR_SOLID: u32 = 713;
pub const COLOR_TUNE: u32 = 714;
pub const COLOR_SCHEMES: u32 = 715;
pub const COLOR_ELEMENT: u32 = 716;
pub const COLOR_SAMPLES: u32 = 717;
pub const COLOR_PALETTE: u32 = 718;
pub const COLOR_MIX: u32 = 719;
pub const COLOR_BOX1: u32 = 720;
pub const COLOR_CUSTOM1: u32 = 721;
pub const COLOR_HUEACCEL: u32 = 723;
pub const COLOR_SATACCEL: u32 = 724;
pub const COLOR_LUMACCEL: u32 = 725;
pub const COLOR_REDACCEL: u32 = 726;
pub const COLOR_GREENACCEL: u32 = 727;
pub const COLOR_BLUEACCEL: u32 = 728;
pub const COLOR_SOLID_LEFT: u32 = 730;
pub const COLOR_SOLID_RIGHT: u32 = 731;

/// Collapsed dialog width in DLUs when custom color picker controls are hidden.
pub const CHOOSE_COLOR_COLLAPSED_CX: i16 = 147;
/// Expanded dialog width in DLUs when custom color picker controls are visible.
pub const CHOOSE_COLOR_EXPANDED_CX: i16 = 298;
/// Dialog height in DLUs.
pub const CHOOSE_COLOR_CY: i16 = 184;

/// Authentic 48 basic colors from Windows `comdlg32.dll` (8 columns x 6 rows,
/// stored in row-major order as Win32 `COLORREF` `0x00BBGGRR`).
pub const BASIC_COLORS_48: [u32; 48] = [
    // Row 0: light pastels
    rgb_to_colorref(255, 128, 128),
    rgb_to_colorref(255, 255, 128),
    rgb_to_colorref(128, 255, 128),
    rgb_to_colorref(0, 255, 128),
    rgb_to_colorref(128, 255, 255),
    rgb_to_colorref(0, 128, 255),
    rgb_to_colorref(255, 128, 192),
    rgb_to_colorref(255, 128, 255),
    // Row 1: saturated primaries
    rgb_to_colorref(255, 0, 0),
    rgb_to_colorref(255, 255, 0),
    rgb_to_colorref(128, 255, 0),
    rgb_to_colorref(0, 255, 64),
    rgb_to_colorref(0, 255, 255),
    rgb_to_colorref(0, 128, 192),
    rgb_to_colorref(128, 128, 192),
    rgb_to_colorref(255, 0, 255),
    // Row 2: medium tones
    rgb_to_colorref(128, 64, 64),
    rgb_to_colorref(255, 128, 64),
    rgb_to_colorref(0, 255, 0),
    rgb_to_colorref(0, 128, 128),
    rgb_to_colorref(0, 64, 128),
    rgb_to_colorref(128, 128, 255),
    rgb_to_colorref(128, 0, 64),
    rgb_to_colorref(255, 0, 128),
    // Row 3: dark tones
    rgb_to_colorref(128, 0, 0),
    rgb_to_colorref(255, 128, 0),
    rgb_to_colorref(0, 128, 0),
    rgb_to_colorref(0, 128, 64),
    rgb_to_colorref(0, 0, 255),
    rgb_to_colorref(0, 0, 160),
    rgb_to_colorref(128, 0, 128),
    rgb_to_colorref(128, 0, 255),
    // Row 4: deep / muted tones
    rgb_to_colorref(64, 0, 0),
    rgb_to_colorref(128, 64, 0),
    rgb_to_colorref(0, 64, 0),
    rgb_to_colorref(0, 64, 64),
    rgb_to_colorref(0, 0, 128),
    rgb_to_colorref(0, 0, 64),
    rgb_to_colorref(64, 0, 64),
    rgb_to_colorref(64, 0, 128),
    // Row 5: grayscale ramp
    rgb_to_colorref(0, 0, 0),
    rgb_to_colorref(128, 128, 0),
    rgb_to_colorref(128, 128, 64),
    rgb_to_colorref(128, 128, 128),
    rgb_to_colorref(64, 128, 128),
    rgb_to_colorref(192, 192, 192),
    rgb_to_colorref(64, 0, 64),
    rgb_to_colorref(255, 255, 255),
];

/// Controls for `comdlg32.dll` `CHOOSECOLOR` dialog (resource ID 10).
pub const CHOOSE_COLOR_CONTROLS: &[RecompControlSpec] = &[
    // Left half: Basic colors & Custom colors
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Basic colors:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 4,
        y: 4,
        cx: 140,
        cy: 9,
    },
    RecompControlSpec {
        id: COLOR_BOX1,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | SS_SIMPLE,
        ex_style: 0,
        x: 4,
        y: 14,
        cx: 140,
        cy: 86,
    },
    RecompControlSpec {
        id: IDC_STATIC,
        class_name: "STATIC",
        text: "&Custom colors:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 4,
        y: 106,
        cx: 140,
        cy: 9,
    },
    RecompControlSpec {
        id: COLOR_CUSTOM1,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | SS_SIMPLE,
        ex_style: 0,
        x: 4,
        y: 116,
        cx: 140,
        cy: 28,
    },
    RecompControlSpec {
        id: COLOR_MIX,
        class_name: "BUTTON",
        text: "&Define Custom Colors >>",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 150,
        cx: 140,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 4,
        y: 166,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 52,
        y: 166,
        cx: 44,
        cy: 14,
    },
    RecompControlSpec {
        id: PSH_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_GROUP | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 100,
        y: 166,
        cx: 44,
        cy: 14,
    },
    // Right half: Custom color rainbow picker, Luminance bar, Color|Solid, HLS & RGB edits
    RecompControlSpec {
        id: COLOR_RAINBOW,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_SIMPLE | SS_SUNKEN,
        ex_style: WS_EX_STATICEDGE,
        x: 152,
        y: 4,
        cx: 118,
        cy: 116,
    },
    RecompControlSpec {
        id: COLOR_LUMSCROLL,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_SIMPLE | SS_SUNKEN,
        ex_style: WS_EX_STATICEDGE,
        x: 280,
        y: 4,
        cx: 8,
        cy: 116,
    },
    RecompControlSpec {
        id: COLOR_CURRENT,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_SIMPLE | SS_SUNKEN,
        ex_style: WS_EX_STATICEDGE,
        x: 152,
        y: 124,
        cx: 40,
        cy: 26,
    },
    RecompControlSpec {
        id: COLOR_SOLID,
        class_name: "STATIC",
        text: "Color|S&olid",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 152,
        y: 151,
        cx: 40,
        cy: 9,
    },
    RecompControlSpec {
        id: COLOR_HUEACCEL,
        class_name: "STATIC",
        text: "Hu&e:",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 194,
        y: 126,
        cx: 20,
        cy: 9,
    },
    RecompControlSpec {
        id: COLOR_HUE,
        class_name: "EDIT",
        text: "160",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 216,
        y: 124,
        cx: 18,
        cy: 12,
    },
    RecompControlSpec {
        id: COLOR_SATACCEL,
        class_name: "STATIC",
        text: "&Sat:",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 194,
        y: 140,
        cx: 20,
        cy: 9,
    },
    RecompControlSpec {
        id: COLOR_SAT,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 216,
        y: 138,
        cx: 18,
        cy: 12,
    },
    RecompControlSpec {
        id: COLOR_LUMACCEL,
        class_name: "STATIC",
        text: "&Lum:",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 194,
        y: 154,
        cx: 20,
        cy: 9,
    },
    RecompControlSpec {
        id: COLOR_LUM,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 216,
        y: 152,
        cx: 18,
        cy: 12,
    },
    RecompControlSpec {
        id: COLOR_REDACCEL,
        class_name: "STATIC",
        text: "&Red:",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 243,
        y: 126,
        cx: 24,
        cy: 9,
    },
    RecompControlSpec {
        id: COLOR_RED,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 269,
        y: 124,
        cx: 18,
        cy: 12,
    },
    RecompControlSpec {
        id: COLOR_GREENACCEL,
        class_name: "STATIC",
        text: "&Green:",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 243,
        y: 140,
        cx: 24,
        cy: 9,
    },
    RecompControlSpec {
        id: COLOR_GREEN,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 269,
        y: 138,
        cx: 18,
        cy: 12,
    },
    RecompControlSpec {
        id: COLOR_BLUEACCEL,
        class_name: "STATIC",
        text: "Bl&ue:",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 243,
        y: 154,
        cx: 24,
        cy: 9,
    },
    RecompControlSpec {
        id: COLOR_BLUE,
        class_name: "EDIT",
        text: "0",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 269,
        y: 152,
        cx: 18,
        cy: 12,
    },
    RecompControlSpec {
        id: COLOR_ADD,
        class_name: "BUTTON",
        text: "&Add to Custom Colors",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 152,
        y: 166,
        cx: 142,
        cy: 14,
    },
];

/// Authentic `comdlg32.dll` `CHOOSECOLOR` dialog template (ID 10).
pub const CHOOSE_COLOR_DIALOG_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: CHOOSECOLOR_DLG_ID,
    title: "Color",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_3DLOOK | DS_SETFONT | DS_CONTEXTHELP,
    ex_style: 0,
    x: 2,
    y: 0,
    cx: CHOOSE_COLOR_EXPANDED_CX,
    cy: CHOOSE_COLOR_CY,
    controls: CHOOSE_COLOR_CONTROLS,
};

/// Win32 `CHOOSECOLORW` parameter structure passed to and returned by `ChooseColorW`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChooseColorW {
    pub struct_size: u32,
    pub hwnd_owner: u32,
    pub h_instance: u32,
    pub rgb_result: u32,
    pub custom_colors: [u32; 16],
    pub flags: u32,
    pub cust_data: usize,
    pub template_name: Option<String>,
}

impl Default for ChooseColorW {
    fn default() -> Self {
        Self {
            struct_size: CHOOSECOLORW_SIZE_32,
            hwnd_owner: 0,
            h_instance: 0,
            rgb_result: rgb_to_colorref(0, 0, 0),
            custom_colors: [rgb_to_colorref(255, 255, 255); 16],
            flags: CC_RGBINIT | CC_ANYCOLOR,
            cust_data: 0,
            template_name: None,
        }
    }
}

impl ChooseColorW {
    pub fn validate(&self) -> Result<(), u32> {
        if self.struct_size != CHOOSECOLORW_SIZE_32 && self.struct_size != CHOOSECOLORW_SIZE_64 {
            return Err(CDERR_STRUCTSIZE);
        }
        if (self.flags & CC_ENABLETEMPLATE) != 0 && self.template_name.is_none() {
            return Err(CDERR_NOTEMPLATE);
        }
        if (self.flags & CC_ENABLETEMPLATE) != 0 && self.h_instance == 0 {
            return Err(CDERR_NOHINSTANCE);
        }
        Ok(())
    }
}

/// Interactive state machine for `comdlg32.dll` `ChooseColorW`.
#[derive(Clone, Debug)]
pub struct ChooseColorDialog {
    pub tree: RecompDialogTree,
    pub params: ChooseColorW,
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub hls: HlsColor,
    pub expanded: bool,
    pub selected_basic_idx: Option<usize>,
    pub selected_custom_idx: usize,
    pub focus_on_custom: bool,
    pub outcome: DialogOutcome,
    pub last_error: u32,
    updating_edits: bool,
}

const EXPANDED_CONTROL_IDS: &[u32] = &[
    COLOR_RAINBOW,
    COLOR_LUMSCROLL,
    COLOR_CURRENT,
    COLOR_SOLID,
    COLOR_HUEACCEL,
    COLOR_HUE,
    COLOR_SATACCEL,
    COLOR_SAT,
    COLOR_LUMACCEL,
    COLOR_LUM,
    COLOR_REDACCEL,
    COLOR_RED,
    COLOR_GREENACCEL,
    COLOR_GREEN,
    COLOR_BLUEACCEL,
    COLOR_BLUE,
    COLOR_ADD,
];

impl ChooseColorDialog {
    /// Instantiates a `ChooseColorW` dialog from a `ChooseColorW` parameter block.
    pub fn new(params: ChooseColorW) -> Result<Self, u32> {
        params.validate()?;
        let tree = RecompDialogTree::from_spec(
            &CHOOSE_COLOR_DIALOG_SPEC,
            0x2000,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let mut dlg = Self {
            tree,
            params,
            r: 0,
            g: 0,
            b: 0,
            hls: HlsColor {
                hue: UNDEFINED_HUE,
                lum: 0,
                sat: 0,
            },
            expanded: false,
            selected_basic_idx: Some(40), // Black in row 5, col 0
            selected_custom_idx: 0,
            focus_on_custom: false,
            outcome: DialogOutcome::Pending,
            last_error: CDERR_NONE,
            updating_edits: false,
        };
        dlg.wm_initdialog();
        Ok(dlg)
    }

    /// Runs `WM_INITDIALOG` setup according to `CC_*` flags.
    pub fn wm_initdialog(&mut self) {
        let initial_color = if (self.params.flags & CC_RGBINIT) != 0 {
            let raw = self.params.rgb_result & 0x00FF_FFFF;
            if (self.params.flags & CC_SOLIDCOLOR) != 0 && (self.params.flags & CC_ANYCOLOR) == 0 {
                nearest_solid_color(raw)
            } else {
                raw
            }
        } else {
            rgb_to_colorref(0, 0, 0)
        };

        let prevent_open = (self.params.flags & CC_PREVENTFULLOPEN) != 0;
        let full_open = (self.params.flags & CC_FULLOPEN) != 0 && !prevent_open;
        self.expanded = full_open;

        // Help button visibility
        let show_help = (self.params.flags & CC_SHOWHELP) != 0;
        self.set_control_visible(PSH_HELP, show_help);

        // Define Custom Colors button state
        let mix_enabled = !prevent_open && !full_open;
        self.set_control_enabled(COLOR_MIX, mix_enabled);

        self.apply_expansion_layout();
        self.set_color_from_colorref(initial_color);
    }

    fn apply_expansion_layout(&mut self) {
        let cx = if self.expanded {
            CHOOSE_COLOR_EXPANDED_CX
        } else {
            CHOOSE_COLOR_COLLAPSED_CX
        };
        self.tree.client_size = self.tree.base_units.map_rect(0, 0, cx, CHOOSE_COLOR_CY);
        for &cid in EXPANDED_CONTROL_IDS {
            self.set_control_visible(cid, self.expanded);
        }
    }

    fn set_control_visible(&mut self, control_id: u32, visible: bool) {
        if let Some(c) = self.tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.visible = visible;
        }
    }

    fn set_control_enabled(&mut self, control_id: u32, enabled: bool) {
        if let Some(c) = self.tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.enabled = enabled;
        }
    }

    fn control_rect(&self, control_id: u32) -> Option<PxRect> {
        self.tree
            .children
            .iter()
            .find(|c| c.control_id == control_id)
            .map(|c| c.rect)
    }

    /// Sets the active color from a Win32 `COLORREF`, updating RGB, HLS, swatch match,
    /// and all six edit controls.
    pub fn set_color_from_colorref(&mut self, colorref: u32) {
        let effective = if (self.params.flags & CC_SOLIDCOLOR) != 0
            && (self.params.flags & CC_ANYCOLOR) == 0
        {
            nearest_solid_color(colorref)
        } else {
            colorref & 0x00FF_FFFF
        };
        let (r, g, b) = colorref_to_rgb(effective);
        self.r = r;
        self.g = g;
        self.b = b;
        self.hls = rgb_to_hls(r, g, b);
        self.params.rgb_result = effective;
        self.selected_basic_idx = BASIC_COLORS_48.iter().position(|&c| c == effective);
        self.sync_edit_controls();
    }

    /// Sets the active color from Win32 0..240 HLS coordinates.
    pub fn set_color_from_hls(&mut self, hue: u16, lum: u16, sat: u16) {
        let clamped_h = hue.min((HLSMAX - 1) as u16);
        let clamped_l = lum.min(HLSMAX as u16);
        let clamped_s = sat.min(HLSMAX as u16);
        self.hls = HlsColor {
            hue: clamped_h,
            lum: clamped_l,
            sat: clamped_s,
        };
        let (r, g, b) = hls_to_rgb(clamped_h, clamped_l, clamped_s);
        self.r = r;
        self.g = g;
        self.b = b;
        self.params.rgb_result = rgb_to_colorref(r, g, b);
        self.selected_basic_idx = BASIC_COLORS_48.iter().position(|&c| c == self.params.rgb_result);
        self.sync_edit_controls();
    }

    fn sync_edit_controls(&mut self) {
        self.updating_edits = true;
        self.tree.set_dlg_item_text(COLOR_HUE, self.hls.hue.to_string());
        self.tree.set_dlg_item_text(COLOR_SAT, self.hls.sat.to_string());
        self.tree.set_dlg_item_text(COLOR_LUM, self.hls.lum.to_string());
        self.tree.set_dlg_item_text(COLOR_RED, self.r.to_string());
        self.tree.set_dlg_item_text(COLOR_GREEN, self.g.to_string());
        self.tree.set_dlg_item_text(COLOR_BLUE, self.b.to_string());
        self.updating_edits = false;
    }

    /// Expands the right-hand custom color section (`COLOR_MIX` / 719).
    pub fn expand_custom_colors(&mut self) -> bool {
        if (self.params.flags & CC_PREVENTFULLOPEN) != 0 || self.expanded {
            return false;
        }
        self.expanded = true;
        self.set_control_enabled(COLOR_MIX, false);
        self.apply_expansion_layout();
        true
    }

    /// Adds the current color into the active custom color slot and advances the slot index.
    pub fn add_to_custom_colors(&mut self) {
        let color = self.current_effective_color();
        self.params.custom_colors[self.selected_custom_idx] = color;
        self.selected_custom_idx = (self.selected_custom_idx + 1) % 16;
    }

    /// Returns the color that will be committed on `IDOK` (snapped to solid if `CC_SOLIDCOLOR`).
    pub fn current_effective_color(&self) -> u32 {
        let raw = rgb_to_colorref(self.r, self.g, self.b);
        if (self.params.flags & CC_SOLIDCOLOR) != 0 && (self.params.flags & CC_ANYCOLOR) == 0 {
            nearest_solid_color(raw)
        } else {
            raw
        }
    }

    /// Snaps the current color to the nearest solid palette color (right half of `COLOR_CURRENT`).
    pub fn snap_to_solid(&mut self) {
        let solid = nearest_solid_color(rgb_to_colorref(self.r, self.g, self.b));
        self.set_color_from_colorref(solid);
    }

    /// Selects one of the 48 basic swatches (0..48).
    pub fn select_basic_swatch(&mut self, index: usize) -> bool {
        if index >= BASIC_COLORS_48.len() {
            return false;
        }
        self.focus_on_custom = false;
        self.selected_basic_idx = Some(index);
        self.set_color_from_colorref(BASIC_COLORS_48[index]);
        true
    }

    /// Selects one of the 16 custom color slots (0..16).
    pub fn select_custom_swatch(&mut self, index: usize) -> bool {
        if index >= self.params.custom_colors.len() {
            return false;
        }
        self.focus_on_custom = true;
        self.selected_custom_idx = index;
        self.set_color_from_colorref(self.params.custom_colors[index]);
        true
    }

    /// Handles an edit text change on `COLOR_HUE`..`COLOR_BLUE` (703..=708).
    pub fn set_edit_value(&mut self, control_id: u32, text: &str) -> bool {
        self.tree.set_dlg_item_text(control_id, text);
        self.wm_command(control_id, EN_CHANGE)
    }

    /// Win32 `WM_COMMAND` handler for `ChooseColorW`.
    pub fn wm_command(&mut self, control_id: u32, notify_code: u16) -> bool {
        match control_id {
            IDOK if notify_code == BN_CLICKED => {
                self.params.rgb_result = self.current_effective_color();
                self.outcome = DialogOutcome::Ok;
                true
            }
            IDCANCEL if notify_code == BN_CLICKED => {
                self.outcome = DialogOutcome::Cancel;
                true
            }
            COLOR_MIX if notify_code == BN_CLICKED => self.expand_custom_colors(),
            COLOR_ADD if notify_code == BN_CLICKED => {
                if self.expanded {
                    self.add_to_custom_colors();
                    true
                } else {
                    false
                }
            }
            COLOR_SOLID if notify_code == BN_CLICKED => {
                self.snap_to_solid();
                true
            }
            COLOR_HUE | COLOR_SAT | COLOR_LUM if notify_code == EN_CHANGE => {
                if self.updating_edits {
                    return false;
                }
                let raw = self
                    .tree
                    .get_dlg_item_text(control_id)
                    .and_then(|s| s.trim().parse::<u16>().ok())
                    .unwrap_or(0);
                let mut h = self.hls.hue;
                let mut s = self.hls.sat;
                let mut l = self.hls.lum;
                match control_id {
                    COLOR_HUE => h = raw.min((HLSMAX - 1) as u16),
                    COLOR_SAT => s = raw.min(HLSMAX as u16),
                    COLOR_LUM => l = raw.min(HLSMAX as u16),
                    _ => {}
                }
                self.set_color_from_hls(h, l, s);
                true
            }
            COLOR_RED | COLOR_GREEN | COLOR_BLUE if notify_code == EN_CHANGE => {
                if self.updating_edits {
                    return false;
                }
                let raw = self
                    .tree
                    .get_dlg_item_text(control_id)
                    .and_then(|s| s.trim().parse::<u16>().ok())
                    .unwrap_or(0)
                    .min(255) as u8;
                let (mut r, mut g, mut b) = (self.r, self.g, self.b);
                match control_id {
                    COLOR_RED => r = raw,
                    COLOR_GREEN => g = raw,
                    COLOR_BLUE => b = raw,
                    _ => {}
                }
                self.set_color_from_colorref(rgb_to_colorref(r, g, b));
                true
            }
            _ => false,
        }
    }

    /// Handles a mouse click or drag at client coordinates `(px, py)`.
    pub fn on_mouse_down(&mut self, px: i32, py: i32) -> bool {
        // 1. Check 48 basic swatches (8 cols x 6 rows) in COLOR_BOX1
        if let Some(r) = self.control_rect(COLOR_BOX1) {
            if r.contains(px, py) {
                if let Some(idx) = hit_test_swatch_grid(r, 8, 6, px, py) {
                    return self.select_basic_swatch(idx);
                }
            }
        }
        // 2. Check 16 custom color slots (8 cols x 2 rows) in COLOR_CUSTOM1
        if let Some(r) = self.control_rect(COLOR_CUSTOM1) {
            if r.contains(px, py) {
                if let Some(idx) = hit_test_swatch_grid(r, 8, 2, px, py) {
                    return self.select_custom_swatch(idx);
                }
            }
        }
        // 3. Expanded controls
        if self.expanded {
            if let Some(r) = self.control_rect(COLOR_RAINBOW) {
                if r.contains(px, py) {
                    let w = (r.w - 1).max(1);
                    let h = (r.h - 1).max(1);
                    let rel_x = (px - r.x).clamp(0, w);
                    let rel_y = (py - r.y).clamp(0, h);
                    let hue = ((rel_x * (HLSMAX - 1)) / w) as u16;
                    let sat = (((h - rel_y) * HLSMAX) / h) as u16;
                    let lum = if self.hls.lum == 0 || self.hls.lum == HLSMAX as u16 {
                        (HLSMAX / 2) as u16
                    } else {
                        self.hls.lum
                    };
                    self.set_color_from_hls(hue, lum, sat);
                    return true;
                }
            }
            if let Some(r) = self.control_rect(COLOR_LUMSCROLL) {
                if r.contains(px, py) {
                    let h = (r.h - 1).max(1);
                    let rel_y = (py - r.y).clamp(0, h);
                    let lum = (((h - rel_y) * HLSMAX) / h) as u16;
                    self.set_color_from_hls(self.hls.hue, lum, self.hls.sat);
                    return true;
                }
            }
            if let Some(r) = self.control_rect(COLOR_CURRENT) {
                if r.contains(px, py) {
                    // Clicking the right half snaps to the solid color
                    if px >= r.x + r.w / 2 {
                        self.snap_to_solid();
                    }
                    return true;
                }
            }
        }
        // 4. Standard buttons
        if let Some(cid) = self.tree.hit_test_control(px, py) {
            return self.wm_command(cid, BN_CLICKED);
        }
        false
    }

    /// Renders the `ChooseColorW` dialog to an RGBA32 pixel buffer, including
    /// the 48 basic swatches, 16 custom color slots, 2D Hue/Saturation rainbow,
    /// vertical Luminance bar, and split Color|Solid preview.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let bg = [0xD4, 0xD0, 0xC8, 0xFF];
        let mut buf = self.tree.render_rgba32(width, height, bg);
        let w = width as usize;
        let h = height as usize;

        // Paint 48 basic color swatches (8x6)
        if let Some(r) = self.control_rect(COLOR_BOX1) {
            fill_rect(&mut buf, w, h, r, bg);
            render_swatch_grid(
                &mut buf,
                w,
                h,
                r,
                8,
                6,
                &BASIC_COLORS_48,
                if !self.focus_on_custom {
                    self.selected_basic_idx
                } else {
                    None
                },
            );
        }

        // Paint 16 custom color slots (8x2)
        if let Some(r) = self.control_rect(COLOR_CUSTOM1) {
            fill_rect(&mut buf, w, h, r, bg);
            render_swatch_grid(
                &mut buf,
                w,
                h,
                r,
                8,
                2,
                &self.params.custom_colors,
                if self.focus_on_custom {
                    Some(self.selected_custom_idx)
                } else {
                    None
                },
            );
        }

        if self.expanded {
            // Paint 2D Hue/Saturation rainbow spectrum (COLOR_RAINBOW)
            if let Some(r) = self.control_rect(COLOR_RAINBOW) {
                let inner = inset_rect(r, 1);
                let iw = (inner.w - 1).max(1);
                let ih = (inner.h - 1).max(1);
                for py in 0..inner.h {
                    let sat = (((ih - py) * HLSMAX) / ih) as u16;
                    for px in 0..inner.w {
                        let hue = ((px * (HLSMAX - 1)) / iw) as u16;
                        let (cr, cg, cb) = hls_to_rgb(hue, (HLSMAX / 2) as u16, sat);
                        put_pixel(&mut buf, w, h, inner.x + px, inner.y + py, [cr, cg, cb, 0xFF]);
                    }
                }
                draw_bevel_3d(&mut buf, w, h, r, false);
                // Crosshair at current (hue, sat)
                let cx = inner.x + ((self.hls.hue as i32 * iw) / (HLSMAX - 1));
                let cy = inner.y + ih - ((self.hls.sat as i32 * ih) / HLSMAX);
                draw_crosshair(&mut buf, w, h, cx, cy, inner);
            }

            // Paint Luminance vertical gradient bar (COLOR_LUMSCROLL)
            if let Some(r) = self.control_rect(COLOR_LUMSCROLL) {
                let inner = inset_rect(r, 1);
                let ih = (inner.h - 1).max(1);
                for py in 0..inner.h {
                    let lum = (((ih - py) * HLSMAX) / ih) as u16;
                    let (cr, cg, cb) = hls_to_rgb(self.hls.hue, lum, self.hls.sat);
                    fill_rect(
                        &mut buf,
                        w,
                        h,
                        PxRect {
                            x: inner.x,
                            y: inner.y + py,
                            w: inner.w,
                            h: 1,
                        },
                        [cr, cg, cb, 0xFF],
                    );
                }
                draw_bevel_3d(&mut buf, w, h, r, false);
                // Triangular luminance pointer on the right edge
                let ly = inner.y + ih - ((self.hls.lum as i32 * ih) / HLSMAX);
                let ax = r.x + r.w + 1;
                for dy in -3..=3i32 {
                    let span = 4 - dy.abs();
                    for dx in 0..span {
                        put_pixel(&mut buf, w, h, ax + dx, ly + dy, [0x00, 0x00, 0x00, 0xFF]);
                    }
                }
            }

            // Paint Color|Solid split preview (COLOR_CURRENT)
            if let Some(r) = self.control_rect(COLOR_CURRENT) {
                let inner = inset_rect(r, 1);
                let half_w = inner.w / 2;
                let exact_rgba = [self.r, self.g, self.b, 0xFF];
                let solid_rgba = colorref_to_rgba(nearest_solid_color(rgb_to_colorref(
                    self.r, self.g, self.b,
                )));
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: inner.x,
                        y: inner.y,
                        w: half_w,
                        h: inner.h,
                    },
                    exact_rgba,
                );
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    PxRect {
                        x: inner.x + half_w,
                        y: inner.y,
                        w: inner.w - half_w,
                        h: inner.h,
                    },
                    solid_rgba,
                );
                draw_bevel_3d(&mut buf, w, h, r, false);
            }
        }

        buf
    }
}

fn swatch_cell_rect(grid: PxRect, cols: usize, rows: usize, col: usize, row: usize) -> PxRect {
    let cell_w = grid.w / cols as i32;
    let cell_h = grid.h / rows as i32;
    let pad = 2;
    PxRect {
        x: grid.x + (col as i32) * cell_w + pad,
        y: grid.y + (row as i32) * cell_h + pad,
        w: (cell_w - pad * 2).max(2),
        h: (cell_h - pad * 2).max(2),
    }
}

fn hit_test_swatch_grid(grid: PxRect, cols: usize, rows: usize, px: i32, py: i32) -> Option<usize> {
    for row in 0..rows {
        for col in 0..cols {
            let cell = swatch_cell_rect(grid, cols, rows, col, row);
            if cell.contains(px, py) {
                return Some(row * cols + col);
            }
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn render_swatch_grid(
    buf: &mut [u8],
    w: usize,
    h: usize,
    grid: PxRect,
    cols: usize,
    rows: usize,
    colors: &[u32],
    selected: Option<usize>,
) {
    for row in 0..rows {
        for col in 0..cols {
            let idx = row * cols + col;
            if idx >= colors.len() {
                break;
            }
            let cell = swatch_cell_rect(grid, cols, rows, col, row);
            let inner = inset_rect(cell, 1);
            fill_rect(buf, w, h, inner, colorref_to_rgba(colors[idx]));
            draw_bevel_3d(buf, w, h, cell, false);
            if selected == Some(idx) {
                let focus = PxRect {
                    x: cell.x - 1,
                    y: cell.y - 1,
                    w: cell.w + 2,
                    h: cell.h + 2,
                };
                draw_dotted_rect(buf, w, h, focus, [0x00, 0x00, 0x00, 0xFF]);
            }
        }
    }
}

fn draw_crosshair(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32, clip: PxRect) {
    let black = [0x00, 0x00, 0x00, 0xFF];
    for d in 2..=6 {
        for &(x, y) in &[(cx - d, cy), (cx + d, cy), (cx, cy - d), (cx, cy + d)] {
            if clip.contains(x, y) {
                put_pixel(buf, w, h, x, y, black);
            }
        }
    }
}

// ============================================================================
// PrintDlgW Constants, DEVMODEW / DEVNAMES, and PRINTDLGORD (ID 1538) Spec
// ============================================================================

pub const PRINTDLGORD: u32 = 1538;
pub const PRINTDLGW_SIZE_32: u32 = 66;
pub const PRINTDLGW_SIZE_64: u32 = 120;

// PrintDlgW flags (commdlg.h)
pub const PD_ALLPAGES: u32 = 0x0000_0000;
pub const PD_SELECTION: u32 = 0x0000_0001;
pub const PD_PAGENUMS: u32 = 0x0000_0002;
pub const PD_NOSELECTION: u32 = 0x0000_0004;
pub const PD_NOPAGENUMS: u32 = 0x0000_0008;
pub const PD_COLLATE: u32 = 0x0000_0010;
pub const PD_PRINTTOFILE: u32 = 0x0000_0020;
pub const PD_PRINTSETUP: u32 = 0x0000_0040;
pub const PD_NOWARNING: u32 = 0x0000_0080;
pub const PD_RETURNDC: u32 = 0x0000_0100;
pub const PD_RETURNIC: u32 = 0x0000_0200;
pub const PD_RETURNDEFAULT: u32 = 0x0000_0400;
pub const PD_SHOWHELP: u32 = 0x0000_0800;
pub const PD_ENABLEPRINTHOOK: u32 = 0x0000_1000;
pub const PD_ENABLESETUPHOOK: u32 = 0x0000_2000;
pub const PD_ENABLEPRINTTEMPLATE: u32 = 0x0000_4000;
pub const PD_ENABLESETUPTEMPLATE: u32 = 0x0000_8000;
pub const PD_ENABLEPRINTTEMPLATEHANDLE: u32 = 0x0001_0000;
pub const PD_ENABLESETUPTEMPLATEHANDLE: u32 = 0x0002_0000;
pub const PD_USEDEVMODECOPIES: u32 = 0x0004_0000;
pub const PD_USEDEVMODECOPIESANDCOLLATE: u32 = 0x0004_0000;
pub const PD_DISABLEPRINTTOFILE: u32 = 0x0008_0000;
pub const PD_HIDEPRINTTOFILE: u32 = 0x0010_0000;
pub const PD_NONETWORKBUTTON: u32 = 0x0020_0000;

// PrintDlg control IDs (dlgs.h)
pub const PSH2: u32 = 1025;
pub const CHX1: u32 = 1040;
pub const CHX2: u32 = 1041;
pub const RAD1: u32 = 1056;
pub const RAD2: u32 = 1057;
pub const RAD3: u32 = 1058;
pub const GRP1: u32 = 1072;
pub const GRP2: u32 = 1073;
pub const GRP4: u32 = 1075;
pub const ICO3: u32 = 1084;
pub const STC2: u32 = 1085;
pub const STC3: u32 = 1086;
pub const STC5: u32 = 1088;
pub const STC6: u32 = 1089;
pub const STC7: u32 = 1090;
pub const STC8: u32 = 1091;
pub const STC9: u32 = 1092;
pub const STC10: u32 = 1093;
pub const STC11: u32 = 1094;
pub const STC12: u32 = 1095;
pub const STC13: u32 = 1096;
pub const STC14: u32 = 1097;
pub const CMB4: u32 = 1139;
pub const EDT1: u32 = 1152;
pub const EDT2: u32 = 1153;
pub const EDT3: u32 = 1154;

// DEVMODEW constants (wingdi.h)
pub const CCHDEVICENAME: usize = 32;
pub const CCHFORMNAME: usize = 32;
pub const DM_SPECVERSION: u16 = 0x0401;
pub const DEVMODEW_SIZE: u16 = 220;

pub const DM_ORIENTATION: u32 = 0x0000_0001;
pub const DM_PAPERSIZE: u32 = 0x0000_0002;
pub const DM_PAPERLENGTH: u32 = 0x0000_0004;
pub const DM_PAPERWIDTH: u32 = 0x0000_0008;
pub const DM_SCALE: u32 = 0x0000_0010;
pub const DM_COPIES: u32 = 0x0000_0100;
pub const DM_DEFAULTSOURCE: u32 = 0x0000_0200;
pub const DM_PRINTQUALITY: u32 = 0x0000_0400;
pub const DM_COLOR: u32 = 0x0000_0800;
pub const DM_DUPLEX: u32 = 0x0000_1000;
pub const DM_YRESOLUTION: u32 = 0x0000_2000;
pub const DM_COLLATE: u32 = 0x0000_8000;
pub const DM_FORMNAME: u32 = 0x0001_0000;

pub const DMORIENT_PORTRAIT: i16 = 1;
pub const DMORIENT_LANDSCAPE: i16 = 2;

pub const DMPAPER_LETTER: i16 = 1;
pub const DMPAPER_LEGAL: i16 = 5;
pub const DMPAPER_A4: i16 = 9;

pub const DMCOLOR_MONOCHROME: i16 = 1;
pub const DMCOLOR_COLOR: i16 = 2;

pub const DMDUP_SIMPLEX: i16 = 1;
pub const DMDUP_VERTICAL: i16 = 2;
pub const DMDUP_HORIZONTAL: i16 = 3;

pub const DMCOLLATE_FALSE: i16 = 0;
pub const DMCOLLATE_TRUE: i16 = 1;

pub const DN_DEFAULTPRN: u16 = 0x0001;

/// Controls for `comdlg32.dll` `PRINTDLGORD` (resource ID 1538).
pub const PRINT_DLG_CONTROLS: &[RecompControlSpec] = &[
    // Printer groupbox
    RecompControlSpec {
        id: GRP4,
        class_name: "BUTTON",
        text: "Printer",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 4,
        cx: 272,
        cy: 84,
    },
    RecompControlSpec {
        id: STC6,
        class_name: "STATIC",
        text: "&Name:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 20,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: CMB4,
        class_name: "COMBOBOX",
        text: "",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST | CBS_SORT,
        ex_style: 0,
        x: 52,
        y: 18,
        cx: 152,
        cy: 14,
    },
    RecompControlSpec {
        id: PSH2,
        class_name: "BUTTON",
        text: "&Properties...",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 212,
        y: 17,
        cx: 60,
        cy: 14,
    },
    RecompControlSpec {
        id: STC8,
        class_name: "STATIC",
        text: "Status:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 36,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: STC12,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 52,
        y: 36,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: STC7,
        class_name: "STATIC",
        text: "Type:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 48,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: STC11,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 52,
        y: 48,
        cx: 220,
        cy: 10,
    },
    RecompControlSpec {
        id: STC10,
        class_name: "STATIC",
        text: "Where:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 60,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: STC14,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 52,
        y: 60,
        cx: 152,
        cy: 10,
    },
    RecompControlSpec {
        id: STC9,
        class_name: "STATIC",
        text: "Comment:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 72,
        cx: 36,
        cy: 10,
    },
    RecompControlSpec {
        id: STC13,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 52,
        y: 72,
        cx: 152,
        cy: 10,
    },
    RecompControlSpec {
        id: CHX1,
        class_name: "BUTTON",
        text: "Print to fi&le",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 212,
        y: 70,
        cx: 64,
        cy: 12,
    },
    // Print range groupbox
    RecompControlSpec {
        id: GRP1,
        class_name: "BUTTON",
        text: "Print range",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 92,
        cx: 144,
        cy: 64,
    },
    RecompControlSpec {
        id: RAD1,
        class_name: "BUTTON",
        text: "&All",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 106,
        cx: 64,
        cy: 12,
    },
    RecompControlSpec {
        id: RAD3,
        class_name: "BUTTON",
        text: "Pa&ges",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 122,
        cx: 36,
        cy: 12,
    },
    RecompControlSpec {
        id: RAD2,
        class_name: "BUTTON",
        text: "&Selection",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 138,
        cx: 64,
        cy: 12,
    },
    RecompControlSpec {
        id: STC2,
        class_name: "STATIC",
        text: "&from:",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 52,
        y: 124,
        cx: 20,
        cy: 8,
    },
    RecompControlSpec {
        id: EDT1,
        class_name: "EDIT",
        text: "1",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 74,
        y: 122,
        cx: 26,
        cy: 12,
    },
    RecompControlSpec {
        id: STC3,
        class_name: "STATIC",
        text: "&to:",
        style: WS_CHILD | WS_VISIBLE | SS_RIGHT,
        ex_style: 0,
        x: 102,
        y: 124,
        cx: 16,
        cy: 8,
    },
    RecompControlSpec {
        id: EDT2,
        class_name: "EDIT",
        text: "1",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 120,
        y: 122,
        cx: 26,
        cy: 12,
    },
    // Copies groupbox
    RecompControlSpec {
        id: GRP2,
        class_name: "BUTTON",
        text: "Copies",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX,
        ex_style: 0,
        x: 160,
        y: 92,
        cx: 120,
        cy: 64,
    },
    RecompControlSpec {
        id: STC5,
        class_name: "STATIC",
        text: "Number of &copies:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 168,
        y: 108,
        cx: 68,
        cy: 8,
    },
    RecompControlSpec {
        id: EDT3,
        class_name: "EDIT",
        text: "1",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT | ES_NUMBER,
        ex_style: WS_EX_CLIENTEDGE,
        x: 240,
        y: 105,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: ICO3,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_ICON,
        ex_style: 0,
        x: 168,
        y: 124,
        cx: 62,
        cy: 26,
    },
    RecompControlSpec {
        id: CHX2,
        class_name: "BUTTON",
        text: "C&ollate",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTOCHECKBOX,
        ex_style: 0,
        x: 240,
        y: 130,
        cx: 36,
        cy: 12,
    },
    // Standard modal buttons
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 180,
        y: 162,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 232,
        y: 162,
        cx: 48,
        cy: 14,
    },
    RecompControlSpec {
        id: PSH_HELP,
        class_name: "BUTTON",
        text: "&Help",
        style: WS_CHILD | WS_GROUP | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 8,
        y: 162,
        cx: 48,
        cy: 14,
    },
];

/// Authentic `comdlg32.dll` `PRINTDLGORD` dialog template (ID 1538).
pub const PRINT_DLG_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: PRINTDLGORD,
    title: "Print",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_3DLOOK | DS_SETFONT | DS_CONTEXTHELP,
    ex_style: 0,
    x: 32,
    y: 32,
    cx: 288,
    cy: 182,
    controls: PRINT_DLG_CONTROLS,
};

/// Authentic Win32 `DEVMODEW` printer device configuration structure.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DevModeW {
    pub device_name: String,
    pub spec_version: u16,
    pub driver_version: u16,
    pub size: u16,
    pub driver_extra: u16,
    pub fields: u32,
    pub orientation: i16,
    pub paper_size: i16,
    pub paper_length: i16,
    pub paper_width: i16,
    pub scale: i16,
    pub copies: i16,
    pub default_source: i16,
    pub print_quality: i16,
    pub color: i16,
    pub duplex: i16,
    pub y_resolution: i16,
    pub collate: i16,
    pub form_name: String,
}

impl Default for DevModeW {
    fn default() -> Self {
        Self {
            device_name: String::new(),
            spec_version: DM_SPECVERSION,
            driver_version: 0x0501,
            size: DEVMODEW_SIZE,
            driver_extra: 0,
            fields: DM_ORIENTATION
                | DM_PAPERSIZE
                | DM_COPIES
                | DM_PRINTQUALITY
                | DM_COLOR
                | DM_DUPLEX
                | DM_COLLATE
                | DM_FORMNAME,
            orientation: DMORIENT_PORTRAIT,
            paper_size: DMPAPER_LETTER,
            paper_length: 2794, // 11.0 inches in tenths of mm
            paper_width: 2159,  // 8.5 inches in tenths of mm
            scale: 100,
            copies: 1,
            default_source: 1,
            print_quality: 600,
            color: DMCOLOR_COLOR,
            duplex: DMDUP_SIMPLEX,
            y_resolution: 600,
            collate: DMCOLLATE_FALSE,
            form_name: "Letter".to_string(),
        }
    }
}

impl DevModeW {
    /// Updates paper size, dimensions (tenths of mm), and form name together.
    pub fn set_paper_size(&mut self, paper_size: i16) {
        self.paper_size = paper_size;
        self.fields |= DM_PAPERSIZE | DM_PAPERLENGTH | DM_PAPERWIDTH | DM_FORMNAME;
        match paper_size {
            DMPAPER_A4 => {
                self.paper_width = 2100;
                self.paper_length = 2970;
                self.form_name = "A4".to_string();
            }
            DMPAPER_LEGAL => {
                self.paper_width = 2159;
                self.paper_length = 3556;
                self.form_name = "Legal".to_string();
            }
            _ => {
                self.paper_size = DMPAPER_LETTER;
                self.paper_width = 2159;
                self.paper_length = 2794;
                self.form_name = "Letter".to_string();
            }
        }
    }

    /// Serializes to an authentic 220-byte little-endian Win32 `DEVMODEW` buffer.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = vec![0u8; DEVMODEW_SIZE as usize];
        write_utf16_fixed(&mut out[0..64], &self.device_name, CCHDEVICENAME);
        out[64..66].copy_from_slice(&self.spec_version.to_le_bytes());
        out[66..68].copy_from_slice(&self.driver_version.to_le_bytes());
        out[68..70].copy_from_slice(&self.size.to_le_bytes());
        out[70..72].copy_from_slice(&self.driver_extra.to_le_bytes());
        out[72..76].copy_from_slice(&self.fields.to_le_bytes());
        out[76..78].copy_from_slice(&self.orientation.to_le_bytes());
        out[78..80].copy_from_slice(&self.paper_size.to_le_bytes());
        out[80..82].copy_from_slice(&self.paper_length.to_le_bytes());
        out[82..84].copy_from_slice(&self.paper_width.to_le_bytes());
        out[84..86].copy_from_slice(&self.scale.to_le_bytes());
        out[86..88].copy_from_slice(&self.copies.to_le_bytes());
        out[88..90].copy_from_slice(&self.default_source.to_le_bytes());
        out[90..92].copy_from_slice(&self.print_quality.to_le_bytes());
        out[92..94].copy_from_slice(&self.color.to_le_bytes());
        out[94..96].copy_from_slice(&self.duplex.to_le_bytes());
        out[96..98].copy_from_slice(&self.y_resolution.to_le_bytes());
        // offset 98..100: dmTTOption (2 = DMTT_SUBDEV)
        out[98..100].copy_from_slice(&2i16.to_le_bytes());
        out[100..102].copy_from_slice(&self.collate.to_le_bytes());
        write_utf16_fixed(&mut out[102..166], &self.form_name, CCHFORMNAME);
        out
    }
}

/// Authentic Win32 `DEVNAMES` structure (driver, device, output port, and `DN_DEFAULTPRN`).
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct DevNames {
    pub driver: String,
    pub device: String,
    pub output: String,
    pub default_flags: u16,
}

impl DevNames {
    /// Serializes to the Win32 `DEVNAMES` UTF-16 memory layout:
    /// 4 `u16` header fields (`wDriverOffset`, `wDeviceOffset`, `wOutputOffset`,
    /// `wDefault`) followed by three NUL-terminated UTF-16LE strings.
    pub fn to_utf16_bytes(&self) -> Vec<u8> {
        let drv: Vec<u16> = self.driver.encode_utf16().chain(Some(0)).collect();
        let dev: Vec<u16> = self.device.encode_utf16().chain(Some(0)).collect();
        let out_s: Vec<u16> = self.output.encode_utf16().chain(Some(0)).collect();

        let driver_off: u16 = 4;
        let device_off: u16 = driver_off + drv.len() as u16;
        let output_off: u16 = device_off + dev.len() as u16;

        let total_u16 = (output_off as usize) + out_s.len();
        let mut bytes = Vec::with_capacity(total_u16 * 2);
        bytes.extend_from_slice(&driver_off.to_le_bytes());
        bytes.extend_from_slice(&device_off.to_le_bytes());
        bytes.extend_from_slice(&output_off.to_le_bytes());
        bytes.extend_from_slice(&self.default_flags.to_le_bytes());
        for &u in drv.iter().chain(dev.iter()).chain(out_s.iter()) {
            bytes.extend_from_slice(&u.to_le_bytes());
        }
        bytes
    }

    /// Parses a Win32 `DEVNAMES` UTF-16LE byte buffer.
    pub fn from_utf16_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < 8 || bytes.len() % 2 != 0 {
            return None;
        }
        let words: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let driver_off = words[0] as usize;
        let device_off = words[1] as usize;
        let output_off = words[2] as usize;
        let default_flags = words[3];
        Some(Self {
            driver: read_utf16_nul(&words, driver_off)?,
            device: read_utf16_nul(&words, device_off)?,
            output: read_utf16_nul(&words, output_off)?,
            default_flags,
        })
    }
}

fn write_utf16_fixed(dst: &mut [u8], s: &str, max_units: usize) {
    let mut idx = 0;
    for unit in s.encode_utf16().take(max_units.saturating_sub(1)) {
        dst[idx * 2..idx * 2 + 2].copy_from_slice(&unit.to_le_bytes());
        idx += 1;
    }
}

fn read_utf16_nul(words: &[u16], offset: usize) -> Option<String> {
    if offset >= words.len() {
        return None;
    }
    let slice = &words[offset..];
    let end = slice.iter().position(|&w| w == 0)?;
    Some(String::from_utf16_lossy(&slice[..end]))
}

/// Printer device entry exposed by the Windows spooler to `PrintDlgW`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrinterInfo {
    pub name: String,
    pub driver: String,
    pub driver_type: String,
    pub port: String,
    pub status: String,
    pub comment: String,
    pub is_default: bool,
    pub supports_color: bool,
    pub supports_duplex: bool,
    pub default_devmode: DevModeW,
}

/// Installed printer catalog queried by `PrintDlgW`.
#[derive(Clone, Debug, Default)]
pub struct PrinterCatalog {
    pub printers: Vec<PrinterInfo>,
    next_hdc: u32,
}

impl PrinterCatalog {
    /// Creates a catalog populated with standard virtual Windows printers.
    pub fn with_default_printers() -> Self {
        let mut xps_dm = DevModeW::default();
        xps_dm.device_name = "Microsoft XPS Document Writer".to_string();
        xps_dm.color = DMCOLOR_COLOR;
        xps_dm.duplex = DMDUP_SIMPLEX;

        let mut laser_dm = DevModeW::default();
        laser_dm.device_name = "HP LaserJet 4".to_string();
        laser_dm.color = DMCOLOR_MONOCHROME;
        laser_dm.duplex = DMDUP_VERTICAL;
        laser_dm.print_quality = 600;

        let mut text_dm = DevModeW::default();
        text_dm.device_name = "Generic / Text Only".to_string();
        text_dm.color = DMCOLOR_MONOCHROME;
        text_dm.print_quality = 120;

        Self {
            printers: vec![
                PrinterInfo {
                    name: "Microsoft XPS Document Writer".to_string(),
                    driver: "winspool".to_string(),
                    driver_type: "Microsoft XPS Document Writer".to_string(),
                    port: "XPSPort:".to_string(),
                    status: "Ready".to_string(),
                    comment: "Virtual XPS document printer".to_string(),
                    is_default: true,
                    supports_color: true,
                    supports_duplex: false,
                    default_devmode: xps_dm,
                },
                PrinterInfo {
                    name: "HP LaserJet 4".to_string(),
                    driver: "winspool".to_string(),
                    driver_type: "HP LaserJet 4".to_string(),
                    port: "LPT1:".to_string(),
                    status: "Ready".to_string(),
                    comment: "Workgroup monochrome laser printer".to_string(),
                    is_default: false,
                    supports_color: false,
                    supports_duplex: true,
                    default_devmode: laser_dm,
                },
                PrinterInfo {
                    name: "Generic / Text Only".to_string(),
                    driver: "winspool".to_string(),
                    driver_type: "Generic / Text Only".to_string(),
                    port: "FILE:".to_string(),
                    status: "Ready".to_string(),
                    comment: "Plain ASCII text output".to_string(),
                    is_default: false,
                    supports_color: false,
                    supports_duplex: false,
                    default_devmode: text_dm,
                },
            ],
            next_hdc: 0x0001_5000,
        }
    }

    /// Creates an empty printer catalog (for testing `PDERR_NODEVICES` / `PDERR_NODEFAULTPRN`).
    pub fn empty() -> Self {
        Self {
            printers: Vec::new(),
            next_hdc: 0x0001_5000,
        }
    }

    pub fn default_printer_index(&self) -> Option<usize> {
        self.printers.iter().position(|p| p.is_default)
    }

    pub fn find_by_name(&self, name: &str) -> Option<usize> {
        self.printers
            .iter()
            .position(|p| p.name.eq_ignore_ascii_case(name))
    }

    pub fn allocate_dc(&mut self) -> u32 {
        let h = if self.next_hdc == 0 {
            0x0001_5000
        } else {
            self.next_hdc
        };
        self.next_hdc = h.wrapping_add(4);
        h
    }
}

/// Win32 `PRINTDLGW` parameter structure passed to and returned by `PrintDlgW`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrintDlgW {
    pub struct_size: u32,
    pub hwnd_owner: u32,
    pub dev_mode: Option<DevModeW>,
    pub dev_names: Option<DevNames>,
    pub hdc: u32,
    pub flags: u32,
    pub from_page: u16,
    pub to_page: u16,
    pub min_page: u16,
    pub max_page: u16,
    pub copies: u16,
    pub h_instance: u32,
    pub cust_data: usize,
}

impl Default for PrintDlgW {
    fn default() -> Self {
        Self {
            struct_size: PRINTDLGW_SIZE_32,
            hwnd_owner: 0,
            dev_mode: None,
            dev_names: None,
            hdc: 0,
            flags: PD_ALLPAGES | PD_USEDEVMODECOPIESANDCOLLATE | PD_RETURNDC,
            from_page: 1,
            to_page: 1,
            min_page: 1,
            max_page: 9999,
            copies: 1,
            h_instance: 0,
            cust_data: 0,
        }
    }
}

impl PrintDlgW {
    pub fn validate_struct(&self) -> Result<(), u32> {
        if self.struct_size != PRINTDLGW_SIZE_32 && self.struct_size != PRINTDLGW_SIZE_64 {
            return Err(CDERR_STRUCTSIZE);
        }
        Ok(())
    }
}

/// Non-interactive `PrintDlgW` entry point for `PD_RETURNDEFAULT`.
///
/// Matches Win32 semantics:
/// - Rejects invalid `lStructSize` with `CDERR_STRUCTSIZE`.
/// - If `PD_RETURNDEFAULT` is set and either `dev_mode` or `dev_names` is already
///   populated, returns `PDERR_RETDEFFAILURE`.
/// - If no default printer is configured, returns `PDERR_NODEFAULTPRN`.
/// - Otherwise populates `dev_mode`, `dev_names`, and (if `PD_RETURNDC` or
///   `PD_RETURNIC` is requested) allocates `hdc`.
pub fn print_dlg_return_default(
    params: &mut PrintDlgW,
    catalog: &mut PrinterCatalog,
) -> Result<(), u32> {
    params.validate_struct()?;
    if (params.flags & PD_RETURNDEFAULT) == 0 {
        return Err(PDERR_INITFAILURE);
    }
    if params.dev_mode.is_some() || params.dev_names.is_some() {
        return Err(PDERR_RETDEFFAILURE);
    }
    let Some(def_idx) = catalog.default_printer_index() else {
        return Err(PDERR_NODEFAULTPRN);
    };
    let printer = &catalog.printers[def_idx];
    let mut dm = printer.default_devmode.clone();
    dm.device_name = printer.name.clone();
    params.dev_mode = Some(dm);
    params.dev_names = Some(DevNames {
        driver: printer.driver.clone(),
        device: printer.name.clone(),
        output: printer.port.clone(),
        default_flags: DN_DEFAULTPRN,
    });
    if (params.flags & (PD_RETURNDC | PD_RETURNIC)) != 0 {
        params.hdc = catalog.allocate_dc();
    }
    Ok(())
}

/// Active print range radio selection.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrintRangeMode {
    All,
    Pages,
    Selection,
}

/// Interactive state machine for `comdlg32.dll` `PrintDlgW` (`PRINTDLGORD`, ID 1538).
#[derive(Clone, Debug)]
pub struct PrintDialog {
    pub tree: RecompDialogTree,
    pub params: PrintDlgW,
    pub catalog: PrinterCatalog,
    pub selected_printer_idx: usize,
    pub active_devmode: DevModeW,
    pub range_mode: PrintRangeMode,
    pub print_to_file: bool,
    pub collate: bool,
    pub dropdown_open: bool,
    pub properties_open: bool,
    pub validation_error: Option<String>,
    pub outcome: DialogOutcome,
    pub last_error: u32,
    updating_edits: bool,
}

impl PrintDialog {
    /// Instantiates a `PrintDlgW` dialog against the given `PrinterCatalog`.
    ///
    /// Returns `Err(PDERR_NODEFAULTPRN)` if no default printer exists when
    /// `PD_RETURNDEFAULT` is requested or if no printers are installed.
    pub fn new(mut params: PrintDlgW, mut catalog: PrinterCatalog) -> Result<Self, u32> {
        params.validate_struct()?;

        if (params.flags & PD_RETURNDEFAULT) != 0 {
            print_dlg_return_default(&mut params, &mut catalog)?;
            let def_idx = catalog.default_printer_index().unwrap_or(0);
            let dm = params
                .dev_mode
                .clone()
                .unwrap_or_else(|| catalog.printers[def_idx].default_devmode.clone());
            let tree = RecompDialogTree::from_spec(
                &PRINT_DLG_SPEC,
                0x3000,
                DialogBaseUnits::MS_SHELL_DLG_8,
            );
            let mut dlg = Self {
                tree,
                params,
                catalog,
                selected_printer_idx: def_idx,
                active_devmode: dm,
                range_mode: PrintRangeMode::All,
                print_to_file: false,
                collate: false,
                dropdown_open: false,
                properties_open: false,
                validation_error: None,
                outcome: DialogOutcome::Ok,
                last_error: CDERR_NONE,
                updating_edits: false,
            };
            dlg.sync_printer_controls();
            return Ok(dlg);
        }

        if catalog.printers.is_empty() {
            return Err(PDERR_NODEFAULTPRN);
        }

        // Resolve initial printer: DEVNAMES -> DEVMODE -> default printer -> error
        let selected_idx = if let Some(ref dn) = params.dev_names {
            catalog
                .find_by_name(&dn.device)
                .or_else(|| catalog.default_printer_index())
                .ok_or(PDERR_NODEFAULTPRN)?
        } else if let Some(ref dm) = params.dev_mode {
            catalog
                .find_by_name(&dm.device_name)
                .or_else(|| catalog.default_printer_index())
                .ok_or(PDERR_NODEFAULTPRN)?
        } else {
            catalog.default_printer_index().ok_or(PDERR_NODEFAULTPRN)?
        };

        let active_devmode = params
            .dev_mode
            .clone()
            .unwrap_or_else(|| catalog.printers[selected_idx].default_devmode.clone());

        let tree = RecompDialogTree::from_spec(
            &PRINT_DLG_SPEC,
            0x3000,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );

        let mut dlg = Self {
            tree,
            params,
            catalog,
            selected_printer_idx: selected_idx,
            active_devmode,
            range_mode: PrintRangeMode::All,
            print_to_file: false,
            collate: false,
            dropdown_open: false,
            properties_open: false,
            validation_error: None,
            outcome: DialogOutcome::Pending,
            last_error: CDERR_NONE,
            updating_edits: false,
        };
        dlg.wm_initdialog();
        Ok(dlg)
    }

    /// Runs `WM_INITDIALOG` setup according to `PD_*` flags.
    pub fn wm_initdialog(&mut self) {
        let flags = self.params.flags;

        // Print range initial selection
        self.range_mode = if (flags & PD_SELECTION) != 0 && (flags & PD_NOSELECTION) == 0 {
            PrintRangeMode::Selection
        } else if (flags & PD_PAGENUMS) != 0 && (flags & PD_NOPAGENUMS) == 0 {
            PrintRangeMode::Pages
        } else {
            PrintRangeMode::All
        };

        // Enable / disable range controls per PD_NOSELECTION / PD_NOPAGENUMS
        let allow_sel = (flags & PD_NOSELECTION) == 0;
        let allow_pages = (flags & PD_NOPAGENUMS) == 0;
        self.set_control_enabled(RAD2, allow_sel);
        self.set_control_enabled(RAD3, allow_pages);
        self.set_control_enabled(STC2, allow_pages);
        self.set_control_enabled(EDT1, allow_pages);
        self.set_control_enabled(STC3, allow_pages);
        self.set_control_enabled(EDT2, allow_pages);

        // Print to file checkbox
        self.print_to_file = (flags & PD_PRINTTOFILE) != 0;
        self.set_control_visible(CHX1, (flags & PD_HIDEPRINTTOFILE) == 0);
        self.set_control_enabled(CHX1, (flags & PD_DISABLEPRINTTOFILE) == 0);

        // Help button
        self.set_control_visible(PSH_HELP, (flags & PD_SHOWHELP) != 0);

        // Copies and Collate
        let init_copies = if (flags & PD_USEDEVMODECOPIESANDCOLLATE) != 0
            && self.active_devmode.copies > 0
        {
            self.active_devmode.copies as u16
        } else {
            self.params.copies.max(1)
        };
        self.params.copies = init_copies;
        self.collate = (flags & PD_COLLATE) != 0
            || ((flags & PD_USEDEVMODECOPIESANDCOLLATE) != 0
                && self.active_devmode.collate == DMCOLLATE_TRUE);

        // Normalize From / To page fields
        let from_p = if self.params.from_page == 0 {
            self.params.min_page.max(1)
        } else {
            self.params.from_page
        };
        let to_p = if self.params.to_page == 0 {
            from_p
        } else {
            self.params.to_page
        };
        self.params.from_page = from_p;
        self.params.to_page = to_p;

        self.updating_edits = true;
        self.tree.set_dlg_item_text(EDT1, from_p.to_string());
        self.tree.set_dlg_item_text(EDT2, to_p.to_string());
        self.tree.set_dlg_item_text(EDT3, init_copies.to_string());
        self.updating_edits = false;

        self.sync_printer_controls();
        self.sync_checks();
    }

    fn set_control_visible(&mut self, control_id: u32, visible: bool) {
        if let Some(c) = self.tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.visible = visible;
        }
    }

    fn set_control_enabled(&mut self, control_id: u32, enabled: bool) {
        if let Some(c) = self.tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.enabled = enabled;
        }
    }

    fn set_control_checked(&mut self, control_id: u32, checked: bool) {
        if let Some(c) = self.tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.checked = checked;
        }
    }

    fn control_enabled(&self, control_id: u32) -> bool {
        self.tree
            .children
            .iter()
            .find(|c| c.control_id == control_id)
            .is_some_and(|c| c.enabled)
    }

    fn control_rect(&self, control_id: u32) -> Option<PxRect> {
        self.tree
            .children
            .iter()
            .find(|c| c.control_id == control_id)
            .map(|c| c.rect)
    }

    fn sync_printer_controls(&mut self) {
        if let Some(p) = self.catalog.printers.get(self.selected_printer_idx) {
            let name = p.name.clone();
            let status = p.status.clone();
            let drv_type = p.driver_type.clone();
            let port = if self.print_to_file {
                "FILE:".to_string()
            } else {
                p.port.clone()
            };
            let comment = p.comment.clone();
            self.tree.set_dlg_item_text(CMB4, name);
            self.tree.set_dlg_item_text(STC12, status);
            self.tree.set_dlg_item_text(STC11, drv_type);
            self.tree.set_dlg_item_text(STC14, port);
            self.tree.set_dlg_item_text(STC13, comment);
        }
    }

    fn sync_checks(&mut self) {
        self.set_control_checked(RAD1, self.range_mode == PrintRangeMode::All);
        self.set_control_checked(RAD2, self.range_mode == PrintRangeMode::Selection);
        self.set_control_checked(RAD3, self.range_mode == PrintRangeMode::Pages);
        self.set_control_checked(CHX1, self.print_to_file);
        self.set_control_checked(CHX2, self.collate);
    }

    /// Selects a printer by index in `catalog.printers` (simulating `CMB4` `CBN_SELCHANGE`).
    pub fn select_printer(&mut self, index: usize) -> bool {
        if index >= self.catalog.printers.len() {
            return false;
        }
        self.selected_printer_idx = index;
        self.active_devmode = self.catalog.printers[index].default_devmode.clone();
        self.active_devmode.device_name = self.catalog.printers[index].name.clone();
        self.dropdown_open = false;
        self.sync_printer_controls();
        true
    }

    /// Applies Document Properties changes (triggered via `PSH2` Properties dialog).
    pub fn apply_printer_properties(
        &mut self,
        orientation: i16,
        paper_size: i16,
        color: i16,
        duplex: i16,
    ) {
        self.active_devmode.orientation = if orientation == DMORIENT_LANDSCAPE {
            DMORIENT_LANDSCAPE
        } else {
            DMORIENT_PORTRAIT
        };
        self.active_devmode.set_paper_size(paper_size);
        let supports_color = self
            .catalog
            .printers
            .get(self.selected_printer_idx)
            .is_some_and(|p| p.supports_color);
        self.active_devmode.color = if supports_color && color == DMCOLOR_COLOR {
            DMCOLOR_COLOR
        } else {
            DMCOLOR_MONOCHROME
        };
        let supports_duplex = self
            .catalog
            .printers
            .get(self.selected_printer_idx)
            .is_some_and(|p| p.supports_duplex);
        self.active_devmode.duplex = if supports_duplex {
            match duplex {
                DMDUP_VERTICAL | DMDUP_HORIZONTAL => duplex,
                _ => DMDUP_SIMPLEX,
            }
        } else {
            DMDUP_SIMPLEX
        };
        self.properties_open = false;
    }

    /// Updates an edit control (`EDT1`, `EDT2`, `EDT3`) and dispatches `EN_CHANGE`.
    pub fn set_edit_value(&mut self, control_id: u32, text: &str) -> bool {
        self.tree.set_dlg_item_text(control_id, text);
        self.wm_command(control_id, EN_CHANGE)
    }

    /// Returns `(up_rect, down_rect)` for the Copies up/down buddy spinner on `EDT3`.
    pub fn copies_spinner_rects(&self) -> Option<(PxRect, PxRect)> {
        let r = self.control_rect(EDT3)?;
        let spin_w = 13.min(r.w / 2).max(8);
        let sx = r.x + r.w - spin_w - 1;
        let half_h = ((r.h - 2) / 2).max(4);
        let up = PxRect {
            x: sx,
            y: r.y + 1,
            w: spin_w,
            h: half_h,
        };
        let down = PxRect {
            x: sx,
            y: r.y + 1 + half_h,
            w: spin_w,
            h: (r.h - 2 - half_h).max(4),
        };
        Some((up, down))
    }

    /// Increments the Copies count (clamped to `1..=9999`) and updates `EDT3`.
    pub fn increment_copies(&mut self) -> u16 {
        let next = self.params.copies.saturating_add(1).clamp(1, 9999);
        self.params.copies = next;
        self.updating_edits = true;
        self.tree.set_dlg_item_text(EDT3, next.to_string());
        self.updating_edits = false;
        next
    }

    /// Decrements the Copies count (clamped to `1..=9999`) and updates `EDT3`.
    pub fn decrement_copies(&mut self) -> u16 {
        let next = self.params.copies.saturating_sub(1).clamp(1, 9999);
        self.params.copies = next;
        self.updating_edits = true;
        self.tree.set_dlg_item_text(EDT3, next.to_string());
        self.updating_edits = false;
        next
    }

    /// Win32 `WM_COMMAND` handler for `PrintDlgW`.
    pub fn wm_command(&mut self, control_id: u32, notify_code: u16) -> bool {
        match control_id {
            CMB4 if notify_code == CBN_SELCHANGE => {
                self.sync_printer_controls();
                true
            }
            PSH2 if notify_code == BN_CLICKED => {
                self.properties_open = !self.properties_open;
                true
            }
            CHX1 if notify_code == BN_CLICKED => {
                if !self.control_enabled(CHX1) {
                    return false;
                }
                self.print_to_file = !self.print_to_file;
                self.sync_printer_controls();
                self.sync_checks();
                true
            }
            CHX2 if notify_code == BN_CLICKED => {
                self.collate = !self.collate;
                self.sync_checks();
                true
            }
            RAD1 if notify_code == BN_CLICKED => {
                self.range_mode = PrintRangeMode::All;
                self.sync_checks();
                true
            }
            RAD2 if notify_code == BN_CLICKED => {
                if !self.control_enabled(RAD2) {
                    return false;
                }
                self.range_mode = PrintRangeMode::Selection;
                self.sync_checks();
                true
            }
            RAD3 if notify_code == BN_CLICKED => {
                if !self.control_enabled(RAD3) {
                    return false;
                }
                self.range_mode = PrintRangeMode::Pages;
                self.sync_checks();
                true
            }
            EDT1 | EDT2 if notify_code == EN_CHANGE => {
                if self.updating_edits || !self.control_enabled(RAD3) {
                    return false;
                }
                // Editing From or To automatically switches radio to Pages (Win32 behavior)
                self.range_mode = PrintRangeMode::Pages;
                self.sync_checks();
                true
            }
            EDT3 if notify_code == EN_CHANGE => {
                if self.updating_edits {
                    return false;
                }
                if let Some(n) = self
                    .tree
                    .get_dlg_item_text(EDT3)
                    .and_then(|s| s.trim().parse::<u16>().ok())
                {
                    self.params.copies = n;
                }
                true
            }
            IDOK if notify_code == BN_CLICKED => self.commit_ok(),
            IDCANCEL if notify_code == BN_CLICKED => {
                self.outcome = DialogOutcome::Cancel;
                true
            }
            _ => false,
        }
    }

    fn commit_ok(&mut self) -> bool {
        self.validation_error = None;

        // Validate copies
        let copies = self
            .tree
            .get_dlg_item_text(EDT3)
            .and_then(|s| s.trim().parse::<u16>().ok())
            .unwrap_or(0);
        if copies == 0 || copies > 9999 {
            self.validation_error = Some("Number of copies must be between 1 and 9999.".to_string());
            return false;
        }

        // Validate page range when Pages radio is active
        if self.range_mode == PrintRangeMode::Pages {
            let from_p = self
                .tree
                .get_dlg_item_text(EDT1)
                .and_then(|s| s.trim().parse::<u16>().ok())
                .unwrap_or(0);
            let to_p = self
                .tree
                .get_dlg_item_text(EDT2)
                .and_then(|s| s.trim().parse::<u16>().ok())
                .unwrap_or(0);
            if from_p < self.params.min_page
                || to_p > self.params.max_page
                || from_p == 0
                || from_p > to_p
            {
                self.validation_error = Some(format!(
                    "The 'From' value cannot be greater than the 'To' value and must be between {} and {}.",
                    self.params.min_page, self.params.max_page
                ));
                return false;
            }
            self.params.from_page = from_p;
            self.params.to_page = to_p;
        }

        // Update flags
        self.params.flags &= !(PD_SELECTION | PD_PAGENUMS | PD_COLLATE | PD_PRINTTOFILE);
        match self.range_mode {
            PrintRangeMode::All => {}
            PrintRangeMode::Selection => self.params.flags |= PD_SELECTION,
            PrintRangeMode::Pages => self.params.flags |= PD_PAGENUMS,
        }
        if self.collate {
            self.params.flags |= PD_COLLATE;
        }
        if self.print_to_file {
            self.params.flags |= PD_PRINTTOFILE;
        }

        self.params.copies = copies;

        // Populate DEVMODEW and DEVNAMES
        let Some(printer) = self.catalog.printers.get(self.selected_printer_idx) else {
            self.last_error = PDERR_PRINTERNOTFOUND;
            self.outcome = DialogOutcome::Error(PDERR_PRINTERNOTFOUND);
            return false;
        };

        let mut dm = self.active_devmode.clone();
        dm.device_name = printer.name.clone();
        if (self.params.flags & PD_USEDEVMODECOPIESANDCOLLATE) != 0 {
            dm.copies = copies.min(i16::MAX as u16) as i16;
            dm.collate = if self.collate {
                DMCOLLATE_TRUE
            } else {
                DMCOLLATE_FALSE
            };
            dm.fields |= DM_COPIES | DM_COLLATE;
        }
        self.params.dev_mode = Some(dm);

        let output_port = if self.print_to_file {
            "FILE:".to_string()
        } else {
            printer.port.clone()
        };
        self.params.dev_names = Some(DevNames {
            driver: printer.driver.clone(),
            device: printer.name.clone(),
            output: output_port,
            default_flags: if printer.is_default { DN_DEFAULTPRN } else { 0 },
        });

        if (self.params.flags & (PD_RETURNDC | PD_RETURNIC)) != 0 {
            self.params.hdc = self.catalog.allocate_dc();
        }

        self.outcome = DialogOutcome::Ok;
        true
    }

    /// Handles a mouse click at client coordinates `(px, py)`.
    pub fn on_mouse_down(&mut self, px: i32, py: i32) -> bool {
        // If combobox dropdown is open, test dropdown items first
        if self.dropdown_open {
            if let Some(r) = self.control_rect(CMB4) {
                let item_h = 16;
                for i in 0..self.catalog.printers.len() {
                    let ir = PxRect {
                        x: r.x,
                        y: r.y + r.h + (i as i32) * item_h,
                        w: r.w,
                        h: item_h,
                    };
                    if ir.contains(px, py) {
                        return self.select_printer(i);
                    }
                }
            }
            self.dropdown_open = false;
        }

        if let Some(r) = self.control_rect(CMB4) {
            if r.contains(px, py) {
                self.dropdown_open = !self.dropdown_open;
                return true;
            }
        }

        // Hit-test Copies spinner arrows on EDT3 before general control dispatch
        if let Some((up_r, down_r)) = self.copies_spinner_rects() {
            if up_r.contains(px, py) {
                self.increment_copies();
                return true;
            }
            if down_r.contains(px, py) {
                self.decrement_copies();
                return true;
            }
        }

        // Hit-test interactive controls (skip static labels and groupboxes)
        for c in self.tree.children.iter().rev() {
            if !c.visible || !c.enabled || !c.rect.contains(px, py) {
                continue;
            }
            let is_groupbox = c.class_name == "BUTTON" && (c.style & 0xF) == BS_GROUPBOX;
            if c.class_name == "STATIC" || is_groupbox {
                continue;
            }
            let cid = c.control_id;
            return self.wm_command(cid, BN_CLICKED);
        }
        false
    }

    /// Renders the `PrintDlgW` dialog to an RGBA32 pixel buffer with classic
    /// Windows groupboxes, printer combobox, radio buttons, checkboxes, and the
    /// `ICO3` Collate page-stack indicator.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let bg = [0xD4, 0xD0, 0xC8, 0xFF];
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }

        for c in &self.tree.children {
            if !c.visible {
                continue;
            }
            let r = c.rect;
            let text_col = if c.enabled {
                [0x00, 0x00, 0x00, 0xFF]
            } else {
                [0x80, 0x80, 0x80, 0xFF]
            };
            match c.class_name {
                "BUTTON" => {
                    let btype = c.style & 0x0F;
                    if btype == BS_GROUPBOX {
                        draw_groupbox(&mut buf, w, h, r, &c.text, bg, text_col);
                    } else if btype == BS_AUTOCHECKBOX {
                        let box_r = PxRect {
                            x: r.x,
                            y: r.y + ((r.h - 13) / 2).max(0),
                            w: 13,
                            h: 13,
                        };
                        let fill = if c.enabled {
                            [0xFF, 0xFF, 0xFF, 0xFF]
                        } else {
                            bg
                        };
                        fill_rect(&mut buf, w, h, box_r, fill);
                        draw_bevel_3d(&mut buf, w, h, box_r, false);
                        if c.checked {
                            draw_checkmark(&mut buf, w, h, box_r.x + 3, box_r.y + 3, text_col);
                        }
                        let clean = c.text.replace('&', "");
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 17,
                            r.y + ((r.h - 11) / 2).max(0),
                            &clean,
                            text_col,
                            TextStyle::regular(11.0),
                            r.x + r.w,
                        );
                    } else if btype == BS_AUTORADIOBUTTON {
                        let cy = r.y + r.h / 2;
                        draw_radio_button(&mut buf, w, h, r.x + 6, cy, c.checked, c.enabled);
                        let clean = c.text.replace('&', "");
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 17,
                            r.y + ((r.h - 11) / 2).max(0),
                            &clean,
                            text_col,
                            TextStyle::regular(11.0),
                            r.x + r.w,
                        );
                    } else {
                        fill_rect(&mut buf, w, h, r, bg);
                        draw_bevel_3d(&mut buf, w, h, r, true);
                        let clean = c.text.replace('&', "");
                        let tx = r.x + ((r.w - (clean.len() as i32 * 6)) / 2).max(2);
                        let ty = r.y + ((r.h - 11) / 2).max(1);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            tx,
                            ty,
                            &clean,
                            text_col,
                            TextStyle::regular(11.0),
                            r.x + r.w - 2,
                        );
                    }
                }
                "COMBOBOX" => {
                    fill_rect(&mut buf, w, h, r, [0xFF, 0xFF, 0xFF, 0xFF]);
                    draw_bevel_3d(&mut buf, w, h, r, false);
                    let arrow_w = 16;
                    let arrow_r = PxRect {
                        x: r.x + r.w - arrow_w - 1,
                        y: r.y + 1,
                        w: arrow_w,
                        h: (r.h - 2).max(2),
                    };
                    fill_rect(&mut buf, w, h, arrow_r, bg);
                    draw_bevel_3d(&mut buf, w, h, arrow_r, true);
                    draw_down_arrow(
                        &mut buf,
                        w,
                        h,
                        arrow_r.x + arrow_r.w / 2,
                        arrow_r.y + arrow_r.h / 2,
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 4,
                        r.y + ((r.h - 11) / 2).max(1),
                        &c.text,
                        text_col,
                        TextStyle::regular(11.0),
                        arrow_r.x - 2,
                    );
                }
                "EDIT" => {
                    let fill = if c.enabled {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        bg
                    };
                    fill_rect(&mut buf, w, h, r, fill);
                    draw_bevel_3d(&mut buf, w, h, r, false);
                    let mut text_max_x = r.x + r.w - 4;
                    if c.control_id == EDT3 {
                        if let Some((up_r, down_r)) = self.copies_spinner_rects() {
                            fill_rect(&mut buf, w, h, up_r, bg);
                            draw_bevel_3d(&mut buf, w, h, up_r, true);
                            draw_up_arrow(&mut buf, w, h, up_r.x + up_r.w / 2, up_r.y + up_r.h / 2);
                            fill_rect(&mut buf, w, h, down_r, bg);
                            draw_bevel_3d(&mut buf, w, h, down_r, true);
                            draw_down_arrow(
                                &mut buf,
                                w,
                                h,
                                down_r.x + down_r.w / 2,
                                down_r.y + down_r.h / 2,
                            );
                            text_max_x = up_r.x - 2;
                        }
                    }
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 4,
                        r.y + 3,
                        &c.text,
                        text_col,
                        TextStyle::regular(11.0),
                        text_max_x,
                    );
                }
                "STATIC" => {
                    if c.control_id == ICO3 {
                        draw_collate_graphic(&mut buf, w, h, r, self.collate);
                    } else if !c.text.is_empty() {
                        let clean = c.text.replace('&', "");
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x,
                            r.y + 1,
                            &clean,
                            text_col,
                            TextStyle::regular(11.0),
                            r.x + r.w,
                        );
                    }
                }
                _ => {
                    draw_bevel_3d(&mut buf, w, h, r, false);
                }
            }
        }

        // Render open printer combobox dropdown on top
        if self.dropdown_open {
            if let Some(r) = self.control_rect(CMB4) {
                let item_h = 16;
                let list_r = PxRect {
                    x: r.x,
                    y: r.y + r.h,
                    w: r.w,
                    h: (self.catalog.printers.len() as i32) * item_h + 2,
                };
                fill_rect(&mut buf, w, h, list_r, [0xFF, 0xFF, 0xFF, 0xFF]);
                draw_border_1px(&mut buf, w, h, list_r, [0x00, 0x00, 0x00, 0xFF]);
                for (i, p) in self.catalog.printers.iter().enumerate() {
                    let ir = PxRect {
                        x: list_r.x + 1,
                        y: list_r.y + 1 + (i as i32) * item_h,
                        w: (list_r.w - 2).max(1),
                        h: item_h,
                    };
                    let (item_bg, item_fg) = if i == self.selected_printer_idx {
                        ([0x0A, 0x24, 0x6A, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
                    } else {
                        ([0xFF, 0xFF, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF])
                    };
                    fill_rect(&mut buf, w, h, ir, item_bg);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        ir.x + 3,
                        ir.y + 2,
                        &p.name,
                        item_fg,
                        TextStyle::regular(11.0),
                        ir.x + ir.w - 2,
                    );
                }
            }
        }

        buf
    }
}

// ============================================================================
// PageSetupDlgW Constants, PAGESETUPDLGORD (ID 1546), and Interactive Dialog
// ============================================================================

pub const PAGESETUPDLGORD: u32 = 1546;
pub const PAGESETUPDLGW_SIZE_32: u32 = 84;
pub const PAGESETUPDLGW_SIZE_64: u32 = 128;

// PageSetupDlgW flags (commdlg.h)
pub const PSD_DEFAULTMINMARGINS: u32 = 0x0000_0000;
pub const PSD_INWININIINTLMEASURE: u32 = 0x0000_0000;
pub const PSD_MINMARGINS: u32 = 0x0000_0001;
pub const PSD_MARGINS: u32 = 0x0000_0002;
pub const PSD_INTHOUSANDTHSOFINCHES: u32 = 0x0000_0004;
pub const PSD_INHUNDREDTHSOFMILLIMETERS: u32 = 0x0000_0008;
pub const PSD_DISABLEMARGINS: u32 = 0x0000_0010;
pub const PSD_DISABLEPRINTER: u32 = 0x0000_0020;
pub const PSD_DISABLEORIENTATION: u32 = 0x0000_0100;
pub const PSD_RETURNDEFAULT: u32 = 0x0000_0400;
pub const PSD_DISABLEPAPER: u32 = 0x0000_0200;
pub const PSD_SHOWHELP: u32 = 0x0000_0800;

// Additional PageSetupDlg control IDs (dlgs.h)
pub const PSH3: u32 = 1026;
pub const GRP3: u32 = 1074;
pub const STC1: u32 = 1084;
pub const STC4: u32 = 1087;
pub const CMB2: u32 = 1137;
pub const CMB3: u32 = 1138;
pub const EDT4: u32 = 1155;
pub const EDT5: u32 = 1156;
pub const EDT6: u32 = 1157;
pub const EDT7: u32 = 1158;

pub const DMPAPER_EXECUTIVE: i16 = 7;
pub const DMPAPER_A5: i16 = 11;

/// Standard paper size entries offered by `PageSetupDlgW`.
pub const PAGE_SETUP_PAPER_SIZES: &[(i16, &str, i32, i32)] = &[
    (DMPAPER_LETTER, "Letter", 8500, 11000),
    (DMPAPER_LEGAL, "Legal", 8500, 14000),
    (DMPAPER_A4, "A4", 8268, 11693),
    (DMPAPER_A5, "A5", 5827, 8268),
    (DMPAPER_EXECUTIVE, "Executive", 7250, 10500),
];

/// Controls for `comdlg32.dll` `PAGESETUPDLGORD` (resource ID 1546).
pub const PAGE_SETUP_CONTROLS: &[RecompControlSpec] = &[
    // Live page preview area at top
    RecompControlSpec {
        id: STC1,
        class_name: "STATIC",
        text: "",
        style: WS_CHILD | WS_VISIBLE | SS_SIMPLE,
        ex_style: 0,
        x: 68,
        y: 8,
        cx: 104,
        cy: 76,
    },
    // Paper groupbox
    RecompControlSpec {
        id: GRP1,
        class_name: "BUTTON",
        text: "Paper",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 88,
        cx: 224,
        cy: 52,
    },
    RecompControlSpec {
        id: STC2,
        class_name: "STATIC",
        text: "Si&ze:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 104,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: CMB2,
        class_name: "COMBOBOX",
        text: "Letter",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 56,
        y: 102,
        cx: 168,
        cy: 14,
    },
    RecompControlSpec {
        id: STC3,
        class_name: "STATIC",
        text: "&Source:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 16,
        y: 122,
        cx: 36,
        cy: 8,
    },
    RecompControlSpec {
        id: CMB3,
        class_name: "COMBOBOX",
        text: "Automatically Select",
        style: WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_TABSTOP | CBS_DROPDOWNLIST,
        ex_style: 0,
        x: 56,
        y: 120,
        cx: 168,
        cy: 14,
    },
    // Orientation groupbox
    RecompControlSpec {
        id: GRP2,
        class_name: "BUTTON",
        text: "Orientation",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX,
        ex_style: 0,
        x: 8,
        y: 146,
        cx: 68,
        cy: 52,
    },
    RecompControlSpec {
        id: RAD1,
        class_name: "BUTTON",
        text: "P&ortrait",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 160,
        cx: 54,
        cy: 12,
    },
    RecompControlSpec {
        id: RAD2,
        class_name: "BUTTON",
        text: "L&andscape",
        style: WS_CHILD | WS_VISIBLE | BS_AUTORADIOBUTTON,
        ex_style: 0,
        x: 16,
        y: 178,
        cx: 56,
        cy: 12,
    },
    // Margins groupbox
    RecompControlSpec {
        id: GRP3,
        class_name: "BUTTON",
        text: "Margins (inches)",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | BS_GROUPBOX,
        ex_style: 0,
        x: 84,
        y: 146,
        cx: 148,
        cy: 52,
    },
    RecompControlSpec {
        id: STC4,
        class_name: "STATIC",
        text: "&Left:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 92,
        y: 162,
        cx: 26,
        cy: 8,
    },
    RecompControlSpec {
        id: EDT4,
        class_name: "EDIT",
        text: "1.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 120,
        y: 160,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: STC5,
        class_name: "STATIC",
        text: "&Right:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 160,
        y: 162,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: EDT6,
        class_name: "EDIT",
        text: "1.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 190,
        y: 160,
        cx: 34,
        cy: 12,
    },
    RecompControlSpec {
        id: STC6,
        class_name: "STATIC",
        text: "&Top:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 92,
        y: 180,
        cx: 26,
        cy: 8,
    },
    RecompControlSpec {
        id: EDT5,
        class_name: "EDIT",
        text: "1.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 120,
        y: 178,
        cx: 32,
        cy: 12,
    },
    RecompControlSpec {
        id: STC7,
        class_name: "STATIC",
        text: "&Bottom:",
        style: WS_CHILD | WS_VISIBLE | SS_LEFT,
        ex_style: 0,
        x: 160,
        y: 180,
        cx: 28,
        cy: 8,
    },
    RecompControlSpec {
        id: EDT7,
        class_name: "EDIT",
        text: "1.00",
        style: WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_LEFT,
        ex_style: WS_EX_CLIENTEDGE,
        x: 190,
        y: 178,
        cx: 34,
        cy: 12,
    },
    // Footer buttons
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "OK",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_DEFPUSHBUTTON,
        ex_style: 0,
        x: 72,
        y: 206,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDCANCEL,
        class_name: "BUTTON",
        text: "Cancel",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 126,
        y: 206,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: PSH3,
        class_name: "BUTTON",
        text: "&Printer...",
        style: WS_CHILD | WS_VISIBLE | WS_GROUP | WS_TABSTOP | BS_PUSHBUTTON,
        ex_style: 0,
        x: 180,
        y: 206,
        cx: 52,
        cy: 14,
    },
];

/// Authentic `comdlg32.dll` `PAGESETUPDLGORD` dialog template (ID 1546).
pub const PAGE_SETUP_DLG_SPEC: RecompDialogSpec = RecompDialogSpec {
    res_id: PAGESETUPDLGORD,
    title: "Page Setup",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME | DS_3DLOOK | DS_SETFONT | DS_CONTEXTHELP,
    ex_style: 0,
    x: 32,
    y: 32,
    cx: 240,
    cy: 228,
    controls: PAGE_SETUP_CONTROLS,
};

/// Page margins in thousandths of inches (e.g. `1000` = 1.00 inch).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PageSetupMargins {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Default for PageSetupMargins {
    fn default() -> Self {
        Self {
            left: 1000,
            top: 1000,
            right: 1000,
            bottom: 1000,
        }
    }
}

/// Win32 `PAGESETUPDLGW` parameter structure passed to and returned by `PageSetupDlgW`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PageSetupDlgW {
    pub struct_size: u32,
    pub hwnd_owner: u32,
    pub dev_mode: Option<DevModeW>,
    pub dev_names: Option<DevNames>,
    pub flags: u32,
    pub paper_size: (i32, i32),
    pub min_margin: PageSetupMargins,
    pub margin: PageSetupMargins,
}

impl Default for PageSetupDlgW {
    fn default() -> Self {
        Self {
            struct_size: PAGESETUPDLGW_SIZE_32,
            hwnd_owner: 0,
            dev_mode: None,
            dev_names: None,
            flags: PSD_MARGINS | PSD_INTHOUSANDTHSOFINCHES,
            paper_size: (8500, 11000),
            min_margin: PageSetupMargins {
                left: 250,
                top: 250,
                right: 250,
                bottom: 250,
            },
            margin: PageSetupMargins::default(),
        }
    }
}

impl PageSetupDlgW {
    pub fn validate_struct(&self) -> Result<(), u32> {
        if self.struct_size != PAGESETUPDLGW_SIZE_32 && self.struct_size != PAGESETUPDLGW_SIZE_64 {
            return Err(CDERR_STRUCTSIZE);
        }
        Ok(())
    }
}

/// Interactive state machine for `comdlg32.dll` `PageSetupDlgW` (`PAGESETUPDLGORD`, ID 1546).
#[derive(Clone, Debug)]
pub struct PageSetupDialog {
    pub tree: RecompDialogTree,
    pub params: PageSetupDlgW,
    pub catalog: PrinterCatalog,
    pub active_devmode: DevModeW,
    pub selected_paper_idx: usize,
    pub orientation: i16,
    pub margin: PageSetupMargins,
    pub paper_dropdown_open: bool,
    pub printer_dialog_requested: bool,
    pub outcome: DialogOutcome,
    pub last_error: u32,
}

impl PageSetupDialog {
    /// Instantiates a `PageSetupDlgW` dialog against the given `PrinterCatalog`.
    pub fn new(params: PageSetupDlgW, catalog: PrinterCatalog) -> Result<Self, u32> {
        params.validate_struct()?;
        let def_dm = params.dev_mode.clone().unwrap_or_else(|| {
            catalog
                .default_printer_index()
                .map(|i| catalog.printers[i].default_devmode.clone())
                .unwrap_or_default()
        });
        let selected_paper_idx = PAGE_SETUP_PAPER_SIZES
            .iter()
            .position(|&(code, _, _, _)| code == def_dm.paper_size)
            .unwrap_or(0);
        let orientation = if def_dm.orientation == DMORIENT_LANDSCAPE {
            DMORIENT_LANDSCAPE
        } else {
            DMORIENT_PORTRAIT
        };
        let margin = params.margin;
        let tree = RecompDialogTree::from_spec(
            &PAGE_SETUP_DLG_SPEC,
            0x4000,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        let mut dlg = Self {
            tree,
            params,
            catalog,
            active_devmode: def_dm,
            selected_paper_idx,
            orientation,
            margin,
            paper_dropdown_open: false,
            printer_dialog_requested: false,
            outcome: DialogOutcome::Pending,
            last_error: CDERR_NONE,
        };
        dlg.wm_initdialog();
        Ok(dlg)
    }

    /// Runs `WM_INITDIALOG` setup for `PageSetupDlgW`.
    pub fn wm_initdialog(&mut self) {
        let flags = self.params.flags;
        let orient_enabled = (flags & PSD_DISABLEORIENTATION) == 0;
        let paper_enabled = (flags & PSD_DISABLEPAPER) == 0;
        let margins_enabled = (flags & PSD_DISABLEMARGINS) == 0;
        let printer_enabled = (flags & PSD_DISABLEPRINTER) == 0;

        self.set_control_enabled(RAD1, orient_enabled);
        self.set_control_enabled(RAD2, orient_enabled);
        self.set_control_enabled(CMB2, paper_enabled);
        self.set_control_enabled(CMB3, paper_enabled);
        for cid in [EDT4, EDT5, EDT6, EDT7] {
            self.set_control_enabled(cid, margins_enabled);
        }
        self.set_control_enabled(PSH3, printer_enabled);

        self.sync_controls();
    }

    fn set_control_enabled(&mut self, control_id: u32, enabled: bool) {
        if let Some(c) = self.tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.enabled = enabled;
        }
    }

    fn set_control_checked(&mut self, control_id: u32, checked: bool) {
        if let Some(c) = self.tree.children.iter_mut().find(|c| c.control_id == control_id) {
            c.checked = checked;
        }
    }

    fn control_enabled(&self, control_id: u32) -> bool {
        self.tree
            .children
            .iter()
            .find(|c| c.control_id == control_id)
            .is_some_and(|c| c.enabled)
    }

    /// Returns the pixel rectangle of a control by ID.
    pub fn control_rect(&self, control_id: u32) -> Option<PxRect> {
        self.tree
            .children
            .iter()
            .find(|c| c.control_id == control_id)
            .map(|c| c.rect)
    }

    fn sync_controls(&mut self) {
        self.set_control_checked(RAD1, self.orientation == DMORIENT_PORTRAIT);
        self.set_control_checked(RAD2, self.orientation == DMORIENT_LANDSCAPE);
        let (_, paper_name, _, _) = PAGE_SETUP_PAPER_SIZES[self.selected_paper_idx];
        self.tree.set_dlg_item_text(CMB2, paper_name);
        self.tree
            .set_dlg_item_text(EDT4, format!("{:.2}", self.margin.left as f64 / 1000.0));
        self.tree
            .set_dlg_item_text(EDT5, format!("{:.2}", self.margin.top as f64 / 1000.0));
        self.tree
            .set_dlg_item_text(EDT6, format!("{:.2}", self.margin.right as f64 / 1000.0));
        self.tree
            .set_dlg_item_text(EDT7, format!("{:.2}", self.margin.bottom as f64 / 1000.0));
    }

    /// Sets Portrait (`DMORIENT_PORTRAIT`) or Landscape (`DMORIENT_LANDSCAPE`) orientation.
    pub fn set_orientation(&mut self, orientation: i16) -> bool {
        if !self.control_enabled(RAD1) && !self.control_enabled(RAD2) {
            return false;
        }
        self.orientation = if orientation == DMORIENT_LANDSCAPE {
            DMORIENT_LANDSCAPE
        } else {
            DMORIENT_PORTRAIT
        };
        self.active_devmode.orientation = self.orientation;
        self.sync_controls();
        true
    }

    /// Selects a paper size from `PAGE_SETUP_PAPER_SIZES`.
    pub fn select_paper_size(&mut self, index: usize) -> bool {
        if index >= PAGE_SETUP_PAPER_SIZES.len() || !self.control_enabled(CMB2) {
            return false;
        }
        self.selected_paper_idx = index;
        let (code, _, _, _) = PAGE_SETUP_PAPER_SIZES[index];
        self.active_devmode.set_paper_size(code);
        self.paper_dropdown_open = false;
        self.sync_controls();
        true
    }

    /// Updates a margin edit control (`EDT4`..`EDT7`) from a decimal inch string.
    pub fn set_margin_edit(&mut self, control_id: u32, text: &str) -> bool {
        if !self.control_enabled(control_id) {
            return false;
        }
        self.tree.set_dlg_item_text(control_id, text);
        if let Ok(inches) = text.trim().parse::<f64>() {
            let milli = (inches * 1000.0).round().clamp(0.0, 5000.0) as i32;
            match control_id {
                EDT4 => self.margin.left = milli.max(self.params.min_margin.left),
                EDT5 => self.margin.top = milli.max(self.params.min_margin.top),
                EDT6 => self.margin.right = milli.max(self.params.min_margin.right),
                EDT7 => self.margin.bottom = milli.max(self.params.min_margin.bottom),
                _ => return false,
            }
            return true;
        }
        false
    }

    fn commit_ok(&mut self) -> bool {
        let (code, _, pw, ph) = PAGE_SETUP_PAPER_SIZES[self.selected_paper_idx];
        let mut dm = self.active_devmode.clone();
        dm.orientation = self.orientation;
        dm.set_paper_size(code);
        dm.fields |= DM_ORIENTATION | DM_PAPERSIZE;
        self.params.dev_mode = Some(dm);
        self.params.margin = self.margin;
        self.params.paper_size = if self.orientation == DMORIENT_LANDSCAPE {
            (ph, pw)
        } else {
            (pw, ph)
        };
        if self.params.dev_names.is_none() {
            if let Some(def_idx) = self.catalog.default_printer_index() {
                let p = &self.catalog.printers[def_idx];
                self.params.dev_names = Some(DevNames {
                    driver: p.driver.clone(),
                    device: p.name.clone(),
                    output: p.port.clone(),
                    default_flags: if p.is_default { DN_DEFAULTPRN } else { 0 },
                });
            }
        }
        self.outcome = DialogOutcome::Ok;
        true
    }

    /// Win32 `WM_COMMAND` handler for `PageSetupDlgW`.
    pub fn wm_command(&mut self, control_id: u32, notify_code: u16) -> bool {
        match control_id {
            RAD1 if notify_code == BN_CLICKED => self.set_orientation(DMORIENT_PORTRAIT),
            RAD2 if notify_code == BN_CLICKED => self.set_orientation(DMORIENT_LANDSCAPE),
            PSH3 if notify_code == BN_CLICKED => {
                if !self.control_enabled(PSH3) {
                    return false;
                }
                self.printer_dialog_requested = true;
                true
            }
            IDOK if notify_code == BN_CLICKED => self.commit_ok(),
            IDCANCEL if notify_code == BN_CLICKED => {
                self.outcome = DialogOutcome::Cancel;
                true
            }
            _ => false,
        }
    }

    /// Handles a mouse click at client coordinates `(px, py)`.
    pub fn on_mouse_down(&mut self, px: i32, py: i32) -> bool {
        if self.paper_dropdown_open {
            if let Some(r) = self.control_rect(CMB2) {
                let item_h = 16;
                for i in 0..PAGE_SETUP_PAPER_SIZES.len() {
                    let ir = PxRect {
                        x: r.x,
                        y: r.y + r.h + (i as i32) * item_h,
                        w: r.w,
                        h: item_h,
                    };
                    if ir.contains(px, py) {
                        return self.select_paper_size(i);
                    }
                }
            }
            self.paper_dropdown_open = false;
        }

        if let Some(r) = self.control_rect(CMB2) {
            if r.contains(px, py) && self.control_enabled(CMB2) {
                self.paper_dropdown_open = !self.paper_dropdown_open;
                return true;
            }
        }

        for c in self.tree.children.iter().rev() {
            if !c.visible || !c.enabled || !c.rect.contains(px, py) {
                continue;
            }
            let is_groupbox = c.class_name == "BUTTON" && (c.style & 0xF) == BS_GROUPBOX;
            if c.class_name == "STATIC" || is_groupbox {
                continue;
            }
            let cid = c.control_id;
            return self.wm_command(cid, BN_CLICKED);
        }
        false
    }

    /// Renders `PageSetupDlgW` to an RGBA32 pixel buffer using host TrueType text
    /// (`draw_text_rgba32`) with a live Portrait/Landscape page preview.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let bg = [0xD4, 0xD0, 0xC8, 0xFF];
        let mut buf = vec![0u8; w * h * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&bg);
        }

        for c in &self.tree.children {
            if !c.visible {
                continue;
            }
            let r = c.rect;
            let text_col = if c.enabled {
                [0x00, 0x00, 0x00, 0xFF]
            } else {
                [0x80, 0x80, 0x80, 0xFF]
            };
            match c.class_name {
                "BUTTON" => {
                    let btype = c.style & 0x0F;
                    if btype == BS_GROUPBOX {
                        draw_groupbox(&mut buf, w, h, r, &c.text, bg, text_col);
                    } else if btype == BS_AUTORADIOBUTTON {
                        let cy = r.y + r.h / 2;
                        draw_radio_button(&mut buf, w, h, r.x + 6, cy, c.checked, c.enabled);
                        let clean = c.text.replace('&', "");
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x + 17,
                            r.y + ((r.h - 11) / 2).max(0),
                            &clean,
                            text_col,
                            TextStyle::regular(11.0),
                            r.x + r.w,
                        );
                    } else {
                        fill_rect(&mut buf, w, h, r, bg);
                        draw_bevel_3d(&mut buf, w, h, r, true);
                        let clean = c.text.replace('&', "");
                        let tx = r.x + ((r.w - (clean.len() as i32 * 6)) / 2).max(2);
                        let ty = r.y + ((r.h - 11) / 2).max(1);
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            tx,
                            ty,
                            &clean,
                            text_col,
                            TextStyle::regular(11.0),
                            r.x + r.w - 2,
                        );
                    }
                }
                "COMBOBOX" => {
                    let fill = if c.enabled {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        bg
                    };
                    fill_rect(&mut buf, w, h, r, fill);
                    draw_bevel_3d(&mut buf, w, h, r, false);
                    let arrow_w = 16;
                    let arrow_r = PxRect {
                        x: r.x + r.w - arrow_w - 1,
                        y: r.y + 1,
                        w: arrow_w,
                        h: (r.h - 2).max(2),
                    };
                    fill_rect(&mut buf, w, h, arrow_r, bg);
                    draw_bevel_3d(&mut buf, w, h, arrow_r, true);
                    draw_down_arrow(
                        &mut buf,
                        w,
                        h,
                        arrow_r.x + arrow_r.w / 2,
                        arrow_r.y + arrow_r.h / 2,
                    );
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 4,
                        r.y + ((r.h - 11) / 2).max(1),
                        &c.text,
                        text_col,
                        TextStyle::regular(11.0),
                        arrow_r.x - 2,
                    );
                }
                "EDIT" => {
                    let fill = if c.enabled {
                        [0xFF, 0xFF, 0xFF, 0xFF]
                    } else {
                        bg
                    };
                    fill_rect(&mut buf, w, h, r, fill);
                    draw_bevel_3d(&mut buf, w, h, r, false);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        r.x + 4,
                        r.y + 3,
                        &c.text,
                        text_col,
                        TextStyle::regular(11.0),
                        r.x + r.w - 4,
                    );
                }
                "STATIC" => {
                    if c.control_id == STC1 {
                        draw_page_setup_preview(&mut buf, w, h, r, self.orientation, self.margin);
                    } else if !c.text.is_empty() {
                        let clean = c.text.replace('&', "");
                        draw_text_rgba32(
                            &mut buf,
                            w,
                            r.x,
                            r.y + 1,
                            &clean,
                            text_col,
                            TextStyle::regular(11.0),
                            r.x + r.w,
                        );
                    }
                }
                _ => {
                    draw_bevel_3d(&mut buf, w, h, r, false);
                }
            }
        }

        if self.paper_dropdown_open {
            if let Some(r) = self.control_rect(CMB2) {
                let item_h = 16;
                let list_r = PxRect {
                    x: r.x,
                    y: r.y + r.h,
                    w: r.w,
                    h: (PAGE_SETUP_PAPER_SIZES.len() as i32) * item_h + 2,
                };
                fill_rect(&mut buf, w, h, list_r, [0xFF, 0xFF, 0xFF, 0xFF]);
                draw_border_1px(&mut buf, w, h, list_r, [0x00, 0x00, 0x00, 0xFF]);
                for (i, &(_, name, _, _)) in PAGE_SETUP_PAPER_SIZES.iter().enumerate() {
                    let ir = PxRect {
                        x: list_r.x + 1,
                        y: list_r.y + 1 + (i as i32) * item_h,
                        w: (list_r.w - 2).max(1),
                        h: item_h,
                    };
                    let (item_bg, item_fg) = if i == self.selected_paper_idx {
                        ([0x0A, 0x24, 0x6A, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
                    } else {
                        ([0xFF, 0xFF, 0xFF, 0xFF], [0x00, 0x00, 0x00, 0xFF])
                    };
                    fill_rect(&mut buf, w, h, ir, item_bg);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        ir.x + 3,
                        ir.y + 2,
                        name,
                        item_fg,
                        TextStyle::regular(11.0),
                        ir.x + ir.w - 2,
                    );
                }
            }
        }

        buf
    }
}

fn draw_page_setup_preview(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    orientation: i16,
    margin: PageSetupMargins,
) {
    let (pw, ph) = if orientation == DMORIENT_LANDSCAPE {
        ((r.w - 16).min(112).max(40), (r.h - 24).min(78).max(32))
    } else {
        ((r.w - 36).min(78).max(32), (r.h - 10).min(104).max(40))
    };
    let px = r.x + (r.w - pw) / 2;
    let py = r.y + (r.h - ph) / 2;
    let paper = PxRect {
        x: px,
        y: py,
        w: pw,
        h: ph,
    };
    let shadow = PxRect {
        x: px + 3,
        y: py + 3,
        w: pw,
        h: ph,
    };
    fill_rect(buf, w, h, shadow, [0x80, 0x80, 0x80, 0xFF]);
    fill_rect(buf, w, h, paper, [0xFF, 0xFF, 0xFF, 0xFF]);
    draw_border_1px(buf, w, h, paper, [0x00, 0x00, 0x00, 0xFF]);

    let ml = ((margin.left as i64 * pw as i64) / 8500).clamp(3, (pw / 3) as i64) as i32;
    let mr = ((margin.right as i64 * pw as i64) / 8500).clamp(3, (pw / 3) as i64) as i32;
    let mt = ((margin.top as i64 * ph as i64) / 11000).clamp(3, (ph / 3) as i64) as i32;
    let mb = ((margin.bottom as i64 * ph as i64) / 11000).clamp(3, (ph / 3) as i64) as i32;
    let inner = PxRect {
        x: paper.x + ml,
        y: paper.y + mt,
        w: (paper.w - ml - mr).max(8),
        h: (paper.h - mt - mb).max(8),
    };
    draw_dotted_rect(buf, w, h, inner, [0x80, 0x80, 0x80, 0xFF]);

    // Simulated miniature printed text lines inside margin box
    let mut ly = inner.y + 4;
    while ly + 2 < inner.y + inner.h - 3 {
        let lw = (inner.w - 6).max(4);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: inner.x + 3,
                y: ly,
                w: lw,
                h: 2,
            },
            [0xA0, 0xA0, 0xA0, 0xFF],
        );
        ly += 5;
    }
}

// ============================================================================
// Shared comdlg32.dll Session Context
// ============================================================================

/// Stateful `comdlg32.dll` session wrapper tracking `CommDlgExtendedError`.
#[derive(Clone, Debug, Default)]
pub struct ComDlg32Context {
    pub last_error: u32,
    pub printers: PrinterCatalog,
}

impl ComDlg32Context {
    pub fn with_default_printers() -> Self {
        Self {
            last_error: CDERR_NONE,
            printers: PrinterCatalog::with_default_printers(),
        }
    }

    pub fn comm_dlg_extended_error(&self) -> u32 {
        self.last_error
    }

    pub fn open_choose_color(&mut self, params: ChooseColorW) -> Option<ChooseColorDialog> {
        self.last_error = CDERR_NONE;
        match ChooseColorDialog::new(params) {
            Ok(dlg) => Some(dlg),
            Err(err) => {
                self.last_error = err;
                None
            }
        }
    }

    pub fn open_print_dlg(&mut self, params: PrintDlgW) -> Option<PrintDialog> {
        self.last_error = CDERR_NONE;
        match PrintDialog::new(params, self.printers.clone()) {
            Ok(dlg) => Some(dlg),
            Err(err) => {
                self.last_error = err;
                None
            }
        }
    }

    pub fn open_page_setup_dlg(&mut self, params: PageSetupDlgW) -> Option<PageSetupDialog> {
        self.last_error = CDERR_NONE;
        match PageSetupDialog::new(params, self.printers.clone()) {
            Ok(dlg) => Some(dlg),
            Err(err) => {
                self.last_error = err;
                None
            }
        }
    }

    pub fn print_dlg_default(&mut self, params: &mut PrintDlgW) -> bool {
        self.last_error = CDERR_NONE;
        match print_dlg_return_default(params, &mut self.printers) {
            Ok(()) => true,
            Err(err) => {
                self.last_error = err;
                false
            }
        }
    }
}

// ============================================================================
// Low-Level RGBA32 Drawing Primitives (No Unsafe)
// ============================================================================

fn inset_rect(r: PxRect, amount: i32) -> PxRect {
    PxRect {
        x: r.x + amount,
        y: r.y + amount,
        w: (r.w - amount * 2).max(0),
        h: (r.h - amount * 2).max(0),
    }
}

fn put_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, col: [u8; 4]) {
    if x < 0 || y < 0 {
        return;
    }
    let ux = x as usize;
    let uy = y as usize;
    if ux < w && uy < h {
        let idx = (uy * w + ux) * 4;
        buf[idx..idx + 4].copy_from_slice(&col);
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

fn draw_border_1px(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, col);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, col);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, col);
}

fn draw_dotted_rect(buf: &mut [u8], w: usize, h: usize, r: PxRect, col: [u8; 4]) {
    for x in r.x..(r.x + r.w) {
        if (x & 1) == 0 {
            put_pixel(buf, w, h, x, r.y, col);
            put_pixel(buf, w, h, x, r.y + r.h - 1, col);
        }
    }
    for y in r.y..(r.y + r.h) {
        if (y & 1) == 0 {
            put_pixel(buf, w, h, r.x, y, col);
            put_pixel(buf, w, h, r.x + r.w - 1, y, col);
        }
    }
}

fn draw_bevel_3d(buf: &mut [u8], w: usize, h: usize, r: PxRect, raised: bool) {
    let (tl, br) = if raised {
        ([0xFF, 0xFF, 0xFF, 0xFF], [0x40, 0x40, 0x40, 0xFF])
    } else {
        ([0x80, 0x80, 0x80, 0xFF], [0xFF, 0xFF, 0xFF, 0xFF])
    };
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: r.w, h: 1 }, tl);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y, w: 1, h: r.h }, tl);
    fill_rect(buf, w, h, PxRect { x: r.x, y: r.y + r.h - 1, w: r.w, h: 1 }, br);
    fill_rect(buf, w, h, PxRect { x: r.x + r.w - 1, y: r.y, w: 1, h: r.h }, br);
}

fn draw_groupbox(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: PxRect,
    caption: &str,
    bg: [u8; 4],
    text_col: [u8; 4],
) {
    let frame = PxRect {
        x: r.x,
        y: r.y + 5,
        w: r.w,
        h: (r.h - 5).max(2),
    };
    draw_border_1px(buf, w, h, frame, [0x80, 0x80, 0x80, 0xFF]);
    draw_border_1px(
        buf,
        w,
        h,
        PxRect {
            x: frame.x + 1,
            y: frame.y + 1,
            w: (frame.w - 2).max(1),
            h: (frame.h - 2).max(1),
        },
        [0xFF, 0xFF, 0xFF, 0xFF],
    );
    if !caption.is_empty() {
        let clean = caption.replace('&', "");
        let cap_w = (clean.len() as i32 * 6 + 6).min(r.w - 12).max(0);
        fill_rect(
            buf,
            w,
            h,
            PxRect {
                x: r.x + 7,
                y: r.y,
                w: cap_w,
                h: 12,
            },
            bg,
        );
        draw_text_rgba32(
            buf,
            w,
            r.x + 9,
            r.y + 1,
            &clean,
            text_col,
            TextStyle::regular(11.0),
            r.x + r.w - 4,
        );
    }
}

fn draw_checkmark(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, col: [u8; 4]) {
    let pts = [
        (0, 3),
        (1, 4),
        (2, 5),
        (3, 4),
        (4, 3),
        (5, 2),
        (6, 1),
        (0, 4),
        (1, 5),
        (2, 6),
        (3, 5),
        (4, 4),
        (5, 3),
        (6, 2),
    ];
    for (dx, dy) in pts {
        put_pixel(buf, w, h, x + dx, y + dy, col);
    }
}

fn draw_radio_button(
    buf: &mut [u8],
    w: usize,
    h: usize,
    cx: i32,
    cy: i32,
    checked: bool,
    enabled: bool,
) {
    let bg = if enabled {
        [0xFF, 0xFF, 0xFF, 0xFF]
    } else {
        [0xD4, 0xD0, 0xC8, 0xFF]
    };
    let dark = [0x80, 0x80, 0x80, 0xFF];
    let light = [0xFF, 0xFF, 0xFF, 0xFF];
    for dy in -5..=5i32 {
        for dx in -5..=5i32 {
            let d2 = dx * dx + dy * dy;
            if d2 <= 25 {
                let col = if d2 >= 18 {
                    if dx + dy < 0 { dark } else { light }
                } else {
                    bg
                };
                put_pixel(buf, w, h, cx + dx, cy + dy, col);
            }
        }
    }
    if checked {
        let dot = if enabled {
            [0x00, 0x00, 0x00, 0xFF]
        } else {
            [0x80, 0x80, 0x80, 0xFF]
        };
        for dy in -2..=2i32 {
            for dx in -2..=2i32 {
                if dx * dx + dy * dy <= 4 {
                    put_pixel(buf, w, h, cx + dx, cy + dy, dot);
                }
            }
        }
    }
}

fn draw_up_arrow(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32) {
    let black = [0x00, 0x00, 0x00, 0xFF];
    for row in 0..3i32 {
        let half = row;
        for dx in -half..=half {
            put_pixel(buf, w, h, cx + dx, cy - 1 + row, black);
        }
    }
}

fn draw_down_arrow(buf: &mut [u8], w: usize, h: usize, cx: i32, cy: i32) {
    let black = [0x00, 0x00, 0x00, 0xFF];
    for row in 0..4i32 {
        let half = 3 - row;
        for dx in -half..=half {
            put_pixel(buf, w, h, cx + dx, cy - 1 + row, black);
        }
    }
}

/// Draws the miniature stacked-pages preview (`ICO3`) for Collate vs Uncollated.
fn draw_collate_graphic(buf: &mut [u8], w: usize, h: usize, r: PxRect, collate: bool) {
    let labels: [&str; 6] = if collate {
        ["1", "2", "3", "1", "2", "3"]
    } else {
        ["1", "1", "2", "2", "3", "3"]
    };
    let page_w = 14;
    let page_h = 18;
    for (idx, &lbl) in labels.iter().enumerate() {
        let group = (idx / 3) as i32;
        let offset = (idx % 3) as i32;
        let px = r.x + group * 34 + offset * 7;
        let py = r.y + 4 + offset * 3;
        let pr = PxRect {
            x: px,
            y: py,
            w: page_w,
            h: page_h,
        };
        fill_rect(buf, w, h, pr, [0xFF, 0xFF, 0xFF, 0xFF]);
        draw_border_1px(buf, w, h, pr, [0x40, 0x40, 0x40, 0xFF]);
        draw_text_rgba32(
            buf,
            w,
            px + 4,
            py + 5,
            lbl,
            [0x00, 0x00, 0x00, 0xFF],
            TextStyle::regular(9.0),
            px + page_w - 1,
        );
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hls_rgb_primary_and_gray_conversions() {
        // Pure red: H=0, L=120, S=240
        let red_hls = rgb_to_hls(255, 0, 0);
        assert_eq!(red_hls, HlsColor { hue: 0, lum: 120, sat: 240 });
        assert_eq!(hls_to_rgb(0, 120, 240), (255, 0, 0));

        // Pure green: H=80, L=120, S=240
        let green_hls = rgb_to_hls(0, 255, 0);
        assert_eq!(green_hls, HlsColor { hue: 80, lum: 120, sat: 240 });
        assert_eq!(hls_to_rgb(80, 120, 240), (0, 255, 0));

        // Pure blue: H=160, L=120, S=240
        let blue_hls = rgb_to_hls(0, 0, 255);
        assert_eq!(blue_hls, HlsColor { hue: 160, lum: 120, sat: 240 });
        assert_eq!(hls_to_rgb(160, 120, 240), (0, 0, 255));

        // Achromatic gray: H=UNDEFINED_HUE (160), S=0
        let gray_hls = rgb_to_hls(128, 128, 128);
        assert_eq!(gray_hls.hue, UNDEFINED_HUE);
        assert_eq!(gray_hls.sat, 0);
        assert_eq!(gray_hls.lum, 120);
        assert_eq!(hls_to_rgb(gray_hls.hue, gray_hls.lum, gray_hls.sat), (128, 128, 128));

        // Black and white
        assert_eq!(hls_to_rgb(0, 0, 0), (0, 0, 0));
        assert_eq!(hls_to_rgb(0, 240, 0), (255, 255, 255));
    }

    #[test]
    fn hls_rgb_roundtrip_sweep() {
        for r in (0..=255).step_by(51) {
            for g in (0..=255).step_by(51) {
                for b in (0..=255).step_by(51) {
                    let hls = rgb_to_hls(r as u8, g as u8, b as u8);
                    let (rr, gg, bb) = hls_to_rgb(hls.hue, hls.lum, hls.sat);
                    assert!((rr as i32 - r).abs() <= 2, "r mismatch for ({r},{g},{b})");
                    assert!((gg as i32 - g).abs() <= 2, "g mismatch for ({r},{g},{b})");
                    assert!((bb as i32 - b).abs() <= 2, "b mismatch for ({r},{g},{b})");
                }
            }
        }
    }

    #[test]
    fn choose_color_dialog_spec_has_all_required_controls() {
        assert_eq!(CHOOSE_COLOR_DIALOG_SPEC.res_id, 10);
        assert_eq!(BASIC_COLORS_48.len(), 48);
        for required_id in [
            COLOR_BOX1,
            COLOR_CUSTOM1,
            COLOR_MIX,
            COLOR_RAINBOW,
            COLOR_LUMSCROLL,
            COLOR_CURRENT,
            COLOR_HUE,
            COLOR_SAT,
            COLOR_LUM,
            COLOR_RED,
            COLOR_GREEN,
            COLOR_BLUE,
            COLOR_ADD,
            IDOK,
            IDCANCEL,
        ] {
            assert!(
                CHOOSE_COLOR_DIALOG_SPEC
                    .controls
                    .iter()
                    .any(|c| c.id == required_id),
                "missing ChooseColor control id {required_id}"
            );
        }
    }

    #[test]
    fn choose_color_flags_init_expand_and_prevent_full_open() {
        // Invalid struct size
        let bad = ChooseColorW {
            struct_size: 12,
            ..ChooseColorW::default()
        };
        assert_eq!(ChooseColorDialog::new(bad).unwrap_err(), CDERR_STRUCTSIZE);

        // CC_RGBINIT + collapsed by default
        let cc = ChooseColorW {
            rgb_result: rgb_to_colorref(0, 128, 255),
            flags: CC_RGBINIT | CC_ANYCOLOR,
            ..ChooseColorW::default()
        };
        let mut dlg = ChooseColorDialog::new(cc).unwrap();
        assert!(!dlg.expanded);
        assert_eq!((dlg.r, dlg.g, dlg.b), (0, 128, 255));
        assert_eq!(dlg.tree.get_dlg_item_text(COLOR_RED), Some("0"));
        assert_eq!(dlg.tree.get_dlg_item_text(COLOR_GREEN), Some("128"));
        assert_eq!(dlg.tree.get_dlg_item_text(COLOR_BLUE), Some("255"));

        // Clicking COLOR_MIX expands and disables COLOR_MIX
        assert!(dlg.wm_command(COLOR_MIX, BN_CLICKED));
        assert!(dlg.expanded);
        assert!(!dlg.wm_command(COLOR_MIX, BN_CLICKED));

        // CC_PREVENTFULLOPEN blocks expansion even if CC_FULLOPEN is also passed
        let locked = ChooseColorW {
            flags: CC_FULLOPEN | CC_PREVENTFULLOPEN,
            ..ChooseColorW::default()
        };
        let mut dlg_locked = ChooseColorDialog::new(locked).unwrap();
        assert!(!dlg_locked.expanded);
        assert!(!dlg_locked.wm_command(COLOR_MIX, BN_CLICKED));
        assert!(!dlg_locked.expanded);

        // CC_SOLIDCOLOR snaps non-solid color
        let solid = ChooseColorW {
            rgb_result: rgb_to_colorref(250, 10, 10),
            flags: CC_RGBINIT | CC_SOLIDCOLOR,
            ..ChooseColorW::default()
        };
        let dlg_solid = ChooseColorDialog::new(solid).unwrap();
        assert_eq!(dlg_solid.params.rgb_result, rgb_to_colorref(255, 0, 0));
    }

    #[test]
    fn choose_color_swatch_edits_custom_add_and_render() {
        let cc = ChooseColorW {
            flags: CC_FULLOPEN | CC_ANYCOLOR,
            ..ChooseColorW::default()
        };
        let mut dlg = ChooseColorDialog::new(cc).unwrap();
        assert!(dlg.expanded);

        // Edit R/G/B and verify HLS updates
        assert!(dlg.set_edit_value(COLOR_RED, "255"));
        assert!(dlg.set_edit_value(COLOR_GREEN, "0"));
        assert!(dlg.set_edit_value(COLOR_BLUE, "0"));
        assert_eq!(dlg.hls, HlsColor { hue: 0, lum: 120, sat: 240 });

        // Add to custom color slot 0, slot advances to 1
        assert!(dlg.wm_command(COLOR_ADD, BN_CLICKED));
        assert_eq!(dlg.params.custom_colors[0], rgb_to_colorref(255, 0, 0));
        assert_eq!(dlg.selected_custom_idx, 1);

        // Edit HLS and verify RGB updates (H=80 -> pure green)
        assert!(dlg.set_edit_value(COLOR_HUE, "80"));
        assert_eq!((dlg.r, dlg.g, dlg.b), (0, 255, 0));

        // Click inside rainbow picker and luminance bar
        let rainbow_r = dlg.control_rect(COLOR_RAINBOW).unwrap();
        assert!(dlg.on_mouse_down(rainbow_r.x + rainbow_r.w / 2, rainbow_r.y + 4));
        let lum_r = dlg.control_rect(COLOR_LUMSCROLL).unwrap();
        assert!(dlg.on_mouse_down(lum_r.x + 2, lum_r.y + lum_r.h / 2));

        // Render RGBA32 and confirm non-uniform pixels (rainbow + swatches drawn)
        let w = dlg.tree.client_size.w as u32;
        let h = dlg.tree.client_size.h as u32;
        let rgba = dlg.render_rgba32(w, h);
        assert_eq!(rgba.len(), (w * h * 4) as usize);
        let first = &rgba[0..4];
        assert!(rgba.chunks_exact(4).any(|px| px != first));

        // Confirm OK commits rgb_result
        assert!(dlg.wm_command(IDOK, BN_CLICKED));
        assert_eq!(dlg.outcome, DialogOutcome::Ok);
        assert_eq!(dlg.params.rgb_result, rgb_to_colorref(dlg.r, dlg.g, dlg.b));
    }

    #[test]
    fn print_dlg_spec_has_all_required_controls() {
        assert_eq!(PRINT_DLG_SPEC.res_id, PRINTDLGORD);
        for required_id in [
            CMB4, PSH2, STC12, STC11, STC14, STC13, CHX1, RAD1, RAD2, RAD3, EDT1, EDT2, EDT3,
            CHX2, ICO3, IDOK, IDCANCEL,
        ] {
            assert!(
                PRINT_DLG_SPEC.controls.iter().any(|c| c.id == required_id),
                "missing PrintDlgW control id {required_id}"
            );
        }
    }

    #[test]
    fn print_dlg_return_default_and_no_default_printer_error() {
        let mut ctx = ComDlg32Context {
            last_error: CDERR_NONE,
            printers: PrinterCatalog::empty(),
        };
        let mut pd = PrintDlgW {
            flags: PD_RETURNDEFAULT | PD_RETURNDC,
            ..PrintDlgW::default()
        };
        assert!(!ctx.print_dlg_default(&mut pd));
        assert_eq!(ctx.comm_dlg_extended_error(), PDERR_NODEFAULTPRN);

        // Now with default printers installed
        let mut ctx2 = ComDlg32Context::with_default_printers();
        assert!(ctx2.print_dlg_default(&mut pd));
        assert_eq!(ctx2.comm_dlg_extended_error(), CDERR_NONE);
        assert!(pd.hdc != 0);
        let dn = pd.dev_names.as_ref().unwrap();
        assert_eq!(dn.device, "Microsoft XPS Document Writer");
        assert_eq!(dn.default_flags, DN_DEFAULTPRN);

        // Calling PD_RETURNDEFAULT again when dev_names/dev_mode already set -> PDERR_RETDEFFAILURE
        assert!(!ctx2.print_dlg_default(&mut pd));
        assert_eq!(ctx2.comm_dlg_extended_error(), PDERR_RETDEFFAILURE);
    }

    #[test]
    fn devnames_and_devmode_binary_layouts() {
        let dn = DevNames {
            driver: "winspool".to_string(),
            device: "HP LaserJet 4".to_string(),
            output: "LPT1:".to_string(),
            default_flags: DN_DEFAULTPRN,
        };
        let bytes = dn.to_utf16_bytes();
        let parsed = DevNames::from_utf16_bytes(&bytes).unwrap();
        assert_eq!(parsed, dn);

        let mut dm = DevModeW::default();
        dm.device_name = "HP LaserJet 4".to_string();
        dm.orientation = DMORIENT_LANDSCAPE;
        dm.set_paper_size(DMPAPER_A4);
        dm.copies = 3;
        dm.collate = DMCOLLATE_TRUE;
        let raw = dm.to_bytes();
        assert_eq!(raw.len(), DEVMODEW_SIZE as usize);
        assert_eq!(u16::from_le_bytes([raw[68], raw[69]]), DEVMODEW_SIZE);
        assert_eq!(i16::from_le_bytes([raw[76], raw[77]]), DMORIENT_LANDSCAPE);
        assert_eq!(i16::from_le_bytes([raw[78], raw[79]]), DMPAPER_A4);
        assert_eq!(i16::from_le_bytes([raw[86], raw[87]]), 3);
        assert_eq!(i16::from_le_bytes([raw[100], raw[101]]), DMCOLLATE_TRUE);
    }

    #[test]
    fn print_dlg_interactive_flow_validation_and_render() {
        let catalog = PrinterCatalog::with_default_printers();
        let pd = PrintDlgW {
            flags: PD_ALLPAGES | PD_USEDEVMODECOPIESANDCOLLATE | PD_RETURNDC,
            min_page: 1,
            max_page: 25,
            from_page: 1,
            to_page: 5,
            copies: 1,
            ..PrintDlgW::default()
        };
        let mut dlg = PrintDialog::new(pd, catalog).unwrap();
        assert_eq!(
            dlg.tree.get_dlg_item_text(CMB4),
            Some("Microsoft XPS Document Writer")
        );
        assert_eq!(dlg.tree.get_dlg_item_text(STC12), Some("Ready"));
        assert_eq!(dlg.tree.get_dlg_item_text(STC14), Some("XPSPort:"));

        // Switch printer to HP LaserJet 4
        assert!(dlg.select_printer(1));
        assert_eq!(dlg.tree.get_dlg_item_text(CMB4), Some("HP LaserJet 4"));
        assert_eq!(dlg.tree.get_dlg_item_text(STC14), Some("LPT1:"));

        // Open properties and apply DMORIENT_LANDSCAPE + A4 + Duplex
        assert!(dlg.wm_command(PSH2, BN_CLICKED));
        assert!(dlg.properties_open);
        dlg.apply_printer_properties(DMORIENT_LANDSCAPE, DMPAPER_A4, DMCOLOR_COLOR, DMDUP_VERTICAL);
        assert!(!dlg.properties_open);
        // Monochrome printer clamps color back to monochrome
        assert_eq!(dlg.active_devmode.color, DMCOLOR_MONOCHROME);
        assert_eq!(dlg.active_devmode.duplex, DMDUP_VERTICAL);

        // Editing From/To automatically switches range to Pages
        assert!(dlg.set_edit_value(EDT1, "10"));
        assert!(dlg.set_edit_value(EDT2, "5"));
        assert_eq!(dlg.range_mode, PrintRangeMode::Pages);

        // Invalid range (From > To) blocks OK
        assert!(!dlg.wm_command(IDOK, BN_CLICKED));
        assert_eq!(dlg.outcome, DialogOutcome::Pending);
        assert!(dlg.validation_error.is_some());

        // Fix range, set copies=3, enable Collate & Print to file
        assert!(dlg.set_edit_value(EDT1, "2"));
        assert!(dlg.set_edit_value(EDT2, "8"));
        assert!(dlg.set_edit_value(EDT3, "3"));
        assert!(dlg.wm_command(CHX2, BN_CLICKED));
        assert!(dlg.wm_command(CHX1, BN_CLICKED));

        // Render RGBA32
        let w = dlg.tree.client_size.w as u32;
        let h = dlg.tree.client_size.h as u32;
        let rgba = dlg.render_rgba32(w, h);
        assert_eq!(rgba.len(), (w * h * 4) as usize);
        let first = &rgba[0..4];
        assert!(rgba.chunks_exact(4).any(|px| px != first));

        // Commit OK
        assert!(dlg.wm_command(IDOK, BN_CLICKED));
        assert_eq!(dlg.outcome, DialogOutcome::Ok);
        assert_ne!(dlg.params.flags & PD_PAGENUMS, 0);
        assert_ne!(dlg.params.flags & PD_COLLATE, 0);
        assert_ne!(dlg.params.flags & PD_PRINTTOFILE, 0);
        assert_eq!(dlg.params.from_page, 2);
        assert_eq!(dlg.params.to_page, 8);
        assert_eq!(dlg.params.copies, 3);
        assert_ne!(dlg.params.hdc, 0);
        let dm = dlg.params.dev_mode.as_ref().unwrap();
        assert_eq!(dm.copies, 3);
        assert_eq!(dm.collate, DMCOLLATE_TRUE);
        let dn = dlg.params.dev_names.as_ref().unwrap();
        assert_eq!(dn.output, "FILE:");
    }

    #[test]
    fn choose_color_mouse_swatches_solid_snap_and_cancel() {
        let cc = ChooseColorW {
            flags: CC_FULLOPEN | CC_ANYCOLOR,
            ..ChooseColorW::default()
        };
        let mut dlg = ChooseColorDialog::new(cc).unwrap();

        // Click first basic swatch (index 0: RGB(255, 128, 128))
        let box_r = dlg.control_rect(COLOR_BOX1).unwrap();
        let cell0 = swatch_cell_rect(box_r, 8, 6, 0, 0);
        assert!(dlg.on_mouse_down(cell0.x + 2, cell0.y + 2));
        assert_eq!(dlg.selected_basic_idx, Some(0));
        assert_eq!(dlg.params.rgb_result, BASIC_COLORS_48[0]);

        // Click right half of Color|Solid preview to snap to nearest solid color
        let cur_r = dlg.control_rect(COLOR_CURRENT).unwrap();
        assert!(dlg.on_mouse_down(cur_r.x + cur_r.w - 3, cur_r.y + 3));
        assert!(WIN32_SOLID_PALETTE_20.contains(&dlg.params.rgb_result));

        // Cancel sets outcome to Cancel
        assert!(dlg.wm_command(IDCANCEL, BN_CLICKED));
        assert_eq!(dlg.outcome, DialogOutcome::Cancel);
    }

    #[test]
    fn print_dlg_flag_disabling_and_hiding() {
        let catalog = PrinterCatalog::with_default_printers();
        let pd = PrintDlgW {
            flags: PD_NOSELECTION | PD_NOPAGENUMS | PD_DISABLEPRINTTOFILE | PD_HIDEPRINTTOFILE,
            ..PrintDlgW::default()
        };
        let mut dlg = PrintDialog::new(pd, catalog).unwrap();

        // Disabled radios and hidden print-to-file reject clicks
        assert!(!dlg.wm_command(RAD2, BN_CLICKED));
        assert!(!dlg.wm_command(RAD3, BN_CLICKED));
        assert!(!dlg.wm_command(CHX1, BN_CLICKED));
        assert_eq!(dlg.range_mode, PrintRangeMode::All);

        let chx1 = dlg.tree.children.iter().find(|c| c.control_id == CHX1).unwrap();
        assert!(!chx1.visible);
        assert!(!chx1.enabled);
    }

    #[test]
    fn print_dlg_dropdown_mouse_selection_and_cancel() {
        let catalog = PrinterCatalog::with_default_printers();
        let pd = PrintDlgW::default();
        let mut dlg = PrintDialog::new(pd, catalog).unwrap();

        let cmb_r = dlg.control_rect(CMB4).unwrap();
        // Open dropdown
        assert!(dlg.on_mouse_down(cmb_r.x + 4, cmb_r.y + 4));
        assert!(dlg.dropdown_open);

        // Render with open dropdown
        let w = dlg.tree.client_size.w as u32;
        let h = dlg.tree.client_size.h as u32;
        let rgba = dlg.render_rgba32(w, h);
        assert_eq!(rgba.len(), (w * h * 4) as usize);

        // Click third item ("Generic / Text Only")
        assert!(dlg.on_mouse_down(cmb_r.x + 4, cmb_r.y + cmb_r.h + 16 * 2 + 4));
        assert!(!dlg.dropdown_open);
        assert_eq!(dlg.selected_printer_idx, 2);
        assert_eq!(dlg.tree.get_dlg_item_text(CMB4), Some("Generic / Text Only"));

        // Cancel
        assert!(dlg.wm_command(IDCANCEL, BN_CLICKED));
        assert_eq!(dlg.outcome, DialogOutcome::Cancel);
    }

    fn count_diff_pixels(a: &[u8], b: &[u8]) -> usize {
        assert_eq!(a.len(), b.len());
        a.chunks_exact(4)
            .zip(b.chunks_exact(4))
            .filter(|(pa, pb)| pa != pb)
            .count()
    }

    #[test]
    fn print_dlg_rgba32_radios_copies_spinner_and_host_truetype() {
        let catalog = PrinterCatalog::with_default_printers();
        let pd = PrintDlgW {
            flags: PD_ALLPAGES | PD_USEDEVMODECOPIESANDCOLLATE,
            min_page: 1,
            max_page: 20,
            from_page: 1,
            to_page: 5,
            copies: 1,
            ..PrintDlgW::default()
        };
        let mut dlg = PrintDialog::new(pd, catalog).unwrap();
        let w = dlg.tree.client_size.w as u32;
        let h = dlg.tree.client_size.h as u32;

        let frame_all = dlg.render_rgba32(w, h);

        // Click Pages radio (RAD3) via mouse and verify RGBA32 frame diff
        let rad3 = dlg.control_rect(RAD3).unwrap();
        assert!(dlg.on_mouse_down(rad3.x + 6, rad3.y + 6));
        assert_eq!(dlg.range_mode, PrintRangeMode::Pages);
        let frame_pages = dlg.render_rgba32(w, h);
        assert!(count_diff_pixels(&frame_all, &frame_pages) > 0);

        // Click Selection radio (RAD2) via mouse and verify RGBA32 frame diff
        let rad2 = dlg.control_rect(RAD2).unwrap();
        assert!(dlg.on_mouse_down(rad2.x + 6, rad2.y + 6));
        assert_eq!(dlg.range_mode, PrintRangeMode::Selection);
        let frame_sel = dlg.render_rgba32(w, h);
        assert!(count_diff_pixels(&frame_pages, &frame_sel) > 0);

        // Click Copies spinner up arrow twice and down arrow once
        let (up_r, down_r) = dlg.copies_spinner_rects().unwrap();
        assert!(dlg.on_mouse_down(up_r.x + 2, up_r.y + 2));
        assert_eq!(dlg.params.copies, 2);
        assert_eq!(dlg.tree.get_dlg_item_text(EDT3), Some("2"));
        let frame_copies2 = dlg.render_rgba32(w, h);
        assert!(count_diff_pixels(&frame_sel, &frame_copies2) > 0);

        assert!(dlg.on_mouse_down(up_r.x + 2, up_r.y + 2));
        assert_eq!(dlg.params.copies, 3);
        assert!(dlg.on_mouse_down(down_r.x + 2, down_r.y + 2));
        assert_eq!(dlg.params.copies, 2);

        // Verify host TrueType text renderer is invoked for PrintDialog
        use std::sync::atomic::{AtomicUsize, Ordering};
        static PRINT_DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);
        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            if !text.is_empty() {
                PRINT_DRAW_CALLS.fetch_add(1, Ordering::Relaxed);
                if x >= 0 && y >= 0 {
                    let idx = (y as usize * stride_px + x as usize) * 4;
                    if idx + 4 <= buf.len() {
                        buf[idx..idx + 4].copy_from_slice(&rgba);
                    }
                }
            }
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            (text.len() as i32) * 7
        }
        PRINT_DRAW_CALLS.store(0, Ordering::Relaxed);
        let _guard =
            crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        let _host_frame = dlg.render_rgba32(w, h);
        assert!(
            PRINT_DRAW_CALLS.load(Ordering::Relaxed) >= 15,
            "expected host TrueType draw_text_rgba32 calls for PrintDialog"
        );
    }

    #[test]
    fn page_setup_dlg_orientation_radios_preview_commit_and_host_truetype() {
        let mut ctx = ComDlg32Context::with_default_printers();
        let mut dlg = ctx.open_page_setup_dlg(PageSetupDlgW::default()).unwrap();
        let w = dlg.tree.client_size.w as u32;
        let h = dlg.tree.client_size.h as u32;

        assert_eq!(dlg.orientation, DMORIENT_PORTRAIT);
        let frame_portrait = dlg.render_rgba32(w, h);
        assert_eq!(frame_portrait.len(), (w * h * 4) as usize);

        // Click Landscape radio (RAD2) via mouse and verify live preview RGBA32 diff
        let rad2 = dlg.control_rect(RAD2).unwrap();
        assert!(dlg.on_mouse_down(rad2.x + 6, rad2.y + 6));
        assert_eq!(dlg.orientation, DMORIENT_LANDSCAPE);
        let frame_landscape = dlg.render_rgba32(w, h);
        assert!(count_diff_pixels(&frame_portrait, &frame_landscape) > 200);

        // Select A4 paper size and edit left margin
        assert!(dlg.select_paper_size(2));
        assert_eq!(dlg.tree.get_dlg_item_text(CMB2), Some("A4"));
        assert!(dlg.set_margin_edit(EDT4, "1.50"));
        assert_eq!(dlg.margin.left, 1500);

        // Commit via OK button click
        let ok_r = dlg.control_rect(IDOK).unwrap();
        assert!(dlg.on_mouse_down(ok_r.x + 8, ok_r.y + 4));
        assert_eq!(dlg.outcome, DialogOutcome::Ok);
        let dm = dlg.params.dev_mode.as_ref().unwrap();
        assert_eq!(dm.orientation, DMORIENT_LANDSCAPE);
        assert_eq!(dm.paper_size, DMPAPER_A4);
        assert_eq!(dlg.params.margin.left, 1500);
        // Landscape swaps width > height
        assert!(dlg.params.paper_size.0 > dlg.params.paper_size.1);

        // Separate Cancel flow leaves committed params untouched
        let mut dlg_cancel = ctx.open_page_setup_dlg(PageSetupDlgW::default()).unwrap();
        assert!(dlg_cancel.set_orientation(DMORIENT_LANDSCAPE));
        let cancel_r = dlg_cancel.control_rect(IDCANCEL).unwrap();
        assert!(dlg_cancel.on_mouse_down(cancel_r.x + 8, cancel_r.y + 4));
        assert_eq!(dlg_cancel.outcome, DialogOutcome::Cancel);
        assert!(dlg_cancel.params.dev_mode.is_none());

        // Verify host TrueType text renderer is invoked for PageSetupDialog
        use std::sync::atomic::{AtomicUsize, Ordering};
        static PSD_DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);
        fn mock_draw(
            buf: &mut [u8],
            stride_px: usize,
            x: i32,
            y: i32,
            text: &str,
            rgba: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            if !text.is_empty() {
                PSD_DRAW_CALLS.fetch_add(1, Ordering::Relaxed);
                if x >= 0 && y >= 0 {
                    let idx = (y as usize * stride_px + x as usize) * 4;
                    if idx + 4 <= buf.len() {
                        buf[idx..idx + 4].copy_from_slice(&rgba);
                    }
                }
            }
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            (text.len() as i32) * 7
        }
        PSD_DRAW_CALLS.store(0, Ordering::Relaxed);
        let _guard =
            crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);
        let _host_frame = dlg.render_rgba32(w, h);
        assert!(
            PSD_DRAW_CALLS.load(Ordering::Relaxed) >= 12,
            "expected host TrueType draw_text_rgba32 calls for PageSetupDialog"
        );
    }
}
