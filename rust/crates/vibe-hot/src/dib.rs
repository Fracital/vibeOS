//! Fast Windows DIB decoding, RLE4/RLE8 decompression, and Win32 DrawIcon compositing kernels:
//! - hot_dib_decode_rgba: 1/4/8/15/16/24/32bpp DIB to RGBA u32 decoder (BI_RGB and BI_BITFIELDS)
//! - hot_dib_decode_rle: BI_RLE8 and BI_RLE4 decompressor directly to RGBA u32
//! - hot_dib_draw_icon: Win32 DrawIcon / DrawIconEx AND+XOR and 32bpp ARGB icon compositor
//!
//! Pixel format matches Uint32Array views over Uint8ClampedArray RGBA buffers on little-endian:
//! bits 0..8 = R, 8..16 = G, 16..24 = B, 24..32 = A.

const ALPHA_OPAQUE: u32 = 0xff00_0000;
const RGB_MASK: u32 = 0x00ff_ffff;

pub const DIB_FLAG_TOP_DOWN: u32 = 1 << 0;
pub const DIB_FLAG_BITFIELDS: u32 = 1 << 1;
pub const DIB_FLAG_PRESERVE_ALPHA: u32 = 1 << 2;

pub const RLE_FLAG_TOP_DOWN: u32 = 1 << 0;
pub const RLE_FLAG_IS_RLE4: u32 = 1 << 1;
pub const RLE_FLAG_CLEAR_BG: u32 = 1 << 2;

pub const ICON_FLAG_DI_MASK: u32 = 1 << 0;
pub const ICON_FLAG_DI_IMAGE: u32 = 1 << 1;
pub const ICON_FLAG_EXPLICIT_ALPHA: u32 = 1 << 2;
pub const ICON_FLAG_HAS_MASK: u32 = 1 << 3;

#[derive(Clone, Copy)]
struct BitfieldChannel {
	mask: u32,
	shift: u32,
	max_val: u32,
}

impl BitfieldChannel {
	#[inline(always)]
	fn from_mask(mask: u32) -> Self {
		if mask == 0 {
			return Self { mask: 0, shift: 0, max_val: 0 };
		}
		let shift = mask.trailing_zeros();
		let max_val = mask >> shift;
		Self { mask, shift, max_val }
	}

	#[inline(always)]
	fn extract(self, px: u32) -> u32 {
		if self.max_val == 0 {
			return 0;
		}
		let v = (px & self.mask) >> self.shift;
		if self.max_val == 255 {
			return v;
		}
		if self.max_val == 31 {
			return (v << 3) | (v >> 2);
		}
		if self.max_val == 63 {
			return (v << 2) | (v >> 4);
		}
		let mv = self.max_val as u64;
		(((v as u64) * 255 + (mv >> 1)) / mv) as u32
	}
}

#[inline(always)]
fn div255_round(x: u32) -> u32 {
	let t = x + 128;
	(t + (t >> 8)) >> 8
}

#[inline(always)]
fn decode_rgb555(px: u16) -> u32 {
	let r5 = ((px >> 10) & 0x1f) as u32;
	let g5 = ((px >> 5) & 0x1f) as u32;
	let b5 = (px & 0x1f) as u32;
	let r = (r5 << 3) | (r5 >> 2);
	let g = (g5 << 3) | (g5 >> 2);
	let b = (b5 << 3) | (b5 >> 2);
	r | (g << 8) | (b << 16) | ALPHA_OPAQUE
}

#[inline(always)]
fn decode_rgb565(px: u16) -> u32 {
	let r5 = ((px >> 11) & 0x1f) as u32;
	let g6 = ((px >> 5) & 0x3f) as u32;
	let b5 = (px & 0x1f) as u32;
	let r = (r5 << 3) | (r5 >> 2);
	let g = (g6 << 2) | (g6 >> 4);
	let b = (b5 << 3) | (b5 >> 2);
	r | (g << 8) | (b << 16) | ALPHA_OPAQUE
}

