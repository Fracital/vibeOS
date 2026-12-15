use std::fmt;
use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

/// Unified error type for Sound Recorder, Clipbook Viewer, Character Map, and Cardfile codecs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MediaToolError {
    TruncatedData,
    InvalidSignature(&'static str),
    UnsupportedFormat(String),
    CorruptOffset,
    InvalidUtf16,
}

impl fmt::Display for MediaToolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TruncatedData => write!(f, "input data is truncated"),
            Self::InvalidSignature(sig) => write!(f, "invalid binary signature: expected {sig}"),
            Self::UnsupportedFormat(msg) => write!(f, "unsupported format: {msg}"),
            Self::CorruptOffset => write!(f, "offset points outside file bounds"),
            Self::InvalidUtf16 => write!(f, "invalid UTF-16 sequence"),
        }
    }
}

fn read_u16_le(data: &[u8], off: usize) -> Result<u16, MediaToolError> {
    let b: [u8; 2] = data
        .get(off..off + 2)
        .ok_or(MediaToolError::TruncatedData)?
        .try_into()
        .map_err(|_| MediaToolError::TruncatedData)?;
    Ok(u16::from_le_bytes(b))
}

fn read_u32_le(data: &[u8], off: usize) -> Result<u32, MediaToolError> {
    let b: [u8; 4] = data
        .get(off..off + 4)
        .ok_or(MediaToolError::TruncatedData)?
        .try_into()
        .map_err(|_| MediaToolError::TruncatedData)?;
    Ok(u32::from_le_bytes(b))
}

fn read_i16_le(data: &[u8], off: usize) -> Result<i16, MediaToolError> {
    let b: [u8; 2] = data
        .get(off..off + 2)
        .ok_or(MediaToolError::TruncatedData)?
        .try_into()
        .map_err(|_| MediaToolError::TruncatedData)?;
    Ok(i16::from_le_bytes(b))
}

// ============================================================================
// 1. SoundRecorderEngine (sndrec32.exe / soundrec.exe)
// ============================================================================

/// PCM audio format descriptor for RIFF WAVE streams.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WaveFormat {
    pub channels: u16,
    pub sample_rate: u32,
    pub bits_per_sample: u16,
}

impl WaveFormat {
    pub const fn pcm_22khz_8bit_mono() -> Self {
        Self {
            channels: 1,
            sample_rate: 22050,
            bits_per_sample: 8,
        }
    }

    pub const fn pcm_44khz_16bit_stereo() -> Self {
        Self {
            channels: 2,
            sample_rate: 44100,
            bits_per_sample: 16,
        }
    }

    pub const fn block_align(&self) -> u16 {
        self.channels * (self.bits_per_sample / 8)
    }

    pub const fn byte_rate(&self) -> u32 {
        self.sample_rate * (self.block_align() as u32)
    }
}

/// Windows Sound Recorder engine (`sndrec32.exe` / `soundrec.exe`).
#[derive(Debug, Clone)]
pub struct SoundRecorderEngine {
    format: WaveFormat,
    /// Interleaved signed 16-bit PCM samples.
    /// For 8-bit formats, unsigned `[0..=255]` samples map via `((u - 128) << 8)`.
    samples: Vec<i16>,
    cursor_frame: usize,
    is_playing: bool,
    is_recording: bool,
}

impl SoundRecorderEngine {
    pub fn new(format: WaveFormat) -> Result<Self, MediaToolError> {
        validate_wave_format(format)?;
        Ok(Self {
            format,
            samples: Vec::new(),
            cursor_frame: 0,
            is_playing: false,
            is_recording: false,
        })
    }

    pub fn format(&self) -> WaveFormat {
        self.format
    }

    pub fn samples(&self) -> &[i16] {
        &self.samples
    }

    pub fn channels(&self) -> usize {
        self.format.channels as usize
    }

    pub fn frame_count(&self) -> usize {
        self.samples.len() / self.channels()
    }

    pub fn cursor_frame(&self) -> usize {
        self.cursor_frame
    }

    pub fn is_playing(&self) -> bool {
        self.is_playing
    }

    pub fn is_recording(&self) -> bool {
        self.is_recording
    }

    pub fn duration_ms(&self) -> u64 {
        if self.format.sample_rate == 0 {
            return 0;
        }
        (self.frame_count() as u64) * 1000 / (self.format.sample_rate as u64)
    }

    pub fn position_ms(&self) -> u64 {
        if self.format.sample_rate == 0 {
            return 0;
        }
        (self.cursor_frame as u64) * 1000 / (self.format.sample_rate as u64)
    }

    pub fn seek(&mut self, frame: usize) {
        self.cursor_frame = frame.min(self.frame_count());
    }

    pub fn seek_ms(&mut self, ms: u64) {
        let target = ((ms * (self.format.sample_rate as u64)) / 1000) as usize;
        self.seek(target);
    }

    pub fn play(&mut self) {
        self.is_recording = false;
        self.is_playing = self.cursor_frame < self.frame_count();
    }

    pub fn stop(&mut self) {
        self.is_playing = false;
        self.is_recording = false;
    }

    /// Reads up to `frames` frames from the cursor while playing and advances the cursor.
    pub fn advance_playback(&mut self, frames: usize) -> Vec<i16> {
        if !self.is_playing {
            return Vec::new();
        }
        let ch = self.channels();
        let avail = self.frame_count().saturating_sub(self.cursor_frame);
        let take = frames.min(avail);
        let start = self.cursor_frame * ch;
        let end = start + take * ch;
        let out = self.samples[start..end].to_vec();
        self.cursor_frame += take;
        if self.cursor_frame >= self.frame_count() {
            self.is_playing = false;
        }
        out
    }

    /// Records interleaved samples starting at the cursor, overwriting existing audio and extending if needed.
    pub fn record_samples(&mut self, input: &[i16]) {
        self.is_playing = false;
        self.is_recording = true;
        let ch = self.channels();
        let in_frames = input.len() / ch;
        let usable = &input[..in_frames * ch];
        let start_idx = self.cursor_frame * ch;
        let end_idx = start_idx + usable.len();
        if end_idx > self.samples.len() {
            self.samples.resize(end_idx, 0);
        }
        self.samples[start_idx..end_idx].copy_from_slice(usable);
        self.cursor_frame += in_frames;
    }

    /// Appends interleaved samples to the end of the buffer.
    pub fn append_samples(&mut self, input: &[i16]) {
        let ch = self.channels();
        let in_frames = input.len() / ch;
        self.samples.extend_from_slice(&input[..in_frames * ch]);
    }

    /// Inserts interleaved samples at the current cursor position (Edit -> Insert File).
    pub fn insert_at_cursor(&mut self, input: &[i16]) {
        let ch = self.channels();
        let in_frames = input.len() / ch;
        let usable = &input[..in_frames * ch];
        let pos = self.cursor_frame.min(self.frame_count()) * ch;
        self.samples.splice(pos..pos, usable.iter().copied());
    }

    /// Mixes interleaved samples into the buffer starting at the cursor (Edit -> Mix with File).
    pub fn mix_at_cursor(&mut self, input: &[i16]) {
        let ch = self.channels();
        let in_frames = input.len() / ch;
        let usable = &input[..in_frames * ch];
        let start = self.cursor_frame.min(self.frame_count()) * ch;
        let needed = start + usable.len();
        if needed > self.samples.len() {
            self.samples.resize(needed, 0);
        }
        for (i, &s) in usable.iter().enumerate() {
            let mixed = (self.samples[start + i] as i32) + (s as i32);
            self.samples[start + i] = mixed.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
        }
    }

    /// Classic Effect: Increase Volume (by 25%).
    pub fn increase_volume(&mut self) {
        for s in &mut self.samples {
            let scaled = ((*s as i32) * 5) / 4;
            *s = scaled.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
        }
    }

    /// Classic Effect: Decrease Volume (by 25%).
    pub fn decrease_volume(&mut self) {
        for s in &mut self.samples {
            let scaled = ((*s as i32) * 3) / 4;
            *s = scaled as i16;
        }
    }

    /// Classic Effect: Increase Speed (by 100%, 2x speed via frame decimation).
    pub fn increase_speed_2x(&mut self) {
        let ch = self.channels();
        let frames = self.frame_count();
        let mut out = Vec::with_capacity((frames.div_ceil(2)) * ch);
        for f in (0..frames).step_by(2) {
            let off = f * ch;
            out.extend_from_slice(&self.samples[off..off + ch]);
        }
        self.samples = out;
        self.cursor_frame = (self.cursor_frame / 2).min(self.frame_count());
    }

    /// Classic Effect: Decrease Speed (by 50%, 0.5x speed via linear interpolation).
    pub fn decrease_speed_half(&mut self) {
        let ch = self.channels();
        let frames = self.frame_count();
        if frames == 0 {
            return;
        }
        let mut out = Vec::with_capacity(frames * 2 * ch);
        for f in 0..frames {
            let curr = f * ch;
            let next = if f + 1 < frames { (f + 1) * ch } else { curr };
            for c in 0..ch {
                out.push(self.samples[curr + c]);
            }
            for c in 0..ch {
                let mid = ((self.samples[curr + c] as i32) + (self.samples[next + c] as i32)) / 2;
                out.push(mid as i16);
            }
        }
        self.samples = out;
        self.cursor_frame = (self.cursor_frame * 2).min(self.frame_count());
    }

