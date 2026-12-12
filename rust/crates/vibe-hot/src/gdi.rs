//! Bulk 32bpp RGBA GDI raster kernels for src/nt/x86hle/gdi.ts:
//! - hot_gdi_alpha_blend: Win32 AlphaBlend (AC_SRC_ALPHA premultiplied and constant alpha, 1:1 and stretched)
//! - hot_gdi_stretch_blt: Win32 StretchBlt (SRCCOPY and all 256 solid-pattern ternary ROP3 codes, with flip X/Y)
//! - hot_gdi_rop3_blt: Win32 1:1 BitBlt / PatBlt for all 256 solid-pattern ternary ROP3 codes
//! - hot_gdi_transparent_blt: Win32 TransparentBlt color-keyed blit (1:1 and stretched)
//!
//! Pixel format matches Uint32Array views over Uint8ClampedArray RGBA buffers on little-endian:
//! bits 0..8 = R, 8..16 = G, 16..24 = B, 24..32 = A.

const ALPHA_OPAQUE: u32 = 0xff00_0000;
const RGB_MASK: u32 = 0x00ff_ffff;

/// Exact rounded division by 255: matches `((x + 127) / 255) | 0` for all x in 0..=65279,
/// and stays >= 256 for x >= 65280 (which callers clamp to 255).
#[inline(always)]
fn div255_round(x: u32) -> u32 {
	let t = x + 128;
	(t + (t >> 8)) >> 8
}

/// Precomputes the 4 bitwise masks for any 8-bit Win32 ternary ROP3 index with a fixed solid pattern.
/// For any 32-bit `s` and `d`, `apply_rop3_masks(m, d, s)` evaluates all 32 bits in parallel.
#[inline(always)]
fn rop3_solid_masks(rop_idx: u8, pat: u32) -> [u32; 4] {
	let m0 = 0u32.wrapping_sub(((rop_idx) & 1) as u32);
	let m1 = 0u32.wrapping_sub(((rop_idx >> 1) & 1) as u32);
	let m2 = 0u32.wrapping_sub(((rop_idx >> 2) & 1) as u32);
	let m3 = 0u32.wrapping_sub(((rop_idx >> 3) & 1) as u32);
	let m4 = 0u32.wrapping_sub(((rop_idx >> 4) & 1) as u32);
	let m5 = 0u32.wrapping_sub(((rop_idx >> 5) & 1) as u32);
	let m6 = 0u32.wrapping_sub(((rop_idx >> 6) & 1) as u32);
	let m7 = 0u32.wrapping_sub(((rop_idx >> 7) & 1) as u32);
	let np = !pat;
	[
		(m0 & np) | (m4 & pat), // s=0, d=0
		(m1 & np) | (m5 & pat), // s=0, d=1
		(m2 & np) | (m6 & pat), // s=1, d=0
		(m3 & np) | (m7 & pat), // s=1, d=1
	]
}

#[inline(always)]
fn apply_rop3_masks(m: [u32; 4], d: u32, s: u32) -> u32 {
	let ns = !s;
	let nd = !d;
	(m[0] & ns & nd) | (m[1] & ns & d) | (m[2] & s & nd) | (m[3] & s & d)
}

#[inline(always)]
fn blend_pixel_src_alpha_255(dp: u32, sp: u32, preserve_dst_alpha: bool) -> u32 {
	if sp == 0 {
		return dp;
	}
	let sa = sp >> 24;
	let sr = sp & 0xff;
	let sg = (sp >> 8) & 0xff;
	let sb = (sp >> 16) & 0xff;
	let inv_a = 255 - sa;
	let dr = dp & 0xff;
	let dg = (dp >> 8) & 0xff;
	let db = (dp >> 16) & 0xff;
	let r = (sr + div255_round(dr * inv_a)).min(255);
	let g = (sg + div255_round(dg * inv_a)).min(255);
	let b = (sb + div255_round(db * inv_a)).min(255);
	let a = if preserve_dst_alpha {
		let da = dp >> 24;
		(sa + div255_round(da * inv_a)).min(255)
	} else {
		255
	};
	r | (g << 8) | (b << 16) | (a << 24)
}

