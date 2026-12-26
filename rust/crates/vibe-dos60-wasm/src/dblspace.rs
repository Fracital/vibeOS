//! DBLSPACE / MagicDrv CVF (`MD_BPB`), MDFAT, BitFAT, and MRCF decompressor.
//! Grounded in `/home/dev/src/dos-6.0/inc/magicdrv.inc`, `inc/ds_vers.h`, and `inc/ds_vers.inc`.

pub const MULT_MAGICDRV: u16 = 0x4A11;
pub const MD_VERSION: u16 = 0;
pub const MD_DRIVE_MAP: u16 = 1;
pub const DS_INTERNAL_REVISION: u16 = 6;

pub const MD_BPB_SIZE: usize = 54;
pub const MRCF_SIG_STD: [u8; 4] = [b'D', b'S', 0x00, 0x00];
pub const MRCF_SIG_ULTRA: [u8; 4] = [b'D', b'S', 0x00, 0x01];

/// MagicDrv Compressed Volume File (CVF) extended BPB (`inc/magicdrv.inc`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MdBpb {
    pub bytes_per_sector: u16,
    pub sectors_per_cluster: u8,
    pub reserved_sectors: u16,
    pub num_fats: u8,
    pub root_entries: u16,
    pub total_sectors: u32,
    pub media_descriptor: u8,
    pub sectors_per_fat: u16,
    pub sec_mdfat_start: u16,
    pub log2_bytes_per_sector: u8,
    pub csec_md_reserved: u16,
    pub sec_root_dir_start: u16,
    pub sec_heap_start: u16,
    pub clu_first_data: u16,
    pub cpage_bitfat: u8,
    pub log2_sec_per_clu: u8,
    pub cb_cvf_min: u32,
    pub is_fat12: u8,
    pub cmb_cvf_max: u16,
}

#[inline]
fn r16(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

#[inline]
fn r32(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

impl MdBpb {
    pub fn parse(raw: &[u8]) -> Option<Self> {
        if raw.len() < 64 {
            return None;
        }
        let tot16 = r16(raw, 19);
        let tot32 = r32(raw, 32);
        let total = if tot16 != 0 { tot16 as u32 } else { tot32 };
        let bps = r16(raw, 11);
        if bps == 0 || !bps.is_power_of_two() {
            return None;
        }
        // PLAIN_BPB ends at offset 36 (3 + 8 + 25). MD_BPB extra fields start at offset 36.
        Some(Self {
            bytes_per_sector: bps,
            sectors_per_cluster: raw[13],
            reserved_sectors: r16(raw, 14),
            num_fats: raw[16],
            root_entries: r16(raw, 17),
            total_sectors: total,
            media_descriptor: raw[21],
            sectors_per_fat: r16(raw, 22),
            sec_mdfat_start: r16(raw, 36),
            log2_bytes_per_sector: raw[38],
            csec_md_reserved: r16(raw, 39),
            sec_root_dir_start: r16(raw, 41),
            sec_heap_start: r16(raw, 43),
            clu_first_data: r16(raw, 45),
            cpage_bitfat: raw[47],
            log2_sec_per_clu: raw[50],
            cb_cvf_min: r32(raw, 53),
            is_fat12: raw[61],
            cmb_cvf_max: r16(raw, 62),
        })
    }
}

/// 32-bit MDFAT entry mapping a logical FAT cluster to a CVF sector heap run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MdfatEntry {
    /// 21-bit starting sector in the CVF sector heap (0-based).
    pub sector_start: u32,
    /// Number of compressed sectors stored (1..16).
    pub compressed_sectors: u8,
    /// Number of uncompressed sectors in the cluster (1..16).
    pub uncompressed_sectors: u8,
    pub is_compressed: bool,
    pub is_used: bool,
}

impl MdfatEntry {
    pub fn decode(raw: u32) -> Self {
        let sector_start = raw & 0x001F_FFFF;
        let compressed_sectors = (((raw >> 22) & 0x0F) + 1) as u8;
        let uncompressed_sectors = (((raw >> 26) & 0x0F) + 1) as u8;
        let is_compressed = ((raw >> 30) & 1) == 0;
        let is_used = ((raw >> 31) & 1) != 0;
        Self {
            sector_start,
            compressed_sectors,
            uncompressed_sectors,
            is_compressed,
            is_used,
        }
    }

    pub fn encode(&self) -> u32 {
        let cs = (self.compressed_sectors.saturating_sub(1).min(15)) as u32;
        let us = (self.uncompressed_sectors.saturating_sub(1).min(15)) as u32;
        let comp_bit = if self.is_compressed { 0u32 } else { 1u32 };
        let used_bit = if self.is_used { 1u32 } else { 0u32 };
        (self.sector_start & 0x001F_FFFF) | (cs << 22) | (us << 26) | (comp_bit << 30) | (used_bit << 31)
    }
}

pub fn bitfat_get(bitfat: &[u8], sector_idx: usize) -> bool {
    let byte = sector_idx >> 3;
    if byte >= bitfat.len() {
        return false;
    }
    ((bitfat[byte] >> (sector_idx & 7)) & 1) != 0
}

pub fn bitfat_set(bitfat: &mut [u8], sector_idx: usize, used: bool) -> bool {
    let byte = sector_idx >> 3;
    if byte >= bitfat.len() {
        return false;
    }
    let mask = 1u8 << (sector_idx & 7);
    if used {
        bitfat[byte] |= mask;
    } else {
        bitfat[byte] &= !mask;
    }
    true
}

struct BitReader<'a> {
    data: &'a [u8],
    pos: usize,
    bit_buf: u32,
    bit_cnt: u32,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self {
            data,
            pos: 0,
            bit_buf: 0,
            bit_cnt: 0,
        }
    }

    fn read_bits(&mut self, n: u32) -> Option<u32> {
        while self.bit_cnt < n {
            if self.pos >= self.data.len() {
                return None;
            }
            self.bit_buf |= (self.data[self.pos] as u32) << self.bit_cnt;
            self.pos += 1;
            self.bit_cnt += 8;
        }
        let val = self.bit_buf & ((1u32 << n) - 1);
        self.bit_buf >>= n;
        self.bit_cnt -= n;
        Some(val)
    }
}

