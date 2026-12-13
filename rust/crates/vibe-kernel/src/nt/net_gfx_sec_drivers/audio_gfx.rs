//! Audio & Graphics/WDDM Kernel Drivers (4 `#![no_std]` NT `.sys` drivers):
//! - `portcls.sys` (`PortClsDriver`)
//! - `hdaudbus.sys` (`HdAudBusDriver`)
//! - `dxgkrnl.sys` (`DxgKrnlDriver`)
//! - `dxgmms2.sys` (`DxgMms2Driver`)

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use crate::nt::status::{
	STATUS_INVALID_HANDLE, STATUS_INVALID_PARAMETER, STATUS_NO_MEMORY, STATUS_NOT_FOUND,
	STATUS_SUCCESS,
};

// ============================================================================
// 12. portcls.sys (Port Class Audio Driver: WaveRT, WaveCyclic, Topology)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PortClsPortType {
	WaveRt,
	WaveCyclic,
	Topology,
	DMus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioStreamState {
	Stop,
	Acquire,
	Pause,
	Run,
}

#[derive(Debug, Clone)]
pub struct PortClsSubdevice {
	pub subdevice_id: u32,
	pub name: String,
	pub port_type: PortClsPortType,
	pub sample_rate: u32,
	pub channels: u16,
	pub bits_per_sample: u16,
	pub state: AudioStreamState,
	pub ring_buffer: Vec<u8>,
	pub write_pos: usize,
}

#[derive(Debug, Clone)]
pub struct PortClsMixerState {
	pub master_volume_db_x100: i32,
	pub muted: bool,
	pub channel_gains: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct PortClsDriver {
	pub subdevices: BTreeMap<u32, PortClsSubdevice>,
	pub mixer: PortClsMixerState,
	next_subdevice_id: u32,
}

impl Default for PortClsDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl PortClsDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\portcls";
	pub const DEVICE_PATH: &'static str = r"\Device\PortCls";

	pub fn new() -> Self {
		let mut drv = Self {
			subdevices: BTreeMap::new(),
			mixer: PortClsMixerState {
				master_volume_db_x100: 0,
				muted: false,
				channel_gains: vec![100, 100],
			},
			next_subdevice_id: 1,
		};
		let _ = drv.pc_register_subdevice("WaveSpeaker", PortClsPortType::WaveRt, 48_000, 2, 16);
		let _ = drv.pc_register_subdevice("WaveCapture", PortClsPortType::WaveCyclic, 48_000, 2, 16);
		let _ = drv.pc_register_subdevice("TopologyMixer", PortClsPortType::Topology, 48_000, 2, 16);
		drv
	}

	/// Implements `PcRegisterSubdevice`.
	pub fn pc_register_subdevice(
		&mut self,
		name: &str,
		port_type: PortClsPortType,
		sample_rate: u32,
		channels: u16,
		bits_per_sample: u16,
	) -> u32 {
		let id = self.next_subdevice_id;
		self.next_subdevice_id += 1;
		let buf_size = match port_type {
			PortClsPortType::WaveRt | PortClsPortType::WaveCyclic => 4096,
			_ => 0,
		};
		self.subdevices.insert(
			id,
			PortClsSubdevice {
				subdevice_id: id,
				name: name.to_string(),
				port_type,
				sample_rate,
				channels,
				bits_per_sample,
				state: AudioStreamState::Stop,
				ring_buffer: vec![0u8; buf_size],
				write_pos: 0,
			},
		);
		id
	}

	pub fn set_stream_state(&mut self, subdevice_id: u32, state: AudioStreamState) -> u32 {
		let Some(sub) = self.subdevices.get_mut(&subdevice_id) else {
			return STATUS_INVALID_HANDLE;
		};
		sub.state = state;
		STATUS_SUCCESS
	}

	pub fn write_pcm_frames(&mut self, subdevice_id: u32, pcm: &[u8]) -> Result<usize, u32> {
		let sub = self
			.subdevices
			.get_mut(&subdevice_id)
			.ok_or(STATUS_INVALID_HANDLE)?;
		if sub.ring_buffer.is_empty() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let cap = sub.ring_buffer.len();
		for &b in pcm {
			let pos = sub.write_pos % cap;
			sub.ring_buffer[pos] = if self.mixer.muted { 0 } else { b };
			sub.write_pos = sub.write_pos.wrapping_add(1);
		}
		Ok(pcm.len())
	}

