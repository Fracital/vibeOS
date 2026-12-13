#![forbid(unsafe_code)]

//! Wave 243: Sub-Millisecond Binary Draw-Call & Handle Snapshot Engine (`VDSD`).
//!
//! Replaces static PNG desktop screenshots with a compact binary draw-call and
//! OS handle snapshot format (`VDSD` v1) that serves two purposes:
//! 1. Sub-millisecond (`< 1.0 ms` cold, `< 0.1 ms` incremental) 1024x768 pixel
//!    replay and zero-PNG semantic HTML replay.
//! 2. Instant VM resume handle hydration (`< 50 us`) restoring live `HWND`,
//!    `HDC`, `HMENU`, z-order, bounds, and an O(1) tile hit-test grid on frame 0
//!    before guest execution catches up.
//!
//! Pure `core` + `alloc`, `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;
use core::fmt::Write as _;

/// Wire magic bytes for a full `VDSD` snapshot.
pub const VDSD_MAGIC: [u8; 4] = *b"VDSD";
/// Wire magic bytes for a `VDS+` delta snapshot.
pub const VDSD_DELTA_MAGIC: [u8; 4] = *b"VDS+";
/// Current wire format version.
pub const VDSD_VERSION: u16 = 1;

/// Tile edge length in pixels for occlusion culling, dirty-tile replay, and hit-testing.
pub const TILE_SIZE: usize = 64;

/// Handle flag: window is visible.
pub const HANDLE_FLAG_VISIBLE: u16 = 1 << 0;
/// Handle flag: window is the foreground active window.
pub const HANDLE_FLAG_ACTIVE: u16 = 1 << 1;
/// Handle flag: window is maximized.
pub const HANDLE_FLAG_MAXIMIZED: u16 = 1 << 2;
/// Handle flag: window is minimized.
pub const HANDLE_FLAG_MINIMIZED: u16 = 1 << 3;
/// Handle flag: window uses Aero glass / DWM blur behind.
pub const HANDLE_FLAG_GLASS: u16 = 1 << 4;
/// Handle flag: window client area is fully opaque.
pub const HANDLE_FLAG_OPAQUE: u16 = 1 << 5;
/// Handle flag: window is topmost.
pub const HANDLE_FLAG_TOPMOST: u16 = 1 << 6;
/// Handle flag: window is enabled for input.
pub const HANDLE_FLAG_ENABLED: u16 = 1 << 7;

/// Bevel style flag: raised 3D edge (default is sunken when unset).
pub const BEVEL_FLAG_RAISED: u16 = 1 << 0;

/// Font style flag: bold weight.
pub const FONT_FLAG_BOLD: u8 = 1 << 0;
/// Font style flag: italic style.
pub const FONT_FLAG_ITALIC: u8 = 1 << 1;
/// Font style flag: clear-type / crisp hint.
pub const FONT_FLAG_CRISP: u8 = 1 << 2;

/// Sentinel index indicating no string or no label.
pub const NO_STRING_IDX: u16 = 0xFFFF;

/// Pack 8-bit R, G, B, A channels into `0xAARRGGBB`.
#[inline(always)]
pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
    ((a as u32) << 24) | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
}

/// Pack opaque 8-bit R, G, B channels into `0xFFRRGGBB`.
#[inline(always)]
pub const fn rgb(r: u8, g: u8, b: u8) -> u32 {
    rgba(r, g, b, 0xFF)
}

/// Windows edition identifier stored in the `VDSD` header.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum SnapshotEdition {
    Win31 = 0,
    Win95 = 1,
    Win98 = 2,
    WinMe = 3,
    WinNt4 = 4,
    Win2k = 5,
    WinXp = 6,
    WinVista = 7,
    Win7 = 8,
    Win8 = 9,
    Win10 = 10,
    Win11 = 11,
}

impl SnapshotEdition {
    /// Convert a wire byte into a `SnapshotEdition`.
    pub const fn from_u8(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::Win31),
            1 => Some(Self::Win95),
            2 => Some(Self::Win98),
            3 => Some(Self::WinMe),
            4 => Some(Self::WinNt4),
            5 => Some(Self::Win2k),
            6 => Some(Self::WinXp),
            7 => Some(Self::WinVista),
            8 => Some(Self::Win7),
            9 => Some(Self::Win8),
            10 => Some(Self::Win10),
            11 => Some(Self::Win11),
            _ => None,
        }
    }
}

/// Compact signed 16-bit rectangle (`x, y, w, h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
#[repr(C)]
pub struct RectI16 {
    pub x: i16,
    pub y: i16,
    pub w: i16,
    pub h: i16,
}

impl RectI16 {
    #[inline(always)]
    pub const fn new(x: i16, y: i16, w: i16, h: i16) -> Self {
        Self { x, y, w, h }
    }

    #[inline(always)]
    pub const fn right(self) -> i32 {
        self.x as i32 + self.w as i32
    }

    #[inline(always)]
    pub const fn bottom(self) -> i32 {
        self.y as i32 + self.h as i32
    }

    #[inline(always)]
    pub const fn is_empty(self) -> bool {
        self.w <= 0 || self.h <= 0
    }

    #[inline(always)]
    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x as i32 && px < self.right() && py >= self.y as i32 && py < self.bottom()
    }

    /// Intersect two rectangles in `i32` space, clamping back to `RectI16`.
    #[inline(always)]
    pub fn intersect(self, other: RectI16) -> RectI16 {
        let x0 = (self.x as i32).max(other.x as i32);
        let y0 = (self.y as i32).max(other.y as i32);
        let x1 = self.right().min(other.right());
        let y1 = self.bottom().min(other.bottom());
        if x1 <= x0 || y1 <= y0 {
            RectI16::new(0, 0, 0, 0)
        } else {
            RectI16::new(
                x0.clamp(i16::MIN as i32, i16::MAX as i32) as i16,
                y0.clamp(i16::MIN as i32, i16::MAX as i32) as i16,
                (x1 - x0).clamp(0, i16::MAX as i32) as i16,
                (y1 - y0).clamp(0, i16::MAX as i32) as i16,
            )
        }
    }
}

/// Full OS/window handle record stored in a `VDSD` snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapshotHandleEntry {
    pub hwnd: u32,
    pub parent_hwnd: u32,
    pub hdc: u32,
    pub hmenu: u32,
    pub pid: u32,
    pub tid: u32,
    pub z_order: u16,
    pub bounds: RectI16,
    pub client_rect: RectI16,
    pub flags: u16,
    pub class_idx: u16,
    pub title_idx: u16,
    pub child_controls: Vec<u32>,
}

/// Interned string pool (zero duplicate strings on the wire).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct StringPool {
    pub strings: Vec<String>,
}

impl StringPool {
    pub fn new() -> Self {
        Self {
            strings: Vec::new(),
        }
    }

    /// Intern a string and return its `u16` pool index.
    pub fn intern(&mut self, value: &str) -> u16 {
        for (idx, existing) in self.strings.iter().enumerate() {
            if existing == value {
                return idx as u16;
            }
        }
        let idx = self.strings.len() as u16;
        self.strings.push(String::from(value));
        idx
    }

    /// Look up a string by pool index.
    #[inline]
    pub fn get(&self, idx: u16) -> &str {
        self.strings
            .get(idx as usize)
            .map(String::as_str)
            .unwrap_or("")
    }
}

/// Interned font descriptor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(C)]
pub struct FontEntry {
    pub family_idx: u16,
    pub size_px: u8,
    pub weight: u8,
    pub flags: u8,
}

/// Interned font pool.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct FontPool {
    pub fonts: Vec<FontEntry>,
}

impl FontPool {
    pub fn new() -> Self {
        Self { fonts: Vec::new() }
    }

    /// Intern a font entry and return its `u16` pool index.
    pub fn intern(&mut self, entry: FontEntry) -> u16 {
        for (idx, existing) in self.fonts.iter().enumerate() {
            if *existing == entry {
                return idx as u16;
            }
        }
        let idx = self.fonts.len() as u16;
        self.fonts.push(entry);
        idx
    }

    #[inline]
    pub fn get(&self, idx: u16) -> Option<FontEntry> {
        self.fonts.get(idx as usize).copied()
    }
}

/// Compact opcode discriminant for `PackedDrawOp`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum DrawOpKind {
    FillRect = 0,
    VGradRect = 1,
    HGradRect = 2,
    BevelRect = 3,
    GlassBlurRect = 4,
    TextRun = 5,
    IconRef = 6,
    RoundedRect = 7,
    Line = 8,
    ClipPush = 9,
    ClipPop = 10,
}

impl DrawOpKind {
    pub const fn from_u8(v: u8) -> Option<Self> {
        match v {
            0 => Some(Self::FillRect),
            1 => Some(Self::VGradRect),
            2 => Some(Self::HGradRect),
            3 => Some(Self::BevelRect),
            4 => Some(Self::GlassBlurRect),
            5 => Some(Self::TextRun),
            6 => Some(Self::IconRef),
            7 => Some(Self::RoundedRect),
            8 => Some(Self::Line),
            9 => Some(Self::ClipPush),
            10 => Some(Self::ClipPop),
            _ => None,
        }
    }
}

/// Fixed-size `#[repr(C)]` flat draw command (28 bytes, `Copy`, zero heap allocation).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(C)]
pub struct PackedDrawOp {
    pub hwnd: u32,
    pub rect: RectI16,
    pub color0: u32,
    pub color1: u32,
    pub param0: u16,
    pub param1: u16,
    pub flags: u16,
    pub kind: DrawOpKind,
    pub _pad: u8,
}

impl PackedDrawOp {
    #[inline]
    pub const fn fill_rect(hwnd: u32, rect: RectI16, color: u32) -> Self {
        Self {
            hwnd,
            rect,
            color0: color,
            color1: 0,
            param0: 0,
            param1: 0,
            flags: 0,
            kind: DrawOpKind::FillRect,
            _pad: 0,
        }
    }

    #[inline]
    pub const fn vgrad_rect(hwnd: u32, rect: RectI16, top: u32, bottom: u32) -> Self {
        Self {
            hwnd,
            rect,
            color0: top,
            color1: bottom,
            param0: 0,
            param1: 0,
            flags: 0,
            kind: DrawOpKind::VGradRect,
            _pad: 0,
        }
    }

    #[inline]
    pub const fn hgrad_rect(hwnd: u32, rect: RectI16, left: u32, right: u32) -> Self {
        Self {
            hwnd,
            rect,
            color0: left,
            color1: right,
            param0: 0,
            param1: 0,
            flags: 0,
            kind: DrawOpKind::HGradRect,
            _pad: 0,
        }
    }

    #[inline]
    pub const fn bevel_rect(
        hwnd: u32,
        rect: RectI16,
        highlight: u32,
        shadow: u32,
        thickness: u16,
        raised: bool,
    ) -> Self {
        Self {
            hwnd,
            rect,
            color0: highlight,
            color1: shadow,
            param0: thickness,
            param1: 0,
            flags: if raised { BEVEL_FLAG_RAISED } else { 0 },
            kind: DrawOpKind::BevelRect,
            _pad: 0,
        }
    }

    #[inline]
    pub const fn glass_blur_rect(
        hwnd: u32,
        rect: RectI16,
        tint: u32,
        border: u32,
        radius: u16,
    ) -> Self {
        Self {
            hwnd,
            rect,
            color0: tint,
            color1: border,
            param0: radius,
            param1: 0,
            flags: 0,
            kind: DrawOpKind::GlassBlurRect,
            _pad: 0,
        }
    }

    #[inline]
    pub const fn text_run(
        hwnd: u32,
        rect: RectI16,
        color: u32,
        shadow: u32,
        string_idx: u16,
        font_idx: u16,
    ) -> Self {
        Self {
            hwnd,
            rect,
            color0: color,
            color1: shadow,
            param0: string_idx,
            param1: font_idx,
            flags: 0,
            kind: DrawOpKind::TextRun,
            _pad: 0,
        }
    }

    #[inline]
    pub const fn icon_ref(
        hwnd: u32,
        rect: RectI16,
        primary: u32,
        accent: u32,
        icon_id: u16,
        label_idx: u16,
    ) -> Self {
        Self {
            hwnd,
            rect,
            color0: primary,
            color1: accent,
            param0: icon_id,
            param1: label_idx,
            flags: 0,
            kind: DrawOpKind::IconRef,
            _pad: 0,
        }
    }

    #[inline]
    pub const fn rounded_rect(
        hwnd: u32,
        rect: RectI16,
        fill: u32,
        border: u32,
        radius: u16,
    ) -> Self {
        Self {
            hwnd,
            rect,
            color0: fill,
            color1: border,
            param0: radius,
            param1: 0,
            flags: 0,
            kind: DrawOpKind::RoundedRect,
            _pad: 0,
        }
    }

    #[inline]
    pub const fn line(
        hwnd: u32,
        x0: i16,
        y0: i16,
        x1: i16,
        y1: i16,
        color: u32,
        thickness: u16,
    ) -> Self {
        Self {
            hwnd,
            rect: RectI16::new(x0, y0, x1, y1),
            color0: color,
            color1: 0,
            param0: thickness,
            param1: 0,
            flags: 0,
            kind: DrawOpKind::Line,
            _pad: 0,
        }
    }

    #[inline]
    pub const fn clip_push(hwnd: u32, rect: RectI16) -> Self {
        Self {
            hwnd,
            rect,
            color0: 0,
            color1: 0,
            param0: 0,
            param1: 0,
            flags: 0,
            kind: DrawOpKind::ClipPush,
            _pad: 0,
        }
    }

    #[inline]
    pub const fn clip_pop(hwnd: u32) -> Self {
        Self {
            hwnd,
            rect: RectI16::new(0, 0, 0, 0),
            color0: 0,
            color1: 0,
            param0: 0,
            param1: 0,
            flags: 0,
            kind: DrawOpKind::ClipPop,
            _pad: 0,
        }
    }

    /// True if this op writes completely opaque pixels over its entire rectangle.
    #[inline(always)]
    pub const fn is_fully_opaque_rect(&self) -> bool {
        match self.kind {
            DrawOpKind::FillRect => (self.color0 >> 24) == 0xFF,
            DrawOpKind::VGradRect | DrawOpKind::HGradRect => {
                (self.color0 >> 24) == 0xFF && (self.color1 >> 24) == 0xFF
            }
            _ => false,
        }
    }

    /// Bounding box of the draw op in screen coordinates.
    #[inline(always)]
    pub fn bounds(&self) -> RectI16 {
        match self.kind {
            DrawOpKind::Line => {
                let x0 = self.rect.x.min(self.rect.w);
                let y0 = self.rect.y.min(self.rect.h);
                let x1 = self.rect.x.max(self.rect.w);
                let y1 = self.rect.y.max(self.rect.h);
                let t = (self.param0.max(1) as i16).saturating_sub(1);
                RectI16::new(
                    x0.saturating_sub(t),
                    y0.saturating_sub(t),
                    (x1 - x0).saturating_add(t * 2 + 1),
                    (y1 - y0).saturating_add(t * 2 + 1),
                )
            }
            _ => self.rect,
        }
    }
}

/// Complete `VDSD` snapshot containing header metadata, OS handles, pools, and draw calls.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DrawSnapshot {
    pub version: u16,
    pub edition: SnapshotEdition,
    pub width: u16,
    pub height: u16,
    pub timestamp_ms: u64,
    pub frame_gen: u32,
    pub strings: StringPool,
    pub fonts: FontPool,
    pub handles: Vec<SnapshotHandleEntry>,
    pub ops: Vec<PackedDrawOp>,
}

impl DrawSnapshot {
    pub fn new(
        edition: SnapshotEdition,
        width: u16,
        height: u16,
        timestamp_ms: u64,
        frame_gen: u32,
    ) -> Self {
        Self {
            version: VDSD_VERSION,
            edition,
            width,
            height,
            timestamp_ms,
            frame_gen,
            strings: StringPool::new(),
            fonts: FontPool::new(),
            handles: Vec::new(),
            ops: Vec::new(),
        }
    }
}

