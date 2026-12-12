//! Windows Audio Session API (`mmdevapi.dll` + `audioses.dll` / WASAPI).
//!
//! Zero-dependency Rust implementation of `MMDeviceEnumerator`, `MMDevice`,
//! `AudioClient` (Shared/Exclusive ring buffer), `AudioRenderClient`
//! (`get_buffer`/`release_buffer`), `SimpleAudioVolume` (volume + mute), and
//! `AudioSessionMixer` mixing N concurrent WASAPI streams into a single stereo
//! 32-bit float PCM output buffer.

use std::collections::BTreeMap;
use std::fmt;

/// Default WASAPI virtual render endpoint friendly name.
pub const VIBEOS_VIRTUAL_AUDIO_OUTPUT: &str = "vibeOS Virtual Audio Output";
/// Default WASAPI virtual capture endpoint friendly name.
pub const VIBEOS_VIRTUAL_MICROPHONE: &str = "vibeOS Virtual Microphone";

/// `DEVICE_STATE_ACTIVE` mask bit.
pub const DEVICE_STATE_ACTIVE: u32 = 0x0000_0001;
/// `DEVICE_STATE_DISABLED` mask bit.
pub const DEVICE_STATE_DISABLED: u32 = 0x0000_0002;
/// `DEVICE_STATE_NOTPRESENT` mask bit.
pub const DEVICE_STATE_NOTPRESENT: u32 = 0x0000_0004;
/// `DEVICE_STATE_UNPLUGGED` mask bit.
pub const DEVICE_STATE_UNPLUGGED: u32 = 0x0000_0008;
/// `DEVICE_STATEMASK_ALL`.
pub const DEVICE_STATEMASK_ALL: u32 = 0x0000_000F;

/// `AUDCLNT_BUFFERFLAGS_SILENT`: treat released buffer frames as silence.
pub const AUDCLNT_BUFFERFLAGS_SILENT: u32 = 0x2;

/// `WAVE_FORMAT_PCM`.
pub const WAVE_FORMAT_PCM: u16 = 1;
/// `WAVE_FORMAT_IEEE_FLOAT`.
pub const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
/// `WAVE_FORMAT_EXTENSIBLE`.
pub const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;

/// Error returned by MMDevice and WASAPI operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WasapiError {
    NotFound(&'static str),
    InvalidArgument(&'static str),
    NotInitialized,
    AlreadyInitialized,
    BufferTooLarge { requested: u32, available: u32 },
    BufferAlreadyLocked,
    BufferNotLocked,
    NotStopped,
    UnsupportedFormat,
}

impl fmt::Display for WasapiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound(msg) => write!(f, "WASAPI endpoint not found: {msg}"),
            Self::InvalidArgument(msg) => write!(f, "WASAPI invalid argument: {msg}"),
            Self::NotInitialized => write!(f, "AudioClient is not initialized"),
            Self::AlreadyInitialized => write!(f, "AudioClient is already initialized"),
            Self::BufferTooLarge {
                requested,
                available,
            } => write!(
                f,
                "AudioRenderClient requested {requested} frames, only {available} available"
            ),
            Self::BufferAlreadyLocked => write!(f, "AudioRenderClient buffer is already locked"),
            Self::BufferNotLocked => write!(f, "AudioRenderClient buffer is not locked"),
            Self::NotStopped => write!(f, "AudioClient must be stopped before reset"),
            Self::UnsupportedFormat => write!(f, "unsupported WASAPI WaveFormat"),
        }
    }
}

impl std::error::Error for WasapiError {}

/// Audio endpoint data flow direction (`EDataFlow`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum EDataFlow {
    Render = 0,
    Capture = 1,
    All = 2,
}

/// Audio endpoint role (`ERole`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ERole {
    Console = 0,
    Multimedia = 1,
    Communications = 2,
}

/// Endpoint state (`DEVICE_STATE_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DeviceState {
    Active,
    Disabled,
    NotPresent,
    Unplugged,
}

impl DeviceState {
    pub const fn mask_bit(self) -> u32 {
        match self {
            Self::Active => DEVICE_STATE_ACTIVE,
            Self::Disabled => DEVICE_STATE_DISABLED,
            Self::NotPresent => DEVICE_STATE_NOTPRESENT,
            Self::Unplugged => DEVICE_STATE_UNPLUGGED,
        }
    }
}

