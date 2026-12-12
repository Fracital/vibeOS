//! Media Foundation (`mfplat.dll`) and Windows Multimedia (`winmm.dll`)
//! subsystems.
//!
//! - `mfplat.dll`: `MfAttributes`, `MfMediaType`, `MfSample`,
//!   `MfPresentationClock`, and `MfTopology` node graph with cycle checking and
//!   topological ordering.
//! - `winmm.dll`: `WaveOut`/`WaveIn` PCM ring buffers, `MidiOut` short-message
//!   and SysEx queues, `timeGetTime`/`timeBeginPeriod`/`timeSetEvent`
//!   multimedia timers, and `joyGetPosEx` joystick polling.
//!
//! Zero external dependencies; compiles cleanly on `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::{BTreeMap, VecDeque};

// ============================================================================
// Part 1: Media Foundation (mfplat.dll)
// ============================================================================

/// 128-bit Windows GUID used as Media Foundation attribute and format keys.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct MfGuid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl MfGuid {
    pub const fn new(data1: u32, data2: u16, data3: u16, data4: [u8; 8]) -> Self {
        Self {
            data1,
            data2,
            data3,
            data4,
        }
    }
}

// Well-known Media Foundation GUIDs.
pub const MF_MT_MAJOR_TYPE: MfGuid =
    MfGuid::new(0x48EBA18E, 0xF8C9, 0x4687, [0xBF, 0x11, 0x0A, 0x74, 0xC9, 0xF9, 0x6A, 0x8F]);
pub const MF_MT_SUBTYPE: MfGuid =
    MfGuid::new(0xF7E34C9A, 0x42E8, 0x4714, [0xB7, 0x4B, 0xCB, 0x29, 0xD7, 0x2C, 0x35, 0xE5]);
pub const MF_MT_FRAME_SIZE: MfGuid =
    MfGuid::new(0x1652C33D, 0xD6B2, 0x4012, [0xB8, 0x34, 0x72, 0x03, 0x08, 0x49, 0xA3, 0x7D]);
pub const MF_MT_FRAME_RATE: MfGuid =
    MfGuid::new(0xC459A2E8, 0x3D2C, 0x4E44, [0xB1, 0x32, 0xFE, 0xE5, 0x15, 0x6C, 0x7B, 0xB0]);
pub const MF_MT_AVG_BITRATE: MfGuid =
    MfGuid::new(0x20332624, 0xFB0D, 0x4D9E, [0xBD, 0x0D, 0xCB, 0xF6, 0x78, 0x6C, 0x10, 0x2E]);
pub const MF_MT_AUDIO_NUM_CHANNELS: MfGuid =
    MfGuid::new(0x37E48BF5, 0x645E, 0x4C5B, [0x89, 0xDE, 0xAD, 0xA9, 0xE2, 0x9B, 0x69, 0x6A]);
pub const MF_MT_AUDIO_SAMPLES_PER_SECOND: MfGuid =
    MfGuid::new(0x5FAEEAE7, 0x0290, 0x4C31, [0x9E, 0x8A, 0xC5, 0x34, 0xF6, 0x8D, 0x9D, 0xBA]);
pub const MF_MT_AUDIO_BITS_PER_SAMPLE: MfGuid =
    MfGuid::new(0xF2DEB57F, 0x40FA, 0x4764, [0xAA, 0x33, 0xED, 0x4F, 0x2D, 0x1F, 0xF6, 0x69]);

pub const MF_MEDIA_TYPE_VIDEO: MfGuid =
    MfGuid::new(0x73646976, 0x0000, 0x0010, [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71]);
pub const MF_MEDIA_TYPE_AUDIO: MfGuid =
    MfGuid::new(0x73647561, 0x0000, 0x0010, [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71]);
pub const MF_VIDEO_FORMAT_NV12: MfGuid =
    MfGuid::new(0x3231564E, 0x0000, 0x0010, [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71]);
pub const MF_VIDEO_FORMAT_RGB32: MfGuid =
    MfGuid::new(0x00000016, 0x0000, 0x0010, [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71]);
pub const MF_VIDEO_FORMAT_H264: MfGuid =
    MfGuid::new(0x34363248, 0x0000, 0x0010, [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71]);
pub const MF_AUDIO_FORMAT_PCM: MfGuid =
    MfGuid::new(0x00000001, 0x0000, 0x0010, [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71]);
pub const MF_AUDIO_FORMAT_AAC: MfGuid =
    MfGuid::new(0x00001610, 0x0000, 0x0010, [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71]);

/// Media Foundation error codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MfError {
    NotInitialized,
    InvalidArg,
    AttributeNotFound,
    AttributeTypeMismatch,
    NodeNotFound,
    CycleDetected,
    InvalidConnection,
    ClockStopped,
}

impl MfError {
    pub const fn hresult(self) -> u32 {
        match self {
            Self::NotInitialized => 0xC00D_36B0, // MF_E_SHUTDOWN
            Self::InvalidArg => 0x8007_0057,     // E_INVALIDARG
            Self::AttributeNotFound => 0xC00D_36E6, // MF_E_ATTRIBUTENOTFOUND
            Self::AttributeTypeMismatch => 0xC00D_36E7, // MF_E_INVALIDTYPE
            Self::NodeNotFound | Self::InvalidConnection => 0xC00D_5212, // MF_E_TOPO_INVALID_OPTIONAL_NODE
            Self::CycleDetected => 0xC00D_5214, // MF_E_TOPO_CANNOT_CONNECT
            Self::ClockStopped => 0xC00D_9C43,  // MF_E_CLOCK_STATE_ALREADY_SET
        }
    }
}

/// Typed attribute value stored in `MfAttributes`.
#[derive(Debug, Clone, PartialEq)]
pub enum MfAttributeValue {
    Uint32(u32),
    Uint64(u64),
    Double(f64),
    Guid(MfGuid),
    String(String),
    Blob(Vec<u8>),
}

/// Media Foundation attribute store (`IMFAttributes`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MfAttributes {
    entries: BTreeMap<MfGuid, MfAttributeValue>,
}