// ============================================================================
// Binary Wire Format: VDSD v1 Encoder & Zero-Copy Single-Pass Decoder
// ============================================================================

#[inline(always)]
fn push_u16(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

#[inline(always)]
fn push_i16(out: &mut Vec<u8>, v: i16) {
    out.extend_from_slice(&v.to_le_bytes());
}

#[inline(always)]
fn push_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

#[inline(always)]
fn push_u64(out: &mut Vec<u8>, v: u64) {
    out.extend_from_slice(&v.to_le_bytes());
}

#[inline(always)]
fn push_rect(out: &mut Vec<u8>, r: RectI16) {
    push_i16(out, r.x);
    push_i16(out, r.y);
    push_i16(out, r.w);
    push_i16(out, r.h);
}

#[inline(always)]
fn push_varint(out: &mut Vec<u8>, mut v: u32) {
    while v >= 0x80 {
        out.push(((v as u8) & 0x7F) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

struct WireReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> WireReader<'a> {
    #[inline(always)]
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    #[inline(always)]
    fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }

    #[inline(always)]
    fn read_bytes(&mut self, n: usize) -> Result<&'a [u8], &'static str> {
        if self.remaining() < n {
            return Err("vdsd: unexpected end of buffer");
        }
        let s = &self.data[self.pos..self.pos + n];
        self.pos += n;
        Ok(s)
    }

    #[inline(always)]
    fn read_u8(&mut self) -> Result<u8, &'static str> {
        Ok(self.read_bytes(1)?[0])
    }

    #[inline(always)]
    fn read_u16(&mut self) -> Result<u16, &'static str> {
        let b = self.read_bytes(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    #[inline(always)]
    fn read_i16(&mut self) -> Result<i16, &'static str> {
        let b = self.read_bytes(2)?;
        Ok(i16::from_le_bytes([b[0], b[1]]))
    }

    #[inline(always)]
    fn read_u32(&mut self) -> Result<u32, &'static str> {
        let b = self.read_bytes(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    #[inline(always)]
    fn read_u64(&mut self) -> Result<u64, &'static str> {
        let b = self.read_bytes(8)?;
        Ok(u64::from_le_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }

    #[inline(always)]
    fn read_rect(&mut self) -> Result<RectI16, &'static str> {
        Ok(RectI16 {
            x: self.read_i16()?,
            y: self.read_i16()?,
            w: self.read_i16()?,
            h: self.read_i16()?,
        })
    }

    #[inline(always)]
    fn read_varint(&mut self) -> Result<u32, &'static str> {
        let mut shift = 0u32;
        let mut out = 0u32;
        loop {
            let byte = self.read_u8()?;
            out |= ((byte & 0x7F) as u32) << shift;
            if (byte & 0x80) == 0 {
                return Ok(out);
            }
            shift += 7;
            if shift >= 35 {
                return Err("vdsd: varint overflow");
            }
        }
    }
}

/// Fast 64-bit FNV-1a checksum used for wire integrity and tile hashing.
#[inline(always)]
pub fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xCBF2_9CE4_8422_2325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01B3);
    }
    h
}

#[inline(always)]
fn fnv_mix_u32(mut h: u64, v: u32) -> u64 {
    h ^= v as u64;
    h = h.wrapping_mul(0x0000_0100_0000_01B3);
    h
}

#[inline(always)]
fn fnv_mix_u64(mut h: u64, v: u64) -> u64 {
    h ^= v;
    h = h.wrapping_mul(0x0000_0100_0000_01B3);
    h
}

fn encode_handle(out: &mut Vec<u8>, h: &SnapshotHandleEntry) {
    push_u32(out, h.hwnd);
    push_u32(out, h.parent_hwnd);
    push_u32(out, h.hdc);
    push_u32(out, h.hmenu);
    push_u32(out, h.pid);
    push_u32(out, h.tid);
    push_u16(out, h.z_order);
    push_rect(out, h.bounds);
    push_rect(out, h.client_rect);
    push_u16(out, h.flags);
    push_u16(out, h.class_idx);
    push_u16(out, h.title_idx);
    push_varint(out, h.child_controls.len() as u32);
    for &child in &h.child_controls {
        push_u32(out, child);
    }
}

fn decode_handle(r: &mut WireReader<'_>) -> Result<SnapshotHandleEntry, &'static str> {
    let hwnd = r.read_u32()?;
    let parent_hwnd = r.read_u32()?;
    let hdc = r.read_u32()?;
    let hmenu = r.read_u32()?;
    let pid = r.read_u32()?;
    let tid = r.read_u32()?;
    let z_order = r.read_u16()?;
    let bounds = r.read_rect()?;
    let client_rect = r.read_rect()?;
    let flags = r.read_u16()?;
    let class_idx = r.read_u16()?;
    let title_idx = r.read_u16()?;
    let child_count = r.read_varint()? as usize;
    if child_count > 4096 {
        return Err("vdsd: excessive child_controls count");
    }
    let mut child_controls = Vec::with_capacity(child_count);
    for _ in 0..child_count {
        child_controls.push(r.read_u32()?);
    }
    Ok(SnapshotHandleEntry {
        hwnd,
        parent_hwnd,
        hdc,
        hmenu,
        pid,
        tid,
        z_order,
        bounds,
        client_rect,
        flags,
        class_idx,
        title_idx,
        child_controls,
    })
}

fn encode_op(out: &mut Vec<u8>, op: &PackedDrawOp) {
    out.push(op.kind as u8);
    push_u32(out, op.hwnd);
    push_rect(out, op.rect);
    push_u32(out, op.color0);
    push_u32(out, op.color1);
    push_u16(out, op.param0);
    push_u16(out, op.param1);
    push_u16(out, op.flags);
}

fn decode_op(r: &mut WireReader<'_>) -> Result<PackedDrawOp, &'static str> {
    let kind = DrawOpKind::from_u8(r.read_u8()?).ok_or("vdsd: invalid DrawOpKind")?;
    let hwnd = r.read_u32()?;
    let rect = r.read_rect()?;
    let color0 = r.read_u32()?;
    let color1 = r.read_u32()?;
    let param0 = r.read_u16()?;
    let param1 = r.read_u16()?;
    let flags = r.read_u16()?;
    Ok(PackedDrawOp {
        hwnd,
        rect,
        color0,
        color1,
        param0,
        param1,
        flags,
        kind,
        _pad: 0,
    })
}

/// Encode a `DrawSnapshot` into the compact `VDSD` v1 binary wire format.
///
/// Layout:
/// - `[0..4]` magic `b"VDSD"`
/// - `[4..6]` version (`u16` LE)
/// - `[6]` edition (`u8`)
/// - `[7]` reserved (`u8`)
/// - `[8..10]` width (`u16` LE), `[10..12]` height (`u16` LE)
/// - `[12..20]` timestamp_ms (`u64` LE)
/// - `[20..24]` frame_gen (`u32` LE)
/// - String pool (varint count + varint len + UTF-8 bytes)
/// - Font pool (varint count + 5 bytes/entry)
/// - Handle table (varint count + packed `SnapshotHandleEntry` records)
/// - Draw op stream (varint count + 27 bytes/op)
/// - Trailing 8-byte FNV-1a integrity checksum
pub fn encode_vdsd(snapshot: &DrawSnapshot) -> Vec<u8> {
    let est = 64
        + snapshot.strings.strings.len() * 16
        + snapshot.fonts.fonts.len() * 5
        + snapshot.handles.len() * 56
        + snapshot.ops.len() * 27;
    let mut out = Vec::with_capacity(est);

    out.extend_from_slice(&VDSD_MAGIC);
    push_u16(&mut out, snapshot.version);
    out.push(snapshot.edition as u8);
    out.push(0);
    push_u16(&mut out, snapshot.width);
    push_u16(&mut out, snapshot.height);
    push_u64(&mut out, snapshot.timestamp_ms);
    push_u32(&mut out, snapshot.frame_gen);

    push_varint(&mut out, snapshot.strings.strings.len() as u32);
    for s in &snapshot.strings.strings {
        let bytes = s.as_bytes();
        push_varint(&mut out, bytes.len() as u32);
        out.extend_from_slice(bytes);
    }

    push_varint(&mut out, snapshot.fonts.fonts.len() as u32);
    for f in &snapshot.fonts.fonts {
        push_u16(&mut out, f.family_idx);
        out.push(f.size_px);
        out.push(f.weight);
        out.push(f.flags);
    }

    push_varint(&mut out, snapshot.handles.len() as u32);
    for h in &snapshot.handles {
        encode_handle(&mut out, h);
    }

    push_varint(&mut out, snapshot.ops.len() as u32);
    for op in &snapshot.ops {
        encode_op(&mut out, op);
    }

    let checksum = fnv1a_64(&out);
    push_u64(&mut out, checksum);
    out
}

/// Decode a `VDSD` v1 binary buffer into a `DrawSnapshot` in a single pass.
pub fn decode_vdsd(bytes: &[u8]) -> Result<DrawSnapshot, &'static str> {
    if bytes.len() < 32 {
        return Err("vdsd: buffer too short");
    }
    let payload_len = bytes.len() - 8;
    let expected_crc = u64::from_le_bytes([
        bytes[payload_len],
        bytes[payload_len + 1],
        bytes[payload_len + 2],
        bytes[payload_len + 3],
        bytes[payload_len + 4],
        bytes[payload_len + 5],
        bytes[payload_len + 6],
        bytes[payload_len + 7],
    ]);
    let actual_crc = fnv1a_64(&bytes[..payload_len]);
    if actual_crc != expected_crc {
        return Err("vdsd: checksum mismatch");
    }

    let mut r = WireReader::new(&bytes[..payload_len]);
    let magic = r.read_bytes(4)?;
    if magic != VDSD_MAGIC {
        return Err("vdsd: bad magic");
    }
    let version = r.read_u16()?;
    if version != VDSD_VERSION {
        return Err("vdsd: unsupported version");
    }
    let edition =
        SnapshotEdition::from_u8(r.read_u8()?).ok_or("vdsd: invalid SnapshotEdition")?;
    let _reserved = r.read_u8()?;
    let width = r.read_u16()?;
    let height = r.read_u16()?;
    let timestamp_ms = r.read_u64()?;
    let frame_gen = r.read_u32()?;

    let string_count = r.read_varint()? as usize;
    let mut strings = Vec::with_capacity(string_count);
    for _ in 0..string_count {
        let len = r.read_varint()? as usize;
        let sb = r.read_bytes(len)?;
        let s = core::str::from_utf8(sb).map_err(|_| "vdsd: invalid UTF-8 in string pool")?;
        strings.push(String::from(s));
    }

    let font_count = r.read_varint()? as usize;
    let mut fonts = Vec::with_capacity(font_count);
    for _ in 0..font_count {
        let family_idx = r.read_u16()?;
        let size_px = r.read_u8()?;
        let weight = r.read_u8()?;
        let flags = r.read_u8()?;
        fonts.push(FontEntry {
            family_idx,
            size_px,
            weight,
            flags,
        });
    }

    let handle_count = r.read_varint()? as usize;
    let mut handles = Vec::with_capacity(handle_count);
    for _ in 0..handle_count {
        handles.push(decode_handle(&mut r)?);
    }

    let op_count = r.read_varint()? as usize;
    let mut ops = Vec::with_capacity(op_count);
    for _ in 0..op_count {
        ops.push(decode_op(&mut r)?);
    }

    if r.remaining() != 0 {
        return Err("vdsd: trailing bytes in payload");
    }

    Ok(DrawSnapshot {
        version,
        edition,
        width,
        height,
        timestamp_ms,
        frame_gen,
        strings: StringPool { strings },
        fonts: FontPool { fonts },
        handles,
        ops,
    })
}

// ============================================================================
// Delta Snapshot Diffing & Patching (VDS+)
// ============================================================================

/// Single patch operation on the flat draw-op stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpPatch {
    /// Replace op at `index`.
    Replace { index: u32, op: PackedDrawOp },
    /// Append op at the end of the op stream.
    Append { op: PackedDrawOp },
    /// Truncate the op stream to `new_len`.
    Truncate { new_len: u32 },
}

/// Minimal delta between two `DrawSnapshot`s for `< 1 KB` checkpoints and rewind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapshotDelta {
    pub base_frame_gen: u32,
    pub target_frame_gen: u32,
    pub timestamp_ms: u64,
    pub base_string_count: u16,
    pub added_strings: Vec<String>,
    pub base_font_count: u16,
    pub added_fonts: Vec<FontEntry>,
    pub upserted_handles: Vec<SnapshotHandleEntry>,
    pub removed_hwnds: Vec<u32>,
    pub op_patches: Vec<OpPatch>,
}

/// Compute a minimal `SnapshotDelta` transforming `prev` into `next`.
pub fn diff_snapshots(prev: &DrawSnapshot, next: &DrawSnapshot) -> SnapshotDelta {
    let mut added_strings = Vec::new();
    let base_string_count = prev.strings.strings.len() as u16;
    if next.strings.strings.len() >= prev.strings.strings.len()
        && next.strings.strings[..prev.strings.strings.len()] == prev.strings.strings[..]
    {
        for s in &next.strings.strings[prev.strings.strings.len()..] {
            added_strings.push(s.clone());
        }
    } else {
        // Fallback: store full next string pool when pool order diverged.
        for s in &next.strings.strings {
            added_strings.push(s.clone());
        }
    }
    let effective_base_strings = if next.strings.strings.len() >= prev.strings.strings.len()
        && next.strings.strings[..prev.strings.strings.len()] == prev.strings.strings[..]
    {
        base_string_count
    } else {
        0
    };

    let mut added_fonts = Vec::new();
    let base_font_count = prev.fonts.fonts.len() as u16;
    let effective_base_fonts = if next.fonts.fonts.len() >= prev.fonts.fonts.len()
        && next.fonts.fonts[..prev.fonts.fonts.len()] == prev.fonts.fonts[..]
    {
        for f in &next.fonts.fonts[prev.fonts.fonts.len()..] {
            added_fonts.push(*f);
        }
        base_font_count
    } else {
        for f in &next.fonts.fonts {
            added_fonts.push(*f);
        }
        0
    };

    let mut upserted_handles = Vec::new();
    for nh in &next.handles {
        let unchanged = prev.handles.iter().any(|ph| ph == nh);
        if !unchanged {
            upserted_handles.push(nh.clone());
        }
    }

    let mut removed_hwnds = Vec::new();
    for ph in &prev.handles {
        if !next.handles.iter().any(|nh| nh.hwnd == ph.hwnd) {
            removed_hwnds.push(ph.hwnd);
        }
    }

    let mut op_patches = Vec::new();
    let common_len = prev.ops.len().min(next.ops.len());
    for i in 0..common_len {
        if prev.ops[i] != next.ops[i] {
            op_patches.push(OpPatch::Replace {
                index: i as u32,
                op: next.ops[i],
            });
        }
    }
    if next.ops.len() > prev.ops.len() {
        for op in &next.ops[prev.ops.len()..] {
            op_patches.push(OpPatch::Append { op: *op });
        }
    } else if next.ops.len() < prev.ops.len() {
        op_patches.push(OpPatch::Truncate {
            new_len: next.ops.len() as u32,
        });
    }

    SnapshotDelta {
        base_frame_gen: prev.frame_gen,
        target_frame_gen: next.frame_gen,
        timestamp_ms: next.timestamp_ms,
        base_string_count: effective_base_strings,
        added_strings,
        base_font_count: effective_base_fonts,
        added_fonts,
        upserted_handles,
        removed_hwnds,
        op_patches,
    }
}