    /// Classic Effect: Add Echo (100 ms delay, 50% decayed reflection).
    pub fn add_echo(&mut self) {
        let delay_frames = ((self.format.sample_rate as usize) / 10).max(1);
        self.add_echo_with_params(delay_frames, 0.5);
    }

    /// Echo effect with configurable delay in frames and feedback attenuation factor.
    pub fn add_echo_with_params(&mut self, delay_frames: usize, decay: f32) {
        let ch = self.channels();
        let delay_samples = delay_frames.max(1) * ch;
        let orig = self.samples.clone();
        let decay_clamped = decay.clamp(0.0, 0.95);
        for i in delay_samples..self.samples.len() {
            let delayed = (orig[i - delay_samples] as f32) * decay_clamped;
            let mixed = (self.samples[i] as f32) + delayed;
            self.samples[i] = mixed.round().clamp(i16::MIN as f32, i16::MAX as f32) as i16;
        }
    }

    /// Classic Effect: Reverse (reverses frame order while keeping stereo L/R channels intact).
    pub fn reverse(&mut self) {
        let ch = self.channels();
        let frames = self.frame_count();
        for f in 0..(frames / 2) {
            let a = f * ch;
            let b = (frames - 1 - f) * ch;
            for c in 0..ch {
                self.samples.swap(a + c, b + c);
            }
        }
        self.cursor_frame = frames.saturating_sub(self.cursor_frame);
    }

    /// Classic Edit: Delete Before Current Position.
    pub fn delete_before_cursor(&mut self) {
        let ch = self.channels();
        let cut = self.cursor_frame.min(self.frame_count()) * ch;
        self.samples.drain(0..cut);
        self.cursor_frame = 0;
    }

    /// Classic Edit: Delete After Current Position.
    pub fn delete_after_cursor(&mut self) {
        let ch = self.channels();
        let keep = self.cursor_frame.min(self.frame_count()) * ch;
        self.samples.truncate(keep);
        self.cursor_frame = self.cursor_frame.min(self.frame_count());
    }

    /// Encodes the current audio buffer to a standard RIFF `WAVE` PCM byte stream.
    pub fn encode_wav(&self) -> Vec<u8> {
        let bytes_per_sample = (self.format.bits_per_sample / 8) as usize;
        let data_size = self.samples.len() * bytes_per_sample;
        let pad = data_size & 1;
        let riff_size = 4 + (8 + 16) + (8 + data_size + pad);
        let mut out = Vec::with_capacity(8 + riff_size);

        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(riff_size as u32).to_le_bytes());
        out.extend_from_slice(b"WAVE");

        // fmt  chunk
        out.extend_from_slice(b"fmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes()); // WAVE_FORMAT_PCM
        out.extend_from_slice(&self.format.channels.to_le_bytes());
        out.extend_from_slice(&self.format.sample_rate.to_le_bytes());
        out.extend_from_slice(&self.format.byte_rate().to_le_bytes());
        out.extend_from_slice(&self.format.block_align().to_le_bytes());
        out.extend_from_slice(&self.format.bits_per_sample.to_le_bytes());

        // data chunk
        out.extend_from_slice(b"data");
        out.extend_from_slice(&(data_size as u32).to_le_bytes());
        if self.format.bits_per_sample == 8 {
            for &s in &self.samples {
                let u = ((s >> 8) + 128).clamp(0, 255) as u8;
                out.push(u);
            }
        } else {
            for &s in &self.samples {
                out.extend_from_slice(&s.to_le_bytes());
            }
        }
        if pad == 1 {
            out.push(0);
        }
        out
    }

    /// Decodes a RIFF `WAVE` PCM file (8-bit unsigned or 16-bit signed, mono or stereo).
    pub fn decode_wav(data: &[u8]) -> Result<Self, MediaToolError> {
        if data.len() < 12 {
            return Err(MediaToolError::TruncatedData);
        }
        if &data[0..4] != b"RIFF" {
            return Err(MediaToolError::InvalidSignature("RIFF"));
        }
        if &data[8..12] != b"WAVE" {
            return Err(MediaToolError::InvalidSignature("WAVE"));
        }

        let mut offset = 12usize;
        let mut parsed_fmt: Option<WaveFormat> = None;
        let mut parsed_data: Option<&[u8]> = None;

        while offset + 8 <= data.len() {
            let chunk_id = &data[offset..offset + 4];
            let chunk_size = read_u32_le(data, offset + 4)? as usize;
            let body_start = offset + 8;
            let body_end = body_start
                .checked_add(chunk_size)
                .ok_or(MediaToolError::TruncatedData)?;
            if body_end > data.len() {
                return Err(MediaToolError::TruncatedData);
            }
            let body = &data[body_start..body_end];

            if chunk_id == b"fmt " {
                if body.len() < 16 {
                    return Err(MediaToolError::TruncatedData);
                }
                let audio_fmt = read_u16_le(body, 0)?;
                if audio_fmt != 1 {
                    return Err(MediaToolError::UnsupportedFormat(format!(
                        "WAV format tag {audio_fmt} is not PCM (1)"
                    )));
                }
                let channels = read_u16_le(body, 2)?;
                let sample_rate = read_u32_le(body, 4)?;
                let bits_per_sample = read_u16_le(body, 14)?;
                let fmt = WaveFormat {
                    channels,
                    sample_rate,
                    bits_per_sample,
                };
                validate_wave_format(fmt)?;
                parsed_fmt = Some(fmt);
            } else if chunk_id == b"data" {
                parsed_data = Some(body);
            }

            // RIFF chunks are word-aligned.
            offset = body_end + (chunk_size & 1);
        }

        let format = parsed_fmt.ok_or_else(|| {
            MediaToolError::UnsupportedFormat("missing fmt chunk in WAV".to_string())
        })?;
        let raw = parsed_data.ok_or_else(|| {
            MediaToolError::UnsupportedFormat("missing data chunk in WAV".to_string())
        })?;

        let mut samples = Vec::new();
        if format.bits_per_sample == 8 {
            samples.reserve(raw.len());
            for &b in raw {
                samples.push(((b as i16) - 128) << 8);
            }
        } else {
            if raw.len() % 2 != 0 {
                return Err(MediaToolError::TruncatedData);
            }
            samples.reserve(raw.len() / 2);
            for i in (0..raw.len()).step_by(2) {
                samples.push(read_i16_le(raw, i)?);
            }
        }

        let ch = format.channels as usize;
        let aligned = (samples.len() / ch) * ch;
        samples.truncate(aligned);

        Ok(Self {
            format,
            samples,
            cursor_frame: 0,
            is_playing: false,
            is_recording: false,
        })
    }
}

fn validate_wave_format(fmt: WaveFormat) -> Result<(), MediaToolError> {
    if fmt.channels != 1 && fmt.channels != 2 {
        return Err(MediaToolError::UnsupportedFormat(format!(
            "unsupported channel count: {}",
            fmt.channels
        )));
    }
    if fmt.bits_per_sample != 8 && fmt.bits_per_sample != 16 {
        return Err(MediaToolError::UnsupportedFormat(format!(
            "unsupported bits per sample: {}",
            fmt.bits_per_sample
        )));
    }
    if fmt.sample_rate == 0 {
        return Err(MediaToolError::UnsupportedFormat(
            "sample rate must be non-zero".to_string(),
        ));
    }
    Ok(())
}

// ============================================================================
// 2. ClipbrdEngine (clipbrd.exe)
// ============================================================================

pub const CF_TEXT: u32 = 1;
pub const CF_BITMAP: u32 = 2;
pub const CF_OEMTEXT: u32 = 7;
pub const CF_DIB: u32 = 8;
pub const CF_UNICODETEXT: u32 = 13;
pub const CF_HDROP: u32 = 15;

pub const CLP_MAGIC_WIN31: u16 = 0xC350;
pub const CLP_MAGIC_WINNT: u16 = 0xC352;

/// Binary `.CLP` file version.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClpFileVersion {
    /// Windows 3.1 / 9x format (`0xC350`), 89-byte format headers.
    Win31,
    /// Windows NT format (`0xC352`), 170-byte format headers with UTF-16LE names.
    WinNt,
}

/// Single clipboard format entry stored inside a `.CLP` file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClipFormatEntry {
    pub format_id: u32,
    pub name: String,
    pub data: Vec<u8>,
}

/// Windows Clipbook Viewer engine (`clipbrd.exe`).
#[derive(Debug, Clone, Default)]
pub struct ClipbrdEngine {
    entries: Vec<ClipFormatEntry>,
}

