//! Exact Win32 `comctl32.dll` v5.82 & v6.0 ImageList, ToolbarWindow32,
//! ReBarWindow32, msctls_statusbar32, and msctls_progress32 controls.
//!
//! Zero external dependencies; pure safe Rust (`#![forbid(unsafe_code)]`).

use std::collections::BTreeMap;

/// Base constant for control-private Win32 window messages.
pub const WM_USER: u32 = 0x0400;

/// Win32 `RECT` with inclusive left/top and exclusive right/bottom.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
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

    pub const fn width(&self) -> i32 {
        self.right - self.left
    }

    pub const fn height(&self) -> i32 {
        self.bottom - self.top
    }

    pub const fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    pub const fn contains_point(&self, pt: Point) -> bool {
        pt.x >= self.left && pt.x < self.right && pt.y >= self.top && pt.y < self.bottom
    }
}

/// Win32 `POINT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// Win32 `SIZE`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Size {
    pub cx: i32,
    pub cy: i32,
}

impl Size {
    pub const fn new(cx: i32, cy: i32) -> Self {
        Self { cx, cy }
    }
}

/// Straight-alpha RGBA32 pixel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba32 {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba32 {
    pub const TRANSPARENT: Self = Self::new(0, 0, 0, 0);

    pub const fn new(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    /// Convert a Win32 `COLORREF` (`0x00BBGGRR`) to an opaque `Rgba32`.
    pub const fn from_colorref(colorref: u32) -> Self {
        Self {
            r: (colorref & 0xFF) as u8,
            g: ((colorref >> 8) & 0xFF) as u8,
            b: ((colorref >> 16) & 0xFF) as u8,
            a: 255,
        }
    }

    /// Convert this pixel's RGB channels to a Win32 `COLORREF` (`0x00BBGGRR`).
    pub const fn to_colorref(self) -> u32 {
        (self.r as u32) | ((self.g as u32) << 8) | ((self.b as u32) << 16)
    }

    /// Pack into `0xAARRGGBB`.
    pub const fn to_argb(self) -> u32 {
        ((self.a as u32) << 24)
            | ((self.r as u32) << 16)
            | ((self.g as u32) << 8)
            | (self.b as u32)
    }

    /// Unpack from `0xAARRGGBB`.
    pub const fn from_argb(argb: u32) -> Self {
        Self {
            a: ((argb >> 24) & 0xFF) as u8,
            r: ((argb >> 16) & 0xFF) as u8,
            g: ((argb >> 8) & 0xFF) as u8,
            b: (argb & 0xFF) as u8,
        }
    }
}

/// 2D RGBA32 pixel buffer used as a blitting target for `ImageList_Draw` / `ImageList_DrawEx`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RgbaSurface {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<Rgba32>,
}

impl RgbaSurface {
    pub fn new(width: u32, height: u32, fill: Rgba32) -> Self {
        let len = (width as usize).saturating_mul(height as usize);
        Self {
            width,
            height,
            pixels: vec![fill; len],
        }
    }

    pub fn get_pixel(&self, x: i32, y: i32) -> Option<Rgba32> {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return None;
        }
        let idx = (y as usize) * (self.width as usize) + (x as usize);
        self.pixels.get(idx).copied()
    }

    pub fn set_pixel(&mut self, x: i32, y: i32, px: Rgba32) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        let idx = (y as usize) * (self.width as usize) + (x as usize);
        if let Some(slot) = self.pixels.get_mut(idx) {
            *slot = px;
        }
    }
}

#[inline]
fn blend_channel(src: u8, dst: u8, alpha: u8) -> u8 {
    let a = alpha as u32;
    let inv = 255 - a;
    ((src as u32 * a + dst as u32 * inv + 127) / 255) as u8
}

#[inline]
fn composite_src_over(src: Rgba32, dst: Rgba32, preserve_alpha: bool) -> Rgba32 {
    if src.a == 0 {
        return dst;
    }
    if src.a == 255 {
        return Rgba32::new(
            src.r,
            src.g,
            src.b,
            if preserve_alpha { 255 } else { dst.a },
        );
    }
    let out_r = blend_channel(src.r, dst.r, src.a);
    let out_g = blend_channel(src.g, dst.g, src.a);
    let out_b = blend_channel(src.b, dst.b, src.a);
    let out_a = if preserve_alpha {
        let sa = src.a as u32;
        let da = dst.a as u32;
        (sa + ((da * (255 - sa) + 127) / 255)) as u8
    } else {
        dst.a
    };
    Rgba32::new(out_r, out_g, out_b, out_a)
}

#[inline]
fn tint_pixel(px: Rgba32, fg: Rgba32, pct_num: u32, pct_den: u32) -> Rgba32 {
    let keep = pct_den - pct_num;
    let half = pct_den / 2;
    Rgba32::new(
        ((px.r as u32 * keep + fg.r as u32 * pct_num + half) / pct_den) as u8,
        ((px.g as u32 * keep + fg.g as u32 * pct_num + half) / pct_den) as u8,
        ((px.b as u32 * keep + fg.b as u32 * pct_num + half) / pct_den) as u8,
        px.a,
    )
}

// ============================================================================
// ImageList (commctrl.h)
// ============================================================================

pub const ILC_MASK: u32 = 0x0000_0001;
pub const ILC_COLOR: u32 = 0x0000_0000;
pub const ILC_COLOR4: u32 = 0x0000_0004;
pub const ILC_COLOR8: u32 = 0x0000_0008;
pub const ILC_COLOR16: u32 = 0x0000_0010;
pub const ILC_COLOR24: u32 = 0x0000_0018;
pub const ILC_COLOR32: u32 = 0x0000_0020;
pub const ILC_COLORDDB: u32 = 0x0000_00FE;
pub const ILC_MIRROR: u32 = 0x0000_2000;
pub const ILC_PERITEMMIRROR: u32 = 0x0000_8000;

pub const CLR_NONE: u32 = 0xFFFF_FFFF;
pub const CLR_DEFAULT: u32 = 0xFF00_0000;

pub const ILD_NORMAL: u32 = 0x0000_0000;
pub const ILD_TRANSPARENT: u32 = 0x0000_0001;
pub const ILD_BLEND25: u32 = 0x0000_0002;
pub const ILD_FOCUS: u32 = 0x0000_0002;
pub const ILD_BLEND50: u32 = 0x0000_0004;
pub const ILD_SELECTED: u32 = 0x0000_0004;
pub const ILD_BLEND: u32 = 0x0000_0004;
pub const ILD_MASK: u32 = 0x0000_0010;
pub const ILD_IMAGE: u32 = 0x0000_0020;
pub const ILD_ROP: u32 = 0x0000_0040;
pub const ILD_OVERLAYMASK: u32 = 0x0000_0F00;
pub const ILD_PRESERVEALPHA: u32 = 0x0000_1000;
pub const ILD_SCALE: u32 = 0x0000_2000;
pub const ILD_DPISCALE: u32 = 0x0000_4000;
pub const ILD_ASYNC: u32 = 0x0000_8000;

/// Default Windows Classic / Luna selection highlight (`COLOR_HIGHLIGHT`, RGB(49, 106, 197)).
const DEFAULT_HIGHLIGHT_COLORREF: u32 = 0x00C5_6A31;

/// Encode a 1-based overlay image slot into `ILD_OVERLAYMASK`.
pub const fn index_to_overlay_mask(overlay_index: u32) -> u32 {
    (overlay_index & 0x0F) << 8
}

/// Handle to an `ImageList` inside an [`ImageListTable`].
pub type HImageList = u32;

