//! Audio, MIDI, AVI/VfW, DirectShow, and Media Foundation DLL implementations:
//! `avrt.dll`, `mmdevapi.dll`, `audioses.dll`, `wdmaud.drv`, `msacm32.dll`, `midimap.dll`,
//! `avifil32.dll`, `msvfw32.dll`, `quartz.dll`, `mfplat.dll`, and `mf.dll`.

use std::collections::{BTreeMap, VecDeque};

// ---------------------------------------------------------------------------
// Common Win32 / COM / Multimedia status codes
// ---------------------------------------------------------------------------

pub const S_OK: u32 = 0x0000_0000;
pub const S_FALSE: u32 = 0x0000_0001;
pub const E_FAIL: u32 = 0x8000_4005;
pub const E_INVALIDARG: u32 = 0x8007_0057;
pub const E_NOTIMPL: u32 = 0x8000_4001;
pub const E_HANDLE: u32 = 0x8007_0006;
pub const E_NOTFOUND: u32 = 0x8007_0490;
pub const E_OUTOFMEMORY: u32 = 0x8007_000E;

pub const AUDCLNT_E_NOT_INITIALIZED: u32 = 0x8889_0001;
pub const AUDCLNT_E_ALREADY_INITIALIZED: u32 = 0x8889_0002;
pub const AUDCLNT_E_BUFFER_TOO_LARGE: u32 = 0x8889_0006;
pub const AUDCLNT_E_UNSUPPORTED_FORMAT: u32 = 0x8889_0008;
pub const AUDCLNT_E_BUFFER_EMPTY: u32 = 0x8889_001B;

pub const AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY: u32 = 0x1;
pub const AUDCLNT_BUFFERFLAGS_SILENT: u32 = 0x2;
pub const AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR: u32 = 0x4;

pub const WAVE_FORMAT_PCM: u16 = 0x0001;
pub const WAVE_FORMAT_IEEE_FLOAT: u16 = 0x0003;
pub const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;

pub const DEVICE_STATE_ACTIVE: u32 = 0x0000_0001;
pub const DEVICE_STATE_DISABLED: u32 = 0x0000_0002;
pub const DEVICE_STATE_NOTPRESENT: u32 = 0x0000_0004;
pub const DEVICE_STATE_UNPLUGGED: u32 = 0x0000_0008;
pub const DEVICE_STATEMASK_ALL: u32 = 0x0000_000F;

pub const MMSYSERR_NOERROR: u32 = 0;
pub const MMSYSERR_ERROR: u32 = 1;
pub const MMSYSERR_BADDEVICEID: u32 = 2;
pub const MMSYSERR_INVALHANDLE: u32 = 5;
pub const MMSYSERR_INVALPARAM: u32 = 11;
pub const ACMERR_NOTPOSSIBLE: u32 = 512;

// WDM audio driver message IDs (wdmaud.drv)
pub const WODM_GETNUMDEVS: u32 = 3;
pub const WODM_GETDEVCAPS: u32 = 4;
pub const WODM_OPEN: u32 = 5;
pub const WODM_CLOSE: u32 = 6;
pub const WODM_WRITE: u32 = 9;
pub const WODM_RESET: u32 = 12;
pub const WODM_GETVOLUME: u32 = 15;
pub const WODM_SETVOLUME: u32 = 16;

// VfW IC errors (msvfw32.dll)
pub const ICERR_OK: u32 = 0;
pub const ICERR_UNSUPPORTED: u32 = 0xFFFF_FFFF;
pub const ICERR_BADFORMAT: u32 = 0xFFFF_FFFE;
pub const ICERR_BADHANDLE: u32 = 0xFFFF_FFF8;
pub const ICMODE_COMPRESS: u32 = 1;
pub const ICMODE_DECOMPRESS: u32 = 2;
pub const ICMODE_FASTDECOMPRESS: u32 = 3;
pub const ICMODE_QUERY: u32 = 4;

// Media Foundation constants (mfplat.dll / mf.dll)
pub const MF_VERSION: u32 = 0x0002_0070;
pub const MFSTARTUP_FULL: u32 = 0;
pub const MFSTARTUP_LITE: u32 = 1;
pub const MF_E_NOT_INITIALIZED: u32 = 0xC00D_36B6;
pub const MF_E_ATTRIBUTENOTFOUND: u32 = 0xC00D_36E6;
pub const MF_E_INVALIDMEDIATYPE: u32 = 0xC00D_36B4;

/// 128-bit GUID used by DirectShow and Media Foundation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct MediaGuid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl MediaGuid {
    pub const fn new(data1: u32, data2: u16, data3: u16, data4: [u8; 8]) -> Self {
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }
}

// Well-known Media Foundation attribute & media type GUIDs
pub const MF_MT_MAJOR_TYPE: MediaGuid = MediaGuid::new(
    0x48EB_A18E,
    0xF8C9,
    0x4687,
    [0xBF, 0x11, 0x0A, 0x74, 0xC9, 0xF9, 0x6A, 0x8F],
);
pub const MF_MT_SUBTYPE: MediaGuid = MediaGuid::new(
    0xF7E3_4C9A,
    0x42E8,
    0x4714,
    [0xB7, 0x4B, 0xCB, 0x29, 0xD7, 0x2C, 0x35, 0xE5],
);
pub const MF_MT_FRAME_SIZE: MediaGuid = MediaGuid::new(
    0x1652_C33D,
    0xD6B2,
    0x4012,
    [0xB8, 0x34, 0x72, 0x03, 0x08, 0x49, 0xA3, 0x7D],
);
pub const MF_MT_FRAME_RATE: MediaGuid = MediaGuid::new(
    0xC459_A2E8,
    0x3D2C,
    0x4E44,
    [0xB1, 0x32, 0xFE, 0xE5, 0x15, 0x6C, 0x7B, 0xB0],
);
pub const MF_MT_AUDIO_NUM_CHANNELS: MediaGuid = MediaGuid::new(
    0x37E4_8BF5,
    0x645E,
    0x4C5B,
    [0x89, 0xDE, 0xAD, 0xA9, 0xE2, 0x9B, 0x69, 0x6A],
);
pub const MF_MT_AUDIO_SAMPLES_PER_SECOND: MediaGuid = MediaGuid::new(
    0x5FAEE_AE7,
    0x0290,
    0x4C31,
    [0x9E, 0x8A, 0xC5, 0x34, 0xF6, 0x8D, 0x9D, 0xBA],
);
pub const MF_MT_AUDIO_BITS_PER_SAMPLE: MediaGuid = MediaGuid::new(
    0xF2DE_B57F,
    0x40FA,
    0x4764,
    [0xAA, 0x33, 0xED, 0x4F, 0x2D, 0x1F, 0xF6, 0x69],
);

pub const MF_MEDIA_TYPE_VIDEO: MediaGuid = MediaGuid::new(
    0x7364_6976,
    0x0000,
    0x0010,
    [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71],
);
pub const MF_MEDIA_TYPE_AUDIO: MediaGuid = MediaGuid::new(
    0x7364_7561,
    0x0000,
    0x0010,
    [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71],
);
pub const MF_AUDIO_FORMAT_PCM: MediaGuid = MediaGuid::new(
    0x0000_0001,
    0x0000,
    0x0010,
    [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71],
);
pub const MF_AUDIO_FORMAT_FLOAT: MediaGuid = MediaGuid::new(
    0x0000_0003,
    0x0000,
    0x0010,
    [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71],
);
pub const MF_VIDEO_FORMAT_RGB32: MediaGuid = MediaGuid::new(
    0x0000_0016,
    0x0000,
    0x0010,
    [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71],
);
pub const MF_VIDEO_FORMAT_NV12: MediaGuid = MediaGuid::new(
    0x3231_564E,
    0x0000,
    0x0010,
    [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71],
);
pub const MF_VIDEO_FORMAT_H264: MediaGuid = MediaGuid::new(
    0x3436_3248,
    0x0000,
    0x0010,
    [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71],
);

// ---------------------------------------------------------------------------
// Shared Audio Format Struct (WAVEFORMATEX)
// ---------------------------------------------------------------------------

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
    pub fn pcm(channels: u16, samples_per_sec: u32, bits_per_sample: u16) -> Self {
        let block_align = channels.saturating_mul(bits_per_sample / 8);
        let avg_bytes_per_sec = samples_per_sec.saturating_mul(block_align as u32);
        Self {
            format_tag: WAVE_FORMAT_PCM,
            channels,
            samples_per_sec,
            avg_bytes_per_sec,
            block_align,
            bits_per_sample,
            cb_size: 0,
        }
    }

    pub fn ieee_float(channels: u16, samples_per_sec: u32) -> Self {
        let block_align = channels.saturating_mul(4);
        let avg_bytes_per_sec = samples_per_sec.saturating_mul(block_align as u32);
        Self {
            format_tag: WAVE_FORMAT_IEEE_FLOAT,
            channels,
            samples_per_sec,
            avg_bytes_per_sec,
            block_align,
            bits_per_sample: 32,
            cb_size: 0,
        }
    }

    pub fn bytes_per_frame(&self) -> usize {
        if self.block_align > 0 {
            self.block_align as usize
        } else {
            (self.channels as usize) * ((self.bits_per_sample as usize) / 8).max(1)
        }
    }

    pub fn is_valid_pcm_or_float(&self) -> bool {
        if self.channels == 0 || self.channels > 8 || self.samples_per_sec == 0 {
            return false;
        }
        match self.format_tag {
            WAVE_FORMAT_PCM => matches!(self.bits_per_sample, 8 | 16 | 24 | 32),
            WAVE_FORMAT_IEEE_FLOAT => self.bits_per_sample == 32,
            _ => false,
        }
    }
}

// ---------------------------------------------------------------------------
// 1. avrt.dll (MMCSS)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AvrtPriority {
    VeryLow = -2,
    Low = -1,
    Normal = 0,
    High = 1,
    Critical = 2,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MmThreadTask {
    pub handle: u64,
    pub task_name: String,
    pub secondary_task: Option<String>,
    pub task_index: u32,
    pub priority: AvrtPriority,
}

