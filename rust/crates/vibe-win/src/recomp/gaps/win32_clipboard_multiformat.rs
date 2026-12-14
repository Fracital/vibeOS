//! Unified Win32 Multi-Format Clipboard Subsystem (`user32.dll` + `ole32.dll` + `shell32.dll`).
//!
//! Provides complete Win32 clipboard parity across:
//! - Standard predefined formats (`CF_TEXT`, `CF_BITMAP`, `CF_OEMTEXT`, `CF_DIB`, `CF_UNICODETEXT`,
//!   `CF_HDROP`, `CF_LOCALE`, `CF_DIBV5`, and display/private/GDI ranges)
//! - Dynamic registered formats (`0xC000..=0xFFFF`) via `RegisterClipboardFormatW/A` and
//!   `GetClipboardFormatNameW/A` (case-insensitive atom table semantics, including
//!   `"Rich Text Format"` and `"HTML Format"`)
//! - Enumeration and inspection (`EnumClipboardFormats`, `CountClipboardFormats`,
//!   `GetPriorityClipboardFormat`, `GetClipboardSequenceNumber`, `GetClipboardOwner`,
//!   `GetOpenClipboardWindow`, `IsClipboardFormatAvailable`)
//! - On-demand format synthesis:
//!   - `CF_UNICODETEXT` <-> `CF_TEXT` (CP1252) <-> `CF_OEMTEXT` (CP437) with NUL termination
//!   - `CF_DIB` (`BITMAPINFOHEADER`) <-> `CF_DIBV5` (`BITMAPV5HEADER`) <-> `CF_BITMAP`
//!   - `CF_HDROP` (20-byte `DROPFILES` header + double-NUL UTF-16LE or CP1252 path list) with
//!     `DragQueryFileW` and `DragQueryPoint` helpers
//!   - `CF_RTF` (`"Rich Text Format"`) with plain-text fallback extraction and `CF_HTML`
//!     (`"HTML Format"`) framing
//! - Delayed rendering (`SetClipboardData(fmt, None)` emitting `WM_RENDERFORMAT` on demand and
//!   `WM_RENDERALLFORMATS` on owner destruction)
//! - Listener notifications (`AddClipboardFormatListener` / `RemoveClipboardFormatListener` emitting
//!   `WM_CLIPBOARDUPDATE`) and legacy viewer chain (`SetClipboardViewer` / `ChangeClipboardChain`
//!   emitting `WM_DRAWCLIPBOARD` and `WM_CHANGECBCHAIN`)
//! - Shared backing store bridged to `OleSetClipboard`, `OleGetClipboard`, `OleFlushClipboard`,
//!   and `OleIsCurrentClipboard`
//! - Authentic ClipBook Viewer (`clipbrd.exe`) `RecompDialogSpec` / `RecompMenuItem` specs and
//!   state machine.

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::ole32_hot::com_runtime::{
    ClipboardDataObject, ComObjectId, HResult, CLIPBRD_E_CANT_OPEN, E_INVALIDARG, S_FALSE, S_OK,
};
use crate::recomp::{DialogBaseUnits, RecompControlSpec, RecompDialogSpec, RecompMenuItem};

// ============================================================================
// Standard Win32 Clipboard Format Constants (winuser.h)
// ============================================================================

pub const CF_TEXT: u32 = 1;
pub const CF_BITMAP: u32 = 2;
pub const CF_METAFILEPICT: u32 = 3;
pub const CF_SYLK: u32 = 4;
pub const CF_DIF: u32 = 5;
pub const CF_TIFF: u32 = 6;
pub const CF_OEMTEXT: u32 = 7;
pub const CF_DIB: u32 = 8;
pub const CF_PALETTE: u32 = 9;
pub const CF_PENDATA: u32 = 10;
pub const CF_RIFF: u32 = 11;
pub const CF_WAVE: u32 = 12;
pub const CF_UNICODETEXT: u32 = 13;
pub const CF_ENHMETAFILE: u32 = 14;
pub const CF_HDROP: u32 = 15;
pub const CF_LOCALE: u32 = 16;
pub const CF_DIBV5: u32 = 17;

pub const CF_OWNERDISPLAY: u32 = 0x0080;
pub const CF_DSPTEXT: u32 = 0x0081;
pub const CF_DSPBITMAP: u32 = 0x0082;
pub const CF_DSPMETAFILEPICT: u32 = 0x0083;
pub const CF_DSPENHMETAFILE: u32 = 0x008E;

pub const CF_PRIVATEFIRST: u32 = 0x0200;
pub const CF_PRIVATELAST: u32 = 0x02FF;
pub const CF_GDIOBJFIRST: u32 = 0x0300;
pub const CF_GDIOBJLAST: u32 = 0x03FF;

/// Registered clipboard format atom range (`0xC000..=0xFFFF`).
pub const REGISTERED_FORMAT_MIN: u32 = 0xC000;
pub const REGISTERED_FORMAT_MAX: u32 = 0xFFFF;

/// Well-known registered clipboard format names.
pub const FORMAT_NAME_RTF: &str = "Rich Text Format";
pub const FORMAT_NAME_HTML: &str = "HTML Format";
pub const FORMAT_NAME_PREFERRED_DROPEFFECT: &str = "Preferred DropEffect";
pub const FORMAT_NAME_FILENAME_W: &str = "FileNameW";
pub const FORMAT_NAME_FILENAME_A: &str = "FileName";

/// Default pre-registered IDs assigned when a fresh `Win32Clipboard` is created.
pub const CF_RTF_DEFAULT: u32 = 0xC000;
pub const CF_HTML_DEFAULT: u32 = 0xC001;

// ============================================================================
// Win32 Clipboard Messages, Errors, and OLE HRESULTs
// ============================================================================

pub const WM_COMMAND: u32 = 0x0111;
pub const WM_RENDERFORMAT: u32 = 0x0305;
pub const WM_RENDERALLFORMATS: u32 = 0x0306;
pub const WM_DESTROYCLIPBOARD: u32 = 0x0307;
pub const WM_DRAWCLIPBOARD: u32 = 0x0308;
pub const WM_PAINTCLIPBOARD: u32 = 0x0309;
pub const WM_VSCROLLCLIPBOARD: u32 = 0x030A;
pub const WM_SIZECLIPBOARD: u32 = 0x030B;
pub const WM_ASKCBFORMATNAME: u32 = 0x030C;
pub const WM_CHANGECBCHAIN: u32 = 0x030D;
pub const WM_HSCROLLCLIPBOARD: u32 = 0x030E;
pub const WM_CLIPBOARDUPDATE: u32 = 0x031D;

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_ACCESS_DENIED: u32 = 5;
pub const ERROR_NOT_ENOUGH_MEMORY: u32 = 8;
pub const ERROR_INVALID_DATA: u32 = 13;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
pub const ERROR_NOT_FOUND: u32 = 1168;
pub const ERROR_INVALID_WINDOW_HANDLE: u32 = 1400;
pub const ERROR_CLIPBOARD_NOT_OPEN: u32 = 1418;

pub const CLIPBRD_E_CANT_EMPTY: HResult = 0x8004_01D1_u32 as i32;
pub const CLIPBRD_E_CANT_SET: HResult = 0x8004_01D2_u32 as i32;
pub const CLIPBRD_E_BAD_DATA: HResult = 0x8004_01D3_u32 as i32;
pub const CLIPBRD_E_CANT_CLOSE: HResult = 0x8004_01D4_u32 as i32;

/// Internal synthetic owner HWND used by OLE clipboard operations (`OleSetClipboard`).
pub const OLE_CLIPBOARD_OWNER_HWND: u32 = 0xFFFF_01E0;

// ============================================================================
// GDI / DIB / DROPFILES Constants
// ============================================================================

pub const BI_RGB: u32 = 0;
pub const BI_BITFIELDS: u32 = 3;
pub const LCS_SRGB: u32 = 0x7352_4742; // 'sRGB'
pub const LCS_GM_IMAGES: u32 = 4;

pub const BITMAPINFOHEADER_SIZE: usize = 40;
pub const BITMAPV5HEADER_SIZE: usize = 124;
pub const DROPFILES_HEADER_SIZE: usize = 20;

/// Sentinel index passed to `DragQueryFileW` to query the dropped file count.
pub const DRAG_QUERY_FILE_COUNT: u32 = 0xFFFF_FFFF;

/// Magic header for serialized `CF_BITMAP` payloads stored in the clipboard store.
const CF_BITMAP_MAGIC: &[u8; 4] = b"VBM1";

// ============================================================================
// Error & Message Types
// ============================================================================

/// Structured Win32 clipboard error carrying the Win32 `GetLastError()` code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClipboardError {
    NotOpen,
    AlreadyOpenByOther { opener: u32 },
    InvalidParameter(&'static str),
    InvalidWindowHandle(u32),
    FormatNotAvailable(u32),
    DelayedRenderPending { owner: u32, format: u32 },
    AtomTableFull,
    MalformedData(&'static str),
}

impl ClipboardError {
    /// Return the corresponding Win32 `GetLastError()` status code.
    pub const fn win32_error(&self) -> u32 {
        match self {
            Self::NotOpen => ERROR_CLIPBOARD_NOT_OPEN,
            Self::AlreadyOpenByOther { .. } => ERROR_ACCESS_DENIED,
            Self::InvalidParameter(_) => ERROR_INVALID_PARAMETER,
            Self::InvalidWindowHandle(_) => ERROR_INVALID_WINDOW_HANDLE,
            Self::FormatNotAvailable(_) => ERROR_NOT_FOUND,
            Self::DelayedRenderPending { .. } => ERROR_NOT_FOUND,
            Self::AtomTableFull => ERROR_NOT_ENOUGH_MEMORY,
            Self::MalformedData(_) => ERROR_INVALID_DATA,
        }
    }
}

/// Queued Win32 message generated by clipboard state transitions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ClipboardMessage {
    pub hwnd: u32,
    pub msg: u32,
    pub wparam: usize,
    pub lparam: isize,
}

// ============================================================================
// Codepage Conversion Tables: CP1252 (ANSI) and CP437 (OEM)
// ============================================================================

/// Windows-1252 (`0x80..=0x9F`) mapping table.
/// Bytes `0x00..=0x7F` and `0xA0..=0xFF` map 1:1 to Unicode code points `U+0000..=U+00FF`.
const CP1252_80_9F: [char; 32] = [
    '\u{20AC}', '\u{0081}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{008D}', '\u{017D}', '\u{008F}',
    '\u{0090}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{009D}', '\u{017E}', '\u{0178}',
];

/// IBM PC CP437 (`0x80..=0xFF`) OEM codepage mapping table.
const CP437_80_FF: [char; 128] = [
    // 0x80..0x8F
    '\u{00C7}', '\u{00FC}', '\u{00E9}', '\u{00E2}', '\u{00E4}', '\u{00E0}', '\u{00E5}', '\u{00E7}',
    '\u{00EA}', '\u{00EB}', '\u{00E8}', '\u{00EF}', '\u{00EE}', '\u{00EC}', '\u{00C4}', '\u{00C5}',
    // 0x90..0x9F
    '\u{00C9}', '\u{00E6}', '\u{00C6}', '\u{00F4}', '\u{00F6}', '\u{00F2}', '\u{00FB}', '\u{00F9}',
    '\u{00FF}', '\u{00D6}', '\u{00DC}', '\u{00A2}', '\u{00A3}', '\u{00A5}', '\u{20A7}', '\u{0192}',
    // 0xA0..0xAF
    '\u{00E1}', '\u{00ED}', '\u{00F3}', '\u{00FA}', '\u{00F1}', '\u{00D1}', '\u{00AA}', '\u{00BA}',
    '\u{00BF}', '\u{2310}', '\u{00AC}', '\u{00BD}', '\u{00BC}', '\u{00A1}', '\u{00AB}', '\u{00BB}',
    // 0xB0..0xBF
    '\u{2591}', '\u{2592}', '\u{2593}', '\u{2502}', '\u{2524}', '\u{2561}', '\u{2562}', '\u{2556}',
    '\u{2555}', '\u{2563}', '\u{2551}', '\u{2557}', '\u{255D}', '\u{255C}', '\u{255B}', '\u{2510}',
    // 0xC0..0xCF
    '\u{2514}', '\u{2534}', '\u{252C}', '\u{251C}', '\u{2500}', '\u{253C}', '\u{255E}', '\u{255F}',
    '\u{255A}', '\u{2554}', '\u{2569}', '\u{2566}', '\u{2560}', '\u{2550}', '\u{256C}', '\u{2567}',
    // 0xD0..0xDF
    '\u{2568}', '\u{2564}', '\u{2565}', '\u{2559}', '\u{2558}', '\u{2552}', '\u{2553}', '\u{256B}',
    '\u{256A}', '\u{2518}', '\u{250C}', '\u{2588}', '\u{2584}', '\u{258C}', '\u{2590}', '\u{2580}',
    // 0xE0..0xEF
    '\u{03B1}', '\u{00DF}', '\u{0393}', '\u{03C0}', '\u{03A3}', '\u{03C3}', '\u{00B5}', '\u{03C4}',
    '\u{03A6}', '\u{0398}', '\u{03A9}', '\u{03B4}', '\u{221E}', '\u{03C6}', '\u{03B5}', '\u{2229}',
    // 0xF0..0xFF
    '\u{2261}', '\u{00B1}', '\u{2265}', '\u{2264}', '\u{2320}', '\u{2321}', '\u{00F7}', '\u{2248}',
    '\u{00B0}', '\u{2219}', '\u{00B7}', '\u{221A}', '\u{207F}', '\u{00B2}', '\u{25A0}', '\u{00A0}',
];

/// Decode a single CP1252 byte to a Unicode scalar value.
pub const fn cp1252_byte_to_char(b: u8) -> char {
    if b >= 0x80 && b <= 0x9F {
        CP1252_80_9F[(b - 0x80) as usize]
    } else {
        b as char
    }
}

/// Encode a Unicode scalar value to a CP1252 byte, falling back to `b'?'`.
pub fn char_to_cp1252_byte(c: char) -> u8 {
    let cp = c as u32;
    if cp <= 0x7F || (0xA0..=0xFF).contains(&cp) {
        return cp as u8;
    }
    for (idx, &mapped) in CP1252_80_9F.iter().enumerate() {
        if mapped == c {
            return 0x80 + idx as u8;
        }
    }
    b'?'
}

/// Decode a single CP437 byte to a Unicode scalar value.
pub const fn cp437_byte_to_char(b: u8) -> char {
    if b < 0x80 {
        b as char
    } else {
        CP437_80_FF[(b - 0x80) as usize]
    }
}

/// Encode a Unicode scalar value to a CP437 byte, falling back to `b'?'`.
pub fn char_to_cp437_byte(c: char) -> u8 {
    let cp = c as u32;
    if cp < 0x80 {
        return cp as u8;
    }
    for (idx, &mapped) in CP437_80_FF.iter().enumerate() {
        if mapped == c {
            return 0x80 + idx as u8;
        }
    }
    b'?'
}

/// Encode a Rust string as NUL-terminated UTF-16LE (`CF_UNICODETEXT`).
pub fn encode_utf16le_nul(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity((s.len() + 1) * 2);
    for unit in s.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

/// Decode a NUL-terminated UTF-16LE buffer (`CF_UNICODETEXT`) to a Rust string.
pub fn decode_utf16le_nul(bytes: &[u8]) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.chunks_exact(2) {
        let unit = u16::from_le_bytes([chunk[0], chunk[1]]);
        if unit == 0 {
            break;
        }
        units.push(unit);
    }
    String::from_utf16_lossy(&units)
}

/// Encode a Rust string as NUL-terminated CP1252 (`CF_TEXT`).
pub fn encode_cp1252_nul(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() + 1);
    for c in s.chars() {
        out.push(char_to_cp1252_byte(c));
    }
    out.push(0);
    out
}

/// Decode a NUL-terminated CP1252 buffer (`CF_TEXT`) to a Rust string.
pub fn decode_cp1252_nul(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        if b == 0 {
            break;
        }
        out.push(cp1252_byte_to_char(b));
    }
    out
}

/// Encode a Rust string as NUL-terminated CP437 (`CF_OEMTEXT`).
pub fn encode_cp437_nul(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() + 1);
    for c in s.chars() {
        out.push(char_to_cp437_byte(c));
    }
    out.push(0);
    out
}

/// Decode a NUL-terminated CP437 buffer (`CF_OEMTEXT`) to a Rust string.
pub fn decode_cp437_nul(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        if b == 0 {
            break;
        }
        out.push(cp437_byte_to_char(b));
    }
    out
}

// ============================================================================
// Binary DIB (`BITMAPINFOHEADER`), DIBV5 (`BITMAPV5HEADER`), and `CF_BITMAP`
// ============================================================================

/// Win32 `BITMAPINFOHEADER` (40 bytes, little-endian).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BitmapInfoHeader {
    pub bi_size: u32,
    pub bi_width: i32,
    pub bi_height: i32,
    pub bi_planes: u16,
    pub bi_bit_count: u16,
    pub bi_compression: u32,
    pub bi_size_image: u32,
    pub bi_x_pels_per_meter: i32,
    pub bi_y_pels_per_meter: i32,
    pub bi_clr_used: u32,
    pub bi_clr_important: u32,
}

impl BitmapInfoHeader {
    pub fn to_bytes(self) -> [u8; BITMAPINFOHEADER_SIZE] {
        let mut buf = [0u8; BITMAPINFOHEADER_SIZE];
        buf[0..4].copy_from_slice(&self.bi_size.to_le_bytes());
        buf[4..8].copy_from_slice(&self.bi_width.to_le_bytes());
        buf[8..12].copy_from_slice(&self.bi_height.to_le_bytes());
        buf[12..14].copy_from_slice(&self.bi_planes.to_le_bytes());
        buf[14..16].copy_from_slice(&self.bi_bit_count.to_le_bytes());
        buf[16..20].copy_from_slice(&self.bi_compression.to_le_bytes());
        buf[20..24].copy_from_slice(&self.bi_size_image.to_le_bytes());
        buf[24..28].copy_from_slice(&self.bi_x_pels_per_meter.to_le_bytes());
        buf[28..32].copy_from_slice(&self.bi_y_pels_per_meter.to_le_bytes());
        buf[32..36].copy_from_slice(&self.bi_clr_used.to_le_bytes());
        buf[36..40].copy_from_slice(&self.bi_clr_important.to_le_bytes());
        buf
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, ClipboardError> {
        if bytes.len() < BITMAPINFOHEADER_SIZE {
            return Err(ClipboardError::MalformedData("BITMAPINFOHEADER truncated"));
        }
        let bi_size = read_u32_le(bytes, 0);
        if (bi_size as usize) < BITMAPINFOHEADER_SIZE {
            return Err(ClipboardError::MalformedData("invalid biSize"));
        }
        Ok(Self {
            bi_size,
            bi_width: read_i32_le(bytes, 4),
            bi_height: read_i32_le(bytes, 8),
            bi_planes: read_u16_le(bytes, 12),
            bi_bit_count: read_u16_le(bytes, 14),
            bi_compression: read_u32_le(bytes, 16),
            bi_size_image: read_u32_le(bytes, 20),
            bi_x_pels_per_meter: read_i32_le(bytes, 24),
            bi_y_pels_per_meter: read_i32_le(bytes, 28),
            bi_clr_used: read_u32_le(bytes, 32),
            bi_clr_important: read_u32_le(bytes, 36),
        })
    }
}

/// Win32 `BITMAPV5HEADER` (124 bytes, little-endian).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BitmapV5Header {
    pub info: BitmapInfoHeader,
    pub b_v5_red_mask: u32,
    pub b_v5_green_mask: u32,
    pub b_v5_blue_mask: u32,
    pub b_v5_alpha_mask: u32,
    pub b_v5_cs_type: u32,
    pub b_v5_endpoints: [u8; 36],
    pub b_v5_gamma_red: u32,
    pub b_v5_gamma_green: u32,
    pub b_v5_gamma_blue: u32,
    pub b_v5_intent: u32,
    pub b_v5_profile_data: u32,
    pub b_v5_profile_size: u32,
    pub b_v5_reserved: u32,
}