impl ClipbrdEngine {
    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
        }
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    pub fn entries(&self) -> &[ClipFormatEntry] {
        &self.entries
    }

    pub fn has_format(&self, format_id: u32) -> bool {
        self.entries.iter().any(|e| e.format_id == format_id)
    }

    pub fn set_format(&mut self, format_id: u32, name: impl Into<String>, data: Vec<u8>) {
        let name = name.into();
        if let Some(existing) = self.entries.iter_mut().find(|e| e.format_id == format_id) {
            existing.name = name;
            existing.data = data;
        } else {
            self.entries.push(ClipFormatEntry {
                format_id,
                name,
                data,
            });
        }
    }

    pub fn get_format(&self, format_id: u32) -> Option<&[u8]> {
        self.entries
            .iter()
            .find(|e| e.format_id == format_id)
            .map(|e| e.data.as_slice())
    }

    /// Sets `CF_TEXT` (null-terminated ANSI/ASCII bytes).
    pub fn set_text(&mut self, text: &str) {
        let mut bytes: Vec<u8> = text.bytes().collect();
        bytes.push(0);
        self.set_format(CF_TEXT, "", bytes);
    }

    /// Reads `CF_TEXT` up to the first NUL terminator.
    pub fn get_text(&self) -> Option<String> {
        let raw = self.get_format(CF_TEXT)?;
        let end = raw.iter().position(|&b| b == 0).unwrap_or(raw.len());
        Some(String::from_utf8_lossy(&raw[..end]).into_owned())
    }

    /// Sets `CF_UNICODETEXT` (null-terminated UTF-16LE).
    pub fn set_unicode_text(&mut self, text: &str) {
        let mut bytes = Vec::with_capacity((text.len() + 1) * 2);
        for unit in text.encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        bytes.extend_from_slice(&0u16.to_le_bytes());
        self.set_format(CF_UNICODETEXT, "", bytes);
    }

    /// Reads `CF_UNICODETEXT` up to the first NUL UTF-16 code unit.
    pub fn get_unicode_text(&self) -> Option<String> {
        let raw = self.get_format(CF_UNICODETEXT)?;
        let mut units = Vec::with_capacity(raw.len() / 2);
        for chunk in raw.chunks_exact(2) {
            let u = u16::from_le_bytes([chunk[0], chunk[1]]);
            if u == 0 {
                break;
            }
            units.push(u);
        }
        String::from_utf16(&units).ok()
    }

    /// Sets `CF_DIB` payload (BITMAPINFOHEADER + optional palette + pixel bits).
    pub fn set_dib(&mut self, dib: Vec<u8>) {
        self.set_format(CF_DIB, "", dib);
    }

    pub fn get_dib(&self) -> Option<&[u8]> {
        self.get_format(CF_DIB)
    }

    /// Sets `CF_HDROP` using a 20-byte `DROPFILES` header + double-NUL-terminated UTF-16LE path list.
    pub fn set_hdrop(&mut self, paths: &[&str]) {
        let mut bytes = Vec::new();
        // DROPFILES struct (20 bytes):
        bytes.extend_from_slice(&20u32.to_le_bytes()); // pFiles
        bytes.extend_from_slice(&0i32.to_le_bytes()); // pt.x
        bytes.extend_from_slice(&0i32.to_le_bytes()); // pt.y
        bytes.extend_from_slice(&0u32.to_le_bytes()); // fNC
        bytes.extend_from_slice(&1u32.to_le_bytes()); // fWide = TRUE
        for path in paths {
            for unit in path.encode_utf16() {
                bytes.extend_from_slice(&unit.to_le_bytes());
            }
            bytes.extend_from_slice(&0u16.to_le_bytes());
        }
        bytes.extend_from_slice(&0u16.to_le_bytes()); // terminating double NUL
        self.set_format(CF_HDROP, "", bytes);
    }

    /// Parses `CF_HDROP` (`DROPFILES` struct, supporting both wide UTF-16LE and ANSI lists).
    pub fn get_hdrop(&self) -> Option<Vec<String>> {
        let raw = self.get_format(CF_HDROP)?;
        if raw.len() < 20 {
            return None;
        }
        let p_files = u32::from_le_bytes(raw[0..4].try_into().ok()?) as usize;
        let f_wide = u32::from_le_bytes(raw[16..20].try_into().ok()?) != 0;
        if p_files > raw.len() {
            return None;
        }
        let payload = &raw[p_files..];
        let mut paths = Vec::new();
        if f_wide {
            let mut cur = Vec::new();
            for chunk in payload.chunks_exact(2) {
                let u = u16::from_le_bytes([chunk[0], chunk[1]]);
                if u == 0 {
                    if cur.is_empty() {
                        break;
                    }
                    paths.push(String::from_utf16_lossy(&cur));
                    cur.clear();
                } else {
                    cur.push(u);
                }
            }
        } else {
            let mut cur = Vec::new();
            for &b in payload {
                if b == 0 {
                    if cur.is_empty() {
                        break;
                    }
                    paths.push(String::from_utf8_lossy(&cur).into_owned());
                    cur.clear();
                } else {
                    cur.push(b);
                }
            }
        }
        Some(paths)
    }

    /// Serializes all clipboard formats to a binary `.CLP` file (`0xC350` or `0xC352`).
    pub fn encode_clp(&self, version: ClpFileVersion) -> Vec<u8> {
        let count = self.entries.len().min(u16::MAX as usize);
        let (magic, header_size) = match version {
            ClpFileVersion::Win31 => (CLP_MAGIC_WIN31, 89usize),
            ClpFileVersion::WinNt => (CLP_MAGIC_WINNT, 170usize),
        };
        let mut data_offset = 4usize + count * header_size;
        let total_data: usize = self.entries[..count].iter().map(|e| e.data.len()).sum();
        let mut out = Vec::with_capacity(data_offset + total_data);

        out.extend_from_slice(&magic.to_le_bytes());
        out.extend_from_slice(&(count as u16).to_le_bytes());

        for entry in &self.entries[..count] {
            let data_len = entry.data.len() as u32;
            match version {
                ClpFileVersion::Win31 => {
                    out.extend_from_slice(&(entry.format_id as u16).to_le_bytes());
                    out.extend_from_slice(&data_len.to_le_bytes());
                    out.extend_from_slice(&(data_offset as u32).to_le_bytes());
                    let mut name_buf = [0u8; 79];
                    let bytes = entry.name.as_bytes();
                    let n = bytes.len().min(78);
                    name_buf[..n].copy_from_slice(&bytes[..n]);
                    out.extend_from_slice(&name_buf);
                }
                ClpFileVersion::WinNt => {
                    out.extend_from_slice(&entry.format_id.to_le_bytes());
                    out.extend_from_slice(&data_len.to_le_bytes());
                    out.extend_from_slice(&(data_offset as u32).to_le_bytes());
                    let mut name_units = [0u16; 79];
                    for (dst, src) in name_units.iter_mut().take(78).zip(entry.name.encode_utf16())
                    {
                        *dst = src;
                    }
                    for u in name_units {
                        out.extend_from_slice(&u.to_le_bytes());
                    }
                }
            }
            data_offset += entry.data.len();
        }

        for entry in &self.entries[..count] {
            out.extend_from_slice(&entry.data);
        }

        out
    }

    /// Parses a binary `.CLP` file (`0xC350` Win 3.1 or `0xC352` Win NT).
    pub fn decode_clp(data: &[u8]) -> Result<Self, MediaToolError> {
        if data.len() < 4 {
            return Err(MediaToolError::TruncatedData);
        }
        let magic = read_u16_le(data, 0)?;
        let count = read_u16_le(data, 2)? as usize;

        let version = match magic {
            CLP_MAGIC_WIN31 => ClpFileVersion::Win31,
            CLP_MAGIC_WINNT => ClpFileVersion::WinNt,
            _ => return Err(MediaToolError::InvalidSignature("0xC350 or 0xC352")),
        };

        let header_size = match version {
            ClpFileVersion::Win31 => 89usize,
            ClpFileVersion::WinNt => 170usize,
        };
        let table_end = 4usize
            .checked_add(count.checked_mul(header_size).ok_or(MediaToolError::TruncatedData)?)
            .ok_or(MediaToolError::TruncatedData)?;
        if table_end > data.len() {
            return Err(MediaToolError::TruncatedData);
        }

        let mut entries = Vec::with_capacity(count);
        for i in 0..count {
            let off = 4 + i * header_size;
            let (format_id, data_len, data_offset, name) = match version {
                ClpFileVersion::Win31 => {
                    let fid = read_u16_le(data, off)? as u32;
                    let dlen = read_u32_le(data, off + 2)? as usize;
                    let doff = read_u32_le(data, off + 6)? as usize;
                    let raw_name = &data[off + 10..off + 89];
                    let end = raw_name.iter().position(|&b| b == 0).unwrap_or(raw_name.len());
                    let name = String::from_utf8_lossy(&raw_name[..end]).into_owned();
                    (fid, dlen, doff, name)
                }
                ClpFileVersion::WinNt => {
                    let fid = read_u32_le(data, off)?;
                    let dlen = read_u32_le(data, off + 4)? as usize;
                    let doff = read_u32_le(data, off + 8)? as usize;
                    let raw_name = &data[off + 12..off + 170];
                    let mut units = Vec::new();
                    for chunk in raw_name.chunks_exact(2) {
                        let u = u16::from_le_bytes([chunk[0], chunk[1]]);
                        if u == 0 {
                            break;
                        }
                        units.push(u);
                    }
                    let name =
                        String::from_utf16(&units).map_err(|_| MediaToolError::InvalidUtf16)?;
                    (fid, dlen, doff, name)
                }
            };

            let end = data_offset
                .checked_add(data_len)
                .ok_or(MediaToolError::CorruptOffset)?;
            if end > data.len() {
                return Err(MediaToolError::CorruptOffset);
            }
            entries.push(ClipFormatEntry {
                format_id,
                name,
                data: data[data_offset..end].to_vec(),
            });
        }

        Ok(Self { entries })
    }
}