	pub fn set_mixer_volume(&mut self, volume_db_x100: i32, muted: bool) {
		self.mixer.master_volume_db_x100 = volume_db_x100.clamp(-9600, 0);
		self.mixer.muted = muted;
	}
}

// ============================================================================
// 13. hdaudbus.sys (Intel HD Audio Bus Driver: CORB/RIRB, Codecs, Streams)
// ============================================================================

pub const HDA_VERB_GET_PARAMETER: u16 = 0xF00;
pub const HDA_VERB_GET_CONNECT_SELECT: u16 = 0xF01;
pub const HDA_VERB_SET_CONNECT_SELECT: u16 = 0x701;
pub const HDA_VERB_SET_STREAM_CHANNEL: u16 = 0x706;
pub const HDA_VERB_SET_PIN_WIDGET_CTRL: u16 = 0x707;

pub const HDA_PARAM_VENDOR_ID: u8 = 0x00;
pub const HDA_PARAM_REVISION_ID: u8 = 0x02;
pub const HDA_PARAM_NODE_COUNT: u8 = 0x04;
pub const HDA_PARAM_FUNC_GROUP_TYPE: u8 = 0x05;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HdaWidgetType {
	AudioOutput,
	AudioInput,
	AudioMixer,
	PinComplex,
}

#[derive(Debug, Clone)]
pub struct HdaWidget {
	pub nid: u8,
	pub widget_type: HdaWidgetType,
	pub connections: Vec<u8>,
	pub active_conn_idx: u8,
	pub stream_tag: u8,
	pub channel: u8,
	pub pin_ctrl: u8,
}

