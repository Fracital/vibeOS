//! Media Foundation stack:
//! - `mfcore.dll`: presentation clock, media event generator, protected media path stub
//! - `mf.dll`: `MFCreateMediaSession`, `MFCreateTopology`, `MFCreateSourceResolver`,
//!   `MFCreateAudioRendererActivate`, pipeline topology loader
//! - `mfreadwrite.dll`: `MFCreateSourceReaderFromURL`,
//!   `MFCreateSourceReaderFromByteStream`, `MFCreateSinkWriterFromURL`, frame sample pull/push
//! - `evr.dll`: `MFCreateVideoRenderer`, `MFCreateVideoRendererActivate`,
//!   Enhanced Video Renderer mixer and presenter

use std::collections::{BTreeMap, VecDeque};

// Standard Media Foundation HRESULTs.
pub const MF_S_OK: i32 = 0;
pub const MF_E_INVALIDARG: i32 = -2147024809; // 0x80070057
pub const MF_E_NOTIMPL: i32 = -2147467263; // 0x80004001
pub const MF_E_SHUTDOWN: i32 = -1072861851; // 0xC00D3E85
pub const MF_E_INVALIDREQUEST: i32 = -1072875854; // 0xC00D36B2
pub const MF_E_NO_MORE_TYPES: i32 = -1072875847; // 0xC00D36B9
pub const MF_E_END_OF_STREAM: i32 = -1072875842; // 0xC00D36BE
pub const MF_E_UNSUPPORTED_BYTESTREAM_TYPE: i32 = -1072875836; // 0xC00D36C4
pub const MF_E_TOPO_CODEC_NOT_FOUND: i32 = -1072868846; // 0xC00D5212
pub const MF_E_PMP_NOT_AVAILABLE: i32 = -1072845822; // 0xC00D7102
pub const MF_E_NO_EVENTS_AVAILABLE: i32 = -1072861856; // 0xC00D3E80

// Media Foundation event type constants.
pub const ME_UNKNOWN: u32 = 0;
pub const ME_ERROR: u32 = 1;
pub const ME_SESSION_TOPOLOGY_STATUS: u32 = 111;
pub const ME_SESSION_STARTED: u32 = 103;
pub const ME_SESSION_PAUSED: u32 = 104;
pub const ME_SESSION_STOPPED: u32 = 105;
pub const ME_SESSION_CLOSED: u32 = 106;
pub const ME_SESSION_ENDED: u32 = 107;
pub const ME_END_OF_PRESENTATION: u32 = 109;