impl MfAttributes {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    pub fn delete_item(&mut self, key: MfGuid) -> bool {
        self.entries.remove(&key).is_some()
    }

    pub fn set_u32(&mut self, key: MfGuid, value: u32) {
        self.entries.insert(key, MfAttributeValue::Uint32(value));
    }

    pub fn get_u32(&self, key: MfGuid) -> Result<u32, MfError> {
        match self.entries.get(&key) {
            Some(MfAttributeValue::Uint32(v)) => Ok(*v),
            Some(_) => Err(MfError::AttributeTypeMismatch),
            None => Err(MfError::AttributeNotFound),
        }
    }

    pub fn set_u64(&mut self, key: MfGuid, value: u64) {
        self.entries.insert(key, MfAttributeValue::Uint64(value));
    }

    pub fn get_u64(&self, key: MfGuid) -> Result<u64, MfError> {
        match self.entries.get(&key) {
            Some(MfAttributeValue::Uint64(v)) => Ok(*v),
            Some(_) => Err(MfError::AttributeTypeMismatch),
            None => Err(MfError::AttributeNotFound),
        }
    }

    pub fn set_f64(&mut self, key: MfGuid, value: f64) {
        self.entries.insert(key, MfAttributeValue::Double(value));
    }

    pub fn get_f64(&self, key: MfGuid) -> Result<f64, MfError> {
        match self.entries.get(&key) {
            Some(MfAttributeValue::Double(v)) => Ok(*v),
            Some(_) => Err(MfError::AttributeTypeMismatch),
            None => Err(MfError::AttributeNotFound),
        }
    }

    pub fn set_guid(&mut self, key: MfGuid, value: MfGuid) {
        self.entries.insert(key, MfAttributeValue::Guid(value));
    }

    pub fn get_guid(&self, key: MfGuid) -> Result<MfGuid, MfError> {
        match self.entries.get(&key) {
            Some(MfAttributeValue::Guid(v)) => Ok(*v),
            Some(_) => Err(MfError::AttributeTypeMismatch),
            None => Err(MfError::AttributeNotFound),
        }
    }

    pub fn set_string(&mut self, key: MfGuid, value: impl Into<String>) {
        self.entries
            .insert(key, MfAttributeValue::String(value.into()));
    }

    pub fn get_string(&self, key: MfGuid) -> Result<&str, MfError> {
        match self.entries.get(&key) {
            Some(MfAttributeValue::String(v)) => Ok(v.as_str()),
            Some(_) => Err(MfError::AttributeTypeMismatch),
            None => Err(MfError::AttributeNotFound),
        }
    }

    pub fn set_blob(&mut self, key: MfGuid, value: Vec<u8>) {
        self.entries.insert(key, MfAttributeValue::Blob(value));
    }

    pub fn get_blob(&self, key: MfGuid) -> Result<&[u8], MfError> {
        match self.entries.get(&key) {
            Some(MfAttributeValue::Blob(v)) => Ok(v.as_slice()),
            Some(_) => Err(MfError::AttributeTypeMismatch),
            None => Err(MfError::AttributeNotFound),
        }
    }

    /// Packs two `u32` values into a `u64` (`MFSetAttributeSize` / `MFSetAttributeRatio`).
    pub fn set_packed_pair(&mut self, key: MfGuid, high: u32, low: u32) {
        let packed = ((high as u64) << 32) | (low as u64);
        self.set_u64(key, packed);
    }

    /// Unpacks two `u32` values from a `u64` (`MFGetAttributeSize` / `MFGetAttributeRatio`).
    pub fn get_packed_pair(&self, key: MfGuid) -> Result<(u32, u32), MfError> {
        let packed = self.get_u64(key)?;
        Ok(((packed >> 32) as u32, packed as u32))
    }
}

/// Media Foundation media type (`IMFMediaType`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MfMediaType {
    pub attributes: MfAttributes,
}

impl MfMediaType {
    pub fn new() -> Self {
        Self::default()
    }

    /// Builds a video media type with frame size and frame rate.
    pub fn video(subtype: MfGuid, width: u32, height: u32, fps_num: u32, fps_den: u32) -> Self {
        let mut mt = Self::new();
        mt.attributes.set_guid(MF_MT_MAJOR_TYPE, MF_MEDIA_TYPE_VIDEO);
        mt.attributes.set_guid(MF_MT_SUBTYPE, subtype);
        mt.attributes.set_packed_pair(MF_MT_FRAME_SIZE, width, height);
        mt.attributes
            .set_packed_pair(MF_MT_FRAME_RATE, fps_num, fps_den.max(1));
        mt
    }

    /// Builds an audio media type with channel count, sample rate, and bit depth.
    pub fn audio(subtype: MfGuid, channels: u32, sample_rate: u32, bits_per_sample: u32) -> Self {
        let mut mt = Self::new();
        mt.attributes.set_guid(MF_MT_MAJOR_TYPE, MF_MEDIA_TYPE_AUDIO);
        mt.attributes.set_guid(MF_MT_SUBTYPE, subtype);
        mt.attributes.set_u32(MF_MT_AUDIO_NUM_CHANNELS, channels);
        mt.attributes
            .set_u32(MF_MT_AUDIO_SAMPLES_PER_SECOND, sample_rate);
        mt.attributes
            .set_u32(MF_MT_AUDIO_BITS_PER_SAMPLE, bits_per_sample);
        mt
    }

    pub fn major_type(&self) -> Result<MfGuid, MfError> {
        self.attributes.get_guid(MF_MT_MAJOR_TYPE)
    }

    pub fn subtype(&self) -> Result<MfGuid, MfError> {
        self.attributes.get_guid(MF_MT_SUBTYPE)
    }

    pub fn frame_size(&self) -> Result<(u32, u32), MfError> {
        self.attributes.get_packed_pair(MF_MT_FRAME_SIZE)
    }

    pub fn frame_rate(&self) -> Result<(u32, u32), MfError> {
        self.attributes.get_packed_pair(MF_MT_FRAME_RATE)
    }