impl BitmapV5Header {
    pub fn to_bytes(self) -> [u8; BITMAPV5HEADER_SIZE] {
        let mut buf = [0u8; BITMAPV5HEADER_SIZE];
        let mut info = self.info;
        info.bi_size = BITMAPV5HEADER_SIZE as u32;
        buf[0..40].copy_from_slice(&info.to_bytes());
        buf[40..44].copy_from_slice(&self.b_v5_red_mask.to_le_bytes());
        buf[44..48].copy_from_slice(&self.b_v5_green_mask.to_le_bytes());
        buf[48..52].copy_from_slice(&self.b_v5_blue_mask.to_le_bytes());
        buf[52..56].copy_from_slice(&self.b_v5_alpha_mask.to_le_bytes());
        buf[56..60].copy_from_slice(&self.b_v5_cs_type.to_le_bytes());
        buf[60..96].copy_from_slice(&self.b_v5_endpoints);
        buf[96..100].copy_from_slice(&self.b_v5_gamma_red.to_le_bytes());
        buf[100..104].copy_from_slice(&self.b_v5_gamma_green.to_le_bytes());
        buf[104..108].copy_from_slice(&self.b_v5_gamma_blue.to_le_bytes());
        buf[108..112].copy_from_slice(&self.b_v5_intent.to_le_bytes());
        buf[112..116].copy_from_slice(&self.b_v5_profile_data.to_le_bytes());
        buf[116..120].copy_from_slice(&self.b_v5_profile_size.to_le_bytes());
        buf[120..124].copy_from_slice(&self.b_v5_reserved.to_le_bytes());
        buf
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, ClipboardError> {
        if bytes.len() < BITMAPV5HEADER_SIZE {
            return Err(ClipboardError::MalformedData("BITMAPV5HEADER truncated"));
        }
        let info = BitmapInfoHeader::from_bytes(bytes)?;
        if (info.bi_size as usize) < BITMAPV5HEADER_SIZE {
            return Err(ClipboardError::MalformedData("invalid bV5Size"));
        }
        let mut endpoints = [0u8; 36];
        endpoints.copy_from_slice(&bytes[60..96]);
        Ok(Self {
            info,
            b_v5_red_mask: read_u32_le(bytes, 40),
            b_v5_green_mask: read_u32_le(bytes, 44),
            b_v5_blue_mask: read_u32_le(bytes, 48),
            b_v5_alpha_mask: read_u32_le(bytes, 52),
            b_v5_cs_type: read_u32_le(bytes, 56),
            b_v5_endpoints: endpoints,
            b_v5_gamma_red: read_u32_le(bytes, 96),
            b_v5_gamma_green: read_u32_le(bytes, 100),
            b_v5_gamma_blue: read_u32_le(bytes, 104),
            b_v5_intent: read_u32_le(bytes, 108),
            b_v5_profile_data: read_u32_le(bytes, 112),
            b_v5_profile_size: read_u32_le(bytes, 116),
            b_v5_reserved: read_u32_le(bytes, 120),
        })
    }
}

/// Top-down 32-bit BGRA bitmap representation used for `CF_BITMAP` interchange.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClipboardBitmap {
    pub width: u32,
    pub height: u32,
    /// Top-down 32-bit BGRA pixels (`width * height * 4` bytes).
    pub bgra_pixels: Vec<u8>,
}

impl ClipboardBitmap {
    pub fn new(width: u32, height: u32, bgra_pixels: Vec<u8>) -> Result<Self, ClipboardError> {
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or(ClipboardError::MalformedData("bitmap dimensions overflow"))?;
        if width == 0 || height == 0 || bgra_pixels.len() != expected {
            return Err(ClipboardError::MalformedData("invalid bitmap pixel buffer"));
        }
        Ok(Self {
            width,
            height,
            bgra_pixels,
        })
    }

    /// Serialize to a clipboard `CF_BITMAP` wire payload (`"VBM1"` + width + height + BGRA).
    pub fn to_cf_bitmap_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(12 + self.bgra_pixels.len());
        out.extend_from_slice(CF_BITMAP_MAGIC);
        out.extend_from_slice(&self.width.to_le_bytes());
        out.extend_from_slice(&self.height.to_le_bytes());
        out.extend_from_slice(&self.bgra_pixels);
        out
    }

    /// Parse a serialized `CF_BITMAP` wire payload.
    pub fn from_cf_bitmap_bytes(bytes: &[u8]) -> Result<Self, ClipboardError> {
        if bytes.len() < 12 || &bytes[0..4] != CF_BITMAP_MAGIC {
            return Err(ClipboardError::MalformedData("invalid CF_BITMAP header"));
        }
        let width = read_u32_le(bytes, 4);
        let height = read_u32_le(bytes, 8);
        Self::new(width, height, bytes[12..].to_vec())
    }

    /// Convert to a standard 32-bit `CF_DIB` (`BITMAPINFOHEADER`, `BI_RGB`, bottom-up).
    pub fn to_dib_bytes(&self) -> Vec<u8> {
        let stride = (self.width as usize) * 4;
        let image_size = stride * (self.height as usize);
        let hdr = BitmapInfoHeader {
            bi_size: BITMAPINFOHEADER_SIZE as u32,
            bi_width: self.width as i32,
            bi_height: self.height as i32,
            bi_planes: 1,
            bi_bit_count: 32,
            bi_compression: BI_RGB,
            bi_size_image: image_size as u32,
            bi_x_pels_per_meter: 3780,
            bi_y_pels_per_meter: 3780,
            bi_clr_used: 0,
            bi_clr_important: 0,
        };
        let mut out = Vec::with_capacity(BITMAPINFOHEADER_SIZE + image_size);
        out.extend_from_slice(&hdr.to_bytes());
        for y in (0..self.height as usize).rev() {
            let row_start = y * stride;
            out.extend_from_slice(&self.bgra_pixels[row_start..row_start + stride]);
        }
        out
    }

    /// Convert to a 32-bit `CF_DIBV5` (`BITMAPV5HEADER`, `BI_BITFIELDS` BGRA, `LCS_sRGB`, bottom-up).
    pub fn to_dibv5_bytes(&self) -> Vec<u8> {
        let stride = (self.width as usize) * 4;
        let image_size = stride * (self.height as usize);
        let v5 = BitmapV5Header {
            info: BitmapInfoHeader {
                bi_size: BITMAPV5HEADER_SIZE as u32,
                bi_width: self.width as i32,
                bi_height: self.height as i32,
                bi_planes: 1,
                bi_bit_count: 32,
                bi_compression: BI_BITFIELDS,
                bi_size_image: image_size as u32,
                bi_x_pels_per_meter: 3780,
                bi_y_pels_per_meter: 3780,
                bi_clr_used: 0,
                bi_clr_important: 0,
            },
            b_v5_red_mask: 0x00FF_0000,
            b_v5_green_mask: 0x0000_FF00,
            b_v5_blue_mask: 0x0000_00FF,
            b_v5_alpha_mask: 0xFF00_0000,
            b_v5_cs_type: LCS_SRGB,
            b_v5_endpoints: [0u8; 36],
            b_v5_gamma_red: 0,
            b_v5_gamma_green: 0,
            b_v5_gamma_blue: 0,
            b_v5_intent: LCS_GM_IMAGES,
            b_v5_profile_data: 0,
            b_v5_profile_size: 0,
            b_v5_reserved: 0,
        };
        let mut out = Vec::with_capacity(BITMAPV5HEADER_SIZE + image_size);
        out.extend_from_slice(&v5.to_bytes());
        for y in (0..self.height as usize).rev() {
            let row_start = y * stride;
            out.extend_from_slice(&self.bgra_pixels[row_start..row_start + stride]);
        }
        out
    }

    /// Decode a `CF_DIB` (`BITMAPINFOHEADER`) or `CF_DIBV5` (`BITMAPV5HEADER`) payload
    /// into a top-down 32-bit BGRA `ClipboardBitmap`.
    ///
    /// Supports 8-bit palettized (`BI_RGB`), 16-bit (`BI_RGB` RGB555 and `BI_BITFIELDS`),
    /// 24-bit (`BI_RGB`), and 32-bit (`BI_RGB` and `BI_BITFIELDS` with arbitrary channel masks).
    pub fn from_dib_bytes(bytes: &[u8]) -> Result<Self, ClipboardError> {
        let hdr = BitmapInfoHeader::from_bytes(bytes)?;
        if hdr.bi_width <= 0 || hdr.bi_height == 0 || hdr.bi_planes != 1 {
            return Err(ClipboardError::MalformedData("invalid DIB dimensions"));
        }
        let width = hdr.bi_width as u32;
        let top_down = hdr.bi_height < 0;
        let height = hdr.bi_height.unsigned_abs();
        let bpp = hdr.bi_bit_count;
        if !matches!(bpp, 8 | 16 | 24 | 32) {
            return Err(ClipboardError::MalformedData("unsupported DIB bit depth"));
        }
        if hdr.bi_compression != BI_RGB && hdr.bi_compression != BI_BITFIELDS {
            return Err(ClipboardError::MalformedData("unsupported DIB compression"));
        }
        if hdr.bi_compression == BI_BITFIELDS && !matches!(bpp, 16 | 32) {
            return Err(ClipboardError::MalformedData(
                "BI_BITFIELDS requires 16-bit or 32-bit DIB",
            ));
        }

        let header_size = hdr.bi_size as usize;
        if header_size > bytes.len() {
            return Err(ClipboardError::MalformedData("DIB header exceeds buffer"));
        }

        // For 40-byte BITMAPINFOHEADER with BI_BITFIELDS, 3 DWORD color masks follow the header.
        // For BITMAPV2/V3/V4/V5 (>= 52 bytes), the masks are embedded inside the header itself.
        let extra_masks = if header_size == BITMAPINFOHEADER_SIZE
            && hdr.bi_compression == BI_BITFIELDS
        {
            12usize
        } else {
            0usize
        };

        let masks = if hdr.bi_compression == BI_BITFIELDS {
            let mask_base = if extra_masks > 0 {
                header_size
            } else {
                BITMAPINFOHEADER_SIZE
            };
            if bytes.len() < mask_base + 12 {
                return Err(ClipboardError::MalformedData("DIB bitfield masks truncated"));
            }
            let r_mask = read_u32_le(bytes, mask_base);
            let g_mask = read_u32_le(bytes, mask_base + 4);
            let b_mask = read_u32_le(bytes, mask_base + 8);
            let a_mask = if extra_masks == 0 && header_size >= 56 {
                read_u32_le(bytes, mask_base + 12)
            } else {
                0
            };
            Some((r_mask, g_mask, b_mask, a_mask))
        } else {
            None
        };

        let palette_entries = if bpp == 8 {
            if hdr.bi_clr_used == 0 {
                256usize
            } else {
                hdr.bi_clr_used as usize
            }
        } else {
            hdr.bi_clr_used as usize
        };
        let palette_bytes = palette_entries
            .checked_mul(4)
            .ok_or(ClipboardError::MalformedData("DIB palette size overflow"))?;
        let palette_offset = header_size
            .checked_add(extra_masks)
            .ok_or(ClipboardError::MalformedData("DIB offset overflow"))?;
        let pixel_offset = palette_offset
            .checked_add(palette_bytes)
            .ok_or(ClipboardError::MalformedData("DIB offset overflow"))?;

        let row_bits = (width as usize)
            .checked_mul(bpp as usize)
            .and_then(|v| v.checked_add(31))
            .ok_or(ClipboardError::MalformedData("DIB stride overflow"))?;
        let src_stride = (row_bits / 32)
            .checked_mul(4)
            .ok_or(ClipboardError::MalformedData("DIB stride overflow"))?;
        let required_pixels = src_stride
            .checked_mul(height as usize)
            .ok_or(ClipboardError::MalformedData("DIB pixel size overflow"))?;
        let end_offset = pixel_offset
            .checked_add(required_pixels)
            .ok_or(ClipboardError::MalformedData("DIB buffer size overflow"))?;
        if bytes.len() < end_offset {
            return Err(ClipboardError::MalformedData("DIB pixel buffer truncated"));
        }

        let dst_len = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or(ClipboardError::MalformedData("bitmap dimensions overflow"))?;

        let palette = &bytes[palette_offset..pixel_offset];
        let pixels = &bytes[pixel_offset..end_offset];
        let mut bgra = vec![0u8; dst_len];
        for dst_y in 0..(height as usize) {
            let src_y = if top_down {
                dst_y
            } else {
                (height as usize) - 1 - dst_y
            };
            let src_row = &pixels[src_y * src_stride..(src_y + 1) * src_stride];
            let dst_row =
                &mut bgra[dst_y * (width as usize) * 4..(dst_y + 1) * (width as usize) * 4];
            match bpp {
                32 => {
                    if let Some((r_mask, g_mask, b_mask, a_mask)) = masks {
                        if r_mask == 0x00FF_0000
                            && g_mask == 0x0000_FF00
                            && b_mask == 0x0000_00FF
                            && a_mask == 0xFF00_0000
                        {
                            dst_row.copy_from_slice(&src_row[..(width as usize) * 4]);
                        } else {
                            for x in 0..(width as usize) {
                                let px = read_u32_le(src_row, x * 4);
                                dst_row[x * 4] = extract_masked_channel(px, b_mask);
                                dst_row[x * 4 + 1] = extract_masked_channel(px, g_mask);
                                dst_row[x * 4 + 2] = extract_masked_channel(px, r_mask);
                                dst_row[x * 4 + 3] = if a_mask != 0 {
                                    extract_masked_channel(px, a_mask)
                                } else {
                                    0xFF
                                };
                            }
                        }
                    } else {
                        dst_row.copy_from_slice(&src_row[..(width as usize) * 4]);
                    }
                }
                24 => {
                    for x in 0..(width as usize) {
                        dst_row[x * 4] = src_row[x * 3];
                        dst_row[x * 4 + 1] = src_row[x * 3 + 1];
                        dst_row[x * 4 + 2] = src_row[x * 3 + 2];
                        dst_row[x * 4 + 3] = 0xFF;
                    }
                }
                16 => {
                    let (r_mask, g_mask, b_mask, a_mask) =
                        masks.unwrap_or((0x7C00, 0x03E0, 0x001F, 0));
                    for x in 0..(width as usize) {
                        let px = read_u16_le(src_row, x * 2) as u32;
                        dst_row[x * 4] = extract_masked_channel(px, b_mask);
                        dst_row[x * 4 + 1] = extract_masked_channel(px, g_mask);
                        dst_row[x * 4 + 2] = extract_masked_channel(px, r_mask);
                        dst_row[x * 4 + 3] = if a_mask != 0 {
                            extract_masked_channel(px, a_mask)
                        } else {
                            0xFF
                        };
                    }
                }
                8 => {
                    for x in 0..(width as usize) {
                        let idx = (src_row[x] as usize) * 4;
                        if idx + 3 <= palette.len() {
                            dst_row[x * 4] = palette[idx];
                            dst_row[x * 4 + 1] = palette[idx + 1];
                            dst_row[x * 4 + 2] = palette[idx + 2];
                        } else {
                            dst_row[x * 4] = 0;
                            dst_row[x * 4 + 1] = 0;
                            dst_row[x * 4 + 2] = 0;
                        }
                        dst_row[x * 4 + 3] = 0xFF;
                    }
                }
                _ => unreachable!(),
            }
        }
        Self::new(width, height, bgra)
    }
}

/// Synthesize `CF_DIBV5` from `CF_DIB`.
pub fn dib_to_dibv5(dib: &[u8]) -> Result<Vec<u8>, ClipboardError> {
    let bmp = ClipboardBitmap::from_dib_bytes(dib)?;
    Ok(bmp.to_dibv5_bytes())
}

/// Synthesize `CF_DIB` from `CF_DIBV5`.
pub fn dibv5_to_dib(dibv5: &[u8]) -> Result<Vec<u8>, ClipboardError> {
    let _v5 = BitmapV5Header::from_bytes(dibv5)?;
    let bmp = ClipboardBitmap::from_dib_bytes(dibv5)?;
    Ok(bmp.to_dib_bytes())
}

// ============================================================================
// `CF_HDROP` (`DROPFILES` Header, Path Serialization, and `DragQueryFileW`)
// ============================================================================

/// Win32 `DROPFILES` header (20 bytes, little-endian).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DropFilesHeader {
    pub p_files: u32,
    pub pt_x: i32,
    pub pt_y: i32,
    pub f_nc: u32,
    pub f_wide: u32,
}

impl DropFilesHeader {
    pub fn to_bytes(self) -> [u8; DROPFILES_HEADER_SIZE] {
        let mut buf = [0u8; DROPFILES_HEADER_SIZE];
        buf[0..4].copy_from_slice(&self.p_files.to_le_bytes());
        buf[4..8].copy_from_slice(&self.pt_x.to_le_bytes());
        buf[8..12].copy_from_slice(&self.pt_y.to_le_bytes());
        buf[12..16].copy_from_slice(&self.f_nc.to_le_bytes());
        buf[16..20].copy_from_slice(&self.f_wide.to_le_bytes());
        buf
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, ClipboardError> {
        if bytes.len() < DROPFILES_HEADER_SIZE {
            return Err(ClipboardError::MalformedData("DROPFILES header truncated"));
        }
        let p_files = read_u32_le(bytes, 0);
        if (p_files as usize) < DROPFILES_HEADER_SIZE || (p_files as usize) > bytes.len() {
            return Err(ClipboardError::MalformedData("invalid DROPFILES.pFiles offset"));
        }
        Ok(Self {
            p_files,
            pt_x: read_i32_le(bytes, 4),
            pt_y: read_i32_le(bytes, 8),
            f_nc: read_u32_le(bytes, 12),
            f_wide: read_u32_le(bytes, 16),
        })
    }
}

/// Parsed `CF_HDROP` payload containing the header and decoded file paths.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedDropFiles {
    pub header: DropFilesHeader,
    pub files: Vec<String>,
}

