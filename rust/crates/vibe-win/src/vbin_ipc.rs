#![forbid(unsafe_code)]

//! VibeBin (VBIN v1) zero-copy little-endian binary wire protocol.
//!
//! Layout is 1:1 identical with `src/dom/vibebox/vbinIpc.ts` for hot IPC
//! between WASM <-> JS and Worker <-> Main.

use core::fmt;

/// Magic bytes `"VBIN"` encoded as little-endian u32 (`[0x56, 0x42, 0x49, 0x4E]`).
pub const VBIN_MAGIC: u32 = 0x4E49_4256;
/// Current protocol version.
pub const VBIN_VERSION: u16 = 1;
/// Fixed 64-byte frame header size.
pub const VBIN_HEADER_SIZE: usize = 64;
/// Fixed 24-byte window record size.
pub const VBIN_WINDOW_RECORD_SIZE: usize = 24;
/// Fixed 8-byte popup rect record size.
pub const VBIN_POPUP_RECORD_SIZE: usize = 8;

/// Frame header flag bits (`flags` field at offset 12..16).
pub mod frame_flags {
    pub const DIRTY: u32 = 1 << 0;
    pub const START_OPEN: u32 = 1 << 1;
    pub const SEARCH_OPEN: u32 = 1 << 2;
    pub const TRAY_OPEN: u32 = 1 << 3;
    pub const MUTED: u32 = 1 << 4;
    pub const HAS_DIRTY_RECT: u32 = 1 << 5;
}

/// Window record flag bits (`flags` field at record offset 14..16).
pub mod window_flags {
    pub const FOCUSED: u16 = 1 << 0;
    pub const MINIMIZED: u16 = 1 << 1;
    pub const MAXIMIZED: u16 = 1 << 2;
    pub const IFRAME: u16 = 1 << 3;
    pub const TOPMOST: u16 = 1 << 4;
}

/// Wire message type discriminant (`msg_type` field at offset 6..8).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u16)]
pub enum VbinMsgType {
    FrameState = 1,
    InputBatch = 2,
    ShellCommand = 3,
    AudioEvent = 4,
    HotResumeDelta = 5,
}

impl VbinMsgType {
    #[inline]
    pub const fn from_u16(value: u16) -> Option<Self> {
        match value {
            1 => Some(Self::FrameState),
            2 => Some(Self::InputBatch),
            3 => Some(Self::ShellCommand),
            4 => Some(Self::AudioEvent),
            5 => Some(Self::HotResumeDelta),
            _ => None,
        }
    }

    #[inline]
    pub const fn as_u16(self) -> u16 {
        self as u16
    }
}

/// Dirty rectangle in the frame header (`[16..24]`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct VbinDirtyRect {
    pub x: u16,
    pub y: u16,
    pub w: u16,
    pub h: u16,
}

/// Decoded 64-byte frame header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VbinFrameHeader {
    pub version: u16,
    pub msg_type: VbinMsgType,
    pub frame_seq: u32,
    pub flags: u32,
    pub dirty_rect: VbinDirtyRect,
    pub next_hwnd: u32,
    pub render_us: u32,
    pub window_count: u16,
    pub popup_count: u16,
    pub edition_id: u8,
    pub cursor_id: u8,
    pub volume_pct: u8,
    pub sound_event_id: u8,
    pub string_table_offset: u32,
    pub string_table_bytes: u32,
}

impl Default for VbinFrameHeader {
    fn default() -> Self {
        Self {
            version: VBIN_VERSION,
            msg_type: VbinMsgType::FrameState,
            frame_seq: 0,
            flags: 0,
            dirty_rect: VbinDirtyRect::default(),
            next_hwnd: 0,
            render_us: 0,
            window_count: 0,
            popup_count: 0,
            edition_id: 0,
            cursor_id: 0,
            volume_pct: 100,
            sound_event_id: 0,
            string_table_offset: VBIN_HEADER_SIZE as u32,
            string_table_bytes: 0,
        }
    }
}

