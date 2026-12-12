//! `dxgkrnl.sys` (DirectX Graphics Kernel) and `cdd.dll` (Canonical Display Driver).
//!
//! Provides a WDDM adapter and VidPN (Video Present Network) topology manager with
//! instant EDID/mode enumeration, live dynamic display resize, D3DKMT handle tables
//! (devices, contexts, allocations, lock/unlock, present, vblank, shared DWM surfaces),
//! and the `cdd.dll` GDI-to-WDDM dirty-rect present bridge.

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// NTSTATUS constants for dxgkrnl
// ---------------------------------------------------------------------------

pub const STATUS_SUCCESS: u32 = 0x0000_0000;
pub const STATUS_INVALID_HANDLE: u32 = 0xC000_0008;
pub const STATUS_INVALID_PARAMETER: u32 = 0xC000_000D;
pub const STATUS_NO_MEMORY: u32 = 0xC000_0017;
pub const STATUS_NOT_FOUND: u32 = 0xC000_0225;
pub const STATUS_DEVICE_REMOVED: u32 = 0xC000_02B6;
pub const STATUS_GRAPHICS_MODE_NOT_PINNED: u32 = 0xC01E_0307;
pub const STATUS_GRAPHICS_NO_DISPLAY_MODE: u32 = 0xC01E_0308;

/// Kernel-mode D3DKMT object handle (adapter, device, context, allocation, resource).
pub type D3dkmtHandle = u32;

/// Locally Unique Identifier (LUID) for a WDDM display adapter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct AdapterLuid {
    pub low_part: u32,
    pub high_part: i32,
}

impl AdapterLuid {
    pub const PRIMARY: Self = Self {
        low_part: 0x0000_A100,
        high_part: 0,
    };
}

/// Surface pixel format supported by the WDDM adapter and CDD.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PixelFormat {
    B8G8R8A8Unorm,
    B8G8R8X8Unorm,
    R8G8B8A8Unorm,
}

impl PixelFormat {
    pub const fn bytes_per_pixel(self) -> u32 {
        4
    }

    pub const fn bits_per_pixel(self) -> u32 {
        32
    }
}

/// Display mode exposed by VidPN and enumerated to `win32k` / `EnumDisplaySettings`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DisplayMode {
    pub width: u32,
    pub height: u32,
    pub bpp: u32,
    pub refresh_hz: u32,
    pub stride: u32,
    pub format: PixelFormat,
}

impl DisplayMode {
    pub const fn new_32bpp(width: u32, height: u32, refresh_hz: u32) -> Self {
        Self {
            width,
            height,
            bpp: 32,
            refresh_hz,
            stride: width * 4,
            format: PixelFormat::B8G8R8A8Unorm,
        }
    }

    pub const fn byte_size(self) -> usize {
        (self.stride as usize) * (self.height as usize)
    }
}

/// Standard modes enumerated instantly at boot without waiting on monitor polling.
pub const STANDARD_DISPLAY_MODES: [DisplayMode; 7] = [
    DisplayMode::new_32bpp(640, 480, 60),
    DisplayMode::new_32bpp(800, 600, 60),
    DisplayMode::new_32bpp(1024, 768, 60),
    DisplayMode::new_32bpp(1280, 720, 60),
    DisplayMode::new_32bpp(1280, 800, 60),
    DisplayMode::new_32bpp(1366, 768, 60),
    DisplayMode::new_32bpp(1920, 1080, 60),
];