/// WASAPI stream sharing mode (`AUDCLNT_SHAREMODE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AudioShareMode {
    Shared = 0,
    Exclusive = 1,
}

/// PCM / IEEE float stream format (`WAVEFORMATEX`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WaveFormat {
    pub format_tag: u16,
    pub channels: u16,
    pub samples_per_sec: u32,
    pub bits_per_sample: u16,
    pub block_align: u16,
    pub avg_bytes_per_sec: u32,
}

impl WaveFormat {
    /// Standard 48 kHz, 2-channel, 32-bit IEEE float stereo mix format.
    pub const fn ieee_float_stereo_48khz() -> Self {
        Self::new(WAVE_FORMAT_IEEE_FLOAT, 2, 48_000, 32)
    }

    /// Standard 48 kHz, 1-channel, 32-bit IEEE float mono capture format.
    pub const fn ieee_float_mono_48khz() -> Self {
        Self::new(WAVE_FORMAT_IEEE_FLOAT, 1, 48_000, 32)
    }

    pub const fn new(
        format_tag: u16,
        channels: u16,
        samples_per_sec: u32,
        bits_per_sample: u16,
    ) -> Self {
        let block_align = channels * (bits_per_sample / 8);
        let avg_bytes_per_sec = samples_per_sec * (block_align as u32);
        Self {
            format_tag,
            channels,
            samples_per_sec,
            bits_per_sample,
            block_align,
            avg_bytes_per_sec,
        }
    }

    pub fn is_valid(&self) -> bool {
        (self.channels == 1 || self.channels == 2)
            && self.samples_per_sec > 0
            && matches!(
                (self.format_tag, self.bits_per_sample),
                (WAVE_FORMAT_IEEE_FLOAT | WAVE_FORMAT_EXTENSIBLE, 32)
                    | (WAVE_FORMAT_PCM, 16)
            )
    }
}

/// Audio endpoint device (`IMMDevice`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MMDevice {
    pub id: String,
    pub friendly_name: String,
    pub data_flow: EDataFlow,
    pub state: DeviceState,
    pub mix_format: WaveFormat,
}

impl MMDevice {
    /// Activates a new uninitialized `AudioClient` bound to this endpoint.
    pub fn activate_audio_client(&self) -> AudioClient {
        AudioClient::new(self.id.clone(), self.mix_format)
    }
}

/// Audio endpoint enumerator (`IMMDeviceEnumerator`).
#[derive(Debug, Clone)]
pub struct MMDeviceEnumerator {
    devices: Vec<MMDevice>,
    default_render_id: String,
    default_capture_id: String,
}

impl Default for MMDeviceEnumerator {
    fn default() -> Self {
        Self::new()
    }
}

impl MMDeviceEnumerator {
    /// Creates an enumerator pre-populated with `vibeOS Virtual Audio Output`
    /// (48 kHz 2ch f32) and `vibeOS Virtual Microphone` (48 kHz 1ch f32).
    pub fn new() -> Self {
        let render_id = "{0.0.0.00000000}.{vibeos-virtual-render-0}".to_string();
        let capture_id = "{0.0.1.00000000}.{vibeos-virtual-capture-0}".to_string();
        let devices = vec![
            MMDevice {
                id: render_id.clone(),
                friendly_name: VIBEOS_VIRTUAL_AUDIO_OUTPUT.to_string(),
                data_flow: EDataFlow::Render,
                state: DeviceState::Active,
                mix_format: WaveFormat::ieee_float_stereo_48khz(),
            },
            MMDevice {
                id: capture_id.clone(),
                friendly_name: VIBEOS_VIRTUAL_MICROPHONE.to_string(),
                data_flow: EDataFlow::Capture,
                state: DeviceState::Active,
                mix_format: WaveFormat::ieee_float_mono_48khz(),
            },
        ];
        Self {
            devices,
            default_render_id: render_id,
            default_capture_id: capture_id,
        }
    }

    pub fn register_device(&mut self, device: MMDevice) {
        self.devices.push(device);
    }

    /// Enumerates endpoints matching `data_flow` and `state_mask` (`DEVICE_STATE_*`).
    pub fn enum_audio_endpoints(&self, data_flow: EDataFlow, state_mask: u32) -> Vec<&MMDevice> {
        self.devices
            .iter()
            .filter(|d| {
                let flow_ok = data_flow == EDataFlow::All || d.data_flow == data_flow;
                let state_ok = (d.state.mask_bit() & state_mask) != 0;
                flow_ok && state_ok
            })
            .collect()
    }

