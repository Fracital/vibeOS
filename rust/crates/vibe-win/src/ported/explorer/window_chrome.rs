#![forbid(unsafe_code)]

//! Shared 6-era File Explorer window chrome RGBA32 renderer.
//!
//! Renders authentic per-era Windows File Explorer surfaces for both `vibe-box`
//! and `vibe-wasm`, delegating all text output to [`crate::ported::text_render`]
//! so hosts get anti-aliased TrueType glyphs automatically.

use std::cmp::Ordering;

pub use crate::ported::edition_app_variants::{Rect, Rgba};
use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

/// All 6 supported File Explorer visual eras.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ExplorerEra {
    Win31FileManager,
    Classic9x2k,
    WinXpLuna,
    Win7Aero,
    Win81_10Ribbon,
    Win11WinUi3,
}

impl ExplorerEra {
    pub const ALL: [ExplorerEra; 6] = [
        ExplorerEra::Win31FileManager,
        ExplorerEra::Classic9x2k,
        ExplorerEra::WinXpLuna,
        ExplorerEra::Win7Aero,
        ExplorerEra::Win81_10Ribbon,
        ExplorerEra::Win11WinUi3,
    ];
}

/// A single row in the Explorer file/folder list view.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerItem {
    pub name: String,
    pub is_dir: bool,
    pub date_modified: String,
    pub item_type: String,
    pub size_label: String,
    pub selected: bool,
}

/// Input view model describing the current Explorer window state.
#[derive(Debug, Clone)]
pub struct ExplorerViewModel<'a> {
    pub era: ExplorerEra,
    pub current_path: &'a str,
    pub address_text: &'a str,
    pub search_text: &'a str,
    pub nav_items: &'a [&'a str],
    pub items: &'a [ExplorerItem],
    pub status_text: &'a str,
    pub can_back: bool,
    pub can_forward: bool,
    pub active_tab_title: &'a str,
    pub hover_pos: Option<(i32, i32)>,
    pub scroll_y: i32,
}

/// Interactive hit-test rectangles returned alongside the rendered RGBA32 frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExplorerHitZones {
    pub back_btn: Option<Rect>,
    pub forward_btn: Option<Rect>,
    pub up_btn: Option<Rect>,
    pub address_bar: Rect,
    pub search_box: Option<Rect>,
    pub nav_rects: Vec<(usize, Rect)>,
    pub item_rects: Vec<(usize, Rect)>,
    pub command_btns: Vec<(String, Rect)>,
    pub column_header_rects: Vec<(usize, Rect)>,
}

impl Default for ExplorerHitZones {
    fn default() -> Self {
        Self {
            back_btn: None,
            forward_btn: None,
            up_btn: None,
            address_bar: Rect::new(0, 0, 0, 0),
            search_box: None,
            nav_rects: Vec::new(),
            item_rects: Vec::new(),
            command_btns: Vec::new(),
            column_header_rects: Vec::new(),
        }
    }
}

/// Sorts Explorer items in place using Windows Explorer column sorting rules.
///
/// Folders always stay grouped together: first when `ascending` is true and
/// last when `ascending` is false. Column indices follow the standard order:
/// - `0`: case-insensitive natural Name sort
/// - `1`: Date modified sort
/// - `2`: Type sort
/// - `3`: Numeric Size sort (`B`, `KB`, `MB`, `GB`, `TB`)
pub fn sort_explorer_items(items: &mut [ExplorerItem], col: usize, ascending: bool) {
    items.sort_by(|a, b| {
        let dir_ord = if ascending {
            b.is_dir.cmp(&a.is_dir)
        } else {
            a.is_dir.cmp(&b.is_dir)
        };
        if dir_ord != Ordering::Equal {
            return dir_ord;
        }
        let primary = match col {
            1 => compare_date_modified(&a.date_modified, &b.date_modified),
            2 => natural_cmp_ignore_case(&a.item_type, &b.item_type),
            3 => parse_size_bytes(&a.size_label).cmp(&parse_size_bytes(&b.size_label)),
            _ => natural_cmp_ignore_case(&a.name, &b.name),
        };
        let directed = if ascending { primary } else { primary.reverse() };
        directed.then_with(|| natural_cmp_ignore_case(&a.name, &b.name))
    });
}

/// Case-insensitive natural string comparison (Windows `StrCmpLogicalW` style).
fn natural_cmp_ignore_case(a: &str, b: &str) -> Ordering {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let mut i = 0;
    let mut j = 0;

    while i < ab.len() && j < bb.len() {
        let ca = ab[i];
        let cb = bb[j];
        if ca.is_ascii_digit() && cb.is_ascii_digit() {
            let i_start = i;
            while i < ab.len() && ab[i].is_ascii_digit() {
                i += 1;
            }
            let j_start = j;
            while j < bb.len() && bb[j].is_ascii_digit() {
                j += 1;
            }
            let da = &ab[i_start..i];
            let db = &bb[j_start..j];
            let ta = trim_leading_zeros(da);
            let tb = trim_leading_zeros(db);
            let ord = ta
                .len()
                .cmp(&tb.len())
                .then_with(|| ta.cmp(tb))
                .then_with(|| da.len().cmp(&db.len()));
            if ord != Ordering::Equal {
                return ord;
            }
        } else {
            let ord = ca.to_ascii_lowercase().cmp(&cb.to_ascii_lowercase());
            if ord != Ordering::Equal {
                return ord;
            }
            i += 1;
            j += 1;
        }
    }

    ab.len().cmp(&bb.len()).then_with(|| a.cmp(b))
}

#[inline]
fn trim_leading_zeros(digits: &[u8]) -> &[u8] {
    let first_nonzero = digits.iter().position(|&b| b != b'0').unwrap_or(digits.len());
    &digits[first_nonzero..]
}

/// Parses common Explorer date strings (`MM/DD/YYYY HH:MM AM/PM` or `YYYY-MM-DD HH:MM`)
/// into a sortable `(year, month, day, hour24, minute)` tuple.
fn parse_date_key(s: &str) -> Option<(u32, u8, u8, u8, u8)> {
    let mut parts = s.split_whitespace();
    let date_part = parts.next()?;
    let (year, month, day) = if let Some((m_s, rest)) = date_part.split_once('/') {
        let (d_s, y_s) = rest.split_once('/')?;
        (y_s.parse::<u32>().ok()?, m_s.parse::<u8>().ok()?, d_s.parse::<u8>().ok()?)
    } else if let Some((y_s, rest)) = date_part.split_once('-') {
        let (m_s, d_s) = rest.split_once('-')?;
        (y_s.parse::<u32>().ok()?, m_s.parse::<u8>().ok()?, d_s.parse::<u8>().ok()?)
    } else {
        return None;
    };

    let (mut hour, minute) = if let Some(time_part) = parts.next() {
        let mut t = time_part.split(':');
        let h = t.next()?.parse::<u8>().ok()?;
        let m = t.next().and_then(|v| v.parse::<u8>().ok()).unwrap_or(0);
        (h, m)
    } else {
        (0, 0)
    };

    if let Some(meridiem) = parts.next() {
        if meridiem.eq_ignore_ascii_case("AM") {
            if hour == 12 {
                hour = 0;
            }
        } else if meridiem.eq_ignore_ascii_case("PM") && hour < 12 {
            hour = hour.saturating_add(12);
        }
    }

    Some((year, month, day, hour, minute))
}

fn compare_date_modified(a: &str, b: &str) -> Ordering {
    match (parse_date_key(a), parse_date_key(b)) {
        (Some(ka), Some(kb)) => ka.cmp(&kb),
        (Some(_), None) => Ordering::Greater,
        (None, Some(_)) => Ordering::Less,
        (None, None) => natural_cmp_ignore_case(a, b),
    }
}

/// Parses human-readable file size labels (`512 B`, `2 KB`, `1.5 MB`, `4 GB`) into bytes.
fn parse_size_bytes(label: &str) -> u64 {
    let trimmed = label.trim();
    if trimmed.is_empty() {
        return 0;
    }

    let mut num_end = 0;
    for (idx, ch) in trimmed.char_indices() {
        if ch.is_ascii_digit() || ch == '.' || ch == ',' {
            num_end = idx + ch.len_utf8();
        } else {
            break;
        }
    }
    if num_end == 0 {
        return 0;
    }

    let num_str: String = trimmed[..num_end].chars().filter(|&c| c != ',').collect();
    let unit = trimmed[num_end..].trim();
    let mult: u64 = if unit.is_empty()
        || unit.eq_ignore_ascii_case("B")
        || unit.eq_ignore_ascii_case("BYTE")
        || unit.eq_ignore_ascii_case("BYTES")
    {
        1
    } else if unit.eq_ignore_ascii_case("KB")
        || unit.eq_ignore_ascii_case("K")
        || unit.eq_ignore_ascii_case("KIB")
    {
        1024
    } else if unit.eq_ignore_ascii_case("MB")
        || unit.eq_ignore_ascii_case("M")
        || unit.eq_ignore_ascii_case("MIB")
    {
        1024 * 1024
    } else if unit.eq_ignore_ascii_case("GB")
        || unit.eq_ignore_ascii_case("G")
        || unit.eq_ignore_ascii_case("GIB")
    {
        1024 * 1024 * 1024
    } else if unit.eq_ignore_ascii_case("TB")
        || unit.eq_ignore_ascii_case("T")
        || unit.eq_ignore_ascii_case("TIB")
    {
        1024 * 1024 * 1024 * 1024
    } else {
        1
    };

    if let Ok(int_val) = num_str.parse::<u64>() {
        int_val.saturating_mul(mult)
    } else if let Ok(float_val) = num_str.parse::<f64>() {
        if float_val.is_finite() && float_val > 0.0 {
            (float_val * (mult as f64)).round() as u64
        } else {
            0
        }
    } else {
        0
    }
}

/// Renders a complete File Explorer client frame for `vm.era` into an RGBA32 buffer
/// (`width * height * 4` bytes) with default ascending Name sort indicator.
pub fn render_explorer_window_rgba32(
    vm: &ExplorerViewModel<'_>,
    width: u32,
    height: u32,
) -> (Vec<u8>, ExplorerHitZones) {
    render_explorer_window_sorted_rgba32(vm, width, height, 0, true)
}

