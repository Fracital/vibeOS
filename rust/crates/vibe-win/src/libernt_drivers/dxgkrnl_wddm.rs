//! Clean-room WDDM 3.0 display kernel (`dxgkrnl.sys`) and video memory manager
//! (`dxgmms2.sys`), ported from LiberNT's `drivers/directx` architecture.
//!
//! Covers:
//! - VidPn (Video Present Network) sources, targets, modes, and topology validation.
//! - VidMm GPU virtual address space allocator (`create_allocation`, `map_gpu_va`,
//!   `evict`, `make_resident`).
//! - VidSch GPU command contexts, submission queue, monitored fence synchronization
//!   (`submit_command`, `signal_fence`, `wait_fence`), and `dxgk_ddi_present` swapchain
//!   flip queue with VSync advancement.

use super::alloc::collections::{BTreeMap, VecDeque};
use super::alloc::string::{String, ToString};
use super::alloc::vec::Vec;

pub const WDDM_VERSION_3_0: u32 = 0x3000;

pub const DXGI_FORMAT_R16G16B16A16_FLOAT: u32 = 10;
pub const DXGI_FORMAT_R10G10B10A2_UNORM: u32 = 24;
pub const DXGI_FORMAT_R8G8B8A8_UNORM: u32 = 28;
pub const DXGI_FORMAT_B8G8R8A8_UNORM: u32 = 87;

pub const D3DDDI_FLIPINTERVAL_IMMEDIATE: u32 = 0;
pub const D3DDDI_FLIPINTERVAL_ONE: u32 = 1;
pub const D3DDDI_FLIPINTERVAL_TWO: u32 = 2;