// ---------------------------------------------------------------------------
// 2. mmdevapi.dll (IMMDeviceEnumerator)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DataFlow {
    Render = 0,
    Capture = 1,
    All = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DeviceRole {
    Console = 0,
    Multimedia = 1,
    Communications = 2,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MmDeviceInfo {
    pub id: String,
    pub friendly_name: String,
    pub data_flow: DataFlow,
    pub state: u32,
    pub mix_format: WaveFormatEx,
}

// ---------------------------------------------------------------------------
// 3. audioses.dll (IAudioClient / IAudioRenderClient / IAudioCaptureClient)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioShareMode {
    Shared = 0,
    Exclusive = 1,
}

#[derive(Debug, Clone)]
pub struct PcmRingBuffer {
    bytes_per_frame: usize,
    capacity_frames: usize,
    storage: VecDeque<u8>,
    total_frames_written: u64,
    total_frames_read: u64,
}

impl PcmRingBuffer {
    pub fn new(capacity_frames: usize, bytes_per_frame: usize) -> Self {
        let cap = capacity_frames.max(1);
        let bpf = bytes_per_frame.max(1);
        Self {
            bytes_per_frame: bpf,
            capacity_frames: cap,
            storage: VecDeque::with_capacity(cap * bpf),
            total_frames_written: 0,
            total_frames_read: 0,
        }
    }

    pub fn capacity_frames(&self) -> usize {
        self.capacity_frames
    }

    pub fn queued_frames(&self) -> usize {
        self.storage.len() / self.bytes_per_frame
    }

    pub fn free_frames(&self) -> usize {
        self.capacity_frames.saturating_sub(self.queued_frames())
    }

    pub fn write_frames(&mut self, data: &[u8], num_frames: usize, silent: bool) -> Result<(), u32> {
        if num_frames > self.free_frames() {
            return Err(AUDCLNT_E_BUFFER_TOO_LARGE);
        }
        let needed = num_frames * self.bytes_per_frame;
        if silent {
            for _ in 0..needed {
                self.storage.push_back(0);
            }
        } else {
            if data.len() < needed {
                return Err(E_INVALIDARG);
            }
            for &b in &data[..needed] {
                self.storage.push_back(b);
            }
        }
        self.total_frames_written += num_frames as u64;
        Ok(())
    }

    pub fn read_frames(&mut self, max_frames: usize) -> Vec<u8> {
        let available = self.queued_frames().min(max_frames);
        let byte_count = available * self.bytes_per_frame;
        let mut out = Vec::with_capacity(byte_count);
        for _ in 0..byte_count {
            if let Some(b) = self.storage.pop_front() {
                out.push(b);
            }
        }
        self.total_frames_read += available as u64;
        out
    }

    pub fn clear(&mut self) {
        self.storage.clear();
    }

    pub fn total_frames_written(&self) -> u64 {
        self.total_frames_written
    }

    pub fn total_frames_read(&self) -> u64 {
        self.total_frames_read
    }
}

#[derive(Debug, Clone)]
pub struct AudioClientSession {
    pub handle: u64,
    pub endpoint_id: String,
    pub data_flow: DataFlow,
    pub initialized: bool,
    pub running: bool,
    pub share_mode: AudioShareMode,
    pub stream_flags: u32,
    pub format: WaveFormatEx,
    pub buffer_duration_100ns: u64,
    pub ring: PcmRingBuffer,
    pub master_volume: f32,
    pub muted: bool,
    pub pending_render_frames: Option<usize>,
    pub pending_capture_frames: Option<usize>,
}

// ---------------------------------------------------------------------------
// 4. wdmaud.drv
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WaveDevCaps {
    pub manufacturer_id: u16,
    pub product_id: u16,
    pub driver_version: u32,
    pub name: String,
    pub formats: u32,
    pub channels: u16,
}

#[derive(Debug, Clone)]
pub struct WdmWaveDevice {
    pub dev_id: u32,
    pub caps: WaveDevCaps,
    pub open: bool,
    pub volume_lr: u32,
    pub written_bytes: usize,
}

// ---------------------------------------------------------------------------
// 5. msacm32.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct AcmStream {
    pub handle: u64,
    pub src_format: WaveFormatEx,
    pub dst_format: WaveFormatEx,
    pub flags: u32,
    pub total_src_bytes: u64,
    pub total_dst_bytes: u64,
}

// ---------------------------------------------------------------------------
// 6. midimap.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MidiEventKind {
    NoteOff { channel: u8, note: u8, velocity: u8 },
    NoteOn { channel: u8, note: u8, velocity: u8 },
    PolyAftertouch { channel: u8, note: u8, pressure: u8 },
    ControlChange { channel: u8, controller: u8, value: u8 },
    ProgramChange { channel: u8, program: u8 },
    ChannelPressure { channel: u8, pressure: u8 },
    PitchBend { channel: u8, value14: u16 },
    SysEx { data: Vec<u8> },
    System { status: u8, data1: u8, data2: u8 },
}

#[derive(Debug, Clone)]
pub struct MidiChannelState {
    pub program: u8,
    pub volume: u8,
    pub pan: u8,
    pub pitch_bend: u16,
    pub active_notes: BTreeMap<u8, u8>,
}

