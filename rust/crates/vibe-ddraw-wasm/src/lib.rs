//! Standalone DirectDraw surface blit, fill, and pixel-format codec kernels
//! compiled to `public/vibedos-wasm/vibe-ddraw.wasm` (zero host imports).
//!
//! Mirrors `DdPixelCodec`, `ddPixelFormatForBpp`, `ddBlit`, and `ddFill` in
//! `src/nt/x86hle/directDraw.ts` with bit-exact parity.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DdPixelFormat {
    pub bpp: u32,
    pub r_mask: u32,
    pub g_mask: u32,
    pub b_mask: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DdRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DdColorKey {
    pub lo: u32,
    pub hi: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DdSurfaceDesc {
    pub width: i32,
    pub height: i32,
    pub pitch: i32,
    pub pixel_addr: u32,
    pub pf: DdPixelFormat,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DdBlitOptions {
    pub src_key: Option<DdColorKey>,
    pub dest_key: Option<DdColorKey>,
    pub mirror_x: bool,
    pub mirror_y: bool,
}

pub fn dd_pixel_format_for_bpp(bpp: u32) -> DdPixelFormat {
    match bpp {
        16 => DdPixelFormat {
            bpp: 16,
            r_mask: 0xf800,
            g_mask: 0x07e0,
            b_mask: 0x001f,
        },
        15 => DdPixelFormat {
            bpp: 16,
            r_mask: 0x7c00,
            g_mask: 0x03e0,
            b_mask: 0x001f,
        },
        24 | 32 => DdPixelFormat {
            bpp,
            r_mask: 0x00ff_0000,
            g_mask: 0x0000_ff00,
            b_mask: 0x0000_00ff,
        },
        _ => DdPixelFormat {
            bpp: 8,
            r_mask: 0,
            g_mask: 0,
            b_mask: 0,
        },
    }
}

#[inline]
fn mask_shift(mask: u32) -> u32 {
    if mask == 0 {
        0
    } else {
        mask.trailing_zeros()
    }
}

#[inline]
fn mask_bits(mask: u32) -> u32 {
    let m = mask.wrapping_shr(mask_shift(mask));
    if m == 0 {
        0
    } else {
        (!m).trailing_zeros()
    }
}

#[inline]
fn key_mask_of(pf: DdPixelFormat) -> u32 {
    if pf.bpp == 8 {
        0xff
    } else {
        pf.r_mask | pf.g_mask | pf.b_mask
    }
}

#[inline]
fn expand_channel(v: u32, bits: u32) -> u32 {
    if bits == 0 {
        0
    } else if bits >= 8 {
        (v >> (bits - 8)) & 0xff
    } else {
        let hi = v << (8 - bits);
        let lo_shift = (2 * bits).saturating_sub(8);
        let lo = v >> lo_shift;
        (hi | lo) & 0xff
    }
}

#[inline]
fn pack_channel(c: u32, bits: u32, shift: u32, mask: u32) -> u32 {
    if bits == 0 || mask == 0 {
        return 0;
    }
    let shift_right = 8 - bits.min(8);
    ((c >> shift_right) << shift) & mask
}

#[derive(Clone, Copy)]
pub struct DdPixelCodec<'a> {
    pub pf: DdPixelFormat,
    rs: u32,
    gs: u32,
    bs: u32,
    rb: u32,
    gb: u32,
    bb: u32,
    palette: Option<&'a [u32]>,
}

impl<'a> DdPixelCodec<'a> {
    pub fn new(pf: DdPixelFormat, palette: Option<&'a [u32]>) -> Self {
        Self {
            pf,
            rs: mask_shift(pf.r_mask),
            gs: mask_shift(pf.g_mask),
            bs: mask_shift(pf.b_mask),
            rb: mask_bits(pf.r_mask),
            gb: mask_bits(pf.g_mask),
            bb: mask_bits(pf.b_mask),
            palette,
        }
    }

    pub fn to_rgb(&self, raw: u32) -> u32 {
        if self.pf.bpp == 8 {
            let idx = (raw & 0xff) as usize;
            let e = match self.palette {
                Some(pal) if idx < pal.len() => pal[idx],
                _ => (raw & 0xff).wrapping_mul(0x01_0101),
            };
            return ((e & 0xff) << 16) | (e & 0xff00) | ((e >> 16) & 0xff);
        }
        if self.pf.bpp >= 24 && self.pf.r_mask == 0x00ff_0000 {
            return raw & 0x00ff_ffff;
        }
        let r = expand_channel((raw & self.pf.r_mask) >> self.rs, self.rb);
        let g = expand_channel((raw & self.pf.g_mask) >> self.gs, self.gb);
        let b = expand_channel((raw & self.pf.b_mask) >> self.bs, self.bb);
        (r << 16) | (g << 8) | b
    }

    pub fn from_rgb(&self, rgb: u32) -> u32 {
        let r = (rgb >> 16) & 0xff;
        let g = (rgb >> 8) & 0xff;
        let b = rgb & 0xff;
        if self.pf.bpp == 8 {
            let pal = match self.palette {
                Some(p) if !p.is_empty() => p,
                _ => return (r * 77 + g * 150 + b * 29) >> 8,
            };
            let count = pal.len().min(256);
            let mut best = 0u32;
            let mut best_d = i32::MAX;
            for (i, &e) in pal[..count].iter().enumerate() {
                let dr = (e & 0xff) as i32 - r as i32;
                let dg = ((e >> 8) & 0xff) as i32 - g as i32;
                let db = ((e >> 16) & 0xff) as i32 - b as i32;
                let d = dr * dr + dg * dg + db * db;
                if d < best_d {
                    best_d = d;
                    best = i as u32;
                    if d == 0 {
                        break;
                    }
                }
            }
            return best;
        }
        if self.pf.bpp >= 24 && self.pf.r_mask == 0x00ff_0000 {
            return rgb & 0x00ff_ffff;
        }
        pack_channel(r, self.rb, self.rs, self.pf.r_mask)
            | pack_channel(g, self.gb, self.gs, self.pf.g_mask)
            | pack_channel(b, self.bb, self.bs, self.pf.b_mask)
    }

    pub fn key_mask(&self) -> u32 {
        key_mask_of(self.pf)
    }
}

#[inline]
fn intersect(a: DdRect, b: DdRect) -> Option<DdRect> {
    let r = DdRect {
        left: a.left.max(b.left),
        top: a.top.max(b.top),
        right: a.right.min(b.right),
        bottom: a.bottom.min(b.bottom),
    };
    if r.left < r.right && r.top < r.bottom {
        Some(r)
    } else {
        None
    }
}

#[inline]
fn read_pixel(mem: &[u8], addr: usize, bpp: u32) -> u32 {
    match bpp {
        32 => u32::from_le_bytes([mem[addr], mem[addr + 1], mem[addr + 2], mem[addr + 3]]),
        24 => (mem[addr] as u32) | ((mem[addr + 1] as u32) << 8) | ((mem[addr + 2] as u32) << 16),
        16 => u16::from_le_bytes([mem[addr], mem[addr + 1]]) as u32,
        _ => mem[addr] as u32,
    }
}

#[inline]
fn write_pixel(mem: &mut [u8], addr: usize, bpp: u32, v: u32) {
    match bpp {
        32 => {
            let b = v.to_le_bytes();
            mem[addr..addr + 4].copy_from_slice(&b);
        }
        24 => {
            mem[addr] = v as u8;
            mem[addr + 1] = (v >> 8) as u8;
            mem[addr + 2] = (v >> 16) as u8;
        }
        16 => {
            let b = (v as u16).to_le_bytes();
            mem[addr] = b[0];
            mem[addr + 1] = b[1];
        }
        _ => {
            mem[addr] = v as u8;
        }
    }
}

#[inline]
fn row_addr(pixel_addr: u32, y: i32, pitch: i32) -> usize {
    (pixel_addr as i64 + (y as i64) * (pitch as i64)) as usize
}

pub fn dd_blit(
    mem: &mut [u8],
    dst: DdSurfaceDesc,
    dst_rect: DdRect,
    src: DdSurfaceDesc,
    src_rect: DdRect,
    clip: DdRect,
    dst_pal: Option<&[u32]>,
    src_pal: Option<&[u32]>,
    opts: DdBlitOptions,
) -> Option<DdRect> {
    let dw = dst_rect.right - dst_rect.left;
    let dh = dst_rect.bottom - dst_rect.top;
    let sw = src_rect.right - src_rect.left;
    let sh = src_rect.bottom - src_rect.top;
    if dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0 {
        return None;
    }
    let dst_bounds = DdRect {
        left: 0,
        top: 0,
        right: dst.width,
        bottom: dst.height,
    };
    let c = intersect(intersect(dst_rect, clip)?, dst_bounds)?;

    let palettes_compatible = if dst.pf.bpp != 8 {
        true
    } else {
        match (dst_pal, src_pal) {
            (None, _) | (_, None) => true,
            (Some(dp), Some(sp)) => dp.len() == sp.len() && dp == sp,
        }
    };

    let same_format = dst.pf.bpp == src.pf.bpp
        && dst.pf.r_mask == src.pf.r_mask
        && dst.pf.g_mask == src.pf.g_mask
        && dst.pf.b_mask == src.pf.b_mask
        && palettes_compatible;

    let src_mask = key_mask_of(src.pf);
    let dst_mask = key_mask_of(dst.pf);
    let sk = opts.src_key;
    let (sk_lo, sk_hi) = match sk {
        Some(k) => (k.lo & src_mask, k.lo.max(k.hi) & src_mask),
        None => (0, 0),
    };
    let dk = opts.dest_key;
    let (dk_lo, dk_hi) = match dk {
        Some(k) => (k.lo & dst_mask, k.lo.max(k.hi) & dst_mask),
        None => (0, 0),
    };

    let s_bytes = (src.pf.bpp >> 3) as usize;
    let d_bytes = (dst.pf.bpp >> 3) as usize;
    let unscaled = sw == dw && sh == dh && !opts.mirror_x && !opts.mirror_y;

    // Fast path for same-format unscaled sprite/tile blits with no dest key (matches TS fast path).
    if same_format && unscaled && dk.is_none() && (src.pf.bpp == 16 || src.pf.bpp == 32) {
        let sx0 = src_rect.left + (c.left - dst_rect.left);
        let x0 = c.left.max(c.left - sx0);
        let x1 = c
            .right
            .min(c.right - (sx0 + (c.right - c.left) - src.width));
        let count = x1 - x0;
        let dxs = src_rect.left - dst_rect.left;
        let self_overlap_down = src.pixel_addr == dst.pixel_addr
            && (dst_rect.top > src_rect.top
                || (dst_rect.top == src_rect.top && dst_rect.left > src_rect.left));

        let mut y = if self_overlap_down {
            c.bottom - 1
        } else {
            c.top
        };
        let y_end = if self_overlap_down {
            c.top - 1
        } else {
            c.bottom
        };
        let y_step = if self_overlap_down { -1 } else { 1 };

        while y != y_end {
            let sy = src_rect.top + (y - dst_rect.top);
            if sy >= 0 && sy < src.height && count > 0 {
                let s_row = row_addr(src.pixel_addr, sy, src.pitch);
                let d_row = row_addr(dst.pixel_addr, y, dst.pitch);
                let s_off = s_row + ((x0 + dxs) as usize) * s_bytes;
                let d_off = d_row + (x0 as usize) * d_bytes;
                let row_len = (count as usize) * s_bytes;
                if sk.is_none() {
                    mem.copy_within(s_off..s_off + row_len, d_off);
                } else if self_overlap_down && s_off < d_off {
                    for i in (0..count as usize).rev() {
                        let v = read_pixel(mem, s_off + i * s_bytes, src.pf.bpp);
                        let k = v & src_mask;
                        if k < sk_lo || k > sk_hi {
                            write_pixel(mem, d_off + i * d_bytes, dst.pf.bpp, v);
                        }
                    }
                } else {
                    for i in 0..count as usize {
                        let v = read_pixel(mem, s_off + i * s_bytes, src.pf.bpp);
                        let k = v & src_mask;
                        if k < sk_lo || k > sk_hi {
                            write_pixel(mem, d_off + i * d_bytes, dst.pf.bpp, v);
                        }
                    }
                }
            }
            y += y_step;
        }
        return Some(c);
    }

    let s_codec = if same_format {
        None
    } else {
        Some(DdPixelCodec::new(src.pf, src_pal))
    };
    let d_codec = if same_format {
        None
    } else {
        Some(DdPixelCodec::new(dst.pf, dst_pal))
    };

    let self_overlap_down = same_format
        && src.pixel_addr == dst.pixel_addr
        && (dst_rect.top > src_rect.top
            || (dst_rect.top == src_rect.top && dst_rect.left > src_rect.left));

    for y in c.top..c.bottom {
        let mut sy = src_rect.top
            + if unscaled {
                y - dst_rect.top
            } else {
                (((y - dst_rect.top) as i64 * sh as i64).div_euclid(dh as i64)) as i32
            };
        if opts.mirror_y {
            sy = src_rect.bottom - 1 - (sy - src_rect.top);
        }
        if sy < 0 || sy >= src.height {
            continue;
        }
        let s_row = row_addr(src.pixel_addr, sy, src.pitch);
        let d_row = row_addr(dst.pixel_addr, y, dst.pitch);

        if unscaled && same_format && sk.is_none() && dk.is_none() {
            let sx0 = src_rect.left + (c.left - dst_rect.left);
            let sx1 = src.width.min(sx0 + (c.right - c.left));
            if sx1 <= sx0.max(0) {
                continue;
            }
            let lead = (-sx0).max(0);
            let from = s_row + ((sx0 + lead) as usize) * s_bytes;
            let to = d_row + ((c.left + lead) as usize) * d_bytes;
            let end = s_row + (sx1 as usize) * s_bytes;
            mem.copy_within(from..end, to);
            continue;
        }

        let _ = self_overlap_down;
        for x in c.left..c.right {
            let mut sx = src_rect.left
                + if unscaled {
                    x - dst_rect.left
                } else {
                    (((x - dst_rect.left) as i64 * sw as i64).div_euclid(dw as i64)) as i32
                };
            if opts.mirror_x {
                sx = src_rect.right - 1 - (sx - src_rect.left);
            }
            if sx < 0 || sx >= src.width {
                continue;
            }
            let raw = read_pixel(mem, s_row + (sx as usize) * s_bytes, src.pf.bpp);
            if sk.is_some() {
                let k = raw & src_mask;
                if k >= sk_lo && k <= sk_hi {
                    continue;
                }
            }
            let d_addr = d_row + (x as usize) * d_bytes;
            if dk.is_some() {
                let k = read_pixel(mem, d_addr, dst.pf.bpp) & dst_mask;
                if k < dk_lo || k > dk_hi {
                    continue;
                }
            }
            let out_val = if same_format {
                raw
            } else {
                d_codec
                    .as_ref()
                    .unwrap()
                    .from_rgb(s_codec.as_ref().unwrap().to_rgb(raw))
            };
            write_pixel(mem, d_addr, dst.pf.bpp, out_val);
        }
    }

    Some(c)
}

pub fn dd_fill(mem: &mut [u8], dst: DdSurfaceDesc, rect: DdRect, raw: u32) -> Option<DdRect> {
    let dst_bounds = DdRect {
        left: 0,
        top: 0,
        right: dst.width,
        bottom: dst.height,
    };
    let c = intersect(rect, dst_bounds)?;
    let bytes = (dst.pf.bpp >> 3) as usize;
    let width_bytes = ((c.right - c.left) as usize) * bytes;
    let first_row = row_addr(dst.pixel_addr, c.top, dst.pitch) + (c.left as usize) * bytes;
    for x in c.left..c.right {
        let addr = row_addr(dst.pixel_addr, c.top, dst.pitch) + (x as usize) * bytes;
        write_pixel(mem, addr, dst.pf.bpp, raw);
    }
    for y in (c.top + 1)..c.bottom {
        let dst_off = row_addr(dst.pixel_addr, y, dst.pitch) + (c.left as usize) * bytes;
        mem.copy_within(first_row..first_row + width_bytes, dst_off);
    }
    Some(c)
}

// ---------------------------------------------------------------------------
// Zero-import C ABI exports for wasm32-unknown-unknown
// ---------------------------------------------------------------------------

#[unsafe(no_mangle)]
pub extern "C" fn dd_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` must have been returned by `dd_alloc(len)` and not yet freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dd_free(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dd_alloc_u32(len: usize) -> *mut u32 {
    let mut v = Vec::<u32>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` must have been returned by `dd_alloc_u32(len)` and not yet freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dd_free_u32(ptr: *mut u32, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn dd_alloc_i32(len: usize) -> *mut i32 {
    let mut v = Vec::<i32>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` must have been returned by `dd_alloc_i32(len)` and not yet freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dd_free_i32(ptr: *mut i32, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
    }
}

/// Writes `[bpp, r_mask, g_mask, b_mask]` into `out_pf[0..4]`.
///
/// # Safety
/// `out_pf` must point to at least 4 writable `u32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dd_pixel_format_for_bpp_wasm(bpp: u32, out_pf: *mut u32) {
    if out_pf.is_null() {
        return;
    }
    let pf = dd_pixel_format_for_bpp(bpp);
    unsafe {
        *out_pf.add(0) = pf.bpp;
        *out_pf.add(1) = pf.r_mask;
        *out_pf.add(2) = pf.g_mask;
        *out_pf.add(3) = pf.b_mask;
    }
}

/// # Safety
/// When `has_pal != 0`, `pal_ptr` must point to 256 readable `u32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dd_codec_to_rgb_wasm(
    raw: u32,
    bpp: u32,
    r_mask: u32,
    g_mask: u32,
    b_mask: u32,
    pal_ptr: *const u32,
    has_pal: u32,
) -> u32 {
    let pal = if has_pal != 0 && !pal_ptr.is_null() {
        Some(unsafe { std::slice::from_raw_parts(pal_ptr, 256) })
    } else {
        None
    };
    let codec = DdPixelCodec::new(
        DdPixelFormat {
            bpp,
            r_mask,
            g_mask,
            b_mask,
        },
        pal,
    );
    codec.to_rgb(raw)
}

/// # Safety
/// When `has_pal != 0`, `pal_ptr` must point to 256 readable `u32` elements.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dd_codec_from_rgb_wasm(
    rgb: u32,
    bpp: u32,
    r_mask: u32,
    g_mask: u32,
    b_mask: u32,
    pal_ptr: *const u32,
    has_pal: u32,
) -> u32 {
    let pal = if has_pal != 0 && !pal_ptr.is_null() {
        Some(unsafe { std::slice::from_raw_parts(pal_ptr, 256) })
    } else {
        None
    };
    let codec = DdPixelCodec::new(
        DdPixelFormat {
            bpp,
            r_mask,
            g_mask,
            b_mask,
        },
        pal,
    );
    codec.from_rgb(rgb)
}

/// Executes `dd_blit` using a 36-element `i32` parameter block:
/// - `[0..8]`: dst `width, height, pitch, pixel_addr, bpp, r_mask, g_mask, b_mask`
/// - `[8..16]`: src `width, height, pitch, pixel_addr, bpp, r_mask, g_mask, b_mask`
/// - `[16..20]`: dst_rect `left, top, right, bottom`
/// - `[20..24]`: src_rect `left, top, right, bottom`
/// - `[24..28]`: clip `left, top, right, bottom`
/// - `[28]`: flags (`1 = has_src_key`, `2 = has_dest_key`, `4 = mirror_x`, `8 = mirror_y`, `16 = has_dst_pal`, `32 = has_src_pal`)
/// - `[29..31]`: `src_key_lo, src_key_hi`
/// - `[31..33]`: `dest_key_lo, dest_key_hi`
///
/// Returns `1` and writes `[left, top, right, bottom]` to `out_rect_ptr` when pixels are affected, else `0`.
///
/// # Safety
/// All non-null pointers must be valid for the documented lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dd_blit_wasm(
    mem_ptr: *mut u8,
    mem_len: usize,
    params_ptr: *const i32,
    dst_pal_ptr: *const u32,
    src_pal_ptr: *const u32,
    out_rect_ptr: *mut i32,
) -> i32 {
    if mem_ptr.is_null() || params_ptr.is_null() {
        return 0;
    }
    let mem = unsafe { std::slice::from_raw_parts_mut(mem_ptr, mem_len) };
    let p = unsafe { std::slice::from_raw_parts(params_ptr, 33) };
    let flags = p[28] as u32;

    let dst = DdSurfaceDesc {
        width: p[0],
        height: p[1],
        pitch: p[2],
        pixel_addr: p[3] as u32,
        pf: DdPixelFormat {
            bpp: p[4] as u32,
            r_mask: p[5] as u32,
            g_mask: p[6] as u32,
            b_mask: p[7] as u32,
        },
    };
    let src = DdSurfaceDesc {
        width: p[8],
        height: p[9],
        pitch: p[10],
        pixel_addr: p[11] as u32,
        pf: DdPixelFormat {
            bpp: p[12] as u32,
            r_mask: p[13] as u32,
            g_mask: p[14] as u32,
            b_mask: p[15] as u32,
        },
    };
    let dst_rect = DdRect {
        left: p[16],
        top: p[17],
        right: p[18],
        bottom: p[19],
    };
    let src_rect = DdRect {
        left: p[20],
        top: p[21],
        right: p[22],
        bottom: p[23],
    };
    let clip = DdRect {
        left: p[24],
        top: p[25],
        right: p[26],
        bottom: p[27],
    };
    let dst_pal = if (flags & 16) != 0 && !dst_pal_ptr.is_null() {
        Some(unsafe { std::slice::from_raw_parts(dst_pal_ptr, 256) })
    } else {
        None
    };
    let src_pal = if (flags & 32) != 0 && !src_pal_ptr.is_null() {
        Some(unsafe { std::slice::from_raw_parts(src_pal_ptr, 256) })
    } else {
        None
    };
    let opts = DdBlitOptions {
        src_key: if (flags & 1) != 0 {
            Some(DdColorKey {
                lo: p[29] as u32,
                hi: p[30] as u32,
            })
        } else {
            None
        },
        dest_key: if (flags & 2) != 0 {
            Some(DdColorKey {
                lo: p[31] as u32,
                hi: p[32] as u32,
            })
        } else {
            None
        },
        mirror_x: (flags & 4) != 0,
        mirror_y: (flags & 8) != 0,
    };

    match dd_blit(mem, dst, dst_rect, src, src_rect, clip, dst_pal, src_pal, opts) {
        Some(r) => {
            if !out_rect_ptr.is_null() {
                unsafe {
                    *out_rect_ptr.add(0) = r.left;
                    *out_rect_ptr.add(1) = r.top;
                    *out_rect_ptr.add(2) = r.right;
                    *out_rect_ptr.add(3) = r.bottom;
                }
            }
            1
        }
        None => 0,
    }
}