/// Result returned by `drag_query_file_w`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DragQueryResult {
    /// Total file count returned when `i_file == 0xFFFF_FFFF`.
    Count(u32),
    /// Required character count (excluding NUL) when `max_chars == 0`.
    RequiredLength(usize),
    /// Copied path and character count (excluding NUL) when `max_chars > 0`.
    Path { text: String, chars_copied: usize },
}

/// Build a Unicode (`fWide = 1`) `CF_HDROP` buffer with a 20-byte `DROPFILES` header
/// followed by double-NUL-terminated UTF-16LE paths.
pub fn build_hdrop_unicode(paths: &[&str], pt_x: i32, pt_y: i32, f_nc: bool) -> Vec<u8> {
    let hdr = DropFilesHeader {
        p_files: DROPFILES_HEADER_SIZE as u32,
        pt_x,
        pt_y,
        f_nc: u32::from(f_nc),
        f_wide: 1,
    };
    let mut out = Vec::new();
    out.extend_from_slice(&hdr.to_bytes());
    for path in paths {
        let mut wrote_any = false;
        for unit in path.encode_utf16() {
            if unit == 0 {
                continue;
            }
            out.extend_from_slice(&unit.to_le_bytes());
            wrote_any = true;
        }
        if wrote_any {
            out.extend_from_slice(&0u16.to_le_bytes());
        }
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

/// Build an ANSI (`fWide = 0`, CP1252) `CF_HDROP` buffer with a 20-byte `DROPFILES` header
/// followed by double-NUL-terminated CP1252 paths.
pub fn build_hdrop_ansi(paths: &[&str], pt_x: i32, pt_y: i32, f_nc: bool) -> Vec<u8> {
    let hdr = DropFilesHeader {
        p_files: DROPFILES_HEADER_SIZE as u32,
        pt_x,
        pt_y,
        f_nc: u32::from(f_nc),
        f_wide: 0,
    };
    let mut out = Vec::new();
    out.extend_from_slice(&hdr.to_bytes());
    for path in paths {
        let mut wrote_any = false;
        for c in path.chars() {
            if c == '\0' {
                continue;
            }
            out.push(char_to_cp1252_byte(c));
            wrote_any = true;
        }
        if wrote_any {
            out.push(0);
        }
    }
    out.push(0);
    out
}

/// Parse a `CF_HDROP` buffer (both Unicode `fWide != 0` and ANSI `fWide == 0`).
pub fn parse_hdrop(bytes: &[u8]) -> Result<ParsedDropFiles, ClipboardError> {
    let header = DropFilesHeader::from_bytes(bytes)?;
    let list_bytes = &bytes[header.p_files as usize..];
    let mut files = Vec::new();

    if header.f_wide != 0 {
        let mut current = Vec::new();
        for chunk in list_bytes.chunks_exact(2) {
            let unit = u16::from_le_bytes([chunk[0], chunk[1]]);
            if unit == 0 {
                if current.is_empty() {
                    break;
                }
                files.push(String::from_utf16_lossy(&current));
                current.clear();
            } else {
                current.push(unit);
            }
        }
        if !current.is_empty() {
            files.push(String::from_utf16_lossy(&current));
        }
    } else {
        let mut current = String::new();
        for &b in list_bytes {
            if b == 0 {
                if current.is_empty() {
                    break;
                }
                files.push(std::mem::take(&mut current));
            } else {
                current.push(cp1252_byte_to_char(b));
            }
        }
        if !current.is_empty() {
            files.push(current);
        }
    }

    Ok(ParsedDropFiles { header, files })
}

/// Win32 `DragQueryFileW(hDrop, iFile, lpszFile, cch)` over a raw `CF_HDROP` payload.
pub fn drag_query_file_w(
    hdrop_bytes: &[u8],
    i_file: u32,
    max_chars: usize,
) -> Result<DragQueryResult, ClipboardError> {
    let parsed = parse_hdrop(hdrop_bytes)?;
    if i_file == DRAG_QUERY_FILE_COUNT {
        return Ok(DragQueryResult::Count(parsed.files.len() as u32));
    }
    let path = parsed
        .files
        .get(i_file as usize)
        .ok_or(ClipboardError::InvalidParameter("iFile out of range"))?;
    let utf16_len = path.encode_utf16().count();
    if max_chars == 0 {
        return Ok(DragQueryResult::RequiredLength(utf16_len));
    }
    let cap = max_chars.saturating_sub(1);
    let mut copied_units = Vec::with_capacity(cap.min(utf16_len));
    for unit in path.encode_utf16().take(cap) {
        copied_units.push(unit);
    }
    let chars_copied = copied_units.len();
    let text = String::from_utf16_lossy(&copied_units);
    Ok(DragQueryResult::Path { text, chars_copied })
}

/// Win32 `DragQueryPoint(hDrop, lppt)` returning `(pt_x, pt_y, in_client_area)`.
pub fn drag_query_point(hdrop_bytes: &[u8]) -> Result<(i32, i32, bool), ClipboardError> {
    let hdr = DropFilesHeader::from_bytes(hdrop_bytes)?;
    Ok((hdr.pt_x, hdr.pt_y, hdr.f_nc == 0))
}

// ============================================================================
// `CF_RTF` ("Rich Text Format") & `CF_HTML` ("HTML Format")
// ============================================================================

/// Returns `true` if `data` begins with a valid RTF header (`{\rtf`).
pub fn is_valid_rtf(data: &[u8]) -> bool {
    let trimmed = trim_leading_ascii_ws(data);
    trimmed.starts_with(b"{\\rtf")
}

fn trim_leading_ascii_ws(data: &[u8]) -> &[u8] {
    let mut i = 0;
    while i < data.len() && data[i].is_ascii_whitespace() {
        i += 1;
    }
    &data[i..]
}

/// Extract plain text from an RTF (`CF_RTF`) payload.
///
/// Handles group scoping, `\ucN` Unicode replacement counts, `\uN` Unicode escapes,
/// `\'hh` CP1252 hex escapes, ignorable destinations (`\*`, `\fonttbl`, `\colortbl`,
/// `\stylesheet`, `\info`, `\pict`, `\object`, `\header`, `\footer`, `\listtable`,
/// `\revtbl`), and formatting control words (`\par`, `\line`, `\tab`, `\~`, `\_`, `\-`).
pub fn rtf_to_plain_text(rtf: &[u8]) -> String {
    #[derive(Clone, Copy)]
    struct GroupState {
        uc: usize,
        skip_group: bool,
    }

    let mut stack: Vec<GroupState> = vec![GroupState {
        uc: 1,
        skip_group: false,
    }];
    let mut out = String::new();
    let mut i = 0usize;
    let mut skip_chars: usize = 0;
    let mut pending_high_surrogate: Option<u16> = None;

    while i < rtf.len() {
        let b = rtf[i];
        if b == 0 {
            break;
        }
        match b {
            b'{' => {
                let top = *stack.last().unwrap_or(&GroupState {
                    uc: 1,
                    skip_group: false,
                });
                stack.push(top);
                i += 1;
            }
            b'}' => {
                if stack.len() > 1 {
                    stack.pop();
                }
                i += 1;
            }
            b'\r' | b'\n' => {
                i += 1;
            }
            b'\\' => {
                i += 1;
                if i >= rtf.len() {
                    break;
                }
                let next = rtf[i];
                let skipping = stack.last().map(|s| s.skip_group).unwrap_or(false);
                match next {
                    b'\\' | b'{' | b'}' => {
                        i += 1;
                        if !skipping {
                            if skip_chars > 0 {
                                skip_chars -= 1;
                            } else {
                                out.push(next as char);
                            }
                        }
                    }
                    b'*' => {
                        if let Some(top) = stack.last_mut() {
                            top.skip_group = true;
                        }
                        i += 1;
                    }
                    b'~' => {
                        i += 1;
                        if !skipping {
                            if skip_chars > 0 {
                                skip_chars -= 1;
                            } else {
                                out.push('\u{00A0}');
                            }
                        }
                    }
                    b'_' => {
                        i += 1;
                        if !skipping {
                            if skip_chars > 0 {
                                skip_chars -= 1;
                            } else {
                                out.push('-');
                            }
                        }
                    }
                    b'-' => {
                        i += 1;
                    }
                    b'\r' | b'\n' => {
                        i += 1;
                        if !skipping {
                            out.push_str("\r\n");
                        }
                    }
                    b'\'' => {
                        i += 1;
                        if i + 1 < rtf.len() {
                            if let (Some(hi), Some(lo)) =
                                (hex_nibble(rtf[i]), hex_nibble(rtf[i + 1]))
                            {
                                let byte = (hi << 4) | lo;
                                i += 2;
                                if !skipping {
                                    if skip_chars > 0 {
                                        skip_chars -= 1;
                                    } else {
                                        out.push(cp1252_byte_to_char(byte));
                                    }
                                }
                            }
                        }
                    }
                    c if c.is_ascii_alphabetic() => {
                        let word_start = i;
                        while i < rtf.len() && rtf[i].is_ascii_alphabetic() {
                            i += 1;
                        }
                        let word = &rtf[word_start..i];

                        // Optional signed numeric parameter
                        let mut param: Option<i32> = None;
                        if i < rtf.len() && (rtf[i] == b'-' || rtf[i].is_ascii_digit()) {
                            let num_start = i;
                            if rtf[i] == b'-' {
                                i += 1;
                            }
                            while i < rtf.len() && rtf[i].is_ascii_digit() {
                                i += 1;
                            }
                            if let Ok(s) = std::str::from_utf8(&rtf[num_start..i]) {
                                param = s.parse::<i32>().ok();
                            }
                        }
                        // A single space delimiter after a control word is consumed by RTF.
                        if i < rtf.len() && rtf[i] == b' ' {
                            i += 1;
                        }

                        if matches!(
                            word,
                            b"fonttbl"
                                | b"colortbl"
                                | b"stylesheet"
                                | b"info"
                                | b"pict"
                                | b"object"
                                | b"header"
                                | b"footer"
                                | b"headerl"
                                | b"headerr"
                                | b"headerf"
                                | b"footerl"
                                | b"footerr"
                                | b"footerf"
                                | b"listtable"
                                | b"listoverridetable"
                                | b"revtbl"
                                | b"generator"
                        ) {
                            if let Some(top) = stack.last_mut() {
                                top.skip_group = true;
                            }
                            continue;
                        }

                        if skipping {
                            continue;
                        }

                        match word {
                            b"uc" => {
                                if let Some(n) = param {
                                    if n >= 0 {
                                        if let Some(top) = stack.last_mut() {
                                            top.uc = n as usize;
                                        }
                                    }
                                }
                            }
                            b"u" => {
                                if let Some(n) = param {
                                    let code_unit = if n < 0 {
                                        (n + 65536) as u32
                                    } else {
                                        n as u32
                                    };
                                    if (0xD800..=0xDBFF).contains(&code_unit) {
                                        pending_high_surrogate = Some(code_unit as u16);
                                    } else if (0xDC00..=0xDFFF).contains(&code_unit) {
                                        if let Some(hi) = pending_high_surrogate.take() {
                                            let pair = [hi, code_unit as u16];
                                            for decoded in char::decode_utf16(pair) {
                                                if let Ok(ch) = decoded {
                                                    out.push(ch);
                                                }
                                            }
                                        }
                                    } else {
                                        pending_high_surrogate = None;
                                        if let Some(ch) = char::from_u32(code_unit) {
                                            out.push(ch);
                                        }
                                    }
                                    skip_chars = stack.last().map(|s| s.uc).unwrap_or(1);
                                }
                            }
                            b"par" | b"line" => out.push_str("\r\n"),
                            b"tab" => out.push('\t'),
                            b"emdash" => out.push('\u{2014}'),
                            b"endash" => out.push('\u{2013}'),
                            b"lquote" => out.push('\u{2018}'),
                            b"rquote" => out.push('\u{2019}'),
                            b"ldblquote" => out.push('\u{201C}'),
                            b"rdblquote" => out.push('\u{201D}'),
                            b"bullet" => out.push('\u{2022}'),
                            _ => {}
                        }
                    }
                    _ => {
                        i += 1;
                    }
                }
            }
            _ => {
                let skipping = stack.last().map(|s| s.skip_group).unwrap_or(false);
                if !skipping {
                    if skip_chars > 0 {
                        skip_chars -= 1;
                    } else {
                        out.push(cp1252_byte_to_char(b));
                    }
                }
                i += 1;
            }
        }
    }

    out
}

/// Wrap plain text into a minimal valid RTF 1.0 document (`CF_RTF`).
pub fn plain_text_to_rtf(text: &str) -> Vec<u8> {
    let mut out = String::from("{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fnil\\fcharset0 Segoe UI;}}\\uc1\\pard ");
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => out.push_str("\\\\"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '\t' => out.push_str("\\tab "),
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push_str("\\par ");
            }
            '\n' => out.push_str("\\par "),
            ch if (ch as u32) < 0x80 => out.push(ch),
            ch => {
                let code = ch as u32;
                if code <= 0xFFFF {
                    let signed = if code > 32767 {
                        (code as i32) - 65536
                    } else {
                        code as i32
                    };
                    out.push_str(&format!("\\u{}?", signed));
                } else {
                    let mut buf = [0u16; 2];
                    for unit in ch.encode_utf16(&mut buf) {
                        let signed = if *unit > 32767 {
                            (*unit as i32) - 65536
                        } else {
                            *unit as i32
                        };
                        out.push_str(&format!("\\u{}?", signed));
                    }
                }
            }
        }
    }
    out.push('}');
    out.into_bytes()
}

/// Parsed Win32 `"HTML Format"` (`CF_HTML`) clipboard payload.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CfHtmlDocument {
    pub version: String,
    pub start_html: usize,
    pub end_html: usize,
    pub start_fragment: usize,
    pub end_fragment: usize,
    pub source_url: Option<String>,
    pub html: String,
    pub fragment: String,
}

/// Build an authentic Win32 `"HTML Format"` (`CF_HTML`) clipboard payload with exact
/// 10-digit zero-padded byte offsets.
pub fn build_cf_html(html_fragment: &str, source_url: Option<&str>) -> Vec<u8> {
    let prefix = "<html>\r\n<body>\r\n<!--StartFragment-->";
    let suffix = "<!--EndFragment-->\r\n</body>\r\n</html>";
    let source_line = match source_url {
        Some(url) => {
            let clean: String = url
                .chars()
                .filter(|&c| c != '\r' && c != '\n' && c != '\0')
                .collect();
            format!("SourceURL:{}\r\n", clean)
        }
        None => String::new(),
    };
    let header_template = format!(
        "Version:0.9\r\nStartHTML:{:010}\r\nEndHTML:{:010}\r\nStartFragment:{:010}\r\nEndFragment:{:010}\r\n{}",
        0, 0, 0, 0, source_line
    );
    let start_html = header_template.len();
    let start_fragment = start_html + prefix.len();
    let end_fragment = start_fragment + html_fragment.len();
    let end_html = end_fragment + suffix.len();

    let payload = format!(
        "Version:0.9\r\nStartHTML:{:010}\r\nEndHTML:{:010}\r\nStartFragment:{:010}\r\nEndFragment:{:010}\r\n{}{}{}{}",
        start_html, end_html, start_fragment, end_fragment, source_line, prefix, html_fragment, suffix
    );
    payload.into_bytes()
}

/// Parse a Win32 `"HTML Format"` (`CF_HTML`) clipboard payload.
pub fn parse_cf_html(data: &[u8]) -> Result<CfHtmlDocument, ClipboardError> {
    let trimmed_bytes = match data.iter().position(|&b| b == 0) {
        Some(nul_pos) => &data[..nul_pos],
        None => data,
    };
    let text = std::str::from_utf8(trimmed_bytes)
        .map_err(|_| ClipboardError::MalformedData("CF_HTML is not valid UTF-8"))?;
    let mut version = String::new();
    let mut start_html: Option<isize> = None;
    let mut end_html: Option<isize> = None;
    let mut start_fragment: Option<usize> = None;
    let mut end_fragment: Option<usize> = None;
    let mut source_url = None;

    for line in text.lines() {
        if let Some(v) = line.strip_prefix("Version:") {
            version = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("StartHTML:") {
            start_html = v.trim().parse::<isize>().ok();
        } else if let Some(v) = line.strip_prefix("EndHTML:") {
            end_html = v.trim().parse::<isize>().ok();
        } else if let Some(v) = line.strip_prefix("StartFragment:") {
            start_fragment = v.trim().parse::<usize>().ok();
        } else if let Some(v) = line.strip_prefix("EndFragment:") {
            end_fragment = v.trim().parse::<usize>().ok();
        } else if let Some(v) = line.strip_prefix("SourceURL:") {
            source_url = Some(v.trim().to_string());
        } else if line.starts_with('<') {
            break;
        }
    }

    let sf = start_fragment.ok_or(ClipboardError::MalformedData("missing StartFragment"))?;
    let ef = end_fragment.ok_or(ClipboardError::MalformedData("missing EndFragment"))?;
    let raw_sh = start_html.ok_or(ClipboardError::MalformedData("missing StartHTML"))?;
    let raw_eh = end_html.ok_or(ClipboardError::MalformedData("missing EndHTML"))?;

    // Per the CF_HTML specification, StartHTML:-1 / EndHTML:-1 indicates fragment-only data.
    let (sh, eh) = if raw_sh == -1 && raw_eh == -1 {
        (sf, ef)
    } else if raw_sh < 0 || raw_eh < 0 {
        return Err(ClipboardError::MalformedData("negative CF_HTML offset"));
    } else {
        (raw_sh as usize, raw_eh as usize)
    };

    if sh > eh
        || sf > ef
        || sf < sh
        || ef > eh
        || eh > trimmed_bytes.len()
        || ef > trimmed_bytes.len()
        || !text.is_char_boundary(sh)
        || !text.is_char_boundary(eh)
        || !text.is_char_boundary(sf)
        || !text.is_char_boundary(ef)
    {
        return Err(ClipboardError::MalformedData("CF_HTML offsets out of bounds"));
    }
    let html = text[sh..eh].to_string();
    let fragment = text[sf..ef].to_string();
    Ok(CfHtmlDocument {
        version,
        start_html: sh,
        end_html: eh,
        start_fragment: sf,
        end_fragment: ef,
        source_url,
        html,
        fragment,
    })
}

// ============================================================================
// OLE Clipboard Data Object Bridge
// ============================================================================

/// Multi-format OLE `IDataObject` representation bridged to `Win32Clipboard` and
/// `crate::ole32_hot::com_runtime::ClipboardDataObject`.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct OleClipboardDataObject {
    pub id: ComObjectId,
    pub formats: BTreeMap<u32, Vec<u8>>,
    pub delayed_formats: BTreeSet<u32>,
}