// ============================================================================
// 3. CharmapEngine (charmap.exe)
// ============================================================================

/// Character set / font table supported by `CharmapEngine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CharmapCharset {
    Unicode,
    Windows1252,
    Symbol,
    Wingdings,
}

/// Single entry in the Character Map grid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CharEntry {
    pub codepoint: u32,
    pub character: char,
    pub name: String,
    pub keystroke: Option<String>,
    pub charset: CharmapCharset,
}

/// Windows-1252 high-byte (`0x80..=0x9F`) mapping to `(Unicode codepoint, name)`.
const WIN1252_80_9F: [(u8, u32, &str); 27] = [
    (0x80, 0x20AC, "EURO SIGN"),
    (0x82, 0x201A, "SINGLE LOW-9 QUOTATION MARK"),
    (0x83, 0x0192, "LATIN SMALL LETTER F WITH HOOK"),
    (0x84, 0x201E, "DOUBLE LOW-9 QUOTATION MARK"),
    (0x85, 0x2026, "HORIZONTAL ELLIPSIS"),
    (0x86, 0x2020, "DAGGER"),
    (0x87, 0x2021, "DOUBLE DAGGER"),
    (0x88, 0x02C6, "MODIFIER LETTER CIRCUMFLEX ACCENT"),
    (0x89, 0x2030, "PER MILLE SIGN"),
    (0x8A, 0x0160, "LATIN CAPITAL LETTER S WITH CARON"),
    (0x8B, 0x2039, "SINGLE LEFT-POINTING ANGLE QUOTATION MARK"),
    (0x8C, 0x0152, "LATIN CAPITAL LIGATURE OE"),
    (0x8E, 0x017D, "LATIN CAPITAL LETTER Z WITH CARON"),
    (0x91, 0x2018, "LEFT SINGLE QUOTATION MARK"),
    (0x92, 0x2019, "RIGHT SINGLE QUOTATION MARK"),
    (0x93, 0x201C, "LEFT DOUBLE QUOTATION MARK"),
    (0x94, 0x201D, "RIGHT DOUBLE QUOTATION MARK"),
    (0x95, 0x2022, "BULLET"),
    (0x96, 0x2013, "EN DASH"),
    (0x97, 0x2014, "EM DASH"),
    (0x98, 0x02DC, "SMALL TILDE"),
    (0x99, 0x2122, "TRADE MARK SIGN"),
    (0x9A, 0x0161, "LATIN SMALL LETTER S WITH CARON"),
    (0x9B, 0x203A, "SINGLE RIGHT-POINTING ANGLE QUOTATION MARK"),
    (0x9C, 0x0153, "LATIN SMALL LIGATURE OE"),
    (0x9E, 0x017E, "LATIN SMALL LETTER Z WITH CARON"),
    (0x9F, 0x0178, "LATIN CAPITAL LETTER Y WITH DIAERESIS"),
];

/// Curated classic Windows Symbol font glyphs `(font_code, unicode_cp, name)`.
const SYMBOL_TABLE: [(u8, u32, &str); 20] = [
    (0x41, 0x0391, "GREEK CAPITAL LETTER ALPHA"),
    (0x42, 0x0392, "GREEK CAPITAL LETTER BETA"),
    (0x44, 0x0394, "GREEK CAPITAL LETTER DELTA"),
    (0x50, 0x03A0, "GREEK CAPITAL LETTER PI"),
    (0x53, 0x03A3, "GREEK CAPITAL LETTER SIGMA"),
    (0x57, 0x03A9, "GREEK CAPITAL LETTER OMEGA"),
    (0x61, 0x03B1, "GREEK SMALL LETTER ALPHA"),
    (0x62, 0x03B2, "GREEK SMALL LETTER BETA"),
    (0x67, 0x03B3, "GREEK SMALL LETTER GAMMA"),
    (0x64, 0x03B4, "GREEK SMALL LETTER DELTA"),
    (0x6D, 0x03BC, "GREEK SMALL LETTER MU"),
    (0x70, 0x03C0, "GREEK SMALL LETTER PI"),
    (0x73, 0x03C3, "GREEK SMALL LETTER SIGMA"),
    (0x77, 0x03C9, "GREEK SMALL LETTER OMEGA"),
    (0xA5, 0x221E, "INFINITY"),
    (0xB1, 0x00B1, "PLUS-MINUS SIGN"),
    (0xB4, 0x00D7, "MULTIPLICATION SIGN"),
    (0xB8, 0x00F7, "DIVISION SIGN"),
    (0xB9, 0x2260, "NOT EQUAL TO"),
    (0xD6, 0x221A, "SQUARE ROOT"),
];

/// Curated classic Windows Wingdings font glyphs `(font_code, unicode_cp, name)`.
const WINGDINGS_TABLE: [(u8, u32, &str); 14] = [
    (0x22, 0x2702, "BLACK SCISSORS"),
    (0x28, 0x260E, "BLACK TELEPHONE"),
    (0x2A, 0x2709, "ENVELOPE"),
    (0x4A, 0x263A, "WHITE SMILING FACE"),
    (0x4C, 0x2639, "WHITE FROWNING FACE"),
    (0x4E, 0x2620, "SKULL AND CROSSBONES"),
    (0x51, 0x2708, "AIRPLANE"),
    (0x52, 0x263C, "WHITE SUN WITH RAYS"),
    (0x6C, 0x25CF, "BLACK CIRCLE"),
    (0x6E, 0x25A0, "BLACK SQUARE"),
    (0xAB, 0x2605, "BLACK STAR"),
    (0xE8, 0x2794, "HEAVY WIDE-HEADED RIGHTWARDS ARROW"),
    (0xFB, 0x2717, "BALLOT X"),
    (0xFC, 0x2713, "CHECK MARK"),
];

/// Windows Character Map engine (`charmap.exe`).
#[derive(Debug, Clone)]
pub struct CharmapEngine {
    pub active_charset: CharmapCharset,
    copy_buffer: String,
    selected: Option<CharEntry>,
}

impl Default for CharmapEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl CharmapEngine {
    pub fn new() -> Self {
        Self {
            active_charset: CharmapCharset::Windows1252,
            copy_buffer: String::new(),
            selected: None,
        }
    }

    pub fn copy_buffer(&self) -> &str {
        &self.copy_buffer
    }

    pub fn selected(&self) -> Option<&CharEntry> {
        self.selected.as_ref()
    }

    pub fn clear_buffer(&mut self) {
        self.copy_buffer.clear();
    }

    pub fn select_entry(&mut self, entry: CharEntry) {
        self.selected = Some(entry);
    }

    /// Appends the currently selected character to the "Characters to copy" buffer.
    pub fn append_selected_to_buffer(&mut self) -> bool {
        if let Some(entry) = &self.selected {
            self.copy_buffer.push(entry.character);
            true
        } else {
            false
        }
    }

    pub fn append_char_to_buffer(&mut self, ch: char) {
        self.copy_buffer.push(ch);
    }

    /// Returns the classic Windows `Alt+0xxx` keystroke hint for a Unicode codepoint if present in Windows-1252.
    pub fn keystroke_hint(codepoint: u32) -> Option<String> {
        if (0xA0..=0xFF).contains(&codepoint) {
            return Some(format!("Alt+0{codepoint}"));
        }
        for &(byte, cp, _) in &WIN1252_80_9F {
            if cp == codepoint {
                return Some(format!("Alt+0{byte}"));
            }
        }
        None
    }

    /// Returns all entries for the specified character set grid.
    pub fn grid_entries(&self, charset: CharmapCharset) -> Vec<CharEntry> {
        match charset {
            CharmapCharset::Windows1252 => {
                let mut out = Vec::with_capacity(220);
                for b in 0x20u8..=0x7E {
                    let cp = b as u32;
                    let ch = char::from(b);
                    out.push(CharEntry {
                        codepoint: cp,
                        character: ch,
                        name: describe_codepoint(cp),
                        keystroke: None,
                        charset,
                    });
                }
                for &(b, cp, name) in &WIN1252_80_9F {
                    if let Some(ch) = char::from_u32(cp) {
                        out.push(CharEntry {
                            codepoint: cp,
                            character: ch,
                            name: name.to_string(),
                            keystroke: Some(format!("Alt+0{b}")),
                            charset,
                        });
                    }
                }
                for b in 0xA0u8..=0xFF {
                    let cp = b as u32;
                    if let Some(ch) = char::from_u32(cp) {
                        out.push(CharEntry {
                            codepoint: cp,
                            character: ch,
                            name: describe_codepoint(cp),
                            keystroke: Some(format!("Alt+0{b}")),
                            charset,
                        });
                    }
                }
                out
            }
            CharmapCharset::Symbol => SYMBOL_TABLE
                .iter()
                .filter_map(|&(code, cp, name)| {
                    let ch = char::from_u32(cp)?;
                    Some(CharEntry {
                        codepoint: cp,
                        character: ch,
                        name: name.to_string(),
                        keystroke: Some(format!("Alt+0{code}")),
                        charset,
                    })
                })
                .collect(),
            CharmapCharset::Wingdings => WINGDINGS_TABLE
                .iter()
                .filter_map(|&(code, cp, name)| {
                    let ch = char::from_u32(cp)?;
                    Some(CharEntry {
                        codepoint: cp,
                        character: ch,
                        name: name.to_string(),
                        keystroke: Some(format!("Alt+0{code}")),
                        charset,
                    })
                })
                .collect(),
            CharmapCharset::Unicode => {
                let mut out = self.grid_entries(CharmapCharset::Windows1252);
                for e in &mut out {
                    e.charset = CharmapCharset::Unicode;
                }
                for &(_, cp, name) in SYMBOL_TABLE.iter().chain(WINGDINGS_TABLE.iter()) {
                    if !out.iter().any(|e| e.codepoint == cp)
                        && let Some(ch) = char::from_u32(cp)
                    {
                        out.push(CharEntry {
                            codepoint: cp,
                            character: ch,
                            name: name.to_string(),
                            keystroke: Self::keystroke_hint(cp),
                            charset: CharmapCharset::Unicode,
                        });
                    }
                }
                out.sort_by_key(|e| e.codepoint);
                out
            }
        }
    }

