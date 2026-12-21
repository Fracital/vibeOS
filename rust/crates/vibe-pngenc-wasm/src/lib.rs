//! Freestanding Rust port of the PNG / Base64 / CRC32 / Adler32 encoder subset
//! from `src/nt/x86hle/win32Hle.ts` (`bytesToBase64`, `PNG_CRC32_TABLE`,
//! `pngCrc32`, `pngAdler32`, `makePngChunk`, `rgbaSliceToPngDataUrl`).
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports and
//! zero heap allocations.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const PNGENC_WASM_VERSION: u32 = 1;

// Static linear-memory scratch buffers (covers up to 256x256 RGBA icons/toolbar strips).
pub const RGBA_BUF_CAP: usize = 256 * 1024;
pub const RAW_BUF_CAP: usize = 256 * 1024 + 1024;
pub const PNG_BUF_CAP: usize = 280 * 1024;
pub const B64_BUF_CAP: usize = 384 * 1024;

static mut RGBA_BUF: [u8; RGBA_BUF_CAP] = [0; RGBA_BUF_CAP];
static mut RAW_BUF: [u8; RAW_BUF_CAP] = [0; RAW_BUF_CAP];
static mut PNG_BUF: [u8; PNG_BUF_CAP] = [0; PNG_BUF_CAP];
static mut B64_BUF: [u8; B64_BUF_CAP] = [0; B64_BUF_CAP];

const B64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const fn make_crc32_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    let mut n = 0usize;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            if (c & 1) != 0 {
                c = 0xedb8_8320 ^ (c >> 1);
            } else {
                c >>= 1;
            }
            k += 1;
        }
        table[n] = c;
        n += 1;
    }
    table
}

const PNG_CRC32_TABLE: [u32; 256] = make_crc32_table();

#[inline]
pub fn png_crc32(buf: &[u8]) -> u32 {
    let mut c = 0xffff_ffffu32;
    for &b in buf {
        let idx = ((c ^ (b as u32)) & 0xff) as usize;
        c = PNG_CRC32_TABLE[idx] ^ (c >> 8);
    }
    c ^ 0xffff_ffffu32
}

#[inline]
pub fn png_adler32(buf: &[u8]) -> u32 {
    let mut s1 = 1u32;
    let mut s2 = 0u32;
    for &b in buf {
        s1 = (s1 + (b as u32)) % 65521;
        s2 = (s2 + s1) % 65521;
    }
    (s2 << 16) | s1
}

pub fn base64_encoded_len(len: usize) -> usize {
    if len == 0 {
        return 0;
    }
    ((len + 2) / 3) * 4
}

pub fn base64_encode(input: &[u8], out: &mut [u8]) -> Option<usize> {
    let needed = base64_encoded_len(input.len());
    if needed > out.len() {
        return None;
    }
    let mut ip = 0usize;
    let mut op = 0usize;
    while ip + 3 <= input.len() {
        let b0 = input[ip] as usize;
        let b1 = input[ip + 1] as usize;
        let b2 = input[ip + 2] as usize;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out[op] = B64_TABLE[(n >> 18) & 0x3f];
        out[op + 1] = B64_TABLE[(n >> 12) & 0x3f];
        out[op + 2] = B64_TABLE[(n >> 6) & 0x3f];
        out[op + 3] = B64_TABLE[n & 0x3f];
        ip += 3;
        op += 4;
    }
    let rem = input.len() - ip;
    if rem == 1 {
        let n = (input[ip] as usize) << 16;
        out[op] = B64_TABLE[(n >> 18) & 0x3f];
        out[op + 1] = B64_TABLE[(n >> 12) & 0x3f];
        out[op + 2] = b'=';
        out[op + 3] = b'=';
        op += 4;
    } else if rem == 2 {
        let n = ((input[ip] as usize) << 16) | ((input[ip + 1] as usize) << 8);
        out[op] = B64_TABLE[(n >> 18) & 0x3f];
        out[op + 1] = B64_TABLE[(n >> 12) & 0x3f];
        out[op + 2] = B64_TABLE[(n >> 6) & 0x3f];
        out[op + 3] = b'=';
        op += 4;
    }
    Some(op)
}

pub fn write_png_chunk(chunk_type: &[u8; 4], data: &[u8], out: &mut [u8]) -> Option<usize> {
    let total = 12usize.checked_add(data.len())?;
    if total > out.len() {
        return None;
    }
    let len_be = (data.len() as u32).to_be_bytes();
    out[0..4].copy_from_slice(&len_be);
    out[4..8].copy_from_slice(chunk_type);
    out[8..8 + data.len()].copy_from_slice(data);
    let crc = png_crc32(&out[4..8 + data.len()]);
    out[8 + data.len()..12 + data.len()].copy_from_slice(&crc.to_be_bytes());
    Some(total)
}

