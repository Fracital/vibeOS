//! Standalone GDI region interval algebra kernels compiled to
//! `public/vibedos-wasm/vibe-gdi.wasm` (zero host imports).
//!
//! Mirrors `mergeXIntervals`, `combineIntervalSets`, `combineRectSets`,
//! `getRegionComplexity`, and `getRectsBoundingBox` in `src/nt/x86hle/gdi.ts`
//! with exact parity.

pub const RGN_AND: i32 = 1;
pub const RGN_OR: i32 = 2;
pub const RGN_XOR: i32 = 3;
pub const RGN_DIFF: i32 = 4;
pub const RGN_COPY: i32 = 5;

pub const RGN_ERROR: i32 = 0;
pub const NULLREGION: i32 = 1;
pub const SIMPLEREGION: i32 = 2;
pub const COMPLEXREGION: i32 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GdiRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[inline]
pub fn is_valid_rect(r: GdiRect) -> bool {
    r.left < r.right && r.top < r.bottom
}

/// Merges overlapping or touching `[x0, x1]` intervals in ascending order.
pub fn merge_x_intervals(mut intervals: Vec<(i32, i32)>) -> Vec<(i32, i32)> {
    if intervals.len() <= 1 {
        return intervals;
    }
    intervals.sort_unstable_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut out = Vec::with_capacity(intervals.len());
    out.push(intervals[0]);
    for cur in intervals.into_iter().skip(1) {
        let prev = out.last_mut().unwrap();
        if cur.0 <= prev.1 {
            if cur.1 > prev.1 {
                prev.1 = cur.1;
            }
        } else {
            out.push(cur);
        }
    }
    out
}

#[inline]
fn in_interval_set(set: &[(i32, i32)], mid: f64) -> bool {
    for &(x0, x1) in set {
        if mid >= x0 as f64 && mid < x1 as f64 {
            return true;
        }
    }
    false
}

/// Combines two sorted, disjoint X-interval sets under a Win32 region mode.
pub fn combine_interval_sets(a: &[(i32, i32)], b: &[(i32, i32)], mode: i32) -> Vec<(i32, i32)> {
    let mut xs = Vec::with_capacity((a.len() + b.len()) * 2);
    for &(x0, x1) in a {
        xs.push(x0);
        xs.push(x1);
    }
    for &(x0, x1) in b {
        xs.push(x0);
        xs.push(x1);
    }
    if xs.len() < 2 {
        return Vec::new();
    }
    xs.sort_unstable();

    let mut out: Vec<(i32, i32)> = Vec::new();
    for pair in xs.windows(2) {
        let x0 = pair[0];
        let x1 = pair[1];
        if x0 >= x1 {
            continue;
        }
        // Match JS IEEE-754 double precision `(x0 + x1) * 0.5` with zero i32 overflow.
        let mid = (x0 as f64 + x1 as f64) * 0.5;
        let in_a = in_interval_set(a, mid);
        let in_b = in_interval_set(b, mid);
        let keep = match mode {
            RGN_AND => in_a && in_b,
            RGN_OR => in_a || in_b,
            RGN_XOR => in_a != in_b,
            RGN_DIFF => in_a && !in_b,
            _ => false,
        };
        if keep {
            if let Some(last) = out.last_mut() {
                if last.1 == x0 {
                    last.1 = x1;
                    continue;
                }
            }
            out.push((x0, x1));
        }
    }
    out
}

struct YBand {
    top: i32,
    bottom: i32,
    spans: Vec<(i32, i32)>,
}

