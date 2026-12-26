//! MEM / MEMMAKER upper-memory optimizer for MS-DOS 6.00.
//! Places TSR/device drivers into UMB regions using descending best-fit bin packing
//! to maximize free conventional memory (<640 KiB).

pub const MAX_REGIONS: usize = 8;
pub const MAX_MODULES: usize = 32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UmbRegion {
    pub start_para: u16,
    pub free_paras: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PlacementResult {
    pub loaded_high_count: u16,
    pub loaded_high_paras: u32,
    pub conv_used_paras: u32,
    pub conv_free_paras: u32,
}

/// Optimizes module placement into UMB regions (sizes in paragraphs).
/// `conv_total_paras` is total available conventional memory before loading these modules.
pub fn optimize_umb_layout(
    conv_total_paras: u32,
    regions_in: &[u16],
    module_sizes_in: &[u16],
    out_assignments: &mut [i8],
) -> PlacementResult {
    let reg_cnt = regions_in.len().min(MAX_REGIONS);
    let mod_cnt = module_sizes_in.len().min(MAX_MODULES);

    let mut reg_free = [0u16; MAX_REGIONS];
    for i in 0..reg_cnt {
        reg_free[i] = regions_in[i];
    }

    // Sort module indices by size descending (First-Fit Decreasing / Best-Fit Decreasing)
    let mut order = [0usize; MAX_MODULES];
    for i in 0..mod_cnt {
        order[i] = i;
        if i < out_assignments.len() {
            out_assignments[i] = -1; // -1 = conventional
        }
    }
    let mut i = 1usize;
    while i < mod_cnt {
        let key = order[i];
        let mut j = i;
        while j > 0 && module_sizes_in[order[j - 1]] < module_sizes_in[key] {
            order[j] = order[j - 1];
            j -= 1;
        }
        order[j] = key;
        i += 1;
    }

    let mut loaded_high_count = 0u16;
    let mut loaded_high_paras = 0u32;
    let mut conv_used_paras = 0u32;

    for idx_pos in 0..mod_cnt {
        let m_idx = order[idx_pos];
        let sz = module_sizes_in[m_idx];
        let mut best_reg: Option<usize> = None;
        for r in 0..reg_cnt {
            if reg_free[r] >= sz {
                match best_reg {
                    None => best_reg = Some(r),
                    Some(prev) => {
                        if reg_free[r] < reg_free[prev] {
                            best_reg = Some(r);
                        }
                    }
                }
            }
        }
        if let Some(r) = best_reg {
            reg_free[r] -= sz;
            if m_idx < out_assignments.len() {
                out_assignments[m_idx] = r as i8;
            }
            loaded_high_count += 1;
            loaded_high_paras += sz as u32;
        } else {
            conv_used_paras += sz as u32;
        }
    }

    PlacementResult {
        loaded_high_count,
        loaded_high_paras,
        conv_used_paras,
        conv_free_paras: conv_total_paras.saturating_sub(conv_used_paras),
    }
}
