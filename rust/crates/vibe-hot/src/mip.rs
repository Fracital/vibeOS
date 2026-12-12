//! Fast iterative 2x box-filter mip downscaler + bilinear/box final resample for crisp
//! HiDPI window previews and DWM thumbnails:
//! - hot_mip_downscale_rgba: iterative 2x mip halving + bilinear (or area box) final resample
//! - hot_mip_halve_rgba: single 2x2 box-filter mip level halving
//!
//! Pixel format matches Uint32Array views over Uint8ClampedArray RGBA buffers on little-endian:
//! bits 0..8 = R, 8..16 = G, 16..24 = B, 24..32 = A.

const ALPHA_OPAQUE: u32 = 0xff00_0000;

pub const MIP_FLAG_FORCE_OPAQUE: u32 = 1 << 0;
pub const MIP_FLAG_BOX_FINAL: u32 = 1 << 1;

#[inline(always)]
fn avg2(a: u32, b: u32) -> u32 {
	// SWAR exact rounded average of two 4x8-bit RGBA pixels without channel overflow:
	// (a + b + 1) / 2 == (a | b) - ((a ^ b) >> 1) per byte.
	let xor_half = ((a ^ b) >> 1) & 0x7f7f_7f7f;
	(a | b) - xor_half
}

#[inline(always)]
fn avg4(p00: u32, p01: u32, p10: u32, p11: u32) -> u32 {
	let rb0 = (p00 & 0x00ff_00ff) + (p01 & 0x00ff_00ff) + (p10 & 0x00ff_00ff) + (p11 & 0x00ff_00ff) + 0x0002_0002;
	let ga0 = ((p00 >> 8) & 0x00ff_00ff)
		+ ((p01 >> 8) & 0x00ff_00ff)
		+ ((p10 >> 8) & 0x00ff_00ff)
		+ ((p11 >> 8) & 0x00ff_00ff)
		+ 0x0002_0002;
	((rb0 >> 2) & 0x00ff_00ff) | (((ga0 >> 2) & 0x00ff_00ff) << 8)
}

#[inline(always)]
fn avg_slice_box(src: &[u32], src_w: usize, x0: usize, x1: usize, y0: usize, y1: usize) -> u32 {
	let mut r: u32 = 0;
	let mut g: u32 = 0;
	let mut b: u32 = 0;
	let mut a: u32 = 0;
	let mut count: u32 = 0;
	for y in y0..y1 {
		let row = &src[y * src_w..y * src_w + src_w];
		for &px in &row[x0..x1] {
			r += px & 0xff;
			g += (px >> 8) & 0xff;
			b += (px >> 16) & 0xff;
			a += px >> 24;
			count += 1;
		}
	}
	if count == 0 {
		return 0;
	}
	let half = count >> 1;
	((r + half) / count)
		| (((g + half) / count) << 8)
		| (((b + half) / count) << 16)
		| (((a + half) / count) << 24)
}