/// Build a valid 128-byte EDID 1.3 block advertising the given preferred timing.
pub fn build_edid_128(preferred_w: u32, preferred_h: u32, refresh_hz: u32) -> [u8; 128] {
    let mut edid = [0u8; 128];

    // Standard EDID 1.3 fixed header.
    edid[0..8].copy_from_slice(&[0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00]);

    // Manufacturer ID "VBE" encoded as 5-bit ASCII (V=22, B=2, E=5).
    let mfg: u16 = (22 << 10) | (2 << 5) | 5;
    edid[8] = (mfg >> 8) as u8;
    edid[9] = (mfg & 0xFF) as u8;

    // Product code and serial number.
    edid[10] = 0x01;
    edid[11] = 0x00;
    edid[12..16].copy_from_slice(&0x0001_0001u32.to_le_bytes());

    // Manufacture week 1, year 2026 (2026 - 1990 = 36).
    edid[16] = 1;
    edid[17] = 36;

    // EDID version 1.3.
    edid[18] = 1;
    edid[19] = 3;

    // Digital input, 53cm x 30cm (16:9), gamma 2.20 ((2.20 * 100) - 100 = 120).
    edid[20] = 0x80;
    edid[21] = 53;
    edid[22] = 30;
    edid[23] = 120;
    // DPMS + RGB color + preferred timing mode in DTD 1.
    edid[24] = 0xEA;

    // Established timings: 640x480@60, 800x600@60, 1024x768@60.
    edid[35] = 0x21;
    edid[36] = 0x08;
    edid[37] = 0x00;

    // Standard timings (8 slots x 2 bytes; unused filled with 0x01, 0x01).
    let std_slots: [(u32, u8); 4] = [
        (1280, 0xC0), // 1280x720 16:9 @ 60Hz
        (1280, 0x00), // 1280x800 16:10 @ 60Hz
        (1366, 0xC0), // 1366x768 16:9 @ 60Hz
        (1920, 0xC0), // 1920x1080 16:9 @ 60Hz
    ];
    for i in 0..8 {
        let off = 38 + i * 2;
        if i < std_slots.len() {
            let (w, aspect_bits) = std_slots[i];
            edid[off] = ((w / 8).saturating_sub(31)).min(255) as u8;
            edid[off + 1] = aspect_bits; // refresh = 60 + 0
        } else {
            edid[off] = 0x01;
            edid[off + 1] = 0x01;
        }
    }

    // Detailed Timing Descriptor 1 (bytes 54..72) for preferred_w x preferred_h @ refresh_hz.
    let h_active = preferred_w.clamp(320, 4095);
    let v_active = preferred_h.clamp(200, 4095);
    let h_blank: u32 = 160;
    let v_blank: u32 = 36;
    let hz = refresh_hz.max(1);
    let pixel_clock_10khz = ((h_active + h_blank) * (v_active + v_blank) * hz) / 10_000;
    let pclk = pixel_clock_10khz.clamp(1, 65535) as u16;
    edid[54] = (pclk & 0xFF) as u8;
    edid[55] = (pclk >> 8) as u8;
    edid[56] = (h_active & 0xFF) as u8;
    edid[57] = (h_blank & 0xFF) as u8;
    edid[58] = (((h_active >> 8) & 0x0F) << 4 | ((h_blank >> 8) & 0x0F)) as u8;
    edid[59] = (v_active & 0xFF) as u8;
    edid[60] = (v_blank & 0xFF) as u8;
    edid[61] = (((v_active >> 8) & 0x0F) << 4 | ((v_blank >> 8) & 0x0F)) as u8;
    // Sync offsets and pulse widths (minimal valid values).
    edid[62] = 48;
    edid[63] = 32;
    edid[64] = 0x35;
    edid[65] = 0x00;
    // Image size mm (530 x 300).
    edid[66] = (530 & 0xFF) as u8;
    edid[67] = (300 & 0xFF) as u8;
    edid[68] = (((530 >> 8) & 0x0F) << 4 | ((300 >> 8) & 0x0F)) as u8;
    // Digital separate sync, positive H/V.
    edid[71] = 0x1E;

    // Monitor name descriptor in DTD 2 (bytes 72..90): "vibeOS Display".
    edid[72..77].copy_from_slice(&[0x00, 0x00, 0x00, 0xFC, 0x00]);
    let label = b"vibeOS Display";
    let copy_len = label.len().min(13);
    edid[77..77 + copy_len].copy_from_slice(&label[..copy_len]);
    if copy_len < 13 {
        edid[77 + copy_len] = 0x0A;
        for b in &mut edid[77 + copy_len + 1..90] {
            *b = 0x20;
        }
    }

    // Extension flag = 0.
    edid[126] = 0;

    // Checksum byte: sum of all 128 bytes mod 256 must equal 0.
    let sum: u32 = edid[..127].iter().map(|&b| b as u32).sum();
    edid[127] = (256 - (sum % 256)) as u8;
    edid
}

/// Validate an EDID 1.3 128-byte block header and checksum.
pub fn validate_edid_128(edid: &[u8; 128]) -> bool {
    let header_ok = edid[0..8] == [0x00, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x00];
    let sum: u32 = edid.iter().map(|&b| b as u32).sum();
    header_ok && (sum % 256 == 0)
}