impl OleClipboardDataObject {
    pub fn new(id: ComObjectId) -> Self {
        Self {
            id,
            formats: BTreeMap::new(),
            delayed_formats: BTreeSet::new(),
        }
    }

    pub fn with_format(mut self, format: u32, data: Vec<u8>) -> Self {
        self.delayed_formats.remove(&format);
        self.formats.insert(format, data);
        self
    }

    pub fn with_delayed_format(mut self, format: u32) -> Self {
        self.formats.remove(&format);
        self.delayed_formats.insert(format);
        self
    }

    pub fn get_format(&self, format: u32) -> Option<&[u8]> {
        self.formats.get(&format).map(Vec::as_slice)
    }

    pub fn has_format(&self, format: u32) -> bool {
        self.formats.contains_key(&format) || self.delayed_formats.contains(&format)
    }
}

impl From<ClipboardDataObject> for OleClipboardDataObject {
    fn from(obj: ClipboardDataObject) -> Self {
        Self {
            id: obj.id,
            formats: obj.formats,
            delayed_formats: BTreeSet::new(),
        }
    }
}

impl From<OleClipboardDataObject> for ClipboardDataObject {
    fn from(obj: OleClipboardDataObject) -> Self {
        Self {
            id: obj.id,
            formats: obj.formats,
        }
    }
}

// ============================================================================
// Unified Win32 Multi-Format Clipboard State Machine
// ============================================================================

#[derive(Clone, Debug, PartialEq, Eq)]
enum ClipboardSlot {
    Rendered(Vec<u8>),
    Delayed { owner_hwnd: u32 },
}

/// Complete Win32 multi-format clipboard engine with dynamic format registration,
/// on-demand synthesis, delayed rendering, listener/viewer notifications, and
/// OLE clipboard bridging.
#[derive(Clone, Debug)]
pub struct Win32Clipboard {
    /// Open state: `Some(hwnd)` (where `0` means opened without an owning window).
    opened_by: Option<u32>,
    /// Current clipboard owner HWND (`None` or `Some(0)` if unowned).
    owner: Option<u32>,
    /// Monotonically incremented on every clipboard content mutation.
    sequence_number: u32,
    /// Set to `true` when content changes while open; flushed as notifications on `CloseClipboard`.
    dirty_since_open: bool,
    /// Explicit clipboard slots keyed by format ID.
    slots: BTreeMap<u32, ClipboardSlot>,
    /// Insertion order of explicit format IDs for deterministic `EnumClipboardFormats`.
    slot_order: Vec<u32>,
    /// Registered dynamic format atom table (`0xC000..=0xFFFF`).
    registered_by_id: BTreeMap<u32, String>,
    /// Case-folded name -> format ID lookup.
    registered_by_lower_name: BTreeMap<String, u32>,
    /// Next dynamic format ID to allocate.
    next_registered_id: u32,
    /// Modern Vista+ clipboard format listeners (`AddClipboardFormatListener`).
    format_listeners: Vec<u32>,
    /// Legacy Win9x/XP clipboard viewer chain (head at index 0).
    viewer_chain: Vec<u32>,
    /// Queued Win32 messages (`WM_CLIPBOARDUPDATE`, `WM_DRAWCLIPBOARD`, `WM_CHANGECBCHAIN`,
    /// `WM_RENDERFORMAT`, `WM_RENDERALLFORMATS`, `WM_DESTROYCLIPBOARD`).
    messages: VecDeque<ClipboardMessage>,
    /// Active OLE `IDataObject` ID if published via `OleSetClipboard` and not yet flushed/replaced.
    ole_object_id: Option<ComObjectId>,
    /// Whether `OleFlushClipboard` has been invoked on the current OLE clipboard contents.
    ole_flushed: bool,
    /// Last Win32 error code produced by an API call.
    last_error: u32,
}

impl Default for Win32Clipboard {
    fn default() -> Self {
        Self::new()
    }
}

impl Win32Clipboard {
    /// Create a new Win32 clipboard with `"Rich Text Format"` (`0xC000`) and
    /// `"HTML Format"` (`0xC001`) pre-registered.
    pub fn new() -> Self {
        let mut cb = Self {
            opened_by: None,
            owner: None,
            sequence_number: 1,
            dirty_since_open: false,
            slots: BTreeMap::new(),
            slot_order: Vec::new(),
            registered_by_id: BTreeMap::new(),
            registered_by_lower_name: BTreeMap::new(),
            next_registered_id: REGISTERED_FORMAT_MIN,
            format_listeners: Vec::new(),
            viewer_chain: Vec::new(),
            messages: VecDeque::new(),
            ole_object_id: None,
            ole_flushed: false,
            last_error: ERROR_SUCCESS,
        };
        let _ = cb.register_clipboard_format_w(FORMAT_NAME_RTF);
        let _ = cb.register_clipboard_format_w(FORMAT_NAME_HTML);
        cb
    }

    /// Return the Win32 `GetLastError()` value from the most recent operation.
    pub const fn last_error(&self) -> u32 {
        self.last_error
    }

    /// Return the registered format ID for `"Rich Text Format"` (`CF_RTF`).
    pub fn cf_rtf(&self) -> u32 {
        self.registered_by_lower_name
            .get(&FORMAT_NAME_RTF.to_ascii_lowercase())
            .copied()
            .unwrap_or(CF_RTF_DEFAULT)
    }

    /// Return the registered format ID for `"HTML Format"` (`CF_HTML`).
    pub fn cf_html(&self) -> u32 {
        self.registered_by_lower_name
            .get(&FORMAT_NAME_HTML.to_ascii_lowercase())
            .copied()
            .unwrap_or(CF_HTML_DEFAULT)
    }

    // ------------------------------------------------------------------------
    // Dynamic Format Registration (`0xC000..=0xFFFF`)
    // ------------------------------------------------------------------------

    /// `RegisterClipboardFormatW(lpszFormat)`.
    ///
    /// Lookup is case-insensitive. Returns an ID in `0xC000..=0xFFFF`, or `0` on error.
    pub fn register_clipboard_format_w(&mut self, name: &str) -> Result<u32, ClipboardError> {
        if name.is_empty() {
            let err = ClipboardError::InvalidParameter("format name cannot be empty");
            self.last_error = err.win32_error();
            return Err(err);
        }
        let key = name.to_lowercase();
        if let Some(&existing) = self.registered_by_lower_name.get(&key) {
            self.last_error = ERROR_SUCCESS;
            return Ok(existing);
        }
        if self.next_registered_id > REGISTERED_FORMAT_MAX {
            let err = ClipboardError::AtomTableFull;
            self.last_error = err.win32_error();
            return Err(err);
        }
        let id = self.next_registered_id;
        self.next_registered_id += 1;
        self.registered_by_id.insert(id, name.to_string());
        self.registered_by_lower_name.insert(key, id);
        self.last_error = ERROR_SUCCESS;
        Ok(id)
    }

    /// `RegisterClipboardFormatA(lpszFormat)` accepting CP1252 bytes (with optional trailing NUL).
    pub fn register_clipboard_format_a(&mut self, name_bytes: &[u8]) -> Result<u32, ClipboardError> {
        let decoded = decode_cp1252_nul(name_bytes);
        self.register_clipboard_format_w(&decoded)
    }

    /// `GetClipboardFormatNameW(format, lpszFormatName, cchMaxCount)`.
    ///
    /// Fails for predefined formats (`format < 0xC000`) and unknown IDs, matching Win32.
    /// Truncates to `max_chars - 1` UTF-16 code units when `max_chars > 0`.
    pub fn get_clipboard_format_name_w(
        &mut self,
        format: u32,
        max_chars: usize,
    ) -> Result<String, ClipboardError> {
        if !(REGISTERED_FORMAT_MIN..=REGISTERED_FORMAT_MAX).contains(&format) || max_chars == 0 {
            let err = ClipboardError::InvalidParameter("format is predefined or buffer too small");
            self.last_error = err.win32_error();
            return Err(err);
        }
        let Some(name) = self.registered_by_id.get(&format) else {
            let err = ClipboardError::FormatNotAvailable(format);
            self.last_error = err.win32_error();
            return Err(err);
        };
        let cap = max_chars.saturating_sub(1);
        let units: Vec<u16> = name.encode_utf16().take(cap).collect();
        self.last_error = ERROR_SUCCESS;
        Ok(String::from_utf16_lossy(&units))
    }

    /// `GetClipboardFormatNameA(format, lpszFormatName, cchMaxCount)` returning CP1252 bytes
    /// (excluding trailing NUL).
    pub fn get_clipboard_format_name_a(
        &mut self,
        format: u32,
        max_bytes: usize,
    ) -> Result<Vec<u8>, ClipboardError> {
        let wide = self.get_clipboard_format_name_w(format, max_bytes)?;
        let cap = max_bytes.saturating_sub(1);
        let mut out = Vec::with_capacity(cap.min(wide.len()));
        for c in wide.chars().take(cap) {
            out.push(char_to_cp1252_byte(c));
        }
        Ok(out)
    }

    // ------------------------------------------------------------------------
    // Open / Close / Empty / Owner / Sequence
    // ------------------------------------------------------------------------

    /// `OpenClipboard(hWndNewOwner)`.
    pub fn open_clipboard(&mut self, hwnd: u32) -> Result<(), ClipboardError> {
        if let Some(opener) = self.opened_by {
            if opener != hwnd {
                let err = ClipboardError::AlreadyOpenByOther { opener };
                self.last_error = err.win32_error();
                return Err(err);
            }
            self.last_error = ERROR_SUCCESS;
            return Ok(());
        }
        self.opened_by = Some(hwnd);
        self.dirty_since_open = false;
        self.last_error = ERROR_SUCCESS;
        Ok(())
    }

    /// `CloseClipboard()`.
    ///
    /// If clipboard content was modified while open, emits `WM_CLIPBOARDUPDATE` to all
    /// registered format listeners and `WM_DRAWCLIPBOARD` to the viewer chain head.
    pub fn close_clipboard(&mut self) -> Result<(), ClipboardError> {
        if self.opened_by.is_none() {
            let err = ClipboardError::NotOpen;
            self.last_error = err.win32_error();
            return Err(err);
        }
        self.opened_by = None;
        if self.dirty_since_open {
            self.dirty_since_open = false;
            self.emit_change_notifications();
        }
        self.last_error = ERROR_SUCCESS;
        Ok(())
    }

    /// `EmptyClipboard()`.
    ///
    /// Clears all stored and delayed formats, sends `WM_DESTROYCLIPBOARD` to the previous owner
    /// (if non-zero and different from the new owner), updates the owner to the opener HWND,
    /// and increments the sequence number.
    pub fn empty_clipboard(&mut self) -> Result<(), ClipboardError> {
        let Some(opener) = self.opened_by else {
            let err = ClipboardError::NotOpen;
            self.last_error = err.win32_error();
            return Err(err);
        };
        if let Some(prev_owner) = self.owner {
            if prev_owner != 0 && prev_owner != opener {
                self.messages.push_back(ClipboardMessage {
                    hwnd: prev_owner,
                    msg: WM_DESTROYCLIPBOARD,
                    wparam: 0,
                    lparam: 0,
                });
            }
        }
        self.slots.clear();
        self.slot_order.clear();
        self.owner = if opener == 0 { None } else { Some(opener) };
        self.ole_object_id = None;
        self.ole_flushed = false;
        self.sequence_number = self.sequence_number.wrapping_add(1);
        self.dirty_since_open = true;
        self.last_error = ERROR_SUCCESS;
        Ok(())
    }

    /// `GetClipboardOwner()` (returns `0` if no window owns the clipboard).
    pub fn get_clipboard_owner(&self) -> u32 {
        self.owner.unwrap_or(0)
    }

    /// `GetOpenClipboardWindow()` (returns `0` if not open or opened with `HWND = 0`).
    pub fn get_open_clipboard_window(&self) -> u32 {
        self.opened_by.unwrap_or(0)
    }

    /// `GetClipboardSequenceNumber()`.
    pub fn get_clipboard_sequence_number(&self) -> u32 {
        self.sequence_number
    }

    // ------------------------------------------------------------------------
    // SetClipboardData / GetClipboardData / Delayed Rendering / Synthesis
    // ------------------------------------------------------------------------

    /// `SetClipboardData(uFormat, hMem)`.
    ///
    /// Passing `None` registers a delayed-rendering placeholder owned by the current clipboard
    /// owner. When a consumer later requests `format`, `WM_RENDERFORMAT` is emitted to the owner.
    pub fn set_clipboard_data(
        &mut self,
        format: u32,
        data: Option<Vec<u8>>,
    ) -> Result<(), ClipboardError> {
        if self.opened_by.is_none() {
            let err = ClipboardError::NotOpen;
            self.last_error = err.win32_error();
            return Err(err);
        }
        if format == 0 {
            let err = ClipboardError::InvalidParameter("format ID cannot be 0");
            self.last_error = err.win32_error();
            return Err(err);
        }
        if !self.slots.contains_key(&format) {
            self.slot_order.push(format);
        }
        match data {
            Some(bytes) => {
                self.slots.insert(format, ClipboardSlot::Rendered(bytes));
            }
            None => {
                let owner_hwnd = self.owner.or(self.opened_by).unwrap_or(0);
                self.slots.insert(format, ClipboardSlot::Delayed { owner_hwnd });
            }
        }
        self.sequence_number = self.sequence_number.wrapping_add(1);
        self.dirty_since_open = true;
        self.last_error = ERROR_SUCCESS;
        Ok(())
    }

    /// Fulfill a delayed-rendering request (called by the owner in response to `WM_RENDERFORMAT`
    /// or `WM_RENDERALLFORMATS`). Does not require `OpenClipboard`, matching Win32 semantics
    /// during `WM_RENDERFORMAT` dispatch.
    pub fn fulfill_delayed_render(&mut self, format: u32, data: Vec<u8>) -> Result<(), ClipboardError> {
        if format == 0 {
            let err = ClipboardError::InvalidParameter("format ID cannot be 0");
            self.last_error = err.win32_error();
            return Err(err);
        }
        if !self.slots.contains_key(&format) {
            self.slot_order.push(format);
        }
        self.slots.insert(format, ClipboardSlot::Rendered(data));
        self.last_error = ERROR_SUCCESS;
        Ok(())
    }

    /// `GetClipboardData(uFormat)` with automatic on-demand format synthesis.
    ///
    /// If the format is registered for delayed rendering and not yet materialized, emits
    /// `WM_RENDERFORMAT` to the owner and returns `Err(ClipboardError::DelayedRenderPending)`.
    pub fn get_clipboard_data(&mut self, format: u32) -> Result<Vec<u8>, ClipboardError> {
        self.get_clipboard_data_with_renderer(format, |_, _| None)
    }

    /// `GetClipboardData(uFormat)` with an inline delayed-render callback invoked synchronously
    /// when `WM_RENDERFORMAT` is emitted to the owner.
    pub fn get_clipboard_data_with_renderer<F>(
        &mut self,
        format: u32,
        mut renderer: F,
    ) -> Result<Vec<u8>, ClipboardError>
    where
        F: FnMut(u32, u32) -> Option<Vec<u8>>,
    {
        if self.opened_by.is_none() {
            let err = ClipboardError::NotOpen;
            self.last_error = err.win32_error();
            return Err(err);
        }
        self.resolve_format_internal(format, &mut renderer)
    }

    fn resolve_format_internal<F>(
        &mut self,
        format: u32,
        renderer: &mut F,
    ) -> Result<Vec<u8>, ClipboardError>
    where
        F: FnMut(u32, u32) -> Option<Vec<u8>>,
    {
        if let Some(slot) = self.slots.get(&format).cloned() {
            match slot {
                ClipboardSlot::Rendered(bytes) => {
                    self.last_error = ERROR_SUCCESS;
                    return Ok(bytes);
                }
                ClipboardSlot::Delayed { owner_hwnd } => {
                    self.messages.push_back(ClipboardMessage {
                        hwnd: owner_hwnd,
                        msg: WM_RENDERFORMAT,
                        wparam: format as usize,
                        lparam: 0,
                    });
                    if let Some(rendered) = renderer(owner_hwnd, format) {
                        self.slots
                            .insert(format, ClipboardSlot::Rendered(rendered.clone()));
                        self.last_error = ERROR_SUCCESS;
                        return Ok(rendered);
                    }
                    let err = ClipboardError::DelayedRenderPending {
                        owner: owner_hwnd,
                        format,
                    };
                    self.last_error = err.win32_error();
                    return Err(err);
                }
            }
        }

        // On-demand synthesis from available explicit formats.
        if let Some(synthesized) = self.synthesize_format(format, renderer)? {
            self.last_error = ERROR_SUCCESS;
            return Ok(synthesized);
        }

        let err = ClipboardError::FormatNotAvailable(format);
        self.last_error = err.win32_error();
        Err(err)
    }