/// Halves an RGBA image by 2x in both dimensions using a 2x2 box filter.
/// Output dimensions are `((src_w >> 1).max(1), (src_h >> 1).max(1))`.
/// Trailing odd edge rows/columns are folded into the final pixel via exact box averaging.
pub fn mip_halve_rgba(dst: &mut [u32], src: &[u32], src_w: usize, src_h: usize, force_opaque: bool) -> (usize, usize) {
	if src_w == 0 || src_h == 0 || src.len() < src_w * src_h {
		return (0, 0);
	}
	let dst_w = (src_w >> 1).max(1);
	let dst_h = (src_h >> 1).max(1);
	if dst.len() < dst_w * dst_h {
		return (0, 0);
	}

	let odd_x = src_w > 1 && (src_w & 1) != 0;
	let odd_y = src_h > 1 && (src_h & 1) != 0;
	let fast_w = if odd_x { dst_w - 1 } else if src_w == 1 { 0 } else { dst_w };
	let fast_h = if odd_y { dst_h - 1 } else if src_h == 1 { 0 } else { dst_h };
	let alpha_or = if force_opaque { ALPHA_OPAQUE } else { 0 };

	for y in 0..fast_h {
		let r0 = &src[(y * 2) * src_w..(y * 2 + 1) * src_w];
		let r1 = &src[(y * 2 + 1) * src_w..(y * 2 + 2) * src_w];
		let out_row = &mut dst[y * dst_w..(y + 1) * dst_w];
		for x in 0..fast_w {
			let sx = x * 2;
			out_row[x] = avg4(r0[sx], r0[sx + 1], r1[sx], r1[sx + 1]) | alpha_or;
		}
		if odd_x {
			out_row[dst_w - 1] = avg_slice_box(src, src_w, fast_w * 2, src_w, y * 2, y * 2 + 2) | alpha_or;
		} else if src_w == 1 {
			out_row[0] = avg2(r0[0], r1[0]) | alpha_or;
		}
	}

	if odd_y || src_h == 1 {
		let y = dst_h - 1;
		let y0 = if src_h == 1 { 0 } else { fast_h * 2 };
		let out_row = &mut dst[y * dst_w..(y + 1) * dst_w];
		for x in 0..dst_w {
			let x0 = x * 2;
			let x1 = if x + 1 == dst_w { src_w } else { (x0 + 2).min(src_w) };
			out_row[x] = avg_slice_box(src, src_w, x0, x1, y0, src_h) | alpha_or;
		}
	}

	(dst_w, dst_h)
}

fn halve_x_rgba(dst: &mut [u32], src: &[u32], src_w: usize, src_h: usize) -> usize {
	let dst_w = (src_w >> 1).max(1);
	let odd_x = src_w > 1 && (src_w & 1) != 0;
	let fast_w = if odd_x { dst_w - 1 } else { dst_w };
	for y in 0..src_h {
		let s_row = &src[y * src_w..(y + 1) * src_w];
		let d_row = &mut dst[y * dst_w..(y + 1) * dst_w];
		for x in 0..fast_w {
			let sx = x * 2;
			d_row[x] = avg2(s_row[sx], s_row[sx + 1]);
		}
		if odd_x {
			d_row[dst_w - 1] = avg_slice_box(src, src_w, fast_w * 2, src_w, y, y + 1);
		}
	}
	dst_w
}

fn halve_y_rgba(dst: &mut [u32], src: &[u32], src_w: usize, src_h: usize) -> usize {
	let dst_h = (src_h >> 1).max(1);
	let odd_y = src_h > 1 && (src_h & 1) != 0;
	let fast_h = if odd_y { dst_h - 1 } else { dst_h };
	for y in 0..fast_h {
		let r0 = &src[(y * 2) * src_w..(y * 2 + 1) * src_w];
		let r1 = &src[(y * 2 + 1) * src_w..(y * 2 + 2) * src_w];
		let d_row = &mut dst[y * src_w..(y + 1) * src_w];
		for x in 0..src_w {
			d_row[x] = avg2(r0[x], r1[x]);
		}
	}
	if odd_y {
		let y = dst_h - 1;
		let d_row = &mut dst[y * src_w..(y + 1) * src_w];
		for (x, out_px) in d_row.iter_mut().enumerate() {
			*out_px = avg_slice_box(src, src_w, x, x + 1, fast_h * 2, src_h);
		}
	}
	dst_h
}