    /// Returns the default audio endpoint for `data_flow` and `role`.
    pub fn get_default_audio_endpoint(
        &self,
        data_flow: EDataFlow,
        _role: ERole,
    ) -> Result<&MMDevice, WasapiError> {
        let target_id = match data_flow {
            EDataFlow::Render => &self.default_render_id,
            EDataFlow::Capture => &self.default_capture_id,
            EDataFlow::All => {
                return Err(WasapiError::InvalidArgument(
                    "get_default_audio_endpoint requires Render or Capture",
                ));
            }
        };
        self.devices
            .iter()
            .find(|d| d.id == *target_id && d.state == DeviceState::Active)
            .ok_or(WasapiError::NotFound("no active default audio endpoint"))
    }

    pub fn get_device(&self, id: &str) -> Result<&MMDevice, WasapiError> {
        self.devices
            .iter()
            .find(|d| d.id == id)
            .ok_or(WasapiError::NotFound("device id not found"))
    }
}

/// Per-session or master volume control (`ISimpleAudioVolume`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SimpleAudioVolume {
    master_volume: f32,
    muted: bool,
}

impl Default for SimpleAudioVolume {
    fn default() -> Self {
        Self::new()
    }
}

impl SimpleAudioVolume {
    pub const fn new() -> Self {
        Self {
            master_volume: 1.0,
            muted: false,
        }
    }

    pub fn set_master_volume(&mut self, level: f32) -> Result<(), WasapiError> {
        if !(0.0..=1.0).contains(&level) || level.is_nan() {
            return Err(WasapiError::InvalidArgument(
                "volume level must be within 0.0..=1.0",
            ));
        }
        self.master_volume = level;
        Ok(())
    }

    pub fn get_master_volume(&self) -> f32 {
        self.master_volume
    }

    pub fn set_mute(&mut self, mute: bool) {
        self.muted = mute;
    }

    pub fn get_mute(&self) -> bool {
        self.muted
    }

    /// Returns linear gain (`0.0` when muted, else `master_volume`).
    pub fn effective_gain(&self) -> f32 {
        if self.muted {
            0.0
        } else {
            self.master_volume
        }
    }
}

/// WASAPI audio client (`IAudioClient`).
#[derive(Debug, Clone)]
pub struct AudioClient {
    pub device_id: String,
    mix_format: WaveFormat,
    share_mode: Option<AudioShareMode>,
    initialized: bool,
    started: bool,
    buffer_frames: u32,
    /// Ring buffer storing interleaved f32 samples (`buffer_frames * channels`).
    ring: Vec<f32>,
    read_frame: usize,
    write_frame: usize,
    queued_frames: usize,
    /// Staging slice for an active `AudioRenderClient::get_buffer` lock.
    staging: Vec<f32>,
    locked_frames: Option<u32>,
    volume: SimpleAudioVolume,
}

impl AudioClient {
    pub fn new(device_id: String, mix_format: WaveFormat) -> Self {
        Self {
            device_id,
            mix_format,
            share_mode: None,
            initialized: false,
            started: false,
            buffer_frames: 0,
            ring: Vec::new(),
            read_frame: 0,
            write_frame: 0,
            queued_frames: 0,
            staging: Vec::new(),
            locked_frames: None,
            volume: SimpleAudioVolume::new(),
        }
    }

    /// Returns the endpoint's native mix format (`GetMixFormat`).
    pub fn get_mix_format(&self) -> WaveFormat {
        self.mix_format
    }