/// Single stored icon/bitmap cell in an [`ImageList`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageEntry {
    /// Row-major `cx * cy` RGBA32 pixels.
    pub pixels: Vec<Rgba32>,
    /// Optional monochrome transparency mask (`0` = opaque, non-zero = transparent).
    pub mask: Option<Vec<u8>>,
}

/// Win32 `HIMAGELIST` image container supporting RGBA32 alpha, monochrome mask,
/// background fill, blend25/blend50 dithering/tinting, and overlay icons.
#[derive(Debug, Clone)]
pub struct ImageList {
    cx: i32,
    cy: i32,
    flags: u32,
    grow: i32,
    bk_color: u32,
    images: Vec<ImageEntry>,
    overlay_slots: [Option<usize>; 15],
}

impl ImageList {
    /// `ImageList_Create(cx, cy, flags, cInitial, cGrow)`.
    pub fn create(cx: i32, cy: i32, flags: u32, initial: i32, grow: i32) -> Option<Self> {
        if cx <= 0 || cy <= 0 {
            return None;
        }
        let cap = initial.max(0) as usize;
        Some(Self {
            cx,
            cy,
            flags,
            grow: grow.max(1),
            bk_color: CLR_NONE,
            images: Vec::with_capacity(cap),
            overlay_slots: [None; 15],
        })
    }

    pub const fn flags(&self) -> u32 {
        self.flags
    }

    pub const fn grow_count(&self) -> i32 {
        self.grow
    }

    /// `ImageList_GetImageCount`.
    pub fn get_image_count(&self) -> i32 {
        self.images.len() as i32
    }

    /// `ImageList_GetIconSize`.
    pub const fn get_icon_size(&self) -> (i32, i32) {
        (self.cx, self.cy)
    }

    /// `ImageList_SetBkColor`.
    pub fn set_bk_color(&mut self, clr: u32) -> u32 {
        let prev = self.bk_color;
        self.bk_color = clr;
        prev
    }

    /// `ImageList_GetBkColor`.
    pub const fn get_bk_color(&self) -> u32 {
        self.bk_color
    }

    /// `ImageList_SetOverlayImage(himl, iImage, iOverlay)` where `overlay_slot` is 1..=15.
    pub fn set_overlay_image(&mut self, image_index: i32, overlay_slot: u32) -> bool {
        if !(1..=15).contains(&overlay_slot) {
            return false;
        }
        if image_index < 0 || (image_index as usize) >= self.images.len() {
            return false;
        }
        self.overlay_slots[(overlay_slot - 1) as usize] = Some(image_index as usize);
        true
    }

    /// `ImageList_Add(himl, hbmImage, hbmMask)`.
    ///
    /// Accepts a horizontal strip of `N >= 1` images of size `(cx, cy)` laid out
    /// row-major with strip width `N * cx` and height `cy`. Returns the index of
    /// the first added image.
    pub fn add(&mut self, strip_pixels: &[Rgba32], strip_mask: Option<&[u8]>) -> Option<i32> {
        let cell_w = self.cx as usize;
        let cell_h = self.cy as usize;
        let cell_len = cell_w.checked_mul(cell_h)?;
        if strip_pixels.is_empty() || strip_pixels.len() % cell_len != 0 {
            return None;
        }
        let count = strip_pixels.len() / cell_len;
        let strip_w = count * cell_w;
        if let Some(m) = strip_mask {
            if m.len() != strip_pixels.len() {
                return None;
            }
        }
        let first_index = self.images.len() as i32;
        let keep_mask = (self.flags & ILC_MASK) != 0 || strip_mask.is_some();

        for i in 0..count {
            let mut cell_px = Vec::with_capacity(cell_len);
            let mut cell_mask = if keep_mask {
                Some(Vec::with_capacity(cell_len))
            } else {
                None
            };
            for y in 0..cell_h {
                let row_start = y * strip_w + i * cell_w;
                cell_px.extend_from_slice(&strip_pixels[row_start..row_start + cell_w]);
                if let Some(ref mut cm) = cell_mask {
                    if let Some(m) = strip_mask {
                        cm.extend_from_slice(&m[row_start..row_start + cell_w]);
                    } else {
                        cm.resize(cm.len() + cell_w, 0);
                    }
                }
            }
            self.images.push(ImageEntry {
                pixels: cell_px,
                mask: cell_mask,
            });
        }
        Some(first_index)
    }

    /// `ImageList_ReplaceIcon(himl, i, hicon)`.
    ///
    /// When `index == -1`, appends the icon and returns the new index.
    /// Otherwise replaces the image at `index`.
    pub fn replace_icon(
        &mut self,
        index: i32,
        pixels: &[Rgba32],
        mask: Option<&[u8]>,
    ) -> Option<i32> {
        let cell_len = (self.cx as usize).checked_mul(self.cy as usize)?;
        if pixels.len() != cell_len {
            return None;
        }
        if let Some(m) = mask {
            if m.len() != cell_len {
                return None;
            }
        }
        let entry = ImageEntry {
            pixels: pixels.to_vec(),
            mask: mask.map(|m| m.to_vec()),
        };
        if index == -1 {
            let new_idx = self.images.len() as i32;
            self.images.push(entry);
            Some(new_idx)
        } else if index >= 0 && (index as usize) < self.images.len() {
            self.images[index as usize] = entry;
            Some(index)
        } else {
            None
        }
    }

    /// `ImageList_Remove(himl, i)`.
    ///
    /// When `index == -1`, removes all images from the list.
    pub fn remove(&mut self, index: i32) -> bool {
        if index == -1 {
            self.images.clear();
            self.overlay_slots = [None; 15];
            return true;
        }
        if index < 0 || (index as usize) >= self.images.len() {
            return false;
        }
        let idx = index as usize;
        self.images.remove(idx);
        for slot in &mut self.overlay_slots {
            match *slot {
                Some(v) if v == idx => *slot = None,
                Some(v) if v > idx => *slot = Some(v - 1),
                _ => {}
            }
        }
        true
    }

    /// `ImageList_Draw(himl, i, hdcDst, x, y, fStyle)`.
    pub fn draw(&self, index: i32, dst: &mut RgbaSurface, x: i32, y: i32, style: u32) -> bool {
        self.draw_ex(index, dst, x, y, 0, 0, CLR_DEFAULT, CLR_DEFAULT, style)
    }

