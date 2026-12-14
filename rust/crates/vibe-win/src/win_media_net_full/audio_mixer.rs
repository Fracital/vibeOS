//! Complete 48 kHz stereo f32 PCM software audio mixer (`AudioEngine` / `audiodg`).
//!
//! Implements:
//! - WASAPI `IAudioClient`, `IAudioRenderClient`, and `IAudioCaptureClient` (with microphone ring buffer)
//! - `winmm` `waveOutOpen`/`waveOutWrite`, `waveInOpen`/`waveInAddBuffer`, and `PlaySound` WAV parser/resampler
//! - `midiOutShortMsg` General MIDI polyphonic wavetable/FM synthesizer with ADSR envelopes
//! - DirectSound and XAudio2 secondary voice buffers with per-voice volume, pan, pitch resampling, and looping
//!
//! Pure `core` + `alloc` (zero `std::` imports) for native and `wasm32-unknown-unknown` compatibility.

use super::alloc::collections::BTreeMap;
use super::alloc::vec;
use super::alloc::vec::Vec;

/// Master mixer sample rate in Hz.
pub const MIXER_SAMPLE_RATE: u32 = 48_000;
/// Master mixer channel count (interleaved stereo: left, right).
pub const MIXER_CHANNELS: usize = 2;

/// `PlaySound` flag: synchronous playback.
pub const SND_SYNC: u32 = 0x0000;
/// `PlaySound` flag: asynchronous playback.
pub const SND_ASYNC: u32 = 0x0001;
/// `PlaySound` flag: source is an in-memory WAV image.
pub const SND_MEMORY: u32 = 0x0004;
/// `PlaySound` flag: loop until stopped.
pub const SND_LOOP: u32 = 0x0008;
/// `PlaySound` flag: stop all playing `PlaySound` voices.
pub const SND_PURGE: u32 = 0x0040;

/// Wave header flags.
pub const WHDR_DONE: u32 = 0x0000_0001;
pub const WHDR_PREPARED: u32 = 0x0000_0002;
pub const WHDR_INQUEUE: u32 = 0x0000_0010;

/// Audio subsystem error type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AudioError {
    InvalidWavHeader,
    UnsupportedWavFormat(u16, u16),
    InvalidHandle,
    InvalidState,
    InvalidParameter,
    BufferFull,
    BufferEmpty,
}

// ---------------------------------------------------------------------------
// Pure-core floating-point math helpers (no std::f32 dependency)
// ---------------------------------------------------------------------------

const PI: f32 = core::f32::consts::PI;
const TAU: f32 = core::f32::consts::TAU;

/// Pure-core floor for finite f32 values.
#[inline]
pub fn floor_f32(x: f32) -> f32 {
    let i = x as i32;
    let f = i as f32;
    if x < f {
        f - 1.0
    } else {
        f
    }
}

/// Pure-core sine approximation accurate to < 1e-4 across all real inputs.
#[inline]
pub fn sin_f32(mut x: f32) -> f32 {
    // Reduce to [-PI, PI]
    let k = floor_f32((x + PI) / TAU);
    x -= k * TAU;
    // Fold into [-PI/2, PI/2]
    let half_pi = PI * 0.5;
    if x > half_pi {
        x = PI - x;
    } else if x < -half_pi {
        x = -PI - x;
    }
    let x2 = x * x;
    // 7th-order Taylor polynomial: x - x^3/6 + x^5/120 - x^7/5040
    x * (1.0 - x2 * (1.0 / 6.0 - x2 * (1.0 / 120.0 - x2 * (1.0 / 5040.0))))
}

/// Pure-core base-2 exponential (`2.0^x`) using IEEE-754 exponent + 4th-order polynomial.
#[inline]
pub fn pow2_f32(x: f32) -> f32 {
    let clamped = x.clamp(-126.0, 126.0);
    let xi = floor_f32(clamped);
    let xf = clamped - xi;
    // 2^xi via IEEE-754 float bits
    let exp_bits = (((xi as i32) + 127) as u32) << 23;
    let int_pow = f32::from_bits(exp_bits);
    // 2^xf on [0, 1) via Horner polynomial
    let frac_pow = 1.0
        + xf * (0.693_147_2
            + xf * (0.240_226_5 + xf * (0.055_504_11 + xf * 0.009_618_129)));
    int_pow * frac_pow
}

/// Converts a MIDI note number (0..=127, A4 = 69 -> 440 Hz) to frequency in Hz.
#[inline]
pub fn midi_note_to_hz(note: u8) -> f32 {
    440.0 * pow2_f32((note as f32 - 69.0) / 12.0)
}

/// Converts DirectSound attenuation in hundredths of a dB (`-10000..=0`) to linear gain.
#[inline]
pub fn millibels_to_gain(mb: i32) -> f32 {
    if mb <= -10_000 {
        return 0.0;
    }
    if mb >= 0 {
        return 1.0;
    }
    // 10^(mb / 2000) = 2^(mb * log2(10) / 2000)
    let log2_10 = 3.321_928_f32;
    pow2_f32((mb as f32) * log2_10 / 2000.0)
}

// ---------------------------------------------------------------------------
// WAVEFORMATEX and RIFF/WAV parser + encoder + resampler
// ---------------------------------------------------------------------------

/// Windows `WAVEFORMATEX` structure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WaveFormatEx {
    pub format_tag: u16,
    pub channels: u16,
    pub samples_per_sec: u32,
    pub avg_bytes_per_sec: u32,
    pub block_align: u16,
    pub bits_per_sample: u16,
    pub cb_size: u16,
}

impl WaveFormatEx {
    /// PCM format tag (`WAVE_FORMAT_PCM`).
    pub const TAG_PCM: u16 = 1;
    /// IEEE float format tag (`WAVE_FORMAT_IEEE_FLOAT`).
    pub const TAG_IEEE_FLOAT: u16 = 3;

    /// Constructs a PCM `WaveFormatEx`.
    pub fn pcm(samples_per_sec: u32, channels: u16, bits_per_sample: u16) -> Self {
        let block_align = channels.saturating_mul(bits_per_sample / 8);
        let avg_bytes_per_sec = samples_per_sec.saturating_mul(block_align as u32);
        Self {
            format_tag: Self::TAG_PCM,
            channels,
            samples_per_sec,
            avg_bytes_per_sec,
            block_align,
            bits_per_sample,
            cb_size: 0,
        }
    }

    /// Constructs the 48 kHz stereo 32-bit float mix format.
    pub fn mix_format() -> Self {
        Self {
            format_tag: Self::TAG_IEEE_FLOAT,
            channels: MIXER_CHANNELS as u16,
            samples_per_sec: MIXER_SAMPLE_RATE,
            avg_bytes_per_sec: MIXER_SAMPLE_RATE * (MIXER_CHANNELS as u32) * 4,
            block_align: (MIXER_CHANNELS as u16) * 4,
            bits_per_sample: 32,
            cb_size: 0,
        }
    }
}