#[derive(Debug, Clone)]
pub struct HdaCodec {
	pub codec_addr: u8,
	pub vendor_device_id: u32,
	pub revision_id: u32,
	pub widgets: BTreeMap<u8, HdaWidget>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HdaCorbVerb {
	pub codec_addr: u8,
	pub nid: u8,
	pub verb: u16,
	pub payload: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HdaRirbResponse {
	pub codec_addr: u8,
	pub response: u32,
}

#[derive(Debug, Clone)]
pub struct HdAudBusDriver {
	pub codecs: BTreeMap<u8, HdaCodec>,
	pub corb_ring: VecDeque<HdaCorbVerb>,
	pub rirb_ring: VecDeque<HdaRirbResponse>,
	pub active_stream_tags: BTreeMap<u8, u16>, // stream_tag -> format word
}

impl Default for HdAudBusDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl HdAudBusDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\HDAudBus";
	pub const DEVICE_PATH: &'static str = r"\Device\HDAudBus0";

	pub fn new() -> Self {
		let mut widgets = BTreeMap::new();
		widgets.insert(
			2,
			HdaWidget {
				nid: 2,
				widget_type: HdaWidgetType::AudioOutput,
				connections: Vec::new(),
				active_conn_idx: 0,
				stream_tag: 0,
				channel: 0,
				pin_ctrl: 0,
			},
		);
		widgets.insert(
			3,
			HdaWidget {
				nid: 3,
				widget_type: HdaWidgetType::AudioMixer,
				connections: vec![2],
				active_conn_idx: 0,
				stream_tag: 0,
				channel: 0,
				pin_ctrl: 0,
			},
		);
		widgets.insert(
			4,
			HdaWidget {
				nid: 4,
				widget_type: HdaWidgetType::PinComplex,
				connections: vec![3, 2],
				active_conn_idx: 0,
				stream_tag: 0,
				channel: 0,
				pin_ctrl: 0x40, // Out Enable
			},
		);
		let mut codecs = BTreeMap::new();
		codecs.insert(
			0,
			HdaCodec {
				codec_addr: 0,
				vendor_device_id: 0x10EC_0887, // Realtek ALC887
				revision_id: 0x0010_0302,
				widgets,
			},
		);
		Self {
			codecs,
			corb_ring: VecDeque::new(),
			rirb_ring: VecDeque::new(),
			active_stream_tags: BTreeMap::new(),
		}
	}

	/// Submits a verb onto the CORB ring and immediately processes it into RIRB.
	pub fn corb_send_verb(&mut self, verb: HdaCorbVerb) -> Result<u32, u32> {
		self.corb_ring.push_back(verb);
		let codec = self
			.codecs
			.get_mut(&verb.codec_addr)
			.ok_or(STATUS_NOT_FOUND)?;
		let resp = match verb.verb {
			HDA_VERB_GET_PARAMETER => match verb.payload {
				HDA_PARAM_VENDOR_ID => codec.vendor_device_id,
				HDA_PARAM_REVISION_ID => codec.revision_id,
				HDA_PARAM_NODE_COUNT => (2u32 << 16) | (codec.widgets.len() as u32),
				HDA_PARAM_FUNC_GROUP_TYPE => 0x01, // Audio Function Group
				_ => 0,
			},
			HDA_VERB_SET_CONNECT_SELECT => {
				if let Some(w) = codec.widgets.get_mut(&verb.nid) {
					w.active_conn_idx = verb.payload;
				}
				0
			}
			HDA_VERB_GET_CONNECT_SELECT => codec
				.widgets
				.get(&verb.nid)
				.map(|w| w.active_conn_idx as u32)
				.unwrap_or(0),
			HDA_VERB_SET_STREAM_CHANNEL => {
				if let Some(w) = codec.widgets.get_mut(&verb.nid) {
					w.stream_tag = (verb.payload >> 4) & 0x0F;
					w.channel = verb.payload & 0x0F;
				}
				0
			}
			HDA_VERB_SET_PIN_WIDGET_CTRL => {
				if let Some(w) = codec.widgets.get_mut(&verb.nid) {
					w.pin_ctrl = verb.payload;
				}
				0
			}
			_ => 0,
		};
		self.rirb_ring.push_back(HdaRirbResponse {
			codec_addr: verb.codec_addr,
			response: resp,
		});
		Ok(resp)
	}

	pub fn rirb_pop_response(&mut self) -> Option<HdaRirbResponse> {
		self.rirb_ring.pop_front()
	}

	pub fn assign_stream_tag(&mut self, stream_tag: u8, format_word: u16) -> u32 {
		if stream_tag == 0 || stream_tag > 15 {
			return STATUS_INVALID_PARAMETER;
		}
		self.active_stream_tags.insert(stream_tag, format_word);
		STATUS_SUCCESS
	}
}

// ============================================================================
// 14. dxgkrnl.sys (DirectX Graphics Kernel Subsystem / WDDM, D3DKMT)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VidPnMode {
	pub source_id: u32,
	pub target_id: u32,
	pub width: u32,
	pub height: u32,
	pub refresh_hz: u32,
	pub bpp: u32,
}

#[derive(Debug, Clone)]
pub struct DxgkAdapter {
	pub adapter_handle: u32,
	pub name: String,
	pub vendor_id: u16,
	pub device_id: u16,
	pub wddm_version: (u16, u16),
	pub active_vidpn: VidPnMode,
	pub vsync_count: u64,
}

#[derive(Debug, Clone)]
pub struct DxgkDevice {
	pub device_handle: u32,
	pub adapter_handle: u32,
	pub process_id: u32,
}

#[derive(Debug, Clone)]
pub struct DxgkContext {
	pub context_handle: u32,
	pub device_handle: u32,
	pub node_ordinal: u32,
	pub submitted_commands: u64,
}

#[derive(Debug, Clone)]
pub struct DxgkAllocation {
	pub alloc_handle: u32,
	pub device_handle: u32,
	pub size_bytes: u64,
	pub segment_id: u32,
	pub is_primary: bool,
}

#[derive(Debug, Clone)]
pub struct DxgkFence {
	pub sync_handle: u32,
	pub fence_value: u64,
}

#[derive(Debug, Clone)]
pub struct DxgKrnlDriver {
	pub adapters: BTreeMap<u32, DxgkAdapter>,
	pub devices: BTreeMap<u32, DxgkDevice>,
	pub contexts: BTreeMap<u32, DxgkContext>,
	pub allocations: BTreeMap<u32, DxgkAllocation>,
	pub fences: BTreeMap<u32, DxgkFence>,
	next_handle: u32,
}

