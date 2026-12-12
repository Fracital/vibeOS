//! Multi-pass GPU command stream optimizer (`VibeGpuOptimizer`).
//!
//! Pass 1: Redundant state elimination.
//! Pass 2: Dead state elimination (state overwritten before any Draw/Clear/Blit).
//! Pass 3: Draw-call coalescing / batching for contiguous compatible draws.
//! Pass 4: Uniform constant folding and matrix pre-multiplication (MVP = Projection * ModelView).

use std::collections::BTreeMap;

use crate::ir::{
    BlendState, DepthStencilState, FixedUniformBlock, IndexFormat, VibeGpuOp, VibeGpuStream,
    mat4_mul,
};

/// Optimization metrics returned by `VibeGpuOptimizer::optimize`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct OptStats {
    pub ops_before: usize,
    pub ops_after: usize,
    pub draws_merged: usize,
    pub redundant_states_removed: usize,
    pub dead_states_removed: usize,
    pub uniform_blocks_folded: usize,
}

impl OptStats {
    /// Percentage of instructions eliminated (`0.0` to `100.0`).
    pub fn reduction_percent(&self) -> f64 {
        if self.ops_before == 0 {
            return 0.0;
        }
        let removed = self.ops_before.saturating_sub(self.ops_after);
        (removed as f64) * 100.0 / (self.ops_before as f64)
    }
}

/// Multi-pass optimizer for `VibeGpuStream`.
#[derive(Debug, Clone, Copy)]
pub struct VibeGpuOptimizer {
    pub eliminate_redundant_state: bool,
    pub eliminate_dead_state: bool,
    pub coalesce_draws: bool,
    pub fold_uniforms: bool,
}

impl Default for VibeGpuOptimizer {
    fn default() -> Self {
        Self {
            eliminate_redundant_state: true,
            eliminate_dead_state: true,
            coalesce_draws: true,
            fold_uniforms: true,
        }
    }
}

impl VibeGpuOptimizer {
    pub fn new() -> Self {
        Self::default()
    }

