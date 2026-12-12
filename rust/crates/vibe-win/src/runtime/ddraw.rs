//! DirectDraw/Win3D surface runtime: cooperative level, display mode table,
//! primary/backbuffer/offscreen/zbuffer surfaces, flip chains, clippers,
//! 256-entry RGBA palettes, Blt/BltFast with source/dest color keying, and Lock/Unlock.

use std::collections::BTreeMap;

use super::{HResult, Rect};

pub const DD_OK: HResult = 0x0000_0000;
pub const DDERR_INVALIDPARAMS: HResult = 0x8007_0057;
pub const DDERR_UNSUPPORTED: HResult = 0x8000_4001;
pub const DDERR_INVALIDOBJECT: HResult = 0x8876_0082;
pub const DDERR_NOPALETTEATTACHED: HResult = 0x8876_0068;
pub const DDERR_NOCLIPPERATTACHED: HResult = 0x8876_00CD;
pub const DDERR_NOCOLORKEY: HResult = 0x8876_00D7;
pub const DDERR_NOTFOUND: HResult = 0x8876_00FF;
pub const DDERR_SURFACEBUSY: HResult = 0x8876_01AE;
pub const DDERR_NOTLOCKED: HResult = 0x8876_0248;

pub const DDSCL_FULLSCREEN: u32 = 0x0000_0001;
pub const DDSCL_ALLOWREBOOT: u32 = 0x0000_0002;
pub const DDSCL_NORMAL: u32 = 0x0000_0008;
pub const DDSCL_EXCLUSIVE: u32 = 0x0000_0010;
pub const DDSCL_ALLOWMODEX: u32 = 0x0000_0040;

pub const DDSCAPS_BACKBUFFER: u32 = 0x0000_0004;
pub const DDSCAPS_COMPLEX: u32 = 0x0000_0008;
pub const DDSCAPS_FLIP: u32 = 0x0000_0010;
pub const DDSCAPS_FRONTBUFFER: u32 = 0x0000_0020;
pub const DDSCAPS_OFFSCREENPLAIN: u32 = 0x0000_0040;
pub const DDSCAPS_PALETTE: u32 = 0x0000_0100;
pub const DDSCAPS_PRIMARYSURFACE: u32 = 0x0000_0200;
pub const DDSCAPS_SYSTEMMEMORY: u32 = 0x0000_0800;
pub const DDSCAPS_VIDEOMEMORY: u32 = 0x0000_4000;
pub const DDSCAPS_VISIBLE: u32 = 0x0000_8000;
pub const DDSCAPS_ZBUFFER: u32 = 0x0002_0000;

pub const DDBLT_COLORFILL: u32 = 0x0000_0400;
pub const DDBLT_DDFX: u32 = 0x0000_0800;
pub const DDBLT_KEYDEST: u32 = 0x0000_2000;
pub const DDBLT_KEYDESTOVERRIDE: u32 = 0x0000_4000;
pub const DDBLT_KEYSRC: u32 = 0x0000_8000;
pub const DDBLT_KEYSRCOVERRIDE: u32 = 0x0001_0000;
pub const DDBLT_WAIT: u32 = 0x0100_0000;

pub const DDBLTFAST_NOCOLORKEY: u32 = 0x0000_0000;
pub const DDBLTFAST_SRCCOLORKEY: u32 = 0x0000_0001;
pub const DDBLTFAST_DESTCOLORKEY: u32 = 0x0000_0002;
pub const DDBLTFAST_WAIT: u32 = 0x0000_0010;

pub const DDCKEY_DESTBLT: u32 = 0x0000_0002;
pub const DDCKEY_SRCBLT: u32 = 0x0000_0008;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DdDisplayMode {
    pub width: u32,
    pub height: u32,
    pub bpp: u8,
    pub refresh_rate: u32,
}

impl DdDisplayMode {
    pub const fn new(width: u32, height: u32, bpp: u8, refresh_rate: u32) -> Self {
        Self {
            width,
            height,
            bpp,
            refresh_rate,
        }
    }
}

