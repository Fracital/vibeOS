//! Windows 3.1 Terminal core grounded in `WIN31/WIN31/APPS/TERMINAL/{KERMIT.C, DCUTIL1.C}`.

pub const CH_SOH: u8 = 0x01; // Packet marker for Kermit and XMODEM
pub const CH_EOT: u8 = 0x04;
pub const CH_ACK: u8 = 0x06;
pub const CH_NAK: u8 = 0x15;
pub const CH_CR: u8 = 0x0D;

#[inline]
pub fn kermit_tochar(x: u8) -> u8 {
    x.wrapping_add(32)
}

#[inline]
pub fn kermit_unchar(x: u8) -> u8 {
    x.wrapping_sub(32)
}

/// Exact Kermit type-1 checksum: `(((sum + ((sum & 0xC0) >> 6)) & 0x3F) + 32)`.
#[inline]
pub fn kermit_chk1(len_ch: u8, seq_ch: u8, pkt_type: u8, data: &[u8]) -> u8 {
    let mut sum: u32 = (len_ch as u32) + (seq_ch as u32) + (pkt_type as u32);
    let mut i = 0usize;
    while i < data.len() {
        sum += data[i] as u32;
        i += 1;
    }
    let chk = ((sum + ((sum & 0xC0) >> 6)) & 0x3F) as u8;
    kermit_tochar(chk)
}

/// Builds a Kermit frame `[SOH, LEN, SEQ, TYPE, DATA..., CHK1, CR]` into `out`.
pub fn kermit_build_packet(seq: u8, pkt_type: u8, data: &[u8], out: &mut [u8]) -> usize {
    let total_need = 6 + data.len();
    if total_need > out.len() || data.len() > 91 {
        return 0;
    }
    let len_ch = kermit_tochar((data.len() + 3) as u8);
    let seq_ch = kermit_tochar(seq % 64);
    let chk = kermit_chk1(len_ch, seq_ch, pkt_type, data);
    out[0] = CH_SOH;
    out[1] = len_ch;
    out[2] = seq_ch;
    out[3] = pkt_type;
    let mut i = 0usize;
    while i < data.len() {
        out[4 + i] = data[i];
        i += 1;
    }
    out[4 + data.len()] = chk;
    out[5 + data.len()] = CH_CR;
    total_need
}

/// Exact XMODEM 8-bit additive checksum over a 128-byte block.
#[inline]
pub fn xmodem_checksum(data: &[u8]) -> u8 {
    let mut sum = 0u8;
    let mut i = 0usize;
    while i < data.len() {
        sum = sum.wrapping_add(data[i]);
        i += 1;
    }
    sum
}