// ---------------------------------------------------------------------------
// mfcore.dll: MediaType, Sample, PresentationClock, MediaEventGenerator, PMP
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MfMajorType {
    Video,
    Audio,
    Protected,
    Binary,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MfSubtype {
    H264,
    Hevc,
    Vp9,
    Nv12,
    Rgb32,
    Aac,
    Mp3,
    Pcm,
    Wma,
    Wmv,
}

impl MfSubtype {
    pub fn is_compressed(self) -> bool {
        matches!(
            self,
            Self::H264 | Self::Hevc | Self::Vp9 | Self::Aac | Self::Mp3 | Self::Wma | Self::Wmv
        )
    }

    pub fn uncompressed_target(self) -> Self {
        match self {
            Self::H264 | Self::Hevc | Self::Vp9 | Self::Wmv => Self::Nv12,
            Self::Aac | Self::Mp3 | Self::Wma => Self::Pcm,
            other => other,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MfMediaType {
    pub major_type: MfMajorType,
    pub subtype: MfSubtype,
    pub width: u32,
    pub height: u32,
    pub frame_rate_num: u32,
    pub frame_rate_den: u32,
    pub sample_rate: u32,
    pub channels: u16,
    pub bits_per_sample: u16,
    pub avg_bitrate: u32,
}

impl MfMediaType {
    pub fn video(subtype: MfSubtype, width: u32, height: u32, fps: u32) -> Self {
        Self {
            major_type: MfMajorType::Video,
            subtype,
            width,
            height,
            frame_rate_num: fps.max(1),
            frame_rate_den: 1,
            sample_rate: 0,
            channels: 0,
            bits_per_sample: 0,
            avg_bitrate: width.saturating_mul(height).saturating_mul(fps.max(1)) / 4,
        }
    }

    pub fn audio(subtype: MfSubtype, sample_rate: u32, channels: u16, bits: u16) -> Self {
        Self {
            major_type: MfMajorType::Audio,
            subtype,
            width: 0,
            height: 0,
            frame_rate_num: 0,
            frame_rate_den: 1,
            sample_rate,
            channels,
            bits_per_sample: bits,
            avg_bitrate: sample_rate * (channels as u32) * (bits as u32),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MfSample {
    pub stream_index: u32,
    pub timestamp_100ns: i64,
    pub duration_100ns: i64,
    pub flags: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MfClockState {
    Invalid,
    Stopped,
    Running,
    Paused,
}

#[derive(Debug, Clone)]
pub struct MfPresentationClock {
    pub state: MfClockState,
    pub time_100ns: i64,
    pub rate: f32,
}

impl Default for MfPresentationClock {
    fn default() -> Self {
        Self::new()
    }
}

impl MfPresentationClock {
    pub fn new() -> Self {
        Self {
            state: MfClockState::Stopped,
            time_100ns: 0,
            rate: 1.0,
        }
    }

    pub fn start(&mut self, start_offset_100ns: i64) -> i32 {
        if start_offset_100ns >= 0 {
            self.time_100ns = start_offset_100ns;
        }
        self.state = MfClockState::Running;
        MF_S_OK
    }

    pub fn pause(&mut self) -> i32 {
        if self.state != MfClockState::Running {
            return MF_E_INVALIDREQUEST;
        }
        self.state = MfClockState::Paused;
        MF_S_OK
    }

    pub fn stop(&mut self) -> i32 {
        self.state = MfClockState::Stopped;
        self.time_100ns = 0;
        MF_S_OK
    }

    pub fn advance(&mut self, delta_100ns: i64) {
        if self.state == MfClockState::Running && delta_100ns > 0 {
            let scaled = ((delta_100ns as f64) * (self.rate as f64)).round() as i64;
            self.time_100ns = self.time_100ns.saturating_add(scaled);
        }
    }

    pub fn get_time(&self) -> i64 {
        self.time_100ns
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MfMediaEvent {
    pub event_type: u32,
    pub status: i32,
    pub value: String,
}

#[derive(Debug, Clone, Default)]
pub struct MfMediaEventGenerator {
    pub shutdown: bool,
    queue: VecDeque<MfMediaEvent>,
}

impl MfMediaEventGenerator {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn queue_event(&mut self, event_type: u32, status: i32, value: impl Into<String>) -> i32 {
        if self.shutdown {
            return MF_E_SHUTDOWN;
        }
        self.queue.push_back(MfMediaEvent {
            event_type,
            status,
            value: value.into(),
        });
        MF_S_OK
    }

    pub fn get_event(&mut self) -> Result<MfMediaEvent, i32> {
        if self.shutdown {
            return Err(MF_E_SHUTDOWN);
        }
        self.queue.pop_front().ok_or(MF_E_NO_EVENTS_AVAILABLE)
    }

    pub fn pending_count(&self) -> usize {
        self.queue.len()
    }

    pub fn shutdown(&mut self) {
        self.shutdown = true;
        self.queue.clear();
    }
}

#[derive(Debug, Clone)]
pub struct MfPmpSession {
    pub id: u64,
    pub flags: u32,
    pub hardware_drm_available: bool,
    pub active: bool,
}

#[derive(Debug, Clone)]
pub struct MfCoreState {
    pub pmp_hardware_enabled: bool,
    pub pmp_sessions: BTreeMap<u64, MfPmpSession>,
    next_id: u64,
}

impl Default for MfCoreState {
    fn default() -> Self {
        Self::new()
    }
}

impl MfCoreState {
    pub fn new() -> Self {
        Self {
            pmp_hardware_enabled: false,
            pmp_sessions: BTreeMap::new(),
            next_id: 1,
        }
    }

    pub fn create_presentation_clock(&self) -> MfPresentationClock {
        MfPresentationClock::new()
    }

    pub fn create_event_generator(&self) -> MfMediaEventGenerator {
        MfMediaEventGenerator::new()
    }

    /// Protected Media Path stub (`MFCreatePMPMediaSession`).
    pub fn create_pmp_media_session(&mut self, flags: u32) -> Result<u64, i32> {
        if !self.pmp_hardware_enabled {
            return Err(MF_E_PMP_NOT_AVAILABLE);
        }
        let id = self.next_id;
        self.next_id += 1;
        self.pmp_sessions.insert(
            id,
            MfPmpSession {
                id,
                flags,
                hardware_drm_available: true,
                active: true,
            },
        );
        Ok(id)
    }
}

// ---------------------------------------------------------------------------
// evr.dll: Enhanced Video Renderer (Mixer & Presenter)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EvrNormalizedRect {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

impl Default for EvrNormalizedRect {
    fn default() -> Self {
        Self {
            left: 0.0,
            top: 0.0,
            right: 1.0,
            bottom: 1.0,
        }
    }
}

#[derive(Debug, Clone)]
pub struct EvrStreamConfig {
    pub stream_id: u32,
    pub z_order: u32,
    pub alpha: f32,
    pub output_rect: EvrNormalizedRect,
}

#[derive(Debug, Clone)]
pub struct EvrVideoMixer {
    pub streams: BTreeMap<u32, EvrStreamConfig>,
    pub background_color: u32,
    pub brightness: f32,
    pub contrast: f32,
    pub hue: f32,
    pub saturation: f32,
    pub mixed_frame_count: u64,
}

impl Default for EvrVideoMixer {
    fn default() -> Self {
        Self::new()
    }
}

impl EvrVideoMixer {
    pub fn new() -> Self {
        let mut streams = BTreeMap::new();
        streams.insert(
            0,
            EvrStreamConfig {
                stream_id: 0,
                z_order: 0,
                alpha: 1.0,
                output_rect: EvrNormalizedRect::default(),
            },
        );
        Self {
            streams,
            background_color: 0x0000_0000,
            brightness: 0.0,
            contrast: 1.0,
            hue: 0.0,
            saturation: 1.0,
            mixed_frame_count: 0,
        }
    }

    pub fn set_stream_z_order(&mut self, stream_id: u32, z_order: u32) {
        self.streams
            .entry(stream_id)
            .and_modify(|s| s.z_order = z_order)
            .or_insert(EvrStreamConfig {
                stream_id,
                z_order,
                alpha: 1.0,
                output_rect: EvrNormalizedRect::default(),
            });
    }

    pub fn set_stream_output_rect(&mut self, stream_id: u32, rect: EvrNormalizedRect) {
        self.streams
            .entry(stream_id)
            .and_modify(|s| s.output_rect = rect)
            .or_insert(EvrStreamConfig {
                stream_id,
                z_order: stream_id,
                alpha: 1.0,
                output_rect: rect,
            });
    }

    pub fn mix_frame(&mut self) {
        self.mixed_frame_count += 1;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EvrPresenterMessage {
    Flush,
    InvalidateMediaType,
    ProcessInputNotify,
    BeginStreaming,
    EndStreaming,
    EndOfStream,
    Step,
    CancelStep,
}

#[derive(Debug, Clone)]
pub struct EvrVideoPresenter {
    pub video_window: u64,
    pub preserve_aspect_ratio: bool,
    pub border_color: u32,
    pub streaming: bool,
    pub presented_frames: u64,
    pub last_presented_pts_100ns: i64,
}

impl Default for EvrVideoPresenter {
    fn default() -> Self {
        Self::new(0)
    }
}

impl EvrVideoPresenter {
    pub fn new(video_window: u64) -> Self {
        Self {
            video_window,
            preserve_aspect_ratio: true,
            border_color: 0x0000_0000,
            streaming: false,
            presented_frames: 0,
            last_presented_pts_100ns: 0,
        }
    }

    pub fn process_message(&mut self, msg: EvrPresenterMessage) -> i32 {
        match msg {
            EvrPresenterMessage::BeginStreaming => self.streaming = true,
            EvrPresenterMessage::EndStreaming | EvrPresenterMessage::EndOfStream => {
                self.streaming = false;
            }
            EvrPresenterMessage::Flush
            | EvrPresenterMessage::InvalidateMediaType
            | EvrPresenterMessage::ProcessInputNotify
            | EvrPresenterMessage::Step
            | EvrPresenterMessage::CancelStep => {}
        }
        MF_S_OK
    }

    pub fn present_sample(&mut self, sample: &MfSample) -> i32 {
        self.presented_frames += 1;
        self.last_presented_pts_100ns = sample.timestamp_100ns;
        MF_S_OK
    }
}

#[derive(Debug, Clone)]
pub struct EvrVideoRenderer {
    pub id: u64,
    pub mixer: EvrVideoMixer,
    pub presenter: EvrVideoPresenter,
}

#[derive(Debug, Clone)]
pub struct MfActivate {
    pub id: u64,
    pub kind: MfActivateKind,
    pub target_hwnd: u64,
    pub endpoint_id: String,
    pub activated_object_id: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MfActivateKind {
    VideoRendererEvr,
    AudioRendererSar,
}

#[derive(Debug, Clone, Default)]
pub struct EvrState {
    pub renderers: BTreeMap<u64, EvrVideoRenderer>,
    pub activates: BTreeMap<u64, MfActivate>,
    next_id: u64,
}

impl EvrState {
    pub fn new() -> Self {
        Self {
            renderers: BTreeMap::new(),
            activates: BTreeMap::new(),
            next_id: 1,
        }
    }

    pub fn mf_create_video_renderer(&mut self, hwnd: u64) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.renderers.insert(
            id,
            EvrVideoRenderer {
                id,
                mixer: EvrVideoMixer::new(),
                presenter: EvrVideoPresenter::new(hwnd),
            },
        );
        id
    }

    pub fn mf_create_video_renderer_activate(&mut self, hwnd: u64) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.activates.insert(
            id,
            MfActivate {
                id,
                kind: MfActivateKind::VideoRendererEvr,
                target_hwnd: hwnd,
                endpoint_id: String::new(),
                activated_object_id: None,
            },
        );
        id
    }

    pub fn activate_renderer(&mut self, activate_id: u64) -> Result<u64, i32> {
        let hwnd = self
            .activates
            .get(&activate_id)
            .ok_or(MF_E_INVALIDARG)?
            .target_hwnd;
        let rid = self.mf_create_video_renderer(hwnd);
        if let Some(act) = self.activates.get_mut(&activate_id) {
            act.activated_object_id = Some(rid);
        }
        Ok(rid)
    }

    pub fn renderer_mut(&mut self, id: u64) -> Option<&mut EvrVideoRenderer> {
        self.renderers.get_mut(&id)
    }
}

// ---------------------------------------------------------------------------
// mf.dll: MediaSession, Topology, TopologyLoader, SourceResolver, AudioActivate
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MfTopologyNodeType {
    Source,
    Transform,
    Output,
    Tee,
}

#[derive(Debug, Clone)]
pub struct MfTopologyNode {
    pub id: u64,
    pub node_type: MfTopologyNodeType,
    pub label: String,
    pub media_type: Option<MfMediaType>,
    pub outputs: Vec<(u32, u64, u32)>, // (out_idx, target_node_id, target_in_idx)
}

#[derive(Debug, Clone, Default)]
pub struct MfTopology {
    pub id: u64,
    pub nodes: BTreeMap<u64, MfTopologyNode>,
    pub resolved: bool,
    next_node_id: u64,
}

impl MfTopology {
    pub fn new(id: u64) -> Self {
        Self {
            id,
            nodes: BTreeMap::new(),
            resolved: false,
            next_node_id: 1,
        }
    }

    pub fn add_node(
        &mut self,
        node_type: MfTopologyNodeType,
        label: impl Into<String>,
        media_type: Option<MfMediaType>,
    ) -> u64 {
        let nid = self.next_node_id;
        self.next_node_id += 1;
        self.nodes.insert(
            nid,
            MfTopologyNode {
                id: nid,
                node_type,
                label: label.into(),
                media_type,
                outputs: Vec::new(),
            },
        );
        nid
    }

    pub fn connect_output(
        &mut self,
        upstream_id: u64,
        out_index: u32,
        downstream_id: u64,
        in_index: u32,
    ) -> i32 {
        if !self.nodes.contains_key(&upstream_id) || !self.nodes.contains_key(&downstream_id) {
            return MF_E_INVALIDARG;
        }
        if let Some(up) = self.nodes.get_mut(&upstream_id) {
            up.outputs.push((out_index, downstream_id, in_index));
        }
        MF_S_OK
    }

    /// Topology loader: inserts a decoder MFT node whenever a compressed source connects directly
    /// to an uncompressed output sink.
    pub fn resolve(&mut self) -> Result<usize, i32> {
        let mut insertions = Vec::new();
        for (&uid, node) in &self.nodes {
            if node.node_type != MfTopologyNodeType::Source {
                continue;
            }
            for (edge_idx, &(out_i, did, in_i)) in node.outputs.iter().enumerate() {
                let Some(down) = self.nodes.get(&did) else {
                    return Err(MF_E_INVALIDARG);
                };
                if down.node_type == MfTopologyNodeType::Output {
                    if let Some(src_mt) = &node.media_type {
                        if src_mt.subtype.is_compressed() {
                            insertions.push((uid, edge_idx, out_i, did, in_i, src_mt.clone()));
                        }
                    }
                }
            }
        }
        let inserted_count = insertions.len();
        for (uid, edge_idx, out_i, did, in_i, src_mt) in insertions {
            let mut decoded_mt = src_mt.clone();
            decoded_mt.subtype = src_mt.subtype.uncompressed_target();
            let mft_name = format!("MFT Decoder ({:?} -> {:?})", src_mt.subtype, decoded_mt.subtype);
            let mft_id = self.add_node(MfTopologyNodeType::Transform, mft_name, Some(decoded_mt));
            if let Some(up) = self.nodes.get_mut(&uid) {
                up.outputs[edge_idx] = (out_i, mft_id, 0);
            }
            if let Some(mft) = self.nodes.get_mut(&mft_id) {
                mft.outputs.push((0, did, in_i));
            }
        }
        self.resolved = true;
        Ok(inserted_count)
    }
}

#[derive(Debug, Clone)]
pub struct MfResolvedSource {
    pub url_or_name: String,
    pub streams: Vec<MfMediaType>,
}

#[derive(Debug, Clone, Default)]
pub struct MfSourceResolver;

impl MfSourceResolver {
    pub fn create_object_from_url(&self, url: &str) -> Result<MfResolvedSource, i32> {
        let low = url.to_ascii_lowercase();
        let streams = if low.ends_with(".mp4") || low.ends_with(".m4v") || low.ends_with(".mkv") {
            vec![
                MfMediaType::video(MfSubtype::H264, 1920, 1080, 30),
                MfMediaType::audio(MfSubtype::Aac, 48000, 2, 16),
            ]
        } else if low.ends_with(".webm") {
            vec![
                MfMediaType::video(MfSubtype::Vp9, 1280, 720, 30),
                MfMediaType::audio(MfSubtype::Pcm, 48000, 2, 16),
            ]
        } else if low.ends_with(".wmv") || low.ends_with(".asf") {
            vec![
                MfMediaType::video(MfSubtype::Wmv, 1280, 720, 30),
                MfMediaType::audio(MfSubtype::Wma, 44100, 2, 16),
            ]
        } else if low.ends_with(".mp3") {
            vec![MfMediaType::audio(MfSubtype::Mp3, 44100, 2, 16)]
        } else if low.ends_with(".wav") {
            vec![MfMediaType::audio(MfSubtype::Pcm, 44100, 2, 16)]
        } else {
            return Err(MF_E_UNSUPPORTED_BYTESTREAM_TYPE);
        };
        Ok(MfResolvedSource {
            url_or_name: url.to_string(),
            streams,
        })
    }

    pub fn create_object_from_byte_stream(
        &self,
        hint_url: &str,
        bytes: &[u8],
    ) -> Result<MfResolvedSource, i32> {
        if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
            return Ok(MfResolvedSource {
                url_or_name: hint_url.to_string(),
                streams: vec![MfMediaType::audio(MfSubtype::Pcm, 44100, 2, 16)],
            });
        }
        if bytes.len() >= 8 && &bytes[4..8] == b"ftyp" {
            return Ok(MfResolvedSource {
                url_or_name: hint_url.to_string(),
                streams: vec![
                    MfMediaType::video(MfSubtype::H264, 1280, 720, 30),
                    MfMediaType::audio(MfSubtype::Aac, 48000, 2, 16),
                ],
            });
        }
        self.create_object_from_url(hint_url)
    }
}

#[derive(Debug, Clone)]
pub struct MfMediaSession {
    pub id: u64,
    pub clock: MfPresentationClock,
    pub events: MfMediaEventGenerator,
    pub active_topology: Option<MfTopology>,
    pub closed: bool,
}

impl MfMediaSession {
    pub fn new(id: u64) -> Self {
        Self {
            id,
            clock: MfPresentationClock::new(),
            events: MfMediaEventGenerator::new(),
            active_topology: None,
            closed: false,
        }
    }

    pub fn set_topology(&mut self, mut topology: MfTopology) -> i32 {
        if self.closed {
            return MF_E_SHUTDOWN;
        }
        if let Err(hr) = topology.resolve() {
            return hr;
        }
        self.active_topology = Some(topology);
        self.events
            .queue_event(ME_SESSION_TOPOLOGY_STATUS, MF_S_OK, "MF_TOPOSTATUS_READY");
        MF_S_OK
    }

    pub fn start(&mut self, start_pos_100ns: i64) -> i32 {
        if self.closed {
            return MF_E_SHUTDOWN;
        }
        self.clock.start(start_pos_100ns);
        self.events
            .queue_event(ME_SESSION_STARTED, MF_S_OK, "started");
        MF_S_OK
    }

    pub fn pause(&mut self) -> i32 {
        if self.closed {
            return MF_E_SHUTDOWN;
        }
        let hr = self.clock.pause();
        if hr == MF_S_OK {
            self.events
                .queue_event(ME_SESSION_PAUSED, MF_S_OK, "paused");
        }
        hr
    }

    pub fn stop(&mut self) -> i32 {
        if self.closed {
            return MF_E_SHUTDOWN;
        }
        self.clock.stop();
        self.events
            .queue_event(ME_SESSION_STOPPED, MF_S_OK, "stopped");
        MF_S_OK
    }

    pub fn close(&mut self) -> i32 {
        self.closed = true;
        self.clock.stop();
        self.events
            .queue_event(ME_SESSION_CLOSED, MF_S_OK, "closed");
        MF_S_OK
    }
}

#[derive(Debug, Clone, Default)]
pub struct MfState {
    pub sessions: BTreeMap<u64, MfMediaSession>,
    pub audio_activates: BTreeMap<u64, MfActivate>,
    next_id: u64,
}

impl MfState {
    pub fn new() -> Self {
        Self {
            sessions: BTreeMap::new(),
            audio_activates: BTreeMap::new(),
            next_id: 1,
        }
    }

    pub fn mf_create_media_session(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.sessions.insert(id, MfMediaSession::new(id));
        id
    }

    pub fn mf_create_topology(&mut self) -> MfTopology {
        let id = self.next_id;
        self.next_id += 1;
        MfTopology::new(id)
    }

    pub fn mf_create_source_resolver(&self) -> MfSourceResolver {
        MfSourceResolver
    }

    pub fn mf_create_audio_renderer_activate(&mut self, endpoint_id: &str) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.audio_activates.insert(
            id,
            MfActivate {
                id,
                kind: MfActivateKind::AudioRendererSar,
                target_hwnd: 0,
                endpoint_id: endpoint_id.to_string(),
                activated_object_id: None,
            },
        );
        id
    }

    pub fn session_mut(&mut self, id: u64) -> Option<&mut MfMediaSession> {
        self.sessions.get_mut(&id)
    }
}

// ---------------------------------------------------------------------------
// mfreadwrite.dll: SourceReader & SinkWriter
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct MfSourceReader {
    pub id: u64,
    pub source_name: String,
    pub native_types: Vec<MfMediaType>,
    pub current_types: Vec<MfMediaType>,
    pub selected_streams: Vec<bool>,
    pub queued_samples: VecDeque<MfSample>,
    pub position_100ns: i64,
}

impl MfSourceReader {
    pub fn set_stream_selection(&mut self, stream_index: usize, selected: bool) -> i32 {
        let Some(slot) = self.selected_streams.get_mut(stream_index) else {
            return MF_E_INVALIDARG;
        };
        *slot = selected;
        MF_S_OK
    }

    pub fn set_current_media_type(&mut self, stream_index: usize, mt: MfMediaType) -> i32 {
        let Some(slot) = self.current_types.get_mut(stream_index) else {
            return MF_E_INVALIDARG;
        };
        *slot = mt;
        MF_S_OK
    }

    pub fn set_current_position(&mut self, pos_100ns: i64) -> i32 {
        if pos_100ns < 0 {
            return MF_E_INVALIDARG;
        }
        self.position_100ns = pos_100ns;
        MF_S_OK
    }

    pub fn push_synthetic_sample(&mut self, sample: MfSample) {
        self.queued_samples.push_back(sample);
    }

    pub fn read_sample(&mut self, stream_filter: Option<u32>) -> Result<MfSample, i32> {
        if let Some(target_idx) = stream_filter {
            if let Some(pos) = self
                .queued_samples
                .iter()
                .position(|s| s.stream_index == target_idx)
            {
                let sample = self.queued_samples.remove(pos).unwrap();
                self.position_100ns = sample.timestamp_100ns;
                return Ok(sample);
            }
            return Err(MF_E_END_OF_STREAM);
        }
        let sample = self.queued_samples.pop_front().ok_or(MF_E_END_OF_STREAM)?;
        self.position_100ns = sample.timestamp_100ns;
        Ok(sample)
    }
}

#[derive(Debug, Clone)]
pub struct MfSinkWriter {
    pub id: u64,
    pub output_url: String,
    pub output_types: Vec<MfMediaType>,
    pub input_types: Vec<Option<MfMediaType>>,
    pub writing: bool,
    pub finalized: bool,
    pub written_samples: Vec<MfSample>,
    pub output_bytes: Vec<u8>,
}

impl MfSinkWriter {
    pub fn add_stream(&mut self, target_type: MfMediaType) -> u32 {
        let idx = self.output_types.len() as u32;
        self.output_types.push(target_type);
        self.input_types.push(None);
        idx
    }

    pub fn set_input_media_type(&mut self, stream_index: u32, input_type: MfMediaType) -> i32 {
        let Some(slot) = self.input_types.get_mut(stream_index as usize) else {
            return MF_E_INVALIDARG;
        };
        *slot = Some(input_type);
        MF_S_OK
    }

    pub fn begin_writing(&mut self) -> i32 {
        if self.output_types.is_empty() || self.finalized {
            return MF_E_INVALIDREQUEST;
        }
        self.writing = true;
        // Write a simple container header prefix.
        self.output_bytes.clear();
        self.output_bytes.extend_from_slice(b"\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom");
        MF_S_OK
    }

    pub fn write_sample(&mut self, stream_index: u32, sample: MfSample) -> i32 {
        if !self.writing || (stream_index as usize) >= self.output_types.len() {
            return MF_E_INVALIDREQUEST;
        }
        self.output_bytes.extend_from_slice(&stream_index.to_le_bytes());
        self.output_bytes
            .extend_from_slice(&(sample.data.len() as u32).to_le_bytes());
        self.output_bytes.extend_from_slice(&sample.data);
        self.written_samples.push(sample);
        MF_S_OK
    }

    pub fn finalize(&mut self) -> i32 {
        if !self.writing {
            return MF_E_INVALIDREQUEST;
        }
        self.writing = false;
        self.finalized = true;
        MF_S_OK
    }
}

#[derive(Debug, Clone, Default)]
pub struct MfReadWriteState {
    pub source_readers: BTreeMap<u64, MfSourceReader>,
    pub sink_writers: BTreeMap<u64, MfSinkWriter>,
    next_id: u64,
}

impl MfReadWriteState {
    pub fn new() -> Self {
        Self {
            source_readers: BTreeMap::new(),
            sink_writers: BTreeMap::new(),
            next_id: 1,
        }
    }

    pub fn mf_create_source_reader_from_url(&mut self, url: &str) -> Result<u64, i32> {
        let resolved = MfSourceResolver.create_object_from_url(url)?;
        Ok(self.install_reader(resolved))
    }

    pub fn mf_create_source_reader_from_byte_stream(
        &mut self,
        hint_url: &str,
        bytes: &[u8],
    ) -> Result<u64, i32> {
        let resolved = MfSourceResolver.create_object_from_byte_stream(hint_url, bytes)?;
        Ok(self.install_reader(resolved))
    }

    fn install_reader(&mut self, resolved: MfResolvedSource) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        let stream_count = resolved.streams.len();
        let mut reader = MfSourceReader {
            id,
            source_name: resolved.url_or_name,
            native_types: resolved.streams.clone(),
            current_types: resolved.streams,
            selected_streams: vec![true; stream_count],
            queued_samples: VecDeque::new(),
            position_100ns: 0,
        };
        // Seed initial frames for each stream so immediate pull works out of the box.
        for s in 0..stream_count {
            reader.push_synthetic_sample(MfSample {
                stream_index: s as u32,
                timestamp_100ns: 0,
                duration_100ns: 333_333,
                flags: 1, // keyframe
                data: vec![0xAA; 64],
            });
        }
        self.source_readers.insert(id, reader);
        id
    }

    pub fn mf_create_sink_writer_from_url(&mut self, url: &str) -> Result<u64, i32> {
        if url.is_empty() {
            return Err(MF_E_INVALIDARG);
        }
        let id = self.next_id;
        self.next_id += 1;
        self.sink_writers.insert(
            id,
            MfSinkWriter {
                id,
                output_url: url.to_string(),
                output_types: Vec::new(),
                input_types: Vec::new(),
                writing: false,
                finalized: false,
                written_samples: Vec::new(),
                output_bytes: Vec::new(),
            },
        );
        Ok(id)
    }

    pub fn source_reader_mut(&mut self, id: u64) -> Option<&mut MfSourceReader> {
        self.source_readers.get_mut(&id)
    }

    pub fn sink_writer_mut(&mut self, id: u64) -> Option<&mut MfSinkWriter> {
        self.sink_writers.get_mut(&id)
    }
}