/// Decoded WAV file payload.
#[derive(Debug, Clone)]
pub struct WavData {
    pub format: WaveFormatEx,
    /// Decoded samples in `[-1.0, 1.0]` interleaved by `format.channels`.
    pub samples: Vec<f32>,
}

/// Decodes raw PCM bytes according to `format` into `f32` samples in `[-1.0, 1.0]`.
pub fn decode_pcm_bytes(format: &WaveFormatEx, data: &[u8]) -> Result<Vec<f32>, AudioError> {
    if format.channels == 0 || format.samples_per_sec == 0 {
        return Err(AudioError::InvalidParameter);
    }
    match (format.format_tag, format.bits_per_sample) {
        (WaveFormatEx::TAG_PCM, 8) => {
            let mut out = Vec::with_capacity(data.len());
            for &b in data {
                out.push((b as f32 - 128.0) / 128.0);
            }
            Ok(out)
        }
        (WaveFormatEx::TAG_PCM, 16) => {
            let count = data.len() / 2;
            let mut out = Vec::with_capacity(count);
            for chunk in data.chunks_exact(2) {
                let v = i16::from_le_bytes([chunk[0], chunk[1]]);
                out.push((v as f32) / 32768.0);
            }
            Ok(out)
        }
        (WaveFormatEx::TAG_PCM, 24) => {
            let count = data.len() / 3;
            let mut out = Vec::with_capacity(count);
            for chunk in data.chunks_exact(3) {
                let raw = (chunk[0] as i32)
                    | ((chunk[1] as i32) << 8)
                    | (((chunk[2] as i8) as i32) << 16);
                out.push((raw as f32) / 8_388_608.0);
            }
            Ok(out)
        }
        (WaveFormatEx::TAG_PCM, 32) => {
            let count = data.len() / 4;
            let mut out = Vec::with_capacity(count);
            for chunk in data.chunks_exact(4) {
                let v = i32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                out.push((v as f32) / 2_147_483_648.0);
            }
            Ok(out)
        }
        (WaveFormatEx::TAG_IEEE_FLOAT, 32) => {
            let count = data.len() / 4;
            let mut out = Vec::with_capacity(count);
            for chunk in data.chunks_exact(4) {
                out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
            }
            Ok(out)
        }
        (tag, bits) => Err(AudioError::UnsupportedWavFormat(tag, bits)),
    }
}

/// Encodes `f32` samples in `[-1.0, 1.0]` into raw bytes matching `format`.
pub fn encode_pcm_bytes(format: &WaveFormatEx, samples: &[f32]) -> Result<Vec<u8>, AudioError> {
    match (format.format_tag, format.bits_per_sample) {
        (WaveFormatEx::TAG_PCM, 8) => {
            let mut out = Vec::with_capacity(samples.len());
            for &s in samples {
                let v = ((s.clamp(-1.0, 1.0) * 127.0) + 128.0) as u8;
                out.push(v);
            }
            Ok(out)
        }
        (WaveFormatEx::TAG_PCM, 16) => {
            let mut out = Vec::with_capacity(samples.len() * 2);
            for &s in samples {
                let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
                out.extend_from_slice(&v.to_le_bytes());
            }
            Ok(out)
        }
        (WaveFormatEx::TAG_IEEE_FLOAT, 32) => {
            let mut out = Vec::with_capacity(samples.len() * 4);
            for &s in samples {
                out.extend_from_slice(&s.to_le_bytes());
            }
            Ok(out)
        }
        (tag, bits) => Err(AudioError::UnsupportedWavFormat(tag, bits)),
    }
}

/// Parses a RIFF/WAVE file into `WavData`.
pub fn parse_wav(bytes: &[u8]) -> Result<WavData, AudioError> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(AudioError::InvalidWavHeader);
    }
    let mut pos = 12usize;
    let mut format: Option<WaveFormatEx> = None;
    let mut data_slice: Option<&[u8]> = None;

    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        pos += 8;
        if pos + size > bytes.len() {
            return Err(AudioError::InvalidWavHeader);
        }
        let chunk = &bytes[pos..pos + size];
        if id == b"fmt " {
            if chunk.len() < 16 {
                return Err(AudioError::InvalidWavHeader);
            }
            let format_tag = u16::from_le_bytes([chunk[0], chunk[1]]);
            let channels = u16::from_le_bytes([chunk[2], chunk[3]]);
            let samples_per_sec = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]);
            let avg_bytes_per_sec = u32::from_le_bytes([chunk[8], chunk[9], chunk[10], chunk[11]]);
            let block_align = u16::from_le_bytes([chunk[12], chunk[13]]);
            let bits_per_sample = u16::from_le_bytes([chunk[14], chunk[15]]);
            let cb_size = if chunk.len() >= 18 {
                u16::from_le_bytes([chunk[16], chunk[17]])
            } else {
                0
            };
            format = Some(WaveFormatEx {
                format_tag,
                channels,
                samples_per_sec,
                avg_bytes_per_sec,
                block_align,
                bits_per_sample,
                cb_size,
            });
        } else if id == b"data" {
            data_slice = Some(chunk);
        }
        // RIFF chunks are word-aligned (padded to even byte boundary)
        pos += size + (size & 1);
    }

    let fmt = format.ok_or(AudioError::InvalidWavHeader)?;
    let raw = data_slice.ok_or(AudioError::InvalidWavHeader)?;
    let samples = decode_pcm_bytes(&fmt, raw)?;
    Ok(WavData {
        format: fmt,
        samples,
    })
}