    /// `ImageList_DrawEx(himl, i, hdcDst, x, y, dx, dy, rgbBk, rgbFg, fStyle)`.
    ///
    /// Supports RGBA32 per-pixel alpha blending, `ILC_MASK` / `ILD_MASK` monochrome
    /// mask blitting, `rgb_bk` background fill, `ILD_BLEND25` / `ILD_BLEND50`
    /// selection tinting toward `rgb_fg`, `ILD_PRESERVEALPHA`, and `ILD_OVERLAYMASK`.
    #[allow(clippy::too_many_arguments)]
    pub fn draw_ex(
        &self,
        index: i32,
        dst: &mut RgbaSurface,
        x: i32,
        y: i32,
        dx: i32,
        dy: i32,
        rgb_bk: u32,
        rgb_fg: u32,
        style: u32,
    ) -> bool {
        if index < 0 || (index as usize) >= self.images.len() {
            return false;
        }
        let draw_w = if dx <= 0 { self.cx } else { dx.min(self.cx) };
        let draw_h = if dy <= 0 { self.cy } else { dy.min(self.cy) };

        let resolved_bk = if rgb_bk == CLR_DEFAULT {
            self.bk_color
        } else {
            rgb_bk
        };
        let resolved_fg = if rgb_fg == CLR_DEFAULT || rgb_fg == CLR_NONE {
            Rgba32::from_colorref(DEFAULT_HIGHLIGHT_COLORREF)
        } else {
            Rgba32::from_colorref(rgb_fg)
        };

        let transparent = (style & ILD_TRANSPARENT) != 0;
        let mask_only = (style & ILD_MASK) != 0;
        let image_only = (style & ILD_IMAGE) != 0;
        let preserve_alpha = (style & ILD_PRESERVEALPHA) != 0;
        let blend50 = (style & ILD_BLEND50) != 0;
        let blend25 = !blend50 && (style & ILD_BLEND25) != 0;

        self.blit_single_entry(
            &self.images[index as usize],
            dst,
            x,
            y,
            draw_w,
            draw_h,
            resolved_bk,
            resolved_fg,
            transparent,
            mask_only,
            image_only,
            preserve_alpha,
            blend25,
            blend50,
        );

        let overlay_slot = (style & ILD_OVERLAYMASK) >> 8;
        if (1..=15).contains(&overlay_slot) {
            if let Some(ov_idx) = self.overlay_slots[(overlay_slot - 1) as usize] {
                if let Some(ov_entry) = self.images.get(ov_idx) {
                    self.blit_single_entry(
                        ov_entry,
                        dst,
                        x,
                        y,
                        draw_w,
                        draw_h,
                        CLR_NONE,
                        resolved_fg,
                        true,
                        false,
                        false,
                        preserve_alpha,
                        blend25,
                        blend50,
                    );
                }
            }
        }

        true
    }

    #[allow(clippy::too_many_arguments)]
    fn blit_single_entry(
        &self,
        entry: &ImageEntry,
        dst: &mut RgbaSurface,
        x: i32,
        y: i32,
        draw_w: i32,
        draw_h: i32,
        resolved_bk: u32,
        resolved_fg: Rgba32,
        transparent: bool,
        mask_only: bool,
        image_only: bool,
        preserve_alpha: bool,
        blend25: bool,
        blend50: bool,
    ) {
        let cell_w = self.cx as usize;
        let fill_bk = !transparent && !mask_only && resolved_bk != CLR_NONE;
        let bk_px = Rgba32::from_colorref(resolved_bk);

        for sy in 0..draw_h {
            let dy_pos = y + sy;
            if dy_pos < 0 || dy_pos >= dst.height as i32 {
                continue;
            }
            for sx in 0..draw_w {
                let dx_pos = x + sx;
                if dx_pos < 0 || dx_pos >= dst.width as i32 {
                    continue;
                }
                let src_idx = (sy as usize) * cell_w + (sx as usize);
                let masked_out = !image_only
                    && entry
                        .mask
                        .as_ref()
                        .is_some_and(|m| m.get(src_idx).copied().unwrap_or(0) != 0);

                if mask_only {
                    let mask_px = if masked_out {
                        Rgba32::new(255, 255, 255, 255)
                    } else {
                        Rgba32::new(0, 0, 0, 255)
                    };
                    dst.set_pixel(dx_pos, dy_pos, mask_px);
                    continue;
                }

                let mut base_dst = dst.get_pixel(dx_pos, dy_pos).unwrap_or(Rgba32::TRANSPARENT);
                if fill_bk {
                    base_dst = bk_px;
                }

                if masked_out {
                    if fill_bk {
                        dst.set_pixel(dx_pos, dy_pos, base_dst);
                    }
                    continue;
                }

                let mut src_px = entry.pixels[src_idx];
                if blend50 {
                    src_px = tint_pixel(src_px, resolved_fg, 1, 2);
                } else if blend25 {
                    src_px = tint_pixel(src_px, resolved_fg, 1, 4);
                }

                let out = composite_src_over(src_px, base_dst, preserve_alpha);
                dst.set_pixel(dx_pos, dy_pos, out);
            }
        }
    }
}

/// Handle table implementing the Win32 `ImageList_*` C-API surface.
#[derive(Debug, Default)]
pub struct ImageListTable {
    next_handle: HImageList,
    lists: BTreeMap<HImageList, ImageList>,
}

impl ImageListTable {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            lists: BTreeMap::new(),
        }
    }

    pub fn image_list_create(
        &mut self,
        cx: i32,
        cy: i32,
        flags: u32,
        initial: i32,
        grow: i32,
    ) -> Option<HImageList> {
        let list = ImageList::create(cx, cy, flags, initial, grow)?;
        let handle = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        self.lists.insert(handle, list);
        Some(handle)
    }

    pub fn image_list_destroy(&mut self, himl: HImageList) -> bool {
        self.lists.remove(&himl).is_some()
    }

    pub fn get(&self, himl: HImageList) -> Option<&ImageList> {
        self.lists.get(&himl)
    }

    pub fn get_mut(&mut self, himl: HImageList) -> Option<&mut ImageList> {
        self.lists.get_mut(&himl)
    }

    pub fn image_list_add(
        &mut self,
        himl: HImageList,
        strip_pixels: &[Rgba32],
        strip_mask: Option<&[u8]>,
    ) -> Option<i32> {
        self.lists.get_mut(&himl)?.add(strip_pixels, strip_mask)
    }

    pub fn image_list_replace_icon(
        &mut self,
        himl: HImageList,
        index: i32,
        pixels: &[Rgba32],
        mask: Option<&[u8]>,
    ) -> Option<i32> {
        self.lists.get_mut(&himl)?.replace_icon(index, pixels, mask)
    }

    pub fn image_list_remove(&mut self, himl: HImageList, index: i32) -> bool {
        self.lists
            .get_mut(&himl)
            .is_some_and(|list| list.remove(index))
    }

    pub fn image_list_get_image_count(&self, himl: HImageList) -> i32 {
        self.lists
            .get(&himl)
            .map_or(0, ImageList::get_image_count)
    }

    pub fn image_list_get_icon_size(&self, himl: HImageList) -> Option<(i32, i32)> {
        self.lists.get(&himl).map(ImageList::get_icon_size)
    }

    pub fn image_list_draw(
        &self,
        himl: HImageList,
        index: i32,
        dst: &mut RgbaSurface,
        x: i32,
        y: i32,
        style: u32,
    ) -> bool {
        self.lists
            .get(&himl)
            .is_some_and(|list| list.draw(index, dst, x, y, style))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn image_list_draw_ex(
        &self,
        himl: HImageList,
        index: i32,
        dst: &mut RgbaSurface,
        x: i32,
        y: i32,
        dx: i32,
        dy: i32,
        rgb_bk: u32,
        rgb_fg: u32,
        style: u32,
    ) -> bool {
        self.lists
            .get(&himl)
            .is_some_and(|list| list.draw_ex(index, dst, x, y, dx, dy, rgb_bk, rgb_fg, style))
    }
}

// ============================================================================
// ToolbarWindow32 (commctrl.h)
// ============================================================================

pub const TBSTYLE_BUTTON: u8 = 0x00;
pub const TBSTYLE_SEP: u8 = 0x01;
pub const TBSTYLE_CHECK: u8 = 0x02;
pub const TBSTYLE_GROUP: u8 = 0x04;
pub const TBSTYLE_CHECKGROUP: u8 = TBSTYLE_GROUP | TBSTYLE_CHECK;
pub const TBSTYLE_DROPDOWN: u8 = 0x08;
pub const TBSTYLE_AUTOSIZE: u8 = 0x10;
pub const BTNS_SHOWTEXT: u8 = 0x40;
pub const BTNS_WHOLEDROPDOWN: u8 = 0x80;