    pub fn is_compressed_format(&self) -> bool {
        match self.subtype() {
            Ok(sub) => sub == MF_VIDEO_FORMAT_H264 || sub == MF_AUDIO_FORMAT_AAC,
            Err(_) => false,
        }
    }
}

/// Media buffer (`IMFMediaBuffer`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MfMediaBuffer {
    data: Vec<u8>,
    current_length: usize,
}

impl MfMediaBuffer {
    pub fn new(max_length: usize) -> Self {
        Self {
            data: vec![0u8; max_length],
            current_length: 0,
        }
    }

    pub fn from_bytes(bytes: Vec<u8>) -> Self {
        let len = bytes.len();
        Self {
            data: bytes,
            current_length: len,
        }
    }

    pub fn max_length(&self) -> usize {
        self.data.len()
    }

    pub fn current_length(&self) -> usize {
        self.current_length
    }

    pub fn set_current_length(&mut self, len: usize) -> Result<(), MfError> {
        if len > self.data.len() {
            return Err(MfError::InvalidArg);
        }
        self.current_length = len;
        Ok(())
    }

    pub fn as_slice(&self) -> &[u8] {
        &self.data[..self.current_length]
    }

    pub fn as_mut_capacity(&mut self) -> &mut [u8] {
        &mut self.data
    }
}

/// Media sample (`IMFSample`) carrying timestamped buffers and sample attributes.
#[derive(Debug, Clone, Default)]
pub struct MfSample {
    buffers: Vec<MfMediaBuffer>,
    pub sample_time_100ns: Option<i64>,
    pub sample_duration_100ns: Option<i64>,
    pub sample_flags: u32,
    pub attributes: MfAttributes,
}

impl MfSample {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add_buffer(&mut self, buffer: MfMediaBuffer) {
        self.buffers.push(buffer);
    }

    pub fn buffer_count(&self) -> usize {
        self.buffers.len()
    }

    pub fn buffer(&self, index: usize) -> Option<&MfMediaBuffer> {
        self.buffers.get(index)
    }

    pub fn total_length(&self) -> usize {
        self.buffers.iter().map(MfMediaBuffer::current_length).sum()
    }

    pub fn copy_contiguous(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.total_length());
        for buf in &self.buffers {
            out.extend_from_slice(buf.as_slice());
        }
        out
    }
}

/// Clock state for `MfPresentationClock` (`MFCLOCK_STATE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MfClockState {
    Stopped,
    Running,
    Paused,
}

/// Presentation clock (`IMFPresentationClock`) driven deterministically in 100ns units.
#[derive(Debug, Clone)]
pub struct MfPresentationClock {
    state: MfClockState,
    time_100ns: i64,
    rate: f64,
}

impl MfPresentationClock {
    pub const fn new() -> Self {
        Self {
            state: MfClockState::Stopped,
            time_100ns: 0,
            rate: 1.0,
        }
    }

    pub const fn state(&self) -> MfClockState {
        self.state
    }

    pub const fn rate(&self) -> f64 {
        self.rate
    }

    pub const fn time_100ns(&self) -> i64 {
        self.time_100ns
    }

    pub const fn time_ms(&self) -> i64 {
        self.time_100ns / 10_000
    }

    pub fn start(&mut self, start_offset_100ns: i64) {
        self.time_100ns = start_offset_100ns;
        self.state = MfClockState::Running;
    }

    pub fn pause(&mut self) -> Result<(), MfError> {
        if self.state != MfClockState::Running {
            return Err(MfError::ClockStopped);
        }
        self.state = MfClockState::Paused;
        Ok(())
    }

    pub fn resume(&mut self) -> Result<(), MfError> {
        if self.state != MfClockState::Paused {
            return Err(MfError::ClockStopped);
        }
        self.state = MfClockState::Running;
        Ok(())
    }

    pub fn stop(&mut self) {
        self.state = MfClockState::Stopped;
        self.time_100ns = 0;
    }

    pub fn set_rate(&mut self, rate: f64) -> Result<(), MfError> {
        if !rate.is_finite() {
            return Err(MfError::InvalidArg);
        }
        self.rate = rate;
        Ok(())
    }

    /// Advances the presentation clock by `delta_100ns` when running.
    pub fn advance_100ns(&mut self, delta_100ns: i64) -> i64 {
        if self.state == MfClockState::Running {
            let scaled = ((delta_100ns as f64) * self.rate).round() as i64;
            self.time_100ns = self.time_100ns.saturating_add(scaled);
        }
        self.time_100ns
    }
}

impl Default for MfPresentationClock {
    fn default() -> Self {
        Self::new()
    }
}

/// Topology node classification (`MF_TOPOLOGY_TYPE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MfTopologyNodeType {
    Output,
    Source,
    Transform,
    Tee,
}

/// Topology node identifier (`TOPOID`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct MfTopologyNodeId(pub u64);

/// Directed connection between node output pin and downstream node input pin.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MfTopologyEdge {
    pub output_index: u32,
    pub target_node: MfTopologyNodeId,
    pub target_input_index: u32,
}

/// Single node inside a Media Foundation topology (`IMFTopologyNode`).
#[derive(Debug, Clone)]
pub struct MfTopologyNode {
    pub id: MfTopologyNodeId,
    pub node_type: MfTopologyNodeType,
    pub name: String,
    pub attributes: MfAttributes,
    pub input_types: BTreeMap<u32, MfMediaType>,
    pub output_types: BTreeMap<u32, MfMediaType>,
    pub outputs: BTreeMap<u32, MfTopologyEdge>,
}

/// Directed acyclic media processing graph (`IMFTopology`).
#[derive(Debug, Clone, Default)]
pub struct MfTopology {
    next_id: u64,
    nodes: BTreeMap<MfTopologyNodeId, MfTopologyNode>,
}