impl Default for DxgKrnlDriver {
	fn default() -> Self {
		Self::new()
	}
}

impl DxgKrnlDriver {
	pub const DRIVER_PATH: &'static str = r"\Driver\DXGKrnl";
	pub const DEVICE_PATH: &'static str = r"\Device\DxgKrnl";

	pub fn new() -> Self {
		let mut drv = Self {
			adapters: BTreeMap::new(),
			devices: BTreeMap::new(),
			contexts: BTreeMap::new(),
			allocations: BTreeMap::new(),
			fences: BTreeMap::new(),
			next_handle: 1,
		};
		let _ = drv.register_adapter("vibeOS WDDM Display Adapter", 0x1234, 0x1111, (2, 7));
		drv
	}

	pub fn register_adapter(
		&mut self,
		name: &str,
		vendor_id: u16,
		device_id: u16,
		wddm_version: (u16, u16),
	) -> u32 {
		let h = self.next_handle;
		self.next_handle += 1;
		self.adapters.insert(
			h,
			DxgkAdapter {
				adapter_handle: h,
				name: name.to_string(),
				vendor_id,
				device_id,
				wddm_version,
				active_vidpn: VidPnMode {
					source_id: 0,
					target_id: 0,
					width: 1280,
					height: 720,
					refresh_hz: 60,
					bpp: 32,
				},
				vsync_count: 0,
			},
		);
		h
	}

	pub fn set_vidpn_mode(&mut self, adapter_handle: u32, mode: VidPnMode) -> u32 {
		let Some(ad) = self.adapters.get_mut(&adapter_handle) else {
			return STATUS_INVALID_HANDLE;
		};
		if mode.width == 0 || mode.height == 0 || mode.refresh_hz == 0 {
			return STATUS_INVALID_PARAMETER;
		}
		ad.active_vidpn = mode;
		STATUS_SUCCESS
	}

	/// Implements `D3DKMTCreateDevice`.
	pub fn d3dkmt_create_device(&mut self, adapter_handle: u32, process_id: u32) -> Result<u32, u32> {
		if !self.adapters.contains_key(&adapter_handle) {
			return Err(STATUS_INVALID_HANDLE);
		}
		let h = self.next_handle;
		self.next_handle += 1;
		self.devices.insert(
			h,
			DxgkDevice {
				device_handle: h,
				adapter_handle,
				process_id,
			},
		);
		Ok(h)
	}

	/// Implements `D3DKMTCreateContext`.
	pub fn d3dkmt_create_context(&mut self, device_handle: u32, node_ordinal: u32) -> Result<u32, u32> {
		if !self.devices.contains_key(&device_handle) {
			return Err(STATUS_INVALID_HANDLE);
		}
		let h = self.next_handle;
		self.next_handle += 1;
		self.contexts.insert(
			h,
			DxgkContext {
				context_handle: h,
				device_handle,
				node_ordinal,
				submitted_commands: 0,
			},
		);
		Ok(h)
	}

	/// Implements `D3DKMTCreateAllocation`.
	pub fn d3dkmt_create_allocation(
		&mut self,
		device_handle: u32,
		size_bytes: u64,
		segment_id: u32,
		is_primary: bool,
	) -> Result<u32, u32> {
		if !self.devices.contains_key(&device_handle) {
			return Err(STATUS_INVALID_HANDLE);
		}
		let h = self.next_handle;
		self.next_handle += 1;
		self.allocations.insert(
			h,
			DxgkAllocation {
				alloc_handle: h,
				device_handle,
				size_bytes,
				segment_id,
				is_primary,
			},
		);
		Ok(h)
	}

	/// Implements `D3DKMTCreateSynchronizationObject2` (monitored fence).
	pub fn d3dkmt_create_fence(&mut self, initial_value: u64) -> u32 {
		let h = self.next_handle;
		self.next_handle += 1;
		self.fences.insert(
			h,
			DxgkFence {
				sync_handle: h,
				fence_value: initial_value,
			},
		);
		h
	}

