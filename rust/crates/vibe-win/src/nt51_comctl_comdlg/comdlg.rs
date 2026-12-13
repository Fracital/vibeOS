//! NT 5.1 `comdlg32` common dialogs:
//! `OpenSaveFileDialog` (`fileopen.c` / `filenew.cpp`),
//! `ChooseFontDialog` (`font.c`),
//! `ChooseColorDialog` (`color.c` / `color2.c`),
//! and `FindReplaceDialog` (`find.c`).
//!
//! Compatible with `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::{ColorRef, get_b_value, get_g_value, get_r_value, rgb};

// ============================================================================
// OpenSaveFileDialog (GetOpenFileName / GetSaveFileName)
// ============================================================================

pub const OFN_READONLY: u32 = 0x0000_0001;
pub const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
pub const OFN_HIDEREADONLY: u32 = 0x0000_0004;
pub const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
pub const OFN_SHOWHELP: u32 = 0x0000_0010;
pub const OFN_NOVALIDATE: u32 = 0x0000_0100;
pub const OFN_ALLOWMULTISELECT: u32 = 0x0000_0200;
pub const OFN_EXTENSIONDIFFERENT: u32 = 0x0000_0400;
pub const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
pub const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
pub const OFN_CREATEPROMPT: u32 = 0x0000_2000;
pub const OFN_NOREADONLYRETURN: u32 = 0x0000_8000;
pub const OFN_EXPLORER: u32 = 0x0008_0000;
pub const OFN_ENABLESIZING: u32 = 0x0080_0000;
pub const OFN_DONTADDTORECENT: u32 = 0x0200_0000;
pub const OFN_FORCESHOWHIDDEN: u32 = 0x1000_0000;

pub const CSIDL_DESKTOP: u16 = 0x0000;
pub const CSIDL_PERSONAL: u16 = 0x0005;
pub const CSIDL_RECENT: u16 = 0x0008;
pub const CSIDL_DRIVES: u16 = 0x0011;
pub const CSIDL_NETWORK: u16 = 0x0012;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlacesBarEntry {
    pub csidl: u16,
    pub label: String,
    pub path: String,
}

/// Returns the default 5-item Windows XP Places Bar (`CFileOpenBrowser::_EnumPlacesBarItem`).
pub fn default_xp_places_bar() -> [PlacesBarEntry; 5] {
    [
        PlacesBarEntry {
            csidl: CSIDL_RECENT,
            label: "My Recent Documents".to_string(),
            path: "C:\\Documents and Settings\\User\\Recent".to_string(),
        },
        PlacesBarEntry {
            csidl: CSIDL_DESKTOP,
            label: "Desktop".to_string(),
            path: "C:\\Documents and Settings\\User\\Desktop".to_string(),
        },
        PlacesBarEntry {
            csidl: CSIDL_PERSONAL,
            label: "My Documents".to_string(),
            path: "C:\\Documents and Settings\\User\\My Documents".to_string(),
        },
        PlacesBarEntry {
            csidl: CSIDL_DRIVES,
            label: "My Computer".to_string(),
            path: "C:\\".to_string(),
        },
        PlacesBarEntry {
            csidl: CSIDL_NETWORK,
            label: "My Network Places".to_string(),
            path: "\\\\Network".to_string(),
        },
    ]
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileFilter {
    pub description: String,
    pub patterns: Vec<String>,
}

/// Parses an NT double-NUL-terminated filter string such as
/// `"Text Files (*.txt)\0*.txt\0All Files (*.*)\0*.*\0\0"`.
pub fn parse_file_filter(raw: &str) -> Vec<FileFilter> {
    let mut parts = Vec::new();
    let mut start = 0usize;
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == 0 {
            if i == start {
                break;
            }
            parts.push(&raw[start..i]);
            start = i + 1;
        }
        i += 1;
    }
    if start < bytes.len() {
        let tail = &raw[start..];
        if !tail.is_empty() {
            parts.push(tail);
        }
    }

    let mut filters = Vec::new();
    let mut idx = 0usize;
    while idx + 1 < parts.len() {
        let description = parts[idx].to_string();
        let patterns: Vec<String> = parts[idx + 1]
            .split(';')
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .collect();
        filters.push(FileFilter {
            description,
            patterns,
        });
        idx += 2;
    }
    filters
}

