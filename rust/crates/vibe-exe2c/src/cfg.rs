//! x86-32 / x86-64 Control Flow Graph discovery using `iced-x86`.

use crate::pe_loader::{IatThunk, IatThunk64, LoadedPe, LoadedPe32};
use iced_x86::{Decoder, DecoderOptions, FlowControl, Instruction, Mnemonic, OpKind, Register};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// Parsed IDA oracle seeds (function entry points and indirect jump tables).
#[derive(Debug, Clone, Default)]
pub struct IdaCfgSeeds {
    pub entry_points: Vec<u64>,
    pub jump_tables: BTreeMap<u64, Vec<u64>>,
}

fn parse_u64_json(v: &Value) -> Option<u64> {
    match v {
        Value::Number(n) => n.as_u64(),
        Value::String(s) => {
            let trimmed = s.trim();
            if let Some(hex) = trimmed
                .strip_prefix("0x")
                .or_else(|| trimmed.strip_prefix("0X"))
            {
                u64::from_str_radix(hex, 16).ok()
            } else {
                trimmed
                    .parse::<u64>()
                    .ok()
                    .or_else(|| u64::from_str_radix(trimmed, 16).ok())
            }
        }
        _ => None,
    }
}

fn parse_u64_key(k: &str) -> Option<u64> {
    let trimmed = k.trim();
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        u64::from_str_radix(hex, 16).ok()
    } else {
        u64::from_str_radix(trimmed, 16)
            .ok()
            .or_else(|| trimmed.parse::<u64>().ok())
    }
}

/// Parse optional IDA jump-table and function boundary JSON into CFG seeds.
///
/// Accepted schema (all top-level keys optional):
/// - `functions` / `hot_pcs`: array of hex/integer VAs or objects containing `va` / `entry_va`
/// - `jump_tables`: either an array of `{ "branch_va" | "va" | "src_va": <va>, "targets": [<va>, ...] }`
///   or an object map `{ "<branch_va>": [<va>, ...] }`
pub fn seed_from_ida_json(json_str: &str) -> Result<IdaCfgSeeds, String> {
    let root: Value =
        serde_json::from_str(json_str).map_err(|e| format!("invalid IDA JSON: {}", e))?;
    let Some(obj) = root.as_object() else {
        return Err("IDA JSON root must be an object".to_string());
    };

    let mut seeds = IdaCfgSeeds::default();

    for key in ["functions", "hot_pcs", "entries"] {
        if let Some(Value::Array(arr)) = obj.get(key) {
            for item in arr {
                let va = parse_u64_json(item).or_else(|| {
                    item.as_object().and_then(|o| {
                        o.get("va")
                            .or_else(|| o.get("entry_va"))
                            .and_then(parse_u64_json)
                    })
                });
                if let Some(va) = va {
                    seeds.entry_points.push(va);
                }
            }
        }
    }

    if let Some(jt) = obj.get("jump_tables") {
        match jt {
            Value::Array(arr) => {
                for item in arr {
                    let Some(entry) = item.as_object() else {
                        continue;
                    };
                    let src_va = entry
                        .get("branch_va")
                        .or_else(|| entry.get("va"))
                        .or_else(|| entry.get("src_va"))
                        .and_then(parse_u64_json);
                    let Some(src_va) = src_va else {
                        continue;
                    };
                    if let Some(Value::Array(targets)) = entry.get("targets") {
                        let slot = seeds.jump_tables.entry(src_va).or_default();
                        for t in targets {
                            if let Some(tva) = parse_u64_json(t) {
                                slot.push(tva);
                            }
                        }
                    }
                }
            }
            Value::Object(map) => {
                for (k, v) in map {
                    let Some(src_va) = parse_u64_key(k) else {
                        continue;
                    };
                    if let Value::Array(targets) = v {
                        let slot = seeds.jump_tables.entry(src_va).or_default();
                        for t in targets {
                            if let Some(tva) = parse_u64_json(t) {
                                slot.push(tva);
                            }
                        }
                    }
                }
            }
            _ => {
                return Err("IDA JSON 'jump_tables' must be an array or object".to_string());
            }
        }
    }

    Ok(seeds)
}