#[inline(always)]
fn bilerp_pixel(p00: u32, p10: u32, p01: u32, p11: u32, wx: u32, wy: u32) -> u32 {
	let iwx = 256 - wx;
	let iwy = 256 - wy;
	let w00 = iwx * iwy;
	let w10 = wx * iwy;
	let w01 = iwx * wy;
	let w11 = wx * wy;

	let r = ((p00 & 0xff) * w00 + (p10 & 0xff) * w10 + (p01 & 0xff) * w01 + (p11 & 0xff) * w11 + 32768) >> 16;
	let g = (((p00 >> 8) & 0xff) * w00
		+ ((p10 >> 8) & 0xff) * w10
		+ ((p01 >> 8) & 0xff) * w01
		+ ((p11 >> 8) & 0xff) * w11
		+ 32768)
		>> 16;
	let b = (((p00 >> 16) & 0xff) * w00
		+ ((p10 >> 16) & 0xff) * w10
		+ ((p01 >> 16) & 0xff) * w01
		+ ((p11 >> 16) & 0xff) * w11
		+ 32768)
		>> 16;
	let a = ((p00 >> 24) * w00 + (p10 >> 24) * w10 + (p01 >> 24) * w01 + (p11 >> 24) * w11 + 32768) >> 16;
	r | (g << 8) | (b << 16) | (a << 24)
}

fn bilinear_resample_rgba(
	dst: &mut [u32],
	dst_w: usize,
	dst_h: usize,
	src: &[u32],
	src_w: usize,
	src_h: usize,
	force_opaque: bool,
) {
	let alpha_or = if force_opaque { ALPHA_OPAQUE } else { 0 };
	let scale_x = (src_w as f32) / (dst_w as f32);
	let scale_y = (src_h as f32) / (dst_h as f32);
	let max_x = src_w - 1;
	let max_y = src_h - 1;

	// Precompute X coordinates and 8-bit fractional weights once per target column.
	let mut x0_lut = Vec::with_capacity(dst_w);
	let mut x1_lut = Vec::with_capacity(dst_w);
	let mut wx_lut = Vec::with_capacity(dst_w);
	for dx in 0..dst_w {
		let fx = ((dx as f32 + 0.5) * scale_x - 0.5).clamp(0.0, max_x as f32);
		let x0 = fx as usize;
		let x1 = (x0 + 1).min(max_x);
		let wx = ((fx - x0 as f32) * 256.0 + 0.5) as u32;
		x0_lut.push(x0);
		x1_lut.push(x1);
		wx_lut.push(wx.min(256));
	}

	for dy in 0..dst_h {
		let fy = ((dy as f32 + 0.5) * scale_y - 0.5).clamp(0.0, max_y as f32);
		let y0 = fy as usize;
		let y1 = (y0 + 1).min(max_y);
		let wy = (((fy - y0 as f32) * 256.0 + 0.5) as u32).min(256);

		let r0 = &src[y0 * src_w..(y0 + 1) * src_w];
		let r1 = &src[y1 * src_w..(y1 + 1) * src_w];
		let d_row = &mut dst[dy * dst_w..(dy + 1) * dst_w];
		for dx in 0..dst_w {
			let x0 = x0_lut[dx];
			let x1 = x1_lut[dx];
			let wx = wx_lut[dx];
			d_row[dx] = bilerp_pixel(r0[x0], r0[x1], r1[x0], r1[x1], wx, wy) | alpha_or;
		}
	}
}

fn box_resample_rgba(
	dst: &mut [u32],
	dst_w: usize,
	dst_h: usize,
	src: &[u32],
	src_w: usize,
	src_h: usize,
	force_opaque: bool,
) {
	let alpha_or = if force_opaque { ALPHA_OPAQUE } else { 0 };
	for dy in 0..dst_h {
		let y0 = (dy * src_h) / dst_h;
		let y1 = (((dy + 1) * src_h + dst_h - 1) / dst_h).min(src_h).max(y0 + 1);
		let d_row = &mut dst[dy * dst_w..(dy + 1) * dst_w];
		for (dx, out_px) in d_row.iter_mut().enumerate() {
			let x0 = (dx * src_w) / dst_w;
			let x1 = (((dx + 1) * src_w + dst_w - 1) / dst_w).min(src_w).max(x0 + 1);
			*out_px = avg_slice_box(src, src_w, x0, x1, y0, y1) | alpha_or;
		}
	}
}

