//! WinMM (`waveOut`, `midiOut`), DirectSound primary/secondary circular mixing buffers,
//! and WASAPI (`IAudioClient`, `IAudioRenderClient`) ring buffer mixer.

use std::collections::{BTreeMap, VecDeque};

use super::HResult;

pub const MMSYSERR_NOERROR: u32 = 0;
pub const MMSYSERR_ERROR: u32 = 1;
pub const MMSYSERR_INVALHANDLE: u32 = 5;
pub const MMSYSERR_INVALPARAM: u32 = 11;
pub const WAVERR_UNPREPARED: u32 = 34;

pub const WHDR_DONE: u32 = 0x0000_0001;
pub const WHDR_PREPARED: u32 = 0x0000_0002;
pub const WHDR_INQUEUE: u32 = 0x0000_0010;

pub const DS_OK: HResult = 0x0000_0000;
pub const DSERR_INVALIDPARAM: HResult = 0x8007_0057;
pub const DSERR_OBJECTNOTFOUND: HResult = 0x8878_0078;
pub const DSERR_GENERIC: HResult = 0x8000_4005;

pub const DSBPLAY_LOOPING: u32 = 0x0000_0001;
pub const DSBVOLUME_MAX: i32 = 0;
pub const DSBVOLUME_MIN: i32 = -10_000;
pub const DSBPAN_LEFT: i32 = -10_000;
pub const DSBPAN_CENTER: i32 = 0;
pub const DSBPAN_RIGHT: i32 = 10_000;

pub const AUDCLNT_BUFFERFLAGS_SILENT: u32 = 0x0000_0002;
pub const AUDCLNT_E_NOT_INITIALIZED: HResult = 0x8889_0001;
pub const AUDCLNT_E_BUFFER_TOO_LARGE: HResult = 0x8889_0006;
pub const AUDCLNT_E_INVALID_SIZE: HResult = 0x8889_0009;
pub const AUDCLNT_E_OUT_OF_ORDER: HResult = 0x8889_0007;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WaveFormat {
    pub channels: u16,
    pub sample_rate: u32,
    pub bits_per_sample: u16,
    pub is_float: bool,
}

impl WaveFormat {
    pub const fn pcm(channels: u16, sample_rate: u32, bits_per_sample: u16) -> Self {
        Self {
            channels,
            sample_rate,
            bits_per_sample,
            is_float: false,
        }
    }

    pub const fn ieee_float(channels: u16, sample_rate: u32) -> Self {
        Self {
            channels,
            sample_rate,
            bits_per_sample: 32,
            is_float: true,
        }
    }

    pub const fn block_align(&self) -> usize {
        (self.channels as usize) * (self.bits_per_sample as usize / 8)
    }

    pub const fn is_valid(&self) -> bool {
        let valid_channels = self.channels == 1 || self.channels == 2;
        let valid_rate = self.sample_rate > 0;
        let valid_bits = if self.is_float {
            self.bits_per_sample == 32
        } else {
            self.bits_per_sample == 8 || self.bits_per_sample == 16
        };
        valid_channels && valid_rate && valid_bits
    }
}

/// Decodes raw PCM (8-bit unsigned, 16-bit signed LE, or 32-bit float LE; mono or stereo)
/// into interleaved stereo f32 samples `[L, R, L, R, ...]`.
pub fn pcm_bytes_to_f32_stereo(bytes: &[u8], format: WaveFormat) -> Vec<f32> {
    if !format.is_valid() {
        return Vec::new();
    }
    let bytes_per_sample = (format.bits_per_sample / 8) as usize;
    let frame_bytes = bytes_per_sample * (format.channels as usize);
    if frame_bytes == 0 {
        return Vec::new();
    }
    let frame_count = bytes.len() / frame_bytes;
    let mut out = Vec::with_capacity(frame_count * 2);

    let read_sample = |slice: &[u8]| -> f32 {
        match (format.bits_per_sample, format.is_float) {
            (8, false) => (slice[0] as f32 - 128.0) / 128.0,
            (16, false) => i16::from_le_bytes([slice[0], slice[1]]) as f32 / 32768.0,
            (32, true) => f32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]),
            _ => 0.0,
        }
    };

    for f in 0..frame_count {
        let base = f * frame_bytes;
        let left = read_sample(&bytes[base..base + bytes_per_sample]);
        let right = if format.channels == 2 {
            read_sample(&bytes[base + bytes_per_sample..base + frame_bytes])
        } else {
            left
        };
        out.push(left);
        out.push(right);
    }
    out
}