impl MfTopology {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            nodes: BTreeMap::new(),
        }
    }

    pub fn add_node(
        &mut self,
        node_type: MfTopologyNodeType,
        name: impl Into<String>,
    ) -> MfTopologyNodeId {
        let id = MfTopologyNodeId(self.next_id);
        self.next_id += 1;
        self.nodes.insert(
            id,
            MfTopologyNode {
                id,
                node_type,
                name: name.into(),
                attributes: MfAttributes::new(),
                input_types: BTreeMap::new(),
                output_types: BTreeMap::new(),
                outputs: BTreeMap::new(),
            },
        );
        id
    }

    pub fn node(&self, id: MfTopologyNodeId) -> Option<&MfTopologyNode> {
        self.nodes.get(&id)
    }

    pub fn node_mut(&mut self, id: MfTopologyNodeId) -> Option<&mut MfTopologyNode> {
        self.nodes.get_mut(&id)
    }

    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    pub fn connect_output(
        &mut self,
        from: MfTopologyNodeId,
        output_index: u32,
        to: MfTopologyNodeId,
        target_input_index: u32,
    ) -> Result<(), MfError> {
        if !self.nodes.contains_key(&from) || !self.nodes.contains_key(&to) {
            return Err(MfError::NodeNotFound);
        }
        if from == to {
            return Err(MfError::CycleDetected);
        }
        if let Some(src) = self.nodes.get(&from)
            && src.node_type == MfTopologyNodeType::Output
        {
            return Err(MfError::InvalidConnection);
        }
        if let Some(dst) = self.nodes.get(&to)
            && dst.node_type == MfTopologyNodeType::Source
        {
            return Err(MfError::InvalidConnection);
        }

        let prev = self
            .nodes
            .get_mut(&from)
            .unwrap()
            .outputs
            .insert(
                output_index,
                MfTopologyEdge {
                    output_index,
                    target_node: to,
                    target_input_index,
                },
            );

        if self.topological_order().is_err() {
            let src_outputs = &mut self.nodes.get_mut(&from).unwrap().outputs;
            match prev {
                Some(edge) => {
                    src_outputs.insert(output_index, edge);
                }
                None => {
                    src_outputs.remove(&output_index);
                }
            }
            return Err(MfError::CycleDetected);
        }
        Ok(())
    }

    /// Computes a deterministic Kahn topological sort, returning `CycleDetected` on cycles.
    pub fn topological_order(&self) -> Result<Vec<MfTopologyNodeId>, MfError> {
        let mut in_degree: BTreeMap<MfTopologyNodeId, usize> =
            self.nodes.keys().map(|&id| (id, 0)).collect();
        for node in self.nodes.values() {
            for edge in node.outputs.values() {
                if let Some(deg) = in_degree.get_mut(&edge.target_node) {
                    *deg += 1;
                }
            }
        }
        let mut ready: VecDeque<MfTopologyNodeId> = in_degree
            .iter()
            .filter_map(|(&id, &deg)| (deg == 0).then_some(id))
            .collect();
        let mut ordered = Vec::with_capacity(self.nodes.len());
        while let Some(id) = ready.pop_front() {
            ordered.push(id);
            if let Some(node) = self.nodes.get(&id) {
                for edge in node.outputs.values() {
                    if let Some(deg) = in_degree.get_mut(&edge.target_node) {
                        *deg -= 1;
                        if *deg == 0 {
                            ready.push_back(edge.target_node);
                        }
                    }
                }
            }
        }
        if ordered.len() != self.nodes.len() {
            return Err(MfError::CycleDetected);
        }
        Ok(ordered)
    }

    pub fn source_nodes(&self) -> Vec<MfTopologyNodeId> {
        self.nodes
            .values()
            .filter(|n| n.node_type == MfTopologyNodeType::Source)
            .map(|n| n.id)
            .collect()
    }

    pub fn output_nodes(&self) -> Vec<MfTopologyNodeId> {
        self.nodes
            .values()
            .filter(|n| n.node_type == MfTopologyNodeType::Output)
            .map(|n| n.id)
            .collect()
    }
}

/// Media Foundation platform session (`MFStartup` / `MFShutdown`).
#[derive(Debug, Default)]
pub struct MfPlatform {
    startup_count: u32,
}

impl MfPlatform {
    pub const fn new() -> Self {
        Self { startup_count: 0 }
    }

    pub fn startup(&mut self) {
        self.startup_count = self.startup_count.saturating_add(1);
    }

    pub fn shutdown(&mut self) -> Result<(), MfError> {
        if self.startup_count == 0 {
            return Err(MfError::NotInitialized);
        }
        self.startup_count -= 1;
        Ok(())
    }

    pub const fn is_initialized(&self) -> bool {
        self.startup_count > 0
    }
}

// ============================================================================
// Part 2: Windows Multimedia (winmm.dll)
// ============================================================================

/// `MMRESULT` status codes returned by `winmm.dll` functions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum MmResult {
    NoError = 0,
    Error = 1,
    BadDeviceId = 2,
    NotEnabled = 3,
    Allocated = 4,
    InvalHandle = 5,
    NoDriver = 6,
    NoMem = 7,
    NotSupported = 8,
    InvalFlag = 10,
    InvalParam = 11,
    WavBadFormat = 32,
    WavStillPlaying = 33,
    WavUnprepared = 34,
    JoyUnplugged = 167,
}

/// PCM wave format (`WAVEFORMATEX`).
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
    pub const WAVE_FORMAT_PCM: u16 = 1;

    pub const fn pcm(channels: u16, samples_per_sec: u32, bits_per_sample: u16) -> Self {
        let block_align = channels.saturating_mul(bits_per_sample / 8);
        let avg_bytes_per_sec = samples_per_sec.saturating_mul(block_align as u32);
        Self {
            format_tag: Self::WAVE_FORMAT_PCM,
            channels,
            samples_per_sec,
            avg_bytes_per_sec,
            block_align,
            bits_per_sample,
            cb_size: 0,
        }
    }

    pub const fn is_valid_pcm(&self) -> bool {
        self.format_tag == Self::WAVE_FORMAT_PCM
            && self.channels >= 1
            && self.channels <= 8
            && self.samples_per_sec >= 8_000
            && self.samples_per_sec <= 192_000
            && matches!(self.bits_per_sample, 8 | 16 | 24 | 32)
            && self.block_align == self.channels * (self.bits_per_sample / 8)
    }
}