/// Safe Rust entry for iterative 2x box-filter mip downscaling + bilinear/box final resample.
/// Returns `dst_w * dst_h` on success, or 0 if dimensions/slices are invalid.
pub fn mip_downscale_rgba(
	dst: &mut [u32],
	dst_w: usize,
	dst_h: usize,
	src: &[u32],
	src_w: usize,
	src_h: usize,
	flags: u32,
) -> usize {
	if dst_w == 0 || dst_h == 0 || src_w == 0 || src_h == 0 {
		return 0;
	}
	let dst_total = match dst_w.checked_mul(dst_h) {
		Some(n) if n <= dst.len() => n,
		_ => return 0,
	};
	let src_total = match src_w.checked_mul(src_h) {
		Some(n) if n <= src.len() => n,
		_ => return 0,
	};

	let force_opaque = (flags & MIP_FLAG_FORCE_OPAQUE) != 0;
	let box_final = (flags & MIP_FLAG_BOX_FINAL) != 0;

	if src_w == dst_w && src_h == dst_h {
		if force_opaque {
			for (d, &s) in dst[..dst_total].iter_mut().zip(src[..src_total].iter()) {
				*d = s | ALPHA_OPAQUE;
			}
		} else {
			dst[..dst_total].copy_from_slice(&src[..src_total]);
		}
		return dst_total;
	}

	let mut cur_w = src_w;
	let mut cur_h = src_h;
	let mut buf_a: Vec<u32> = Vec::new();
	let mut buf_b: Vec<u32> = Vec::new();
	let mut using_a = false;
	let mut have_mip = false;

	// Iterative 2x2 mip halving while both axes are at least 2x target size.
	while cur_w >= dst_w * 2 && cur_h >= dst_h * 2 {
		let next_w = (cur_w >> 1).max(1);
		let next_h = (cur_h >> 1).max(1);
		if !have_mip {
			buf_a.resize(next_w * next_h, 0);
			let (w, h) = mip_halve_rgba(&mut buf_a, src, cur_w, cur_h, false);
			cur_w = w;
			cur_h = h;
			using_a = true;
			have_mip = true;
		} else if using_a {
			buf_b.resize(next_w * next_h, 0);
			let (w, h) = mip_halve_rgba(&mut buf_b, &buf_a, cur_w, cur_h, false);
			cur_w = w;
			cur_h = h;
			using_a = false;
		} else {
			buf_a.resize(next_w * next_h, 0);
			let (w, h) = mip_halve_rgba(&mut buf_a, &buf_b, cur_w, cur_h, false);
			cur_w = w;
			cur_h = h;
			using_a = true;
		}
	}

	// Anisotropic 2x halving along X if still >= 2x target width.
	while cur_w >= dst_w * 2 {
		let next_w = (cur_w >> 1).max(1);
		if !have_mip {
			buf_a.resize(next_w * cur_h, 0);
			cur_w = halve_x_rgba(&mut buf_a, src, cur_w, cur_h);
			using_a = true;
			have_mip = true;
		} else if using_a {
			buf_b.resize(next_w * cur_h, 0);
			cur_w = halve_x_rgba(&mut buf_b, &buf_a, cur_w, cur_h);
			using_a = false;
		} else {
			buf_a.resize(next_w * cur_h, 0);
			cur_w = halve_x_rgba(&mut buf_a, &buf_b, cur_w, cur_h);
			using_a = true;
		}
	}

	// Anisotropic 2x halving along Y if still >= 2x target height.
	while cur_h >= dst_h * 2 {
		let next_h = (cur_h >> 1).max(1);
		if !have_mip {
			buf_a.resize(cur_w * next_h, 0);
			cur_h = halve_y_rgba(&mut buf_a, src, cur_w, cur_h);
			using_a = true;
			have_mip = true;
		} else if using_a {
			buf_b.resize(cur_w * next_h, 0);
			cur_h = halve_y_rgba(&mut buf_b, &buf_a, cur_w, cur_h);
			using_a = false;
		} else {
			buf_a.resize(cur_w * next_h, 0);
			cur_h = halve_y_rgba(&mut buf_a, &buf_b, cur_w, cur_h);
			using_a = true;
		}
	}

	let cur_slice: &[u32] = if !have_mip {
		&src[..cur_w * cur_h]
	} else if using_a {
		&buf_a[..cur_w * cur_h]
	} else {
		&buf_b[..cur_w * cur_h]
	};

	if cur_w == dst_w && cur_h == dst_h {
		if force_opaque {
			for (d, &s) in dst[..dst_total].iter_mut().zip(cur_slice.iter()) {
				*d = s | ALPHA_OPAQUE;
			}
		} else {
			dst[..dst_total].copy_from_slice(cur_slice);
		}
	} else if box_final {
		box_resample_rgba(dst, dst_w, dst_h, cur_slice, cur_w, cur_h, force_opaque);
	} else {
		bilinear_resample_rgba(dst, dst_w, dst_h, cur_slice, cur_w, cur_h, force_opaque);
	}

	dst_total
}