/// Combines two rectangle sets using Y-band sweep and X-interval algebra,
/// coalescing vertically adjacent bands with identical X spans.
pub fn combine_rect_sets(src1: &[GdiRect], src2: &[GdiRect], mode: i32) -> Vec<GdiRect> {
    if mode == RGN_COPY {
        return src1.iter().copied().filter(|&r| is_valid_rect(r)).collect();
    }

    let mut ys = Vec::with_capacity((src1.len() + src2.len()) * 2);
    for &r in src1 {
        if is_valid_rect(r) {
            ys.push(r.top);
            ys.push(r.bottom);
        }
    }
    for &r in src2 {
        if is_valid_rect(r) {
            ys.push(r.top);
            ys.push(r.bottom);
        }
    }
    if ys.len() < 2 {
        return Vec::new();
    }
    ys.sort_unstable();
    ys.dedup();

    let mut bands: Vec<YBand> = Vec::new();
    for pair in ys.windows(2) {
        let y0 = pair[0];
        let y1 = pair[1];
        if y0 >= y1 {
            continue;
        }
        let mut a_intervals = Vec::new();
        for &r in src1 {
            if is_valid_rect(r) && r.top <= y0 && r.bottom >= y1 {
                a_intervals.push((r.left, r.right));
            }
        }
        let mut b_intervals = Vec::new();
        for &r in src2 {
            if is_valid_rect(r) && r.top <= y0 && r.bottom >= y1 {
                b_intervals.push((r.left, r.right));
            }
        }
        let spans = combine_interval_sets(
            &merge_x_intervals(a_intervals),
            &merge_x_intervals(b_intervals),
            mode,
        );
        if spans.is_empty() {
            continue;
        }

        // Coalesce vertically adjacent bands that share identical X spans.
        if let Some(prev) = bands.last_mut() {
            if prev.bottom == y0 && prev.spans == spans {
                prev.bottom = y1;
                continue;
            }
        }
        bands.push(YBand {
            top: y0,
            bottom: y1,
            spans,
        });
    }

    let mut result = Vec::new();
    for band in bands {
        for (left, right) in band.spans {
            result.push(GdiRect {
                left,
                top: band.top,
                right,
                bottom: band.bottom,
            });
        }
    }
    result
}

#[inline]
pub fn get_region_complexity(rect_count: usize) -> i32 {
    if rect_count == 0 {
        NULLREGION
    } else if rect_count == 1 {
        SIMPLEREGION
    } else {
        COMPLEXREGION
    }
}

pub fn get_rects_bounding_box(rects: &[GdiRect]) -> GdiRect {
    if rects.is_empty() {
        return GdiRect {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
    }
    let mut left = rects[0].left;
    let mut top = rects[0].top;
    let mut right = rects[0].right;
    let mut bottom = rects[0].bottom;
    for &r in &rects[1..] {
        if r.left < left {
            left = r.left;
        }
        if r.top < top {
            top = r.top;
        }
        if r.right > right {
            right = r.right;
        }
        if r.bottom > bottom {
            bottom = r.bottom;
        }
    }
    GdiRect {
        left,
        top,
        right,
        bottom,
    }
}

// ---------------------------------------------------------------------------
// C ABI exports for standalone wasm32 (zero host imports)
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)]
pub extern "C" fn gdi_alloc_i32(len: usize) -> *mut i32 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let mut buf = Vec::<i32>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` must have been returned by `gdi_alloc_i32(len)`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gdi_free_i32(ptr: *mut i32, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    unsafe {
        drop(Vec::from_raw_parts(ptr, 0, len));
    }
}

unsafe fn read_rects(ptr: *const i32, count: usize) -> Vec<GdiRect> {
    if ptr.is_null() || count == 0 {
        return Vec::new();
    }
    let raw = unsafe { std::slice::from_raw_parts(ptr, count * 4) };
    let mut out = Vec::with_capacity(count);
    for chunk in raw.chunks_exact(4) {
        out.push(GdiRect {
            left: chunk[0],
            top: chunk[1],
            right: chunk[2],
            bottom: chunk[3],
        });
    }
    out
}

/// Executes `combine_rect_sets` on flat `[left, top, right, bottom]` arrays.
///
/// Always returns the exact output rect count `n`. Writes the output rects into
/// `out_ptr` (length `n * 4` `i32` elements) only when `!out_ptr.is_null()` and
/// `out_cap >= n`. When `out_cap < n`, the caller should allocate `n * 4` `i32`s
/// and invoke again.
///
/// # Safety
/// Non-null pointers must be valid for `count * 4` readable (or `out_cap * 4`
/// writable) `i32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gdi_combine_rect_sets_wasm(
    src1_ptr: *const i32,
    src1_count: usize,
    src2_ptr: *const i32,
    src2_count: usize,
    mode: i32,
    out_ptr: *mut i32,
    out_cap: usize,
) -> usize {
    let src1 = unsafe { read_rects(src1_ptr, src1_count) };
    let src2 = unsafe { read_rects(src2_ptr, src2_count) };
    let res = combine_rect_sets(&src1, &src2, mode);
    let n = res.len();
    if !out_ptr.is_null() && out_cap >= n && n > 0 {
        let out = unsafe { std::slice::from_raw_parts_mut(out_ptr, n * 4) };
        for (i, r) in res.iter().enumerate() {
            let base = i * 4;
            out[base] = r.left;
            out[base + 1] = r.top;
            out[base + 2] = r.right;
            out[base + 3] = r.bottom;
        }
    }
    n
}