pub const TBSTYLE_TOOLTIPS: u32 = 0x0100;
pub const TBSTYLE_WRAPABLE: u32 = 0x0200;
pub const TBSTYLE_FLAT: u32 = 0x0800;
pub const TBSTYLE_LIST: u32 = 0x1000;
pub const TBSTYLE_TRANSPARENT: u32 = 0x8000;

pub const TBSTATE_CHECKED: u8 = 0x01;
pub const TBSTATE_PRESSED: u8 = 0x02;
pub const TBSTATE_ENABLED: u8 = 0x04;
pub const TBSTATE_HIDDEN: u8 = 0x08;
pub const TBSTATE_INDETERMINATE: u8 = 0x10;
pub const TBSTATE_WRAP: u8 = 0x20;
pub const TBSTATE_ELLIPSES: u8 = 0x40;
pub const TBSTATE_MARKED: u8 = 0x80;

pub const TB_ENABLEBUTTON: u32 = WM_USER + 1;
pub const TB_CHECKBUTTON: u32 = WM_USER + 2;
pub const TB_PRESSBUTTON: u32 = WM_USER + 3;
pub const TB_HIDEBUTTON: u32 = WM_USER + 4;
pub const TB_INDETERMINATE: u32 = WM_USER + 5;
pub const TB_ISBUTTONENABLED: u32 = WM_USER + 9;
pub const TB_ISBUTTONCHECKED: u32 = WM_USER + 10;
pub const TB_SETSTATE: u32 = WM_USER + 17;
pub const TB_GETSTATE: u32 = WM_USER + 18;
pub const TB_DELETEBUTTON: u32 = WM_USER + 22;
pub const TB_BUTTONCOUNT: u32 = WM_USER + 24;
pub const TB_COMMANDTOINDEX: u32 = WM_USER + 25;
pub const TB_GETITEMRECT: u32 = WM_USER + 29;
pub const TB_BUTTONSTRUCTSIZE: u32 = WM_USER + 30;
pub const TB_SETBUTTONSIZE: u32 = WM_USER + 31;
pub const TB_SETBITMAPSIZE: u32 = WM_USER + 32;
pub const TB_AUTOSIZE: u32 = WM_USER + 33;
pub const TB_SETIMAGELIST: u32 = WM_USER + 48;
pub const TB_GETIMAGELIST: u32 = WM_USER + 49;
pub const TB_SETHOTIMAGELIST: u32 = WM_USER + 52;
pub const TB_SETDISABLEDIMAGELIST: u32 = WM_USER + 54;
pub const TB_ADDBUTTONSW: u32 = WM_USER + 68;
pub const TB_HITTEST: u32 = WM_USER + 69;

/// Win32 `TBBUTTON` descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TbButton {
    pub bitmap_index: i32,
    pub command_id: i32,
    pub state: u8,
    pub style: u8,
    pub data: usize,
    pub text: String,
}

impl TbButton {
    pub fn button(bitmap_index: i32, command_id: i32, text: impl Into<String>) -> Self {
        Self {
            bitmap_index,
            command_id,
            state: TBSTATE_ENABLED,
            style: TBSTYLE_BUTTON,
            data: 0,
            text: text.into(),
        }
    }

    pub fn separator(width: i32) -> Self {
        Self {
            bitmap_index: width,
            command_id: 0,
            state: 0,
            style: TBSTYLE_SEP,
            data: 0,
            text: String::new(),
        }
    }
}

/// Exact `ToolbarWindow32` control.
#[derive(Debug, Clone)]
pub struct ToolbarWindow32 {
    pub style: u32,
    pub bounds: Rect,
    button_size: Size,
    bitmap_size: Size,
    padding: Size,
    separator_width: i32,
    image_list: Option<HImageList>,
    hot_image_list: Option<HImageList>,
    disabled_image_list: Option<HImageList>,
    buttons: Vec<TbButton>,
    item_rects: Vec<Rect>,
}

impl ToolbarWindow32 {
    pub fn new(style: u32, width: i32) -> Self {
        Self {
            style,
            bounds: Rect::from_xywh(0, 0, width.max(0), 28),
            button_size: Size::new(24, 22),
            bitmap_size: Size::new(16, 15),
            padding: Size::new(7, 6),
            separator_width: 8,
            image_list: None,
            hot_image_list: None,
            disabled_image_list: None,
            buttons: Vec::new(),
            item_rects: Vec::new(),
        }
    }

    pub fn set_button_size(&mut self, cx: i32, cy: i32) {
        self.button_size = Size::new(cx.max(1), cy.max(1));
        self.recompute_layout();
    }

    pub fn set_bitmap_size(&mut self, cx: i32, cy: i32) {
        self.bitmap_size = Size::new(cx.max(1), cy.max(1));
        self.button_size = Size::new(
            self.button_size.cx.max(self.bitmap_size.cx + self.padding.cx),
            self.button_size.cy.max(self.bitmap_size.cy + self.padding.cy),
        );
        self.recompute_layout();
    }

    /// `TB_SETIMAGELIST`. Returns previous image list handle.
    pub fn set_image_list(&mut self, himl: Option<HImageList>) -> Option<HImageList> {
        let prev = self.image_list;
        self.image_list = himl;
        prev
    }

    /// `TB_GETIMAGELIST`.
    pub const fn get_image_list(&self) -> Option<HImageList> {
        self.image_list
    }

    /// `TB_SETHOTIMAGELIST`.
    pub fn set_hot_image_list(&mut self, himl: Option<HImageList>) -> Option<HImageList> {
        let prev = self.hot_image_list;
        self.hot_image_list = himl;
        prev
    }

    /// `TB_SETDISABLEDIMAGELIST`.
    pub fn set_disabled_image_list(&mut self, himl: Option<HImageList>) -> Option<HImageList> {
        let prev = self.disabled_image_list;
        self.disabled_image_list = himl;
        prev
    }

    /// `TB_ADDBUTTONSW`.
    pub fn add_buttons(&mut self, buttons: &[TbButton]) -> bool {
        self.buttons.extend_from_slice(buttons);
        self.recompute_layout();
        true
    }

    /// `TB_DELETEBUTTON` (by 0-based index).
    pub fn delete_button(&mut self, index: usize) -> bool {
        if index >= self.buttons.len() {
            return false;
        }
        self.buttons.remove(index);
        self.recompute_layout();
        true
    }

    /// `TB_BUTTONCOUNT`.
    pub fn button_count(&self) -> usize {
        self.buttons.len()
    }

    /// `TB_COMMANDTOINDEX`.
    pub fn command_to_index(&self, command_id: i32) -> Option<usize> {
        self.buttons
            .iter()
            .position(|b| (b.style & TBSTYLE_SEP) == 0 && b.command_id == command_id)
    }

    /// `TB_GETSTATE` (by command ID). Returns `-1` if not found.
    pub fn get_state(&self, command_id: i32) -> i32 {
        self.command_to_index(command_id)
            .map_or(-1, |idx| self.buttons[idx].state as i32)
    }

    /// `TB_SETSTATE` (by command ID).
    pub fn set_state(&mut self, command_id: i32, state: u8) -> bool {
        let Some(idx) = self.command_to_index(command_id) else {
            return false;
        };
        let layout_dirty =
            ((self.buttons[idx].state ^ state) & (TBSTATE_HIDDEN | TBSTATE_WRAP)) != 0;
        self.buttons[idx].state = state;
        if layout_dirty {
            self.recompute_layout();
        }
        true
    }