const DEFAULT_GPU_VA_BASE: u64 = 0x0000_0010_0000_0000;
const DEFAULT_GPU_VA_SIZE: u64 = 0x0000_0040_0000_0000; // 256 GiB GPU VA window
const GPU_PAGE_SIZE: u64 = 4096;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DxgkError {
    InvalidSourceId(u32),
    InvalidTargetId(u32),
    TargetDisconnected(u32),
    ModeNotSupported,
    TopologyConflict { source_id: u32, target_id: u32 },
    AllocationNotFound(u64),
    AllocationEvicted(u64),
    OutOfVideoMemory,
    OutOfGpuVaSpace,
    ContextNotFound(u64),
    FenceNotFound(u64),
    FenceNotSignaled { fence_id: u64, current: u64, required: u64 },
    InvalidParameter(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoOutputTechnology {
    Vga,
    Dvi,
    Hdmi,
    DisplayPortExternal,
    DisplayPortEmbedded,
    Internal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VidPnScaling {
    Identity,
    Centered,
    Stretched,
    AspectRatioCenteredMax,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VidPnRotation {
    Identity,
    Rotate90,
    Rotate180,
    Rotate270,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VidPnContentType {
    Graphics,
    Video,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VidPnSourceMode {
    pub id: u32,
    pub width: u32,
    pub height: u32,
    pub pixel_format: u32,
    pub stride: u32,
}

impl VidPnSourceMode {
    pub fn new(id: u32, width: u32, height: u32, pixel_format: u32) -> Self {
        let bpp = match pixel_format {
            DXGI_FORMAT_R16G16B16A16_FLOAT => 8,
            _ => 4,
        };
        Self {
            id,
            width,
            height,
            pixel_format,
            stride: width.saturating_mul(bpp),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VidPnTargetMode {
    pub id: u32,
    pub active_width: u32,
    pub active_height: u32,
    pub refresh_hz_num: u32,
    pub refresh_hz_den: u32,
    pub interlaced: bool,
}

impl VidPnTargetMode {
    pub fn new(id: u32, width: u32, height: u32, refresh_hz: u32) -> Self {
        Self {
            id,
            active_width: width,
            active_height: height,
            refresh_hz_num: refresh_hz.saturating_mul(1000),
            refresh_hz_den: 1000,
            interlaced: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VidPnSource {
    pub source_id: u32,
    pub supported_modes: Vec<VidPnSourceMode>,
    pub pinned_mode_id: Option<u32>,
    pub primary_allocation: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VidPnTarget {
    pub target_id: u32,
    pub output_technology: VideoOutputTechnology,
    pub supported_modes: Vec<VidPnTargetMode>,
    pub pinned_mode_id: Option<u32>,
    pub connected: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VidPnPath {
    pub source_id: u32,
    pub target_id: u32,
    pub scaling: VidPnScaling,
    pub rotation: VidPnRotation,
    pub content_type: VidPnContentType,
}

#[derive(Debug, Clone, Default)]
pub struct VidPnTopology {
    pub sources: BTreeMap<u32, VidPnSource>,
    pub targets: BTreeMap<u32, VidPnTarget>,
    pub paths: Vec<VidPnPath>,
    pub committed: bool,
}

impl VidPnTopology {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add_source(&mut self, source_id: u32, modes: Vec<VidPnSourceMode>) {
        self.sources.insert(
            source_id,
            VidPnSource {
                source_id,
                supported_modes: modes,
                pinned_mode_id: None,
                primary_allocation: None,
            },
        );
        self.committed = false;
    }

    pub fn add_target(
        &mut self,
        target_id: u32,
        output_technology: VideoOutputTechnology,
        connected: bool,
        modes: Vec<VidPnTargetMode>,
    ) {
        self.targets.insert(
            target_id,
            VidPnTarget {
                target_id,
                output_technology,
                supported_modes: modes,
                pinned_mode_id: None,
                connected,
            },
        );
        self.committed = false;
    }

    pub fn pin_source_mode(&mut self, source_id: u32, mode_id: u32) -> Result<(), DxgkError> {
        let src = self
            .sources
            .get_mut(&source_id)
            .ok_or(DxgkError::InvalidSourceId(source_id))?;
        if !src.supported_modes.iter().any(|m| m.id == mode_id) {
            return Err(DxgkError::ModeNotSupported);
        }
        src.pinned_mode_id = Some(mode_id);
        self.committed = false;
        Ok(())
    }

    pub fn pin_target_mode(&mut self, target_id: u32, mode_id: u32) -> Result<(), DxgkError> {
        let tgt = self
            .targets
            .get_mut(&target_id)
            .ok_or(DxgkError::InvalidTargetId(target_id))?;
        if !tgt.supported_modes.iter().any(|m| m.id == mode_id) {
            return Err(DxgkError::ModeNotSupported);
        }
        tgt.pinned_mode_id = Some(mode_id);
        self.committed = false;
        Ok(())
    }

    pub fn add_path(&mut self, path: VidPnPath) -> Result<(), DxgkError> {
        if !self.sources.contains_key(&path.source_id) {
            return Err(DxgkError::InvalidSourceId(path.source_id));
        }
        if !self.targets.contains_key(&path.target_id) {
            return Err(DxgkError::InvalidTargetId(path.target_id));
        }
        // In WDDM VidPn, a single target cannot be driven by two distinct sources.
        if let Some(existing) = self.paths.iter().find(|p| p.target_id == path.target_id) {
            if existing.source_id != path.source_id {
                return Err(DxgkError::TopologyConflict {
                    source_id: path.source_id,
                    target_id: path.target_id,
                });
            }
            return Ok(());
        }
        self.paths.push(path);
        self.committed = false;
        Ok(())
    }

    pub fn remove_path(&mut self, source_id: u32, target_id: u32) -> bool {
        let before = self.paths.len();
        self.paths
            .retain(|p| !(p.source_id == source_id && p.target_id == target_id));
        if self.paths.len() != before {
            self.committed = false;
            true
        } else {
            false
        }
    }

    /// Validates that every active VidPn path has connected targets, pinned modes,
    /// no target-to-multiple-source conflicts, and compatible dimensions for Identity scaling.
    pub fn validate(&self) -> Result<(), DxgkError> {
        let mut target_owners: BTreeMap<u32, u32> = BTreeMap::new();
        for path in &self.paths {
            let src = self
                .sources
                .get(&path.source_id)
                .ok_or(DxgkError::InvalidSourceId(path.source_id))?;
            let tgt = self
                .targets
                .get(&path.target_id)
                .ok_or(DxgkError::InvalidTargetId(path.target_id))?;

            if !tgt.connected {
                return Err(DxgkError::TargetDisconnected(path.target_id));
            }
            if let Some(&prev_src) = target_owners.get(&path.target_id) {
                if prev_src != path.source_id {
                    return Err(DxgkError::TopologyConflict {
                        source_id: path.source_id,
                        target_id: path.target_id,
                    });
                }
            }
            target_owners.insert(path.target_id, path.source_id);

            let src_mode_id = src.pinned_mode_id.ok_or(DxgkError::ModeNotSupported)?;
            let tgt_mode_id = tgt.pinned_mode_id.ok_or(DxgkError::ModeNotSupported)?;

            let src_mode = src
                .supported_modes
                .iter()
                .find(|m| m.id == src_mode_id)
                .ok_or(DxgkError::ModeNotSupported)?;
            let tgt_mode = tgt
                .supported_modes
                .iter()
                .find(|m| m.id == tgt_mode_id)
                .ok_or(DxgkError::ModeNotSupported)?;

            if path.scaling == VidPnScaling::Identity {
                let (eff_w, eff_h) = match path.rotation {
                    VidPnRotation::Rotate90 | VidPnRotation::Rotate270 => {
                        (src_mode.height, src_mode.width)
                    }
                    _ => (src_mode.width, src_mode.height),
                };
                if eff_w != tgt_mode.active_width || eff_h != tgt_mode.active_height {
                    return Err(DxgkError::ModeNotSupported);
                }
            }
        }
        Ok(())
    }

    pub fn commit(&mut self) -> Result<(), DxgkError> {
        self.validate()?;
        self.committed = true;
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AllocationSegment {
    LocalVram,
    Aperture,
    SystemMemory,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AllocationResidency {
    Resident,
    Evicted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GpuAllocation {
    pub handle: u64,
    pub name: String,
    pub size_bytes: u64,
    pub alignment: u64,
    pub segment: AllocationSegment,
    pub residency: AllocationResidency,
    pub gpu_va: Option<u64>,
    pub residency_ref_count: u32,
    pub priority: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GpuVaRange {
    pub base: u64,
    pub size: u64,
    pub allocation_handle: u64,
}

/// `dxgmms2.sys` Video Memory Manager (VidMm).
#[derive(Debug, Clone)]
pub struct VidMmManager {
    pub vram_budget_bytes: u64,
    pub vram_used_bytes: u64,
    pub gpu_va_base: u64,
    pub gpu_va_limit: u64,
    next_handle: u64,
    pub allocations: BTreeMap<u64, GpuAllocation>,
    pub va_mappings: BTreeMap<u64, GpuVaRange>,
}

impl VidMmManager {
    pub fn new(vram_budget_bytes: u64) -> Self {
        Self {
            vram_budget_bytes,
            vram_used_bytes: 0,
            gpu_va_base: DEFAULT_GPU_VA_BASE,
            gpu_va_limit: DEFAULT_GPU_VA_BASE + DEFAULT_GPU_VA_SIZE,
            next_handle: 1,
            allocations: BTreeMap::new(),
            va_mappings: BTreeMap::new(),
        }
    }

    pub fn create_allocation(
        &mut self,
        name: &str,
        size_bytes: u64,
        alignment: u64,
        segment: AllocationSegment,
    ) -> Result<u64, DxgkError> {
        if size_bytes == 0 {
            return Err(DxgkError::InvalidParameter("allocation size must be > 0"));
        }
        let align = alignment.max(GPU_PAGE_SIZE);
        if !align.is_power_of_two() {
            return Err(DxgkError::InvalidParameter("alignment must be power of two"));
        }
        let aligned_size = align_up(size_bytes, GPU_PAGE_SIZE);

        if segment == AllocationSegment::LocalVram {
            if self.vram_used_bytes.saturating_add(aligned_size) > self.vram_budget_bytes {
                return Err(DxgkError::OutOfVideoMemory);
            }
            self.vram_used_bytes += aligned_size;
        }

        let handle = self.next_handle;
        self.next_handle += 1;
        self.allocations.insert(
            handle,
            GpuAllocation {
                handle,
                name: name.to_string(),
                size_bytes: aligned_size,
                alignment: align,
                segment,
                residency: AllocationResidency::Resident,
                gpu_va: None,
                residency_ref_count: 1,
                priority: 0,
            },
        );
        Ok(handle)
    }

    pub fn map_gpu_va(
        &mut self,
        handle: u64,
        preferred_va: Option<u64>,
    ) -> Result<u64, DxgkError> {
        let (size, alignment, existing_va) = {
            let alloc = self
                .allocations
                .get(&handle)
                .ok_or(DxgkError::AllocationNotFound(handle))?;
            (alloc.size_bytes, alloc.alignment, alloc.gpu_va)
        };

        if let Some(va) = existing_va {
            return Ok(va);
        }

        let chosen_va = if let Some(pref) = preferred_va {
            let aligned_pref = align_up(pref, alignment);
            if aligned_pref >= self.gpu_va_base
                && aligned_pref.saturating_add(size) <= self.gpu_va_limit
                && self.is_va_range_free(aligned_pref, size)
            {
                aligned_pref
            } else {
                self.find_free_va_range(size, alignment)
                    .ok_or(DxgkError::OutOfGpuVaSpace)?
            }
        } else {
            self.find_free_va_range(size, alignment)
                .ok_or(DxgkError::OutOfGpuVaSpace)?
        };

        self.va_mappings.insert(
            chosen_va,
            GpuVaRange {
                base: chosen_va,
                size,
                allocation_handle: handle,
            },
        );
        if let Some(alloc) = self.allocations.get_mut(&handle) {
            alloc.gpu_va = Some(chosen_va);
        }
        Ok(chosen_va)
    }

    pub fn unmap_gpu_va(&mut self, handle: u64) -> Result<(), DxgkError> {
        let alloc = self
            .allocations
            .get_mut(&handle)
            .ok_or(DxgkError::AllocationNotFound(handle))?;
        if let Some(va) = alloc.gpu_va.take() {
            self.va_mappings.remove(&va);
        }
        Ok(())
    }

    pub fn evict(&mut self, handle: u64) -> Result<(), DxgkError> {
        let alloc = self
            .allocations
            .get_mut(&handle)
            .ok_or(DxgkError::AllocationNotFound(handle))?;
        if alloc.residency == AllocationResidency::Evicted {
            return Ok(());
        }
        alloc.residency_ref_count = alloc.residency_ref_count.saturating_sub(1);
        if alloc.residency_ref_count == 0 {
            alloc.residency = AllocationResidency::Evicted;
            if alloc.segment == AllocationSegment::LocalVram {
                self.vram_used_bytes = self.vram_used_bytes.saturating_sub(alloc.size_bytes);
            }
        }
        Ok(())
    }

    pub fn make_resident(&mut self, handle: u64) -> Result<u64, DxgkError> {
        let (size, segment, is_evicted, existing_va) = {
            let alloc = self
                .allocations
                .get(&handle)
                .ok_or(DxgkError::AllocationNotFound(handle))?;
            (
                alloc.size_bytes,
                alloc.segment,
                alloc.residency == AllocationResidency::Evicted,
                alloc.gpu_va,
            )
        };

        if is_evicted {
            if segment == AllocationSegment::LocalVram
                && self.vram_used_bytes.saturating_add(size) > self.vram_budget_bytes
            {
                return Err(DxgkError::OutOfVideoMemory);
            }
            if segment == AllocationSegment::LocalVram {
                self.vram_used_bytes += size;
            }
            if let Some(alloc) = self.allocations.get_mut(&handle) {
                alloc.residency = AllocationResidency::Resident;
                alloc.residency_ref_count = 1;
            }
        } else if let Some(alloc) = self.allocations.get_mut(&handle) {
            alloc.residency_ref_count = alloc.residency_ref_count.saturating_add(1);
        }

        match existing_va {
            Some(va) => Ok(va),
            None => self.map_gpu_va(handle, None),
        }
    }

    pub fn destroy_allocation(&mut self, handle: u64) -> Result<(), DxgkError> {
        let alloc = self
            .allocations
            .remove(&handle)
            .ok_or(DxgkError::AllocationNotFound(handle))?;
        if let Some(va) = alloc.gpu_va {
            self.va_mappings.remove(&va);
        }
        if alloc.residency == AllocationResidency::Resident
            && alloc.segment == AllocationSegment::LocalVram
        {
            self.vram_used_bytes = self.vram_used_bytes.saturating_sub(alloc.size_bytes);
        }
        Ok(())
    }

    fn is_va_range_free(&self, start: u64, size: u64) -> bool {
        let end = start.saturating_add(size);
        for range in self.va_mappings.values() {
            let r_end = range.base.saturating_add(range.size);
            if start < r_end && range.base < end {
                return false;
            }
        }
        true
    }

    fn find_free_va_range(&self, size: u64, alignment: u64) -> Option<u64> {
        let mut cursor = align_up(self.gpu_va_base, alignment);
        for range in self.va_mappings.values() {
            if cursor.saturating_add(size) <= range.base {
                return Some(cursor);
            }
            let r_end = range.base.saturating_add(range.size);
            if r_end > cursor {
                cursor = align_up(r_end, alignment);
            }
        }
        if cursor.saturating_add(size) <= self.gpu_va_limit {
            Some(cursor)
        } else {
            None
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GpuEngineNode {
    Engine3D,
    Copy,
    VideoDecode,
    Compute,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GpuContext {
    pub context_id: u64,
    pub engine: GpuEngineNode,
    pub priority: i32,
    pub submitted_count: u64,
    pub completed_count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MonitoredFence {
    pub fence_id: u64,
    pub current_value: u64,
    pub last_signaled_submission: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandSubmission {
    pub submission_id: u64,
    pub context_id: u64,
    pub command_buffer_va: u64,
    pub command_bytes: u32,
    pub referenced_allocations: Vec<u64>,
    pub signal_fence: Option<(u64, u64)>,
    pub completed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PresentRequest {
    pub present_id: u64,
    pub source_id: u32,
    pub allocation_handle: u64,
    pub flip_interval: u32,
    pub submitted_vsync: u64,
    pub target_vsync: u64,
    pub completed_vsync: Option<u64>,
    pub fence_id: Option<u64>,
    pub fence_value: u64,
}

/// Complete WDDM 3.0 display adapter combining VidPn, VidMm, VidSch, and swapchain Present.
#[derive(Debug, Clone)]
pub struct DxgkWddmAdapter {
    pub adapter_name: String,
    pub wddm_version: u32,
    pub vidpn: VidPnTopology,
    pub vidmm: VidMmManager,
    pub contexts: BTreeMap<u64, GpuContext>,
    pub fences: BTreeMap<u64, MonitoredFence>,
    pub submission_queue: VecDeque<CommandSubmission>,
    pub completed_submissions: Vec<CommandSubmission>,
    pub flip_queue: VecDeque<PresentRequest>,
    pub completed_presents: Vec<PresentRequest>,
    pub vsync_counter: u64,
    next_context_id: u64,
    next_fence_id: u64,
    next_submission_id: u64,
    next_present_id: u64,
}

impl DxgkWddmAdapter {
    pub fn new(adapter_name: &str, vram_budget_bytes: u64) -> Self {
        Self {
            adapter_name: adapter_name.to_string(),
            wddm_version: WDDM_VERSION_3_0,
            vidpn: VidPnTopology::new(),
            vidmm: VidMmManager::new(vram_budget_bytes),
            contexts: BTreeMap::new(),
            fences: BTreeMap::new(),
            submission_queue: VecDeque::new(),
            completed_submissions: Vec::new(),
            flip_queue: VecDeque::new(),
            completed_presents: Vec::new(),
            vsync_counter: 0,
            next_context_id: 1,
            next_fence_id: 1,
            next_submission_id: 1,
            next_present_id: 1,
        }
    }

    pub fn create_context(&mut self, engine: GpuEngineNode, priority: i32) -> u64 {
        let context_id = self.next_context_id;
        self.next_context_id += 1;
        self.contexts.insert(
            context_id,
            GpuContext {
                context_id,
                engine,
                priority,
                submitted_count: 0,
                completed_count: 0,
            },
        );
        context_id
    }

    pub fn create_fence(&mut self, initial_value: u64) -> u64 {
        let fence_id = self.next_fence_id;
        self.next_fence_id += 1;
        self.fences.insert(
            fence_id,
            MonitoredFence {
                fence_id,
                current_value: initial_value,
                last_signaled_submission: None,
            },
        );
        fence_id
    }

    pub fn submit_command(
        &mut self,
        context_id: u64,
        command_buffer_va: u64,
        command_bytes: u32,
        referenced_allocations: Vec<u64>,
        signal_fence: Option<(u64, u64)>,
    ) -> Result<u64, DxgkError> {
        if !self.contexts.contains_key(&context_id) {
            return Err(DxgkError::ContextNotFound(context_id));
        }
        if let Some((fence_id, _)) = signal_fence {
            if !self.fences.contains_key(&fence_id) {
                return Err(DxgkError::FenceNotFound(fence_id));
            }
        }
        for &alloc_handle in &referenced_allocations {
            let alloc = self
                .vidmm
                .allocations
                .get(&alloc_handle)
                .ok_or(DxgkError::AllocationNotFound(alloc_handle))?;
            if alloc.residency == AllocationResidency::Evicted {
                return Err(DxgkError::AllocationEvicted(alloc_handle));
            }
        }

        let submission_id = self.next_submission_id;
        self.next_submission_id += 1;

        if let Some(ctx) = self.contexts.get_mut(&context_id) {
            ctx.submitted_count += 1;
        }

        self.submission_queue.push_back(CommandSubmission {
            submission_id,
            context_id,
            command_buffer_va,
            command_bytes,
            referenced_allocations,
            signal_fence,
            completed: false,
        });
        Ok(submission_id)
    }

    /// Executes all queued GPU command submissions in FIFO order and signals their fences.
    pub fn process_submissions(&mut self) -> usize {
        let mut processed = 0usize;
        while let Some(mut sub) = self.submission_queue.pop_front() {
            sub.completed = true;
            if let Some(ctx) = self.contexts.get_mut(&sub.context_id) {
                ctx.completed_count += 1;
            }
            if let Some((fence_id, value)) = sub.signal_fence {
                if let Some(fence) = self.fences.get_mut(&fence_id) {
                    if value > fence.current_value {
                        fence.current_value = value;
                    }
                    fence.last_signaled_submission = Some(sub.submission_id);
                }
            }
            self.completed_submissions.push(sub);
            processed += 1;
        }
        processed
    }

    pub fn signal_fence(&mut self, fence_id: u64, value: u64) -> Result<u64, DxgkError> {
        let fence = self
            .fences
            .get_mut(&fence_id)
            .ok_or(DxgkError::FenceNotFound(fence_id))?;
        if value > fence.current_value {
            fence.current_value = value;
        }
        Ok(fence.current_value)
    }

    /// Waits for a monitored fence to reach `target_value`. Advances pending GPU
    /// submissions first so queued work can satisfy the wait.
    pub fn wait_fence(&mut self, fence_id: u64, target_value: u64) -> Result<u64, DxgkError> {
        if !self.fences.contains_key(&fence_id) {
            return Err(DxgkError::FenceNotFound(fence_id));
        }
        if self.fences[&fence_id].current_value < target_value {
            self.process_submissions();
        }
        let current = self.fences[&fence_id].current_value;
        if current >= target_value {
            Ok(current)
        } else {
            Err(DxgkError::FenceNotSignaled {
                fence_id,
                current,
                required: target_value,
            })
        }
    }

    /// `DxgkDdiPresent` swapchain flip submission.
    pub fn dxgk_ddi_present(
        &mut self,
        source_id: u32,
        allocation_handle: u64,
        flip_interval: u32,
        fence_id: Option<u64>,
        fence_value: u64,
    ) -> Result<u64, DxgkError> {
        if !self.vidpn.sources.contains_key(&source_id) {
            return Err(DxgkError::InvalidSourceId(source_id));
        }
        let alloc = self
            .vidmm
            .allocations
            .get(&allocation_handle)
            .ok_or(DxgkError::AllocationNotFound(allocation_handle))?;
        if alloc.residency == AllocationResidency::Evicted {
            return Err(DxgkError::AllocationEvicted(allocation_handle));
        }
        if let Some(fid) = fence_id {
            if !self.fences.contains_key(&fid) {
                return Err(DxgkError::FenceNotFound(fid));
            }
        }

        let present_id = self.next_present_id;
        self.next_present_id += 1;
        let target_vsync = self.vsync_counter.saturating_add(flip_interval as u64);

        let mut req = PresentRequest {
            present_id,
            source_id,
            allocation_handle,
            flip_interval,
            submitted_vsync: self.vsync_counter,
            target_vsync,
            completed_vsync: None,
            fence_id,
            fence_value,
        };

        if flip_interval == D3DDDI_FLIPINTERVAL_IMMEDIATE {
            req.completed_vsync = Some(self.vsync_counter);
            if let Some(src) = self.vidpn.sources.get_mut(&source_id) {
                src.primary_allocation = Some(allocation_handle);
            }
            if let Some(fid) = fence_id {
                let _ = self.signal_fence(fid, fence_value);
            }
            self.completed_presents.push(req);
        } else {
            self.flip_queue.push_back(req);
        }

        Ok(present_id)
    }

    /// Advances the hardware VSync counter by 1 and retires eligible swapchain flips.
    pub fn on_vsync_interrupt(&mut self) -> Vec<u64> {
        self.vsync_counter = self.vsync_counter.saturating_add(1);
        let mut retired = Vec::new();
        let mut remaining = VecDeque::new();

        while let Some(mut req) = self.flip_queue.pop_front() {
            if self.vsync_counter >= req.target_vsync {
                req.completed_vsync = Some(self.vsync_counter);
                if let Some(src) = self.vidpn.sources.get_mut(&req.source_id) {
                    src.primary_allocation = Some(req.allocation_handle);
                }
                if let Some(fid) = req.fence_id {
                    let _ = self.signal_fence(fid, req.fence_value);
                }
                retired.push(req.present_id);
                self.completed_presents.push(req);
            } else {
                remaining.push_back(req);
            }
        }

        self.flip_queue = remaining;
        retired
    }
}

fn align_up(value: u64, align: u64) -> u64 {
    let mask = align.saturating_sub(1);
    (value.saturating_add(mask)) & !mask
}