#[unsafe(no_mangle)]
pub extern "C" fn gdi_region_complexity_wasm(count: usize) -> i32 {
    get_region_complexity(count)
}

/// Writes the bounding box `[left, top, right, bottom]` to `out_ptr` and returns
/// the region complexity (`NULLREGION`, `SIMPLEREGION`, or `COMPLEXREGION`).
///
/// # Safety
/// `rects_ptr` must be valid for `count * 4` readable `i32`s when non-null.
/// `out_ptr` must be valid for 4 writable `i32`s when non-null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gdi_rects_bbox_wasm(
    rects_ptr: *const i32,
    count: usize,
    out_ptr: *mut i32,
) -> i32 {
    let rects = unsafe { read_rects(rects_ptr, count) };
    let bbox = get_rects_bounding_box(&rects);
    if !out_ptr.is_null() {
        let out = unsafe { std::slice::from_raw_parts_mut(out_ptr, 4) };
        out[0] = bbox.left;
        out[1] = bbox.top;
        out[2] = bbox.right;
        out[3] = bbox.bottom;
    }
    get_region_complexity(rects.len())
}

// ---------------------------------------------------------------------------
// Hot GDI 2D drawing kernels: hatch fills, Bresenham lines, polylines,
// ellipse fill/stroke, rounded-rect fill/stroke, and polygon scanline fill.
// ---------------------------------------------------------------------------

pub const HS_HORIZONTAL: i32 = 0;
pub const HS_VERTICAL: i32 = 1;
pub const HS_FDIAGONAL: i32 = 2;
pub const HS_BDIAGONAL: i32 = 3;
pub const HS_CROSS: i32 = 4;
pub const HS_DIAGCROSS: i32 = 5;

pub const BS_SOLID: i32 = 0;
pub const BS_HATCHED: i32 = 2;

static mut SCRATCH_FB: Vec<u32> = Vec::new();
static mut SCRATCH_PTS: Vec<i32> = Vec::new();
static mut SCRATCH_XS: Vec<f64> = Vec::new();