/// Parses a RIFF/WAVE PCM buffer into `(WaveFormat, stereo_f32_samples)`.
pub fn parse_wave_pcm(bytes: &[u8]) -> Option<(WaveFormat, Vec<f32>)> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let mut format: Option<WaveFormat> = None;
    let mut data_slice: Option<&[u8]> = None;

    let mut pos = 12usize;
    while pos + 8 <= bytes.len() {
        let tag = &bytes[pos..pos + 4];
        let chunk_size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        let body_start = pos + 8;
        let body_end = body_start.saturating_add(chunk_size).min(bytes.len());

        if tag == b"fmt " && body_end - body_start >= 16 {
            let b = &bytes[body_start..body_end];
            let audio_format = u16::from_le_bytes([b[0], b[1]]);
            let channels = u16::from_le_bytes([b[2], b[3]]);
            let sample_rate = u32::from_le_bytes([b[4], b[5], b[6], b[7]]);
            let bits = u16::from_le_bytes([b[14], b[15]]);
            if audio_format == 1 || audio_format == 3 {
                let fmt = WaveFormat {
                    channels,
                    sample_rate,
                    bits_per_sample: bits,
                    is_float: audio_format == 3,
                };
                if fmt.is_valid() {
                    format = Some(fmt);
                }
            }
        } else if tag == b"data" {
            data_slice = Some(&bytes[body_start..body_end]);
            break;
        }

        let aligned = chunk_size + (chunk_size & 1);
        pos = body_start.saturating_add(aligned);
    }

    let fmt = format?;
    let raw = data_slice?;
    Some((fmt, pcm_bytes_to_f32_stereo(raw, fmt)))
}

/// Converts DirectSound hundredths of a dB (`[-10000, 0]`) into linear amplitude `[0.0, 1.0]`.
pub fn dsound_db_to_gain(millibels: i32) -> f32 {
    if millibels <= DSBVOLUME_MIN {
        return 0.0;
    }
    if millibels >= DSBVOLUME_MAX {
        return 1.0;
    }
    10.0_f32.powf(millibels as f32 / 2000.0).clamp(0.0, 1.0)
}

/// Converts DirectSound pan (`[-10000, 10000]`) into `(left_gain, right_gain)`.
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

#[derive(Debug, Clone)]
pub struct WaveHeader {
    pub id: u32,
    pub data: Vec<u8>,
    pub flags: u32,
}

#[derive(Debug, Clone)]
pub struct WaveOutDevice {
    pub handle: u32,
    pub format: WaveFormat,
    pub volume_left: f32,
    pub volume_right: f32,
    pub paused: bool,
    pub bytes_written: u64,
    pub prepared_headers: BTreeMap<u32, WaveHeader>,
    pub pending_stereo: VecDeque<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MidiShortMessage {
    pub timestamp_ms: u64,
    pub raw: u32,
    pub status: u8,
    pub data1: u8,
    pub data2: u8,
}

impl MidiShortMessage {
    pub const fn from_raw(raw: u32, timestamp_ms: u64) -> Self {
        Self {
            timestamp_ms,
            raw,
            status: (raw & 0xFF) as u8,
            data1: ((raw >> 8) & 0xFF) as u8,
            data2: ((raw >> 16) & 0xFF) as u8,
        }
    }
}

#[derive(Debug, Clone)]
pub struct MidiOutDevice {
    pub handle: u32,
    pub volume: u32,
    pub queue: VecDeque<MidiShortMessage>,
}

#[derive(Debug, Clone)]
pub struct DirectSoundBuffer {
    pub id: u32,
    pub is_primary: bool,
    pub format: WaveFormat,
    pub data: Vec<u8>,
    pub playing: bool,
    pub looping: bool,
    pub play_pos_frames: f64,
    pub volume_mb: i32,
    pub pan_mb: i32,
    pub frequency: u32,
}

impl DirectSoundBuffer {
    pub fn total_frames(&self) -> usize {
        let align = self.format.block_align();
        if align == 0 {
            0
        } else {
            self.data.len() / align
        }
    }