#[inline(always)]
fn blend_pixel_src_alpha_sca(dp: u32, sp: u32, sca: u32, preserve_dst_alpha: bool) -> u32 {
	if sp == 0 {
		return dp;
	}
	let sa = sp >> 24;
	let sr = sp & 0xff;
	let sg = (sp >> 8) & 0xff;
	let sb = (sp >> 16) & 0xff;
	let eff_a = div255_round(sa * sca);
	let inv_eff_a = 255 - eff_a;
	let dr = dp & 0xff;
	let dg = (dp >> 8) & 0xff;
	let db = (dp >> 16) & 0xff;
	let r = div255_round(sr * sca + dr * inv_eff_a).min(255);
	let g = div255_round(sg * sca + dg * inv_eff_a).min(255);
	let b = div255_round(sb * sca + db * inv_eff_a).min(255);
	let a = if preserve_dst_alpha {
		let da = dp >> 24;
		(eff_a + div255_round(da * inv_eff_a)).min(255)
	} else {
		255
	};
	r | (g << 8) | (b << 16) | (a << 24)
}

#[inline(always)]
fn blend_pixel_const_alpha(dp: u32, sp: u32, sca: u32, inv_sca: u32) -> u32 {
	let sr = sp & 0xff;
	let sg = (sp >> 8) & 0xff;
	let sb = (sp >> 16) & 0xff;
	let dr = dp & 0xff;
	let dg = (dp >> 8) & 0xff;
	let db = (dp >> 16) & 0xff;
	let r = div255_round(sr * sca + dr * inv_sca);
	let g = div255_round(sg * sca + dg * inv_sca);
	let b = div255_round(sb * sca + db * inv_sca);
	r | (g << 8) | (b << 16) | ALPHA_OPAQUE
}

fn blend_span_1to1(dst: &mut [u32], src: &[u32], sca: u32, use_src_alpha: bool, preserve_dst_alpha: bool) {
	if use_src_alpha {
		if sca == 255 {
			if preserve_dst_alpha {
				for (d, &s) in dst.iter_mut().zip(src.iter()) {
					*d = blend_pixel_src_alpha_255(*d, s, true);
				}
			} else {
				for (d, &s) in dst.iter_mut().zip(src.iter()) {
					*d = blend_pixel_src_alpha_255(*d, s, false);
				}
			}
		} else if preserve_dst_alpha {
			for (d, &s) in dst.iter_mut().zip(src.iter()) {
				*d = blend_pixel_src_alpha_sca(*d, s, sca, true);
			}
		} else {
			for (d, &s) in dst.iter_mut().zip(src.iter()) {
				*d = blend_pixel_src_alpha_sca(*d, s, sca, false);
			}
		}
	} else {
		let inv_sca = 255 - sca;
		for (d, &s) in dst.iter_mut().zip(src.iter()) {
			*d = blend_pixel_const_alpha(*d, s, sca, inv_sca);
		}
	}
}