#[unsafe(no_mangle)]
pub extern "C" fn gdi_scratch_u32_ptr(min_len: usize) -> *mut u32 {
    if min_len == 0 {
        return std::ptr::null_mut();
    }
    unsafe {
        let v = &mut *std::ptr::addr_of_mut!(SCRATCH_FB);
        if v.len() < min_len {
            v.resize(min_len, 0);
        }
        v.as_mut_ptr()
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn gdi_scratch_pts_ptr(min_len: usize) -> *mut i32 {
    if min_len == 0 {
        return std::ptr::null_mut();
    }
    unsafe {
        let v = &mut *std::ptr::addr_of_mut!(SCRATCH_PTS);
        if v.len() < min_len {
            v.resize(min_len, 0);
        }
        v.as_mut_ptr()
    }
}

#[inline]
pub fn is_hatch_foreground(hatch: i32, x: i32, y: i32) -> bool {
    let mx = x & 7;
    let my = y & 7;
    match hatch {
        HS_HORIZONTAL => my == 0,
        HS_VERTICAL => mx == 0,
        HS_FDIAGONAL => mx == my,
        HS_BDIAGONAL => ((mx + my) & 7) == 7,
        HS_CROSS => mx == 0 || my == 0,
        HS_DIAGCROSS => mx == my || ((mx + my) & 7) == 7,
        _ => true,
    }
}

#[inline]
fn plot_clipped(
    fb: &mut [u32],
    stride: i32,
    band_y: i32,
    clip_l: i32,
    clip_t: i32,
    clip_r: i32,
    clip_b: i32,
    x: i32,
    y: i32,
    rgba: u32,
) {
    if x < clip_l || x >= clip_r || y < clip_t || y >= clip_b {
        return;
    }
    let rel_y = y - band_y;
    if rel_y < 0 {
        return;
    }
    let idx = (rel_y as usize) * (stride as usize) + (x as usize);
    if idx < fb.len() {
        fb[idx] = rgba;
    }
}

pub fn hatch_fill_rect(
    fb: &mut [u32],
    stride: i32,
    band_y: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    hatch: i32,
    fg_rgba: u32,
    bg_rgba: u32,
    opaque: bool,
) {
    if x0 >= x1 || y0 >= y1 || stride <= 0 {
        return;
    }
    let s = stride as usize;
    for y in y0..y1 {
        let rel_y = y - band_y;
        if rel_y < 0 {
            continue;
        }
        let row_off = (rel_y as usize) * s;
        if row_off + (x1 as usize) > fb.len() {
            break;
        }
        for x in x0..x1 {
            if is_hatch_foreground(hatch, x, y) {
                fb[row_off + (x as usize)] = fg_rgba;
            } else if opaque {
                fb[row_off + (x as usize)] = bg_rgba;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn draw_bresenham_line(
    fb: &mut [u32],
    stride: i32,
    band_y: i32,
    clip_l: i32,
    clip_t: i32,
    clip_r: i32,
    clip_b: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    rgba: u32,
    width: i32,
    exclude_end: bool,
) {
    if stride <= 0 {
        return;
    }
    let mut cx = x0;
    let mut cy = y0;
    let ex = x1;
    let ey = y1;
    let dx = (ex - cx).abs();
    let dy = (ey - cy).abs();
    let sx = if cx < ex { 1 } else { -1 };
    let sy = if cy < ey { 1 } else { -1 };
    let mut err = dx - dy;
    let half = width.div_euclid(2);

    loop {
        if exclude_end && cx == ex && cy == ey {
            break;
        }
        if width <= 1 {
            plot_clipped(fb, stride, band_y, clip_l, clip_t, clip_r, clip_b, cx, cy, rgba);
        } else {
            for wy in -half..(width - half) {
                for wx in -half..(width - half) {
                    plot_clipped(
                        fb,
                        stride,
                        band_y,
                        clip_l,
                        clip_t,
                        clip_r,
                        clip_b,
                        cx + wx,
                        cy + wy,
                        rgba,
                    );
                }
            }
        }
        if cx == ex && cy == ey {
            break;
        }
        let e2 = err * 2;
        if e2 > -dy {
            err -= dy;
            cx += sx;
        }
        if e2 < dx {
            err += dx;
            cy += sy;
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn draw_ellipse(
    fb: &mut [u32],
    stride: i32,
    band_y: i32,
    clip_l: i32,
    clip_t: i32,
    clip_r: i32,
    clip_b: i32,
    l: i32,
    t: i32,
    r: i32,
    b: i32,
    brush_rgba: Option<u32>,
    pen_rgba: Option<u32>,
) {
    if stride <= 0 || (brush_rgba.is_none() && pen_rgba.is_none()) {
        return;
    }
    let cx = (l + r - 1) as f64 / 2.0;
    let cy = (t + b - 1) as f64 / 2.0;
    let rx = ((r - l) as f64 / 2.0).max(0.5);
    let ry = ((b - t) as f64 / 2.0).max(0.5);

    let inside = |x: i32, y: i32| -> bool {
        let dx = (x as f64 - cx) / rx;
        let dy = (y as f64 - cy) / ry;
        dx * dx + dy * dy <= 1.0
    };

    let x0 = clip_l.max(l);
    let y0 = clip_t.max(t);
    let x1 = clip_r.min(r);
    let y1 = clip_b.min(b);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let s = stride as usize;
    for y in y0..y1 {
        let rel_y = y - band_y;
        if rel_y < 0 {
            continue;
        }
        let row_off = (rel_y as usize) * s;
        if row_off + (x1 as usize) > fb.len() {
            break;
        }
        for x in x0..x1 {
            if !inside(x, y) {
                continue;
            }
            let is_edge =
                !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
            if is_edge {
                if let Some(p) = pen_rgba {
                    fb[row_off + (x as usize)] = p;
                } else if let Some(br) = brush_rgba {
                    fb[row_off + (x as usize)] = br;
                }
            } else if let Some(br) = brush_rgba {
                fb[row_off + (x as usize)] = br;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn draw_round_rect(
    fb: &mut [u32],
    stride: i32,
    band_y: i32,
    clip_l: i32,
    clip_t: i32,
    clip_r: i32,
    clip_b: i32,
    l: i32,
    t: i32,
    r: i32,
    b: i32,
    el_w: i32,
    el_h: i32,
    brush_rgba: Option<u32>,
    pen_rgba: Option<u32>,
) {
    let w = r - l;
    let h = b - t;
    if w <= 0 || h <= 0 || stride <= 0 || (brush_rgba.is_none() && pen_rgba.is_none()) {
        return;
    }
    let rx = 0.max(el_w.div_euclid(2).min(w.div_euclid(2)));
    let ry = 0.max(el_h.div_euclid(2).min(h.div_euclid(2)));
    let rx2 = (rx as f64) * (rx as f64);
    let ry2 = (ry as f64) * (ry as f64);

    let inside = |x: i32, y: i32| -> bool {
        if x < l || x >= r || y < t || y >= b {
            return false;
        }
        let mut dx = 0i32;
        let mut dy = 0i32;
        if x < l + rx {
            dx = l + rx - x;
        } else if x >= r - rx {
            dx = x - (r - 1 - rx);
        }
        if y < t + ry {
            dy = t + ry - y;
        } else if y >= b - ry {
            dy = y - (b - 1 - ry);
        }
        if dx == 0 || dy == 0 {
            return true;
        }
        if rx == 0 || ry == 0 {
            return true;
        }
        let dxf = dx as f64;
        let dyf = dy as f64;
        (dxf * dxf) / rx2 + (dyf * dyf) / ry2 <= 1.05
    };

    let x0 = clip_l.max(l);
    let y0 = clip_t.max(t);
    let x1 = clip_r.min(r);
    let y1 = clip_b.min(b);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let s = stride as usize;
    for y in y0..y1 {
        let rel_y = y - band_y;
        if rel_y < 0 {
            continue;
        }
        let row_off = (rel_y as usize) * s;
        if row_off + (x1 as usize) > fb.len() {
            break;
        }
        for x in x0..x1 {
            if !inside(x, y) {
                continue;
            }
            let is_edge =
                !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
            if is_edge {
                if let Some(p) = pen_rgba {
                    fb[row_off + (x as usize)] = p;
                } else if let Some(br) = brush_rgba {
                    fb[row_off + (x as usize)] = br;
                }
            } else if let Some(br) = brush_rgba {
                fb[row_off + (x as usize)] = br;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn fill_polygon_scanline(
    fb: &mut [u32],
    stride: i32,
    band_y: i32,
    clip_l: i32,
    clip_t: i32,
    clip_r: i32,
    clip_b: i32,
    pts: &[(i32, i32)],
    brush_style: i32,
    hatch: i32,
    fg_rgba: u32,
    bg_rgba: u32,
    opaque: bool,
    intersections: &mut Vec<f64>,
) {
    if pts.len() < 3 || stride <= 0 {
        return;
    }
    let mut min_y = pts[0].1;
    let mut max_y = pts[0].1;
    for &(_, py) in pts.iter().skip(1) {
        if py < min_y {
            min_y = py;
        }
        if py > max_y {
            max_y = py;
        }
    }
    let y_start = clip_t.max(min_y);
    let y_end = (clip_b - 1).min(max_y);
    if y_start > y_end {
        return;
    }

    let n = pts.len();
    let s = stride as usize;
    for y in y_start..=y_end {
        intersections.clear();
        let fy = y as f64 + 0.5;
        for i in 0..n {
            let (p1x, p1y) = pts[i];
            let (p2x, p2y) = pts[(i + 1) % n];
            let y1 = p1y as f64;
            let y2 = p2y as f64;
            if (y1 <= fy && y2 > fy) || (y2 <= fy && y1 > fy) {
                let t = (fy - y1) / (y2 - y1);
                intersections.push(p1x as f64 + t * (p2x - p1x) as f64);
            }
        }
        intersections.sort_unstable_by(|a, b| a.total_cmp(b));
        let rel_y = y - band_y;
        if rel_y < 0 {
            continue;
        }
        let row_off = (rel_y as usize) * s;
        let mut i = 0;
        while i + 1 < intersections.len() {
            let x0 = clip_l.max(intersections[i].ceil() as i32);
            let x1 = clip_r.min((intersections[i + 1].floor() as i32) + 1);
            if x0 < x1 && row_off + (x1 as usize) <= fb.len() {
                if brush_style == BS_HATCHED {
                    for x in x0..x1 {
                        if is_hatch_foreground(hatch, x, y) {
                            fb[row_off + (x as usize)] = fg_rgba;
                        } else if opaque {
                            fb[row_off + (x as usize)] = bg_rgba;
                        }
                    }
                } else {
                    fb[row_off + (x0 as usize)..row_off + (x1 as usize)].fill(fg_rgba);
                }
            }
            i += 2;
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gdi_hatch_fill_rect_wasm(
    fb_ptr: *mut u32,
    fb_len: usize,
    stride: i32,
    band_y: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    hatch: i32,
    fg_rgba: u32,
    bg_rgba: u32,
    opaque: i32,
) {
    if fb_ptr.is_null() || fb_len == 0 {
        return;
    }
    let fb = unsafe { std::slice::from_raw_parts_mut(fb_ptr, fb_len) };
    hatch_fill_rect(fb, stride, band_y, x0, y0, x1, y1, hatch, fg_rgba, bg_rgba, opaque != 0);
}

#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gdi_bresenham_line_wasm(
    fb_ptr: *mut u32,
    fb_len: usize,
    stride: i32,
    band_y: i32,
    clip_l: i32,
    clip_t: i32,
    clip_r: i32,
    clip_b: i32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    rgba: u32,
    width: i32,
    exclude_end: i32,
) {
    if fb_ptr.is_null() || fb_len == 0 {
        return;
    }
    let fb = unsafe { std::slice::from_raw_parts_mut(fb_ptr, fb_len) };
    draw_bresenham_line(
        fb,
        stride,
        band_y,
        clip_l,
        clip_t,
        clip_r,
        clip_b,
        x0,
        y0,
        x1,
        y1,
        rgba,
        width,
        exclude_end != 0,
    );
}

#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gdi_polyline_wasm(
    fb_ptr: *mut u32,
    fb_len: usize,
    stride: i32,
    band_y: i32,
    clip_l: i32,
    clip_t: i32,
    clip_r: i32,
    clip_b: i32,
    pts_ptr: *const i32,
    pts_count: usize,
    rgba: u32,
    width: i32,
    closed: i32,
) {
    if fb_ptr.is_null() || fb_len == 0 || pts_ptr.is_null() || pts_count < 2 {
        return;
    }
    let fb = unsafe { std::slice::from_raw_parts_mut(fb_ptr, fb_len) };
    let raw = unsafe { std::slice::from_raw_parts(pts_ptr, pts_count * 2) };
    let segs = if closed != 0 { pts_count } else { pts_count - 1 };
    for i in 0..segs {
        let j = (i + 1) % pts_count;
        draw_bresenham_line(
            fb,
            stride,
            band_y,
            clip_l,
            clip_t,
            clip_r,
            clip_b,
            raw[i * 2],
            raw[i * 2 + 1],
            raw[j * 2],
            raw[j * 2 + 1],
            rgba,
            width,
            false,
        );
    }
}

#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gdi_ellipse_wasm(
    fb_ptr: *mut u32,
    fb_len: usize,
    stride: i32,
    band_y: i32,
    clip_l: i32,
    clip_t: i32,
    clip_r: i32,
    clip_b: i32,
    l: i32,
    t: i32,
    r: i32,
    b: i32,
    brush_rgba: u32,
    has_brush: i32,
    pen_rgba: u32,
    has_pen: i32,
) {
    if fb_ptr.is_null() || fb_len == 0 {
        return;
    }
    let fb = unsafe { std::slice::from_raw_parts_mut(fb_ptr, fb_len) };
    draw_ellipse(
        fb,
        stride,
        band_y,
        clip_l,
        clip_t,
        clip_r,
        clip_b,
        l,
        t,
        r,
        b,
        if has_brush != 0 { Some(brush_rgba) } else { None },
        if has_pen != 0 { Some(pen_rgba) } else { None },
    );
}

#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gdi_round_rect_wasm(
    fb_ptr: *mut u32,
    fb_len: usize,
    stride: i32,
    band_y: i32,
    clip_l: i32,
    clip_t: i32,
    clip_r: i32,
    clip_b: i32,
    l: i32,
    t: i32,
    r: i32,
    b: i32,
    el_w: i32,
    el_h: i32,
    brush_rgba: u32,
    has_brush: i32,
    pen_rgba: u32,
    has_pen: i32,
) {
    if fb_ptr.is_null() || fb_len == 0 {
        return;
    }
    let fb = unsafe { std::slice::from_raw_parts_mut(fb_ptr, fb_len) };
    draw_round_rect(
        fb,
        stride,
        band_y,
        clip_l,
        clip_t,
        clip_r,
        clip_b,
        l,
        t,
        r,
        b,
        el_w,
        el_h,
        if has_brush != 0 { Some(brush_rgba) } else { None },
        if has_pen != 0 { Some(pen_rgba) } else { None },
    );
}

#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gdi_fill_polygon_wasm(
    fb_ptr: *mut u32,
    fb_len: usize,
    stride: i32,
    band_y: i32,
    clip_l: i32,
    clip_t: i32,
    clip_r: i32,
    clip_b: i32,
    pts_ptr: *const i32,
    pts_count: usize,
    brush_style: i32,
    hatch: i32,
    fg_rgba: u32,
    bg_rgba: u32,
    opaque: i32,
) {
    if fb_ptr.is_null() || fb_len == 0 || pts_ptr.is_null() || pts_count < 3 {
        return;
    }
    let fb = unsafe { std::slice::from_raw_parts_mut(fb_ptr, fb_len) };
    let raw = unsafe { std::slice::from_raw_parts(pts_ptr, pts_count * 2) };
    let mut pts = Vec::with_capacity(pts_count);
    for i in 0..pts_count {
        pts.push((raw[i * 2], raw[i * 2 + 1]));
    }
    let xs = unsafe { &mut *std::ptr::addr_of_mut!(SCRATCH_XS) };
    fill_polygon_scanline(
        fb,
        stride,
        band_y,
        clip_l,
        clip_t,
        clip_r,
        clip_b,
        &pts,
        brush_style,
        hatch,
        fg_rgba,
        bg_rgba,
        opaque != 0,
        xs,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(left: i32, top: i32, right: i32, bottom: i32) -> GdiRect {
        GdiRect {
            left,
            top,
            right,
            bottom,
        }
    }

    #[test]
    fn merge_x_intervals_handles_overlap_and_touch() {
        assert_eq!(
            merge_x_intervals(vec![(10, 20), (2, 5), (5, 12), (30, 40), (32, 35)]),
            vec![(2, 20), (30, 40)]
        );
    }

    #[test]
    fn combine_rect_sets_and_or_xor_diff_copy() {
        let a = vec![r(0, 0, 10, 10)];
        let b = vec![r(5, 5, 15, 15)];

        assert_eq!(combine_rect_sets(&a, &b, RGN_AND), vec![r(5, 5, 10, 10)]);
        assert_eq!(
            combine_rect_sets(&a, &b, RGN_OR),
            vec![r(0, 0, 10, 5), r(0, 5, 15, 10), r(5, 10, 15, 15)]
        );
        assert_eq!(
            combine_rect_sets(&a, &b, RGN_XOR),
            vec![
                r(0, 0, 10, 5),
                r(0, 5, 5, 10),
                r(10, 5, 15, 10),
                r(5, 10, 15, 15),
            ]
        );
        assert_eq!(
            combine_rect_sets(&a, &b, RGN_DIFF),
            vec![r(0, 0, 10, 5), r(0, 5, 5, 10)]
        );
        assert_eq!(
            combine_rect_sets(&[r(10, 10, 10, 20), r(1, 2, 3, 4)], &b, RGN_COPY),
            vec![r(1, 2, 3, 4)]
        );
    }

    #[test]
    fn combine_rect_sets_coalesces_vertical_bands() {
        let a = vec![r(0, 0, 20, 20)];
        let hole = vec![r(5, 5, 15, 15)];
        let res = combine_rect_sets(&a, &hole, RGN_DIFF);
        assert_eq!(
            res,
            vec![
                r(0, 0, 20, 5),
                r(0, 5, 5, 15),
                r(15, 5, 20, 15),
                r(0, 15, 20, 20),
            ]
        );
    }

    #[test]
    fn combine_rect_sets_handles_extreme_i32_without_overflow() {
        let a = vec![r(i32::MIN, -10, i32::MAX, 10)];
        let b = vec![r(-100, -5, 100, 5)];
        let res = combine_rect_sets(&a, &b, RGN_AND);
        assert_eq!(res, vec![r(-100, -5, 100, 5)]);
    }

    #[test]
    fn bbox_and_complexity_match_expected() {
        assert_eq!(get_region_complexity(0), NULLREGION);
        assert_eq!(get_region_complexity(1), SIMPLEREGION);
        assert_eq!(get_region_complexity(2), COMPLEXREGION);
        assert_eq!(get_rects_bounding_box(&[]), r(0, 0, 0, 0));
        assert_eq!(
            get_rects_bounding_box(&[r(5, 10, 20, 30), r(-3, 2, 12, 50)]),
            r(-3, 2, 20, 50)
        );
    }

    #[test]
    fn hatch_line_ellipse_roundrect_polygon_kernels_work() {
        let w = 64;
        let h = 64;
        let mut fb = vec![0xff00_0000u32; (w * h) as usize];

        hatch_fill_rect(&mut fb, w, 0, 4, 4, 20, 20, HS_DIAGCROSS, 0xffff_0000, 0xff00_ff00, true);
        assert_eq!(fb[8 * w as usize + 8], 0xffff_0000);
        assert_eq!(fb[8 * w as usize + 9], 0xff00_ff00);

        draw_bresenham_line(&mut fb, w, 0, 0, 0, w, h, 0, 0, 15, 15, 0xff11_2233, 1, true);
        assert_eq!(fb[0], 0xff11_2233);
        assert_eq!(fb[14 * w as usize + 14], 0xff11_2233);
        assert_ne!(fb[15 * w as usize + 15], 0xff11_2233);

        draw_ellipse(&mut fb, w, 0, 0, 0, w, h, 24, 24, 48, 48, Some(0xff44_5566), Some(0xff77_8899));
        assert_eq!(fb[36 * w as usize + 36], 0xff44_5566);

        draw_round_rect(&mut fb, w, 0, 0, 0, w, h, 2, 30, 22, 50, 8, 8, Some(0xffaa_bbcc), Some(0xffdd_eeff));
        assert_eq!(fb[40 * w as usize + 12], 0xffaa_bbcc);

        let mut xs = Vec::new();
        fill_polygon_scanline(
            &mut fb,
            w,
            0,
            0,
            0,
            w,
            h,
            &[(40, 4), (60, 4), (50, 20)],
            BS_SOLID,
            0,
            0xff12_3456,
            0,
            false,
            &mut xs,
        );
        assert_eq!(fb[8 * w as usize + 50], 0xff12_3456);
    }
}