/// Renders a complete File Explorer client frame for `vm.era` into an RGBA32 buffer
/// (`width * height * 4` bytes), drawing an ascending or descending sort chevron on
/// `sort_col` and returning all interactive hit zones including `column_header_rects`.
pub fn render_explorer_window_sorted_rgba32(
    vm: &ExplorerViewModel<'_>,
    width: u32,
    height: u32,
    sort_col: usize,
    sort_asc: bool,
) -> (Vec<u8>, ExplorerHitZones) {
    let mut zones = ExplorerHitZones::default();
    if width == 0 || height == 0 {
        return (Vec::new(), zones);
    }
    let mut surface = Surface::new(width, height);
    match vm.era {
        ExplorerEra::Win31FileManager => render_win31(&mut surface, vm, &mut zones, sort_col, sort_asc),
        ExplorerEra::Classic9x2k => render_classic_9x2k(&mut surface, vm, &mut zones, sort_col, sort_asc),
        ExplorerEra::WinXpLuna => render_winxp_luna(&mut surface, vm, &mut zones, sort_col, sort_asc),
        ExplorerEra::Win7Aero => render_win7_aero(&mut surface, vm, &mut zones, sort_col, sort_asc),
        ExplorerEra::Win81_10Ribbon => render_win81_10_ribbon(&mut surface, vm, &mut zones, sort_col, sort_asc),
        ExplorerEra::Win11WinUi3 => render_win11_winui3(&mut surface, vm, &mut zones, sort_col, sort_asc),
    }
    (surface.pixels, zones)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FolderIconStyle {
    Classic,
    XpLuna,
    Aero,
    Fluent,
}

struct Surface {
    pixels: Vec<u8>,
    w: i32,
    h: i32,
}

impl Surface {
    fn new(width: u32, height: u32) -> Self {
        let len = (width as usize)
            .saturating_mul(height as usize)
            .saturating_mul(4);
        Self {
            pixels: vec![0u8; len],
            w: width as i32,
            h: height as i32,
        }
    }

    #[inline]
    fn put_px(&mut self, x: i32, y: i32, color: Rgba) {
        if x < 0 || y < 0 || x >= self.w || y >= self.h || color.a == 0 {
            return;
        }
        let idx = ((y as usize) * (self.w as usize) + (x as usize)) * 4;
        if idx + 3 >= self.pixels.len() {
            return;
        }
        if color.a == 255 {
            self.pixels[idx] = color.r;
            self.pixels[idx + 1] = color.g;
            self.pixels[idx + 2] = color.b;
            self.pixels[idx + 3] = 255;
        } else {
            let bg = Rgba::new(
                self.pixels[idx],
                self.pixels[idx + 1],
                self.pixels[idx + 2],
                255,
            );
            let out = color.blend_over(bg);
            self.pixels[idx] = out.r;
            self.pixels[idx + 1] = out.g;
            self.pixels[idx + 2] = out.b;
            self.pixels[idx + 3] = 255;
        }
    }

    fn fill_rect(&mut self, r: Rect, color: Rgba) {
        if r.is_empty() {
            return;
        }
        let x0 = r.x.max(0);
        let y0 = r.y.max(0);
        let x1 = r.right().min(self.w);
        let y1 = r.bottom().min(self.h);
        for y in y0..y1 {
            for x in x0..x1 {
                self.put_px(x, y, color);
            }
        }
    }

    fn draw_hline(&mut self, x0: i32, x1: i32, y: i32, color: Rgba) {
        if y < 0 || y >= self.h || x1 < x0 {
            return;
        }
        let sx = x0.max(0);
        let ex = x1.min(self.w - 1);
        for x in sx..=ex {
            self.put_px(x, y, color);
        }
    }

    fn draw_vline(&mut self, x: i32, y0: i32, y1: i32, color: Rgba) {
        if x < 0 || x >= self.w || y1 < y0 {
            return;
        }
        let sy = y0.max(0);
        let ey = y1.min(self.h - 1);
        for y in sy..=ey {
            self.put_px(x, y, color);
        }
    }

    fn stroke_rect(&mut self, r: Rect, color: Rgba) {
        if r.is_empty() {
            return;
        }
        self.draw_hline(r.x, r.right() - 1, r.y, color);
        self.draw_hline(r.x, r.right() - 1, r.bottom() - 1, color);
        self.draw_vline(r.x, r.y, r.bottom() - 1, color);
        self.draw_vline(r.right() - 1, r.y, r.bottom() - 1, color);
    }

    fn fill_vgrad(&mut self, r: Rect, top: Rgba, bottom: Rgba) {
        if r.is_empty() {
            return;
        }
        let denom = (r.h - 1).max(1);
        for dy in 0..r.h {
            let t = ((dy * 255) / denom).clamp(0, 255) as u8;
            let c = top.lerp(bottom, t);
            self.draw_hline(r.x, r.right() - 1, r.y + dy, c);
        }
    }

    fn fill_rounded_vgrad(&mut self, r: Rect, radius: u8, top: Rgba, bottom: Rgba) {
        if r.is_empty() {
            return;
        }
        let rad = (radius as i32).min(r.w / 2).min(r.h / 2).max(0);
        let denom = (r.h - 1).max(1);
        for dy in 0..r.h {
            let t = ((dy * 255) / denom).clamp(0, 255) as u8;
            let c = top.lerp(bottom, t);
            let inset = rounded_inset(dy, r.h, rad);
            self.draw_hline(r.x + inset, r.right() - 1 - inset, r.y + dy, c);
        }
    }

    fn fill_rounded_rect(&mut self, r: Rect, radius: u8, color: Rgba) {
        self.fill_rounded_vgrad(r, radius, color, color);
    }

    fn fill_top_rounded_vgrad(&mut self, r: Rect, radius: u8, top: Rgba, bottom: Rgba) {
        if r.is_empty() {
            return;
        }
        let rad = (radius as i32).min(r.w / 2).min(r.h).max(0);
        let denom = (r.h - 1).max(1);
        for dy in 0..r.h {
            let t = ((dy * 255) / denom).clamp(0, 255) as u8;
            let c = top.lerp(bottom, t);
            let inset = if dy < rad {
                rounded_inset_top(dy, rad)
            } else {
                0
            };
            self.draw_hline(r.x + inset, r.right() - 1 - inset, r.y + dy, c);
        }
    }

    fn stroke_rounded_rect(&mut self, r: Rect, radius: u8, color: Rgba) {
        if r.is_empty() {
            return;
        }
        let rad = (radius as i32).min(r.w / 2).min(r.h / 2).max(0);
        if rad == 0 {
            self.stroke_rect(r, color);
            return;
        }
        for dy in 0..r.h {
            let inset = rounded_inset(dy, r.h, rad);
            let y = r.y + dy;
            if dy == 0 || dy == r.h - 1 {
                self.draw_hline(r.x + inset, r.right() - 1 - inset, y, color);
            } else {
                self.put_px(r.x + inset, y, color);
                self.put_px(r.right() - 1 - inset, y, color);
            }
        }
    }

    fn draw_bevel_raised(&mut self, r: Rect) {
        if r.w < 2 || r.h < 2 {
            return;
        }
        let hi = Rgba::from_hex(0xFFFFFF);
        let hi2 = Rgba::from_hex(0xDFDFDF);
        let sh = Rgba::from_hex(0x808080);
        let dk = Rgba::from_hex(0x404040);
        self.draw_hline(r.x, r.right() - 1, r.y, hi);
        self.draw_vline(r.x, r.y, r.bottom() - 1, hi);
        self.draw_hline(r.x, r.right() - 1, r.bottom() - 1, dk);
        self.draw_vline(r.right() - 1, r.y, r.bottom() - 1, dk);
        if r.w >= 4 && r.h >= 4 {
            let inner = r.inset(1, 1);
            self.draw_hline(inner.x, inner.right() - 1, inner.y, hi2);
            self.draw_vline(inner.x, inner.y, inner.bottom() - 1, hi2);
            self.draw_hline(inner.x, inner.right() - 1, inner.bottom() - 1, sh);
            self.draw_vline(inner.right() - 1, inner.y, inner.bottom() - 1, sh);
        }
    }

    fn draw_bevel_sunken(&mut self, r: Rect) {
        if r.w < 2 || r.h < 2 {
            return;
        }
        let sh = Rgba::from_hex(0x808080);
        let dk = Rgba::from_hex(0x404040);
        let hi = Rgba::from_hex(0xFFFFFF);
        let hi2 = Rgba::from_hex(0xDFDFDF);
        self.draw_hline(r.x, r.right() - 1, r.y, sh);
        self.draw_vline(r.x, r.y, r.bottom() - 1, sh);
        self.draw_hline(r.x, r.right() - 1, r.bottom() - 1, hi);
        self.draw_vline(r.right() - 1, r.y, r.bottom() - 1, hi);
        if r.w >= 4 && r.h >= 4 {
            let inner = r.inset(1, 1);
            self.draw_hline(inner.x, inner.right() - 1, inner.y, dk);
            self.draw_vline(inner.x, inner.y, inner.bottom() - 1, dk);
            self.draw_hline(inner.x, inner.right() - 1, inner.bottom() - 1, hi2);
            self.draw_vline(inner.right() - 1, inner.y, inner.bottom() - 1, hi2);
        }
    }

    fn fill_circle_vgrad(&mut self, cx: i32, cy: i32, rad: i32, top: Rgba, bottom: Rgba, border: Rgba) {
        if rad <= 0 {
            return;
        }
        let r2 = rad * rad;
        let inner_r2 = (rad - 1).max(0) * (rad - 1).max(0);
        let denom = (rad * 2).max(1);
        for dy in -rad..=rad {
            let t = (((dy + rad) * 255) / denom).clamp(0, 255) as u8;
            let fill = top.lerp(bottom, t);
            for dx in -rad..=rad {
                let d2 = dx * dx + dy * dy;
                if d2 <= r2 {
                    let c = if d2 >= inner_r2 { border } else { fill };
                    self.put_px(cx + dx, cy + dy, c);
                }
            }
        }
        // Subtle glossy upper specular highlight.
        let gloss_y = cy - rad / 2;
        let gloss_span = (rad / 2).max(1);
        for dx in -gloss_span..=gloss_span {
            self.put_px(cx + dx, gloss_y, Rgba::from_hex_alpha(0xFFFFFF, 110));
        }
    }

    fn draw_text(&mut self, x: i32, y: i32, text: &str, color: Rgba, style: TextStyle, max_x: i32) {
        if text.is_empty() || max_x <= x {
            return;
        }
        draw_text_rgba32(
            &mut self.pixels,
            self.w as usize,
            x,
            y,
            text,
            [color.r, color.g, color.b, color.a],
            style,
            max_x.min(self.w),
        );
    }

    fn draw_arrow_left(&mut self, cx: i32, cy: i32, color: Rgba) {
        self.draw_hline(cx - 3, cx + 4, cy, color);
        self.draw_hline(cx - 2, cx + 4, cy - 1, color);
        self.draw_hline(cx - 2, cx + 4, cy + 1, color);
        for d in 1..=3 {
            self.put_px(cx - 3 + d, cy - d, color);
            self.put_px(cx - 3 + d, cy + d, color);
            self.put_px(cx - 2 + d, cy - d, color);
            self.put_px(cx - 2 + d, cy + d, color);
        }
    }

    fn draw_arrow_right(&mut self, cx: i32, cy: i32, color: Rgba) {
        self.draw_hline(cx - 4, cx + 3, cy, color);
        self.draw_hline(cx - 4, cx + 2, cy - 1, color);
        self.draw_hline(cx - 4, cx + 2, cy + 1, color);
        for d in 1..=3 {
            self.put_px(cx + 3 - d, cy - d, color);
            self.put_px(cx + 3 - d, cy + d, color);
            self.put_px(cx + 2 - d, cy - d, color);
            self.put_px(cx + 2 - d, cy + d, color);
        }
    }

    fn draw_arrow_up(&mut self, cx: i32, cy: i32, color: Rgba) {
        self.draw_vline(cx, cy - 3, cy + 4, color);
        for d in 1..=3 {
            self.put_px(cx - d, cy - 3 + d, color);
            self.put_px(cx + d, cy - 3 + d, color);
        }
    }

    fn draw_chevron_right(&mut self, x: i32, cy: i32, color: Rgba) {
        for d in 0..=2 {
            self.put_px(x + d, cy - 2 + d, color);
            self.put_px(x + d, cy + 2 - d, color);
        }
    }

    fn draw_sort_chevron(&mut self, cx: i32, cy: i32, ascending: bool, color: Rgba) {
        if ascending {
            for row in 0..4 {
                let y = cy - 2 + row;
                self.draw_hline(cx - row, cx + row, y, color);
            }
        } else {
            for row in 0..4 {
                let y = cy - 1 + row;
                let half = 3 - row;
                self.draw_hline(cx - half, cx + half, y, color);
            }
        }
    }

    fn draw_magnifying_glass(&mut self, cx: i32, cy: i32, color: Rgba) {
        for dy in -3..=3 {
            for dx in -3..=3 {
                let d2 = dx * dx + dy * dy;
                if (6..=10).contains(&d2) {
                    self.put_px(cx + dx, cy + dy, color);
                }
            }
        }
        for d in 2..=5 {
            self.put_px(cx + d, cy + d, color);
            self.put_px(cx + d + 1, cy + d, color);
        }
    }

    fn draw_folder_icon(&mut self, ox: i32, oy: i32, style: FolderIconStyle) {
        let (border, top_c, bot_c, tab_c) = match style {
            FolderIconStyle::Classic => (
                Rgba::from_hex(0x6B5A20),
                Rgba::from_hex(0xFCE478),
                Rgba::from_hex(0xD8B030),
                Rgba::from_hex(0xF5D860),
            ),
            FolderIconStyle::XpLuna => (
                Rgba::from_hex(0xB3831E),
                Rgba::from_hex(0xFFE680),
                Rgba::from_hex(0xE8B430),
                Rgba::from_hex(0xF8D45C),
            ),
            FolderIconStyle::Aero => (
                Rgba::from_hex(0xBA8E26),
                Rgba::from_hex(0xFFEC96),
                Rgba::from_hex(0xE6B63A),
                Rgba::from_hex(0xF7D76B),
            ),
            FolderIconStyle::Fluent => (
                Rgba::from_hex(0xC9961A),
                Rgba::from_hex(0xFFE07A),
                Rgba::from_hex(0xF2BE36),
                Rgba::from_hex(0xE0A824),
            ),
        };
        // Tab
        self.fill_rect(Rect::new(ox + 1, oy + 2, 6, 3), tab_c);
        self.draw_hline(ox + 2, ox + 6, oy + 1, border);
        self.put_px(ox + 1, oy + 2, border);
        self.put_px(ox + 7, oy + 2, border);
        // Body
        let body = Rect::new(ox + 1, oy + 4, 14, 10);
        self.fill_vgrad(body, top_c, bot_c);
        self.stroke_rect(body, border);
        self.draw_hline(ox + 2, ox + 13, oy + 5, Rgba::from_hex_alpha(0xFFFFFF, 140));
    }

    fn draw_file_icon(&mut self, ox: i32, oy: i32) {
        let page = Rect::new(ox + 2, oy + 1, 11, 14);
        self.fill_rect(page, Rgba::from_hex(0xFFFFFF));
        self.stroke_rect(page, Rgba::from_hex(0x6E7C8E));
        // Folded corner
        self.fill_rect(Rect::new(ox + 10, oy + 1, 3, 3), Rgba::from_hex(0xDCE4EE));
        self.draw_hline(ox + 10, ox + 12, oy + 4, Rgba::from_hex(0x6E7C8E));
        self.draw_vline(ox + 9, oy + 1, oy + 4, Rgba::from_hex(0x6E7C8E));
        // Subtle text lines
        self.draw_hline(ox + 4, ox + 10, oy + 6, Rgba::from_hex(0xA8B6C8));
        self.draw_hline(ox + 4, ox + 10, oy + 9, Rgba::from_hex(0xA8B6C8));
        self.draw_hline(ox + 4, ox + 8, oy + 12, Rgba::from_hex(0xA8B6C8));
    }
}

#[inline]
fn rounded_inset_top(dy: i32, r: i32) -> i32 {
    let dist = r - dy;
    let r2 = (r * r) as f32;
    let d2 = (dist * dist) as f32;
    let dx = (r2 - d2).max(0.0).sqrt();
    (r as f32 - dx).ceil().max(0.0) as i32
}

#[inline]
fn rounded_inset(dy: i32, h: i32, r: i32) -> i32 {
    if r <= 0 {
        return 0;
    }
    if dy < r {
        rounded_inset_top(dy, r)
    } else if dy >= h - r {
        rounded_inset_top(h - 1 - dy, r)
    } else {
        0
    }
}

#[inline]
fn is_hovered(hover: Option<(i32, i32)>, r: Rect) -> bool {
    hover.is_some_and(|(hx, hy)| r.contains_point(hx, hy))
}

#[allow(clippy::too_many_arguments)]
fn draw_details_list_view(
    s: &mut Surface,
    list_rect: Rect,
    vm: &ExplorerViewModel<'_>,
    zones: &mut ExplorerHitZones,
    columns: [&str; 4],
    size_second: bool,
    header_bg_top: Rgba,
    header_bg_bot: Rgba,
    header_border: Rgba,
    row_h: i32,
    sel_bg: Rgba,
    sel_border: Option<Rgba>,
    sel_fg: Rgba,
    hover_bg: Rgba,
    folder_style: FolderIconStyle,
    rounded_rows: u8,
    sort_col: usize,
    sort_asc: bool,
) {
    if list_rect.w < 20 || list_rect.h < 24 {
        return;
    }
    let header_h = 22.min(list_rect.h / 3).max(16);
    let header_r = Rect::new(list_rect.x, list_rect.y, list_rect.w, header_h);
    s.fill_vgrad(header_r, header_bg_top, header_bg_bot);
    s.draw_hline(header_r.x, header_r.right() - 1, header_r.bottom() - 1, header_border);

    let col_w0 = (list_rect.w * 42) / 100;
    let col_w1 = (list_rect.w * 18) / 100;
    let col_w2 = (list_rect.w * 20) / 100;
    let col_x = [
        list_rect.x,
        list_rect.x + col_w0,
        list_rect.x + col_w0 + col_w1,
        list_rect.x + col_w0 + col_w1 + col_w2,
    ];
    let col_r = [col_x[1], col_x[2], col_x[3], list_rect.right()];

    let hdr_style = TextStyle::regular(11.0);
    let hdr_ty = header_r.y + (header_h - 11).max(0) / 2;
    let chevron_cy = header_r.y + header_h / 2;
    let chevron_color = Rgba::from_hex(0x4A4A4A);
    for i in 0..4 {
        // Map visual column index to logical sort column (0=Name, 1=Date, 2=Type, 3=Size).
        let logical_col = if size_second {
            match i {
                1 => 3,
                3 => 1,
                other => other,
            }
        } else {
            i
        };
        let hdr_col_rect = Rect::new(col_x[i], header_r.y, (col_r[i] - col_x[i]).max(1), header_h);
        zones.column_header_rects.push((logical_col, hdr_col_rect));

        let is_active_sort = logical_col == sort_col;
        let text_max_x = if is_active_sort && hdr_col_rect.w >= 24 {
            col_r[i] - 18
        } else {
            col_r[i] - 4
        };
        s.draw_text(
            col_x[i] + 6,
            hdr_ty,
            columns[i],
            Rgba::from_hex(0x333333),
            hdr_style,
            text_max_x,
        );
        if is_active_sort && hdr_col_rect.w >= 16 {
            s.draw_sort_chevron(col_r[i] - 10, chevron_cy, sort_asc, chevron_color);
        }
        if i > 0 {
            s.draw_vline(col_x[i], header_r.y + 3, header_r.bottom() - 4, header_border);
        }
    }

    let body_r = Rect::new(
        list_rect.x,
        header_r.bottom(),
        list_rect.w,
        (list_rect.bottom() - header_r.bottom()).max(0),
    );
    let row_style = TextStyle::regular(11.0);
    let scroll = vm.scroll_y.max(0);
    for (idx, item) in vm.items.iter().enumerate() {
        let ry = body_r.y + (idx as i32) * row_h - scroll;
        if ry + row_h <= body_r.y {
            continue;
        }
        if ry >= body_r.bottom() {
            break;
        }
        let row_rect = Rect::new(
            body_r.x + if rounded_rows > 0 { 4 } else { 0 },
            ry,
            (body_r.w - if rounded_rows > 0 { 8 } else { 0 }).max(1),
            row_h.min(body_r.bottom() - ry),
        );
        let hovered = is_hovered(vm.hover_pos, row_rect);
        if item.selected {
            if rounded_rows > 0 {
                s.fill_rounded_rect(row_rect, rounded_rows, sel_bg);
                if let Some(sb) = sel_border {
                    s.stroke_rounded_rect(row_rect, rounded_rows, sb);
                }
            } else {
                s.fill_rect(row_rect, sel_bg);
                if let Some(sb) = sel_border {
                    s.stroke_rect(row_rect, sb);
                }
            }
        } else if hovered {
            if rounded_rows > 0 {
                s.fill_rounded_rect(row_rect, rounded_rows, hover_bg);
            } else {
                s.fill_rect(row_rect, hover_bg);
            }
        }

        let fg = if item.selected {
            sel_fg
        } else {
            Rgba::from_hex(0x1A1A1A)
        };
        let sub_fg = if item.selected {
            sel_fg
        } else {
            Rgba::from_hex(0x555555)
        };

        let icon_y = row_rect.y + (row_rect.h - 16).max(0) / 2;
        if item.is_dir {
            s.draw_folder_icon(row_rect.x + 6, icon_y, folder_style);
        } else {
            s.draw_file_icon(row_rect.x + 6, icon_y);
        }

        let ty = row_rect.y + (row_rect.h - 11).max(0) / 2;
        s.draw_text(row_rect.x + 26, ty, &item.name, fg, row_style, col_r[0] - 4);

        if size_second {
            // Classic / XP order: Name | Size | Type | Date Modified
            let sz_w = measure_text_px(&item.size_label, row_style);
            let sz_x = (col_r[1] - 8 - sz_w).max(col_x[1] + 4);
            s.draw_text(sz_x, ty, &item.size_label, sub_fg, row_style, col_r[1] - 4);
            s.draw_text(col_x[2] + 6, ty, &item.item_type, sub_fg, row_style, col_r[2] - 4);
            s.draw_text(col_x[3] + 6, ty, &item.date_modified, sub_fg, row_style, col_r[3] - 4);
        } else {
            // Win7 / Win10 / Win11 order: Name | Date modified | Type | Size
            s.draw_text(col_x[1] + 6, ty, &item.date_modified, sub_fg, row_style, col_r[1] - 4);
            s.draw_text(col_x[2] + 6, ty, &item.item_type, sub_fg, row_style, col_r[2] - 4);
            let sz_w = measure_text_px(&item.size_label, row_style);
            let sz_x = (col_r[3] - 8 - sz_w).max(col_x[3] + 4);
            s.draw_text(sz_x, ty, &item.size_label, sub_fg, row_style, col_r[3] - 4);
        }

        zones.item_rects.push((idx, row_rect));
    }
}

/// Era 1: Windows 3.1 File Manager (`winfile.exe`).
fn render_win31(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    s.fill_rect(Rect::new(0, 0, w, h), Rgba::from_hex(0xC0C0C0));

    let menu_h = 20.min(h / 6).max(14);
    let drive_h = 24.min(h / 6).max(18);
    let status_h = 20.min(h / 6).max(14);

    // Flat 1px menu bar.
    let menu_r = Rect::new(0, 0, w, menu_h);
    s.fill_rect(menu_r, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, menu_r.bottom() - 1, Rgba::from_hex(0x000000));
    let mut mx = 8;
    let style = TextStyle::regular(11.0);
    for item in ["File", "Disk", "Tree", "View", "Options", "Window", "Help"] {
        let tw = measure_text_px(item, style);
        s.draw_text(mx, menu_r.y + 4, item, Rgba::from_hex(0x000000), style, w - 4);
        mx += tw + 12;
    }

    // Drive bar: [A:] [C:] [D:] + current path box.
    let drive_r = Rect::new(0, menu_r.bottom(), w, drive_h);
    s.fill_rect(drive_r, Rgba::from_hex(0xC0C0C0));
    s.draw_hline(0, w - 1, drive_r.bottom() - 1, Rgba::from_hex(0x000000));
    let mut dx = 6;
    for drive in ["A:", "C:", "D:"] {
        let br = Rect::new(dx, drive_r.y + 3, 34, drive_h - 6);
        let active = drive == "C:";
        s.fill_rect(
            br,
            if active {
                Rgba::from_hex(0xFFFFFF)
            } else {
                Rgba::from_hex(0xC0C0C0)
            },
        );
        s.stroke_rect(br, Rgba::from_hex(0x000000));
        s.draw_text(
            br.x + 8,
            br.y + 3,
            drive,
            Rgba::from_hex(0x000000),
            if active { TextStyle::bold(11.0) } else { style },
            br.right() - 2,
        );
        zones.command_btns.push((drive.to_string(), br));
        dx += 38;
    }

    let addr_r = Rect::new(dx + 6, drive_r.y + 3, (w - dx - 12).max(20), drive_h - 6);
    s.fill_rect(addr_r, Rgba::from_hex(0xFFFFFF));
    s.stroke_rect(addr_r, Rgba::from_hex(0x000000));
    let path_label = if vm.address_text.is_empty() {
        vm.current_path
    } else {
        vm.address_text
    };
    s.draw_text(
        addr_r.x + 4,
        addr_r.y + 3,
        path_label,
        Rgba::from_hex(0x000000),
        style,
        addr_r.right() - 4,
    );
    zones.address_bar = addr_r;

    // Split tree + file list.
    let body_y = drive_r.bottom();
    let body_h = (h - status_h - body_y).max(20);
    let tree_w = ((w * 32) / 100).clamp(110, 220).min((w / 2).max(40));
    let tree_r = Rect::new(2, body_y + 2, tree_w - 2, body_h - 4);
    let split_r = Rect::new(tree_r.right(), body_y + 2, 4, body_h - 4);
    let list_r = Rect::new(
        split_r.right(),
        body_y + 2,
        (w - split_r.right() - 2).max(20),
        body_h - 4,
    );

    s.fill_rect(tree_r, Rgba::from_hex(0xFFFFFF));
    s.stroke_rect(tree_r, Rgba::from_hex(0x000000));
    s.fill_rect(split_r, Rgba::from_hex(0x808080));
    s.fill_rect(list_r, Rgba::from_hex(0xFFFFFF));
    s.stroke_rect(list_r, Rgba::from_hex(0x000000));

    let nav_fallback: [&str; 4] = ["C:\\", "WINDOWS", "SYSTEM", "DOS"];
    let navs: &[&str] = if vm.nav_items.is_empty() {
        &nav_fallback
    } else {
        vm.nav_items
    };
    for (idx, &label) in navs.iter().enumerate() {
        let ry = tree_r.y + 4 + (idx as i32) * 18;
        if ry + 16 > tree_r.bottom() {
            break;
        }
        let indent = if idx == 0 { 6 } else { 18 };
        let row_r = Rect::new(tree_r.x + 2, ry, tree_r.w - 4, 17);
        if idx > 0 {
            s.draw_vline(tree_r.x + 12, tree_r.y + 18, ry + 8, Rgba::from_hex(0x808080));
            s.draw_hline(tree_r.x + 12, tree_r.x + indent, ry + 8, Rgba::from_hex(0x808080));
        }
        let active = idx == 0 || vm.current_path.eq_ignore_ascii_case(label);
        if active {
            s.fill_rect(row_r, Rgba::from_hex(0x000080));
        }
        s.draw_folder_icon(tree_r.x + indent, ry, FolderIconStyle::Classic);
        s.draw_text(
            tree_r.x + indent + 20,
            ry + 3,
            label,
            if active {
                Rgba::from_hex(0xFFFFFF)
            } else {
                Rgba::from_hex(0x000000)
            },
            style,
            tree_r.right() - 4,
        );
        zones.nav_rects.push((idx, row_r));
    }

    draw_details_list_view(
        s,
        list_r.inset(1, 1),
        vm,
        zones,
        ["Name", "Size", "Type", "Date"],
        true,
        Rgba::from_hex(0xC0C0C0),
        Rgba::from_hex(0xC0C0C0),
        Rgba::from_hex(0x000000),
        18,
        Rgba::from_hex(0x000080),
        None,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xE8E8E8),
        FolderIconStyle::Classic,
        0,
        sort_col,
        sort_asc,
    );

    // Flat status bar.
    let status_r = Rect::new(0, h - status_h, w, status_h);
    s.fill_rect(status_r, Rgba::from_hex(0xC0C0C0));
    s.draw_hline(0, w - 1, status_r.y, Rgba::from_hex(0x000000));
    s.draw_text(
        8,
        status_r.y + 4,
        vm.status_text,
        Rgba::from_hex(0x000000),
        style,
        w - 8,
    );
}