/// Safe Rust entry for decoding an uncompressed (BI_RGB / BI_BITFIELDS) DIB into RGBA u32 pixels.
/// Returns the number of pixels written (`width * height`), or 0 if parameters are invalid.
#[allow(clippy::too_many_arguments)]
pub fn decode_dib_rgba(
	dst: &mut [u32],
	src: &[u8],
	palette: &[u32],
	width: usize,
	height: usize,
	stride: usize,
	bpp: u32,
	r_mask: u32,
	g_mask: u32,
	b_mask: u32,
	a_mask: u32,
	flags: u32,
) -> usize {
	if width == 0 || height == 0 {
		return 0;
	}
	let total_pixels = match width.checked_mul(height) {
		Some(n) if n <= dst.len() => n,
		_ => return 0,
	};

	let stride_bpp = match bpp {
		1 | 4 | 8 | 16 | 24 | 32 => bpp as usize,
		15 => 16,
		_ => return 0,
	};
	let row_stride = if stride > 0 {
		stride
	} else {
		match width.checked_mul(stride_bpp) {
			Some(bits) => ((bits + 31) >> 5) << 2,
			None => return 0,
		}
	};

	let top_down = (flags & DIB_FLAG_TOP_DOWN) != 0;
	let bitfields = (flags & DIB_FLAG_BITFIELDS) != 0;
	let preserve_alpha = (flags & DIB_FLAG_PRESERVE_ALPHA) != 0;

	match bpp {
		32 if bitfields => {
			let rc = BitfieldChannel::from_mask(if r_mask != 0 { r_mask } else { 0x00ff_0000 });
			let gc = BitfieldChannel::from_mask(if g_mask != 0 { g_mask } else { 0x0000_ff00 });
			let bc = BitfieldChannel::from_mask(if b_mask != 0 { b_mask } else { 0x0000_00ff });
			let ac = BitfieldChannel::from_mask(a_mask);
			let has_a = a_mask != 0;
			for row in 0..height {
				let src_row = if top_down { row } else { height - 1 - row };
				let row_off = src_row.saturating_mul(row_stride);
				let d_row = &mut dst[row * width..(row + 1) * width];
				for (col, out_px) in d_row.iter_mut().enumerate() {
					let off = row_off + (col << 2);
					if off + 4 <= src.len() {
						let px = u32::from_le_bytes([src[off], src[off + 1], src[off + 2], src[off + 3]]);
						let r = rc.extract(px);
						let g = gc.extract(px);
						let b = bc.extract(px);
						let a = if has_a { ac.extract(px) } else { 255 };
						*out_px = r | (g << 8) | (b << 16) | (a << 24);
					} else {
						*out_px = ALPHA_OPAQUE;
					}
				}
			}
		}
		32 => {
			for row in 0..height {
				let src_row = if top_down { row } else { height - 1 - row };
				let row_off = src_row.saturating_mul(row_stride);
				let d_row = &mut dst[row * width..(row + 1) * width];
				let needed = row_off.saturating_add(width << 2);
				if needed <= src.len() {
					let s_row = &src[row_off..needed];
					if preserve_alpha {
						for (out_px, chunk) in d_row.iter_mut().zip(s_row.chunks_exact(4)) {
							*out_px = (chunk[2] as u32)
								| ((chunk[1] as u32) << 8)
								| ((chunk[0] as u32) << 16)
								| ((chunk[3] as u32) << 24);
						}
					} else {
						for (out_px, chunk) in d_row.iter_mut().zip(s_row.chunks_exact(4)) {
							*out_px = (chunk[2] as u32)
								| ((chunk[1] as u32) << 8)
								| ((chunk[0] as u32) << 16)
								| ALPHA_OPAQUE;
						}
					}
				} else {
					for (col, out_px) in d_row.iter_mut().enumerate() {
						let off = row_off + (col << 2);
						if off + 3 < src.len() {
							let a = if preserve_alpha { (src[off + 3] as u32) << 24 } else { ALPHA_OPAQUE };
							*out_px = (src[off + 2] as u32)
								| ((src[off + 1] as u32) << 8)
								| ((src[off] as u32) << 16)
								| a;
						} else if off + 2 < src.len() {
							*out_px = (src[off + 2] as u32)
								| ((src[off + 1] as u32) << 8)
								| ((src[off] as u32) << 16)
								| ALPHA_OPAQUE;
						} else {
							*out_px = ALPHA_OPAQUE;
						}
					}
				}
			}
		}
		24 => {
			for row in 0..height {
				let src_row = if top_down { row } else { height - 1 - row };
				let row_off = src_row.saturating_mul(row_stride);
				let d_row = &mut dst[row * width..(row + 1) * width];
				let needed = row_off.saturating_add(width * 3);
				if needed <= src.len() {
					let s_row = &src[row_off..needed];
					for (out_px, chunk) in d_row.iter_mut().zip(s_row.chunks_exact(3)) {
						*out_px = (chunk[2] as u32)
							| ((chunk[1] as u32) << 8)
							| ((chunk[0] as u32) << 16)
							| ALPHA_OPAQUE;
					}
				} else {
					for (col, out_px) in d_row.iter_mut().enumerate() {
						let off = row_off + col * 3;
						if off + 2 < src.len() {
							*out_px = (src[off + 2] as u32)
								| ((src[off + 1] as u32) << 8)
								| ((src[off] as u32) << 16)
								| ALPHA_OPAQUE;
						} else {
							*out_px = ALPHA_OPAQUE;
						}
					}
				}
			}
		}
		15 => {
			for row in 0..height {
				let src_row = if top_down { row } else { height - 1 - row };
				let row_off = src_row.saturating_mul(row_stride);
				let d_row = &mut dst[row * width..(row + 1) * width];
				for (col, out_px) in d_row.iter_mut().enumerate() {
					let off = row_off + (col << 1);
					if off + 1 < src.len() {
						*out_px = decode_rgb555(u16::from_le_bytes([src[off], src[off + 1]]));
					} else {
						*out_px = ALPHA_OPAQUE;
					}
				}
			}
		}
		16 if bitfields => {
			let rm = if r_mask != 0 { r_mask } else { 0x7c00 };
			let gm = if g_mask != 0 { g_mask } else { 0x03e0 };
			let bm = if b_mask != 0 { b_mask } else { 0x001f };
			if rm == 0xf800 && gm == 0x07e0 && bm == 0x001f && a_mask == 0 {
				for row in 0..height {
					let src_row = if top_down { row } else { height - 1 - row };
					let row_off = src_row.saturating_mul(row_stride);
					let d_row = &mut dst[row * width..(row + 1) * width];
					for (col, out_px) in d_row.iter_mut().enumerate() {
						let off = row_off + (col << 1);
						if off + 1 < src.len() {
							*out_px = decode_rgb565(u16::from_le_bytes([src[off], src[off + 1]]));
						} else {
							*out_px = ALPHA_OPAQUE;
						}
					}
				}
			} else if rm == 0x7c00 && gm == 0x03e0 && bm == 0x001f && a_mask == 0 {
				for row in 0..height {
					let src_row = if top_down { row } else { height - 1 - row };
					let row_off = src_row.saturating_mul(row_stride);
					let d_row = &mut dst[row * width..(row + 1) * width];
					for (col, out_px) in d_row.iter_mut().enumerate() {
						let off = row_off + (col << 1);
						if off + 1 < src.len() {
							*out_px = decode_rgb555(u16::from_le_bytes([src[off], src[off + 1]]));
						} else {
							*out_px = ALPHA_OPAQUE;
						}
					}
				}
			} else {
				let rc = BitfieldChannel::from_mask(rm);
				let gc = BitfieldChannel::from_mask(gm);
				let bc = BitfieldChannel::from_mask(bm);
				let ac = BitfieldChannel::from_mask(a_mask);
				let has_a = a_mask != 0;
				for row in 0..height {
					let src_row = if top_down { row } else { height - 1 - row };
					let row_off = src_row.saturating_mul(row_stride);
					let d_row = &mut dst[row * width..(row + 1) * width];
					for (col, out_px) in d_row.iter_mut().enumerate() {
						let off = row_off + (col << 1);
						if off + 1 < src.len() {
							let px = u16::from_le_bytes([src[off], src[off + 1]]) as u32;
							let r = rc.extract(px);
							let g = gc.extract(px);
							let b = bc.extract(px);
							let a = if has_a { ac.extract(px) } else { 255 };
							*out_px = r | (g << 8) | (b << 16) | (a << 24);
						} else {
							*out_px = ALPHA_OPAQUE;
						}
					}
				}
			}
		}
		16 => {
			for row in 0..height {
				let src_row = if top_down { row } else { height - 1 - row };
				let row_off = src_row.saturating_mul(row_stride);
				let d_row = &mut dst[row * width..(row + 1) * width];
				for (col, out_px) in d_row.iter_mut().enumerate() {
					let off = row_off + (col << 1);
					if off + 1 < src.len() {
						*out_px = decode_rgb555(u16::from_le_bytes([src[off], src[off + 1]]));
					} else {
						*out_px = ALPHA_OPAQUE;
					}
				}
			}
		}
		8 => {
			for row in 0..height {
				let src_row = if top_down { row } else { height - 1 - row };
				let row_off = src_row.saturating_mul(row_stride);
				let d_row = &mut dst[row * width..(row + 1) * width];
				for (col, out_px) in d_row.iter_mut().enumerate() {
					let off = row_off + col;
					if off < src.len() {
						let idx = src[off] as usize;
						*out_px = palette.get(idx).copied().unwrap_or(ALPHA_OPAQUE);
					} else {
						*out_px = ALPHA_OPAQUE;
					}
				}
			}
		}
		4 => {
			for row in 0..height {
				let src_row = if top_down { row } else { height - 1 - row };
				let row_off = src_row.saturating_mul(row_stride);
				let d_row = &mut dst[row * width..(row + 1) * width];
				for (col, out_px) in d_row.iter_mut().enumerate() {
					let off = row_off + (col >> 1);
					if off < src.len() {
						let byte = src[off];
						let idx = if (col & 1) == 0 {
							((byte >> 4) & 0x0f) as usize
						} else {
							(byte & 0x0f) as usize
						};
						*out_px = palette.get(idx).copied().unwrap_or(ALPHA_OPAQUE);
					} else {
						*out_px = ALPHA_OPAQUE;
					}
				}
			}
		}
		1 => {
			let c0 = palette.first().copied().unwrap_or(ALPHA_OPAQUE);
			let c1 = palette.get(1).copied().unwrap_or(0xffff_ffff);
			for row in 0..height {
				let src_row = if top_down { row } else { height - 1 - row };
				let row_off = src_row.saturating_mul(row_stride);
				let d_row = &mut dst[row * width..(row + 1) * width];
				for (col, out_px) in d_row.iter_mut().enumerate() {
					let off = row_off + (col >> 3);
					let bit = if off < src.len() {
						(src[off] >> (7 - (col & 7))) & 1
					} else {
						0
					};
					*out_px = if bit != 0 { c1 } else { c0 };
				}
			}
		}
		_ => return 0,
	}

	total_pixels
}