	/// Implements `D3DKMTSubmitCommand` with optional fence signaling.
	pub fn d3dkmt_submit_command(
		&mut self,
		context_handle: u32,
		signal_fence: Option<(u32, u64)>,
	) -> u32 {
		let Some(ctx) = self.contexts.get_mut(&context_handle) else {
			return STATUS_INVALID_HANDLE;
		};
		ctx.submitted_commands += 1;
		if let Some((sync_handle, value)) = signal_fence {
			if let Some(f) = self.fences.get_mut(&sync_handle) {
				if value > f.fence_value {
					f.fence_value = value;
				}
			}
		}
		STATUS_SUCCESS
	}

	/// Implements `D3DKMTWaitForVerticalBlankEvent` (advances VSync counter).
	pub fn d3dkmt_wait_for_vertical_blank_event(&mut self, adapter_handle: u32) -> Result<u64, u32> {
		let ad = self
			.adapters
			.get_mut(&adapter_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		ad.vsync_count += 1;
		Ok(ad.vsync_count)
	}
}

// ============================================================================
// 15. dxgmms2.sys (DirectX Graphics Video Memory Manager v2)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VidMmSegmentKind {
	LocalVram,
	Aperture,
}

#[derive(Debug, Clone)]
pub struct VidMmSegment {
	pub segment_id: u32,
	pub kind: VidMmSegmentKind,
	pub total_bytes: u64,
	pub used_bytes: u64,
}