    /// `TB_ENABLEBUTTON`.
    pub fn enable_button(&mut self, command_id: i32, enable: bool) -> bool {
        let Some(idx) = self.command_to_index(command_id) else {
            return false;
        };
        if enable {
            self.buttons[idx].state |= TBSTATE_ENABLED;
        } else {
            self.buttons[idx].state &= !TBSTATE_ENABLED;
        }
        true
    }

    /// `TB_CHECKBUTTON`. Unchecks contiguous `TBSTYLE_GROUP` siblings when checking a group button.
    pub fn check_button(&mut self, command_id: i32, check: bool) -> bool {
        let Some(idx) = self.command_to_index(command_id) else {
            return false;
        };
        if check && (self.buttons[idx].style & TBSTYLE_GROUP) != 0 {
            // Walk backward and forward within the contiguous TBSTYLE_GROUP run.
            let mut left = idx;
            while left > 0 && (self.buttons[left - 1].style & TBSTYLE_GROUP) != 0 {
                left -= 1;
                self.buttons[left].state &= !TBSTATE_CHECKED;
            }
            let mut right = idx + 1;
            while right < self.buttons.len() && (self.buttons[right].style & TBSTYLE_GROUP) != 0 {
                self.buttons[right].state &= !TBSTATE_CHECKED;
                right += 1;
            }
        }
        if check {
            self.buttons[idx].state |= TBSTATE_CHECKED;
        } else {
            self.buttons[idx].state &= !TBSTATE_CHECKED;
        }
        true
    }

    /// `TB_GETITEMRECT` (by 0-based index). Hidden buttons return `None`.
    pub fn get_item_rect(&self, index: usize) -> Option<Rect> {
        let btn = self.buttons.get(index)?;
        if (btn.state & TBSTATE_HIDDEN) != 0 {
            return None;
        }
        self.item_rects.get(index).copied()
    }

    /// `TB_HITTEST`.
    ///
    /// Matches Win32 semantics:
    /// - Returns `>= 0` (the 0-based button index) when `pt` hits a visible non-separator button.
    /// - Returns `-(index as i32 + 1)` when `pt` hits a separator at `index`.
    /// - Returns `-1` (actually `-(count as i32 + 1)` or `-1` when outside; if no item matches,
    ///   returns `-1`).
    pub fn hit_test(&self, pt: Point) -> i32 {
        for (i, (btn, rect)) in self.buttons.iter().zip(self.item_rects.iter()).enumerate() {
            if (btn.state & TBSTATE_HIDDEN) != 0 {
                continue;
            }
            if rect.contains_point(pt) {
                if (btn.style & TBSTYLE_SEP) != 0 {
                    return -(i as i32 + 1);
                }
                return i as i32;
            }
        }
        -1
    }

    /// `TB_AUTOSIZE`: recomputes button rectangles and adjusts `bounds` height to fit all rows.
    pub fn autosize(&mut self) -> Rect {
        self.recompute_layout();
        self.bounds
    }

    fn button_width(&self, btn: &TbButton) -> i32 {
        if (btn.style & TBSTYLE_SEP) != 0 {
            return if btn.bitmap_index > 0 {
                btn.bitmap_index
            } else {
                self.separator_width
            };
        }
        let mut w = self.button_size.cx;
        let show_text = (btn.style & BTNS_SHOWTEXT) != 0 || (self.style & TBSTYLE_LIST) != 0;
        if (btn.style & TBSTYLE_AUTOSIZE) != 0 && show_text && !btn.text.is_empty() {
            let text_px = (btn.text.chars().count() as i32) * 7 + 8;
            w = self.bitmap_size.cx + self.padding.cx + text_px;
        }
        if (btn.style & TBSTYLE_DROPDOWN) != 0 {
            w += 12;
        }
        w.max(self.button_size.cx)
    }

    fn recompute_layout(&mut self) {
        self.item_rects.clear();
        self.item_rects.reserve(self.buttons.len());

        let wrapable = (self.style & TBSTYLE_WRAPABLE) != 0;
        let max_w = self.bounds.width().max(1);
        let row_h = self.button_size.cy;

        let mut x = 0;
        let mut y = 2;
        let mut max_right = 0;

        for btn in &self.buttons {
            if (btn.state & TBSTATE_HIDDEN) != 0 {
                self.item_rects.push(Rect::default());
                continue;
            }
            let w = self.button_width(btn);
            if wrapable && x > 0 && x + w > max_w {
                x = 0;
                y += row_h;
            }
            let rect = Rect::from_xywh(x, y, w, row_h);
            self.item_rects.push(rect);
            x += w;
            if x > max_right {
                max_right = x;
            }
            if (btn.state & TBSTATE_WRAP) != 0 {
                x = 0;
                y += row_h;
            }
        }

        let total_h = (y + row_h + 2).max(row_h + 4);
        self.bounds.bottom = self.bounds.top + total_h;
        if self.bounds.width() == 0 {
            self.bounds.right = self.bounds.left + max_right;
        }
    }
}

// ============================================================================
// ReBarWindow32 (commctrl.h)
// ============================================================================

pub const RBS_TOOLTIPS: u32 = 0x0100;
pub const RBS_VARHEIGHT: u32 = 0x0200;
pub const RBS_BANDBORDERS: u32 = 0x0400;
pub const RBS_FIXEDORDER: u32 = 0x0800;
pub const RBS_AUTOSIZE: u32 = 0x2000;
pub const RBS_VERTICALGRIPPER: u32 = 0x4000;
pub const RBS_DBLCLKTOGGLE: u32 = 0x8000;

pub const RBBS_BREAK: u32 = 0x0001;
pub const RBBS_FIXEDSIZE: u32 = 0x0002;
pub const RBBS_CHILDEDGE: u32 = 0x0004;
pub const RBBS_HIDDEN: u32 = 0x0008;
pub const RBBS_NOVERT: u32 = 0x0010;
pub const RBBS_FIXEDBMP: u32 = 0x0020;
pub const RBBS_VARIABLEHEIGHT: u32 = 0x0040;
pub const RBBS_GRIPPERALWAYS: u32 = 0x0080;
pub const RBBS_NOGRIPPER: u32 = 0x0100;
pub const RBBS_USECHEVRON: u32 = 0x0200;
pub const RBBS_HIDETITLE: u32 = 0x0400;

pub const RBBIM_STYLE: u32 = 0x0001;
pub const RBBIM_COLORS: u32 = 0x0002;
pub const RBBIM_TEXT: u32 = 0x0004;
pub const RBBIM_IMAGE: u32 = 0x0008;
pub const RBBIM_CHILD: u32 = 0x0010;
pub const RBBIM_CHILDSIZE: u32 = 0x0020;
pub const RBBIM_SIZE: u32 = 0x0040;
pub const RBBIM_BACKGROUND: u32 = 0x0080;
pub const RBBIM_ID: u32 = 0x0100;
pub const RBBIM_IDEALSIZE: u32 = 0x0200;
pub const RBBIM_LPARAM: u32 = 0x0400;
pub const RBBIM_HEADERSIZE: u32 = 0x0800;

pub const RBHT_NOWHERE: u32 = 0x0001;
pub const RBHT_CAPTION: u32 = 0x0002;
pub const RBHT_CLIENT: u32 = 0x0003;
pub const RBHT_GRABBER: u32 = 0x0004;
pub const RBHT_CHEVRON: u32 = 0x0008;