/// Safe Rust entry for AlphaBlend (both 1:1 and stretched, AC_SRC_ALPHA and constant alpha).
#[allow(clippy::too_many_arguments)]
pub fn alpha_blend(
	dst: &mut [u32],
	dst_span: usize,
	dst_rows: usize,
	src: &[u32],
	src_w: usize,
	src_h: usize,
	row_start: u32,
	col_start: u32,
	dw: u32,
	dh: u32,
	sw: u32,
	sh: u32,
	src_origin_x: i32,
	src_origin_y: i32,
	sca: u32,
	flags: u32,
) {
	let sca = sca & 0xff;
	if sca == 0 || dst_span == 0 || dst_rows == 0 || src_w == 0 || src_h == 0 || dw == 0 || dh == 0 || sw == 0 || sh == 0 {
		return;
	}
	if dst.len() < dst_span * dst_rows || src.len() < src_w * src_h {
		return;
	}
	let use_src_alpha = (flags & 1) != 0;
	let preserve_dst_alpha = (flags & 2) != 0;

	// Fast 1:1 unstretched path avoids per-pixel coordinate mapping.
	if dw == sw && dh == sh {
		let c_start = src_origin_x + col_start as i32;
		let i_lo = (-c_start).max(0) as usize;
		let i_hi = (src_w as i32 - c_start).clamp(0, dst_span as i32) as usize;
		if i_lo >= i_hi {
			return;
		}
		let src_col_lo = (c_start + i_lo as i32) as usize;
		let span_len = i_hi - i_lo;
		for r in 0..dst_rows {
			let s_row = src_origin_y + row_start as i32 + r as i32;
			if s_row < 0 || s_row >= src_h as i32 {
				continue;
			}
			let d_off = r * dst_span + i_lo;
			let s_off = s_row as usize * src_w + src_col_lo;
			blend_span_1to1(
				&mut dst[d_off..d_off + span_len],
				&src[s_off..s_off + span_len],
				sca,
				use_src_alpha,
				preserve_dst_alpha,
			);
		}
		return;
	}

	let mut src_col_map = Vec::with_capacity(dst_span);
	let mut all_cols_in_bounds = true;
	for i in 0..dst_span {
		let col = col_start as u64 + i as u64;
		let s_col = src_origin_x + ((col * sw as u64) / dw as u64) as i32;
		if s_col < 0 || s_col >= src_w as i32 {
			all_cols_in_bounds = false;
		}
		src_col_map.push(s_col);
	}

	let inv_sca = 255 - sca;
	for r in 0..dst_rows {
		let row = row_start as u64 + r as u64;
		let s_row = src_origin_y + ((row * sh as u64) / dh as u64) as i32;
		if s_row < 0 || s_row >= src_h as i32 {
			continue;
		}
		let s_row_slice = &src[s_row as usize * src_w..(s_row as usize + 1) * src_w];
		let d_row_slice = &mut dst[r * dst_span..(r + 1) * dst_span];
		if all_cols_in_bounds {
			if use_src_alpha {
				if sca == 255 {
					for (d, &s_col) in d_row_slice.iter_mut().zip(src_col_map.iter()) {
						*d = blend_pixel_src_alpha_255(*d, s_row_slice[s_col as usize], preserve_dst_alpha);
					}
				} else {
					for (d, &s_col) in d_row_slice.iter_mut().zip(src_col_map.iter()) {
						*d = blend_pixel_src_alpha_sca(*d, s_row_slice[s_col as usize], sca, preserve_dst_alpha);
					}
				}
			} else {
				for (d, &s_col) in d_row_slice.iter_mut().zip(src_col_map.iter()) {
					*d = blend_pixel_const_alpha(*d, s_row_slice[s_col as usize], sca, inv_sca);
				}
			}
		} else {
			for (d, &s_col) in d_row_slice.iter_mut().zip(src_col_map.iter()) {
				if s_col < 0 || s_col >= src_w as i32 {
					continue;
				}
				let sp = s_row_slice[s_col as usize];
				*d = if use_src_alpha {
					if sca == 255 {
						blend_pixel_src_alpha_255(*d, sp, preserve_dst_alpha)
					} else {
						blend_pixel_src_alpha_sca(*d, sp, sca, preserve_dst_alpha)
					}
				} else {
					blend_pixel_const_alpha(*d, sp, sca, inv_sca)
				};
			}
		}
	}
}