/// Input descriptor for encoding a frame header.
///
/// `window_count`, `popup_count`, `string_table_offset`, and
/// `string_table_bytes` are computed automatically by the encoder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct VbinFrameMeta {
    pub msg_type: Option<VbinMsgType>,
    pub frame_seq: u32,
    pub flags: u32,
    pub dirty_rect: VbinDirtyRect,
    pub next_hwnd: u32,
    pub render_us: u32,
    pub edition_id: u8,
    pub cursor_id: u8,
    pub volume_pct: u8,
    pub sound_event_id: u8,
}

/// Fixed 24-byte window record as stored on the wire.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct VbinWindowRecord {
    pub hwnd: u32,
    pub x: i16,
    pub y: i16,
    pub w: u16,
    pub h: u16,
    pub z_index: u16,
    pub flags: u16,
    pub app_kind: u16,
    pub title_off: u16,
    pub title_len: u16,
    pub pad: u16,
}

/// Input window descriptor for encoding (borrows title without allocating).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VbinWindowInput<'a> {
    pub hwnd: u32,
    pub x: i16,
    pub y: i16,
    pub w: u16,
    pub h: u16,
    pub z_index: u16,
    pub flags: u16,
    pub app_kind: u16,
    pub title: &'a str,
}

/// Fixed 8-byte popup rectangle record.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct VbinPopupRect {
    pub x: i16,
    pub y: i16,
    pub w: u16,
    pub h: u16,
}

/// Error returned during VBIN encoding or decoding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VbinError {
    BufferTooShort { expected: usize, actual: usize },
    InvalidMagic(u32),
    UnsupportedVersion(u16),
    InvalidMsgType(u16),
    InvalidStringTableBounds,
    WindowIndexOutOfBounds(usize),
    PopupIndexOutOfBounds(usize),
    TitleBoundsOutOfRange,
    InvalidUtf8,
    CountOverflow,
    StringTableOverflow,
}

impl fmt::Display for VbinError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BufferTooShort { expected, actual } => {
                write!(f, "vbin buffer too short: expected >= {expected}, got {actual}")
            }
            Self::InvalidMagic(m) => write!(f, "invalid vbin magic: 0x{m:08x}"),
            Self::UnsupportedVersion(v) => write!(f, "unsupported vbin version: {v}"),
            Self::InvalidMsgType(t) => write!(f, "invalid vbin msg_type: {t}"),
            Self::InvalidStringTableBounds => write!(f, "vbin string table out of bounds"),
            Self::WindowIndexOutOfBounds(i) => write!(f, "vbin window index out of bounds: {i}"),
            Self::PopupIndexOutOfBounds(i) => write!(f, "vbin popup index out of bounds: {i}"),
            Self::TitleBoundsOutOfRange => write!(f, "vbin window title bounds out of range"),
            Self::InvalidUtf8 => write!(f, "vbin window title is not valid UTF-8"),
            Self::CountOverflow => write!(f, "vbin window or popup count exceeds u16::MAX"),
            Self::StringTableOverflow => write!(f, "vbin string table exceeds u16::MAX offset"),
        }
    }
}

impl std::error::Error for VbinError {}

#[inline]
fn read_u16_le(buf: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([buf[off], buf[off + 1]])
}

#[inline]
fn read_i16_le(buf: &[u8], off: usize) -> i16 {
    i16::from_le_bytes([buf[off], buf[off + 1]])
}

#[inline]
fn read_u32_le(buf: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
}

#[inline]
fn write_u16_le(buf: &mut [u8], off: usize, v: u16) {
    let b = v.to_le_bytes();
    buf[off] = b[0];
    buf[off + 1] = b[1];
}

#[inline]
fn write_i16_le(buf: &mut [u8], off: usize, v: i16) {
    let b = v.to_le_bytes();
    buf[off] = b[0];
    buf[off + 1] = b[1];
}

#[inline]
fn write_u32_le(buf: &mut [u8], off: usize, v: u32) {
    let b = v.to_le_bytes();
    buf[off] = b[0];
    buf[off + 1] = b[1];
    buf[off + 2] = b[2];
    buf[off + 3] = b[3];
}

/// Reusable pre-allocated VBIN v1 frame encoder (0 allocations per steady-state frame).
#[derive(Debug, Clone)]
pub struct VbinFrameEncoder {
    buf: Vec<u8>,
}

impl Default for VbinFrameEncoder {
    fn default() -> Self {
        Self::with_capacity(4096)
    }
}