/// Fixed-capacity byte ring buffer for PCM audio playback and capture.
#[derive(Debug, Clone)]
pub struct PcmRingBuffer {
    buf: Vec<u8>,
    read_pos: usize,
    write_pos: usize,
    len: usize,
}

impl PcmRingBuffer {
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            buf: vec![0u8; capacity.max(1)],
            read_pos: 0,
            write_pos: 0,
            len: 0,
        }
    }

    pub fn capacity(&self) -> usize {
        self.buf.len()
    }

    pub fn available_read(&self) -> usize {
        self.len
    }

    pub fn available_write(&self) -> usize {
        self.buf.len() - self.len
    }

    pub fn clear(&mut self) {
        self.read_pos = 0;
        self.write_pos = 0;
        self.len = 0;
    }

    /// Writes as many bytes as fit into the ring buffer, returning the count written.
    pub fn write(&mut self, src: &[u8]) -> usize {
        let count = src.len().min(self.available_write());
        if count == 0 {
            return 0;
        }
        let first = count.min(self.buf.len() - self.write_pos);
        self.buf[self.write_pos..self.write_pos + first].copy_from_slice(&src[..first]);
        let second = count - first;
        if second > 0 {
            self.buf[..second].copy_from_slice(&src[first..count]);
        }
        self.write_pos = (self.write_pos + count) % self.buf.len();
        self.len += count;
        count
    }

    /// Reads up to `dst.len()` bytes out of the ring buffer, returning the count read.
    pub fn read(&mut self, dst: &mut [u8]) -> usize {
        let count = dst.len().min(self.len);
        if count == 0 {
            return 0;
        }
        let first = count.min(self.buf.len() - self.read_pos);
        dst[..first].copy_from_slice(&self.buf[self.read_pos..self.read_pos + first]);
        let second = count - first;
        if second > 0 {
            dst[first..count].copy_from_slice(&self.buf[..second]);
        }
        self.read_pos = (self.read_pos + count) % self.buf.len();
        self.len -= count;
        count
    }
}

/// Wave output playback device (`waveOutOpen`/`waveOutWrite`/`waveOutPause`).
#[derive(Debug, Clone)]
pub struct WaveOut {
    pub format: WaveFormatEx,
    ring: PcmRingBuffer,
    paused: bool,
    open: bool,
    volume: u32,
    bytes_played: u64,
}

impl WaveOut {
    pub fn open(format: WaveFormatEx, ring_capacity_bytes: usize) -> Result<Self, MmResult> {
        if !format.is_valid_pcm() || ring_capacity_bytes == 0 {
            return Err(MmResult::WavBadFormat);
        }
        Ok(Self {
            format,
            ring: PcmRingBuffer::with_capacity(ring_capacity_bytes),
            paused: false,
            open: true,
            volume: 0xFFFF_FFFF,
            bytes_played: 0,
        })
    }

    pub fn write(&mut self, pcm: &[u8]) -> Result<usize, MmResult> {
        if !self.open {
            return Err(MmResult::InvalHandle);
        }
        Ok(self.ring.write(pcm))
    }

    /// Consumes PCM frames for the host audio mixer when not paused.
    pub fn drain_playback(&mut self, dst: &mut [u8]) -> usize {
        if !self.open || self.paused {
            return 0;
        }
        let n = self.ring.read(dst);
        self.bytes_played += n as u64;
        n
    }

    pub fn pause(&mut self) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        self.paused = true;
        MmResult::NoError
    }

    pub fn restart(&mut self) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        self.paused = false;
        MmResult::NoError
    }

    pub fn reset(&mut self) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        self.ring.clear();
        self.paused = false;
        MmResult::NoError
    }

    pub fn set_volume(&mut self, volume: u32) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        self.volume = volume;
        MmResult::NoError
    }

    pub const fn volume(&self) -> u32 {
        self.volume
    }

    pub fn buffered_bytes(&self) -> usize {
        self.ring.available_read()
    }

    pub const fn samples_played(&self) -> u64 {
        if self.format.block_align == 0 {
            0
        } else {
            self.bytes_played / (self.format.block_align as u64)
        }
    }

    pub fn close(&mut self) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        if self.ring.available_read() > 0 {
            return MmResult::WavStillPlaying;
        }
        self.open = false;
        MmResult::NoError
    }
}

/// Wave input capture device (`waveInOpen`/`waveInStart`/`waveInStop`).
#[derive(Debug, Clone)]
pub struct WaveIn {
    pub format: WaveFormatEx,
    ring: PcmRingBuffer,
    recording: bool,
    open: bool,
    bytes_captured: u64,
}

impl WaveIn {
    pub fn open(format: WaveFormatEx, ring_capacity_bytes: usize) -> Result<Self, MmResult> {
        if !format.is_valid_pcm() || ring_capacity_bytes == 0 {
            return Err(MmResult::WavBadFormat);
        }
        Ok(Self {
            format,
            ring: PcmRingBuffer::with_capacity(ring_capacity_bytes),
            recording: false,
            open: true,
            bytes_captured: 0,
        })
    }

    pub fn start(&mut self) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        self.recording = true;
        MmResult::NoError
    }

    pub fn stop(&mut self) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        self.recording = false;
        MmResult::NoError
    }

    pub fn reset(&mut self) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        self.recording = false;
        self.ring.clear();
        MmResult::NoError
    }

    /// Feeds captured microphone PCM from the host into the ring buffer.
    pub fn push_capture(&mut self, pcm: &[u8]) -> usize {
        if !self.open || !self.recording {
            return 0;
        }
        let n = self.ring.write(pcm);
        self.bytes_captured += n as u64;
        n
    }

    /// Reads captured PCM bytes for the guest application.
    pub fn read_captured(&mut self, dst: &mut [u8]) -> Result<usize, MmResult> {
        if !self.open {
            return Err(MmResult::InvalHandle);
        }
        Ok(self.ring.read(dst))
    }

    pub const fn samples_captured(&self) -> u64 {
        if self.format.block_align == 0 {
            0
        } else {
            self.bytes_captured / (self.format.block_align as u64)
        }
    }

    pub fn close(&mut self) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        if self.recording {
            return MmResult::WavStillPlaying;
        }
        self.open = false;
        MmResult::NoError
    }
}

