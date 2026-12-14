#![forbid(unsafe_code)]

//! VBS2 (VibeSnap v2) binary Windows snapshot format encoder, decoder, and IEEE CRC-32 verifier.
//!
//! Wire layout (all integers little-endian):
//! - 32-byte uncompressed outer header:
//!   - `[0..4]`   `magic: u32 = 0x3253_4256` ("VBS2")
//!   - `[4..6]`   `version: u16 = 2`
//!   - `[6]`      `codec: u8` (0 = raw, 1 = brotli-11)
//!   - `[7]`      `edition_id: u8`
//!   - `[8]`      `font_smoothing_mode: u8` (0 = Aliased1Bit, 1 = ClearTypeGdiRgb, 2 = DirectWriteClearType)
//!   - `[9]`      `flags: u8` (bit 0 = dwm_enabled, bit 1 = uxtheme_enabled)
//!   - `[10..12]` `viewport_w: u16`
//!   - `[12..14]` `viewport_h: u16`
//!   - `[14]`     `taskbar_h: u8`
//!   - `[15]`     `titlebar_h: u8`
//!   - `[16..20]` `uncompressed_len: u32`
//!   - `[20..24]` `compressed_len: u32`
//!   - `[24..28]` `payload_crc32: u32` (IEEE CRC-32 of the uncompressed inner payload)
//!   - `[28..32]` `next_hwnd: u32`
//! - Inner binary payload (stored raw when `codec == 0`, or Brotli-11 compressed when `codec == 1`):
//!   - `[0..32]`  `shell_handles`: 8 x `u32`
//!   - `[32..60]` fixed metadata block: `window_count: u16`, `app_count: u16`,
//!                `heap_region_count: u16`, `reserved: u16`, `build: u32`,
//!                8 x `u16` string table offsets (`id`, `name`, `family`, `version`,
//!                `theme_name`, `wallpaper_id`, `wallpaper_name`, `era_frame`)
//!   - `windows[]`: `window_count` x 30-byte records
//!   - `hot_resume_apps[]`: `app_count` x 12-byte records
//!   - `heap_regions[]`: `heap_region_count` variable-length records
//!     (`region_id: u32`, `owner_hwnd: u32`, `base_addr: u32`, `flags: u16`,
//!      `name_off: u16`, `data_len: u32`, `data: [u8; data_len]`)
//!   - Interned UTF-8 string table (deduplicated entries prefixed by `u16` byte length)

use std::collections::HashMap;
use std::fmt;

pub const VBS2_MAGIC: u32 = 0x3253_4256;
pub const VBS2_VERSION: u16 = 2;
pub const VBS2_HEADER_SIZE: usize = 32;
pub const VBS2_SHELL_HANDLES_SIZE: usize = 32;
pub const VBS2_META_BLOCK_SIZE: usize = 28;
pub const VBS2_PAYLOAD_FIXED_SIZE: usize = VBS2_SHELL_HANDLES_SIZE + VBS2_META_BLOCK_SIZE;
pub const VBS2_WINDOW_RECORD_SIZE: usize = 30;
pub const VBS2_APP_RECORD_SIZE: usize = 12;
pub const VBS2_HEAP_REGION_HEADER_SIZE: usize = 20;

pub const VBS2_HEAP_FLAG_DIRTY: u16 = 1 << 0;
pub const VBS2_HEAP_FLAG_FIRST_PARTY: u16 = 1 << 1;
pub const VBS2_HEAP_FLAG_THIRD_PARTY: u16 = 1 << 2;
pub const VBS2_HEAP_FLAG_KERNEL_HEAP: u16 = 1 << 3;

pub const VBS2_REGION_KERNEL_REGISTRY: u32 = 0x0001;
pub const VBS2_REGION_SHELL_DESKTOP: u32 = 0x0002;
pub const VBS2_REGION_USER_ENV_IDENTITY: u32 = 0x0003;
pub const VBS2_REGION_APP_BASE: u32 = 0x0100;

pub const VBS2_CODEC_RAW: u8 = 0;
pub const VBS2_CODEC_BROTLI_11: u8 = 1;

pub const VBS2_FLAG_DWM_ENABLED: u8 = 1 << 0;
pub const VBS2_FLAG_UXTHEME_ENABLED: u8 = 1 << 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Vbs2FontSmoothingMode {
    Aliased1Bit = 0,
    ClearTypeGdiRgb = 1,
    DirectWriteClearType = 2,
}

impl Vbs2FontSmoothingMode {
    pub fn from_u8(value: u8) -> Result<Self, Vbs2Error> {
        match value {
            0 => Ok(Self::Aliased1Bit),
            1 => Ok(Self::ClearTypeGdiRgb),
            2 => Ok(Self::DirectWriteClearType),
            other => Err(Vbs2Error::InvalidFontSmoothingMode(other)),
        }
    }

    pub fn from_str_name(name: &str) -> Result<Self, Vbs2Error> {
        match name {
            "Aliased1Bit" => Ok(Self::Aliased1Bit),
            "ClearTypeGdiRgb" => Ok(Self::ClearTypeGdiRgb),
            "DirectWriteClearType" => Ok(Self::DirectWriteClearType),
            _ => Err(Vbs2Error::InvalidFontSmoothingMode(255)),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Aliased1Bit => "Aliased1Bit",
            Self::ClearTypeGdiRgb => "ClearTypeGdiRgb",
            Self::DirectWriteClearType => "DirectWriteClearType",
        }
    }
}