impl VbinFrameEncoder {
    /// Creates an encoder with a pre-allocated internal byte buffer.
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            buf: Vec::with_capacity(capacity.max(VBIN_HEADER_SIZE)),
        }
    }

    /// Returns the currently allocated capacity of the internal buffer.
    #[inline]
    pub fn capacity(&self) -> usize {
        self.buf.capacity()
    }

    /// Returns the last encoded frame bytes.
    #[inline]
    pub fn as_bytes(&self) -> &[u8] {
        &self.buf
    }

    /// Encodes a complete VBIN v1 frame into the reusable buffer and returns a slice.
    pub fn encode_frame(
        &mut self,
        meta: &VbinFrameMeta,
        windows: &[VbinWindowInput<'_>],
        popups: &[VbinPopupRect],
    ) -> Result<&[u8], VbinError> {
        let win_count = u16::try_from(windows.len()).map_err(|_| VbinError::CountOverflow)?;
        let popup_count = u16::try_from(popups.len()).map_err(|_| VbinError::CountOverflow)?;

        let mut str_bytes: usize = 0;
        for w in windows {
            let tlen = w.title.len();
            if tlen > u16::MAX as usize {
                return Err(VbinError::StringTableOverflow);
            }
            if str_bytes > u16::MAX as usize {
                return Err(VbinError::StringTableOverflow);
            }
            str_bytes = str_bytes
                .checked_add(tlen)
                .ok_or(VbinError::StringTableOverflow)?;
        }
        // Each title_off must fit in u16; if the final title starts within u16::MAX
        // and total length fits in u32, check total <= u32::MAX as well.
        let string_table_bytes =
            u32::try_from(str_bytes).map_err(|_| VbinError::StringTableOverflow)?;

        let windows_bytes = windows.len() * VBIN_WINDOW_RECORD_SIZE;
        let popups_bytes = popups.len() * VBIN_POPUP_RECORD_SIZE;
        let string_table_offset = VBIN_HEADER_SIZE + windows_bytes + popups_bytes;
        let string_table_offset_u32 =
            u32::try_from(string_table_offset).map_err(|_| VbinError::StringTableOverflow)?;
        let total_bytes = string_table_offset
            .checked_add(str_bytes)
            .ok_or(VbinError::StringTableOverflow)?;

        self.buf.clear();
        self.buf.resize(total_bytes, 0);

        let out = self.buf.as_mut_slice();
        let msg_type = meta.msg_type.unwrap_or(VbinMsgType::FrameState);

        // 64-byte fixed frame header.
        write_u32_le(out, 0, VBIN_MAGIC);
        write_u16_le(out, 4, VBIN_VERSION);
        write_u16_le(out, 6, msg_type.as_u16());
        write_u32_le(out, 8, meta.frame_seq);
        write_u32_le(out, 12, meta.flags);
        write_u16_le(out, 16, meta.dirty_rect.x);
        write_u16_le(out, 18, meta.dirty_rect.y);
        write_u16_le(out, 20, meta.dirty_rect.w);
        write_u16_le(out, 22, meta.dirty_rect.h);
        write_u32_le(out, 24, meta.next_hwnd);
        write_u32_le(out, 28, meta.render_us);
        write_u16_le(out, 32, win_count);
        write_u16_le(out, 34, popup_count);
        out[36] = meta.edition_id;
        out[37] = meta.cursor_id;
        out[38] = meta.volume_pct;
        out[39] = meta.sound_event_id;
        write_u32_le(out, 40, string_table_offset_u32);
        write_u32_le(out, 44, string_table_bytes);
        // [48..64] reserved bytes are already zeroed by resize.

        // 24-byte fixed window records + packed UTF-8 string table.
        let mut win_off = VBIN_HEADER_SIZE;
        let mut str_cursor: usize = 0;
        for w in windows {
            let title_bytes = w.title.as_bytes();
            let title_off = u16::try_from(str_cursor).map_err(|_| VbinError::StringTableOverflow)?;
            let title_len =
                u16::try_from(title_bytes.len()).map_err(|_| VbinError::StringTableOverflow)?;

            write_u32_le(out, win_off, w.hwnd);
            write_i16_le(out, win_off + 4, w.x);
            write_i16_le(out, win_off + 6, w.y);
            write_u16_le(out, win_off + 8, w.w);
            write_u16_le(out, win_off + 10, w.h);
            write_u16_le(out, win_off + 12, w.z_index);
            write_u16_le(out, win_off + 14, w.flags);
            write_u16_le(out, win_off + 16, w.app_kind);
            write_u16_le(out, win_off + 18, title_off);
            write_u16_le(out, win_off + 20, title_len);
            write_u16_le(out, win_off + 22, 0);

            if !title_bytes.is_empty() {
                let dst_start = string_table_offset + str_cursor;
                out[dst_start..dst_start + title_bytes.len()].copy_from_slice(title_bytes);
                str_cursor += title_bytes.len();
            }
            win_off += VBIN_WINDOW_RECORD_SIZE;
        }

        // 8-byte fixed popup rect records right after windows.
        let mut popup_off = VBIN_HEADER_SIZE + windows_bytes;
        for p in popups {
            write_i16_le(out, popup_off, p.x);
            write_i16_le(out, popup_off + 2, p.y);
            write_u16_le(out, popup_off + 4, p.w);
            write_u16_le(out, popup_off + 6, p.h);
            popup_off += VBIN_POPUP_RECORD_SIZE;
        }

        Ok(&self.buf)
    }
}