/// Decoded MIDI message queued by `MidiOut`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MidiMessage {
    Short {
        status: u8,
        data1: u8,
        data2: u8,
        raw: u32,
    },
    SysEx(Vec<u8>),
}

/// MIDI output queue (`midiOutOpen`/`midiOutShortMsg`/`midiOutLongMsg`).
#[derive(Debug, Clone)]
pub struct MidiOut {
    open: bool,
    queue: VecDeque<MidiMessage>,
}

impl MidiOut {
    pub fn open() -> Self {
        Self {
            open: true,
            queue: VecDeque::new(),
        }
    }

    /// Enqueues a packed 32-bit MIDI short message (`0x00_DD_CC_SS`).
    pub fn short_msg(&mut self, msg: u32) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        let status = (msg & 0xFF) as u8;
        let data1 = ((msg >> 8) & 0x7F) as u8;
        let data2 = ((msg >> 16) & 0x7F) as u8;
        self.queue.push_back(MidiMessage::Short {
            status,
            data1,
            data2,
            raw: msg,
        });
        MmResult::NoError
    }

    /// Enqueues a System Exclusive (SysEx) buffer (`0xF0 ... 0xF7`).
    pub fn long_msg(&mut self, sysex: &[u8]) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        if sysex.len() < 2 || sysex.first() != Some(&0xF0) || sysex.last() != Some(&0xF7) {
            return MmResult::InvalParam;
        }
        self.queue.push_back(MidiMessage::SysEx(sysex.to_vec()));
        MmResult::NoError
    }

    pub fn reset(&mut self) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        self.queue.clear();
        MmResult::NoError
    }

    pub fn pending_count(&self) -> usize {
        self.queue.len()
    }

    pub fn drain_messages(&mut self) -> Vec<MidiMessage> {
        self.queue.drain(..).collect()
    }

    pub fn close(&mut self) -> MmResult {
        if !self.open {
            return MmResult::InvalHandle;
        }
        self.open = false;
        MmResult::NoError
    }
}

/// Multimedia timer mode (`TIME_ONESHOT` vs. `TIME_PERIODIC`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimerEventMode {
    OneShot,
    Periodic,
}

#[derive(Debug, Clone)]
struct TimerEntry {
    id: u32,
    delay_ms: u32,
    mode: TimerEventMode,
    user_data: u64,
    next_fire_ms: u64,
}

/// Fired multimedia timer notification.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TimerCallbackEvent {
    pub timer_id: u32,
    pub fire_time_ms: u64,
    pub user_data: u64,
}

/// Deterministic `winmm.dll` multimedia timer subsystem
/// (`timeGetTime`, `timeBeginPeriod`, `timeEndPeriod`, `timeSetEvent`, `timeKillEvent`).
#[derive(Debug, Clone)]
pub struct MultimediaTimerSystem {
    now_ms: u64,
    min_period_ms: u32,
    max_period_ms: u32,
    active_periods: BTreeMap<u32, u32>,
    next_timer_id: u32,
    timers: BTreeMap<u32, TimerEntry>,
}

impl MultimediaTimerSystem {
    pub fn new(initial_ms: u64) -> Self {
        Self {
            now_ms: initial_ms,
            min_period_ms: 1,
            max_period_ms: 1_000_000,
            active_periods: BTreeMap::new(),
            next_timer_id: 1,
            timers: BTreeMap::new(),
        }
    }

    /// `timeGetTime`: monotonic milliseconds since system start (wraps at 32 bits).
    pub const fn time_get_time(&self) -> u32 {
        self.now_ms as u32
    }

    pub const fn now_ms(&self) -> u64 {
        self.now_ms
    }

    /// `timeBeginPeriod`: requests a minimum timer resolution in milliseconds.
    pub fn time_begin_period(&mut self, period_ms: u32) -> MmResult {
        if period_ms < self.min_period_ms || period_ms > self.max_period_ms {
            return MmResult::InvalParam;
        }
        *self.active_periods.entry(period_ms).or_insert(0) += 1;
        MmResult::NoError
    }

    /// `timeEndPeriod`: releases a previously requested timer resolution.
    pub fn time_end_period(&mut self, period_ms: u32) -> MmResult {
        match self.active_periods.get_mut(&period_ms) {
            Some(count) if *count > 1 => {
                *count -= 1;
                MmResult::NoError
            }
            Some(_) => {
                self.active_periods.remove(&period_ms);
                MmResult::NoError
            }
            None => MmResult::InvalParam,
        }
    }

    /// Active effective timer resolution (defaults to 15 ms when no period is requested).
    pub fn effective_period_ms(&self) -> u32 {
        self.active_periods.keys().next().copied().unwrap_or(15)
    }

    /// `timeSetEvent`: schedules a one-shot or periodic multimedia timer.
    pub fn time_set_event(
        &mut self,
        delay_ms: u32,
        _resolution_ms: u32,
        mode: TimerEventMode,
        user_data: u64,
    ) -> Result<u32, MmResult> {
        if delay_ms == 0 {
            return Err(MmResult::InvalParam);
        }
        let id = self.next_timer_id;
        self.next_timer_id = self.next_timer_id.wrapping_add(1).max(1);
        self.timers.insert(
            id,
            TimerEntry {
                id,
                delay_ms,
                mode,
                user_data,
                next_fire_ms: self.now_ms.saturating_add(delay_ms as u64),
            },
        );
        Ok(id)
    }