/// Era 2: Windows 95 / 98 / 2000 Classic Explorer.
fn render_classic_9x2k(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    let face = Rgba::from_hex(0xD4D0C8);
    s.fill_rect(Rect::new(0, 0, w, h), face);

    let style = TextStyle::regular(11.0);
    let menu_h = 20;
    let tb_h = 28;
    let addr_h = 24;
    let status_h = 20;

    // Menu bar.
    let menu_r = Rect::new(0, 0, w, menu_h);
    s.draw_hline(0, w - 1, menu_r.bottom() - 1, Rgba::from_hex(0x808080));
    let mut mx = 8;
    for item in ["File", "Edit", "View", "Favorites", "Tools", "Help"] {
        let tw = measure_text_px(item, style);
        s.draw_text(mx, 4, item, Rgba::from_hex(0x000000), style, w - 4);
        mx += tw + 12;
    }

    // 3D beveled toolbar: Back | Forward | Up | Cut | Copy | Paste | Delete | Views.
    let tb_r = Rect::new(0, menu_r.bottom(), w, tb_h);
    s.draw_hline(0, w - 1, tb_r.y, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, tb_r.bottom() - 1, Rgba::from_hex(0x808080));

    let buttons: [(&str, bool); 8] = [
        ("Back", vm.can_back),
        ("Forward", vm.can_forward),
        ("Up", true),
        ("Cut", true),
        ("Copy", true),
        ("Paste", true),
        ("Delete", true),
        ("Views", true),
    ];
    let mut bx = 6;
    for (idx, (label, enabled)) in buttons.into_iter().enumerate() {
        let bw = (measure_text_px(label, style) + 18).max(40);
        if bx + bw > w - 4 {
            break;
        }
        let br = Rect::new(bx, tb_r.y + 3, bw, tb_h - 6);
        let hovered = is_hovered(vm.hover_pos, br);
        s.fill_rect(br, if hovered { Rgba::from_hex(0xE2DFD8) } else { face });
        s.draw_bevel_raised(br);
        let fg = if enabled {
            Rgba::from_hex(0x000000)
        } else {
            Rgba::from_hex(0x808080)
        };
        let tx = br.x + (br.w - measure_text_px(label, style)).max(4) / 2;
        s.draw_text(tx, br.y + 5, label, fg, style, br.right() - 2);
        match idx {
            0 => zones.back_btn = Some(br),
            1 => zones.forward_btn = Some(br),
            2 => zones.up_btn = Some(br),
            _ => zones.command_btns.push((label.to_string(), br)),
        }
        bx += bw + 3;
        if idx == 2 || idx == 6 {
            s.draw_vline(bx, tb_r.y + 4, tb_r.bottom() - 5, Rgba::from_hex(0x808080));
            s.draw_vline(bx + 1, tb_r.y + 4, tb_r.bottom() - 5, Rgba::from_hex(0xFFFFFF));
            bx += 5;
        }
    }

    // Sunken Address bar.
    let addr_band = Rect::new(0, tb_r.bottom(), w, addr_h);
    s.draw_hline(0, w - 1, addr_band.y, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, addr_band.bottom() - 1, Rgba::from_hex(0x808080));
    s.draw_text(8, addr_band.y + 6, "Address", Rgba::from_hex(0x000000), style, 62);
    let go_w = 34;
    let addr_box = Rect::new(60, addr_band.y + 3, (w - 60 - go_w - 10).max(40), addr_h - 6);
    s.fill_rect(addr_box, Rgba::from_hex(0xFFFFFF));
    s.draw_bevel_sunken(addr_box);
    s.draw_folder_icon(addr_box.x + 3, addr_box.y + 1, FolderIconStyle::Classic);
    s.draw_text(
        addr_box.x + 22,
        addr_box.y + 4,
        if vm.address_text.is_empty() {
            vm.current_path
        } else {
            vm.address_text
        },
        Rgba::from_hex(0x000000),
        style,
        addr_box.right() - 4,
    );
    zones.address_bar = addr_box;

    let go_r = Rect::new(addr_box.right() + 4, addr_band.y + 3, go_w, addr_h - 6);
    s.fill_rect(go_r, face);
    s.draw_bevel_raised(go_r);
    s.draw_text(go_r.x + 9, go_r.y + 4, "Go", Rgba::from_hex(0x000000), style, go_r.right() - 2);
    zones.command_btns.push(("Go".to_string(), go_r));

    // Left Folders tree pane + 4-column listview.
    let body_y = addr_band.bottom() + 2;
    let body_h = (h - status_h - body_y - 2).max(24);
    let tree_w = ((w * 26) / 100).clamp(130, 210).min((w / 2).max(60));
    let tree_outer = Rect::new(2, body_y, tree_w, body_h);
    let tree_hdr = Rect::new(tree_outer.x, tree_outer.y, tree_outer.w, 20);
    s.fill_rect(tree_hdr, face);
    s.draw_bevel_raised(tree_hdr);
    s.draw_text(tree_hdr.x + 6, tree_hdr.y + 4, "Folders", Rgba::from_hex(0x000000), style, tree_hdr.right() - 16);

    let tree_box = Rect::new(tree_outer.x, tree_hdr.bottom(), tree_outer.w, (tree_outer.h - 20).max(8));
    s.fill_rect(tree_box, Rgba::from_hex(0xFFFFFF));
    s.draw_bevel_sunken(tree_box);

    let nav_fallback: [&str; 4] = ["Desktop", "My Documents", "My Computer", "Local Disk (C:)"];
    let navs: &[&str] = if vm.nav_items.is_empty() {
        &nav_fallback
    } else {
        vm.nav_items
    };
    for (idx, &label) in navs.iter().enumerate() {
        let ry = tree_box.y + 4 + (idx as i32) * 19;
        if ry + 18 > tree_box.bottom() - 2 {
            break;
        }
        let indent = if idx == 0 { 6 } else { 18 };
        let row_r = Rect::new(tree_box.x + 2, ry, tree_box.w - 4, 18);
        let active = vm.current_path.ends_with(label) || (idx == 3 && vm.current_path.starts_with("C:"));
        if active {
            s.fill_rect(row_r, Rgba::from_hex(0x0A246A));
        }
        s.draw_folder_icon(tree_box.x + indent, ry + 1, FolderIconStyle::Classic);
        s.draw_text(
            tree_box.x + indent + 20,
            ry + 4,
            label,
            if active {
                Rgba::from_hex(0xFFFFFF)
            } else {
                Rgba::from_hex(0x000000)
            },
            style,
            tree_box.right() - 4,
        );
        zones.nav_rects.push((idx, row_r));
    }

    let list_outer = Rect::new(
        tree_outer.right() + 4,
        body_y,
        (w - tree_outer.right() - 6).max(30),
        body_h,
    );
    s.fill_rect(list_outer, Rgba::from_hex(0xFFFFFF));
    s.draw_bevel_sunken(list_outer);
    draw_details_list_view(
        s,
        list_outer.inset(2, 2),
        vm,
        zones,
        ["Name", "Size", "Type", "Modified"],
        true,
        face,
        Rgba::from_hex(0xC8C4BC),
        Rgba::from_hex(0x808080),
        18,
        Rgba::from_hex(0x0A246A),
        None,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xEAEAF0),
        FolderIconStyle::Classic,
        0,
        sort_col,
        sort_asc,
    );

    // 2-part sunken status bar.
    let st_y = h - status_h;
    let p1_w = (w * 72) / 100;
    let part1 = Rect::new(2, st_y + 2, (p1_w - 4).max(20), status_h - 4);
    let part2 = Rect::new(part1.right() + 2, st_y + 2, (w - part1.right() - 4).max(20), status_h - 4);
    s.draw_bevel_sunken(part1);
    s.draw_bevel_sunken(part2);
    s.draw_text(part1.x + 6, part1.y + 3, vm.status_text, Rgba::from_hex(0x000000), style, part1.right() - 4);
    s.draw_text(part2.x + 6, part2.y + 3, "My Computer", Rgba::from_hex(0x000000), style, part2.right() - 4);
}