/// Case-insensitive wildcard matcher supporting `*` and `?` for Windows file filters.
pub fn wildcard_matches(pattern: &str, candidate: &str) -> bool {
    if pattern == "*.*" || pattern == "*" {
        return true;
    }
    let p: Vec<u8> = pattern.bytes().map(|b| b.to_ascii_lowercase()).collect();
    let s: Vec<u8> = candidate.bytes().map(|b| b.to_ascii_lowercase()).collect();
    let (mut pi, mut si) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_si = 0usize;

    while si < s.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi] == s[si]) {
            pi += 1;
            si += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_pi = Some(pi);
            star_si = si;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_si += 1;
            si = star_si;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

impl FileFilter {
    pub fn matches(&self, filename: &str) -> bool {
        self.patterns
            .iter()
            .any(|pat| wildcard_matches(pat, filename))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileDialogMode {
    Open,
    Save,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileDialogEntry {
    pub name: String,
    pub is_dir: bool,
    pub is_readonly: bool,
    pub is_hidden: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileDialogOutcome {
    Accepted {
        directory: String,
        files: Vec<String>,
        filter_index: usize,
        flags: u32,
    },
    Cancelled,
    NeedsOverwriteConfirmation(String),
    ErrorFileNotFound(String),
}

/// NT 5.1 `GetOpenFileName` / `GetSaveFileName` dialog state machine.
#[derive(Debug, Clone)]
pub struct OpenSaveFileDialog {
    pub mode: FileDialogMode,
    pub title: String,
    pub flags: u32,
    pub def_ext: Option<String>,
    pub places_bar: Vec<PlacesBarEntry>,
    pub active_place: Option<usize>,
    pub current_dir: String,
    pub filters: Vec<FileFilter>,
    pub filter_index: usize,
    pub entries: Vec<FileDialogEntry>,
    pub selected_files: Vec<String>,
    pub file_name_input: String,
    pub outcome: Option<FileDialogOutcome>,
}

impl OpenSaveFileDialog {
    pub fn get_open_file_name(
        title: impl Into<String>,
        filter_str: &str,
        initial_dir: impl Into<String>,
        flags: u32,
    ) -> Self {
        Self::new(FileDialogMode::Open, title, filter_str, initial_dir, None, flags)
    }

    pub fn get_save_file_name(
        title: impl Into<String>,
        filter_str: &str,
        initial_dir: impl Into<String>,
        def_ext: Option<&str>,
        flags: u32,
    ) -> Self {
        Self::new(
            FileDialogMode::Save,
            title,
            filter_str,
            initial_dir,
            def_ext.map(|s| s.to_string()),
            flags,
        )
    }

    fn new(
        mode: FileDialogMode,
        title: impl Into<String>,
        filter_str: &str,
        initial_dir: impl Into<String>,
        def_ext: Option<String>,
        flags: u32,
    ) -> Self {
        Self {
            mode,
            title: title.into(),
            flags,
            def_ext,
            places_bar: default_xp_places_bar().to_vec(),
            active_place: None,
            current_dir: initial_dir.into(),
            filters: parse_file_filter(filter_str),
            filter_index: 0,
            entries: Vec::new(),
            selected_files: Vec::new(),
            file_name_input: String::new(),
            outcome: None,
        }
    }

    pub fn select_place(&mut self, index: usize) -> bool {
        let Some(place) = self.places_bar.get(index) else {
            return false;
        };
        self.active_place = Some(index);
        self.current_dir = place.path.clone();
        self.selected_files.clear();
        true
    }

    pub fn select_filter(&mut self, index: usize) -> bool {
        if index < self.filters.len() {
            self.filter_index = index;
            true
        } else {
            false
        }
    }

    pub fn set_directory_entries(&mut self, entries: Vec<FileDialogEntry>) {
        self.entries = entries;
        self.selected_files.clear();
    }

    /// Returns entries visible under the active filter and hidden-file flag.
    pub fn visible_entries(&self) -> Vec<&FileDialogEntry> {
        let show_hidden = (self.flags & OFN_FORCESHOWHIDDEN) != 0;
        let active_filter = self.filters.get(self.filter_index);
        self.entries
            .iter()
            .filter(|e| {
                if e.is_hidden && !show_hidden {
                    return false;
                }
                if e.is_dir {
                    return true;
                }
                active_filter.map(|f| f.matches(&e.name)).unwrap_or(true)
            })
            .collect()
    }

    pub fn select_file(&mut self, name: &str, multi: bool) {
        if multi && (self.flags & OFN_ALLOWMULTISELECT) != 0 {
            if !self.selected_files.iter().any(|f| f == name) {
                self.selected_files.push(name.to_string());
            }
        } else {
            self.selected_files.clear();
            self.selected_files.push(name.to_string());
        }
        self.file_name_input = name.to_string();
    }

    pub fn set_file_name_input(&mut self, name: impl Into<String>) {
        self.file_name_input = name.into();
    }

    pub fn cancel(&mut self) -> FileDialogOutcome {
        let res = FileDialogOutcome::Cancelled;
        self.outcome = Some(res.clone());
        res
    }

    /// Confirms the dialog, enforcing `OFN_FILEMUSTEXIST`, `OFN_OVERWRITEPROMPT`,
    /// `def_ext` appending, and `OFN_EXTENSIONDIFFERENT`.
    pub fn confirm(&mut self, overwrite_confirmed: bool) -> FileDialogOutcome {
        let mut chosen: Vec<String> = if !self.selected_files.is_empty()
            && ((self.flags & OFN_ALLOWMULTISELECT) != 0 && self.selected_files.len() > 1)
        {
            self.selected_files.clone()
        } else if !self.file_name_input.trim().is_empty() {
            vec![self.file_name_input.trim().to_string()]
        } else if !self.selected_files.is_empty() {
            vec![self.selected_files[0].clone()]
        } else {
            return FileDialogOutcome::ErrorFileNotFound(String::new());
        };

        let mut out_flags = self.flags & !OFN_EXTENSIONDIFFERENT;

        // Append default extension if missing, or flag OFN_EXTENSIONDIFFERENT.
        if let Some(def_ext) = self.def_ext.as_deref() {
            let clean_ext = def_ext.trim_start_matches('.');
            for name in &mut chosen {
                if let Some(dot) = name.rfind('.') {
                    let ext = &name[dot + 1..];
                    if !ext.eq_ignore_ascii_case(clean_ext) {
                        out_flags |= OFN_EXTENSIONDIFFERENT;
                    }
                } else if !clean_ext.is_empty() {
                    name.push('.');
                    name.push_str(clean_ext);
                }
            }
        }

        if self.mode == FileDialogMode::Open && (self.flags & OFN_FILEMUSTEXIST) != 0 {
            for name in &chosen {
                let exists = self
                    .entries
                    .iter()
                    .any(|e| !e.is_dir && e.name.eq_ignore_ascii_case(name));
                if !exists {
                    let res = FileDialogOutcome::ErrorFileNotFound(name.clone());
                    self.outcome = Some(res.clone());
                    return res;
                }
            }
        }

        if self.mode == FileDialogMode::Save
            && (self.flags & OFN_OVERWRITEPROMPT) != 0
            && !overwrite_confirmed
        {
            if let Some(first) = chosen.first() {
                let exists = self
                    .entries
                    .iter()
                    .any(|e| !e.is_dir && e.name.eq_ignore_ascii_case(first));
                if exists {
                    let res = FileDialogOutcome::NeedsOverwriteConfirmation(first.clone());
                    self.outcome = Some(res.clone());
                    return res;
                }
            }
        }

        let full_paths: Vec<String> = chosen
            .into_iter()
            .map(|f| {
                if self.current_dir.ends_with('\\') {
                    format!("{}{}", self.current_dir, f)
                } else {
                    format!("{}\\{}", self.current_dir, f)
                }
            })
            .collect();

        let res = FileDialogOutcome::Accepted {
            directory: self.current_dir.clone(),
            files: full_paths,
            filter_index: self.filter_index,
            flags: out_flags,
        };
        self.outcome = Some(res.clone());
        res
    }
}

// ============================================================================
// ChooseFontDialog (font.c / commdlg.h)
// ============================================================================

pub const CF_SCREENFONTS: u32 = 0x0000_0001;
pub const CF_PRINTERFONTS: u32 = 0x0000_0002;
pub const CF_BOTH: u32 = CF_SCREENFONTS | CF_PRINTERFONTS;
pub const CF_INITTOLOGFONTSTRUCT: u32 = 0x0000_0040;
pub const CF_EFFECTS: u32 = 0x0000_0100;
pub const CF_LIMITSIZE: u32 = 0x0000_2000;
pub const CF_FIXEDPITCHONLY: u32 = 0x0000_4000;
pub const CF_FORCEFONTEXIST: u32 = 0x0001_0000;
pub const CF_TTONLY: u32 = 0x0004_0000;

pub const FW_REGULAR: i32 = 400;
pub const FW_BOLD: i32 = 700;

pub const STANDARD_FONT_SIZES: [i32; 16] = [
    8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FontStyle {
    Regular,
    Italic,
    Bold,
    BoldItalic,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FontFamilyInfo {
    pub name: String,
    pub is_fixed_pitch: bool,
    pub is_truetype: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogFont {
    pub face_name: String,
    pub point_size: i32,
    pub weight: i32,
    pub italic: bool,
    pub underline: bool,
    pub strike_out: bool,
    pub char_set: u8,
}

impl Default for LogFont {
    fn default() -> Self {
        Self {
            face_name: "Tahoma".to_string(),
            point_size: 10,
            weight: FW_REGULAR,
            italic: false,
            underline: false,
            strike_out: false,
            char_set: 1, // DEFAULT_CHARSET
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChooseFontResult {
    pub log_font: LogFont,
    pub color: ColorRef,
    pub point_size_tenths: i32,
}

/// NT 5.1 `ChooseFont` dialog state machine (`font.c`).
#[derive(Debug, Clone)]
pub struct ChooseFontDialog {
    pub flags: u32,
    pub size_min: i32,
    pub size_max: i32,
    pub available_fonts: Vec<FontFamilyInfo>,
    pub log_font: LogFont,
    pub color: ColorRef,
    pub accepted: Option<bool>,
}

impl ChooseFontDialog {
    pub fn new(flags: u32) -> Self {
        Self {
            flags,
            size_min: 8,
            size_max: 72,
            available_fonts: vec![
                FontFamilyInfo {
                    name: "Tahoma".to_string(),
                    is_fixed_pitch: false,
                    is_truetype: true,
                },
                FontFamilyInfo {
                    name: "Arial".to_string(),
                    is_fixed_pitch: false,
                    is_truetype: true,
                },
                FontFamilyInfo {
                    name: "Times New Roman".to_string(),
                    is_fixed_pitch: false,
                    is_truetype: true,
                },
                FontFamilyInfo {
                    name: "Courier New".to_string(),
                    is_fixed_pitch: true,
                    is_truetype: true,
                },
                FontFamilyInfo {
                    name: "Lucida Console".to_string(),
                    is_fixed_pitch: true,
                    is_truetype: true,
                },
                FontFamilyInfo {
                    name: "Fixedsys".to_string(),
                    is_fixed_pitch: true,
                    is_truetype: false,
                },
            ],
            log_font: LogFont::default(),
            color: rgb(0, 0, 0),
            accepted: None,
        }
    }

    pub fn filtered_fonts(&self) -> Vec<&FontFamilyInfo> {
        let fixed_only = (self.flags & CF_FIXEDPITCHONLY) != 0;
        let tt_only = (self.flags & CF_TTONLY) != 0;
        self.available_fonts
            .iter()
            .filter(|f| (!fixed_only || f.is_fixed_pitch) && (!tt_only || f.is_truetype))
            .collect()
    }

    pub fn select_face(&mut self, face: &str) -> bool {
        if (self.flags & CF_FORCEFONTEXIST) != 0
            && !self
                .filtered_fonts()
                .iter()
                .any(|f| f.name.eq_ignore_ascii_case(face))
        {
            return false;
        }
        self.log_font.face_name = face.to_string();
        true
    }

    pub fn set_style(&mut self, style: FontStyle) {
        match style {
            FontStyle::Regular => {
                self.log_font.weight = FW_REGULAR;
                self.log_font.italic = false;
            }
            FontStyle::Italic => {
                self.log_font.weight = FW_REGULAR;
                self.log_font.italic = true;
            }
            FontStyle::Bold => {
                self.log_font.weight = FW_BOLD;
                self.log_font.italic = false;
            }
            FontStyle::BoldItalic => {
                self.log_font.weight = FW_BOLD;
                self.log_font.italic = true;
            }
        }
    }

    pub fn set_point_size(&mut self, size: i32) -> bool {
        if (self.flags & CF_LIMITSIZE) != 0 && (size < self.size_min || size > self.size_max) {
            return false;
        }
        if size <= 0 {
            return false;
        }
        self.log_font.point_size = size;
        true
    }

    pub fn set_effects(&mut self, underline: bool, strike_out: bool, color: ColorRef) -> bool {
        if (self.flags & CF_EFFECTS) == 0 {
            return false;
        }
        self.log_font.underline = underline;
        self.log_font.strike_out = strike_out;
        self.color = color;
        true
    }

    pub fn confirm(&mut self) -> ChooseFontResult {
        self.accepted = Some(true);
        ChooseFontResult {
            log_font: self.log_font.clone(),
            color: self.color,
            point_size_tenths: self.log_font.point_size * 10,
        }
    }

    pub fn cancel(&mut self) {
        self.accepted = Some(false);
    }
}

// ============================================================================
// ChooseColorDialog (color.c / color2.c / commdlg.h)
// ============================================================================

pub const CC_RGBINIT: u32 = 0x0000_0001;
pub const CC_FULLOPEN: u32 = 0x0000_0002;
pub const CC_PREVENTFULLOPEN: u32 = 0x0000_0004;
pub const CC_SHOWHELP: u32 = 0x0000_0008;
pub const CC_SOLIDCOLOR: u32 = 0x0000_0080;
pub const CC_ANYCOLOR: u32 = 0x0000_0100;

pub const HLSMAX: u16 = 240;
pub const RGBMAX: u16 = 255;
pub const HLS_UNDEFINED: u16 = (HLSMAX * 2) / 3; // 160

/// Exact 48 basic COLORREF (`0x00BBGGRR`) swatches from NT 5.1 `comdlg32/color.c`.
pub const BASIC_COLORS_48: [ColorRef; 48] = [
    0x8080FF, 0x80FFFF, 0x80FF80, 0x80FF00, 0xFFFF80, 0xFF8000, 0xC080FF, 0xFF80FF,
    0x0000FF, 0x00FFFF, 0x00FF80, 0x40FF00, 0xFFFF00, 0xC08000, 0xC08080, 0xFF00FF,
    0x404080, 0x4080FF, 0x00FF00, 0x808000, 0x804000, 0xFF8080, 0x400080, 0x8000FF,
    0x000080, 0x0080FF, 0x008000, 0x408000, 0xFF0000, 0xA00000, 0x800080, 0xFF0080,
    0x000040, 0x004080, 0x004000, 0x404000, 0x800000, 0x400000, 0x400040, 0x800040,
    0x000000, 0x008080, 0x408080, 0x808080, 0x808040, 0xC0C0C0, 0x400040, 0xFFFFFF,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HlsColor {
    pub hue: u16,
    pub lum: u16,
    pub sat: u16,
}

/// Exact 1:1 integer `RGBtoHLS` from NT 5.1 `comdlg32/color2.c`.
pub fn rgb_to_hls(color: ColorRef) -> HlsColor {
    let r = get_r_value(color) as u16;
    let g = get_g_value(color) as u16;
    let b = get_b_value(color) as u16;

    let c_max = r.max(g).max(b);
    let c_min = r.min(g).min(b);
    let c_sum = c_max + c_min;
    let lum = (((c_sum as u32 * HLSMAX as u32) + RGBMAX as u32) / (2 * RGBMAX as u32)) as u16;

    let c_dif = c_max - c_min;
    if c_dif == 0 {
        return HlsColor {
            hue: HLS_UNDEFINED,
            lum,
            sat: 0,
        };
    }

    let sat = if lum <= (HLSMAX / 2) {
        (((c_dif as u32 * HLSMAX as u32) + (c_sum as u32 / 2)) / c_sum as u32) as u16
    } else {
        let denom = (2 * RGBMAX - c_sum) as u32;
        (((c_dif as u32 * HLSMAX as u32) + (denom / 2)) / denom) as u16
    };

    let sixth = (HLSMAX / 6) as u32;
    let r_delta = ((((c_max - r) as u32 * sixth) + (c_dif as u32 / 2)) / c_dif as u32) as i32;
    let g_delta = ((((c_max - g) as u32 * sixth) + (c_dif as u32 / 2)) / c_dif as u32) as i32;
    let b_delta = ((((c_max - b) as u32 * sixth) + (c_dif as u32 / 2)) / c_dif as u32) as i32;

    let mut hue_i: i32 = if r == c_max {
        b_delta - g_delta
    } else if g == c_max {
        (HLSMAX as i32 / 3) + r_delta - b_delta
    } else {
        ((2 * HLSMAX as i32) / 3) + g_delta - r_delta
    };

    if hue_i < 0 {
        hue_i += HLSMAX as i32;
    }
    if hue_i >= HLSMAX as i32 {
        hue_i -= HLSMAX as i32;
    }

    HlsColor {
        hue: hue_i as u16,
        lum,
        sat,
    }
}

fn hue_to_rgb(n1: u32, n2: u32, mut hue: u32) -> u32 {
    let hmax = HLSMAX as u32;
    if hue >= hmax {
        hue -= hmax;
    }
    if hue < hmax / 6 {
        n1 + (((n2 - n1) * hue + (hmax / 12)) / (hmax / 6))
    } else if hue < hmax / 2 {
        n2
    } else if hue < (hmax * 2) / 3 {
        n1 + (((n2 - n1) * (((hmax * 2) / 3) - hue) + (hmax / 12)) / (hmax / 6))
    } else {
        n1
    }
}

/// Exact 1:1 integer `HLStoRGB` from NT 5.1 `comdlg32/color2.c`.
pub fn hls_to_rgb(hls: HlsColor) -> ColorRef {
    let hmax = HLSMAX as u32;
    let rmax = RGBMAX as u32;
    let hue = (hls.hue % HLSMAX) as u32;
    let lum = hls.lum.min(HLSMAX) as u32;
    let sat = hls.sat.min(HLSMAX) as u32;

    if sat == 0 {
        let v = ((lum * rmax) / hmax).min(255) as u8;
        return rgb(v, v, v);
    }

    let magic2 = if lum <= hmax / 2 {
        (lum * (hmax + sat) + (hmax / 2)) / hmax
    } else {
        lum + sat - ((lum * sat) + (hmax / 2)) / hmax
    };
    let magic1 = 2 * lum - magic2;

    let r = ((hue_to_rgb(magic1, magic2, hue + hmax / 3) * rmax + (hmax / 2)) / hmax).min(255) as u8;
    let g = ((hue_to_rgb(magic1, magic2, hue) * rmax + (hmax / 2)) / hmax).min(255) as u8;
    let b_hue = (hue + hmax - hmax / 3) % hmax;
    let b = ((hue_to_rgb(magic1, magic2, b_hue) * rmax + (hmax / 2)) / hmax).min(255) as u8;
    rgb(r, g, b)
}

/// NT 5.1 `ChooseColor` dialog state machine (48 basic + 16 custom colors + HSL/RGB picker).
#[derive(Debug, Clone)]
pub struct ChooseColorDialog {
    pub flags: u32,
    pub basic_colors: [ColorRef; 48],
    pub custom_colors: [ColorRef; 16],
    pub current_rgb: ColorRef,
    pub current_hls: HlsColor,
    pub selected_custom_slot: usize,
    pub full_open: bool,
    pub accepted: Option<bool>,
}

impl ChooseColorDialog {
    pub fn new(initial_rgb: ColorRef, custom_colors: [ColorRef; 16], flags: u32) -> Self {
        let start_rgb = if (flags & CC_RGBINIT) != 0 {
            initial_rgb & 0x00FF_FFFF
        } else {
            rgb(0, 0, 0)
        };
        let full_open = (flags & CC_FULLOPEN) != 0 && (flags & CC_PREVENTFULLOPEN) == 0;
        Self {
            flags,
            basic_colors: BASIC_COLORS_48,
            custom_colors,
            current_rgb: start_rgb,
            current_hls: rgb_to_hls(start_rgb),
            selected_custom_slot: 0,
            full_open,
            accepted: None,
        }
    }

    pub fn open_custom_panel(&mut self) -> bool {
        if (self.flags & CC_PREVENTFULLOPEN) != 0 {
            return false;
        }
        self.full_open = true;
        true
    }

    pub fn select_basic_color(&mut self, index: usize) -> bool {
        if index >= 48 {
            return false;
        }
        self.set_rgb(self.basic_colors[index]);
        true
    }

    pub fn select_custom_color(&mut self, slot: usize) -> bool {
        if slot >= 16 {
            return false;
        }
        self.selected_custom_slot = slot;
        self.set_rgb(self.custom_colors[slot]);
        true
    }

    pub fn set_rgb(&mut self, color: ColorRef) {
        self.current_rgb = color & 0x00FF_FFFF;
        self.current_hls = rgb_to_hls(self.current_rgb);
    }

    pub fn set_hls(&mut self, hls: HlsColor) {
        self.current_hls = HlsColor {
            hue: hls.hue.min(HLSMAX - 1),
            lum: hls.lum.min(HLSMAX),
            sat: hls.sat.min(HLSMAX),
        };
        self.current_rgb = hls_to_rgb(self.current_hls);
    }

    pub fn add_to_custom_colors(&mut self) -> usize {
        let slot = self.selected_custom_slot;
        self.custom_colors[slot] = self.current_rgb;
        self.selected_custom_slot = (slot + 1) % 16;
        slot
    }

    pub fn confirm(&mut self) -> ColorRef {
        self.accepted = Some(true);
        self.current_rgb
    }

    pub fn cancel(&mut self) {
        self.accepted = Some(false);
    }
}

// ============================================================================
// FindReplaceDialog (FindText / ReplaceText, find.c / commdlg.h)
// ============================================================================

pub const FR_DOWN: u32 = 0x0000_0001;
pub const FR_WHOLEWORD: u32 = 0x0000_0002;
pub const FR_MATCHCASE: u32 = 0x0000_0004;
pub const FR_FINDNEXT: u32 = 0x0000_0008;
pub const FR_REPLACE: u32 = 0x0000_0010;
pub const FR_REPLACEALL: u32 = 0x0000_0020;
pub const FR_DIALOGTERM: u32 = 0x0000_0040;
pub const FR_SHOWHELP: u32 = 0x0000_0080;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FindReplaceMode {
    Find,
    Replace,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextMatch {
    pub start: usize,
    pub end: usize,
}

/// NT 5.1 `FindText` / `ReplaceText` modeless dialog state machine (`find.c`).
#[derive(Debug, Clone)]
pub struct FindReplaceDialog {
    pub mode: FindReplaceMode,
    pub flags: u32,
    pub find_what: String,
    pub replace_with: String,
    pub open: bool,
}

impl FindReplaceDialog {
    pub fn find_text(initial_find: impl Into<String>, flags: u32) -> Self {
        Self {
            mode: FindReplaceMode::Find,
            flags,
            find_what: initial_find.into(),
            replace_with: String::new(),
            open: true,
        }
    }

    pub fn replace_text(
        initial_find: impl Into<String>,
        initial_replace: impl Into<String>,
        flags: u32,
    ) -> Self {
        Self {
            mode: FindReplaceMode::Replace,
            flags: flags | FR_DOWN,
            find_what: initial_find.into(),
            replace_with: initial_replace.into(),
            open: true,
        }
    }

    pub fn set_flag(&mut self, flag: u32, enabled: bool) {
        if enabled {
            self.flags |= flag;
        } else {
            self.flags &= !flag;
        }
    }

    fn is_word_char(b: u8) -> bool {
        b.is_ascii_alphanumeric() || b == b'_'
    }

    fn matches_at(&self, haystack: &[u8], needle: &[u8], pos: usize) -> bool {
        if pos + needle.len() > haystack.len() {
            return false;
        }
        let match_case = (self.flags & FR_MATCHCASE) != 0;
        for i in 0..needle.len() {
            let h = haystack[pos + i];
            let n = needle[i];
            if match_case {
                if h != n {
                    return false;
                }
            } else if !h.eq_ignore_ascii_case(&n) {
                return false;
            }
        }
        if (self.flags & FR_WHOLEWORD) != 0 {
            let left_ok = pos == 0 || !Self::is_word_char(haystack[pos - 1]);
            let right_pos = pos + needle.len();
            let right_ok = right_pos == haystack.len() || !Self::is_word_char(haystack[right_pos]);
            if !left_ok || !right_ok {
                return false;
            }
        }
        true
    }

    /// Executes `FR_FINDNEXT` starting at byte offset `cursor` (forward when `FR_DOWN`, backward otherwise).
    pub fn find_next_in(&mut self, haystack: &str, cursor: usize) -> Option<TextMatch> {
        self.flags = (self.flags & !(FR_REPLACE | FR_REPLACEALL | FR_DIALOGTERM)) | FR_FINDNEXT;
        if self.find_what.is_empty() {
            return None;
        }
        let hb = haystack.as_bytes();
        let nb = self.find_what.as_bytes();
        if nb.len() > hb.len() {
            return None;
        }
        if (self.flags & FR_DOWN) != 0 {
            let start = cursor.min(hb.len());
            for pos in start..=hb.len() - nb.len() {
                if self.matches_at(hb, nb, pos) {
                    return Some(TextMatch {
                        start: pos,
                        end: pos + nb.len(),
                    });
                }
            }
        } else {
            let limit = cursor.min(hb.len());
            if limit >= nb.len() {
                let mut pos = limit - nb.len();
                loop {
                    if self.matches_at(hb, nb, pos) {
                        return Some(TextMatch {
                            start: pos,
                            end: pos + nb.len(),
                        });
                    }
                    if pos == 0 {
                        break;
                    }
                    pos -= 1;
                }
            }
        }
        None
    }

    /// Executes `FR_REPLACE` on the first match at or after `cursor`.
    pub fn replace_one_in(&mut self, haystack: &mut String, cursor: usize) -> Option<TextMatch> {
        self.flags = (self.flags & !(FR_FINDNEXT | FR_REPLACEALL | FR_DIALOGTERM)) | FR_REPLACE;
        let saved_down = (self.flags & FR_DOWN) != 0;
        self.flags |= FR_DOWN;
        let found = self.find_next_in(haystack, cursor);
        if !saved_down {
            self.flags &= !FR_DOWN;
        }
        self.flags = (self.flags & !FR_FINDNEXT) | FR_REPLACE;
        if let Some(m) = found {
            haystack.replace_range(m.start..m.end, &self.replace_with);
            Some(TextMatch {
                start: m.start,
                end: m.start + self.replace_with.len(),
            })
        } else {
            None
        }
    }

    /// Executes `FR_REPLACEALL`, returning the number of replacements performed.
    pub fn replace_all_in(&mut self, haystack: &mut String) -> usize {
        self.flags = (self.flags & !(FR_FINDNEXT | FR_REPLACE | FR_DIALOGTERM)) | FR_REPLACEALL;
        if self.find_what.is_empty() {
            return 0;
        }
        let mut count = 0usize;
        let mut cursor = 0usize;
        while let Some(m) = self.replace_one_in(haystack, cursor) {
            count += 1;
            cursor = m.end;
            if cursor > haystack.len() {
                break;
            }
        }
        self.flags = (self.flags & !FR_REPLACE) | FR_REPLACEALL;
        count
    }

    /// Closes the dialog and sets `FR_DIALOGTERM`.
    pub fn close(&mut self) {
        self.open = false;
        self.flags = (self.flags & !(FR_FINDNEXT | FR_REPLACE | FR_REPLACEALL)) | FR_DIALOGTERM;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_save_dialog_places_bar_and_filter_parsing() {
        let raw_filter = "Text Files (*.txt)\0*.txt\0Source Files (*.c;*.h)\0*.c;*.h\0All Files (*.*)\0*.*\0\0";
        let filters = parse_file_filter(raw_filter);
        assert_eq!(filters.len(), 3);
        assert_eq!(filters[0].description, "Text Files (*.txt)");
        assert_eq!(filters[0].patterns, vec!["*.txt"]);
        assert!(filters[0].matches("README.TXT"));
        assert!(!filters[0].matches("main.rs"));
        assert!(filters[1].matches("header.h"));
        assert!(filters[2].matches("anything.bin"));

        let mut dlg = OpenSaveFileDialog::get_open_file_name(
            "Open",
            raw_filter,
            "C:\\Work",
            OFN_EXPLORER | OFN_FILEMUSTEXIST,
        );
        assert_eq!(dlg.places_bar.len(), 5);
        assert_eq!(dlg.places_bar[0].label, "My Recent Documents");
        assert_eq!(dlg.places_bar[1].label, "Desktop");
        assert_eq!(dlg.places_bar[2].label, "My Documents");
        assert_eq!(dlg.places_bar[3].label, "My Computer");
        assert_eq!(dlg.places_bar[4].label, "My Network Places");

        assert!(dlg.select_place(2));
        assert_eq!(dlg.current_dir, "C:\\Documents and Settings\\User\\My Documents");

        dlg.set_directory_entries(vec![
            FileDialogEntry {
                name: "notes.txt".to_string(),
                is_dir: false,
                is_readonly: false,
                is_hidden: false,
            },
            FileDialogEntry {
                name: "photo.bmp".to_string(),
                is_dir: false,
                is_readonly: false,
                is_hidden: false,
            },
        ]);
        // Filter 0 (*.txt) shows only notes.txt
        assert_eq!(dlg.visible_entries().len(), 1);
        assert_eq!(dlg.visible_entries()[0].name, "notes.txt");

        // Missing file fails OFN_FILEMUSTEXIST
        dlg.set_file_name_input("missing.txt");
        assert!(matches!(
            dlg.confirm(false),
            FileDialogOutcome::ErrorFileNotFound(_)
        ));

        // Existing file succeeds
        dlg.select_file("notes.txt", false);
        assert!(matches!(
            dlg.confirm(false),
            FileDialogOutcome::Accepted { .. }
        ));
    }

    #[test]
    fn save_dialog_overwrite_prompt_and_def_ext() {
        let mut save = OpenSaveFileDialog::get_save_file_name(
            "Save As",
            "Text Files (*.txt)\0*.txt\0\0",
            "C:\\Docs",
            Some("txt"),
            OFN_OVERWRITEPROMPT,
        );
        save.set_directory_entries(vec![FileDialogEntry {
            name: "draft.txt".to_string(),
            is_dir: false,
            is_readonly: false,
            is_hidden: false,
        }]);
        save.set_file_name_input("draft");
        assert_eq!(
            save.confirm(false),
            FileDialogOutcome::NeedsOverwriteConfirmation("draft.txt".to_string())
        );
        match save.confirm(true) {
            FileDialogOutcome::Accepted { files, flags, .. } => {
                assert_eq!(files, vec!["C:\\Docs\\draft.txt"]);
                assert_eq!(flags & OFN_EXTENSIONDIFFERENT, 0);
            }
            other => panic!("unexpected outcome: {:?}", other),
        }
    }

    #[test]
    fn choose_font_dialog_filters_and_limits() {
        let mut cf = ChooseFontDialog::new(
            CF_SCREENFONTS | CF_FIXEDPITCHONLY | CF_TTONLY | CF_LIMITSIZE | CF_EFFECTS | CF_FORCEFONTEXIST,
        );
        cf.size_min = 8;
        cf.size_max = 24;
        let filtered = cf.filtered_fonts();
        assert!(filtered.iter().all(|f| f.is_fixed_pitch && f.is_truetype));
        assert!(!cf.select_face("Arial"));
        assert!(cf.select_face("Courier New"));
        assert!(!cf.set_point_size(36));
        assert!(cf.set_point_size(12));
        cf.set_style(FontStyle::BoldItalic);
        assert!(cf.set_effects(true, false, rgb(0, 0, 128)));
        let res = cf.confirm();
        assert_eq!(res.log_font.face_name, "Courier New");
        assert_eq!(res.log_font.weight, FW_BOLD);
        assert!(res.log_font.italic);
        assert!(res.log_font.underline);
        assert_eq!(res.point_size_tenths, 120);
    }

    #[test]
    fn choose_color_48_basic_16_custom_and_hls_roundtrip() {
        // Pure red -> Hue 0, Lum 120, Sat 240
        let red = rgb(255, 0, 0);
        let red_hls = rgb_to_hls(red);
        assert_eq!(red_hls, HlsColor { hue: 0, lum: 120, sat: 240 });
        assert_eq!(hls_to_rgb(red_hls), red);

        // Pure green -> Hue 80, Lum 120, Sat 240
        let green = rgb(0, 255, 0);
        let green_hls = rgb_to_hls(green);
        assert_eq!(green_hls, HlsColor { hue: 80, lum: 120, sat: 240 });
        assert_eq!(hls_to_rgb(green_hls), green);

        // Pure blue -> Hue 160, Lum 120, Sat 240
        let blue = rgb(0, 0, 255);
        let blue_hls = rgb_to_hls(blue);
        assert_eq!(blue_hls, HlsColor { hue: 160, lum: 120, sat: 240 });
        assert_eq!(hls_to_rgb(blue_hls), blue);

        // Gray -> Sat 0, Hue UNDEFINED (160)
        let gray = rgb(128, 128, 128);
        let gray_hls = rgb_to_hls(gray);
        assert_eq!(gray_hls.sat, 0);
        assert_eq!(gray_hls.hue, HLS_UNDEFINED);

        let mut dlg = ChooseColorDialog::new(red, [0x00FF_FFFF; 16], CC_RGBINIT | CC_FULLOPEN);
        assert_eq!(dlg.basic_colors.len(), 48);
        assert_eq!(dlg.custom_colors.len(), 16);
        assert!(dlg.full_open);

        assert!(dlg.select_basic_color(8)); // 0x0000FF = pure red
        assert_eq!(dlg.current_rgb, rgb(255, 0, 0));
        let slot0 = dlg.add_to_custom_colors();
        assert_eq!(slot0, 0);
        assert_eq!(dlg.custom_colors[0], rgb(255, 0, 0));
        assert_eq!(dlg.selected_custom_slot, 1);

        dlg.set_hls(HlsColor { hue: 80, lum: 120, sat: 240 });
        assert_eq!(dlg.confirm(), rgb(0, 255, 0));
    }

    #[test]
    fn find_replace_dialog_forward_backward_wholeword_and_replace_all() {
        let mut fr = FindReplaceDialog::find_text("cat", FR_DOWN | FR_WHOLEWORD);
        let text = "The catalog has a Cat and a cat.";
        let m1 = fr.find_next_in(text, 0).unwrap();
        assert_eq!(&text[m1.start..m1.end], "Cat");

        // Enable case-sensitive search
        fr.set_flag(FR_MATCHCASE, true);
        let m2 = fr.find_next_in(text, 0).unwrap();
        assert_eq!(&text[m2.start..m2.end], "cat");
        assert_eq!(m2.start, 28);

        // Search upward from end
        fr.set_flag(FR_DOWN, false);
        fr.set_flag(FR_MATCHCASE, false);
        let m_up = fr.find_next_in(text, 27).unwrap();
        assert_eq!(&text[m_up.start..m_up.end], "Cat");

        let mut rep = FindReplaceDialog::replace_text("foo", "bar", FR_WHOLEWORD);
        let mut doc = "foo foobar foo FOO".to_string();
        let count = rep.replace_all_in(&mut doc);
        assert_eq!(count, 3);
        assert_eq!(doc, "bar foobar bar bar");
        rep.close();
        assert!(!rep.open);
        assert_ne!(rep.flags & FR_DIALOGTERM, 0);
    }
}