pub fn edition_id_from_slug(slug: &str) -> u8 {
    match slug {
        "win31" => 0,
        "win95" => 1,
        "win98" => 2,
        "winme" => 3,
        "winnt4" => 4,
        "win2k" => 5,
        "winxp" => 6,
        "win7" => 7,
        "win81" => 8,
        "win10" => 9,
        "win11" => 10,
        _ => 255,
    }
}

pub fn edition_slug_from_id(id: u8) -> Option<&'static str> {
    match id {
        0 => Some("win31"),
        1 => Some("win95"),
        2 => Some("win98"),
        3 => Some("winme"),
        4 => Some("winnt4"),
        5 => Some("win2k"),
        6 => Some("winxp"),
        7 => Some("win7"),
        8 => Some("win81"),
        9 => Some("win10"),
        10 => Some("win11"),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Vbs2Error {
    TruncatedHeader { actual: usize },
    InvalidMagic(u32),
    UnsupportedVersion(u16),
    UnsupportedCodec(u8),
    InvalidFontSmoothingMode(u8),
    TruncatedPayload { expected: usize, actual: usize },
    UncompressedLengthMismatch { expected: usize, actual: usize },
    Crc32Mismatch { expected: u32, actual: u32 },
    InvalidStringOffset { offset: u16, table_len: usize },
    InvalidUtf8,
    StringTableOverflow,
    RecordCountOverflow,
    CompressedPayloadRequiresExternalDecoder,
}

impl fmt::Display for Vbs2Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TruncatedHeader { actual } => {
                write!(f, "VBS2 header truncated: got {actual} bytes, need {VBS2_HEADER_SIZE}")
            }
            Self::InvalidMagic(magic) => {
                write!(f, "VBS2 invalid magic: 0x{magic:08x}, expected 0x{VBS2_MAGIC:08x}")
            }
            Self::UnsupportedVersion(ver) => {
                write!(f, "VBS2 unsupported version: {ver}, expected {VBS2_VERSION}")
            }
            Self::UnsupportedCodec(codec) => write!(f, "VBS2 unsupported codec: {codec}"),
            Self::InvalidFontSmoothingMode(mode) => {
                write!(f, "VBS2 invalid font smoothing mode: {mode}")
            }
            Self::TruncatedPayload { expected, actual } => {
                write!(f, "VBS2 payload truncated: got {actual} bytes, need {expected}")
            }
            Self::UncompressedLengthMismatch { expected, actual } => {
                write!(
                    f,
                    "VBS2 uncompressed length mismatch: got {actual}, header declared {expected}"
                )
            }
            Self::Crc32Mismatch { expected, actual } => {
                write!(
                    f,
                    "VBS2 CRC-32 mismatch: computed 0x{actual:08x}, header declared 0x{expected:08x}"
                )
            }
            Self::InvalidStringOffset { offset, table_len } => {
                write!(
                    f,
                    "VBS2 string table offset {offset} out of bounds (table len {table_len})"
                )
            }
            Self::InvalidUtf8 => write!(f, "VBS2 string table entry is not valid UTF-8"),
            Self::StringTableOverflow => write!(f, "VBS2 string table exceeds u16 offset space"),
            Self::RecordCountOverflow => write!(f, "VBS2 record count exceeds u16 limit"),
            Self::CompressedPayloadRequiresExternalDecoder => {
                write!(f, "VBS2 Brotli-11 payload requires external decompressor")
            }
        }
    }
}

impl std::error::Error for Vbs2Error {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Vbs2Header {
    pub version: u16,
    pub codec: u8,
    pub edition_id: u8,
    pub font_smoothing_mode: Vbs2FontSmoothingMode,
    pub flags: u8,
    pub viewport_w: u16,
    pub viewport_h: u16,
    pub taskbar_h: u8,
    pub titlebar_h: u8,
    pub uncompressed_len: u32,
    pub compressed_len: u32,
    pub payload_crc32: u32,
    pub next_hwnd: u32,
}

impl Vbs2Header {
    pub fn dwm_enabled(&self) -> bool {
        (self.flags & VBS2_FLAG_DWM_ENABLED) != 0
    }

    pub fn uxtheme_enabled(&self) -> bool {
        (self.flags & VBS2_FLAG_UXTHEME_ENABLED) != 0
    }

