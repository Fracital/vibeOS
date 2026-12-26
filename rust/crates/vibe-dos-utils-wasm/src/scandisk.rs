//! SCANDISK / CHKDSK FAT chain integrity checker.
//! Grounded in `/home/dev/src/dos-6.0/cmd/chkdsk/chkfat.asm`
//! (`CHKMAP`, `ORPHAN`, `CROSSCHK`, `FINDCHAIN`).

use crate::defrag::{fat_get_entry, is_bad_entry, is_eof_entry};

pub const MAX_TRACKED_CLUSTERS: usize = 2048;

pub struct ScanResult {
    pub lost_chains: u32,
    pub cross_linked: u32,
    pub cycles: u32,
    pub bad_links: u32,
    pub bad_clusters: u32,
    pub orphan_clusters: u32,
}

impl ScanResult {
    pub const fn empty() -> Self {
        Self {
            lost_chains: 0,
            cross_linked: 0,
            cycles: 0,
            bad_links: 0,
            bad_clusters: 0,
            orphan_clusters: 0,
        }
    }
}

/// Check FAT12/FAT16 chains starting from `heads` (u16 LE array of start clusters).
/// Marks reachable clusters, detects cross-links, cycles, bad links, and lost/orphan chains.
/// Writes orphan chain head cluster numbers (u16 LE) into `out_orphans`.
pub fn scandisk_check_fat(
    fat: &[u8],
    num_clusters: u32,
    is_fat16: bool,
    heads_le: &[u8],
    seen: &mut [u8; MAX_TRACKED_CLUSTERS],
    out_orphans: &mut [u8],
) -> ScanResult {
    let mut res = ScanResult::empty();
    let count = (num_clusters as usize).min(MAX_TRACKED_CLUSTERS);
    let max_clus = count as u32 + 2;

    let mut i = 0usize;
    while i < count {
        seen[i] = 0;
        i += 1;
    }

    // Pass 1: walk every known directory head chain.
    let head_count = heads_le.len() / 2;
    let mut h = 0usize;
    while h < head_count {
        let start = (heads_le[h * 2] as u32) | ((heads_le[h * 2 + 1] as u32) << 8);
        let chain_tag = ((h % 200) + 1) as u8;
        let mut cur = start;
        let mut steps = 0usize;

        while cur >= 2 && cur < max_clus && steps <= count {
            let idx = (cur - 2) as usize;
            if seen[idx] != 0 {
                if seen[idx] == chain_tag {
                    res.cycles += 1;
                } else {
                    res.cross_linked += 1;
                }
                break;
            }
            seen[idx] = chain_tag;
            let next = fat_get_entry(fat, cur, is_fat16);
            if is_eof_entry(next, is_fat16) {
                break;
            }
            if next == 0 || next < 2 || next >= max_clus || is_bad_entry(next, is_fat16) {
                res.bad_links += 1;
                break;
            }
            cur = next;
            steps += 1;
        }
        h += 1;
    }

    // Pass 2: count bad clusters and identify unreferenced (orphan) allocated clusters.
    // Mark in-degree of unreferenced clusters so we can report true lost chain heads.
    let mut has_pred = [false; MAX_TRACKED_CLUSTERS];
    let mut c = 0usize;
    while c < count {
        let clus = c as u32 + 2;
        let val = fat_get_entry(fat, clus, is_fat16);
        if is_bad_entry(val, is_fat16) {
            res.bad_clusters += 1;
        } else if val != 0 && seen[c] == 0 {
            res.orphan_clusters += 1;
            if !is_eof_entry(val, is_fat16) && val >= 2 && val < max_clus {
                has_pred[(val - 2) as usize] = true;
            }
        }
        c += 1;
    }

    let mut out_pos = 0usize;
    let mut k = 0usize;
    while k < count {
        let clus = k as u32 + 2;
        let val = fat_get_entry(fat, clus, is_fat16);
        if val != 0 && !is_bad_entry(val, is_fat16) && seen[k] == 0 && !has_pred[k] {
            res.lost_chains += 1;
            if out_pos + 2 <= out_orphans.len() {
                out_orphans[out_pos] = (clus & 0xff) as u8;
                out_orphans[out_pos + 1] = ((clus >> 8) & 0xff) as u8;
                out_pos += 2;
            }
        }
        k += 1;
    }

    res
}