    /// Looks up a single Unicode codepoint in the active charset (or synthesizes a Unicode entry).
    pub fn lookup_codepoint(&self, codepoint: u32) -> Option<CharEntry> {
        let entries = self.grid_entries(self.active_charset);
        if let Some(found) = entries.into_iter().find(|e| e.codepoint == codepoint) {
            return Some(found);
        }
        let ch = char::from_u32(codepoint)?;
        Some(CharEntry {
            codepoint,
            character: ch,
            name: describe_codepoint(codepoint),
            keystroke: Self::keystroke_hint(codepoint),
            charset: CharmapCharset::Unicode,
        })
    }

    /// Searches the active charset by character name substring, hex codepoint (`U+00A9` / `00A9`), or direct character.
    pub fn search(&self, query: &str) -> Vec<CharEntry> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let upper = trimmed.to_ascii_uppercase();
        let hex_candidate = upper
            .strip_prefix("U+")
            .or_else(|| upper.strip_prefix("0X"))
            .unwrap_or(&upper);
        let parsed_cp = u32::from_str_radix(hex_candidate, 16).ok();
        let single_char = if trimmed.chars().count() == 1 {
            trimmed.chars().next()
        } else {
            None
        };

        self.grid_entries(self.active_charset)
            .into_iter()
            .filter(|e| {
                if let Some(ch) = single_char
                    && e.character == ch
                {
                    return true;
                }
                if let Some(cp) = parsed_cp
                    && e.codepoint == cp
                {
                    return true;
                }
                e.name.to_ascii_uppercase().contains(&upper)
            })
            .collect()
    }
}

fn describe_codepoint(cp: u32) -> String {
    match cp {
        0x0020 => "SPACE".to_string(),
        0x0021 => "EXCLAMATION MARK".to_string(),
        0x0024 => "DOLLAR SIGN".to_string(),
        0x0025 => "PERCENT SIGN".to_string(),
        0x0026 => "AMPERSAND".to_string(),
        0x0040 => "COMMERCIAL AT".to_string(),
        0x0030..=0x0039 => format!("DIGIT {}", char::from_u32(cp).unwrap_or('?')),
        0x0041..=0x005A => format!("LATIN CAPITAL LETTER {}", char::from_u32(cp).unwrap_or('?')),
        0x0061..=0x007A => format!(
            "LATIN SMALL LETTER {}",
            char::from_u32(cp)
                .unwrap_or('?')
                .to_ascii_uppercase()
        ),
        0x00A0 => "NO-BREAK SPACE".to_string(),
        0x00A2 => "CENT SIGN".to_string(),
        0x00A3 => "POUND SIGN".to_string(),
        0x00A5 => "YEN SIGN".to_string(),
        0x00A7 => "SECTION SIGN".to_string(),
        0x00A9 => "COPYRIGHT SIGN".to_string(),
        0x00AE => "REGISTERED SIGN".to_string(),
        0x00B0 => "DEGREE SIGN".to_string(),
        0x00B1 => "PLUS-MINUS SIGN".to_string(),
        0x00B5 => "MICRO SIGN".to_string(),
        0x00B6 => "PILCROW SIGN".to_string(),
        0x00B7 => "MIDDLE DOT".to_string(),
        0x00BC => "VULGAR FRACTION ONE QUARTER".to_string(),
        0x00BD => "VULGAR FRACTION ONE HALF".to_string(),
        0x00BE => "VULGAR FRACTION THREE QUARTERS".to_string(),
        0x00D7 => "MULTIPLICATION SIGN".to_string(),
        0x00F7 => "DIVISION SIGN".to_string(),
        _ => {
            for &(_, wcp, name) in &WIN1252_80_9F {
                if wcp == cp {
                    return name.to_string();
                }
            }
            for &(_, scp, name) in SYMBOL_TABLE.iter().chain(WINGDINGS_TABLE.iter()) {
                if scp == cp {
                    return name.to_string();
                }
            }
            format!("UNICODE CHARACTER U+{cp:04X}")
        }
    }
}

// ============================================================================
// 4. CardfileEngine (cardfile.exe)
// ============================================================================

/// Windows 3.1 Cardfile `.CRD` binary format variant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CrdFormat {
    /// Classic Windows 3.0/3.1 Cardfile (`MGC` header).
    Mgc,
    /// OLE-capable Windows 3.1 Cardfile (`RRG` header with 4-byte object ID field).
    Rrg,
}

/// Single index card in a Windows Cardfile deck.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Card {
    /// Index line (maximum 40 characters in `.CRD` binary format).
    pub index_line: String,
    /// Card body text.
    pub body: String,
    /// Card flags byte (0x00 for normal cards).
    pub flags: u8,
}

/// Windows 3.1 Cardfile engine (`cardfile.exe`).
#[derive(Debug, Clone, Default)]
pub struct CardfileEngine {
    cards: Vec<Card>,
    last_object_id: u32,
}

impl CardfileEngine {
    pub fn new() -> Self {
        Self {
            cards: Vec::new(),
            last_object_id: 0,
        }
    }

    pub fn cards(&self) -> &[Card] {
        &self.cards
    }

    pub fn len(&self) -> usize {
        self.cards.len()
    }

    pub fn is_empty(&self) -> bool {
        self.cards.is_empty()
    }

    /// Adds a card and sorts the deck alphabetically by index line (case-insensitive).
    /// Returns the sorted index of the newly inserted card.
    pub fn add_card(&mut self, index_line: impl Into<String>, body: impl Into<String>) -> usize {
        let mut idx_str = index_line.into();
        if idx_str.len() > 40 {
            idx_str.truncate(40);
        }
        let card = Card {
            index_line: idx_str,
            body: body.into(),
            flags: 0,
        };
        let key = card.index_line.to_ascii_lowercase();
        let pos = self
            .cards
            .iter()
            .position(|c| c.index_line.to_ascii_lowercase() > key)
            .unwrap_or(self.cards.len());
        self.cards.insert(pos, card);
        pos
    }

    /// Duplicates the card at `idx`, keeping the deck sorted. Returns the new card's index.
    pub fn duplicate_card(&mut self, idx: usize) -> Option<usize> {
        let copy = self.cards.get(idx)?.clone();
        Some(self.add_card(copy.index_line, copy.body))
    }

    /// Deletes and returns the card at `idx`.
    pub fn delete_card(&mut self, idx: usize) -> Option<Card> {
        if idx < self.cards.len() {
            Some(self.cards.remove(idx))
        } else {
            None
        }
    }

    /// Updates a card and re-sorts the deck alphabetically.
    pub fn edit_card(
        &mut self,
        idx: usize,
        new_index_line: impl Into<String>,
        new_body: impl Into<String>,
    ) -> Option<usize> {
        if idx >= self.cards.len() {
            return None;
        }
        self.cards.remove(idx);
        Some(self.add_card(new_index_line, new_body))
    }

    /// Sorts all cards alphabetically by index line (case-insensitive).
    pub fn sort_cards(&mut self) {
        self.cards
            .sort_by(|a, b| a.index_line.to_ascii_lowercase().cmp(&b.index_line.to_ascii_lowercase()));
    }

    /// Searches index lines and bodies case-insensitively starting at `start_idx` with wrap-around.
    pub fn find(&self, query: &str, start_idx: usize) -> Option<usize> {
        if self.cards.is_empty() || query.is_empty() {
            return None;
        }
        let needle = query.to_ascii_lowercase();
        let n = self.cards.len();
        let start = start_idx % n;
        for step in 0..n {
            let i = (start + step) % n;
            let card = &self.cards[i];
            if card.index_line.to_ascii_lowercase().contains(&needle)
                || card.body.to_ascii_lowercase().contains(&needle)
            {
                return Some(i);
            }
        }
        None
    }

    /// Classic Cardfile Autodial (`F5`): extracts the first phone number from a card's index or body.
    pub fn autodial(&self, idx: usize) -> Option<String> {
        let card = self.cards.get(idx)?;
        extract_phone_number(&card.index_line).or_else(|| extract_phone_number(&card.body))
    }