    /// Runs all enabled optimization passes and returns the optimized stream and stats.
    pub fn optimize(&self, stream: &VibeGpuStream) -> (VibeGpuStream, OptStats) {
        let mut stats = OptStats {
            ops_before: stream.ops.len(),
            ..OptStats::default()
        };

        let mut ops = stream.ops.clone();

        if self.eliminate_redundant_state {
            ops = pass_redundant_state(ops, &mut stats);
        }
        if self.eliminate_dead_state {
            ops = pass_dead_state(ops, &mut stats);
        }
        if self.coalesce_draws {
            ops = pass_coalesce_draws(ops, &mut stats);
        }
        if self.fold_uniforms {
            ops = pass_fold_uniforms(ops, &mut stats);
        }

        stats.ops_after = ops.len();
        (VibeGpuStream::with_ops(ops), stats)
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct ViewportKey {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    min_depth_bits: u32,
    max_depth_bits: u32,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct ScissorKey {
    enabled: bool,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct VbKey {
    buffer_id: u32,
    offset: u32,
    stride: u16,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct IbKey {
    buffer_id: u32,
    offset: u32,
    format: IndexFormat,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct TexKey {
    texture_id: u32,
    sampler_id: u32,
}

/// Pass 1: Drop state-setting instructions that match the already-active GPU state.
fn pass_redundant_state(ops: Vec<VibeGpuOp>, stats: &mut OptStats) -> Vec<VibeGpuOp> {
    let mut pipeline: Option<u64> = None;
    let mut viewport: Option<ViewportKey> = None;
    let mut scissor: Option<ScissorKey> = None;
    let mut blend: Option<BlendState> = None;
    let mut depth_stencil: Option<DepthStencilState> = None;
    let mut vbs: BTreeMap<u8, VbKey> = BTreeMap::new();
    let mut ib: Option<IbKey> = None;
    let mut textures: BTreeMap<u8, TexKey> = BTreeMap::new();
    let mut uniforms: BTreeMap<u8, Vec<u8>> = BTreeMap::new();

    let mut out = Vec::with_capacity(ops.len());

    for op in ops {
        let redundant = match &op {
            VibeGpuOp::SetPipeline { pipeline_id } => {
                if pipeline == Some(*pipeline_id) {
                    true
                } else {
                    pipeline = Some(*pipeline_id);
                    false
                }
            }
            VibeGpuOp::SetViewport {
                x,
                y,
                width,
                height,
                min_depth,
                max_depth,
            } => {
                let key = ViewportKey {
                    x: *x,
                    y: *y,
                    width: *width,
                    height: *height,
                    min_depth_bits: min_depth.to_bits(),
                    max_depth_bits: max_depth.to_bits(),
                };
                if viewport == Some(key) {
                    true
                } else {
                    viewport = Some(key);
                    false
                }
            }
            VibeGpuOp::SetScissor {
                enabled,
                x,
                y,
                width,
                height,
            } => {
                let key = ScissorKey {
                    enabled: *enabled,
                    x: *x,
                    y: *y,
                    width: *width,
                    height: *height,
                };
                if scissor == Some(key) {
                    true
                } else {
                    scissor = Some(key);
                    false
                }
            }
            VibeGpuOp::SetBlend(b) => {
                if blend == Some(*b) {
                    true
                } else {
                    blend = Some(*b);
                    false
                }
            }
            VibeGpuOp::SetDepthStencil(ds) => {
                if depth_stencil == Some(*ds) {
                    true
                } else {
                    depth_stencil = Some(*ds);
                    false
                }
            }
            VibeGpuOp::BindVertexBuffer {
                slot,
                buffer_id,
                offset,
                stride,
            } => {
                let key = VbKey {
                    buffer_id: *buffer_id,
                    offset: *offset,
                    stride: *stride,
                };
                if vbs.get(slot) == Some(&key) {
                    true
                } else {
                    vbs.insert(*slot, key);
                    false
                }
            }
            VibeGpuOp::BindIndexBuffer {
                buffer_id,
                offset,
                format,
            } => {
                let key = IbKey {
                    buffer_id: *buffer_id,
                    offset: *offset,
                    format: *format,
                };
                if ib == Some(key) {
                    true
                } else {
                    ib = Some(key);
                    false
                }
            }
            VibeGpuOp::BindTexture {
                unit,
                texture_id,
                sampler_id,
            } => {
                let key = TexKey {
                    texture_id: *texture_id,
                    sampler_id: *sampler_id,
                };
                if textures.get(unit) == Some(&key) {
                    true
                } else {
                    textures.insert(*unit, key);
                    false
                }
            }
            VibeGpuOp::SetUniformBlock { slot, data } => {
                if uniforms.get(slot) == Some(data) {
                    true
                } else {
                    uniforms.insert(*slot, data.clone());
                    false
                }
            }
            VibeGpuOp::Clear { .. }
            | VibeGpuOp::Draw { .. }
            | VibeGpuOp::DrawIndexed { .. }
            | VibeGpuOp::DrawInstanced { .. }
            | VibeGpuOp::Blit { .. }
            | VibeGpuOp::Barrier { .. } => false,
        };

        if redundant {
            stats.redundant_states_removed += 1;
        } else {
            out.push(op);
        }
    }

    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum StateSlot {
    Pipeline,
    Viewport,
    Scissor,
    Blend,
    DepthStencil,
    VertexBuffer(u8),
    IndexBuffer,
    Texture(u8),
    UniformBlock(u8),
}

fn state_slot(op: &VibeGpuOp) -> Option<StateSlot> {
    match op {
        VibeGpuOp::SetPipeline { .. } => Some(StateSlot::Pipeline),
        VibeGpuOp::SetViewport { .. } => Some(StateSlot::Viewport),
        VibeGpuOp::SetScissor { .. } => Some(StateSlot::Scissor),
        VibeGpuOp::SetBlend(_) => Some(StateSlot::Blend),
        VibeGpuOp::SetDepthStencil(_) => Some(StateSlot::DepthStencil),
        VibeGpuOp::BindVertexBuffer { slot, .. } => Some(StateSlot::VertexBuffer(*slot)),
        VibeGpuOp::BindIndexBuffer { .. } => Some(StateSlot::IndexBuffer),
        VibeGpuOp::BindTexture { unit, .. } => Some(StateSlot::Texture(*unit)),
        VibeGpuOp::SetUniformBlock { slot, .. } => Some(StateSlot::UniformBlock(*slot)),
        VibeGpuOp::Clear { .. }
        | VibeGpuOp::Draw { .. }
        | VibeGpuOp::DrawIndexed { .. }
        | VibeGpuOp::DrawInstanced { .. }
        | VibeGpuOp::Blit { .. }
        | VibeGpuOp::Barrier { .. } => None,
    }
}

/// Pass 2: Drop state-setting ops overwritten before any Draw, Clear, Blit, or Barrier.
fn pass_dead_state(ops: Vec<VibeGpuOp>, stats: &mut OptStats) -> Vec<VibeGpuOp> {
    let mut keep = vec![true; ops.len()];
    let mut pending: BTreeMap<StateSlot, usize> = BTreeMap::new();
    let mut saw_action = false;

    for (idx, op) in ops.iter().enumerate() {
        if let Some(slot) = state_slot(op) {
            if let Some(prev_idx) = pending.insert(slot, idx) {
                keep[prev_idx] = false;
                stats.dead_states_removed += 1;
            }
        } else {
            saw_action = true;
            pending.clear();
        }
    }

    // Trailing state sets after the final action op have no consumer in this frame stream.
    if saw_action {
        for (_, idx) in pending {
            keep[idx] = false;
            stats.dead_states_removed += 1;
        }
    }

    ops.into_iter()
        .enumerate()
        .filter_map(|(i, op)| keep[i].then_some(op))
        .collect()
}

/// Pass 3: Merge adjacent compatible Draw / DrawIndexed calls sharing identical state and topology.
fn pass_coalesce_draws(ops: Vec<VibeGpuOp>, stats: &mut OptStats) -> Vec<VibeGpuOp> {
    let mut out: Vec<VibeGpuOp> = Vec::with_capacity(ops.len());

    for op in ops {
        let merged = match (out.last_mut(), &op) {
            (
                Some(VibeGpuOp::Draw {
                    topology: prev_topo,
                    first_vertex: prev_first,
                    vertex_count: prev_count,
                }),
                VibeGpuOp::Draw {
                    topology: next_topo,
                    first_vertex: next_first,
                    vertex_count: next_count,
                },
            ) if *prev_topo == *next_topo
                && prev_topo.is_coalescable()
                && prev_first.checked_add(*prev_count) == Some(*next_first) =>
            {
                *prev_count = prev_count.saturating_add(*next_count);
                true
            }
            (
                Some(VibeGpuOp::DrawIndexed {
                    topology: prev_topo,
                    index_count: prev_count,
                    first_index: prev_first,
                    base_vertex: prev_base,
                }),
                VibeGpuOp::DrawIndexed {
                    topology: next_topo,
                    index_count: next_count,
                    first_index: next_first,
                    base_vertex: next_base,
                },
            ) if *prev_topo == *next_topo
                && prev_topo.is_coalescable()
                && *prev_base == *next_base
                && prev_first.checked_add(*prev_count) == Some(*next_first) =>
            {
                *prev_count = prev_count.saturating_add(*next_count);
                true
            }
            _ => false,
        };

        if merged {
            stats.draws_merged += 1;
        } else {
            out.push(op);
        }
    }

    out
}

/// Pass 4: Pre-multiply `MVP = Projection * ModelView` in fixed-function uniform blocks.
fn pass_fold_uniforms(mut ops: Vec<VibeGpuOp>, stats: &mut OptStats) -> Vec<VibeGpuOp> {
    for op in &mut ops {
        if let VibeGpuOp::SetUniformBlock { data, .. } = op
            && let Some(mut ubo) = FixedUniformBlock::decode(data)
            && !ubo.mvp_folded
        {
            ubo.mvp = mat4_mul(&ubo.projection, &ubo.modelview);
            ubo.mvp_folded = true;
            *data = ubo.encode();
            stats.uniform_blocks_folded += 1;
        }
    }
    ops
}