/// Executes `dd_fill` on `mem_ptr[0..mem_len]`. Returns `1` and writes `[left, top, right, bottom]`
/// to `out_rect_ptr` when pixels are affected, else `0`.
///
/// # Safety
/// All non-null pointers must be valid for the documented lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dd_fill_wasm(
    mem_ptr: *mut u8,
    mem_len: usize,
    dst_width: i32,
    dst_height: i32,
    dst_pitch: i32,
    dst_pixel_addr: u32,
    dst_bpp: u32,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    raw: u32,
    out_rect_ptr: *mut i32,
) -> i32 {
    if mem_ptr.is_null() {
        return 0;
    }
    let mem = unsafe { std::slice::from_raw_parts_mut(mem_ptr, mem_len) };
    let dst = DdSurfaceDesc {
        width: dst_width,
        height: dst_height,
        pitch: dst_pitch,
        pixel_addr: dst_pixel_addr,
        pf: dd_pixel_format_for_bpp(dst_bpp),
    };
    let rect = DdRect {
        left,
        top,
        right,
        bottom,
    };
    match dd_fill(mem, dst, rect, raw) {
        Some(r) => {
            if !out_rect_ptr.is_null() {
                unsafe {
                    *out_rect_ptr.add(0) = r.left;
                    *out_rect_ptr.add(1) = r.top;
                    *out_rect_ptr.add(2) = r.right;
                    *out_rect_ptr.add(3) = r.bottom;
                }
            }
            1
        }
        None => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rgb565_round_trip() {
        let c = DdPixelCodec::new(dd_pixel_format_for_bpp(16), None);
        assert_eq!(c.from_rgb(0xff0000), 0xf800);
        assert_eq!(c.from_rgb(0x00ff00), 0x07e0);
        assert_eq!(c.from_rgb(0x0000ff), 0x001f);
        assert_eq!(c.to_rgb(0xffff), 0xffffff);
        assert_eq!(c.to_rgb(0xf800), 0xff0000);
    }

    #[test]
    fn rgb555_codec() {
        let c = DdPixelCodec::new(dd_pixel_format_for_bpp(15), None);
        assert_eq!(c.from_rgb(0xff0000), 0x7c00);
        assert_eq!(c.from_rgb(0x00ff00), 0x03e0);
        assert_eq!(c.to_rgb(0x7fff), 0xffffff);
    }

    #[test]
    fn fill_and_keyed_blit_16bpp() {
        let mut mem = vec![0u8; 65536];
        let src = DdSurfaceDesc {
            width: 4,
            height: 2,
            pitch: 8,
            pixel_addr: 0x100,
            pf: dd_pixel_format_for_bpp(16),
        };
        let dst = DdSurfaceDesc {
            width: 4,
            height: 4,
            pitch: 8,
            pixel_addr: 0x1000,
            pf: dd_pixel_format_for_bpp(16),
        };
        for (i, v) in [1u32, 0, 3, 4, 5, 6, 0, 8].iter().enumerate() {
            let x = (i % 4) as usize;
            let y = i / 4;
            write_pixel(&mut mem, 0x100 + y * 8 + x * 2, 16, *v);
        }
        dd_fill(
            &mut mem,
            dst,
            DdRect {
                left: 0,
                top: 0,
                right: 4,
                bottom: 4,
            },
            0x7777,
        );
        let changed = dd_blit(
            &mut mem,
            dst,
            DdRect {
                left: 2,
                top: 1,
                right: 6,
                bottom: 3,
            },
            src,
            DdRect {
                left: 0,
                top: 0,
                right: 4,
                bottom: 2,
            },
            DdRect {
                left: 0,
                top: 0,
                right: 4,
                bottom: 4,
            },
            None,
            None,
            DdBlitOptions {
                src_key: Some(DdColorKey { lo: 0, hi: 0 }),
                dest_key: None,
                mirror_x: false,
                mirror_y: false,
            },
        );
        assert_eq!(
            changed,
            Some(DdRect {
                left: 2,
                top: 1,
                right: 4,
                bottom: 3
            })
        );
        assert_eq!(read_pixel(&mem, 0x1000 + 8 + 4, 16), 1);
        assert_eq!(read_pixel(&mem, 0x1000 + 8 + 6, 16), 0x7777);
        assert_eq!(read_pixel(&mem, 0x1000 + 16 + 4, 16), 5);
        assert_eq!(read_pixel(&mem, 0x1000 + 8 + 2, 16), 0x7777);
    }
}