    /// Encodes the deck into the authentic Windows 3.1 `.CRD` (`MGC` or `RRG`) binary format.
    pub fn encode_crd(&self, format: CrdFormat) -> Vec<u8> {
        let count = self.cards.len().min(u16::MAX as usize);
        let header_len = match format {
            CrdFormat::Mgc => 3 + 2,
            CrdFormat::Rrg => 3 + 4 + 2,
        };
        let index_entry_len = 52usize;
        let data_start = header_len + count * index_entry_len;

        let mut offsets = Vec::with_capacity(count);
        let mut cursor = data_start;
        for card in &self.cards[..count] {
            offsets.push(cursor as u32);
            // 2 bytes graphic/OLE flag (0) + 2 bytes text_len + body bytes
            let text_len = card.body.len().min(u16::MAX as usize);
            cursor += 2 + 2 + text_len;
        }

        let mut out = Vec::with_capacity(cursor);
        match format {
            CrdFormat::Mgc => {
                out.extend_from_slice(b"MGC");
            }
            CrdFormat::Rrg => {
                out.extend_from_slice(b"RRG");
                out.extend_from_slice(&self.last_object_id.to_le_bytes());
            }
        }
        out.extend_from_slice(&(count as u16).to_le_bytes());

        // 52-byte index entries: 6 reserved + 4 offset + 1 flags + 41 NUL-terminated index text
        for (i, card) in self.cards[..count].iter().enumerate() {
            out.extend_from_slice(&[0u8; 6]);
            out.extend_from_slice(&offsets[i].to_le_bytes());
            out.push(card.flags);
            let mut idx_buf = [0u8; 41];
            let bytes = card.index_line.as_bytes();
            let n = bytes.len().min(40);
            idx_buf[..n].copy_from_slice(&bytes[..n]);
            out.extend_from_slice(&idx_buf);
        }

        // Card data blocks
        for card in &self.cards[..count] {
            out.extend_from_slice(&0u16.to_le_bytes()); // no embedded bitmap / OLE object
            let bytes = card.body.as_bytes();
            let text_len = bytes.len().min(u16::MAX as usize);
            out.extend_from_slice(&(text_len as u16).to_le_bytes());
            out.extend_from_slice(&bytes[..text_len]);
        }

        out
    }

    /// Parses a Windows 3.1 `.CRD` (`MGC` or `RRG`) binary file.
    pub fn decode_crd(data: &[u8]) -> Result<Self, MediaToolError> {
        if data.len() < 5 {
            return Err(MediaToolError::TruncatedData);
        }
        let magic = &data[0..3];
        let (format, last_object_id, count_off) = if magic == b"MGC" {
            (CrdFormat::Mgc, 0u32, 3usize)
        } else if magic == b"RRG" {
            if data.len() < 9 {
                return Err(MediaToolError::TruncatedData);
            }
            (CrdFormat::Rrg, read_u32_le(data, 3)?, 7usize)
        } else {
            return Err(MediaToolError::InvalidSignature("MGC or RRG"));
        };

        let count = read_u16_le(data, count_off)? as usize;
        let table_start = count_off + 2;
        let index_entry_len = 52usize;
        let table_end = table_start
            .checked_add(
                count
                    .checked_mul(index_entry_len)
                    .ok_or(MediaToolError::TruncatedData)?,
            )
            .ok_or(MediaToolError::TruncatedData)?;
        if table_end > data.len() {
            return Err(MediaToolError::TruncatedData);
        }

        let mut cards = Vec::with_capacity(count);
        for i in 0..count {
            let off = table_start + i * index_entry_len;
            let data_offset = read_u32_le(data, off + 6)? as usize;
            let flags = data[off + 10];
            let raw_idx = &data[off + 11..off + 52];
            let end = raw_idx.iter().position(|&b| b == 0).unwrap_or(raw_idx.len());
            let index_line = String::from_utf8_lossy(&raw_idx[..end]).into_owned();

            if data_offset + 4 > data.len() {
                return Err(MediaToolError::CorruptOffset);
            }
            let obj_len = read_u16_le(data, data_offset)? as usize;
            let text_len_off = match format {
                CrdFormat::Mgc => {
                    if obj_len == 0 {
                        data_offset + 2
                    } else {
                        // In MGC, non-zero bitmap length is followed by 8 bytes of rect/meta + obj_len bytes.
                        data_offset
                            .checked_add(2 + 8 + obj_len)
                            .ok_or(MediaToolError::CorruptOffset)?
                    }
                }
                CrdFormat::Rrg => {
                    if obj_len == 0 {
                        data_offset + 2
                    } else {
                        return Err(MediaToolError::UnsupportedFormat(
                            "embedded OLE object in RRG card is not supported".to_string(),
                        ));
                    }
                }
            };

            let text_len = read_u16_le(data, text_len_off)? as usize;
            let text_start = text_len_off + 2;
            let text_end = text_start
                .checked_add(text_len)
                .ok_or(MediaToolError::CorruptOffset)?;
            if text_end > data.len() {
                return Err(MediaToolError::TruncatedData);
            }
            let body = String::from_utf8_lossy(&data[text_start..text_end]).into_owned();

            cards.push(Card {
                index_line,
                body,
                flags,
            });
        }

        Ok(Self {
            cards,
            last_object_id,
        })
    }
}

fn extract_phone_number(text: &str) -> Option<String> {
    let mut best = String::new();
    let mut digit_count = 0usize;

    for ch in text.chars() {
        if ch.is_ascii_digit() {
            best.push(ch);
            digit_count += 1;
        } else if matches!(ch, '(' | '+') && best.is_empty() {
            best.push(ch);
        } else if matches!(ch, '-' | '(' | ')' | '+' | ' ') && !best.is_empty() {
            best.push(ch);
        } else {
            if digit_count >= 4 {
                return Some(best.trim().to_string());
            }
            best.clear();
            digit_count = 0;
        }
    }

    if digit_count >= 4 {
        Some(best.trim().to_string())
    } else {
        None
    }
}

// ============================================================================
// 5. Interactive Sound Recorder UI (`sndrec32.exe`) with Live Waveform & Scrub
// ============================================================================

pub const SNDREC_WM_KEYDOWN: u32 = 0x0100;
pub const SNDREC_WM_TIMER: u32 = 0x0113;
pub const SNDREC_WM_MOUSEMOVE: u32 = 0x0200;
pub const SNDREC_WM_LBUTTONDOWN: u32 = 0x0201;
pub const SNDREC_WM_LBUTTONUP: u32 = 0x0202;

pub const SNDREC_VK_SPACE: u32 = 0x20;
pub const SNDREC_VK_END: u32 = 0x23;
pub const SNDREC_VK_HOME: u32 = 0x24;
pub const SNDREC_VK_LEFT: u32 = 0x25;
pub const SNDREC_VK_RIGHT: u32 = 0x27;
pub const SNDREC_VK_R: u32 = 0x52;