// ---------------------------------------------------------------------------
// VidPN (Video Present Network) topology
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisplayRotation {
    Identity,
    Rotate90,
    Rotate180,
    Rotate270,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisplayScaling {
    Identity,
    Centered,
    Stretched,
    AspectRatioCenteredMax,
}

#[derive(Debug, Clone)]
pub struct VidPnSource {
    pub id: u32,
    pub active_mode: DisplayMode,
    pub primary_allocation: Option<D3dkmtHandle>,
    pub visible: bool,
}

#[derive(Debug, Clone)]
pub struct VidPnTarget {
    pub id: u32,
    pub connected: bool,
    pub edid: [u8; 128],
    pub preferred_mode: DisplayMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VidPnPath {
    pub source_id: u32,
    pub target_id: u32,
    pub rotation: DisplayRotation,
    pub scaling: DisplayScaling,
}

/// Manages display modes, sources, targets, and live dynamic resize for a WDDM adapter.
#[derive(Debug, Clone)]
pub struct VidPnTopology {
    pub modes: Vec<DisplayMode>,
    pub sources: Vec<VidPnSource>,
    pub targets: Vec<VidPnTarget>,
    pub paths: Vec<VidPnPath>,
    pub mode_change_generation: u64,
}

impl VidPnTopology {
    pub fn new(initial_w: u32, initial_h: u32) -> Self {
        let mut modes = STANDARD_DISPLAY_MODES.to_vec();
        let active_mode = DisplayMode::new_32bpp(initial_w, initial_h, 60);
        if !modes
            .iter()
            .any(|m| m.width == active_mode.width && m.height == active_mode.height)
        {
            modes.push(active_mode);
        }
        let edid = build_edid_128(active_mode.width, active_mode.height, active_mode.refresh_hz);

        Self {
            modes,
            sources: vec![VidPnSource {
                id: 0,
                active_mode,
                primary_allocation: None,
                visible: true,
            }],
            targets: vec![VidPnTarget {
                id: 0,
                connected: true,
                edid,
                preferred_mode: active_mode,
            }],
            paths: vec![VidPnPath {
                source_id: 0,
                target_id: 0,
                rotation: DisplayRotation::Identity,
                scaling: DisplayScaling::Identity,
            }],
            mode_change_generation: 1,
        }
    }

    pub fn active_mode(&self) -> DisplayMode {
        self.sources
            .first()
            .map(|s| s.active_mode)
            .unwrap_or(STANDARD_DISPLAY_MODES[2])
    }

    pub fn enumerate_modes(&self) -> &[DisplayMode] {
        &self.modes
    }

    /// Live dynamic display resize: pins an existing standard mode or adds a custom
    /// 32bpp 60Hz mode and refreshes the monitor EDID block.
    pub fn set_active_mode(&mut self, width: u32, height: u32) -> Result<DisplayMode, u32> {
        if width < 320 || height < 200 || width > 7680 || height > 4320 {
            return Err(STATUS_INVALID_PARAMETER);
        }
        let mode = match self
            .modes
            .iter()
            .copied()
            .find(|m| m.width == width && m.height == height)
        {
            Some(existing) => existing,
            None => {
                let custom = DisplayMode::new_32bpp(width, height, 60);
                self.modes.push(custom);
                custom
            }
        };

        if let Some(src) = self.sources.first_mut() {
            src.active_mode = mode;
        }
        if let Some(tgt) = self.targets.first_mut() {
            tgt.preferred_mode = mode;
            tgt.edid = build_edid_128(mode.width, mode.height, mode.refresh_hz);
        }
        self.mode_change_generation += 1;
        Ok(mode)
    }
}

// ---------------------------------------------------------------------------
// D3DKMT Objects & Handle Tables
// ---------------------------------------------------------------------------

/// Metadata reported by `D3DKMTQueryAdapterInfo`.
#[derive(Debug, Clone)]
pub struct AdapterInfo {
    pub luid: AdapterLuid,
    pub description: String,
    pub vendor_id: u32,
    pub device_id: u32,
    pub wddm_major: u16,
    pub wddm_minor: u16,
    pub dedicated_video_memory: u64,
    pub shared_system_memory: u64,
}

#[derive(Debug, Clone)]
pub struct D3dkmtDevice {
    pub handle: D3dkmtHandle,
    pub adapter_handle: D3dkmtHandle,
    pub process_id: u32,
}

#[derive(Debug, Clone)]
pub struct D3dkmtContext {
    pub handle: D3dkmtHandle,
    pub device_handle: D3dkmtHandle,
    pub node_ordinal: u32,
    pub engine_affinity: u32,
}

/// Allocation creation parameters for `D3DKMTCreateAllocation`.
#[derive(Debug, Clone, Copy)]
pub struct AllocationDesc {
    pub width: u32,
    pub height: u32,
    pub format: PixelFormat,
    pub is_primary: bool,
    pub shared: bool,
}

impl AllocationDesc {
    pub const fn primary(width: u32, height: u32) -> Self {
        Self {
            width,
            height,
            format: PixelFormat::B8G8R8A8Unorm,
            is_primary: true,
            shared: true,
        }
    }

    pub const fn surface(width: u32, height: u32, shared: bool) -> Self {
        Self {
            width,
            height,
            format: PixelFormat::B8G8R8A8Unorm,
            is_primary: false,
            shared,
        }
    }
}

#[derive(Debug, Clone)]
pub struct D3dkmtAllocation {
    pub handle: D3dkmtHandle,
    pub device_handle: D3dkmtHandle,
    pub resource_handle: D3dkmtHandle,
    pub shared_handle: Option<D3dkmtHandle>,
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub format: PixelFormat,
    pub is_primary: bool,
    pub lock_count: u32,
    pub generation: u64,
    pub pixels: Vec<u8>,
}

/// Rectangle used for dirty-rect presents in both `dxgkrnl.sys` and `cdd.dll`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DirtyRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl DirtyRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn from_xywh(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        }
    }

    pub const fn is_empty(self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    pub const fn width(self) -> u32 {
        if self.right > self.left {
            (self.right - self.left) as u32
        } else {
            0
        }
    }

    pub const fn height(self) -> u32 {
        if self.bottom > self.top {
            (self.bottom - self.top) as u32
        } else {
            0
        }
    }

    pub fn clamp(self, max_w: u32, max_h: u32) -> Self {
        let mw = max_w as i32;
        let mh = max_h as i32;
        Self {
            left: self.left.clamp(0, mw),
            top: self.top.clamp(0, mh),
            right: self.right.clamp(0, mw),
            bottom: self.bottom.clamp(0, mh),
        }
    }

    pub fn union(self, other: Self) -> Self {
        if self.is_empty() {
            return other;
        }
        if other.is_empty() {
            return self;
        }
        Self {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }
}

/// Summary of a completed `D3DKMTPresent` call.
#[derive(Debug, Clone)]
pub struct PresentRecord {
    pub present_id: u64,
    pub context_handle: D3dkmtHandle,
    pub source_allocation: D3dkmtHandle,
    pub dirty_rects: Vec<DirtyRect>,
    pub vblank_at_present: u64,
}

/// Kernel-mode `dxgkrnl.sys` state: WDDM adapter, VidPN topology, and D3DKMT handle tables.
#[derive(Debug)]
pub struct DxgKrnl {
    pub adapter_handle: D3dkmtHandle,
    pub adapter_info: AdapterInfo,
    pub vidpn: VidPnTopology,
    next_handle: D3dkmtHandle,
    devices: BTreeMap<D3dkmtHandle, D3dkmtDevice>,
    contexts: BTreeMap<D3dkmtHandle, D3dkmtContext>,
    allocations: BTreeMap<D3dkmtHandle, D3dkmtAllocation>,
    shared_surfaces: BTreeMap<D3dkmtHandle, D3dkmtHandle>,
    pub vblank_count: u64,
    pub last_vblank_us: u64,
    pub present_count: u64,
    pub last_present: Option<PresentRecord>,
    /// Frontbuffer exposed to the host display compositor.
    pub frontbuffer: Vec<u8>,
}

impl DxgKrnl {
    /// Create a ready-to-present `dxgkrnl.sys` instance with instant mode enumeration.
    pub fn new(initial_w: u32, initial_h: u32) -> Self {
        let vidpn = VidPnTopology::new(initial_w, initial_h);
        let active = vidpn.active_mode();
        let frontbuffer = vec![0u8; active.byte_size()];

        Self {
            adapter_handle: 0x4000_0001,
            adapter_info: AdapterInfo {
                luid: AdapterLuid::PRIMARY,
                description: String::from("vibeOS WDDM Virtual Display Adapter"),
                vendor_id: 0x1234,
                device_id: 0x1111,
                wddm_major: 2,
                wddm_minor: 7,
                dedicated_video_memory: 256 * 1024 * 1024,
                shared_system_memory: 512 * 1024 * 1024,
            },
            vidpn,
            next_handle: 0x4000_0100,
            devices: BTreeMap::new(),
            contexts: BTreeMap::new(),
            allocations: BTreeMap::new(),
            shared_surfaces: BTreeMap::new(),
            vblank_count: 0,
            last_vblank_us: 0,
            present_count: 0,
            last_present: None,
            frontbuffer,
        }
    }

    fn alloc_handle(&mut self) -> D3dkmtHandle {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1);
        h
    }

    /// `D3DKMTOpenAdapterFromLuid`.
    pub fn open_adapter_from_luid(&self, luid: AdapterLuid) -> Result<D3dkmtHandle, u32> {
        if luid == self.adapter_info.luid {
            Ok(self.adapter_handle)
        } else {
            Err(STATUS_NOT_FOUND)
        }
    }

    /// `D3DKMTQueryAdapterInfo`.
    pub fn query_adapter_info(&self, adapter: D3dkmtHandle) -> Result<&AdapterInfo, u32> {
        if adapter == self.adapter_handle {
            Ok(&self.adapter_info)
        } else {
            Err(STATUS_INVALID_HANDLE)
        }
    }

    /// `D3DKMTCreateDevice`.
    pub fn create_device(
        &mut self,
        adapter: D3dkmtHandle,
        process_id: u32,
    ) -> Result<D3dkmtHandle, u32> {
        if adapter != self.adapter_handle {
            return Err(STATUS_INVALID_HANDLE);
        }
        let handle = self.alloc_handle();
        self.devices.insert(
            handle,
            D3dkmtDevice {
                handle,
                adapter_handle: adapter,
                process_id,
            },
        );
        Ok(handle)
    }

    /// `D3DKMTDestroyDevice`.
    pub fn destroy_device(&mut self, device: D3dkmtHandle) -> Result<(), u32> {
        if self.devices.remove(&device).is_none() {
            return Err(STATUS_INVALID_HANDLE);
        }
        // Clean up contexts and allocations owned by this device.
        self.contexts.retain(|_, c| c.device_handle != device);
        let removed_allocs: Vec<D3dkmtHandle> = self
            .allocations
            .iter()
            .filter(|(_, a)| a.device_handle == device)
            .map(|(&h, _)| h)
            .collect();
        for h in removed_allocs {
            let _ = self.destroy_allocation(h);
        }
        Ok(())
    }

    /// `D3DKMTCreateContext`.
    pub fn create_context(
        &mut self,
        device: D3dkmtHandle,
        node_ordinal: u32,
        engine_affinity: u32,
    ) -> Result<D3dkmtHandle, u32> {
        if !self.devices.contains_key(&device) {
            return Err(STATUS_INVALID_HANDLE);
        }
        let handle = self.alloc_handle();
        self.contexts.insert(
            handle,
            D3dkmtContext {
                handle,
                device_handle: device,
                node_ordinal,
                engine_affinity,
            },
        );
        Ok(handle)
    }

    /// `D3DKMTDestroyContext`.
    pub fn destroy_context(&mut self, context: D3dkmtHandle) -> Result<(), u32> {
        if self.contexts.remove(&context).is_some() {
            Ok(())
        } else {
            Err(STATUS_INVALID_HANDLE)
        }
    }

    /// `D3DKMTCreateAllocation`.
    /// Returns `(allocation_handle, optional_shared_handle)`.
    pub fn create_allocation(
        &mut self,
        device: D3dkmtHandle,
        desc: AllocationDesc,
    ) -> Result<(D3dkmtHandle, Option<D3dkmtHandle>), u32> {
        if !self.devices.contains_key(&device) {
            return Err(STATUS_INVALID_HANDLE);
        }
        if desc.width == 0 || desc.height == 0 || desc.width > 16384 || desc.height > 16384 {
            return Err(STATUS_INVALID_PARAMETER);
        }
        let stride = desc
            .width
            .checked_mul(desc.format.bytes_per_pixel())
            .ok_or(STATUS_NO_MEMORY)?;
        let byte_len = (stride as usize)
            .checked_mul(desc.height as usize)
            .ok_or(STATUS_NO_MEMORY)?;

        let handle = self.alloc_handle();
        let resource_handle = self.alloc_handle();
        let shared_handle = if desc.shared {
            let sh = self.alloc_handle();
            self.shared_surfaces.insert(sh, handle);
            Some(sh)
        } else {
            None
        };

        let alloc = D3dkmtAllocation {
            handle,
            device_handle: device,
            resource_handle,
            shared_handle,
            width: desc.width,
            height: desc.height,
            stride,
            format: desc.format,
            is_primary: desc.is_primary,
            lock_count: 0,
            generation: 1,
            pixels: vec![0u8; byte_len],
        };
        self.allocations.insert(handle, alloc);

        if desc.is_primary {
            if let Some(src) = self.vidpn.sources.first_mut() {
                src.primary_allocation = Some(handle);
            }
        }
        Ok((handle, shared_handle))
    }

    /// `D3DKMTOpenResource` for shared DWM surfaces.
    /// Resolves a cross-process shared surface handle to its backing allocation handle.
    pub fn open_shared_surface(
        &self,
        device: D3dkmtHandle,
        shared_handle: D3dkmtHandle,
    ) -> Result<D3dkmtHandle, u32> {
        if !self.devices.contains_key(&device) {
            return Err(STATUS_INVALID_HANDLE);
        }
        self.shared_surfaces
            .get(&shared_handle)
            .copied()
            .ok_or(STATUS_INVALID_HANDLE)
    }

    /// `D3DKMTDestroyAllocation`.
    pub fn destroy_allocation(&mut self, alloc: D3dkmtHandle) -> Result<(), u32> {
        let removed = self
            .allocations
            .remove(&alloc)
            .ok_or(STATUS_INVALID_HANDLE)?;
        if let Some(sh) = removed.shared_handle {
            self.shared_surfaces.remove(&sh);
        }
        if let Some(src) = self.vidpn.sources.first_mut() {
            if src.primary_allocation == Some(alloc) {
                src.primary_allocation = None;
            }
        }
        Ok(())
    }

    /// `D3DKMTLock` (read-only view).
    pub fn lock(&mut self, alloc: D3dkmtHandle) -> Result<&[u8], u32> {
        let entry = self
            .allocations
            .get_mut(&alloc)
            .ok_or(STATUS_INVALID_HANDLE)?;
        entry.lock_count += 1;
        Ok(&entry.pixels)
    }

    /// `D3DKMTLock` (mutable CPU write view).
    pub fn lock_mut(&mut self, alloc: D3dkmtHandle) -> Result<&mut [u8], u32> {
        let entry = self
            .allocations
            .get_mut(&alloc)
            .ok_or(STATUS_INVALID_HANDLE)?;
        entry.lock_count += 1;
        entry.generation += 1;
        Ok(&mut entry.pixels)
    }

    /// `D3DKMTUnlock`.
    pub fn unlock(&mut self, alloc: D3dkmtHandle) -> Result<(), u32> {
        let entry = self
            .allocations
            .get_mut(&alloc)
            .ok_or(STATUS_INVALID_HANDLE)?;
        if entry.lock_count == 0 {
            return Err(STATUS_INVALID_PARAMETER);
        }
        entry.lock_count -= 1;
        Ok(())
    }

    pub fn allocation(&self, alloc: D3dkmtHandle) -> Option<&D3dkmtAllocation> {
        self.allocations.get(&alloc)
    }

    /// `D3DKMTPresent`: copies dirty rects (or full surface if `dirty_rects` is empty)
    /// from `source_alloc` into the adapter frontbuffer.
    pub fn present(
        &mut self,
        context: D3dkmtHandle,
        source_alloc: D3dkmtHandle,
        dirty_rects: &[DirtyRect],
    ) -> Result<u64, u32> {
        if !self.contexts.contains_key(&context) {
            return Err(STATUS_INVALID_HANDLE);
        }
        let alloc = self
            .allocations
            .get(&source_alloc)
            .ok_or(STATUS_INVALID_HANDLE)?;

        let mode = self.vidpn.active_mode();
        if self.frontbuffer.len() != mode.byte_size() {
            self.frontbuffer.resize(mode.byte_size(), 0);
        }

        let effective_rects: Vec<DirtyRect> = if dirty_rects.is_empty() {
            vec![DirtyRect::new(0, 0, alloc.width as i32, alloc.height as i32)]
        } else {
            dirty_rects.to_vec()
        };

        let copy_w_limit = alloc.width.min(mode.width);
        let copy_h_limit = alloc.height.min(mode.height);
        let src_stride = alloc.stride as usize;
        let dst_stride = mode.stride as usize;

        for rect in &effective_rects {
            let r = rect.clamp(copy_w_limit, copy_h_limit);
            if r.is_empty() {
                continue;
            }
            let row_bytes = (r.width() as usize) * 4;
            let x_off = (r.left as usize) * 4;
            for y in r.top..r.bottom {
                let yu = y as usize;
                let src_start = yu * src_stride + x_off;
                let dst_start = yu * dst_stride + x_off;
                self.frontbuffer[dst_start..dst_start + row_bytes]
                    .copy_from_slice(&alloc.pixels[src_start..src_start + row_bytes]);
            }
        }

        self.present_count += 1;
        let present_id = self.present_count;
        self.last_present = Some(PresentRecord {
            present_id,
            context_handle: context,
            source_allocation: source_alloc,
            dirty_rects: effective_rects,
            vblank_at_present: self.vblank_count,
        });
        Ok(present_id)
    }

    /// `D3DKMTWaitForVerticalBlankEvent`: instant non-blocking vblank tick for 60Hz pacing.
    pub fn wait_for_vertical_blank_event(
        &mut self,
        adapter: D3dkmtHandle,
        now_us: u64,
    ) -> Result<u64, u32> {
        if adapter != self.adapter_handle {
            return Err(STATUS_INVALID_HANDLE);
        }
        self.vblank_count += 1;
        let refresh = self.vidpn.active_mode().refresh_hz.max(1) as u64;
        let frame_us = 1_000_000 / refresh;
        self.last_vblank_us = now_us.max(self.last_vblank_us.saturating_add(frame_us));
        Ok(self.vblank_count)
    }

    /// Live dynamic display resize: updates VidPN active mode, resizes the frontbuffer,
    /// and resizes the primary allocation if one is bound.
    pub fn set_active_mode(&mut self, width: u32, height: u32) -> Result<DisplayMode, u32> {
        let mode = self.vidpn.set_active_mode(width, height)?;
        self.frontbuffer.resize(mode.byte_size(), 0);
        if let Some(primary_h) = self
            .vidpn
            .sources
            .first()
            .and_then(|s| s.primary_allocation)
        {
            if let Some(alloc) = self.allocations.get_mut(&primary_h) {
                alloc.width = mode.width;
                alloc.height = mode.height;
                alloc.stride = mode.stride;
                alloc.pixels.resize(mode.byte_size(), 0);
                alloc.generation += 1;
            }
        }
        Ok(mode)
    }
}

// ---------------------------------------------------------------------------
// cdd.dll: Canonical Display Driver (GDI-to-WDDM dirty-rect present bridge)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CddFlushStats {
    pub flushed_rects: usize,
    pub copied_pixels: u64,
    pub present_id: u64,
}