#[derive(Debug, Clone)]
pub struct CfgOptions64 {
    pub entry_va: u64,
    pub hot_pcs: Vec<u64>,
    pub jump_tables: BTreeMap<u64, Vec<u64>>,
    pub max_funcs: usize,
    pub max_insns: usize,
    pub max_blocks_per_func: usize,
}

impl Default for CfgOptions64 {
    fn default() -> Self {
        Self {
            entry_va: 0,
            hot_pcs: Vec::new(),
            jump_tables: BTreeMap::new(),
            max_funcs: 256,
            max_insns: 100_000,
            max_blocks_per_func: 1024,
        }
    }
}

impl CfgOptions64 {
    pub fn apply_ida_seeds(&mut self, seeds: &IdaCfgSeeds) {
        self.hot_pcs.extend(seeds.entry_points.iter().copied());
        for (&src, targets) in &seeds.jump_tables {
            self.jump_tables
                .entry(src)
                .or_default()
                .extend(targets.iter().copied());
        }
    }

    pub fn seed_from_ida_json(&mut self, json_str: &str) -> Result<usize, String> {
        let seeds = seed_from_ida_json(json_str)?;
        let count = seeds.entry_points.len() + seeds.jump_tables.len();
        self.apply_ida_seeds(&seeds);
        Ok(count)
    }
}