    pub fn encode(&self) -> [u8; VBS2_HEADER_SIZE] {
        let mut out = [0u8; VBS2_HEADER_SIZE];
        out[0..4].copy_from_slice(&VBS2_MAGIC.to_le_bytes());
        out[4..6].copy_from_slice(&self.version.to_le_bytes());
        out[6] = self.codec;
        out[7] = self.edition_id;
        out[8] = self.font_smoothing_mode as u8;
        out[9] = self.flags;
        out[10..12].copy_from_slice(&self.viewport_w.to_le_bytes());
        out[12..14].copy_from_slice(&self.viewport_h.to_le_bytes());
        out[14] = self.taskbar_h;
        out[15] = self.titlebar_h;
        out[16..20].copy_from_slice(&self.uncompressed_len.to_le_bytes());
        out[20..24].copy_from_slice(&self.compressed_len.to_le_bytes());
        out[24..28].copy_from_slice(&self.payload_crc32.to_le_bytes());
        out[28..32].copy_from_slice(&self.next_hwnd.to_le_bytes());
        out
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, Vbs2Error> {
        if bytes.len() < VBS2_HEADER_SIZE {
            return Err(Vbs2Error::TruncatedHeader { actual: bytes.len() });
        }
        let magic = read_u32(bytes, 0);
        if magic != VBS2_MAGIC {
            return Err(Vbs2Error::InvalidMagic(magic));
        }
        let version = read_u16(bytes, 4);
        if version != VBS2_VERSION {
            return Err(Vbs2Error::UnsupportedVersion(version));
        }
        let codec = bytes[6];
        if codec != VBS2_CODEC_RAW && codec != VBS2_CODEC_BROTLI_11 {
            return Err(Vbs2Error::UnsupportedCodec(codec));
        }
        let edition_id = bytes[7];
        let font_smoothing_mode = Vbs2FontSmoothingMode::from_u8(bytes[8])?;
        let flags = bytes[9];
        let viewport_w = read_u16(bytes, 10);
        let viewport_h = read_u16(bytes, 12);
        let taskbar_h = bytes[14];
        let titlebar_h = bytes[15];
        let uncompressed_len = read_u32(bytes, 16);
        let compressed_len = read_u32(bytes, 20);
        let payload_crc32 = read_u32(bytes, 24);
        let next_hwnd = read_u32(bytes, 28);

        Ok(Self {
            version,
            codec,
            edition_id,
            font_smoothing_mode,
            flags,
            viewport_w,
            viewport_h,
            taskbar_h,
            titlebar_h,
            uncompressed_len,
            compressed_len,
            payload_crc32,
            next_hwnd,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Vbs2ShellHandles {
    pub tray: u32,
    pub start_btn: u32,
    pub task_band: u32,
    pub tray_notify: u32,
    pub tray_clock: u32,
    pub progman: u32,
    pub def_view: u32,
    pub list_view: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Vbs2WindowRecord {
    pub hwnd: u32,
    pub parent_hwnd: u32,
    pub pid: u32,
    pub tid: u32,
    pub order: u16,
    pub x: i16,
    pub y: i16,
    pub w: u16,
    pub h: u16,
    pub class_name: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Vbs2HotResumeApp {
    pub default_hwnd: u32,
    pub app_id: String,
    pub source_pe: String,
    pub class_name: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Vbs2HeapRegion {
    pub region_id: u32,
    pub owner_hwnd: u32,
    pub base_addr: u32,
    pub flags: u16,
    pub name: String,
    pub data: Vec<u8>,
}

impl Vbs2HeapRegion {
    pub fn is_dirty(&self) -> bool {
        (self.flags & VBS2_HEAP_FLAG_DIRTY) != 0
    }

    pub fn is_first_party(&self) -> bool {
        (self.flags & VBS2_HEAP_FLAG_FIRST_PARTY) != 0
    }

    pub fn is_third_party(&self) -> bool {
        (self.flags & VBS2_HEAP_FLAG_THIRD_PARTY) != 0
    }

    pub fn is_kernel_heap(&self) -> bool {
        (self.flags & VBS2_HEAP_FLAG_KERNEL_HEAP) != 0
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Vbs2EditionMeta {
    pub edition_id: u8,
    pub id: String,
    pub name: String,
    pub family: String,
    pub version: String,
    pub build: u32,
    pub theme_name: String,
    pub font_smoothing_mode: Vbs2FontSmoothingMode,
    pub dwm_enabled: bool,
    pub uxtheme_enabled: bool,
    pub viewport_w: u16,
    pub viewport_h: u16,
    pub taskbar_h: u8,
    pub titlebar_h: u8,
    pub wallpaper_id: String,
    pub wallpaper_name: String,
    pub era_frame: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Vbs2Snapshot {
    pub edition: Vbs2EditionMeta,
    pub shell_handles: Vbs2ShellHandles,
    pub next_hwnd: u32,
    pub windows: Vec<Vbs2WindowRecord>,
    pub hot_resume_apps: Vec<Vbs2HotResumeApp>,
    pub heap_regions: Vec<Vbs2HeapRegion>,
}

/// Computes standard IEEE 802.3 CRC-32 (polynomial 0xEDB8_8320).
pub fn ieee_crc32(bytes: &[u8]) -> u32 {
    const TABLE: [u32; 256] = make_crc32_table();
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in bytes {
        let idx = ((crc ^ u32::from(b)) & 0xFF) as usize;
        crc = (crc >> 8) ^ TABLE[idx];
    }
    !crc
}

const fn make_crc32_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut crc = i as u32;
        let mut bit = 0;
        while bit < 8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
            bit += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
}

struct StringInterner {
    offsets: HashMap<String, u16>,
    bytes: Vec<u8>,
}

impl StringInterner {
    fn new() -> Self {
        Self {
            offsets: HashMap::new(),
            bytes: Vec::new(),
        }
    }

    fn intern(&mut self, value: &str) -> Result<u16, Vbs2Error> {
        if let Some(&off) = self.offsets.get(value) {
            return Ok(off);
        }
        let off = u16::try_from(self.bytes.len()).map_err(|_| Vbs2Error::StringTableOverflow)?;
        let raw = value.as_bytes();
        let len = u16::try_from(raw.len()).map_err(|_| Vbs2Error::StringTableOverflow)?;
        self.bytes.extend_from_slice(&len.to_le_bytes());
        self.bytes.extend_from_slice(raw);
        self.offsets.insert(value.to_owned(), off);
        Ok(off)
    }
}

/// Encodes only the uncompressed inner binary payload of a VBS2 snapshot.
pub fn encode_inner_payload(snapshot: &Vbs2Snapshot) -> Result<Vec<u8>, Vbs2Error> {
    let window_count =
        u16::try_from(snapshot.windows.len()).map_err(|_| Vbs2Error::RecordCountOverflow)?;
    let app_count = u16::try_from(snapshot.hot_resume_apps.len())
        .map_err(|_| Vbs2Error::RecordCountOverflow)?;
    let heap_region_count =
        u16::try_from(snapshot.heap_regions.len()).map_err(|_| Vbs2Error::RecordCountOverflow)?;

    let mut interner = StringInterner::new();
    let id_off = interner.intern(&snapshot.edition.id)?;
    let name_off = interner.intern(&snapshot.edition.name)?;
    let family_off = interner.intern(&snapshot.edition.family)?;
    let version_off = interner.intern(&snapshot.edition.version)?;
    let theme_name_off = interner.intern(&snapshot.edition.theme_name)?;
    let wallpaper_id_off = interner.intern(&snapshot.edition.wallpaper_id)?;
    let wallpaper_name_off = interner.intern(&snapshot.edition.wallpaper_name)?;
    let era_frame_off = interner.intern(&snapshot.edition.era_frame)?;

    let mut win_offsets = Vec::with_capacity(snapshot.windows.len());
    for w in &snapshot.windows {
        let class_off = interner.intern(&w.class_name)?;
        let title_off = interner.intern(&w.title)?;
        win_offsets.push((class_off, title_off));
    }

    let mut app_offsets = Vec::with_capacity(snapshot.hot_resume_apps.len());
    for app in &snapshot.hot_resume_apps {
        let app_id_off = interner.intern(&app.app_id)?;
        let source_pe_off = interner.intern(&app.source_pe)?;
        let class_off = interner.intern(&app.class_name)?;
        let title_off = interner.intern(&app.title)?;
        app_offsets.push((app_id_off, source_pe_off, class_off, title_off));
    }

    let mut heap_name_offsets = Vec::with_capacity(snapshot.heap_regions.len());
    let mut heap_total_bytes = 0usize;
    for region in &snapshot.heap_regions {
        let r_name_off = interner.intern(&region.name)?;
        let _data_len =
            u32::try_from(region.data.len()).map_err(|_| Vbs2Error::RecordCountOverflow)?;
        heap_total_bytes = heap_total_bytes
            .checked_add(VBS2_HEAP_REGION_HEADER_SIZE)
            .and_then(|v| v.checked_add(region.data.len()))
            .ok_or(Vbs2Error::RecordCountOverflow)?;
        heap_name_offsets.push(r_name_off);
    }

    let total_len = VBS2_PAYLOAD_FIXED_SIZE
        + snapshot.windows.len() * VBS2_WINDOW_RECORD_SIZE
        + snapshot.hot_resume_apps.len() * VBS2_APP_RECORD_SIZE
        + heap_total_bytes
        + interner.bytes.len();
    let mut out = Vec::with_capacity(total_len);

    // Shell handles (8 x u32 = 32 bytes)
    let sh = snapshot.shell_handles;
    for h in [
        sh.tray,
        sh.start_btn,
        sh.task_band,
        sh.tray_notify,
        sh.tray_clock,
        sh.progman,
        sh.def_view,
        sh.list_view,
    ] {
        out.extend_from_slice(&h.to_le_bytes());
    }

    // Metadata block (28 bytes)
    out.extend_from_slice(&window_count.to_le_bytes());
    out.extend_from_slice(&app_count.to_le_bytes());
    out.extend_from_slice(&heap_region_count.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&snapshot.edition.build.to_le_bytes());
    for off in [
        id_off,
        name_off,
        family_off,
        version_off,
        theme_name_off,
        wallpaper_id_off,
        wallpaper_name_off,
        era_frame_off,
    ] {
        out.extend_from_slice(&off.to_le_bytes());
    }

    // Windows (30 bytes each)
    for (w, &(class_off, title_off)) in snapshot.windows.iter().zip(win_offsets.iter()) {
        out.extend_from_slice(&w.hwnd.to_le_bytes());
        out.extend_from_slice(&w.parent_hwnd.to_le_bytes());
        out.extend_from_slice(&w.pid.to_le_bytes());
        out.extend_from_slice(&w.tid.to_le_bytes());
        out.extend_from_slice(&w.order.to_le_bytes());
        out.extend_from_slice(&w.x.to_le_bytes());
        out.extend_from_slice(&w.y.to_le_bytes());
        out.extend_from_slice(&w.w.to_le_bytes());
        out.extend_from_slice(&w.h.to_le_bytes());
        out.extend_from_slice(&class_off.to_le_bytes());
        out.extend_from_slice(&title_off.to_le_bytes());
    }

    // Hot-resume apps (12 bytes each)
    for (app, &(app_id_off, source_pe_off, class_off, title_off)) in
        snapshot.hot_resume_apps.iter().zip(app_offsets.iter())
    {
        out.extend_from_slice(&app.default_hwnd.to_le_bytes());
        out.extend_from_slice(&app_id_off.to_le_bytes());
        out.extend_from_slice(&source_pe_off.to_le_bytes());
        out.extend_from_slice(&class_off.to_le_bytes());
        out.extend_from_slice(&title_off.to_le_bytes());
    }

    // Heap memory snapshot regions (20-byte header + data bytes each)
    for (region, &r_name_off) in snapshot.heap_regions.iter().zip(heap_name_offsets.iter()) {
        let data_len = region.data.len() as u32;
        out.extend_from_slice(&region.region_id.to_le_bytes());
        out.extend_from_slice(&region.owner_hwnd.to_le_bytes());
        out.extend_from_slice(&region.base_addr.to_le_bytes());
        out.extend_from_slice(&region.flags.to_le_bytes());
        out.extend_from_slice(&r_name_off.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&region.data);
    }

    // Interned UTF-8 string table
    out.extend_from_slice(&interner.bytes);
    Ok(out)
}

/// Encodes a full VBS2 container using the raw (uncompressed) codec.
pub fn encode_vbs2_raw(snapshot: &Vbs2Snapshot) -> Result<Vec<u8>, Vbs2Error> {
    let inner = encode_inner_payload(snapshot)?;
    let crc = ieee_crc32(&inner);
    let len = u32::try_from(inner.len()).map_err(|_| Vbs2Error::StringTableOverflow)?;
    let flags = (if snapshot.edition.dwm_enabled {
        VBS2_FLAG_DWM_ENABLED
    } else {
        0
    }) | (if snapshot.edition.uxtheme_enabled {
        VBS2_FLAG_UXTHEME_ENABLED
    } else {
        0
    });

    let header = Vbs2Header {
        version: VBS2_VERSION,
        codec: VBS2_CODEC_RAW,
        edition_id: snapshot.edition.edition_id,
        font_smoothing_mode: snapshot.edition.font_smoothing_mode,
        flags,
        viewport_w: snapshot.edition.viewport_w,
        viewport_h: snapshot.edition.viewport_h,
        taskbar_h: snapshot.edition.taskbar_h,
        titlebar_h: snapshot.edition.titlebar_h,
        uncompressed_len: len,
        compressed_len: len,
        payload_crc32: crc,
        next_hwnd: snapshot.next_hwnd,
    };

    let mut out = Vec::with_capacity(VBS2_HEADER_SIZE + inner.len());
    out.extend_from_slice(&header.encode());
    out.extend_from_slice(&inner);
    Ok(out)
}

/// Decodes a VBS2 container, verifying the outer header, payload length, and IEEE CRC-32.
///
/// For `codec == 0` (raw), `decompress_brotli` is not called.
/// For `codec == 1` (Brotli-11), callers supply a decompressor callback (for example,
/// `vibe-hot` or an external RFC 7932 decoder) so this crate stays dependency-free.
pub fn decode_vbs2_with<F>(bytes: &[u8], decompress_brotli: F) -> Result<Vbs2Snapshot, Vbs2Error>
where
    F: FnOnce(&[u8]) -> Result<Vec<u8>, Vbs2Error>,
{
    let header = Vbs2Header::parse(bytes)?;
    let compressed_len = header.compressed_len as usize;
    let payload_end = VBS2_HEADER_SIZE
        .checked_add(compressed_len)
        .ok_or(Vbs2Error::TruncatedPayload {
            expected: usize::MAX,
            actual: bytes.len(),
        })?;
    if bytes.len() < payload_end {
        return Err(Vbs2Error::TruncatedPayload {
            expected: payload_end,
            actual: bytes.len(),
        });
    }

    let raw_slice = &bytes[VBS2_HEADER_SIZE..payload_end];
    let owned_payload;
    let payload: &[u8] = match header.codec {
        VBS2_CODEC_RAW => raw_slice,
        VBS2_CODEC_BROTLI_11 => {
            owned_payload = decompress_brotli(raw_slice)?;
            &owned_payload
        }
        other => return Err(Vbs2Error::UnsupportedCodec(other)),
    };

    decode_inner_payload(&header, payload)
}

/// Decodes a raw (`codec == 0`) VBS2 container without a Brotli decompressor.
pub fn decode_vbs2_raw(bytes: &[u8]) -> Result<Vbs2Snapshot, Vbs2Error> {
    decode_vbs2_with(bytes, |_| Err(Vbs2Error::CompressedPayloadRequiresExternalDecoder))
}

/// Verifies length and IEEE CRC-32 against `header` and decodes the inner binary payload.
pub fn decode_inner_payload(header: &Vbs2Header, payload: &[u8]) -> Result<Vbs2Snapshot, Vbs2Error> {
    let expected_len = header.uncompressed_len as usize;
    if payload.len() != expected_len {
        return Err(Vbs2Error::UncompressedLengthMismatch {
            expected: expected_len,
            actual: payload.len(),
        });
    }
    let actual_crc = ieee_crc32(payload);
    if actual_crc != header.payload_crc32 {
        return Err(Vbs2Error::Crc32Mismatch {
            expected: header.payload_crc32,
            actual: actual_crc,
        });
    }
    if payload.len() < VBS2_PAYLOAD_FIXED_SIZE {
        return Err(Vbs2Error::TruncatedPayload {
            expected: VBS2_PAYLOAD_FIXED_SIZE,
            actual: payload.len(),
        });
    }

    let shell_handles = Vbs2ShellHandles {
        tray: read_u32(payload, 0),
        start_btn: read_u32(payload, 4),
        task_band: read_u32(payload, 8),
        tray_notify: read_u32(payload, 12),
        tray_clock: read_u32(payload, 16),
        progman: read_u32(payload, 20),
        def_view: read_u32(payload, 24),
        list_view: read_u32(payload, 28),
    };

    let window_count = read_u16(payload, 32) as usize;
    let app_count = read_u16(payload, 34) as usize;
    let heap_region_count = read_u16(payload, 36) as usize;
    let _reserved = read_u16(payload, 38);
    let build = read_u32(payload, 40);
    let id_off = read_u16(payload, 44);
    let name_off = read_u16(payload, 46);
    let family_off = read_u16(payload, 48);
    let version_off = read_u16(payload, 50);
    let theme_name_off = read_u16(payload, 52);
    let wallpaper_id_off = read_u16(payload, 54);
    let wallpaper_name_off = read_u16(payload, 56);
    let era_frame_off = read_u16(payload, 58);

    let windows_start = VBS2_PAYLOAD_FIXED_SIZE;
    let windows_bytes = window_count * VBS2_WINDOW_RECORD_SIZE;
    let apps_start = windows_start + windows_bytes;
    let apps_bytes = app_count * VBS2_APP_RECORD_SIZE;
    let heaps_start = apps_start + apps_bytes;

    if payload.len() < heaps_start {
        return Err(Vbs2Error::TruncatedPayload {
            expected: heaps_start,
            actual: payload.len(),
        });
    }

    // Pre-scan heap region headers to locate the string table cleanly.
    let mut heap_spans = Vec::with_capacity(heap_region_count);
    let mut cursor = heaps_start;
    for _ in 0..heap_region_count {
        let header_end = cursor
            .checked_add(VBS2_HEAP_REGION_HEADER_SIZE)
            .ok_or(Vbs2Error::TruncatedPayload {
                expected: usize::MAX,
                actual: payload.len(),
            })?;
        if payload.len() < header_end {
            return Err(Vbs2Error::TruncatedPayload {
                expected: header_end,
                actual: payload.len(),
            });
        }
        let region_id = read_u32(payload, cursor);
        let owner_hwnd = read_u32(payload, cursor + 4);
        let base_addr = read_u32(payload, cursor + 8);
        let flags = read_u16(payload, cursor + 12);
        let r_name_off = read_u16(payload, cursor + 14);
        let data_len = read_u32(payload, cursor + 16) as usize;
        let data_end = header_end
            .checked_add(data_len)
            .ok_or(Vbs2Error::TruncatedPayload {
                expected: usize::MAX,
                actual: payload.len(),
            })?;
        if payload.len() < data_end {
            return Err(Vbs2Error::TruncatedPayload {
                expected: data_end,
                actual: payload.len(),
            });
        }
        heap_spans.push((
            region_id,
            owner_hwnd,
            base_addr,
            flags,
            r_name_off,
            header_end,
            data_end,
        ));
        cursor = data_end;
    }

    let strings_start = cursor;
    let str_table = &payload[strings_start..];
    let edition = Vbs2EditionMeta {
        edition_id: header.edition_id,
        id: read_interned_string(str_table, id_off)?,
        name: read_interned_string(str_table, name_off)?,
        family: read_interned_string(str_table, family_off)?,
        version: read_interned_string(str_table, version_off)?,
        build,
        theme_name: read_interned_string(str_table, theme_name_off)?,
        font_smoothing_mode: header.font_smoothing_mode,
        dwm_enabled: header.dwm_enabled(),
        uxtheme_enabled: header.uxtheme_enabled(),
        viewport_w: header.viewport_w,
        viewport_h: header.viewport_h,
        taskbar_h: header.taskbar_h,
        titlebar_h: header.titlebar_h,
        wallpaper_id: read_interned_string(str_table, wallpaper_id_off)?,
        wallpaper_name: read_interned_string(str_table, wallpaper_name_off)?,
        era_frame: read_interned_string(str_table, era_frame_off)?,
    };

    let mut windows = Vec::with_capacity(window_count);
    for i in 0..window_count {
        let base = windows_start + i * VBS2_WINDOW_RECORD_SIZE;
        let class_off = read_u16(payload, base + 26);
        let title_off = read_u16(payload, base + 28);
        windows.push(Vbs2WindowRecord {
            hwnd: read_u32(payload, base),
            parent_hwnd: read_u32(payload, base + 4),
            pid: read_u32(payload, base + 8),
            tid: read_u32(payload, base + 12),
            order: read_u16(payload, base + 16),
            x: read_i16(payload, base + 18),
            y: read_i16(payload, base + 20),
            w: read_u16(payload, base + 22),
            h: read_u16(payload, base + 24),
            class_name: read_interned_string(str_table, class_off)?,
            title: read_interned_string(str_table, title_off)?,
        });
    }

    let mut hot_resume_apps = Vec::with_capacity(app_count);
    for i in 0..app_count {
        let base = apps_start + i * VBS2_APP_RECORD_SIZE;
        let app_id_off = read_u16(payload, base + 4);
        let source_pe_off = read_u16(payload, base + 6);
        let class_off = read_u16(payload, base + 8);
        let title_off = read_u16(payload, base + 10);
        hot_resume_apps.push(Vbs2HotResumeApp {
            default_hwnd: read_u32(payload, base),
            app_id: read_interned_string(str_table, app_id_off)?,
            source_pe: read_interned_string(str_table, source_pe_off)?,
            class_name: read_interned_string(str_table, class_off)?,
            title: read_interned_string(str_table, title_off)?,
        });
    }

    let mut heap_regions = Vec::with_capacity(heap_region_count);
    for (region_id, owner_hwnd, base_addr, flags, r_name_off, data_start, data_end) in heap_spans {
        heap_regions.push(Vbs2HeapRegion {
            region_id,
            owner_hwnd,
            base_addr,
            flags,
            name: read_interned_string(str_table, r_name_off)?,
            data: payload[data_start..data_end].to_vec(),
        });
    }

    Ok(Vbs2Snapshot {
        edition,
        shell_handles,
        next_hwnd: header.next_hwnd,
        windows,
        hot_resume_apps,
        heap_regions,
    })
}

fn read_interned_string(table: &[u8], offset: u16) -> Result<String, Vbs2Error> {
    let start = offset as usize;
    if start + 2 > table.len() {
        return Err(Vbs2Error::InvalidStringOffset {
            offset,
            table_len: table.len(),
        });
    }
    let len = read_u16(table, start) as usize;
    let end = start + 2 + len;
    if end > table.len() {
        return Err(Vbs2Error::InvalidStringOffset {
            offset,
            table_len: table.len(),
        });
    }
    let text = std::str::from_utf8(&table[start + 2..end]).map_err(|_| Vbs2Error::InvalidUtf8)?;
    Ok(text.to_owned())
}

fn read_u16(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([bytes[offset], bytes[offset + 1]])
}

fn read_i16(bytes: &[u8], offset: usize) -> i16 {
    i16::from_le_bytes([bytes[offset], bytes[offset + 1]])
}

fn read_u32(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_winxp_snapshot() -> Vbs2Snapshot {
        Vbs2Snapshot {
            edition: Vbs2EditionMeta {
                edition_id: edition_id_from_slug("winxp"),
                id: "winxp".to_owned(),
                name: "Windows XP".to_owned(),
                family: "nt51".to_owned(),
                version: "5.1.2600".to_owned(),
                build: 2600,
                theme_name: "luna-blue".to_owned(),
                font_smoothing_mode: Vbs2FontSmoothingMode::ClearTypeGdiRgb,
                dwm_enabled: false,
                uxtheme_enabled: true,
                viewport_w: 1280,
                viewport_h: 720,
                taskbar_h: 30,
                titlebar_h: 26,
                wallpaper_id: "bliss".to_owned(),
                wallpaper_name: "Bliss".to_owned(),
                era_frame: "xp-luna".to_owned(),
            },
            shell_handles: Vbs2ShellHandles {
                tray: 0x0001_0006,
                start_btn: 0x0001_0008,
                task_band: 0x0001_000a,
                tray_notify: 0x0001_000c,
                tray_clock: 0x0001_000e,
                progman: 0x0001_0010,
                def_view: 0x0001_0012,
                list_view: 0x0001_0014,
            },
            next_hwnd: 0x0001_0016,
            windows: vec![
                Vbs2WindowRecord {
                    hwnd: 0x0001_0006,
                    parent_hwnd: 0,
                    pid: 520,
                    tid: 524,
                    order: 3,
                    x: 0,
                    y: 690,
                    w: 1280,
                    h: 30,
                    class_name: "Shell_TrayWnd".to_owned(),
                    title: String::new(),
                },
                Vbs2WindowRecord {
                    hwnd: 0x0001_0008,
                    parent_hwnd: 0x0001_0006,
                    pid: 520,
                    tid: 524,
                    order: 4,
                    x: -4,
                    y: 690,
                    w: 62,
                    h: 30,
                    class_name: "Button".to_owned(),
                    title: "start".to_owned(),
                },
            ],
            hot_resume_apps: vec![
                Vbs2HotResumeApp {
                    default_hwnd: 0x0001_0018,
                    app_id: "explorer".to_owned(),
                    source_pe: "explorer.exe".to_owned(),
                    class_name: "CabinetWClass".to_owned(),
                    title: "My Computer".to_owned(),
                },
                Vbs2HotResumeApp {
                    default_hwnd: 0x0001_001e,
                    app_id: "settings".to_owned(),
                    source_pe: "control.exe".to_owned(),
                    class_name: "CabinetWClass".to_owned(),
                    title: "Control Panel".to_owned(),
                },
            ],
            heap_regions: vec![
                Vbs2HeapRegion {
                    region_id: VBS2_REGION_KERNEL_REGISTRY,
                    owner_hwnd: 0x0001_0002,
                    base_addr: 0x8000_0000,
                    flags: VBS2_HEAP_FLAG_DIRTY
                        | VBS2_HEAP_FLAG_FIRST_PARTY
                        | VBS2_HEAP_FLAG_KERNEL_HEAP,
                    name: "kernel.registry".to_owned(),
                    data: b"HKLM\\CurrentVersion=5.1.2600;Theme=luna-blue".to_vec(),
                },
                Vbs2HeapRegion {
                    region_id: VBS2_REGION_SHELL_DESKTOP,
                    owner_hwnd: 0x0001_0006,
                    base_addr: 0x0040_0000,
                    flags: VBS2_HEAP_FLAG_DIRTY | VBS2_HEAP_FLAG_FIRST_PARTY,
                    name: "explorer.shell".to_owned(),
                    data: b"taskbar_h=30;wallpaper=bliss;icons=5".to_vec(),
                },
                Vbs2HeapRegion {
                    region_id: VBS2_REGION_APP_BASE,
                    owner_hwnd: 0x0001_0018,
                    base_addr: 0x1000_0000,
                    flags: VBS2_HEAP_FLAG_FIRST_PARTY,
                    name: "explorer".to_owned(),
                    data: b"cwd=C:\\Users\\Administrator;view=icons".to_vec(),
                },
                Vbs2HeapRegion {
                    region_id: VBS2_REGION_APP_BASE + 1,
                    owner_hwnd: 0x0001_0036,
                    base_addr: 0x1010_0000,
                    flags: VBS2_HEAP_FLAG_THIRD_PARTY | VBS2_HEAP_FLAG_DIRTY,
                    name: "audacity".to_owned(),
                    data: b"project=track01.aup3;rate=44100".to_vec(),
                },
            ],
        }
    }

    #[test]
    fn ieee_crc32_matches_standard_check_vector() {
        assert_eq!(ieee_crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(ieee_crc32(b""), 0x0000_0000);
    }

    #[test]
    fn raw_vbs2_round_trip_and_header_layout() {
        let snap = sample_winxp_snapshot();
        let encoded = encode_vbs2_raw(&snap).expect("encode raw VBS2");
        assert_eq!(&encoded[0..4], b"VBS2");

        let header = Vbs2Header::parse(&encoded).expect("parse header");
        assert_eq!(header.version, VBS2_VERSION);
        assert_eq!(header.codec, VBS2_CODEC_RAW);
        assert_eq!(header.edition_id, 6);
        assert_eq!(edition_slug_from_id(header.edition_id), Some("winxp"));
        assert_eq!(header.font_smoothing_mode, Vbs2FontSmoothingMode::ClearTypeGdiRgb);
        assert_eq!(header.font_smoothing_mode.as_str(), "ClearTypeGdiRgb");
        assert_eq!(
            Vbs2FontSmoothingMode::from_str_name("ClearTypeGdiRgb"),
            Ok(Vbs2FontSmoothingMode::ClearTypeGdiRgb)
        );
        assert!(!header.dwm_enabled());
        assert!(header.uxtheme_enabled());
        assert_eq!(header.viewport_w, 1280);
        assert_eq!(header.viewport_h, 720);
        assert_eq!(header.taskbar_h, 30);
        assert_eq!(header.titlebar_h, 26);
        assert_eq!(header.uncompressed_len as usize, encoded.len() - VBS2_HEADER_SIZE);
        assert_eq!(header.compressed_len, header.uncompressed_len);
        assert_eq!(header.next_hwnd, 0x0001_0016);

        let decoded = decode_vbs2_raw(&encoded).expect("decode raw VBS2");
        assert_eq!(decoded, snap);
    }

    #[test]
    fn detects_crc32_corruption_and_bad_headers() {
        let snap = sample_winxp_snapshot();
        let mut encoded = encode_vbs2_raw(&snap).expect("encode");

        // Flip one byte in the payload
        let last = encoded.len() - 1;
        encoded[last] ^= 0x55;
        let err = decode_vbs2_raw(&encoded).expect_err("must detect CRC mismatch");
        assert!(matches!(err, Vbs2Error::Crc32Mismatch { .. }));

        // Corrupt magic
        let mut bad_magic = encode_vbs2_raw(&snap).expect("encode");
        bad_magic[0] = b'X';
        assert!(matches!(
            Vbs2Header::parse(&bad_magic),
            Err(Vbs2Error::InvalidMagic(_))
        ));

        // Truncated header
        assert!(matches!(
            Vbs2Header::parse(&[0u8; 12]),
            Err(Vbs2Error::TruncatedHeader { actual: 12 })
        ));
    }

    #[test]
    fn string_table_deduplicates_repeated_strings() {
        let snap = sample_winxp_snapshot();
        let inner = encode_inner_payload(&snap).expect("encode inner");
        let apps_start = VBS2_PAYLOAD_FIXED_SIZE + snap.windows.len() * VBS2_WINDOW_RECORD_SIZE;
        let app0_class_off = read_u16(&inner, apps_start + 8);
        let app1_class_off = read_u16(&inner, apps_start + VBS2_APP_RECORD_SIZE + 8);
        // Both explorer and settings share "CabinetWClass"
        assert_eq!(app0_class_off, app1_class_off);
    }

    #[test]
    fn brotli_codec_delegates_to_callback() {
        let snap = sample_winxp_snapshot();
        let raw = encode_vbs2_raw(&snap).expect("encode raw");
        let mut fake_brotli = raw.clone();
        fake_brotli[6] = VBS2_CODEC_BROTLI_11;

        assert!(matches!(
            decode_vbs2_raw(&fake_brotli),
            Err(Vbs2Error::CompressedPayloadRequiresExternalDecoder)
        ));

        let decoded = decode_vbs2_with(&fake_brotli, |bytes| Ok(bytes.to_vec()))
            .expect("decode with callback");
        assert_eq!(decoded, snap);
    }

    #[test]
    fn heap_regions_round_trip_and_flag_helpers() {
        let snap = sample_winxp_snapshot();
        let encoded = encode_vbs2_raw(&snap).expect("encode raw VBS2 with heaps");
        let decoded = decode_vbs2_raw(&encoded).expect("decode raw VBS2 with heaps");
        assert_eq!(decoded.heap_regions.len(), 4);
        assert!(decoded.heap_regions[0].is_kernel_heap());
        assert!(decoded.heap_regions[0].is_first_party());
        assert!(decoded.heap_regions[0].is_dirty());
        assert!(!decoded.heap_regions[0].is_third_party());
        assert!(decoded.heap_regions[3].is_third_party());
        assert_eq!(decoded.heap_regions[3].name, "audacity");
        assert_eq!(decoded.heap_regions[3].data, b"project=track01.aup3;rate=44100");
        assert_eq!(decoded, snap);
    }
}