/// Safe Rust entry for BI_RLE8 and BI_RLE4 DIB decompression directly to RGBA u32 pixels.
/// Returns the number of input bytes consumed.
pub fn decode_dib_rle(
	dst: &mut [u32],
	src: &[u8],
	palette: &[u32],
	width: usize,
	height: usize,
	flags: u32,
) -> usize {
	if width == 0 || height == 0 {
		return 0;
	}
	let total_pixels = match width.checked_mul(height) {
		Some(n) if n <= dst.len() => n,
		_ => return 0,
	};

	let top_down = (flags & RLE_FLAG_TOP_DOWN) != 0;
	let is_rle4 = (flags & RLE_FLAG_IS_RLE4) != 0;
	if (flags & RLE_FLAG_CLEAR_BG) != 0 {
		dst[..total_pixels].fill(0);
	}

	let pal_mask: usize = if is_rle4 { 0x0f } else { 0xff };
	let mut x: usize = 0;
	let mut y: usize = 0;
	let mut pos: usize = 0;

	let put_px = |buf: &mut [u32], px: usize, py: usize, color_idx: usize| {
		if px < width && py < height {
			let dst_row = if top_down { py } else { height - 1 - py };
			let col = palette.get(color_idx & pal_mask).copied().unwrap_or(ALPHA_OPAQUE);
			buf[dst_row * width + px] = col;
		}
	};

	while pos + 1 < src.len() && y < height {
		let b0 = src[pos] as usize;
		let b1 = src[pos + 1] as usize;
		pos += 2;

		if b0 > 0 {
			if is_rle4 {
				let hi = (b1 >> 4) & 0x0f;
				let lo = b1 & 0x0f;
				for i in 0..b0 {
					put_px(dst, x, y, if (i & 1) == 0 { hi } else { lo });
					x += 1;
				}
			} else {
				let col = palette.get(b1 & 0xff).copied().unwrap_or(ALPHA_OPAQUE);
				let dst_row = if top_down { y } else { height - 1 - y };
				let row_base = dst_row * width;
				let start = x.min(width);
				let end = x.saturating_add(b0).min(width);
				if start < end {
					dst[row_base + start..row_base + end].fill(col);
				}
				x = x.saturating_add(b0);
			}
		} else if b1 == 0 {
			// End of line
			x = 0;
			y += 1;
		} else if b1 == 1 {
			// End of bitmap
			break;
		} else if b1 == 2 {
			// Delta offset
			if pos + 1 >= src.len() {
				break;
			}
			x = x.saturating_add(src[pos] as usize);
			y = y.saturating_add(src[pos + 1] as usize);
			pos += 2;
		} else {
			// Absolute mode: b1 literal pixels, word-aligned
			let count = b1;
			if is_rle4 {
				let num_bytes = (count + 1) >> 1;
				for i in 0..count {
					let byte_idx = pos + (i >> 1);
					if byte_idx >= src.len() {
						break;
					}
					let byte = src[byte_idx];
					let idx = if (i & 1) == 0 {
						((byte >> 4) & 0x0f) as usize
					} else {
						(byte & 0x0f) as usize
					};
					put_px(dst, x, y, idx);
					x += 1;
				}
				pos = pos.saturating_add(num_bytes);
				if (num_bytes & 1) != 0 {
					pos = pos.saturating_add(1);
				}
			} else {
				for _ in 0..count {
					if pos >= src.len() {
						break;
					}
					let idx = src[pos] as usize;
					pos += 1;
					put_px(dst, x, y, idx);
					x += 1;
				}
				if (count & 1) != 0 {
					pos = pos.saturating_add(1);
				}
			}
		}
	}

	pos.min(src.len())
}