/// Apply a `SnapshotDelta` onto `base`, returning the updated `DrawSnapshot`.
pub fn apply_delta(
    base: &DrawSnapshot,
    delta: &SnapshotDelta,
) -> Result<DrawSnapshot, &'static str> {
    if base.frame_gen != delta.base_frame_gen {
        return Err("vdsd delta: base_frame_gen mismatch");
    }

    let mut out = base.clone();
    out.frame_gen = delta.target_frame_gen;
    out.timestamp_ms = delta.timestamp_ms;

    if (delta.base_string_count as usize) > out.strings.strings.len() {
        return Err("vdsd delta: base_string_count out of range");
    }
    out.strings
        .strings
        .truncate(delta.base_string_count as usize);
    out.strings.strings.extend(delta.added_strings.iter().cloned());

    if (delta.base_font_count as usize) > out.fonts.fonts.len() {
        return Err("vdsd delta: base_font_count out of range");
    }
    out.fonts.fonts.truncate(delta.base_font_count as usize);
    out.fonts.fonts.extend(delta.added_fonts.iter().copied());

    if !delta.removed_hwnds.is_empty() {
        out.handles
            .retain(|h| !delta.removed_hwnds.contains(&h.hwnd));
    }
    for uh in &delta.upserted_handles {
        if let Some(slot) = out.handles.iter_mut().find(|h| h.hwnd == uh.hwnd) {
            *slot = uh.clone();
        } else {
            out.handles.push(uh.clone());
        }
    }

    for patch in &delta.op_patches {
        match *patch {
            OpPatch::Replace { index, op } => {
                let slot = out
                    .ops
                    .get_mut(index as usize)
                    .ok_or("vdsd delta: replace index out of range")?;
                *slot = op;
            }
            OpPatch::Append { op } => out.ops.push(op),
            OpPatch::Truncate { new_len } => out.ops.truncate(new_len as usize),
        }
    }

    Ok(out)
}

/// Encode a `SnapshotDelta` into the compact `VDS+` binary format.
pub fn encode_vdsd_delta(delta: &SnapshotDelta) -> Vec<u8> {
    let mut out = Vec::with_capacity(128);
    out.extend_from_slice(&VDSD_DELTA_MAGIC);
    push_u16(&mut out, VDSD_VERSION);
    push_u32(&mut out, delta.base_frame_gen);
    push_u32(&mut out, delta.target_frame_gen);
    push_u64(&mut out, delta.timestamp_ms);

    push_u16(&mut out, delta.base_string_count);
    push_varint(&mut out, delta.added_strings.len() as u32);
    for s in &delta.added_strings {
        push_varint(&mut out, s.len() as u32);
        out.extend_from_slice(s.as_bytes());
    }

    push_u16(&mut out, delta.base_font_count);
    push_varint(&mut out, delta.added_fonts.len() as u32);
    for f in &delta.added_fonts {
        push_u16(&mut out, f.family_idx);
        out.push(f.size_px);
        out.push(f.weight);
        out.push(f.flags);
    }

    push_varint(&mut out, delta.upserted_handles.len() as u32);
    for h in &delta.upserted_handles {
        encode_handle(&mut out, h);
    }

    push_varint(&mut out, delta.removed_hwnds.len() as u32);
    for &hwnd in &delta.removed_hwnds {
        push_u32(&mut out, hwnd);
    }

    push_varint(&mut out, delta.op_patches.len() as u32);
    for patch in &delta.op_patches {
        match *patch {
            OpPatch::Replace { index, op } => {
                out.push(0);
                push_varint(&mut out, index);
                encode_op(&mut out, &op);
            }
            OpPatch::Append { op } => {
                out.push(1);
                encode_op(&mut out, &op);
            }
            OpPatch::Truncate { new_len } => {
                out.push(2);
                push_varint(&mut out, new_len);
            }
        }
    }

    let crc = fnv1a_64(&out);
    push_u64(&mut out, crc);
    out
}

/// Decode a `VDS+` delta buffer into a `SnapshotDelta`.
pub fn decode_vdsd_delta(bytes: &[u8]) -> Result<SnapshotDelta, &'static str> {
    if bytes.len() < 32 {
        return Err("vdsd delta: buffer too short");
    }
    let payload_len = bytes.len() - 8;
    let expected_crc = u64::from_le_bytes([
        bytes[payload_len],
        bytes[payload_len + 1],
        bytes[payload_len + 2],
        bytes[payload_len + 3],
        bytes[payload_len + 4],
        bytes[payload_len + 5],
        bytes[payload_len + 6],
        bytes[payload_len + 7],
    ]);
    if fnv1a_64(&bytes[..payload_len]) != expected_crc {
        return Err("vdsd delta: checksum mismatch");
    }

    let mut r = WireReader::new(&bytes[..payload_len]);
    if r.read_bytes(4)? != VDSD_DELTA_MAGIC {
        return Err("vdsd delta: bad magic");
    }
    if r.read_u16()? != VDSD_VERSION {
        return Err("vdsd delta: unsupported version");
    }
    let base_frame_gen = r.read_u32()?;
    let target_frame_gen = r.read_u32()?;
    let timestamp_ms = r.read_u64()?;

    let base_string_count = r.read_u16()?;
    let s_count = r.read_varint()? as usize;
    let mut added_strings = Vec::with_capacity(s_count);
    for _ in 0..s_count {
        let len = r.read_varint()? as usize;
        let sb = r.read_bytes(len)?;
        let s = core::str::from_utf8(sb).map_err(|_| "vdsd delta: invalid UTF-8")?;
        added_strings.push(String::from(s));
    }

    let base_font_count = r.read_u16()?;
    let f_count = r.read_varint()? as usize;
    let mut added_fonts = Vec::with_capacity(f_count);
    for _ in 0..f_count {
        added_fonts.push(FontEntry {
            family_idx: r.read_u16()?,
            size_px: r.read_u8()?,
            weight: r.read_u8()?,
            flags: r.read_u8()?,
        });
    }

    let h_count = r.read_varint()? as usize;
    let mut upserted_handles = Vec::with_capacity(h_count);
    for _ in 0..h_count {
        upserted_handles.push(decode_handle(&mut r)?);
    }

    let rem_count = r.read_varint()? as usize;
    let mut removed_hwnds = Vec::with_capacity(rem_count);
    for _ in 0..rem_count {
        removed_hwnds.push(r.read_u32()?);
    }

    let p_count = r.read_varint()? as usize;
    let mut op_patches = Vec::with_capacity(p_count);
    for _ in 0..p_count {
        match r.read_u8()? {
            0 => {
                let index = r.read_varint()?;
                let op = decode_op(&mut r)?;
                op_patches.push(OpPatch::Replace { index, op });
            }
            1 => {
                let op = decode_op(&mut r)?;
                op_patches.push(OpPatch::Append { op });
            }
            2 => {
                let new_len = r.read_varint()?;
                op_patches.push(OpPatch::Truncate { new_len });
            }
            _ => return Err("vdsd delta: invalid OpPatch tag"),
        }
    }

    Ok(SnapshotDelta {
        base_frame_gen,
        target_frame_gen,
        timestamp_ms,
        base_string_count,
        added_strings,
        base_font_count,
        added_fonts,
        upserted_handles,
        removed_hwnds,
        op_patches,
    })
}

// ============================================================================
// Instant Resume Hydrator (< 50 us Handle Restoration + O(1) Hit-Test Grid)
// ============================================================================

/// Hydrated live window entry ready for immediate VM resume input routing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResumedWindow {
    pub hwnd: u32,
    pub parent_hwnd: u32,
    pub hdc: u32,
    pub hmenu: u32,
    pub pid: u32,
    pub tid: u32,
    pub z_order: u16,
    pub bounds: RectI16,
    pub client_rect: RectI16,
    pub flags: u16,
    pub class_name: String,
    pub title: String,
    pub child_controls: Vec<u32>,
}

/// Coarse 64x64 tile hit-test grid accelerating pointer hit-testing on frame 0.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HitTestGrid {
    pub width: u16,
    pub height: u16,
    pub tiles_x: usize,
    pub tiles_y: usize,
    /// For each tile, the index into `ResumedWindowTable::windows` of the
    /// topmost visible window covering the entire tile, or `u16::MAX` if mixed.
    pub uniform_tile_window: Vec<u16>,
    /// Flat per-tile candidate window indices (front-to-back) when not uniform.
    pub tile_offsets: Vec<u32>,
    pub tile_candidates: Vec<u16>,
}

/// Hydrated window manager state extracted from a `VDSD` snapshot in `< 50 us`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResumedWindowTable {
    pub active_hwnd: u32,
    /// Front-to-back z-order list of visible HWNDs (highest z_order first).
    pub z_order: Vec<u32>,
    /// All resumed windows stored in a contiguous Vec.
    pub windows: Vec<ResumedWindow>,
    /// Sorted `(hwnd, index_in_windows)` table for O(log N) allocation-free lookup.
    pub hwnd_index: Vec<(u32, u16)>,
    /// Coarse 64x64 hit-test grid.
    pub hit_grid: HitTestGrid,
}

impl ResumedWindowTable {
    /// Look up a resumed window by `HWND` in O(log N).
    #[inline]
    pub fn get(&self, hwnd: u32) -> Option<&ResumedWindow> {
        let pos = self
            .hwnd_index
            .binary_search_by_key(&hwnd, |&(k, _)| k)
            .ok()?;
        let idx = self.hwnd_index[pos].1 as usize;
        self.windows.get(idx)
    }

    /// Hit-test a screen point `(x, y)` to find the topmost visible `HWND` in O(1).
    #[inline]
    pub fn hit_test(&self, x: i32, y: i32) -> u32 {
        if x < 0 || y < 0 || x >= self.hit_grid.width as i32 || y >= self.hit_grid.height as i32 {
            return 0;
        }
        let tx = (x as usize) / TILE_SIZE;
        let ty = (y as usize) / TILE_SIZE;
        let tidx = ty * self.hit_grid.tiles_x + tx;
        let uniform = self.hit_grid.uniform_tile_window[tidx];
        if uniform != u16::MAX {
            return self.windows[uniform as usize].hwnd;
        }
        let start = self.hit_grid.tile_offsets[tidx] as usize;
        let end = self.hit_grid.tile_offsets[tidx + 1] as usize;
        for &widx in &self.hit_grid.tile_candidates[start..end] {
            let win = &self.windows[widx as usize];
            if win.bounds.contains(x, y) {
                return win.hwnd;
            }
        }
        0
    }
}

/// Extract the full `ResumedWindowTable` from an in-memory `DrawSnapshot`.
pub fn hydrate_resume_handles(snapshot: &DrawSnapshot) -> ResumedWindowTable {
    hydrate_from_parts(
        snapshot.width,
        snapshot.height,
        &snapshot.strings,
        &snapshot.handles,
    )
}

/// Fast-path VM resume hydrator: parses only the header, string pool, and handle
/// table from raw `VDSD` bytes without decoding the draw-op stream.
pub fn hydrate_resume_handles_from_bytes(bytes: &[u8]) -> Result<ResumedWindowTable, &'static str> {
    if bytes.len() < 32 {
        return Err("vdsd: buffer too short");
    }
    let payload_len = bytes.len() - 8;
    let mut r = WireReader::new(&bytes[..payload_len]);
    if r.read_bytes(4)? != VDSD_MAGIC {
        return Err("vdsd: bad magic");
    }
    if r.read_u16()? != VDSD_VERSION {
        return Err("vdsd: unsupported version");
    }
    let _edition = r.read_u8()?;
    let _reserved = r.read_u8()?;
    let width = r.read_u16()?;
    let height = r.read_u16()?;
    let _ts = r.read_u64()?;
    let _gen = r.read_u32()?;

    let string_count = r.read_varint()? as usize;
    let mut strings = Vec::with_capacity(string_count);
    for _ in 0..string_count {
        let len = r.read_varint()? as usize;
        let sb = r.read_bytes(len)?;
        let s = core::str::from_utf8(sb).map_err(|_| "vdsd: invalid UTF-8")?;
        strings.push(String::from(s));
    }

    // Skip font pool (5 bytes per entry).
    let font_count = r.read_varint()? as usize;
    r.read_bytes(font_count * 5)?;

    let handle_count = r.read_varint()? as usize;
    let mut handles = Vec::with_capacity(handle_count);
    for _ in 0..handle_count {
        handles.push(decode_handle(&mut r)?);
    }

    let pool = StringPool { strings };
    Ok(hydrate_from_parts(width, height, &pool, &handles))
}

fn hydrate_from_parts(
    width: u16,
    height: u16,
    strings: &StringPool,
    handles: &[SnapshotHandleEntry],
) -> ResumedWindowTable {
    let mut windows = Vec::with_capacity(handles.len());
    let mut hwnd_index = Vec::with_capacity(handles.len());
    let mut visible_indices: Vec<(u16, u16)> = Vec::with_capacity(handles.len());
    let mut active_hwnd = 0u32;

    for (i, h) in handles.iter().enumerate() {
        let idx = i as u16;
        if (h.flags & HANDLE_FLAG_ACTIVE) != 0 {
            active_hwnd = h.hwnd;
        }
        if (h.flags & HANDLE_FLAG_VISIBLE) != 0 && (h.flags & HANDLE_FLAG_MINIMIZED) == 0 {
            visible_indices.push((h.z_order, idx));
        }
        hwnd_index.push((h.hwnd, idx));
        windows.push(ResumedWindow {
            hwnd: h.hwnd,
            parent_hwnd: h.parent_hwnd,
            hdc: h.hdc,
            hmenu: h.hmenu,
            pid: h.pid,
            tid: h.tid,
            z_order: h.z_order,
            bounds: h.bounds,
            client_rect: h.client_rect,
            flags: h.flags,
            class_name: String::from(strings.get(h.class_idx)),
            title: String::from(strings.get(h.title_idx)),
            child_controls: h.child_controls.clone(),
        });
    }

    hwnd_index.sort_unstable_by_key(|&(hwnd, _)| hwnd);
    // Sort front-to-back: highest z_order first, tie-break by later handle index.
    visible_indices.sort_unstable_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));

    let z_order: Vec<u32> = visible_indices
        .iter()
        .map(|&(_, idx)| windows[idx as usize].hwnd)
        .collect();

    let tiles_x = (width as usize).div_ceil(TILE_SIZE).max(1);
    let tiles_y = (height as usize).div_ceil(TILE_SIZE).max(1);
    let num_tiles = tiles_x * tiles_y;
    let mut uniform_tile_window = vec![u16::MAX; num_tiles];
    let mut tile_offsets = Vec::with_capacity(num_tiles + 1);
    let mut tile_candidates = Vec::with_capacity(num_tiles * 2);

    for ty in 0..tiles_y {
        let tile_y0 = (ty * TILE_SIZE) as i32;
        let tile_y1 = (tile_y0 + TILE_SIZE as i32).min(height as i32);
        for tx in 0..tiles_x {
            let tile_x0 = (tx * TILE_SIZE) as i32;
            let tile_x1 = (tile_x0 + TILE_SIZE as i32).min(width as i32);
            let tidx = ty * tiles_x + tx;
            tile_offsets.push(tile_candidates.len() as u32);

            let mut first = true;
            for &(_, widx) in &visible_indices {
                let b = windows[widx as usize].bounds;
                if b.right() <= tile_x0
                    || (b.x as i32) >= tile_x1
                    || b.bottom() <= tile_y0
                    || (b.y as i32) >= tile_y1
                {
                    continue;
                }
                let covers_tile = (b.x as i32) <= tile_x0
                    && b.right() >= tile_x1
                    && (b.y as i32) <= tile_y0
                    && b.bottom() >= tile_y1;
                if first && covers_tile {
                    uniform_tile_window[tidx] = widx;
                    break;
                }
                first = false;
                tile_candidates.push(widx);
                if covers_tile {
                    break;
                }
            }
        }
    }
    tile_offsets.push(tile_candidates.len() as u32);

    ResumedWindowTable {
        active_hwnd,
        z_order,
        windows,
        hwnd_index,
        hit_grid: HitTestGrid {
            width,
            height,
            tiles_x,
            tiles_y,
            uniform_tile_window,
            tile_offsets,
            tile_candidates,
        },
    }
}