/// `cdd.dll` bridge that accepts GDI bitmap writes into a shadow surface,
/// tracks dirty rectangles, and flushes only modified regions to `dxgkrnl.sys`.
#[derive(Debug)]
pub struct CddPresentBridge {
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub device_handle: D3dkmtHandle,
    pub context_handle: D3dkmtHandle,
    pub primary_alloc: D3dkmtHandle,
    pub shared_primary_handle: Option<D3dkmtHandle>,
    pub shadow_surface: Vec<u8>,
    pub dirty_rects: Vec<DirtyRect>,
    pub total_flushes: u64,
}

impl CddPresentBridge {
    /// Initialize `cdd.dll` against an existing `DxgKrnl` instance by creating
    /// a WDDM device, context, and shared primary allocation matching the active mode.
    pub fn attach(dxg: &mut DxgKrnl) -> Result<Self, u32> {
        let mode = dxg.vidpn.active_mode();
        let adapter = dxg.adapter_handle;
        let device_handle = dxg.create_device(adapter, 4)?; // System PID 4
        let context_handle = dxg.create_context(device_handle, 0, 1)?;
        let (primary_alloc, shared_primary_handle) =
            dxg.create_allocation(device_handle, AllocationDesc::primary(mode.width, mode.height))?;

        Ok(Self {
            width: mode.width,
            height: mode.height,
            stride: mode.stride,
            device_handle,
            context_handle,
            primary_alloc,
            shared_primary_handle,
            shadow_surface: vec![0u8; mode.byte_size()],
            dirty_rects: Vec::new(),
            total_flushes: 0,
        })
    }