/// Safe Rust entry for Win32 DrawIcon / DrawIconEx compositing into a clipped destination sub-rect.
#[allow(clippy::too_many_arguments)]
pub fn draw_icon(
	dst: &mut [u32],
	dst_span: usize,
	dst_rows: usize,
	color: &[u32],
	color_w: usize,
	color_h: usize,
	mask: Option<&[u32]>,
	mask_w: usize,
	mask_h: usize,
	row_start: usize,
	col_start: usize,
	out_w: usize,
	out_h: usize,
	flags: u32,
) {
	if dst_span == 0 || dst_rows == 0 || color_w == 0 || color_h == 0 || out_w == 0 || out_h == 0 {
		return;
	}
	if dst.len() < dst_span * dst_rows || color.len() < color_w * color_h {
		return;
	}
	let draw_mask = (flags & ICON_FLAG_DI_MASK) != 0;
	let draw_image = (flags & ICON_FLAG_DI_IMAGE) != 0;
	if !draw_mask && !draw_image {
		return;
	}
	let explicit_alpha = (flags & ICON_FLAG_EXPLICIT_ALPHA) != 0;
	let mask_slice = match mask {
		Some(m) if (flags & ICON_FLAG_HAS_MASK) != 0 && mask_w > 0 && mask_h > 0 && m.len() >= mask_w * mask_h => {
			Some(m)
		}
		_ => None,
	};

	for r in 0..dst_rows {
		let row = row_start + r;
		if row >= out_h {
			break;
		}
		let s_row = ((row as u64) * (color_h as u64) / (out_h as u64)) as usize;
		let c_row_base = s_row * color_w;
		let m_row_base = if mask_slice.is_some() {
			(((row as u64) * (mask_h as u64) / (out_h as u64)) as usize) * mask_w
		} else {
			0
		};
		let d_row = &mut dst[r * dst_span..(r + 1) * dst_span];

		for (c, dp) in d_row.iter_mut().enumerate() {
			let col = col_start + c;
			if col >= out_w {
				break;
			}
			let s_col = ((col as u64) * (color_w as u64) / (out_w as u64)) as usize;
			let sp = color[c_row_base + s_col];

			if draw_mask && !draw_image {
				let v: u32 = if let Some(m) = mask_slice {
					let m_col = ((col as u64) * (mask_w as u64) / (out_w as u64)) as usize;
					if (m[m_row_base + m_col] & RGB_MASK) == 0 {
						0
					} else {
						0x00ff_ffff
					}
				} else if explicit_alpha {
					if (sp >> 24) == 0 { 0x00ff_ffff } else { 0 }
				} else {
					0
				};
				*dp = v | ALPHA_OPAQUE;
			} else if !draw_mask && draw_image {
				*dp = (sp & RGB_MASK) | ALPHA_OPAQUE;
			} else if explicit_alpha {
				let sa = sp >> 24;
				if sa == 0 {
					continue;
				}
				if sa == 255 {
					*dp = (sp & RGB_MASK) | ALPHA_OPAQUE;
				} else {
					let inv = 255 - sa;
					let sr = sp & 0xff;
					let sg = (sp >> 8) & 0xff;
					let sb = (sp >> 16) & 0xff;
					let d = *dp;
					let dr = d & 0xff;
					let dg = (d >> 8) & 0xff;
					let db = (d >> 16) & 0xff;
					let rr = div255_round(sr * sa + dr * inv);
					let gg = div255_round(sg * sa + dg * inv);
					let bb = div255_round(sb * sa + db * inv);
					*dp = rr | (gg << 8) | (bb << 16) | ALPHA_OPAQUE;
				}
			} else if let Some(m) = mask_slice {
				let m_col = ((col as u64) * (mask_w as u64) / (out_w as u64)) as usize;
				let and_is_one = (m[m_row_base + m_col] & RGB_MASK) != 0;
				let s_rgb = sp & RGB_MASK;
				if and_is_one {
					if s_rgb != 0 {
						*dp = ((*dp ^ s_rgb) & RGB_MASK) | ALPHA_OPAQUE;
					}
				} else {
					*dp = s_rgb | ALPHA_OPAQUE;
				}
			} else {
				*dp = (sp & RGB_MASK) | ALPHA_OPAQUE;
			}
		}
	}
}