pub const RB_DELETEBAND: u32 = WM_USER + 2;
pub const RB_HITTEST: u32 = WM_USER + 8;
pub const RB_GETRECT: u32 = WM_USER + 9;
pub const RB_INSERTBANDW: u32 = WM_USER + 10;
pub const RB_SETBANDINFOW: u32 = WM_USER + 11;
pub const RB_GETBANDCOUNT: u32 = WM_USER + 12;
pub const RB_GETROWCOUNT: u32 = WM_USER + 13;
pub const RB_GETROWHEIGHT: u32 = WM_USER + 14;
pub const RB_IDTOINDEX: u32 = WM_USER + 16;
pub const RB_GETBARHEIGHT: u32 = WM_USER + 27;
pub const RB_SHOWBAND: u32 = WM_USER + 35;

const REBAR_GRIPPER_WIDTH: i32 = 9;
const REBAR_CHEVRON_WIDTH: i32 = 14;

/// Win32 `REBARBANDINFOW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReBarBandInfo {
    pub mask: u32,
    pub style: u32,
    pub clr_fore: u32,
    pub clr_back: u32,
    pub text: String,
    pub image: i32,
    pub hwnd_child: u32,
    pub cx_min_child: i32,
    pub cy_min_child: i32,
    pub cx: i32,
    pub id: u32,
    pub cx_ideal: i32,
    pub lparam: usize,
    pub cx_header: i32,
}

impl Default for ReBarBandInfo {
    fn default() -> Self {
        Self {
            mask: 0,
            style: 0,
            clr_fore: 0,
            clr_back: 0x00D8_E9EC,
            text: String::new(),
            image: -1,
            hwnd_child: 0,
            cx_min_child: 0,
            cy_min_child: 22,
            cx: 0,
            id: 0,
            cx_ideal: 0,
            lparam: 0,
            cx_header: 0,
        }
    }
}

/// Win32 `RBHITTESTINFO` result.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReBarHitTestInfo {
    pub pt: Point,
    pub flags: u32,
    pub band: i32,
}

#[derive(Debug, Clone)]
struct ReBarBandLayout {
    band_rect: Rect,
    gripper_rect: Rect,
    caption_rect: Rect,
    client_rect: Rect,
    chevron_rect: Rect,
}

/// Exact `ReBarWindow32` container (Explorer Menu / Quick Launch / Address / Links bands).
#[derive(Debug, Clone)]
pub struct ReBarWindow32 {
    pub style: u32,
    pub width: i32,
    bands: Vec<ReBarBandInfo>,
    layouts: Vec<ReBarBandLayout>,
    row_heights: Vec<i32>,
    bar_height: i32,
}

impl ReBarWindow32 {
    pub fn new(style: u32, width: i32) -> Self {
        Self {
            style,
            width: width.max(1),
            bands: Vec::new(),
            layouts: Vec::new(),
            row_heights: Vec::new(),
            bar_height: 0,
        }
    }

    pub fn set_width(&mut self, width: i32) {
        self.width = width.max(1);
        self.recompute_layout();
    }

    /// `RB_INSERTBANDW`. Pass `index = -1` to append at the end.
    pub fn insert_band(&mut self, index: i32, info: ReBarBandInfo) -> bool {
        let pos = if index < 0 || (index as usize) >= self.bands.len() {
            self.bands.len()
        } else {
            index as usize
        };
        self.bands.insert(pos, info);
        self.recompute_layout();
        true
    }

    /// `RB_DELETEBAND`.
    pub fn delete_band(&mut self, index: usize) -> bool {
        if index >= self.bands.len() {
            return false;
        }
        self.bands.remove(index);
        self.recompute_layout();
        true
    }

    /// `RB_SETBANDINFOW`. Updates only the fields specified in `info.mask`.
    pub fn set_band_info(&mut self, index: usize, info: &ReBarBandInfo) -> bool {
        let Some(band) = self.bands.get_mut(index) else {
            return false;
        };
        let m = info.mask;
        if (m & RBBIM_STYLE) != 0 {
            band.style = info.style;
        }
        if (m & RBBIM_COLORS) != 0 {
            band.clr_fore = info.clr_fore;
            band.clr_back = info.clr_back;
        }
        if (m & RBBIM_TEXT) != 0 {
            band.text = info.text.clone();
        }
        if (m & RBBIM_IMAGE) != 0 {
            band.image = info.image;
        }
        if (m & RBBIM_CHILD) != 0 {
            band.hwnd_child = info.hwnd_child;
        }
        if (m & RBBIM_CHILDSIZE) != 0 {
            band.cx_min_child = info.cx_min_child;
            band.cy_min_child = info.cy_min_child;
        }
        if (m & RBBIM_SIZE) != 0 {
            band.cx = info.cx;
        }
        if (m & RBBIM_ID) != 0 {
            band.id = info.id;
        }
        if (m & RBBIM_IDEALSIZE) != 0 {
            band.cx_ideal = info.cx_ideal;
        }
        if (m & RBBIM_LPARAM) != 0 {
            band.lparam = info.lparam;
        }
        if (m & RBBIM_HEADERSIZE) != 0 {
            band.cx_header = info.cx_header;
        }
        self.recompute_layout();
        true
    }

    /// `RB_GETBANDCOUNT`.
    pub fn get_band_count(&self) -> usize {
        self.bands.len()
    }

    /// `RB_GETROWCOUNT`.
    pub fn get_row_count(&self) -> usize {
        self.row_heights.len()
    }

    /// `RB_GETROWHEIGHT`.
    pub fn get_row_height(&self, row: usize) -> i32 {
        self.row_heights.get(row).copied().unwrap_or(0)
    }

    /// `RB_GETBARHEIGHT`.
    pub const fn get_bar_height(&self) -> i32 {
        self.bar_height
    }

    /// `RB_SHOWBAND`.
    pub fn show_band(&mut self, index: usize, show: bool) -> bool {
        let Some(band) = self.bands.get_mut(index) else {
            return false;
        };
        if show {
            band.style &= !RBBS_HIDDEN;
        } else {
            band.style |= RBBS_HIDDEN;
        }
        self.recompute_layout();
        true
    }

    /// `RB_GETRECT`.
    pub fn get_band_rect(&self, index: usize) -> Option<Rect> {
        let band = self.bands.get(index)?;
        if (band.style & RBBS_HIDDEN) != 0 {
            return None;
        }
        self.layouts.get(index).map(|l| l.band_rect)
    }

    /// `RB_IDTOINDEX`.
    pub fn id_to_index(&self, id: u32) -> Option<usize> {
        self.bands.iter().position(|b| b.id == id)
    }

    /// `RB_HITTEST`.
    pub fn hit_test(&self, pt: Point) -> ReBarHitTestInfo {
        for (i, (band, layout)) in self.bands.iter().zip(self.layouts.iter()).enumerate() {
            if (band.style & RBBS_HIDDEN) != 0 {
                continue;
            }
            if !layout.band_rect.contains_point(pt) {
                continue;
            }
            let flags = if !layout.gripper_rect.is_empty() && layout.gripper_rect.contains_point(pt)
            {
                RBHT_GRABBER
            } else if !layout.chevron_rect.is_empty() && layout.chevron_rect.contains_point(pt) {
                RBHT_CHEVRON
            } else if !layout.caption_rect.is_empty() && layout.caption_rect.contains_point(pt) {
                RBHT_CAPTION
            } else if layout.client_rect.contains_point(pt) {
                RBHT_CLIENT
            } else {
                RBHT_NOWHERE
            };
            return ReBarHitTestInfo {
                pt,
                flags,
                band: i as i32,
            };
        }
        ReBarHitTestInfo {
            pt,
            flags: RBHT_NOWHERE,
            band: -1,
        }
    }