#[derive(Debug, Clone)]
pub struct VidMmAllocationState {
	pub alloc_handle: u32,
	pub segment_id: u32,
	pub size_bytes: u64,
	pub gpu_va: Option<u64>,
	pub resident_count: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PagingOpKind {
	Fill,
	Transfer,
	UpdatePageTable,
	SignalFence,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PagingQueueOp {
	pub op_id: u64,
	pub kind: PagingOpKind,
	pub alloc_handle: u32,
	pub gpu_va: u64,
	pub fence_value: u64,
}

#[derive(Debug, Clone)]
pub struct DxgMms2Driver {
	pub segments: BTreeMap<u32, VidMmSegment>,
	/// GPU VA page table: page-aligned GPU VA -> physical/backing address.
	pub gpu_page_table: BTreeMap<u64, u64>,
	pub allocations: BTreeMap<u32, VidMmAllocationState>,
	pub paging_queue: VecDeque<PagingQueueOp>,
	pub completed_paging_fence: u64,
	next_gpu_va: u64,
	next_op_id: u64,
}

impl Default for DxgMms2Driver {
	fn default() -> Self {
		Self::new()
	}
}

impl DxgMms2Driver {
	pub const DRIVER_PATH: &'static str = r"\Driver\dxgmms2";
	pub const DEVICE_PATH: &'static str = r"\Device\DxgMms2";
	pub const GPU_PAGE_SIZE: u64 = 4096;

	pub fn new() -> Self {
		let mut segments = BTreeMap::new();
		segments.insert(
			1,
			VidMmSegment {
				segment_id: 1,
				kind: VidMmSegmentKind::LocalVram,
				total_bytes: 256 * 1024 * 1024,
				used_bytes: 0,
			},
		);
		segments.insert(
			2,
			VidMmSegment {
				segment_id: 2,
				kind: VidMmSegmentKind::Aperture,
				total_bytes: 512 * 1024 * 1024,
				used_bytes: 0,
			},
		);
		Self {
			segments,
			gpu_page_table: BTreeMap::new(),
			allocations: BTreeMap::new(),
			paging_queue: VecDeque::new(),
			completed_paging_fence: 0,
			next_gpu_va: 0x0000_0001_0000_0000,
			next_op_id: 1,
		}
	}

	/// Maps an allocation into GPU virtual address space and updates the GPU VA page table.
	pub fn map_gpu_va(
		&mut self,
		alloc_handle: u32,
		segment_id: u32,
		size_bytes: u64,
		backing_pa: u64,
	) -> Result<u64, u32> {
		if !self.segments.contains_key(&segment_id) || size_bytes == 0 {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let aligned = (size_bytes + Self::GPU_PAGE_SIZE - 1) & !(Self::GPU_PAGE_SIZE - 1);
		let gpu_va = self.next_gpu_va;
		self.next_gpu_va += aligned;
		let pages = aligned / Self::GPU_PAGE_SIZE;
		for p in 0..pages {
			self.gpu_page_table
				.insert(gpu_va + p * Self::GPU_PAGE_SIZE, backing_pa + p * Self::GPU_PAGE_SIZE);
		}
		self.allocations.insert(
			alloc_handle,
			VidMmAllocationState {
				alloc_handle,
				segment_id,
				size_bytes: aligned,
				gpu_va: Some(gpu_va),
				resident_count: 0,
			},
		);
		self.enqueue_paging_op(PagingOpKind::UpdatePageTable, alloc_handle, gpu_va);
		Ok(gpu_va)
	}

	pub fn translate_gpu_va(&self, gpu_va: u64) -> Option<u64> {
		let page = gpu_va & !(Self::GPU_PAGE_SIZE - 1);
		let offset = gpu_va & (Self::GPU_PAGE_SIZE - 1);
		self.gpu_page_table.get(&page).map(|pa| pa + offset)
	}

	pub fn make_resident(&mut self, alloc_handle: u32) -> Result<u64, u32> {
		let (seg_id, size, was_resident, gpu_va) = {
			let st = self
				.allocations
				.get_mut(&alloc_handle)
				.ok_or(STATUS_INVALID_HANDLE)?;
			let was = st.resident_count > 0;
			st.resident_count += 1;
			(st.segment_id, st.size_bytes, was, st.gpu_va.unwrap_or(0))
		};
		if !was_resident {
			let seg = self.segments.get_mut(&seg_id).ok_or(STATUS_NOT_FOUND)?;
			if seg.used_bytes + size > seg.total_bytes {
				if let Some(st) = self.allocations.get_mut(&alloc_handle) {
					st.resident_count -= 1;
				}
				return Err(STATUS_NO_MEMORY);
			}
			seg.used_bytes += size;
		}
		Ok(self.enqueue_paging_op(PagingOpKind::Transfer, alloc_handle, gpu_va))
	}

	pub fn evict(&mut self, alloc_handle: u32) -> u32 {
		let (seg_id, size, became_evicted) = {
			let Some(st) = self.allocations.get_mut(&alloc_handle) else {
				return STATUS_INVALID_HANDLE;
			};
			if st.resident_count == 0 {
				return STATUS_SUCCESS;
			}
			st.resident_count -= 1;
			(st.segment_id, st.size_bytes, st.resident_count == 0)
		};
		if became_evicted {
			if let Some(seg) = self.segments.get_mut(&seg_id) {
				seg.used_bytes = seg.used_bytes.saturating_sub(size);
			}
		}
		STATUS_SUCCESS
	}

	pub fn enqueue_paging_op(&mut self, kind: PagingOpKind, alloc_handle: u32, gpu_va: u64) -> u64 {
		let id = self.next_op_id;
		self.next_op_id += 1;
		self.paging_queue.push_back(PagingQueueOp {
			op_id: id,
			kind,
			alloc_handle,
			gpu_va,
			fence_value: id,
		});
		id
	}

	pub fn flush_paging_queue(&mut self) -> u64 {
		while let Some(op) = self.paging_queue.pop_front() {
			if op.fence_value > self.completed_paging_fence {
				self.completed_paging_fence = op.fence_value;
			}
		}
		self.completed_paging_fence
	}
}

/// Combined state for the 4 Audio & Graphics/WDDM kernel drivers.
#[derive(Debug, Clone)]
pub struct AudioGfxDrivers {
	pub portcls: PortClsDriver,
	pub hdaudbus: HdAudBusDriver,
	pub dxgkrnl: DxgKrnlDriver,
	pub dxgmms2: DxgMms2Driver,
}

impl Default for AudioGfxDrivers {
	fn default() -> Self {
		Self::new()
	}
}

impl AudioGfxDrivers {
	pub fn new() -> Self {
		Self {
			portcls: PortClsDriver::new(),
			hdaudbus: HdAudBusDriver::new(),
			dxgkrnl: DxgKrnlDriver::new(),
			dxgmms2: DxgMms2Driver::new(),
		}
	}
}