/// Safe Rust entry for 1:1 BitBlt / PatBlt supporting all 256 Win32 ternary ROP3 codes
/// with a solid pattern brush.
pub fn rop3_blt(
	dst: &mut [u32],
	src: Option<&[u32]>,
	rop_idx: u8,
	solid_pat_rgb: u32,
	preserve_src_alpha: bool,
) {
	let pat = solid_pat_rgb & RGB_MASK;
	match rop_idx {
		0x00 => {
			// BLACKNESS
			dst.fill(ALPHA_OPAQUE);
			return;
		}
		0xff => {
			// WHITENESS
			dst.fill(0xffff_ffff);
			return;
		}
		0xf0 => {
			// PATCOPY
			dst.fill(pat | ALPHA_OPAQUE);
			return;
		}
		0x55 => {
			// DSTINVERT
			for d in dst.iter_mut() {
				*d = (!*d) | ALPHA_OPAQUE;
			}
			return;
		}
		0x5a => {
			// PATINVERT (D ^ P)
			for d in dst.iter_mut() {
				*d = (*d ^ pat) | ALPHA_OPAQUE;
			}
			return;
		}
		_ => {}
	}

	if let Some(src) = src {
		let n = dst.len().min(src.len());
		let dst = &mut dst[..n];
		let src = &src[..n];
		match rop_idx {
			0xcc => {
				// SRCCOPY
				if preserve_src_alpha {
					dst.copy_from_slice(src);
				} else {
					for (d, &s) in dst.iter_mut().zip(src.iter()) {
						*d = s | ALPHA_OPAQUE;
					}
				}
			}
			0xee => {
				// SRCPAINT (D | S)
				for (d, &s) in dst.iter_mut().zip(src.iter()) {
					*d = (*d | s) | ALPHA_OPAQUE;
				}
			}
			0x88 => {
				// SRCAND (D & S)
				for (d, &s) in dst.iter_mut().zip(src.iter()) {
					*d = (*d & s) | ALPHA_OPAQUE;
				}
			}
			0x66 => {
				// SRCINVERT (D ^ S)
				for (d, &s) in dst.iter_mut().zip(src.iter()) {
					*d = (*d ^ s) | ALPHA_OPAQUE;
				}
			}
			0x33 => {
				// NOTSRCCOPY (~S)
				for (d, &s) in dst.iter_mut().zip(src.iter()) {
					*d = (!s) | ALPHA_OPAQUE;
				}
			}
			0x44 => {
				// SRCERASE (S & ~D)
				for (d, &s) in dst.iter_mut().zip(src.iter()) {
					*d = (s & !*d) | ALPHA_OPAQUE;
				}
			}
			0x11 => {
				// NOTSRCERASE (~(D | S))
				for (d, &s) in dst.iter_mut().zip(src.iter()) {
					*d = (!(*d | s)) | ALPHA_OPAQUE;
				}
			}
			0xbb => {
				// MERGEPAINT (D | ~S)
				for (d, &s) in dst.iter_mut().zip(src.iter()) {
					*d = (*d | !s) | ALPHA_OPAQUE;
				}
			}
			0xc0 => {
				// MERGECOPY (S & P)
				for (d, &s) in dst.iter_mut().zip(src.iter()) {
					*d = (s & pat) | ALPHA_OPAQUE;
				}
			}
			_ => {
				let masks = rop3_solid_masks(rop_idx, pat);
				for (d, &s) in dst.iter_mut().zip(src.iter()) {
					*d = apply_rop3_masks(masks, *d, s) | ALPHA_OPAQUE;
				}
			}
		}
	} else {
		// No source surface: s = 0 for RGB channels.
		let masks = rop3_solid_masks(rop_idx, pat);
		for d in dst.iter_mut() {
			*d = apply_rop3_masks(masks, *d, 0) | ALPHA_OPAQUE;
		}
	}
}