/// C-ABI export for DIB -> RGBA decoding (1/4/8/15/16/24/32bpp, BI_RGB and BI_BITFIELDS).
///
/// # Safety
/// `dst` must point to at least `width * height` writable u32s.
/// `src` must point to at least `src_len` readable bytes (or be null if `src_len == 0`).
/// `palette` must point to at least `palette_len` readable u32s (or be null if `palette_len == 0`).
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hot_dib_decode_rgba(
	dst: *mut u32,
	src: *const u8,
	src_len: usize,
	palette: *const u32,
	palette_len: usize,
	width: usize,
	height: usize,
	stride: usize,
	bpp: u32,
	r_mask: u32,
	g_mask: u32,
	b_mask: u32,
	a_mask: u32,
	flags: u32,
) -> u32 {
	if dst.is_null() || width == 0 || height == 0 {
		return 0;
	}
	let total = match width.checked_mul(height) {
		Some(n) => n,
		None => return 0,
	};
	let dst_slice = unsafe { std::slice::from_raw_parts_mut(dst, total) };
	let src_slice = if src.is_null() || src_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(src, src_len) }
	};
	let pal_slice = if palette.is_null() || palette_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(palette, palette_len) }
	};
	decode_dib_rgba(
		dst_slice, src_slice, pal_slice, width, height, stride, bpp, r_mask, g_mask, b_mask, a_mask, flags,
	) as u32
}