/// C-ABI export for iterative 2x box-filter mip downscaling + bilinear/box final resample.
///
/// # Safety
/// `dst` must point to at least `dst_w * dst_h` writable u32s.
/// `src` must point to at least `src_w * src_h` readable u32s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_mip_downscale_rgba(
	dst: *mut u32,
	dst_w: usize,
	dst_h: usize,
	src: *const u32,
	src_w: usize,
	src_h: usize,
	flags: u32,
) -> u32 {
	if dst.is_null() || src.is_null() || dst_w == 0 || dst_h == 0 || src_w == 0 || src_h == 0 {
		return 0;
	}
	let (dst_len, src_len) = match (dst_w.checked_mul(dst_h), src_w.checked_mul(src_h)) {
		(Some(d), Some(s)) => (d, s),
		_ => return 0,
	};
	let dst_slice = unsafe { std::slice::from_raw_parts_mut(dst, dst_len) };
	let src_slice = unsafe { std::slice::from_raw_parts(src, src_len) };
	mip_downscale_rgba(dst_slice, dst_w, dst_h, src_slice, src_w, src_h, flags) as u32
}

/// C-ABI export for a single 2x2 box-filter mip halving step.
/// Returns `dst_w * dst_h` where `dst_w = (src_w >> 1).max(1)` and `dst_h = (src_h >> 1).max(1)`.
///
/// # Safety
/// `dst` must point to at least `((src_w >> 1).max(1)) * ((src_h >> 1).max(1))` writable u32s.
/// `src` must point to at least `src_w * src_h` readable u32s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_mip_halve_rgba(
	dst: *mut u32,
	src: *const u32,
	src_w: usize,
	src_h: usize,
	flags: u32,
) -> u32 {
	if dst.is_null() || src.is_null() || src_w == 0 || src_h == 0 {
		return 0;
	}
	let dst_w = (src_w >> 1).max(1);
	let dst_h = (src_h >> 1).max(1);
	let (dst_len, src_len) = match (dst_w.checked_mul(dst_h), src_w.checked_mul(src_h)) {
		(Some(d), Some(s)) => (d, s),
		_ => return 0,
	};
	let dst_slice = unsafe { std::slice::from_raw_parts_mut(dst, dst_len) };
	let src_slice = unsafe { std::slice::from_raw_parts(src, src_len) };
	let (w, h) = mip_halve_rgba(dst_slice, src_slice, src_w, src_h, (flags & MIP_FLAG_FORCE_OPAQUE) != 0);
	(w * h) as u32
}

#[cfg(test)]
mod tests {
	use super::*;

