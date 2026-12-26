//! KNWP2 pure C11 transport framing for VibeOS/VibeBox remote display-tile and input
//! packets over holyWisp.
//!
//! Uses `libknwp2.a` (zero dynamic allocation on hot paths) for:
//! - 4-way interleaved 10-bit tANS entropy coding (`knwp2_tans_encode4` / `decode4`)
//! - AVX2-accelerated XOR FEC parity recovery (`knwp2_fec_feed` / `recover`)
//! - Adaptive FEC group-size control (`knwp2_afec_observe` / `k`: 0%->0, light->8, heavy->4)
//!
//! Wire header magic is `0x4B 0x32` (`"K2"`).
//! Note: KNWP2's game-specific `knwp2_s2c_frame_t` / `knwp2_c2s_frame_t` structs carry
//! Krunker multiplayer state (`sid`, `weapon`, `kills`, etc.), so VibeBox uses KNWP2's
//! generic tANS-4way + Adaptive XOR FEC primitives for arbitrary display/input payloads.

#![allow(dead_code)]

pub const KNWP2_MAGIC: [u8; 2] = [0x4b, 0x32];
pub const KNWP2_HDR_LEN: usize = 8;
pub const KNWP2_FEC_MAX_PKT: usize = 2048;
pub const KNWP2_TANS_TABLE_SIZE: usize = 1024;

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamChannel {
    DisplayTile = 1,
    InputEvent = 2,
    Control = 3,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Knwp2Header {
    pub magic: [u8; 2],
    pub channel: u8,
    pub flags: u8,
    pub raw_len: u16,
    pub comp_len: u16,
}

impl Knwp2Header {
    pub fn to_bytes(self) -> [u8; KNWP2_HDR_LEN] {
        let rl = self.raw_len.to_le_bytes();
        let cl = self.comp_len.to_le_bytes();
        [self.magic[0], self.magic[1], self.channel, self.flags, rl[0], rl[1], cl[0], cl[1]]
    }

    pub fn from_bytes(buf: &[u8]) -> Result<Self, &'static str> {
        if buf.len() < KNWP2_HDR_LEN {
            return Err("knwp2 header truncated");
        }
        if buf[0] != KNWP2_MAGIC[0] || buf[1] != KNWP2_MAGIC[1] {
            return Err("knwp2 bad magic");
        }
        Ok(Self {
            magic: [buf[0], buf[1]],
            channel: buf[2],
            flags: buf[3],
            raw_len: u16::from_le_bytes([buf[4], buf[5]]),
            comp_len: u16::from_le_bytes([buf[6], buf[7]]),
        })
    }
}

