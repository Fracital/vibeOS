//! MS-DOS 3.30 COMMAND.COM parser and core utilities: FORMAT, SYS, FDISK MBR,
//! CHKDSK, and SORT.
//! Grounded in `/home/dev/src/dos-3.30/SOURCE/SRC/CMD/{FORMAT,SYS,SORT}/`
//! and `BOOT/MSBOOT.ASM`.

use crate::bpb::{
    self, Bpb, BOOT_PHYDRV_OFFSET, BOOT_SIG_0, BOOT_SIG_1, BOOT_SIG_OFFSET, SECTOR_SIZE,
};
use crate::fat::{self, DirEntry, DIR_ENTRY_SIZE};

pub const DOS330_VER_BANNER: &[u8] = b"MS-DOS Version 3.30";

pub const REDIR_NONE: u8 = 0;
pub const REDIR_IN: u8 = 1;
pub const REDIR_OUT: u8 = 2;
pub const REDIR_APPEND: u8 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ParsedCommand {
    pub cmd_start: u16,
    pub cmd_len: u16,
    pub arg_count: u16,
    pub switch_count: u16,
    pub has_pipe: u8,
    pub redir_kind: u8,
    pub no_echo: u8,
}

pub fn parse_command_line(line: &[u8]) -> ParsedCommand {
    let mut i = 0usize;
    let len = line.len();
    while i < len && (line[i] == b' ' || line[i] == b'\t') {
        i += 1;
    }
    let mut no_echo = 0u8;
    if i < len && line[i] == b'@' {
        no_echo = 1;
        i += 1;
        while i < len && (line[i] == b' ' || line[i] == b'\t') {
            i += 1;
        }
    }
    let cmd_start = i;
    while i < len
        && line[i] != b' '
        && line[i] != b'\t'
        && line[i] != b'/'
        && line[i] != b'|'
        && line[i] != b'<'
        && line[i] != b'>'
    {
        i += 1;
    }
    let cmd_len = i - cmd_start;
    let mut arg_count = 0u16;
    let mut switch_count = 0u16;
    let mut has_pipe = 0u8;
    let mut redir_kind = REDIR_NONE;

    while i < len {
        let b = line[i];
        if b == b' ' || b == b'\t' {
            i += 1;
            continue;
        }
        if b == b'|' {
            has_pipe = 1;
            i += 1;
            continue;
        }
        if b == b'<' {
            redir_kind = REDIR_IN;
            i += 1;
            continue;
        }
        if b == b'>' {
            if i + 1 < len && line[i + 1] == b'>' {
                redir_kind = REDIR_APPEND;
                i += 2;
            } else {
                redir_kind = REDIR_OUT;
                i += 1;
            }
            continue;
        }
        if b == b'/' {
            switch_count += 1;
            i += 1;
            while i < len
                && line[i] != b' '
                && line[i] != b'\t'
                && line[i] != b'/'
                && line[i] != b'|'
                && line[i] != b'<'
                && line[i] != b'>'
            {
                i += 1;
            }
            continue;
        }
        arg_count += 1;
        while i < len
            && line[i] != b' '
            && line[i] != b'\t'
            && line[i] != b'/'
            && line[i] != b'|'
            && line[i] != b'<'
            && line[i] != b'>'
        {
            i += 1;
        }
    }

    ParsedCommand {
        cmd_start: cmd_start as u16,
        cmd_len: cmd_len as u16,
        arg_count,
        switch_count,
        has_pipe,
        redir_kind,
        no_echo,
    }
}

/// Formats a disk buffer (boot sector + FATs + empty root dir) for MS-DOS 3.30.
/// Writes as much as fits in `disk`; returns number of bytes required for metadata area.
pub fn format_volume(disk: &mut [u8], bpb: &Bpb, phydrv: u8) -> usize {
    let bps = bpb.bytes_per_sector as usize;
    let meta_sectors = bpb.first_data_sector() as usize;
    let meta_bytes = meta_sectors.saturating_mul(bps);
    let clear_len = disk.len().min(meta_bytes);
    for b in &mut disk[..clear_len] {
        *b = 0;
    }
    if disk.len() >= SECTOR_SIZE {
        // Short jump + NOP + OEM name "MSDOS3.3"
        disk[0] = 0xEB;
        disk[1] = 0x3C;
        disk[2] = 0x90;
        disk[3..11].copy_from_slice(b"MSDOS3.3");
        bpb::write_bpb_to_boot(&mut disk[..SECTOR_SIZE], bpb);
        disk[BOOT_PHYDRV_OFFSET] = phydrv;
        disk[BOOT_SIG_OFFSET] = BOOT_SIG_0;
        disk[BOOT_SIG_OFFSET + 1] = BOOT_SIG_1;
    }
    // Initialize FAT copies with media descriptor + EOC entries
    let is_fat12 = bpb.is_fat12();
    for f in 0..(bpb.num_fats as usize) {
        let start = ((bpb.reserved_sectors as usize) + f * (bpb.sectors_per_fat as usize)) * bps;
        if start + 4 <= disk.len() {
            disk[start] = bpb.media_descriptor;
            disk[start + 1] = 0xFF;
            disk[start + 2] = 0xFF;
            if !is_fat12 {
                disk[start + 3] = 0xFF;
            }
        }
    }
    meta_bytes
}