// ============================================================================
// Optimization 1: Opaque Front-to-Back Occlusion Culling (OcclusionGrid)
// ============================================================================

/// 64x64 tile bitmask grid tracking tiles 100% covered by opaque front ops.
#[derive(Debug, Clone)]
pub struct OcclusionGrid {
    pub tiles_x: usize,
    pub tiles_y: usize,
    /// Bitset (`1` = tile is completely occluded by a front opaque op).
    words: Vec<u64>,
}

impl OcclusionGrid {
    pub fn new(width: usize, height: usize) -> Self {
        let tiles_x = width.div_ceil(TILE_SIZE).max(1);
        let tiles_y = height.div_ceil(TILE_SIZE).max(1);
        let word_count = (tiles_x * tiles_y).div_ceil(64);
        Self {
            tiles_x,
            tiles_y,
            words: vec![0u64; word_count],
        }
    }

    pub fn reset(&mut self, width: usize, height: usize) {
        self.tiles_x = width.div_ceil(TILE_SIZE).max(1);
        self.tiles_y = height.div_ceil(TILE_SIZE).max(1);
        let word_count = (self.tiles_x * self.tiles_y).div_ceil(64);
        self.words.clear();
        self.words.resize(word_count, 0);
    }

    #[inline(always)]
    pub fn is_occluded(&self, tx: usize, ty: usize) -> bool {
        let idx = ty * self.tiles_x + tx;
        (self.words[idx >> 6] & (1u64 << (idx & 63))) != 0
    }

    #[inline(always)]
    pub fn set_occluded(&mut self, tx: usize, ty: usize) {
        let idx = ty * self.tiles_x + tx;
        self.words[idx >> 6] |= 1u64 << (idx & 63);
    }

    /// Mark every 64x64 tile completely contained inside `rect` as occluded.
    #[inline]
    pub fn mark_opaque_rect(&mut self, rect: RectI16, screen_w: usize, screen_h: usize) {
        let x0 = (rect.x as i32).max(0) as usize;
        let y0 = (rect.y as i32).max(0) as usize;
        let x1 = (rect.right()).min(screen_w as i32).max(0) as usize;
        let y1 = (rect.bottom()).min(screen_h as i32).max(0) as usize;
        if x1 <= x0 || y1 <= y0 {
            return;
        }
        // First tile whose left edge >= x0.
        let tx_start = x0.div_ceil(TILE_SIZE);
        // First tile whose top edge >= y0.
        let ty_start = y0.div_ceil(TILE_SIZE);
        // Exclusive end tile whose right edge <= x1 (handling partial right edge of screen).
        let tx_end = if x1 >= screen_w {
            self.tiles_x
        } else {
            x1 / TILE_SIZE
        };
        let ty_end = if y1 >= screen_h {
            self.tiles_y
        } else {
            y1 / TILE_SIZE
        };
        if tx_start >= tx_end || ty_start >= ty_end {
            return;
        }
        for ty in ty_start..ty_end {
            for tx in tx_start..tx_end {
                self.set_occluded(tx, ty);
            }
        }
    }

    /// Count how many tiles are currently marked occluded.
    pub fn occluded_tile_count(&self) -> usize {
        self.words.iter().map(|w| w.count_ones() as usize).sum()
    }
}

// ============================================================================
// Optimization 2, 3, 4: Tile-Binned Dirty-Tile Replayer, Fast Span Fill,
// Separable Sliding-Window Box Blur, and Pre-Baked 5x7 Glyph Table
// ============================================================================

/// Pre-clipped draw op ready for tile binning and rasterization.
#[derive(Debug, Clone, Copy)]
struct ResolvedOp {
    op: PackedDrawOp,
    /// Clipped bounding box intersected with active clip rect and screen rect.
    eff: RectI16,
    /// Tile range `[tx0..=tx1, ty0..=ty1]`.
    tx0: u16,
    tx1: u16,
    ty0: u16,
    ty1: u16,
    /// Precomputed content hash for fast dirty-tile hash accumulation.
    content_hash: u64,
}

/// Performance counters returned by `TileBinnedReplayer::replay_rgba32`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ReplayStats {
    pub total_tiles: usize,
    pub dirty_tiles: usize,
    pub skipped_clean_tiles: usize,
    pub ops_submitted: usize,
    pub ops_occluded_tiles: usize,
    pub ops_rendered_tiles: usize,
    pub glass_tiles_blurred: usize,
    pub pixels_written: usize,
}

/// High-speed 64x64 tile-binned replayer with persistent dirty-tile hash cache
/// and reusable scratch buffers for zero-allocation steady-state frames.
pub struct TileBinnedReplayer {
    width: usize,
    height: usize,
    tiles_x: usize,
    tiles_y: usize,
    tile_hashes: Vec<u64>,
    occlusion: OcclusionGrid,
    resolved: Vec<ResolvedOp>,
    /// Per-tile surviving op indices (in back-to-front draw order).
    tile_bins: Vec<Vec<u32>>,
    /// Reusable horizontal blur scratch buffer (max 64x64 = 4096 pixels, 16 KB, L1 hot).
    blur_tmp: Vec<u32>,
}

impl TileBinnedReplayer {
    pub fn new(width: usize, height: usize) -> Self {
        let tiles_x = width.div_ceil(TILE_SIZE).max(1);
        let tiles_y = height.div_ceil(TILE_SIZE).max(1);
        let num_tiles = tiles_x * tiles_y;
        Self {
            width,
            height,
            tiles_x,
            tiles_y,
            tile_hashes: vec![0u64; num_tiles],
            occlusion: OcclusionGrid::new(width, height),
            resolved: Vec::with_capacity(256),
            tile_bins: (0..num_tiles).map(|_| Vec::with_capacity(16)).collect(),
            blur_tmp: vec![0u32; TILE_SIZE * TILE_SIZE],
        }
    }

    /// Force the next replay to redraw every tile (cold render).
    pub fn invalidate_all(&mut self) {
        self.tile_hashes.fill(0);
    }

    fn ensure_dimensions(&mut self, width: usize, height: usize) {
        if self.width == width && self.height == height {
            return;
        }
        self.width = width;
        self.height = height;
        self.tiles_x = width.div_ceil(TILE_SIZE).max(1);
        self.tiles_y = height.div_ceil(TILE_SIZE).max(1);
        let num_tiles = self.tiles_x * self.tiles_y;
        self.tile_hashes.clear();
        self.tile_hashes.resize(num_tiles, 0);
        self.occlusion.reset(width, height);
        self.tile_bins.clear();
        self.tile_bins
            .resize_with(num_tiles, || Vec::with_capacity(16));
    }

    /// Replay `snapshot` into an `0xAARRGGBB` framebuffer (`width * height` pixels).
    pub fn replay_rgba32(
        &mut self,
        snapshot: &DrawSnapshot,
        fb: &mut [u32],
    ) -> Result<ReplayStats, &'static str> {
        let w = snapshot.width as usize;
        let h = snapshot.height as usize;
        if w == 0 || h == 0 {
            return Err("vdsd replay: zero viewport dimension");
        }
        if fb.len() < w * h {
            return Err("vdsd replay: framebuffer too small");
        }
        self.ensure_dimensions(w, h);

        let screen = RectI16::new(0, 0, snapshot.width as i16, snapshot.height as i16);
        let mut clip_stack = [screen; 16];
        let mut clip_depth = 0usize;

        // Pass 1: resolve clip stack and compute effective bounds + per-op content hash.
        self.resolved.clear();
        for &op in &snapshot.ops {
            match op.kind {
                DrawOpKind::ClipPush => {
                    let next_clip = clip_stack[clip_depth].intersect(op.rect);
                    if clip_depth + 1 < clip_stack.len() {
                        clip_depth += 1;
                    }
                    clip_stack[clip_depth] = next_clip;
                    continue;
                }
                DrawOpKind::ClipPop => {
                    if clip_depth > 0 {
                        clip_depth -= 1;
                    }
                    continue;
                }
                _ => {}
            }
            let eff = op.bounds().intersect(clip_stack[clip_depth]);
            if eff.is_empty() {
                continue;
            }
            let x0 = eff.x as usize;
            let y0 = eff.y as usize;
            let x1 = (eff.right() as usize).saturating_sub(1);
            let y1 = (eff.bottom() as usize).saturating_sub(1);

            let mut ch = 0xCBF2_9CE4_8422_2325u64;
            ch = fnv_mix_u32(ch, op.kind as u32);
            ch = fnv_mix_u32(ch, ((op.rect.x as u16 as u32) << 16) | (op.rect.y as u16 as u32));
            ch = fnv_mix_u32(ch, ((op.rect.w as u16 as u32) << 16) | (op.rect.h as u16 as u32));
            ch = fnv_mix_u32(ch, ((eff.x as u16 as u32) << 16) | (eff.y as u16 as u32));
            ch = fnv_mix_u32(ch, ((eff.w as u16 as u32) << 16) | (eff.h as u16 as u32));
            ch = fnv_mix_u32(ch, op.color0);
            ch = fnv_mix_u32(ch, op.color1);
            ch = fnv_mix_u32(ch, ((op.param0 as u32) << 16) | (op.param1 as u32));
            ch = fnv_mix_u32(ch, op.flags as u32);
            if op.kind == DrawOpKind::TextRun {
                let text = snapshot.strings.get(op.param0);
                ch = fnv_mix_u64(ch, fnv1a_64(text.as_bytes()));
                if let Some(f) = snapshot.fonts.get(op.param1) {
                    ch = fnv_mix_u32(
                        ch,
                        ((f.size_px as u32) << 16) | ((f.weight as u32) << 8) | (f.flags as u32),
                    );
                }
            } else if op.kind == DrawOpKind::IconRef && op.param1 != NO_STRING_IDX {
                let label = snapshot.strings.get(op.param1);
                ch = fnv_mix_u64(ch, fnv1a_64(label.as_bytes()));
            }

            self.resolved.push(ResolvedOp {
                op,
                eff,
                tx0: (x0 / TILE_SIZE) as u16,
                tx1: (x1 / TILE_SIZE) as u16,
                ty0: (y0 / TILE_SIZE) as u16,
                ty1: (y1 / TILE_SIZE) as u16,
                content_hash: ch,
            });
        }

        // Pass 2: front-to-back opaque occlusion culling + tile binning.
        let num_tiles = self.tiles_x * self.tiles_y;
        self.occlusion.reset(w, h);
        for bin in &mut self.tile_bins {
            bin.clear();
        }

        let mut stats = ReplayStats {
            total_tiles: num_tiles,
            ops_submitted: self.resolved.len(),
            ..ReplayStats::default()
        };

        for idx in (0..self.resolved.len()).rev() {
            let rop = self.resolved[idx];
            for ty in rop.ty0 as usize..=rop.ty1 as usize {
                let row_base = ty * self.tiles_x;
                for tx in rop.tx0 as usize..=rop.tx1 as usize {
                    if self.occlusion.is_occluded(tx, ty) {
                        stats.ops_occluded_tiles += 1;
                        continue;
                    }
                    self.tile_bins[row_base + tx].push(idx as u32);
                }
            }
            if rop.op.is_fully_opaque_rect() {
                self.occlusion.mark_opaque_rect(rop.eff, w, h);
            }
        }

        // Pass 3: per-tile dirty-hash check + back-to-front rasterization of dirty tiles.
        for ty in 0..self.tiles_y {
            let tile_y0 = ty * TILE_SIZE;
            let tile_y1 = (tile_y0 + TILE_SIZE).min(h);
            for tx in 0..self.tiles_x {
                let tile_x0 = tx * TILE_SIZE;
                let tile_x1 = (tile_x0 + TILE_SIZE).min(w);
                let tidx = ty * self.tiles_x + tx;
                let bin = &self.tile_bins[tidx];

                let mut tile_hash: u64 = 0x9E37_79B9_7F4A_7C15;
                // Bin is stored front-to-back; iterate in reverse for back-to-front draw order.
                for &op_idx in bin.iter().rev() {
                    tile_hash = fnv_mix_u64(tile_hash, self.resolved[op_idx as usize].content_hash);
                }
                if tile_hash == 0 {
                    tile_hash = 1;
                }

                if self.tile_hashes[tidx] == tile_hash {
                    stats.skipped_clean_tiles += 1;
                    continue;
                }
                self.tile_hashes[tidx] = tile_hash;
                stats.dirty_tiles += 1;

                let tile_rect = RectI16::new(
                    tile_x0 as i16,
                    tile_y0 as i16,
                    (tile_x1 - tile_x0) as i16,
                    (tile_y1 - tile_y0) as i16,
                );

                for &op_idx in bin.iter().rev() {
                    let rop = self.resolved[op_idx as usize];
                    let clip = rop.eff.intersect(tile_rect);
                    if clip.is_empty() {
                        continue;
                    }
                    stats.ops_rendered_tiles += 1;
                    let cx0 = clip.x as usize;
                    let cy0 = clip.y as usize;
                    let cx1 = clip.right() as usize;
                    let cy1 = clip.bottom() as usize;

                    match rop.op.kind {
                        DrawOpKind::FillRect => {
                            stats.pixels_written += (cx1 - cx0) * (cy1 - cy0);
                            draw_fill_rect(fb, w, cx0, cy0, cx1, cy1, rop.op.color0);
                        }
                        DrawOpKind::VGradRect => {
                            stats.pixels_written += (cx1 - cx0) * (cy1 - cy0);
                            draw_vgrad_rect(
                                fb,
                                w,
                                rop.op.rect,
                                cx0,
                                cy0,
                                cx1,
                                cy1,
                                rop.op.color0,
                                rop.op.color1,
                            );
                        }
                        DrawOpKind::HGradRect => {
                            stats.pixels_written += (cx1 - cx0) * (cy1 - cy0);
                            draw_hgrad_rect(
                                fb,
                                w,
                                rop.op.rect,
                                cx0,
                                cy0,
                                cx1,
                                cy1,
                                rop.op.color0,
                                rop.op.color1,
                            );
                        }
                        DrawOpKind::BevelRect => {
                            stats.pixels_written += (cx1 - cx0) * (cy1 - cy0);
                            draw_bevel_rect(
                                fb,
                                w,
                                rop.op.rect,
                                cx0,
                                cy0,
                                cx1,
                                cy1,
                                rop.op.color0,
                                rop.op.color1,
                                rop.op.param0.max(1) as usize,
                                (rop.op.flags & BEVEL_FLAG_RAISED) != 0,
                            );
                        }
                        DrawOpKind::GlassBlurRect => {
                            stats.glass_tiles_blurred += 1;
                            stats.pixels_written += (cx1 - cx0) * (cy1 - cy0);
                            draw_glass_blur_rect(
                                fb,
                                &mut self.blur_tmp,
                                w,
                                rop.op.rect,
                                cx0,
                                cy0,
                                cx1,
                                cy1,
                                rop.op.color0,
                                rop.op.color1,
                                rop.op.param0.clamp(1, 16) as usize,
                            );
                        }
                        DrawOpKind::TextRun => {
                            let text = snapshot.strings.get(rop.op.param0);
                            let scale = snapshot
                                .fonts
                                .get(rop.op.param1)
                                .map(|f| if f.size_px >= 18 { 2usize } else { 1usize })
                                .unwrap_or(1);
                            stats.pixels_written += draw_text_run(
                                fb,
                                w,
                                rop.op.rect.x as i32,
                                rop.op.rect.y as i32,
                                cx0,
                                cy0,
                                cx1,
                                cy1,
                                text,
                                rop.op.color0,
                                rop.op.color1,
                                scale,
                            );
                        }
                        DrawOpKind::IconRef => {
                            stats.pixels_written += draw_icon_ref(
                                fb,
                                w,
                                rop.op.rect,
                                cx0,
                                cy0,
                                cx1,
                                cy1,
                                rop.op.color0,
                                rop.op.color1,
                                rop.op.param0,
                            );
                        }
                        DrawOpKind::RoundedRect => {
                            stats.pixels_written += (cx1 - cx0) * (cy1 - cy0);
                            draw_rounded_rect(
                                fb,
                                w,
                                rop.op.rect,
                                cx0,
                                cy0,
                                cx1,
                                cy1,
                                rop.op.color0,
                                rop.op.color1,
                                rop.op.param0 as i32,
                            );
                        }
                        DrawOpKind::Line => {
                            stats.pixels_written += draw_line(
                                fb,
                                w,
                                rop.op.rect.x as i32,
                                rop.op.rect.y as i32,
                                rop.op.rect.w as i32,
                                rop.op.rect.h as i32,
                                cx0,
                                cy0,
                                cx1,
                                cy1,
                                rop.op.color0,
                            );
                        }
                        DrawOpKind::ClipPush | DrawOpKind::ClipPop => {}
                    }
                }
            }
        }