    /// Initializes the audio stream (`IAudioClient::Initialize`).
    ///
    /// `buffer_duration_hns` is in 100-nanosecond REFERENCE_TIME units
    /// (`10_000_000` = 1 second, `100_000` = 10 ms).
    pub fn initialize(
        &mut self,
        share_mode: AudioShareMode,
        buffer_duration_hns: u64,
        format: WaveFormat,
    ) -> Result<(), WasapiError> {
        if self.initialized {
            return Err(WasapiError::AlreadyInitialized);
        }
        if !format.is_valid() {
            return Err(WasapiError::UnsupportedFormat);
        }
        if buffer_duration_hns == 0 {
            return Err(WasapiError::InvalidArgument(
                "buffer_duration_hns must be > 0",
            ));
        }
        let frames = ((u64::from(format.samples_per_sec) * buffer_duration_hns) / 10_000_000)
            .max(1) as u32;
        let sample_capacity = (frames as usize) * (format.channels as usize);
        self.mix_format = format;
        self.share_mode = Some(share_mode);
        self.buffer_frames = frames;
        self.ring = vec![0.0_f32; sample_capacity];
        self.read_frame = 0;
        self.write_frame = 0;
        self.queued_frames = 0;
        self.staging.clear();
        self.locked_frames = None;
        self.initialized = true;
        Ok(())
    }

    pub fn share_mode(&self) -> Option<AudioShareMode> {
        self.share_mode
    }

    /// Returns total ring buffer capacity in frames (`GetBufferSize`).
    pub fn get_buffer_size(&self) -> Result<u32, WasapiError> {
        if !self.initialized {
            return Err(WasapiError::NotInitialized);
        }
        Ok(self.buffer_frames)
    }

    /// Returns number of unread frames currently queued (`GetCurrentPadding`).
    pub fn get_current_padding(&self) -> Result<u32, WasapiError> {
        if !self.initialized {
            return Err(WasapiError::NotInitialized);
        }
        Ok(self.queued_frames as u32)
    }

    pub fn start(&mut self) -> Result<(), WasapiError> {
        if !self.initialized {
            return Err(WasapiError::NotInitialized);
        }
        self.started = true;
        Ok(())
    }

    pub fn stop(&mut self) -> Result<(), WasapiError> {
        if !self.initialized {
            return Err(WasapiError::NotInitialized);
        }
        self.started = false;
        Ok(())
    }

    pub fn reset(&mut self) -> Result<(), WasapiError> {
        if !self.initialized {
            return Err(WasapiError::NotInitialized);
        }
        if self.started {
            return Err(WasapiError::NotStopped);
        }
        self.read_frame = 0;
        self.write_frame = 0;
        self.queued_frames = 0;
        self.locked_frames = None;
        self.ring.fill(0.0);
        Ok(())
    }

    pub fn is_started(&self) -> bool {
        self.started
    }

    pub fn volume(&self) -> &SimpleAudioVolume {
        &self.volume
    }

    pub fn volume_mut(&mut self) -> &mut SimpleAudioVolume {
        &mut self.volume
    }

    /// Acquires an `AudioRenderClient` handle bound to this initialized client.
    pub fn render_client(&mut self) -> Result<AudioRenderClient<'_>, WasapiError> {
        if !self.initialized {
            return Err(WasapiError::NotInitialized);
        }
        Ok(AudioRenderClient { client: self })
    }

    /// Drains up to `num_frames` from this client's ring buffer, adding scaled
    /// stereo f32 samples into `accum_stereo` (length `>= num_frames * 2`).
    pub fn mix_into_stereo(&mut self, num_frames: usize, accum_stereo: &mut [f32]) -> usize {
        if !self.initialized || !self.started || self.queued_frames == 0 {
            return 0;
        }
        let gain = self.volume.effective_gain();
        let ch = self.mix_format.channels as usize;
        let cap = self.buffer_frames as usize;
        let count = num_frames.min(self.queued_frames).min(accum_stereo.len() / 2);

        for i in 0..count {
            let base = self.read_frame * ch;
            let (l, r) = if ch == 1 {
                let s = self.ring[base] * gain;
                (s, s)
            } else {
                (self.ring[base] * gain, self.ring[base + 1] * gain)
            };
            accum_stereo[i * 2] += l;
            accum_stereo[i * 2 + 1] += r;
            self.read_frame = (self.read_frame + 1) % cap;
        }
        self.queued_frames -= count;
        count
    }
}

/// WASAPI render client (`IAudioRenderClient`).
pub struct AudioRenderClient<'a> {
    client: &'a mut AudioClient,
}