/// Transfers MS-DOS 3.30 boot sector signature/OEM/PHYDRV onto an existing boot sector
/// while preserving its BPB (matches `CMD/SYS/SYS.ASM` and `MSBOOT.ASM`).
pub fn sys_transfer_boot(boot_sector: &mut [u8], phydrv: u8) -> bool {
    let bpb = match bpb::parse_bpb_from_boot(boot_sector) {
        Some(b) => b,
        None => return false,
    };
    if boot_sector.len() < SECTOR_SIZE {
        return false;
    }
    boot_sector[0] = 0xEB;
    boot_sector[1] = 0x3C;
    boot_sector[2] = 0x90;
    boot_sector[3..11].copy_from_slice(b"MSDOS3.3");
    bpb::write_bpb_to_boot(&mut boot_sector[..SECTOR_SIZE], &bpb);
    boot_sector[BOOT_PHYDRV_OFFSET] = phydrv;
    boot_sector[BOOT_SIG_OFFSET] = BOOT_SIG_0;
    boot_sector[BOOT_SIG_OFFSET + 1] = BOOT_SIG_1;
    true
}

/// FDISK MBR partition entry (16 bytes at MBR offset 446 + index * 16).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MbrPartition {
    pub bootable: u8,
    pub part_type: u8,
    pub lba_start: u32,
    pub lba_count: u32,
}

pub const PART_TYPE_FAT12: u8 = 0x01;
pub const PART_TYPE_FAT16_SMALL: u8 = 0x04;
pub const PART_TYPE_EXTENDED: u8 = 0x05;
pub const PART_TYPE_FAT16_BIG: u8 = 0x06;

pub fn fdisk_read_entry(mbr: &[u8], index: usize) -> Option<MbrPartition> {
    if index >= 4 || mbr.len() < SECTOR_SIZE {
        return None;
    }
    if mbr[BOOT_SIG_OFFSET] != BOOT_SIG_0 || mbr[BOOT_SIG_OFFSET + 1] != BOOT_SIG_1 {
        return None;
    }
    let off = 446 + index * 16;
    Some(MbrPartition {
        bootable: mbr[off],
        part_type: mbr[off + 4],
        lba_start: u32::from_le_bytes([mbr[off + 8], mbr[off + 9], mbr[off + 10], mbr[off + 11]]),
        lba_count: u32::from_le_bytes([
            mbr[off + 12],
            mbr[off + 13],
            mbr[off + 14],
            mbr[off + 15],
        ]),
    })
}