/// Era 3: Windows XP Luna Explorer with `shellstyle.dll` blue gradient Common Tasks accordion.
fn render_winxp_luna(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    let luna_bg = Rgba::from_hex(0xECE9D8);
    s.fill_rect(Rect::new(0, 0, w, h), luna_bg);

    let style = TextStyle::regular(11.0);
    let bold_style = TextStyle::bold(11.0);
    let menu_h = 20;
    let tb_h = 34;
    let addr_h = 24;
    let status_h = 20;

    // Menu bar.
    let mut mx = 8;
    for item in ["File", "Edit", "View", "Favorites", "Tools", "Help"] {
        let tw = measure_text_px(item, style);
        s.draw_text(mx, 4, item, Rgba::from_hex(0x000000), style, w - 4);
        mx += tw + 12;
    }
    s.draw_hline(0, w - 1, menu_h - 1, Rgba::from_hex(0xD8D2BD));

    // Luna toolbar with green circular Back/Forward buttons.
    let tb_r = Rect::new(0, menu_h, w, tb_h);
    s.fill_vgrad(tb_r, Rgba::from_hex(0xFAF8F1), Rgba::from_hex(0xECE9D8));
    s.draw_hline(0, w - 1, tb_r.bottom() - 1, Rgba::from_hex(0xD8D2BD));

    let back_r = Rect::new(6, tb_r.y + 3, 64, tb_h - 6);
    if is_hovered(vm.hover_pos, back_r) {
        s.fill_rounded_rect(back_r, 3, Rgba::from_hex(0xE1DDD0));
    }
    let (b_top, b_bot, b_bdr) = if vm.can_back {
        (Rgba::from_hex(0x69D45C), Rgba::from_hex(0x238E20), Rgba::from_hex(0x186316))
    } else {
        (Rgba::from_hex(0xC5CCB8), Rgba::from_hex(0x9BA38F), Rgba::from_hex(0x7F8775))
    };
    s.fill_circle_vgrad(back_r.x + 14, back_r.y + back_r.h / 2, 11, b_top, b_bot, b_bdr);
    s.draw_arrow_left(back_r.x + 14, back_r.y + back_r.h / 2, Rgba::from_hex(0xFFFFFF));
    s.draw_text(
        back_r.x + 29,
        back_r.y + 8,
        "Back",
        if vm.can_back { Rgba::from_hex(0x000000) } else { Rgba::from_hex(0x8A877B) },
        style,
        back_r.right() - 2,
    );
    zones.back_btn = Some(back_r);

    let fwd_r = Rect::new(back_r.right() + 4, tb_r.y + 3, 28, tb_h - 6);
    let (f_top, f_bot, f_bdr) = if vm.can_forward {
        (Rgba::from_hex(0x69D45C), Rgba::from_hex(0x238E20), Rgba::from_hex(0x186316))
    } else {
        (Rgba::from_hex(0xC5CCB8), Rgba::from_hex(0x9BA38F), Rgba::from_hex(0x7F8775))
    };
    s.fill_circle_vgrad(fwd_r.x + 14, fwd_r.y + fwd_r.h / 2, 11, f_top, f_bot, f_bdr);
    s.draw_arrow_right(fwd_r.x + 14, fwd_r.y + fwd_r.h / 2, Rgba::from_hex(0xFFFFFF));
    zones.forward_btn = Some(fwd_r);

    let up_r = Rect::new(fwd_r.right() + 6, tb_r.y + 4, 28, tb_h - 8);
    if is_hovered(vm.hover_pos, up_r) {
        s.fill_rounded_rect(up_r, 3, Rgba::from_hex(0xE1DDD0));
    }
    s.draw_folder_icon(up_r.x + 6, up_r.y + 5, FolderIconStyle::XpLuna);
    s.draw_arrow_up(up_r.x + 14, up_r.y + 13, Rgba::from_hex(0x1F7A1F));
    zones.up_btn = Some(up_r);

    s.draw_vline(up_r.right() + 5, tb_r.y + 5, tb_r.bottom() - 6, Rgba::from_hex(0xC8C2AE));
    let mut cx = up_r.right() + 12;
    for lbl in ["Search", "Folders", "Views"] {
        let bw = measure_text_px(lbl, style) + 18;
        let br = Rect::new(cx, tb_r.y + 5, bw, tb_h - 10);
        if is_hovered(vm.hover_pos, br) {
            s.fill_rounded_rect(br, 3, Rgba::from_hex(0xE1DDD0));
        }
        s.draw_text(br.x + 8, br.y + 6, lbl, Rgba::from_hex(0x000000), style, br.right() - 2);
        zones.command_btns.push((lbl.to_string(), br));
        cx += bw + 4;
    }

    // Address bar + green Go button.
    let addr_band = Rect::new(0, tb_r.bottom(), w, addr_h);
    s.draw_hline(0, w - 1, addr_band.bottom() - 1, Rgba::from_hex(0xD8D2BD));
    s.draw_text(8, addr_band.y + 6, "Address", Rgba::from_hex(0x4A4A4A), style, 58);
    let go_w = 42;
    let addr_box = Rect::new(58, addr_band.y + 2, (w - 58 - go_w - 10).max(40), addr_h - 5);
    s.fill_rect(addr_box, Rgba::from_hex(0xFFFFFF));
    s.stroke_rect(addr_box, Rgba::from_hex(0x7F9DB9));
    s.draw_folder_icon(addr_box.x + 3, addr_box.y + 1, FolderIconStyle::XpLuna);
    s.draw_text(
        addr_box.x + 22,
        addr_box.y + 4,
        if vm.address_text.is_empty() {
            vm.current_path
        } else {
            vm.address_text
        },
        Rgba::from_hex(0x000000),
        style,
        addr_box.right() - 4,
    );
    zones.address_bar = addr_box;

    let go_r = Rect::new(addr_box.right() + 4, addr_band.y + 2, go_w, addr_h - 5);
    s.fill_rounded_vgrad(go_r, 3, Rgba::from_hex(0x63C857), Rgba::from_hex(0x289024));
    s.stroke_rounded_rect(go_r, 3, Rgba::from_hex(0x1E721A));
    s.draw_text(go_r.x + 12, go_r.y + 4, "Go", Rgba::from_hex(0xFFFFFF), bold_style, go_r.right() - 2);
    zones.command_btns.push(("Go".to_string(), go_r));

    // Authentic shellstyle.dll left blue gradient Common Tasks accordion + 4-col listview.
    let body_y = addr_band.bottom();
    let body_h = (h - status_h - body_y).max(30);
    let pane_w = ((w * 27) / 100).clamp(160, 215).min((w / 2).max(80));
    let pane_r = Rect::new(0, body_y, pane_w, body_h);
    s.fill_vgrad(pane_r, Rgba::from_hex(0x7BA2E7), Rgba::from_hex(0x6375D6));

    // Helper to draw a shellstyle.dll rounded accordion card.
    let card_x = pane_r.x + 10;
    let card_w = (pane_r.w - 20).max(40);
    let mut cy = pane_r.y + 10;

    // Card 1: File and Folder Tasks
    let tasks = ["Make a new folder", "Publish this folder", "Share this folder"];
    let c1_h = 22 + (tasks.len() as i32) * 18 + 6;
    if cy + 30 < pane_r.bottom() {
        let hdr_r = Rect::new(card_x, cy, card_w, 22);
        s.fill_top_rounded_vgrad(hdr_r, 4, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xC6D3F7));
        s.draw_text(hdr_r.x + 8, hdr_r.y + 5, "File and Folder Tasks", Rgba::from_hex(0x215DC6), bold_style, hdr_r.right() - 6);
        let body_card = Rect::new(card_x, hdr_r.bottom(), card_w, (c1_h - 22).min(pane_r.bottom() - hdr_r.bottom()));
        s.fill_rect(body_card, Rgba::from_hex(0xD6DFF7));
        s.stroke_rect(body_card, Rgba::from_hex(0xFFFFFF));
        for (i, t) in tasks.iter().enumerate() {
            let ty = body_card.y + 5 + (i as i32) * 18;
            if ty + 14 > body_card.bottom() {
                break;
            }
            let tr = Rect::new(body_card.x + 4, ty - 2, body_card.w - 8, 16);
            s.draw_text(body_card.x + 10, ty, t, Rgba::from_hex(0x215DC6), style, body_card.right() - 6);
            zones.command_btns.push(((*t).to_string(), tr));
        }
        cy += c1_h + 10;
    }

    // Card 2: Other Places (nav_items)
    let nav_fallback: [&str; 4] = ["Desktop", "My Documents", "My Computer", "My Network Places"];
    let navs: &[&str] = if vm.nav_items.is_empty() {
        &nav_fallback
    } else {
        vm.nav_items
    };
    let c2_rows = navs.len().min(6);
    let c2_h = 22 + (c2_rows as i32) * 18 + 6;
    if cy + 30 < pane_r.bottom() {
        let hdr_r = Rect::new(card_x, cy, card_w, 22);
        s.fill_top_rounded_vgrad(hdr_r, 4, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xC6D3F7));
        s.draw_text(hdr_r.x + 8, hdr_r.y + 5, "Other Places", Rgba::from_hex(0x215DC6), bold_style, hdr_r.right() - 6);
        let body_card = Rect::new(card_x, hdr_r.bottom(), card_w, (c2_h - 22).min(pane_r.bottom() - hdr_r.bottom()));
        s.fill_rect(body_card, Rgba::from_hex(0xD6DFF7));
        s.stroke_rect(body_card, Rgba::from_hex(0xFFFFFF));
        for (idx, &label) in navs.iter().take(c2_rows).enumerate() {
            let ty = body_card.y + 5 + (idx as i32) * 18;
            if ty + 14 > body_card.bottom() {
                break;
            }
            let nr = Rect::new(body_card.x + 4, ty - 2, body_card.w - 8, 16);
            s.draw_text(body_card.x + 10, ty, label, Rgba::from_hex(0x215DC6), style, body_card.right() - 6);
            zones.nav_rects.push((idx, nr));
        }
        cy += c2_h + 10;
    }

    // Card 3: Details
    if cy + 36 < pane_r.bottom() {
        let hdr_r = Rect::new(card_x, cy, card_w, 22);
        s.fill_top_rounded_vgrad(hdr_r, 4, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xC6D3F7));
        s.draw_text(hdr_r.x + 8, hdr_r.y + 5, "Details", Rgba::from_hex(0x215DC6), bold_style, hdr_r.right() - 6);
        let rem_h = (pane_r.bottom() - hdr_r.bottom() - 8).min(56).max(20);
        let body_card = Rect::new(card_x, hdr_r.bottom(), card_w, rem_h);
        s.fill_rect(body_card, Rgba::from_hex(0xD6DFF7));
        s.stroke_rect(body_card, Rgba::from_hex(0xFFFFFF));
        let detail_title = vm.items.iter().find(|i| i.selected).map(|i| i.name.as_str()).unwrap_or(vm.current_path);
        s.draw_text(body_card.x + 8, body_card.y + 6, detail_title, Rgba::from_hex(0x000000), bold_style, body_card.right() - 6);
        if body_card.h >= 34 {
            s.draw_text(body_card.x + 8, body_card.y + 22, "File Folder", Rgba::from_hex(0x333333), style, body_card.right() - 6);
        }
    }

    let list_r = Rect::new(pane_r.right(), body_y, (w - pane_r.right()).max(30), body_h);
    s.fill_rect(list_r, Rgba::from_hex(0xFFFFFF));
    draw_details_list_view(
        s,
        list_r,
        vm,
        zones,
        ["Name", "Size", "Type", "Date Modified"],
        true,
        Rgba::from_hex(0xF3F2EA),
        Rgba::from_hex(0xDFDCD0),
        Rgba::from_hex(0xC7C5B2),
        20,
        Rgba::from_hex(0x316AC5),
        None,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xEEF3FB),
        FolderIconStyle::XpLuna,
        0,
        sort_col,
        sort_asc,
    );

    // Status bar.
    let status_r = Rect::new(0, h - status_h, w, status_h);
    s.fill_rect(status_r, luna_bg);
    s.draw_hline(0, w - 1, status_r.y, Rgba::from_hex(0xACA899));
    s.draw_text(8, status_r.y + 4, vm.status_text, Rgba::from_hex(0x000000), style, (w * 75) / 100);
    s.draw_text((w * 76) / 100, status_r.y + 4, "My Computer", Rgba::from_hex(0x000000), style, w - 6);
}