#[cfg(has_knwp2)]
mod ffi {
    use super::{KNWP2_FEC_MAX_PKT, KNWP2_TANS_TABLE_SIZE};

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Knwp2TansDecEntry {
        pub next_state_base: u16,
        pub sym: u8,
        pub nb_bits: u8,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Knwp2TansEncSym {
        pub state_offset: u16,
        pub freq: u16,
        pub min_state_plus: u16,
        pub max_bits_out: u8,
        pub _pad: u8,
    }

    #[repr(C)]
    pub struct Knwp2TansTable {
        pub freqs: [u16; 256],
        pub enc_syms: [Knwp2TansEncSym; 256],
        pub state_table: [u16; KNWP2_TANS_TABLE_SIZE],
        pub dec_table: [Knwp2TansDecEntry; KNWP2_TANS_TABLE_SIZE],
    }

    #[repr(C)]
    pub struct Knwp2FecGroup {
        pub parity: [u8; KNWP2_FEC_MAX_PKT],
        pub max_len: usize,
        pub len_parity: usize,
        pub count: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Knwp2AdaptiveFec {
        pub loss_ema_q16: u32,
        pub current_k: u32,
    }

    unsafe extern "C" {
        pub fn knwp2_abi_version() -> u32;
        pub fn knwp2_simd_caps() -> u32;
        pub fn knwp2_tans_uniform_freqs(freqs: *mut u16);
        pub fn knwp2_tans_build(tbl: *mut Knwp2TansTable, freqs: *const u16) -> i32;
        pub fn knwp2_tans_encode4(
            tbl: *const Knwp2TansTable,
            input: *const u8,
            in_len: usize,
            out: *mut u8,
            out_cap: usize,
            rev_scratch: *mut u8,
            rev_cap: usize,
        ) -> i32;
        pub fn knwp2_tans_decode4(
            tbl: *const Knwp2TansTable,
            input: *const u8,
            in_len: usize,
            out_len: usize,
            out: *mut u8,
            out_cap: usize,
        ) -> i32;
        pub fn knwp2_fec_reset(fg: *mut Knwp2FecGroup);
        pub fn knwp2_fec_feed(fg: *mut Knwp2FecGroup, pkt: *const u8, len: usize) -> i32;
        pub fn knwp2_fec_recover(
            fg: *const Knwp2FecGroup,
            received_pkts: *const *const u8,
            received_lens: *const usize,
            received_count: usize,
            out: *mut u8,
            out_cap: usize,
            out_len: *mut usize,
        ) -> i32;
        pub fn knwp2_afec_reset(af: *mut Knwp2AdaptiveFec);
        pub fn knwp2_afec_observe(af: *mut Knwp2AdaptiveFec, lost: i32);
        pub fn knwp2_afec_k(af: *const Knwp2AdaptiveFec) -> u32;
    }
}

pub fn abi_version() -> Option<u32> {
    #[cfg(has_knwp2)]
    {
        return Some(unsafe { ffi::knwp2_abi_version() });
    }
    #[cfg(not(has_knwp2))]
    {
        None
    }
}

pub fn simd_caps() -> u32 {
    #[cfg(has_knwp2)]
    {
        return unsafe { ffi::knwp2_simd_caps() };
    }
    #[cfg(not(has_knwp2))]
    {
        0
    }
}

/// Encodes a display/input packet with `0x4B 0x32` header and optional 4-way tANS.
/// Stores raw bytes (flag bit 0 = 0) when tANS would expand the payload.
pub fn encode_packet(channel: StreamChannel, payload: &[u8]) -> Result<Vec<u8>, &'static str> {
    if payload.len() > u16::MAX as usize {
        return Err("knwp2 payload exceeds u16");
    }
    #[cfg(has_knwp2)]
    if payload.len() >= 64 {
        let mut tbl = std::mem::MaybeUninit::<ffi::Knwp2TansTable>::zeroed();
        let mut freqs = [0u16; 256];
        let mut counts = [0u64; 256];
        for &b in payload {
            counts[b as usize] += 1;
        }
        // Build normalized 1024-slot frequency table with minimum floor 1.
        let mut sum = 0u32;
        let total = payload.len() as u64;
        for i in 0..256 {
            let scaled = ((counts[i] * 768) / total) as u16;
            freqs[i] = scaled.max(1);
            sum += freqs[i] as u32;
        }
        // Adjust largest bucket so sum == 1024 exactly.
        let max_idx = (0..256).max_by_key(|&i| freqs[i]).unwrap_or(0);
        if sum < 1024 {
            freqs[max_idx] += (1024 - sum) as u16;
        } else if sum > 1024 {
            let excess = (sum - 1024) as u16;
            if freqs[max_idx] > excess {
                freqs[max_idx] -= excess;
            } else {
                unsafe { ffi::knwp2_tans_uniform_freqs(freqs.as_mut_ptr()) };
            }
        }
        let build_rc = unsafe { ffi::knwp2_tans_build(tbl.as_mut_ptr(), freqs.as_ptr()) };
        if build_rc == 0 {
            let mut comp = vec![0u8; payload.len() + 64];
            let mut rev = vec![0u8; payload.len() + 64];
            let n = unsafe {
                ffi::knwp2_tans_encode4(
                    tbl.as_ptr(),
                    payload.as_ptr(),
                    payload.len(),
                    comp.as_mut_ptr(),
                    comp.len(),
                    rev.as_mut_ptr(),
                    rev.len(),
                )
            };
            // Store freq table inline (256 u16 = 512 B) only if smaller than raw.
            if n > 0 && (n as usize) + 512 < payload.len() {
                comp.truncate(n as usize);
                let comp_len = 512 + comp.len();
                let hdr = Knwp2Header {
                    magic: KNWP2_MAGIC,
                    channel: channel as u8,
                    flags: 0x01,
                    raw_len: payload.len() as u16,
                    comp_len: comp_len as u16,
                };
                let mut out = Vec::with_capacity(KNWP2_HDR_LEN + comp_len);
                out.extend_from_slice(&hdr.to_bytes());
                for f in freqs {
                    out.extend_from_slice(&f.to_le_bytes());
                }
                out.extend_from_slice(&comp);
                return Ok(out);
            }
        }
    }

    let hdr = Knwp2Header {
        magic: KNWP2_MAGIC,
        channel: channel as u8,
        flags: 0x00,
        raw_len: payload.len() as u16,
        comp_len: payload.len() as u16,
    };
    let mut out = Vec::with_capacity(KNWP2_HDR_LEN + payload.len());
    out.extend_from_slice(&hdr.to_bytes());
    out.extend_from_slice(payload);
    Ok(out)
}

pub fn decode_packet(pkt: &[u8]) -> Result<(u8, Vec<u8>), &'static str> {
    let hdr = Knwp2Header::from_bytes(pkt)?;
    let body = &pkt[KNWP2_HDR_LEN..];
    if body.len() < hdr.comp_len as usize {
        return Err("knwp2 body truncated");
    }
    let body = &body[..hdr.comp_len as usize];
    if hdr.flags & 0x01 == 0 {
        return Ok((hdr.channel, body.to_vec()));
    }
    #[cfg(has_knwp2)]
    {
        if body.len() < 512 {
            return Err("knwp2 freq table truncated");
        }
        let mut freqs = [0u16; 256];
        for i in 0..256 {
            freqs[i] = u16::from_le_bytes([body[i * 2], body[i * 2 + 1]]);
        }
        let mut tbl = std::mem::MaybeUninit::<ffi::Knwp2TansTable>::zeroed();
        if unsafe { ffi::knwp2_tans_build(tbl.as_mut_ptr(), freqs.as_ptr()) } != 0 {
            return Err("knwp2 tans build failed");
        }
        let enc = &body[512..];
        let mut out = vec![0u8; hdr.raw_len as usize];
        let rc = unsafe {
            ffi::knwp2_tans_decode4(
                tbl.as_ptr(),
                enc.as_ptr(),
                enc.len(),
                hdr.raw_len as usize,
                out.as_mut_ptr(),
                out.len(),
            )
        };
        if rc < 0 {
            return Err("knwp2 tans decode failed");
        }
        return Ok((hdr.channel, out));
    }
    #[cfg(not(has_knwp2))]
    {
        Err("knwp2 library not linked")
    }
}