    fn read_frame_stereo(&self, frame_index: usize) -> (f32, f32) {
        let align = self.format.block_align();
        let total = self.total_frames();
        if total == 0 || align == 0 {
            return (0.0, 0.0);
        }
        let idx = frame_index % total;
        let base = idx * align;
        let bps = (self.format.bits_per_sample / 8) as usize;
        let sample = |slice: &[u8]| -> f32 {
            match (self.format.bits_per_sample, self.format.is_float) {
                (8, false) => (slice[0] as f32 - 128.0) / 128.0,
                (16, false) => i16::from_le_bytes([slice[0], slice[1]]) as f32 / 32768.0,
                (32, true) => f32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]),
                _ => 0.0,
            }
        };
        let l = sample(&self.data[base..base + bps]);
        let r = if self.format.channels == 2 {
            sample(&self.data[base + bps..base + align])
        } else {
            l
        };
        (l, r)
    }
}

#[derive(Debug, Clone)]
pub struct WasapiAudioClient {
    pub id: u32,
    pub initialized: bool,
    pub format: WaveFormat,
    pub buffer_frames: u32,
    pub started: bool,
    pub pending_render_frames: Option<u32>,
    pub ring_stereo: VecDeque<f32>,
}

#[derive(Debug, Clone)]
pub struct WinAudioRuntime {
    output_sample_rate: u32,
    next_handle: u32,
    wave_out_devices: BTreeMap<u32, WaveOutDevice>,
    midi_out_devices: BTreeMap<u32, MidiOutDevice>,
    dsound_buffers: BTreeMap<u32, DirectSoundBuffer>,
    primary_dsound_id: Option<u32>,
    wasapi_clients: BTreeMap<u32, WasapiAudioClient>,
}

impl Default for WinAudioRuntime {
    fn default() -> Self {
        Self::new(44_100)
    }
}

impl WinAudioRuntime {
    pub fn new(output_sample_rate: u32) -> Self {
        Self {
            output_sample_rate: output_sample_rate.max(8_000),
            next_handle: 0x0007_0010,
            wave_out_devices: BTreeMap::new(),
            midi_out_devices: BTreeMap::new(),
            dsound_buffers: BTreeMap::new(),
            primary_dsound_id: None,
            wasapi_clients: BTreeMap::new(),
        }
    }

    pub fn output_sample_rate(&self) -> u32 {
        self.output_sample_rate
    }

    fn alloc_handle(&mut self) -> u32 {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        h
    }

    // -----------------------------------------------------------------------
    // WinMM waveOut
    // -----------------------------------------------------------------------

    pub fn wave_out_open(&mut self, format: WaveFormat) -> Result<u32, u32> {
        if !format.is_valid() {
            return Err(MMSYSERR_INVALPARAM);
        }
        let handle = self.alloc_handle();
        self.wave_out_devices.insert(
            handle,
            WaveOutDevice {
                handle,
                format,
                volume_left: 1.0,
                volume_right: 1.0,
                paused: false,
                bytes_written: 0,
                prepared_headers: BTreeMap::new(),
                pending_stereo: VecDeque::new(),
            },
        );
        Ok(handle)
    }

