//! Media Foundation Source Reader (`mfreadwrite.dll`) and Enhanced Video
//! Renderer presenter (`evr.dll`).
//!
//! Zero external crate dependencies; compiles cleanly on both `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::VecDeque;
use std::fmt;

/// Media Foundation reference time uses 100-nanosecond ticks.
pub const MF_UNITS_PER_SECOND: i64 = 10_000_000;

pub const MF_SOURCE_READER_FIRST_VIDEO_STREAM: u32 = 0xFFFF_FFFC;
pub const MF_SOURCE_READER_FIRST_AUDIO_STREAM: u32 = 0xFFFF_FFFD;

pub const MF_SOURCE_READERF_ERROR: u32 = 0x0000_0001;
pub const MF_SOURCE_READERF_ENDOFSTREAM: u32 = 0x0000_0002;
pub const MF_SOURCE_READERF_NEWSTREAM: u32 = 0x0000_0004;
pub const MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED: u32 = 0x0000_0020;
pub const MF_SOURCE_READERF_STREAMTICK: u32 = 0x0000_0100;
pub const MF_SOURCE_READERF_DISCONTINUITY: u32 = 0x0000_0200;

// ============================================================================
// Pixel formats & Color space conversion (`evr.dll`)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EvrPixelFormat {
    Nv12,
    Yuy2,
    Rgba32,
    Bgra32,
}