    fn header_parts(band: &ReBarBandInfo, band_count_in_row: usize) -> (i32, i32) {
        let has_gripper = (band.style & RBBS_NOGRIPPER) == 0
            && ((band.style & RBBS_GRIPPERALWAYS) != 0 || band_count_in_row > 1);
        let gripper_w = if has_gripper { REBAR_GRIPPER_WIDTH } else { 0 };
        let show_title = (band.style & RBBS_HIDETITLE) == 0 && !band.text.is_empty();
        let caption_w = if show_title {
            if band.cx_header > gripper_w {
                band.cx_header - gripper_w
            } else {
                (band.text.chars().count() as i32) * 7 + 8
            }
        } else {
            0
        };
        (gripper_w, caption_w)
    }

    fn recompute_layout(&mut self) {
        self.layouts = vec![
            ReBarBandLayout {
                band_rect: Rect::default(),
                gripper_rect: Rect::default(),
                caption_rect: Rect::default(),
                client_rect: Rect::default(),
                chevron_rect: Rect::default(),
            };
            self.bands.len()
        ];
        self.row_heights.clear();

        // Partition visible bands into rows according to RBBS_BREAK and available width.
        let mut rows: Vec<Vec<usize>> = Vec::new();
        let mut cur_row: Vec<usize> = Vec::new();
        let mut cur_x = 0;

        for (i, band) in self.bands.iter().enumerate() {
            if (band.style & RBBS_HIDDEN) != 0 {
                continue;
            }
            let min_w = (band.cx.max(band.cx_min_child + REBAR_GRIPPER_WIDTH)).max(24);
            let force_break = (band.style & RBBS_BREAK) != 0;
            if !cur_row.is_empty() && (force_break || cur_x + min_w > self.width) {
                rows.push(cur_row);
                cur_row = Vec::new();
                cur_x = 0;
            }
            cur_row.push(i);
            cur_x += min_w;
        }
        if !cur_row.is_empty() {
            rows.push(cur_row);
        }

        let border_gap = if (self.style & RBS_BANDBORDERS) != 0 {
            2
        } else {
            0
        };
        let mut y = 0;

        for (row_idx, row) in rows.iter().enumerate() {
            if row_idx > 0 {
                y += border_gap;
            }
            let row_h = row
                .iter()
                .map(|&idx| {
                    let b = &self.bands[idx];
                    let pad = if (b.style & RBBS_CHILDEDGE) != 0 { 4 } else { 0 };
                    b.cy_min_child.max(20) + pad
                })
                .max()
                .unwrap_or(22);
            self.row_heights.push(row_h);

            let mut x = 0;
            let row_len = row.len();
            for (pos_in_row, &idx) in row.iter().enumerate() {
                let band = &self.bands[idx];
                let (gripper_w, caption_w) = Self::header_parts(band, row_len);
                let is_last = pos_in_row + 1 == row_len;
                let band_w = if is_last {
                    (self.width - x).max(gripper_w + caption_w + band.cx_min_child)
                } else {
                    let desired = if band.cx > 0 {
                        band.cx
                    } else {
                        gripper_w + caption_w + band.cx_min_child.max(80)
                    };
                    desired.min((self.width - x).max(1))
                };

                let band_rect = Rect::from_xywh(x, y, band_w, row_h);
                let gripper_rect = if gripper_w > 0 {
                    Rect::from_xywh(x, y, gripper_w, row_h)
                } else {
                    Rect::default()
                };
                let caption_rect = if caption_w > 0 {
                    Rect::from_xywh(x + gripper_w, y, caption_w, row_h)
                } else {
                    Rect::default()
                };

                let client_x = x + gripper_w + caption_w;
                let avail_client_w = (band_rect.right - client_x).max(0);
                let needs_chevron = (band.style & RBBS_USECHEVRON) != 0
                    && band.cx_ideal > 0
                    && avail_client_w < band.cx_ideal;
                let chevron_w = if needs_chevron {
                    REBAR_CHEVRON_WIDTH.min(avail_client_w)
                } else {
                    0
                };
                let chevron_rect = if chevron_w > 0 {
                    Rect::from_xywh(band_rect.right - chevron_w, y, chevron_w, row_h)
                } else {
                    Rect::default()
                };
                let client_rect =
                    Rect::from_xywh(client_x, y, (avail_client_w - chevron_w).max(0), row_h);

                self.layouts[idx] = ReBarBandLayout {
                    band_rect,
                    gripper_rect,
                    caption_rect,
                    client_rect,
                    chevron_rect,
                };
                x += band_w;
            }
            y += row_h;
        }

        self.bar_height = y;
    }
}

// ============================================================================
// msctls_statusbar32 (commctrl.h)
// ============================================================================

pub const SB_SETPARTS: u32 = WM_USER + 4;
pub const SB_GETPARTS: u32 = WM_USER + 6;
pub const SB_GETBORDERS: u32 = WM_USER + 7;
pub const SB_SETMINHEIGHT: u32 = WM_USER + 8;
pub const SB_SIMPLE: u32 = WM_USER + 9;
pub const SB_GETRECT: u32 = WM_USER + 10;
pub const SB_SETTEXTW: u32 = WM_USER + 11;
pub const SB_GETTEXTW: u32 = WM_USER + 13;
pub const SB_ISSIMPLE: u32 = WM_USER + 14;

pub const SB_SIMPLEID: u32 = 0x00FF;
pub const SBT_NOBORDERS: u32 = 0x0100;
pub const SBT_POPOUT: u32 = 0x0200;
pub const SBT_RTLREADING: u32 = 0x0400;
pub const SBT_NOTABPARSING: u32 = 0x0800;
pub const SBT_OWNERDRAW: u32 = 0x1000;

/// Exact `msctls_statusbar32` control.
#[derive(Debug, Clone)]
pub struct StatusBar32 {
    pub bounds: Rect,
    parts_right: Vec<i32>,
    part_texts: Vec<(String, u32)>,
    simple_mode: bool,
    simple_text: (String, u32),
    borders: [i32; 3],
}

impl StatusBar32 {
    pub fn new(width: i32, height: i32) -> Self {
        Self {
            bounds: Rect::from_xywh(0, 0, width.max(0), height.max(18)),
            parts_right: vec![-1],
            part_texts: vec![(String::new(), 0)],
            simple_mode: false,
            simple_text: (String::new(), 0),
            borders: [0, 2, 2],
        }
    }

    /// `SB_SETPARTS`. Up to 256 parts; `-1` stretches the last part to the right edge.
    pub fn set_parts(&mut self, right_edges: &[i32]) -> bool {
        if right_edges.is_empty() || right_edges.len() > 256 {
            return false;
        }
        self.parts_right = right_edges.to_vec();
        self.part_texts.resize(right_edges.len(), (String::new(), 0));
        true
    }

    /// `SB_GETPARTS`.
    pub fn get_parts(&self) -> &[i32] {
        &self.parts_right
    }

    /// `SB_SETTEXTW`. Low byte of `part_and_type` is part index (or `SB_SIMPLEID = 255`);
    /// high bits carry `SBT_*` drawing flags.
    pub fn set_text(&mut self, part_and_type: u32, text: impl Into<String>) -> bool {
        let part = part_and_type & 0x00FF;
        let flags = part_and_type & 0xFF00;
        if part == SB_SIMPLEID {
            self.simple_text = (text.into(), flags);
            return true;
        }
        let Some(slot) = self.part_texts.get_mut(part as usize) else {
            return false;
        };
        *slot = (text.into(), flags);
        true
    }