/// Safe Rust entry for StretchBlt (SRCCOPY and all 256 solid-pattern ROP3 codes, with flip X/Y).
#[allow(clippy::too_many_arguments)]
pub fn stretch_blt(
	dst: &mut [u32],
	dst_span: usize,
	dst_rows: usize,
	src: Option<&[u32]>,
	src_w: usize,
	src_h: usize,
	row_start: u32,
	col_start: u32,
	abs_dw: u32,
	abs_dh: u32,
	abs_sw: u32,
	abs_sh: u32,
	src_origin_x: i32,
	src_origin_y: i32,
	rop_idx: u8,
	solid_pat_rgb: u32,
	flags: u32,
) {
	if dst_span == 0 || dst_rows == 0 || abs_dw == 0 || abs_dh == 0 || abs_sw == 0 || abs_sh == 0 {
		return;
	}
	if dst.len() < dst_span * dst_rows {
		return;
	}
	let flip_x = (flags & 1) != 0;
	let flip_y = (flags & 2) != 0;
	let preserve_dst_alpha = (flags & 4) != 0;
	let src = src.filter(|s| src_w > 0 && src_h > 0 && s.len() >= src_w * src_h);

	let mut src_col_map = Vec::with_capacity(dst_span);
	let mut all_cols_in_bounds = src.is_some();
	for i in 0..dst_span {
		let col = col_start as u64 + i as u64;
		let mapped = ((col * abs_sw as u64) / abs_dw as u64) as i32;
		let s_col = src_origin_x + if flip_x { abs_sw as i32 - 1 - mapped } else { mapped };
		if s_col < 0 || s_col >= src_w as i32 {
			all_cols_in_bounds = false;
		}
		src_col_map.push(s_col);
	}

	// SRCCOPY fast path
	if rop_idx == 0xcc {
		let alpha_mask = if preserve_dst_alpha { 0 } else { ALPHA_OPAQUE };
		for r in 0..dst_rows {
			let d_row = &mut dst[r * dst_span..(r + 1) * dst_span];
			let row = row_start as u64 + r as u64;
			let mapped_row = ((row * abs_sh as u64) / abs_dh as u64) as i32;
			let s_row = src_origin_y + if flip_y { abs_sh as i32 - 1 - mapped_row } else { mapped_row };
			let Some(src_buf) = src else {
				d_row.fill(ALPHA_OPAQUE);
				continue;
			};
			if s_row < 0 || s_row >= src_h as i32 {
				d_row.fill(ALPHA_OPAQUE);
				continue;
			}
			let s_row_slice = &src_buf[s_row as usize * src_w..(s_row as usize + 1) * src_w];
			if all_cols_in_bounds {
				if alpha_mask == 0 {
					for (d, &s_col) in d_row.iter_mut().zip(src_col_map.iter()) {
						*d = s_row_slice[s_col as usize];
					}
				} else {
					for (d, &s_col) in d_row.iter_mut().zip(src_col_map.iter()) {
						*d = s_row_slice[s_col as usize] | ALPHA_OPAQUE;
					}
				}
			} else {
				for (d, &s_col) in d_row.iter_mut().zip(src_col_map.iter()) {
					*d = if s_col >= 0 && s_col < src_w as i32 {
						s_row_slice[s_col as usize] | alpha_mask
					} else {
						ALPHA_OPAQUE
					};
				}
			}
		}
		return;
	}

	// General ternary ROP3 path (solid pattern)
	let masks = rop3_solid_masks(rop_idx, solid_pat_rgb & RGB_MASK);
	for r in 0..dst_rows {
		let d_row = &mut dst[r * dst_span..(r + 1) * dst_span];
		let row = row_start as u64 + r as u64;
		let mapped_row = ((row * abs_sh as u64) / abs_dh as u64) as i32;
		let s_row = src_origin_y + if flip_y { abs_sh as i32 - 1 - mapped_row } else { mapped_row };
		let s_row_slice = src.and_then(|src_buf| {
			if s_row >= 0 && s_row < src_h as i32 {
				Some(&src_buf[s_row as usize * src_w..(s_row as usize + 1) * src_w])
			} else {
				None
			}
		});
		if let Some(s_row_slice) = s_row_slice {
			if all_cols_in_bounds {
				for (d, &s_col) in d_row.iter_mut().zip(src_col_map.iter()) {
					*d = apply_rop3_masks(masks, *d, s_row_slice[s_col as usize]) | ALPHA_OPAQUE;
				}
			} else {
				for (d, &s_col) in d_row.iter_mut().zip(src_col_map.iter()) {
					let sp = if s_col >= 0 && s_col < src_w as i32 {
						s_row_slice[s_col as usize]
					} else {
						0
					};
					*d = apply_rop3_masks(masks, *d, sp) | ALPHA_OPAQUE;
				}
			}
		} else {
			for d in d_row.iter_mut() {
				*d = apply_rop3_masks(masks, *d, 0) | ALPHA_OPAQUE;
			}
		}
	}
}