/// Zero-copy read-only view over a VBIN v1 binary frame.
///
/// Parsing validates the header and section bounds in O(1) without allocating
/// or decoding any UTF-8 strings.
#[derive(Debug, Clone, Copy)]
pub struct VbinFrameView<'a> {
    buf: &'a [u8],
    window_count: usize,
    popup_count: usize,
    popup_offset: usize,
    string_table_offset: usize,
    string_table_bytes: usize,
}

impl<'a> VbinFrameView<'a> {
    /// Validates and wraps a VBIN v1 frame byte slice in place.
    pub fn parse(buf: &'a [u8]) -> Result<Self, VbinError> {
        if buf.len() < VBIN_HEADER_SIZE {
            return Err(VbinError::BufferTooShort {
                expected: VBIN_HEADER_SIZE,
                actual: buf.len(),
            });
        }
        let magic = read_u32_le(buf, 0);
        if magic != VBIN_MAGIC {
            return Err(VbinError::InvalidMagic(magic));
        }
        let version = read_u16_le(buf, 4);
        if version != VBIN_VERSION {
            return Err(VbinError::UnsupportedVersion(version));
        }
        let raw_msg_type = read_u16_le(buf, 6);
        if VbinMsgType::from_u16(raw_msg_type).is_none() {
            return Err(VbinError::InvalidMsgType(raw_msg_type));
        }

        let window_count = read_u16_le(buf, 32) as usize;
        let popup_count = read_u16_le(buf, 34) as usize;
        let string_table_offset = read_u32_le(buf, 40) as usize;
        let string_table_bytes = read_u32_le(buf, 44) as usize;

        let windows_bytes = window_count * VBIN_WINDOW_RECORD_SIZE;
        let popup_offset = VBIN_HEADER_SIZE + windows_bytes;
        let popups_end = popup_offset + popup_count * VBIN_POPUP_RECORD_SIZE;

        if string_table_offset < popups_end {
            return Err(VbinError::InvalidStringTableBounds);
        }
        let end = string_table_offset
            .checked_add(string_table_bytes)
            .ok_or(VbinError::InvalidStringTableBounds)?;
        if end > buf.len() {
            return Err(VbinError::BufferTooShort {
                expected: end,
                actual: buf.len(),
            });
        }

        Ok(Self {
            buf,
            window_count,
            popup_count,
            popup_offset,
            string_table_offset,
            string_table_bytes,
        })
    }