    /// `timeKillEvent`: cancels an active timer.
    pub fn time_kill_event(&mut self, timer_id: u32) -> MmResult {
        if self.timers.remove(&timer_id).is_some() {
            MmResult::NoError
        } else {
            MmResult::InvalParam
        }
    }

    /// Advances the clock by `delta_ms` and returns all timer events that fired in chronological order.
    pub fn advance_ms(&mut self, delta_ms: u64) -> Vec<TimerCallbackEvent> {
        let target_ms = self.now_ms.saturating_add(delta_ms);
        let mut fired = Vec::new();
        let mut expired_one_shots = Vec::new();

        for timer in self.timers.values_mut() {
            while timer.next_fire_ms <= target_ms {
                fired.push(TimerCallbackEvent {
                    timer_id: timer.id,
                    fire_time_ms: timer.next_fire_ms,
                    user_data: timer.user_data,
                });
                match timer.mode {
                    TimerEventMode::OneShot => {
                        expired_one_shots.push(timer.id);
                        break;
                    }
                    TimerEventMode::Periodic => {
                        timer.next_fire_ms =
                            timer.next_fire_ms.saturating_add(timer.delay_ms as u64);
                    }
                }
            }
        }
        for id in expired_one_shots {
            self.timers.remove(&id);
        }
        fired.sort_by_key(|ev| (ev.fire_time_ms, ev.timer_id));
        self.now_ms = target_ms;
        fired
    }
}

/// Joystick query flags (`JOY_RETURN*`).
pub const JOY_RETURNX: u32 = 0x0000_0001;
pub const JOY_RETURNY: u32 = 0x0000_0002;
pub const JOY_RETURNZ: u32 = 0x0000_0004;
pub const JOY_RETURNR: u32 = 0x0000_0008;
pub const JOY_RETURNU: u32 = 0x0000_0010;
pub const JOY_RETURNV: u32 = 0x0000_0020;
pub const JOY_RETURNPOV: u32 = 0x0000_0040;
pub const JOY_RETURNBUTTONS: u32 = 0x0000_0080;
pub const JOY_RETURNALL: u32 = JOY_RETURNX
    | JOY_RETURNY
    | JOY_RETURNZ
    | JOY_RETURNR
    | JOY_RETURNU
    | JOY_RETURNV
    | JOY_RETURNPOV
    | JOY_RETURNBUTTONS;
pub const JOY_POVCENTERED: u32 = 0xFFFF;

/// Extended joystick state (`JOYINFOEX`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct JoyInfoEx {
    pub size: u32,
    pub flags: u32,
    pub x_pos: u32,
    pub y_pos: u32,
    pub z_pos: u32,
    pub r_pos: u32,
    pub u_pos: u32,
    pub v_pos: u32,
    pub buttons: u32,
    pub button_number: u32,
    pub pov: u32,
}

impl Default for JoyInfoEx {
    fn default() -> Self {
        Self {
            size: 52,
            flags: JOY_RETURNALL,
            x_pos: 32768,
            y_pos: 32768,
            z_pos: 32768,
            r_pos: 32768,
            u_pos: 32768,
            v_pos: 32768,
            buttons: 0,
            button_number: 0,
            pov: JOY_POVCENTERED,
        }
    }
}

/// Joystick capabilities (`JOYCAPS`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JoyCaps {
    pub mid: u16,
    pub pid: u16,
    pub name: String,
    pub x_min: u32,
    pub x_max: u32,
    pub y_min: u32,
    pub y_max: u32,
    pub num_buttons: u32,
    pub num_axes: u32,
}

/// Up to 16 virtual joysticks polled via `joyGetPosEx`.
#[derive(Debug, Clone)]
pub struct JoystickSubsystem {
    devices: [Option<(JoyCaps, JoyInfoEx)>; 16],
}

impl JoystickSubsystem {
    pub fn new() -> Self {
        Self {
            devices: std::array::from_fn(|_| None),
        }
    }

    pub const fn joy_get_num_devs(&self) -> u32 {
        16
    }

    pub fn connect(&mut self, joy_id: usize, name: impl Into<String>) -> MmResult {
        if joy_id >= self.devices.len() {
            return MmResult::BadDeviceId;
        }
        let caps = JoyCaps {
            mid: 0x045E,
            pid: 0x028E,
            name: name.into(),
            x_min: 0,
            x_max: 65535,
            y_min: 0,
            y_max: 65535,
            num_buttons: 16,
            num_axes: 6,
        };
        self.devices[joy_id] = Some((caps, JoyInfoEx::default()));
        MmResult::NoError
    }

    pub fn disconnect(&mut self, joy_id: usize) -> MmResult {
        if joy_id >= self.devices.len() {
            return MmResult::BadDeviceId;
        }
        self.devices[joy_id] = None;
        MmResult::NoError
    }

    pub fn update_state(&mut self, joy_id: usize, state: JoyInfoEx) -> MmResult {
        let Some((_, current)) = self.devices.get_mut(joy_id).and_then(|d| d.as_mut()) else {
            return MmResult::JoyUnplugged;
        };
        *current = state;
        MmResult::NoError
    }

    pub fn joy_get_dev_caps(&self, joy_id: usize) -> Result<&JoyCaps, MmResult> {
        let slot = self.devices.get(joy_id).ok_or(MmResult::BadDeviceId)?;
        slot.as_ref().map(|(c, _)| c).ok_or(MmResult::JoyUnplugged)
    }

