//! DirectSound 8 (`dsound.dll`) 3D audio mixer and XAudio2 (`xaudio2_9.dll`)
//! voice graph engine.
//!
//! Zero external crate dependencies; compiles cleanly on both `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::{BTreeMap, VecDeque};
use std::fmt;

// ============================================================================
// DirectSound 8 (`dsound.dll`)
// ============================================================================

pub const DSBVOLUME_MAX: i32 = 0;
pub const DSBVOLUME_MIN: i32 = -10_000;
pub const DSBPAN_LEFT: i32 = -10_000;
pub const DSBPAN_CENTER: i32 = 0;
pub const DSBPAN_RIGHT: i32 = 10_000;

pub const DSBPLAY_LOOPING: u32 = 0x0000_0001;

pub const DSBCAPS_PRIMARYBUFFER: u32 = 0x0000_0001;
pub const DSBCAPS_CTRL3D: u32 = 0x0000_0010;
pub const DSBCAPS_CTRLFREQUENCY: u32 = 0x0000_0020;
pub const DSBCAPS_CTRLPAN: u32 = 0x0000_0040;
pub const DSBCAPS_CTRLVOLUME: u32 = 0x0000_0080;
pub const DSBCAPS_GLOBALFOCUS: u32 = 0x0000_8000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DirectSoundError {
    InvalidArgument(&'static str),
    InvalidBuffer(u32),
    UnsupportedFormat,
    OutOfRange,
}

impl fmt::Display for DirectSoundError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidArgument(msg) => write!(f, "DirectSound invalid argument: {msg}"),
            Self::InvalidBuffer(id) => write!(f, "DirectSound invalid buffer handle {id}"),
            Self::UnsupportedFormat => write!(f, "DirectSound unsupported PCM format"),
            Self::OutOfRange => write!(f, "DirectSound parameter or offset out of range"),
        }
    }
}

/// Converts DirectSound hundredths of a decibel (`-10000..=0`) to linear gain.
pub fn dsound_db_to_gain(hundredths_db: i32) -> f32 {
    if hundredths_db <= DSBVOLUME_MIN {
        0.0
    } else if hundredths_db >= DSBVOLUME_MAX {
        1.0
    } else {
        10.0_f32.powf(hundredths_db as f32 / 2000.0)
    }
}