struct BitWriter<'a> {
    out: &'a mut [u8],
    pos: usize,
    bit_buf: u32,
    bit_cnt: u32,
}

impl<'a> BitWriter<'a> {
    fn new(out: &'a mut [u8]) -> Self {
        Self {
            out,
            pos: 0,
            bit_buf: 0,
            bit_cnt: 0,
        }
    }

    fn write_bits(&mut self, val: u32, n: u32) -> bool {
        self.bit_buf |= (val & ((1u32 << n) - 1)) << self.bit_cnt;
        self.bit_cnt += n;
        while self.bit_cnt >= 8 {
            if self.pos >= self.out.len() {
                return false;
            }
            self.out[self.pos] = (self.bit_buf & 0xFF) as u8;
            self.pos += 1;
            self.bit_buf >>= 8;
            self.bit_cnt -= 8;
        }
        true
    }

    fn finish(mut self) -> Option<usize> {
        if self.bit_cnt > 0 {
            if self.pos >= self.out.len() {
                return None;
            }
            self.out[self.pos] = (self.bit_buf & 0xFF) as u8;
            self.pos += 1;
        }
        Some(self.pos)
    }
}

/// Decompresses an MS-DOS 6.00 DoubleSpace MRCF stream (`DS\x00\x00` / `DS\x00\x01`).
/// Standard MRCF token format:
/// - `00` + 7 bits -> literal byte `0x00..0x7F`
/// - `01` + 7 bits -> literal byte `0x80..0xFF`
/// - `10` + 6 bits -> match offset 1..63 (0 = end marker)
/// - `110` + 8 bits -> match offset 64..319
/// - `111` + 12 bits -> match offset 320..4415 (4415 = end marker)
/// Returns decompressed byte count or `None` on invalid signature/stream.
pub fn mrcf_decompress(input: &[u8], out: &mut [u8]) -> Option<usize> {
    if input.len() < 4 {
        return None;
    }
    let sig = &input[0..4];
    if sig != MRCF_SIG_STD && sig != MRCF_SIG_ULTRA {
        return None;
    }
    let mut br = BitReader::new(&input[4..]);
    let mut op = 0usize;

    loop {
        let tag1 = br.read_bits(1)?;
        if tag1 == 0 {
            let hi = br.read_bits(1)?;
            let lo7 = br.read_bits(7)?;
            if op >= out.len() {
                return None;
            }
            out[op] = ((hi << 7) | lo7) as u8;
            op += 1;
            continue;
        }
        let tag2 = br.read_bits(1)?;
        let offset: usize = if tag2 == 0 {
            let off = br.read_bits(6)? as usize;
            if off == 0 {
                break; // end-of-stream marker
            }
            off
        } else {
            let tag3 = br.read_bits(1)?;
            if tag3 == 0 {
                (br.read_bits(8)? as usize) + 64
            } else {
                let raw = br.read_bits(12)? as usize;
                let off = raw + 320;
                if off == 4415 {
                    break;
                }
                off
            }
        };
        if offset == 0 || offset > op {
            return None;
        }
        // Match length coding: unary count of 1-bits followed by 0, plus extra bits (min length 3)
        let mut ones = 0u32;
        while br.read_bits(1)? == 1 {
            ones += 1;
            if ones > 12 {
                return None;
            }
        }
        let len = if ones == 0 {
            3usize
        } else {
            let base = (1usize << ones) + 2;
            let extra = br.read_bits(ones)? as usize;
            base + extra
        };
        for _ in 0..len {
            if op >= out.len() {
                return None;
            }
            out[op] = out[op - offset];
            op += 1;
        }
    }
    Some(op)
}