impl AudioRenderClient<'_> {
    /// Reserves `num_frames_requested` frames in the render buffer and returns
    /// a mutable interleaved f32 slice (`num_frames_requested * channels`).
    pub fn get_buffer(&mut self, num_frames_requested: u32) -> Result<&mut [f32], WasapiError> {
        if self.client.locked_frames.is_some() {
            return Err(WasapiError::BufferAlreadyLocked);
        }
        let available = self.client.buffer_frames - (self.client.queued_frames as u32);
        if num_frames_requested > available {
            return Err(WasapiError::BufferTooLarge {
                requested: num_frames_requested,
                available,
            });
        }
        let samples = (num_frames_requested as usize) * (self.client.mix_format.channels as usize);
        self.client.staging.clear();
        self.client.staging.resize(samples, 0.0);
        self.client.locked_frames = Some(num_frames_requested);
        Ok(&mut self.client.staging)
    }

    /// Commits `num_frames_written` frames from the locked buffer into the ring.
    pub fn release_buffer(
        &mut self,
        num_frames_written: u32,
        flags: u32,
    ) -> Result<(), WasapiError> {
        let Some(locked) = self.client.locked_frames.take() else {
            return Err(WasapiError::BufferNotLocked);
        };
        if num_frames_written > locked {
            return Err(WasapiError::InvalidArgument(
                "num_frames_written exceeds locked frame count",
            ));
        }
        let silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
        let ch = self.client.mix_format.channels as usize;
        let cap = self.client.buffer_frames as usize;
        for f in 0..num_frames_written as usize {
            let dst_base = self.client.write_frame * ch;
            let src_base = f * ch;
            for c in 0..ch {
                self.client.ring[dst_base + c] = if silent {
                    0.0
                } else {
                    self.client.staging[src_base + c]
                };
            }
            self.client.write_frame = (self.client.write_frame + 1) % cap;
        }
        self.client.queued_frames += num_frames_written as usize;
        Ok(())
    }
}

/// Multi-stream WASAPI audio engine mixer (`audioses.dll`).
///
/// Mixes N concurrent `AudioClient` streams (each with its own
/// `SimpleAudioVolume` and mute state) into a single stereo f32 PCM output
/// buffer scaled by the master `SimpleAudioVolume`.
#[derive(Debug, Default)]
pub struct AudioSessionMixer {
    master_volume: SimpleAudioVolume,
    sessions: BTreeMap<String, AudioClient>,
}

impl AudioSessionMixer {
    pub fn new() -> Self {
        Self {
            master_volume: SimpleAudioVolume::new(),
            sessions: BTreeMap::new(),
        }
    }

    pub fn add_session(&mut self, session_id: impl Into<String>, client: AudioClient) {
        self.sessions.insert(session_id.into(), client);
    }

    pub fn remove_session(&mut self, session_id: &str) -> Option<AudioClient> {
        self.sessions.remove(session_id)
    }

    pub fn session(&self, session_id: &str) -> Option<&AudioClient> {
        self.sessions.get(session_id)
    }

    pub fn session_mut(&mut self, session_id: &str) -> Option<&mut AudioClient> {
        self.sessions.get_mut(session_id)
    }

    pub fn session_count(&self) -> usize {
        self.sessions.len()
    }

    pub fn master_volume(&self) -> &SimpleAudioVolume {
        &self.master_volume
    }

    pub fn master_volume_mut(&mut self) -> &mut SimpleAudioVolume {
        &mut self.master_volume
    }