    /// Record a dirty GDI region without copying pixels yet.
    pub fn mark_dirty(&mut self, rect: DirtyRect) {
        let clamped = rect.clamp(self.width, self.height);
        if clamped.is_empty() {
            return;
        }
        // Coalesce if too many tiny rects accumulate.
        if self.dirty_rects.len() >= 64 {
            let mut merged = clamped;
            for r in self.dirty_rects.drain(..) {
                merged = merged.union(r);
            }
            self.dirty_rects.push(merged);
        } else {
            self.dirty_rects.push(clamped);
        }
    }

    /// Blit a BGRA32 GDI rectangle into the CDD shadow surface and mark it dirty.
    pub fn blit_gdi_rect(&mut self, x: i32, y: i32, w: u32, h: u32, src_bgra: &[u8]) -> bool {
        if w == 0 || h == 0 {
            return false;
        }
        let expected = (w as usize) * (h as usize) * 4;
        if src_bgra.len() < expected {
            return false;
        }
        let rect = DirtyRect::from_xywh(x, y, w as i32, h as i32).clamp(self.width, self.height);
        if rect.is_empty() {
            return false;
        }

        let dst_stride = self.stride as usize;
        let src_stride = (w as usize) * 4;
        let src_x_skip = (rect.left - x).max(0) as usize;
        let src_y_skip = (rect.top - y).max(0) as usize;
        let copy_bytes = (rect.width() as usize) * 4;

        for row in 0..(rect.height() as usize) {
            let dst_y = (rect.top as usize) + row;
            let src_y = src_y_skip + row;
            let dst_off = dst_y * dst_stride + (rect.left as usize) * 4;
            let src_off = src_y * src_stride + src_x_skip * 4;
            self.shadow_surface[dst_off..dst_off + copy_bytes]
                .copy_from_slice(&src_bgra[src_off..src_off + copy_bytes]);
        }
        self.mark_dirty(rect);
        true
    }