    /// `joyGetPosEx`: returns requested fields masked by `flags`.
    pub fn joy_get_pos_ex(&self, joy_id: usize, flags: u32) -> Result<JoyInfoEx, MmResult> {
        let slot = self.devices.get(joy_id).ok_or(MmResult::BadDeviceId)?;
        let (_, state) = slot.as_ref().ok_or(MmResult::JoyUnplugged)?;
        let mut out = JoyInfoEx {
            size: 52,
            flags,
            x_pos: 0,
            y_pos: 0,
            z_pos: 0,
            r_pos: 0,
            u_pos: 0,
            v_pos: 0,
            buttons: 0,
            button_number: 0,
            pov: JOY_POVCENTERED,
        };
        if (flags & JOY_RETURNX) != 0 {
            out.x_pos = state.x_pos;
        }
        if (flags & JOY_RETURNY) != 0 {
            out.y_pos = state.y_pos;
        }
        if (flags & JOY_RETURNZ) != 0 {
            out.z_pos = state.z_pos;
        }
        if (flags & JOY_RETURNR) != 0 {
            out.r_pos = state.r_pos;
        }
        if (flags & JOY_RETURNU) != 0 {
            out.u_pos = state.u_pos;
        }
        if (flags & JOY_RETURNV) != 0 {
            out.v_pos = state.v_pos;
        }
        if (flags & JOY_RETURNPOV) != 0 {
            out.pov = state.pov;
        }
        if (flags & JOY_RETURNBUTTONS) != 0 {
            out.buttons = state.buttons;
            out.button_number = state.buttons.count_ones();
        }
        Ok(out)
    }
}

impl Default for JoystickSubsystem {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mf_media_type_sample_clock_and_topology() {
        let mut platform = MfPlatform::new();
        platform.startup();
        assert!(platform.is_initialized());

        let video_mt = MfMediaType::video(MF_VIDEO_FORMAT_H264, 1920, 1080, 60, 1);
        assert_eq!(video_mt.frame_size().unwrap(), (1920, 1080));
        assert_eq!(video_mt.frame_rate().unwrap(), (60, 1));
        assert!(video_mt.is_compressed_format());

        let mut sample = MfSample::new();
        sample.sample_time_100ns = Some(333_333);
        sample.sample_duration_100ns = Some(166_667);
        sample.add_buffer(MfMediaBuffer::from_bytes(vec![1, 2, 3]));
        sample.add_buffer(MfMediaBuffer::from_bytes(vec![4, 5]));
        assert_eq!(sample.total_length(), 5);
        assert_eq!(sample.copy_contiguous(), vec![1, 2, 3, 4, 5]);

        let mut clock = MfPresentationClock::new();
        clock.start(100_000);
        clock.set_rate(2.0).unwrap();
        clock.advance_100ns(50_000);
        assert_eq!(clock.time_100ns(), 200_000);
        clock.pause().unwrap();
        clock.advance_100ns(50_000);
        assert_eq!(clock.time_100ns(), 200_000);

        let mut topo = MfTopology::new();
        let src = topo.add_node(MfTopologyNodeType::Source, "MP4Source");
        let dec = topo.add_node(MfTopologyNodeType::Transform, "H264Decoder");
        let sink = topo.add_node(MfTopologyNodeType::Output, "EVRSink");
        topo.connect_output(src, 0, dec, 0).unwrap();
        topo.connect_output(dec, 0, sink, 0).unwrap();
        assert_eq!(topo.topological_order().unwrap(), vec![src, dec, sink]);
        assert_eq!(topo.connect_output(dec, 1, dec, 1), Err(MfError::CycleDetected));

        platform.shutdown().unwrap();
        assert!(!platform.is_initialized());
    }

    #[test]
    fn winmm_wave_midi_timers_and_joystick() {
        let fmt = WaveFormatEx::pcm(2, 44_100, 16);
        let mut wo = WaveOut::open(fmt, 1024).unwrap();
        assert_eq!(wo.write(&[1, 2, 3, 4, 5, 6, 7, 8]).unwrap(), 8);
        let mut out = [0u8; 4];
        assert_eq!(wo.drain_playback(&mut out), 4);
        assert_eq!(out, [1, 2, 3, 4]);
        assert_eq!(wo.samples_played(), 1);

        let mut wi = WaveIn::open(fmt, 512).unwrap();
        assert_eq!(wi.start(), MmResult::NoError);
        assert_eq!(wi.push_capture(&[9, 10, 11, 12]), 4);
        let mut cap = [0u8; 4];
        assert_eq!(wi.read_captured(&mut cap).unwrap(), 4);
        assert_eq!(cap, [9, 10, 11, 12]);

        let mut midi = MidiOut::open();
        assert_eq!(midi.short_msg(0x007F_3C90), MmResult::NoError);
        assert_eq!(midi.long_msg(&[0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7]), MmResult::NoError);
        assert_eq!(midi.long_msg(&[0x01, 0x02]), MmResult::InvalParam);
        assert_eq!(midi.drain_messages().len(), 2);

        let mut timers = MultimediaTimerSystem::new(100);
        assert_eq!(timers.time_begin_period(1), MmResult::NoError);
        assert_eq!(timers.effective_period_ms(), 1);
        let t_once = timers
            .time_set_event(10, 1, TimerEventMode::OneShot, 11)
            .unwrap();
        let t_rep = timers
            .time_set_event(15, 1, TimerEventMode::Periodic, 22)
            .unwrap();
        let fired = timers.advance_ms(35);
        assert_eq!(fired.len(), 3);
        assert_eq!(fired[0].timer_id, t_once);
        assert_eq!(fired[0].fire_time_ms, 110);
        assert_eq!(fired[1].timer_id, t_rep);
        assert_eq!(fired[1].fire_time_ms, 115);
        assert_eq!(fired[2].fire_time_ms, 130);
        assert_eq!(timers.time_kill_event(t_rep), MmResult::NoError);
        assert_eq!(timers.time_end_period(1), MmResult::NoError);

        let mut joys = JoystickSubsystem::new();
        assert_eq!(joys.connect(0, "vibeOS Gamepad"), MmResult::NoError);
        joys.update_state(
            0,
            JoyInfoEx {
                x_pos: 1000,
                y_pos: 60000,
                buttons: 0b101,
                ..JoyInfoEx::default()
            },
        );
        let polled = joys.joy_get_pos_ex(0, JOY_RETURNX | JOY_RETURNBUTTONS).unwrap();
        assert_eq!(polled.x_pos, 1000);
        assert_eq!(polled.y_pos, 0);
        assert_eq!(polled.buttons, 0b101);
        assert_eq!(polled.button_number, 2);
    }
}