    /// Mixes `num_frames` stereo frames (`num_frames * 2` f32 samples) from all
    /// started WASAPI sessions into a single clamped `[-1.0, 1.0]` output buffer.
    pub fn mix_frames(&mut self, num_frames: usize) -> Vec<f32> {
        let mut out = vec![0.0_f32; num_frames * 2];
        for client in self.sessions.values_mut() {
            client.mix_into_stereo(num_frames, &mut out);
        }
        let master_gain = self.master_volume.effective_gain();
        for sample in &mut out {
            *sample = (*sample * master_gain).clamp(-1.0, 1.0);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enumerator_exposes_virtual_output_and_microphone() {
        let enumerator = MMDeviceEnumerator::new();
        let all = enumerator.enum_audio_endpoints(EDataFlow::All, DEVICE_STATE_ACTIVE);
        assert_eq!(all.len(), 2);

        let render = enumerator
            .get_default_audio_endpoint(EDataFlow::Render, ERole::Multimedia)
            .unwrap();
        assert_eq!(render.friendly_name, VIBEOS_VIRTUAL_AUDIO_OUTPUT);
        assert_eq!(render.mix_format.samples_per_sec, 48_000);
        assert_eq!(render.mix_format.channels, 2);
        assert_eq!(render.mix_format.bits_per_sample, 32);

        let capture = enumerator
            .get_default_audio_endpoint(EDataFlow::Capture, ERole::Communications)
            .unwrap();
        assert_eq!(capture.friendly_name, VIBEOS_VIRTUAL_MICROPHONE);
    }

    #[test]
    fn audio_client_lifecycle_and_render_buffer() {
        let enumerator = MMDeviceEnumerator::new();
        let dev = enumerator
            .get_default_audio_endpoint(EDataFlow::Render, ERole::Console)
            .unwrap();
        let mut client = dev.activate_audio_client();
        let fmt = client.get_mix_format();
        // 10 ms at 48 kHz = 480 frames
        client
            .initialize(AudioShareMode::Shared, 100_000, fmt)
            .unwrap();
        assert_eq!(client.get_buffer_size().unwrap(), 480);
        assert_eq!(client.get_current_padding().unwrap(), 0);

        {
            let mut rc = client.render_client().unwrap();
            let buf = rc.get_buffer(100).unwrap();
            assert_eq!(buf.len(), 200);
            buf.fill(0.5);
            rc.release_buffer(100, 0).unwrap();
        }
        assert_eq!(client.get_current_padding().unwrap(), 100);

        client.start().unwrap();
        assert_eq!(client.reset(), Err(WasapiError::NotStopped));
        client.stop().unwrap();
        client.reset().unwrap();
        assert_eq!(client.get_current_padding().unwrap(), 0);
    }

    #[test]
    fn session_mixer_combines_concurrent_streams_with_volumes_and_mute() {
        let enumerator = MMDeviceEnumerator::new();
        let dev = enumerator
            .get_default_audio_endpoint(EDataFlow::Render, ERole::Multimedia)
            .unwrap();

        let mut c1 = dev.activate_audio_client();
        c1.initialize(AudioShareMode::Shared, 100_000, c1.get_mix_format())
            .unwrap();
        c1.volume_mut().set_master_volume(0.5).unwrap();
        {
            let mut rc = c1.render_client().unwrap();
            let buf = rc.get_buffer(4).unwrap();
            for frame in 0..4 {
                buf[frame * 2] = 0.8;
                buf[frame * 2 + 1] = 0.4;
            }
            rc.release_buffer(4, 0).unwrap();
        }
        c1.start().unwrap();

        let mut c2 = dev.activate_audio_client();
        c2.initialize(
            AudioShareMode::Exclusive,
            100_000,
            WaveFormat::ieee_float_mono_48khz(),
        )
        .unwrap();
        c2.volume_mut().set_master_volume(0.25).unwrap();
        {
            let mut rc = c2.render_client().unwrap();
            let buf = rc.get_buffer(4).unwrap();
            buf.fill(0.8);
            rc.release_buffer(4, 0).unwrap();
        }
        c2.start().unwrap();

        let mut c3_muted = dev.activate_audio_client();
        c3_muted
            .initialize(AudioShareMode::Shared, 100_000, c3_muted.get_mix_format())
            .unwrap();
        c3_muted.volume_mut().set_mute(true);
        {
            let mut rc = c3_muted.render_client().unwrap();
            rc.get_buffer(4).unwrap().fill(1.0);
            rc.release_buffer(4, 0).unwrap();
        }
        c3_muted.start().unwrap();

        let mut mixer = AudioSessionMixer::new();
        mixer.add_session("game", c1);
        mixer.add_session("voice", c2);
        mixer.add_session("muted_tab", c3_muted);
        mixer.master_volume_mut().set_master_volume(0.5).unwrap();

        let mixed = mixer.mix_frames(4);
        assert_eq!(mixed.len(), 8);
        // Left:  (0.8*0.5 + 0.8*0.25 + 0.0) * 0.5 = (0.4 + 0.2) * 0.5 = 0.30
        // Right: (0.4*0.5 + 0.8*0.25 + 0.0) * 0.5 = (0.2 + 0.2) * 0.5 = 0.20
        for frame in 0..4 {
            assert!((mixed[frame * 2] - 0.30).abs() < 1e-5);
            assert!((mixed[frame * 2 + 1] - 0.20).abs() < 1e-5);
        }
        assert_eq!(mixer.session("game").unwrap().get_current_padding().unwrap(), 0);
    }
}