    /// Flush all pending GDI dirty rects to the WDDM primary allocation and call `D3DKMTPresent`.
    pub fn flush_to_wddm(&mut self, dxg: &mut DxgKrnl) -> Result<Option<CddFlushStats>, u32> {
        if self.dirty_rects.is_empty() {
            return Ok(None);
        }
        let rects = std::mem::take(&mut self.dirty_rects);
        let mut copied_pixels = 0u64;
        let stride = self.stride as usize;

        {
            let primary_pixels = dxg.lock_mut(self.primary_alloc)?;
            for r in &rects {
                let c = r.clamp(self.width, self.height);
                if c.is_empty() {
                    continue;
                }
                let row_bytes = (c.width() as usize) * 4;
                let x_off = (c.left as usize) * 4;
                for y in c.top..c.bottom {
                    let off = (y as usize) * stride + x_off;
                    if off + row_bytes <= primary_pixels.len()
                        && off + row_bytes <= self.shadow_surface.len()
                    {
                        primary_pixels[off..off + row_bytes]
                            .copy_from_slice(&self.shadow_surface[off..off + row_bytes]);
                    }
                }
                copied_pixels += (c.width() as u64) * (c.height() as u64);
            }
        }
        dxg.unlock(self.primary_alloc)?;

        let present_id = dxg.present(self.context_handle, self.primary_alloc, &rects)?;
        self.total_flushes += 1;

        Ok(Some(CddFlushStats {
            flushed_rects: rects.len(),
            copied_pixels,
            present_id,
        }))
    }