pub fn standard_display_modes() -> Vec<DdDisplayMode> {
    let resolutions = [(640, 480), (800, 600), (1024, 768)];
    let depths = [8u8, 16, 32];
    let mut modes = Vec::with_capacity(resolutions.len() * depths.len());
    for (w, h) in resolutions {
        for bpp in depths {
            modes.push(DdDisplayMode::new(w, h, bpp, 60));
        }
    }
    modes
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DdPixelFormat {
    pub bpp: u8,
    pub r_mask: u32,
    pub g_mask: u32,
    pub b_mask: u32,
    pub a_mask: u32,
    pub palette_indexed: bool,
}

impl DdPixelFormat {
    pub const fn for_bpp(bpp: u8) -> Self {
        match bpp {
            8 => Self {
                bpp: 8,
                r_mask: 0,
                g_mask: 0,
                b_mask: 0,
                a_mask: 0,
                palette_indexed: true,
            },
            16 => Self {
                bpp: 16,
                r_mask: 0xF800,
                g_mask: 0x07E0,
                b_mask: 0x001F,
                a_mask: 0,
                palette_indexed: false,
            },
            _ => Self {
                bpp: 32,
                r_mask: 0x00FF_0000,
                g_mask: 0x0000_FF00,
                b_mask: 0x0000_00FF,
                a_mask: 0xFF00_0000,
                palette_indexed: false,
            },
        }
    }

    pub const fn zbuffer(bpp: u8) -> Self {
        let actual_bpp = match bpp {
            16 => 16,
            32 => 32,
            _ => 16,
        };
        Self {
            bpp: actual_bpp,
            r_mask: 0,
            g_mask: 0,
            b_mask: 0,
            a_mask: 0,
            palette_indexed: false,
        }
    }

    pub const fn bytes_per_pixel(&self) -> usize {
        (self.bpp as usize).div_ceil(8)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DdColorKey {
    pub low: u32,
    pub high: u32,
}

impl DdColorKey {
    pub const fn exact(value: u32) -> Self {
        Self {
            low: value,
            high: value,
        }
    }

    pub const fn range(low: u32, high: u32) -> Self {
        Self { low, high }
    }

    pub const fn matches(&self, pixel: u32) -> bool {
        pixel >= self.low && pixel <= self.high
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DdSurfaceKind {
    Primary,
    BackBuffer,
    Offscreen,
    ZBuffer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DdSurfaceDesc {
    pub kind: DdSurfaceKind,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub bpp: Option<u8>,
    pub caps: u32,
    pub back_buffer_count: u32,
}

impl DdSurfaceDesc {
    pub const fn primary(back_buffer_count: u32) -> Self {
        let caps = if back_buffer_count > 0 {
            DDSCAPS_PRIMARYSURFACE | DDSCAPS_COMPLEX | DDSCAPS_FLIP
        } else {
            DDSCAPS_PRIMARYSURFACE
        };
        Self {
            kind: DdSurfaceKind::Primary,
            width: None,
            height: None,
            bpp: None,
            caps,
            back_buffer_count,
        }
    }

    pub const fn offscreen(width: u32, height: u32, bpp: Option<u8>) -> Self {
        Self {
            kind: DdSurfaceKind::Offscreen,
            width: Some(width),
            height: Some(height),
            bpp,
            caps: DDSCAPS_OFFSCREENPLAIN,
            back_buffer_count: 0,
        }
    }

    pub const fn zbuffer(width: u32, height: u32, bpp: u8) -> Self {
        Self {
            kind: DdSurfaceKind::ZBuffer,
            width: Some(width),
            height: Some(height),
            bpp: Some(bpp),
            caps: DDSCAPS_ZBUFFER,
            back_buffer_count: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DdLockedRect {
    pub byte_offset: usize,
    pub pitch: u32,
    pub width: u32,
    pub height: u32,
    pub bpp: u8,
    pub rect: Rect,
}

#[derive(Debug, Clone, Default)]
pub struct DdBltFx {
    pub fill_color: Option<u32>,
    pub mirror_left_right: bool,
    pub mirror_up_down: bool,
    pub src_color_key_override: Option<DdColorKey>,
    pub dst_color_key_override: Option<DdColorKey>,
}

#[derive(Debug, Clone)]
pub struct DirectDrawClipper {
    pub id: u32,
    pub hwnd: u32,
    pub clip_list: Vec<Rect>,
    pub changed: bool,
    pub ref_count: u32,
}

impl DirectDrawClipper {
    pub fn new(id: u32) -> Self {
        Self {
            id,
            hwnd: 0,
            clip_list: Vec::new(),
            changed: false,
            ref_count: 1,
        }
    }

    pub fn set_hwnd(&mut self, hwnd: u32) {
        if self.hwnd != hwnd {
            self.hwnd = hwnd;
            self.changed = true;
        }
    }

    pub fn set_clip_list(&mut self, rects: Vec<Rect>) {
        self.clip_list = rects;
        self.changed = true;
    }

    pub fn clips_point(&self, x: i32, y: i32) -> bool {
        if self.clip_list.is_empty() {
            return true;
        }
        self.clip_list.iter().any(|r| r.contains(x, y))
    }
}

#[derive(Debug, Clone)]
pub struct DirectDrawPalette {
    pub id: u32,
    pub flags: u32,
    pub entries: [[u8; 4]; 256],
    pub ref_count: u32,
}

impl DirectDrawPalette {
    pub fn new(id: u32, flags: u32, initial: Option<&[[u8; 4]]>) -> Self {
        let mut entries = [[0u8; 4]; 256];
        for (i, slot) in entries.iter_mut().enumerate() {
            let v = i as u8;
            *slot = [v, v, v, 0xFF];
        }
        if let Some(src) = initial {
            let count = src.len().min(256);
            entries[..count].copy_from_slice(&src[..count]);
        }
        Self {
            id,
            flags,
            entries,
            ref_count: 1,
        }
    }

    pub fn set_entries(&mut self, start: usize, src: &[[u8; 4]]) -> Result<(), HResult> {
        if start >= 256 || start + src.len() > 256 {
            return Err(DDERR_INVALIDPARAMS);
        }
        self.entries[start..start + src.len()].copy_from_slice(src);
        Ok(())
    }

    pub fn get_entries(&self, start: usize, count: usize) -> Result<Vec<[u8; 4]>, HResult> {
        if start >= 256 || start + count > 256 {
            return Err(DDERR_INVALIDPARAMS);
        }
        Ok(self.entries[start..start + count].to_vec())
    }
}

#[derive(Debug, Clone)]
pub struct DdSurface {
    pub id: u32,
    pub kind: DdSurfaceKind,
    pub caps: u32,
    pub width: u32,
    pub height: u32,
    pub pitch: u32,
    pub pixel_format: DdPixelFormat,
    pub pixels: Vec<u8>,
    pub palette_id: Option<u32>,
    pub clipper_id: Option<u32>,
    pub src_color_key: Option<DdColorKey>,
    pub dst_color_key: Option<DdColorKey>,
    pub attached_surfaces: Vec<u32>,
    pub locked_rect: Option<Rect>,
    pub lost: bool,
    pub ref_count: u32,
}

impl DdSurface {
    pub fn new(
        id: u32,
        kind: DdSurfaceKind,
        caps: u32,
        width: u32,
        height: u32,
        pixel_format: DdPixelFormat,
    ) -> Self {
        let bpp_bytes = pixel_format.bytes_per_pixel() as u32;
        // DirectDraw scanlines are 4-byte aligned.
        let pitch = (width.saturating_mul(bpp_bytes) + 3) & !3;
        let total = (pitch as usize).saturating_mul(height as usize);
        Self {
            id,
            kind,
            caps,
            width,
            height,
            pitch,
            pixel_format,
            pixels: vec![0u8; total],
            palette_id: None,
            clipper_id: None,
            src_color_key: None,
            dst_color_key: None,
            attached_surfaces: Vec::new(),
            locked_rect: None,
            lost: false,
            ref_count: 1,
        }
    }

    pub fn full_rect(&self) -> Rect {
        Rect::new(0, 0, self.width as i32, self.height as i32)
    }

    pub fn pixel_offset(&self, x: u32, y: u32) -> Option<usize> {
        if x >= self.width || y >= self.height {
            return None;
        }
        let bpp_bytes = self.pixel_format.bytes_per_pixel();
        Some((y as usize) * (self.pitch as usize) + (x as usize) * bpp_bytes)
    }

    pub fn read_pixel(&self, x: u32, y: u32) -> Option<u32> {
        let off = self.pixel_offset(x, y)?;
        match self.pixel_format.bpp {
            8 => Some(self.pixels[off] as u32),
            16 => Some(u16::from_le_bytes([self.pixels[off], self.pixels[off + 1]]) as u32),
            32 => Some(u32::from_le_bytes([
                self.pixels[off],
                self.pixels[off + 1],
                self.pixels[off + 2],
                self.pixels[off + 3],
            ])),
            _ => None,
        }
    }

    pub fn write_pixel(&mut self, x: u32, y: u32, value: u32) -> bool {
        let Some(off) = self.pixel_offset(x, y) else {
            return false;
        };
        match self.pixel_format.bpp {
            8 => {
                self.pixels[off] = value as u8;
                true
            }
            16 => {
                let bytes = (value as u16).to_le_bytes();
                self.pixels[off..off + 2].copy_from_slice(&bytes);
                true
            }
            32 => {
                let bytes = value.to_le_bytes();
                self.pixels[off..off + 4].copy_from_slice(&bytes);
                true
            }
            _ => false,
        }
    }

    pub fn to_rgba(&self, palette: Option<&DirectDrawPalette>) -> Vec<u8> {
        let mut out = vec![0u8; (self.width as usize) * (self.height as usize) * 4];
        for y in 0..self.height {
            for x in 0..self.width {
                let px = self.read_pixel(x, y).unwrap_or(0);
                let [r, g, b, a] = match self.pixel_format.bpp {
                    8 => {
                        if let Some(pal) = palette {
                            let c = pal.entries[(px & 0xFF) as usize];
                            [c[0], c[1], c[2], 0xFF]
                        } else {
                            let v = px as u8;
                            [v, v, v, 0xFF]
                        }
                    }
                    16 => {
                        let r5 = ((px >> 11) & 0x1F) as u8;
                        let g6 = ((px >> 5) & 0x3F) as u8;
                        let b5 = (px & 0x1F) as u8;
                        [
                            (r5 << 3) | (r5 >> 2),
                            (g6 << 2) | (g6 >> 4),
                            (b5 << 3) | (b5 >> 2),
                            0xFF,
                        ]
                    }
                    _ => [
                        ((px >> 16) & 0xFF) as u8,
                        ((px >> 8) & 0xFF) as u8,
                        (px & 0xFF) as u8,
                        0xFF,
                    ],
                };
                let idx = ((y as usize) * (self.width as usize) + (x as usize)) * 4;
                out[idx] = r;
                out[idx + 1] = g;
                out[idx + 2] = b;
                out[idx + 3] = a;
            }
        }
        out
    }
}

#[derive(Debug, Clone)]
pub struct DirectDrawRuntime {
    cooperative_level: u32,
    coop_hwnd: u32,
    display_modes: Vec<DdDisplayMode>,
    current_mode: DdDisplayMode,
    saved_mode: DdDisplayMode,
    next_id: u32,
    surfaces: BTreeMap<u32, DdSurface>,
    clippers: BTreeMap<u32, DirectDrawClipper>,
    palettes: BTreeMap<u32, DirectDrawPalette>,
    primary_surface_id: Option<u32>,
    flip_count: u64,
}

impl Default for DirectDrawRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl DirectDrawRuntime {
    pub fn new() -> Self {
        let default_mode = DdDisplayMode::new(800, 600, 32, 60);
        Self {
            cooperative_level: DDSCL_NORMAL,
            coop_hwnd: 0,
            display_modes: standard_display_modes(),
            current_mode: default_mode,
            saved_mode: default_mode,
            next_id: 1,
            surfaces: BTreeMap::new(),
            clippers: BTreeMap::new(),
            palettes: BTreeMap::new(),
            primary_surface_id: None,
            flip_count: 0,
        }
    }

    fn alloc_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        id
    }

    pub fn enum_display_modes(&self) -> &[DdDisplayMode] {
        &self.display_modes
    }

    pub fn set_cooperative_level(&mut self, hwnd: u32, flags: u32) -> HResult {
        if flags == 0 {
            return DDERR_INVALIDPARAMS;
        }
        if (flags & DDSCL_FULLSCREEN) != 0 && (flags & DDSCL_EXCLUSIVE) == 0 {
            return DDERR_INVALIDPARAMS;
        }
        self.coop_hwnd = hwnd;
        self.cooperative_level = flags;
        DD_OK
    }

    pub fn cooperative_level(&self) -> (u32, u32) {
        (self.coop_hwnd, self.cooperative_level)
    }

    pub fn set_display_mode(
        &mut self,
        width: u32,
        height: u32,
        bpp: u8,
        refresh_rate: u32,
    ) -> HResult {
        if !matches!(bpp, 8 | 16 | 32) || width == 0 || height == 0 {
            return DDERR_INVALIDPARAMS;
        }
        let refresh = if refresh_rate == 0 { 60 } else { refresh_rate };
        let supported = self
            .display_modes
            .iter()
            .any(|m| m.width == width && m.height == height && m.bpp == bpp);
        if !supported {
            return DDERR_UNSUPPORTED;
        }
        self.current_mode = DdDisplayMode::new(width, height, bpp, refresh);
        DD_OK
    }

    pub fn display_mode(&self) -> DdDisplayMode {
        self.current_mode
    }

    pub fn restore_display_mode(&mut self) -> HResult {
        self.current_mode = self.saved_mode;
        DD_OK
    }

    pub fn create_clipper(&mut self) -> u32 {
        let id = self.alloc_id();
        self.clippers.insert(id, DirectDrawClipper::new(id));
        id
    }

    pub fn clipper(&self, id: u32) -> Option<&DirectDrawClipper> {
        self.clippers.get(&id)
    }

    pub fn clipper_mut(&mut self, id: u32) -> Option<&mut DirectDrawClipper> {
        self.clippers.get_mut(&id)
    }

    pub fn create_palette(&mut self, flags: u32, initial: Option<&[[u8; 4]]>) -> u32 {
        let id = self.alloc_id();
        self.palettes
            .insert(id, DirectDrawPalette::new(id, flags, initial));
        id
    }

    pub fn palette(&self, id: u32) -> Option<&DirectDrawPalette> {
        self.palettes.get(&id)
    }

    pub fn palette_mut(&mut self, id: u32) -> Option<&mut DirectDrawPalette> {
        self.palettes.get_mut(&id)
    }

    pub fn create_surface(&mut self, desc: DdSurfaceDesc) -> Result<u32, HResult> {
        let (width, height) = match desc.kind {
            DdSurfaceKind::Primary => (
                desc.width.unwrap_or(self.current_mode.width),
                desc.height.unwrap_or(self.current_mode.height),
            ),
            _ => {
                let w = desc.width.unwrap_or(0);
                let h = desc.height.unwrap_or(0);
                if w == 0 || h == 0 {
                    return Err(DDERR_INVALIDPARAMS);
                }
                (w, h)
            }
        };

        let bpp = desc.bpp.unwrap_or(self.current_mode.bpp);
        if !matches!(bpp, 8 | 16 | 32) {
            return Err(DDERR_INVALIDPARAMS);
        }

        let pixel_format = if desc.kind == DdSurfaceKind::ZBuffer {
            DdPixelFormat::zbuffer(bpp)
        } else {
            DdPixelFormat::for_bpp(bpp)
        };

        let primary_id = self.alloc_id();
        let mut caps = desc.caps;
        if desc.kind == DdSurfaceKind::Primary {
            caps |= DDSCAPS_PRIMARYSURFACE | DDSCAPS_VISIBLE;
            if desc.back_buffer_count > 0 {
                caps |= DDSCAPS_COMPLEX | DDSCAPS_FLIP | DDSCAPS_FRONTBUFFER;
            }
        }

        let mut surface = DdSurface::new(primary_id, desc.kind, caps, width, height, pixel_format);

        if desc.kind == DdSurfaceKind::Primary && desc.back_buffer_count > 0 {
            let mut chain_ids = Vec::with_capacity(desc.back_buffer_count as usize);
            for _ in 0..desc.back_buffer_count {
                let bb_id = self.alloc_id();
                let bb_caps = DDSCAPS_BACKBUFFER | DDSCAPS_FLIP | DDSCAPS_COMPLEX;
                let bb = DdSurface::new(
                    bb_id,
                    DdSurfaceKind::BackBuffer,
                    bb_caps,
                    width,
                    height,
                    pixel_format,
                );
                self.surfaces.insert(bb_id, bb);
                chain_ids.push(bb_id);
            }
            surface.attached_surfaces = chain_ids;
        }

        if desc.kind == DdSurfaceKind::Primary {
            self.primary_surface_id = Some(primary_id);
        }

        self.surfaces.insert(primary_id, surface);
        Ok(primary_id)
    }

    pub fn surface(&self, id: u32) -> Option<&DdSurface> {
        self.surfaces.get(&id)
    }

    pub fn surface_mut(&mut self, id: u32) -> Option<&mut DdSurface> {
        self.surfaces.get_mut(&id)
    }

    pub fn attach_surface(&mut self, parent_id: u32, child_id: u32) -> HResult {
        if !self.surfaces.contains_key(&parent_id) || !self.surfaces.contains_key(&child_id) {
            return DDERR_INVALIDOBJECT;
        }
        if parent_id == child_id {
            return DDERR_INVALIDPARAMS;
        }
        let parent = self.surfaces.get_mut(&parent_id).unwrap();
        if !parent.attached_surfaces.contains(&child_id) {
            parent.attached_surfaces.push(child_id);
        }
        DD_OK
    }

    pub fn get_attached_surface(&self, surface_id: u32, required_caps: u32) -> Result<u32, HResult> {
        let surface = self.surfaces.get(&surface_id).ok_or(DDERR_INVALIDOBJECT)?;
        for &child_id in &surface.attached_surfaces {
            if let Some(child) = self.surfaces.get(&child_id)
                && (child.caps & required_caps) == required_caps
            {
                return Ok(child_id);
            }
        }
        Err(DDERR_NOTFOUND)
    }

    pub fn set_clipper(&mut self, surface_id: u32, clipper_id: Option<u32>) -> HResult {
        if let Some(cid) = clipper_id
            && !self.clippers.contains_key(&cid)
        {
            return DDERR_INVALIDOBJECT;
        }
        let Some(surface) = self.surfaces.get_mut(&surface_id) else {
            return DDERR_INVALIDOBJECT;
        };
        surface.clipper_id = clipper_id;
        DD_OK
    }

    pub fn get_clipper(&self, surface_id: u32) -> Result<u32, HResult> {
        let surface = self.surfaces.get(&surface_id).ok_or(DDERR_INVALIDOBJECT)?;
        surface.clipper_id.ok_or(DDERR_NOCLIPPERATTACHED)
    }

    pub fn set_palette(&mut self, surface_id: u32, palette_id: Option<u32>) -> HResult {
        if let Some(pid) = palette_id
            && !self.palettes.contains_key(&pid)
        {
            return DDERR_INVALIDOBJECT;
        }
        let Some(surface) = self.surfaces.get_mut(&surface_id) else {
            return DDERR_INVALIDOBJECT;
        };
        surface.palette_id = palette_id;
        DD_OK
    }

    pub fn get_palette(&self, surface_id: u32) -> Result<u32, HResult> {
        let surface = self.surfaces.get(&surface_id).ok_or(DDERR_INVALIDOBJECT)?;
        surface.palette_id.ok_or(DDERR_NOPALETTEATTACHED)
    }

    pub fn set_color_key(
        &mut self,
        surface_id: u32,
        flags: u32,
        key: Option<DdColorKey>,
    ) -> HResult {
        let Some(surface) = self.surfaces.get_mut(&surface_id) else {
            return DDERR_INVALIDOBJECT;
        };
        if (flags & DDCKEY_SRCBLT) != 0 {
            surface.src_color_key = key;
        }
        if (flags & DDCKEY_DESTBLT) != 0 {
            surface.dst_color_key = key;
        }
        if (flags & (DDCKEY_SRCBLT | DDCKEY_DESTBLT)) == 0 {
            return DDERR_INVALIDPARAMS;
        }
        DD_OK
    }

    pub fn get_color_key(&self, surface_id: u32, flags: u32) -> Result<DdColorKey, HResult> {
        let surface = self.surfaces.get(&surface_id).ok_or(DDERR_INVALIDOBJECT)?;
        if (flags & DDCKEY_SRCBLT) != 0 {
            return surface.src_color_key.ok_or(DDERR_NOCOLORKEY);
        }
        if (flags & DDCKEY_DESTBLT) != 0 {
            return surface.dst_color_key.ok_or(DDERR_NOCOLORKEY);
        }
        Err(DDERR_INVALIDPARAMS)
    }

    pub fn lock(&mut self, surface_id: u32, rect: Option<Rect>) -> Result<DdLockedRect, HResult> {
        let surface = self
            .surfaces
            .get_mut(&surface_id)
            .ok_or(DDERR_INVALIDOBJECT)?;
        if surface.locked_rect.is_some() {
            return Err(DDERR_SURFACEBUSY);
        }
        let target = rect.unwrap_or_else(|| surface.full_rect());
        if target.is_empty()
            || target.left < 0
            || target.top < 0
            || target.right > surface.width as i32
            || target.bottom > surface.height as i32
        {
            return Err(DDERR_INVALIDPARAMS);
        }
        let byte_offset = surface
            .pixel_offset(target.left as u32, target.top as u32)
            .ok_or(DDERR_INVALIDPARAMS)?;
        surface.locked_rect = Some(target);
        Ok(DdLockedRect {
            byte_offset,
            pitch: surface.pitch,
            width: target.width() as u32,
            height: target.height() as u32,
            bpp: surface.pixel_format.bpp,
            rect: target,
        })
    }

    pub fn unlock(&mut self, surface_id: u32) -> Result<(), HResult> {
        let surface = self
            .surfaces
            .get_mut(&surface_id)
            .ok_or(DDERR_INVALIDOBJECT)?;
        if surface.locked_rect.is_none() {
            return Err(DDERR_NOTLOCKED);
        }
        surface.locked_rect = None;
        Ok(())
    }

    /// Rotates pixel buffers across the primary surface and its attached backbuffer flip chain.
    pub fn flip(&mut self, primary_id: u32, target_override: Option<u32>) -> Result<(), HResult> {
        let chain: Vec<u32> = {
            let primary = self.surfaces.get(&primary_id).ok_or(DDERR_INVALIDOBJECT)?;
            if primary.locked_rect.is_some() {
                return Err(DDERR_SURFACEBUSY);
            }
            let mut ids = vec![primary_id];
            for &id in &primary.attached_surfaces {
                if let Some(s) = self.surfaces.get(&id)
                    && s.kind == DdSurfaceKind::BackBuffer
                {
                    if s.locked_rect.is_some() {
                        return Err(DDERR_SURFACEBUSY);
                    }
                    ids.push(id);
                }
            }
            ids
        };

        if chain.len() < 2 {
            return Err(DDERR_NOTFOUND);
        }

        if let Some(target_id) = target_override {
            if !chain[1..].contains(&target_id) {
                return Err(DDERR_INVALIDPARAMS);
            }
            let mut front = std::mem::take(&mut self.surfaces.get_mut(&primary_id).unwrap().pixels);
            let mut target = std::mem::take(&mut self.surfaces.get_mut(&target_id).unwrap().pixels);
            std::mem::swap(&mut front, &mut target);
            self.surfaces.get_mut(&primary_id).unwrap().pixels = front;
            self.surfaces.get_mut(&target_id).unwrap().pixels = target;
        } else {
            // Rotate buffers: front gets chain[1], chain[1] gets chain[2], ..., last gets old front.
            let old_front = std::mem::take(&mut self.surfaces.get_mut(&chain[0]).unwrap().pixels);
            for idx in 0..chain.len() - 1 {
                let next_buf =
                    std::mem::take(&mut self.surfaces.get_mut(&chain[idx + 1]).unwrap().pixels);
                self.surfaces.get_mut(&chain[idx]).unwrap().pixels = next_buf;
            }
            self.surfaces
                .get_mut(chain.last().unwrap())
                .unwrap()
                .pixels = old_front;
        }

        self.flip_count += 1;
        Ok(())
    }

    pub fn flip_count(&self) -> u64 {
        self.flip_count
    }

    pub fn blt(
        &mut self,
        dst_id: u32,
        dst_rect: Option<Rect>,
        src_id: Option<u32>,
        src_rect: Option<Rect>,
        flags: u32,
        fx: Option<&DdBltFx>,
    ) -> Result<(), HResult> {
        let (dst_full, dst_clipper_id, dst_ck) = {
            let dst = self.surfaces.get(&dst_id).ok_or(DDERR_INVALIDOBJECT)?;
            (dst.full_rect(), dst.clipper_id, dst.dst_color_key)
        };
        let target_dst = dst_rect.unwrap_or(dst_full);
        if target_dst.is_empty() {
            return Ok(());
        }
        let clipper = dst_clipper_id.and_then(|cid| self.clippers.get(&cid).cloned());

        if (flags & DDBLT_COLORFILL) != 0 {
            let fill = fx.and_then(|f| f.fill_color).unwrap_or(0);
            let use_dst_key = (flags & (DDBLT_KEYDEST | DDBLT_KEYDESTOVERRIDE)) != 0;
            let active_dst_ck = if (flags & DDBLT_KEYDESTOVERRIDE) != 0 {
                fx.and_then(|f| f.dst_color_key_override)
            } else if (flags & DDBLT_KEYDEST) != 0 {
                dst_ck
            } else {
                None
            };
            let Some(clipped_dst) = target_dst.intersect(&dst_full) else {
                return Ok(());
            };
            let dst = self.surfaces.get_mut(&dst_id).unwrap();
            for y in clipped_dst.top..clipped_dst.bottom {
                for x in clipped_dst.left..clipped_dst.right {
                    if let Some(ref c) = clipper
                        && !c.clips_point(x, y)
                    {
                        continue;
                    }
                    if use_dst_key
                        && let Some(ck) = active_dst_ck
                        && let Some(cur) = dst.read_pixel(x as u32, y as u32)
                        && !ck.matches(cur)
                    {
                        continue;
                    }
                    dst.write_pixel(x as u32, y as u32, fill);
                }
            }
            return Ok(());
        }

        let src_id = src_id.ok_or(DDERR_INVALIDPARAMS)?;
        let src_snapshot = self.surfaces.get(&src_id).ok_or(DDERR_INVALIDOBJECT)?.clone();
        let target_src = src_rect.unwrap_or_else(|| src_snapshot.full_rect());
        if target_src.is_empty() {
            return Ok(());
        }

        let src_ck = if (flags & DDBLT_KEYSRCOVERRIDE) != 0 {
            fx.and_then(|f| f.src_color_key_override)
        } else if (flags & DDBLT_KEYSRC) != 0 {
            src_snapshot.src_color_key
        } else {
            None
        };
        let dst_ck_active = if (flags & DDBLT_KEYDESTOVERRIDE) != 0 {
            fx.and_then(|f| f.dst_color_key_override)
        } else if (flags & DDBLT_KEYDEST) != 0 {
            dst_ck
        } else {
            None
        };
        let mirror_lr = (flags & DDBLT_DDFX) != 0 && fx.is_some_and(|f| f.mirror_left_right);
        let mirror_ud = (flags & DDBLT_DDFX) != 0 && fx.is_some_and(|f| f.mirror_up_down);

        let dst_w = target_dst.width() as usize;
        let dst_h = target_dst.height() as usize;
        let src_w = target_src.width() as usize;
        let src_h = target_src.height() as usize;

        let dst = self.surfaces.get_mut(&dst_id).unwrap();
        for dy in 0..dst_h {
            let py = target_dst.top + dy as i32;
            if py < 0 || py >= dst.height as i32 {
                continue;
            }
            let sy_rel = (dy * src_h) / dst_h;
            let sy = if mirror_ud {
                target_src.bottom - 1 - sy_rel as i32
            } else {
                target_src.top + sy_rel as i32
            };
            if sy < 0 || sy >= src_snapshot.height as i32 {
                continue;
            }
            for dx in 0..dst_w {
                let px = target_dst.left + dx as i32;
                if px < 0 || px >= dst.width as i32 {
                    continue;
                }
                if let Some(ref c) = clipper
                    && !c.clips_point(px, py)
                {
                    continue;
                }
                let sx_rel = (dx * src_w) / dst_w;
                let sx = if mirror_lr {
                    target_src.right - 1 - sx_rel as i32
                } else {
                    target_src.left + sx_rel as i32
                };
                if sx < 0 || sx >= src_snapshot.width as i32 {
                    continue;
                }
                let Some(src_px) = src_snapshot.read_pixel(sx as u32, sy as u32) else {
                    continue;
                };
                if let Some(ck) = src_ck
                    && ck.matches(src_px)
                {
                    continue;
                }
                if let Some(ck) = dst_ck_active
                    && let Some(cur_dst) = dst.read_pixel(px as u32, py as u32)
                    && !ck.matches(cur_dst)
                {
                    continue;
                }
                dst.write_pixel(px as u32, py as u32, src_px);
            }
        }
        Ok(())
    }

    pub fn blt_fast(
        &mut self,
        dst_id: u32,
        dst_x: u32,
        dst_y: u32,
        src_id: u32,
        src_rect: Option<Rect>,
        flags: u32,
    ) -> Result<(), HResult> {
        let src_snapshot = self.surfaces.get(&src_id).ok_or(DDERR_INVALIDOBJECT)?.clone();
        let src_r = src_rect.unwrap_or_else(|| src_snapshot.full_rect());
        if src_r.is_empty()
            || src_r.left < 0
            || src_r.top < 0
            || src_r.right > src_snapshot.width as i32
            || src_r.bottom > src_snapshot.height as i32
        {
            return Err(DDERR_INVALIDPARAMS);
        }

        let dst = self.surfaces.get_mut(&dst_id).ok_or(DDERR_INVALIDOBJECT)?;
        let copy_w = src_r.width() as u32;
        let copy_h = src_r.height() as u32;
        if dst_x + copy_w > dst.width || dst_y + copy_h > dst.height {
            return Err(DDERR_INVALIDPARAMS);
        }

        let src_ck = if (flags & DDBLTFAST_SRCCOLORKEY) != 0 {
            src_snapshot.src_color_key
        } else {
            None
        };
        let dst_ck = if (flags & DDBLTFAST_DESTCOLORKEY) != 0 {
            dst.dst_color_key
        } else {
            None
        };

        for row in 0..copy_h {
            let sy = src_r.top as u32 + row;
            let dy = dst_y + row;
            for col in 0..copy_w {
                let sx = src_r.left as u32 + col;
                let dx = dst_x + col;
                let Some(src_px) = src_snapshot.read_pixel(sx, sy) else {
                    continue;
                };
                if let Some(ck) = src_ck
                    && ck.matches(src_px)
                {
                    continue;
                }
                if let Some(ck) = dst_ck
                    && let Some(cur_dst) = dst.read_pixel(dx, dy)
                    && !ck.matches(cur_dst)
                {
                    continue;
                }
                dst.write_pixel(dx, dy, src_px);
            }
        }
        Ok(())
    }

    pub fn present_primary_rgba(&self) -> Option<(u32, u32, Vec<u8>)> {
        let primary_id = self.primary_surface_id?;
        let primary = self.surfaces.get(&primary_id)?;
        let pal = primary.palette_id.and_then(|pid| self.palettes.get(&pid));
        Some((primary.width, primary.height, primary.to_rgba(pal)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_modes_and_cooperative_level() {
        let mut dd = DirectDrawRuntime::new();
        assert_eq!(dd.enum_display_modes().len(), 9);
        assert_eq!(
            dd.set_cooperative_level(0x100, DDSCL_FULLSCREEN),
            DDERR_INVALIDPARAMS
        );
        assert_eq!(
            dd.set_cooperative_level(0x100, DDSCL_FULLSCREEN | DDSCL_EXCLUSIVE),
            DD_OK
        );
        assert_eq!(dd.set_display_mode(640, 480, 8, 60), DD_OK);
        assert_eq!(dd.display_mode(), DdDisplayMode::new(640, 480, 8, 60));
        assert_eq!(dd.set_display_mode(1024, 768, 16, 60), DD_OK);
        assert_eq!(dd.set_display_mode(320, 200, 8, 60), DDERR_UNSUPPORTED);
        assert_eq!(dd.restore_display_mode(), DD_OK);
        assert_eq!(dd.display_mode(), DdDisplayMode::new(800, 600, 32, 60));
    }

    #[test]
    fn flip_chain_rotates_front_and_back_buffers() {
        let mut dd = DirectDrawRuntime::new();
        assert_eq!(dd.set_display_mode(640, 480, 32, 60), DD_OK);
        let primary = dd.create_surface(DdSurfaceDesc::primary(2)).unwrap();
        let back = dd
            .get_attached_surface(primary, DDSCAPS_BACKBUFFER)
            .unwrap();

        dd.surface_mut(primary)
            .unwrap()
            .write_pixel(0, 0, 0x0011_2233);
        dd.surface_mut(back)
            .unwrap()
            .write_pixel(0, 0, 0x00AA_BBCC);

        dd.flip(primary, None).unwrap();
        assert_eq!(dd.flip_count(), 1);
        assert_eq!(dd.surface(primary).unwrap().read_pixel(0, 0), Some(0x00AA_BBCC));
        assert_eq!(dd.surface(back).unwrap().read_pixel(0, 0), Some(0x0000_0000));

        dd.flip(primary, None).unwrap();
        assert_eq!(dd.surface(back).unwrap().read_pixel(0, 0), Some(0x0011_2233));
    }

    #[test]
    fn blt_and_bltfast_with_color_keying_and_clipper() {
        let mut dd = DirectDrawRuntime::new();
        let dst = dd
            .create_surface(DdSurfaceDesc::offscreen(16, 16, Some(32)))
            .unwrap();
        let src = dd
            .create_surface(DdSurfaceDesc::offscreen(4, 4, Some(32)))
            .unwrap();

        // Fill dst with blue
        let fill_fx = DdBltFx {
            fill_color: Some(0x0000_00FF),
            ..Default::default()
        };
        dd.blt(dst, None, None, None, DDBLT_COLORFILL, Some(&fill_fx))
            .unwrap();

        // Draw magenta key color on (0,0) and green on (1,0)
        dd.surface_mut(src).unwrap().write_pixel(0, 0, 0x00FF_00FF);
        dd.surface_mut(src).unwrap().write_pixel(1, 0, 0x0000_FF00);
        assert_eq!(
            dd.set_color_key(src, DDCKEY_SRCBLT, Some(DdColorKey::exact(0x00FF_00FF))),
            DD_OK
        );

        // BltFast with source color key skips magenta pixel
        dd.blt_fast(dst, 2, 2, src, Some(Rect::new(0, 0, 2, 1)), DDBLTFAST_SRCCOLORKEY)
            .unwrap();
        assert_eq!(dd.surface(dst).unwrap().read_pixel(2, 2), Some(0x0000_00FF));
        assert_eq!(dd.surface(dst).unwrap().read_pixel(3, 2), Some(0x0000_FF00));

        // Attach clipper allowing only x in 0..4, y in 0..4
        let clipper = dd.create_clipper();
        dd.clipper_mut(clipper)
            .unwrap()
            .set_clip_list(vec![Rect::new(0, 0, 4, 4)]);
        assert_eq!(dd.set_clipper(dst, Some(clipper)), DD_OK);

        let red_fx = DdBltFx {
            fill_color: Some(0x00FF_0000),
            ..Default::default()
        };
        dd.blt(dst, None, None, None, DDBLT_COLORFILL, Some(&red_fx))
            .unwrap();
        assert_eq!(dd.surface(dst).unwrap().read_pixel(1, 1), Some(0x00FF_0000));
        assert_eq!(dd.surface(dst).unwrap().read_pixel(8, 8), Some(0x0000_00FF));
    }

    #[test]
    fn palette_zbuffer_and_lock_stride() {
        let mut dd = DirectDrawRuntime::new();
        assert_eq!(dd.set_display_mode(640, 480, 8, 60), DD_OK);
        let primary = dd.create_surface(DdSurfaceDesc::primary(0)).unwrap();
        let pal = dd.create_palette(0, None);
        dd.palette_mut(pal)
            .unwrap()
            .set_entries(5, &[[10, 20, 30, 255]])
            .unwrap();
        assert_eq!(dd.set_palette(primary, Some(pal)), DD_OK);

        let lock = dd.lock(primary, Some(Rect::new(4, 2, 10, 6))).unwrap();
        assert_eq!(lock.pitch, 640);
        assert_eq!(lock.byte_offset, 2 * 640 + 4);
        assert_eq!(dd.lock(primary, None), Err(DDERR_SURFACEBUSY));
        dd.surface_mut(primary).unwrap().write_pixel(4, 2, 5);
        dd.unlock(primary).unwrap();
        assert_eq!(dd.unlock(primary), Err(DDERR_NOTLOCKED));

        let (w, h, rgba) = dd.present_primary_rgba().unwrap();
        assert_eq!((w, h), (640, 480));
        let idx = (2 * 640 + 4) * 4;
        assert_eq!(&rgba[idx..idx + 4], &[10, 20, 30, 255]);

        // Z-buffer with odd width verifies 4-byte pitch alignment
        let zb = dd.create_surface(DdSurfaceDesc::zbuffer(5, 5, 16)).unwrap();
        assert_eq!(dd.surface(zb).unwrap().pitch, 12);
    }
}