/// C-ABI export for BI_RLE8 and BI_RLE4 DIB decompression.
///
/// # Safety
/// `dst` must point to at least `width * height` writable u32s.
/// `src` must point to at least `src_len` readable bytes.
/// `palette` must point to at least `palette_len` readable u32s (or be null if `palette_len == 0`).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_dib_decode_rle(
	dst: *mut u32,
	src: *const u8,
	src_len: usize,
	palette: *const u32,
	palette_len: usize,
	width: usize,
	height: usize,
	flags: u32,
) -> u32 {
	if dst.is_null() || src.is_null() || width == 0 || height == 0 {
		return 0;
	}
	let total = match width.checked_mul(height) {
		Some(n) => n,
		None => return 0,
	};
	let dst_slice = unsafe { std::slice::from_raw_parts_mut(dst, total) };
	let src_slice = unsafe { std::slice::from_raw_parts(src, src_len) };
	let pal_slice = if palette.is_null() || palette_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(palette, palette_len) }
	};
	decode_dib_rle(dst_slice, src_slice, pal_slice, width, height, flags) as u32
}

/// C-ABI export for Win32 DrawIcon / DrawIconEx compositing.
///
/// # Safety
/// `dst` must point to `dst_span * dst_rows` writable u32s.
/// `color` must point to `color_w * color_h` readable u32s.
/// When `(flags & ICON_FLAG_HAS_MASK) != 0` and `mask` is non-null, `mask` must point to `mask_w * mask_h` readable u32s.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hot_dib_draw_icon(
	dst: *mut u32,
	dst_span: usize,
	dst_rows: usize,
	color: *const u32,
	color_w: usize,
	color_h: usize,
	mask: *const u32,
	mask_w: usize,
	mask_h: usize,
	row_start: usize,
	col_start: usize,
	out_w: usize,
	out_h: usize,
	flags: u32,
) {
	if dst.is_null() || color.is_null() || dst_span == 0 || dst_rows == 0 || color_w == 0 || color_h == 0 {
		return;
	}
	let dst_slice = unsafe { std::slice::from_raw_parts_mut(dst, dst_span * dst_rows) };
	let color_slice = unsafe { std::slice::from_raw_parts(color, color_w * color_h) };
	let mask_opt = if !mask.is_null() && (flags & ICON_FLAG_HAS_MASK) != 0 && mask_w > 0 && mask_h > 0 {
		Some(unsafe { std::slice::from_raw_parts(mask, mask_w * mask_h) })
	} else {
		None
	};
	draw_icon(
		dst_slice,
		dst_span,
		dst_rows,
		color_slice,
		color_w,
		color_h,
		mask_opt,
		mask_w,
		mask_h,
		row_start,
		col_start,
		out_w,
		out_h,
		flags,
	);
}

#[cfg(test)]
mod tests {
	use super::*;

	fn rgba(r: u8, g: u8, b: u8, a: u8) -> u32 {
		(r as u32) | ((g as u32) << 8) | ((b as u32) << 16) | ((a as u32) << 24)
	}

	#[test]
	fn decode_1bpp_bottom_up() {
		let pal = [rgba(10, 20, 30, 255), rgba(200, 210, 220, 255)];
		// 4x2, 1bpp, stride = 4 bytes
		// bottom row (row 1): bits 1010 -> 0xA0
		// top row (row 0): bits 0101 -> 0x50
		let src = [0xA0, 0, 0, 0, 0x50, 0, 0, 0];
		let mut dst = [0u32; 8];
		let n = decode_dib_rgba(&mut dst, &src, &pal, 4, 2, 0, 1, 0, 0, 0, 0, 0);
		assert_eq!(n, 8);
		assert_eq!(dst[0], pal[0]);
		assert_eq!(dst[1], pal[1]);
		assert_eq!(dst[2], pal[0]);
		assert_eq!(dst[3], pal[1]);
		assert_eq!(dst[4], pal[1]);
		assert_eq!(dst[5], pal[0]);
		assert_eq!(dst[6], pal[1]);
		assert_eq!(dst[7], pal[0]);
	}