    /// Resize the CDD shadow surface in sync with a live WDDM mode change.
    pub fn resize(&mut self, dxg: &mut DxgKrnl, width: u32, height: u32) -> Result<DisplayMode, u32> {
        let mode = dxg.set_active_mode(width, height)?;
        self.width = mode.width;
        self.height = mode.height;
        self.stride = mode.stride;
        self.shadow_surface.resize(mode.byte_size(), 0);
        self.dirty_rects.clear();
        self.mark_dirty(DirtyRect::new(0, 0, width as i32, height as i32));
        Ok(mode)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edid_and_standard_modes_enumerate_instantly() {
        let dxg = DxgKrnl::new(1024, 768);
        let modes = dxg.vidpn.enumerate_modes();
        assert_eq!(modes.len(), 7);
        assert!(modes.iter().any(|m| m.width == 640 && m.height == 480 && m.bpp == 32 && m.refresh_hz == 60));
        assert!(modes.iter().any(|m| m.width == 1920 && m.height == 1080 && m.bpp == 32 && m.refresh_hz == 60));
        assert!(validate_edid_128(&dxg.vidpn.targets[0].edid));
    }

    #[test]
    fn live_dynamic_resize_updates_vidpn_edid_and_frontbuffer() {
        let mut dxg = DxgKrnl::new(1024, 768);
        let mode = dxg.set_active_mode(1920, 1080).unwrap();
        assert_eq!(mode.width, 1920);
        assert_eq!(mode.height, 1080);
        assert_eq!(dxg.frontbuffer.len(), 1920 * 1080 * 4);
        assert!(validate_edid_128(&dxg.vidpn.targets[0].edid));

        // Custom non-standard resolution also works dynamically.
        let custom = dxg.set_active_mode(1440, 900).unwrap();
        assert_eq!(custom.width, 1440);
        assert_eq!(custom.height, 900);
        assert_eq!(dxg.vidpn.enumerate_modes().len(), 8);
        assert!(dxg.set_active_mode(100, 100).is_err());
    }

    #[test]
    fn d3dkmt_lifecycle_shared_dwm_surface_and_vblank() {
        let mut dxg = DxgKrnl::new(800, 600);
        let adapter = dxg.open_adapter_from_luid(AdapterLuid::PRIMARY).unwrap();
        let app_dev = dxg.create_device(adapter, 1200).unwrap();
        let dwm_dev = dxg.create_device(adapter, 500).unwrap();
        let ctx = dxg.create_context(app_dev, 0, 1).unwrap();

        let (alloc_h, shared_h) = dxg
            .create_allocation(app_dev, AllocationDesc::surface(64, 64, true))
            .unwrap();
        let shared_h = shared_h.expect("shared DWM surface handle");

        // DWM opens the app's shared surface handle.
        let opened = dxg.open_shared_surface(dwm_dev, shared_h).unwrap();
        assert_eq!(opened, alloc_h);

        // Lock, write a pixel, unlock, present.
        {
            let buf = dxg.lock_mut(alloc_h).unwrap();
            buf[0..4].copy_from_slice(&[0x11, 0x22, 0x33, 0xFF]);
        }
        dxg.unlock(alloc_h).unwrap();

        let vb1 = dxg.wait_for_vertical_blank_event(adapter, 16_666).unwrap();
        assert_eq!(vb1, 1);

        let pid = dxg
            .present(ctx, alloc_h, &[DirtyRect::new(0, 0, 1, 1)])
            .unwrap();
        assert_eq!(pid, 1);
        assert_eq!(&dxg.frontbuffer[0..4], &[0x11, 0x22, 0x33, 0xFF]);
    }

    #[test]
    fn cdd_dirty_rect_bridge_flushes_gdi_pixels_to_frontbuffer() {
        let mut dxg = DxgKrnl::new(640, 480);
        let mut cdd = CddPresentBridge::attach(&mut dxg).unwrap();

        // Write a 2x2 red block at (10, 20) in BGRA32.
        let red_2x2 = [
            0x00, 0x00, 0xFF, 0xFF, 0x00, 0x00, 0xFF, 0xFF,
            0x00, 0x00, 0xFF, 0xFF, 0x00, 0x00, 0xFF, 0xFF,
        ];
        assert!(cdd.blit_gdi_rect(10, 20, 2, 2, &red_2x2));

        let stats = cdd.flush_to_wddm(&mut dxg).unwrap().unwrap();
        assert_eq!(stats.flushed_rects, 1);
        assert_eq!(stats.copied_pixels, 4);
        assert_eq!(stats.present_id, 1);

        let off = (20 * 640 + 10) * 4;
        assert_eq!(&dxg.frontbuffer[off..off + 4], &[0x00, 0x00, 0xFF, 0xFF]);
        // Pixel outside dirty rect remains untouched.
        assert_eq!(&dxg.frontbuffer[0..4], &[0, 0, 0, 0]);

        // Live resize through CDD updates both CDD and dxgkrnl.
        cdd.resize(&mut dxg, 1280, 720).unwrap();
        assert_eq!(cdd.width, 1280);
        assert_eq!(cdd.height, 720);
        assert_eq!(dxg.frontbuffer.len(), 1280 * 720 * 4);
    }
}