        Ok(stats)
    }
}

// ============================================================================
// Fast Pre-Clipped Pixel Primitives (Auto-Vectorized Span Fills + SWAR Blend)
// ============================================================================

/// Branchless SWAR 2-channel alpha blend (`src` over `dst`).
#[inline(always)]
fn blend_swar(dst: u32, src_rb: u32, src_ag: u32, inv_a: u32) -> u32 {
    let dst_rb = dst & 0x00FF_00FF;
    let dst_ag = (dst >> 8) & 0x00FF_00FF;
    let rb = (src_rb + dst_rb * inv_a) >> 8;
    let ag = (src_ag + dst_ag * inv_a) >> 8;
    0xFF00_0000 | (rb & 0x00FF_00FF) | ((ag & 0x0000_00FF) << 8)
}

#[inline(always)]
fn draw_fill_rect(
    fb: &mut [u32],
    stride: usize,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    color: u32,
) {
    let a = color >> 24;
    if a == 0 {
        return;
    }
    if a == 0xFF {
        for y in y0..y1 {
            let start = y * stride + x0;
            fb[start..start + (x1 - x0)].fill(color);
        }
    } else {
        let inv_a = 256 - a;
        let src_rb = (color & 0x00FF_00FF) * a;
        let src_ag = ((color >> 8) & 0x00FF_00FF) * a;
        for y in y0..y1 {
            let start = y * stride + x0;
            for px in &mut fb[start..start + (x1 - x0)] {
                *px = blend_swar(*px, src_rb, src_ag, inv_a);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn draw_vgrad_rect(
    fb: &mut [u32],
    stride: usize,
    full: RectI16,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    c0: u32,
    c1: u32,
) {
    let h = (full.h as i32).max(1);
    let r0 = ((c0 >> 16) & 0xFF) as i32;
    let g0 = ((c0 >> 8) & 0xFF) as i32;
    let b0 = (c0 & 0xFF) as i32;
    let a0 = ((c0 >> 24) & 0xFF) as i32;

    let dr = (((c1 >> 16) & 0xFF) as i32) - r0;
    let dg = (((c1 >> 8) & 0xFF) as i32) - g0;
    let db = ((c1 & 0xFF) as i32) - b0;
    let da = (((c1 >> 24) & 0xFF) as i32) - a0;

    let opaque = a0 == 0xFF && da == 0;
    let full_y = full.y as i32;
    let span = x1 - x0;

    for y in y0..y1 {
        let dy = (y as i32 - full_y).clamp(0, h);
        let r = (r0 + (dr * dy) / h) as u32;
        let g = (g0 + (dg * dy) / h) as u32;
        let b = (b0 + (db * dy) / h) as u32;
        let start = y * stride + x0;
        if opaque {
            let col = 0xFF00_0000 | (r << 16) | (g << 8) | b;
            fb[start..start + span].fill(col);
        } else {
            let a = (a0 + (da * dy) / h) as u32;
            if a == 0 {
                continue;
            }
            let col = (a << 24) | (r << 16) | (g << 8) | b;
            let inv_a = 256 - a;
            let src_rb = (col & 0x00FF_00FF) * a;
            let src_ag = ((col >> 8) & 0x00FF_00FF) * a;
            for px in &mut fb[start..start + span] {
                *px = blend_swar(*px, src_rb, src_ag, inv_a);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn draw_hgrad_rect(
    fb: &mut [u32],
    stride: usize,
    full: RectI16,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    c0: u32,
    c1: u32,
) {
    let w = (full.w as i32).max(1);
    let span = x1 - x0;
    let r0 = ((c0 >> 16) & 0xFF) as i32;
    let g0 = ((c0 >> 8) & 0xFF) as i32;
    let b0 = (c0 & 0xFF) as i32;
    let a0 = ((c0 >> 24) & 0xFF) as i32;

    let dr = (((c1 >> 16) & 0xFF) as i32) - r0;
    let dg = (((c1 >> 8) & 0xFF) as i32) - g0;
    let db = ((c1 & 0xFF) as i32) - b0;
    let da = (((c1 >> 24) & 0xFF) as i32) - a0;

    let full_x = full.x as i32;
    let mut row_buf = [0u32; TILE_SIZE];
    let opaque = a0 == 0xFF && da == 0;

    for (i, slot) in row_buf[..span].iter_mut().enumerate() {
        let dx = ((x0 + i) as i32 - full_x).clamp(0, w);
        let r = (r0 + (dr * dx) / w) as u32;
        let g = (g0 + (dg * dx) / w) as u32;
        let b = (b0 + (db * dx) / w) as u32;
        let a = (a0 + (da * dx) / w) as u32;
        *slot = (a << 24) | (r << 16) | (g << 8) | b;
    }

    if opaque {
        for y in y0..y1 {
            let start = y * stride + x0;
            fb[start..start + span].copy_from_slice(&row_buf[..span]);
        }
    } else {
        for y in y0..y1 {
            let start = y * stride + x0;
            let dst_row = &mut fb[start..start + span];
            for i in 0..span {
                let col = row_buf[i];
                let a = col >> 24;
                if a == 0 {
                    continue;
                }
                let inv_a = 256 - a;
                let src_rb = (col & 0x00FF_00FF) * a;
                let src_ag = ((col >> 8) & 0x00FF_00FF) * a;
                dst_row[i] = blend_swar(dst_row[i], src_rb, src_ag, inv_a);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn draw_bevel_rect(
    fb: &mut [u32],
    stride: usize,
    full: RectI16,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    highlight: u32,
    shadow: u32,
    thickness: usize,
    raised: bool,
) {
    let (tl, br) = if raised {
        (highlight, shadow)
    } else {
        (shadow, highlight)
    };
    let fx0 = full.x as usize;
    let fy0 = full.y as usize;
    let fx1 = full.right() as usize;
    let fy1 = full.bottom() as usize;

    // Top edge
    let ty1 = (fy0 + thickness).min(y1);
    if y0 < ty1 {
        draw_fill_rect(fb, stride, x0, y0, x1, ty1, tl);
    }
    // Bottom edge
    let by0 = fy1.saturating_sub(thickness).max(y0);
    if by0 < y1 {
        draw_fill_rect(fb, stride, x0, by0, x1, y1, br);
    }
    // Left edge
    let lx1 = (fx0 + thickness).min(x1);
    if x0 < lx1 {
        draw_fill_rect(fb, stride, x0, y0, lx1, y1, tl);
    }
    // Right edge
    let rx0 = fx1.saturating_sub(thickness).max(x0);
    if rx0 < x1 {
        draw_fill_rect(fb, stride, rx0, y0, x1, y1, br);
    }
}

/// Fast O(1)-per-pixel separable sliding-window box blur with fused Aero glass tint.
///
/// Operates entirely inside the clipped tile rect `[x0..x1, y0..y1]` (at most 64x64 = 16 KB,
/// staying resident in L1 cache) and uses fixed-point reciprocal multiplication instead of
/// per-pixel integer division.
#[allow(clippy::too_many_arguments)]
#[inline]
fn draw_glass_blur_rect(
    fb: &mut [u32],
    tmp: &mut [u32],
    stride: usize,
    full: RectI16,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    tint: u32,
    border: u32,
    radius: usize,
) {
    let w = x1 - x0;
    let h = y1 - y0;
    if w == 0 || h == 0 {
        return;
    }
    let rad = radius.min(w.saturating_sub(1)).min(h.saturating_sub(1));
    if rad == 0 {
        draw_fill_rect(fb, stride, x0, y0, x1, y1, tint);
        return;
    }

    let k = (2 * rad + 1) as u32;
    let inv_k = (65536u32 + k / 2) / k;

    // Pass 1: Horizontal sliding window from `fb` -> `tmp` (row-major).
    let rad_p1 = rad as u32 + 1;
    for ly in 0..h {
        let row_start = (y0 + ly) * stride + x0;
        let row = &fb[row_start..row_start + w];
        let out_row = &mut tmp[ly * w..(ly + 1) * w];

        let first = row[0];
        let mut sr = ((first >> 16) & 0xFF) * rad_p1;
        let mut sg = ((first >> 8) & 0xFF) * rad_p1;
        let mut sb = (first & 0xFF) * rad_p1;
        for rx in 1..=rad {
            let p = row[rx];
            sr += (p >> 16) & 0xFF;
            sg += (p >> 8) & 0xFF;
            sb += p & 0xFF;
        }

        let mid_end = w.saturating_sub(rad + 1);
        for lx in 0..w {
            let r = (sr * inv_k) >> 16;
            let g = (sg * inv_k) >> 16;
            let b = (sb * inv_k) >> 16;
            out_row[lx] = 0xFF00_0000 | (r << 16) | (g << 8) | b;

            let leave = if lx >= rad { row[lx - rad] } else { first };
            let enter = if lx < mid_end {
                row[lx + rad + 1]
            } else {
                row[w - 1]
            };
            sr = sr + ((enter >> 16) & 0xFF) - ((leave >> 16) & 0xFF);
            sg = sg + ((enter >> 8) & 0xFF) - ((leave >> 8) & 0xFF);
            sb = sb + (enter & 0xFF) - (leave & 0xFF);
        }
    }

    // Pass 2: Row-major vertical sliding window from `tmp` -> `fb` with fused Aero tint blend.
    // Using `[u32; TILE_SIZE]` column accumulators keeps both `tmp` reads and `fb` writes
    // strictly sequential (stride-1), enabling L1 prefetching and LLVM SIMD auto-vectorization.
    let tint_a = tint >> 24;
    let inv_a = 256 - tint_a;
    let src_rb = (tint & 0x00FF_00FF) * tint_a;
    let src_ag = ((tint >> 8) & 0x00FF_00FF) * tint_a;

    let mut sr_col = [0u32; TILE_SIZE];
    let mut sg_col = [0u32; TILE_SIZE];
    let mut sb_col = [0u32; TILE_SIZE];

    let first_row = &tmp[..w];
    for lx in 0..w {
        let p = first_row[lx];
        sr_col[lx] = ((p >> 16) & 0xFF) * rad_p1;
        sg_col[lx] = ((p >> 8) & 0xFF) * rad_p1;
        sb_col[lx] = (p & 0xFF) * rad_p1;
    }
    for ry in 1..=rad {
        let rrow = &tmp[ry * w..(ry + 1) * w];
        for lx in 0..w {
            let p = rrow[lx];
            sr_col[lx] += (p >> 16) & 0xFF;
            sg_col[lx] += (p >> 8) & 0xFF;
            sb_col[lx] += p & 0xFF;
        }
    }

    let last_row_off = (h - 1) * w;
    for ly in 0..h {
        let dst_start = (y0 + ly) * stride + x0;
        let dst_row = &mut fb[dst_start..dst_start + w];
        if tint_a == 0 {
            for lx in 0..w {
                let r = (sr_col[lx] * inv_k) >> 16;
                let g = (sg_col[lx] * inv_k) >> 16;
                let b = (sb_col[lx] * inv_k) >> 16;
                dst_row[lx] = 0xFF00_0000 | (r << 16) | (g << 8) | b;
            }
        } else {
            for lx in 0..w {
                let r = (sr_col[lx] * inv_k) >> 16;
                let g = (sg_col[lx] * inv_k) >> 16;
                let b = (sb_col[lx] * inv_k) >> 16;
                let blurred = 0xFF00_0000 | (r << 16) | (g << 8) | b;
                dst_row[lx] = blend_swar(blurred, src_rb, src_ag, inv_a);
            }
        }

        let leave_off = if ly >= rad { (ly - rad) * w } else { 0 };
        let enter_off = if ly + rad + 1 < h {
            (ly + rad + 1) * w
        } else {
            last_row_off
        };
        let leave_row = &tmp[leave_off..leave_off + w];
        let enter_row = &tmp[enter_off..enter_off + w];
        for lx in 0..w {
            let lp = leave_row[lx];
            let ep = enter_row[lx];
            sr_col[lx] = sr_col[lx] + ((ep >> 16) & 0xFF) - ((lp >> 16) & 0xFF);
            sg_col[lx] = sg_col[lx] + ((ep >> 8) & 0xFF) - ((lp >> 8) & 0xFF);
            sb_col[lx] = sb_col[lx] + (ep & 0xFF) - (lp & 0xFF);
        }
    }

    // 1px Aero specular glass border when border alpha > 0.
    if (border >> 24) != 0 {
        draw_bevel_rect(fb, stride, full, x0, y0, x1, y1, border, border, 1, true);
    }
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn draw_rounded_rect(
    fb: &mut [u32],
    stride: usize,
    full: RectI16,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    fill: u32,
    border: u32,
    radius: i32,
) {
    let rad = radius.clamp(0, (full.w.min(full.h) as i32) / 2);
    let fx0 = full.x as i32;
    let fy0 = full.y as i32;
    let fx1 = full.right();
    let fy1 = full.bottom();

    let fill_a = fill >> 24;
    let border_a = border >> 24;
    let fill_inv = 256 - fill_a;
    let fill_rb = (fill & 0x00FF_00FF) * fill_a;
    let fill_ag = ((fill >> 8) & 0x00FF_00FF) * fill_a;

    for y in y0..y1 {
        let py = y as i32;
        // Compute horizontal inset for rounded corners (fast integer circle approximation).
        let inset = if rad > 0 && py < fy0 + rad {
            let dy = (fy0 + rad) - py;
            rad - integer_sqrt((rad * rad - dy * dy).max(0))
        } else if rad > 0 && py >= fy1 - rad {
            let dy = py - (fy1 - rad - 1);
            rad - integer_sqrt((rad * rad - dy * dy).max(0))
        } else {
            0
        };
        let rx0 = ((fx0 + inset) as usize).max(x0);
        let rx1 = ((fx1 - inset) as usize).min(x1);
        if rx0 >= rx1 {
            continue;
        }
        let row_start = y * stride;
        if fill_a == 0xFF {
            fb[row_start + rx0..row_start + rx1].fill(fill);
        } else if fill_a > 0 {
            for px in &mut fb[row_start + rx0..row_start + rx1] {
                *px = blend_swar(*px, fill_rb, fill_ag, fill_inv);
            }
        }
        if border_a != 0 {
            if py == fy0 || py == fy1 - 1 {
                fb[row_start + rx0..row_start + rx1].fill(border);
            } else {
                if rx0 == (fx0 + inset) as usize {
                    fb[row_start + rx0] = border;
                }
                if rx1 == (fx1 - inset) as usize && rx1 > 0 {
                    fb[row_start + rx1 - 1] = border;
                }
            }
        }
    }
}

#[inline(always)]
fn integer_sqrt(n: i32) -> i32 {
    if n <= 0 {
        return 0;
    }
    let mut x = n;
    let mut y = (x + 1) / 2;
    while y < x {
        x = y;
        y = (x + n / x) / 2;
    }
    x
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn draw_line(
    fb: &mut [u32],
    stride: usize,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    cx0: usize,
    cy0: usize,
    cx1: usize,
    cy1: usize,
    color: u32,
) -> usize {
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    let mut written = 0usize;

    loop {
        if x0 >= cx0 as i32 && x0 < cx1 as i32 && y0 >= cy0 as i32 && y0 < cy1 as i32 {
            fb[(y0 as usize) * stride + (x0 as usize)] = color;
            written += 1;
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
    written
}

/// Draw a compact vector-styled desktop/taskbar icon (Start Orb, Computer, Folder, Recycle Bin, etc.).
#[allow(clippy::too_many_arguments)]
#[inline]
fn draw_icon_ref(
    fb: &mut [u32],
    stride: usize,
    full: RectI16,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    primary: u32,
    accent: u32,
    icon_id: u16,
) -> usize {
    let radius = if icon_id == 0 {
        // Windows 7 circular Start Orb.
        (full.w.min(full.h) as i32) / 2
    } else {
        4
    };
    draw_rounded_rect(fb, stride, full, x0, y0, x1, y1, primary, accent, radius);
    // Inner highlight badge.
    let inner = RectI16::new(
        full.x + (full.w / 4),
        full.y + (full.h / 4),
        (full.w / 2).max(2),
        (full.h / 2).max(2),
    );
    let clip = inner.intersect(RectI16::new(
        x0 as i16,
        y0 as i16,
        (x1 - x0) as i16,
        (y1 - y0) as i16,
    ));
    if !clip.is_empty() {
        draw_fill_rect(
            fb,
            stride,
            clip.x as usize,
            clip.y as usize,
            clip.right() as usize,
            clip.bottom() as usize,
            accent,
        );
    }
    (x1 - x0) * (y1 - y0)
}

// ============================================================================
// Compact Pre-Baked 5x7 ASCII Glyph Bitmap Table (665 bytes)
// ============================================================================

/// Pre-baked 5x7 monochrome glyph bitmaps for ASCII `0x20..=0x7E` (bit 4 = leftmost pixel).
const GLYPH_5X7: [[u8; 7]; 95] = [
    [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], // ' '
    [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04], // '!'
    [0x0A, 0x0A, 0x00, 0x00, 0x00, 0x00, 0x00], // '"'
    [0x0A, 0x1F, 0x0A, 0x0A, 0x1F, 0x0A, 0x00], // '#'
    [0x04, 0x0F, 0x14, 0x0E, 0x05, 0x1E, 0x04], // '$'
    [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03], // '%'
    [0x08, 0x14, 0x14, 0x08, 0x15, 0x12, 0x0D], // '&'
    [0x04, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00], // '\''
    [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02], // '('
    [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08], // ')'
    [0x00, 0x04, 0x15, 0x0E, 0x15, 0x04, 0x00], // '*'
    [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00], // '+'
    [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08], // ','
    [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00], // '-'
    [0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x06], // '.'
    [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10], // '/'
    [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E], // '0'
    [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E], // '1'
    [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F], // '2'
    [0x1F, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0E], // '3'
    [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02], // '4'
    [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E], // '5'
    [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E], // '6'
    [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08], // '7'
    [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E], // '8'
    [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C], // '9'
    [0x00, 0x06, 0x06, 0x00, 0x06, 0x06, 0x00], // ':'
    [0x00, 0x06, 0x06, 0x00, 0x06, 0x04, 0x08], // ';'
    [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02], // '<'
    [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00], // '='
    [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08], // '>'
    [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04], // '?'
    [0x0E, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0E], // '@'
    [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11], // 'A'
    [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E], // 'B'
    [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E], // 'C'
    [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C], // 'D'
    [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F], // 'E'
    [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10], // 'F'
    [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F], // 'G'
    [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11], // 'H'
    [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E], // 'I'
    [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0C], // 'J'
    [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11], // 'K'
    [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F], // 'L'
    [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11], // 'M'
    [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11], // 'N'
    [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E], // 'O'
    [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10], // 'P'
    [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D], // 'Q'
    [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11], // 'R'
    [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E], // 'S'
    [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04], // 'T'
    [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E], // 'U'
    [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04], // 'V'
    [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11], // 'W'
    [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11], // 'X'
    [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04], // 'Y'
    [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F], // 'Z'
    [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E], // '['
    [0x10, 0x08, 0x08, 0x04, 0x02, 0x02, 0x01], // '\\'
    [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E], // ']'
    [0x04, 0x0A, 0x11, 0x00, 0x00, 0x00, 0x00], // '^'
    [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F], // '_'
    [0x08, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00], // '`'
    [0x00, 0x00, 0x0E, 0x01, 0x0F, 0x11, 0x0F], // 'a'
    [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x1E], // 'b'
    [0x00, 0x00, 0x0E, 0x10, 0x10, 0x11, 0x0E], // 'c'
    [0x01, 0x01, 0x0F, 0x11, 0x11, 0x11, 0x0F], // 'd'
    [0x00, 0x00, 0x0E, 0x11, 0x1F, 0x10, 0x0E], // 'e'
    [0x06, 0x08, 0x1E, 0x08, 0x08, 0x08, 0x08], // 'f'
    [0x00, 0x0F, 0x11, 0x11, 0x0F, 0x01, 0x0E], // 'g'
    [0x10, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x11], // 'h'
    [0x04, 0x00, 0x0C, 0x04, 0x04, 0x04, 0x0E], // 'i'
    [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0C], // 'j'
    [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12], // 'k'
    [0x0C, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E], // 'l'
    [0x00, 0x00, 0x1A, 0x15, 0x15, 0x11, 0x11], // 'm'
    [0x00, 0x00, 0x1E, 0x11, 0x11, 0x11, 0x11], // 'n'
    [0x00, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E], // 'o'
    [0x00, 0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10], // 'p'
    [0x00, 0x0F, 0x11, 0x11, 0x0F, 0x01, 0x01], // 'q'
    [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10], // 'r'
    [0x00, 0x00, 0x0F, 0x10, 0x0E, 0x01, 0x1E], // 's'
    [0x08, 0x08, 0x1E, 0x08, 0x08, 0x09, 0x06], // 't'
    [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0D], // 'u'
    [0x00, 0x00, 0x11, 0x11, 0x11, 0x0A, 0x04], // 'v'
    [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0A], // 'w'
    [0x00, 0x00, 0x11, 0x0A, 0x04, 0x0A, 0x11], // 'x'
    [0x00, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C], // 'y'
    [0x00, 0x00, 0x1F, 0x02, 0x04, 0x08, 0x1F], // 'z'
    [0x02, 0x04, 0x04, 0x08, 0x04, 0x04, 0x02], // '{'
    [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04], // '|'
    [0x08, 0x04, 0x04, 0x02, 0x04, 0x04, 0x08], // '}'
    [0x00, 0x08, 0x15, 0x02, 0x00, 0x00, 0x00], // '~'
];

#[allow(clippy::too_many_arguments)]
#[inline]
fn draw_text_run(
    fb: &mut [u32],
    stride: usize,
    origin_x: i32,
    origin_y: i32,
    cx0: usize,
    cy0: usize,
    cx1: usize,
    cy1: usize,
    text: &str,
    color: u32,
    shadow: u32,
    scale: usize,
) -> usize {
    let adv = (6 * scale) as i32;
    let glyph_w = (5 * scale) as i32;
    let glyph_h = (7 * scale) as i32;
    let mut written = 0usize;

    if origin_y + glyph_h + 1 <= cy0 as i32 || origin_y >= cy1 as i32 {
        return 0;
    }

    let has_shadow = (shadow >> 24) != 0;
    for (ci, b) in text.bytes().enumerate() {
        let gx = origin_x + (ci as i32) * adv;
        if gx + glyph_w + 1 <= cx0 as i32 {
            continue;
        }
        if gx >= cx1 as i32 {
            break;
        }
        let gidx = if (0x20..=0x7E).contains(&b) {
            (b - 0x20) as usize
        } else {
            0
        };
        let rows = &GLYPH_5X7[gidx];

        for (ry, &bits) in rows.iter().enumerate() {
            if bits == 0 {
                continue;
            }
            for sy in 0..scale {
                let py = origin_y + (ry * scale + sy) as i32;
                let py_in = py >= cy0 as i32 && py < cy1 as i32;
                let sh_y = py + 1;
                let sh_in = has_shadow && sh_y >= cy0 as i32 && sh_y < cy1 as i32;
                if !py_in && !sh_in {
                    continue;
                }
                for rx in 0..5usize {
                    if (bits & (1 << (4 - rx))) == 0 {
                        continue;
                    }
                    for sx in 0..scale {
                        let px = gx + (rx * scale + sx) as i32;
                        if sh_in && px + 1 >= cx0 as i32 && px + 1 < cx1 as i32 {
                            fb[(sh_y as usize) * stride + (px + 1) as usize] = shadow;
                            written += 1;
                        }
                        if py_in && px >= cx0 as i32 && px < cx1 as i32 {
                            fb[(py as usize) * stride + px as usize] = color;
                            written += 1;
                        }
                    }
                }
            }
        }
    }
    written
}

// ============================================================================
// Dual Replay: Zero-PNG Semantic HTML Output (`replay_to_html`)
// ============================================================================

fn fmt_css_rgba(color: u32) -> String {
    let a = (color >> 24) & 0xFF;
    let r = (color >> 16) & 0xFF;
    let g = (color >> 8) & 0xFF;
    let b = color & 0xFF;
    if a == 0xFF {
        format!("#{:02X}{:02X}{:02X}", r, g, b)
    } else {
        let pct = (a * 1000) / 255;
        format!("rgba({},{},{},{}.{:03})", r, g, b, pct / 1000, pct % 1000)
    }
}

fn escape_html(out: &mut String, s: &str) {
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
}

/// Replay a `VDSD` snapshot into zero-PNG semantic HTML with `data-hwnd` bindings.
pub fn replay_to_html(snapshot: &DrawSnapshot) -> String {
    let mut html = String::with_capacity(snapshot.ops.len() * 96 + 512);
    let _ = write!(
        html,
        "<div class=\"vdsd-desktop\" data-edition=\"{:?}\" data-frame=\"{}\" style=\"position:relative;width:{}px;height:{}px;overflow:hidden;font-family:Segoe UI,sans-serif;\">\n",
        snapshot.edition, snapshot.frame_gen, snapshot.width, snapshot.height
    );

    // Emit semantic handle metadata nodes for instant DOM/accessibility binding.
    for h in &snapshot.handles {
        let _ = write!(
            html,
            "  <div class=\"vdsd-handle\" data-hwnd=\"0x{:08X}\" data-parent=\"0x{:08X}\" data-hdc=\"0x{:08X}\" data-z=\"{}\" data-flags=\"0x{:04X}\" data-class=\"",
            h.hwnd, h.parent_hwnd, h.hdc, h.z_order, h.flags
        );
        escape_html(&mut html, snapshot.strings.get(h.class_idx));
        html.push_str("\" data-title=\"");
        escape_html(&mut html, snapshot.strings.get(h.title_idx));
        let _ = writeln!(
            html,
            "\" style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;pointer-events:auto;\"></div>",
            h.bounds.x, h.bounds.y, h.bounds.w, h.bounds.h
        );
    }

    for op in &snapshot.ops {
        match op.kind {
            DrawOpKind::FillRect => {
                let _ = writeln!(
                    html,
                    "  <div data-hwnd=\"0x{:08X}\" style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:{};\"></div>",
                    op.hwnd, op.rect.x, op.rect.y, op.rect.w, op.rect.h, fmt_css_rgba(op.color0)
                );
            }
            DrawOpKind::VGradRect => {
                let _ = writeln!(
                    html,
                    "  <div data-hwnd=\"0x{:08X}\" style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:linear-gradient(180deg,{},{});\"></div>",
                    op.hwnd,
                    op.rect.x,
                    op.rect.y,
                    op.rect.w,
                    op.rect.h,
                    fmt_css_rgba(op.color0),
                    fmt_css_rgba(op.color1)
                );
            }
            DrawOpKind::HGradRect => {
                let _ = writeln!(
                    html,
                    "  <div data-hwnd=\"0x{:08X}\" style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:linear-gradient(90deg,{},{});\"></div>",
                    op.hwnd,
                    op.rect.x,
                    op.rect.y,
                    op.rect.w,
                    op.rect.h,
                    fmt_css_rgba(op.color0),
                    fmt_css_rgba(op.color1)
                );
            }
            DrawOpKind::BevelRect => {
                let _ = writeln!(
                    html,
                    "  <div data-hwnd=\"0x{:08X}\" style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;box-sizing:border-box;border:{}px solid {};border-right-color:{};border-bottom-color:{};\"></div>",
                    op.hwnd,
                    op.rect.x,
                    op.rect.y,
                    op.rect.w,
                    op.rect.h,
                    op.param0.max(1),
                    fmt_css_rgba(op.color0),
                    fmt_css_rgba(op.color1),
                    fmt_css_rgba(op.color1)
                );
            }
            DrawOpKind::GlassBlurRect => {
                let _ = writeln!(
                    html,
                    "  <div data-hwnd=\"0x{:08X}\" data-glass=\"1\" style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:{};border:1px solid {};backdrop-filter:blur({}px);\"></div>",
                    op.hwnd,
                    op.rect.x,
                    op.rect.y,
                    op.rect.w,
                    op.rect.h,
                    fmt_css_rgba(op.color0),
                    fmt_css_rgba(op.color1),
                    op.param0
                );
            }
            DrawOpKind::TextRun => {
                let size_px = snapshot
                    .fonts
                    .get(op.param1)
                    .map(|f| f.size_px)
                    .unwrap_or(12);
                let _ = write!(
                    html,
                    "  <span data-hwnd=\"0x{:08X}\" style=\"position:absolute;left:{}px;top:{}px;color:{};font-size:{}px;white-space:pre;\">",
                    op.hwnd,
                    op.rect.x,
                    op.rect.y,
                    fmt_css_rgba(op.color0),
                    size_px
                );
                escape_html(&mut html, snapshot.strings.get(op.param0));
                html.push_str("</span>\n");
            }
            DrawOpKind::IconRef => {
                let _ = writeln!(
                    html,
                    "  <div data-hwnd=\"0x{:08X}\" data-icon=\"{}\" style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:{};border:2px solid {};border-radius:{}px;\"></div>",
                    op.hwnd,
                    op.param0,
                    op.rect.x,
                    op.rect.y,
                    op.rect.w,
                    op.rect.h,
                    fmt_css_rgba(op.color0),
                    fmt_css_rgba(op.color1),
                    if op.param0 == 0 { op.rect.w / 2 } else { 4 }
                );
            }
            DrawOpKind::RoundedRect => {
                let _ = writeln!(
                    html,
                    "  <div data-hwnd=\"0x{:08X}\" style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:{};border:1px solid {};border-radius:{}px;\"></div>",
                    op.hwnd,
                    op.rect.x,
                    op.rect.y,
                    op.rect.w,
                    op.rect.h,
                    fmt_css_rgba(op.color0),
                    fmt_css_rgba(op.color1),
                    op.param0
                );
            }
            DrawOpKind::Line => {
                let b = op.bounds();
                let _ = writeln!(
                    html,
                    "  <div data-hwnd=\"0x{:08X}\" style=\"position:absolute;left:{}px;top:{}px;width:{}px;height:{}px;background:{};\"></div>",
                    op.hwnd, b.x, b.y, b.w, b.h, fmt_css_rgba(op.color0)
                );
            }
            DrawOpKind::ClipPush | DrawOpKind::ClipPop => {}
        }
    }

    html.push_str("</div>\n");
    html
}

// ============================================================================
// Realistic 1024x768 Windows 7 Aero Desktop Snapshot Builder
// ============================================================================

/// Build a realistic 1024x768 Windows 7 Aero desktop snapshot containing:
/// - Multi-band Aero wallpaper gradient
/// - 5 desktop icons + labels
/// - Aero Glass Explorer window (glass frame, caption buttons, toolbar, opaque client area)
/// - Aero Glass Notepad window (active, glass frame, menu bar, opaque editor area, text lines)
/// - 40px Aero Glass taskbar, Start Orb, pinned/running buttons, and tray clock
/// - 12 live OS/window handles with z-order and parent/child relationships
pub fn build_win7_desktop_snapshot(frame_gen: u32, clock_text: &str) -> DrawSnapshot {
    let mut snap = DrawSnapshot::new(
        SnapshotEdition::Win7,
        1024,
        768,
        1_734_122_000_000 + frame_gen as u64 * 1000,
        frame_gen,
    );

    let f_segoe = snap.strings.intern("Segoe UI");
    let f_consolas = snap.strings.intern("Consolas");
    let font_ui = snap.fonts.intern(FontEntry {
        family_idx: f_segoe,
        size_px: 12,
        weight: 4,
        flags: FONT_FLAG_CRISP,
    });
    let font_title = snap.fonts.intern(FontEntry {
        family_idx: f_segoe,
        size_px: 13,
        weight: 6,
        flags: FONT_FLAG_BOLD | FONT_FLAG_CRISP,
    });
    let font_mono = snap.fonts.intern(FontEntry {
        family_idx: f_consolas,
        size_px: 12,
        weight: 4,
        flags: FONT_FLAG_CRISP,
    });

    // Intern window class names and titles.
    let c_progman = snap.strings.intern("Progman");
    let c_listview = snap.strings.intern("SysListView32");
    let c_taskbar = snap.strings.intern("Shell_TrayWnd");
    let c_start = snap.strings.intern("Button");
    let c_tray = snap.strings.intern("TrayNotifyWnd");
    let c_clock = snap.strings.intern("TrayClockWClass");
    let c_explorer = snap.strings.intern("CabinetWClass");
    let c_directui = snap.strings.intern("DirectUIHWND");
    let c_toolbar = snap.strings.intern("ToolbarWindow32");
    let c_notepad = snap.strings.intern("Notepad");
    let c_edit = snap.strings.intern("Edit");
    let c_menu = snap.strings.intern("#32768");

    let t_desktop = snap.strings.intern("Program Manager");
    let t_folderview = snap.strings.intern("FolderView");
    let t_taskbar = snap.strings.intern("Taskbar");
    let t_start = snap.strings.intern("Start");
    let t_tray = snap.strings.intern("Notification Area");
    let t_clock = snap.strings.intern(clock_text);
    let t_explorer = snap.strings.intern("Libraries - Windows Explorer");
    let t_explorer_view = snap.strings.intern("Items View");
    let t_explorer_tb = snap.strings.intern("Command Module");
    let t_notepad = snap.strings.intern("notes.txt - Notepad");
    let t_notepad_edit = snap.strings.intern("Editor");
    let t_notepad_menu = snap.strings.intern("File  Edit  Format  View  Help");

    // Handle IDs.
    const HWND_DESKTOP: u32 = 0x0001_0001;
    const HWND_LISTVIEW: u32 = 0x0001_0002;
    const HWND_TASKBAR: u32 = 0x0001_0003;
    const HWND_START: u32 = 0x0001_0004;
    const HWND_TRAY: u32 = 0x0001_0005;
    const HWND_CLOCK: u32 = 0x0001_0006;
    const HWND_EXPLORER: u32 = 0x0001_0010;
    const HWND_EXPLORER_CLIENT: u32 = 0x0001_0011;
    const HWND_EXPLORER_TB: u32 = 0x0001_0012;
    const HWND_NOTEPAD: u32 = 0x0001_0020;
    const HWND_NOTEPAD_EDIT: u32 = 0x0001_0021;
    const HWND_NOTEPAD_MENU: u32 = 0x0001_0022;

    // 12 live handles.
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_DESKTOP,
        parent_hwnd: 0,
        hdc: 0x0100_0001,
        hmenu: 0,
        pid: 1024,
        tid: 1028,
        z_order: 0,
        bounds: RectI16::new(0, 0, 1024, 768),
        client_rect: RectI16::new(0, 0, 1024, 728),
        flags: HANDLE_FLAG_VISIBLE | HANDLE_FLAG_OPAQUE | HANDLE_FLAG_ENABLED,
        class_idx: c_progman,
        title_idx: t_desktop,
        child_controls: vec![HWND_LISTVIEW],
    });
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_LISTVIEW,
        parent_hwnd: HWND_DESKTOP,
        hdc: 0x0100_0002,
        hmenu: 0,
        pid: 1024,
        tid: 1028,
        z_order: 1,
        bounds: RectI16::new(0, 0, 1024, 728),
        client_rect: RectI16::new(0, 0, 1024, 728),
        flags: HANDLE_FLAG_VISIBLE | HANDLE_FLAG_ENABLED,
        class_idx: c_listview,
        title_idx: t_folderview,
        child_controls: Vec::new(),
    });
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_EXPLORER,
        parent_hwnd: HWND_DESKTOP,
        hdc: 0x0100_0010,
        hmenu: 0x0200_0010,
        pid: 1024,
        tid: 1104,
        z_order: 10,
        bounds: RectI16::new(110, 64, 620, 440),
        client_rect: RectI16::new(118, 96, 604, 400),
        flags: HANDLE_FLAG_VISIBLE | HANDLE_FLAG_GLASS | HANDLE_FLAG_OPAQUE | HANDLE_FLAG_ENABLED,
        class_idx: c_explorer,
        title_idx: t_explorer,
        child_controls: vec![HWND_EXPLORER_TB, HWND_EXPLORER_CLIENT],
    });
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_EXPLORER_TB,
        parent_hwnd: HWND_EXPLORER,
        hdc: 0x0100_0012,
        hmenu: 0,
        pid: 1024,
        tid: 1104,
        z_order: 11,
        bounds: RectI16::new(118, 96, 604, 32),
        client_rect: RectI16::new(118, 96, 604, 32),
        flags: HANDLE_FLAG_VISIBLE | HANDLE_FLAG_OPAQUE | HANDLE_FLAG_ENABLED,
        class_idx: c_toolbar,
        title_idx: t_explorer_tb,
        child_controls: Vec::new(),
    });
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_EXPLORER_CLIENT,
        parent_hwnd: HWND_EXPLORER,
        hdc: 0x0100_0011,
        hmenu: 0,
        pid: 1024,
        tid: 1104,
        z_order: 12,
        bounds: RectI16::new(118, 128, 604, 368),
        client_rect: RectI16::new(118, 128, 604, 368),
        flags: HANDLE_FLAG_VISIBLE | HANDLE_FLAG_OPAQUE | HANDLE_FLAG_ENABLED,
        class_idx: c_directui,
        title_idx: t_explorer_view,
        child_controls: Vec::new(),
    });
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_NOTEPAD,
        parent_hwnd: HWND_DESKTOP,
        hdc: 0x0100_0020,
        hmenu: 0x0200_0020,
        pid: 2412,
        tid: 2416,
        z_order: 20,
        bounds: RectI16::new(470, 140, 480, 380),
        client_rect: RectI16::new(478, 172, 464, 340),
        flags: HANDLE_FLAG_VISIBLE
            | HANDLE_FLAG_ACTIVE
            | HANDLE_FLAG_GLASS
            | HANDLE_FLAG_OPAQUE
            | HANDLE_FLAG_ENABLED,
        class_idx: c_notepad,
        title_idx: t_notepad,
        child_controls: vec![HWND_NOTEPAD_MENU, HWND_NOTEPAD_EDIT],
    });
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_NOTEPAD_MENU,
        parent_hwnd: HWND_NOTEPAD,
        hdc: 0x0100_0022,
        hmenu: 0x0200_0020,
        pid: 2412,
        tid: 2416,
        z_order: 21,
        bounds: RectI16::new(478, 172, 464, 22),
        client_rect: RectI16::new(478, 172, 464, 22),
        flags: HANDLE_FLAG_VISIBLE | HANDLE_FLAG_OPAQUE | HANDLE_FLAG_ENABLED,
        class_idx: c_menu,
        title_idx: t_notepad_menu,
        child_controls: Vec::new(),
    });
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_NOTEPAD_EDIT,
        parent_hwnd: HWND_NOTEPAD,
        hdc: 0x0100_0021,
        hmenu: 0,
        pid: 2412,
        tid: 2416,
        z_order: 22,
        bounds: RectI16::new(478, 194, 464, 318),
        client_rect: RectI16::new(478, 194, 464, 318),
        flags: HANDLE_FLAG_VISIBLE | HANDLE_FLAG_OPAQUE | HANDLE_FLAG_ENABLED,
        class_idx: c_edit,
        title_idx: t_notepad_edit,
        child_controls: Vec::new(),
    });
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_TASKBAR,
        parent_hwnd: HWND_DESKTOP,
        hdc: 0x0100_0003,
        hmenu: 0,
        pid: 1024,
        tid: 1032,
        z_order: 100,
        bounds: RectI16::new(0, 728, 1024, 40),
        client_rect: RectI16::new(0, 728, 1024, 40),
        flags: HANDLE_FLAG_VISIBLE | HANDLE_FLAG_GLASS | HANDLE_FLAG_TOPMOST | HANDLE_FLAG_ENABLED,
        class_idx: c_taskbar,
        title_idx: t_taskbar,
        child_controls: vec![HWND_START, HWND_TRAY],
    });
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_START,
        parent_hwnd: HWND_TASKBAR,
        hdc: 0x0100_0004,
        hmenu: 0,
        pid: 1024,
        tid: 1032,
        z_order: 101,
        bounds: RectI16::new(6, 730, 36, 36),
        client_rect: RectI16::new(6, 730, 36, 36),
        flags: HANDLE_FLAG_VISIBLE | HANDLE_FLAG_TOPMOST | HANDLE_FLAG_ENABLED,
        class_idx: c_start,
        title_idx: t_start,
        child_controls: Vec::new(),
    });
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_TRAY,
        parent_hwnd: HWND_TASKBAR,
        hdc: 0x0100_0005,
        hmenu: 0,
        pid: 1024,
        tid: 1032,
        z_order: 101,
        bounds: RectI16::new(900, 730, 120, 36),
        client_rect: RectI16::new(900, 730, 120, 36),
        flags: HANDLE_FLAG_VISIBLE | HANDLE_FLAG_TOPMOST | HANDLE_FLAG_ENABLED,
        class_idx: c_tray,
        title_idx: t_tray,
        child_controls: vec![HWND_CLOCK],
    });
    snap.handles.push(SnapshotHandleEntry {
        hwnd: HWND_CLOCK,
        parent_hwnd: HWND_TRAY,
        hdc: 0x0100_0006,
        hmenu: 0,
        pid: 1024,
        tid: 1032,
        z_order: 102,
        bounds: RectI16::new(948, 734, 68, 28),
        client_rect: RectI16::new(948, 734, 68, 28),
        flags: HANDLE_FLAG_VISIBLE | HANDLE_FLAG_TOPMOST | HANDLE_FLAG_ENABLED,
        class_idx: c_clock,
        title_idx: t_clock,
        child_controls: Vec::new(),
    });

    // 1. Windows 7 Aero wallpaper gradient.
    snap.ops.push(PackedDrawOp::vgrad_rect(
        HWND_DESKTOP,
        RectI16::new(0, 0, 1024, 480),
        rgb(15, 76, 148),
        rgb(48, 152, 224),
    ));
    snap.ops.push(PackedDrawOp::vgrad_rect(
        HWND_DESKTOP,
        RectI16::new(0, 480, 1024, 288),
        rgb(48, 152, 224),
        rgb(18, 92, 168),
    ));

    // 2. Five desktop icons + labels along the left column.
    let icons = [
        ("Computer", 1u16, rgb(52, 138, 212), rgb(210, 236, 255)),
        ("Recycle Bin", 2, rgb(120, 178, 216), rgb(230, 245, 255)),
        ("Network", 3, rgb(42, 156, 172), rgb(196, 242, 248)),
        ("Control Panel", 4, rgb(64, 120, 198), rgb(235, 212, 128)),
        ("Documents", 5, rgb(228, 184, 64), rgb(252, 232, 146)),
    ];
    for (i, &(label, id, primary, accent)) in icons.iter().enumerate() {
        let y = 20 + (i as i16) * 86;
        let lbl_idx = snap.strings.intern(label);
        snap.ops.push(PackedDrawOp::icon_ref(
            HWND_LISTVIEW,
            RectI16::new(24, y, 36, 36),
            primary,
            accent,
            id,
            lbl_idx,
        ));
        snap.ops.push(PackedDrawOp::text_run(
            HWND_LISTVIEW,
            RectI16::new(14, y + 42, 82, 14),
            rgb(255, 255, 255),
            rgba(0, 0, 0, 0xC0),
            lbl_idx,
            font_ui,
        ));
    }

    // 3. Aero Glass Explorer window (z=10).
    snap.ops.push(PackedDrawOp::glass_blur_rect(
        HWND_EXPLORER,
        RectI16::new(110, 64, 620, 440),
        rgba(176, 212, 244, 0x78),
        rgba(255, 255, 255, 0xB8),
        4,
    ));
    snap.ops.push(PackedDrawOp::text_run(
        HWND_EXPLORER,
        RectI16::new(124, 74, 300, 16),
        rgb(16, 24, 36),
        rgba(255, 255, 255, 0xA0),
        t_explorer,
        font_title,
    ));
    // Caption buttons (Min, Max, Close).
    snap.ops.push(PackedDrawOp::rounded_rect(
        HWND_EXPLORER,
        RectI16::new(642, 68, 24, 18),
        rgba(220, 235, 250, 0xA0),
        rgba(80, 110, 140, 0xC0),
        2,
    ));
    snap.ops.push(PackedDrawOp::rounded_rect(
        HWND_EXPLORER,
        RectI16::new(668, 68, 24, 18),
        rgba(220, 235, 250, 0xA0),
        rgba(80, 110, 140, 0xC0),
        2,
    ));
    snap.ops.push(PackedDrawOp::rounded_rect(
        HWND_EXPLORER,
        RectI16::new(694, 68, 28, 18),
        rgb(199, 80, 80),
        rgb(142, 46, 46),
        2,
    ));
    // Explorer toolbar + opaque client area (enables occlusion culling on covered tiles!).
    snap.ops.push(PackedDrawOp::vgrad_rect(
        HWND_EXPLORER_TB,
        RectI16::new(118, 96, 604, 32),
        rgb(245, 249, 254),
        rgb(224, 234, 246),
    ));
    let s_tb = snap.strings.intern("Organize   Include in library   Share with   New folder");
    snap.ops.push(PackedDrawOp::text_run(
        HWND_EXPLORER_TB,
        RectI16::new(128, 106, 500, 14),
        rgb(30, 57, 91),
        0,
        s_tb,
        font_ui,
    ));
    snap.ops.push(PackedDrawOp::fill_rect(
        HWND_EXPLORER_CLIENT,
        RectI16::new(118, 128, 604, 368),
        rgb(255, 255, 255),
    ));
    // Navigation pane + separator line.
    snap.ops.push(PackedDrawOp::fill_rect(
        HWND_EXPLORER_CLIENT,
        RectI16::new(118, 128, 148, 368),
        rgb(244, 247, 252),
    ));
    snap.ops.push(PackedDrawOp::line(
        HWND_EXPLORER_CLIENT,
        266,
        128,
        266,
        495,
        rgb(214, 224, 236),
        1,
    ));
    let nav_items = ["Favorites", "Desktop", "Downloads", "Libraries", "Documents", "Computer"];
    for (i, item) in nav_items.iter().enumerate() {
        let idx = snap.strings.intern(item);
        snap.ops.push(PackedDrawOp::text_run(
            HWND_EXPLORER_CLIENT,
            RectI16::new(132, 144 + (i as i16) * 24, 124, 14),
            rgb(32, 48, 72),
            0,
            idx,
            font_ui,
        ));
    }
    let files = [
        "Documents          File folder",
        "Music              File folder",
        "Pictures           File folder",
        "Videos             File folder",
        "vibeos-build.log   Text Document",
    ];
    for (i, row) in files.iter().enumerate() {
        let idx = snap.strings.intern(row);
        snap.ops.push(PackedDrawOp::text_run(
            HWND_EXPLORER_CLIENT,
            RectI16::new(284, 146 + (i as i16) * 26, 400, 14),
            rgb(24, 24, 24),
            0,
            idx,
            font_ui,
        ));
    }

    // 4. Aero Glass Notepad window (z=20, active foreground).
    snap.ops.push(PackedDrawOp::glass_blur_rect(
        HWND_NOTEPAD,
        RectI16::new(470, 140, 480, 380),
        rgba(148, 200, 248, 0x84),
        rgba(255, 255, 255, 0xCC),
        4,
    ));
    snap.ops.push(PackedDrawOp::text_run(
        HWND_NOTEPAD,
        RectI16::new(484, 150, 260, 16),
        rgb(12, 20, 32),
        rgba(255, 255, 255, 0xB0),
        t_notepad,
        font_title,
    ));
    snap.ops.push(PackedDrawOp::rounded_rect(
        HWND_NOTEPAD,
        RectI16::new(914, 144, 28, 18),
        rgb(214, 72, 72),
        rgb(142, 40, 40),
        2,
    ));
    // Menu bar + opaque white editor surface.
    snap.ops.push(PackedDrawOp::fill_rect(
        HWND_NOTEPAD_MENU,
        RectI16::new(478, 172, 464, 22),
        rgb(242, 245, 250),
    ));
    snap.ops.push(PackedDrawOp::text_run(
        HWND_NOTEPAD_MENU,
        RectI16::new(486, 179, 320, 12),
        rgb(20, 20, 20),
        0,
        t_notepad_menu,
        font_ui,
    ));
    snap.ops.push(PackedDrawOp::fill_rect(
        HWND_NOTEPAD_EDIT,
        RectI16::new(478, 194, 464, 318),
        rgb(255, 255, 255),
    ));
    snap.ops.push(PackedDrawOp::bevel_rect(
        HWND_NOTEPAD_EDIT,
        RectI16::new(478, 194, 464, 318),
        rgb(232, 236, 242),
        rgb(180, 190, 204),
        1,
        false,
    ));
    let lines = [
        "VDSD Binary Draw-Call & Handle Snapshot Engine",
        "Resolution: 1024x768 @ 64x64 tiled replay",
        "Occlusion culling skips hidden wallpaper tiles.",
        "Dirty-tile hash cache skips unchanged tiles.",
    ];
    for (i, line) in lines.iter().enumerate() {
        let idx = snap.strings.intern(line);
        snap.ops.push(PackedDrawOp::text_run(
            HWND_NOTEPAD_EDIT,
            RectI16::new(488, 206 + (i as i16) * 20, 440, 14),
            rgb(20, 20, 20),
            0,
            idx,
            font_mono,
        ));
    }

    // 5. 40px Aero Glass Taskbar + Start Orb + Task Buttons + Tray Clock.
    snap.ops.push(PackedDrawOp::glass_blur_rect(
        HWND_TASKBAR,
        RectI16::new(0, 728, 1024, 40),
        rgba(20, 44, 72, 0xA8),
        rgba(180, 220, 255, 0x90),
        4,
    ));
    snap.ops.push(PackedDrawOp::icon_ref(
        HWND_START,
        RectI16::new(6, 730, 36, 36),
        rgb(24, 134, 212),
        rgb(122, 216, 255),
        0,
        NO_STRING_IDX,
    ));
    // Taskbar window buttons.
    snap.ops.push(PackedDrawOp::rounded_rect(
        HWND_TASKBAR,
        RectI16::new(56, 732, 136, 32),
        rgba(255, 255, 255, 0x38),
        rgba(220, 240, 255, 0x80),
        3,
    ));
    let s_btn_exp = snap.strings.intern("Explorer");
    snap.ops.push(PackedDrawOp::text_run(
        HWND_TASKBAR,
        RectI16::new(68, 744, 110, 12),
        rgb(255, 255, 255),
        rgba(0, 0, 0, 0x90),
        s_btn_exp,
        font_ui,
    ));
    snap.ops.push(PackedDrawOp::rounded_rect(
        HWND_TASKBAR,
        RectI16::new(200, 732, 136, 32),
        rgba(255, 255, 255, 0x60),
        rgba(255, 255, 255, 0xB8),
        3,
    ));
    let s_btn_np = snap.strings.intern("notes.txt");
    snap.ops.push(PackedDrawOp::text_run(
        HWND_TASKBAR,
        RectI16::new(212, 744, 110, 12),
        rgb(255, 255, 255),
        rgba(0, 0, 0, 0x90),
        s_btn_np,
        font_ui,
    ));
    // Tray separator + clock.
    snap.ops.push(PackedDrawOp::line(
        HWND_TRAY,
        936,
        734,
        936,
        762,
        rgba(255, 255, 255, 0x55),
        1,
    ));
    snap.ops.push(PackedDrawOp::text_run(
        HWND_CLOCK,
        RectI16::new(952, 744, 64, 12),
        rgb(255, 255, 255),
        rgba(0, 0, 0, 0x90),
        t_clock,
        font_ui,
    ));

    snap
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::println;
    use std::time::Instant;

    #[test]
    fn test_vdsd_encode_decode_roundtrip_and_integrity() {
        let snap = build_win7_desktop_snapshot(1, "12:34 PM");
        let wire = encode_vdsd(&snap);
        assert_eq!(&wire[0..4], &VDSD_MAGIC);
        assert!(
            wire.len() < 4096,
            "expected compact VDSD wire size < 4 KB, got {} bytes",
            wire.len()
        );

        let decoded = decode_vdsd(&wire).expect("decode_vdsd should succeed");
        assert_eq!(decoded, snap);

        // Tamper a single payload byte and verify checksum catches it.
        let mut corrupted = wire.clone();
        corrupted[24] ^= 0x55;
        assert!(decode_vdsd(&corrupted).is_err());

        // Bad magic rejection.
        let mut bad_magic = wire.clone();
        bad_magic[0] = b'X';
        assert!(decode_vdsd(&bad_magic).is_err());
    }

    #[test]
    fn test_occlusion_culling_and_dirty_tile_exact_equivalence() {
        let snap1 = build_win7_desktop_snapshot(1, "12:34 PM");
        let snap2 = build_win7_desktop_snapshot(2, "12:35 PM");

        let mut replayer = TileBinnedReplayer::new(1024, 768);
        let mut fb_inc = vec![0u32; 1024 * 768];
        let stats1 = replayer
            .replay_rgba32(&snap1, &mut fb_inc)
            .expect("cold replay failed");
        assert_eq!(stats1.dirty_tiles, 192);
        assert_eq!(stats1.skipped_clean_tiles, 0);
        assert!(
            stats1.ops_occluded_tiles > 40,
            "expected opaque Explorer+Notepad to occlude > 40 wallpaper tile ops, got {}",
            stats1.ops_occluded_tiles
        );

        // Incremental replay with only the tray clock changed.
        let stats2 = replayer
            .replay_rgba32(&snap2, &mut fb_inc)
            .expect("incremental replay failed");
        assert!(
            stats2.dirty_tiles <= 2,
            "expected <= 2 dirty tiles for clock tick, got {}",
            stats2.dirty_tiles
        );
        assert!(stats2.skipped_clean_tiles >= 190);

        // Compare incremental framebuffer pixel-for-pixel against a fresh cold replay of snap2.
        let mut fresh = TileBinnedReplayer::new(1024, 768);
        let mut fb_cold = vec![0u32; 1024 * 768];
        fresh
            .replay_rgba32(&snap2, &mut fb_cold)
            .expect("fresh cold replay failed");
        assert_eq!(
            fb_inc, fb_cold,
            "incremental dirty-tile replay must match cold replay pixel-for-pixel"
        );
    }

    #[test]
    fn test_delta_snapshot_diff_patch_and_compact_wire_size() {
        let snap1 = build_win7_desktop_snapshot(10, "09:41 AM");
        let mut snap2 = snap1.clone();
        snap2.frame_gen = 11;
        snap2.timestamp_ms += 1000;
        let new_clock = snap2.strings.intern("09:42 AM");
        // Update clock handle title + clock TextRun op.
        if let Some(h) = snap2.handles.iter_mut().find(|h| h.hwnd == 0x0001_0006) {
            h.title_idx = new_clock;
        }
        if let Some(op) = snap2.ops.last_mut() {
            op.param0 = new_clock;
        }

        let delta = diff_snapshots(&snap1, &snap2);
        let wire = encode_vdsd_delta(&delta);
        assert!(
            wire.len() < 1024,
            "expected delta snapshot < 1 KB, got {} bytes",
            wire.len()
        );

        let decoded_delta = decode_vdsd_delta(&wire).expect("decode_vdsd_delta failed");
        let patched = apply_delta(&snap1, &decoded_delta).expect("apply_delta failed");
        assert_eq!(patched, snap2);
    }

    #[test]
    fn test_instant_resume_hydrator_and_hit_testing() {
        let snap = build_win7_desktop_snapshot(7, "04:20 PM");
        let wire = encode_vdsd(&snap);

        let table = hydrate_resume_handles(&snap);
        let table_fast =
            hydrate_resume_handles_from_bytes(&wire).expect("fast byte hydrator failed");
        assert_eq!(table, table_fast);

        assert_eq!(table.active_hwnd, 0x0001_0020);
        assert_eq!(table.windows.len(), 12);
        assert_eq!(table.get(0x0001_0020).unwrap().title, "notes.txt - Notepad");
        assert_eq!(
            table.get(0x0001_0010).unwrap().title,
            "Libraries - Windows Explorer"
        );

        // Hit-test Notepad editor client area (front window).
        assert_eq!(table.hit_test(600, 300), 0x0001_0021);
        // Hit-test Explorer client area outside Notepad overlap.
        assert_eq!(table.hit_test(200, 250), 0x0001_0011);
        // Hit-test Start Orb on topmost taskbar.
        assert_eq!(table.hit_test(20, 748), 0x0001_0004);
        // Hit-test Tray Clock.
        assert_eq!(table.hit_test(970, 748), 0x0001_0006);
        // Hit-test bare desktop area.
        assert_eq!(table.hit_test(980, 50), 0x0001_0002);
    }

    #[test]
    fn test_replay_to_html_semantic_and_zero_png() {
        let snap = build_win7_desktop_snapshot(3, "11:11 AM");
        let html = replay_to_html(&snap);
        assert!(html.contains("data-hwnd=\"0x00010020\""));
        assert!(html.contains("data-glass=\"1\""));
        assert!(html.contains("backdrop-filter:blur(4px)"));
        assert!(html.contains("notes.txt - Notepad"));
        assert!(!html.contains("data:image/png"));
    }

    #[test]
    fn bench_win7_1024x768_sub_ms_replay() {
        let snap1 = build_win7_desktop_snapshot(1, "12:34 PM");
        let mut snap2 = snap1.clone();
        snap2.frame_gen = 2;
        snap2.timestamp_ms += 1000;
        let new_clock = snap2.strings.intern("12:35 PM");
        if let Some(h) = snap2.handles.iter_mut().find(|h| h.hwnd == 0x0001_0006) {
            h.title_idx = new_clock;
        }
        if let Some(op) = snap2.ops.last_mut() {
            op.param0 = new_clock;
        }

        let wire = encode_vdsd(&snap1);
        let delta_wire = encode_vdsd_delta(&diff_snapshots(&snap1, &snap2));

        // Warmup.
        let mut replayer = TileBinnedReplayer::new(1024, 768);
        let mut fb = vec![0u32; 1024 * 768];
        let _ = replayer.replay_rgba32(&snap1, &mut fb).unwrap();

        // Measure decode_vdsd.
        let decode_iters = 500u32;
        let t0 = Instant::now();
        for _ in 0..decode_iters {
            let d = decode_vdsd(&wire).unwrap();
            core::hint::black_box(d);
        }
        let decode_us = t0.elapsed().as_secs_f64() * 1_000_000.0 / decode_iters as f64;

        // Measure hydrate_resume_handles.
        let hydrate_iters = 500u32;
        let t0 = Instant::now();
        for _ in 0..hydrate_iters {
            let h = hydrate_resume_handles(&snap1);
            core::hint::black_box(h);
        }
        let hydrate_us = t0.elapsed().as_secs_f64() * 1_000_000.0 / hydrate_iters as f64;

        // Measure cold 1024x768 replay_rgba32.
        let cold_iters = 50u32;
        let mut last_cold_stats = ReplayStats::default();
        let t0 = Instant::now();
        for _ in 0..cold_iters {
            replayer.invalidate_all();
            last_cold_stats = replayer.replay_rgba32(&snap1, &mut fb).unwrap();
            core::hint::black_box(fb[0]);
        }
        let cold_us = t0.elapsed().as_secs_f64() * 1_000_000.0 / cold_iters as f64;

        // Measure incremental dirty-tile 1024x768 replay_rgba32 (alternating snap1/snap2 clock).
        let inc_iters = 200u32;
        let mut last_inc_stats = ReplayStats::default();
        let t0 = Instant::now();
        for i in 0..inc_iters {
            let s = if (i & 1) == 0 { &snap2 } else { &snap1 };
            last_inc_stats = replayer.replay_rgba32(s, &mut fb).unwrap();
            core::hint::black_box(fb[748 * 1024 + 960]);
        }
        let inc_us = t0.elapsed().as_secs_f64() * 1_000_000.0 / inc_iters as f64;

        println!("=== VDSD 1024x768 Windows 7 Aero Benchmark ===");
        println!(
            "VDSD full snapshot size   : {} bytes (vs ~300,000 byte PNG = {:.1}x smaller)",
            wire.len(),
            300_000.0 / wire.len() as f64
        );
        println!("VDS+ delta snapshot size  : {} bytes", delta_wire.len());
        println!("decode_vdsd               : {:.2} us", decode_us);
        println!("hydrate_resume_handles    : {:.2} us", hydrate_us);
        println!(
            "cold 1024x768 replay      : {:.2} us ({:.3} ms) [dirty={}, occluded_tile_ops={}, glass_tiles={}]",
            cold_us,
            cold_us / 1000.0,
            last_cold_stats.dirty_tiles,
            last_cold_stats.ops_occluded_tiles,
            last_cold_stats.glass_tiles_blurred
        );
        println!(
            "incremental dirty replay  : {:.2} us ({:.3} ms) [dirty={}, skipped={}]",
            inc_us,
            inc_us / 1000.0,
            last_inc_stats.dirty_tiles,
            last_inc_stats.skipped_clean_tiles
        );

        #[cfg(not(debug_assertions))]
        {
            assert!(
                hydrate_us < 50.0,
                "hydrate_resume_handles exceeded 50 us target: {:.2} us",
                hydrate_us
            );
            assert!(
                cold_us < 1000.0,
                "cold 1024x768 replay exceeded 1.0 ms target: {:.2} us",
                cold_us
            );
            assert!(
                inc_us < 100.0,
                "incremental dirty-tile replay exceeded 0.1 ms target: {:.2} us",
                inc_us
            );
        }
    }
}