/// Safe Rust entry for TransparentBlt (color-keyed blit, 1:1 and stretched).
#[allow(clippy::too_many_arguments)]
pub fn transparent_blt(
	dst: &mut [u32],
	dst_span: usize,
	dst_rows: usize,
	src: &[u32],
	src_w: usize,
	src_h: usize,
	row_start: u32,
	col_start: u32,
	dw: u32,
	dh: u32,
	sw: u32,
	sh: u32,
	src_origin_x: i32,
	src_origin_y: i32,
	key_rgb24: u32,
) {
	if dst_span == 0 || dst_rows == 0 || src_w == 0 || src_h == 0 || dw == 0 || dh == 0 || sw == 0 || sh == 0 {
		return;
	}
	if dst.len() < dst_span * dst_rows || src.len() < src_w * src_h {
		return;
	}
	let key = key_rgb24 & RGB_MASK;

	if dw == sw && dh == sh {
		let c_start = src_origin_x + col_start as i32;
		let i_lo = (-c_start).max(0) as usize;
		let i_hi = (src_w as i32 - c_start).clamp(0, dst_span as i32) as usize;
		if i_lo >= i_hi {
			return;
		}
		let src_col_lo = (c_start + i_lo as i32) as usize;
		let span_len = i_hi - i_lo;
		for r in 0..dst_rows {
			let s_row = src_origin_y + row_start as i32 + r as i32;
			if s_row < 0 || s_row >= src_h as i32 {
				continue;
			}
			let d_off = r * dst_span + i_lo;
			let s_off = s_row as usize * src_w + src_col_lo;
			for (d, &s) in dst[d_off..d_off + span_len].iter_mut().zip(src[s_off..s_off + span_len].iter()) {
				if (s & RGB_MASK) != key {
					*d = s | ALPHA_OPAQUE;
				}
			}
		}
		return;
	}

	let mut src_col_map = Vec::with_capacity(dst_span);
	for i in 0..dst_span {
		let col = col_start as u64 + i as u64;
		src_col_map.push(src_origin_x + ((col * sw as u64) / dw as u64) as i32);
	}

	for r in 0..dst_rows {
		let row = row_start as u64 + r as u64;
		let s_row = src_origin_y + ((row * sh as u64) / dh as u64) as i32;
		if s_row < 0 || s_row >= src_h as i32 {
			continue;
		}
		let s_row_slice = &src[s_row as usize * src_w..(s_row as usize + 1) * src_w];
		let d_row_slice = &mut dst[r * dst_span..(r + 1) * dst_span];
		for (d, &s_col) in d_row_slice.iter_mut().zip(src_col_map.iter()) {
			if s_col < 0 || s_col >= src_w as i32 {
				continue;
			}
			let px = s_row_slice[s_col as usize];
			if (px & RGB_MASK) != key {
				*d = px | ALPHA_OPAQUE;
			}
		}
	}
}

/// C-ABI wrapper for Win32 AlphaBlend.
///
/// # Safety
/// `dst` must point to at least `dst_span * dst_rows` writable `u32` pixels and
/// `src` must point to at least `src_w * src_h` readable `u32` pixels, non-overlapping.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hot_gdi_alpha_blend(
	dst: *mut u32,
	dst_span: u32,
	dst_rows: u32,
	src: *const u32,
	src_w: u32,
	src_h: u32,
	row_start: u32,
	col_start: u32,
	dw: u32,
	dh: u32,
	sw: u32,
	sh: u32,
	src_origin_x: i32,
	src_origin_y: i32,
	sca: u32,
	flags: u32,
) {
	if dst.is_null() || src.is_null() {
		return;
	}
	let Some(dst_len) = (dst_span as usize).checked_mul(dst_rows as usize) else { return };
	let Some(src_len) = (src_w as usize).checked_mul(src_h as usize) else { return };
	if dst_len == 0 || src_len == 0 {
		return;
	}
	let dst_slice = unsafe { std::slice::from_raw_parts_mut(dst, dst_len) };
	let src_slice = unsafe { std::slice::from_raw_parts(src, src_len) };
	alpha_blend(
		dst_slice,
		dst_span as usize,
		dst_rows as usize,
		src_slice,
		src_w as usize,
		src_h as usize,
		row_start,
		col_start,
		dw,
		dh,
		sw,
		sh,
		src_origin_x,
		src_origin_y,
		sca,
		flags,
	);
}

/// C-ABI wrapper for 1:1 BitBlt / PatBlt across all 256 Win32 ternary ROP3 codes.
///
/// # Safety
/// `dst` must point to `count` writable `u32` pixels. When `(flags & 2) != 0`, `src` must
/// point to `count` readable `u32` pixels, non-overlapping with `dst`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_gdi_rop3_blt(
	dst: *mut u32,
	src: *const u32,
	count: usize,
	rop_idx: u32,
	solid_pat_rgb: u32,
	flags: u32,
) {
	if dst.is_null() || count == 0 {
		return;
	}
	let dst_slice = unsafe { std::slice::from_raw_parts_mut(dst, count) };
	let has_src = (flags & 2) != 0 && !src.is_null();
	let src_slice = if has_src {
		Some(unsafe { std::slice::from_raw_parts(src, count) })
	} else {
		None
	};
	rop3_blt(dst_slice, src_slice, (rop_idx & 0xff) as u8, solid_pat_rgb, (flags & 1) != 0);
}

