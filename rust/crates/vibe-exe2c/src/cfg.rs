//! x86-32 Control Flow Graph discovery using `iced-x86`.

use crate::pe_loader::{IatThunk, LoadedPe32};
use iced_x86::{Decoder, DecoderOptions, FlowControl, Instruction, Mnemonic, OpKind};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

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

fn check_iat_indirect_mem(pe: &LoadedPe32, insn: &Instruction) -> Option<IatThunk> {
    if insn.op_count() == 1 && insn.op0_kind() == OpKind::Memory {
        // `[disp32]` with no base and no index register (x86-32 FF 15 / FF 25 IAT thunk)
        if insn.memory_base() == iced_x86::Register::None
            && insn.memory_index() == iced_x86::Register::None
        {
            let target_slot = insn.memory_displacement32();
            if let Some(thunk) = pe.lookup_iat(target_slot) {
                return Some(thunk.clone());
            }
        }
    }
    None
}

/// Follows a single `JMP [iat]` stub at `va` to resolve thin import thunks (`E8 -> FF 25 [iat]`).
fn peek_iat_jmp_stub(pe: &LoadedPe32, va: u32) -> Option<IatThunk> {
    let bytes = pe.read_slice_va(va, 16)?;
    let mut decoder = Decoder::with_ip(32, bytes, va as u64, DecoderOptions::NONE);
    let insn = decoder.decode();
    if insn.is_invalid() {
        return None;
    }
    if insn.mnemonic() == Mnemonic::Jmp {
        return check_iat_indirect_mem(pe, &insn);
    }
    None
}

pub fn discover_cfg(pe: &LoadedPe32, opts: &CfgOptions) -> ProgramCfg {
    let entry_va = if opts.entry_va != 0 {
        opts.entry_va
    } else {
        pe.entry_va
    };

    let mut func_queue: VecDeque<u32> = VecDeque::new();
    let mut discovered_funcs: BTreeSet<u32> = BTreeSet::new();
    let mut functions: BTreeMap<u32, LiftedFunction> = BTreeMap::new();
    let mut used_thunks: BTreeMap<u32, IatThunk> = BTreeMap::new();

    let mut total_insns = 0usize;
    let mut total_blocks = 0usize;
    let mut truncated_by_limit = false;

    let enqueue_func = |va: u32,
                        q: &mut VecDeque<u32>,
                        seen: &mut BTreeSet<u32>,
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

        let mut block_queue: VecDeque<u32> = VecDeque::new();
        let mut block_starts: BTreeSet<u32> = BTreeSet::new();
        let mut blocks: BTreeMap<u32, BasicBlock> = BTreeMap::new();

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
                let mut decoder = Decoder::with_ip(32, slice, cur_va as u64, DecoderOptions::NONE);
                let insn = decoder.decode();
                if insn.is_invalid() {
                    break;
                }
                let next_va = insn.next_ip32();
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
                            let target = insn.near_branch32();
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
                            let target = insn.near_branch32();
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
                            let target = insn.near_branch32();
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

                insns.push(LiftedInsn {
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
                    BasicBlock {
                        start_va: bb_va,
                        insns,
                        fallthrough_va,
                        branch_target_va,
                    },
                );
            }
        }

        // Split any basic block that contains another block start VA inside its body.
        split_overlapping_blocks(&mut blocks, &block_starts);

        // Rebuild internal_labels set from all branch/fallthrough targets inside this function.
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
        }

        total_blocks += blocks.len();
        functions.insert(
            func_va,
            LiftedFunction {
                entry_va: func_va,
                blocks,
                internal_labels,
            },
        );
    }

    // Remove any `direct_call_target` pointing to a function that failed to decode any blocks.
    let valid_funcs: BTreeSet<u32> = functions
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

    ProgramCfg {
        entry_va,
        functions,
        used_thunks,
        total_insns,
        total_blocks,
        truncated_by_limit,
    }
}

fn split_overlapping_blocks(blocks: &mut BTreeMap<u32, BasicBlock>, starts: &BTreeSet<u32>) {
    let mut to_replace: Vec<(u32, BasicBlock)> = Vec::new();
    for (&start_va, bb) in blocks.iter() {
        if bb.insns.len() <= 1 {
            continue;
        }
        let split_pos = bb
            .insns
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, li)| starts.contains(&li.va))
            .map(|(idx, _)| idx);
        if let Some(idx) = split_pos {
            let next_va = bb.insns[idx].va;
            let mut head_insns = bb.insns.clone();
            head_insns.truncate(idx);
            to_replace.push((
                start_va,
                BasicBlock {
                    start_va,
                    insns: head_insns,
                    fallthrough_va: Some(next_va),
                    branch_target_va: None,
                },
            ));
        }
    }
    for (va, bb) in to_replace {
        blocks.insert(va, bb);
    }
}