	#[test]
	fn decode_4bpp_and_8bpp() {
		let pal = [
			rgba(0, 0, 0, 255),
			rgba(255, 0, 0, 255),
			rgba(0, 255, 0, 255),
			rgba(0, 0, 255, 255),
		];
		// 4bpp top-down 3x1: nibbles 1,2,3 -> bytes 0x12, 0x30, pad 0, 0
		let src4 = [0x12, 0x30, 0, 0];
		let mut dst4 = [0u32; 3];
		assert_eq!(decode_dib_rgba(&mut dst4, &src4, &pal, 3, 1, 0, 4, 0, 0, 0, 0, DIB_FLAG_TOP_DOWN), 3);
		assert_eq!(dst4, [pal[1], pal[2], pal[3]]);

		// 8bpp top-down 3x1
		let src8 = [3, 2, 1, 0];
		let mut dst8 = [0u32; 3];
		assert_eq!(decode_dib_rgba(&mut dst8, &src8, &pal, 3, 1, 0, 8, 0, 0, 0, 0, DIB_FLAG_TOP_DOWN), 3);
		assert_eq!(dst8, [pal[3], pal[2], pal[1]]);
	}

	#[test]
	fn decode_15bpp_555_and_16bpp_565_bitfields() {
		// RGB555: R=31, G=0, B=31 -> 0x7C1F
		let px555 = 0x7c1fu16.to_le_bytes();
		let mut dst = [0u32; 1];
		assert_eq!(decode_dib_rgba(&mut dst, &px555, &[], 1, 1, 2, 15, 0, 0, 0, 0, DIB_FLAG_TOP_DOWN), 1);
		assert_eq!(dst[0], rgba(255, 0, 255, 255));

		// RGB565: R=31, G=63, B=0 -> 0xFFE0
		let px565 = 0xffe0u16.to_le_bytes();
		assert_eq!(
			decode_dib_rgba(
				&mut dst,
				&px565,
				&[],
				1,
				1,
				2,
				16,
				0xf800,
				0x07e0,
				0x001f,
				0,
				DIB_FLAG_TOP_DOWN | DIB_FLAG_BITFIELDS,
			),
			1
		);
		assert_eq!(dst[0], rgba(255, 255, 0, 255));
	}

	#[test]
	fn decode_24bpp_and_32bpp_with_alpha_and_bitfields() {
		// 24bpp BGR: (B=10, G=20, R=30)
		let src24 = [10, 20, 30, 0];
		let mut dst = [0u32; 1];
		assert_eq!(decode_dib_rgba(&mut dst, &src24, &[], 1, 1, 0, 24, 0, 0, 0, 0, DIB_FLAG_TOP_DOWN), 1);
		assert_eq!(dst[0], rgba(30, 20, 10, 255));

		// 32bpp BGRA with preserve_alpha=false vs true
		let src32 = [10, 20, 30, 128];
		assert_eq!(decode_dib_rgba(&mut dst, &src32, &[], 1, 1, 0, 32, 0, 0, 0, 0, DIB_FLAG_TOP_DOWN), 1);
		assert_eq!(dst[0], rgba(30, 20, 10, 255));
		assert_eq!(
			decode_dib_rgba(
				&mut dst,
				&src32,
				&[],
				1,
				1,
				0,
				32,
				0,
				0,
				0,
				0,
				DIB_FLAG_TOP_DOWN | DIB_FLAG_PRESERVE_ALPHA,
			),
			1
		);
		assert_eq!(dst[0], rgba(30, 20, 10, 128));

		// 32bpp BI_BITFIELDS RGBA8888 (R in low byte, A in high byte)
		let px_bf = rgba(11, 22, 33, 44).to_le_bytes();
		assert_eq!(
			decode_dib_rgba(
				&mut dst,
				&px_bf,
				&[],
				1,
				1,
				0,
				32,
				0x0000_00ff,
				0x0000_ff00,
				0x00ff_0000,
				0xff00_0000,
				DIB_FLAG_TOP_DOWN | DIB_FLAG_BITFIELDS,
			),
			1
		);
		assert_eq!(dst[0], rgba(11, 22, 33, 44));
	}

	#[test]
	fn decode_rle8_and_rle4() {
		let pal = [
			rgba(0, 0, 0, 255),
			rgba(255, 0, 0, 255),
			rgba(0, 255, 0, 255),
			rgba(0, 0, 255, 255),
		];
		// RLE8 top-down 4x2:
		// Row 0: run of 2 x color 1, absolute 2 pixels (2, 3) -> 00 02 is delta! So use absolute 3 pixels or two runs:
		// Row 0: 02 01 (2x red), 02 02 (2x green), 00 00 (EOL)
		// Row 1: 00 03 03 02 01 00 (abs 3: blue, green, red + pad byte), 00 01 (EOB)
		let rle8 = [2, 1, 2, 2, 0, 0, 0, 3, 3, 2, 1, 0, 0, 1];
		let mut dst = [0u32; 8];
		let consumed = decode_dib_rle(&mut dst, &rle8, &pal, 4, 2, RLE_FLAG_TOP_DOWN | RLE_FLAG_CLEAR_BG);
		assert_eq!(consumed, rle8.len());
		assert_eq!(dst[0..4], [pal[1], pal[1], pal[2], pal[2]]);
		assert_eq!(dst[4..8], [pal[3], pal[2], pal[1], 0]);

		// RLE4 top-down 4x1: run of 4 alternating 1 and 2 (0x12), EOB
		let rle4 = [4, 0x12, 0, 1];
		let mut dst4 = [0u32; 4];
		decode_dib_rle(&mut dst4, &rle4, &pal, 4, 1, RLE_FLAG_TOP_DOWN | RLE_FLAG_IS_RLE4 | RLE_FLAG_CLEAR_BG);
		assert_eq!(dst4, [pal[1], pal[2], pal[1], pal[2]]);
	}