impl Default for MidiChannelState {
    fn default() -> Self {
        Self {
            program: 0,
            volume: 100,
            pan: 64,
            pitch_bend: 8192,
            active_notes: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct MidiMapperSession {
    pub handle: u64,
    pub channel_map: [u8; 16],
    pub channels: [MidiChannelState; 16],
    pub routed_events: Vec<MidiEventKind>,
}

impl MidiMapperSession {
    fn new(handle: u64) -> Self {
        let mut channel_map = [0u8; 16];
        for (i, slot) in channel_map.iter_mut().enumerate() {
            *slot = i as u8;
        }
        Self {
            handle,
            channel_map,
            channels: std::array::from_fn(|_| MidiChannelState::default()),
            routed_events: Vec::new(),
        }
    }
}

/// Returns the General MIDI Level 1 instrument name for a program number (0..=127).
pub fn gm_instrument_name(program: u8) -> &'static str {
    match program {
        0 => "Acoustic Grand Piano",
        1 => "Bright Acoustic Piano",
        2 => "Electric Grand Piano",
        4 => "Electric Piano 1",
        16 => "Drawbar Organ",
        24 => "Acoustic Guitar (nylon)",
        25 => "Acoustic Guitar (steel)",
        32 => "Acoustic Bass",
        33 => "Electric Bass (finger)",
        40 => "Violin",
        48 => "String Ensemble 1",
        56 => "Trumpet",
        65 => "Alto Sax",
        73 => "Flute",
        80 => "Lead 1 (square)",
        81 => "Lead 2 (sawtooth)",
        88 => "Pad 1 (new age)",
        118 => "Synth Drum",
        _ => "GM Instrument",
    }
}

// ---------------------------------------------------------------------------
// AudioStackDlls unified manager
// ---------------------------------------------------------------------------

pub struct AudioStackDlls {
    next_handle: u64,
    next_task_index: u32,
    mmcss_tasks: BTreeMap<u64, MmThreadTask>,
    endpoints: BTreeMap<String, MmDeviceInfo>,
    default_endpoints: BTreeMap<(DataFlow, DeviceRole), String>,
    audio_clients: BTreeMap<u64, AudioClientSession>,
    wdm_wave_out: Vec<WdmWaveDevice>,
    wdm_wave_in: Vec<WdmWaveDevice>,
    acm_streams: BTreeMap<u64, AcmStream>,
    midi_sessions: BTreeMap<u64, MidiMapperSession>,
}

impl Default for AudioStackDlls {
    fn default() -> Self {
        Self::new()
    }
}

impl AudioStackDlls {
    pub fn new() -> Self {
        let mut endpoints = BTreeMap::new();
        let render_id = "{0.0.0.00000000}.{11111111-2222-3333-4444-555555555551}".to_string();
        let capture_id = "{0.0.1.00000000}.{11111111-2222-3333-4444-555555555552}".to_string();

        endpoints.insert(
            render_id.clone(),
            MmDeviceInfo {
                id: render_id.clone(),
                friendly_name: "Speakers (vibeOS High Definition Audio)".to_string(),
                data_flow: DataFlow::Render,
                state: DEVICE_STATE_ACTIVE,
                mix_format: WaveFormatEx::ieee_float(2, 48_000),
            },
        );
        endpoints.insert(
            capture_id.clone(),
            MmDeviceInfo {
                id: capture_id.clone(),
                friendly_name: "Microphone (vibeOS High Definition Audio)".to_string(),
                data_flow: DataFlow::Capture,
                state: DEVICE_STATE_ACTIVE,
                mix_format: WaveFormatEx::ieee_float(2, 48_000),
            },
        );

        let mut default_endpoints = BTreeMap::new();
        for role in [
            DeviceRole::Console,
            DeviceRole::Multimedia,
            DeviceRole::Communications,
        ] {
            default_endpoints.insert((DataFlow::Render, role), render_id.clone());
            default_endpoints.insert((DataFlow::Capture, role), capture_id.clone());
        }

        let wdm_wave_out = vec![WdmWaveDevice {
            dev_id: 0,
            caps: WaveDevCaps {
                manufacturer_id: 1,
                product_id: 100,
                driver_version: 0x000A_0000,
                name: "Speakers (vibeOS HD Audio)".to_string(),
                formats: 0x000F_FFFF,
                channels: 2,
            },
            open: false,
            volume_lr: 0xFFFF_FFFF,
            written_bytes: 0,
        }];
        let wdm_wave_in = vec![WdmWaveDevice {
            dev_id: 0,
            caps: WaveDevCaps {
                manufacturer_id: 1,
                product_id: 101,
                driver_version: 0x000A_0000,
                name: "Microphone (vibeOS HD Audio)".to_string(),
                formats: 0x000F_FFFF,
                channels: 2,
            },
            open: false,
            volume_lr: 0xFFFF_FFFF,
            written_bytes: 0,
        }];

        Self {
            next_handle: 0x1000,
            next_task_index: 1,
            mmcss_tasks: BTreeMap::new(),
            endpoints,
            default_endpoints,
            audio_clients: BTreeMap::new(),
            wdm_wave_out,
            wdm_wave_in,
            acm_streams: BTreeMap::new(),
            midi_sessions: BTreeMap::new(),
        }
    }

    fn alloc_handle(&mut self) -> u64 {
        let h = self.next_handle;
        self.next_handle += 1;
        h
    }

    // --- avrt.dll ---

    pub fn av_set_mm_thread_characteristics_w(
        &mut self,
        task_name: &str,
        task_index: &mut u32,
    ) -> Result<u64, u32> {
        if task_name.is_empty() {
            return Err(E_INVALIDARG);
        }
        if *task_index == 0 {
            *task_index = self.next_task_index;
            self.next_task_index += 1;
        }
        let handle = self.alloc_handle();
        let priority = if task_name.eq_ignore_ascii_case("Pro Audio") {
            AvrtPriority::Critical
        } else if task_name.eq_ignore_ascii_case("Audio")
            || task_name.eq_ignore_ascii_case("Games")
        {
            AvrtPriority::High
        } else {
            AvrtPriority::Normal
        };
        self.mmcss_tasks.insert(
            handle,
            MmThreadTask {
                handle,
                task_name: task_name.to_string(),
                secondary_task: None,
                task_index: *task_index,
                priority,
            },
        );
        Ok(handle)
    }

    pub fn av_set_mm_max_thread_characteristics_w(
        &mut self,
        first_task: &str,
        second_task: &str,
        task_index: &mut u32,
    ) -> Result<u64, u32> {
        let handle = self.av_set_mm_thread_characteristics_w(first_task, task_index)?;
        if let Some(entry) = self.mmcss_tasks.get_mut(&handle) {
            entry.secondary_task = Some(second_task.to_string());
        }
        Ok(handle)
    }

    pub fn av_set_mm_thread_priority(
        &mut self,
        avrt_handle: u64,
        priority: AvrtPriority,
    ) -> Result<(), u32> {
        let entry = self.mmcss_tasks.get_mut(&avrt_handle).ok_or(E_HANDLE)?;
        entry.priority = priority;
        Ok(())
    }

    pub fn av_revert_mm_thread_characteristics(&mut self, avrt_handle: u64) -> Result<(), u32> {
        self.mmcss_tasks
            .remove(&avrt_handle)
            .map(|_| ())
            .ok_or(E_HANDLE)
    }

    pub fn get_mmcss_task(&self, avrt_handle: u64) -> Option<&MmThreadTask> {
        self.mmcss_tasks.get(&avrt_handle)
    }

    // --- mmdevapi.dll ---

    pub fn register_audio_endpoint(&mut self, endpoint: MmDeviceInfo) {
        self.endpoints.insert(endpoint.id.clone(), endpoint);
    }

    pub fn set_default_audio_endpoint(
        &mut self,
        data_flow: DataFlow,
        role: DeviceRole,
        endpoint_id: &str,
    ) -> Result<(), u32> {
        let ep = self.endpoints.get(endpoint_id).ok_or(E_NOTFOUND)?;
        if data_flow != DataFlow::All && ep.data_flow != data_flow {
            return Err(E_INVALIDARG);
        }
        self.default_endpoints
            .insert((ep.data_flow, role), endpoint_id.to_string());
        Ok(())
    }

    pub fn enum_audio_endpoints(&self, data_flow: DataFlow, state_mask: u32) -> Vec<MmDeviceInfo> {
        self.endpoints
            .values()
            .filter(|ep| {
                let flow_ok = data_flow == DataFlow::All || ep.data_flow == data_flow;
                let state_ok = (ep.state & state_mask) != 0;
                flow_ok && state_ok
            })
            .cloned()
            .collect()
    }

    pub fn get_default_audio_endpoint(
        &self,
        data_flow: DataFlow,
        role: DeviceRole,
    ) -> Result<MmDeviceInfo, u32> {
        let id = self
            .default_endpoints
            .get(&(data_flow, role))
            .ok_or(E_NOTFOUND)?;
        self.endpoints.get(id).cloned().ok_or(E_NOTFOUND)
    }

    pub fn get_device(&self, endpoint_id: &str) -> Result<MmDeviceInfo, u32> {
        self.endpoints.get(endpoint_id).cloned().ok_or(E_NOTFOUND)
    }

    // --- audioses.dll (WASAPI) ---

    pub fn activate_audio_client(&mut self, endpoint_id: &str) -> Result<u64, u32> {
        let ep = self.endpoints.get(endpoint_id).ok_or(E_NOTFOUND)?.clone();
        let handle = self.alloc_handle();
        let session = AudioClientSession {
            handle,
            endpoint_id: ep.id,
            data_flow: ep.data_flow,
            initialized: false,
            running: false,
            share_mode: AudioShareMode::Shared,
            stream_flags: 0,
            format: ep.mix_format,
            buffer_duration_100ns: 100_000,
            ring: PcmRingBuffer::new(480, ep.mix_format.bytes_per_frame()),
            master_volume: 1.0,
            muted: false,
            pending_render_frames: None,
            pending_capture_frames: None,
        };
        self.audio_clients.insert(handle, session);
        Ok(handle)
    }

    pub fn audio_client_get_mix_format(&self, client: u64) -> Result<WaveFormatEx, u32> {
        self.audio_clients
            .get(&client)
            .map(|c| c.format)
            .ok_or(E_HANDLE)
    }

    pub fn audio_client_initialize(
        &mut self,
        client: u64,
        share_mode: AudioShareMode,
        stream_flags: u32,
        buffer_duration_100ns: u64,
        format: WaveFormatEx,
    ) -> Result<(), u32> {
        if !format.is_valid_pcm_or_float() {
            return Err(AUDCLNT_E_UNSUPPORTED_FORMAT);
        }
        let session = self.audio_clients.get_mut(&client).ok_or(E_HANDLE)?;
        if session.initialized {
            return Err(AUDCLNT_E_ALREADY_INITIALIZED);
        }
        let duration_100ns = buffer_duration_100ns.max(100_000); // minimum 10 ms
        let frames = ((format.samples_per_sec as u64 * duration_100ns) / 10_000_000).max(64) as usize;
        session.share_mode = share_mode;
        session.stream_flags = stream_flags;
        session.format = format;
        session.buffer_duration_100ns = duration_100ns;
        session.ring = PcmRingBuffer::new(frames, format.bytes_per_frame());
        session.initialized = true;
        Ok(())
    }

    pub fn audio_client_get_buffer_size(&self, client: u64) -> Result<usize, u32> {
        let session = self.audio_clients.get(&client).ok_or(E_HANDLE)?;
        if !session.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        Ok(session.ring.capacity_frames())
    }

    pub fn audio_client_get_current_padding(&self, client: u64) -> Result<usize, u32> {
        let session = self.audio_clients.get(&client).ok_or(E_HANDLE)?;
        if !session.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        Ok(session.ring.queued_frames())
    }

    pub fn audio_client_start(&mut self, client: u64) -> Result<(), u32> {
        let session = self.audio_clients.get_mut(&client).ok_or(E_HANDLE)?;
        if !session.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        session.running = true;
        Ok(())
    }

    pub fn audio_client_stop(&mut self, client: u64) -> Result<(), u32> {
        let session = self.audio_clients.get_mut(&client).ok_or(E_HANDLE)?;
        if !session.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        session.running = false;
        Ok(())
    }

    pub fn audio_client_reset(&mut self, client: u64) -> Result<(), u32> {
        let session = self.audio_clients.get_mut(&client).ok_or(E_HANDLE)?;
        if !session.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        session.ring.clear();
        session.pending_render_frames = None;
        session.pending_capture_frames = None;
        Ok(())
    }

    pub fn audio_client_set_volume(
        &mut self,
        client: u64,
        level: f32,
        muted: bool,
    ) -> Result<(), u32> {
        let session = self.audio_clients.get_mut(&client).ok_or(E_HANDLE)?;
        session.master_volume = level.clamp(0.0, 1.0);
        session.muted = muted;
        Ok(())
    }

    /// `IAudioRenderClient::GetBuffer` reserves `num_frames` in the render ring buffer.
    pub fn render_client_get_buffer(
        &mut self,
        client: u64,
        num_frames: usize,
    ) -> Result<usize, u32> {
        let session = self.audio_clients.get_mut(&client).ok_or(E_HANDLE)?;
        if !session.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        if session.data_flow != DataFlow::Render {
            return Err(E_INVALIDARG);
        }
        if num_frames > session.ring.free_frames() {
            return Err(AUDCLNT_E_BUFFER_TOO_LARGE);
        }
        session.pending_render_frames = Some(num_frames);
        Ok(num_frames * session.format.bytes_per_frame())
    }

    /// `IAudioRenderClient::ReleaseBuffer` commits PCM frames (or silence) into the ring buffer.
    pub fn render_client_release_buffer(
        &mut self,
        client: u64,
        num_frames: usize,
        pcm_data: &[u8],
        flags: u32,
    ) -> Result<(), u32> {
        let session = self.audio_clients.get_mut(&client).ok_or(E_HANDLE)?;
        if !session.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        let reserved = session.pending_render_frames.take().unwrap_or(num_frames);
        if num_frames > reserved {
            return Err(E_INVALIDARG);
        }
        let silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || session.muted;
        session.ring.write_frames(pcm_data, num_frames, silent)
    }

    /// Host sink helper: drains rendered frames from an `IAudioRenderClient` ring buffer.
    pub fn drain_rendered_frames(&mut self, client: u64, max_frames: usize) -> Result<Vec<u8>, u32> {
        let session = self.audio_clients.get_mut(&client).ok_or(E_HANDLE)?;
        if !session.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        Ok(session.ring.read_frames(max_frames))
    }

    /// Host microphone helper: pushes captured PCM frames into an `IAudioCaptureClient` ring buffer.
    pub fn push_capture_frames(
        &mut self,
        client: u64,
        num_frames: usize,
        pcm_data: &[u8],
    ) -> Result<(), u32> {
        let session = self.audio_clients.get_mut(&client).ok_or(E_HANDLE)?;
        if !session.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        if session.data_flow != DataFlow::Capture {
            return Err(E_INVALIDARG);
        }
        session.ring.write_frames(pcm_data, num_frames, false)
    }

    /// `IAudioCaptureClient::GetNextPacketSize`
    pub fn capture_client_get_next_packet_size(&self, client: u64) -> Result<usize, u32> {
        let session = self.audio_clients.get(&client).ok_or(E_HANDLE)?;
        if !session.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        Ok(session.ring.queued_frames())
    }

    /// `IAudioCaptureClient::GetBuffer`
    pub fn capture_client_get_buffer(
        &mut self,
        client: u64,
    ) -> Result<(Vec<u8>, usize, u32), u32> {
        let session = self.audio_clients.get_mut(&client).ok_or(E_HANDLE)?;
        if !session.initialized {
            return Err(AUDCLNT_E_NOT_INITIALIZED);
        }
        if session.data_flow != DataFlow::Capture {
            return Err(E_INVALIDARG);
        }
        let queued = session.ring.queued_frames();
        if queued == 0 {
            return Err(AUDCLNT_E_BUFFER_EMPTY);
        }
        let data = session.ring.read_frames(queued);
        session.pending_capture_frames = Some(queued);
        let flags = if session.muted {
            AUDCLNT_BUFFERFLAGS_SILENT
        } else {
            0
        };
        Ok((data, queued, flags))
    }

    /// `IAudioCaptureClient::ReleaseBuffer`
    pub fn capture_client_release_buffer(
        &mut self,
        client: u64,
        num_frames: usize,
    ) -> Result<(), u32> {
        let session = self.audio_clients.get_mut(&client).ok_or(E_HANDLE)?;
        if let Some(pending) = session.pending_capture_frames.take() {
            if num_frames > pending {
                return Err(E_INVALIDARG);
            }
        }
        Ok(())
    }

    // --- wdmaud.drv ---

    pub fn wod_message(&mut self, dev_id: u32, msg: u32, param: u32) -> Result<u32, u32> {
        if msg == WODM_GETNUMDEVS {
            return Ok(self.wdm_wave_out.len() as u32);
        }
        let dev = self
            .wdm_wave_out
            .get_mut(dev_id as usize)
            .ok_or(MMSYSERR_BADDEVICEID)?;
        match msg {
            WODM_GETDEVCAPS => Ok(MMSYSERR_NOERROR),
            WODM_OPEN => {
                dev.open = true;
                Ok(MMSYSERR_NOERROR)
            }
            WODM_CLOSE => {
                dev.open = false;
                Ok(MMSYSERR_NOERROR)
            }
            WODM_WRITE => {
                if !dev.open {
                    return Err(MMSYSERR_INVALHANDLE);
                }
                dev.written_bytes = dev.written_bytes.saturating_add(param as usize);
                Ok(MMSYSERR_NOERROR)
            }
            WODM_RESET => {
                dev.written_bytes = 0;
                Ok(MMSYSERR_NOERROR)
            }
            WODM_GETVOLUME => Ok(dev.volume_lr),
            WODM_SETVOLUME => {
                dev.volume_lr = param;
                Ok(MMSYSERR_NOERROR)
            }
            _ => Err(MMSYSERR_INVALPARAM),
        }
    }

    pub fn wid_get_num_devs(&self) -> u32 {
        self.wdm_wave_in.len() as u32
    }

    pub fn wod_get_dev_caps(&self, dev_id: u32) -> Result<WaveDevCaps, u32> {
        self.wdm_wave_out
            .get(dev_id as usize)
            .map(|d| d.caps.clone())
            .ok_or(MMSYSERR_BADDEVICEID)
    }

    // --- msacm32.dll ---

    pub fn acm_get_version(&self) -> u32 {
        0x0500_0000
    }

    pub fn acm_stream_open(
        &mut self,
        src_format: WaveFormatEx,
        dst_format: WaveFormatEx,
        flags: u32,
    ) -> Result<u64, u32> {
        if !src_format.is_valid_pcm_or_float() || !dst_format.is_valid_pcm_or_float() {
            return Err(ACMERR_NOTPOSSIBLE);
        }
        let handle = self.alloc_handle();
        self.acm_streams.insert(
            handle,
            AcmStream {
                handle,
                src_format,
                dst_format,
                flags,
                total_src_bytes: 0,
                total_dst_bytes: 0,
            },
        );
        Ok(handle)
    }

    pub fn acm_stream_size(&self, stream_handle: u64, src_bytes: usize) -> Result<usize, u32> {
        let stream = self
            .acm_streams
            .get(&stream_handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        let src_bpf = stream.src_format.bytes_per_frame();
        let src_frames = src_bytes / src_bpf;
        let dst_frames = resampled_frame_count(
            src_frames,
            stream.src_format.samples_per_sec,
            stream.dst_format.samples_per_sec,
        );
        Ok(dst_frames * stream.dst_format.bytes_per_frame())
    }

    pub fn acm_stream_convert(
        &mut self,
        stream_handle: u64,
        src_bytes: &[u8],
    ) -> Result<Vec<u8>, u32> {
        let (src_fmt, dst_fmt) = {
            let stream = self
                .acm_streams
                .get(&stream_handle)
                .ok_or(MMSYSERR_INVALHANDLE)?;
            (stream.src_format, stream.dst_format)
        };
        let converted = convert_pcm_audio(src_bytes, src_fmt, dst_fmt)?;
        if let Some(stream) = self.acm_streams.get_mut(&stream_handle) {
            stream.total_src_bytes += src_bytes.len() as u64;
            stream.total_dst_bytes += converted.len() as u64;
        }
        Ok(converted)
    }

    pub fn acm_stream_close(&mut self, stream_handle: u64) -> Result<(), u32> {
        self.acm_streams
            .remove(&stream_handle)
            .map(|_| ())
            .ok_or(MMSYSERR_INVALHANDLE)
    }

    // --- midimap.dll ---

    pub fn midi_map_open(&mut self) -> u64 {
        let handle = self.alloc_handle();
        self.midi_sessions
            .insert(handle, MidiMapperSession::new(handle));
        handle
    }

    pub fn midi_map_close(&mut self, handle: u64) -> Result<(), u32> {
        self.midi_sessions
            .remove(&handle)
            .map(|_| ())
            .ok_or(MMSYSERR_INVALHANDLE)
    }

    pub fn midi_map_set_channel_route(
        &mut self,
        handle: u64,
        src_channel: u8,
        dst_channel: u8,
    ) -> Result<(), u32> {
        if src_channel >= 16 || dst_channel >= 16 {
            return Err(MMSYSERR_INVALPARAM);
        }
        let session = self
            .midi_sessions
            .get_mut(&handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        session.channel_map[src_channel as usize] = dst_channel;
        Ok(())
    }

    pub fn midi_short_msg(&mut self, handle: u64, dw_msg: u32) -> Result<MidiEventKind, u32> {
        let session = self
            .midi_sessions
            .get_mut(&handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        let status = (dw_msg & 0xFF) as u8;
        let data1 = ((dw_msg >> 8) & 0x7F) as u8;
        let data2 = ((dw_msg >> 16) & 0x7F) as u8;
        let kind_nibble = status & 0xF0;
        let raw_ch = (status & 0x0F) as usize;
        let ch = session.channel_map[raw_ch];
        let ch_state = &mut session.channels[ch as usize];

        let event = match kind_nibble {
            0x80 => {
                ch_state.active_notes.remove(&data1);
                MidiEventKind::NoteOff {
                    channel: ch,
                    note: data1,
                    velocity: data2,
                }
            }
            0x90 => {
                if data2 == 0 {
                    ch_state.active_notes.remove(&data1);
                    MidiEventKind::NoteOff {
                        channel: ch,
                        note: data1,
                        velocity: 0,
                    }
                } else {
                    ch_state.active_notes.insert(data1, data2);
                    MidiEventKind::NoteOn {
                        channel: ch,
                        note: data1,
                        velocity: data2,
                    }
                }
            }
            0xA0 => MidiEventKind::PolyAftertouch {
                channel: ch,
                note: data1,
                pressure: data2,
            },
            0xB0 => {
                match data1 {
                    7 => ch_state.volume = data2,
                    10 => ch_state.pan = data2,
                    120 | 123 => ch_state.active_notes.clear(),
                    _ => {}
                }
                MidiEventKind::ControlChange {
                    channel: ch,
                    controller: data1,
                    value: data2,
                }
            }
            0xC0 => {
                ch_state.program = data1;
                MidiEventKind::ProgramChange {
                    channel: ch,
                    program: data1,
                }
            }
            0xD0 => MidiEventKind::ChannelPressure {
                channel: ch,
                pressure: data1,
            },
            0xE0 => {
                let value14 = (data1 as u16) | ((data2 as u16) << 7);
                ch_state.pitch_bend = value14;
                MidiEventKind::PitchBend {
                    channel: ch,
                    value14,
                }
            }
            _ => MidiEventKind::System {
                status,
                data1,
                data2,
            },
        };
        session.routed_events.push(event.clone());
        Ok(event)
    }

    pub fn midi_long_msg(&mut self, handle: u64, sysex: &[u8]) -> Result<(), u32> {
        let session = self
            .midi_sessions
            .get_mut(&handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        session.routed_events.push(MidiEventKind::SysEx {
            data: sysex.to_vec(),
        });
        Ok(())
    }

    pub fn midi_reset(&mut self, handle: u64) -> Result<(), u32> {
        let session = self
            .midi_sessions
            .get_mut(&handle)
            .ok_or(MMSYSERR_INVALHANDLE)?;
        for ch in &mut session.channels {
            ch.active_notes.clear();
            ch.pitch_bend = 8192;
        }
        Ok(())
    }

    pub fn get_midi_session(&self, handle: u64) -> Option<&MidiMapperSession> {
        self.midi_sessions.get(&handle)
    }
}

// ---------------------------------------------------------------------------
// Real PCM bit-depth, channel, and sample-rate conversion for msacm32.dll
// ---------------------------------------------------------------------------

fn resampled_frame_count(src_frames: usize, src_rate: u32, dst_rate: u32) -> usize {
    if src_frames == 0 || src_rate == 0 || dst_rate == 0 {
        return 0;
    }
    if src_rate == dst_rate {
        return src_frames;
    }
    (((src_frames as u64) * (dst_rate as u64) + (src_rate as u64 / 2)) / (src_rate as u64))
        .max(1) as usize
}

fn decode_pcm_to_f32_frames(src: &[u8], fmt: WaveFormatEx) -> Result<Vec<Vec<f32>>, u32> {
    if !fmt.is_valid_pcm_or_float() {
        return Err(ACMERR_NOTPOSSIBLE);
    }
    let ch = fmt.channels as usize;
    let bpf = fmt.bytes_per_frame();
    let frame_count = src.len() / bpf;
    let mut frames = Vec::with_capacity(frame_count);

    for f in 0..frame_count {
        let base = f * bpf;
        let mut frame = Vec::with_capacity(ch);
        for c in 0..ch {
            let sample = match (fmt.format_tag, fmt.bits_per_sample) {
                (WAVE_FORMAT_PCM, 8) => {
                    let u = src[base + c];
                    (u as f32 - 128.0) / 128.0
                }
                (WAVE_FORMAT_PCM, 16) => {
                    let off = base + c * 2;
                    let s = i16::from_le_bytes([src[off], src[off + 1]]);
                    s as f32 / 32768.0
                }
                (WAVE_FORMAT_PCM, 24) => {
                    let off = base + c * 3;
                    let sign_ext = if (src[off + 2] & 0x80) != 0 { 0xFF } else { 0x00 };
                    let s = i32::from_le_bytes([src[off], src[off + 1], src[off + 2], sign_ext]);
                    s as f32 / 8_388_608.0
                }
                (WAVE_FORMAT_PCM, 32) => {
                    let off = base + c * 4;
                    let s = i32::from_le_bytes([src[off], src[off + 1], src[off + 2], src[off + 3]]);
                    (s as f64 / 2_147_483_648.0) as f32
                }
                (WAVE_FORMAT_IEEE_FLOAT, 32) => {
                    let off = base + c * 4;
                    f32::from_le_bytes([src[off], src[off + 1], src[off + 2], src[off + 3]])
                }
                _ => return Err(ACMERR_NOTPOSSIBLE),
            };
            frame.push(sample);
        }
        frames.push(frame);
    }
    Ok(frames)
}

fn remap_channels(frames: &[Vec<f32>], dst_channels: usize) -> Vec<Vec<f32>> {
    frames
        .iter()
        .map(|frame| {
            let src_ch = frame.len();
            if src_ch == dst_channels {
                return frame.clone();
            }
            if dst_channels == 1 {
                let sum: f32 = frame.iter().copied().sum();
                return vec![sum / (src_ch as f32)];
            }
            if src_ch == 1 {
                return vec![frame[0]; dst_channels];
            }
            let mut out = vec![0.0f32; dst_channels];
            for (i, slot) in out.iter_mut().enumerate() {
                *slot = frame[i % src_ch];
            }
            out
        })
        .collect()
}

fn resample_linear(frames: &[Vec<f32>], src_rate: u32, dst_rate: u32) -> Vec<Vec<f32>> {
    if frames.is_empty() || src_rate == dst_rate {
        return frames.to_vec();
    }
    let dst_len = resampled_frame_count(frames.len(), src_rate, dst_rate);
    let ch = frames[0].len();
    let ratio = (src_rate as f64) / (dst_rate as f64);
    let mut out = Vec::with_capacity(dst_len);

    for i in 0..dst_len {
        let pos = (i as f64) * ratio;
        let idx0 = (pos.floor() as usize).min(frames.len() - 1);
        let idx1 = (idx0 + 1).min(frames.len() - 1);
        let frac = (pos - (idx0 as f64)) as f32;
        let mut frame = Vec::with_capacity(ch);
        for c in 0..ch {
            let a = frames[idx0][c];
            let b = frames[idx1][c];
            frame.push(a + (b - a) * frac);
        }
        out.push(frame);
    }
    out
}

fn encode_f32_frames_to_pcm(frames: &[Vec<f32>], fmt: WaveFormatEx) -> Result<Vec<u8>, u32> {
    let mut out = Vec::with_capacity(frames.len() * fmt.bytes_per_frame());
    for frame in frames {
        for &sample in frame {
            let clamped = sample.clamp(-1.0, 1.0);
            match (fmt.format_tag, fmt.bits_per_sample) {
                (WAVE_FORMAT_PCM, 8) => {
                    let v = ((clamped * 127.0) + 128.0).round().clamp(0.0, 255.0) as u8;
                    out.push(v);
                }
                (WAVE_FORMAT_PCM, 16) => {
                    let v = (clamped * 32767.0).round().clamp(-32768.0, 32767.0) as i16;
                    out.extend_from_slice(&v.to_le_bytes());
                }
                (WAVE_FORMAT_PCM, 24) => {
                    let v = (clamped * 8_388_607.0)
                        .round()
                        .clamp(-8_388_608.0, 8_388_607.0) as i32;
                    let b = v.to_le_bytes();
                    out.extend_from_slice(&b[0..3]);
                }
                (WAVE_FORMAT_PCM, 32) => {
                    let v = ((clamped as f64) * 2_147_483_647.0)
                        .round()
                        .clamp(-2_147_483_648.0, 2_147_483_647.0) as i32;
                    out.extend_from_slice(&v.to_le_bytes());
                }
                (WAVE_FORMAT_IEEE_FLOAT, 32) => {
                    out.extend_from_slice(&sample.to_le_bytes());
                }
                _ => return Err(ACMERR_NOTPOSSIBLE),
            }
        }
    }
    Ok(out)
}

pub fn convert_pcm_audio(
    src_bytes: &[u8],
    src_fmt: WaveFormatEx,
    dst_fmt: WaveFormatEx,
) -> Result<Vec<u8>, u32> {
    let decoded = decode_pcm_to_f32_frames(src_bytes, src_fmt)?;
    let remapped = remap_channels(&decoded, dst_fmt.channels as usize);
    let resampled = resample_linear(&remapped, src_fmt.samples_per_sec, dst_fmt.samples_per_sec);
    encode_f32_frames_to_pcm(&resampled, dst_fmt)
}

// ===========================================================================
// Video, DirectShow, and Media Foundation:
// avifil32.dll, msvfw32.dll, quartz.dll, mfplat.dll, mf.dll
// ===========================================================================

// --- 7. avifil32.dll (RIFF AVI parser) ---

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AviMainHeader {
    pub micro_sec_per_frame: u32,
    pub max_bytes_per_sec: u32,
    pub flags: u32,
    pub total_frames: u32,
    pub initial_frames: u32,
    pub streams: u32,
    pub suggested_buffer_size: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AviStreamHeader {
    pub fcc_type: [u8; 4],
    pub fcc_handler: [u8; 4],
    pub flags: u32,
    pub scale: u32,
    pub rate: u32,
    pub start: u32,
    pub length: u32,
    pub suggested_buffer_size: u32,
    pub sample_size: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AviStreamInfo {
    pub index: usize,
    pub header: AviStreamHeader,
    pub format_bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AviDataChunk {
    pub chunk_id: [u8; 4],
    pub stream_index: usize,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AviFileInfo {
    pub main_header: AviMainHeader,
    pub streams: Vec<AviStreamInfo>,
    pub chunks: Vec<AviDataChunk>,
}

fn read_u32_le(bytes: &[u8], off: usize) -> Option<u32> {
    let slice = bytes.get(off..off + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_fourcc(bytes: &[u8], off: usize) -> Option<[u8; 4]> {
    let slice = bytes.get(off..off + 4)?;
    Some([slice[0], slice[1], slice[2], slice[3]])
}

/// Parses a RIFF AVI container (`hdrl` -> `avih` + `strl`/`strh`/`strf`, and `movi` chunks).
pub fn parse_riff_avi(bytes: &[u8]) -> Result<AviFileInfo, u32> {
    if bytes.len() < 12 {
        return Err(E_INVALIDARG);
    }
    if &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"AVI " {
        return Err(E_INVALIDARG);
    }
    let riff_size = read_u32_le(bytes, 4).ok_or(E_INVALIDARG)? as usize;
    let end = (8usize.saturating_add(riff_size)).min(bytes.len());

    let mut main_header: Option<AviMainHeader> = None;
    let mut streams: Vec<AviStreamInfo> = Vec::new();
    let mut chunks: Vec<AviDataChunk> = Vec::new();

    let mut pos = 12;
    while pos + 8 <= end {
        let fourcc = read_fourcc(bytes, pos).ok_or(E_INVALIDARG)?;
        let size = read_u32_le(bytes, pos + 4).ok_or(E_INVALIDARG)? as usize;
        let payload_start = pos + 8;
        let payload_end = payload_start.saturating_add(size).min(end);
        let payload = &bytes[payload_start..payload_end];

        if &fourcc == b"LIST" && payload.len() >= 4 {
            let list_type = &payload[0..4];
            let sub = &payload[4..];
            if list_type == b"hdrl" {
                parse_avi_hdrl(sub, &mut main_header, &mut streams)?;
            } else if list_type == b"movi" {
                parse_avi_movi(sub, &mut chunks);
            }
        }
        pos = payload_start.saturating_add(size + (size & 1));
    }

    let main_header = main_header.ok_or(E_INVALIDARG)?;
    Ok(AviFileInfo {
        main_header,
        streams,
        chunks,
    })
}

fn parse_avi_hdrl(
    sub: &[u8],
    main_header: &mut Option<AviMainHeader>,
    streams: &mut Vec<AviStreamInfo>,
) -> Result<(), u32> {
    let mut pos = 0;
    while pos + 8 <= sub.len() {
        let fourcc = read_fourcc(sub, pos).ok_or(E_INVALIDARG)?;
        let size = read_u32_le(sub, pos + 4).ok_or(E_INVALIDARG)? as usize;
        let start = pos + 8;
        let end = start.saturating_add(size).min(sub.len());
        let data = &sub[start..end];

        if &fourcc == b"avih" && data.len() >= 40 {
            *main_header = Some(AviMainHeader {
                micro_sec_per_frame: read_u32_le(data, 0).unwrap_or(0),
                max_bytes_per_sec: read_u32_le(data, 4).unwrap_or(0),
                flags: read_u32_le(data, 12).unwrap_or(0),
                total_frames: read_u32_le(data, 16).unwrap_or(0),
                initial_frames: read_u32_le(data, 20).unwrap_or(0),
                streams: read_u32_le(data, 24).unwrap_or(0),
                suggested_buffer_size: read_u32_le(data, 28).unwrap_or(0),
                width: read_u32_le(data, 32).unwrap_or(0),
                height: read_u32_le(data, 36).unwrap_or(0),
            });
        } else if &fourcc == b"LIST" && data.len() >= 4 && &data[0..4] == b"strl" {
            if let Some(info) = parse_avi_strl(&data[4..], streams.len()) {
                streams.push(info);
            }
        }
        pos = start.saturating_add(size + (size & 1));
    }
    Ok(())
}

fn parse_avi_strl(sub: &[u8], index: usize) -> Option<AviStreamInfo> {
    let mut header: Option<AviStreamHeader> = None;
    let mut format_bytes: Vec<u8> = Vec::new();
    let mut pos = 0;
    while pos + 8 <= sub.len() {
        let fourcc = read_fourcc(sub, pos)?;
        let size = read_u32_le(sub, pos + 4)? as usize;
        let start = pos + 8;
        let end = start.saturating_add(size).min(sub.len());
        let data = &sub[start..end];

        if &fourcc == b"strh" && data.len() >= 48 {
            header = Some(AviStreamHeader {
                fcc_type: read_fourcc(data, 0)?,
                fcc_handler: read_fourcc(data, 4)?,
                flags: read_u32_le(data, 8)?,
                scale: read_u32_le(data, 20)?,
                rate: read_u32_le(data, 24)?,
                start: read_u32_le(data, 28)?,
                length: read_u32_le(data, 32)?,
                suggested_buffer_size: read_u32_le(data, 36)?,
                sample_size: read_u32_le(data, 44)?,
            });
        } else if &fourcc == b"strf" {
            format_bytes = data.to_vec();
        }
        pos = start.saturating_add(size + (size & 1));
    }
    Some(AviStreamInfo {
        index,
        header: header?,
        format_bytes,
    })
}

fn parse_avi_movi(sub: &[u8], chunks: &mut Vec<AviDataChunk>) {
    let mut pos = 0;
    while pos + 8 <= sub.len() {
        let Some(fourcc) = read_fourcc(sub, pos) else {
            break;
        };
        let Some(size) = read_u32_le(sub, pos + 4).map(|v| v as usize) else {
            break;
        };
        let start = pos + 8;
        let end = start.saturating_add(size).min(sub.len());
        let data = &sub[start..end];
        if &fourcc == b"LIST" && data.len() >= 4 && &data[0..4] == b"rec " {
            parse_avi_movi(&data[4..], chunks);
        } else if fourcc[0].is_ascii_digit() && fourcc[1].is_ascii_digit() {
            let stream_index = ((fourcc[0] - b'0') as usize) * 10 + ((fourcc[1] - b'0') as usize);
            chunks.push(AviDataChunk {
                chunk_id: fourcc,
                stream_index,
                data: data.to_vec(),
            });
        }
        pos = start.saturating_add(size + (size & 1));
    }
}

/// Builds a valid minimal RIFF/AVI container in memory (for tests and muxing).
pub fn build_minimal_avi(
    width: u32,
    height: u32,
    fps: u32,
    handler: [u8; 4],
    frames: &[Vec<u8>],
) -> Vec<u8> {
    fn write_chunk(out: &mut Vec<u8>, id: &[u8; 4], payload: &[u8]) {
        out.extend_from_slice(id);
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(payload);
        if (payload.len() & 1) != 0 {
            out.push(0);
        }
    }
    fn write_list(out: &mut Vec<u8>, list_type: &[u8; 4], body: &[u8]) {
        out.extend_from_slice(b"LIST");
        out.extend_from_slice(&((body.len() + 4) as u32).to_le_bytes());
        out.extend_from_slice(list_type);
        out.extend_from_slice(body);
        if (body.len() & 1) != 0 {
            out.push(0);
        }
    }

    let micro_sec = if fps == 0 { 33_333 } else { 1_000_000 / fps };
    let mut avih = vec![0u8; 56];
    avih[0..4].copy_from_slice(&micro_sec.to_le_bytes());
    avih[16..20].copy_from_slice(&(frames.len() as u32).to_le_bytes());
    avih[24..28].copy_from_slice(&1u32.to_le_bytes());
    avih[32..36].copy_from_slice(&width.to_le_bytes());
    avih[36..40].copy_from_slice(&height.to_le_bytes());

    let mut strh = vec![0u8; 56];
    strh[0..4].copy_from_slice(b"vids");
    strh[4..8].copy_from_slice(&handler);
    strh[20..24].copy_from_slice(&1u32.to_le_bytes());
    strh[24..28].copy_from_slice(&fps.max(1).to_le_bytes());
    strh[32..36].copy_from_slice(&(frames.len() as u32).to_le_bytes());

    let mut strf = vec![0u8; 40];
    strf[0..4].copy_from_slice(&40u32.to_le_bytes());
    strf[4..8].copy_from_slice(&(width as i32).to_le_bytes());
    strf[8..12].copy_from_slice(&(height as i32).to_le_bytes());
    strf[12..14].copy_from_slice(&1u16.to_le_bytes());
    strf[14..16].copy_from_slice(&24u16.to_le_bytes());

    let mut strl_body = Vec::new();
    write_chunk(&mut strl_body, b"strh", &strh);
    write_chunk(&mut strl_body, b"strf", &strf);

    let mut hdrl_body = Vec::new();
    write_chunk(&mut hdrl_body, b"avih", &avih);
    write_list(&mut hdrl_body, b"strl", &strl_body);

    let mut movi_body = Vec::new();
    for frame in frames {
        write_chunk(&mut movi_body, b"00dc", frame);
    }

    let mut riff_body = Vec::new();
    riff_body.extend_from_slice(b"AVI ");
    write_list(&mut riff_body, b"hdrl", &hdrl_body);
    write_list(&mut riff_body, b"movi", &movi_body);

    let mut out = Vec::with_capacity(8 + riff_body.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(riff_body.len() as u32).to_le_bytes());
    out.extend_from_slice(&riff_body);
    out
}

// --- 8. msvfw32.dll (Video for Windows IC codecs) ---

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BitmapInfoHeader {
    pub width: i32,
    pub height: i32,
    pub bit_count: u16,
    pub compression: u32,
    pub size_image: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IcInfo {
    pub fcc_type: [u8; 4],
    pub fcc_handler: [u8; 4],
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone)]
pub struct IcCodecHandle {
    pub handle: u64,
    pub fcc_type: [u8; 4],
    pub fcc_handler: [u8; 4],
    pub mode: u32,
}

/// Decodes Microsoft RLE8 (`BI_RLE8`) into 8-bit paletted indices of `width * height`.
fn decode_mrle8(src: &[u8], width: usize, height: usize) -> Result<Vec<u8>, u32> {
    let mut out = vec![0u8; width * height];
    let mut x = 0usize;
    let mut y = 0usize;
    let mut i = 0usize;
    while i + 1 < src.len() {
        let count = src[i];
        let val = src[i + 1];
        i += 2;
        if count > 0 {
            for _ in 0..count {
                if x < width && y < height {
                    out[y * width + x] = val;
                }
                x += 1;
            }
        } else {
            match val {
                0 => {
                    // End of line
                    x = 0;
                    y += 1;
                }
                1 => {
                    // End of bitmap
                    break;
                }
                2 => {
                    // Delta
                    if i + 1 >= src.len() {
                        break;
                    }
                    x += src[i] as usize;
                    y += src[i + 1] as usize;
                    i += 2;
                }
                n => {
                    let abs_len = n as usize;
                    if i + abs_len > src.len() {
                        return Err(ICERR_BADFORMAT);
                    }
                    for k in 0..abs_len {
                        if x < width && y < height {
                            out[y * width + x] = src[i + k];
                        }
                        x += 1;
                    }
                    i += abs_len + (abs_len & 1);
                }
            }
        }
    }
    Ok(out)
}

/// Decodes YUY2 (4:2:2 packed) into BGRA32 using BT.601 coefficients.
fn decode_yuy2_to_bgra(src: &[u8], width: usize, height: usize) -> Result<Vec<u8>, u32> {
    let needed = width * height * 2;
    if src.len() < needed || !width.is_multiple_of(2) {
        return Err(ICERR_BADFORMAT);
    }
    let mut out = Vec::with_capacity(width * height * 4);
    let yuv_to_bgra = |y: u8, u: u8, v: u8| -> [u8; 4] {
        let c = y as i32 - 16;
        let d = u as i32 - 128;
        let e = v as i32 - 128;
        let r = ((298 * c + 409 * e + 128) >> 8).clamp(0, 255) as u8;
        let g = ((298 * c - 100 * d - 208 * e + 128) >> 8).clamp(0, 255) as u8;
        let b = ((298 * c + 516 * d + 128) >> 8).clamp(0, 255) as u8;
        [b, g, r, 255]
    };
    for chunk in src[..needed].chunks_exact(4) {
        out.extend_from_slice(&yuv_to_bgra(chunk[0], chunk[1], chunk[3]));
        out.extend_from_slice(&yuv_to_bgra(chunk[2], chunk[1], chunk[3]));
    }
    Ok(out)
}

// --- 9. quartz.dll (DirectShow IGraphBuilder / IMediaControl) ---

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FilterState {
    Stopped = 0,
    Paused = 1,
    Running = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PinDirection {
    Input = 0,
    Output = 1,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectShowPin {
    pub name: String,
    pub direction: PinDirection,
    pub major_type: MediaGuid,
    pub connected_to: Option<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectShowFilter {
    pub name: String,
    pub clsid_tag: String,
    pub pins: Vec<DirectShowPin>,
}

#[derive(Debug, Clone)]
pub struct FilterGraph {
    pub handle: u64,
    pub filters: BTreeMap<String, DirectShowFilter>,
    pub state: FilterState,
    pub current_pos_100ns: u64,
    pub duration_100ns: u64,
}

// --- 10 & 11. mfplat.dll + mf.dll (Media Foundation) ---

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MfAttributeValue {
    Guid(MediaGuid),
    Uint32(u32),
    Uint64(u64),
    String(String),
}

#[derive(Debug, Clone, Default)]
pub struct MfMediaType {
    pub handle: u64,
    pub attributes: BTreeMap<MediaGuid, MfAttributeValue>,
}

#[derive(Debug, Clone)]
pub struct MfMemoryBuffer {
    pub handle: u64,
    pub max_length: usize,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct MfSample {
    pub handle: u64,
    pub buffers: Vec<u64>,
    pub sample_time_100ns: i64,
    pub sample_duration_100ns: i64,
    pub sample_flags: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MfSessionState {
    Idle,
    Started,
    Paused,
    Stopped,
    Closed,
}

#[derive(Debug, Clone)]
pub struct MfMediaSession {
    pub handle: u64,
    pub state: MfSessionState,
    pub topology_url: Option<String>,
    pub position_100ns: i64,
}

// ---------------------------------------------------------------------------
// VideoDirectShowMf unified manager
// ---------------------------------------------------------------------------

pub struct VideoDirectShowMf {
    next_handle: u64,
    avi_refcount: u32,
    avi_files: BTreeMap<u64, AviFileInfo>,
    ic_codecs: BTreeMap<u64, IcCodecHandle>,
    graphs: BTreeMap<u64, FilterGraph>,
    mf_refcount: u32,
    mf_media_types: BTreeMap<u64, MfMediaType>,
    mf_buffers: BTreeMap<u64, MfMemoryBuffer>,
    mf_samples: BTreeMap<u64, MfSample>,
    mf_sessions: BTreeMap<u64, MfMediaSession>,
}

impl Default for VideoDirectShowMf {
    fn default() -> Self {
        Self::new()
    }
}

impl VideoDirectShowMf {
    pub fn new() -> Self {
        Self {
            next_handle: 0x2000,
            avi_refcount: 0,
            avi_files: BTreeMap::new(),
            ic_codecs: BTreeMap::new(),
            graphs: BTreeMap::new(),
            mf_refcount: 0,
            mf_media_types: BTreeMap::new(),
            mf_buffers: BTreeMap::new(),
            mf_samples: BTreeMap::new(),
            mf_sessions: BTreeMap::new(),
        }
    }

    fn alloc_handle(&mut self) -> u64 {
        let h = self.next_handle;
        self.next_handle += 1;
        h
    }

    // --- avifil32.dll ---

    pub fn avi_file_init(&mut self) {
        self.avi_refcount = self.avi_refcount.saturating_add(1);
    }

    pub fn avi_file_exit(&mut self) {
        self.avi_refcount = self.avi_refcount.saturating_sub(1);
    }

    pub fn avi_file_open_memory(&mut self, bytes: &[u8]) -> Result<u64, u32> {
        let parsed = parse_riff_avi(bytes)?;
        let handle = self.alloc_handle();
        self.avi_files.insert(handle, parsed);
        Ok(handle)
    }

    pub fn avi_file_info(&self, file_handle: u64) -> Result<&AviFileInfo, u32> {
        self.avi_files.get(&file_handle).ok_or(E_HANDLE)
    }

    pub fn avi_stream_read(
        &self,
        file_handle: u64,
        stream_index: usize,
        chunk_idx: usize,
    ) -> Result<&[u8], u32> {
        let info = self.avi_files.get(&file_handle).ok_or(E_HANDLE)?;
        info.chunks
            .iter()
            .filter(|c| c.stream_index == stream_index)
            .nth(chunk_idx)
            .map(|c| c.data.as_slice())
            .ok_or(E_NOTFOUND)
    }

    pub fn avi_file_release(&mut self, file_handle: u64) -> Result<(), u32> {
        self.avi_files
            .remove(&file_handle)
            .map(|_| ())
            .ok_or(E_HANDLE)
    }

    // --- msvfw32.dll ---

    pub fn ic_open(
        &mut self,
        fcc_type: [u8; 4],
        fcc_handler: [u8; 4],
        mode: u32,
    ) -> Result<u64, u32> {
        if &fcc_type != b"vidc" && &fcc_type != b"VIDC" {
            return Err(ICERR_UNSUPPORTED);
        }
        let supported = matches!(
            &fcc_handler,
            b"DIB " | b"MRLE" | b"mrle" | b"YUY2" | b"yuy2" | b"\0\0\0\0"
        );
        if !supported {
            return Err(ICERR_UNSUPPORTED);
        }
        let handle = self.alloc_handle();
        self.ic_codecs.insert(
            handle,
            IcCodecHandle {
                handle,
                fcc_type,
                fcc_handler,
                mode,
            },
        );
        Ok(handle)
    }

    pub fn ic_get_info(&self, hic: u64) -> Result<IcInfo, u32> {
        let codec = self.ic_codecs.get(&hic).ok_or(ICERR_BADHANDLE)?;
        let (name, description) = match &codec.fcc_handler {
            b"MRLE" | b"mrle" => ("MSRLE", "Microsoft RLE Video Codec"),
            b"YUY2" | b"yuy2" => ("YUY2", "YUV 4:2:2 Packed Decoder"),
            _ => ("DIB", "Uncompressed RGB Video Codec"),
        };
        Ok(IcInfo {
            fcc_type: codec.fcc_type,
            fcc_handler: codec.fcc_handler,
            name: name.to_string(),
            description: description.to_string(),
        })
    }

    pub fn ic_decompress(
        &self,
        hic: u64,
        src_fmt: &BitmapInfoHeader,
        src_data: &[u8],
        dst_fmt: &BitmapInfoHeader,
    ) -> Result<Vec<u8>, u32> {
        let codec = self.ic_codecs.get(&hic).ok_or(ICERR_BADHANDLE)?;
        let w = src_fmt.width.unsigned_abs() as usize;
        let h = src_fmt.height.unsigned_abs() as usize;
        if w == 0 || h == 0 {
            return Err(ICERR_BADFORMAT);
        }
        match &codec.fcc_handler {
            b"MRLE" | b"mrle" => {
                let indices = decode_mrle8(src_data, w, h)?;
                if dst_fmt.bit_count == 8 {
                    Ok(indices)
                } else {
                    // Expand 8-bit grayscale index to BGRA32
                    let mut bgra = Vec::with_capacity(w * h * 4);
                    for px in indices {
                        bgra.extend_from_slice(&[px, px, px, 255]);
                    }
                    Ok(bgra)
                }
            }
            b"YUY2" | b"yuy2" => decode_yuy2_to_bgra(src_data, w, h),
            _ => {
                // Uncompressed RGB24 -> BGRA32 or direct pass-through
                if src_fmt.bit_count == 24 && dst_fmt.bit_count == 32 {
                    let needed = w * h * 3;
                    if src_data.len() < needed {
                        return Err(ICERR_BADFORMAT);
                    }
                    let mut out = Vec::with_capacity(w * h * 4);
                    for px in src_data[..needed].chunks_exact(3) {
                        out.extend_from_slice(&[px[0], px[1], px[2], 255]);
                    }
                    Ok(out)
                } else {
                    Ok(src_data.to_vec())
                }
            }
        }
    }

    pub fn ic_close(&mut self, hic: u64) -> Result<(), u32> {
        self.ic_codecs
            .remove(&hic)
            .map(|_| ())
            .ok_or(ICERR_BADHANDLE)
    }

    // --- quartz.dll (DirectShow) ---

    pub fn graph_create(&mut self) -> u64 {
        let handle = self.alloc_handle();
        self.graphs.insert(
            handle,
            FilterGraph {
                handle,
                filters: BTreeMap::new(),
                state: FilterState::Stopped,
                current_pos_100ns: 0,
                duration_100ns: 0,
            },
        );
        handle
    }

    pub fn graph_add_filter(
        &mut self,
        graph_handle: u64,
        filter: DirectShowFilter,
    ) -> Result<(), u32> {
        let graph = self.graphs.get_mut(&graph_handle).ok_or(E_HANDLE)?;
        graph.filters.insert(filter.name.clone(), filter);
        Ok(())
    }

    pub fn graph_connect(
        &mut self,
        graph_handle: u64,
        out_filter: &str,
        out_pin_name: &str,
        in_filter: &str,
        in_pin_name: &str,
    ) -> Result<(), u32> {
        if out_filter == in_filter {
            return Err(E_INVALIDARG);
        }
        let graph = self.graphs.get_mut(&graph_handle).ok_or(E_HANDLE)?;
        let out_major = graph
            .filters
            .get(out_filter)
            .and_then(|f| {
                f.pins
                    .iter()
                    .find(|p| p.name == out_pin_name && p.direction == PinDirection::Output)
                    .map(|p| p.major_type)
            })
            .ok_or(E_NOTFOUND)?;
        let in_major = graph
            .filters
            .get(in_filter)
            .and_then(|f| {
                f.pins
                    .iter()
                    .find(|p| p.name == in_pin_name && p.direction == PinDirection::Input)
                    .map(|p| p.major_type)
            })
            .ok_or(E_NOTFOUND)?;
        if out_major != in_major {
            return Err(MF_E_INVALIDMEDIATYPE);
        }
        if let Some(f) = graph.filters.get_mut(out_filter) {
            if let Some(p) = f.pins.iter_mut().find(|p| p.name == out_pin_name) {
                p.connected_to = Some((in_filter.to_string(), in_pin_name.to_string()));
            }
        }
        if let Some(f) = graph.filters.get_mut(in_filter) {
            if let Some(p) = f.pins.iter_mut().find(|p| p.name == in_pin_name) {
                p.connected_to = Some((out_filter.to_string(), out_pin_name.to_string()));
            }
        }
        Ok(())
    }

    /// `IGraphBuilder::RenderFile` builds a source -> demux -> renderer pipeline.
    pub fn graph_render_file(&mut self, graph_handle: u64, file_path: &str) -> Result<(), u32> {
        let lower = file_path.to_ascii_lowercase();
        let is_video = lower.ends_with(".avi") || lower.ends_with(".mp4") || lower.ends_with(".wmv");
        let is_audio = lower.ends_with(".wav") || lower.ends_with(".mp3") || is_video;
        if !is_audio {
            return Err(E_INVALIDARG);
        }

        self.graph_add_filter(
            graph_handle,
            DirectShowFilter {
                name: "File Source (Async.)".to_string(),
                clsid_tag: "CLSID_AsyncReader".to_string(),
                pins: vec![DirectShowPin {
                    name: "Output".to_string(),
                    direction: PinDirection::Output,
                    major_type: if is_video {
                        MF_MEDIA_TYPE_VIDEO
                    } else {
                        MF_MEDIA_TYPE_AUDIO
                    },
                    connected_to: None,
                }],
            },
        )?;

        if is_video {
            self.graph_add_filter(
                graph_handle,
                DirectShowFilter {
                    name: "AVI Splitter".to_string(),
                    clsid_tag: "CLSID_AviSplitter".to_string(),
                    pins: vec![
                        DirectShowPin {
                            name: "Input".to_string(),
                            direction: PinDirection::Input,
                            major_type: MF_MEDIA_TYPE_VIDEO,
                            connected_to: None,
                        },
                        DirectShowPin {
                            name: "Stream 00".to_string(),
                            direction: PinDirection::Output,
                            major_type: MF_MEDIA_TYPE_VIDEO,
                            connected_to: None,
                        },
                        DirectShowPin {
                            name: "Stream 01".to_string(),
                            direction: PinDirection::Output,
                            major_type: MF_MEDIA_TYPE_AUDIO,
                            connected_to: None,
                        },
                    ],
                },
            )?;
            self.graph_add_filter(
                graph_handle,
                DirectShowFilter {
                    name: "Video Renderer".to_string(),
                    clsid_tag: "CLSID_VideoMixingRenderer9".to_string(),
                    pins: vec![DirectShowPin {
                        name: "VMR Input0".to_string(),
                        direction: PinDirection::Input,
                        major_type: MF_MEDIA_TYPE_VIDEO,
                        connected_to: None,
                    }],
                },
            )?;
            self.graph_add_filter(
                graph_handle,
                DirectShowFilter {
                    name: "Default DirectSound Device".to_string(),
                    clsid_tag: "CLSID_DSoundRender".to_string(),
                    pins: vec![DirectShowPin {
                        name: "Audio Input pin (rendered)".to_string(),
                        direction: PinDirection::Input,
                        major_type: MF_MEDIA_TYPE_AUDIO,
                        connected_to: None,
                    }],
                },
            )?;
            self.graph_connect(
                graph_handle,
                "File Source (Async.)",
                "Output",
                "AVI Splitter",
                "Input",
            )?;
            self.graph_connect(
                graph_handle,
                "AVI Splitter",
                "Stream 00",
                "Video Renderer",
                "VMR Input0",
            )?;
            self.graph_connect(
                graph_handle,
                "AVI Splitter",
                "Stream 01",
                "Default DirectSound Device",
                "Audio Input pin (rendered)",
            )?;
        } else {
            self.graph_add_filter(
                graph_handle,
                DirectShowFilter {
                    name: "Default DirectSound Device".to_string(),
                    clsid_tag: "CLSID_DSoundRender".to_string(),
                    pins: vec![DirectShowPin {
                        name: "Audio Input pin (rendered)".to_string(),
                        direction: PinDirection::Input,
                        major_type: MF_MEDIA_TYPE_AUDIO,
                        connected_to: None,
                    }],
                },
            )?;
            self.graph_connect(
                graph_handle,
                "File Source (Async.)",
                "Output",
                "Default DirectSound Device",
                "Audio Input pin (rendered)",
            )?;
        }
        if let Some(g) = self.graphs.get_mut(&graph_handle) {
            g.duration_100ns = 600_000_000; // 60 seconds default synthetic duration
        }
        Ok(())
    }

    pub fn media_control_run(&mut self, graph_handle: u64) -> Result<(), u32> {
        let graph = self.graphs.get_mut(&graph_handle).ok_or(E_HANDLE)?;
        graph.state = FilterState::Running;
        Ok(())
    }

    pub fn media_control_pause(&mut self, graph_handle: u64) -> Result<(), u32> {
        let graph = self.graphs.get_mut(&graph_handle).ok_or(E_HANDLE)?;
        graph.state = FilterState::Paused;
        Ok(())
    }

    pub fn media_control_stop(&mut self, graph_handle: u64) -> Result<(), u32> {
        let graph = self.graphs.get_mut(&graph_handle).ok_or(E_HANDLE)?;
        graph.state = FilterState::Stopped;
        graph.current_pos_100ns = 0;
        Ok(())
    }

    pub fn media_control_get_state(&self, graph_handle: u64) -> Result<FilterState, u32> {
        self.graphs
            .get(&graph_handle)
            .map(|g| g.state)
            .ok_or(E_HANDLE)
    }

    pub fn media_seeking_set_position(
        &mut self,
        graph_handle: u64,
        pos_100ns: u64,
    ) -> Result<(), u32> {
        let graph = self.graphs.get_mut(&graph_handle).ok_or(E_HANDLE)?;
        graph.current_pos_100ns = pos_100ns.min(graph.duration_100ns);
        Ok(())
    }

    pub fn get_graph(&self, graph_handle: u64) -> Option<&FilterGraph> {
        self.graphs.get(&graph_handle)
    }

    // --- mfplat.dll + mf.dll ---

    pub fn mf_startup(&mut self, _version: u32, _flags: u32) -> Result<(), u32> {
        self.mf_refcount = self.mf_refcount.saturating_add(1);
        Ok(())
    }

    pub fn mf_shutdown(&mut self) -> Result<(), u32> {
        if self.mf_refcount == 0 {
            return Err(MF_E_NOT_INITIALIZED);
        }
        self.mf_refcount -= 1;
        Ok(())
    }

    pub fn mf_is_initialized(&self) -> bool {
        self.mf_refcount > 0
    }

    pub fn mf_create_media_type(&mut self) -> Result<u64, u32> {
        if self.mf_refcount == 0 {
            return Err(MF_E_NOT_INITIALIZED);
        }
        let handle = self.alloc_handle();
        self.mf_media_types.insert(
            handle,
            MfMediaType {
                handle,
                attributes: BTreeMap::new(),
            },
        );
        Ok(handle)
    }

    pub fn mf_set_attribute(
        &mut self,
        mt_handle: u64,
        key: MediaGuid,
        value: MfAttributeValue,
    ) -> Result<(), u32> {
        let mt = self.mf_media_types.get_mut(&mt_handle).ok_or(E_HANDLE)?;
        mt.attributes.insert(key, value);
        Ok(())
    }

    pub fn mf_get_attribute(
        &self,
        mt_handle: u64,
        key: &MediaGuid,
    ) -> Result<&MfAttributeValue, u32> {
        let mt = self.mf_media_types.get(&mt_handle).ok_or(E_HANDLE)?;
        mt.attributes.get(key).ok_or(MF_E_ATTRIBUTENOTFOUND)
    }

    pub fn mf_create_memory_buffer(&mut self, max_length: usize) -> Result<u64, u32> {
        if self.mf_refcount == 0 {
            return Err(MF_E_NOT_INITIALIZED);
        }
        let handle = self.alloc_handle();
        self.mf_buffers.insert(
            handle,
            MfMemoryBuffer {
                handle,
                max_length,
                data: Vec::with_capacity(max_length),
            },
        );
        Ok(handle)
    }

    pub fn mf_buffer_write(&mut self, buf_handle: u64, payload: &[u8]) -> Result<(), u32> {
        let buf = self.mf_buffers.get_mut(&buf_handle).ok_or(E_HANDLE)?;
        if payload.len() > buf.max_length {
            return Err(E_OUTOFMEMORY);
        }
        buf.data.clear();
        buf.data.extend_from_slice(payload);
        Ok(())
    }

    pub fn mf_buffer_read(&self, buf_handle: u64) -> Result<&[u8], u32> {
        self.mf_buffers
            .get(&buf_handle)
            .map(|b| b.data.as_slice())
            .ok_or(E_HANDLE)
    }

    pub fn mf_create_sample(&mut self) -> Result<u64, u32> {
        if self.mf_refcount == 0 {
            return Err(MF_E_NOT_INITIALIZED);
        }
        let handle = self.alloc_handle();
        self.mf_samples.insert(
            handle,
            MfSample {
                handle,
                buffers: Vec::new(),
                sample_time_100ns: 0,
                sample_duration_100ns: 0,
                sample_flags: 0,
            },
        );
        Ok(handle)
    }

    pub fn mf_sample_add_buffer(&mut self, sample_handle: u64, buf_handle: u64) -> Result<(), u32> {
        if !self.mf_buffers.contains_key(&buf_handle) {
            return Err(E_HANDLE);
        }
        let sample = self.mf_samples.get_mut(&sample_handle).ok_or(E_HANDLE)?;
        sample.buffers.push(buf_handle);
        Ok(())
    }

    pub fn mf_sample_set_timing(
        &mut self,
        sample_handle: u64,
        time_100ns: i64,
        duration_100ns: i64,
    ) -> Result<(), u32> {
        let sample = self.mf_samples.get_mut(&sample_handle).ok_or(E_HANDLE)?;
        sample.sample_time_100ns = time_100ns;
        sample.sample_duration_100ns = duration_100ns;
        Ok(())
    }

    pub fn mf_sample_convert_to_contiguous_buffer(
        &mut self,
        sample_handle: u64,
    ) -> Result<Vec<u8>, u32> {
        let buf_ids = self
            .mf_samples
            .get(&sample_handle)
            .ok_or(E_HANDLE)?
            .buffers
            .clone();
        let mut combined = Vec::new();
        for id in buf_ids {
            if let Some(buf) = self.mf_buffers.get(&id) {
                combined.extend_from_slice(&buf.data);
            }
        }
        Ok(combined)
    }

    /// `mf.dll!MFCreateMediaSession`
    pub fn mf_create_media_session(&mut self) -> Result<u64, u32> {
        if self.mf_refcount == 0 {
            return Err(MF_E_NOT_INITIALIZED);
        }
        let handle = self.alloc_handle();
        self.mf_sessions.insert(
            handle,
            MfMediaSession {
                handle,
                state: MfSessionState::Idle,
                topology_url: None,
                position_100ns: 0,
            },
        );
        Ok(handle)
    }

    pub fn mf_session_set_topology(&mut self, session: u64, url: &str) -> Result<(), u32> {
        let s = self.mf_sessions.get_mut(&session).ok_or(E_HANDLE)?;
        s.topology_url = Some(url.to_string());
        Ok(())
    }

    pub fn mf_session_start(&mut self, session: u64, start_pos_100ns: i64) -> Result<(), u32> {
        let s = self.mf_sessions.get_mut(&session).ok_or(E_HANDLE)?;
        if s.state == MfSessionState::Closed {
            return Err(E_FAIL);
        }
        s.position_100ns = start_pos_100ns;
        s.state = MfSessionState::Started;
        Ok(())
    }

    pub fn mf_session_pause(&mut self, session: u64) -> Result<(), u32> {
        let s = self.mf_sessions.get_mut(&session).ok_or(E_HANDLE)?;
        s.state = MfSessionState::Paused;
        Ok(())
    }

    pub fn mf_session_stop(&mut self, session: u64) -> Result<(), u32> {
        let s = self.mf_sessions.get_mut(&session).ok_or(E_HANDLE)?;
        s.state = MfSessionState::Stopped;
        Ok(())
    }

    pub fn mf_session_close(&mut self, session: u64) -> Result<(), u32> {
        let s = self.mf_sessions.get_mut(&session).ok_or(E_HANDLE)?;
        s.state = MfSessionState::Closed;
        Ok(())
    }

    pub fn get_mf_session(&self, session: u64) -> Option<&MfMediaSession> {
        self.mf_sessions.get(&session)
    }
}