/// Compresses bytes into the MRCF `DS\x00\x00` format for round-trip testing and CVF packing.
pub fn mrcf_compress(input: &[u8], out: &mut [u8]) -> Option<usize> {
    if out.len() < 4 {
        return None;
    }
    out[0..4].copy_from_slice(&MRCF_SIG_STD);
    let mut bw = BitWriter::new(&mut out[4..]);
    let mut i = 0usize;
    while i < input.len() {
        let mut best_off = 0usize;
        let mut best_len = 0usize;
        let win_start = i.saturating_sub(319);
        let mut p = win_start;
        while p < i {
            let mut l = 0usize;
            while i + l < input.len() && l < 64 && input[p + l] == input[i + l] {
                l += 1;
            }
            if l >= 3 && l > best_len {
                best_len = l;
                best_off = i - p;
            }
            p += 1;
        }
        if best_len >= 3 {
            // Emit offset
            if best_off < 64 {
                if !bw.write_bits(1, 1) || !bw.write_bits(0, 1) || !bw.write_bits(best_off as u32, 6) {
                    return None;
                }
            } else {
                let adj = (best_off - 64) as u32;
                if !bw.write_bits(1, 1) || !bw.write_bits(1, 1) || !bw.write_bits(0, 1) || !bw.write_bits(adj, 8) {
                    return None;
                }
            }
            // Emit match length (inverse of decompressor)
            if best_len == 3 {
                if !bw.write_bits(0, 1) {
                    return None;
                }
            } else {
                let k = (best_len - 2).ilog2();
                let base = (1usize << k) + 2;
                let extra = best_len - base;
                for _ in 0..k {
                    if !bw.write_bits(1, 1) {
                        return None;
                    }
                }
                if !bw.write_bits(0, 1) || !bw.write_bits(extra as u32, k) {
                    return None;
                }
            }
            i += best_len;
        } else {
            let b = input[i];
            let hi = (b >> 7) as u32;
            let lo7 = (b & 0x7F) as u32;
            if !bw.write_bits(0, 1) || !bw.write_bits(hi, 1) || !bw.write_bits(lo7, 7) {
                return None;
            }
            i += 1;
        }
    }
    // End marker: 10 + 000000
    if !bw.write_bits(1, 1) || !bw.write_bits(0, 1) || !bw.write_bits(0, 6) {
        return None;
    }
    let written = bw.finish()?;
    Some(4 + written)
}
