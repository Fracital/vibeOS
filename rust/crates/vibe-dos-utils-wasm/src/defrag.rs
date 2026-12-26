//! DEFRAG FAT12/FAT16 cluster map analyzer and compaction planner.
//! Grounded in `/home/dev/src/dos-6.0/cmd/chkdsk/chkfat.asm` and `chkequ.inc`
//! (`BIG_FAT_THRESHOLD = 4086`).

pub const BIG_FAT_THRESHOLD: u32 = 4086;

pub const CLUSTER_FREE: u8 = 0;
pub const CLUSTER_USED_CONTIG: u8 = 1;
pub const CLUSTER_USED_FRAG: u8 = 2;
pub const CLUSTER_BAD: u8 = 3;
pub const CLUSTER_EOF: u8 = 4;

pub struct DefragStats {
    pub total_clusters: u32,
    pub free_clusters: u32,
    pub used_clusters: u32,
    pub bad_clusters: u32,
    pub fragmented_links: u32,
    pub frag_basis_points: u32, // 0..10000
}

impl DefragStats {
    pub const fn empty() -> Self {
        Self {
            total_clusters: 0,
            free_clusters: 0,
            used_clusters: 0,
            bad_clusters: 0,
            fragmented_links: 0,
            frag_basis_points: 0,
        }
    }
}

#[inline]
pub fn fat_get_entry(fat: &[u8], cluster: u32, is_fat16: bool) -> u32 {
    if is_fat16 {
        let off = (cluster as usize) * 2;
        if off + 1 >= fat.len() {
            return 0;
        }
        (fat[off] as u32) | ((fat[off + 1] as u32) << 8)
    } else {
        let off = (cluster as usize) + (cluster as usize) / 2;
        if off + 1 >= fat.len() {
            return 0;
        }
        let raw = (fat[off] as u32) | ((fat[off + 1] as u32) << 8);
        if (cluster & 1) != 0 {
            raw >> 4
        } else {
            raw & 0x0fff
        }
    }
}

#[inline]
pub fn is_bad_entry(val: u32, is_fat16: bool) -> bool {
    if is_fat16 {
        val == 0xfff7
    } else {
        val == 0x0ff7
    }
}

#[inline]
pub fn is_eof_entry(val: u32, is_fat16: bool) -> bool {
    if is_fat16 {
        val >= 0xfff8
    } else {
        val >= 0x0ff8
    }
}

/// Analyze FAT12 or FAT16 table starting at data cluster 2 up to `2 + num_clusters`.
/// Writes 1-byte cluster classification (`CLUSTER_*`) into `out_map` for each data cluster.
pub fn defrag_analyze(
    fat: &[u8],
    num_clusters: u32,
    is_fat16: bool,
    out_map: &mut [u8],
) -> DefragStats {
    let mut stats = DefragStats::empty();
    stats.total_clusters = num_clusters;
    let mut links = 0u32;

    let mut i = 0u32;
    while i < num_clusters {
        let clus = i + 2;
        let val = fat_get_entry(fat, clus, is_fat16);
        let state = if val == 0 {
            stats.free_clusters += 1;
            CLUSTER_FREE
        } else if is_bad_entry(val, is_fat16) {
            stats.bad_clusters += 1;
            CLUSTER_BAD
        } else if is_eof_entry(val, is_fat16) {
            stats.used_clusters += 1;
            CLUSTER_EOF
        } else {
            stats.used_clusters += 1;
            links += 1;
            if val == clus + 1 {
                CLUSTER_USED_CONTIG
            } else {
                stats.fragmented_links += 1;
                CLUSTER_USED_FRAG
            }
        };
        if (i as usize) < out_map.len() {
            out_map[i as usize] = state;
        }
        i += 1;
    }

    if links > 0 {
        stats.frag_basis_points = (stats.fragmented_links * 10000) / links;
    }
    stats
}

/// Greedy compaction planner: pairs high allocated clusters with low free slots.
/// Writes `(from_cluster: u16 LE, to_cluster: u16 LE)` 4-byte pairs into `out`.
/// Returns number of move pairs emitted.
pub fn defrag_plan_compact(
    fat: &[u8],
    num_clusters: u32,
    is_fat16: bool,
    out: &mut [u8],
) -> usize {
    if num_clusters == 0 {
        return 0;
    }
    let mut lo = 0u32;
    let mut hi = num_clusters - 1;
    let mut moves = 0usize;
    let mut o = 0usize;

    while lo < hi && o + 4 <= out.len() {
        let lo_val = fat_get_entry(fat, lo + 2, is_fat16);
        if lo_val != 0 {
            lo += 1;
            continue;
        }
        let hi_val = fat_get_entry(fat, hi + 2, is_fat16);
        if hi_val == 0 || is_bad_entry(hi_val, is_fat16) {
            hi -= 1;
            continue;
        }
        let from_clus = (hi + 2) as u16;
        let to_clus = (lo + 2) as u16;
        out[o] = (from_clus & 0xff) as u8;
        out[o + 1] = (from_clus >> 8) as u8;
        out[o + 2] = (to_clus & 0xff) as u8;
        out[o + 3] = (to_clus >> 8) as u8;
        o += 4;
        moves += 1;
        lo += 1;
        hi -= 1;
    }
    moves
}
