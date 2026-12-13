//! `dcomp.dll` (`DCompositionCreateDevice`, `DCompositionCreateDevice2`,
//! `DCompositionCreateDevice3`, visual tree, transform/clip/opacity, `Commit`,
//! VSync frame statistics) and `dxva2.dll` (`DXVA2CreateDirect3DDeviceManager9`,
//! `DXVA2CreateVideoService`, hardware H.264/HEVC/VP9 decode profile
//! negotiation, monitor brightness/DDC-CI).

use std::collections::BTreeMap;

pub const DCOMP_S_OK: i32 = 0;
pub const DCOMP_E_INVALIDARG: i32 = -2147024809; // 0x80070057
pub const DCOMP_E_NOTFOUND: i32 = -2147023728; // 0x80070490
pub const DCOMP_E_DEVICE_LOST: i32 = -2005270523; // 0x887A0005

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DCompDeviceVersion {
    V1,
    V2,
    V3,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DCompRectF {
    pub left: f32,
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
}

impl DCompRectF {
    pub fn new(left: f32, top: f32, right: f32, bottom: f32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub fn intersect(self, other: Self) -> Self {
        let left = self.left.max(other.left);
        let top = self.top.max(other.top);
        let right = self.right.min(other.right).max(left);
        let bottom = self.bottom.min(other.bottom).max(top);
        Self {
            left,
            top,
            right,
            bottom,
        }
    }
}

/// 2D affine 3x2 row-major matrix:
/// [m11 m12]
/// [m21 m22]
/// [m31 m32] (translation)
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DCompMatrix3x2 {
    pub m11: f32,
    pub m12: f32,
    pub m21: f32,
    pub m22: f32,
    pub m31: f32,
    pub m32: f32,
}

impl Default for DCompMatrix3x2 {
    fn default() -> Self {
        Self::identity()
    }
}

impl DCompMatrix3x2 {
    pub fn identity() -> Self {
        Self {
            m11: 1.0,
            m12: 0.0,
            m21: 0.0,
            m22: 1.0,
            m31: 0.0,
            m32: 0.0,
        }
    }

    pub fn translation(tx: f32, ty: f32) -> Self {
        Self {
            m11: 1.0,
            m12: 0.0,
            m21: 0.0,
            m22: 1.0,
            m31: tx,
            m32: ty,
        }
    }

    pub fn scale(sx: f32, sy: f32) -> Self {
        Self {
            m11: sx,
            m12: 0.0,
            m21: 0.0,
            m22: sy,
            m31: 0.0,
            m32: 0.0,
        }
    }

    pub fn mul(self, rhs: Self) -> Self {
        Self {
            m11: self.m11 * rhs.m11 + self.m12 * rhs.m21,
            m12: self.m11 * rhs.m12 + self.m12 * rhs.m22,
            m21: self.m21 * rhs.m11 + self.m22 * rhs.m21,
            m22: self.m21 * rhs.m12 + self.m22 * rhs.m22,
            m31: self.m31 * rhs.m11 + self.m32 * rhs.m21 + rhs.m31,
            m32: self.m31 * rhs.m12 + self.m32 * rhs.m22 + rhs.m32,
        }
    }

    pub fn transform_point(self, x: f32, y: f32) -> (f32, f32) {
        (
            x * self.m11 + y * self.m21 + self.m31,
            x * self.m12 + y * self.m22 + self.m32,
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DCompInterpolationMode {
    FastLinear,
    NearestNeighbor,
    Linear,
    Inherent,
}

#[derive(Debug, Clone)]
pub struct DCompVisual {
    pub id: u64,
    pub parent: Option<u64>,
    pub children: Vec<u64>,
    pub offset_x: f32,
    pub offset_y: f32,
    pub transform: DCompMatrix3x2,
    pub clip: Option<DCompRectF>,
    pub opacity: f32,
    pub interpolation_mode: DCompInterpolationMode,
    pub content_surface: Option<u64>,
}

impl DCompVisual {
    pub fn new(id: u64) -> Self {
        Self {
            id,
            parent: None,
            children: Vec::new(),
            offset_x: 0.0,
            offset_y: 0.0,
            transform: DCompMatrix3x2::identity(),
            clip: None,
            opacity: 1.0,
            interpolation_mode: DCompInterpolationMode::Inherent,
            content_surface: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct DCompTarget {
    pub id: u64,
    pub hwnd: u64,
    pub topmost: bool,
    pub root_visual: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct DCompSurface {
    pub id: u64,
    pub width: u32,
    pub height: u32,
    pub dxgi_format: u32,
    pub alpha_premultiplied: bool,
    pub in_draw: bool,
    pub dirty_rect: Option<DCompRectF>,
    pub pixels: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DCompFrameStatistics {
    pub last_frame_time: i64,
    pub current_composition_rate_num: u32,
    pub current_composition_rate_den: u32,
    pub current_time: i64,
    pub time_frequency: i64,
    pub next_estimated_frame_time: i64,
    pub commit_count: u64,
    pub vsync_count: u64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DCompComputedVisualState {
    pub world_transform: DCompMatrix3x2,
    pub effective_opacity: f32,
    pub effective_clip: Option<DCompRectF>,
}

#[derive(Debug, Clone)]
pub struct DCompDevice {
    pub id: u64,
    pub version: DCompDeviceVersion,
    pub dxgi_device_id: u64,
    pub targets: BTreeMap<u64, DCompTarget>,
    pub visuals: BTreeMap<u64, DCompVisual>,
    pub surfaces: BTreeMap<u64, DCompSurface>,
    pub pending_dirty: bool,
    pub stats: DCompFrameStatistics,
    next_obj_id: u64,
}

impl DCompDevice {
    pub fn new(id: u64, version: DCompDeviceVersion, dxgi_device_id: u64) -> Self {
        let freq = 10_000_000i64; // 10 MHz QPC
        let frame_step = freq / 60;
        Self {
            id,
            version,
            dxgi_device_id,
            targets: BTreeMap::new(),
            visuals: BTreeMap::new(),
            surfaces: BTreeMap::new(),
            pending_dirty: false,
            stats: DCompFrameStatistics {
                last_frame_time: 0,
                current_composition_rate_num: 60,
                current_composition_rate_den: 1,
                current_time: 0,
                time_frequency: freq,
                next_estimated_frame_time: frame_step,
                commit_count: 0,
                vsync_count: 0,
            },
            next_obj_id: 1,
        }
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_obj_id;
        self.next_obj_id += 1;
        id
    }

    pub fn create_target_for_hwnd(&mut self, hwnd: u64, topmost: bool) -> u64 {
        let id = self.alloc_id();
        self.targets.insert(
            id,
            DCompTarget {
                id,
                hwnd,
                topmost,
                root_visual: None,
            },
        );
        self.pending_dirty = true;
        id
    }

    pub fn set_target_root(&mut self, target_id: u64, visual_id: u64) -> Result<(), i32> {
        if !self.visuals.contains_key(&visual_id) {
            return Err(DCOMP_E_NOTFOUND);
        }
        let target = self.targets.get_mut(&target_id).ok_or(DCOMP_E_NOTFOUND)?;
        target.root_visual = Some(visual_id);
        self.pending_dirty = true;
        Ok(())
    }

    pub fn create_visual(&mut self) -> u64 {
        let id = self.alloc_id();
        self.visuals.insert(id, DCompVisual::new(id));
        self.pending_dirty = true;
        id
    }

    pub fn add_visual_child(&mut self, parent_id: u64, child_id: u64) -> Result<(), i32> {
        if parent_id == child_id
            || !self.visuals.contains_key(&parent_id)
            || !self.visuals.contains_key(&child_id)
        {
            return Err(DCOMP_E_INVALIDARG);
        }
        // Detach from previous parent if any.
        if let Some(old_parent) = self.visuals.get(&child_id).and_then(|v| v.parent) {
            if let Some(p) = self.visuals.get_mut(&old_parent) {
                p.children.retain(|&c| c != child_id);
            }
        }
        if let Some(c) = self.visuals.get_mut(&child_id) {
            c.parent = Some(parent_id);
        }
        if let Some(p) = self.visuals.get_mut(&parent_id) {
            if !p.children.contains(&child_id) {
                p.children.push(child_id);
            }
        }
        self.pending_dirty = true;
        Ok(())
    }

    pub fn remove_visual_child(&mut self, parent_id: u64, child_id: u64) -> Result<(), i32> {
        let p = self.visuals.get_mut(&parent_id).ok_or(DCOMP_E_NOTFOUND)?;
        let before = p.children.len();
        p.children.retain(|&c| c != child_id);
        if p.children.len() == before {
            return Err(DCOMP_E_NOTFOUND);
        }
        if let Some(c) = self.visuals.get_mut(&child_id) {
            c.parent = None;
        }
        self.pending_dirty = true;
        Ok(())
    }

    pub fn set_visual_offset(&mut self, visual_id: u64, x: f32, y: f32) -> Result<(), i32> {
        let v = self.visuals.get_mut(&visual_id).ok_or(DCOMP_E_NOTFOUND)?;
        v.offset_x = x;
        v.offset_y = y;
        self.pending_dirty = true;
        Ok(())
    }

    pub fn set_visual_transform(
        &mut self,
        visual_id: u64,
        matrix: DCompMatrix3x2,
    ) -> Result<(), i32> {
        let v = self.visuals.get_mut(&visual_id).ok_or(DCOMP_E_NOTFOUND)?;
        v.transform = matrix;
        self.pending_dirty = true;
        Ok(())
    }

    pub fn set_visual_clip(&mut self, visual_id: u64, clip: Option<DCompRectF>) -> Result<(), i32> {
        let v = self.visuals.get_mut(&visual_id).ok_or(DCOMP_E_NOTFOUND)?;
        v.clip = clip;
        self.pending_dirty = true;
        Ok(())
    }

    pub fn set_visual_opacity(&mut self, visual_id: u64, opacity: f32) -> Result<(), i32> {
        if !(0.0..=1.0).contains(&opacity) {
            return Err(DCOMP_E_INVALIDARG);
        }
        let v = self.visuals.get_mut(&visual_id).ok_or(DCOMP_E_NOTFOUND)?;
        v.opacity = opacity;
        self.pending_dirty = true;
        Ok(())
    }

    pub fn set_visual_content(&mut self, visual_id: u64, surface_id: Option<u64>) -> Result<(), i32> {
        if let Some(sid) = surface_id {
            if !self.surfaces.contains_key(&sid) {
                return Err(DCOMP_E_NOTFOUND);
            }
        }
        let v = self.visuals.get_mut(&visual_id).ok_or(DCOMP_E_NOTFOUND)?;
        v.content_surface = surface_id;
        self.pending_dirty = true;
        Ok(())
    }

    pub fn create_surface(
        &mut self,
        width: u32,
        height: u32,
        dxgi_format: u32,
        alpha_premultiplied: bool,
    ) -> Result<u64, i32> {
        if width == 0 || height == 0 {
            return Err(DCOMP_E_INVALIDARG);
        }
        let id = self.alloc_id();
        let byte_len = (width as usize) * (height as usize) * 4;
        self.surfaces.insert(
            id,
            DCompSurface {
                id,
                width,
                height,
                dxgi_format,
                alpha_premultiplied,
                in_draw: false,
                dirty_rect: None,
                pixels: vec![0u8; byte_len],
            },
        );
        self.pending_dirty = true;
        Ok(id)
    }

    pub fn surface_begin_draw(
        &mut self,
        surface_id: u64,
        update_rect: Option<DCompRectF>,
    ) -> Result<(), i32> {
        let surf = self.surfaces.get_mut(&surface_id).ok_or(DCOMP_E_NOTFOUND)?;
        if surf.in_draw {
            return Err(DCOMP_E_INVALIDARG);
        }
        surf.in_draw = true;
        surf.dirty_rect = update_rect.or(Some(DCompRectF::new(
            0.0,
            0.0,
            surf.width as f32,
            surf.height as f32,
        )));
        Ok(())
    }

    pub fn surface_end_draw(&mut self, surface_id: u64, pixels: Option<&[u8]>) -> Result<(), i32> {
        let surf = self.surfaces.get_mut(&surface_id).ok_or(DCOMP_E_NOTFOUND)?;
        if !surf.in_draw {
            return Err(DCOMP_E_INVALIDARG);
        }
        if let Some(src) = pixels {
            if src.len() != surf.pixels.len() {
                return Err(DCOMP_E_INVALIDARG);
            }
            surf.pixels.copy_from_slice(src);
        }
        surf.in_draw = false;
        self.pending_dirty = true;
        Ok(())
    }

    pub fn commit(&mut self) -> i32 {
        self.pending_dirty = false;
        self.stats.commit_count += 1;
        DCOMP_S_OK
    }

    pub fn advance_vsync(&mut self, frames: u64) {
        let step = (self.stats.time_frequency * self.stats.current_composition_rate_den as i64)
            / (self.stats.current_composition_rate_num.max(1) as i64);
        self.stats.vsync_count += frames;
        self.stats.last_frame_time = self.stats.current_time + step * (frames as i64);
        self.stats.current_time = self.stats.last_frame_time;
        self.stats.next_estimated_frame_time = self.stats.last_frame_time + step;
    }

    pub fn get_frame_statistics(&self) -> DCompFrameStatistics {
        self.stats
    }

    /// Walks from the root to `visual_id` to compute world transform, opacity, and clip.
    pub fn compute_visual_state(&self, visual_id: u64) -> Result<DCompComputedVisualState, i32> {
        let mut chain = Vec::new();
        let mut cur = Some(visual_id);
        while let Some(id) = cur {
            let v = self.visuals.get(&id).ok_or(DCOMP_E_NOTFOUND)?;
            chain.push(v);
            cur = v.parent;
            if chain.len() > self.visuals.len() {
                return Err(DCOMP_E_INVALIDARG);
            }
        }
        chain.reverse();

        let mut world = DCompMatrix3x2::identity();
        let mut opacity = 1.0f32;
        let mut clip: Option<DCompRectF> = None;
        for v in chain {
            let local = v
                .transform
                .mul(DCompMatrix3x2::translation(v.offset_x, v.offset_y));
            world = local.mul(world);
            opacity *= v.opacity;
            if let Some(c) = v.clip {
                clip = Some(match clip {
                    Some(prev) => prev.intersect(c),
                    None => c,
                });
            }
        }
        Ok(DCompComputedVisualState {
            world_transform: world,
            effective_opacity: opacity,
            effective_clip: clip,
        })
    }
}

#[derive(Debug, Clone, Default)]
pub struct DCompState {
    devices: BTreeMap<u64, DCompDevice>,
    next_device_id: u64,
}

impl DCompState {
    pub fn new() -> Self {
        Self {
            devices: BTreeMap::new(),
            next_device_id: 1,
        }
    }

    fn create_device_internal(&mut self, version: DCompDeviceVersion, dxgi_device_id: u64) -> u64 {
        let id = self.next_device_id;
        self.next_device_id += 1;
        self.devices
            .insert(id, DCompDevice::new(id, version, dxgi_device_id));
        id
    }

    pub fn dcomposition_create_device(&mut self, dxgi_device_id: u64) -> u64 {
        self.create_device_internal(DCompDeviceVersion::V1, dxgi_device_id)
    }

    pub fn dcomposition_create_device2(&mut self, rendering_device_id: u64) -> u64 {
        self.create_device_internal(DCompDeviceVersion::V2, rendering_device_id)
    }

    pub fn dcomposition_create_device3(&mut self, rendering_device_id: u64) -> u64 {
        self.create_device_internal(DCompDeviceVersion::V3, rendering_device_id)
    }

    pub fn device(&self, id: u64) -> Option<&DCompDevice> {
        self.devices.get(&id)
    }

    pub fn device_mut(&mut self, id: u64) -> Option<&mut DCompDevice> {
        self.devices.get_mut(&id)
    }
}

// ---------------------------------------------------------------------------
// dxva2.dll: Direct3DDeviceManager9, VideoService (H.264/HEVC/VP9), DDC-CI
// ---------------------------------------------------------------------------

pub const DXVA2_S_OK: i32 = 0;
pub const DXVA2_E_INVALIDARG: i32 = -2147024809; // 0x80070057
pub const DXVA2_E_NEW_VIDEO_DEVICE: i32 = -1069547514; // 0xC0400006
pub const DXVA2_E_NOT_INITIALIZED: i32 = -1069547519; // 0xC0400001
pub const DXVA2_E_VIDEO_DEVICE_LOCKED: i32 = -1069547516; // 0xC0400004

// Hardware video decode profile GUIDs.
pub const DXVA2_MODE_H264_E: &str = "1B81BE68-A0C7-11D3-B984-00C04F2E73C5";
pub const DXVA2_MODE_HEVC_VLD_MAIN: &str = "5B11D51B-2F4C-4452-BCC3-09F2A1160CC0";
pub const DXVA2_MODE_HEVC_VLD_MAIN10: &str = "107AF0E0-EF1A-4D19-ABA8-67A163073D13";
pub const DXVA2_MODE_VP9_VLD_PROFILE0: &str = "463707F8-A1D0-4585-876D-83AA6D60B89E";
pub const DXVA2_MODE_VP9_VLD_10BIT_PROFILE2: &str = "A4C749EF-6ECF-48AA-8448-50A7A1165FF7";

// VCP codes (MCCS / DDC-CI).
pub const VCP_BRIGHTNESS: u8 = 0x10;
pub const VCP_CONTRAST: u8 = 0x12;
pub const VCP_RED_GAIN: u8 = 0x16;
pub const VCP_GREEN_GAIN: u8 = 0x18;
pub const VCP_BLUE_GAIN: u8 = 0x1A;
pub const VCP_INPUT_SOURCE: u8 = 0x60;
pub const VCP_POWER_MODE: u8 = 0xD6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dxva2SurfaceFormat {
    Nv12,
    P010,
    Yuy2,
    Ayuv,
    X8R8G8B8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Dxva2VideoDesc {
    pub sample_width: u32,
    pub sample_height: u32,
    pub format: Dxva2SurfaceFormat,
    pub frame_rate_num: u32,
    pub frame_rate_den: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dxva2ConfigPictureDecode {
    pub guid_config_bitstream_encryption: String,
    pub config_bitstream_raw: u16,
    pub config_mb_control_raster_order: u16,
    pub config_resid_diff_host: u16,
    pub config_spatial_resid8: u16,
    pub config_decode_host_mode: u16,
}

#[derive(Debug, Clone)]
pub struct Dxva2VideoDecoder {
    pub id: u64,
    pub profile_guid: String,
    pub desc: Dxva2VideoDesc,
    pub frames_decoded: u64,
    pub bytes_submitted: u64,
    pub in_frame: bool,
}

impl Dxva2VideoDecoder {
    pub fn begin_frame(&mut self) -> i32 {
        self.in_frame = true;
        DXVA2_S_OK
    }

    pub fn execute(&mut self, bitstream_bytes: usize) -> i32 {
        if !self.in_frame {
            return DXVA2_E_INVALIDARG;
        }
        self.bytes_submitted += bitstream_bytes as u64;
        DXVA2_S_OK
    }

    pub fn end_frame(&mut self) -> i32 {
        if !self.in_frame {
            return DXVA2_E_INVALIDARG;
        }
        self.in_frame = false;
        self.frames_decoded += 1;
        DXVA2_S_OK
    }
}

#[derive(Debug, Clone)]
pub struct Dxva2DeviceManager9 {
    pub reset_token: u32,
    pub d3d9_device_id: Option<u64>,
    pub open_handles: BTreeMap<u64, u32>, // handle -> token when opened
    pub locked_by: Option<u64>,
    next_handle: u64,
}

impl Dxva2DeviceManager9 {
    pub fn new(reset_token: u32) -> Self {
        Self {
            reset_token,
            d3d9_device_id: None,
            open_handles: BTreeMap::new(),
            locked_by: None,
            next_handle: 1,
        }
    }

    pub fn reset_device(&mut self, d3d9_device_id: u64, token: u32) -> i32 {
        if token != self.reset_token {
            return DXVA2_E_INVALIDARG;
        }
        self.d3d9_device_id = Some(d3d9_device_id);
        self.reset_token = self.reset_token.wrapping_add(1).max(1);
        DXVA2_S_OK
    }

    pub fn open_device_handle(&mut self) -> Result<u64, i32> {
        if self.d3d9_device_id.is_none() {
            return Err(DXVA2_E_NOT_INITIALIZED);
        }
        let h = self.next_handle;
        self.next_handle += 1;
        self.open_handles.insert(h, self.reset_token);
        Ok(h)
    }

    pub fn close_device_handle(&mut self, handle: u64) -> i32 {
        if self.locked_by == Some(handle) {
            self.locked_by = None;
        }
        if self.open_handles.remove(&handle).is_some() {
            DXVA2_S_OK
        } else {
            DXVA2_E_INVALIDARG
        }
    }

    pub fn test_device(&self, handle: u64) -> i32 {
        match self.open_handles.get(&handle) {
            Some(&tok) if tok == self.reset_token => DXVA2_S_OK,
            Some(_) => DXVA2_E_NEW_VIDEO_DEVICE,
            None => DXVA2_E_INVALIDARG,
        }
    }

    pub fn lock_device(&mut self, handle: u64) -> Result<u64, i32> {
        let status = self.test_device(handle);
        if status != DXVA2_S_OK {
            return Err(status);
        }
        if self.locked_by.is_some() && self.locked_by != Some(handle) {
            return Err(DXVA2_E_VIDEO_DEVICE_LOCKED);
        }
        self.locked_by = Some(handle);
        self.d3d9_device_id.ok_or(DXVA2_E_NOT_INITIALIZED)
    }

    pub fn unlock_device(&mut self, handle: u64) -> i32 {
        if self.locked_by == Some(handle) {
            self.locked_by = None;
            DXVA2_S_OK
        } else {
            DXVA2_E_INVALIDARG
        }
    }
}

#[derive(Debug, Clone)]
pub struct Dxva2VideoService {
    pub d3d9_device_id: u64,
    pub supported_profiles: Vec<String>,
    pub decoders: BTreeMap<u64, Dxva2VideoDecoder>,
    next_decoder_id: u64,
}

impl Dxva2VideoService {
    pub fn new(d3d9_device_id: u64) -> Self {
        Self {
            d3d9_device_id,
            supported_profiles: vec![
                DXVA2_MODE_H264_E.to_string(),
                DXVA2_MODE_HEVC_VLD_MAIN.to_string(),
                DXVA2_MODE_HEVC_VLD_MAIN10.to_string(),
                DXVA2_MODE_VP9_VLD_PROFILE0.to_string(),
                DXVA2_MODE_VP9_VLD_10BIT_PROFILE2.to_string(),
            ],
            decoders: BTreeMap::new(),
            next_decoder_id: 1,
        }
    }

    pub fn get_decoder_device_guids(&self) -> &[String] {
        &self.supported_profiles
    }

    pub fn get_decoder_render_targets(&self, profile_guid: &str) -> Result<Vec<Dxva2SurfaceFormat>, i32> {
        if !self.supported_profiles.iter().any(|g| g.eq_ignore_ascii_case(profile_guid)) {
            return Err(DXVA2_E_INVALIDARG);
        }
        if profile_guid.eq_ignore_ascii_case(DXVA2_MODE_HEVC_VLD_MAIN10)
            || profile_guid.eq_ignore_ascii_case(DXVA2_MODE_VP9_VLD_10BIT_PROFILE2)
        {
            Ok(vec![Dxva2SurfaceFormat::P010, Dxva2SurfaceFormat::Nv12])
        } else {
            Ok(vec![Dxva2SurfaceFormat::Nv12, Dxva2SurfaceFormat::Yuy2])
        }
    }

    pub fn get_decoder_configurations(
        &self,
        profile_guid: &str,
        _desc: &Dxva2VideoDesc,
    ) -> Result<Vec<Dxva2ConfigPictureDecode>, i32> {
        if !self.supported_profiles.iter().any(|g| g.eq_ignore_ascii_case(profile_guid)) {
            return Err(DXVA2_E_INVALIDARG);
        }
        Ok(vec![Dxva2ConfigPictureDecode {
            guid_config_bitstream_encryption: "00000000-0000-0000-0000-000000000000".to_string(),
            config_bitstream_raw: 2,
            config_mb_control_raster_order: 1,
            config_resid_diff_host: 0,
            config_spatial_resid8: 0,
            config_decode_host_mode: 0,
        }])
    }

    pub fn create_video_decoder(
        &mut self,
        profile_guid: &str,
        desc: Dxva2VideoDesc,
    ) -> Result<u64, i32> {
        let targets = self.get_decoder_render_targets(profile_guid)?;
        if !targets.contains(&desc.format) || desc.sample_width == 0 || desc.sample_height == 0 {
            return Err(DXVA2_E_INVALIDARG);
        }
        let id = self.next_decoder_id;
        self.next_decoder_id += 1;
        self.decoders.insert(
            id,
            Dxva2VideoDecoder {
                id,
                profile_guid: profile_guid.to_ascii_uppercase(),
                desc,
                frames_decoded: 0,
                bytes_submitted: 0,
                in_frame: false,
            },
        );
        Ok(id)
    }

    pub fn decoder_mut(&mut self, id: u64) -> Option<&mut Dxva2VideoDecoder> {
        self.decoders.get_mut(&id)
    }
}

#[derive(Debug, Clone)]
pub struct PhysicalMonitor {
    pub handle: u64,
    pub hmonitor: u64,
    pub description: String,
    pub min_brightness: u32,
    pub cur_brightness: u32,
    pub max_brightness: u32,
    pub min_contrast: u32,
    pub cur_contrast: u32,
    pub max_contrast: u32,
    pub vcp_features: BTreeMap<u8, (u32, u32)>, // code -> (current, max)
    pub saved_settings_count: u32,
}

impl PhysicalMonitor {
    pub fn new(handle: u64, hmonitor: u64, description: &str) -> Self {
        let mut vcp = BTreeMap::new();
        vcp.insert(VCP_BRIGHTNESS, (75, 100));
        vcp.insert(VCP_CONTRAST, (50, 100));
        vcp.insert(VCP_RED_GAIN, (100, 100));
        vcp.insert(VCP_GREEN_GAIN, (100, 100));
        vcp.insert(VCP_BLUE_GAIN, (100, 100));
        vcp.insert(VCP_INPUT_SOURCE, (15, 255)); // DisplayPort-1
        vcp.insert(VCP_POWER_MODE, (1, 5)); // On
        Self {
            handle,
            hmonitor,
            description: description.to_string(),
            min_brightness: 0,
            cur_brightness: 75,
            max_brightness: 100,
            min_contrast: 0,
            cur_contrast: 50,
            max_contrast: 100,
            vcp_features: vcp,
            saved_settings_count: 0,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Dxva2State {
    pub device_managers: BTreeMap<u64, Dxva2DeviceManager9>,
    pub video_services: BTreeMap<u64, Dxva2VideoService>,
    pub monitors: BTreeMap<u64, PhysicalMonitor>,
    next_id: u64,
}

impl Default for Dxva2State {
    fn default() -> Self {
        Self::new()
    }
}

impl Dxva2State {
    pub fn new() -> Self {
        let mut monitors = BTreeMap::new();
        monitors.insert(1, PhysicalMonitor::new(1, 0x0001_0001, "Generic PnP Monitor (DDC/CI)"));
        Self {
            device_managers: BTreeMap::new(),
            video_services: BTreeMap::new(),
            monitors,
            next_id: 2,
        }
    }

    pub fn dxva2_create_direct3d_device_manager9(&mut self) -> (u64, u32) {
        let id = self.next_id;
        self.next_id += 1;
        let token = (id as u32).wrapping_mul(0x9E37_79B9).max(1);
        self.device_managers
            .insert(id, Dxva2DeviceManager9::new(token));
        (id, token)
    }

    pub fn dxva2_create_video_service(&mut self, d3d9_device_id: u64) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.video_services
            .insert(id, Dxva2VideoService::new(d3d9_device_id));
        id
    }

    pub fn get_physical_monitors_from_hmonitor(&self, hmonitor: u64) -> Vec<u64> {
        self.monitors
            .values()
            .filter(|m| m.hmonitor == hmonitor)
            .map(|m| m.handle)
            .collect()
    }

    pub fn get_monitor_brightness(&self, monitor_handle: u64) -> Result<(u32, u32, u32), i32> {
        let m = self.monitors.get(&monitor_handle).ok_or(DXVA2_E_INVALIDARG)?;
        Ok((m.min_brightness, m.cur_brightness, m.max_brightness))
    }

    pub fn set_monitor_brightness(&mut self, monitor_handle: u64, value: u32) -> i32 {
        let Some(m) = self.monitors.get_mut(&monitor_handle) else {
            return DXVA2_E_INVALIDARG;
        };
        if value < m.min_brightness || value > m.max_brightness {
            return DXVA2_E_INVALIDARG;
        }
        m.cur_brightness = value;
        m.vcp_features.insert(VCP_BRIGHTNESS, (value, m.max_brightness));
        DXVA2_S_OK
    }

    pub fn get_monitor_contrast(&self, monitor_handle: u64) -> Result<(u32, u32, u32), i32> {
        let m = self.monitors.get(&monitor_handle).ok_or(DXVA2_E_INVALIDARG)?;
        Ok((m.min_contrast, m.cur_contrast, m.max_contrast))
    }

    pub fn set_monitor_contrast(&mut self, monitor_handle: u64, value: u32) -> i32 {
        let Some(m) = self.monitors.get_mut(&monitor_handle) else {
            return DXVA2_E_INVALIDARG;
        };
        if value < m.min_contrast || value > m.max_contrast {
            return DXVA2_E_INVALIDARG;
        }
        m.cur_contrast = value;
        m.vcp_features.insert(VCP_CONTRAST, (value, m.max_contrast));
        DXVA2_S_OK
    }

    pub fn get_vcp_feature(&self, monitor_handle: u64, vcp_code: u8) -> Result<(u32, u32), i32> {
        let m = self.monitors.get(&monitor_handle).ok_or(DXVA2_E_INVALIDARG)?;
        m.vcp_features.get(&vcp_code).copied().ok_or(DXVA2_E_INVALIDARG)
    }

    pub fn set_vcp_feature(&mut self, monitor_handle: u64, vcp_code: u8, new_val: u32) -> i32 {
        let Some(m) = self.monitors.get_mut(&monitor_handle) else {
            return DXVA2_E_INVALIDARG;
        };
        let max_val = m.vcp_features.get(&vcp_code).map(|&(_, mx)| mx).unwrap_or(100);
        if new_val > max_val {
            return DXVA2_E_INVALIDARG;
        }
        m.vcp_features.insert(vcp_code, (new_val, max_val));
        if vcp_code == VCP_BRIGHTNESS {
            m.cur_brightness = new_val;
        } else if vcp_code == VCP_CONTRAST {
            m.cur_contrast = new_val;
        }
        DXVA2_S_OK
    }

    pub fn save_current_monitor_settings(&mut self, monitor_handle: u64) -> i32 {
        let Some(m) = self.monitors.get_mut(&monitor_handle) else {
            return DXVA2_E_INVALIDARG;
        };
        m.saved_settings_count += 1;
        DXVA2_S_OK
    }
}