/// Era 4: Windows 7 Aero Glass Explorer (`FolderBandModuleInner` + `NamespaceTreeControl` + Details Pane).
fn render_win7_aero(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    s.fill_rect(Rect::new(0, 0, w, h), Rgba::from_hex(0xFFFFFF));

    let style = TextStyle::regular(11.0);
    let bold_style = TextStyle::bold(11.0);
    let nav_h = 34;
    let cmd_h = 30;
    let details_h = 44.min(h / 5).max(28);

    // Top 34px translucent Aero glass nav band.
    let nav_r = Rect::new(0, 0, w, nav_h);
    s.fill_vgrad(nav_r, Rgba::from_hex(0xDCEAF8), Rgba::from_hex(0xB8D2EE));
    s.draw_hline(0, w - 1, 0, Rgba::from_hex(0xEEF6FF));
    s.draw_hline(0, w - 1, nav_r.bottom() - 1, Rgba::from_hex(0x8FA9C4));

    // Round glossy blue Back / Forward buttons.
    let back_r = Rect::new(8, 5, 24, 24);
    let (b_top, b_bot, b_bdr) = if vm.can_back {
        (Rgba::from_hex(0x4AA3F0), Rgba::from_hex(0x1659A8), Rgba::from_hex(0x0F427D))
    } else {
        (Rgba::from_hex(0xC6D8EC), Rgba::from_hex(0xA4BCD8), Rgba::from_hex(0x86A0BF))
    };
    s.fill_circle_vgrad(back_r.x + 12, back_r.y + 12, 11, b_top, b_bot, b_bdr);
    s.draw_arrow_left(back_r.x + 12, back_r.y + 12, Rgba::from_hex(0xFFFFFF));
    zones.back_btn = Some(back_r);

    let fwd_r = Rect::new(36, 5, 24, 24);
    let (f_top, f_bot, f_bdr) = if vm.can_forward {
        (Rgba::from_hex(0x4AA3F0), Rgba::from_hex(0x1659A8), Rgba::from_hex(0x0F427D))
    } else {
        (Rgba::from_hex(0xC6D8EC), Rgba::from_hex(0xA4BCD8), Rgba::from_hex(0x86A0BF))
    };
    s.fill_circle_vgrad(fwd_r.x + 12, fwd_r.y + 12, 11, f_top, f_bot, f_bdr);
    s.draw_arrow_right(fwd_r.x + 12, fwd_r.y + 12, Rgba::from_hex(0xFFFFFF));
    zones.forward_btn = Some(fwd_r);

    // Recessed breadcrumb Address Bar + Search box.
    let search_w = ((w * 25) / 100).clamp(120, 210);
    let addr_x = 70;
    let addr_w = (w - addr_x - search_w - 18).max(80);
    let addr_r = Rect::new(addr_x, 5, addr_w, 24);
    s.fill_rounded_rect(addr_r, 3, Rgba::from_hex(0xF7FBFF));
    s.stroke_rounded_rect(addr_r, 3, Rgba::from_hex(0x7F9DB9));
    s.draw_folder_icon(addr_r.x + 4, addr_r.y + 4, FolderIconStyle::Aero);
    let mut bx = addr_r.x + 24;
    let raw_addr = if vm.address_text.is_empty() {
        vm.current_path
    } else {
        vm.address_text
    };
    for (i, seg) in raw_addr.split('\\').filter(|p| !p.is_empty()).enumerate() {
        if i > 0 {
            s.draw_chevron_right(bx, addr_r.y + 12, Rgba::from_hex(0x5A6E82));
            bx += 10;
        }
        let sw = measure_text_px(seg, style);
        if bx + sw > addr_r.right() - 8 {
            break;
        }
        s.draw_text(bx, addr_r.y + 6, seg, Rgba::from_hex(0x1B2B3C), style, addr_r.right() - 6);
        bx += sw + 6;
    }
    zones.address_bar = addr_r;

    let search_r = Rect::new(addr_r.right() + 8, 5, (w - addr_r.right() - 16).max(60), 24);
    s.fill_rounded_rect(search_r, 3, Rgba::from_hex(0xF7FBFF));
    s.stroke_rounded_rect(search_r, 3, Rgba::from_hex(0x7F9DB9));
    let search_lbl = if vm.search_text.is_empty() {
        "Search"
    } else {
        vm.search_text
    };
    let search_fg = if vm.search_text.is_empty() {
        Rgba::from_hex(0x6D7D8E)
    } else {
        Rgba::from_hex(0x1A1A1A)
    };
    s.draw_text(search_r.x + 8, search_r.y + 6, search_lbl, search_fg, style, search_r.right() - 22);
    s.draw_magnifying_glass(search_r.right() - 12, search_r.y + 11, Rgba::from_hex(0x3B73B9));
    zones.search_box = Some(search_r);

    // Pale-blue FolderBandModuleInner Command Bar.
    let cmd_r = Rect::new(0, nav_r.bottom(), w, cmd_h);
    s.fill_vgrad(cmd_r, Rgba::from_hex(0xF1F5FB), Rgba::from_hex(0xDCE6F4));
    s.draw_hline(0, w - 1, cmd_r.bottom() - 1, Rgba::from_hex(0xBAC9DB));
    let mut cx = 10;
    for cmd in ["Organize", "Include in library", "Share with", "Burn", "New folder"] {
        let cw = measure_text_px(cmd, style) + 18;
        if cx + cw > w - 8 {
            break;
        }
        let br = Rect::new(cx, cmd_r.y + 3, cw, cmd_h - 6);
        if is_hovered(vm.hover_pos, br) {
            s.fill_rounded_vgrad(br, 3, Rgba::from_hex(0xFFFFFF), Rgba::from_hex(0xD3E6FC));
            s.stroke_rounded_rect(br, 3, Rgba::from_hex(0x8FB7E4));
        }
        s.draw_text(br.x + 8, br.y + 6, cmd, Rgba::from_hex(0x1E395B), style, br.right() - 4);
        zones.command_btns.push((cmd.to_string(), br));
        cx += cw + 4;
    }

    // White NamespaceTreeControl sidebar + 4-col ItemsView.
    let body_y = cmd_r.bottom();
    let body_h = (h - details_h - body_y).max(24);
    let side_w = ((w * 24) / 100).clamp(145, 210).min((w / 2).max(70));
    let side_r = Rect::new(0, body_y, side_w, body_h);
    s.fill_rect(side_r, Rgba::from_hex(0xFFFFFF));
    s.draw_vline(side_r.right() - 1, side_r.y, side_r.bottom() - 1, Rgba::from_hex(0xE0E7F0));

    let nav_fallback: [&str; 4] = ["Favorites", "Libraries", "Computer", "Network"];
    let navs: &[&str] = if vm.nav_items.is_empty() {
        &nav_fallback
    } else {
        vm.nav_items
    };
    for (idx, &label) in navs.iter().enumerate() {
        let ry = side_r.y + 8 + (idx as i32) * 22;
        if ry + 20 > side_r.bottom() {
            break;
        }
        let nr = Rect::new(side_r.x + 4, ry, side_r.w - 9, 20);
        if is_hovered(vm.hover_pos, nr) {
            s.fill_rounded_rect(nr, 2, Rgba::from_hex(0xEBF4FD));
            s.stroke_rounded_rect(nr, 2, Rgba::from_hex(0xB8D6FB));
        }
        s.draw_chevron_right(nr.x + 4, nr.y + 10, Rgba::from_hex(0x8899AA));
        s.draw_folder_icon(nr.x + 14, nr.y + 2, FolderIconStyle::Aero);
        s.draw_text(nr.x + 34, nr.y + 4, label, Rgba::from_hex(0x1E395B), style, nr.right() - 4);
        zones.nav_rects.push((idx, nr));
    }

    let list_r = Rect::new(side_r.right(), body_y, (w - side_r.right()).max(30), body_h);
    draw_details_list_view(
        s,
        list_r,
        vm,
        zones,
        ["Name", "Date modified", "Type", "Size"],
        false,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xF1F5FA),
        Rgba::from_hex(0xD9E2EC),
        22,
        Rgba::from_hex(0xD9ECFF),
        Some(Rgba::from_hex(0x84ACDD)),
        Rgba::from_hex(0x000000),
        Rgba::from_hex(0xEDF5FF),
        FolderIconStyle::Aero,
        2,
        sort_col,
        sort_asc,
    );

    // Pale-blue bottom Details Pane.
    let det_r = Rect::new(0, h - details_h, w, details_h);
    s.fill_vgrad(det_r, Rgba::from_hex(0xF1F5FB), Rgba::from_hex(0xDCE7F5));
    s.draw_hline(0, w - 1, det_r.y, Rgba::from_hex(0xB6C7DC));
    s.draw_folder_icon(14, det_r.y + (details_h - 16) / 2, FolderIconStyle::Aero);
    let detail_title = vm.items.iter().find(|i| i.selected).map(|i| i.name.as_str()).unwrap_or(vm.current_path);
    s.draw_text(40, det_r.y + 8, detail_title, Rgba::from_hex(0x1E395B), bold_style, w - 12);
    s.draw_text(40, det_r.y + 24, vm.status_text, Rgba::from_hex(0x4E647E), style, w - 12);
}