/// C-ABI wrapper for StretchBlt (SRCCOPY and solid-pattern ROP3, with flip X/Y).
///
/// # Safety
/// `dst` must point to at least `dst_span * dst_rows` writable `u32` pixels. When `(flags & 8) != 0`,
/// `src` must point to at least `src_w * src_h` readable `u32` pixels, non-overlapping with `dst`.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hot_gdi_stretch_blt(
	dst: *mut u32,
	dst_span: u32,
	dst_rows: u32,
	src: *const u32,
	src_w: u32,
	src_h: u32,
	row_start: u32,
	col_start: u32,
	abs_dw: u32,
	abs_dh: u32,
	abs_sw: u32,
	abs_sh: u32,
	src_origin_x: i32,
	src_origin_y: i32,
	rop_idx: u32,
	solid_pat_rgb: u32,
	flags: u32,
) {
	if dst.is_null() {
		return;
	}
	let Some(dst_len) = (dst_span as usize).checked_mul(dst_rows as usize) else { return };
	if dst_len == 0 {
		return;
	}
	let dst_slice = unsafe { std::slice::from_raw_parts_mut(dst, dst_len) };
	let src_slice = if (flags & 8) != 0 && !src.is_null() {
		let Some(src_len) = (src_w as usize).checked_mul(src_h as usize) else { return };
		if src_len > 0 {
			Some(unsafe { std::slice::from_raw_parts(src, src_len) })
		} else {
			None
		}
	} else {
		None
	};
	stretch_blt(
		dst_slice,
		dst_span as usize,
		dst_rows as usize,
		src_slice,
		src_w as usize,
		src_h as usize,
		row_start,
		col_start,
		abs_dw,
		abs_dh,
		abs_sw,
		abs_sh,
		src_origin_x,
		src_origin_y,
		(rop_idx & 0xff) as u8,
		solid_pat_rgb,
		flags,
	);
}

/// C-ABI wrapper for TransparentBlt (color-keyed 1:1 and stretched blit).
///
/// # Safety
/// `dst` must point to at least `dst_span * dst_rows` writable `u32` pixels and
/// `src` must point to at least `src_w * src_h` readable `u32` pixels, non-overlapping.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hot_gdi_transparent_blt(
	dst: *mut u32,
	dst_span: u32,
	dst_rows: u32,
	src: *const u32,
	src_w: u32,
	src_h: u32,
	row_start: u32,
	col_start: u32,
	dw: u32,
	dh: u32,
	sw: u32,
	sh: u32,
	src_origin_x: i32,
	src_origin_y: i32,
	key_rgb24: u32,
) {
	if dst.is_null() || src.is_null() {
		return;
	}
	let Some(dst_len) = (dst_span as usize).checked_mul(dst_rows as usize) else { return };
	let Some(src_len) = (src_w as usize).checked_mul(src_h as usize) else { return };
	if dst_len == 0 || src_len == 0 {
		return;
	}
	let dst_slice = unsafe { std::slice::from_raw_parts_mut(dst, dst_len) };
	let src_slice = unsafe { std::slice::from_raw_parts(src, src_len) };
	transparent_blt(
		dst_slice,
		dst_span as usize,
		dst_rows as usize,
		src_slice,
		src_w as usize,
		src_h as usize,
		row_start,
		col_start,
		dw,
		dh,
		sw,
		sh,
		src_origin_x,
		src_origin_y,
		key_rgb24,
	);
}

#[cfg(test)]
mod tests {
	use super::*;

	fn ref_rop3_byte(rop_idx: u8, d: u8, s: u8, p: u8) -> u8 {
		let mut out = 0u8;
		for bit in 0..8 {
			let pb = (p >> bit) & 1;
			let sb = (s >> bit) & 1;
			let db = (d >> bit) & 1;
			let idx = (pb << 2) | (sb << 1) | db;
			if ((rop_idx >> idx) & 1) != 0 {
				out |= 1 << bit;
			}
		}
		out
	}