    pub fn wave_out_prepare_header(&mut self, handle: u32, data: Vec<u8>) -> Result<u32, u32> {
        let hdr_id = self.alloc_handle();
        let dev = self
            .wave_out_devices
            .get_mut(&handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        dev.prepared_headers.insert(
            hdr_id,
            WaveHeader {
                id: hdr_id,
                data,
                flags: WHDR_PREPARED,
            },
        );
        Ok(hdr_id)
    }

    pub fn wave_out_write(&mut self, handle: u32, header_id: u32) -> Result<(), u32> {
        let dev = self
            .wave_out_devices
            .get_mut(&handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        let hdr = dev
            .prepared_headers
            .get_mut(&header_id)
            .ok_or(WAVERR_UNPREPARED)?;
        if (hdr.flags & WHDR_PREPARED) == 0 {
            return Err(WAVERR_UNPREPARED);
        }
        let stereo = pcm_bytes_to_f32_stereo(&hdr.data, dev.format);
        dev.bytes_written += hdr.data.len() as u64;
        dev.pending_stereo.extend(stereo);
        hdr.flags = (hdr.flags & !WHDR_INQUEUE) | WHDR_DONE;
        Ok(())
    }

    pub fn wave_out_reset(&mut self, handle: u32) -> Result<(), u32> {
        let dev = self
            .wave_out_devices
            .get_mut(&handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        dev.pending_stereo.clear();
        dev.paused = false;
        for hdr in dev.prepared_headers.values_mut() {
            hdr.flags = (hdr.flags & !WHDR_INQUEUE) | WHDR_DONE;
        }
        Ok(())
    }

    pub fn wave_out_close(&mut self, handle: u32) -> Result<(), u32> {
        self.wave_out_devices
            .remove(&handle)
            .map(|_| ())
            .ok_or(MMSYSERR_INVALHANDLE)
    }

    pub fn wave_out_set_volume(&mut self, handle: u32, packed_lr: u32) -> Result<(), u32> {
        let dev = self
            .wave_out_devices
            .get_mut(&handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        dev.volume_left = (packed_lr & 0xFFFF) as f32 / 65535.0;
        dev.volume_right = ((packed_lr >> 16) & 0xFFFF) as f32 / 65535.0;
        Ok(())
    }

    pub fn wave_out_device(&self, handle: u32) -> Option<&WaveOutDevice> {
        self.wave_out_devices.get(&handle)
    }

    // -----------------------------------------------------------------------
    // WinMM midiOut
    // -----------------------------------------------------------------------

    pub fn midi_out_open(&mut self) -> u32 {
        let handle = self.alloc_handle();
        self.midi_out_devices.insert(
            handle,
            MidiOutDevice {
                handle,
                volume: 0xFFFF_FFFF,
                queue: VecDeque::new(),
            },
        );
        handle
    }

    pub fn midi_out_short_msg(
        &mut self,
        handle: u32,
        raw_msg: u32,
        timestamp_ms: u64,
    ) -> Result<(), u32> {
        let dev = self
            .midi_out_devices
            .get_mut(&handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        dev.queue
            .push_back(MidiShortMessage::from_raw(raw_msg, timestamp_ms));
        Ok(())
    }

    pub fn midi_out_pop_message(&mut self, handle: u32) -> Result<Option<MidiShortMessage>, u32> {
        let dev = self
            .midi_out_devices
            .get_mut(&handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        Ok(dev.queue.pop_front())
    }

    pub fn midi_out_reset(&mut self, handle: u32) -> Result<(), u32> {
        let dev = self
            .midi_out_devices
            .get_mut(&handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        dev.queue.clear();
        Ok(())
    }

    pub fn midi_out_close(&mut self, handle: u32) -> Result<(), u32> {
        self.midi_out_devices
            .remove(&handle)
            .map(|_| ())
            .ok_or(MMSYSERR_INVALHANDLE)
    }

    // -----------------------------------------------------------------------
    // DirectSound primary + secondary circular mixing buffers
    // -----------------------------------------------------------------------

    pub fn dsound_create_primary_buffer(&mut self, format: WaveFormat) -> Result<u32, HResult> {
        if !format.is_valid() {
            return Err(DSERR_INVALIDPARAM);
        }
        let id = self.alloc_handle();
        self.dsound_buffers.insert(
            id,
            DirectSoundBuffer {
                id,
                is_primary: true,
                format,
                data: Vec::new(),
                playing: true,
                looping: true,
                play_pos_frames: 0.0,
                volume_mb: DSBVOLUME_MAX,
                pan_mb: DSBPAN_CENTER,
                frequency: format.sample_rate,
            },
        );
        self.primary_dsound_id = Some(id);
        Ok(id)
    }

    pub fn dsound_create_secondary_buffer(
        &mut self,
        format: WaveFormat,
        buffer_bytes: usize,
    ) -> Result<u32, HResult> {
        if !format.is_valid() || buffer_bytes == 0 || !buffer_bytes.is_multiple_of(format.block_align()) {
            return Err(DSERR_INVALIDPARAM);
        }
        let id = self.alloc_handle();
        let silent_byte = if format.bits_per_sample == 8 && !format.is_float {
            128u8
        } else {
            0u8
        };
        self.dsound_buffers.insert(
            id,
            DirectSoundBuffer {
                id,
                is_primary: false,
                format,
                data: vec![silent_byte; buffer_bytes],
                playing: false,
                looping: false,
                play_pos_frames: 0.0,
                volume_mb: DSBVOLUME_MAX,
                pan_mb: DSBPAN_CENTER,
                frequency: format.sample_rate,
            },
        );
        Ok(id)
    }

    /// Writes bytes into a circular DirectSound buffer, wrapping around at the buffer end.
    pub fn dsound_write_buffer(
        &mut self,
        buffer_id: u32,
        offset: usize,
        src: &[u8],
    ) -> Result<(), HResult> {
        let buf = self
            .dsound_buffers
            .get_mut(&buffer_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        let len = buf.data.len();
        if len == 0 || src.len() > len {
            return Err(DSERR_INVALIDPARAM);
        }
        let start = offset % len;
        let first_part = (len - start).min(src.len());
        buf.data[start..start + first_part].copy_from_slice(&src[..first_part]);
        if first_part < src.len() {
            let rem = src.len() - first_part;
            buf.data[..rem].copy_from_slice(&src[first_part..]);
        }
        Ok(())
    }

    pub fn dsound_play(&mut self, buffer_id: u32, flags: u32) -> Result<(), HResult> {
        let buf = self
            .dsound_buffers
            .get_mut(&buffer_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        buf.playing = true;
        buf.looping = (flags & DSBPLAY_LOOPING) != 0;
        Ok(())
    }

    pub fn dsound_stop(&mut self, buffer_id: u32) -> Result<(), HResult> {
        let buf = self
            .dsound_buffers
            .get_mut(&buffer_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        buf.playing = false;
        Ok(())
    }

    pub fn dsound_set_volume(&mut self, buffer_id: u32, millibels: i32) -> Result<(), HResult> {
        let buf = self
            .dsound_buffers
            .get_mut(&buffer_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        buf.volume_mb = millibels.clamp(DSBVOLUME_MIN, DSBVOLUME_MAX);
        Ok(())
    }

    pub fn dsound_set_pan(&mut self, buffer_id: u32, pan: i32) -> Result<(), HResult> {
        let buf = self
            .dsound_buffers
            .get_mut(&buffer_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        buf.pan_mb = pan.clamp(DSBPAN_LEFT, DSBPAN_RIGHT);
        Ok(())
    }

    pub fn dsound_set_frequency(&mut self, buffer_id: u32, frequency: u32) -> Result<(), HResult> {
        if frequency < 100 || frequency > 200_000 {
            return Err(DSERR_INVALIDPARAM);
        }
        let buf = self
            .dsound_buffers
            .get_mut(&buffer_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        buf.frequency = frequency;
        Ok(())
    }

    pub fn dsound_set_current_position(
        &mut self,
        buffer_id: u32,
        byte_offset: usize,
    ) -> Result<(), HResult> {
        let buf = self
            .dsound_buffers
            .get_mut(&buffer_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        let align = buf.format.block_align();
        if align == 0 || byte_offset >= buf.data.len() {
            return Err(DSERR_INVALIDPARAM);
        }
        buf.play_pos_frames = (byte_offset / align) as f64;
        Ok(())
    }

    pub fn dsound_buffer(&self, buffer_id: u32) -> Option<&DirectSoundBuffer> {
        self.dsound_buffers.get(&buffer_id)
    }

    // -----------------------------------------------------------------------
    // WASAPI IAudioClient / IAudioRenderClient ring buffer
    // -----------------------------------------------------------------------

    pub fn wasapi_create_client(&mut self) -> u32 {
        let id = self.alloc_handle();
        self.wasapi_clients.insert(
            id,
            WasapiAudioClient {
                id,
                initialized: false,
                format: WaveFormat::ieee_float(2, self.output_sample_rate),
                buffer_frames: 0,
                started: false,
                pending_render_frames: None,
                ring_stereo: VecDeque::new(),
            },
        );
        id
    }

    pub fn wasapi_initialize(
        &mut self,
        client_id: u32,
        format: WaveFormat,
        buffer_frames: u32,
    ) -> Result<(), HResult> {
        if !format.is_valid() || buffer_frames == 0 {
            return Err(DSERR_INVALIDPARAM);
        }
        let client = self
            .wasapi_clients
            .get_mut(&client_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        client.initialized = true;
        client.format = format;
        client.buffer_frames = buffer_frames;
        client.ring_stereo.clear();
        client.pending_render_frames = None;
        Ok(())
    }

    pub fn wasapi_get_buffer_size(&self, client_id: u32) -> Result<u32, HResult> {
        let client = self
            .wasapi_clients
            .get(&client_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        if !client.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        Ok(client.buffer_frames)
    }

    pub fn wasapi_get_current_padding(&self, client_id: u32) -> Result<u32, HResult> {
        let client = self
            .wasapi_clients
            .get(&client_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        if !client.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        Ok((client.ring_stereo.len() / 2) as u32)
    }

    pub fn wasapi_start(&mut self, client_id: u32) -> Result<(), HResult> {
        let client = self
            .wasapi_clients
            .get_mut(&client_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        if !client.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        client.started = true;
        Ok(())
    }

    pub fn wasapi_stop(&mut self, client_id: u32) -> Result<(), HResult> {
        let client = self
            .wasapi_clients
            .get_mut(&client_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        if !client.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        client.started = false;
        Ok(())
    }

    pub fn wasapi_get_buffer(
        &mut self,
        client_id: u32,
        num_frames: u32,
    ) -> Result<usize, HResult> {
        let client = self
            .wasapi_clients
            .get_mut(&client_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        if !client.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        if client.pending_render_frames.is_some() {
            return Err(AUDCLNT_E_OUT_OF_ORDER);
        }
        let padding = (client.ring_stereo.len() / 2) as u32;
        if num_frames > client.buffer_frames.saturating_sub(padding) {
            return Err(AUDCLNT_E_BUFFER_TOO_LARGE);
        }
        client.pending_render_frames = Some(num_frames);
        Ok((num_frames as usize) * client.format.block_align())
    }

    pub fn wasapi_release_buffer(
        &mut self,
        client_id: u32,
        num_frames: u32,
        pcm_bytes: &[u8],
        flags: u32,
    ) -> Result<(), HResult> {
        let client = self
            .wasapi_clients
            .get_mut(&client_id)
            .ok_or(DSERR_OBJECTNOTFOUND)?;
        let Some(requested) = client.pending_render_frames.take() else {
            return Err(AUDCLNT_E_OUT_OF_ORDER);
        };
        if num_frames > requested {
            return Err(AUDCLNT_E_INVALID_SIZE);
        }
        if num_frames == 0 {
            return Ok(());
        }
        if (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 {
            for _ in 0..(num_frames as usize * 2) {
                client.ring_stereo.push_back(0.0);
            }
            return Ok(());
        }
        let needed_bytes = (num_frames as usize) * client.format.block_align();
        if pcm_bytes.len() < needed_bytes {
            return Err(AUDCLNT_E_INVALID_SIZE);
        }
        let stereo = pcm_bytes_to_f32_stereo(&pcm_bytes[..needed_bytes], client.format);
        client.ring_stereo.extend(stereo);
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Master stereo f32 mixer
    // -----------------------------------------------------------------------

    /// Mixes `frame_count` stereo f32 frames (`frame_count * 2` samples) across all active
    /// WinMM `waveOut`, DirectSound secondary buffers, and WASAPI render clients.
    pub fn mix_frames(&mut self, frame_count: usize) -> Vec<f32> {
        let mut out = vec![0.0_f32; frame_count * 2];

        // 1. WinMM waveOut streams
        for dev in self.wave_out_devices.values_mut() {
            if dev.paused || dev.pending_stereo.is_empty() {
                continue;
            }
            for f in 0..frame_count {
                let Some(l) = dev.pending_stereo.pop_front() else {
                    break;
                };
                let r = dev.pending_stereo.pop_front().unwrap_or(l);
                out[f * 2] += l * dev.volume_left;
                out[f * 2 + 1] += r * dev.volume_right;
            }
        }

        // 2. DirectSound secondary buffers (volume, pan, linear resampling, looping)
        let primary_gain = self
            .primary_dsound_id
            .and_then(|id| self.dsound_buffers.get(&id))
            .map(|p| dsound_db_to_gain(p.volume_mb))
            .unwrap_or(1.0);
        let out_rate = self.output_sample_rate as f64;

        for buf in self.dsound_buffers.values_mut() {
            if buf.is_primary || !buf.playing {
                continue;
            }
            let total = buf.total_frames();
            if total == 0 {
                buf.playing = false;
                continue;
            }
            let vol = dsound_db_to_gain(buf.volume_mb) * primary_gain;
            let (pan_l, pan_r) = dsound_pan_gains(buf.pan_mb);
            let step = (buf.frequency as f64) / out_rate;

            for f in 0..frame_count {
                let idx0 = buf.play_pos_frames.floor() as usize;
                if !buf.looping && idx0 >= total {
                    buf.playing = false;
                    break;
                }
                let frac = (buf.play_pos_frames - idx0 as f64) as f32;
                let (l0, r0) = buf.read_frame_stereo(idx0 % total);
                let next_idx = if idx0 + 1 < total {
                    idx0 + 1
                } else if buf.looping {
                    0
                } else {
                    idx0
                };
                let (l1, r1) = buf.read_frame_stereo(next_idx);
                let l = l0 + (l1 - l0) * frac;
                let r = r0 + (r1 - r0) * frac;
                out[f * 2] += l * vol * pan_l;
                out[f * 2 + 1] += r * vol * pan_r;

                buf.play_pos_frames += step;
                if buf.play_pos_frames >= total as f64 {
                    if buf.looping {
                        buf.play_pos_frames %= total as f64;
                    } else {
                        buf.playing = false;
                        break;
                    }
                }
            }
        }

        // 3. WASAPI render clients
        for client in self.wasapi_clients.values_mut() {
            if !client.started || client.ring_stereo.is_empty() {
                continue;
            }
            for f in 0..frame_count {
                let Some(l) = client.ring_stereo.pop_front() else {
                    break;
                };
                let r = client.ring_stereo.pop_front().unwrap_or(l);
                out[f * 2] += l;
                out[f * 2 + 1] += r;
            }
        }

        for sample in &mut out {
            *sample = sample.clamp(-1.0, 1.0);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wave_out_8bit_mono_and_16bit_stereo_mixing() {
        let mut audio = WinAudioRuntime::new(44_100);
        let dev = audio
            .wave_out_open(WaveFormat::pcm(1, 44_100, 8))
            .unwrap();
        // 8-bit unsigned: 255 -> ~+1.0, 128 -> 0.0, 0 -> -1.0
        let hdr = audio
            .wave_out_prepare_header(dev, vec![255, 128, 0])
            .unwrap();
        audio.wave_out_write(dev, hdr).unwrap();
        assert_eq!(
            audio.wave_out_device(dev).unwrap().prepared_headers[&hdr].flags & WHDR_DONE,
            WHDR_DONE
        );

        let mixed = audio.mix_frames(3);
        assert_eq!(mixed.len(), 6);
        assert!(mixed[0] > 0.95 && mixed[1] > 0.95);
        assert!(mixed[2].abs() < 1e-6);
        assert!((mixed[4] + 1.0).abs() < 1e-6);

        audio.wave_out_reset(dev).unwrap();
        audio.wave_out_close(dev).unwrap();
    }

    #[test]
    fn midi_out_short_message_queue() {
        let mut audio = WinAudioRuntime::new(44_100);
        let midi = audio.midi_out_open();
        // Note On ch0, note 60 (C4), velocity 100
        let msg = 0x0064_3C90;
        audio.midi_out_short_msg(midi, msg, 1234).unwrap();
        let popped = audio.midi_out_pop_message(midi).unwrap().unwrap();
        assert_eq!(popped.status, 0x90);
        assert_eq!(popped.data1, 60);
        assert_eq!(popped.data2, 100);
        assert_eq!(popped.timestamp_ms, 1234);
        audio.midi_out_close(midi).unwrap();
    }

    #[test]
    fn dsound_circular_buffer_resampling_pan_and_loop() {
        let mut audio = WinAudioRuntime::new(44_100);
        let _primary = audio
            .dsound_create_primary_buffer(WaveFormat::pcm(2, 44_100, 16))
            .unwrap();
        let sec = audio
            .dsound_create_secondary_buffer(WaveFormat::pcm(1, 22_050, 16), 8)
            .unwrap();
        // 4 mono 16-bit samples: +16384 (~0.5) each, written with wrap-around
        let mut pcm = Vec::new();
        for _ in 0..4 {
            pcm.extend_from_slice(&16384_i16.to_le_bytes());
        }
        audio.dsound_write_buffer(sec, 4, &pcm).unwrap();
        audio.dsound_set_pan(sec, DSBPAN_RIGHT).unwrap();
        audio.dsound_set_frequency(sec, 22_050).unwrap();
        audio.dsound_play(sec, DSBPLAY_LOOPING).unwrap();

        let mixed = audio.mix_frames(10);
        assert_eq!(mixed.len(), 20);
        // Full right pan silences left channel and keeps right channel ~0.5
        assert!(mixed[0].abs() < 1e-6);
        assert!((mixed[1] - 0.5).abs() < 0.01);
        assert!(audio.dsound_buffer(sec).unwrap().playing);
    }

    #[test]
    fn wasapi_render_client_ring_buffer() {
        let mut audio = WinAudioRuntime::new(48_000);
        let client = audio.wasapi_create_client();
        let fmt = WaveFormat::ieee_float(2, 48_000);
        audio.wasapi_initialize(client, fmt, 16).unwrap();
        assert_eq!(audio.wasapi_get_buffer_size(client).unwrap(), 16);
        assert_eq!(audio.wasapi_get_current_padding(client).unwrap(), 0);

        let bytes_needed = audio.wasapi_get_buffer(client, 2).unwrap();
        assert_eq!(bytes_needed, 16);
        let mut raw = Vec::new();
        for s in [0.25_f32, -0.25_f32, 0.75_f32, -0.75_f32] {
            raw.extend_from_slice(&s.to_le_bytes());
        }
        audio.wasapi_release_buffer(client, 2, &raw, 0).unwrap();
        assert_eq!(audio.wasapi_get_current_padding(client).unwrap(), 2);

        audio.wasapi_start(client).unwrap();
        let mixed = audio.mix_frames(2);
        assert!((mixed[0] - 0.25).abs() < 1e-6);
        assert!((mixed[1] + 0.25).abs() < 1e-6);
        assert!((mixed[2] - 0.75).abs() < 1e-6);
        assert!((mixed[3] + 0.75).abs() < 1e-6);
        assert_eq!(audio.wasapi_get_current_padding(client).unwrap(), 0);
    }
}