/// Encodes a slice of an RGBA image into an uncompressed PNG matching
/// `rgbaSliceToPngDataUrl` in `src/nt/x86hle/win32Hle.ts` byte-for-byte.
#[allow(clippy::too_many_arguments)]
pub fn encode_rgba_slice_to_png(
    rgba: &[u8],
    src_w: i32,
    src_h: i32,
    sx: i32,
    sy: i32,
    sw: i32,
    sh: i32,
    has_mask: bool,
    mask_color: u32,
    map_btn_face_transparent: bool,
    btn_face_color_ref: u32,
    raw_scratch: &mut [u8],
    png_out: &mut [u8],
) -> Option<usize> {
    if src_w <= 0 || src_h <= 0 || sx < 0 || sy < 0 || sw <= 0 || sh <= 0 {
        return None;
    }
    let w = core::cmp::max(1, core::cmp::min(sw, src_w.saturating_sub(sx))) as usize;
    let h = core::cmp::max(1, core::cmp::min(sh, src_h.saturating_sub(sy))) as usize;
    let row_stride = 1usize.checked_add(w.checked_mul(4)?)?;
    let raw_len = h.checked_mul(row_stride)?;
    if raw_len > raw_scratch.len() {
        return None;
    }

    let btn_face_rgb = btn_face_color_ref & 0x00ff_ffff;
    let mask_rgb = mask_color & 0x00ff_ffff;
    let src_w_u = src_w as usize;
    let sx_u = sx as usize;
    let sy_u = sy as usize;

    for y in 0..h {
        let row_out = y * row_stride;
        raw_scratch[row_out] = 0; // PNG filter type None
        let row_src = (sy_u + y).checked_mul(src_w_u)?.checked_add(sx_u)?;
        for x in 0..w {
            let si = row_src.checked_add(x)?.checked_mul(4)?;
            let r = if si < rgba.len() { rgba[si] } else { 0 };
            let g = if si + 1 < rgba.len() { rgba[si + 1] } else { 0 };
            let b = if si + 2 < rgba.len() { rgba[si + 2] } else { 0 };
            let mut a = if si + 3 < rgba.len() { rgba[si + 3] } else { 255 };
            let color_ref = (r as u32) | ((g as u32) << 8) | ((b as u32) << 16);
            if has_mask && color_ref == mask_rgb {
                a = 0;
            } else if map_btn_face_transparent
                && (color_ref == 0x00c0_c0c0 || color_ref == btn_face_rgb)
            {
                a = 0;
            }
            let di = row_out + 1 + x * 4;
            raw_scratch[di] = r;
            raw_scratch[di + 1] = g;
            raw_scratch[di + 2] = b;
            raw_scratch[di + 3] = a;
        }
    }

    let raw = &raw_scratch[..raw_len];
    let num_blocks = if raw_len == 0 {
        1
    } else {
        (raw_len + 65534) / 65535
    };
    let zlib_len = 2usize
        .checked_add(raw_len)?
        .checked_add(num_blocks.checked_mul(5)?)?
        .checked_add(4)?;

    // Layout in png_out: sig(8) + IHDR(25) + IDAT(12 + zlib_len) + IEND(12)
    let idat_offset: usize = 8 + 25;
    let total_png_len = idat_offset
        .checked_add(12)?
        .checked_add(zlib_len)?
        .checked_add(12)?;
    if total_png_len > png_out.len() {
        return None;
    }

    // PNG signature
    png_out[0..8].copy_from_slice(&[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    // IHDR chunk
    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&(w as u32).to_be_bytes());
    ihdr[4..8].copy_from_slice(&(h as u32).to_be_bytes());
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;
    write_png_chunk(b"IHDR", &ihdr, &mut png_out[8..33])?;

    // IDAT chunk written directly in place
    let idat_data_start = idat_offset + 8;
    png_out[idat_offset..idat_offset + 4].copy_from_slice(&(zlib_len as u32).to_be_bytes());
    png_out[idat_offset + 4..idat_data_start].copy_from_slice(b"IDAT");
    let mut zp = idat_data_start;
    png_out[zp] = 0x78;
    png_out[zp + 1] = 0x01;
    zp += 2;
    let mut rp = 0usize;
    for b_idx in 0..num_blocks {
        let chunk_len = core::cmp::min(65535, raw_len - rp);
        let is_final = if b_idx == num_blocks - 1 { 1u8 } else { 0u8 };
        png_out[zp] = is_final;
        png_out[zp + 1] = (chunk_len & 0xff) as u8;
        png_out[zp + 2] = ((chunk_len >> 8) & 0xff) as u8;
        let nlen = (!chunk_len) & 0xffff;
        png_out[zp + 3] = (nlen & 0xff) as u8;
        png_out[zp + 4] = ((nlen >> 8) & 0xff) as u8;
        zp += 5;
        png_out[zp..zp + chunk_len].copy_from_slice(&raw[rp..rp + chunk_len]);
        zp += chunk_len;
        rp += chunk_len;
    }
    let adler = png_adler32(raw);
    png_out[zp..zp + 4].copy_from_slice(&adler.to_be_bytes());
    zp += 4;
    let idat_crc = png_crc32(&png_out[idat_offset + 4..zp]);
    png_out[zp..zp + 4].copy_from_slice(&idat_crc.to_be_bytes());
    zp += 4;

    // IEND chunk
    write_png_chunk(b"IEND", &[], &mut png_out[zp..zp + 12])?;
    Some(zp + 12)
}

#[unsafe(no_mangle)]
pub extern "C" fn pngenc_get_version() -> u32 {
    PNGENC_WASM_VERSION
}

#[unsafe(no_mangle)]
#[allow(static_mut_refs)]
pub extern "C" fn pngenc_rgba_buf_ptr() -> *mut u8 {
    unsafe { RGBA_BUF.as_mut_ptr() }
}

#[unsafe(no_mangle)]
pub extern "C" fn pngenc_rgba_buf_cap() -> u32 {
    RGBA_BUF_CAP as u32
}

#[unsafe(no_mangle)]
#[allow(static_mut_refs)]
pub extern "C" fn pngenc_png_buf_ptr() -> *mut u8 {
    unsafe { PNG_BUF.as_mut_ptr() }
}

#[unsafe(no_mangle)]
pub extern "C" fn pngenc_png_buf_cap() -> u32 {
    PNG_BUF_CAP as u32
}

#[unsafe(no_mangle)]
#[allow(static_mut_refs)]
pub extern "C" fn pngenc_b64_buf_ptr() -> *mut u8 {
    unsafe { B64_BUF.as_mut_ptr() }
}

#[unsafe(no_mangle)]
pub extern "C" fn pngenc_b64_buf_cap() -> u32 {
    B64_BUF_CAP as u32
}

#[unsafe(no_mangle)]
#[allow(static_mut_refs)]
pub extern "C" fn pngenc_crc32(offset: u32, len: u32) -> u32 {
    let start = offset as usize;
    let l = len as usize;
    let buf = unsafe { &RGBA_BUF };
    if start.saturating_add(l) > buf.len() {
        return 0;
    }
    png_crc32(&buf[start..start + l])
}

#[unsafe(no_mangle)]
#[allow(static_mut_refs)]
pub extern "C" fn pngenc_adler32(offset: u32, len: u32) -> u32 {
    let start = offset as usize;
    let l = len as usize;
    let buf = unsafe { &RGBA_BUF };
    if start.saturating_add(l) > buf.len() {
        return 0;
    }
    png_adler32(&buf[start..start + l])
}

#[unsafe(no_mangle)]
#[allow(static_mut_refs)]
pub extern "C" fn pngenc_base64_from_rgba_buf(len: u32) -> u32 {
    let l = len as usize;
    if l > RGBA_BUF_CAP {
        return 0;
    }
    let input = unsafe { &RGBA_BUF[..l] };
    let out = unsafe { &mut B64_BUF };
    base64_encode(input, out).unwrap_or(0) as u32
}

#[unsafe(no_mangle)]
#[allow(static_mut_refs)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn pngenc_encode_rgba_slice_to_b64(
    rgba_len: u32,
    src_w: i32,
    src_h: i32,
    sx: i32,
    sy: i32,
    sw: i32,
    sh: i32,
    has_mask: u32,
    mask_color: u32,
    map_btn_face_transparent: u32,
    btn_face_color_ref: u32,
) -> u32 {
    let rlen = rgba_len as usize;
    if rlen > RGBA_BUF_CAP {
        return 0;
    }
    let rgba = unsafe { &RGBA_BUF[..rlen] };
    let raw = unsafe { &mut RAW_BUF };
    let png = unsafe { &mut PNG_BUF };
    let Some(png_len) = encode_rgba_slice_to_png(
        rgba,
        src_w,
        src_h,
        sx,
        sy,
        sw,
        sh,
        has_mask != 0,
        mask_color,
        map_btn_face_transparent != 0,
        btn_face_color_ref,
        raw,
        png,
    ) else {
        return 0;
    };
    let b64 = unsafe { &mut B64_BUF };
    base64_encode(&png[..png_len], b64).unwrap_or(0) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_and_adler32_known_vectors() {
        assert_eq!(png_crc32(b""), 0x0000_0000);
        assert_eq!(png_crc32(b"123456789"), 0xcbf4_3926);
        assert_eq!(png_adler32(b""), 1);
        assert_eq!(png_adler32(b"Wikipedia"), 0x11e6_0398);
    }

    #[test]
    fn base64_vectors_and_padding() {
        let mut out = [0u8; 32];
        assert_eq!(base64_encode(b"", &mut out), Some(0));
        assert_eq!(base64_encode(b"f", &mut out), Some(4));
        assert_eq!(&out[..4], b"Zg==");
        assert_eq!(base64_encode(b"fo", &mut out), Some(4));
        assert_eq!(&out[..4], b"Zm8=");
        assert_eq!(base64_encode(b"foo", &mut out), Some(4));
        assert_eq!(&out[..4], b"Zm9v");
        assert_eq!(base64_encode(b"foobar", &mut out), Some(8));
        assert_eq!(&out[..8], b"Zm9vYmFy");
        assert_eq!(base64_encode(b"foobar", &mut out[..7]), None);
    }

    #[test]
    fn write_png_chunk_iend() {
        let mut out = [0u8; 16];
        assert_eq!(write_png_chunk(b"IEND", &[], &mut out), Some(12));
        assert_eq!(
            &out[..12],
            &[0, 0, 0, 0, b'I', b'E', b'N', b'D', 0xae, 0x42, 0x60, 0x82]
        );
    }

    #[test]
    fn encode_rgba_2x2_mask_and_btnface() {
        // (0,0)=red (masked), (1,0)=0xc0c0c0 (btnface), (0,1)=blue, (1,1)=custom btnface 0x00123456
        let rgba: [u8; 16] = [
            0xff, 0x00, 0x00, 0xff, // colorRef 0x000000ff
            0xc0, 0xc0, 0xc0, 0xff, // colorRef 0x00c0c0c0
            0x00, 0x00, 0xff, 0x80, // colorRef 0x00ff0000
            0x56, 0x34, 0x12, 0xff, // colorRef 0x00123456
        ];
        let mut raw = vec![0u8; 1024];
        let mut png = vec![0u8; 1024];
        let n = encode_rgba_slice_to_png(
            &rgba,
            2,
            2,
            0,
            0,
            2,
            2,
            true,
            0x0000_00ff,
            false,
            0x0012_3456,
            &mut raw,
            &mut png,
        )
        .expect("encode should succeed");
        assert_eq!(&png[..8], &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        // Filter byte 0, pixel (0,0) alpha masked to 0
        assert_eq!(raw[0], 0);
        assert_eq!(raw[4], 0);
        // Pixel (1,0) stays 255 when map_btn_face_transparent is false
        assert_eq!(raw[8], 255);
        assert_eq!(&png[n - 8..n - 4], b"IEND");

        let _ = encode_rgba_slice_to_png(
            &rgba,
            2,
            2,
            0,
            0,
            2,
            2,
            false,
            0,
            true,
            0x0012_3456,
            &mut raw,
            &mut png,
        )
        .expect("encode should succeed");
        // (0,0) opaque, (1,0) 0xc0c0c0 -> 0, (0,1) alpha 0x80, (1,1) btnface -> 0
        assert_eq!(raw[4], 255);
        assert_eq!(raw[8], 0);
        assert_eq!(raw[13], 0x80);
        assert_eq!(raw[17], 0);
    }

    #[test]
    fn encode_rgba_rejects_invalid_dims() {
        let mut raw = [0u8; 64];
        let mut png = [0u8; 128];
        assert_eq!(
            encode_rgba_slice_to_png(&[], 0, 2, 0, 0, 2, 2, false, 0, false, 0, &mut raw, &mut png),
            None
        );
        assert_eq!(
            encode_rgba_slice_to_png(&[], 2, 2, -1, 0, 2, 2, false, 0, false, 0, &mut raw, &mut png),
            None
        );
    }
}