    /// `SB_GETTEXTW`. Returns `(text, flags)` for the given part.
    pub fn get_text(&self, part: usize) -> Option<(&str, u32)> {
        if self.simple_mode && part == 0 {
            return Some((self.simple_text.0.as_str(), self.simple_text.1));
        }
        self.part_texts
            .get(part)
            .map(|(s, f)| (s.as_str(), *f))
    }

    /// `SB_GETRECT`.
    pub fn get_rect(&self, part: usize) -> Option<Rect> {
        let right_edge = *self.parts_right.get(part)?;
        let h_border = self.borders[0];
        let v_border = self.borders[1];
        let gap = self.borders[2];

        let left = if part == 0 {
            h_border
        } else {
            let prev = self.parts_right[part - 1];
            if prev < 0 {
                self.bounds.width()
            } else {
                prev + gap
            }
        };
        let right = if right_edge < 0 {
            self.bounds.width() - h_border
        } else {
            right_edge.min(self.bounds.width())
        };
        Some(Rect::new(
            left,
            v_border,
            right.max(left),
            (self.bounds.height() - v_border).max(v_border),
        ))
    }

    /// `SB_SIMPLE`.
    pub fn set_simple(&mut self, simple: bool) {
        self.simple_mode = simple;
    }

    /// `SB_ISSIMPLE`.
    pub const fn is_simple(&self) -> bool {
        self.simple_mode
    }
}

// ============================================================================
// msctls_progress32 (commctrl.h)
// ============================================================================

pub const PBM_SETRANGE: u32 = WM_USER + 1;
pub const PBM_SETPOS: u32 = WM_USER + 2;
pub const PBM_DELTAPOS: u32 = WM_USER + 3;
pub const PBM_SETSTEP: u32 = WM_USER + 4;
pub const PBM_STEPIT: u32 = WM_USER + 5;
pub const PBM_SETRANGE32: u32 = WM_USER + 6;
pub const PBM_GETRANGE: u32 = WM_USER + 7;
pub const PBM_GETPOS: u32 = WM_USER + 8;
pub const PBM_SETBARCOLOR: u32 = WM_USER + 9;
pub const PBM_SETMARQUEE: u32 = WM_USER + 10;
pub const PBM_GETSTEP: u32 = WM_USER + 13;
pub const PBM_SETSTATE: u32 = WM_USER + 16;
pub const PBM_GETSTATE: u32 = WM_USER + 17;

pub const PBST_NORMAL: u32 = 1;
pub const PBST_ERROR: u32 = 2;
pub const PBST_PAUSED: u32 = 3;

pub const PBS_SMOOTH: u32 = 0x01;
pub const PBS_VERTICAL: u32 = 0x04;
pub const PBS_MARQUEE: u32 = 0x08;
pub const PBS_SMOOTHREVERSE: u32 = 0x10;

/// Exact `msctls_progress32` control.
#[derive(Debug, Clone)]
pub struct ProgressBar32 {
    pub style: u32,
    min: i32,
    max: i32,
    pos: i32,
    step: i32,
    state: u32,
    marquee_active: bool,
    marquee_interval_ms: u32,
    marquee_phase: u32,
}

impl ProgressBar32 {
    pub fn new(style: u32) -> Self {
        Self {
            style,
            min: 0,
            max: 100,
            pos: 0,
            step: 10,
            state: PBST_NORMAL,
            marquee_active: false,
            marquee_interval_ms: 30,
            marquee_phase: 0,
        }
    }

    /// `PBM_SETRANGE32`. Returns the previous `(min, max)` range.
    pub fn set_range32(&mut self, min: i32, max: i32) -> (i32, i32) {
        let prev = (self.min, self.max);
        let (lo, hi) = if min <= max { (min, max) } else { (max, min) };
        self.min = lo;
        self.max = hi;
        self.pos = self.pos.clamp(self.min, self.max);
        prev
    }

    /// `PBM_GETRANGE`.
    pub const fn get_range(&self) -> (i32, i32) {
        (self.min, self.max)
    }

    /// `PBM_SETPOS`. Clamps to `[min, max]` and returns previous position.
    pub fn set_pos(&mut self, pos: i32) -> i32 {
        let prev = self.pos;
        self.pos = pos.clamp(self.min, self.max);
        prev
    }

    /// `PBM_GETPOS`.
    pub const fn get_pos(&self) -> i32 {
        self.pos
    }

    /// `PBM_DELTAPOS`. Adds `delta` (clamped) and returns previous position.
    pub fn delta_pos(&mut self, delta: i32) -> i32 {
        let next = self.pos.saturating_add(delta);
        self.set_pos(next)
    }

    /// `PBM_SETSTEP`. Returns previous step increment.
    pub fn set_step(&mut self, step: i32) -> i32 {
        let prev = self.step;
        self.step = step;
        prev
    }

    /// `PBM_GETSTEP`.
    pub const fn get_step(&self) -> i32 {
        self.step
    }

    /// `PBM_STEPIT`. Advances by `step`, wrapping around to `min` when passing `max`
    /// (matching Win32 `PBM_STEPIT` semantics). Returns previous position.
    pub fn step_it(&mut self) -> i32 {
        let prev = self.pos;
        let span = (self.max as i64) - (self.min as i64);
        if span <= 0 {
            self.pos = self.min;
            return prev;
        }
        let next = (self.pos as i64) + (self.step as i64);
        if next > self.max as i64 {
            let wrapped = self.min as i64 + ((next - self.min as i64) % (span + 1));
            self.pos = wrapped as i32;
        } else if next < self.min as i64 {
            self.pos = self.min;
        } else {
            self.pos = next as i32;
        }
        prev
    }

    /// `PBM_SETMARQUEE`.
    pub fn set_marquee(&mut self, enable: bool, interval_ms: u32) -> bool {
        self.marquee_active = enable;
        self.marquee_interval_ms = if interval_ms == 0 { 30 } else { interval_ms };
        true
    }

    pub const fn is_marquee_active(&self) -> bool {
        self.marquee_active
    }

    pub const fn marquee_interval_ms(&self) -> u32 {
        self.marquee_interval_ms
    }

    /// Advance marquee animation phase by `elapsed_ms`.
    pub fn tick_marquee(&mut self, elapsed_ms: u32) -> u32 {
        if self.marquee_active && self.state == PBST_NORMAL && self.marquee_interval_ms > 0 {
            let steps = elapsed_ms / self.marquee_interval_ms;
            self.marquee_phase = self.marquee_phase.wrapping_add(steps) % 100;
        }
        self.marquee_phase
    }

    /// `PBM_SETSTATE`. Returns previous state (`PBST_NORMAL`, `PBST_ERROR`, or `PBST_PAUSED`).
    pub fn set_state(&mut self, state: u32) -> u32 {
        let prev = self.state;
        if matches!(state, PBST_NORMAL | PBST_ERROR | PBST_PAUSED) {
            self.state = state;
        }
        prev
    }

    /// `PBM_GETSTATE`.
    pub const fn get_state(&self) -> u32 {
        self.state
    }

    /// Normalized completion ratio in `[0.0, 1.0]`.
    pub fn fraction(&self) -> f32 {
        let span = (self.max as i64) - (self.min as i64);
        if span <= 0 {
            return 0.0;
        }
        (((self.pos as i64) - (self.min as i64)) as f64 / (span as f64)) as f32
    }
}