/// Era 5: Windows 8.1 / 10 Flat `UIRibbonCommandBar` Explorer.
fn render_win81_10_ribbon(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    s.fill_rect(Rect::new(0, 0, w, h), Rgba::from_hex(0xFFFFFF));

    let style = TextStyle::regular(11.0);
    let tab_h = 24;
    let ribbon_h = 36;
    let nav_h = 30;
    let status_h = 22;

    // Flat Ribbon tab strip: File (blue) | Home (active) | Share | View.
    let tab_r = Rect::new(0, 0, w, tab_h);
    s.fill_rect(tab_r, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, tab_r.bottom() - 1, Rgba::from_hex(0xDADADA));
    let mut tx = 0;
    for (idx, lbl) in ["File", "Home", "Share", "View"].into_iter().enumerate() {
        let tw = (measure_text_px(lbl, style) + 24).max(52);
        let tr = Rect::new(tx, 0, tw, tab_h);
        if idx == 0 {
            s.fill_rect(tr, Rgba::from_hex(0x0066B8));
            s.draw_text(tr.x + 12, 6, lbl, Rgba::from_hex(0xFFFFFF), style, tr.right() - 4);
        } else if idx == 1 {
            s.fill_rect(tr, Rgba::from_hex(0xF5F6F7));
            s.draw_hline(tr.x, tr.right() - 1, 0, Rgba::from_hex(0xDADADA));
            s.draw_vline(tr.x, 0, tr.bottom() - 1, Rgba::from_hex(0xDADADA));
            s.draw_vline(tr.right() - 1, 0, tr.bottom() - 1, Rgba::from_hex(0xDADADA));
            s.draw_text(tr.x + 12, 6, lbl, Rgba::from_hex(0x1A1A1A), style, tr.right() - 4);
        } else {
            s.draw_text(tr.x + 12, 6, lbl, Rgba::from_hex(0x333333), style, tr.right() - 4);
        }
        zones.command_btns.push((lbl.to_string(), tr));
        tx += tw;
    }

    // Compact Ribbon action strip.
    let rib_r = Rect::new(0, tab_r.bottom(), w, ribbon_h);
    s.fill_rect(rib_r, Rgba::from_hex(0xF5F6F7));
    s.draw_hline(0, w - 1, rib_r.bottom() - 1, Rgba::from_hex(0xDADADA));
    let mut cx = 8;
    for cmd in ["Pin", "Copy", "Paste", "Move to", "Delete", "Rename", "New folder", "Properties"] {
        let cw = measure_text_px(cmd, style) + 16;
        if cx + cw > w - 8 {
            break;
        }
        let br = Rect::new(cx, rib_r.y + 5, cw, ribbon_h - 10);
        if is_hovered(vm.hover_pos, br) {
            s.fill_rect(br, Rgba::from_hex(0xE5F3FF));
            s.stroke_rect(br, Rgba::from_hex(0x99D1FF));
        }
        s.draw_text(br.x + 8, br.y + 7, cmd, Rgba::from_hex(0x1A1A1A), style, br.right() - 4);
        zones.command_btns.push((cmd.to_string(), br));
        cx += cw + 4;
    }

    // Crisp address/search row.
    let nav_r = Rect::new(0, rib_r.bottom(), w, nav_h);
    s.fill_rect(nav_r, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, nav_r.bottom() - 1, Rgba::from_hex(0xE5E5E5));

    let back_r = Rect::new(6, nav_r.y + 3, 24, 24);
    let fwd_r = Rect::new(32, nav_r.y + 3, 24, 24);
    let up_r = Rect::new(58, nav_r.y + 3, 24, 24);
    s.draw_arrow_left(
        back_r.x + 12,
        back_r.y + 12,
        if vm.can_back { Rgba::from_hex(0x1A1A1A) } else { Rgba::from_hex(0xB8B8B8) },
    );
    s.draw_arrow_right(
        fwd_r.x + 12,
        fwd_r.y + 12,
        if vm.can_forward { Rgba::from_hex(0x1A1A1A) } else { Rgba::from_hex(0xB8B8B8) },
    );
    s.draw_arrow_up(up_r.x + 12, up_r.y + 12, Rgba::from_hex(0x1A1A1A));
    zones.back_btn = Some(back_r);
    zones.forward_btn = Some(fwd_r);
    zones.up_btn = Some(up_r);

    let search_w = ((w * 26) / 100).clamp(120, 220);
    let addr_r = Rect::new(90, nav_r.y + 3, (w - 90 - search_w - 16).max(80), 24);
    s.fill_rect(addr_r, Rgba::from_hex(0xFFFFFF));
    s.stroke_rect(addr_r, Rgba::from_hex(0xD9D9D9));
    s.draw_folder_icon(addr_r.x + 4, addr_r.y + 4, FolderIconStyle::Aero);
    s.draw_text(
        addr_r.x + 24,
        addr_r.y + 6,
        if vm.address_text.is_empty() {
            vm.current_path
        } else {
            vm.address_text
        },
        Rgba::from_hex(0x1A1A1A),
        style,
        addr_r.right() - 6,
    );
    zones.address_bar = addr_r;

    let search_r = Rect::new(addr_r.right() + 8, nav_r.y + 3, (w - addr_r.right() - 14).max(60), 24);
    s.fill_rect(search_r, Rgba::from_hex(0xFFFFFF));
    s.stroke_rect(search_r, Rgba::from_hex(0xD9D9D9));
    let search_lbl = if vm.search_text.is_empty() {
        "Search"
    } else {
        vm.search_text
    };
    s.draw_text(
        search_r.x + 8,
        search_r.y + 6,
        search_lbl,
        if vm.search_text.is_empty() {
            Rgba::from_hex(0x767676)
        } else {
            Rgba::from_hex(0x1A1A1A)
        },
        style,
        search_r.right() - 22,
    );
    s.draw_magnifying_glass(search_r.right() - 12, search_r.y + 11, Rgba::from_hex(0x555555));
    zones.search_box = Some(search_r);

    // Quick access / This PC sidebar + 4-column listview.
    let body_y = nav_r.bottom();
    let body_h = (h - status_h - body_y).max(24);
    let side_w = ((w * 24) / 100).clamp(145, 210).min((w / 2).max(70));
    let side_r = Rect::new(0, body_y, side_w, body_h);
    s.fill_rect(side_r, Rgba::from_hex(0xFFFFFF));
    s.draw_vline(side_r.right() - 1, side_r.y, side_r.bottom() - 1, Rgba::from_hex(0xF0F0F0));

    let nav_fallback: [&str; 4] = ["Quick access", "OneDrive", "This PC", "Network"];
    let navs: &[&str] = if vm.nav_items.is_empty() {
        &nav_fallback
    } else {
        vm.nav_items
    };
    for (idx, &label) in navs.iter().enumerate() {
        let ry = side_r.y + 6 + (idx as i32) * 24;
        if ry + 22 > side_r.bottom() {
            break;
        }
        let nr = Rect::new(side_r.x + 2, ry, side_r.w - 5, 22);
        if is_hovered(vm.hover_pos, nr) {
            s.fill_rect(nr, Rgba::from_hex(0xE5F3FF));
        }
        s.draw_chevron_right(nr.x + 6, nr.y + 11, Rgba::from_hex(0x767676));
        s.draw_folder_icon(nr.x + 16, nr.y + 3, FolderIconStyle::Aero);
        s.draw_text(nr.x + 36, nr.y + 5, label, Rgba::from_hex(0x1A1A1A), style, nr.right() - 4);
        zones.nav_rects.push((idx, nr));
    }

    let list_r = Rect::new(side_r.right(), body_y, (w - side_r.right()).max(30), body_h);
    draw_details_list_view(
        s,
        list_r,
        vm,
        zones,
        ["Name", "Date modified", "Type", "Size"],
        false,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xE5E5E5),
        22,
        Rgba::from_hex(0xCCE8FF),
        Some(Rgba::from_hex(0x99D1FF)),
        Rgba::from_hex(0x000000),
        Rgba::from_hex(0xE5F3FF),
        FolderIconStyle::Aero,
        0,
        sort_col,
        sort_asc,
    );

    let status_r = Rect::new(0, h - status_h, w, status_h);
    s.fill_rect(status_r, Rgba::from_hex(0xFFFFFF));
    s.draw_hline(0, w - 1, status_r.y, Rgba::from_hex(0xE5E5E5));
    s.draw_text(10, status_r.y + 5, vm.status_text, Rgba::from_hex(0x333333), style, w - 10);
}