    fn synthesize_format<F>(
        &mut self,
        target: u32,
        renderer: &mut F,
    ) -> Result<Option<Vec<u8>>, ClipboardError>
    where
        F: FnMut(u32, u32) -> Option<Vec<u8>>,
    {
        let cf_rtf = self.cf_rtf();

        // 1. Text synthesis: CF_UNICODETEXT <-> CF_TEXT (CP1252) <-> CF_OEMTEXT (CP437)
        //    plus CF_RTF -> plain-text fallback.
        if matches!(target, CF_UNICODETEXT | CF_TEXT | CF_OEMTEXT) {
            let source_text = if self.slots.contains_key(&CF_UNICODETEXT) {
                let raw = self.resolve_format_internal(CF_UNICODETEXT, renderer)?;
                Some(decode_utf16le_nul(&raw))
            } else if self.slots.contains_key(&CF_TEXT) {
                let raw = self.resolve_format_internal(CF_TEXT, renderer)?;
                Some(decode_cp1252_nul(&raw))
            } else if self.slots.contains_key(&CF_OEMTEXT) {
                let raw = self.resolve_format_internal(CF_OEMTEXT, renderer)?;
                Some(decode_cp437_nul(&raw))
            } else if self.slots.contains_key(&cf_rtf) {
                let raw = self.resolve_format_internal(cf_rtf, renderer)?;
                Some(rtf_to_plain_text(&raw))
            } else {
                None
            };

            if let Some(text) = source_text {
                let encoded = match target {
                    CF_UNICODETEXT => encode_utf16le_nul(&text),
                    CF_TEXT => encode_cp1252_nul(&text),
                    CF_OEMTEXT => encode_cp437_nul(&text),
                    _ => unreachable!(),
                };
                return Ok(Some(encoded));
            }
        }

        // 2. Image synthesis: CF_DIB <-> CF_DIBV5 <-> CF_BITMAP
        if matches!(target, CF_DIB | CF_DIBV5 | CF_BITMAP) {
            let bmp = if self.slots.contains_key(&CF_DIBV5) {
                let raw = self.resolve_format_internal(CF_DIBV5, renderer)?;
                Some(ClipboardBitmap::from_dib_bytes(&raw)?)
            } else if self.slots.contains_key(&CF_DIB) {
                let raw = self.resolve_format_internal(CF_DIB, renderer)?;
                Some(ClipboardBitmap::from_dib_bytes(&raw)?)
            } else if self.slots.contains_key(&CF_BITMAP) {
                let raw = self.resolve_format_internal(CF_BITMAP, renderer)?;
                Some(ClipboardBitmap::from_cf_bitmap_bytes(&raw)?)
            } else {
                None
            };

            if let Some(bitmap) = bmp {
                let bytes = match target {
                    CF_DIB => bitmap.to_dib_bytes(),
                    CF_DIBV5 => bitmap.to_dibv5_bytes(),
                    CF_BITMAP => bitmap.to_cf_bitmap_bytes(),
                    _ => unreachable!(),
                };
                return Ok(Some(bytes));
            }
        }

        Ok(None)
    }

    // ------------------------------------------------------------------------
    // Enumeration & Format Availability Queries
    // ------------------------------------------------------------------------

    /// Compute the complete ordered list of available formats (explicit in insertion order,
    /// followed by synthesizable formats not already explicitly present).
    fn effective_formats(&self) -> Vec<u32> {
        let mut out = Vec::new();
        let mut seen = BTreeSet::new();

        for &fmt in &self.slot_order {
            if self.slots.contains_key(&fmt) && seen.insert(fmt) {
                out.push(fmt);
            }
        }

        let cf_rtf = self.cf_rtf();
        let has_text_source = self.slots.contains_key(&CF_UNICODETEXT)
            || self.slots.contains_key(&CF_TEXT)
            || self.slots.contains_key(&CF_OEMTEXT)
            || self.slots.contains_key(&cf_rtf);
        if has_text_source {
            for &synth in &[CF_UNICODETEXT, CF_TEXT, CF_OEMTEXT] {
                if seen.insert(synth) {
                    out.push(synth);
                }
            }
        }

        let has_image_source = self.slots.contains_key(&CF_DIB)
            || self.slots.contains_key(&CF_DIBV5)
            || self.slots.contains_key(&CF_BITMAP);
        if has_image_source {
            for &synth in &[CF_DIB, CF_DIBV5, CF_BITMAP] {
                if seen.insert(synth) {
                    out.push(synth);
                }
            }
        }

        out
    }

    /// `IsClipboardFormatAvailable(format)` (does not require `OpenClipboard`).
    pub fn is_clipboard_format_available(&self, format: u32) -> bool {
        self.effective_formats().contains(&format)
    }

    /// `CountClipboardFormats()` (does not require `OpenClipboard`).
    pub fn count_clipboard_formats(&self) -> usize {
        self.effective_formats().len()
    }

    /// `EnumClipboardFormats(format)` (requires `OpenClipboard`).
    ///
    /// Pass `0` to get the first available format; pass the previous format to get the next.
    /// Returns `Ok(0)` when there are no more formats.
    pub fn enum_clipboard_formats(&mut self, previous_format: u32) -> Result<u32, ClipboardError> {
        if self.opened_by.is_none() {
            let err = ClipboardError::NotOpen;
            self.last_error = err.win32_error();
            return Err(err);
        }
        let formats = self.effective_formats();
        self.last_error = ERROR_SUCCESS;
        if previous_format == 0 {
            return Ok(formats.first().copied().unwrap_or(0));
        }
        if let Some(pos) = formats.iter().position(|&f| f == previous_format) {
            return Ok(formats.get(pos + 1).copied().unwrap_or(0));
        }
        Ok(0)
    }

    /// `GetPriorityClipboardFormat(paFormatPriorityList, cFormats)`.
    ///
    /// Returns `0` if the clipboard is empty, `-1` if the clipboard has data but none of the
    /// requested formats are available, or the first matching format ID as `i32`.
    pub fn get_priority_clipboard_format(&self, priority_list: &[u32]) -> i32 {
        let available = self.effective_formats();
        if available.is_empty() {
            return 0;
        }
        for &fmt in priority_list {
            if available.contains(&fmt) {
                return fmt as i32;
            }
        }
        -1
    }

    // ------------------------------------------------------------------------
    // Listener Notifications & Legacy Viewer Chain
    // ------------------------------------------------------------------------

    /// `AddClipboardFormatListener(hwnd)`.
    pub fn add_clipboard_format_listener(&mut self, hwnd: u32) -> Result<(), ClipboardError> {
        if hwnd == 0 {
            let err = ClipboardError::InvalidWindowHandle(hwnd);
            self.last_error = err.win32_error();
            return Err(err);
        }
        if self.format_listeners.contains(&hwnd) {
            let err = ClipboardError::InvalidParameter("listener already registered");
            self.last_error = err.win32_error();
            return Err(err);
        }
        self.format_listeners.push(hwnd);
        self.last_error = ERROR_SUCCESS;
        Ok(())
    }

    /// `RemoveClipboardFormatListener(hwnd)`.
    pub fn remove_clipboard_format_listener(&mut self, hwnd: u32) -> Result<(), ClipboardError> {
        if hwnd == 0 {
            let err = ClipboardError::InvalidWindowHandle(hwnd);
            self.last_error = err.win32_error();
            return Err(err);
        }
        let Some(pos) = self.format_listeners.iter().position(|&h| h == hwnd) else {
            let err = ClipboardError::InvalidParameter("listener not registered");
            self.last_error = err.win32_error();
            return Err(err);
        };
        self.format_listeners.remove(pos);
        self.last_error = ERROR_SUCCESS;
        Ok(())
    }

    /// `SetClipboardViewer(hWndNewViewer)`.
    ///
    /// Prepends `hwnd` to the viewer chain, emits an initial `WM_DRAWCLIPBOARD` to `hwnd`,
    /// and returns the previous head of the chain (`0` if none).
    pub fn set_clipboard_viewer(&mut self, hwnd: u32) -> Result<u32, ClipboardError> {
        if hwnd == 0 {
            let err = ClipboardError::InvalidWindowHandle(hwnd);
            self.last_error = err.win32_error();
            return Err(err);
        }
        self.viewer_chain.retain(|&h| h != hwnd);
        let prev_head = self.viewer_chain.first().copied().unwrap_or(0);
        self.viewer_chain.insert(0, hwnd);
        self.messages.push_back(ClipboardMessage {
            hwnd,
            msg: WM_DRAWCLIPBOARD,
            wparam: 0,
            lparam: 0,
        });
        self.last_error = ERROR_SUCCESS;
        Ok(prev_head)
    }

    /// `ChangeClipboardChain(hWndRemove, hWndNewNext)`.
    ///
    /// Removes `hwnd_remove` from the viewer chain. If it was not the head, emits
    /// `WM_CHANGECBCHAIN(hwnd_remove, hwnd_next)` to the chain head so viewers update their link.
    pub fn change_clipboard_chain(&mut self, hwnd_remove: u32, hwnd_next: u32) -> bool {
        if hwnd_remove == 0 {
            self.last_error = ERROR_INVALID_WINDOW_HANDLE;
            return false;
        }
        let Some(pos) = self.viewer_chain.iter().position(|&h| h == hwnd_remove) else {
            self.last_error = ERROR_NOT_FOUND;
            return false;
        };
        self.viewer_chain.remove(pos);
        if pos != 0 {
            if let Some(&head) = self.viewer_chain.first() {
                self.messages.push_back(ClipboardMessage {
                    hwnd: head,
                    msg: WM_CHANGECBCHAIN,
                    wparam: hwnd_remove as usize,
                    lparam: hwnd_next as isize,
                });
            }
        }
        self.last_error = ERROR_SUCCESS;
        true
    }

    /// `GetClipboardViewer()` (returns `0` if the viewer chain is empty).
    pub fn get_clipboard_viewer(&self) -> u32 {
        self.viewer_chain.first().copied().unwrap_or(0)
    }

    /// Handle window destruction (`DestroyWindow`).
    ///
    /// If `hwnd` owns any unrendered delayed formats, emits `WM_RENDERALLFORMATS` so the owner
    /// can materialize them before exit, then detaches ownership, closes the clipboard if held
    /// open by `hwnd`, and cleans up listener/viewer registrations.
    pub fn on_window_destroy(&mut self, hwnd: u32) {
        self.on_window_destroy_with_renderer(hwnd, |_, _| None);
    }

    /// Handle window destruction with an inline delayed-render callback for `WM_RENDERALLFORMATS`.
    pub fn on_window_destroy_with_renderer<F>(&mut self, hwnd: u32, mut renderer: F)
    where
        F: FnMut(u32, u32) -> Option<Vec<u8>>,
    {
        if self.owner == Some(hwnd) {
            let pending_formats: Vec<u32> = self
                .slots
                .iter()
                .filter_map(|(&fmt, slot)| match slot {
                    ClipboardSlot::Delayed { owner_hwnd } if *owner_hwnd == hwnd => Some(fmt),
                    _ => None,
                })
                .collect();

            if !pending_formats.is_empty() {
                self.messages.push_back(ClipboardMessage {
                    hwnd,
                    msg: WM_RENDERALLFORMATS,
                    wparam: 0,
                    lparam: 0,
                });
                for fmt in pending_formats {
                    if let Some(rendered) = renderer(hwnd, fmt) {
                        self.slots.insert(fmt, ClipboardSlot::Rendered(rendered));
                    } else {
                        self.slots.remove(&fmt);
                        self.slot_order.retain(|&f| f != fmt);
                    }
                }
            }
            self.owner = None;
        }

        if self.opened_by == Some(hwnd) {
            self.opened_by = None;
            if self.dirty_since_open {
                self.dirty_since_open = false;
                self.emit_change_notifications();
            }
        }

        self.format_listeners.retain(|&h| h != hwnd);
        let _ = self.change_clipboard_chain(hwnd, 0);
    }

    fn emit_change_notifications(&mut self) {
        for &listener in &self.format_listeners {
            self.messages.push_back(ClipboardMessage {
                hwnd: listener,
                msg: WM_CLIPBOARDUPDATE,
                wparam: 0,
                lparam: 0,
            });
        }
        if let Some(&head) = self.viewer_chain.first() {
            self.messages.push_back(ClipboardMessage {
                hwnd: head,
                msg: WM_DRAWCLIPBOARD,
                wparam: 0,
                lparam: 0,
            });
        }
    }

    /// Drain all pending Win32 clipboard messages in FIFO order.
    pub fn drain_messages(&mut self) -> Vec<ClipboardMessage> {
        self.messages.drain(..).collect()
    }

    /// Inspect pending messages without draining them.
    pub fn pending_messages(&self) -> &VecDeque<ClipboardMessage> {
        &self.messages
    }

    // ------------------------------------------------------------------------
    // OLE Clipboard Bridge (`OleSetClipboard`, `OleGetClipboard`, `OleFlushClipboard`)
    // ------------------------------------------------------------------------

    /// `OleSetClipboard(pDataObj)`.
    ///
    /// Bridges directly onto the unified Win32 clipboard backing store: opens the clipboard
    /// under `OLE_CLIPBOARD_OWNER_HWND`, empties it, publishes all explicit and delayed formats,
    /// closes the clipboard (triggering `WM_CLIPBOARDUPDATE` / `WM_DRAWCLIPBOARD`), and records
    /// the active `IDataObject` ID.
    pub fn ole_set_clipboard(&mut self, data_obj: Option<OleClipboardDataObject>) -> HResult {
        if self.open_clipboard(OLE_CLIPBOARD_OWNER_HWND).is_err() {
            return CLIPBRD_E_CANT_OPEN;
        }
        if self.empty_clipboard().is_err() {
            let _ = self.close_clipboard();
            return CLIPBRD_E_CANT_EMPTY;
        }

        match data_obj {
            Some(obj) => {
                for (fmt, bytes) in obj.formats {
                    if self.set_clipboard_data(fmt, Some(bytes)).is_err() {
                        let _ = self.close_clipboard();
                        return CLIPBRD_E_CANT_SET;
                    }
                }
                for fmt in obj.delayed_formats {
                    if self.set_clipboard_data(fmt, None).is_err() {
                        let _ = self.close_clipboard();
                        return CLIPBRD_E_CANT_SET;
                    }
                }
                self.ole_object_id = Some(obj.id);
                self.ole_flushed = false;
            }
            None => {
                self.ole_object_id = None;
                self.ole_flushed = false;
            }
        }

        if self.close_clipboard().is_err() {
            return CLIPBRD_E_CANT_CLOSE;
        }
        S_OK
    }

    /// `OleGetClipboard(ppDataObj)`.
    ///
    /// Materializes a snapshot `OleClipboardDataObject` containing every explicit rendered format
    /// and every synthesizable format from the unified Win32 clipboard, plus any still-pending
    /// delayed formats.
    pub fn ole_get_clipboard(&mut self) -> Result<OleClipboardDataObject, HResult> {
        self.ole_get_clipboard_with_renderer(|_, _| None)
    }

    /// `OleGetClipboard(ppDataObj)` with a delayed-render callback.
    pub fn ole_get_clipboard_with_renderer<F>(
        &mut self,
        mut renderer: F,
    ) -> Result<OleClipboardDataObject, HResult>
    where
        F: FnMut(u32, u32) -> Option<Vec<u8>>,
    {
        let mut obj = OleClipboardDataObject::new(self.ole_object_id.unwrap_or(0));
        let formats = self.effective_formats();
        for fmt in formats {
            match self.resolve_format_internal(fmt, &mut renderer) {
                Ok(bytes) => {
                    obj.formats.insert(fmt, bytes);
                }
                Err(ClipboardError::DelayedRenderPending { .. }) => {
                    obj.delayed_formats.insert(fmt);
                }
                Err(_) => {}
            }
        }
        Ok(obj)
    }

    /// `OleFlushClipboard()`.
    ///
    /// Materializes any delayed formats owned by the OLE clipboard so data survives after the
    /// source application terminates, detaches `ole_object_id`, and marks the clipboard flushed.
    pub fn ole_flush_clipboard(&mut self) -> HResult {
        self.ole_flush_clipboard_with_renderer(|_, _| None)
    }

    /// `OleFlushClipboard()` with an inline delayed-render callback.
    pub fn ole_flush_clipboard_with_renderer<F>(&mut self, mut renderer: F) -> HResult
    where
        F: FnMut(u32, u32) -> Option<Vec<u8>>,
    {
        let delayed: Vec<u32> = self
            .slots
            .iter()
            .filter_map(|(&fmt, slot)| match slot {
                ClipboardSlot::Delayed { owner_hwnd } if *owner_hwnd == OLE_CLIPBOARD_OWNER_HWND => {
                    Some(fmt)
                }
                _ => None,
            })
            .collect();

        if !delayed.is_empty() {
            self.messages.push_back(ClipboardMessage {
                hwnd: OLE_CLIPBOARD_OWNER_HWND,
                msg: WM_RENDERALLFORMATS,
                wparam: 0,
                lparam: 0,
            });
            for fmt in delayed {
                if let Some(bytes) = renderer(OLE_CLIPBOARD_OWNER_HWND, fmt) {
                    self.slots.insert(fmt, ClipboardSlot::Rendered(bytes));
                } else {
                    self.slots.remove(&fmt);
                    self.slot_order.retain(|&f| f != fmt);
                }
            }
        }

        self.ole_object_id = None;
        self.ole_flushed = true;
        if self.owner == Some(OLE_CLIPBOARD_OWNER_HWND) {
            self.owner = None;
        }
        S_OK
    }

    /// `OleIsCurrentClipboard(pDataObj)`.
    pub fn ole_is_current_clipboard(&self, object_id: ComObjectId) -> HResult {
        if object_id == 0 {
            return E_INVALIDARG;
        }
        if !self.ole_flushed && self.ole_object_id == Some(object_id) {
            S_OK
        } else {
            S_FALSE
        }
    }

    pub const fn is_ole_flushed(&self) -> bool {
        self.ole_flushed
    }
}

/// Thread-safe shared clipboard backing store bridging `user32`, `ole32_shlwapi`,
/// `ole32_hot`, and inbox tools (`sndrec32`, `wordpad`, `mspaint`).
#[derive(Clone, Debug, Default)]
pub struct SharedClipboardStore {
    inner: Arc<Mutex<Win32Clipboard>>,
}

impl SharedClipboardStore {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(Win32Clipboard::new())),
        }
    }

    pub fn lock(&self) -> MutexGuard<'_, Win32Clipboard> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn ole_set_clipboard(&self, data_obj: Option<OleClipboardDataObject>) -> HResult {
        self.lock().ole_set_clipboard(data_obj)
    }

    pub fn ole_get_clipboard(&self) -> Result<OleClipboardDataObject, HResult> {
        self.lock().ole_get_clipboard()
    }

    pub fn ole_flush_clipboard(&self) -> HResult {
        self.lock().ole_flush_clipboard()
    }

    pub fn ole_is_current_clipboard(&self, object_id: ComObjectId) -> HResult {
        self.lock().ole_is_current_clipboard(object_id)
    }

    /// Convenience bridge accepting a `crate::ole32_hot::com_runtime::ClipboardDataObject`.
    pub fn ole_set_hot_clipboard(&self, data_obj: Option<ClipboardDataObject>) -> HResult {
        self.ole_set_clipboard(data_obj.map(OleClipboardDataObject::from))
    }

    /// Convenience bridge returning a `crate::ole32_hot::com_runtime::ClipboardDataObject`.
    pub fn ole_get_hot_clipboard(&self) -> Result<ClipboardDataObject, HResult> {
        self.ole_get_clipboard().map(ClipboardDataObject::from)
    }
}

// ============================================================================
// Authentic Win32 ClipBook Viewer (`clipbrd.exe`) Dialog & Menu Specs
// ============================================================================

pub const IDD_CLIPBRD_CLEAR_CONFIRM: u32 = 101;
pub const IDD_CLIPBRD_FORMAT_INSPECTOR: u32 = 102;