	fn rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
		(r as u32) | ((g as u32) << 8) | ((b as u32) << 16) | ((a as u32) << 24)
	}

	#[test]
	fn halve_exact_2x2_and_odd_edges() {
		// 2x2 solid gradient -> single averaged pixel
		let src = [
			rgba(0, 100, 200, 255),
			rgba(100, 100, 200, 255),
			rgba(100, 200, 200, 255),
			rgba(200, 200, 200, 255),
		];
		let mut dst = [0u32; 1];
		let (w, h) = mip_halve_rgba(&mut dst, &src, 2, 2, false);
		assert_eq!((w, h), (1, 1));
		assert_eq!(dst[0], rgba(100, 150, 200, 255));

		// 3x3 solid color -> 1x1 preserves exact color
		let solid = [rgba(42, 84, 126, 200); 9];
		let mut dst_odd = [0u32; 1];
		let (w2, h2) = mip_halve_rgba(&mut dst_odd, &solid, 3, 3, true);
		assert_eq!((w2, h2), (1, 1));
		assert_eq!(dst_odd[0], rgba(42, 84, 126, 255));
	}

	#[test]
	fn downscale_8x8_checkerboard_to_2x2_averages_cleanly() {
		let mut src = [0u32; 64];
		for y in 0..8 {
			for x in 0..8 {
				src[y * 8 + x] = if (x + y) % 2 == 0 {
					rgba(200, 100, 0, 255)
				} else {
					rgba(0, 100, 200, 255)
				};
			}
		}
		let mut dst = [0u32; 4];
		let n = mip_downscale_rgba(&mut dst, 2, 2, &src, 8, 8, 0);
		assert_eq!(n, 4);
		for &px in &dst {
			assert_eq!(px, rgba(100, 100, 100, 255));
		}
	}

	#[test]
	fn downscale_non_power_of_two_bilinear_and_box() {
		// 100x60 solid color -> 33x19 (iterative 2x + bilinear, and box final)
		let col = rgba(77, 133, 211, 240);
		let src = vec![col; 100 * 60];
		let mut dst_bi = vec![0u32; 33 * 19];
		let mut dst_box = vec![0u32; 33 * 19];
		assert_eq!(mip_downscale_rgba(&mut dst_bi, 33, 19, &src, 100, 60, 0), 33 * 19);
		assert_eq!(
			mip_downscale_rgba(&mut dst_box, 33, 19, &src, 100, 60, MIP_FLAG_BOX_FINAL | MIP_FLAG_FORCE_OPAQUE),
			33 * 19
		);
		assert!(dst_bi.iter().all(|&p| p == col));
		assert!(dst_box.iter().all(|&p| p == rgba(77, 133, 211, 255)));
	}

	#[test]
	fn downscale_anisotropic_wide_strip() {
		// 16x2 -> 2x2 (only X halves repeatedly)
		let mut src = [0u32; 32];
		for y in 0..2 {
			for x in 0..16 {
				src[y * 16 + x] = if x < 8 { rgba(255, 0, 0, 255) } else { rgba(0, 0, 255, 255) };
			}
		}
		let mut dst = [0u32; 4];
		assert_eq!(mip_downscale_rgba(&mut dst, 2, 2, &src, 16, 2, 0), 4);
		assert_eq!(dst[0], rgba(255, 0, 0, 255));
		assert_eq!(dst[1], rgba(0, 0, 255, 255));
		assert_eq!(dst[2], rgba(255, 0, 0, 255));
		assert_eq!(dst[3], rgba(0, 0, 255, 255));
	}

	#[test]
	fn downscale_identity_and_1x1_edge_cases() {
		let src = [rgba(10, 20, 30, 40), rgba(50, 60, 70, 80)];
		let mut dst = [0u32; 2];
		assert_eq!(mip_downscale_rgba(&mut dst, 2, 1, &src, 2, 1, MIP_FLAG_FORCE_OPAQUE), 2);
		assert_eq!(dst, [rgba(10, 20, 30, 255), rgba(50, 60, 70, 255)]);

		let mut one = [0u32; 1];
		assert_eq!(mip_downscale_rgba(&mut one, 1, 1, &src, 2, 1, 0), 1);
		assert_eq!(one[0], rgba(30, 40, 50, 60));
	}
}