/// Era 6: Windows 11 WinUI 3 Mica Explorer.
fn render_win11_winui3(
    s: &mut Surface,
    vm: &ExplorerViewModel<'_>,
    zones: &mut ExplorerHitZones,
    sort_col: usize,
    sort_asc: bool,
) {
    let w = s.w;
    let h = s.h;
    s.fill_rect(Rect::new(0, 0, w, h), Rgba::from_hex(0xFFFFFF));

    let style = TextStyle::regular(11.0);
    let bold_style = TextStyle::bold(11.0);
    let tab_h = 34;
    let nav_h = 40;
    let cmd_h = 48;
    let status_h = 26;

    // Mica tab strip with active rounded tab + `+` new tab button.
    let tab_strip = Rect::new(0, 0, w, tab_h);
    s.fill_vgrad(tab_strip, Rgba::from_hex(0xE8EEF5), Rgba::from_hex(0xEEF2F7));
    let tab_title = if vm.active_tab_title.is_empty() {
        vm.current_path
    } else {
        vm.active_tab_title
    };
    let tab_w = (measure_text_px(tab_title, bold_style) + 56).clamp(130, 220).min(w - 50);
    let active_tab = Rect::new(8, 6, tab_w, tab_h - 6);
    s.fill_top_rounded_vgrad(active_tab, 6, Rgba::from_hex(0xF9F9F9), Rgba::from_hex(0xF9F9F9));
    s.draw_folder_icon(active_tab.x + 8, active_tab.y + 6, FolderIconStyle::Fluent);
    s.draw_text(
        active_tab.x + 28,
        active_tab.y + 8,
        tab_title,
        Rgba::from_hex(0x1A1A1A),
        bold_style,
        active_tab.right() - 20,
    );
    s.draw_text(active_tab.right() - 14, active_tab.y + 8, "x", Rgba::from_hex(0x666666), style, active_tab.right() - 2);

    let plus_r = Rect::new(active_tab.right() + 6, 8, 24, 22);
    if is_hovered(vm.hover_pos, plus_r) {
        s.fill_rounded_rect(plus_r, 4, Rgba::from_hex(0xDCE3EC));
    }
    s.draw_text(plus_r.x + 8, plus_r.y + 5, "+", Rgba::from_hex(0x1A1A1A), bold_style, plus_r.right() - 2);
    zones.command_btns.push(("+".to_string(), plus_r));

    // Rounded address & search pills row.
    let nav_r = Rect::new(0, tab_strip.bottom(), w, nav_h);
    s.fill_rect(nav_r, Rgba::from_hex(0xF9F9F9));
    s.draw_hline(0, w - 1, nav_r.bottom() - 1, Rgba::from_hex(0xEAEAEA));

    let back_r = Rect::new(8, nav_r.y + 7, 26, 26);
    let fwd_r = Rect::new(38, nav_r.y + 7, 26, 26);
    let up_r = Rect::new(68, nav_r.y + 7, 26, 26);
    for (r, enabled) in [(back_r, vm.can_back), (fwd_r, vm.can_forward), (up_r, true)] {
        if enabled && is_hovered(vm.hover_pos, r) {
            s.fill_rounded_rect(r, 4, Rgba::from_hex(0xEAEAEA));
        }
    }
    s.draw_arrow_left(
        back_r.x + 13,
        back_r.y + 13,
        if vm.can_back { Rgba::from_hex(0x1A1A1A) } else { Rgba::from_hex(0xBDBDBD) },
    );
    s.draw_arrow_right(
        fwd_r.x + 13,
        fwd_r.y + 13,
        if vm.can_forward { Rgba::from_hex(0x1A1A1A) } else { Rgba::from_hex(0xBDBDBD) },
    );
    s.draw_arrow_up(up_r.x + 13, up_r.y + 13, Rgba::from_hex(0x1A1A1A));
    zones.back_btn = Some(back_r);
    zones.forward_btn = Some(fwd_r);
    zones.up_btn = Some(up_r);

    let search_w = ((w * 26) / 100).clamp(130, 230);
    let addr_r = Rect::new(104, nav_r.y + 6, (w - 104 - search_w - 20).max(80), 28);
    s.fill_rounded_rect(addr_r, 6, Rgba::from_hex(0xFFFFFF));
    s.stroke_rounded_rect(addr_r, 6, Rgba::from_hex(0xE0E0E0));
    s.draw_folder_icon(addr_r.x + 6, addr_r.y + 6, FolderIconStyle::Fluent);
    let mut bx = addr_r.x + 28;
    let raw_addr = if vm.address_text.is_empty() {
        vm.current_path
    } else {
        vm.address_text
    };
    for (i, seg) in raw_addr.split('\\').filter(|p| !p.is_empty()).enumerate() {
        if i > 0 {
            s.draw_chevron_right(bx, addr_r.y + 14, Rgba::from_hex(0x767676));
            bx += 10;
        }
        let sw = measure_text_px(seg, style);
        if bx + sw > addr_r.right() - 8 {
            break;
        }
        s.draw_text(bx, addr_r.y + 8, seg, Rgba::from_hex(0x1A1A1A), style, addr_r.right() - 6);
        bx += sw + 6;
    }
    zones.address_bar = addr_r;

    let search_r = Rect::new(addr_r.right() + 10, nav_r.y + 6, (w - addr_r.right() - 18).max(60), 28);
    s.fill_rounded_rect(search_r, 6, Rgba::from_hex(0xFFFFFF));
    s.stroke_rounded_rect(search_r, 6, Rgba::from_hex(0xE0E0E0));
    let search_lbl = if vm.search_text.is_empty() {
        "Search"
    } else {
        vm.search_text
    };
    s.draw_text(
        search_r.x + 10,
        search_r.y + 8,
        search_lbl,
        if vm.search_text.is_empty() {
            Rgba::from_hex(0x6D6D6D)
        } else {
            Rgba::from_hex(0x1A1A1A)
        },
        style,
        search_r.right() - 26,
    );
    s.draw_magnifying_glass(search_r.right() - 14, search_r.y + 13, Rgba::from_hex(0x555555));
    zones.search_box = Some(search_r);

    // 48px Fluent Command Bar.
    let cmd_r = Rect::new(0, nav_r.bottom(), w, cmd_h);
    s.fill_rect(cmd_r, Rgba::from_hex(0xF5F7FA));
    s.draw_hline(0, w - 1, cmd_r.bottom() - 1, Rgba::from_hex(0xE5E5E5));
    let mut cx = 10;
    for (idx, cmd) in [
        "+ New", "Cut", "Copy", "Paste", "Rename", "Share", "Delete", "Sort", "View",
    ]
    .into_iter()
    .enumerate()
    {
        let cw = measure_text_px(cmd, style) + 18;
        if cx + cw > w - 8 {
            break;
        }
        let br = Rect::new(cx, cmd_r.y + 8, cw, cmd_h - 16);
        if is_hovered(vm.hover_pos, br) {
            s.fill_rounded_rect(br, 5, Rgba::from_hex(0xE9EEF4));
        }
        let fg = if idx == 0 {
            Rgba::from_hex(0x0067C0)
        } else {
            Rgba::from_hex(0x1A1A1A)
        };
        s.draw_text(
            br.x + 9,
            br.y + 10,
            cmd,
            fg,
            if idx == 0 { bold_style } else { style },
            br.right() - 4,
        );
        zones.command_btns.push((cmd.to_string(), br));
        cx += cw + 4;
        if idx == 0 || idx == 6 {
            s.draw_vline(cx, cmd_r.y + 12, cmd_r.bottom() - 12, Rgba::from_hex(0xDCDCDC));
            cx += 6;
        }
    }

    // Left NavigationView sidebar + rounded-row listview.
    let body_y = cmd_r.bottom();
    let body_h = (h - status_h - body_y).max(24);
    let side_w = ((w * 24) / 100).clamp(155, 220).min((w / 2).max(75));
    let side_r = Rect::new(0, body_y, side_w, body_h);
    s.fill_rect(side_r, Rgba::from_hex(0xF3F5F8));
    s.draw_vline(side_r.right() - 1, side_r.y, side_r.bottom() - 1, Rgba::from_hex(0xE8EAEF));

    let nav_fallback: [&str; 4] = ["Home", "Gallery", "OneDrive", "This PC"];
    let navs: &[&str] = if vm.nav_items.is_empty() {
        &nav_fallback
    } else {
        vm.nav_items
    };
    for (idx, &label) in navs.iter().enumerate() {
        let ry = side_r.y + 8 + (idx as i32) * 30;
        if ry + 28 > side_r.bottom() {
            break;
        }
        let nr = Rect::new(side_r.x + 8, ry, side_r.w - 16, 26);
        let active = idx == 0 && vm.current_path.eq_ignore_ascii_case("Home")
            || vm.current_path.ends_with(label);
        if active {
            s.fill_rounded_rect(nr, 5, Rgba::from_hex(0xE5ECF4));
            s.fill_rounded_rect(Rect::new(nr.x, nr.y + 5, 3, nr.h - 10), 1, Rgba::from_hex(0x0067C0));
        } else if is_hovered(vm.hover_pos, nr) {
            s.fill_rounded_rect(nr, 5, Rgba::from_hex(0xEBF0F5));
        }
        s.draw_folder_icon(nr.x + 10, nr.y + 5, FolderIconStyle::Fluent);
        s.draw_text(nr.x + 32, nr.y + 7, label, Rgba::from_hex(0x1A1A1A), style, nr.right() - 6);
        zones.nav_rects.push((idx, nr));
    }

    let list_r = Rect::new(side_r.right(), body_y, (w - side_r.right()).max(30), body_h);
    draw_details_list_view(
        s,
        list_r,
        vm,
        zones,
        ["Name", "Date modified", "Type", "Size"],
        false,
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xECECEC),
        28,
        Rgba::from_hex(0xE5F1FB),
        Some(Rgba::from_hex(0x99C7EE)),
        Rgba::from_hex(0x1A1A1A),
        Rgba::from_hex(0xF5F5F5),
        FolderIconStyle::Fluent,
        4,
        sort_col,
        sort_asc,
    );

    // Clean status bar.
    let status_r = Rect::new(0, h - status_h, w, status_h);
    s.fill_rect(status_r, Rgba::from_hex(0xF3F5F8));
    s.draw_hline(0, w - 1, status_r.y, Rgba::from_hex(0xE5E5E5));
    s.draw_text(12, status_r.y + 7, vm.status_text, Rgba::from_hex(0x444444), style, w - 12);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn sample_items() -> Vec<ExplorerItem> {
        vec![
            ExplorerItem {
                name: "Windows".to_string(),
                is_dir: true,
                date_modified: "12/14/2026 05:00 AM".to_string(),
                item_type: "File folder".to_string(),
                size_label: String::new(),
                selected: false,
            },
            ExplorerItem {
                name: "Program Files".to_string(),
                is_dir: true,
                date_modified: "12/14/2026 04:12 AM".to_string(),
                item_type: "File folder".to_string(),
                size_label: String::new(),
                selected: true,
            },
            ExplorerItem {
                name: "readme.txt".to_string(),
                is_dir: false,
                date_modified: "12/13/2026 11:30 PM".to_string(),
                item_type: "Text Document".to_string(),
                size_label: "4 KB".to_string(),
                selected: false,
            },
        ]
    }

    #[test]
    fn renders_all_6_explorer_eras_distinctly_with_valid_hit_zones() {
        let items = sample_items();
        let navs = ["Desktop", "Documents", "This PC", "Network"];
        let mut signatures: HashSet<Vec<u8>> = HashSet::new();
        let w = 800u32;
        let h = 520u32;
        let bounds = Rect::new(0, 0, w as i32, h as i32);

        for era in ExplorerEra::ALL {
            let vm = ExplorerViewModel {
                era,
                current_path: "C:\\Users\\vida",
                address_text: "C:\\Users\\vida",
                search_text: "",
                nav_items: &navs,
                items: &items,
                status_text: "3 items | 1 item selected",
                can_back: true,
                can_forward: false,
                active_tab_title: "vida",
                hover_pos: Some((300, 180)),
                scroll_y: 0,
            };

            let (rgba, zones) = render_explorer_window_rgba32(&vm, w, h);
            assert_eq!(rgba.len(), (w * h * 4) as usize);
            assert!(rgba.iter().any(|&b| b != 0));
            assert!(bounds.contains_rect(zones.address_bar));
            assert_eq!(zones.nav_rects.len(), navs.len());
            assert_eq!(zones.item_rects.len(), items.len());
            assert!(!zones.command_btns.is_empty());

            for &(_, r) in &zones.nav_rects {
                assert!(bounds.contains_rect(r), "nav rect out of bounds for {era:?}: {r:?}");
            }
            for &(_, r) in &zones.item_rects {
                assert!(bounds.contains_rect(r), "item rect out of bounds for {era:?}: {r:?}");
            }
            for (lbl, r) in &zones.command_btns {
                assert!(!lbl.is_empty());
                assert!(bounds.contains_rect(*r), "command btn {lbl} out of bounds for {era:?}");
            }

            match era {
                ExplorerEra::Win31FileManager => {
                    assert!(zones.back_btn.is_none());
                    assert!(zones.search_box.is_none());
                }
                ExplorerEra::Classic9x2k | ExplorerEra::WinXpLuna => {
                    assert!(zones.back_btn.is_some());
                    assert!(zones.forward_btn.is_some());
                    assert!(zones.up_btn.is_some());
                }
                ExplorerEra::Win7Aero => {
                    assert!(zones.back_btn.is_some());
                    assert!(zones.forward_btn.is_some());
                    assert!(zones.search_box.is_some());
                }
                ExplorerEra::Win81_10Ribbon | ExplorerEra::Win11WinUi3 => {
                    assert!(zones.back_btn.is_some());
                    assert!(zones.forward_btn.is_some());
                    assert!(zones.up_btn.is_some());
                    assert!(zones.search_box.is_some());
                }
            }

            assert!(
                signatures.insert(rgba),
                "era {era:?} rendered identical framebuffer to another era"
            );
        }
        assert_eq!(signatures.len(), 6);
    }

    #[test]
    fn explorer_winxp_luna_has_shellstyle_blue_gradient_left_pane() {
        let items = sample_items();
        let vm = ExplorerViewModel {
            era: ExplorerEra::WinXpLuna,
            current_path: "C:\\",
            address_text: "C:\\",
            search_text: "",
            nav_items: &["Desktop", "My Documents", "My Computer"],
            items: &items,
            status_text: "3 objects",
            can_back: true,
            can_forward: true,
            active_tab_title: "Local Disk (C:)",
            hover_pos: None,
            scroll_y: 0,
        };
        let (rgba, _zones) = render_explorer_window_rgba32(&vm, 760, 480);
        // Sample left margin inside shellstyle.dll blue gradient (x=4, y=120).
        let idx = (120usize * 760 + 4) * 4;
        assert!(
            rgba[idx + 2] > rgba[idx] + 60,
            "expected blue shellstyle gradient pixel, got rgb=({},{},{})",
            rgba[idx],
            rgba[idx + 1],
            rgba[idx + 2]
        );
    }

    #[test]
    fn explorer_handles_zero_size_and_scroll_clipping_safely() {
        let items = sample_items();
        let vm = ExplorerViewModel {
            era: ExplorerEra::Win11WinUi3,
            current_path: "C:\\",
            address_text: "C:\\",
            search_text: "readme",
            nav_items: &["Home", "This PC"],
            items: &items,
            status_text: "3 items",
            can_back: false,
            can_forward: false,
            active_tab_title: "Home",
            hover_pos: None,
            scroll_y: 40,
        };
        let (empty_buf, _) = render_explorer_window_rgba32(&vm, 0, 0);
        assert!(empty_buf.is_empty());

        let (rgba, zones) = render_explorer_window_rgba32(&vm, 640, 400);
        assert_eq!(rgba.len(), 640 * 400 * 4);
        // With scroll_y = 40 and row_h = 28, item 0 is scrolled above viewport.
        assert!(zones.item_rects.iter().all(|&(idx, _)| idx >= 1));
    }

    #[test]
    fn column_header_rects_populated_and_hit_testable_in_all_6_eras() {
        let items = sample_items();
        let navs = ["Desktop", "Documents", "This PC"];
        let w = 800u32;
        let h = 520u32;
        let bounds = Rect::new(0, 0, w as i32, h as i32);

        for era in ExplorerEra::ALL {
            let vm = ExplorerViewModel {
                era,
                current_path: "C:\\Users\\vida",
                address_text: "C:\\Users\\vida",
                search_text: "",
                nav_items: &navs,
                items: &items,
                status_text: "3 items",
                can_back: true,
                can_forward: false,
                active_tab_title: "vida",
                hover_pos: None,
                scroll_y: 0,
            };
            let (_rgba, zones) = render_explorer_window_sorted_rgba32(&vm, w, h, 0, true);
            assert_eq!(
                zones.column_header_rects.len(),
                4,
                "expected 4 column headers for {era:?}"
            );

            let mut seen_cols = HashSet::new();
            for &(col, r) in &zones.column_header_rects {
                assert!(col < 4, "invalid col index {col} for {era:?}");
                assert!(seen_cols.insert(col), "duplicate col {col} for {era:?}");
                assert!(bounds.contains_rect(r), "col {col} out of bounds for {era:?}: {r:?}");
                assert!(r.w > 10 && r.h >= 16, "col {col} too small for {era:?}: {r:?}");
                // Hit-test center point hits this exact column and no other.
                let cx = r.x + r.w / 2;
                let cy = r.y + r.h / 2;
                let hits: Vec<usize> = zones
                    .column_header_rects
                    .iter()
                    .filter(|&&(_, hr)| hr.contains_point(cx, cy))
                    .map(|&(c, _)| c)
                    .collect();
                assert_eq!(hits, vec![col], "center hit mismatch for {era:?} col {col}");
            }
            assert_eq!(seen_cols.len(), 4);
        }
    }

    #[test]
    fn sort_explorer_items_groups_folders_and_sorts_naturally() {
        let mut items = vec![
            ExplorerItem {
                name: "file10.txt".to_string(),
                is_dir: false,
                date_modified: "12/14/2026 03:00 PM".to_string(),
                item_type: "Text Document".to_string(),
                size_label: "10 KB".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "file2.txt".to_string(),
                is_dir: false,
                date_modified: "12/13/2026 09:00 AM".to_string(),
                item_type: "Text Document".to_string(),
                size_label: "2 KB".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "beta".to_string(),
                is_dir: true,
                date_modified: "12/12/2026 08:00 AM".to_string(),
                item_type: "File folder".to_string(),
                size_label: String::new(),
                selected: false,
            },
            ExplorerItem {
                name: "Alpha".to_string(),
                is_dir: true,
                date_modified: "12/14/2026 05:00 AM".to_string(),
                item_type: "File folder".to_string(),
                size_label: String::new(),
                selected: false,
            },
        ];

        // Ascending Name: folders first (Alpha, beta), then natural file order (file2.txt, file10.txt).
        sort_explorer_items(&mut items, 0, true);
        let asc_names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(asc_names, vec!["Alpha", "beta", "file2.txt", "file10.txt"]);

        // Descending Name: files first (file10.txt, file2.txt), then folders last (beta, Alpha).
        sort_explorer_items(&mut items, 0, false);
        let desc_names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(desc_names, vec!["file10.txt", "file2.txt", "beta", "Alpha"]);

        // Ascending Date modified: folders first by date (beta 12/12 < Alpha 12/14), then files by date.
        sort_explorer_items(&mut items, 1, true);
        let date_names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(date_names, vec!["beta", "Alpha", "file2.txt", "file10.txt"]);
    }

    #[test]
    fn sort_explorer_items_numeric_size_and_type() {
        let mut items = vec![
            ExplorerItem {
                name: "big.iso".to_string(),
                is_dir: false,
                date_modified: "12/14/2026 01:00 PM".to_string(),
                item_type: "Disc Image File".to_string(),
                size_label: "2 GB".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "medium.bin".to_string(),
                is_dir: false,
                date_modified: "12/14/2026 01:00 PM".to_string(),
                item_type: "BIN File".to_string(),
                size_label: "1 MB".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "tiny.cfg".to_string(),
                is_dir: false,
                date_modified: "12/14/2026 01:00 PM".to_string(),
                item_type: "CFG File".to_string(),
                size_label: "512 B".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "small.txt".to_string(),
                is_dir: false,
                date_modified: "12/14/2026 01:00 PM".to_string(),
                item_type: "Text Document".to_string(),
                size_label: "2 KB".to_string(),
                selected: false,
            },
            ExplorerItem {
                name: "Docs".to_string(),
                is_dir: true,
                date_modified: "12/14/2026 01:00 PM".to_string(),
                item_type: "File folder".to_string(),
                size_label: String::new(),
                selected: false,
            },
        ];

        // Col 3 ascending: folder first, then 512 B < 2 KB < 1 MB < 2 GB.
        sort_explorer_items(&mut items, 3, true);
        let asc_sizes: Vec<&str> = items.iter().map(|i| i.size_label.as_str()).collect();
        assert_eq!(asc_sizes, vec!["", "512 B", "2 KB", "1 MB", "2 GB"]);

        // Col 3 descending: 2 GB > 1 MB > 2 KB > 512 B, then folder last.
        sort_explorer_items(&mut items, 3, false);
        let desc_sizes: Vec<&str> = items.iter().map(|i| i.size_label.as_str()).collect();
        assert_eq!(desc_sizes, vec!["2 GB", "1 MB", "2 KB", "512 B", ""]);

        // Col 2 ascending: folder first, then BIN File < CFG File < Disc Image File < Text Document.
        sort_explorer_items(&mut items, 2, true);
        let types: Vec<&str> = items.iter().map(|i| i.item_type.as_str()).collect();
        assert_eq!(
            types,
            vec!["File folder", "BIN File", "CFG File", "Disc Image File", "Text Document"]
        );
    }

    #[test]
    fn sort_chevron_renders_distinctly_for_direction_and_column() {
        let items = sample_items();
        let navs = ["Home", "This PC"];
        let w = 800u32;
        let h = 480u32;

        for era in ExplorerEra::ALL {
            let vm = ExplorerViewModel {
                era,
                current_path: "C:\\",
                address_text: "C:\\",
                search_text: "",
                nav_items: &navs,
                items: &items,
                status_text: "3 items",
                can_back: false,
                can_forward: false,
                active_tab_title: "C:\\",
                hover_pos: None,
                scroll_y: 0,
            };

            let (rgba_asc, zones_asc) = render_explorer_window_sorted_rgba32(&vm, w, h, 0, true);
            let (rgba_desc, _) = render_explorer_window_sorted_rgba32(&vm, w, h, 0, false);
            let (rgba_size, _) = render_explorer_window_sorted_rgba32(&vm, w, h, 3, true);

            // Ascending vs descending chevron on col 0 must differ inside col 0 header rect.
            let col0 = zones_asc
                .column_header_rects
                .iter()
                .find(|&&(c, _)| c == 0)
                .map(|&(_, r)| r)
                .expect("col 0 header rect");
            let mut diff_dir_px = 0usize;
            for y in col0.y..col0.bottom() {
                for x in col0.x..col0.right() {
                    let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
                    if rgba_asc[idx..idx + 4] != rgba_desc[idx..idx + 4] {
                        diff_dir_px += 1;
                    }
                }
            }
            assert!(
                diff_dir_px >= 6,
                "expected ascending/descending chevron difference in col 0 for {era:?}, got {diff_dir_px} px"
            );

            // Moving sort_col from 0 to 3 must render chevron pixels inside col 3 header rect.
            let col3 = zones_asc
                .column_header_rects
                .iter()
                .find(|&&(c, _)| c == 3)
                .map(|&(_, r)| r)
                .expect("col 3 header rect");
            let mut diff_col3_px = 0usize;
            for y in col3.y..col3.bottom() {
                for x in col3.x..col3.right() {
                    let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
                    if rgba_asc[idx..idx + 4] != rgba_size[idx..idx + 4] {
                        diff_col3_px += 1;
                    }
                }
            }
            assert!(
                diff_col3_px >= 10,
                "expected sort chevron pixels in col 3 for {era:?}, got {diff_col3_px} px"
            );

            // Backward compatibility: render_explorer_window_rgba32 == sorted(0, true).
            let (rgba_compat, zones_compat) = render_explorer_window_rgba32(&vm, w, h);
            assert_eq!(rgba_compat, rgba_asc);
            assert_eq!(zones_compat, zones_asc);
        }
    }
}