pub fn fdisk_write_entry(mbr: &mut [u8], index: usize, p: &MbrPartition) -> bool {
    if index >= 4 || mbr.len() < SECTOR_SIZE {
        return false;
    }
    let off = 446 + index * 16;
    mbr[off] = p.bootable;
    mbr[off + 4] = p.part_type;
    mbr[off + 8..off + 12].copy_from_slice(&p.lba_start.to_le_bytes());
    mbr[off + 12..off + 16].copy_from_slice(&p.lba_count.to_le_bytes());
    mbr[BOOT_SIG_OFFSET] = BOOT_SIG_0;
    mbr[BOOT_SIG_OFFSET + 1] = BOOT_SIG_1;
    true
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChkdskReport {
    pub total_clusters: u32,
    pub free_clusters: u32,
    pub bad_clusters: u32,
    pub file_count: u32,
    pub dir_count: u32,
    pub lost_clusters: u32,
    pub cross_linked: u32,
}

/// Runs CHKDSK analysis over a FAT buffer + root directory buffer (no heap allocation).
pub fn chkdsk_analyze(fat_buf: &[u8], root_dir: &[u8], max_cluster: u16, is_fat12: bool) -> ChkdskReport {
    let mut visited = [0u8; 512]; // tracks clusters 0..4095 for cross-link/lost detection
    let mut file_count = 0u32;
    let mut dir_count = 0u32;
    let mut cross_linked = 0u32;

    let entry_count = root_dir.len() / DIR_ENTRY_SIZE;
    for i in 0..entry_count {
        let off = i * DIR_ENTRY_SIZE;
        let entry = match DirEntry::parse(&root_dir[off..off + DIR_ENTRY_SIZE]) {
            Some(e) => e,
            None => break,
        };
        if entry.is_end() {
            break;
        }
        if entry.is_deleted() || entry.is_volume_label() {
            continue;
        }
        if entry.is_dir() {
            dir_count += 1;
        } else {
            file_count += 1;
        }
        let mut cur = entry.first_cluster;
        let mut steps = 0usize;
        while cur >= 2 && cur <= max_cluster && steps < 4096 {
            let bit_idx = cur as usize;
            if bit_idx < visited.len() * 8 {
                let byte = bit_idx >> 3;
                let mask = 1u8 << (bit_idx & 7);
                if (visited[byte] & mask) != 0 {
                    cross_linked += 1;
                    break;
                }
                visited[byte] |= mask;
            }
            match fat::fat_get(fat_buf, cur, is_fat12) {
                Some(next) if next >= 2 && !fat::fat_is_eoc(next, is_fat12) && !fat::fat_is_bad(next, is_fat12) => {
                    cur = next;
                }
                _ => break,
            }
            steps += 1;
        }
    }

    let mut free_clusters = 0u32;
    let mut bad_clusters = 0u32;
    let mut lost_clusters = 0u32;
    for cl in 2..=max_cluster {
        let val = fat::fat_get(fat_buf, cl, is_fat12).unwrap_or(0);
        if val == 0 {
            free_clusters += 1;
        } else if fat::fat_is_bad(val, is_fat12) {
            bad_clusters += 1;
        } else {
            let bit_idx = cl as usize;
            if bit_idx < visited.len() * 8 {
                let byte = bit_idx >> 3;
                let mask = 1u8 << (bit_idx & 7);
                if (visited[byte] & mask) == 0 {
                    lost_clusters += 1;
                }
            }
        }
    }

    ChkdskReport {
        total_clusters: if max_cluster >= 2 { (max_cluster - 1) as u32 } else { 0 },
        free_clusters,
        bad_clusters,
        file_count,
        dir_count,
        lost_clusters,
        cross_linked,
    }
}

/// Sorts newline-delimited lines from `input` into `out` (matches `CMD/SORT/SORT.ASM`).
/// Supports `/R` (`reverse`) and `/+N` (`col_offset`, 0-based).
pub fn sort_lines(input: &[u8], out: &mut [u8], reverse: bool, col_offset: usize) -> usize {
    const MAX_LINES: usize = 256;
    let mut spans: [(usize, usize); MAX_LINES] = [(0, 0); MAX_LINES];
    let mut count = 0usize;

    let mut start = 0usize;
    for i in 0..input.len() {
        if input[i] == b'\n' {
            let end = if i > start && input[i - 1] == b'\r' {
                i - 1
            } else {
                i
            };
            if count < MAX_LINES {
                spans[count] = (start, end);
                count += 1;
            }
            start = i + 1;
        }
    }
    if start < input.len() && count < MAX_LINES {
        let mut end = input.len();
        if end > start && input[end - 1] == b'\r' {
            end -= 1;
        }
        spans[count] = (start, end);
        count += 1;
    }

    // Insertion sort (stable, no_std, zero allocation)
    let mut i = 1usize;
    while i < count {
        let key = spans[i];
        let mut j = i;
        while j > 0 {
            let prev = spans[j - 1];
            let a = slice_from_col(&input[prev.0..prev.1], col_offset);
            let b = slice_from_col(&input[key.0..key.1], col_offset);
            let ord = cmp_ascii_nocase(a, b);
            let swap = if reverse { ord < 0 } else { ord > 0 };
            if swap {
                spans[j] = prev;
                j -= 1;
            } else {
                break;
            }
        }
        spans[j] = key;
        i += 1;
    }

    let mut pos = 0usize;
    for k in 0..count {
        let (s, e) = spans[k];
        let line = &input[s..e];
        if pos + line.len() > out.len() {
            break;
        }
        out[pos..pos + line.len()].copy_from_slice(line);
        pos += line.len();
        if k + 1 < count && pos < out.len() {
            out[pos] = b'\n';
            pos += 1;
        }
    }
    pos
}

#[inline]
fn slice_from_col(s: &[u8], col: usize) -> &[u8] {
    if col >= s.len() {
        &[]
    } else {
        &s[col..]
    }
}

fn cmp_ascii_nocase(a: &[u8], b: &[u8]) -> i32 {
    let min_len = a.len().min(b.len());
    for i in 0..min_len {
        let ca = a[i].to_ascii_uppercase();
        let cb = b[i].to_ascii_uppercase();
        if ca != cb {
            return (ca as i32) - (cb as i32);
        }
    }
    (a.len() as i32) - (b.len() as i32)
}