pub const IDC_CLEAR_ICON: u32 = 1001;
pub const IDC_CLEAR_PROMPT: u32 = 1002;
pub const IDYES: u32 = 6;
pub const IDNO: u32 = 7;

pub const IDC_INSPECT_LIST: u32 = 2001;
pub const IDC_INSPECT_SEQ_LABEL: u32 = 2002;
pub const IDC_INSPECT_OWNER_LABEL: u32 = 2003;
pub const IDC_INSPECT_PREVIEW: u32 = 2004;
pub const IDC_INSPECT_REFRESH: u32 = 2005;
pub const IDC_INSPECT_CLEAR: u32 = 2006;
pub const IDOK: u32 = 1;

pub const IDM_CLIPBRD_OPEN: u32 = 40001;
pub const IDM_CLIPBRD_SAVEAS: u32 = 40002;
pub const IDM_CLIPBRD_EXIT: u32 = 40003;
pub const IDM_CLIPBRD_DELETE: u32 = 40010;
pub const IDM_CLIPBRD_DISPLAY_AUTO: u32 = 40020;
pub const IDM_CLIPBRD_DISPLAY_UNICODETEXT: u32 = 40021;
pub const IDM_CLIPBRD_DISPLAY_TEXT: u32 = 40022;
pub const IDM_CLIPBRD_DISPLAY_OEMTEXT: u32 = 40023;
pub const IDM_CLIPBRD_DISPLAY_DIB: u32 = 40024;
pub const IDM_CLIPBRD_DISPLAY_RTF: u32 = 40025;
pub const IDM_CLIPBRD_DISPLAY_HDROP: u32 = 40026;
pub const IDM_CLIPBRD_ABOUT: u32 = 40030;

const CLIPBRD_FILE_MENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CLIPBRD_OPEN,
        flags: 0,
        text: "&Open...",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLIPBRD_SAVEAS,
        flags: 0,
        text: "Save &As...",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0800, // MF_SEPARATOR
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLIPBRD_EXIT,
        flags: 0,
        text: "E&xit",
        children: &[],
    },
];

const CLIPBRD_EDIT_MENU: &[RecompMenuItem] = &[RecompMenuItem {
    id: IDM_CLIPBRD_DELETE,
    flags: 0,
    text: "&Delete\tDel",
    children: &[],
}];

const CLIPBRD_DISPLAY_MENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: IDM_CLIPBRD_DISPLAY_AUTO,
        flags: 0x0008, // MF_CHECKED
        text: "&Auto",
        children: &[],
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0800,
        text: "",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLIPBRD_DISPLAY_UNICODETEXT,
        flags: 0,
        text: "&Unicode Text",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLIPBRD_DISPLAY_TEXT,
        flags: 0,
        text: "&Text",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLIPBRD_DISPLAY_OEMTEXT,
        flags: 0,
        text: "&OEM Text",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLIPBRD_DISPLAY_DIB,
        flags: 0,
        text: "&DIB Bitmap",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLIPBRD_DISPLAY_RTF,
        flags: 0,
        text: "&Rich Text Format",
        children: &[],
    },
    RecompMenuItem {
        id: IDM_CLIPBRD_DISPLAY_HDROP,
        flags: 0,
        text: "&Drop Files",
        children: &[],
    },
];

const CLIPBRD_HELP_MENU: &[RecompMenuItem] = &[RecompMenuItem {
    id: IDM_CLIPBRD_ABOUT,
    flags: 0,
    text: "&About ClipBook Viewer...",
    children: &[],
}];

pub const CLIPBRD_MAIN_MENU: &[RecompMenuItem] = &[
    RecompMenuItem {
        id: 0,
        flags: 0x0010, // MF_POPUP
        text: "&File",
        children: CLIPBRD_FILE_MENU,
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Edit",
        children: CLIPBRD_EDIT_MENU,
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Display",
        children: CLIPBRD_DISPLAY_MENU,
    },
    RecompMenuItem {
        id: 0,
        flags: 0x0010,
        text: "&Help",
        children: CLIPBRD_HELP_MENU,
    },
];

pub const DLG_CLIPBRD_CLEAR_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_CLEAR_ICON,
        class_name: "STATIC",
        text: "",
        style: 0x5000_0003, // WS_CHILD | WS_VISIBLE | SS_ICON
        ex_style: 0,
        x: 10,
        y: 10,
        cx: 20,
        cy: 20,
    },
    RecompControlSpec {
        id: IDC_CLEAR_PROMPT,
        class_name: "STATIC",
        text: "Do you want to clear the contents of the Clipboard?",
        style: 0x5002_0000,
        ex_style: 0,
        x: 38,
        y: 14,
        cx: 170,
        cy: 20,
    },
    RecompControlSpec {
        id: IDYES,
        class_name: "BUTTON",
        text: "&Yes",
        style: 0x5001_0001, // BS_DEFPUSHBUTTON
        ex_style: 0,
        x: 56,
        y: 44,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDNO,
        class_name: "BUTTON",
        text: "&No",
        style: 0x5001_0000,
        ex_style: 0,
        x: 112,
        y: 44,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CLIPBRD_CLEAR: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CLIPBRD_CLEAR_CONFIRM,
    title: "Clear Clipboard",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_0080, // DS_MODALFRAME | WS_POPUP | WS_CAPTION | WS_SYSMENU
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 218,
    cy: 68,
    controls: DLG_CLIPBRD_CLEAR_CONTROLS,
};

pub const DLG_CLIPBRD_INSPECTOR_CONTROLS: &[RecompControlSpec] = &[
    RecompControlSpec {
        id: IDC_INSPECT_SEQ_LABEL,
        class_name: "STATIC",
        text: "Sequence: 1",
        style: 0x5000_0000,
        ex_style: 0,
        x: 7,
        y: 7,
        cx: 120,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_INSPECT_OWNER_LABEL,
        class_name: "STATIC",
        text: "Owner: 0x00000000",
        style: 0x5000_0000,
        ex_style: 0,
        x: 132,
        y: 7,
        cx: 130,
        cy: 10,
    },
    RecompControlSpec {
        id: IDC_INSPECT_LIST,
        class_name: "LISTBOX",
        text: "",
        style: 0x5021_0101, // WS_CHILD | WS_VISIBLE | WS_VSCROLL | WS_BORDER | LBS_NOTIFY
        ex_style: 0x0000_0200, // WS_EX_CLIENTEDGE
        x: 7,
        y: 22,
        cx: 110,
        cy: 120,
    },
    RecompControlSpec {
        id: IDC_INSPECT_PREVIEW,
        class_name: "EDIT",
        text: "",
        style: 0x5021_0844, // ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL | WS_VSCROLL
        ex_style: 0x0000_0200,
        x: 122,
        y: 22,
        cx: 141,
        cy: 120,
    },
    RecompControlSpec {
        id: IDC_INSPECT_REFRESH,
        class_name: "BUTTON",
        text: "&Refresh",
        style: 0x5001_0000,
        ex_style: 0,
        x: 7,
        y: 148,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDC_INSPECT_CLEAR,
        class_name: "BUTTON",
        text: "&Clear",
        style: 0x5001_0000,
        ex_style: 0,
        x: 62,
        y: 148,
        cx: 50,
        cy: 14,
    },
    RecompControlSpec {
        id: IDOK,
        class_name: "BUTTON",
        text: "Close",
        style: 0x5001_0001,
        ex_style: 0,
        x: 213,
        y: 148,
        cx: 50,
        cy: 14,
    },
];

pub const DLG_CLIPBRD_INSPECTOR: RecompDialogSpec = RecompDialogSpec {
    res_id: IDD_CLIPBRD_FORMAT_INSPECTOR,
    title: "Clipboard Format Inspector",
    font_name: "MS Shell Dlg",
    font_size: 8,
    style: 0x80C8_0080,
    ex_style: 0,
    x: 0,
    y: 0,
    cx: 270,
    cy: 169,
    controls: DLG_CLIPBRD_INSPECTOR_CONTROLS,
};

/// Live ClipBook Viewer (`clipbrd.exe`) state machine connected to `Win32Clipboard`.
#[derive(Clone, Debug)]
pub struct ClipboardViewerApp {
    pub hwnd: u32,
    pub selected_format: Option<u32>,
    pub last_sequence: u32,
    pub available_formats: Vec<(u32, String)>,
    pub preview_text: String,
    pub dialog_units: DialogBaseUnits,
}

impl ClipboardViewerApp {
    pub fn new(hwnd: u32) -> Self {
        Self {
            hwnd,
            selected_format: None,
            last_sequence: 0,
            available_formats: Vec::new(),
            preview_text: String::new(),
            dialog_units: DialogBaseUnits::MS_SHELL_DLG_8,
        }
    }

    /// Register this viewer window as a modern format listener and perform an initial refresh.
    pub fn attach(&mut self, clipboard: &mut Win32Clipboard) -> Result<(), ClipboardError> {
        clipboard.add_clipboard_format_listener(self.hwnd)?;
        self.refresh(clipboard)
    }

    /// Process a Win32 message (`WM_CLIPBOARDUPDATE`, `WM_DRAWCLIPBOARD`, `WM_COMMAND`).
    pub fn handle_message(
        &mut self,
        clipboard: &mut Win32Clipboard,
        msg: u32,
        wparam: usize,
    ) -> Result<bool, ClipboardError> {
        match msg {
            WM_CLIPBOARDUPDATE | WM_DRAWCLIPBOARD => {
                self.refresh(clipboard)?;
                Ok(true)
            }
            WM_COMMAND => {
                let cmd = (wparam & 0xFFFF) as u32;
                match cmd {
                    IDM_CLIPBRD_DELETE | IDC_INSPECT_CLEAR => {
                        clipboard.open_clipboard(self.hwnd)?;
                        clipboard.empty_clipboard()?;
                        clipboard.close_clipboard()?;
                        self.refresh(clipboard)?;
                        Ok(true)
                    }
                    IDC_INSPECT_REFRESH => {
                        self.refresh(clipboard)?;
                        Ok(true)
                    }
                    IDM_CLIPBRD_DISPLAY_AUTO => {
                        self.selected_format = None;
                        self.refresh(clipboard)?;
                        Ok(true)
                    }
                    IDM_CLIPBRD_DISPLAY_UNICODETEXT => {
                        self.selected_format = Some(CF_UNICODETEXT);
                        self.refresh(clipboard)?;
                        Ok(true)
                    }
                    IDM_CLIPBRD_DISPLAY_TEXT => {
                        self.selected_format = Some(CF_TEXT);
                        self.refresh(clipboard)?;
                        Ok(true)
                    }
                    IDM_CLIPBRD_DISPLAY_OEMTEXT => {
                        self.selected_format = Some(CF_OEMTEXT);
                        self.refresh(clipboard)?;
                        Ok(true)
                    }
                    IDM_CLIPBRD_DISPLAY_DIB => {
                        self.selected_format = Some(CF_DIB);
                        self.refresh(clipboard)?;
                        Ok(true)
                    }
                    IDM_CLIPBRD_DISPLAY_RTF => {
                        self.selected_format = Some(clipboard.cf_rtf());
                        self.refresh(clipboard)?;
                        Ok(true)
                    }
                    IDM_CLIPBRD_DISPLAY_HDROP => {
                        self.selected_format = Some(CF_HDROP);
                        self.refresh(clipboard)?;
                        Ok(true)
                    }
                    _ => Ok(false),
                }
            }
            _ => Ok(false),
        }
    }

    /// Refresh format list and human-readable preview from the clipboard.
    pub fn refresh(&mut self, clipboard: &mut Win32Clipboard) -> Result<(), ClipboardError> {
        self.last_sequence = clipboard.get_clipboard_sequence_number();
        self.available_formats.clear();

        clipboard.open_clipboard(self.hwnd)?;
        let mut cur = 0u32;
        loop {
            cur = clipboard.enum_clipboard_formats(cur)?;
            if cur == 0 {
                break;
            }
            let name = format_display_name(clipboard, cur);
            self.available_formats.push((cur, name));
        }

        let cf_rtf = clipboard.cf_rtf();
        let cf_html = clipboard.cf_html();
        let chosen = match self.selected_format {
            Some(fmt) if clipboard.is_clipboard_format_available(fmt) => Some(fmt),
            _ => {
                let priority = [
                    CF_UNICODETEXT,
                    CF_TEXT,
                    CF_OEMTEXT,
                    cf_rtf,
                    cf_html,
                    CF_HDROP,
                    CF_DIB,
                    CF_DIBV5,
                    CF_BITMAP,
                ];
                let picked = clipboard.get_priority_clipboard_format(&priority);
                if picked > 0 {
                    Some(picked as u32)
                } else {
                    None
                }
            }
        };

        self.preview_text = match chosen {
            None => String::new(),
            Some(CF_UNICODETEXT) => clipboard
                .get_clipboard_data(CF_UNICODETEXT)
                .map(|b| decode_utf16le_nul(&b))
                .unwrap_or_default(),
            Some(CF_TEXT) => clipboard
                .get_clipboard_data(CF_TEXT)
                .map(|b| decode_cp1252_nul(&b))
                .unwrap_or_default(),
            Some(CF_OEMTEXT) => clipboard
                .get_clipboard_data(CF_OEMTEXT)
                .map(|b| decode_cp437_nul(&b))
                .unwrap_or_default(),
            Some(fmt) if fmt == cf_rtf => clipboard
                .get_clipboard_data(cf_rtf)
                .map(|b| rtf_to_plain_text(&b))
                .unwrap_or_default(),
            Some(fmt) if fmt == cf_html => clipboard
                .get_clipboard_data(cf_html)
                .and_then(|b| parse_cf_html(&b))
                .map(|doc| doc.fragment)
                .unwrap_or_default(),
            Some(CF_HDROP) => clipboard
                .get_clipboard_data(CF_HDROP)
                .and_then(|b| parse_hdrop(&b))
                .map(|p| p.files.join("\r\n"))
                .unwrap_or_default(),
            Some(fmt @ (CF_DIB | CF_DIBV5)) => clipboard
                .get_clipboard_data(fmt)
                .and_then(|b| ClipboardBitmap::from_dib_bytes(&b))
                .map(|bmp| format!("DIB {}x{} (32-bit BGRA)", bmp.width, bmp.height))
                .unwrap_or_default(),
            Some(CF_BITMAP) => clipboard
                .get_clipboard_data(CF_BITMAP)
                .and_then(|b| ClipboardBitmap::from_cf_bitmap_bytes(&b))
                .map(|bmp| format!("Bitmap {}x{}", bmp.width, bmp.height))
                .unwrap_or_default(),
            Some(other) => format!("Format 0x{:04X}", other),
        };

        clipboard.close_clipboard()?;
        Ok(())
    }
}

/// Human-readable display name for predefined and registered clipboard formats.
pub fn format_display_name(clipboard: &mut Win32Clipboard, format: u32) -> String {
    match format {
        CF_TEXT => "CF_TEXT".to_string(),
        CF_BITMAP => "CF_BITMAP".to_string(),
        CF_METAFILEPICT => "CF_METAFILEPICT".to_string(),
        CF_SYLK => "CF_SYLK".to_string(),
        CF_DIF => "CF_DIF".to_string(),
        CF_TIFF => "CF_TIFF".to_string(),
        CF_OEMTEXT => "CF_OEMTEXT".to_string(),
        CF_DIB => "CF_DIB".to_string(),
        CF_PALETTE => "CF_PALETTE".to_string(),
        CF_PENDATA => "CF_PENDATA".to_string(),
        CF_RIFF => "CF_RIFF".to_string(),
        CF_WAVE => "CF_WAVE".to_string(),
        CF_UNICODETEXT => "CF_UNICODETEXT".to_string(),
        CF_ENHMETAFILE => "CF_ENHMETAFILE".to_string(),
        CF_HDROP => "CF_HDROP".to_string(),
        CF_LOCALE => "CF_LOCALE".to_string(),
        CF_DIBV5 => "CF_DIBV5".to_string(),
        CF_OWNERDISPLAY => "CF_OWNERDISPLAY".to_string(),
        f if (REGISTERED_FORMAT_MIN..=REGISTERED_FORMAT_MAX).contains(&f) => clipboard
            .get_clipboard_format_name_w(f, 256)
            .unwrap_or_else(|_| format!("0x{:04X}", f)),
        f => format!("0x{:04X}", f),
    }
}

// ============================================================================
// Little-Endian & Hex Helpers
// ============================================================================

#[inline]
fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

#[inline]
fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