#[derive(Debug, Clone)]
pub struct LiftedInsn64 {
    pub va: u64,
    pub insn: Instruction,
    /// When the instruction is an IAT call/jmp (`FF 15 [iat]` / `FF 25 [iat]` or RIP-relative),
    /// or a direct jump to a one-instruction IAT stub, this holds its resolved thunk ID.
    pub iat_thunk: Option<u32>,
    /// Direct CALL target VA when discovered as a lifted function.
    pub direct_call_target: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct BasicBlock64 {
    pub start_va: u64,
    pub insns: Vec<LiftedInsn64>,
    pub fallthrough_va: Option<u64>,
    pub branch_target_va: Option<u64>,
    pub indirect_targets: Vec<u64>,
}

#[derive(Debug, Clone)]
pub struct LiftedFunction64 {
    pub entry_va: u64,
    pub blocks: BTreeMap<u64, BasicBlock64>,
    pub internal_labels: BTreeSet<u64>,
}

#[derive(Debug, Clone)]
pub struct ProgramCfg64 {
    pub machine: u16,
    pub entry_va: u64,
    pub functions: BTreeMap<u64, LiftedFunction64>,
    pub used_thunks: BTreeMap<u32, IatThunk64>,
    pub total_insns: usize,
    pub total_blocks: usize,
    pub truncated_by_limit: bool,
}

/// Alias exposing the architecture-neutral CFG result struct.
pub type CfgResult = ProgramCfg64;

/// Legacy PE32-only options kept for compatibility with `main.rs` and `lib.rs`.
#[derive(Debug, Clone)]
pub struct CfgOptions {
    pub entry_va: u32,
    pub hot_pcs: Vec<u32>,
    pub max_funcs: usize,
    pub max_insns: usize,
    pub max_blocks_per_func: usize,
}

impl Default for CfgOptions {
    fn default() -> Self {
        Self {
            entry_va: 0,
            hot_pcs: Vec::new(),
            max_funcs: 256,
            max_insns: 100_000,
            max_blocks_per_func: 1024,
        }
    }
}

#[derive(Debug, Clone)]
pub struct LiftedInsn {
    pub va: u32,
    pub insn: Instruction,
    /// When the instruction is an IAT call/jmp (`FF 15 [iat]` or `FF 25 [iat]`),
    /// or a direct jump to a one-instruction IAT stub, this holds its resolved thunk ID.
    pub iat_thunk: Option<u32>,
    /// True if this instruction is a direct CALL whose target was discovered as a lifted function.
    pub direct_call_target: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct BasicBlock {
    pub start_va: u32,
    pub insns: Vec<LiftedInsn>,
    pub fallthrough_va: Option<u32>,
    pub branch_target_va: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct LiftedFunction {
    pub entry_va: u32,
    pub blocks: BTreeMap<u32, BasicBlock>,
    pub internal_labels: BTreeSet<u32>,
}

#[derive(Debug, Clone)]
pub struct ProgramCfg {
    pub entry_va: u32,
    pub functions: BTreeMap<u32, LiftedFunction>,
    pub used_thunks: BTreeMap<u32, IatThunk>,
    pub total_insns: usize,
    pub total_blocks: usize,
    pub truncated_by_limit: bool,
}

fn check_iat_indirect_mem(pe: &LoadedPe, insn: &Instruction) -> Option<IatThunk64> {
    if insn.op_count() == 1 && insn.op0_kind() == OpKind::Memory {
        let target_slot = if insn.memory_base() == Register::None
            && insn.memory_index() == Register::None
        {
            // x86-32 absolute `[disp32]` IAT thunk (FF 15 / FF 25)
            Some(insn.memory_displacement64())
        } else if insn.memory_base() == Register::RIP && insn.memory_index() == Register::None {
            // x86-64 RIP-relative `[rip + disp32]` IAT thunk (FF 15 / FF 25)
            Some(insn.memory_displacement64())
        } else {
            None
        };

        if let Some(slot) = target_slot {
            if let Some(thunk) = pe.lookup_iat(slot) {
                return Some(thunk.clone());
            }
        }
    }
    None
}

/// Follows a single `JMP [iat]` stub at `va` to resolve thin import thunks (`E8 -> FF 25 [iat]`).
fn peek_iat_jmp_stub(pe: &LoadedPe, va: u64) -> Option<IatThunk64> {
    let bytes = pe.read_slice_va(va, 16)?;
    let bitness = pe.bitness();
    let mut decoder = Decoder::with_ip(bitness, bytes, va, DecoderOptions::NONE);
    let insn = decoder.decode();
    if insn.is_invalid() {
        return None;
    }
    if insn.mnemonic() == Mnemonic::Jmp {
        return check_iat_indirect_mem(pe, &insn);
    }
    None
}

/// Discover CFG for both PE32 (x86-32) and PE32+ (x86-64) images with optional jump-table seeds.
pub fn discover_cfg_64(pe: &LoadedPe, opts: &CfgOptions64) -> ProgramCfg64 {
    let bitness = pe.bitness();
    let entry_va = if opts.entry_va != 0 {
        opts.entry_va
    } else {
        pe.entry_va
    };

    let mut func_queue: VecDeque<u64> = VecDeque::new();
    let mut discovered_funcs: BTreeSet<u64> = BTreeSet::new();
    let mut functions: BTreeMap<u64, LiftedFunction64> = BTreeMap::new();
    let mut used_thunks: BTreeMap<u32, IatThunk64> = BTreeMap::new();

    let mut total_insns = 0usize;
    let mut total_blocks = 0usize;
    let mut truncated_by_limit = false;

    let enqueue_func = |va: u64,
                        q: &mut VecDeque<u64>,
                        seen: &mut BTreeSet<u64>,
                        max_funcs: usize,
                        truncated: &mut bool| {
        if !pe.is_exec_va(va) {
            return false;
        }
        if seen.contains(&va) {
            return true;
        }
        if seen.len() >= max_funcs {
            *truncated = true;
            return false;
        }
        seen.insert(va);
        q.push_back(va);
        true
    };

    enqueue_func(
        entry_va,
        &mut func_queue,
        &mut discovered_funcs,
        opts.max_funcs,
        &mut truncated_by_limit,
    );
    for &pc in &opts.hot_pcs {
        enqueue_func(
            pc,
            &mut func_queue,
            &mut discovered_funcs,
            opts.max_funcs,
            &mut truncated_by_limit,
        );
    }

    while let Some(func_va) = func_queue.pop_front() {
        if total_insns >= opts.max_insns {
            truncated_by_limit = true;
            break;
        }

        let mut block_queue: VecDeque<u64> = VecDeque::new();
        let mut block_starts: BTreeSet<u64> = BTreeSet::new();
        let mut blocks: BTreeMap<u64, BasicBlock64> = BTreeMap::new();

        block_starts.insert(func_va);
        block_queue.push_back(func_va);

        // First pass: decode blocks starting from branch targets inside this function.
        // Note: a jump might land in the middle of an already-decoded block; we split it afterwards.
        while let Some(bb_va) = block_queue.pop_front() {
            if blocks.contains_key(&bb_va) {
                continue;
            }
            if blocks.len() >= opts.max_blocks_per_func || total_insns >= opts.max_insns {
                truncated_by_limit = true;
                break;
            }
            if !pe.is_exec_va(bb_va) {
                continue;
            }

            let mut cur_va = bb_va;
            let mut insns = Vec::new();
            let mut fallthrough_va = None;
            let mut branch_target_va = None;
            let mut indirect_targets = Vec::new();

            for _ in 0..512 {
                if total_insns >= opts.max_insns {
                    truncated_by_limit = true;
                    break;
                }
                let Some(slice) = pe.read_slice_va(cur_va, 15) else {
                    break;
                };
                if slice.is_empty() {
                    break;
                }
                let mut decoder = Decoder::with_ip(bitness, slice, cur_va, DecoderOptions::NONE);
                let insn = decoder.decode();
                if insn.is_invalid() {
                    break;
                }
                let next_va = insn.next_ip();
                total_insns += 1;

                let mut iat_thunk = None;
                let mut direct_call_target = None;
                let mut stop_block = false;

                match insn.flow_control() {
                    FlowControl::Next => {
                        // Stop before another already-known block start to keep CFG clean.
                        if insn.mnemonic() == Mnemonic::Int3
                            || insn.mnemonic() == Mnemonic::Ud2
                            || insn.mnemonic() == Mnemonic::Hlt
                        {
                            stop_block = true;
                        } else if block_starts.contains(&next_va) {
                            fallthrough_va = Some(next_va);
                            stop_block = true;
                        }
                    }
                    FlowControl::UnconditionalBranch => {
                        stop_block = true;
                        if insn.op_count() == 1
                            && matches!(
                                insn.op0_kind(),
                                OpKind::NearBranch16 | OpKind::NearBranch32 | OpKind::NearBranch64
                            )
                        {
                            let target = insn.near_branch_target();
                            if let Some(thunk) = peek_iat_jmp_stub(pe, target) {
                                iat_thunk = Some(thunk.thunk_id);
                                used_thunks.entry(thunk.thunk_id).or_insert(thunk);
                            } else if pe.is_exec_va(target) {
                                branch_target_va = Some(target);
                                if block_starts.insert(target) {
                                    block_queue.push_back(target);
                                }
                            }
                        } else if let Some(thunk) = check_iat_indirect_mem(pe, &insn) {
                            iat_thunk = Some(thunk.thunk_id);
                            used_thunks.entry(thunk.thunk_id).or_insert(thunk);
                        }
                    }
                    FlowControl::IndirectBranch => {
                        stop_block = true;
                        if let Some(thunk) = check_iat_indirect_mem(pe, &insn) {
                            iat_thunk = Some(thunk.thunk_id);
                            used_thunks.entry(thunk.thunk_id).or_insert(thunk);
                        } else if let Some(targets) = opts.jump_tables.get(&cur_va) {
                            for &t in targets {
                                if pe.is_exec_va(t) {
                                    indirect_targets.push(t);
                                    if block_starts.insert(t) {
                                        block_queue.push_back(t);
                                    }
                                }
                            }
                        }
                    }
                    FlowControl::ConditionalBranch => {
                        stop_block = true;
                        if insn.op_count() == 1
                            && matches!(
                                insn.op0_kind(),
                                OpKind::NearBranch16 | OpKind::NearBranch32 | OpKind::NearBranch64
                            )
                        {
                            let target = insn.near_branch_target();
                            if pe.is_exec_va(target) {
                                branch_target_va = Some(target);
                                if block_starts.insert(target) {
                                    block_queue.push_back(target);
                                }
                            }
                        }
                        if pe.is_exec_va(next_va) {
                            fallthrough_va = Some(next_va);
                            if block_starts.insert(next_va) {
                                block_queue.push_back(next_va);
                            }
                        }
                    }
                    FlowControl::Call => {
                        if insn.op_count() == 1
                            && matches!(
                                insn.op0_kind(),
                                OpKind::NearBranch16 | OpKind::NearBranch32 | OpKind::NearBranch64
                            )
                        {
                            let target = insn.near_branch_target();
                            if let Some(thunk) = peek_iat_jmp_stub(pe, target) {
                                iat_thunk = Some(thunk.thunk_id);
                                used_thunks.entry(thunk.thunk_id).or_insert(thunk);
                            } else if pe.is_exec_va(target) {
                                if enqueue_func(
                                    target,
                                    &mut func_queue,
                                    &mut discovered_funcs,
                                    opts.max_funcs,
                                    &mut truncated_by_limit,
                                ) {
                                    direct_call_target = Some(target);
                                }
                            }
                        }
                        // Call returns to next instruction unless block already exists there.
                        if block_starts.contains(&next_va) {
                            fallthrough_va = Some(next_va);
                            stop_block = true;
                        }
                    }
                    FlowControl::IndirectCall => {
                        if let Some(thunk) = check_iat_indirect_mem(pe, &insn) {
                            iat_thunk = Some(thunk.thunk_id);
                            used_thunks.entry(thunk.thunk_id).or_insert(thunk);
                        }
                        if block_starts.contains(&next_va) {
                            fallthrough_va = Some(next_va);
                            stop_block = true;
                        }
                    }
                    FlowControl::Return
                    | FlowControl::Interrupt
                    | FlowControl::XbeginXabortXend
                    | FlowControl::Exception => {
                        stop_block = true;
                    }
                }

                insns.push(LiftedInsn64 {
                    va: cur_va,
                    insn,
                    iat_thunk,
                    direct_call_target,
                });

                cur_va = next_va;
                if stop_block {
                    break;
                }
            }

            if !insns.is_empty() {
                blocks.insert(
                    bb_va,
                    BasicBlock64 {
                        start_va: bb_va,
                        insns,
                        fallthrough_va,
                        branch_target_va,
                        indirect_targets,
                    },
                );
            }
        }

        // Split any basic block that contains another block start VA inside its body.
        split_overlapping_blocks_64(&mut blocks, &block_starts);

        // Rebuild internal_labels set from all branch/fallthrough/jump-table targets inside this function.
        let mut internal_labels = BTreeSet::new();
        for bb in blocks.values() {
            if let Some(t) = bb.branch_target_va {
                if blocks.contains_key(&t) {
                    internal_labels.insert(t);
                }
            }
            if let Some(f) = bb.fallthrough_va {
                if blocks.contains_key(&f) {
                    internal_labels.insert(f);
                }
            }
            for &t in &bb.indirect_targets {
                if blocks.contains_key(&t) {
                    internal_labels.insert(t);
                }
            }
        }

        total_blocks += blocks.len();
        functions.insert(
            func_va,
            LiftedFunction64 {
                entry_va: func_va,
                blocks,
                internal_labels,
            },
        );
    }

    // Remove any `direct_call_target` pointing to a function that failed to decode any blocks.
    let valid_funcs: BTreeSet<u64> = functions
        .iter()
        .filter(|(_, f)| !f.blocks.is_empty())
        .map(|(&va, _)| va)
        .collect();
    for f in functions.values_mut() {
        for bb in f.blocks.values_mut() {
            for li in &mut bb.insns {
                if let Some(t) = li.direct_call_target {
                    if !valid_funcs.contains(&t) {
                        li.direct_call_target = None;
                    }
                }
            }
        }
    }

    ProgramCfg64 {
        machine: pe.machine,
        entry_va,
        functions,
        used_thunks,
        total_insns,
        total_blocks,
        truncated_by_limit,
    }
}

/// Convert an architecture-neutral `ProgramCfg64` into the legacy PE32 `ProgramCfg`.
pub fn cfg64_to_cfg32(cfg64: ProgramCfg64) -> ProgramCfg {
    let mut functions = BTreeMap::new();
    for (fva, f64) in cfg64.functions {
        let mut blocks = BTreeMap::new();
        for (bva, bb64) in f64.blocks {
            let insns = bb64
                .insns
                .into_iter()
                .map(|li| LiftedInsn {
                    va: li.va as u32,
                    insn: li.insn,
                    iat_thunk: li.iat_thunk,
                    direct_call_target: li.direct_call_target.map(|v| v as u32),
                })
                .collect();
            blocks.insert(
                bva as u32,
                BasicBlock {
                    start_va: bb64.start_va as u32,
                    insns,
                    fallthrough_va: bb64.fallthrough_va.map(|v| v as u32),
                    branch_target_va: bb64.branch_target_va.map(|v| v as u32),
                },
            );
        }
        let internal_labels = f64.internal_labels.into_iter().map(|v| v as u32).collect();
        functions.insert(
            fva as u32,
            LiftedFunction {
                entry_va: f64.entry_va as u32,
                blocks,
                internal_labels,
            },
        );
    }

    let used_thunks = cfg64
        .used_thunks
        .into_iter()
        .map(|(id, t)| {
            (
                id,
                IatThunk {
                    thunk_id: t.thunk_id,
                    iat_va: t.iat_va as u32,
                    dll: t.dll,
                    name: t.name,
                    ordinal: t.ordinal,
                    delay_load: t.delay_load,
                },
            )
        })
        .collect();

    ProgramCfg {
        entry_va: cfg64.entry_va as u32,
        functions,
        used_thunks,
        total_insns: cfg64.total_insns,
        total_blocks: cfg64.total_blocks,
        truncated_by_limit: cfg64.truncated_by_limit,
    }
}

/// Legacy PE32-only CFG discovery wrapper delegating to `discover_cfg_64`.
pub fn discover_cfg(pe: &LoadedPe32, opts: &CfgOptions) -> ProgramCfg {
    let pe64 = pe.to_loaded_pe();
    let opts64 = CfgOptions64 {
        entry_va: opts.entry_va as u64,
        hot_pcs: opts.hot_pcs.iter().map(|&pc| pc as u64).collect(),
        jump_tables: BTreeMap::new(),
        max_funcs: opts.max_funcs,
        max_insns: opts.max_insns,
        max_blocks_per_func: opts.max_blocks_per_func,
    };
    cfg64_to_cfg32(discover_cfg_64(&pe64, &opts64))
}

fn split_overlapping_blocks_64(blocks: &mut BTreeMap<u64, BasicBlock64>, starts: &BTreeSet<u64>) {
    let mut to_replace: Vec<(u64, BasicBlock64)> = Vec::new();
    let mut to_insert: Vec<(u64, BasicBlock64)> = Vec::new();

    for (&start_va, bb) in blocks.iter() {
        if bb.insns.len() <= 1 {
            continue;
        }
        let split_indices: Vec<usize> = bb
            .insns
            .iter()
            .enumerate()
            .skip(1)
            .filter(|(_, li)| starts.contains(&li.va))
            .map(|(idx, _)| idx)
            .collect();
        if split_indices.is_empty() {
            continue;
        }

        let mut seg_start_idx = 0usize;
        for (pos, &split_idx) in split_indices.iter().enumerate() {
            let seg_va = bb.insns[seg_start_idx].va;
            let next_va = bb.insns[split_idx].va;
            let seg_insns = bb.insns[seg_start_idx..split_idx].to_vec();
            let seg_block = BasicBlock64 {
                start_va: seg_va,
                insns: seg_insns,
                fallthrough_va: Some(next_va),
                branch_target_va: None,
                indirect_targets: Vec::new(),
            };
            if pos == 0 {
                to_replace.push((start_va, seg_block));
            } else if !blocks.contains_key(&seg_va) {
                to_insert.push((seg_va, seg_block));
            }
            seg_start_idx = split_idx;
        }

        let tail_va = bb.insns[seg_start_idx].va;
        if !blocks.contains_key(&tail_va) {
            to_insert.push((
                tail_va,
                BasicBlock64 {
                    start_va: tail_va,
                    insns: bb.insns[seg_start_idx..].to_vec(),
                    fallthrough_va: bb.fallthrough_va,
                    branch_target_va: bb.branch_target_va,
                    indirect_targets: bb.indirect_targets.clone(),
                },
            ));
        }
    }

    for (va, bb) in to_replace {
        blocks.insert(va, bb);
    }
    for (va, bb) in to_insert {
        blocks.entry(va).or_insert(bb);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pe_loader::ExecSection;
    use vibe_pe::pe::machine;

    fn make_pe64(code: &[u8], iat_entries: &[(u64, &str, &str)]) -> LoadedPe {
        let image_base = 0x0000_0001_4000_0000u64;
        let mut data = vec![0u8; 0x1000];
        data[..code.len()].copy_from_slice(code);

        let mut iat_by_va = BTreeMap::new();
        let mut thunks = Vec::new();
        for (idx, &(iat_va, dll, name)) in iat_entries.iter().enumerate() {
            let thunk = IatThunk64 {
                thunk_id: (idx + 1) as u32,
                iat_va,
                dll: dll.to_string(),
                name: name.to_string(),
                ordinal: None,
                delay_load: false,
            };
            iat_by_va.insert(iat_va, thunk.clone());
            thunks.push(thunk);
        }

        LoadedPe {
            path: "test64.exe".to_string(),
            data,
            machine: machine::AMD64,
            is_pe32_plus: true,
            image_base,
            size_of_image: 0x3000,
            entry_rva: 0x1000,
            entry_va: image_base + 0x1000,
            sections: vec![ExecSection {
                name: ".text".to_string(),
                rva_start: 0x1000,
                rva_end: 0x2000,
                raw_offset: 0,
                raw_size: 0x1000,
                executable: true,
            }],
            iat_by_va,
            thunks,
            exports: Vec::new(),
        }
    }

    #[test]
    fn resolves_x64_rip_relative_iat_call_and_jmp() {
        let iat_call_va = 0x0000_0001_4000_2000u64;
        let iat_jmp_va = 0x0000_0001_4000_2008u64;
        // At 0x140001000:
        //   FF 15 FA 0F 00 00  -> call [rip + 0x0ffa] = call [0x140002000] (next_ip = 0x140001006)
        //   FF 25 FC 0F 00 00  -> jmp  [rip + 0x0ffc] = jmp  [0x140002008] (next_ip = 0x14000100c)
        let code: [u8; 12] = [
            0xff, 0x15, 0xfa, 0x0f, 0x00, 0x00, 0xff, 0x25, 0xfc, 0x0f, 0x00, 0x00,
        ];
        let pe = make_pe64(
            &code,
            &[
                (iat_call_va, "kernel32.dll", "GetCurrentProcessId"),
                (iat_jmp_va, "kernel32.dll", "ExitProcess"),
            ],
        );

        let cfg = discover_cfg_64(&pe, &CfgOptions64::default());
        assert_eq!(cfg.machine, machine::AMD64);
        assert_eq!(cfg.used_thunks.len(), 2);
        assert!(cfg.used_thunks.contains_key(&1));
        assert!(cfg.used_thunks.contains_key(&2));
        assert!(!cfg.truncated_by_limit);

        let func = cfg.functions.get(&pe.entry_va).expect("entry fn");
        let bb = func.blocks.get(&pe.entry_va).expect("entry bb");
        assert_eq!(bb.insns[0].iat_thunk, Some(1));
        assert_eq!(bb.insns[1].iat_thunk, Some(2));
    }

    #[test]
    fn seeds_jump_table_targets_from_ida_json_and_tracks_truncation() {
        // At 0x140001000:
        //   FF E0  -> jmp rax (indirect branch)
        //   B8 01 00 00 00 C3 -> mov eax, 1; ret  (at 0x140001002)
        //   B8 02 00 00 00 C3 -> mov eax, 2; ret  (at 0x140001008)
        let code: [u8; 14] = [
            0xff, 0xe0, 0xb8, 0x01, 0x00, 0x00, 0x00, 0xc3, 0xb8, 0x02, 0x00, 0x00, 0x00, 0xc3,
        ];
        let pe = make_pe64(&code, &[]);

        let ida_json = r#"{
            "jump_tables": [
                {
                    "branch_va": "0x140001000",
                    "targets": ["0x140001002", "0x140001008"]
                }
            ]
        }"#;
        let mut opts = CfgOptions64::default();
        let seeded = opts.seed_from_ida_json(ida_json).expect("valid ida json");
        assert_eq!(seeded, 1);

        let cfg = discover_cfg_64(&pe, &opts);
        let func = cfg.functions.get(&pe.entry_va).expect("entry fn");
        assert_eq!(func.blocks.len(), 3);
        assert!(func.blocks.contains_key(&0x140001002));
        assert!(func.blocks.contains_key(&0x140001008));
        assert!(func.internal_labels.contains(&0x140001002));
        assert!(func.internal_labels.contains(&0x140001008));
        assert!(!cfg.truncated_by_limit);

        let mut tight = CfgOptions64::default();
        tight.max_insns = 2;
        tight.seed_from_ida_json(ida_json).unwrap();
        let truncated = discover_cfg_64(&pe, &tight);
        assert!(truncated.truncated_by_limit);
    }

    #[test]
    fn splits_all_interior_start_vas_in_overlapping_block() {
        // 5 single-byte NOPs at 0x1000..0x1004, followed by RET at 0x1005.
        let code: [u8; 6] = [0x90, 0x90, 0x90, 0x90, 0x90, 0xc3];
        let base = 0x140001000u64;
        let mut decoder = Decoder::with_ip(64, &code, base, DecoderOptions::NONE);
        let mut insns = Vec::new();
        while decoder.can_decode() {
            let insn = decoder.decode();
            insns.push(LiftedInsn64 {
                va: insn.ip(),
                insn,
                iat_thunk: None,
                direct_call_target: None,
            });
        }
        assert_eq!(insns.len(), 6);

        let mut blocks = BTreeMap::new();
        blocks.insert(
            base,
            BasicBlock64 {
                start_va: base,
                insns,
                fallthrough_va: Some(base + 6),
                branch_target_va: None,
                indirect_targets: Vec::new(),
            },
        );
        // Two interior start VAs: base + 2 and base + 4.
        let mut starts = BTreeSet::new();
        starts.insert(base);
        starts.insert(base + 2);
        starts.insert(base + 4);

        split_overlapping_blocks_64(&mut blocks, &starts);

        assert_eq!(blocks.len(), 3);
        let b0 = blocks.get(&base).expect("head block");
        assert_eq!(b0.insns.len(), 2);
        assert_eq!(b0.fallthrough_va, Some(base + 2));

        let b1 = blocks.get(&(base + 2)).expect("middle block");
        assert_eq!(b1.insns.len(), 2);
        assert_eq!(b1.fallthrough_va, Some(base + 4));

        let b2 = blocks.get(&(base + 4)).expect("tail block");
        assert_eq!(b2.insns.len(), 2);
        assert_eq!(b2.fallthrough_va, Some(base + 6));
    }
}
