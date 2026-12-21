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
}