impl EvrPixelFormat {
    /// Expected byte length for a tightly packed frame of `(width, height)`.
    pub fn frame_byte_size(self, width: u32, height: u32) -> Option<usize> {
        let w = width as usize;
        let h = height as usize;
        match self {
            Self::Nv12 => {
                if !width.is_multiple_of(2) || !height.is_multiple_of(2) {
                    return None;
                }
                w.checked_mul(h)?.checked_mul(3)?.checked_div(2)
            }
            Self::Yuy2 => {
                if !width.is_multiple_of(2) {
                    return None;
                }
                w.checked_mul(h)?.checked_mul(2)
            }
            Self::Rgba32 | Self::Bgra32 => w.checked_mul(h)?.checked_mul(4),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EvrColorSpace {
    Bt601,
    Bt709,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EvrError {
    InvalidArgument(&'static str),
    InvalidDimensions,
    BufferSizeMismatch { expected: usize, actual: usize },
    QueueFull,
}

impl fmt::Display for EvrError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidArgument(msg) => write!(f, "EVR invalid argument: {msg}"),
            Self::InvalidDimensions => write!(f, "EVR invalid or unaligned surface dimensions"),
            Self::BufferSizeMismatch { expected, actual } => {
                write!(f, "EVR buffer size mismatch: expected {expected}, got {actual}")
            }
            Self::QueueFull => write!(f, "EVR surface queue is full"),
        }
    }
}

#[inline]
fn ycbcr_to_rgba(y: u8, cb: u8, cr: u8, cs: EvrColorSpace) -> [u8; 4] {
    let yf = (y as f32 - 16.0).max(0.0) * 1.164_383_5;
    let u = cb as f32 - 128.0;
    let v = cr as f32 - 128.0;
    let (r, g, b) = match cs {
        EvrColorSpace::Bt601 => (
            yf + 1.596_027 * v,
            yf - 0.391_762 * u - 0.812_968 * v,
            yf + 2.017_232 * u,
        ),
        EvrColorSpace::Bt709 => (
            yf + 1.792_741 * v,
            yf - 0.213_249 * u - 0.532_909 * v,
            yf + 2.112_402 * u,
        ),
    };
    [
        r.clamp(0.0, 255.0).round() as u8,
        g.clamp(0.0, 255.0).round() as u8,
        b.clamp(0.0, 255.0).round() as u8,
        255,
    ]
}

/// Converts an NV12 frame (Y plane followed by interleaved UV 4:2:0 plane)
/// to tightly packed RGBA32.
pub fn nv12_to_rgba32(
    nv12: &[u8],
    width: u32,
    height: u32,
    color_space: EvrColorSpace,
) -> Result<Vec<u8>, EvrError> {
    if width == 0 || height == 0 || !width.is_multiple_of(2) || !height.is_multiple_of(2) {
        return Err(EvrError::InvalidDimensions);
    }
    let expected = EvrPixelFormat::Nv12
        .frame_byte_size(width, height)
        .ok_or(EvrError::InvalidDimensions)?;
    if nv12.len() != expected {
        return Err(EvrError::BufferSizeMismatch {
            expected,
            actual: nv12.len(),
        });
    }

    let w = width as usize;
    let h = height as usize;
    let y_plane = &nv12[..w * h];
    let uv_plane = &nv12[w * h..];
    let mut out = vec![0u8; w * h * 4];

    for y in 0..h {
        let uv_row = (y / 2) * w;
        for x in 0..w {
            let luma = y_plane[y * w + x];
            let uv_idx = uv_row + (x & !1);
            let cb = uv_plane[uv_idx];
            let cr = uv_plane[uv_idx + 1];
            let rgba = ycbcr_to_rgba(luma, cb, cr, color_space);
            let dst = (y * w + x) * 4;
            out[dst..dst + 4].copy_from_slice(&rgba);
        }
    }
    Ok(out)
}

/// Converts a YUY2 frame (packed `Y0 U Y1 V` 4:2:2) to tightly packed RGBA32.
pub fn yuy2_to_rgba32(
    yuy2: &[u8],
    width: u32,
    height: u32,
    color_space: EvrColorSpace,
) -> Result<Vec<u8>, EvrError> {
    if width == 0 || height == 0 || !width.is_multiple_of(2) {
        return Err(EvrError::InvalidDimensions);
    }
    let expected = EvrPixelFormat::Yuy2
        .frame_byte_size(width, height)
        .ok_or(EvrError::InvalidDimensions)?;
    if yuy2.len() != expected {
        return Err(EvrError::BufferSizeMismatch {
            expected,
            actual: yuy2.len(),
        });
    }

    let w = width as usize;
    let h = height as usize;
    let mut out = vec![0u8; w * h * 4];

    for y in 0..h {
        let src_row = y * w * 2;
        let dst_row = y * w * 4;
        for pair in 0..(w / 2) {
            let s = src_row + pair * 4;
            let y0 = yuy2[s];
            let u = yuy2[s + 1];
            let y1 = yuy2[s + 2];
            let v = yuy2[s + 3];
            let p0 = ycbcr_to_rgba(y0, u, v, color_space);
            let p1 = ycbcr_to_rgba(y1, u, v, color_space);
            let d = dst_row + pair * 8;
            out[d..d + 4].copy_from_slice(&p0);
            out[d + 4..d + 8].copy_from_slice(&p1);
        }
    }
    Ok(out)
}

/// A queued video frame surface for `EvrPresenter`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EvrSurface {
    pub width: u32,
    pub height: u32,
    pub format: EvrPixelFormat,
    pub pts_100ns: i64,
    pub duration_100ns: i64,
    pub data: Vec<u8>,
}

/// Converts any supported `EvrSurface` pixel format to RGBA32.
pub fn convert_surface_to_rgba32(
    surface: &EvrSurface,
    color_space: EvrColorSpace,
) -> Result<Vec<u8>, EvrError> {
    match surface.format {
        EvrPixelFormat::Nv12 => {
            nv12_to_rgba32(&surface.data, surface.width, surface.height, color_space)
        }
        EvrPixelFormat::Yuy2 => {
            yuy2_to_rgba32(&surface.data, surface.width, surface.height, color_space)
        }
        EvrPixelFormat::Rgba32 => {
            let expected = EvrPixelFormat::Rgba32
                .frame_byte_size(surface.width, surface.height)
                .ok_or(EvrError::InvalidDimensions)?;
            if surface.data.len() != expected {
                return Err(EvrError::BufferSizeMismatch {
                    expected,
                    actual: surface.data.len(),
                });
            }
            Ok(surface.data.clone())
        }
        EvrPixelFormat::Bgra32 => {
            let expected = EvrPixelFormat::Bgra32
                .frame_byte_size(surface.width, surface.height)
                .ok_or(EvrError::InvalidDimensions)?;
            if surface.data.len() != expected {
                return Err(EvrError::BufferSizeMismatch {
                    expected,
                    actual: surface.data.len(),
                });
            }
            let mut out = vec![0u8; expected];
            for (src, dst) in surface.data.chunks_exact(4).zip(out.chunks_exact_mut(4)) {
                dst[0] = src[2];
                dst[1] = src[1];
                dst[2] = src[0];
                dst[3] = src[3];
            }
            Ok(out)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EvrPresentResult {
    Empty,
    Wait { next_pts_100ns: i64 },
    Presented {
        pts_100ns: i64,
        width: u32,
        height: u32,
        dropped_before: u32,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct EvrStats {
    pub presented_frames: u64,
    pub dropped_frames: u64,
    pub last_pts_100ns: i64,
    pub last_jitter_100ns: i64,
}

/// Enhanced Video Renderer (`evr.dll`) surface queue, color-space converter,
/// and presentation-clock frame pacer.
pub struct EvrPresenter {
    max_queue_depth: usize,
    frame_interval_100ns: i64,
    color_space: EvrColorSpace,
    queue: VecDeque<EvrSurface>,
    presented_rgba: Vec<u8>,
    presented_width: u32,
    presented_height: u32,
    stats: EvrStats,
}

impl EvrPresenter {
    pub fn new(
        max_queue_depth: usize,
        display_refresh_hz: u32,
        color_space: EvrColorSpace,
    ) -> Result<Self, EvrError> {
        if max_queue_depth == 0 || display_refresh_hz == 0 {
            return Err(EvrError::InvalidArgument(
                "max_queue_depth and display_refresh_hz must be > 0",
            ));
        }
        Ok(Self {
            max_queue_depth,
            frame_interval_100ns: MF_UNITS_PER_SECOND / (display_refresh_hz as i64),
            color_space,
            queue: VecDeque::with_capacity(max_queue_depth),
            presented_rgba: Vec::new(),
            presented_width: 0,
            presented_height: 0,
            stats: EvrStats::default(),
        })
    }

    pub fn queued_count(&self) -> usize {
        self.queue.len()
    }

    pub fn stats(&self) -> EvrStats {
        self.stats
    }

    pub fn last_presented_rgba(&self) -> &[u8] {
        &self.presented_rgba
    }

    pub fn last_presented_dimensions(&self) -> (u32, u32) {
        (self.presented_width, self.presented_height)
    }

    pub fn flush(&mut self) {
        self.queue.clear();
    }

    pub fn queue_sample(&mut self, surface: EvrSurface) -> Result<(), EvrError> {
        if self.queue.len() >= self.max_queue_depth {
            return Err(EvrError::QueueFull);
        }
        let expected = surface
            .format
            .frame_byte_size(surface.width, surface.height)
            .ok_or(EvrError::InvalidDimensions)?;
        if surface.data.len() != expected {
            return Err(EvrError::BufferSizeMismatch {
                expected,
                actual: surface.data.len(),
            });
        }
        self.queue.push_back(surface);
        Ok(())
    }

    /// Evaluates the surface queue against `clock_100ns`, dropping superseded
    /// late frames, waiting if the head frame is early, or converting and
    /// presenting the due frame into RGBA32.
    pub fn present_at(&mut self, clock_100ns: i64) -> Result<EvrPresentResult, EvrError> {
        let Some(front_pts) = self.queue.front().map(|s| s.pts_100ns) else {
            return Ok(EvrPresentResult::Empty);
        };
        let half_vblank = self.frame_interval_100ns / 2;
        if front_pts > clock_100ns + half_vblank {
            return Ok(EvrPresentResult::Wait {
                next_pts_100ns: front_pts,
            });
        }

        // Drop frames that have already been superseded by a newer due frame.
        let mut dropped_before = 0u32;
        while self.queue.len() > 1 {
            let next_pts = self.queue[1].pts_100ns;
            if next_pts <= clock_100ns + half_vblank {
                self.queue.pop_front();
                dropped_before += 1;
                self.stats.dropped_frames += 1;
            } else {
                break;
            }
        }

        let surface = self.queue.pop_front().unwrap();
        let rgba = convert_surface_to_rgba32(&surface, self.color_space)?;
        self.presented_rgba = rgba;
        self.presented_width = surface.width;
        self.presented_height = surface.height;
        self.stats.presented_frames += 1;
        self.stats.last_pts_100ns = surface.pts_100ns;
        self.stats.last_jitter_100ns = clock_100ns - surface.pts_100ns;

        Ok(EvrPresentResult::Presented {
            pts_100ns: surface.pts_100ns,
            width: surface.width,
            height: surface.height,
            dropped_before,
        })
    }
}

// ============================================================================
// Media Foundation Source Reader (`mfreadwrite.dll`)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MfError {
    InvalidArgument(&'static str),
    InvalidWav(&'static str),
    UnsupportedFormat,
    InvalidStreamIndex(u32),
    StreamDeselected(u32),
}

impl fmt::Display for MfError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidArgument(msg) => write!(f, "MF invalid argument: {msg}"),
            Self::InvalidWav(msg) => write!(f, "MF invalid WAV container: {msg}"),
            Self::UnsupportedFormat => write!(f, "MF unsupported media format"),
            Self::InvalidStreamIndex(idx) => write!(f, "MF invalid stream index {idx}"),
            Self::StreamDeselected(idx) => write!(f, "MF stream {idx} is deselected"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MfMediaType {
    AudioPcm {
        channels: u16,
        sample_rate: u32,
        bits_per_sample: u16,
        is_float: bool,
    },
    VideoRaw {
        width: u32,
        height: u32,
        format: EvrPixelFormat,
        fps_num: u32,
        fps_den: u32,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MfSample {
    pub stream_index: u32,
    pub flags: u32,
    pub timestamp_100ns: i64,
    pub duration_100ns: i64,
    pub data: Vec<u8>,
}

enum MfStreamSource {
    AudioPcm {
        channels: u16,
        sample_rate: u32,
        bits_per_sample: u16,
        is_float: bool,
        pcm_data: Vec<u8>,
        read_byte_offset: usize,
        chunk_frames: usize,
    },
    VideoRaw {
        width: u32,
        height: u32,
        format: EvrPixelFormat,
        fps_num: u32,
        fps_den: u32,
        frames: Vec<Vec<u8>>,
        frame_cursor: usize,
    },
}

struct MfStream {
    selected: bool,
    discontinuity: bool,
    source: MfStreamSource,
}

impl MfStream {
    fn media_type(&self) -> MfMediaType {
        match &self.source {
            MfStreamSource::AudioPcm {
                channels,
                sample_rate,
                bits_per_sample,
                is_float,
                ..
            } => MfMediaType::AudioPcm {
                channels: *channels,
                sample_rate: *sample_rate,
                bits_per_sample: *bits_per_sample,
                is_float: *is_float,
            },
            MfStreamSource::VideoRaw {
                width,
                height,
                format,
                fps_num,
                fps_den,
                ..
            } => MfMediaType::VideoRaw {
                width: *width,
                height: *height,
                format: *format,
                fps_num: *fps_num,
                fps_den: *fps_den,
            },
        }
    }

    fn is_audio(&self) -> bool {
        matches!(self.source, MfStreamSource::AudioPcm { .. })
    }

    fn is_video(&self) -> bool {
        matches!(self.source, MfStreamSource::VideoRaw { .. })
    }

    fn duration_100ns(&self) -> i64 {
        match &self.source {
            MfStreamSource::AudioPcm {
                channels,
                sample_rate,
                bits_per_sample,
                pcm_data,
                ..
            } => {
                let align = (*channels as usize) * ((*bits_per_sample / 8) as usize);
                if align == 0 || *sample_rate == 0 {
                    return 0;
                }
                let total_frames = (pcm_data.len() / align) as i128;
                ((total_frames * MF_UNITS_PER_SECOND as i128) / (*sample_rate as i128)) as i64
            }
            MfStreamSource::VideoRaw {
                fps_num,
                fps_den,
                frames,
                ..
            } => {
                if *fps_num == 0 {
                    return 0;
                }
                let n = frames.len() as i128;
                ((n * (*fps_den as i128) * MF_UNITS_PER_SECOND as i128) / (*fps_num as i128)) as i64
            }
        }
    }
}

/// Media Foundation Source Reader (`mfreadwrite.dll`) supporting RIFF/WAVE
/// PCM audio and raw video frame streams with 100-ns timestamps and seeking.
pub struct MfSourceReader {
    streams: Vec<MfStream>,
}

impl MfSourceReader {
    /// Parses a RIFF/WAVE container (PCM tag 1 or IEEE float tag 3) into a
    /// source reader with a single audio stream.
    pub fn from_wav_bytes(bytes: &[u8]) -> Result<Self, MfError> {
        if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
            return Err(MfError::InvalidWav("missing RIFF/WAVE header"));
        }
        let mut pos = 12usize;
        let mut fmt_info: Option<(u16, u16, u32, u16)> = None;
        let mut data_chunk: Option<Vec<u8>> = None;

        while pos + 8 <= bytes.len() {
            let chunk_id = &bytes[pos..pos + 4];
            let chunk_size = u32::from_le_bytes([
                bytes[pos + 4],
                bytes[pos + 5],
                bytes[pos + 6],
                bytes[pos + 7],
            ]) as usize;
            pos += 8;
            if pos + chunk_size > bytes.len() {
                return Err(MfError::InvalidWav("truncated chunk payload"));
            }
            let payload = &bytes[pos..pos + chunk_size];
            if chunk_id == b"fmt " {
                if payload.len() < 16 {
                    return Err(MfError::InvalidWav("fmt chunk smaller than 16 bytes"));
                }
                let audio_fmt = u16::from_le_bytes([payload[0], payload[1]]);
                let channels = u16::from_le_bytes([payload[2], payload[3]]);
                let sample_rate =
                    u32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
                let bits_per_sample = u16::from_le_bytes([payload[14], payload[15]]);
                fmt_info = Some((audio_fmt, channels, sample_rate, bits_per_sample));
            } else if chunk_id == b"data" {
                data_chunk = Some(payload.to_vec());
            }
            pos += chunk_size;
            if chunk_size % 2 == 1 && pos < bytes.len() {
                pos += 1;
            }
        }

        let (audio_fmt, channels, sample_rate, bits_per_sample) =
            fmt_info.ok_or(MfError::InvalidWav("missing fmt chunk"))?;
        let pcm_data = data_chunk.ok_or(MfError::InvalidWav("missing data chunk"))?;
        let is_float = match audio_fmt {
            1 => false,
            3 => true,
            _ => return Err(MfError::UnsupportedFormat),
        };
        if channels == 0 || sample_rate == 0 || !matches!(bits_per_sample, 8 | 16 | 24 | 32) {
            return Err(MfError::UnsupportedFormat);
        }

        Ok(Self {
            streams: vec![MfStream {
                selected: true,
                discontinuity: false,
                source: MfStreamSource::AudioPcm {
                    channels,
                    sample_rate,
                    bits_per_sample,
                    is_float,
                    pcm_data,
                    read_byte_offset: 0,
                    chunk_frames: 1024,
                },
            }],
        })
    }

    /// Creates a source reader from raw PCM bytes.
    pub fn from_raw_pcm(
        channels: u16,
        sample_rate: u32,
        bits_per_sample: u16,
        is_float: bool,
        pcm_data: Vec<u8>,
        chunk_frames: usize,
    ) -> Result<Self, MfError> {
        if channels == 0
            || sample_rate == 0
            || chunk_frames == 0
            || !matches!(bits_per_sample, 8 | 16 | 24 | 32)
        {
            return Err(MfError::InvalidArgument("invalid raw PCM parameters"));
        }
        Ok(Self {
            streams: vec![MfStream {
                selected: true,
                discontinuity: false,
                source: MfStreamSource::AudioPcm {
                    channels,
                    sample_rate,
                    bits_per_sample,
                    is_float,
                    pcm_data,
                    read_byte_offset: 0,
                    chunk_frames,
                },
            }],
        })
    }

    /// Creates a source reader from raw video frames with constant frame rate
    /// `fps_num / fps_den`.
    pub fn from_raw_video(
        width: u32,
        height: u32,
        format: EvrPixelFormat,
        fps_num: u32,
        fps_den: u32,
        frames: Vec<Vec<u8>>,
    ) -> Result<Self, MfError> {
        if fps_num == 0 || fps_den == 0 {
            return Err(MfError::InvalidArgument("fps_num and fps_den must be > 0"));
        }
        let expected = format
            .frame_byte_size(width, height)
            .ok_or(MfError::InvalidArgument("invalid video frame dimensions"))?;
        for frame in &frames {
            if frame.len() != expected {
                return Err(MfError::InvalidArgument(
                    "raw video frame byte length does not match format",
                ));
            }
        }
        Ok(Self {
            streams: vec![MfStream {
                selected: true,
                discontinuity: false,
                source: MfStreamSource::VideoRaw {
                    width,
                    height,
                    format,
                    fps_num,
                    fps_den,
                    frames,
                    frame_cursor: 0,
                },
            }],
        })
    }

    pub fn set_audio_chunk_frames(&mut self, stream_index: u32, chunk_frames: usize) -> Result<(), MfError> {
        if chunk_frames == 0 {
            return Err(MfError::InvalidArgument("chunk_frames must be > 0"));
        }
        let idx = self.resolve_stream_index(stream_index)?;
        if let MfStreamSource::AudioPcm {
            chunk_frames: ref mut cf,
            ..
        } = self.streams[idx].source
        {
            *cf = chunk_frames;
            Ok(())
        } else {
            Err(MfError::InvalidArgument("stream is not an audio PCM stream"))
        }
    }

    pub fn set_stream_selection(
        &mut self,
        stream_index: u32,
        selected: bool,
    ) -> Result<(), MfError> {
        let idx = self.resolve_stream_index(stream_index)?;
        self.streams[idx].selected = selected;
        Ok(())
    }

    pub fn get_current_media_type(&self, stream_index: u32) -> Result<MfMediaType, MfError> {
        let idx = self.resolve_stream_index(stream_index)?;
        Ok(self.streams[idx].media_type())
    }

    pub fn get_duration_100ns(&self) -> i64 {
        self.streams
            .iter()
            .map(MfStream::duration_100ns)
            .max()
            .unwrap_or(0)
    }

    /// Seeks all streams to `position_100ns`, aligning audio to block boundaries
    /// and video to the nearest frame at or before `position_100ns`.
    pub fn set_current_position(&mut self, position_100ns: i64) -> Result<(), MfError> {
        let clamped_pos = position_100ns.max(0) as i128;
        for stream in &mut self.streams {
            stream.discontinuity = true;
            match &mut stream.source {
                MfStreamSource::AudioPcm {
                    channels,
                    sample_rate,
                    bits_per_sample,
                    pcm_data,
                    read_byte_offset,
                    ..
                } => {
                    let align = (*channels as usize) * ((*bits_per_sample / 8) as usize);
                    let target_frame =
                        ((clamped_pos * (*sample_rate as i128)) / MF_UNITS_PER_SECOND as i128)
                            as usize;
                    let target_byte = target_frame.saturating_mul(align);
                    let max_aligned = (pcm_data.len() / align) * align;
                    *read_byte_offset = target_byte.min(max_aligned);
                }
                MfStreamSource::VideoRaw {
                    fps_num,
                    fps_den,
                    frames,
                    frame_cursor,
                    ..
                } => {
                    let target_frame = ((clamped_pos * (*fps_num as i128))
                        / ((*fps_den as i128) * MF_UNITS_PER_SECOND as i128))
                        as usize;
                    *frame_cursor = target_frame.min(frames.len());
                }
            }
        }
        Ok(())
    }

    /// Reads the next sample from `stream_index`, returning `MfSample` with
    /// accurate 100-ns timestamp, duration, and `MF_SOURCE_READERF_*` flags.
    pub fn read_sample(&mut self, stream_index: u32) -> Result<MfSample, MfError> {
        let idx = self.resolve_stream_index(stream_index)?;
        let stream = &mut self.streams[idx];
        if !stream.selected {
            return Err(MfError::StreamDeselected(idx as u32));
        }

        let mut flags = 0u32;
        if stream.discontinuity {
            flags |= MF_SOURCE_READERF_DISCONTINUITY;
            stream.discontinuity = false;
        }

        match &mut stream.source {
            MfStreamSource::AudioPcm {
                channels,
                sample_rate,
                bits_per_sample,
                pcm_data,
                read_byte_offset,
                chunk_frames,
                ..
            } => {
                let align = (*channels as usize) * ((*bits_per_sample / 8) as usize);
                if *read_byte_offset >= pcm_data.len() || align == 0 {
                    return Ok(MfSample {
                        stream_index: idx as u32,
                        flags: flags | MF_SOURCE_READERF_ENDOFSTREAM,
                        timestamp_100ns: 0,
                        duration_100ns: 0,
                        data: Vec::new(),
                    });
                }
                let start_frame = (*read_byte_offset / align) as i128;
                let max_bytes = (*chunk_frames) * align;
                let avail = ((pcm_data.len() - *read_byte_offset) / align) * align;
                let take = avail.min(max_bytes);
                let data = pcm_data[*read_byte_offset..*read_byte_offset + take].to_vec();
                *read_byte_offset += take;

                let frames_read = (take / align) as i128;
                let ts = ((start_frame * MF_UNITS_PER_SECOND as i128) / (*sample_rate as i128))
                    as i64;
                let dur = ((frames_read * MF_UNITS_PER_SECOND as i128) / (*sample_rate as i128))
                    as i64;

                Ok(MfSample {
                    stream_index: idx as u32,
                    flags,
                    timestamp_100ns: ts,
                    duration_100ns: dur,
                    data,
                })
            }
            MfStreamSource::VideoRaw {
                fps_num,
                fps_den,
                frames,
                frame_cursor,
                ..
            } => {
                if *frame_cursor >= frames.len() {
                    return Ok(MfSample {
                        stream_index: idx as u32,
                        flags: flags | MF_SOURCE_READERF_ENDOFSTREAM,
                        timestamp_100ns: 0,
                        duration_100ns: 0,
                        data: Vec::new(),
                    });
                }
                let f_idx = *frame_cursor;
                *frame_cursor += 1;
                let ts = (((f_idx as i128) * (*fps_den as i128) * MF_UNITS_PER_SECOND as i128)
                    / (*fps_num as i128)) as i64;
                let dur = (((*fps_den as i128) * MF_UNITS_PER_SECOND as i128) / (*fps_num as i128))
                    as i64;

                Ok(MfSample {
                    stream_index: idx as u32,
                    flags,
                    timestamp_100ns: ts,
                    duration_100ns: dur,
                    data: frames[f_idx].clone(),
                })
            }
        }
    }

    fn resolve_stream_index(&self, stream_index: u32) -> Result<usize, MfError> {
        match stream_index {
            MF_SOURCE_READER_FIRST_AUDIO_STREAM => self
                .streams
                .iter()
                .position(MfStream::is_audio)
                .ok_or(MfError::InvalidStreamIndex(stream_index)),
            MF_SOURCE_READER_FIRST_VIDEO_STREAM => self
                .streams
                .iter()
                .position(MfStream::is_video)
                .ok_or(MfError::InvalidStreamIndex(stream_index)),
            other => {
                let idx = other as usize;
                if idx < self.streams.len() {
                    Ok(idx)
                } else {
                    Err(MfError::InvalidStreamIndex(other))
                }
            }
        }
    }
}

/// Encodes 16-bit PCM samples into a valid RIFF/WAVE byte buffer.
pub fn encode_wav_pcm16(channels: u16, sample_rate: u32, samples: &[i16]) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let byte_rate = sample_rate * (channels as u32) * 2;
    let block_align = channels * 2;
    let riff_size = 36 + data_bytes;

    let mut out = Vec::with_capacity((44 + data_bytes) as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");

    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());

    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mf_wav_reader_timestamps_and_seeking() {
        // 1 second of 8000 Hz mono 16-bit PCM.
        let samples: Vec<i16> = (0..8000).map(|i| i as i16).collect();
        let wav = encode_wav_pcm16(1, 8000, &samples);
        let mut reader = MfSourceReader::from_wav_bytes(&wav).unwrap();
        reader
            .set_audio_chunk_frames(MF_SOURCE_READER_FIRST_AUDIO_STREAM, 2000)
            .unwrap();
        assert_eq!(reader.get_duration_100ns(), MF_UNITS_PER_SECOND);

        let s0 = reader
            .read_sample(MF_SOURCE_READER_FIRST_AUDIO_STREAM)
            .unwrap();
        assert_eq!(s0.timestamp_100ns, 0);
        assert_eq!(s0.duration_100ns, 2_500_000);
        assert_eq!(s0.data.len(), 4000);

        // Seek to 0.5 seconds -> sample index 4000.
        reader.set_current_position(5_000_000).unwrap();
        let s_half = reader
            .read_sample(MF_SOURCE_READER_FIRST_AUDIO_STREAM)
            .unwrap();
        assert_ne!(s_half.flags & MF_SOURCE_READERF_DISCONTINUITY, 0);
        assert_eq!(s_half.timestamp_100ns, 5_000_000);
        let first_val = i16::from_le_bytes([s_half.data[0], s_half.data[1]]);
        assert_eq!(first_val, 4000);
    }

    #[test]
    fn evr_nv12_yuy2_conversion_and_frame_pacing() {
        // Limited-range white: Y = 235, U = 128, V = 128 -> RGBA (255, 255, 255, 255).
        let nv12_white = vec![235, 235, 235, 235, 128, 128];
        let rgba_nv12 = nv12_to_rgba32(&nv12_white, 2, 2, EvrColorSpace::Bt709).unwrap();
        assert_eq!(rgba_nv12.len(), 16);
        assert_eq!(&rgba_nv12[0..4], &[255, 255, 255, 255]);

        // YUY2 black: Y = 16, U = 128, V = 128 -> RGBA (0, 0, 0, 255).
        let yuy2_black = vec![16, 128, 16, 128, 16, 128, 16, 128];
        let rgba_yuy2 = yuy2_to_rgba32(&yuy2_black, 2, 2, EvrColorSpace::Bt601).unwrap();
        assert_eq!(&rgba_yuy2[0..4], &[0, 0, 0, 255]);

        let mut presenter = EvrPresenter::new(4, 60, EvrColorSpace::Bt709).unwrap();
        presenter
            .queue_sample(EvrSurface {
                width: 2,
                height: 2,
                format: EvrPixelFormat::Nv12,
                pts_100ns: 1_000_000,
                duration_100ns: 333_333,
                data: nv12_white.clone(),
            })
            .unwrap();
        presenter
            .queue_sample(EvrSurface {
                width: 2,
                height: 2,
                format: EvrPixelFormat::Yuy2,
                pts_100ns: 2_000_000,
                duration_100ns: 333_333,
                data: yuy2_black,
            })
            .unwrap();

        // Clock is early -> Wait.
        assert_eq!(
            presenter.present_at(500_000).unwrap(),
            EvrPresentResult::Wait {
                next_pts_100ns: 1_000_000
            }
        );

        // Clock jumps to 2_000_000 -> drops frame 1 and presents frame 2 (black).
        assert_eq!(
            presenter.present_at(2_000_000).unwrap(),
            EvrPresentResult::Presented {
                pts_100ns: 2_000_000,
                width: 2,
                height: 2,
                dropped_before: 1,
            }
        );
        assert_eq!(presenter.stats().dropped_frames, 1);
        assert_eq!(presenter.stats().presented_frames, 1);
        assert_eq!(&presenter.last_presented_rgba()[0..4], &[0, 0, 0, 255]);
    }
}