	#[test]
	fn draw_icon_and_xor_and_argb() {
		// 2x1 AND+XOR icon:
		// pixel 0: mask=0 (opaque), color=red -> red
		// pixel 1: mask=white (and=1), color=white -> XOR invert destination
		let mut dst = [rgba(10, 20, 30, 255), rgba(0x55, 0xaa, 0x0f, 255)];
		let color = [rgba(255, 0, 0, 255), rgba(255, 255, 255, 255)];
		let mask = [rgba(0, 0, 0, 255), rgba(255, 255, 255, 255)];
		draw_icon(
			&mut dst,
			2,
			1,
			&color,
			2,
			1,
			Some(&mask),
			2,
			1,
			0,
			0,
			2,
			1,
			ICON_FLAG_DI_MASK | ICON_FLAG_DI_IMAGE | ICON_FLAG_HAS_MASK,
		);
		assert_eq!(dst[0], rgba(255, 0, 0, 255));
		assert_eq!(dst[1], rgba(0xaa, 0x55, 0xf0, 255));

		// 32bpp ARGB icon: alpha=0 keeps dst, alpha=128 blends ~50%
		let mut dst2 = [rgba(100, 100, 100, 255), rgba(0, 100, 200, 255)];
		let argb = [rgba(255, 0, 0, 0), rgba(200, 100, 0, 128)];
		draw_icon(
			&mut dst2,
			2,
			1,
			&argb,
			2,
			1,
			None,
			0,
			0,
			0,
			0,
			2,
			1,
			ICON_FLAG_DI_MASK | ICON_FLAG_DI_IMAGE | ICON_FLAG_EXPLICIT_ALPHA,
		);
		assert_eq!(dst2[0], rgba(100, 100, 100, 255));
		// (200*128 + 0*127 + 128)/255 = 100, (100*128 + 100*127 + 128)/255 = 100, (0*128 + 200*127 + 128)/255 = 100
		assert_eq!(dst2[1], rgba(100, 100, 100, 255));
	}

	#[test]
	fn decode_rle_delta_and_rle4_absolute_padding() {
		let pal = [
			rgba(0, 0, 0, 255),
			rgba(255, 0, 0, 255),
			rgba(0, 255, 0, 255),
			rgba(0, 0, 255, 255),
		];
		// RLE8 bottom-up 4x2 with delta (dx=2, dy=1) then 1 pixel of color 3, EOB
		let rle8_delta = [0, 2, 2, 1, 1, 3, 0, 1];
		let mut dst = [0u32; 8];
		decode_dib_rle(&mut dst, &rle8_delta, &pal, 4, 2, RLE_FLAG_CLEAR_BG);
		// bottom-up y=1 maps to dst row 0, x=2 -> index 2
		assert_eq!(dst[2], pal[3]);
		assert_eq!(dst[0], 0);

		// RLE4 top-down 4x1 absolute mode: 3 pixels (1,2,3) -> 2 bytes (0x12, 0x30), already word-aligned, EOB
		let rle4_abs = [0, 3, 0x12, 0x30, 0, 1];
		let mut dst4 = [0u32; 4];
		decode_dib_rle(&mut dst4, &rle4_abs, &pal, 4, 1, RLE_FLAG_TOP_DOWN | RLE_FLAG_IS_RLE4 | RLE_FLAG_CLEAR_BG);
		assert_eq!(dst4, [pal[1], pal[2], pal[3], 0]);
	}

	#[test]
	fn draw_icon_di_mask_only_and_scaled() {
		let color = [rgba(255, 0, 0, 0), rgba(0, 255, 0, 255)];
		let mut dst = [0u32; 4];
		// DI_MASK only with explicit alpha: alpha==0 -> white, alpha!=0 -> black, scaled 2x1 -> 4x1
		draw_icon(&mut dst, 4, 1, &color, 2, 1, None, 0, 0, 0, 0, 4, 1, ICON_FLAG_DI_MASK | ICON_FLAG_EXPLICIT_ALPHA);
		assert_eq!(
			dst,
			[
				rgba(255, 255, 255, 255),
				rgba(255, 255, 255, 255),
				rgba(0, 0, 0, 255),
				rgba(0, 0, 0, 255)
			]
		);
	}
}
