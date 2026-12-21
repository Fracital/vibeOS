//! Standalone zero-import `no_std` Rust/WASM WMF/EMF parser for `src/nt/x86hle/coverageGdiMeta.ts`:
//! - WMF header parser (standard 18-byte + Aldus placeable 22-byte `0x9AC6CDD7`)
//! - WMF record validator/counter (walks `size_words` until `META_EOF = 0x0000`)
//! - EMF `EMR_HEADER` parser (`iType == 1`, `" EMF"` signature `0x464D4520`)
//! - EMF record validator/counter (walks `nSize` until `EMR_EOF = 14`)
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const METAFILE_VERSION: u32 = 1;
pub const WMF_PLACEABLE_MAGIC: u32 = 0x9AC6_CDD7;
pub const EMF_SIGNATURE: u32 = 0x464D_4520; // " EMF"
pub const EMR_HEADER: u32 = 1;
pub const EMR_EOF: u32 = 14;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct MetaHeader {
    pub valid: u32,
    pub kind: u32, // 1=WMF, 2=EMF
    pub record_count: u32,
    pub width: i32,
    pub height: i32,
    pub byte_size: u32,
}

#[inline] fn rd_u16(b: &[u8], off: usize) -> u16 { u16::from_le_bytes([b[off], b[off + 1]]) }
#[inline] fn rd_i16(b: &[u8], off: usize) -> i16 { i16::from_le_bytes([b[off], b[off + 1]]) }
#[inline] fn rd_u32(b: &[u8], off: usize) -> u32 { u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]) }
#[inline] fn rd_i32(b: &[u8], off: usize) -> i32 { i32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]) }

pub fn parse_wmf(data: &[u8]) -> MetaHeader {
    let mut off = 0usize;
    let mut w = 0i32;
    let mut h = 0i32;
    if data.len() >= 22 && rd_u32(data, 0) == WMF_PLACEABLE_MAGIC {
        let left = rd_i16(data, 6) as i32;
        let top = rd_i16(data, 8) as i32;
        let right = rd_i16(data, 10) as i32;
        let bottom = rd_i16(data, 12) as i32;
        w = right - left;
        h = bottom - top;
        off = 22;
    }
    if off + 18 > data.len() { return MetaHeader::default(); }
    let meta_type = rd_u16(data, off);
    let hdr_words = rd_u16(data, off + 2) as usize;
    if (meta_type != 1 && meta_type != 2) || hdr_words < 9 {
        return MetaHeader::default();
    }
    let mut pos = off + hdr_words * 2;
    let mut count = 0u32;
    while pos + 6 <= data.len() {
        let rec_words = rd_u32(data, pos) as usize;
        let func = rd_u16(data, pos + 4);
        if rec_words < 3 || pos + rec_words * 2 > data.len() {
            break;
        }
        count += 1;
        pos += rec_words * 2;
        if func == 0x0000 { break; } // META_EOF
    }
    MetaHeader { valid: 1, kind: 1, record_count: count, width: w, height: h, byte_size: pos as u32 }
}

pub fn parse_emf(data: &[u8]) -> MetaHeader {
    if data.len() < 88 { return MetaHeader::default(); }
    let i_type = rd_u32(data, 0);
    let n_size = rd_u32(data, 4) as usize;
    let sig = rd_u32(data, 40);
    if i_type != EMR_HEADER || sig != EMF_SIGNATURE || n_size < 88 || n_size > data.len() {
        return MetaHeader::default();
    }
    let left = rd_i32(data, 8);
    let top = rd_i32(data, 12);
    let right = rd_i32(data, 16);
    let bottom = rd_i32(data, 20);
    let mut pos = 0usize;
    let mut count = 0u32;
    while pos + 8 <= data.len() {
        let rtype = rd_u32(data, pos);
        let rsize = rd_u32(data, pos + 4) as usize;
        if rsize < 8 || (rsize & 3) != 0 || pos + rsize > data.len() {
            break;
        }
        count += 1;
        pos += rsize;
        if rtype == EMR_EOF { break; }
    }
    MetaHeader {
        valid: 1,
        kind: 2,
        record_count: count,
        width: right - left,
        height: bottom - top,
        byte_size: pos as u32,
    }
}

const BUF_CAP: usize = 8192;
static mut IN_BUF: [u8; BUF_CAP] = [0; BUF_CAP];
static mut LAST_HDR: MetaHeader = MetaHeader { valid: 0, kind: 0, record_count: 0, width: 0, height: 0, byte_size: 0 };

#[unsafe(no_mangle)] pub extern "C" fn metafile_version() -> u32 { METAFILE_VERSION }
#[unsafe(no_mangle)] pub extern "C" fn metafile_in_ptr() -> *mut u8 { core::ptr::addr_of_mut!(IN_BUF) as *mut u8 }
#[unsafe(no_mangle)] pub extern "C" fn metafile_hdr_ptr() -> *const MetaHeader { core::ptr::addr_of!(LAST_HDR) }

#[unsafe(no_mangle)]
pub extern "C" fn metafile_parse(len: u32) -> u32 {
    let n = (len as usize).min(BUF_CAP);
    unsafe {
        let s = &(&*core::ptr::addr_of!(IN_BUF))[..n];
        let h = if n >= 88 && rd_u32(s, 0) == EMR_HEADER && rd_u32(s, 40) == EMF_SIGNATURE {
            parse_emf(s)
        } else {
            parse_wmf(s)
        };
        LAST_HDR = h;
        h.valid
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emf_and_wmf_headers() {
        let mut emf = [0u8; 108];
        emf[0..4].copy_from_slice(&EMR_HEADER.to_le_bytes());
        emf[4..8].copy_from_slice(&88u32.to_le_bytes());
        emf[16..20].copy_from_slice(&100i32.to_le_bytes());
        emf[20..24].copy_from_slice(&50i32.to_le_bytes());
        emf[40..44].copy_from_slice(&EMF_SIGNATURE.to_le_bytes());
        emf[88..92].copy_from_slice(&EMR_EOF.to_le_bytes());
        emf[92..96].copy_from_slice(&20u32.to_le_bytes());
        let h = parse_emf(&emf);
        assert_eq!((h.valid, h.kind, h.record_count, h.width, h.height), (1, 2, 2, 100, 50));
    }
}