#[cfg(all(test, has_knwp2))]
mod tests {
    use super::*;

    #[test]
    fn knwp2_abi_and_tans_roundtrip() {
        assert_eq!(abi_version(), Some(2));
        let mut payload = Vec::with_capacity(4096);
        for i in 0..4096 {
            payload.push(if i % 8 == 0 { (i / 8) as u8 } else { 0x20 });
        }
        let enc = encode_packet(StreamChannel::DisplayTile, &payload).expect("encode");
        assert_eq!(&enc[0..2], &KNWP2_MAGIC);
        assert!(enc.len() < payload.len(), "expected tANS compression ({} < {})", enc.len(), payload.len());
        let (ch, dec) = decode_packet(&enc).expect("decode");
        assert_eq!(ch, StreamChannel::DisplayTile as u8);
        assert_eq!(dec, payload);
    }

    #[test]
    fn knwp2_fec_and_adaptive_k() {
        let p0 = b"vibebox-display-tile-0-aaaaaaaa";
        let p1 = b"vibebox-display-tile-1-bbbbbbbb";
        let p2 = b"vibebox-display-tile-2-cccccccc";
        let mut fg = std::mem::MaybeUninit::<ffi::Knwp2FecGroup>::zeroed();
        unsafe {
            ffi::knwp2_fec_reset(fg.as_mut_ptr());
            assert_eq!(ffi::knwp2_fec_feed(fg.as_mut_ptr(), p0.as_ptr(), p0.len()), 0);
            assert_eq!(ffi::knwp2_fec_feed(fg.as_mut_ptr(), p1.as_ptr(), p1.len()), 0);
            assert_eq!(ffi::knwp2_fec_feed(fg.as_mut_ptr(), p2.as_ptr(), p2.len()), 0);
            let ptrs = [p0.as_ptr(), p2.as_ptr()];
            let lens = [p0.len(), p2.len()];
            let mut out = [0u8; 128];
            let mut out_len = 0usize;
            let rc = ffi::knwp2_fec_recover(
                fg.as_ptr(),
                ptrs.as_ptr(),
                lens.as_ptr(),
                2,
                out.as_mut_ptr(),
                out.len(),
                &mut out_len,
            );
            assert_eq!(rc, 0);
            assert_eq!(&out[..out_len], p1);
        }

        let mut af = std::mem::MaybeUninit::<ffi::Knwp2AdaptiveFec>::zeroed();
        unsafe {
            ffi::knwp2_afec_reset(af.as_mut_ptr());
            assert_eq!(ffi::knwp2_afec_k(af.as_ptr()), 0);
            for _ in 0..10 {
                ffi::knwp2_afec_observe(af.as_mut_ptr(), 1);
            }
            assert_eq!(ffi::knwp2_afec_k(af.as_ptr()), 4);
        }
    }
}