	#[test]
	fn div255_round_matches_exact_division() {
		for x in 0..=131_072u32 {
			let expected = ((x + 127) / 255).min(255);
			let got = div255_round(x).min(255);
			assert_eq!(got, expected, "mismatch at x={x}");
		}
	}

	#[test]
	fn rop3_matches_all_256_truth_tables() {
		let d = 0x12_34_56_78u32;
		let s = 0x9a_bc_de_f0u32;
		let p = 0x00_5a_a5_3cu32;
		for rop_idx in 0..=255u8 {
			let mut dst = [d];
			let src = [s];
			rop3_blt(&mut dst, Some(&src), rop_idx, p, false);
			let er = ref_rop3_byte(rop_idx, (d & 0xff) as u8, (s & 0xff) as u8, (p & 0xff) as u8) as u32;
			let eg = ref_rop3_byte(rop_idx, ((d >> 8) & 0xff) as u8, ((s >> 8) & 0xff) as u8, ((p >> 8) & 0xff) as u8) as u32;
			let eb = ref_rop3_byte(rop_idx, ((d >> 16) & 0xff) as u8, ((s >> 16) & 0xff) as u8, ((p >> 16) & 0xff) as u8) as u32;
			let expected = er | (eg << 8) | (eb << 16) | ALPHA_OPAQUE;
			assert_eq!(dst[0], expected, "rop_idx=0x{rop_idx:02x}");
		}
	}

	#[test]
	fn alpha_blend_premultiplied_and_const() {
		let src = [0x80_40_20_10u32, 0x00_00_00_00u32];
		let mut dst = [0xff_10_80_c0u32, 0xff_aa_bb_ccu32];
		alpha_blend(&mut dst, 2, 1, &src, 2, 1, 0, 0, 2, 1, 2, 1, 0, 0, 255, 1);
		// Second pixel is fully transparent (0x00000000) so destination is untouched.
		assert_eq!(dst[1], 0xff_aa_bb_cc);
		// First pixel: sa=128, inv_a=127. r = 0x10 + (0xc0*127+127)/255 = 16 + 96 = 112 (0x70)
		assert_eq!(dst[0] & 0xff, 16 + (0xc0 * 127 + 127) / 255);
		assert_eq!((dst[0] >> 24) & 0xff, 255);

		// Constant alpha (sca=128, use_src_alpha=false)
		let mut dst2 = [0xff_00_00_00u32];
		let src2 = [0xff_ff_80_40u32];
		alpha_blend(&mut dst2, 1, 1, &src2, 1, 1, 0, 0, 1, 1, 1, 1, 0, 0, 128, 0);
		assert_eq!(dst2[0] & 0xff, (0x40 * 128 + 127) / 255);
		assert_eq!((dst2[0] >> 8) & 0xff, (0x80 * 128 + 127) / 255);
		assert_eq!((dst2[0] >> 16) & 0xff, (0xff * 128 + 127) / 255);
	}

	#[test]
	fn stretch_blt_flip_and_scale() {
		let src = [0x11_00_00_01u32, 0x22_00_00_02, 0x33_00_00_03, 0x44_00_00_04];
		let mut dst = [0u32; 4];
		// Flip X and Y, preserve alpha (flags = 1 | 2 | 4 | 8 = 15), SRCCOPY
		stretch_blt(&mut dst, 2, 2, Some(&src), 2, 2, 0, 0, 2, 2, 2, 2, 0, 0, 0xcc, 0, 15);
		assert_eq!(dst, [0x44_00_00_04, 0x33_00_00_03, 0x22_00_00_02, 0x11_00_00_01]);
	}

	#[test]
	fn transparent_blt_skips_key() {
		let key = 0x00_ff_00_ff;
		let src = [0xff_ff_00_ffu32, 0x00_11_22_33u32];
		let mut dst = [0xff_aa_bb_ccu32, 0xff_00_00_00u32];
		transparent_blt(&mut dst, 2, 1, &src, 2, 1, 0, 0, 2, 1, 2, 1, 0, 0, key);
		assert_eq!(dst, [0xff_aa_bb_cc, 0xff_11_22_33]);
	}
}