/// Converts DirectSound pan (`-10000..=10000`) to `(left_gain, right_gain)`.
///
/// Negative values attenuate the right channel; positive values attenuate the
/// left channel.
pub fn dsound_pan_gains(pan: i32) -> (f32, f32) {
    let clamped = pan.clamp(DSBPAN_LEFT, DSBPAN_RIGHT);
    if clamped < 0 {
        (1.0, dsound_db_to_gain(clamped))
    } else if clamped > 0 {
        (dsound_db_to_gain(-clamped), 1.0)
    } else {
        (1.0, 1.0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DsWaveFormat {
    pub channels: u16,
    pub sample_rate: u32,
    pub bits_per_sample: u16,
}

impl DsWaveFormat {
    pub const fn pcm16(channels: u16, sample_rate: u32) -> Self {
        Self {
            channels,
            sample_rate,
            bits_per_sample: 16,
        }
    }

    pub const fn bytes_per_sample(self) -> usize {
        (self.bits_per_sample / 8) as usize
    }

    pub const fn block_align(self) -> usize {
        (self.channels as usize) * self.bytes_per_sample()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DsBufferDesc {
    pub flags: u32,
    pub buffer_bytes: usize,
    pub format: DsWaveFormat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ds3dMode {
    Normal,
    HeadRelative,
    Disable,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ds3dListener {
    pub position: [f32; 3],
    pub velocity: [f32; 3],
    pub orient_front: [f32; 3],
    pub orient_top: [f32; 3],
    pub distance_factor: f32,
    pub rolloff_factor: f32,
    pub doppler_factor: f32,
}

impl Default for Ds3dListener {
    fn default() -> Self {
        Self {
            position: [0.0, 0.0, 0.0],
            velocity: [0.0, 0.0, 0.0],
            orient_front: [0.0, 0.0, 1.0],
            orient_top: [0.0, 1.0, 0.0],
            distance_factor: 1.0,
            rolloff_factor: 1.0,
            doppler_factor: 1.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ds3dBuffer {
    pub position: [f32; 3],
    pub velocity: [f32; 3],
    pub min_distance: f32,
    pub max_distance: f32,
    pub mode: Ds3dMode,
}

impl Default for Ds3dBuffer {
    fn default() -> Self {
        Self {
            position: [0.0, 0.0, 0.0],
            velocity: [0.0, 0.0, 0.0],
            min_distance: 1.0,
            max_distance: 1_000_000_000.0,
            mode: Ds3dMode::Normal,
        }
    }
}

#[derive(Debug, Clone)]
pub struct DsSoundBuffer {
    pub id: u32,
    pub is_primary: bool,
    pub flags: u32,
    pub format: DsWaveFormat,
    pub data: Vec<u8>,
    pub playing: bool,
    pub looping: bool,
    pub play_cursor_frames: f64,
    pub volume_db: i32,
    pub pan_db: i32,
    pub frequency: u32,
    pub spatial: Ds3dBuffer,
}

impl DsSoundBuffer {
    pub fn total_frames(&self) -> usize {
        let align = self.format.block_align();
        if align == 0 {
            0
        } else {
            self.data.len() / align
        }
    }

    fn read_frame_stereo(&self, frame_idx: usize) -> (f32, f32) {
        let total = self.total_frames();
        if total == 0 {
            return (0.0, 0.0);
        }
        let clamped = frame_idx % total;
        let align = self.format.block_align();
        let base = clamped * align;
        let bps = self.format.bytes_per_sample();

        let read_sample = |ch: usize| -> f32 {
            let off = base + ch * bps;
            match self.format.bits_per_sample {
                8 => {
                    let v = self.data.get(off).copied().unwrap_or(128);
                    (v as f32 - 128.0) / 128.0
                }
                16 => {
                    if let Some(s) = self.data.get(off..off + 2) {
                        i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.0
                    } else {
                        0.0
                    }
                }
                32 => {
                    if let Some(s) = self.data.get(off..off + 4) {
                        f32::from_le_bytes([s[0], s[1], s[2], s[3]])
                    } else {
                        0.0
                    }
                }
                _ => 0.0,
            }
        };

        if self.format.channels == 1 {
            let m = read_sample(0);
            (m, m)
        } else {
            (read_sample(0), read_sample(1))
        }
    }
}

/// DirectSound 8 (`dsound.dll`) device and 3D software mixer.
pub struct DirectSound8 {
    output_sample_rate: u32,
    primary_id: Option<u32>,
    next_id: u32,
    listener: Ds3dListener,
    buffers: BTreeMap<u32, DsSoundBuffer>,
}

impl DirectSound8 {
    pub fn new(output_sample_rate: u32) -> Result<Self, DirectSoundError> {
        if output_sample_rate == 0 {
            return Err(DirectSoundError::InvalidArgument(
                "output sample rate must be > 0",
            ));
        }
        Ok(Self {
            output_sample_rate,
            primary_id: None,
            next_id: 1,
            listener: Ds3dListener::default(),
            buffers: BTreeMap::new(),
        })
    }

    pub fn output_sample_rate(&self) -> u32 {
        self.output_sample_rate
    }

    pub fn listener(&self) -> &Ds3dListener {
        &self.listener
    }

    pub fn set_listener(&mut self, listener: Ds3dListener) {
        self.listener = listener;
    }

    pub fn create_sound_buffer(&mut self, desc: DsBufferDesc) -> Result<u32, DirectSoundError> {
        if desc.format.channels == 0
            || desc.format.channels > 2
            || desc.format.sample_rate == 0
            || !matches!(desc.format.bits_per_sample, 8 | 16 | 32)
        {
            return Err(DirectSoundError::UnsupportedFormat);
        }
        let is_primary = (desc.flags & DSBCAPS_PRIMARYBUFFER) != 0;
        let id = self.next_id;
        self.next_id += 1;

        if is_primary {
            self.output_sample_rate = desc.format.sample_rate;
            self.primary_id = Some(id);
        } else if desc.buffer_bytes == 0 {
            return Err(DirectSoundError::InvalidArgument(
                "secondary buffer_bytes must be > 0",
            ));
        }

        self.buffers.insert(
            id,
            DsSoundBuffer {
                id,
                is_primary,
                flags: desc.flags,
                format: desc.format,
                data: if is_primary {
                    Vec::new()
                } else {
                    vec![0u8; desc.buffer_bytes]
                },
                playing: is_primary,
                looping: is_primary,
                play_cursor_frames: 0.0,
                volume_db: DSBVOLUME_MAX,
                pan_db: DSBPAN_CENTER,
                frequency: desc.format.sample_rate,
                spatial: Ds3dBuffer::default(),
            },
        );
        Ok(id)
    }

    pub fn write_pcm(
        &mut self,
        buffer_id: u32,
        offset_bytes: usize,
        pcm: &[u8],
    ) -> Result<(), DirectSoundError> {
        let buf = self
            .buffers
            .get_mut(&buffer_id)
            .ok_or(DirectSoundError::InvalidBuffer(buffer_id))?;
        if buf.is_primary || buf.data.is_empty() {
            return Err(DirectSoundError::InvalidArgument(
                "cannot write PCM directly to primary buffer",
            ));
        }
        let len = buf.data.len();
        if offset_bytes >= len {
            return Err(DirectSoundError::OutOfRange);
        }
        // Ring-buffer wrap-around write matching IDirectSoundBuffer::Lock.
        let write_len = pcm.len().min(len);
        let first = (len - offset_bytes).min(write_len);
        buf.data[offset_bytes..offset_bytes + first].copy_from_slice(&pcm[..first]);
        if write_len > first {
            let rem = write_len - first;
            buf.data[..rem].copy_from_slice(&pcm[first..write_len]);
        }
        Ok(())
    }

    pub fn play(&mut self, buffer_id: u32, flags: u32) -> Result<(), DirectSoundError> {
        let buf = self
            .buffers
            .get_mut(&buffer_id)
            .ok_or(DirectSoundError::InvalidBuffer(buffer_id))?;
        buf.playing = true;
        buf.looping = (flags & DSBPLAY_LOOPING) != 0;
        Ok(())
    }

    pub fn stop(&mut self, buffer_id: u32) -> Result<(), DirectSoundError> {
        let buf = self
            .buffers
            .get_mut(&buffer_id)
            .ok_or(DirectSoundError::InvalidBuffer(buffer_id))?;
        buf.playing = false;
        Ok(())
    }

    pub fn set_current_position(
        &mut self,
        buffer_id: u32,
        byte_offset: usize,
    ) -> Result<(), DirectSoundError> {
        let buf = self
            .buffers
            .get_mut(&buffer_id)
            .ok_or(DirectSoundError::InvalidBuffer(buffer_id))?;
        let align = buf.format.block_align();
        if align == 0 || byte_offset >= buf.data.len() {
            return Err(DirectSoundError::OutOfRange);
        }
        buf.play_cursor_frames = (byte_offset / align) as f64;
        Ok(())
    }

    pub fn get_current_position(&self, buffer_id: u32) -> Result<usize, DirectSoundError> {
        let buf = self
            .buffers
            .get(&buffer_id)
            .ok_or(DirectSoundError::InvalidBuffer(buffer_id))?;
        let total = buf.total_frames();
        if total == 0 {
            return Ok(0);
        }
        let frame = (buf.play_cursor_frames.floor() as usize) % total;
        Ok(frame * buf.format.block_align())
    }

    pub fn is_playing(&self, buffer_id: u32) -> Result<bool, DirectSoundError> {
        let buf = self
            .buffers
            .get(&buffer_id)
            .ok_or(DirectSoundError::InvalidBuffer(buffer_id))?;
        Ok(buf.playing)
    }

    pub fn set_volume(&mut self, buffer_id: u32, volume_db: i32) -> Result<(), DirectSoundError> {
        let buf = self
            .buffers
            .get_mut(&buffer_id)
            .ok_or(DirectSoundError::InvalidBuffer(buffer_id))?;
        buf.volume_db = volume_db.clamp(DSBVOLUME_MIN, DSBVOLUME_MAX);
        Ok(())
    }

    pub fn set_pan(&mut self, buffer_id: u32, pan_db: i32) -> Result<(), DirectSoundError> {
        let buf = self
            .buffers
            .get_mut(&buffer_id)
            .ok_or(DirectSoundError::InvalidBuffer(buffer_id))?;
        buf.pan_db = pan_db.clamp(DSBPAN_LEFT, DSBPAN_RIGHT);
        Ok(())
    }

    pub fn set_frequency(&mut self, buffer_id: u32, hz: u32) -> Result<(), DirectSoundError> {
        if hz == 0 {
            return Err(DirectSoundError::InvalidArgument("frequency must be > 0"));
        }
        let buf = self
            .buffers
            .get_mut(&buffer_id)
            .ok_or(DirectSoundError::InvalidBuffer(buffer_id))?;
        buf.frequency = hz;
        Ok(())
    }

    pub fn set_3d_buffer(
        &mut self,
        buffer_id: u32,
        spatial: Ds3dBuffer,
    ) -> Result<(), DirectSoundError> {
        let buf = self
            .buffers
            .get_mut(&buffer_id)
            .ok_or(DirectSoundError::InvalidBuffer(buffer_id))?;
        buf.spatial = spatial;
        Ok(())
    }

    /// Computes DirectSound3D inverse-distance rolloff and stereo pan gains
    /// `(left, right)` for a source relative to the current listener.
    pub fn compute_3d_gains(&self, spatial: &Ds3dBuffer) -> (f32, f32) {
        if spatial.mode == Ds3dMode::Disable {
            return (1.0, 1.0);
        }
        let rel = match spatial.mode {
            Ds3dMode::Normal => [
                spatial.position[0] - self.listener.position[0],
                spatial.position[1] - self.listener.position[1],
                spatial.position[2] - self.listener.position[2],
            ],
            Ds3dMode::HeadRelative => spatial.position,
            Ds3dMode::Disable => [0.0, 0.0, 0.0],
        };
        let dist_raw = (rel[0] * rel[0] + rel[1] * rel[1] + rel[2] * rel[2]).sqrt()
            * self.listener.distance_factor.max(1e-6);
        let min_d = spatial.min_distance.max(1e-4);
        let max_d = spatial.max_distance.max(min_d);
        let clamped_d = dist_raw.clamp(min_d, max_d);
        let rolloff = self.listener.rolloff_factor.max(0.0);
        let dist_gain = if clamped_d <= min_d || rolloff == 0.0 {
            1.0
        } else {
            min_d / (min_d + rolloff * (clamped_d - min_d))
        };

        // Listener right vector in left-handed D3D coordinates: cross(up, front).
        let right = normalize_vec3(cross_vec3(
            self.listener.orient_top,
            self.listener.orient_front,
        ));
        let pan_cos = if dist_raw > 1e-6 {
            let dir = [rel[0] / dist_raw, rel[1] / dist_raw, rel[2] / dist_raw];
            (dir[0] * right[0] + dir[1] * right[1] + dir[2] * right[2]).clamp(-1.0, 1.0)
        } else {
            0.0
        };

        // Equal-power stereo panning from [-1, +1] -> angle [0, pi/2].
        let angle = (pan_cos + 1.0) * 0.25 * std::f32::consts::PI;
        let left = angle.cos() * std::f32::consts::SQRT_2.recip() * 1.414_213_5;
        let right_g = angle.sin() * std::f32::consts::SQRT_2.recip() * 1.414_213_5;
        (dist_gain * left, dist_gain * right_g)
    }

    /// Mixes `frame_count` interleaved stereo `f32` frames from all active
    /// secondary buffers, advancing play cursors.
    pub fn mix_frames(&mut self, frame_count: usize) -> Vec<f32> {
        let mut out = vec![0.0f32; frame_count * 2];
        let master_gain = self
            .primary_id
            .and_then(|id| self.buffers.get(&id))
            .map(|b| dsound_db_to_gain(b.volume_db))
            .unwrap_or(1.0);
        let out_rate = self.output_sample_rate as f64;
        let listener_copy = self.listener;

        for buf in self.buffers.values_mut() {
            if buf.is_primary || !buf.playing {
                continue;
            }
            let total = buf.total_frames();
            if total == 0 {
                buf.playing = false;
                continue;
            }

            let vol_gain = dsound_db_to_gain(buf.volume_db) * master_gain;
            let (gain_l, gain_r) = if (buf.flags & DSBCAPS_CTRL3D) != 0 {
                let (l3, r3) = compute_3d_gains_with_listener(&listener_copy, &buf.spatial);
                (vol_gain * l3, vol_gain * r3)
            } else {
                let (pl, pr) = dsound_pan_gains(buf.pan_db);
                (vol_gain * pl, vol_gain * pr)
            };

            let step = (buf.frequency as f64) / out_rate;
            for f in 0..frame_count {
                if !buf.playing {
                    break;
                }
                let idx0 = buf.play_cursor_frames.floor() as usize;
                let frac = (buf.play_cursor_frames - idx0 as f64) as f32;
                let (s0l, s0r) = buf.read_frame_stereo(idx0);
                let idx1 = if idx0 + 1 < total {
                    idx0 + 1
                } else if buf.looping {
                    0
                } else {
                    idx0
                };
                let (s1l, s1r) = buf.read_frame_stereo(idx1);
                let sl = s0l + (s1l - s0l) * frac;
                let sr = s0r + (s1r - s0r) * frac;

                out[f * 2] += sl * gain_l;
                out[f * 2 + 1] += sr * gain_r;

                buf.play_cursor_frames += step;
                if buf.play_cursor_frames >= total as f64 {
                    if buf.looping {
                        buf.play_cursor_frames %= total as f64;
                    } else {
                        buf.play_cursor_frames = 0.0;
                        buf.playing = false;
                    }
                }
            }
        }

        for sample in &mut out {
            *sample = sample.clamp(-1.0, 1.0);
        }
        out
    }

    /// Mixes `frame_count` interleaved stereo `i16` frames.
    pub fn mix_frames_i16(&mut self, frame_count: usize) -> Vec<i16> {
        self.mix_frames(frame_count)
            .into_iter()
            .map(|s| (s.clamp(-1.0, 1.0) * 32767.0).round() as i16)
            .collect()
    }
}

fn compute_3d_gains_with_listener(listener: &Ds3dListener, spatial: &Ds3dBuffer) -> (f32, f32) {
    if spatial.mode == Ds3dMode::Disable {
        return (1.0, 1.0);
    }
    let rel = match spatial.mode {
        Ds3dMode::Normal => [
            spatial.position[0] - listener.position[0],
            spatial.position[1] - listener.position[1],
            spatial.position[2] - listener.position[2],
        ],
        Ds3dMode::HeadRelative => spatial.position,
        Ds3dMode::Disable => [0.0, 0.0, 0.0],
    };
    let dist_raw = (rel[0] * rel[0] + rel[1] * rel[1] + rel[2] * rel[2]).sqrt()
        * listener.distance_factor.max(1e-6);
    let min_d = spatial.min_distance.max(1e-4);
    let max_d = spatial.max_distance.max(min_d);
    let clamped_d = dist_raw.clamp(min_d, max_d);
    let rolloff = listener.rolloff_factor.max(0.0);
    let dist_gain = if clamped_d <= min_d || rolloff == 0.0 {
        1.0
    } else {
        min_d / (min_d + rolloff * (clamped_d - min_d))
    };

    let right = normalize_vec3(cross_vec3(listener.orient_top, listener.orient_front));
    let pan_cos = if dist_raw > 1e-6 {
        let dir = [rel[0] / dist_raw, rel[1] / dist_raw, rel[2] / dist_raw];
        (dir[0] * right[0] + dir[1] * right[1] + dir[2] * right[2]).clamp(-1.0, 1.0)
    } else {
        0.0
    };
    let angle = (pan_cos + 1.0) * 0.25 * std::f32::consts::PI;
    (dist_gain * angle.cos(), dist_gain * angle.sin())
}

fn cross_vec3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn normalize_vec3(v: [f32; 3]) -> [f32; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len > 1e-6 {
        [v[0] / len, v[1] / len, v[2] / len]
    } else {
        [1.0, 0.0, 0.0]
    }
}

// ============================================================================
// XAudio2 (`xaudio2_9.dll`)
// ============================================================================

pub const XAUDIO2_LOOP_INFINITE: u32 = 255;
pub const XAUDIO2_END_OF_STREAM: u32 = 0x0040;
pub const XAUDIO2_MAX_FREQ_RATIO: f32 = 1024.0;
pub const XAUDIO2_MIN_FREQ_RATIO: f32 = 1.0 / 1024.0;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XAudio2Error {
    InvalidArgument(&'static str),
    InvalidVoice(u32),
    MissingMasteringVoice,
    MatrixSizeMismatch,
}

impl fmt::Display for XAudio2Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidArgument(msg) => write!(f, "XAudio2 invalid argument: {msg}"),
            Self::InvalidVoice(id) => write!(f, "XAudio2 invalid voice id {id}"),
            Self::MissingMasteringVoice => write!(f, "XAudio2 mastering voice not created"),
            Self::MatrixSizeMismatch => {
                write!(f, "XAudio2 output matrix length does not match src * dst")
            }
        }
    }
}

/// An audio buffer submitted to an `XAudio2SourceVoice`.
#[derive(Debug, Clone)]
pub struct XAudio2Buffer {
    /// Interleaved `f32` samples (`frames * source_channels`).
    pub samples: Vec<f32>,
    pub play_begin: usize,
    pub play_length: usize,
    pub loop_begin: usize,
    pub loop_length: usize,
    pub loop_count: u32,
    pub flags: u32,
}

impl XAudio2Buffer {
    pub fn from_samples(samples: Vec<f32>) -> Self {
        Self {
            samples,
            play_begin: 0,
            play_length: 0,
            loop_begin: 0,
            loop_length: 0,
            loop_count: 0,
            flags: 0,
        }
    }

    pub fn from_pcm16(pcm: &[i16]) -> Self {
        let samples = pcm.iter().map(|&s| s as f32 / 32768.0).collect();
        Self::from_samples(samples)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct XAudio2VoiceState {
    pub buffers_queued: usize,
    pub samples_played: u64,
}

#[derive(Debug, Clone)]
pub struct XAudio2MasteringVoice {
    pub id: u32,
    pub channels: usize,
    pub sample_rate: u32,
    pub volume: f32,
}

#[derive(Debug, Clone)]
pub struct XAudio2SubmixVoice {
    pub id: u32,
    pub channels: usize,
    pub sample_rate: u32,
    pub processing_stage: u32,
    pub volume: f32,
    pub output_voices: Vec<u32>,
    pub output_matrices: BTreeMap<u32, Vec<f32>>,
}

#[derive(Debug, Clone)]
struct QueuedBuffer {
    buf: XAudio2Buffer,
    loops_remaining: u32,
    cursor_frames: f64,
}

#[derive(Debug, Clone)]
pub struct XAudio2SourceVoice {
    pub id: u32,
    pub channels: usize,
    pub sample_rate: u32,
    pub volume: f32,
    pub channel_volumes: Vec<f32>,
    pub frequency_ratio: f32,
    pub started: bool,
    pub samples_played: u64,
    pub output_voices: Vec<u32>,
    pub output_matrices: BTreeMap<u32, Vec<f32>>,
    queue: VecDeque<QueuedBuffer>,
}

/// XAudio2 (`xaudio2_9.dll`) voice graph engine supporting a mastering voice,
/// staged submix voices, source voices with buffer queues, pitch resampling,
/// gain matrices, and stereo `f32` mixdown.
pub struct XAudio2Engine {
    next_id: u32,
    mastering: Option<XAudio2MasteringVoice>,
    submixes: BTreeMap<u32, XAudio2SubmixVoice>,
    sources: BTreeMap<u32, XAudio2SourceVoice>,
}

impl Default for XAudio2Engine {
    fn default() -> Self {
        Self::new()
    }
}

impl XAudio2Engine {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            mastering: None,
            submixes: BTreeMap::new(),
            sources: BTreeMap::new(),
        }
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub fn create_mastering_voice(
        &mut self,
        channels: usize,
        sample_rate: u32,
    ) -> Result<u32, XAudio2Error> {
        if channels == 0 || sample_rate == 0 {
            return Err(XAudio2Error::InvalidArgument(
                "mastering channels and sample_rate must be > 0",
            ));
        }
        let id = self.alloc_id();
        self.mastering = Some(XAudio2MasteringVoice {
            id,
            channels,
            sample_rate,
            volume: 1.0,
        });
        Ok(id)
    }

    pub fn create_submix_voice(
        &mut self,
        channels: usize,
        sample_rate: u32,
        processing_stage: u32,
    ) -> Result<u32, XAudio2Error> {
        let master_id = self
            .mastering
            .as_ref()
            .ok_or(XAudio2Error::MissingMasteringVoice)?
            .id;
        if channels == 0 || sample_rate == 0 {
            return Err(XAudio2Error::InvalidArgument(
                "submix channels and sample_rate must be > 0",
            ));
        }
        let id = self.alloc_id();
        self.submixes.insert(
            id,
            XAudio2SubmixVoice {
                id,
                channels,
                sample_rate,
                processing_stage,
                volume: 1.0,
                output_voices: vec![master_id],
                output_matrices: BTreeMap::new(),
            },
        );
        Ok(id)
    }

    pub fn create_source_voice(
        &mut self,
        channels: usize,
        sample_rate: u32,
    ) -> Result<u32, XAudio2Error> {
        let master_id = self
            .mastering
            .as_ref()
            .ok_or(XAudio2Error::MissingMasteringVoice)?
            .id;
        if channels == 0 || sample_rate == 0 {
            return Err(XAudio2Error::InvalidArgument(
                "source channels and sample_rate must be > 0",
            ));
        }
        let id = self.alloc_id();
        self.sources.insert(
            id,
            XAudio2SourceVoice {
                id,
                channels,
                sample_rate,
                volume: 1.0,
                channel_volumes: vec![1.0; channels],
                frequency_ratio: 1.0,
                started: false,
                samples_played: 0,
                output_voices: vec![master_id],
                output_matrices: BTreeMap::new(),
                queue: VecDeque::new(),
            },
        );
        Ok(id)
    }

    pub fn set_voice_volume(&mut self, voice_id: u32, volume: f32) -> Result<(), XAudio2Error> {
        if let Some(ref mut m) = self.mastering
            && m.id == voice_id
        {
            m.volume = volume;
            return Ok(());
        }
        if let Some(sub) = self.submixes.get_mut(&voice_id) {
            sub.volume = volume;
            return Ok(());
        }
        if let Some(src) = self.sources.get_mut(&voice_id) {
            src.volume = volume;
            return Ok(());
        }
        Err(XAudio2Error::InvalidVoice(voice_id))
    }

    pub fn set_frequency_ratio(&mut self, source_id: u32, ratio: f32) -> Result<(), XAudio2Error> {
        if !(XAUDIO2_MIN_FREQ_RATIO..=XAUDIO2_MAX_FREQ_RATIO).contains(&ratio) {
            return Err(XAudio2Error::InvalidArgument(
                "frequency ratio out of valid XAudio2 range",
            ));
        }
        let src = self
            .sources
            .get_mut(&source_id)
            .ok_or(XAudio2Error::InvalidVoice(source_id))?;
        src.frequency_ratio = ratio;
        Ok(())
    }

    pub fn set_output_voices(
        &mut self,
        voice_id: u32,
        dest_voices: &[u32],
    ) -> Result<(), XAudio2Error> {
        let master_id = self
            .mastering
            .as_ref()
            .ok_or(XAudio2Error::MissingMasteringVoice)?
            .id;
        for &dst in dest_voices {
            if dst != master_id && !self.submixes.contains_key(&dst) {
                return Err(XAudio2Error::InvalidVoice(dst));
            }
        }
        if let Some(sub) = self.submixes.get_mut(&voice_id) {
            sub.output_voices = dest_voices.to_vec();
            return Ok(());
        }
        if let Some(src) = self.sources.get_mut(&voice_id) {
            src.output_voices = dest_voices.to_vec();
            return Ok(());
        }
        Err(XAudio2Error::InvalidVoice(voice_id))
    }

    /// Sets the `dst_channels x src_channels` gain matrix for routing
    /// `voice_id` into `dest_voice_id` (row-major: `matrix[dst * src_ch + src]`).
    pub fn set_output_matrix(
        &mut self,
        voice_id: u32,
        dest_voice_id: u32,
        src_channels: usize,
        dst_channels: usize,
        matrix: &[f32],
    ) -> Result<(), XAudio2Error> {
        if matrix.len() != src_channels * dst_channels {
            return Err(XAudio2Error::MatrixSizeMismatch);
        }
        if let Some(sub) = self.submixes.get_mut(&voice_id) {
            sub.output_matrices.insert(dest_voice_id, matrix.to_vec());
            return Ok(());
        }
        if let Some(src) = self.sources.get_mut(&voice_id) {
            src.output_matrices.insert(dest_voice_id, matrix.to_vec());
            return Ok(());
        }
        Err(XAudio2Error::InvalidVoice(voice_id))
    }

    pub fn submit_source_buffer(
        &mut self,
        source_id: u32,
        buf: XAudio2Buffer,
    ) -> Result<(), XAudio2Error> {
        let src = self
            .sources
            .get_mut(&source_id)
            .ok_or(XAudio2Error::InvalidVoice(source_id))?;
        let start = buf.play_begin as f64;
        let loops_remaining = buf.loop_count;
        src.queue.push_back(QueuedBuffer {
            buf,
            loops_remaining,
            cursor_frames: start,
        });
        Ok(())
    }

    pub fn start_source(&mut self, source_id: u32) -> Result<(), XAudio2Error> {
        let src = self
            .sources
            .get_mut(&source_id)
            .ok_or(XAudio2Error::InvalidVoice(source_id))?;
        src.started = true;
        Ok(())
    }

    pub fn stop_source(&mut self, source_id: u32) -> Result<(), XAudio2Error> {
        let src = self
            .sources
            .get_mut(&source_id)
            .ok_or(XAudio2Error::InvalidVoice(source_id))?;
        src.started = false;
        Ok(())
    }

    pub fn flush_source_buffers(&mut self, source_id: u32) -> Result<(), XAudio2Error> {
        let src = self
            .sources
            .get_mut(&source_id)
            .ok_or(XAudio2Error::InvalidVoice(source_id))?;
        src.queue.clear();
        Ok(())
    }

    pub fn get_source_state(&self, source_id: u32) -> Result<XAudio2VoiceState, XAudio2Error> {
        let src = self
            .sources
            .get(&source_id)
            .ok_or(XAudio2Error::InvalidVoice(source_id))?;
        Ok(XAudio2VoiceState {
            buffers_queued: src.queue.len(),
            samples_played: src.samples_played,
        })
    }

    /// Evaluates the full voice graph (sources -> staged submixes -> mastering)
    /// and returns an interleaved stereo `f32` buffer (`frame_count * 2`).
    pub fn process_frames(&mut self, frame_count: usize) -> Result<Vec<f32>, XAudio2Error> {
        let master = self
            .mastering
            .clone()
            .ok_or(XAudio2Error::MissingMasteringVoice)?;
        let out_rate = master.sample_rate as f64;

        let mut voice_accum: BTreeMap<u32, (usize, Vec<f32>)> = BTreeMap::new();
        voice_accum.insert(
            master.id,
            (master.channels, vec![0.0f32; frame_count * master.channels]),
        );
        for sub in self.submixes.values() {
            voice_accum.insert(
                sub.id,
                (sub.channels, vec![0.0f32; frame_count * sub.channels]),
            );
        }

        // 1. Render every started source voice and route into its target voices.
        for src in self.sources.values_mut() {
            if !src.started || src.queue.is_empty() {
                continue;
            }
            let src_ch = src.channels;
            let mut rendered = vec![0.0f32; frame_count * src_ch];
            let step = (src.sample_rate as f64 / out_rate) * (src.frequency_ratio as f64);

            for f in 0..frame_count {
                while let Some(front) = src.queue.front_mut() {
                    let total_frames = front.buf.samples.len() / src_ch;
                    let play_end = if front.buf.play_length > 0 {
                        (front.buf.play_begin + front.buf.play_length).min(total_frames)
                    } else {
                        total_frames
                    };
                    if total_frames == 0 || front.cursor_frames >= play_end as f64 {
                        src.queue.pop_front();
                        continue;
                    }

                    let idx0 = front.cursor_frames.floor() as usize;
                    let frac = (front.cursor_frames - idx0 as f64) as f32;
                    let idx1 = (idx0 + 1).min(play_end - 1);

                    for ch in 0..src_ch {
                        let s0 = front.buf.samples[idx0 * src_ch + ch];
                        let s1 = front.buf.samples[idx1 * src_ch + ch];
                        let sample = (s0 + (s1 - s0) * frac)
                            * src.volume
                            * src.channel_volumes.get(ch).copied().unwrap_or(1.0);
                        rendered[f * src_ch + ch] = sample;
                    }
                    src.samples_played += 1;
                    front.cursor_frames += step;

                    // Handle loop region.
                    let loop_start = front.buf.loop_begin;
                    let loop_end = if front.buf.loop_length > 0 {
                        (loop_start + front.buf.loop_length).min(play_end)
                    } else {
                        play_end
                    };
                    if front.loops_remaining > 0 && front.cursor_frames >= loop_end as f64 {
                        if front.loops_remaining != XAUDIO2_LOOP_INFINITE {
                            front.loops_remaining -= 1;
                        }
                        let span = (loop_end - loop_start).max(1) as f64;
                        front.cursor_frames =
                            loop_start as f64 + ((front.cursor_frames - loop_end as f64) % span);
                    } else if front.cursor_frames >= play_end as f64 {
                        src.queue.pop_front();
                    }
                    break;
                }
            }

            for &dst_id in &src.output_voices {
                if let Some((dst_ch, dst_buf)) = voice_accum.get_mut(&dst_id) {
                    let matrix = src.output_matrices.get(&dst_id).map(|v| v.as_slice());
                    mix_with_matrix(&rendered, src_ch, dst_buf, *dst_ch, frame_count, matrix);
                }
            }
        }

        // 2. Evaluate submix voices ordered by processing_stage.
        let mut sub_order: Vec<(u32, u32)> = self
            .submixes
            .values()
            .map(|s| (s.processing_stage, s.id))
            .collect();
        sub_order.sort_unstable();

        for (_stage, sub_id) in sub_order {
            let sub = self.submixes.get(&sub_id).unwrap();
            let sub_buf = voice_accum
                .get(&sub_id)
                .map(|(_, b)| b.clone())
                .unwrap_or_default();
            let scaled: Vec<f32> = sub_buf.into_iter().map(|s| s * sub.volume).collect();
            for &dst_id in &sub.output_voices {
                if dst_id == sub_id {
                    continue;
                }
                if let Some((dst_ch, dst_buf)) = voice_accum.get_mut(&dst_id) {
                    let matrix = sub.output_matrices.get(&dst_id).map(|v| v.as_slice());
                    mix_with_matrix(&scaled, sub.channels, dst_buf, *dst_ch, frame_count, matrix);
                }
            }
        }

        // 3. Final mastering volume and stereo downmix/upmix.
        let (m_ch, m_buf) = voice_accum.remove(&master.id).unwrap();
        let mut stereo = vec![0.0f32; frame_count * 2];
        for f in 0..frame_count {
            let (l, r) = if m_ch == 1 {
                let s = m_buf[f] * master.volume;
                (s, s)
            } else {
                (
                    m_buf[f * m_ch] * master.volume,
                    m_buf[f * m_ch + 1] * master.volume,
                )
            };
            stereo[f * 2] = l.clamp(-1.0, 1.0);
            stereo[f * 2 + 1] = r.clamp(-1.0, 1.0);
        }
        Ok(stereo)
    }
}

fn mix_with_matrix(
    src: &[f32],
    src_ch: usize,
    dst: &mut [f32],
    dst_ch: usize,
    frame_count: usize,
    matrix: Option<&[f32]>,
) {
    for f in 0..frame_count {
        let s_base = f * src_ch;
        let d_base = f * dst_ch;
        if let Some(mat) = matrix {
            for dc in 0..dst_ch {
                let mut sum = 0.0f32;
                for sc in 0..src_ch {
                    sum += src[s_base + sc] * mat[dc * src_ch + sc];
                }
                dst[d_base + dc] += sum;
            }
        } else if src_ch == 1 {
            let v = src[s_base];
            for dc in 0..dst_ch {
                dst[d_base + dc] += v;
            }
        } else {
            for dc in 0..dst_ch {
                let sc = dc.min(src_ch - 1);
                dst[d_base + dc] += src[s_base + sc];
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dsound_db_pan_and_3d_spatial_mixing() {
        assert!((dsound_db_to_gain(0) - 1.0).abs() < 1e-6);
        assert_eq!(dsound_db_to_gain(-10_000), 0.0);
        // -600 hundredths dB is ~0.501 linear gain.
        assert!((dsound_db_to_gain(-600) - 0.5011872).abs() < 1e-3);

        let (pl, pr) = dsound_pan_gains(DSBPAN_LEFT);
        assert_eq!(pl, 1.0);
        assert_eq!(pr, 0.0);

        let mut ds = DirectSound8::new(48_000).unwrap();
        let _primary = ds
            .create_sound_buffer(DsBufferDesc {
                flags: DSBCAPS_PRIMARYBUFFER,
                buffer_bytes: 0,
                format: DsWaveFormat::pcm16(2, 48_000),
            })
            .unwrap();

        // Mono 16-bit PCM DC signal (+16384 = 0.5) placed to the listener's right (+X).
        let mut pcm = Vec::new();
        for _ in 0..64 {
            pcm.extend_from_slice(&16384i16.to_le_bytes());
        }
        let sec = ds
            .create_sound_buffer(DsBufferDesc {
                flags: DSBCAPS_CTRL3D | DSBCAPS_CTRLVOLUME,
                buffer_bytes: pcm.len(),
                format: DsWaveFormat::pcm16(1, 48_000),
            })
            .unwrap();
        ds.write_pcm(sec, 0, &pcm).unwrap();
        ds.set_3d_buffer(
            sec,
            Ds3dBuffer {
                position: [2.0, 0.0, 0.0],
                min_distance: 1.0,
                max_distance: 100.0,
                mode: Ds3dMode::Normal,
                ..Ds3dBuffer::default()
            },
        )
        .unwrap();
        ds.play(sec, DSBPLAY_LOOPING).unwrap();

        let mix = ds.mix_frames(128);
        assert_eq!(mix.len(), 256);
        // Source is at +X (hard right) at distance 2.0 -> attenuation = 0.5, right > left.
        assert!(mix[1] > 0.24 && mix[1] < 0.26);
        assert!(mix[0].abs() < 1e-4);
        assert!(ds.is_playing(sec).unwrap());
    }

    #[test]
    fn xaudio2_voice_graph_pitch_and_gain_matrix() {
        let mut xa = XAudio2Engine::new();
        let master = xa.create_mastering_voice(2, 48_000).unwrap();
        let submix = xa.create_submix_voice(2, 48_000, 0).unwrap();
        let src = xa.create_source_voice(1, 48_000).unwrap();

        xa.set_output_voices(src, &[submix]).unwrap();
        // Route mono source: 0.25 to Left, 0.75 to Right.
        xa.set_output_matrix(src, submix, 1, 2, &[0.25, 0.75])
            .unwrap();
        xa.set_voice_volume(submix, 0.5).unwrap();
        xa.set_voice_volume(master, 1.0).unwrap();
        xa.set_frequency_ratio(src, 2.0).unwrap();

        // Linear ramp 0.0..1.0 over 16 frames.
        let samples: Vec<f32> = (0..16).map(|i| i as f32 / 16.0).collect();
        xa.submit_source_buffer(src, XAudio2Buffer::from_samples(samples))
            .unwrap();
        xa.start_source(src).unwrap();

        let out = xa.process_frames(8).unwrap();
        // Frame 1 reads source index 2 (because freq_ratio = 2.0) -> value 2/16 = 0.125.
        // Scaled by submix 0.5 and matrix [0.25, 0.75]:
        assert!((out[2] - 0.125 * 0.5 * 0.25).abs() < 1e-5);
        assert!((out[3] - 0.125 * 0.5 * 0.75).abs() < 1e-5);
        assert_eq!(xa.get_source_state(src).unwrap().buffers_queued, 0);
    }
}