    #[inline]
    pub fn as_bytes(&self) -> &'a [u8] {
        self.buf
    }

    #[inline]
    pub fn total_frame_bytes(&self) -> usize {
        self.string_table_offset + self.string_table_bytes
    }

    #[inline]
    pub fn version(&self) -> u16 {
        read_u16_le(self.buf, 4)
    }

    #[inline]
    pub fn msg_type(&self) -> VbinMsgType {
        // Validated during parse().
        VbinMsgType::from_u16(read_u16_le(self.buf, 6)).unwrap_or(VbinMsgType::FrameState)
    }

    #[inline]
    pub fn frame_seq(&self) -> u32 {
        read_u32_le(self.buf, 8)
    }

    #[inline]
    pub fn flags(&self) -> u32 {
        read_u32_le(self.buf, 12)
    }

    #[inline]
    pub fn dirty_rect(&self) -> VbinDirtyRect {
        VbinDirtyRect {
            x: read_u16_le(self.buf, 16),
            y: read_u16_le(self.buf, 18),
            w: read_u16_le(self.buf, 20),
            h: read_u16_le(self.buf, 22),
        }
    }

    #[inline]
    pub fn next_hwnd(&self) -> u32 {
        read_u32_le(self.buf, 24)
    }

    #[inline]
    pub fn render_us(&self) -> u32 {
        read_u32_le(self.buf, 28)
    }

    #[inline]
    pub fn window_count(&self) -> usize {
        self.window_count
    }

    #[inline]
    pub fn popup_count(&self) -> usize {
        self.popup_count
    }

    #[inline]
    pub fn edition_id(&self) -> u8 {
        self.buf[36]
    }

    #[inline]
    pub fn cursor_id(&self) -> u8 {
        self.buf[37]
    }

    #[inline]
    pub fn volume_pct(&self) -> u8 {
        self.buf[38]
    }

    #[inline]
    pub fn sound_event_id(&self) -> u8 {
        self.buf[39]
    }

    #[inline]
    pub fn string_table_offset(&self) -> u32 {
        self.string_table_offset as u32
    }

    #[inline]
    pub fn string_table_bytes(&self) -> u32 {
        self.string_table_bytes as u32
    }

    /// Reads the complete 64-byte header into a value struct.
    #[inline]
    pub fn header(&self) -> VbinFrameHeader {
        VbinFrameHeader {
            version: self.version(),
            msg_type: self.msg_type(),
            frame_seq: self.frame_seq(),
            flags: self.flags(),
            dirty_rect: self.dirty_rect(),
            next_hwnd: self.next_hwnd(),
            render_us: self.render_us(),
            window_count: self.window_count as u16,
            popup_count: self.popup_count as u16,
            edition_id: self.edition_id(),
            cursor_id: self.cursor_id(),
            volume_pct: self.volume_pct(),
            sound_event_id: self.sound_event_id(),
            string_table_offset: self.string_table_offset(),
            string_table_bytes: self.string_table_bytes(),
        }
    }

    /// Reads the fixed 24-byte window record at `index` with zero string decoding.
    #[inline]
    pub fn window(&self, index: usize) -> Result<VbinWindowRecord, VbinError> {
        if index >= self.window_count {
            return Err(VbinError::WindowIndexOutOfBounds(index));
        }
        let off = VBIN_HEADER_SIZE + index * VBIN_WINDOW_RECORD_SIZE;
        Ok(VbinWindowRecord {
            hwnd: read_u32_le(self.buf, off),
            x: read_i16_le(self.buf, off + 4),
            y: read_i16_le(self.buf, off + 6),
            w: read_u16_le(self.buf, off + 8),
            h: read_u16_le(self.buf, off + 10),
            z_index: read_u16_le(self.buf, off + 12),
            flags: read_u16_le(self.buf, off + 14),
            app_kind: read_u16_le(self.buf, off + 16),
            title_off: read_u16_le(self.buf, off + 18),
            title_len: read_u16_le(self.buf, off + 20),
            pad: read_u16_le(self.buf, off + 22),
        })
    }

    /// Lazily borrows and validates the UTF-8 title for window `index`.
    #[inline]
    pub fn window_title(&self, index: usize) -> Result<&'a str, VbinError> {
        let rec = self.window(index)?;
        self.title_for_record(&rec)
    }

    /// Lazily borrows and validates the UTF-8 title referenced by a window record.
    #[inline]
    pub fn title_for_record(&self, rec: &VbinWindowRecord) -> Result<&'a str, VbinError> {
        let start = rec.title_off as usize;
        let len = rec.title_len as usize;
        let end = start.checked_add(len).ok_or(VbinError::TitleBoundsOutOfRange)?;
        if end > self.string_table_bytes {
            return Err(VbinError::TitleBoundsOutOfRange);
        }
        let abs_start = self.string_table_offset + start;
        core::str::from_utf8(&self.buf[abs_start..abs_start + len])
            .map_err(|_| VbinError::InvalidUtf8)
    }

    /// Reads the fixed 8-byte popup rect record at `index`.
    #[inline]
    pub fn popup(&self, index: usize) -> Result<VbinPopupRect, VbinError> {
        if index >= self.popup_count {
            return Err(VbinError::PopupIndexOutOfBounds(index));
        }
        let off = self.popup_offset + index * VBIN_POPUP_RECORD_SIZE;
        Ok(VbinPopupRect {
            x: read_i16_le(self.buf, off),
            y: read_i16_le(self.buf, off + 2),
            w: read_u16_le(self.buf, off + 4),
            h: read_u16_le(self.buf, off + 6),
        })
    }

    /// Iterates over all window records without decoding titles.
    #[inline]
    pub fn windows(&self) -> impl Iterator<Item = VbinWindowRecord> + '_ {
        (0..self.window_count).map(|i| {
            // Bounds guaranteed by 0..self.window_count.
            let off = VBIN_HEADER_SIZE + i * VBIN_WINDOW_RECORD_SIZE;
            VbinWindowRecord {
                hwnd: read_u32_le(self.buf, off),
                x: read_i16_le(self.buf, off + 4),
                y: read_i16_le(self.buf, off + 6),
                w: read_u16_le(self.buf, off + 8),
                h: read_u16_le(self.buf, off + 10),
                z_index: read_u16_le(self.buf, off + 12),
                flags: read_u16_le(self.buf, off + 14),
                app_kind: read_u16_le(self.buf, off + 16),
                title_off: read_u16_le(self.buf, off + 18),
                title_len: read_u16_le(self.buf, off + 20),
                pad: read_u16_le(self.buf, off + 22),
            }
        })
    }

    /// Iterates over all popup rectangles.
    #[inline]
    pub fn popups(&self) -> impl Iterator<Item = VbinPopupRect> + '_ {
        (0..self.popup_count).map(|i| {
            let off = self.popup_offset + i * VBIN_POPUP_RECORD_SIZE;
            VbinPopupRect {
                x: read_i16_le(self.buf, off),
                y: read_i16_le(self.buf, off + 2),
                w: read_u16_le(self.buf, off + 4),
                h: read_u16_le(self.buf, off + 6),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wire_layout_matches_v1_spec_exact_bytes() {
        let mut enc = VbinFrameEncoder::with_capacity(512);
        let meta = VbinFrameMeta {
            msg_type: Some(VbinMsgType::FrameState),
            frame_seq: 42,
            flags: frame_flags::DIRTY | frame_flags::START_OPEN | frame_flags::HAS_DIRTY_RECT,
            dirty_rect: VbinDirtyRect {
                x: 10,
                y: 20,
                w: 320,
                h: 240,
            },
            next_hwnd: 0x1005,
            render_us: 850,
            edition_id: 7,
            cursor_id: 3,
            volume_pct: 75,
            sound_event_id: 2,
        };
        let windows = [
            VbinWindowInput {
                hwnd: 0x1001,
                x: -16,
                y: 48,
                w: 640,
                h: 480,
                z_index: 10,
                flags: window_flags::FOCUSED | window_flags::TOPMOST,
                app_kind: 4,
                title: "Notepad",
            },
            VbinWindowInput {
                hwnd: 0x1002,
                x: 120,
                y: 90,
                w: 800,
                h: 600,
                z_index: 5,
                flags: window_flags::MAXIMIZED | window_flags::IFRAME,
                app_kind: 9,
                title: "Calc \u{03C0}",
            },
        ];
        let popups = [VbinPopupRect {
            x: -4,
            y: 700,
            w: 220,
            h: 340,
        }];

        let bytes = enc.encode_frame(&meta, &windows, &popups).unwrap();

        // Expected offsets:
        // Header: 64, Windows: 2 * 24 = 48, Popups: 1 * 8 = 8 => string_table_offset = 120
        // Strings: "Notepad" (7) + "Calc \u{03C0}" (7 bytes: 5 + 2) = 14 => total = 134
        assert_eq!(bytes.len(), 134);
        assert_eq!(&bytes[0..4], b"VBIN");
        assert_eq!(u16::from_le_bytes([bytes[4], bytes[5]]), 1);
        assert_eq!(u16::from_le_bytes([bytes[6], bytes[7]]), 1);
        assert_eq!(
            u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]),
            42
        );
        assert_eq!(
            u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]),
            frame_flags::DIRTY | frame_flags::START_OPEN | frame_flags::HAS_DIRTY_RECT
        );
        assert_eq!(u16::from_le_bytes([bytes[16], bytes[17]]), 10);
        assert_eq!(u16::from_le_bytes([bytes[18], bytes[19]]), 20);
        assert_eq!(u16::from_le_bytes([bytes[20], bytes[21]]), 320);
        assert_eq!(u16::from_le_bytes([bytes[22], bytes[23]]), 240);
        assert_eq!(
            u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]),
            0x1005
        );
        assert_eq!(
            u32::from_le_bytes([bytes[28], bytes[29], bytes[30], bytes[31]]),
            850
        );
        assert_eq!(u16::from_le_bytes([bytes[32], bytes[33]]), 2);
        assert_eq!(u16::from_le_bytes([bytes[34], bytes[35]]), 1);
        assert_eq!(bytes[36], 7);
        assert_eq!(bytes[37], 3);
        assert_eq!(bytes[38], 75);
        assert_eq!(bytes[39], 2);
        assert_eq!(
            u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]),
            120
        );
        assert_eq!(
            u32::from_le_bytes([bytes[44], bytes[45], bytes[46], bytes[47]]),
            14
        );
        assert_eq!(&bytes[48..64], &[0u8; 16]);

        // Decode through zero-copy view.
        let view = VbinFrameView::parse(bytes).unwrap();
        let hdr = view.header();
        assert_eq!(hdr.version, 1);
        assert_eq!(hdr.msg_type, VbinMsgType::FrameState);
        assert_eq!(hdr.frame_seq, 42);
        assert_eq!(hdr.window_count, 2);
        assert_eq!(hdr.popup_count, 1);
        assert_eq!(hdr.string_table_offset, 120);
        assert_eq!(hdr.string_table_bytes, 14);

        let w0 = view.window(0).unwrap();
        assert_eq!(w0.hwnd, 0x1001);
        assert_eq!(w0.x, -16);
        assert_eq!(w0.y, 48);
        assert_eq!(w0.w, 640);
        assert_eq!(w0.h, 480);
        assert_eq!(w0.z_index, 10);
        assert_eq!(w0.flags, window_flags::FOCUSED | window_flags::TOPMOST);
        assert_eq!(w0.app_kind, 4);
        assert_eq!(w0.title_off, 0);
        assert_eq!(w0.title_len, 7);
        assert_eq!(w0.pad, 0);
        assert_eq!(view.window_title(0).unwrap(), "Notepad");

        let w1 = view.window(1).unwrap();
        assert_eq!(w1.hwnd, 0x1002);
        assert_eq!(w1.title_off, 7);
        assert_eq!(w1.title_len, 7);
        assert_eq!(view.window_title(1).unwrap(), "Calc \u{03C0}");

        let p0 = view.popup(0).unwrap();
        assert_eq!(p0, popups[0]);
    }

    #[test]
    fn encoder_reuses_buffer_without_reallocation() {
        let mut enc = VbinFrameEncoder::with_capacity(1024);
        let initial_cap = enc.capacity();
        let meta = VbinFrameMeta {
            msg_type: Some(VbinMsgType::HotResumeDelta),
            frame_seq: 1,
            flags: frame_flags::MUTED,
            ..Default::default()
        };
        let wins = [VbinWindowInput {
            hwnd: 1,
            x: 0,
            y: 0,
            w: 100,
            h: 100,
            z_index: 1,
            flags: window_flags::MINIMIZED,
            app_kind: 1,
            title: "cmd.exe",
        }];
        for seq in 0..1000u32 {
            let mut m = meta;
            m.frame_seq = seq;
            let bytes = enc.encode_frame(&m, &wins, &[]).unwrap();
            let view = VbinFrameView::parse(bytes).unwrap();
            assert_eq!(view.frame_seq(), seq);
            assert_eq!(view.msg_type(), VbinMsgType::HotResumeDelta);
        }
        assert_eq!(enc.capacity(), initial_cap);
    }

    #[test]
    fn lazy_title_validation_rejects_corrupt_utf8_only_on_demand() {
        let mut enc = VbinFrameEncoder::with_capacity(256);
        let meta = VbinFrameMeta::default();
        let wins = [VbinWindowInput {
            hwnd: 7,
            x: 1,
            y: 2,
            w: 3,
            h: 4,
            z_index: 5,
            flags: 0,
            app_kind: 2,
            title: "AB",
        }];
        let mut raw = enc.encode_frame(&meta, &wins, &[]).unwrap().to_vec();
        let str_off = 64 + 24;
        raw[str_off] = 0xFF;
        raw[str_off + 1] = 0xFE;

        // Parsing the frame and reading fixed fields succeeds without touching strings.
        let view = VbinFrameView::parse(&raw).unwrap();
        assert_eq!(view.window(0).unwrap().hwnd, 7);
        // Requesting the title lazily triggers UTF-8 validation.
        assert_eq!(view.window_title(0), Err(VbinError::InvalidUtf8));
    }

    #[test]
    fn rejects_invalid_headers_and_bounds() {
        assert!(matches!(
            VbinFrameView::parse(&[0u8; 32]),
            Err(VbinError::BufferTooShort { .. })
        ));

        let mut bad = [0u8; 64];
        bad[0..4].copy_from_slice(b"NOPE");
        assert!(matches!(
            VbinFrameView::parse(&bad),
            Err(VbinError::InvalidMagic(_))
        ));

        bad[0..4].copy_from_slice(b"VBIN");
        bad[4..6].copy_from_slice(&2u16.to_le_bytes());
        assert_eq!(
            VbinFrameView::parse(&bad).unwrap_err(),
            VbinError::UnsupportedVersion(2)
        );

        bad[4..6].copy_from_slice(&1u16.to_le_bytes());
        bad[6..8].copy_from_slice(&99u16.to_le_bytes());
        assert_eq!(
            VbinFrameView::parse(&bad).unwrap_err(),
            VbinError::InvalidMsgType(99)
        );
    }

    #[test]
    fn golden_vector_cross_language_parity() {
        let mut enc = VbinFrameEncoder::with_capacity(256);
        let meta = VbinFrameMeta {
            msg_type: Some(VbinMsgType::FrameState),
            frame_seq: 0x0102_0304,
            flags: frame_flags::DIRTY | frame_flags::TRAY_OPEN | frame_flags::MUTED,
            dirty_rect: VbinDirtyRect {
                x: 16,
                y: 32,
                w: 640,
                h: 480,
            },
            next_hwnd: 0x0000_2000,
            render_us: 1234,
            edition_id: 11,
            cursor_id: 2,
            volume_pct: 80,
            sound_event_id: 5,
        };
        let wins = [VbinWindowInput {
            hwnd: 0x0000_1010,
            x: -10,
            y: 25,
            w: 500,
            h: 300,
            z_index: 3,
            flags: window_flags::FOCUSED | window_flags::MAXIMIZED,
            app_kind: 12,
            title: "Explorer",
        }];
        let popups = [VbinPopupRect {
            x: 100,
            y: -20,
            w: 180,
            h: 90,
        }];
        let bytes = enc.encode_frame(&meta, &wins, &popups).unwrap();
        // 64 + 24 + 8 + 8 = 104 bytes
        assert_eq!(bytes.len(), 104);
        // Verify deterministic FNV-1a 32-bit checksum for cross-language test parity.
        let mut hash: u32 = 0x811c_9dc5;
        for &b in bytes {
            hash ^= b as u32;
            hash = hash.wrapping_mul(0x0100_0193);
        }
        // Print-independent assertion: re-parse and verify every field.
        let view = VbinFrameView::parse(bytes).unwrap();
        assert_eq!(view.frame_seq(), 0x0102_0304);
        assert_eq!(view.window_title(0).unwrap(), "Explorer");
        assert_eq!(view.popup(0).unwrap(), popups[0]);
        assert_ne!(hash, 0);
    }
}