#[inline]
fn read_i32_le(bytes: &[u8], off: usize) -> i32 {
    i32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

#[inline]
fn extract_masked_channel(pixel: u32, mask: u32) -> u8 {
    if mask == 0 {
        return 0;
    }
    let shift = mask.trailing_zeros();
    let shifted_mask = mask >> shift;
    let bits = shifted_mask.count_ones();
    if bits == 0 {
        return 0;
    }
    let val = (pixel & mask) >> shift;
    if bits >= 8 {
        (val >> (bits - 8)) as u8
    } else {
        ((val * 255 + (shifted_mask / 2)) / shifted_mask) as u8
    }
}

#[inline]
fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn register_and_query_dynamic_formats_case_insensitive() {
        let mut cb = Win32Clipboard::new();
        let rtf1 = cb.register_clipboard_format_w("Rich Text Format").unwrap();
        let rtf2 = cb.register_clipboard_format_w("RICH TEXT FORMAT").unwrap();
        assert_eq!(rtf1, rtf2);
        assert_eq!(rtf1, CF_RTF_DEFAULT);

        let html = cb.register_clipboard_format_w("html format").unwrap();
        assert_eq!(html, CF_HTML_DEFAULT);

        let custom = cb.register_clipboard_format_w("CustomApp.Payload.v1").unwrap();
        assert!((REGISTERED_FORMAT_MIN..=REGISTERED_FORMAT_MAX).contains(&custom));
        assert_eq!(
            cb.get_clipboard_format_name_w(custom, 64).unwrap(),
            "CustomApp.Payload.v1"
        );
        // Truncation respects max_chars - 1 (leaving room for NUL).
        assert_eq!(cb.get_clipboard_format_name_w(custom, 7).unwrap(), "Custom");

        // ANSI registration and retrieval.
        let custom_a = cb
            .register_clipboard_format_a(b"CustomApp.Payload.v1\0")
            .unwrap();
        assert_eq!(custom_a, custom);
        assert_eq!(
            cb.get_clipboard_format_name_a(custom, 64).unwrap(),
            b"CustomApp.Payload.v1"
        );

        // Predefined formats fail GetClipboardFormatNameW just like Win32.
        assert!(cb.get_clipboard_format_name_w(CF_TEXT, 64).is_err());
        assert_eq!(cb.last_error(), ERROR_INVALID_PARAMETER);

        // Empty format name is rejected.
        assert!(cb.register_clipboard_format_w("").is_err());
        assert_eq!(cb.last_error(), ERROR_INVALID_PARAMETER);
    }

    #[test]
    fn open_close_owner_and_sequence_number_lifecycle() {
        let mut cb = Win32Clipboard::new();
        let seq0 = cb.get_clipboard_sequence_number();
        assert_eq!(cb.get_open_clipboard_window(), 0);
        assert_eq!(cb.get_clipboard_owner(), 0);

        // Operations while closed fail with ERROR_CLIPBOARD_NOT_OPEN.
        assert_eq!(cb.empty_clipboard(), Err(ClipboardError::NotOpen));
        assert_eq!(cb.last_error(), ERROR_CLIPBOARD_NOT_OPEN);
        assert_eq!(cb.close_clipboard(), Err(ClipboardError::NotOpen));

        cb.open_clipboard(0x1001).unwrap();
        assert_eq!(cb.get_open_clipboard_window(), 0x1001);

        // Second window cannot open while already open by 0x1001.
        assert_eq!(
            cb.open_clipboard(0x2002),
            Err(ClipboardError::AlreadyOpenByOther { opener: 0x1001 })
        );
        assert_eq!(cb.last_error(), ERROR_ACCESS_DENIED);

        cb.empty_clipboard().unwrap();
        assert_eq!(cb.get_clipboard_owner(), 0x1001);
        assert_eq!(cb.get_clipboard_sequence_number(), seq0 + 1);

        cb.set_clipboard_data(CF_TEXT, Some(b"hello\0".to_vec())).unwrap();
        assert_eq!(cb.get_clipboard_sequence_number(), seq0 + 2);
        cb.close_clipboard().unwrap();
        assert_eq!(cb.get_open_clipboard_window(), 0);

        // New owner emptying emits WM_DESTROYCLIPBOARD to previous owner 0x1001.
        cb.open_clipboard(0x2002).unwrap();
        cb.empty_clipboard().unwrap();
        cb.close_clipboard().unwrap();
        assert_eq!(cb.get_clipboard_owner(), 0x2002);

        let msgs = cb.drain_messages();
        assert!(msgs.iter().any(|m| m.hwnd == 0x1001 && m.msg == WM_DESTROYCLIPBOARD));
    }

    #[test]
    fn text_synthesis_unicode_cp1252_cp437_roundtrip() {
        let mut cb = Win32Clipboard::new();
        let sample = "Caf\u{00E9} \u{20AC}100 \u{00A3}50";

        cb.open_clipboard(0x100).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(CF_UNICODETEXT, Some(encode_utf16le_nul(sample)))
            .unwrap();

        assert!(cb.is_clipboard_format_available(CF_UNICODETEXT));
        assert!(cb.is_clipboard_format_available(CF_TEXT));
        assert!(cb.is_clipboard_format_available(CF_OEMTEXT));
        assert_eq!(cb.count_clipboard_formats(), 3);

        // Synthesize CF_TEXT (CP1252 preserves Euro 0x80 and e-acute 0xE9 and pound 0xA3).
        let ansi = cb.get_clipboard_data(CF_TEXT).unwrap();
        assert_eq!(*ansi.last().unwrap(), 0);
        assert!(ansi.contains(&0x80)); // Euro in CP1252
        assert_eq!(decode_cp1252_nul(&ansi), sample);

        // Synthesize CF_OEMTEXT (CP437 preserves e-acute 0x82 and pound 0x9C; Euro falls back to '?').
        let oem = cb.get_clipboard_data(CF_OEMTEXT).unwrap();
        assert_eq!(*oem.last().unwrap(), 0);
        assert!(oem.contains(&0x82)); // e-acute in CP437
        assert!(oem.contains(&0x9C)); // pound in CP437
        assert_eq!(decode_cp437_nul(&oem), "Caf\u{00E9} ?100 \u{00A3}50");

        cb.close_clipboard().unwrap();
    }

    #[test]
    fn text_synthesis_from_oemtext_box_drawing_to_unicode() {
        let mut cb = Win32Clipboard::new();
        // CP437 box drawing: 0xDA (top-left), 0xC4 (horiz), 0xBF (top-right)
        let oem_bytes = vec![0xDA, 0xC4, 0xBF, 0x00];

        cb.open_clipboard(0x101).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(CF_OEMTEXT, Some(oem_bytes)).unwrap();

        let wide = cb.get_clipboard_data(CF_UNICODETEXT).unwrap();
        assert_eq!(decode_utf16le_nul(&wide), "\u{250C}\u{2500}\u{2510}");
        cb.close_clipboard().unwrap();
    }

    #[test]
    fn enum_and_priority_clipboard_formats() {
        let mut cb = Win32Clipboard::new();
        assert_eq!(cb.get_priority_clipboard_format(&[CF_TEXT, CF_DIB]), 0);

        cb.open_clipboard(0x200).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(CF_TEXT, Some(b"abc\0".to_vec())).unwrap();

        // Priority picks first available (including synthesized CF_UNICODETEXT).
        assert_eq!(
            cb.get_priority_clipboard_format(&[CF_DIB, CF_UNICODETEXT, CF_TEXT]),
            CF_UNICODETEXT as i32
        );
        // Clipboard non-empty, no match -> -1.
        assert_eq!(cb.get_priority_clipboard_format(&[CF_DIB, CF_HDROP]), -1);

        // Enumerate all formats: explicit CF_TEXT plus synthesized CF_UNICODETEXT and CF_OEMTEXT.
        let mut enumerated = Vec::new();
        let mut f = 0;
        loop {
            f = cb.enum_clipboard_formats(f).unwrap();
            if f == 0 {
                break;
            }
            enumerated.push(f);
        }
        assert_eq!(enumerated, vec![CF_TEXT, CF_UNICODETEXT, CF_OEMTEXT]);
        cb.close_clipboard().unwrap();
    }

    #[test]
    fn image_synthesis_bitmap_dib_and_dibv5_roundtrip() {
        // 2x2 BGRA bitmap: top-left red, top-right green, bottom-left blue, bottom-right white.
        let pixels = vec![
            0x00, 0x00, 0xFF, 0xFF, // (0,0) red
            0x00, 0xFF, 0x00, 0xFF, // (1,0) green
            0xFF, 0x00, 0x00, 0xFF, // (0,1) blue
            0xFF, 0xFF, 0xFF, 0x80, // (1,1) semi-transparent white
        ];
        let bmp = ClipboardBitmap::new(2, 2, pixels.clone()).unwrap();

        let mut cb = Win32Clipboard::new();
        cb.open_clipboard(0x300).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(CF_BITMAP, Some(bmp.to_cf_bitmap_bytes()))
            .unwrap();

        assert!(cb.is_clipboard_format_available(CF_BITMAP));
        assert!(cb.is_clipboard_format_available(CF_DIB));
        assert!(cb.is_clipboard_format_available(CF_DIBV5));

        let dib = cb.get_clipboard_data(CF_DIB).unwrap();
        let hdr = BitmapInfoHeader::from_bytes(&dib).unwrap();
        assert_eq!(hdr.bi_size, 40);
        assert_eq!(hdr.bi_width, 2);
        assert_eq!(hdr.bi_height, 2);
        assert_eq!(hdr.bi_bit_count, 32);

        let dibv5 = cb.get_clipboard_data(CF_DIBV5).unwrap();
        let v5 = BitmapV5Header::from_bytes(&dibv5).unwrap();
        assert_eq!(v5.info.bi_size, 124);
        assert_eq!(v5.b_v5_cs_type, LCS_SRGB);
        assert_eq!(v5.b_v5_alpha_mask, 0xFF00_0000);

        let roundtrip_from_dib = ClipboardBitmap::from_dib_bytes(&dib).unwrap();
        assert_eq!(roundtrip_from_dib.bgra_pixels, pixels);

        let roundtrip_from_v5 = ClipboardBitmap::from_dib_bytes(&dibv5).unwrap();
        assert_eq!(roundtrip_from_v5.bgra_pixels, pixels);

        // Standalone dib <-> dibv5 helpers.
        let v5_2 = dib_to_dibv5(&dib).unwrap();
        let dib_2 = dibv5_to_dib(&v5_2).unwrap();
        assert_eq!(dib_2, dib);

        cb.close_clipboard().unwrap();
    }

    #[test]
    fn dib_24bit_padded_stride_and_top_down_support() {
        // 1x2 24-bit top-down DIB (biHeight = -2), each row padded to 4 bytes (3 bytes + 1 pad).
        let hdr = BitmapInfoHeader {
            bi_size: 40,
            bi_width: 1,
            bi_height: -2,
            bi_planes: 1,
            bi_bit_count: 24,
            bi_compression: BI_RGB,
            bi_size_image: 8,
            bi_x_pels_per_meter: 0,
            bi_y_pels_per_meter: 0,
            bi_clr_used: 0,
            bi_clr_important: 0,
        };
        let mut dib = Vec::new();
        dib.extend_from_slice(&hdr.to_bytes());
        dib.extend_from_slice(&[0x11, 0x22, 0x33, 0x00]); // row 0 (top)
        dib.extend_from_slice(&[0x44, 0x55, 0x66, 0x00]); // row 1 (bottom)

        let bmp = ClipboardBitmap::from_dib_bytes(&dib).unwrap();
        assert_eq!(bmp.width, 1);
        assert_eq!(bmp.height, 2);
        assert_eq!(
            bmp.bgra_pixels,
            vec![0x11, 0x22, 0x33, 0xFF, 0x44, 0x55, 0x66, 0xFF]
        );
    }

    #[test]
    fn hdrop_unicode_and_ansi_with_drag_query_file_w() {
        let paths = ["C:\\Users\\vida\\readme.txt", "C:\\Windows\\notepad.exe"];
        let hdrop_w = build_hdrop_unicode(&paths, 120, 240, false);
        assert_eq!(DropFilesHeader::from_bytes(&hdrop_w).unwrap().p_files, 20);
        assert_eq!(DropFilesHeader::from_bytes(&hdrop_w).unwrap().f_wide, 1);

        assert_eq!(
            drag_query_file_w(&hdrop_w, DRAG_QUERY_FILE_COUNT, 0).unwrap(),
            DragQueryResult::Count(2)
        );
        assert_eq!(
            drag_query_file_w(&hdrop_w, 0, 0).unwrap(),
            DragQueryResult::RequiredLength(paths[0].len())
        );
        assert_eq!(
            drag_query_file_w(&hdrop_w, 1, 260).unwrap(),
            DragQueryResult::Path {
                text: paths[1].to_string(),
                chars_copied: paths[1].len(),
            }
        );
        // Buffer truncation to 11 chars (10 + NUL).
        assert_eq!(
            drag_query_file_w(&hdrop_w, 1, 11).unwrap(),
            DragQueryResult::Path {
                text: "C:\\Windows".to_string(),
                chars_copied: 10,
            }
        );
        assert_eq!(drag_query_point(&hdrop_w).unwrap(), (120, 240, true));

        // ANSI HDROP (fWide = 0) round-trips cleanly through DragQueryFileW as well.
        let hdrop_a = build_hdrop_ansi(&["C:\\Caf\u{00E9}\\notes.txt"], 5, 10, true);
        assert_eq!(DropFilesHeader::from_bytes(&hdrop_a).unwrap().f_wide, 0);
        assert_eq!(drag_query_point(&hdrop_a).unwrap(), (5, 10, false));
        assert_eq!(
            drag_query_file_w(&hdrop_a, 0, 260).unwrap(),
            DragQueryResult::Path {
                text: "C:\\Caf\u{00E9}\\notes.txt".to_string(),
                chars_copied: 17,
            }
        );
    }

    #[test]
    fn rtf_extraction_and_plain_text_fallback_synthesis() {
        let rtf = br#"{\rtf1\ansi\ansicpg1252\deff0{\fonttbl{\f0 Arial;}}{\colortbl;\red0\green0\blue0;}{\*\generator vibeOS;}Hello {\b world}!\par Caf\'e9 \u8364?100\tab \{ok\}}"#;
        assert!(is_valid_rtf(rtf));

        let mut cb = Win32Clipboard::new();
        let cf_rtf = cb.cf_rtf();
        cb.open_clipboard(0x400).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(cf_rtf, Some(rtf.to_vec())).unwrap();

        // Plain-text formats are synthesized on demand from CF_RTF.
        assert!(cb.is_clipboard_format_available(CF_UNICODETEXT));
        assert!(cb.is_clipboard_format_available(CF_TEXT));
        assert!(cb.is_clipboard_format_available(CF_OEMTEXT));

        let wide = cb.get_clipboard_data(CF_UNICODETEXT).unwrap();
        assert_eq!(
            decode_utf16le_nul(&wide),
            "Hello world!\r\nCaf\u{00E9} \u{20AC}100\t{ok}"
        );

        // Plain text -> RTF -> plain text round-trip.
        let generated = plain_text_to_rtf("Line 1\r\nLine 2 \u{20AC}");
        assert!(is_valid_rtf(&generated));
        assert_eq!(rtf_to_plain_text(&generated), "Line 1\r\nLine 2 \u{20AC}");
        cb.close_clipboard().unwrap();
    }

    #[test]
    fn cf_html_build_and_parse_exact_offsets() {
        let raw = build_cf_html("<b>Hello</b>", Some("https://example.test/page"));
        let doc = parse_cf_html(&raw).unwrap();
        assert_eq!(doc.version, "0.9");
        assert_eq!(doc.fragment, "<b>Hello</b>");
        assert_eq!(doc.source_url.as_deref(), Some("https://example.test/page"));
        assert!(doc.html.contains("<!--StartFragment--><b>Hello</b><!--EndFragment-->"));
    }

    #[test]
    fn delayed_rendering_wm_renderformat_and_wm_renderallformats() {
        let mut cb = Win32Clipboard::new();
        cb.open_clipboard(0x500).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(CF_UNICODETEXT, None).unwrap();
        cb.set_clipboard_data(CF_DIB, None).unwrap();
        cb.close_clipboard().unwrap();
        let _ = cb.drain_messages();

        // Reading without a renderer queues WM_RENDERFORMAT and reports DelayedRenderPending.
        cb.open_clipboard(0x501).unwrap();
        assert_eq!(
            cb.get_clipboard_data(CF_UNICODETEXT),
            Err(ClipboardError::DelayedRenderPending {
                owner: 0x500,
                format: CF_UNICODETEXT,
            })
        );
        let msgs = cb.drain_messages();
        assert_eq!(
            msgs,
            vec![ClipboardMessage {
                hwnd: 0x500,
                msg: WM_RENDERFORMAT,
                wparam: CF_UNICODETEXT as usize,
                lparam: 0,
            }]
        );

        // Reading with an inline renderer materializes and caches the payload.
        let data = cb
            .get_clipboard_data_with_renderer(CF_UNICODETEXT, |owner, fmt| {
                assert_eq!(owner, 0x500);
                assert_eq!(fmt, CF_UNICODETEXT);
                Some(encode_utf16le_nul("Rendered on demand"))
            })
            .unwrap();
        assert_eq!(decode_utf16le_nul(&data), "Rendered on demand");
        cb.close_clipboard().unwrap();
        let _ = cb.drain_messages();

        // Destroying owner 0x500 emits WM_RENDERALLFORMATS for remaining delayed CF_DIB.
        let bmp = ClipboardBitmap::new(1, 1, vec![0xAA, 0xBB, 0xCC, 0xFF]).unwrap();
        let dib_bytes = bmp.to_dib_bytes();
        cb.on_window_destroy_with_renderer(0x500, |owner, fmt| {
            assert_eq!(owner, 0x500);
            if fmt == CF_DIB {
                Some(dib_bytes.clone())
            } else {
                None
            }
        });
        assert_eq!(cb.get_clipboard_owner(), 0);
        let destroy_msgs = cb.drain_messages();
        assert!(destroy_msgs
            .iter()
            .any(|m| m.hwnd == 0x500 && m.msg == WM_RENDERALLFORMATS));

        // Materialized CF_DIB survives after owner destruction.
        cb.open_clipboard(0x502).unwrap();
        assert_eq!(cb.get_clipboard_data(CF_DIB).unwrap(), dib_bytes);
        cb.close_clipboard().unwrap();
    }

    #[test]
    fn format_listeners_and_legacy_viewer_chain_notifications() {
        let mut cb = Win32Clipboard::new();
        cb.add_clipboard_format_listener(0x701).unwrap();
        cb.add_clipboard_format_listener(0x702).unwrap();
        assert!(cb.add_clipboard_format_listener(0x701).is_err());

        // Legacy viewer chain: 0x801 then 0x802 (0x802 becomes head, returns 0x801).
        assert_eq!(cb.set_clipboard_viewer(0x801).unwrap(), 0);
        assert_eq!(cb.set_clipboard_viewer(0x802).unwrap(), 0x801);
        assert_eq!(cb.get_clipboard_viewer(), 0x802);

        // Initial WM_DRAWCLIPBOARD sent when each viewer joined.
        let init_msgs = cb.drain_messages();
        assert_eq!(init_msgs.len(), 2);
        assert_eq!(init_msgs[0].hwnd, 0x801);
        assert_eq!(init_msgs[0].msg, WM_DRAWCLIPBOARD);
        assert_eq!(init_msgs[1].hwnd, 0x802);
        assert_eq!(init_msgs[1].msg, WM_DRAWCLIPBOARD);

        // Mutate clipboard and close -> emits WM_CLIPBOARDUPDATE to listeners and WM_DRAWCLIPBOARD to chain head.
        cb.open_clipboard(0x900).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(CF_TEXT, Some(b"update\0".to_vec())).unwrap();
        cb.close_clipboard().unwrap();

        let update_msgs = cb.drain_messages();
        assert_eq!(
            update_msgs,
            vec![
                ClipboardMessage {
                    hwnd: 0x701,
                    msg: WM_CLIPBOARDUPDATE,
                    wparam: 0,
                    lparam: 0,
                },
                ClipboardMessage {
                    hwnd: 0x702,
                    msg: WM_CLIPBOARDUPDATE,
                    wparam: 0,
                    lparam: 0,
                },
                ClipboardMessage {
                    hwnd: 0x802,
                    msg: WM_DRAWCLIPBOARD,
                    wparam: 0,
                    lparam: 0,
                },
            ]
        );

        // Removing non-head viewer 0x801 sends WM_CHANGECBCHAIN to head 0x802.
        assert!(cb.change_clipboard_chain(0x801, 0));
        let chain_msgs = cb.drain_messages();
        assert_eq!(
            chain_msgs,
            vec![ClipboardMessage {
                hwnd: 0x802,
                msg: WM_CHANGECBCHAIN,
                wparam: 0x801,
                lparam: 0,
            }]
        );

        // Removing listener stops further notifications to it.
        cb.remove_clipboard_format_listener(0x701).unwrap();
        cb.open_clipboard(0x900).unwrap();
        cb.empty_clipboard().unwrap();
        cb.close_clipboard().unwrap();
        let after = cb.drain_messages();
        assert!(!after.iter().any(|m| m.hwnd == 0x701));
        assert!(after.iter().any(|m| m.hwnd == 0x702 && m.msg == WM_CLIPBOARDUPDATE));
    }

    #[test]
    fn shared_store_bridges_win32_user32_and_ole_clipboard() {
        let store = SharedClipboardStore::new();

        // 1. Publish via OLE OleSetClipboard -> readable via Win32 GetClipboardData (including synthesis).
        let obj = OleClipboardDataObject::new(42)
            .with_format(CF_UNICODETEXT, encode_utf16le_nul("OLE to Win32"))
            .with_format(CF_HDROP, build_hdrop_unicode(&["C:\\a.txt"], 0, 0, false));
        assert_eq!(store.ole_set_clipboard(Some(obj)), S_OK);
        assert_eq!(store.ole_is_current_clipboard(42), S_OK);
        assert_eq!(store.ole_is_current_clipboard(99), S_FALSE);

        {
            let mut cb = store.lock();
            cb.open_clipboard(0xA00).unwrap();
            let ansi = cb.get_clipboard_data(CF_TEXT).unwrap();
            assert_eq!(decode_cp1252_nul(&ansi), "OLE to Win32");
            let hdrop = cb.get_clipboard_data(CF_HDROP).unwrap();
            assert_eq!(
                drag_query_file_w(&hdrop, DRAG_QUERY_FILE_COUNT, 0).unwrap(),
                DragQueryResult::Count(1)
            );
            cb.close_clipboard().unwrap();
        }

        // 2. OleFlushClipboard preserves data while detaching object ownership.
        assert_eq!(store.ole_flush_clipboard(), S_OK);
        assert_eq!(store.ole_is_current_clipboard(42), S_FALSE);
        assert!(store.lock().is_ole_flushed());
        let fetched = store.ole_get_clipboard().unwrap();
        assert_eq!(
            decode_utf16le_nul(fetched.get_format(CF_UNICODETEXT).unwrap()),
            "OLE to Win32"
        );
        assert!(fetched.get_format(CF_TEXT).is_some());

        // 3. Publish via Win32 SetClipboardData -> readable via OleGetClipboard / ole32_hot bridge.
        {
            let mut cb = store.lock();
            cb.open_clipboard(0xA01).unwrap();
            cb.empty_clipboard().unwrap();
            cb.set_clipboard_data(CF_TEXT, Some(encode_cp1252_nul("Win32 to OLE")))
                .unwrap();
            cb.close_clipboard().unwrap();
        }
        let hot = store.ole_get_hot_clipboard().unwrap();
        assert_eq!(
            decode_utf16le_nul(hot.get_format(CF_UNICODETEXT).unwrap()),
            "Win32 to OLE"
        );
    }

    #[test]
    fn clipbrd_viewer_app_state_machine_and_dialog_specs() {
        assert_eq!(DLG_CLIPBRD_CLEAR.res_id, IDD_CLIPBRD_CLEAR_CONFIRM);
        assert_eq!(DLG_CLIPBRD_CLEAR.controls.len(), 4);
        assert_eq!(DLG_CLIPBRD_INSPECTOR.res_id, IDD_CLIPBRD_FORMAT_INSPECTOR);
        assert_eq!(DLG_CLIPBRD_INSPECTOR.controls.len(), 7);
        assert_eq!(CLIPBRD_MAIN_MENU.len(), 4);

        let mut cb = Win32Clipboard::new();
        let mut viewer = ClipboardViewerApp::new(0xB00);
        viewer.attach(&mut cb).unwrap();

        cb.open_clipboard(0xB01).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(
            CF_HDROP,
            Some(build_hdrop_unicode(&["C:\\foo.txt", "C:\\bar.txt"], 0, 0, false)),
        )
        .unwrap();
        cb.close_clipboard().unwrap();

        let msgs = cb.drain_messages();
        assert!(msgs.iter().any(|m| m.hwnd == 0xB00 && m.msg == WM_CLIPBOARDUPDATE));

        assert!(viewer
            .handle_message(&mut cb, WM_CLIPBOARDUPDATE, 0)
            .unwrap());
        assert_eq!(viewer.preview_text, "C:\\foo.txt\r\nC:\\bar.txt");

        // Edit -> Delete clears the clipboard and updates preview.
        assert!(viewer
            .handle_message(&mut cb, WM_COMMAND, IDM_CLIPBRD_DELETE as usize)
            .unwrap());
        assert!(viewer.preview_text.is_empty());
        assert_eq!(cb.count_clipboard_formats(), 0);
    }

    #[test]
    fn cf_unicodetext_roundtrip_surrogates_cjk_crlf_and_empty() {
        let mut cb = Win32Clipboard::new();
        let text = "Hello \u{4E16}\u{754C}!\r\nEmoji: \u{1F600}\u{1F680}\r\nCaf\u{00E9} \u{20AC}";

        cb.open_clipboard(0xC01).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(CF_UNICODETEXT, Some(encode_utf16le_nul(text)))
            .unwrap();
        cb.close_clipboard().unwrap();

        cb.open_clipboard(0xC02).unwrap();
        let raw = cb.get_clipboard_data(CF_UNICODETEXT).unwrap();
        assert_eq!(raw.len() % 2, 0);
        assert_eq!(&raw[raw.len() - 2..], &[0, 0]);
        assert_eq!(decode_utf16le_nul(&raw), text);

        // Synthesized CF_TEXT replaces unrepresentable CJK/emoji with '?' while preserving CP1252.
        let ansi = cb.get_clipboard_data(CF_TEXT).unwrap();
        assert_eq!(
            decode_cp1252_nul(&ansi),
            "Hello ??!\r\nEmoji: ??\r\nCaf\u{00E9} \u{20AC}"
        );
        cb.close_clipboard().unwrap();

        // Empty string round-trip produces a 2-byte NUL UTF-16LE buffer.
        cb.open_clipboard(0xC01).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(CF_UNICODETEXT, Some(encode_utf16le_nul("")))
            .unwrap();
        let empty_raw = cb.get_clipboard_data(CF_UNICODETEXT).unwrap();
        assert_eq!(empty_raw, vec![0, 0]);
        assert_eq!(decode_utf16le_nul(&empty_raw), "");
        cb.close_clipboard().unwrap();
    }

    #[test]
    fn cf_dib_bitfields_rgba_rgb565_rgb555_and_8bpp_palette() {
        // 1. 32-bit BI_BITFIELDS (40-byte BITMAPINFOHEADER + 3 RGBA masks, no alpha mask -> alpha 0xFF).
        let hdr32 = BitmapInfoHeader {
            bi_size: BITMAPINFOHEADER_SIZE as u32,
            bi_width: 2,
            bi_height: -1, // top-down
            bi_planes: 1,
            bi_bit_count: 32,
            bi_compression: BI_BITFIELDS,
            bi_size_image: 8,
            bi_x_pels_per_meter: 0,
            bi_y_pels_per_meter: 0,
            bi_clr_used: 0,
            bi_clr_important: 0,
        };
        let mut dib32 = Vec::new();
        dib32.extend_from_slice(&hdr32.to_bytes());
        // Red in low byte (RGBA order) instead of BGRA.
        dib32.extend_from_slice(&0x0000_00FFu32.to_le_bytes()); // R mask
        dib32.extend_from_slice(&0x0000_FF00u32.to_le_bytes()); // G mask
        dib32.extend_from_slice(&0x00FF_0000u32.to_le_bytes()); // B mask
        // Pixel 0: R=0xAA, G=0xBB, B=0xCC -> 0x00CC_BBAA
        dib32.extend_from_slice(&0x00CC_BBAAu32.to_le_bytes());
        // Pixel 1: R=0x10, G=0x20, B=0x30 -> 0x0030_2010
        dib32.extend_from_slice(&0x0030_2010u32.to_le_bytes());

        let mut cb = Win32Clipboard::new();
        cb.open_clipboard(0xD01).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(CF_DIB, Some(dib32)).unwrap();
        let synthesized_bmp =
            ClipboardBitmap::from_cf_bitmap_bytes(&cb.get_clipboard_data(CF_BITMAP).unwrap())
                .unwrap();
        assert_eq!(
            synthesized_bmp.bgra_pixels,
            vec![0xCC, 0xBB, 0xAA, 0xFF, 0x30, 0x20, 0x10, 0xFF]
        );
        cb.close_clipboard().unwrap();

        // 2. 16-bit BI_BITFIELDS (RGB565: R=0xF800, G=0x07E0, B=0x001F).
        let hdr565 = BitmapInfoHeader {
            bi_size: BITMAPINFOHEADER_SIZE as u32,
            bi_width: 2,
            bi_height: -1,
            bi_planes: 1,
            bi_bit_count: 16,
            bi_compression: BI_BITFIELDS,
            bi_size_image: 4,
            bi_x_pels_per_meter: 0,
            bi_y_pels_per_meter: 0,
            bi_clr_used: 0,
            bi_clr_important: 0,
        };
        let mut dib565 = Vec::new();
        dib565.extend_from_slice(&hdr565.to_bytes());
        dib565.extend_from_slice(&0x0000_F800u32.to_le_bytes());
        dib565.extend_from_slice(&0x0000_07E0u32.to_le_bytes());
        dib565.extend_from_slice(&0x0000_001Fu32.to_le_bytes());
        dib565.extend_from_slice(&0xF800u16.to_le_bytes()); // pure red
        dib565.extend_from_slice(&0x07E0u16.to_le_bytes()); // pure green
        let bmp565 = ClipboardBitmap::from_dib_bytes(&dib565).unwrap();
        assert_eq!(
            bmp565.bgra_pixels,
            vec![0x00, 0x00, 0xFF, 0xFF, 0x00, 0xFF, 0x00, 0xFF]
        );

        // 3. 16-bit BI_RGB (RGB555).
        let hdr555 = BitmapInfoHeader {
            bi_size: BITMAPINFOHEADER_SIZE as u32,
            bi_width: 1,
            bi_height: -1,
            bi_planes: 1,
            bi_bit_count: 16,
            bi_compression: BI_RGB,
            bi_size_image: 4,
            bi_x_pels_per_meter: 0,
            bi_y_pels_per_meter: 0,
            bi_clr_used: 0,
            bi_clr_important: 0,
        };
        let mut dib555 = Vec::new();
        dib555.extend_from_slice(&hdr555.to_bytes());
        dib555.extend_from_slice(&0x001Fu16.to_le_bytes()); // pure blue + 2 pad bytes
        dib555.extend_from_slice(&[0, 0]);
        let bmp555 = ClipboardBitmap::from_dib_bytes(&dib555).unwrap();
        assert_eq!(bmp555.bgra_pixels, vec![0xFF, 0x00, 0x00, 0xFF]);

        // 4. 8-bit palettized BI_RGB with 2 palette entries.
        let hdr8 = BitmapInfoHeader {
            bi_size: BITMAPINFOHEADER_SIZE as u32,
            bi_width: 2,
            bi_height: -1,
            bi_planes: 1,
            bi_bit_count: 8,
            bi_compression: BI_RGB,
            bi_size_image: 4,
            bi_x_pels_per_meter: 0,
            bi_y_pels_per_meter: 0,
            bi_clr_used: 2,
            bi_clr_important: 2,
        };
        let mut dib8 = Vec::new();
        dib8.extend_from_slice(&hdr8.to_bytes());
        dib8.extend_from_slice(&[0x00, 0x00, 0xFF, 0x00]); // idx 0: red
        dib8.extend_from_slice(&[0xFF, 0x00, 0x00, 0x00]); // idx 1: blue
        dib8.extend_from_slice(&[0, 1, 0, 0]); // row (2 pixels + 2 pad)
        let bmp8 = ClipboardBitmap::from_dib_bytes(&dib8).unwrap();
        assert_eq!(
            bmp8.bgra_pixels,
            vec![0x00, 0x00, 0xFF, 0xFF, 0xFF, 0x00, 0x00, 0xFF]
        );

        // 5. Malformed DIB with overflowed biClrUsed is rejected without panic.
        let bad_hdr = BitmapInfoHeader {
            bi_size: BITMAPINFOHEADER_SIZE as u32,
            bi_width: 1,
            bi_height: 1,
            bi_planes: 1,
            bi_bit_count: 32,
            bi_compression: BI_RGB,
            bi_size_image: 4,
            bi_x_pels_per_meter: 0,
            bi_y_pels_per_meter: 0,
            bi_clr_used: u32::MAX,
            bi_clr_important: 0,
        };
        assert!(ClipboardBitmap::from_dib_bytes(&bad_hdr.to_bytes()).is_err());
    }

    #[test]
    fn cf_hdrop_clipboard_roundtrip_unicode_ansi_empty_and_embedded_nul() {
        let mut cb = Win32Clipboard::new();
        let paths = [
            "C:\\Users\\vida\\My Docs\\\u{65E5}\u{672C}\u{8A9E}.txt",
            "C:\\Program Files\\vibeOS\\app\0name.exe",
        ];
        let payload = build_hdrop_unicode(&paths, -16, 48, false);

        cb.open_clipboard(0xE01).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(CF_HDROP, Some(payload)).unwrap();
        cb.close_clipboard().unwrap();

        cb.open_clipboard(0xE02).unwrap();
        let fetched = cb.get_clipboard_data(CF_HDROP).unwrap();
        cb.close_clipboard().unwrap();

        let parsed = parse_hdrop(&fetched).unwrap();
        assert_eq!(parsed.header.pt_x, -16);
        assert_eq!(parsed.header.pt_y, 48);
        assert_eq!(parsed.files.len(), 2);
        assert_eq!(parsed.files[0], paths[0]);
        assert_eq!(parsed.files[1], "C:\\Program Files\\vibeOS\\appname.exe");

        // DragQueryFileW edge cases: max_chars == 1 (only room for NUL) and out-of-range index.
        assert_eq!(
            drag_query_file_w(&fetched, 0, 1).unwrap(),
            DragQueryResult::Path {
                text: String::new(),
                chars_copied: 0,
            }
        );
        assert!(drag_query_file_w(&fetched, 2, 260).is_err());

        // Empty HDROP list round-trips cleanly.
        let empty_hdrop = build_hdrop_unicode(&[], 0, 0, true);
        assert_eq!(
            drag_query_file_w(&empty_hdrop, DRAG_QUERY_FILE_COUNT, 0).unwrap(),
            DragQueryResult::Count(0)
        );
        assert_eq!(drag_query_point(&empty_hdrop).unwrap(), (0, 0, false));

        // Truncated or out-of-bounds pFiles header is rejected.
        assert!(parse_hdrop(&[0u8; 10]).is_err());
        let bad_hdr = DropFilesHeader {
            p_files: 99,
            pt_x: 0,
            pt_y: 0,
            f_nc: 0,
            f_wide: 1,
        };
        assert!(parse_hdrop(&bad_hdr.to_bytes()).is_err());
    }

    #[test]
    fn cf_html_clipboard_roundtrip_utf8_trailing_nul_and_malformed_rejection() {
        let mut cb = Win32Clipboard::new();
        let cf_html = cb.cf_html();
        let fragment = "<p>Caf\u{00E9} \u{20AC}100 \u{1F600}</p>";
        let mut raw = build_cf_html(fragment, Some("https://example.test/a\r\nInjected:1"));
        // Simulate real Windows browsers appending a trailing NUL byte.
        raw.push(0);

        cb.open_clipboard(0xF01).unwrap();
        cb.empty_clipboard().unwrap();
        cb.set_clipboard_data(cf_html, Some(raw)).unwrap();
        cb.close_clipboard().unwrap();

        cb.open_clipboard(0xF02).unwrap();
        let fetched = cb.get_clipboard_data(cf_html).unwrap();
        cb.close_clipboard().unwrap();

        let doc = parse_cf_html(&fetched).unwrap();
        assert_eq!(doc.version, "0.9");
        assert_eq!(doc.fragment, fragment);
        assert_eq!(
            doc.source_url.as_deref(),
            Some("https://example.test/aInjected:1")
        );
        assert!(doc.start_html <= doc.start_fragment);
        assert!(doc.end_fragment <= doc.end_html);

        // ClipboardViewerApp previews CF_HTML fragment when it is the active format.
        let mut viewer = ClipboardViewerApp::new(0xF03);
        viewer.refresh(&mut cb).unwrap();
        assert_eq!(viewer.preview_text, fragment);

        // Fragment-only CF_HTML (StartHTML:-1 / EndHTML:-1) parses cleanly.
        let frag_body = "<b>Hello</b>";
        let frag_hdr_template = format!(
            "Version:0.9\r\nStartHTML:-1\r\nEndHTML:-1\r\nStartFragment:{:010}\r\nEndFragment:{:010}\r\n",
            0, 0
        );
        let sf = frag_hdr_template.len();
        let ef = sf + frag_body.len();
        let frag_only = format!(
            "Version:0.9\r\nStartHTML:-1\r\nEndHTML:-1\r\nStartFragment:{:010}\r\nEndFragment:{:010}\r\n{}",
            sf, ef, frag_body
        );
        let parsed_frag_only = parse_cf_html(frag_only.as_bytes()).unwrap();
        assert_eq!(parsed_frag_only.fragment, frag_body);
        assert_eq!(parsed_frag_only.html, frag_body);

        // Malformed CF_HTML: fragment outside HTML range or mid-UTF-8 char offset is rejected.
        let bad_bounds = b"Version:0.9\r\nStartHTML:0000000105\r\nEndHTML:0000000108\r\nStartFragment:0000000100\r\nEndFragment:0000000110\r\n<html></html>";
        assert!(parse_cf_html(bad_bounds).is_err());

        // Mid-UTF-8 boundary: '\u{20AC}' is 3 bytes at the start of fragment.
        let utf8_raw = build_cf_html("\u{20AC}", None);
        let mut s = String::from_utf8(utf8_raw).unwrap();
        let valid_doc = parse_cf_html(s.as_bytes()).unwrap();
        let bad_sf = format!("StartFragment:{:010}", valid_doc.start_fragment + 1);
        let good_sf = format!("StartFragment:{:010}", valid_doc.start_fragment);
        s = s.replacen(&good_sf, &bad_sf, 1);
        assert!(parse_cf_html(s.as_bytes()).is_err());
    }

    #[test]
    fn rtf_roundtrip_with_unicode_surrogate_pairs() {
        let text = "Hello \u{1F600} Caf\u{00E9}\r\nLine 2";
        let rtf = plain_text_to_rtf(text);
        assert!(is_valid_rtf(&rtf));
        assert_eq!(rtf_to_plain_text(&rtf), text);
    }
}