/// Encodes `f32` samples as a standard 16-bit PCM RIFF/WAVE file.
pub fn encode_wav_pcm16(sample_rate: u32, channels: u16, samples: &[f32]) -> Vec<u8> {
    let fmt = WaveFormatEx::pcm(sample_rate, channels, 16);
    let data_bytes = samples.len() * 2;
    let riff_size = 36usize.saturating_add(data_bytes);
    let mut out = Vec::with_capacity(44 + data_bytes);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(riff_size as u32).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&fmt.format_tag.to_le_bytes());
    out.extend_from_slice(&fmt.channels.to_le_bytes());
    out.extend_from_slice(&fmt.samples_per_sec.to_le_bytes());
    out.extend_from_slice(&fmt.avg_bytes_per_sec.to_le_bytes());
    out.extend_from_slice(&fmt.block_align.to_le_bytes());
    out.extend_from_slice(&fmt.bits_per_sample.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data_bytes as u32).to_le_bytes());
    for &s in samples {
        let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// Linearly resamples mono or stereo `f32` PCM from `src_rate` to 48 kHz interleaved stereo.
pub fn resample_to_48k_stereo(src: &[f32], src_rate: u32, src_channels: u16) -> Vec<f32> {
    if src.is_empty() || src_rate == 0 || src_channels == 0 {
        return Vec::new();
    }
    let ch = src_channels as usize;
    let src_frames = src.len() / ch;
    if src_frames == 0 {
        return Vec::new();
    }
    let dst_frames = (((src_frames as u64) * (MIXER_SAMPLE_RATE as u64)) / (src_rate as u64))
        .max(1) as usize;
    let mut out = Vec::with_capacity(dst_frames * MIXER_CHANNELS);
    let ratio = (src_rate as f64) / (MIXER_SAMPLE_RATE as f64);

    for i in 0..dst_frames {
        let pos = (i as f64) * ratio;
        let idx0 = (pos as usize).min(src_frames - 1);
        let idx1 = (idx0 + 1).min(src_frames - 1);
        let frac = (pos - (idx0 as f64)) as f32;

        let (l0, r0) = if ch == 1 {
            let s = src[idx0];
            (s, s)
        } else {
            (src[idx0 * ch], src[idx0 * ch + 1])
        };
        let (l1, r1) = if ch == 1 {
            let s = src[idx1];
            (s, s)
        } else {
            (src[idx1 * ch], src[idx1 * ch + 1])
        };

        out.push(l0 + (l1 - l0) * frac);
        out.push(r0 + (r1 - r0) * frac);
    }
    out
}

/// Converts 48 kHz stereo `f32` frames to an arbitrary target sample rate and channel count.
pub fn resample_from_48k_stereo(src_stereo: &[f32], dst_rate: u32, dst_channels: u16) -> Vec<f32> {
    if src_stereo.len() < 2 || dst_rate == 0 || dst_channels == 0 {
        return Vec::new();
    }
    let src_frames = src_stereo.len() / 2;
    let dst_frames = (((src_frames as u64) * (dst_rate as u64)) / (MIXER_SAMPLE_RATE as u64))
        .max(1) as usize;
    let ch = dst_channels as usize;
    let mut out = Vec::with_capacity(dst_frames * ch);
    let ratio = (MIXER_SAMPLE_RATE as f64) / (dst_rate as f64);

    for i in 0..dst_frames {
        let pos = (i as f64) * ratio;
        let idx0 = (pos as usize).min(src_frames - 1);
        let idx1 = (idx0 + 1).min(src_frames - 1);
        let frac = (pos - (idx0 as f64)) as f32;

        let l = src_stereo[idx0 * 2] + (src_stereo[idx1 * 2] - src_stereo[idx0 * 2]) * frac;
        let r = src_stereo[idx0 * 2 + 1]
            + (src_stereo[idx1 * 2 + 1] - src_stereo[idx0 * 2 + 1]) * frac;
        if ch == 1 {
            out.push((l + r) * 0.5);
        } else {
            out.push(l);
            out.push(r);
            for _ in 2..ch {
                out.push(0.0);
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Stereo f32 PCM Ring Buffer
// ---------------------------------------------------------------------------

/// Fixed-capacity ring buffer of interleaved stereo `f32` audio frames.
#[derive(Debug, Clone)]
pub struct PcmRingBuffer {
    buf: Vec<f32>,
    capacity_frames: usize,
    read_pos: usize,
    write_pos: usize,
    len_frames: usize,
}

impl PcmRingBuffer {
    pub fn new(capacity_frames: usize) -> Self {
        let cap = capacity_frames.max(1);
        Self {
            buf: vec![0.0; cap * MIXER_CHANNELS],
            capacity_frames: cap,
            read_pos: 0,
            write_pos: 0,
            len_frames: 0,
        }
    }

    pub fn capacity_frames(&self) -> usize {
        self.capacity_frames
    }

    pub fn available_frames(&self) -> usize {
        self.len_frames
    }

    pub fn free_frames(&self) -> usize {
        self.capacity_frames - self.len_frames
    }

    pub fn clear(&mut self) {
        self.read_pos = 0;
        self.write_pos = 0;
        self.len_frames = 0;
    }

    /// Writes interleaved stereo `f32` frames. Returns the number of frames written.
    pub fn write_frames(&mut self, stereo_samples: &[f32]) -> usize {
        let req_frames = stereo_samples.len() / MIXER_CHANNELS;
        let to_write = req_frames.min(self.free_frames());
        for i in 0..to_write {
            let dst = self.write_pos * MIXER_CHANNELS;
            self.buf[dst] = stereo_samples[i * 2];
            self.buf[dst + 1] = stereo_samples[i * 2 + 1];
            self.write_pos = (self.write_pos + 1) % self.capacity_frames;
        }
        self.len_frames += to_write;
        to_write
    }

    /// Reads up to `max_frames` interleaved stereo frames into `out`. Returns frames read.
    pub fn read_frames(&mut self, max_frames: usize, out: &mut Vec<f32>) -> usize {
        let to_read = max_frames.min(self.len_frames);
        out.reserve(to_read * MIXER_CHANNELS);
        for _ in 0..to_read {
            let src = self.read_pos * MIXER_CHANNELS;
            out.push(self.buf[src]);
            out.push(self.buf[src + 1]);
            self.read_pos = (self.read_pos + 1) % self.capacity_frames;
        }
        self.len_frames -= to_read;
        to_read
    }

    /// Reads up to `max_frames` and adds them into `mix_dst` with gain.
    pub fn mix_into(&mut self, max_frames: usize, mix_dst: &mut [f32], gain: f32) -> usize {
        let to_read = max_frames.min(self.len_frames).min(mix_dst.len() / 2);
        for i in 0..to_read {
            let src = self.read_pos * MIXER_CHANNELS;
            mix_dst[i * 2] += self.buf[src] * gain;
            mix_dst[i * 2 + 1] += self.buf[src + 1] * gain;
            self.read_pos = (self.read_pos + 1) % self.capacity_frames;
        }
        self.len_frames -= to_read;
        to_read
    }
}

// ---------------------------------------------------------------------------
// WASAPI: IAudioClient / IAudioRenderClient / IAudioCaptureClient
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WasapiShareMode {
    Shared,
    Exclusive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WasapiDataFlow {
    Render,
    Capture,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WasapiClientState {
    Uninitialized,
    Initialized,
    Started,
    Stopped,
}

/// Handle to a WASAPI `IAudioClient` instance owned by [`AudioEngine`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WasapiClientId(pub u32);

/// WASAPI `IAudioClient` state.
#[derive(Debug, Clone)]
pub struct WasapiAudioClient {
    pub id: WasapiClientId,
    pub data_flow: WasapiDataFlow,
    pub share_mode: WasapiShareMode,
    pub state: WasapiClientState,
    pub format: WaveFormatEx,
    pub buffer: PcmRingBuffer,
    pub volume: f32,
    /// Staging buffer for active `GetBuffer` / `ReleaseBuffer` calls.
    staging: Vec<f32>,
    buffer_locked: bool,
}

impl WasapiAudioClient {
    pub fn new(id: WasapiClientId, data_flow: WasapiDataFlow) -> Self {
        Self {
            id,
            data_flow,
            share_mode: WasapiShareMode::Shared,
            state: WasapiClientState::Uninitialized,
            format: WaveFormatEx::mix_format(),
            buffer: PcmRingBuffer::new(4800),
            volume: 1.0,
            staging: Vec::new(),
            buffer_locked: false,
        }
    }

    /// `IAudioClient::Initialize`.
    pub fn initialize(
        &mut self,
        share_mode: WasapiShareMode,
        buffer_duration_hns: u64,
        format: WaveFormatEx,
    ) -> Result<(), AudioError> {
        if self.state != WasapiClientState::Uninitialized {
            return Err(AudioError::InvalidState);
        }
        if format.samples_per_sec == 0 || format.channels == 0 {
            return Err(AudioError::InvalidParameter);
        }
        // 10,000,000 HNS = 1 second.
        let frames = ((buffer_duration_hns * (MIXER_SAMPLE_RATE as u64)) / 10_000_000).max(480);
        self.share_mode = share_mode;
        self.format = format;
        self.buffer = PcmRingBuffer::new(frames as usize);
        self.state = WasapiClientState::Initialized;
        Ok(())
    }

    pub fn get_buffer_size(&self) -> usize {
        self.buffer.capacity_frames()
    }

    pub fn get_current_padding(&self) -> usize {
        self.buffer.available_frames()
    }

    pub fn start(&mut self) -> Result<(), AudioError> {
        match self.state {
            WasapiClientState::Initialized | WasapiClientState::Stopped => {
                self.state = WasapiClientState::Started;
                Ok(())
            }
            _ => Err(AudioError::InvalidState),
        }
    }

    pub fn stop(&mut self) -> Result<(), AudioError> {
        if self.state == WasapiClientState::Started {
            self.state = WasapiClientState::Stopped;
            Ok(())
        } else {
            Err(AudioError::InvalidState)
        }
    }

    pub fn reset(&mut self) -> Result<(), AudioError> {
        if self.state == WasapiClientState::Started {
            return Err(AudioError::InvalidState);
        }
        self.buffer.clear();
        Ok(())
    }

    /// `IAudioRenderClient::GetBuffer`.
    pub fn render_get_buffer(&mut self, num_frames: usize) -> Result<&mut [f32], AudioError> {
        if self.data_flow != WasapiDataFlow::Render || self.buffer_locked {
            return Err(AudioError::InvalidState);
        }
        if num_frames > self.buffer.free_frames() {
            return Err(AudioError::BufferFull);
        }
        self.staging.clear();
        self.staging.resize(num_frames * MIXER_CHANNELS, 0.0);
        self.buffer_locked = true;
        Ok(&mut self.staging)
    }

    /// `IAudioRenderClient::ReleaseBuffer`.
    pub fn render_release_buffer(
        &mut self,
        num_frames_written: usize,
        silent: bool,
    ) -> Result<(), AudioError> {
        if self.data_flow != WasapiDataFlow::Render || !self.buffer_locked {
            return Err(AudioError::InvalidState);
        }
        let max_frames = self.staging.len() / MIXER_CHANNELS;
        if num_frames_written > max_frames {
            return Err(AudioError::InvalidParameter);
        }
        if silent {
            for s in &mut self.staging[..num_frames_written * MIXER_CHANNELS] {
                *s = 0.0;
            }
        }
        self.buffer
            .write_frames(&self.staging[..num_frames_written * MIXER_CHANNELS]);
        self.buffer_locked = false;
        Ok(())
    }

    /// `IAudioCaptureClient::GetNextPacketSize`.
    pub fn capture_get_next_packet_size(&self) -> usize {
        if self.data_flow != WasapiDataFlow::Capture {
            return 0;
        }
        self.buffer.available_frames()
    }

    /// `IAudioCaptureClient::GetBuffer`.
    pub fn capture_get_buffer(&mut self) -> Result<Vec<f32>, AudioError> {
        if self.data_flow != WasapiDataFlow::Capture || self.buffer_locked {
            return Err(AudioError::InvalidState);
        }
        let avail = self.buffer.available_frames();
        if avail == 0 {
            return Err(AudioError::BufferEmpty);
        }
        self.staging.clear();
        self.buffer.read_frames(avail, &mut self.staging);
        self.buffer_locked = true;
        Ok(self.staging.clone())
    }

    /// `IAudioCaptureClient::ReleaseBuffer`.
    pub fn capture_release_buffer(&mut self, _num_frames_read: usize) -> Result<(), AudioError> {
        if self.data_flow != WasapiDataFlow::Capture || !self.buffer_locked {
            return Err(AudioError::InvalidState);
        }
        self.staging.clear();
        self.buffer_locked = false;
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// winmm: waveOut / waveIn
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WaveOutHandle(pub u32);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WaveInHandle(pub u32);

/// Windows `WAVEHDR` buffer descriptor.
#[derive(Debug, Clone)]
pub struct WaveHdr {
    pub data: Vec<u8>,
    pub bytes_recorded: usize,
    pub flags: u32,
}

#[derive(Debug, Clone)]
struct WaveOutDevice {
    format: WaveFormatEx,
    buffer: PcmRingBuffer,
    volume_left: f32,
    volume_right: f32,
}

#[derive(Debug, Clone)]
struct WaveInDevice {
    format: WaveFormatEx,
    recording: bool,
    pending_headers: Vec<WaveHdr>,
    completed_headers: Vec<WaveHdr>,
}

// ---------------------------------------------------------------------------
// DirectSound / XAudio2 Secondary Voice Buffer
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct VoiceId(pub u32);

/// Secondary audio voice buffer supporting DirectSound and XAudio2 playback.
#[derive(Debug, Clone)]
pub struct SecondaryVoice {
    pub id: VoiceId,
    /// Interleaved stereo `f32` PCM samples at `sample_rate`.
    pub samples: Vec<f32>,
    pub sample_rate: u32,
    /// Current fractional frame cursor.
    pub position: f64,
    /// Linear gain (`0.0..=2.0`).
    pub volume: f32,
    /// Stereo pan (`-1.0` full left, `0.0` center, `+1.0` full right).
    pub pan: f32,
    /// Pitch ratio (`1.0` = nominal, `2.0` = one octave up, `0.5` = one octave down).
    pub pitch: f32,
    pub looping: bool,
    pub playing: bool,
    pub is_play_sound: bool,
}

impl SecondaryVoice {
    pub fn frame_count(&self) -> usize {
        self.samples.len() / MIXER_CHANNELS
    }

    fn mix_into(&mut self, mix_dst: &mut [f32]) {
        if !self.playing || self.samples.len() < 2 {
            return;
        }
        let total_frames = self.frame_count();
        let out_frames = mix_dst.len() / MIXER_CHANNELS;
        let step = ((self.sample_rate as f64) / (MIXER_SAMPLE_RATE as f64))
            * (self.pitch.clamp(0.125, 4.0) as f64);

        let pan = self.pan.clamp(-1.0, 1.0);
        let gain_l = self.volume * if pan > 0.0 { 1.0 - pan } else { 1.0 };
        let gain_r = self.volume * if pan < 0.0 { 1.0 + pan } else { 1.0 };

        for i in 0..out_frames {
            if self.position >= (total_frames as f64) {
                if self.looping {
                    self.position %= total_frames as f64;
                } else {
                    self.playing = false;
                    break;
                }
            }
            let idx0 = (self.position as usize).min(total_frames - 1);
            let idx1 = if idx0 + 1 < total_frames {
                idx0 + 1
            } else if self.looping {
                0
            } else {
                idx0
            };
            let frac = (self.position - (idx0 as f64)) as f32;

            let l0 = self.samples[idx0 * 2];
            let r0 = self.samples[idx0 * 2 + 1];
            let l1 = self.samples[idx1 * 2];
            let r1 = self.samples[idx1 * 2 + 1];

            let l = l0 + (l1 - l0) * frac;
            let r = r0 + (r1 - r0) * frac;

            mix_dst[i * 2] += l * gain_l;
            mix_dst[i * 2 + 1] += r * gain_r;
            self.position += step;
        }
    }
}

// ---------------------------------------------------------------------------
// General MIDI Polyphonic Wavetable / FM Synthesizer
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Waveform {
    Sine,
    Triangle,
    Sawtooth,
    Square,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EnvStage {
    Attack,
    Decay,
    Sustain,
    Release,
    Off,
}

#[derive(Debug, Clone, Copy)]
struct AdsrEnvelope {
    attack_s: f32,
    decay_s: f32,
    sustain_level: f32,
    release_s: f32,
    stage: EnvStage,
    level: f32,
}

impl AdsrEnvelope {
    fn new(attack_s: f32, decay_s: f32, sustain_level: f32, release_s: f32) -> Self {
        Self {
            attack_s: attack_s.max(0.001),
            decay_s: decay_s.max(0.001),
            sustain_level: sustain_level.clamp(0.0, 1.0),
            release_s: release_s.max(0.001),
            stage: EnvStage::Attack,
            level: 0.0,
        }
    }

    fn note_off(&mut self) {
        if self.stage != EnvStage::Off {
            self.stage = EnvStage::Release;
        }
    }

    fn step(&mut self, dt: f32) -> f32 {
        match self.stage {
            EnvStage::Attack => {
                self.level += dt / self.attack_s;
                if self.level >= 1.0 {
                    self.level = 1.0;
                    self.stage = EnvStage::Decay;
                }
            }
            EnvStage::Decay => {
                self.level -= dt * (1.0 - self.sustain_level) / self.decay_s;
                if self.level <= self.sustain_level {
                    self.level = self.sustain_level;
                    self.stage = EnvStage::Sustain;
                }
            }
            EnvStage::Sustain => {}
            EnvStage::Release => {
                self.level -= dt / self.release_s;
                if self.level <= 0.0 {
                    self.level = 0.0;
                    self.stage = EnvStage::Off;
                }
            }
            EnvStage::Off => {}
        }
        self.level
    }

    fn is_off(&self) -> bool {
        self.stage == EnvStage::Off
    }
}

#[derive(Debug, Clone, Copy)]
struct MidiPatch {
    waveform: Waveform,
    fm_ratio: f32,
    fm_index: f32,
    attack_s: f32,
    decay_s: f32,
    sustain_level: f32,
    release_s: f32,
}

fn gm_program_patch(program: u8) -> MidiPatch {
    match program {
        // Piano family (0..=7): FM electric/acoustic piano
        0..=7 => MidiPatch {
            waveform: Waveform::Sine,
            fm_ratio: 2.0,
            fm_index: 1.4,
            attack_s: 0.005,
            decay_s: 0.25,
            sustain_level: 0.35,
            release_s: 0.20,
        },
        // Organ (16..=23): warm triangle + harmonic
        16..=23 => MidiPatch {
            waveform: Waveform::Triangle,
            fm_ratio: 1.0,
            fm_index: 0.5,
            attack_s: 0.01,
            decay_s: 0.05,
            sustain_level: 0.85,
            release_s: 0.08,
        },
        // Bass (32..=39): punchy sawtooth
        32..=39 => MidiPatch {
            waveform: Waveform::Sawtooth,
            fm_ratio: 1.0,
            fm_index: 0.3,
            attack_s: 0.004,
            decay_s: 0.15,
            sustain_level: 0.55,
            release_s: 0.10,
        },
        // Strings / Pad (40..=55, 88..=95)
        40..=55 | 88..=95 => MidiPatch {
            waveform: Waveform::Sawtooth,
            fm_ratio: 1.0,
            fm_index: 0.15,
            attack_s: 0.08,
            decay_s: 0.20,
            sustain_level: 0.75,
            release_s: 0.30,
        },
        // Synth Square Lead (80)
        80 => MidiPatch {
            waveform: Waveform::Square,
            fm_ratio: 1.0,
            fm_index: 0.0,
            attack_s: 0.005,
            decay_s: 0.10,
            sustain_level: 0.70,
            release_s: 0.12,
        },
        // Synth Saw Lead (81)
        81 => MidiPatch {
            waveform: Waveform::Sawtooth,
            fm_ratio: 1.0,
            fm_index: 0.0,
            attack_s: 0.005,
            decay_s: 0.10,
            sustain_level: 0.70,
            release_s: 0.12,
        },
        // Default General MIDI patch
        _ => MidiPatch {
            waveform: Waveform::Triangle,
            fm_ratio: 2.0,
            fm_index: 0.6,
            attack_s: 0.01,
            decay_s: 0.18,
            sustain_level: 0.50,
            release_s: 0.15,
        },
    }
}

#[derive(Debug, Clone)]
struct MidiVoice {
    channel: u8,
    note: u8,
    velocity: f32,
    freq_hz: f32,
    phase: f32,
    fm_phase: f32,
    patch: MidiPatch,
    env: AdsrEnvelope,
}

impl MidiVoice {
    fn sample(&mut self, dt: f32) -> f32 {
        let env_gain = self.env.step(dt);
        if env_gain <= 0.0 {
            return 0.0;
        }
        let fm_mod = if self.patch.fm_index > 0.0 {
            sin_f32(self.fm_phase * TAU) * self.patch.fm_index * env_gain
        } else {
            0.0
        };
        let p = self.phase;
        let osc = match self.patch.waveform {
            Waveform::Sine => sin_f32(p * TAU + fm_mod),
            Waveform::Triangle => {
                let t = p - floor_f32(p);
                4.0 * if t < 0.5 { t } else { 1.0 - t } - 1.0
            }
            Waveform::Sawtooth => {
                let t = p - floor_f32(p);
                2.0 * t - 1.0
            }
            Waveform::Square => {
                let t = p - floor_f32(p);
                if t < 0.5 {
                    1.0
                } else {
                    -1.0
                }
            }
        };

        self.phase += self.freq_hz * dt;
        if self.phase >= 1.0 {
            self.phase -= floor_f32(self.phase);
        }
        self.fm_phase += self.freq_hz * self.patch.fm_ratio * dt;
        if self.fm_phase >= 1.0 {
            self.fm_phase -= floor_f32(self.fm_phase);
        }
        osc * env_gain * self.velocity * 0.25
    }
}

#[derive(Debug, Clone, Copy)]
struct MidiChannelState {
    program: u8,
    volume: f32,
    pan: f32,
}

impl Default for MidiChannelState {
    fn default() -> Self {
        Self {
            program: 0,
            volume: 1.0,
            pan: 0.0,
        }
    }
}

/// Polyphonic General MIDI wavetable/FM synthesizer.
#[derive(Debug, Clone)]
pub struct MidiSynth {
    channels: [MidiChannelState; 16],
    voices: Vec<MidiVoice>,
    max_voices: usize,
}

impl Default for MidiSynth {
    fn default() -> Self {
        Self::new()
    }
}

impl MidiSynth {
    pub fn new() -> Self {
        Self {
            channels: [MidiChannelState::default(); 16],
            voices: Vec::new(),
            max_voices: 32,
        }
    }

    pub fn active_voice_count(&self) -> usize {
        self.voices.len()
    }

    /// Processes a Windows `midiOutShortMsg` 32-bit packed MIDI message.
    pub fn short_msg(&mut self, msg: u32) {
        let status = (msg & 0xFF) as u8;
        let data1 = ((msg >> 8) & 0x7F) as u8;
        let data2 = ((msg >> 16) & 0x7F) as u8;
        let cmd = status & 0xF0;
        let ch = (status & 0x0F) as usize;

        match cmd {
            0x90 => {
                if data2 == 0 {
                    self.note_off(ch as u8, data1);
                } else {
                    self.note_on(ch as u8, data1, data2);
                }
            }
            0x80 => {
                self.note_off(ch as u8, data1);
            }
            0xC0 => {
                self.channels[ch].program = data1;
            }
            0xB0 => match data1 {
                7 => self.channels[ch].volume = (data2 as f32) / 127.0,
                10 => self.channels[ch].pan = ((data2 as f32) / 63.5) - 1.0,
                120 | 123 => {
                    for v in &mut self.voices {
                        if v.channel == ch as u8 {
                            v.env.note_off();
                        }
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }

    fn note_on(&mut self, channel: u8, note: u8, velocity: u8) {
        if self.voices.len() >= self.max_voices {
            self.voices.remove(0);
        }
        let patch = gm_program_patch(self.channels[channel as usize].program);
        let env = AdsrEnvelope::new(
            patch.attack_s,
            patch.decay_s,
            patch.sustain_level,
            patch.release_s,
        );
        self.voices.push(MidiVoice {
            channel,
            note,
            velocity: (velocity as f32) / 127.0,
            freq_hz: midi_note_to_hz(note),
            phase: 0.0,
            fm_phase: 0.0,
            patch,
            env,
        });
    }

    fn note_off(&mut self, channel: u8, note: u8) {
        for v in &mut self.voices {
            if v.channel == channel && v.note == note {
                v.env.note_off();
            }
        }
    }

    /// Mixes `mix_dst.len() / 2` stereo frames at 48 kHz into `mix_dst`.
    pub fn mix_into(&mut self, mix_dst: &mut [f32]) {
        if self.voices.is_empty() {
            return;
        }
        let dt = 1.0 / (MIXER_SAMPLE_RATE as f32);
        let frames = mix_dst.len() / MIXER_CHANNELS;
        for v in &mut self.voices {
            let ch = self.channels[v.channel as usize];
            let pan = ch.pan.clamp(-1.0, 1.0);
            let gain_l = ch.volume * if pan > 0.0 { 1.0 - pan } else { 1.0 };
            let gain_r = ch.volume * if pan < 0.0 { 1.0 + pan } else { 1.0 };
            for i in 0..frames {
                let s = v.sample(dt);
                mix_dst[i * 2] += s * gain_l;
                mix_dst[i * 2 + 1] += s * gain_r;
            }
        }
        self.voices.retain(|v| !v.env.is_off());
    }
}

// ---------------------------------------------------------------------------
// AudioEngine (audiodg) - Unified 48 kHz Stereo f32 PCM Software Mixer
// ---------------------------------------------------------------------------

/// Unified Windows audio engine (`audiodg`) mixing WASAPI, `winmm`, MIDI, DirectSound, and XAudio2.
#[derive(Debug, Clone)]
pub struct AudioEngine {
    pub master_volume: f32,
    pub muted: bool,
    next_id: u32,
    wasapi_clients: BTreeMap<WasapiClientId, WasapiAudioClient>,
    wave_out_devices: BTreeMap<WaveOutHandle, WaveOutDevice>,
    wave_in_devices: BTreeMap<WaveInHandle, WaveInDevice>,
    voices: BTreeMap<VoiceId, SecondaryVoice>,
    pub midi: MidiSynth,
    /// Shared microphone input ring buffer (48 kHz stereo f32).
    pub mic_ring: PcmRingBuffer,
}

impl Default for AudioEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl AudioEngine {
    pub fn new() -> Self {
        Self {
            master_volume: 1.0,
            muted: false,
            next_id: 1,
            wasapi_clients: BTreeMap::new(),
            wave_out_devices: BTreeMap::new(),
            wave_in_devices: BTreeMap::new(),
            voices: BTreeMap::new(),
            midi: MidiSynth::new(),
            mic_ring: PcmRingBuffer::new(MIXER_SAMPLE_RATE as usize),
        }
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        id
    }

    // -- WASAPI -------------------------------------------------------------

    pub fn wasapi_create_client(&mut self, data_flow: WasapiDataFlow) -> WasapiClientId {
        let id = WasapiClientId(self.alloc_id());
        self.wasapi_clients
            .insert(id, WasapiAudioClient::new(id, data_flow));
        id
    }

    pub fn wasapi_client(&self, id: WasapiClientId) -> Result<&WasapiAudioClient, AudioError> {
        self.wasapi_clients.get(&id).ok_or(AudioError::InvalidHandle)
    }

    pub fn wasapi_client_mut(
        &mut self,
        id: WasapiClientId,
    ) -> Result<&mut WasapiAudioClient, AudioError> {
        self.wasapi_clients
            .get_mut(&id)
            .ok_or(AudioError::InvalidHandle)
    }

    /// Feeds captured microphone frames (48 kHz stereo f32) into the engine.
    /// Distributes samples to all started WASAPI capture clients and recording `waveIn` devices.
    pub fn push_microphone_frames(&mut self, stereo_frames: &[f32]) {
        self.mic_ring.write_frames(stereo_frames);

        for client in self.wasapi_clients.values_mut() {
            if client.data_flow == WasapiDataFlow::Capture
                && client.state == WasapiClientState::Started
            {
                client.buffer.write_frames(stereo_frames);
            }
        }

        for dev in self.wave_in_devices.values_mut() {
            if !dev.recording {
                continue;
            }
            let resampled = resample_from_48k_stereo(
                stereo_frames,
                dev.format.samples_per_sec,
                dev.format.channels,
            );
            let encoded = match encode_pcm_bytes(&dev.format, &resampled) {
                Ok(b) => b,
                Err(_) => continue,
            };
            let mut offset = 0usize;
            while offset < encoded.len() && !dev.pending_headers.is_empty() {
                let hdr = &mut dev.pending_headers[0];
                let space = hdr.data.len().saturating_sub(hdr.bytes_recorded);
                let take = space.min(encoded.len() - offset);
                hdr.data[hdr.bytes_recorded..hdr.bytes_recorded + take]
                    .copy_from_slice(&encoded[offset..offset + take]);
                hdr.bytes_recorded += take;
                offset += take;
                if hdr.bytes_recorded >= hdr.data.len() {
                    let mut done = dev.pending_headers.remove(0);
                    done.flags = (done.flags & !WHDR_INQUEUE) | WHDR_DONE;
                    dev.completed_headers.push(done);
                }
            }
        }
    }

    // -- winmm waveOut / waveIn / PlaySound ---------------------------------

    pub fn wave_out_open(&mut self, format: WaveFormatEx) -> Result<WaveOutHandle, AudioError> {
        if format.samples_per_sec == 0 || format.channels == 0 {
            return Err(AudioError::InvalidParameter);
        }
        let handle = WaveOutHandle(self.alloc_id());
        self.wave_out_devices.insert(
            handle,
            WaveOutDevice {
                format,
                buffer: PcmRingBuffer::new(MIXER_SAMPLE_RATE as usize * 2),
                volume_left: 1.0,
                volume_right: 1.0,
            },
        );
        Ok(handle)
    }

    pub fn wave_out_write(
        &mut self,
        handle: WaveOutHandle,
        pcm_bytes: &[u8],
    ) -> Result<usize, AudioError> {
        let dev = self
            .wave_out_devices
            .get_mut(&handle)
            .ok_or(AudioError::InvalidHandle)?;
        let decoded = decode_pcm_bytes(&dev.format, pcm_bytes)?;
        let resampled = resample_to_48k_stereo(
            &decoded,
            dev.format.samples_per_sec,
            dev.format.channels,
        );
        Ok(dev.buffer.write_frames(&resampled))
    }

    pub fn wave_out_set_volume(
        &mut self,
        handle: WaveOutHandle,
        left: f32,
        right: f32,
    ) -> Result<(), AudioError> {
        let dev = self
            .wave_out_devices
            .get_mut(&handle)
            .ok_or(AudioError::InvalidHandle)?;
        dev.volume_left = left.clamp(0.0, 2.0);
        dev.volume_right = right.clamp(0.0, 2.0);
        Ok(())
    }

    pub fn wave_out_close(&mut self, handle: WaveOutHandle) -> Result<(), AudioError> {
        self.wave_out_devices
            .remove(&handle)
            .map(|_| ())
            .ok_or(AudioError::InvalidHandle)
    }

    pub fn wave_in_open(&mut self, format: WaveFormatEx) -> Result<WaveInHandle, AudioError> {
        if format.samples_per_sec == 0 || format.channels == 0 {
            return Err(AudioError::InvalidParameter);
        }
        let handle = WaveInHandle(self.alloc_id());
        self.wave_in_devices.insert(
            handle,
            WaveInDevice {
                format,
                recording: false,
                pending_headers: Vec::new(),
                completed_headers: Vec::new(),
            },
        );
        Ok(handle)
    }

    pub fn wave_in_add_buffer(
        &mut self,
        handle: WaveInHandle,
        capacity_bytes: usize,
    ) -> Result<(), AudioError> {
        let dev = self
            .wave_in_devices
            .get_mut(&handle)
            .ok_or(AudioError::InvalidHandle)?;
        dev.pending_headers.push(WaveHdr {
            data: vec![0u8; capacity_bytes],
            bytes_recorded: 0,
            flags: WHDR_PREPARED | WHDR_INQUEUE,
        });
        Ok(())
    }

    pub fn wave_in_start(&mut self, handle: WaveInHandle) -> Result<(), AudioError> {
        let dev = self
            .wave_in_devices
            .get_mut(&handle)
            .ok_or(AudioError::InvalidHandle)?;
        dev.recording = true;
        Ok(())
    }

    pub fn wave_in_stop(&mut self, handle: WaveInHandle) -> Result<(), AudioError> {
        let dev = self
            .wave_in_devices
            .get_mut(&handle)
            .ok_or(AudioError::InvalidHandle)?;
        dev.recording = false;
        Ok(())
    }

    pub fn wave_in_poll_completed(
        &mut self,
        handle: WaveInHandle,
    ) -> Result<Vec<WaveHdr>, AudioError> {
        let dev = self
            .wave_in_devices
            .get_mut(&handle)
            .ok_or(AudioError::InvalidHandle)?;
        let out = core::mem::take(&mut dev.completed_headers);
        Ok(out)
    }

    pub fn wave_in_close(&mut self, handle: WaveInHandle) -> Result<(), AudioError> {
        self.wave_in_devices
            .remove(&handle)
            .map(|_| ())
            .ok_or(AudioError::InvalidHandle)
    }

    /// `winmm!PlaySound` for in-memory WAV buffers.
    pub fn play_sound(&mut self, wav_bytes: Option<&[u8]>, flags: u32) -> Result<Option<VoiceId>, AudioError> {
        if (flags & SND_PURGE) != 0 || wav_bytes.is_none() {
            self.voices.retain(|_, v| !v.is_play_sound);
            if wav_bytes.is_none() {
                return Ok(None);
            }
        }
        let bytes = wav_bytes.ok_or(AudioError::InvalidParameter)?;
        let wav = parse_wav(bytes)?;
        let stereo_48k = resample_to_48k_stereo(
            &wav.samples,
            wav.format.samples_per_sec,
            wav.format.channels,
        );
        let id = VoiceId(self.alloc_id());
        self.voices.insert(
            id,
            SecondaryVoice {
                id,
                samples: stereo_48k,
                sample_rate: MIXER_SAMPLE_RATE,
                position: 0.0,
                volume: 1.0,
                pan: 0.0,
                pitch: 1.0,
                looping: (flags & SND_LOOP) != 0,
                playing: true,
                is_play_sound: true,
            },
        );
        Ok(Some(id))
    }

    /// `winmm!midiOutShortMsg`.
    pub fn midi_out_short_msg(&mut self, msg: u32) {
        self.midi.short_msg(msg);
    }

    // -- DirectSound / XAudio2 Secondary Voice Buffers ----------------------

    pub fn ds_create_sound_buffer(
        &mut self,
        format: WaveFormatEx,
        pcm_bytes: &[u8],
    ) -> Result<VoiceId, AudioError> {
        let decoded = decode_pcm_bytes(&format, pcm_bytes)?;
        let stereo = if format.channels == 1 {
            let mut s = Vec::with_capacity(decoded.len() * 2);
            for sample in decoded {
                s.push(sample);
                s.push(sample);
            }
            s
        } else {
            let ch = format.channels as usize;
            let frames = decoded.len() / ch;
            let mut s = Vec::with_capacity(frames * 2);
            for i in 0..frames {
                s.push(decoded[i * ch]);
                s.push(decoded[i * ch + 1]);
            }
            s
        };
        let id = VoiceId(self.alloc_id());
        self.voices.insert(
            id,
            SecondaryVoice {
                id,
                samples: stereo,
                sample_rate: format.samples_per_sec,
                position: 0.0,
                volume: 1.0,
                pan: 0.0,
                pitch: 1.0,
                looping: false,
                playing: false,
                is_play_sound: false,
            },
        );
        Ok(id)
    }

    pub fn ds_set_volume(&mut self, id: VoiceId, millibels: i32) -> Result<(), AudioError> {
        let v = self.voices.get_mut(&id).ok_or(AudioError::InvalidHandle)?;
        v.volume = millibels_to_gain(millibels);
        Ok(())
    }

    pub fn ds_set_pan(&mut self, id: VoiceId, millibels_pan: i32) -> Result<(), AudioError> {
        let v = self.voices.get_mut(&id).ok_or(AudioError::InvalidHandle)?;
        v.pan = (millibels_pan.clamp(-10_000, 10_000) as f32) / 10_000.0;
        Ok(())
    }

    pub fn ds_set_frequency(&mut self, id: VoiceId, hz: u32) -> Result<(), AudioError> {
        let v = self.voices.get_mut(&id).ok_or(AudioError::InvalidHandle)?;
        if hz == 0 || v.sample_rate == 0 {
            return Err(AudioError::InvalidParameter);
        }
        v.pitch = (hz as f32) / (v.sample_rate as f32);
        Ok(())
    }

    pub fn ds_play(&mut self, id: VoiceId, looping: bool) -> Result<(), AudioError> {
        let v = self.voices.get_mut(&id).ok_or(AudioError::InvalidHandle)?;
        v.looping = looping;
        v.playing = true;
        Ok(())
    }

    pub fn ds_stop(&mut self, id: VoiceId) -> Result<(), AudioError> {
        let v = self.voices.get_mut(&id).ok_or(AudioError::InvalidHandle)?;
        v.playing = false;
        Ok(())
    }

    /// XAudio2 `CreateSourceVoice`.
    pub fn xaudio2_create_source_voice(&mut self, format: WaveFormatEx) -> VoiceId {
        let id = VoiceId(self.alloc_id());
        self.voices.insert(
            id,
            SecondaryVoice {
                id,
                samples: Vec::new(),
                sample_rate: format.samples_per_sec.max(1),
                position: 0.0,
                volume: 1.0,
                pan: 0.0,
                pitch: 1.0,
                looping: false,
                playing: false,
                is_play_sound: false,
            },
        );
        id
    }

    /// XAudio2 `SubmitSourceBuffer`.
    pub fn xaudio2_submit_source_buffer(
        &mut self,
        id: VoiceId,
        format: WaveFormatEx,
        pcm_bytes: &[u8],
        looping: bool,
    ) -> Result<(), AudioError> {
        let decoded = decode_pcm_bytes(&format, pcm_bytes)?;
        let v = self.voices.get_mut(&id).ok_or(AudioError::InvalidHandle)?;
        v.sample_rate = format.samples_per_sec.max(1);
        v.looping = looping;
        if format.channels == 1 {
            for s in decoded {
                v.samples.push(s);
                v.samples.push(s);
            }
        } else {
            let ch = format.channels as usize;
            let frames = decoded.len() / ch;
            for i in 0..frames {
                v.samples.push(decoded[i * ch]);
                v.samples.push(decoded[i * ch + 1]);
            }
        }
        Ok(())
    }

    pub fn xaudio2_set_volume(&mut self, id: VoiceId, volume: f32) -> Result<(), AudioError> {
        let v = self.voices.get_mut(&id).ok_or(AudioError::InvalidHandle)?;
        v.volume = volume.clamp(0.0, 2.0);
        Ok(())
    }

    pub fn xaudio2_set_frequency_ratio(
        &mut self,
        id: VoiceId,
        ratio: f32,
    ) -> Result<(), AudioError> {
        let v = self.voices.get_mut(&id).ok_or(AudioError::InvalidHandle)?;
        v.pitch = ratio.clamp(0.125, 4.0);
        Ok(())
    }

    pub fn xaudio2_set_pan(&mut self, id: VoiceId, pan: f32) -> Result<(), AudioError> {
        let v = self.voices.get_mut(&id).ok_or(AudioError::InvalidHandle)?;
        v.pan = pan.clamp(-1.0, 1.0);
        Ok(())
    }

    pub fn xaudio2_start(&mut self, id: VoiceId) -> Result<(), AudioError> {
        let v = self.voices.get_mut(&id).ok_or(AudioError::InvalidHandle)?;
        v.playing = true;
        Ok(())
    }

    pub fn xaudio2_stop(&mut self, id: VoiceId) -> Result<(), AudioError> {
        let v = self.voices.get_mut(&id).ok_or(AudioError::InvalidHandle)?;
        v.playing = false;
        Ok(())
    }

    pub fn voice(&self, id: VoiceId) -> Option<&SecondaryVoice> {
        self.voices.get(&id)
    }

    // -- Master 48 kHz Stereo Mixdown ---------------------------------------

    /// Renders `num_frames` of interleaved 48 kHz stereo `f32` PCM by mixing all active sources.
    pub fn mix_frames(&mut self, num_frames: usize) -> Vec<f32> {
        let mut mix = vec![0.0f32; num_frames * MIXER_CHANNELS];
        if num_frames == 0 {
            return mix;
        }

        // 1. WASAPI render clients
        for client in self.wasapi_clients.values_mut() {
            if client.data_flow == WasapiDataFlow::Render
                && client.state == WasapiClientState::Started
            {
                client.buffer.mix_into(num_frames, &mut mix, client.volume);
            }
        }

        // 2. winmm waveOut devices
        let mut temp = Vec::new();
        for dev in self.wave_out_devices.values_mut() {
            temp.clear();
            let read = dev.buffer.read_frames(num_frames, &mut temp);
            for i in 0..read {
                mix[i * 2] += temp[i * 2] * dev.volume_left;
                mix[i * 2 + 1] += temp[i * 2 + 1] * dev.volume_right;
            }
        }

        // 3. DirectSound / XAudio2 / PlaySound secondary voices
        for voice in self.voices.values_mut() {
            voice.mix_into(&mut mix);
        }
        // Reap finished one-shot PlaySound voices
        self.voices.retain(|_, v| !(v.is_play_sound && !v.playing));

        // 4. General MIDI synthesizer
        self.midi.mix_into(&mut mix);

        // 5. Master gain + hard clamp to [-1.0, 1.0]
        let gain = if self.muted { 0.0 } else { self.master_volume };
        for s in &mut mix {
            *s = (*s * gain).clamp(-1.0, 1.0);
        }
        mix
    }

    /// Renders `num_frames` of interleaved 48 kHz stereo 16-bit signed PCM.
    pub fn mix_frames_i16(&mut self, num_frames: usize) -> Vec<i16> {
        let f32_mix = self.mix_frames(num_frames);
        let mut out = Vec::with_capacity(f32_mix.len());
        for s in f32_mix {
            out.push((s.clamp(-1.0, 1.0) * 32767.0) as i16);
        }
        out
    }
}