/// Transport state machine for `SoundRecorderWindow`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SoundRecorderTransport {
    Stopped,
    Recording,
    Playing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SoundRecorderRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl SoundRecorderRect {
    pub const fn new(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self { x, y, w, h }
    }

    pub const fn contains(self, px: i32, py: i32) -> bool {
        px >= self.x && py >= self.y && px < self.x + self.w && py < self.y + self.h
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SoundRecorderLayout {
    pub pos_box: SoundRecorderRect,
    pub wave_box: SoundRecorderRect,
    pub len_box: SoundRecorderRect,
    pub scrub_track: SoundRecorderRect,
    pub btn_seek_start: SoundRecorderRect,
    pub btn_seek_end: SoundRecorderRect,
    pub btn_play: SoundRecorderRect,
    pub btn_stop: SoundRecorderRect,
    pub btn_record: SoundRecorderRect,
}

/// Interactive Windows Sound Recorder (`sndrec32.exe`) window controller and RGBA32 renderer.
#[derive(Debug, Clone)]
pub struct SoundRecorderWindow {
    pub engine: SoundRecorderEngine,
    pub transport: SoundRecorderTransport,
    pub document_name: String,
    pub width: u32,
    pub height: u32,
    pub dragging_scrub: bool,
    record_phase: u64,
}

impl Default for SoundRecorderWindow {
    fn default() -> Self {
        Self::new()
    }
}

impl SoundRecorderWindow {
    pub fn new() -> Self {
        let engine = SoundRecorderEngine::new(WaveFormat::pcm_22khz_8bit_mono())
            .expect("valid default 22kHz mono format");
        Self {
            engine,
            transport: SoundRecorderTransport::Stopped,
            document_name: "Sound".to_string(),
            width: 360,
            height: 180,
            dragging_scrub: false,
            record_phase: 0,
        }
    }

    pub fn compute_layout(width: u32, height: u32) -> SoundRecorderLayout {
        let w = (width as i32).max(260);
        let h = (height as i32).max(140);
        let top = 26;
        let side_w = 86;
        let box_h = 54;
        let wave_x = 10 + side_w + 8;
        let wave_w = (w - 20 - side_w * 2 - 16).max(60);

        let pos_box = SoundRecorderRect::new(10, top, side_w, box_h);
        let wave_box = SoundRecorderRect::new(wave_x, top, wave_w, box_h);
        let len_box = SoundRecorderRect::new(w - 10 - side_w, top, side_w, box_h);

        let scrub_y = top + box_h + 12;
        let scrub_track = SoundRecorderRect::new(12, scrub_y, (w - 24).max(80), 22);

        let btn_y = (h - 38).max(scrub_y + 28);
        let gap = 6;
        let btn_w = ((w - 24 - gap * 4) / 5).max(36);
        let btn_h = 26;
        let bx = |i: i32| 12 + i * (btn_w + gap);

        SoundRecorderLayout {
            pos_box,
            wave_box,
            len_box,
            scrub_track,
            btn_seek_start: SoundRecorderRect::new(bx(0), btn_y, btn_w, btn_h),
            btn_seek_end: SoundRecorderRect::new(bx(1), btn_y, btn_w, btn_h),
            btn_play: SoundRecorderRect::new(bx(2), btn_y, btn_w, btn_h),
            btn_stop: SoundRecorderRect::new(bx(3), btn_y, btn_w, btn_h),
            btn_record: SoundRecorderRect::new(bx(4), btn_y, btn_w, btn_h),
        }
    }

    pub fn start_recording(&mut self) {
        self.transport = SoundRecorderTransport::Recording;
        self.engine.stop();
        // Seed an immediate initial burst so the waveform and duration update right away
        self.tick_ms(100);
    }

    pub fn start_playback(&mut self) -> bool {
        if self.engine.frame_count() == 0 {
            return false;
        }
        if self.engine.cursor_frame() >= self.engine.frame_count() {
            self.engine.seek(0);
        }
        self.engine.play();
        self.transport = if self.engine.is_playing() {
            SoundRecorderTransport::Playing
        } else {
            SoundRecorderTransport::Stopped
        };
        self.transport == SoundRecorderTransport::Playing
    }

    pub fn stop(&mut self) {
        self.engine.stop();
        self.transport = SoundRecorderTransport::Stopped;
        self.dragging_scrub = false;
    }

    pub fn seek_start(&mut self) {
        self.stop();
        self.engine.seek(0);
    }

    pub fn seek_end(&mut self) {
        self.stop();
        self.engine.seek(self.engine.frame_count());
    }

    /// Advances recording or playback by `elapsed_ms` milliseconds.
    pub fn tick_ms(&mut self, elapsed_ms: u32) {
        let frames = ((self.engine.format().sample_rate as u64 * elapsed_ms as u64) / 1000)
            .max(1) as usize;
        match self.transport {
            SoundRecorderTransport::Recording => {
                let ch = self.engine.channels();
                let mut pcm = Vec::with_capacity(frames * ch);
                for _ in 0..frames {
                    let phase = self.record_phase as f32 * 0.09;
                    let env = 0.55 + 0.45 * (self.record_phase as f32 * 0.008).sin().abs();
                    let sample = ((phase.sin() * 0.7 + (phase * 2.3).sin() * 0.3)
                        * env
                        * 20_000.0) as i16;
                    for _ in 0..ch {
                        pcm.push(sample);
                    }
                    self.record_phase = self.record_phase.wrapping_add(1);
                }
                self.engine.record_samples(&pcm);
            }
            SoundRecorderTransport::Playing => {
                let _ = self.engine.advance_playback(frames);
                if !self.engine.is_playing() {
                    self.transport = SoundRecorderTransport::Stopped;
                }
            }
            SoundRecorderTransport::Stopped => {}
        }
    }

    fn scrub_to_x(&mut self, px: i32, track: SoundRecorderRect) -> bool {
        let total = self.engine.frame_count();
        if total == 0 || track.w <= 1 {
            return false;
        }
        let rel = (px - track.x).clamp(0, track.w - 1) as usize;
        let target = (rel * total) / (track.w - 1) as usize;
        self.engine.seek(target);
        true
    }

    pub fn dispatch_message(&mut self, msg: u32, wparam: u32, lparam: u32) -> bool {
        let lay = Self::compute_layout(self.width, self.height);
        match msg {
            SNDREC_WM_LBUTTONDOWN => {
                let px = (lparam & 0xFFFF) as i16 as i32;
                let py = ((lparam >> 16) & 0xFFFF) as i16 as i32;
                if lay.btn_seek_start.contains(px, py) {
                    self.seek_start();
                    return true;
                }
                if lay.btn_seek_end.contains(px, py) {
                    self.seek_end();
                    return true;
                }
                if lay.btn_play.contains(px, py) {
                    return self.start_playback();
                }
                if lay.btn_stop.contains(px, py) {
                    self.stop();
                    return true;
                }
                if lay.btn_record.contains(px, py) {
                    self.start_recording();
                    return true;
                }
                if lay.scrub_track.contains(px, py) || lay.wave_box.contains(px, py) {
                    self.dragging_scrub = true;
                    let target_rect = if lay.wave_box.contains(px, py) {
                        lay.wave_box
                    } else {
                        lay.scrub_track
                    };
                    return self.scrub_to_x(px, target_rect);
                }
                false
            }
            SNDREC_WM_MOUSEMOVE => {
                if !self.dragging_scrub {
                    return false;
                }
                let px = (lparam & 0xFFFF) as i16 as i32;
                self.scrub_to_x(px, lay.scrub_track)
            }
            SNDREC_WM_LBUTTONUP => {
                let was_dragging = self.dragging_scrub;
                self.dragging_scrub = false;
                was_dragging
            }
            SNDREC_WM_KEYDOWN => {
                let vk = wparam & 0xFFFF;
                match vk {
                    SNDREC_VK_SPACE => {
                        if self.transport == SoundRecorderTransport::Stopped {
                            self.start_playback()
                        } else {
                            self.stop();
                            true
                        }
                    }
                    SNDREC_VK_R => {
                        self.start_recording();
                        true
                    }
                    SNDREC_VK_HOME => {
                        self.seek_start();
                        true
                    }
                    SNDREC_VK_END => {
                        self.seek_end();
                        true
                    }
                    SNDREC_VK_LEFT => {
                        let step = (self.engine.format().sample_rate as usize / 10).max(1);
                        self.engine.seek(self.engine.cursor_frame().saturating_sub(step));
                        true
                    }
                    SNDREC_VK_RIGHT => {
                        let step = (self.engine.format().sample_rate as usize / 10).max(1);
                        self.engine.seek(self.engine.cursor_frame().saturating_add(step));
                        true
                    }
                    _ => false,
                }
            }
            SNDREC_WM_TIMER => {
                let ms = wparam.max(50);
                self.tick_ms(ms);
                true
            }
            _ => false,
        }
    }

    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width as usize;
        let h = height as usize;
        let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
        if w == 0 || h == 0 {
            return buf;
        }

        let face = [0xD4, 0xD0, 0xC8, 0xFF];
        let dark = [0x80, 0x80, 0x80, 0xFF];
        let light = [0xFF, 0xFF, 0xFF, 0xFF];
        let black = [0x00, 0x00, 0x00, 0xFF];
        let green = [0x00, 0xFF, 0x00, 0xFF];
        let red = [0xD8, 0x20, 0x20, 0xFF];

        sndrec_fill_rect(&mut buf, w, h, SoundRecorderRect::new(0, 0, width as i32, height as i32), face);

        // Classic Win32 menu bar
        sndrec_fill_rect(&mut buf, w, h, SoundRecorderRect::new(0, 0, width as i32, 20), face);
        sndrec_fill_rect(&mut buf, w, h, SoundRecorderRect::new(0, 19, width as i32, 1), dark);
        draw_text_rgba32(
            &mut buf,
            w,
            8,
            4,
            "File   Edit   Effects   Help",
            black,
            TextStyle::regular(11.0),
            width as i32 - 8,
        );

        let lay = Self::compute_layout(width, height);

        // Position box
        sndrec_sunken_box(&mut buf, w, h, lay.pos_box, face, dark, light);
        draw_text_rgba32(
            &mut buf,
            w,
            lay.pos_box.x + 8,
            lay.pos_box.y + 8,
            "Position:",
            black,
            TextStyle::regular(11.0),
            lay.pos_box.x + lay.pos_box.w - 4,
        );
        let pos_str = format!("{:.2} sec.", self.engine.position_ms() as f64 / 1000.0);
        draw_text_rgba32(
            &mut buf,
            w,
            lay.pos_box.x + 8,
            lay.pos_box.y + 26,
            &pos_str,
            black,
            TextStyle::bold(11.0),
            lay.pos_box.x + lay.pos_box.w - 4,
        );

        // Length box
        sndrec_sunken_box(&mut buf, w, h, lay.len_box, face, dark, light);
        draw_text_rgba32(
            &mut buf,
            w,
            lay.len_box.x + 8,
            lay.len_box.y + 8,
            "Length:",
            black,
            TextStyle::regular(11.0),
            lay.len_box.x + lay.len_box.w - 4,
        );
        let len_str = format!("{:.2} sec.", self.engine.duration_ms() as f64 / 1000.0);
        draw_text_rgba32(
            &mut buf,
            w,
            lay.len_box.x + 8,
            lay.len_box.y + 26,
            &len_str,
            black,
            TextStyle::bold(11.0),
            lay.len_box.x + lay.len_box.w - 4,
        );

        // Green oscilloscope waveform display
        sndrec_sunken_box(&mut buf, w, h, lay.wave_box, black, dark, light);
        let mid_y = lay.wave_box.y + lay.wave_box.h / 2;
        sndrec_fill_rect(
            &mut buf,
            w,
            h,
            SoundRecorderRect::new(lay.wave_box.x + 2, mid_y, (lay.wave_box.w - 4).max(0), 1),
            [0x00, 0x55, 0x00, 0xFF],
        );
        let total_frames = self.engine.frame_count();
        let ch = self.engine.channels();
        let samples = self.engine.samples();
        let inner_w = (lay.wave_box.w - 4).max(1);
        let half_amp = ((lay.wave_box.h - 8) / 2).max(4);
        if total_frames > 0 {
            for dx in 0..inner_w {
                let frame_idx = (dx as usize * total_frames) / inner_w as usize;
                let s = samples.get(frame_idx * ch).copied().unwrap_or(0) as i32;
                let offset = (s * half_amp) / i16::MAX as i32;
                let y_top = (mid_y - offset.abs()).max(lay.wave_box.y + 2);
                let bar_h = (offset.abs() * 2).max(1);
                sndrec_fill_rect(
                    &mut buf,
                    w,
                    h,
                    SoundRecorderRect::new(lay.wave_box.x + 2 + dx, y_top, 1, bar_h),
                    green,
                );
            }
            // Live playhead cursor inside oscilloscope
            let cursor_dx = ((self.engine.cursor_frame() as i64 * (inner_w - 1) as i64)
                / total_frames.max(1) as i64) as i32;
            sndrec_fill_rect(
                &mut buf,
                w,
                h,
                SoundRecorderRect::new(
                    lay.wave_box.x + 2 + cursor_dx.clamp(0, inner_w - 1),
                    lay.wave_box.y + 2,
                    2,
                    (lay.wave_box.h - 4).max(1),
                ),
                [0xFF, 0xFF, 0x00, 0xFF],
            );
        }

        // Interactive scrub trackbar
        let groove = SoundRecorderRect::new(
            lay.scrub_track.x + 4,
            lay.scrub_track.y + lay.scrub_track.h / 2 - 2,
            (lay.scrub_track.w - 8).max(10),
            4,
        );
        sndrec_sunken_box(&mut buf, w, h, groove, [0xB8, 0xB4, 0xAC, 0xFF], dark, light);
        let thumb_w = 12;
        let thumb_range = (groove.w - thumb_w).max(0);
        let thumb_off = if total_frames > 0 {
            ((self.engine.cursor_frame() as i64 * thumb_range as i64) / total_frames as i64) as i32
        } else {
            0
        };
        let thumb = SoundRecorderRect::new(
            groove.x + thumb_off.clamp(0, thumb_range),
            lay.scrub_track.y + 2,
            thumb_w,
            (lay.scrub_track.h - 4).max(12),
        );
        sndrec_raised_box(&mut buf, w, h, thumb, face, light, dark);

        // Five transport buttons
        let buttons = [
            (lay.btn_seek_start, "|<", false, false),
            (lay.btn_seek_end, ">|", false, false),
            (
                lay.btn_play,
                "Play",
                self.transport == SoundRecorderTransport::Playing,
                false,
            ),
            (
                lay.btn_stop,
                "Stop",
                self.transport == SoundRecorderTransport::Stopped,
                false,
            ),
            (
                lay.btn_record,
                "Rec",
                self.transport == SoundRecorderTransport::Recording,
                true,
            ),
        ];
        for (rect, label, active, is_rec) in buttons {
            let bg = if active {
                [0xE6, 0xE2, 0xDA, 0xFF]
            } else {
                face
            };
            if active {
                sndrec_sunken_box(&mut buf, w, h, rect, bg, dark, light);
            } else {
                sndrec_raised_box(&mut buf, w, h, rect, bg, light, dark);
            }
            let style = TextStyle::regular(11.0);
            let tw = measure_text_px(label, style);
            let tx = rect.x + ((rect.w - tw) / 2).max(4);
            let ty = rect.y + ((rect.h - 11) / 2).max(2);
            let fg = if is_rec { red } else { black };
            draw_text_rgba32(&mut buf, w, tx, ty, label, fg, style, rect.x + rect.w - 3);
        }

        buf
    }
}

fn sndrec_fill_rect(buf: &mut [u8], w: usize, h: usize, r: SoundRecorderRect, color: [u8; 4]) {
    let x0 = r.x.max(0) as usize;
    let y0 = r.y.max(0) as usize;
    let x1 = (r.x + r.w).max(0).min(w as i32) as usize;
    let y1 = (r.y + r.h).max(0).min(h as i32) as usize;
    for y in y0..y1 {
        let row = y * w * 4;
        for x in x0..x1 {
            let idx = row + x * 4;
            buf[idx..idx + 4].copy_from_slice(&color);
        }
    }
}

fn sndrec_sunken_box(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: SoundRecorderRect,
    fill: [u8; 4],
    dark: [u8; 4],
    light: [u8; 4],
) {
    sndrec_fill_rect(buf, w, h, r, fill);
    sndrec_fill_rect(buf, w, h, SoundRecorderRect::new(r.x, r.y, r.w, 1), dark);
    sndrec_fill_rect(buf, w, h, SoundRecorderRect::new(r.x, r.y, 1, r.h), dark);
    sndrec_fill_rect(
        buf,
        w,
        h,
        SoundRecorderRect::new(r.x, r.y + r.h - 1, r.w, 1),
        light,
    );
    sndrec_fill_rect(
        buf,
        w,
        h,
        SoundRecorderRect::new(r.x + r.w - 1, r.y, 1, r.h),
        light,
    );
}

fn sndrec_raised_box(
    buf: &mut [u8],
    w: usize,
    h: usize,
    r: SoundRecorderRect,
    fill: [u8; 4],
    light: [u8; 4],
    dark: [u8; 4],
) {
    sndrec_sunken_box(buf, w, h, r, fill, light, dark);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sound_recorder_window_record_stop_play_scrub_and_host_truetype_render() {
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

        let mut win = SoundRecorderWindow::new();
        let lay = SoundRecorderWindow::compute_layout(win.width, win.height);
        let click_center = |w: &mut SoundRecorderWindow, r: SoundRecorderRect| -> bool {
            let x = (r.x + r.w / 2) as u32;
            let y = (r.y + r.h / 2) as u32;
            w.dispatch_message(SNDREC_WM_LBUTTONDOWN, 1, (y << 16) | (x & 0xFFFF))
        };

        let frame_idle = win.render_rgba32(win.width, win.height);

        // Click Record -> transitions to Recording and captures live PCM waveform
        assert!(click_center(&mut win, lay.btn_record));
        assert_eq!(win.transport, SoundRecorderTransport::Recording);
        assert!(win.dispatch_message(SNDREC_WM_TIMER, 400, 0));
        assert!(win.engine.duration_ms() >= 400);
        let frame_recorded = win.render_rgba32(win.width, win.height);
        assert_ne!(frame_idle, frame_recorded);

        // Click Stop -> transitions to Stopped
        assert!(click_center(&mut win, lay.btn_stop));
        assert_eq!(win.transport, SoundRecorderTransport::Stopped);

        // Scrub to ~25% via mouse click + drag on scrub trackbar
        let scrub_x = (lay.scrub_track.x + lay.scrub_track.w / 4) as u32;
        let scrub_y = (lay.scrub_track.y + lay.scrub_track.h / 2) as u32;
        assert!(win.dispatch_message(
            SNDREC_WM_LBUTTONDOWN,
            1,
            (scrub_y << 16) | (scrub_x & 0xFFFF)
        ));
        let pos_quarter = win.engine.cursor_frame();
        assert!(pos_quarter > 0 && pos_quarter < win.engine.frame_count());
        let drag_x = (lay.scrub_track.x + (lay.scrub_track.w * 3) / 4) as u32;
        assert!(win.dispatch_message(
            SNDREC_WM_MOUSEMOVE,
            1,
            (scrub_y << 16) | (drag_x & 0xFFFF)
        ));
        assert!(win.engine.cursor_frame() > pos_quarter);
        assert!(win.dispatch_message(SNDREC_WM_LBUTTONUP, 0, (scrub_y << 16) | (drag_x & 0xFFFF)));
        let frame_scrubbed = win.render_rgba32(win.width, win.height);
        assert_ne!(frame_recorded, frame_scrubbed);

        // Seek Start via keyboard Home, then Play via Space and advance playback via timer
        assert!(win.dispatch_message(SNDREC_WM_KEYDOWN, SNDREC_VK_HOME, 0));
        assert_eq!(win.engine.cursor_frame(), 0);
        assert!(win.dispatch_message(SNDREC_WM_KEYDOWN, SNDREC_VK_SPACE, 0));
        assert_eq!(win.transport, SoundRecorderTransport::Playing);
        assert!(win.dispatch_message(SNDREC_WM_TIMER, 150, 0));
        assert!(win.engine.cursor_frame() > 0);
        let frame_playing = win.render_rgba32(win.width, win.height);
        assert_ne!(frame_scrubbed, frame_playing);

        // Stop via Space
        assert!(win.dispatch_message(SNDREC_WM_KEYDOWN, SNDREC_VK_SPACE, 0));
        assert_eq!(win.transport, SoundRecorderTransport::Stopped);

        // Verify host TrueType text renderer is invoked
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = win.render_rgba32(win.width, win.height);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
