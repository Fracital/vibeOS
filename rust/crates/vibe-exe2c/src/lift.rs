//! x86-32 basic-block/function lifter producing clean, LLVM-optimizable C99 for WASM.

use crate::cfg::{
    BasicBlock64, LiftedFunction, LiftedFunction64, LiftedInsn, LiftedInsn64, ProgramCfg,
    ProgramCfg64,
};
use crate::pe_loader::{LoadedPe, LoadedPe32};
use iced_x86::{Instruction, Mnemonic, OpKind, Register};
use std::collections::BTreeMap;
use std::fmt::Write as _;

#[derive(Debug, Clone, Default)]
pub struct LiftStats {
    pub lifted_insns: usize,
    pub fallback_insns: usize,
    pub fallback_mnemonics: BTreeMap<String, usize>,
    pub c_lines: usize,
}

#[derive(Debug, Clone)]
pub struct LiftOutput {
    pub c_source: String,
    pub stats: LiftStats,
}

pub type LiftResult = LiftOutput;

pub fn lift_program_to_c(pe: &LoadedPe32, cfg: &ProgramCfg) -> LiftOutput {
    let mut out = String::with_capacity(cfg.total_insns.saturating_mul(160) + 4096);
    let mut stats = LiftStats::default();

    emit_preamble(&mut out, pe, cfg);

    // Forward declarations for all lifted functions (enables direct cross-function C calls).
    for &va in cfg.functions.keys() {
        let _ = writeln!(
            out,
            "static void fn_{:08X}(VibeCpu * restrict cpu, uint8_t * restrict mem);",
            va
        );
    }
    let _ = writeln!(
        out,
        "\n__attribute__((export_name(\"vibe_dispatch\")))\nvoid vibe_dispatch(uint32_t target, VibeCpu * restrict cpu, uint8_t * restrict mem);"
    );
    let _ = writeln!(out);

    // Emit each lifted function.
    for func in cfg.functions.values() {
        if func.blocks.is_empty() {
            continue;
        }
        lift_function(&mut out, func, cfg, &mut stats, false);
    }

    // Compact PC-dispatch switch for indirect calls/jumps and dynamic entry.
    emit_dispatch(&mut out, cfg);

    // Convenience exports for direct entry invocation from host JS / Node.
    let _ = writeln!(
        out,
        "__attribute__((export_name(\"vibe_get_entry_va\")))\nuint32_t vibe_get_entry_va(void) {{ return 0x{:08X}u; }}\n",
        cfg.entry_va
    );
    let _ = writeln!(
        out,
        "__attribute__((export_name(\"vibe_exec\")))\nvoid vibe_exec(VibeCpu * restrict cpu, uint8_t * restrict mem) {{"
    );
    if cfg.functions.contains_key(&cfg.entry_va) {
        let _ = writeln!(out, "    fn_{:08X}(cpu, mem);", cfg.entry_va);
    } else {
        let _ = writeln!(out, "    vibe_dispatch(0x{:08X}u, cpu, mem);", cfg.entry_va);
    }
    let _ = writeln!(out, "}}");

    stats.c_lines = out.lines().count();
    LiftOutput {
        c_source: out,
        stats,
    }
}

#[derive(Debug, Clone)]
pub struct SplitLiftOutput {
    pub header: String,
    pub chunks: Vec<(String, String)>,
    pub dispatch_c: String,
    pub stats: LiftStats,
}

/// Lift a PE32 CFG into multiple N-function C99 translation units sharing `common.h`.
pub fn lift_program_to_c_split(
    pe: &LoadedPe32,
    cfg: &ProgramCfg,
    funcs_per_tu: usize,
) -> SplitLiftOutput {
    let per_tu = funcs_per_tu.max(1);
    let mut stats = LiftStats::default();
    let mut header = String::with_capacity(cfg.functions.len().saturating_mul(80) + 4096);
    header.push_str("#ifndef VIBE_EXE2C_COMMON_H\n#define VIBE_EXE2C_COMMON_H\n\n");
    emit_preamble(&mut header, pe, cfg);
    header.push_str("#define VIBE_FN __attribute__((visibility(\"hidden\")))\n\n");
    for (&va, func) in &cfg.functions {
        if func.blocks.is_empty() {
            continue;
        }
        let _ = writeln!(
            header,
            "VIBE_FN void fn_{:08X}(VibeCpu * restrict cpu, uint8_t * restrict mem);",
            va
        );
    }
    let _ = writeln!(
        header,
        "\n__attribute__((export_name(\"vibe_dispatch\")))\nvoid vibe_dispatch(uint32_t target, VibeCpu * restrict cpu, uint8_t * restrict mem);"
    );
    header.push_str("\n#endif /* VIBE_EXE2C_COMMON_H */\n");

    let non_empty: Vec<&LiftedFunction> = cfg
        .functions
        .values()
        .filter(|f| !f.blocks.is_empty())
        .collect();
    let mut chunks = Vec::with_capacity((non_empty.len() + per_tu - 1) / per_tu);
    for (idx, group) in non_empty.chunks(per_tu).enumerate() {
        let mut src = String::with_capacity(group.len().saturating_mul(2048) + 64);
        src.push_str("#include \"common.h\"\n\n");
        for func in group {
            lift_function(&mut src, func, cfg, &mut stats, true);
        }
        chunks.push((format!("chunk_{:04}.c", idx), src));
    }

    let mut dispatch_c = String::with_capacity(cfg.functions.len().saturating_mul(64) + 512);
    dispatch_c.push_str("#include \"common.h\"\n\n");
    emit_dispatch(&mut dispatch_c, cfg);
    let _ = writeln!(
        dispatch_c,
        "__attribute__((export_name(\"vibe_get_entry_va\")))\nuint32_t vibe_get_entry_va(void) {{ return 0x{:08X}u; }}\n",
        cfg.entry_va
    );
    let _ = writeln!(
        dispatch_c,
        "__attribute__((export_name(\"vibe_exec\")))\nvoid vibe_exec(VibeCpu * restrict cpu, uint8_t * restrict mem) {{"
    );
    if cfg.functions.contains_key(&cfg.entry_va) {
        let _ = writeln!(dispatch_c, "    fn_{:08X}(cpu, mem);", cfg.entry_va);
    } else {
        let _ = writeln!(
            dispatch_c,
            "    vibe_dispatch(0x{:08X}u, cpu, mem);",
            cfg.entry_va
        );
    }
    let _ = writeln!(dispatch_c, "}}");

    stats.c_lines = header.lines().count()
        + chunks.iter().map(|(_, s)| s.lines().count()).sum::<usize>()
        + dispatch_c.lines().count();

    SplitLiftOutput {
        header,
        chunks,
        dispatch_c,
        stats,
    }
}

/// Emit a standalone, C99-compilable `VibeCpu64` runtime ABI header for x86-64 (PE32+) lifting.
pub fn emit_vibe_cpu64_header() -> String {
    r#"#ifndef VIBE_CPU64_H
#define VIBE_CPU64_H

#include <stddef.h>
#include <stdint.h>

typedef struct VibeXmm {
    uint64_t lo;
    uint64_t hi;
} VibeXmm;

typedef struct VibeCpu64 {
    uint64_t rax;      /* offset   0 */
    uint64_t rcx;      /* offset   8 */
    uint64_t rdx;      /* offset  16 */
    uint64_t rbx;      /* offset  24 */
    uint64_t rsp;      /* offset  32 */
    uint64_t rbp;      /* offset  40 */
    uint64_t rsi;      /* offset  48 */
    uint64_t rdi;      /* offset  56 */
    uint64_t r8;       /* offset  64 */
    uint64_t r9;       /* offset  72 */
    uint64_t r10;      /* offset  80 */
    uint64_t r11;      /* offset  88 */
    uint64_t r12;      /* offset  96 */
    uint64_t r13;      /* offset 104 */
    uint64_t r14;      /* offset 112 */
    uint64_t r15;      /* offset 120 */
    uint64_t rip;      /* offset 128 */
    uint64_t rflags;   /* offset 136 */
    uint64_t fs_base;  /* offset 144 */
    uint64_t gs_base;  /* offset 152 */
    uint64_t mem_size; /* offset 160 */
    uint32_t halted;   /* offset 168 */
    uint32_t reserved; /* offset 172 */
    VibeXmm xmm[16];   /* offset 176 (xmm0..xmm15, 256 bytes) */
} VibeCpu64;           /* total  432 bytes */

#endif /* VIBE_CPU64_H */
"#
    .to_string()
}

fn emit_preamble(out: &mut String, pe: &LoadedPe32, cfg: &ProgramCfg) {
    let _ = writeln!(
        out,
        "/* Generated by vibe-exe2c from real PE32 binary: {} */",
        pe.path
    );
    let _ = writeln!(
        out,
        "/* image_base=0x{:08X} entry_va=0x{:08X} funcs={} blocks={} insns={} */\n",
        pe.image_base,
        cfg.entry_va,
        cfg.functions.len(),
        cfg.total_blocks,
        cfg.total_insns
    );
    if !cfg.used_thunks.is_empty() {
        let _ = writeln!(out, "/* Resolved IAT thunks used by lifted CFG: */");
        for t in cfg.used_thunks.values() {
            let _ = writeln!(
                out,
                "/*   thunk {} -> {}!{} (IAT VA 0x{:08X}) */",
                t.thunk_id, t.dll, t.name, t.iat_va
            );
        }
        let _ = writeln!(out);
    }

    out.push_str(
        r#"#include <stddef.h>
#include <stdint.h>

typedef struct VibeCpu {
    uint32_t eax;      /* offset  0 */
    uint32_t ecx;      /* offset  4 */
    uint32_t edx;      /* offset  8 */
    uint32_t ebx;      /* offset 12 */
    uint32_t esp;      /* offset 16 */
    uint32_t ebp;      /* offset 20 */
    uint32_t esi;      /* offset 24 */
    uint32_t edi;      /* offset 28 */
    uint32_t eip;      /* offset 32 */
    uint32_t eflags;   /* offset 36 */
    uint32_t fs_base;  /* offset 40 */
    uint32_t gs_base;  /* offset 44 */
    uint32_t halted;   /* offset 48 */
    uint32_t mem_size; /* offset 52 */
} VibeCpu;

__attribute__((import_module("env"), import_name("vibe_hle_call")))
extern void vibe_hle_call(uint32_t thunk_id, VibeCpu *cpu);

__attribute__((import_module("env"), import_name("vibe_fallback")))
extern void vibe_fallback(uint32_t eip, VibeCpu *cpu);

#define VIBE_INLINE static inline __attribute__((always_inline))

#ifdef VIBE_CHECKED_MEM
VIBE_INLINE int vibe_mem_in_bounds(const VibeCpu *cpu, uint32_t addr, uint32_t width) {
    return (uint64_t)addr + (uint64_t)width <= (uint64_t)cpu->mem_size;
}
VIBE_INLINE void vibe_mem_trap(VibeCpu *cpu, uint32_t addr) {
    cpu->halted = 4u;
    vibe_fallback(addr, cpu);
}
VIBE_INLINE uint8_t vibe_r8(VibeCpu *cpu, const uint8_t * restrict mem, uint32_t addr) {
    if (!vibe_mem_in_bounds(cpu, addr, 1u)) { vibe_mem_trap(cpu, addr); return 0u; }
    return mem[addr];
}
VIBE_INLINE uint16_t vibe_r16(VibeCpu *cpu, const uint8_t * restrict mem, uint32_t addr) {
    if (!vibe_mem_in_bounds(cpu, addr, 2u)) { vibe_mem_trap(cpu, addr); return 0u; }
    uint16_t v;
    __builtin_memcpy(&v, mem + addr, sizeof(v));
    return v;
}
VIBE_INLINE uint32_t vibe_r32(VibeCpu *cpu, const uint8_t * restrict mem, uint32_t addr) {
    if (!vibe_mem_in_bounds(cpu, addr, 4u)) { vibe_mem_trap(cpu, addr); return 0u; }
    uint32_t v;
    __builtin_memcpy(&v, mem + addr, sizeof(v));
    return v;
}
VIBE_INLINE void vibe_w8(VibeCpu *cpu, uint8_t * restrict mem, uint32_t addr, uint8_t v) {
    if (!vibe_mem_in_bounds(cpu, addr, 1u)) { vibe_mem_trap(cpu, addr); return; }
    mem[addr] = v;
}
VIBE_INLINE void vibe_w16(VibeCpu *cpu, uint8_t * restrict mem, uint32_t addr, uint16_t v) {
    if (!vibe_mem_in_bounds(cpu, addr, 2u)) { vibe_mem_trap(cpu, addr); return; }
    __builtin_memcpy(mem + addr, &v, sizeof(v));
}
VIBE_INLINE void vibe_w32(VibeCpu *cpu, uint8_t * restrict mem, uint32_t addr, uint32_t v) {
    if (!vibe_mem_in_bounds(cpu, addr, 4u)) { vibe_mem_trap(cpu, addr); return; }
    __builtin_memcpy(mem + addr, &v, sizeof(v));
}
#else
VIBE_INLINE uint8_t vibe_r8(VibeCpu *cpu, const uint8_t * restrict mem, uint32_t addr) {
    (void)cpu;
    return mem[addr];
}
VIBE_INLINE uint16_t vibe_r16(VibeCpu *cpu, const uint8_t * restrict mem, uint32_t addr) {
    (void)cpu;
    uint16_t v;
    __builtin_memcpy(&v, mem + addr, sizeof(v));
    return v;
}
VIBE_INLINE uint32_t vibe_r32(VibeCpu *cpu, const uint8_t * restrict mem, uint32_t addr) {
    (void)cpu;
    uint32_t v;
    __builtin_memcpy(&v, mem + addr, sizeof(v));
    return v;
}
VIBE_INLINE void vibe_w8(VibeCpu *cpu, uint8_t * restrict mem, uint32_t addr, uint8_t v) {
    (void)cpu;
    mem[addr] = v;
}
VIBE_INLINE void vibe_w16(VibeCpu *cpu, uint8_t * restrict mem, uint32_t addr, uint16_t v) {
    (void)cpu;
    __builtin_memcpy(mem + addr, &v, sizeof(v));
}
VIBE_INLINE void vibe_w32(VibeCpu *cpu, uint8_t * restrict mem, uint32_t addr, uint32_t v) {
    (void)cpu;
    __builtin_memcpy(mem + addr, &v, sizeof(v));
}
#endif

VIBE_INLINE uint32_t vibe_parity8(uint32_t v) {
    v &= 0xFFu;
    v ^= v >> 4;
    v ^= v >> 2;
    v ^= v >> 1;
    return (~v) & 1u;
}

VIBE_INLINE uint32_t vibe_pack_flags(uint32_t base, uint32_t cf, uint32_t pf, uint32_t af, uint32_t zf, uint32_t sf, uint32_t df, uint32_t of) {
    uint32_t mask = (1u << 0) | (1u << 2) | (1u << 4) | (1u << 6) | (1u << 7) | (1u << 10) | (1u << 11);
    return (base & ~mask) | ((cf & 1u) << 0) | ((pf & 1u) << 2) | ((af & 1u) << 4) | ((zf & 1u) << 6) | ((sf & 1u) << 7) | ((df & 1u) << 10) | ((of & 1u) << 11);
}

#define VIBE_LOAD_STATE() \
    eax = cpu->eax; ecx = cpu->ecx; edx = cpu->edx; ebx = cpu->ebx; \
    esp = cpu->esp; ebp = cpu->ebp; esi = cpu->esi; edi = cpu->edi; \
    { uint32_t _f = cpu->eflags; \
      cf = (_f >> 0) & 1u; pf = (_f >> 2) & 1u; af = (_f >> 4) & 1u; zf = (_f >> 6) & 1u; \
      sf = (_f >> 7) & 1u; df = (_f >> 10) & 1u; of = (_f >> 11) & 1u; }

#define VIBE_SAVE_STATE(next_eip) \
    cpu->eax = eax; cpu->ecx = ecx; cpu->edx = edx; cpu->ebx = ebx; \
    cpu->esp = esp; cpu->ebp = ebp; cpu->esi = esi; cpu->edi = edi; \
    cpu->eip = (next_eip); \
    cpu->eflags = vibe_pack_flags(cpu->eflags, cf, pf, af, zf, sf, df, of);

"#,
    );
}

fn emit_dispatch(out: &mut String, cfg: &ProgramCfg) {
    let _ = writeln!(
        out,
        "void vibe_dispatch(uint32_t target, VibeCpu * restrict cpu, uint8_t * restrict mem) {{"
    );
    let _ = writeln!(out, "    switch (target) {{");
    for (&va, func) in &cfg.functions {
        if func.blocks.is_empty() {
            continue;
        }
        let _ = writeln!(
            out,
            "    case 0x{:08X}u: fn_{:08X}(cpu, mem); return;",
            va, va
        );
    }
    let _ = writeln!(
        out,
        "    default: cpu->eip = target; cpu->halted = 2u; vibe_fallback(target, cpu); return;"
    );
    let _ = writeln!(out, "    }}\n}}\n");
}

fn lift_function(
    out: &mut String,
    func: &LiftedFunction,
    cfg: &ProgramCfg,
    stats: &mut LiftStats,
    external: bool,
) {
    let linkage = if external { "VIBE_FN" } else { "static" };
    let _ = writeln!(
        out,
        "{} void fn_{:08X}(VibeCpu * restrict cpu, uint8_t * restrict mem) {{",
        linkage, func.entry_va
    );
    let _ = writeln!(
        out,
        "    uint32_t eax, ecx, edx, ebx, esp, ebp, esi, edi;"
    );
    let _ = writeln!(out, "    uint32_t cf, pf, af, zf, sf, df, of;");
    let _ = writeln!(out, "    uint32_t _a, _b, _r, _t;");
    let _ = writeln!(out, "    VIBE_LOAD_STATE();");
    if func.internal_labels.contains(&func.entry_va) {
        let _ = writeln!(out, "bb_{:08X}:", func.entry_va);
    }

    // Order blocks starting with entry_va, then remaining ascending VAs.
    let mut order: Vec<u32> = Vec::with_capacity(func.blocks.len());
    if func.blocks.contains_key(&func.entry_va) {
        order.push(func.entry_va);
    }
    for &va in func.blocks.keys() {
        if va != func.entry_va {
            order.push(va);
        }
    }

    for (idx, &bb_va) in order.iter().enumerate() {
        let bb = &func.blocks[&bb_va];
        if bb_va != func.entry_va && func.internal_labels.contains(&bb_va) {
            let _ = writeln!(out, "bb_{:08X}:", bb_va);
        }

        let mut terminated = false;
        for li in &bb.insns {
            if lift_insn(out, li, func, cfg) {
                stats.lifted_insns += 1;
            } else {
                stats.fallback_insns += 1;
                *stats
                    .fallback_mnemonics
                    .entry(format!("{:?}", li.insn.mnemonic()))
                    .or_insert(0) += 1;
                terminated = true;
                break;
            }
            if is_terminator(&li.insn) {
                terminated = true;
            }
        }

        if !terminated {
            if let Some(fall_va) = bb.fallthrough_va {
                let is_next = order.get(idx + 1) == Some(&fall_va);
                if !is_next {
                    if func.blocks.contains_key(&fall_va) {
                        let _ = writeln!(out, "    goto bb_{:08X};", fall_va);
                    } else {
                        let _ = writeln!(
                            out,
                            "    VIBE_SAVE_STATE(0x{:08X}u); vibe_fallback(0x{:08X}u, cpu); return;",
                            fall_va, fall_va
                        );
                    }
                }
            }
        }
    }

    let _ = writeln!(out, "}}\n");
}

fn is_terminator(insn: &Instruction) -> bool {
    matches!(
        insn.mnemonic(),
        Mnemonic::Ret
            | Mnemonic::Retf
            | Mnemonic::Jmp
            | Mnemonic::Int3
            | Mnemonic::Ud2
            | Mnemonic::Hlt
    )
}

fn gpr32_name(r: Register) -> Option<&'static str> {
    match r {
        Register::EAX => Some("eax"),
        Register::ECX => Some("ecx"),
        Register::EDX => Some("edx"),
        Register::EBX => Some("ebx"),
        Register::ESP => Some("esp"),
        Register::EBP => Some("ebp"),
        Register::ESI => Some("esi"),
        Register::EDI => Some("edi"),
        _ => None,
    }
}

fn reg_size_bits(r: Register) -> Option<u32> {
    match r {
        Register::AL
        | Register::CL
        | Register::DL
        | Register::BL
        | Register::AH
        | Register::CH
        | Register::DH
        | Register::BH => Some(8),
        Register::AX
        | Register::CX
        | Register::DX
        | Register::BX
        | Register::SP
        | Register::BP
        | Register::SI
        | Register::DI => Some(16),
        Register::EAX
        | Register::ECX
        | Register::EDX
        | Register::EBX
        | Register::ESP
        | Register::EBP
        | Register::ESI
        | Register::EDI => Some(32),
        _ => None,
    }
}

fn read_reg(r: Register) -> Option<String> {
    match r {
        Register::AL => Some("(eax & 0xFFu)".into()),
        Register::CL => Some("(ecx & 0xFFu)".into()),
        Register::DL => Some("(edx & 0xFFu)".into()),
        Register::BL => Some("(ebx & 0xFFu)".into()),
        Register::AH => Some("((eax >> 8) & 0xFFu)".into()),
        Register::CH => Some("((ecx >> 8) & 0xFFu)".into()),
        Register::DH => Some("((edx >> 8) & 0xFFu)".into()),
        Register::BH => Some("((ebx >> 8) & 0xFFu)".into()),
        Register::AX => Some("(eax & 0xFFFFu)".into()),
        Register::CX => Some("(ecx & 0xFFFFu)".into()),
        Register::DX => Some("(edx & 0xFFFFu)".into()),
        Register::BX => Some("(ebx & 0xFFFFu)".into()),
        Register::SP => Some("(esp & 0xFFFFu)".into()),
        Register::BP => Some("(ebp & 0xFFFFu)".into()),
        Register::SI => Some("(esi & 0xFFFFu)".into()),
        Register::DI => Some("(edi & 0xFFFFu)".into()),
        Register::EAX
        | Register::ECX
        | Register::EDX
        | Register::EBX
        | Register::ESP
        | Register::EBP
        | Register::ESI
        | Register::EDI => Some(gpr32_name(r)?.into()),
        _ => None,
    }
}

fn write_reg(r: Register, val_expr: &str) -> Option<String> {
    match r {
        Register::AL => Some(format!("eax = (eax & 0xFFFFFF00u) | (({}) & 0xFFu);", val_expr)),
        Register::CL => Some(format!("ecx = (ecx & 0xFFFFFF00u) | (({}) & 0xFFu);", val_expr)),
        Register::DL => Some(format!("edx = (edx & 0xFFFFFF00u) | (({}) & 0xFFu);", val_expr)),
        Register::BL => Some(format!("ebx = (ebx & 0xFFFFFF00u) | (({}) & 0xFFu);", val_expr)),
        Register::AH => Some(format!(
            "eax = (eax & 0xFFFF00FFu) | ((({}) & 0xFFu) << 8);",
            val_expr
        )),
        Register::CH => Some(format!(
            "ecx = (ecx & 0xFFFF00FFu) | ((({}) & 0xFFu) << 8);",
            val_expr
        )),
        Register::DH => Some(format!(
            "edx = (edx & 0xFFFF00FFu) | ((({}) & 0xFFu) << 8);",
            val_expr
        )),
        Register::BH => Some(format!(
            "ebx = (ebx & 0xFFFF00FFu) | ((({}) & 0xFFu) << 8);",
            val_expr
        )),
        Register::AX => Some(format!("eax = (eax & 0xFFFF0000u) | (({}) & 0xFFFFu);", val_expr)),
        Register::CX => Some(format!("ecx = (ecx & 0xFFFF0000u) | (({}) & 0xFFFFu);", val_expr)),
        Register::DX => Some(format!("edx = (edx & 0xFFFF0000u) | (({}) & 0xFFFFu);", val_expr)),
        Register::BX => Some(format!("ebx = (ebx & 0xFFFF0000u) | (({}) & 0xFFFFu);", val_expr)),
        Register::SP => Some(format!("esp = (esp & 0xFFFF0000u) | (({}) & 0xFFFFu);", val_expr)),
        Register::BP => Some(format!("ebp = (ebp & 0xFFFF0000u) | (({}) & 0xFFFFu);", val_expr)),
        Register::SI => Some(format!("esi = (esi & 0xFFFF0000u) | (({}) & 0xFFFFu);", val_expr)),
        Register::DI => Some(format!("edi = (edi & 0xFFFF0000u) | (({}) & 0xFFFFu);", val_expr)),
        Register::EAX
        | Register::ECX
        | Register::EDX
        | Register::EBX
        | Register::ESP
        | Register::EBP
        | Register::ESI
        | Register::EDI => Some(format!("{} = (uint32_t)({});", gpr32_name(r)?, val_expr)),
        _ => None,
    }
}

fn mem_addr_expr(insn: &Instruction) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    match insn.segment_prefix() {
        Register::FS => parts.push("cpu->fs_base".into()),
        Register::GS => parts.push("cpu->gs_base".into()),
        Register::None | Register::DS | Register::SS | Register::ES | Register::CS => {}
        _ => return None,
    }
    let base = insn.memory_base();
    if base != Register::None {
        parts.push(read_reg(base)?);
    }
    let index = insn.memory_index();
    if index != Register::None {
        let idx = read_reg(index)?;
        let scale = insn.memory_index_scale();
        if scale == 1 {
            parts.push(idx);
        } else {
            parts.push(format!("({} * {}u)", idx, scale));
        }
    }
    let disp = insn.memory_displacement32();
    if disp != 0 || parts.is_empty() {
        parts.push(format!("0x{:08X}u", disp));
    }
    Some(format!("(uint32_t)({})", parts.join(" + ")))
}

fn op_size_bits(insn: &Instruction, idx: u32) -> Option<u32> {
    match insn.op_kind(idx) {
        OpKind::Register => reg_size_bits(insn.op_register(idx)),
        OpKind::Memory => {
            let sz = insn.memory_size().size();
            match sz {
                1 => Some(8),
                2 => Some(16),
                4 => Some(32),
                _ => None,
            }
        }
        OpKind::Immediate8 | OpKind::Immediate8_2nd => Some(8),
        OpKind::Immediate16 => Some(16),
        OpKind::Immediate32 | OpKind::Immediate8to32 => Some(32),
        OpKind::Immediate8to16 => Some(16),
        _ => None,
    }
}

fn read_op(insn: &Instruction, idx: u32, force_bits: Option<u32>) -> Option<String> {
    match insn.op_kind(idx) {
        OpKind::Register => read_reg(insn.op_register(idx)),
        OpKind::Immediate8 => Some(format!("0x{:02X}u", insn.immediate8())),
        OpKind::Immediate8_2nd => Some(format!("0x{:02X}u", insn.immediate8_2nd())),
        OpKind::Immediate16 => Some(format!("0x{:04X}u", insn.immediate16())),
        OpKind::Immediate32 => Some(format!("0x{:08X}u", insn.immediate32())),
        OpKind::Immediate8to16 => Some(format!("0x{:04X}u", insn.immediate8to16() as u16)),
        OpKind::Immediate8to32 => Some(format!("0x{:08X}u", insn.immediate8to32() as u32)),
        OpKind::Memory => {
            let addr = mem_addr_expr(insn)?;
            let bits = force_bits.or_else(|| op_size_bits(insn, idx))?;
            match bits {
                8 => Some(format!("(uint32_t)vibe_r8(cpu, mem, {})", addr)),
                16 => Some(format!("(uint32_t)vibe_r16(cpu, mem, {})", addr)),
                32 => Some(format!("vibe_r32(cpu, mem, {})", addr)),
                _ => None,
            }
        }
        _ => None,
    }
}

fn write_op(insn: &Instruction, idx: u32, val_expr: &str, force_bits: Option<u32>) -> Option<String> {
    match insn.op_kind(idx) {
        OpKind::Register => write_reg(insn.op_register(idx), val_expr),
        OpKind::Memory => {
            let addr = mem_addr_expr(insn)?;
            let bits = force_bits.or_else(|| op_size_bits(insn, idx))?;
            match bits {
                8 => Some(format!("vibe_w8(cpu, mem, {}, (uint8_t)({}));", addr, val_expr)),
                16 => Some(format!("vibe_w16(cpu, mem, {}, (uint16_t)({}));", addr, val_expr)),
                32 => Some(format!("vibe_w32(cpu, mem, {}, (uint32_t)({}));", addr, val_expr)),
                _ => None,
            }
        }
        _ => None,
    }
}

fn size_mask(bits: u32) -> &'static str {
    match bits {
        8 => "0xFFu",
        16 => "0xFFFFu",
        _ => "0xFFFFFFFFu",
    }
}

fn sign_bit(bits: u32) -> &'static str {
    match bits {
        8 => "0x80u",
        16 => "0x8000u",
        _ => "0x80000000u",
    }
}

fn emit_szp(out: &mut String, bits: u32) {
    let m = size_mask(bits);
    let sb = sign_bit(bits);
    let _ = writeln!(
        out,
        "    zf = ((_r & {m}) == 0u); sf = ((_r & {sb}) != 0u); pf = vibe_parity8(_r);"
    );
}

fn cond_expr(m: Mnemonic) -> Option<&'static str> {
    match m {
        Mnemonic::Jo | Mnemonic::Cmovo | Mnemonic::Seto => Some("(of != 0u)"),
        Mnemonic::Jno | Mnemonic::Cmovno | Mnemonic::Setno => Some("(of == 0u)"),
        Mnemonic::Jb | Mnemonic::Cmovb | Mnemonic::Setb => Some("(cf != 0u)"),
        Mnemonic::Jae | Mnemonic::Cmovae | Mnemonic::Setae => Some("(cf == 0u)"),
        Mnemonic::Je | Mnemonic::Cmove | Mnemonic::Sete => Some("(zf != 0u)"),
        Mnemonic::Jne | Mnemonic::Cmovne | Mnemonic::Setne => Some("(zf == 0u)"),
        Mnemonic::Jbe | Mnemonic::Cmovbe | Mnemonic::Setbe => Some("(cf != 0u || zf != 0u)"),
        Mnemonic::Ja | Mnemonic::Cmova | Mnemonic::Seta => Some("(cf == 0u && zf == 0u)"),
        Mnemonic::Js | Mnemonic::Cmovs | Mnemonic::Sets => Some("(sf != 0u)"),
        Mnemonic::Jns | Mnemonic::Cmovns | Mnemonic::Setns => Some("(sf == 0u)"),
        Mnemonic::Jp | Mnemonic::Cmovp | Mnemonic::Setp => Some("(pf != 0u)"),
        Mnemonic::Jnp | Mnemonic::Cmovnp | Mnemonic::Setnp => Some("(pf == 0u)"),
        Mnemonic::Jl | Mnemonic::Cmovl | Mnemonic::Setl => Some("(sf != of)"),
        Mnemonic::Jge | Mnemonic::Cmovge | Mnemonic::Setge => Some("(sf == of)"),
        Mnemonic::Jle | Mnemonic::Cmovle | Mnemonic::Setle => Some("(zf != 0u || sf != of)"),
        Mnemonic::Jg | Mnemonic::Cmovg | Mnemonic::Setg => Some("(zf == 0u && sf == of)"),
        _ => None,
    }
}

fn emit_push32(out: &mut String, val: &str) {
    let _ = writeln!(out, "    esp -= 4u; vibe_w32(cpu, mem, esp, (uint32_t)({}));", val);
}

fn emit_pop32(out: &mut String, dst_assign: &str) {
    let _ = writeln!(out, "    _t = vibe_r32(cpu, mem, esp); esp += 4u; {}", dst_assign);
}

/// Returns `true` if the instruction was fully lifted to C99, `false` if a fallback was emitted.
fn lift_insn(out: &mut String, li: &LiftedInsn, func: &LiftedFunction, _cfg: &ProgramCfg) -> bool {
    let insn = &li.insn;
    let va = li.va;
    let next_va = insn.next_ip32();
    let m = insn.mnemonic();

    // Fast path: IAT call or jump stub resolved by CFG discovery.
    if let Some(thunk_id) = li.iat_thunk {
        let is_call = matches!(m, Mnemonic::Call);
        if is_call {
            emit_push32(out, &format!("0x{:08X}u", next_va));
        }
        let _ = writeln!(
            out,
            "    /* 0x{:08X}: IAT thunk {} */ VIBE_SAVE_STATE(0x{:08X}u); vibe_hle_call({}u, cpu); VIBE_LOAD_STATE();",
            va, thunk_id, next_va, thunk_id
        );
        if !is_call {
            let _ = writeln!(out, "    return;");
        }
        return true;
    }

    match m {
        Mnemonic::Nop
        | Mnemonic::Fnop
        | Mnemonic::Endbr32
        | Mnemonic::Endbr64
        | Mnemonic::Pause
        | Mnemonic::Mfence
        | Mnemonic::Sfence
        | Mnemonic::Lfence => {
            return true;
        }
        Mnemonic::Clc => {
            let _ = writeln!(out, "    cf = 0u;");
            return true;
        }
        Mnemonic::Stc => {
            let _ = writeln!(out, "    cf = 1u;");
            return true;
        }
        Mnemonic::Cmc => {
            let _ = writeln!(out, "    cf ^= 1u;");
            return true;
        }
        Mnemonic::Cld => {
            let _ = writeln!(out, "    df = 0u;");
            return true;
        }
        Mnemonic::Std => {
            let _ = writeln!(out, "    df = 1u;");
            return true;
        }
        Mnemonic::Int3 | Mnemonic::Ud2 | Mnemonic::Hlt => {
            let _ = writeln!(
                out,
                "    VIBE_SAVE_STATE(0x{:08X}u); cpu->halted = 1u; return;",
                va
            );
            return true;
        }
        Mnemonic::Leave => {
            let _ = writeln!(out, "    esp = ebp; ebp = vibe_r32(cpu, mem, esp); esp += 4u;");
            return true;
        }
        Mnemonic::Cdq => {
            let _ = writeln!(out, "    edx = (eax & 0x80000000u) ? 0xFFFFFFFFu : 0u;");
            return true;
        }
        Mnemonic::Cwde => {
            let _ = writeln!(out, "    eax = (uint32_t)(int32_t)(int16_t)(eax & 0xFFFFu);");
            return true;
        }
        Mnemonic::Cbw => {
            let _ = writeln!(
                out,
                "    eax = (eax & 0xFFFF0000u) | ((uint16_t)(int16_t)(int8_t)(eax & 0xFFu));"
            );
            return true;
        }
        Mnemonic::Cwd => {
            let _ = writeln!(
                out,
                "    edx = (edx & 0xFFFF0000u) | ((eax & 0x8000u) ? 0xFFFFu : 0u);"
            );
            return true;
        }
        Mnemonic::Sahf => {
            let _ = writeln!(
                out,
                "    {{ uint32_t _ah = (eax >> 8) & 0xFFu; cf = _ah & 1u; pf = (_ah >> 2) & 1u; af = (_ah >> 4) & 1u; zf = (_ah >> 6) & 1u; sf = (_ah >> 7) & 1u; }}"
            );
            return true;
        }
        Mnemonic::Lahf => {
            let _ = writeln!(
                out,
                "    {{ uint32_t _ah = 0x02u | (cf & 1u) | ((pf & 1u) << 2) | ((af & 1u) << 4) | ((zf & 1u) << 6) | ((sf & 1u) << 7); eax = (eax & 0xFFFF00FFu) | (_ah << 8); }}"
            );
            return true;
        }
        Mnemonic::Push => {
            if let Some(src) = read_op(insn, 0, None) {
                emit_push32(out, &src);
                return true;
            }
        }
        Mnemonic::Pop => {
            if let Some(dst_w) = write_op(insn, 0, "_t", None) {
                emit_pop32(out, &dst_w);
                return true;
            }
        }
        Mnemonic::Pushad => {
            let _ = writeln!(
                out,
                "    _t = esp; esp -= 4u; vibe_w32(cpu, mem, esp, eax); esp -= 4u; vibe_w32(cpu, mem, esp, ecx); esp -= 4u; vibe_w32(cpu, mem, esp, edx); esp -= 4u; vibe_w32(cpu, mem, esp, ebx); esp -= 4u; vibe_w32(cpu, mem, esp, _t); esp -= 4u; vibe_w32(cpu, mem, esp, ebp); esp -= 4u; vibe_w32(cpu, mem, esp, esi); esp -= 4u; vibe_w32(cpu, mem, esp, edi);"
            );
            return true;
        }
        Mnemonic::Popad => {
            let _ = writeln!(
                out,
                "    edi = vibe_r32(cpu, mem, esp); esp += 4u; esi = vibe_r32(cpu, mem, esp); esp += 4u; ebp = vibe_r32(cpu, mem, esp); esp += 4u; esp += 4u; ebx = vibe_r32(cpu, mem, esp); esp += 4u; edx = vibe_r32(cpu, mem, esp); esp += 4u; ecx = vibe_r32(cpu, mem, esp); esp += 4u; eax = vibe_r32(cpu, mem, esp); esp += 4u;"
            );
            return true;
        }
        Mnemonic::Pushfd => {
            let _ = writeln!(
                out,
                "    _t = vibe_pack_flags(cpu->eflags, cf, pf, af, zf, sf, df, of); esp -= 4u; vibe_w32(cpu, mem, esp, _t);"
            );
            return true;
        }
        Mnemonic::Popfd => {
            let _ = writeln!(
                out,
                "    _t = vibe_r32(cpu, mem, esp); esp += 4u; cpu->eflags = _t; cf = (_t >> 0) & 1u; pf = (_t >> 2) & 1u; af = (_t >> 4) & 1u; zf = (_t >> 6) & 1u; sf = (_t >> 7) & 1u; df = (_t >> 10) & 1u; of = (_t >> 11) & 1u;"
            );
            return true;
        }
        Mnemonic::Mov => {
            if let (Some(bits), Some(src)) = (op_size_bits(insn, 0), read_op(insn, 1, op_size_bits(insn, 0))) {
                if let Some(w) = write_op(insn, 0, &src, Some(bits)) {
                    let _ = writeln!(out, "    {}", w);
                    return true;
                }
            }
        }
        Mnemonic::Movzx => {
            if let (Some(dst_bits), Some(src_bits)) = (op_size_bits(insn, 0), op_size_bits(insn, 1)) {
                if let Some(src) = read_op(insn, 1, Some(src_bits)) {
                    let expr = match src_bits {
                        8 => format!("(({}) & 0xFFu)", src),
                        16 => format!("(({}) & 0xFFFFu)", src),
                        _ => src,
                    };
                    if let Some(w) = write_op(insn, 0, &expr, Some(dst_bits)) {
                        let _ = writeln!(out, "    {}", w);
                        return true;
                    }
                }
            }
        }
        Mnemonic::Movsx => {
            if let (Some(dst_bits), Some(src_bits)) = (op_size_bits(insn, 0), op_size_bits(insn, 1)) {
                if let Some(src) = read_op(insn, 1, Some(src_bits)) {
                    let expr = match src_bits {
                        8 => format!("(uint32_t)(int32_t)(int8_t)({})", src),
                        16 => format!("(uint32_t)(int32_t)(int16_t)({})", src),
                        _ => src,
                    };
                    if let Some(w) = write_op(insn, 0, &expr, Some(dst_bits)) {
                        let _ = writeln!(out, "    {}", w);
                        return true;
                    }
                }
            }
        }
        Mnemonic::Lea => {
            if let (Some(addr), Some(bits)) = (mem_addr_expr(insn), op_size_bits(insn, 0)) {
                if let Some(w) = write_op(insn, 0, &addr, Some(bits)) {
                    let _ = writeln!(out, "    {}", w);
                    return true;
                }
            }
        }
        Mnemonic::Xchg => {
            if let (Some(bits), Some(a), Some(b)) = (
                op_size_bits(insn, 0),
                read_op(insn, 0, op_size_bits(insn, 0)),
                read_op(insn, 1, op_size_bits(insn, 0)),
            ) {
                if let (Some(wa), Some(wb)) = (
                    write_op(insn, 0, "_b", Some(bits)),
                    write_op(insn, 1, "_a", Some(bits)),
                ) {
                    let _ = writeln!(out, "    _a = {}; _b = {}; {} {}", a, b, wa, wb);
                    return true;
                }
            }
        }
        Mnemonic::Bswap => {
            if let Some(src) = read_op(insn, 0, Some(32)) {
                if let Some(w) = write_op(insn, 0, &format!("__builtin_bswap32({})", src), Some(32))
                {
                    let _ = writeln!(out, "    {}", w);
                    return true;
                }
            }
        }
        Mnemonic::Add | Mnemonic::Adc | Mnemonic::Sub | Mnemonic::Sbb | Mnemonic::Cmp => {
            if let (Some(bits), Some(a), Some(b)) = (
                op_size_bits(insn, 0),
                read_op(insn, 0, op_size_bits(insn, 0)),
                read_op(insn, 1, op_size_bits(insn, 0)),
            ) {
                let mask = size_mask(bits);
                let sb = sign_bit(bits);
                let _ = writeln!(out, "    _a = ({}) & {mask}; _b = ({}) & {mask};", a, b);
                match m {
                    Mnemonic::Add => {
                        let _ = writeln!(out, "    _r = (_a + _b) & {mask};");
                        let _ = writeln!(out, "    cf = (_r < _a); of = (((~(_a ^ _b)) & (_a ^ _r)) & {sb}) != 0u;");
                    }
                    Mnemonic::Adc => {
                        let _ = writeln!(
                            out,
                            "    {{ uint64_t _w = (uint64_t)_a + (uint64_t)_b + (uint64_t)cf; _r = (uint32_t)_w & {mask}; cf = (_w >> {bits}) != 0u; }}"
                        );
                        let _ = writeln!(out, "    of = (((~(_a ^ _b)) & (_a ^ _r)) & {sb}) != 0u;");
                    }
                    Mnemonic::Sub | Mnemonic::Cmp => {
                        let _ = writeln!(out, "    _r = (_a - _b) & {mask};");
                        let _ = writeln!(out, "    cf = (_a < _b); of = (((_a ^ _b) & (_a ^ _r)) & {sb}) != 0u;");
                    }
                    Mnemonic::Sbb => {
                        let _ = writeln!(
                            out,
                            "    {{ uint64_t _w = (uint64_t)_a - (uint64_t)_b - (uint64_t)cf; _r = (uint32_t)_w & {mask}; cf = (_w >> {bits}) != 0u; }}"
                        );
                        let _ = writeln!(out, "    of = (((_a ^ _b) & (_a ^ _r)) & {sb}) != 0u;");
                    }
                    _ => unreachable!(),
                }
                let _ = writeln!(out, "    af = (((_a ^ _b ^ _r) >> 4) & 1u);");
                emit_szp(out, bits);
                if m != Mnemonic::Cmp {
                    if let Some(w) = write_op(insn, 0, "_r", Some(bits)) {
                        let _ = writeln!(out, "    {}", w);
                    } else {
                        return false;
                    }
                }
                return true;
            }
        }
        Mnemonic::And | Mnemonic::Or | Mnemonic::Xor | Mnemonic::Test => {
            if let (Some(bits), Some(a), Some(b)) = (
                op_size_bits(insn, 0),
                read_op(insn, 0, op_size_bits(insn, 0)),
                read_op(insn, 1, op_size_bits(insn, 0)),
            ) {
                let op = match m {
                    Mnemonic::And | Mnemonic::Test => "&",
                    Mnemonic::Or => "|",
                    Mnemonic::Xor => "^",
                    _ => unreachable!(),
                };
                let mask = size_mask(bits);
                let _ = writeln!(
                    out,
                    "    _r = (({}) {op} ({})) & {mask}; cf = 0u; of = 0u;",
                    a, b
                );
                emit_szp(out, bits);
                if m != Mnemonic::Test {
                    if let Some(w) = write_op(insn, 0, "_r", Some(bits)) {
                        let _ = writeln!(out, "    {}", w);
                    } else {
                        return false;
                    }
                }
                return true;
            }
        }
        Mnemonic::Inc | Mnemonic::Dec => {
            if let (Some(bits), Some(a)) = (op_size_bits(insn, 0), read_op(insn, 0, op_size_bits(insn, 0))) {
                let mask = size_mask(bits);
                let sb = sign_bit(bits);
                if m == Mnemonic::Inc {
                    let _ = writeln!(
                        out,
                        "    _a = ({}) & {mask}; _r = (_a + 1u) & {mask}; af = ((_a & 0x0Fu) == 0x0Fu); of = (_r == {sb});",
                        a
                    );
                } else {
                    let _ = writeln!(
                        out,
                        "    _a = ({}) & {mask}; _r = (_a - 1u) & {mask}; af = ((_a & 0x0Fu) == 0x00u); of = (_a == {sb});",
                        a
                    );
                }
                emit_szp(out, bits);
                if let Some(w) = write_op(insn, 0, "_r", Some(bits)) {
                    let _ = writeln!(out, "    {}", w);
                    return true;
                }
            }
        }
        Mnemonic::Not => {
            if let (Some(bits), Some(a)) = (op_size_bits(insn, 0), read_op(insn, 0, op_size_bits(insn, 0))) {
                if let Some(w) = write_op(insn, 0, &format!("(~({})) & {}", a, size_mask(bits)), Some(bits)) {
                    let _ = writeln!(out, "    {}", w);
                    return true;
                }
            }
        }
        Mnemonic::Neg => {
            if let (Some(bits), Some(a)) = (op_size_bits(insn, 0), read_op(insn, 0, op_size_bits(insn, 0))) {
                let mask = size_mask(bits);
                let sb = sign_bit(bits);
                let _ = writeln!(
                    out,
                    "    _a = ({}) & {mask}; _r = (0u - _a) & {mask}; cf = (_a != 0u); af = ((_a & 0x0Fu) != 0u); of = (_a == {sb});",
                    a
                );
                emit_szp(out, bits);
                if let Some(w) = write_op(insn, 0, "_r", Some(bits)) {
                    let _ = writeln!(out, "    {}", w);
                    return true;
                }
            }
        }
        Mnemonic::Shl | Mnemonic::Sal | Mnemonic::Shr | Mnemonic::Sar => {
            if let (Some(bits), Some(a), Some(cnt)) = (
                op_size_bits(insn, 0),
                read_op(insn, 0, op_size_bits(insn, 0)),
                read_op(insn, 1, Some(8)),
            ) {
                let mask = size_mask(bits);
                let _ = writeln!(out, "    _a = ({}) & {mask}; _b = ({}) & 31u;", a, cnt);
                let _ = writeln!(out, "    if (_b != 0u) {{");
                match m {
                    Mnemonic::Shl | Mnemonic::Sal => {
                        let _ = writeln!(
                            out,
                            "        cf = (_b <= {bits}u) ? ((_a >> ({bits}u - _b)) & 1u) : 0u; _r = (_a << _b) & {mask};"
                        );
                        let _ = writeln!(out, "        of = ((_r >> ({bits}u - 1u)) & 1u) ^ cf;");
                    }
                    Mnemonic::Shr => {
                        let _ = writeln!(
                            out,
                            "        cf = (_b <= {bits}u) ? ((_a >> (_b - 1u)) & 1u) : 0u; _r = _a >> _b;"
                        );
                        let _ = writeln!(out, "        of = (_a >> ({bits}u - 1u)) & 1u;");
                    }
                    Mnemonic::Sar => {
                        let cast = match bits {
                            8 => "int8_t",
                            16 => "int16_t",
                            _ => "int32_t",
                        };
                        let _ = writeln!(
                            out,
                            "        cf = (_b < {bits}u) ? ((_a >> (_b - 1u)) & 1u) : ((_a >> ({bits}u - 1u)) & 1u); _r = (uint32_t)(({cast})_a >> (_b < {bits}u ? _b : ({bits}u - 1u))) & {mask}; of = 0u;"
                        );
                    }
                    _ => unreachable!(),
                }
                let _ = writeln!(out, "    af = (((_a ^ _b ^ _r) >> 4) & 1u);");
                emit_szp(out, bits);
                if let Some(w) = write_op(insn, 0, "_r", Some(bits)) {
                    let _ = writeln!(out, "        {}", w);
                    let _ = writeln!(out, "    }}");
                    return true;
                }
            }
        }
        Mnemonic::Rol | Mnemonic::Ror => {
            if let (Some(bits), Some(a), Some(cnt)) = (
                op_size_bits(insn, 0),
                read_op(insn, 0, op_size_bits(insn, 0)),
                read_op(insn, 1, Some(8)),
            ) {
                let mask = size_mask(bits);
                let _ = writeln!(out, "    _a = ({}) & {mask}; _b = (({}) & 31u) % {bits}u;", a, cnt);
                let _ = writeln!(out, "    if (_b != 0u) {{");
                if m == Mnemonic::Rol {
                    let _ = writeln!(
                        out,
                        "        _r = ((_a << _b) | (_a >> ({bits}u - _b))) & {mask}; cf = _r & 1u; of = ((_r >> ({bits}u - 1u)) & 1u) ^ cf;"
                    );
                } else {
                    let _ = writeln!(
                        out,
                        "        _r = ((_a >> _b) | (_a << ({bits}u - _b))) & {mask}; cf = (_r >> ({bits}u - 1u)) & 1u; of = cf ^ ((_r >> ({bits}u - 2u)) & 1u);"
                    );
                }
                if let Some(w) = write_op(insn, 0, "_r", Some(bits)) {
                    let _ = writeln!(out, "        {}", w);
                    let _ = writeln!(out, "    }}");
                    return true;
                }
            }
        }
        Mnemonic::Mul => {
            if let (Some(bits), Some(src)) = (op_size_bits(insn, 0), read_op(insn, 0, op_size_bits(insn, 0))) {
                match bits {
                    32 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint64_t _w = (uint64_t)eax * (uint64_t)({}); eax = (uint32_t)_w; edx = (uint32_t)(_w >> 32); cf = of = (edx != 0u); }}",
                            src
                        );
                        return true;
                    }
                    16 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint32_t _w = (eax & 0xFFFFu) * (({}) & 0xFFFFu); eax = (eax & 0xFFFF0000u) | (_w & 0xFFFFu); edx = (edx & 0xFFFF0000u) | ((_w >> 16) & 0xFFFFu); cf = of = ((_w >> 16) != 0u); }}",
                            src
                        );
                        return true;
                    }
                    8 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint32_t _w = (eax & 0xFFu) * (({}) & 0xFFu); eax = (eax & 0xFFFF0000u) | (_w & 0xFFFFu); cf = of = ((_w >> 8) != 0u); }}",
                            src
                        );
                        return true;
                    }
                    _ => {}
                }
            }
        }
        Mnemonic::Imul => {
            if insn.op_count() == 1 {
                if let (Some(bits), Some(src)) = (op_size_bits(insn, 0), read_op(insn, 0, op_size_bits(insn, 0))) {
                    match bits {
                        32 => {
                            let _ = writeln!(
                                out,
                                "    {{ int64_t _w = (int64_t)(int32_t)eax * (int64_t)(int32_t)({}); eax = (uint32_t)_w; edx = (uint32_t)((uint64_t)_w >> 32); cf = of = (_w != (int64_t)(int32_t)eax); }}",
                                src
                            );
                            return true;
                        }
                        16 => {
                            let _ = writeln!(
                                out,
                                "    {{ int32_t _w = (int32_t)(int16_t)(eax & 0xFFFFu) * (int32_t)(int16_t)({}); eax = (eax & 0xFFFF0000u) | ((uint32_t)_w & 0xFFFFu); edx = (edx & 0xFFFF0000u) | (((uint32_t)_w >> 16) & 0xFFFFu); cf = of = (_w != (int32_t)(int16_t)(eax & 0xFFFFu)); }}",
                                src
                            );
                            return true;
                        }
                        8 => {
                            let _ = writeln!(
                                out,
                                "    {{ int16_t _w = (int16_t)(int8_t)(eax & 0xFFu) * (int16_t)(int8_t)({}); eax = (eax & 0xFFFF0000u) | ((uint32_t)(uint16_t)_w); cf = of = (_w != (int16_t)(int8_t)(eax & 0xFFu)); }}",
                                src
                            );
                            return true;
                        }
                        _ => {}
                    }
                }
            } else if insn.op_count() == 2 {
                if let (Some(bits), Some(a), Some(b)) = (
                    op_size_bits(insn, 0),
                    read_op(insn, 0, op_size_bits(insn, 0)),
                    read_op(insn, 1, op_size_bits(insn, 0)),
                ) {
                    if bits == 32 {
                        if let Some(w) = write_op(insn, 0, "(uint32_t)_w", Some(32)) {
                            let _ = writeln!(
                                out,
                                "    {{ int64_t _w = (int64_t)(int32_t)({}) * (int64_t)(int32_t)({}); {} cf = of = (_w != (int64_t)(int32_t)_w); }}",
                                a, b, w
                            );
                            return true;
                        }
                    } else if bits == 16 {
                        if let Some(w) = write_op(insn, 0, "(uint32_t)_w", Some(16)) {
                            let _ = writeln!(
                                out,
                                "    {{ int32_t _w = (int32_t)(int16_t)({}) * (int32_t)(int16_t)({}); {} cf = of = (_w != (int32_t)(int16_t)_w); }}",
                                a, b, w
                            );
                            return true;
                        }
                    }
                }
            } else if insn.op_count() == 3 {
                if let (Some(bits), Some(a), Some(b)) = (
                    op_size_bits(insn, 0),
                    read_op(insn, 1, op_size_bits(insn, 0)),
                    read_op(insn, 2, op_size_bits(insn, 0)),
                ) {
                    if bits == 32 {
                        if let Some(w) = write_op(insn, 0, "(uint32_t)_w", Some(32)) {
                            let _ = writeln!(
                                out,
                                "    {{ int64_t _w = (int64_t)(int32_t)({}) * (int64_t)(int32_t)({}); {} cf = of = (_w != (int64_t)(int32_t)_w); }}",
                                a, b, w
                            );
                            return true;
                        }
                    } else if bits == 16 {
                        if let Some(w) = write_op(insn, 0, "(uint32_t)_w", Some(16)) {
                            let _ = writeln!(
                                out,
                                "    {{ int32_t _w = (int32_t)(int16_t)({}) * (int32_t)(int16_t)({}); {} cf = of = (_w != (int32_t)(int16_t)_w); }}",
                                a, b, w
                            );
                            return true;
                        }
                    }
                }
            }
        }
        Mnemonic::Div => {
            if let (Some(bits), Some(src)) = (op_size_bits(insn, 0), read_op(insn, 0, op_size_bits(insn, 0))) {
                match bits {
                    32 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint32_t _d = ({}); if (_d == 0u) {{ VIBE_SAVE_STATE(0x{:08X}u); vibe_fallback(0x{:08X}u, cpu); return; }} uint64_t _n = ((uint64_t)edx << 32) | eax; eax = (uint32_t)(_n / _d); edx = (uint32_t)(_n % _d); }}",
                            src, va, va
                        );
                        return true;
                    }
                    16 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint32_t _d = ({}) & 0xFFFFu; uint32_t _n = ((edx & 0xFFFFu) << 16) | (eax & 0xFFFFu); if (_d == 0u || (_n / _d) > 0xFFFFu) {{ VIBE_SAVE_STATE(0x{:08X}u); vibe_fallback(0x{:08X}u, cpu); return; }} eax = (eax & 0xFFFF0000u) | ((_n / _d) & 0xFFFFu); edx = (edx & 0xFFFF0000u) | ((_n % _d) & 0xFFFFu); }}",
                            src, va, va
                        );
                        return true;
                    }
                    8 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint32_t _d = ({}) & 0xFFu; uint32_t _n = eax & 0xFFFFu; if (_d == 0u || (_n / _d) > 0xFFu) {{ VIBE_SAVE_STATE(0x{:08X}u); vibe_fallback(0x{:08X}u, cpu); return; }} eax = (eax & 0xFFFF0000u) | (((_n % _d) & 0xFFu) << 8) | ((_n / _d) & 0xFFu); }}",
                            src, va, va
                        );
                        return true;
                    }
                    _ => {}
                }
            }
        }
        Mnemonic::Idiv => {
            if let (Some(bits), Some(src)) = (op_size_bits(insn, 0), read_op(insn, 0, op_size_bits(insn, 0))) {
                match bits {
                    32 => {
                        let _ = writeln!(
                            out,
                            "    {{ int32_t _d = (int32_t)({}); if (_d == 0) {{ VIBE_SAVE_STATE(0x{:08X}u); vibe_fallback(0x{:08X}u, cpu); return; }} int64_t _n = (int64_t)(((uint64_t)edx << 32) | eax); eax = (uint32_t)(_n / _d); edx = (uint32_t)(_n % _d); }}",
                            src, va, va
                        );
                        return true;
                    }
                    16 => {
                        let _ = writeln!(
                            out,
                            "    {{ int32_t _d = (int32_t)(int16_t)({}); int32_t _n = (int32_t)(((edx & 0xFFFFu) << 16) | (eax & 0xFFFFu)); if (_d == 0 || (_n == (int32_t)0x80000000u && _d == -1)) {{ VIBE_SAVE_STATE(0x{:08X}u); vibe_fallback(0x{:08X}u, cpu); return; }} int32_t _q = _n / _d, _rm = _n % _d; if (_q < -32768 || _q > 32767) {{ VIBE_SAVE_STATE(0x{:08X}u); vibe_fallback(0x{:08X}u, cpu); return; }} eax = (eax & 0xFFFF0000u) | ((uint32_t)_q & 0xFFFFu); edx = (edx & 0xFFFF0000u) | ((uint32_t)_rm & 0xFFFFu); }}",
                            src, va, va, va, va
                        );
                        return true;
                    }
                    8 => {
                        let _ = writeln!(
                            out,
                            "    {{ int32_t _d = (int32_t)(int8_t)({}); int32_t _n = (int32_t)(int16_t)(eax & 0xFFFFu); if (_d == 0 || (_n == -32768 && _d == -1)) {{ VIBE_SAVE_STATE(0x{:08X}u); vibe_fallback(0x{:08X}u, cpu); return; }} int32_t _q = _n / _d, _rm = _n % _d; if (_q < -128 || _q > 127) {{ VIBE_SAVE_STATE(0x{:08X}u); vibe_fallback(0x{:08X}u, cpu); return; }} eax = (eax & 0xFFFF0000u) | (((uint32_t)_rm & 0xFFu) << 8) | ((uint32_t)_q & 0xFFu); }}",
                            src, va, va, va, va
                        );
                        return true;
                    }
                    _ => {}
                }
            }
        }
        Mnemonic::Bt | Mnemonic::Bts | Mnemonic::Btr | Mnemonic::Btc => {
            if let (Some(bits), Some(bit_expr)) = (op_size_bits(insn, 0), read_op(insn, 1, None)) {
                let mask = size_mask(bits);
                let shift_mask = bits - 1;
                if insn.op_kind(0) == OpKind::Register {
                    if let Some(val_expr) = read_op(insn, 0, Some(bits)) {
                        let _ = writeln!(
                            out,
                            "    _a = ({}) & {mask}; _b = ({}) & {shift_mask}u; cf = (_a >> _b) & 1u;",
                            val_expr, bit_expr
                        );
                        if m != Mnemonic::Bt {
                            let op_expr = match m {
                                Mnemonic::Bts => "_a | (1u << _b)",
                                Mnemonic::Btr => "_a & ~(1u << _b)",
                                Mnemonic::Btc => "_a ^ (1u << _b)",
                                _ => unreachable!(),
                            };
                            if let Some(w) = write_op(insn, 0, op_expr, Some(bits)) {
                                let _ = writeln!(out, "    {}", w);
                            } else {
                                return false;
                            }
                        }
                        return true;
                    }
                } else if insn.op_kind(0) == OpKind::Memory {
                    if let Some(addr_expr) = mem_addr_expr(insn) {
                        if matches!(insn.op_kind(1), OpKind::Immediate8 | OpKind::Immediate8_2nd) {
                            let _ = writeln!(
                                out,
                                "    {{ uint32_t _addr = ({}); _b = ({}) & {shift_mask}u; uint32_t _byte_addr = _addr + (_b >> 3); uint8_t _bv = vibe_r8(cpu, mem, _byte_addr); cf = (_bv >> (_b & 7u)) & 1u;",
                                addr_expr, bit_expr
                            );
                            match m {
                                Mnemonic::Bt => {}
                                Mnemonic::Bts => {
                                    let _ = writeln!(out, "        vibe_w8(cpu, mem, _byte_addr, (uint8_t)(_bv | (1u << (_b & 7u))));");
                                }
                                Mnemonic::Btr => {
                                    let _ = writeln!(out, "        vibe_w8(cpu, mem, _byte_addr, (uint8_t)(_bv & ~(1u << (_b & 7u))));");
                                }
                                Mnemonic::Btc => {
                                    let _ = writeln!(out, "        vibe_w8(cpu, mem, _byte_addr, (uint8_t)(_bv ^ (1u << (_b & 7u))));");
                                }
                                _ => unreachable!(),
                            }
                            let _ = writeln!(out, "    }}");
                            return true;
                        } else {
                            let _ = writeln!(
                                out,
                                "    {{ uint32_t _addr = ({}); uint32_t _boff = (uint32_t)({}); uint32_t _byte_off = (_boff >> 3) | ((_boff & 0x80000000u) ? 0xE0000000u : 0u); uint32_t _byte_addr = _addr + _byte_off; uint8_t _bv = vibe_r8(cpu, mem, _byte_addr); cf = (_bv >> (_boff & 7u)) & 1u;",
                                addr_expr, bit_expr
                            );
                            match m {
                                Mnemonic::Bt => {}
                                Mnemonic::Bts => {
                                    let _ = writeln!(out, "        vibe_w8(cpu, mem, _byte_addr, (uint8_t)(_bv | (1u << (_boff & 7u))));");
                                }
                                Mnemonic::Btr => {
                                    let _ = writeln!(out, "        vibe_w8(cpu, mem, _byte_addr, (uint8_t)(_bv & ~(1u << (_boff & 7u))));");
                                }
                                Mnemonic::Btc => {
                                    let _ = writeln!(out, "        vibe_w8(cpu, mem, _byte_addr, (uint8_t)(_bv ^ (1u << (_boff & 7u))));");
                                }
                                _ => unreachable!(),
                            }
                            let _ = writeln!(out, "    }}");
                            return true;
                        }
                    }
                }
            }
        }
        Mnemonic::Bsf | Mnemonic::Bsr => {
            if let (Some(bits), Some(src)) = (
                op_size_bits(insn, 0),
                read_op(insn, 1, op_size_bits(insn, 0)),
            ) {
                let mask = size_mask(bits);
                let compute = if m == Mnemonic::Bsf {
                    "(uint32_t)__builtin_ctz(_a)"
                } else {
                    "(31u - (uint32_t)__builtin_clz(_a))"
                };
                if let Some(w) = write_op(insn, 0, compute, Some(bits)) {
                    let _ = writeln!(
                        out,
                        "    _a = ({}) & {mask}; if (_a == 0u) {{ zf = 1u; }} else {{ zf = 0u; {} }}",
                        src, w
                    );
                    return true;
                }
            }
        }
        Mnemonic::Stosd => {
            if insn.has_rep_prefix() {
                let _ = writeln!(
                    out,
                    "    while (ecx != 0u) {{ vibe_w32(cpu, mem, edi, eax); edi += df ? (uint32_t)-4 : 4u; ecx--; }}"
                );
            } else {
                let _ = writeln!(
                    out,
                    "    vibe_w32(cpu, mem, edi, eax); edi += df ? (uint32_t)-4 : 4u;"
                );
            }
            return true;
        }
        Mnemonic::Stosw => {
            if insn.has_rep_prefix() {
                let _ = writeln!(
                    out,
                    "    while (ecx != 0u) {{ vibe_w16(cpu, mem, edi, (uint16_t)eax); edi += df ? (uint32_t)-2 : 2u; ecx--; }}"
                );
            } else {
                let _ = writeln!(
                    out,
                    "    vibe_w16(cpu, mem, edi, (uint16_t)eax); edi += df ? (uint32_t)-2 : 2u;"
                );
            }
            return true;
        }
        Mnemonic::Stosb => {
            if insn.has_rep_prefix() {
                let _ = writeln!(
                    out,
                    "    while (ecx != 0u) {{ vibe_w8(cpu, mem, edi, (uint8_t)eax); edi += df ? (uint32_t)-1 : 1u; ecx--; }}"
                );
            } else {
                let _ = writeln!(
                    out,
                    "    vibe_w8(cpu, mem, edi, (uint8_t)eax); edi += df ? (uint32_t)-1 : 1u;"
                );
            }
            return true;
        }
        Mnemonic::Movsd => {
            if insn.has_rep_prefix() {
                let _ = writeln!(
                    out,
                    "    while (ecx != 0u) {{ vibe_w32(cpu, mem, edi, vibe_r32(cpu, mem, esi)); esi += df ? (uint32_t)-4 : 4u; edi += df ? (uint32_t)-4 : 4u; ecx--; }}"
                );
            } else {
                let _ = writeln!(
                    out,
                    "    vibe_w32(cpu, mem, edi, vibe_r32(cpu, mem, esi)); esi += df ? (uint32_t)-4 : 4u; edi += df ? (uint32_t)-4 : 4u;"
                );
            }
            return true;
        }
        Mnemonic::Movsw => {
            if insn.has_rep_prefix() {
                let _ = writeln!(
                    out,
                    "    while (ecx != 0u) {{ vibe_w16(cpu, mem, edi, vibe_r16(cpu, mem, esi)); esi += df ? (uint32_t)-2 : 2u; edi += df ? (uint32_t)-2 : 2u; ecx--; }}"
                );
            } else {
                let _ = writeln!(
                    out,
                    "    vibe_w16(cpu, mem, edi, vibe_r16(cpu, mem, esi)); esi += df ? (uint32_t)-2 : 2u; edi += df ? (uint32_t)-2 : 2u;"
                );
            }
            return true;
        }
        Mnemonic::Movsb => {
            if insn.has_rep_prefix() {
                let _ = writeln!(
                    out,
                    "    while (ecx != 0u) {{ vibe_w8(cpu, mem, edi, vibe_r8(cpu, mem, esi)); esi += df ? (uint32_t)-1 : 1u; edi += df ? (uint32_t)-1 : 1u; ecx--; }}"
                );
            } else {
                let _ = writeln!(
                    out,
                    "    vibe_w8(cpu, mem, edi, vibe_r8(cpu, mem, esi)); esi += df ? (uint32_t)-1 : 1u; edi += df ? (uint32_t)-1 : 1u;"
                );
            }
            return true;
        }
        Mnemonic::Lodsb | Mnemonic::Lodsw | Mnemonic::Lodsd => {
            let (bits, sz, read_fn, dst_assign) = match m {
                Mnemonic::Lodsb => (
                    8u32,
                    1u32,
                    "vibe_r8(cpu, mem, esi)",
                    "eax = (eax & 0xFFFFFF00u) | ((uint32_t)_t & 0xFFu);",
                ),
                Mnemonic::Lodsw => (
                    16u32,
                    2u32,
                    "vibe_r16(cpu, mem, esi)",
                    "eax = (eax & 0xFFFF0000u) | ((uint32_t)_t & 0xFFFFu);",
                ),
                _ => (32u32, 4u32, "vibe_r32(cpu, mem, esi)", "eax = _t;"),
            };
            let _ = bits;
            let body = format!(
                "_t = {read_fn}; {dst_assign} esi += df ? (uint32_t)-{sz} : {sz}u;"
            );
            if insn.has_rep_prefix() {
                let _ = writeln!(out, "    while (ecx != 0u) {{ {body} ecx--; }}");
            } else {
                let _ = writeln!(out, "    {body}");
            }
            return true;
        }
        Mnemonic::Scasb | Mnemonic::Scasw | Mnemonic::Scasd => {
            let (bits, sz, a_expr, b_expr) = match m {
                Mnemonic::Scasb => (8u32, 1u32, "(eax & 0xFFu)", "(uint32_t)vibe_r8(cpu, mem, edi)"),
                Mnemonic::Scasw => (16u32, 2u32, "(eax & 0xFFFFu)", "(uint32_t)vibe_r16(cpu, mem, edi)"),
                _ => (32u32, 4u32, "eax", "vibe_r32(cpu, mem, edi)"),
            };
            let mask = size_mask(bits);
            let sb = sign_bit(bits);
            let step = format!(
                "_a = {a_expr}; _b = {b_expr}; _r = (_a - _b) & {mask}; cf = (_a < _b); of = (((_a ^ _b) & (_a ^ _r)) & {sb}) != 0u; af = (((_a ^ _b ^ _r) >> 4) & 1u); zf = ((_r & {mask}) == 0u); sf = ((_r & {sb}) != 0u); pf = vibe_parity8(_r); edi += df ? (uint32_t)-{sz} : {sz}u;"
            );
            if insn.has_rep_prefix() || insn.has_repe_prefix() {
                let _ = writeln!(out, "    while (ecx != 0u) {{ {step} ecx--; if (zf == 0u) break; }}");
            } else if insn.has_repne_prefix() {
                let _ = writeln!(out, "    while (ecx != 0u) {{ {step} ecx--; if (zf != 0u) break; }}");
            } else {
                let _ = writeln!(out, "    {step}");
            }
            return true;
        }
        Mnemonic::Cmpsb | Mnemonic::Cmpsw | Mnemonic::Cmpsd => {
            let (bits, sz, a_expr, b_expr) = match m {
                Mnemonic::Cmpsb => (
                    8u32,
                    1u32,
                    "(uint32_t)vibe_r8(cpu, mem, esi)",
                    "(uint32_t)vibe_r8(cpu, mem, edi)",
                ),
                Mnemonic::Cmpsw => (
                    16u32,
                    2u32,
                    "(uint32_t)vibe_r16(cpu, mem, esi)",
                    "(uint32_t)vibe_r16(cpu, mem, edi)",
                ),
                _ => (
                    32u32,
                    4u32,
                    "vibe_r32(cpu, mem, esi)",
                    "vibe_r32(cpu, mem, edi)",
                ),
            };
            let mask = size_mask(bits);
            let sb = sign_bit(bits);
            let step = format!(
                "_a = {a_expr}; _b = {b_expr}; _r = (_a - _b) & {mask}; cf = (_a < _b); of = (((_a ^ _b) & (_a ^ _r)) & {sb}) != 0u; af = (((_a ^ _b ^ _r) >> 4) & 1u); zf = ((_r & {mask}) == 0u); sf = ((_r & {sb}) != 0u); pf = vibe_parity8(_r); esi += df ? (uint32_t)-{sz} : {sz}u; edi += df ? (uint32_t)-{sz} : {sz}u;"
            );
            if insn.has_rep_prefix() || insn.has_repe_prefix() {
                let _ = writeln!(out, "    while (ecx != 0u) {{ {step} ecx--; if (zf == 0u) break; }}");
            } else if insn.has_repne_prefix() {
                let _ = writeln!(out, "    while (ecx != 0u) {{ {step} ecx--; if (zf != 0u) break; }}");
            } else {
                let _ = writeln!(out, "    {step}");
            }
            return true;
        }
        Mnemonic::Call => {
            if let Some(target) = li.direct_call_target {
                emit_push32(out, &format!("0x{:08X}u", next_va));
                let _ = writeln!(
                    out,
                    "    VIBE_SAVE_STATE(0x{:08X}u); fn_{:08X}(cpu, mem); VIBE_LOAD_STATE();",
                    next_va, target
                );
                return true;
            }
            if insn.op0_kind() == OpKind::NearBranch32 || insn.op0_kind() == OpKind::NearBranch16 {
                let target = insn.near_branch32();
                emit_push32(out, &format!("0x{:08X}u", next_va));
                let _ = writeln!(
                    out,
                    "    VIBE_SAVE_STATE(0x{:08X}u); vibe_dispatch(0x{:08X}u, cpu, mem); VIBE_LOAD_STATE();",
                    next_va, target
                );
                return true;
            }
            if let Some(target_expr) = read_op(insn, 0, Some(32)) {
                let _ = writeln!(out, "    _t = {};", target_expr);
                emit_push32(out, &format!("0x{:08X}u", next_va));
                let _ = writeln!(
                    out,
                    "    VIBE_SAVE_STATE(0x{:08X}u); vibe_dispatch(_t, cpu, mem); VIBE_LOAD_STATE();",
                    next_va
                );
                return true;
            }
        }
        Mnemonic::Jmp => {
            if matches!(
                insn.op0_kind(),
                OpKind::NearBranch32 | OpKind::NearBranch16
            ) {
                let target = insn.near_branch32();
                if func.blocks.contains_key(&target) {
                    let _ = writeln!(out, "    goto bb_{:08X};", target);
                } else {
                    let _ = writeln!(
                        out,
                        "    VIBE_SAVE_STATE(0x{:08X}u); vibe_dispatch(0x{:08X}u, cpu, mem); return;",
                        target, target
                    );
                }
                return true;
            }
            if let Some(target_expr) = read_op(insn, 0, Some(32)) {
                let _ = writeln!(
                    out,
                    "    _t = {}; VIBE_SAVE_STATE(_t); vibe_dispatch(_t, cpu, mem); return;",
                    target_expr
                );
                return true;
            }
        }
        Mnemonic::Ret => {
            let pop_bytes = if insn.op_count() == 1 {
                insn.immediate16() as u32
            } else {
                0
            };
            let _ = writeln!(
                out,
                "    _t = vibe_r32(cpu, mem, esp); esp += {}; VIBE_SAVE_STATE(_t); return;",
                4u32 + pop_bytes
            );
            return true;
        }
        Mnemonic::Retf => {
            let pop_bytes = if insn.op_count() == 1 {
                insn.immediate16() as u32
            } else {
                0
            };
            let _ = writeln!(
                out,
                "    _t = vibe_r32(cpu, mem, esp); esp += {}; VIBE_SAVE_STATE(_t); return;",
                8u32 + pop_bytes
            );
            return true;
        }
        Mnemonic::Jecxz | Mnemonic::Jcxz => {
            let target = insn.near_branch32();
            let cond = if m == Mnemonic::Jecxz {
                "(ecx == 0u)"
            } else {
                "((ecx & 0xFFFFu) == 0u)"
            };
            if func.blocks.contains_key(&target) {
                let _ = writeln!(out, "    if {} goto bb_{:08X};", cond, target);
            } else {
                let _ = writeln!(
                    out,
                    "    if {} {{ VIBE_SAVE_STATE(0x{:08X}u); vibe_dispatch(0x{:08X}u, cpu, mem); return; }}",
                    cond, target, target
                );
            }
            return true;
        }
        Mnemonic::Loop | Mnemonic::Loope | Mnemonic::Loopne => {
            let target = insn.near_branch32();
            let extra = match m {
                Mnemonic::Loop => "",
                Mnemonic::Loope => " && zf != 0u",
                Mnemonic::Loopne => " && zf == 0u",
                _ => unreachable!(),
            };
            if func.blocks.contains_key(&target) {
                let _ = writeln!(
                    out,
                    "    ecx -= 1u; if (ecx != 0u{}) goto bb_{:08X};",
                    extra, target
                );
            } else {
                let _ = writeln!(
                    out,
                    "    ecx -= 1u; if (ecx != 0u{}) {{ VIBE_SAVE_STATE(0x{:08X}u); vibe_dispatch(0x{:08X}u, cpu, mem); return; }}",
                    extra, target, target
                );
            }
            return true;
        }
        Mnemonic::Jo
        | Mnemonic::Jno
        | Mnemonic::Jb
        | Mnemonic::Jae
        | Mnemonic::Je
        | Mnemonic::Jne
        | Mnemonic::Jbe
        | Mnemonic::Ja
        | Mnemonic::Js
        | Mnemonic::Jns
        | Mnemonic::Jp
        | Mnemonic::Jnp
        | Mnemonic::Jl
        | Mnemonic::Jge
        | Mnemonic::Jle
        | Mnemonic::Jg => {
            let cond = cond_expr(m).unwrap();
            let target = insn.near_branch32();
            if func.blocks.contains_key(&target) {
                let _ = writeln!(out, "    if {} goto bb_{:08X};", cond, target);
            } else {
                let _ = writeln!(
                    out,
                    "    if {} {{ VIBE_SAVE_STATE(0x{:08X}u); vibe_dispatch(0x{:08X}u, cpu, mem); return; }}",
                    cond, target, target
                );
            }
            return true;
        }
        Mnemonic::Cmovo
        | Mnemonic::Cmovno
        | Mnemonic::Cmovb
        | Mnemonic::Cmovae
        | Mnemonic::Cmove
        | Mnemonic::Cmovne
        | Mnemonic::Cmovbe
        | Mnemonic::Cmova
        | Mnemonic::Cmovs
        | Mnemonic::Cmovns
        | Mnemonic::Cmovp
        | Mnemonic::Cmovnp
        | Mnemonic::Cmovl
        | Mnemonic::Cmovge
        | Mnemonic::Cmovle
        | Mnemonic::Cmovg => {
            let cond = cond_expr(m).unwrap();
            if let (Some(bits), Some(src)) = (op_size_bits(insn, 0), read_op(insn, 1, op_size_bits(insn, 0))) {
                if let Some(w) = write_op(insn, 0, &src, Some(bits)) {
                    let _ = writeln!(out, "    if {} {{ {} }}", cond, w);
                    return true;
                }
            }
        }
        Mnemonic::Seto
        | Mnemonic::Setno
        | Mnemonic::Setb
        | Mnemonic::Setae
        | Mnemonic::Sete
        | Mnemonic::Setne
        | Mnemonic::Setbe
        | Mnemonic::Seta
        | Mnemonic::Sets
        | Mnemonic::Setns
        | Mnemonic::Setp
        | Mnemonic::Setnp
        | Mnemonic::Setl
        | Mnemonic::Setge
        | Mnemonic::Setle
        | Mnemonic::Setg => {
            let cond = cond_expr(m).unwrap();
            if let Some(w) = write_op(insn, 0, &format!("({} ? 1u : 0u)", cond), Some(8)) {
                let _ = writeln!(out, "    {}", w);
                return true;
            }
        }
        _ => {}
    }

    // Sound fallback for any unsupported opcode (e.g. x87/SSE/system instruction).
    let _ = writeln!(
        out,
        "    /* 0x{:08X}: fallback {:?} */ VIBE_SAVE_STATE(0x{:08X}u); cpu->halted = 3u; vibe_fallback(0x{:08X}u, cpu); return;",
        va, m, va, va
    );
    false
}

// ---------------------------------------------------------------------------
// x86-64 (PE32+) lifter targeting VibeCpu64
// ---------------------------------------------------------------------------

/// Lift a PE32+ (`0x8664`) or PE32 CFG into C99 targeting `VibeCpu64`
/// (reusing `emit_vibe_cpu64_header()`). Exports `vibe_exec64`,
/// `vibe_dispatch64`, and `vibe_get_entry_va64`.
pub fn lift_program_to_c_64(pe: &LoadedPe, cfg: &ProgramCfg64) -> LiftResult {
    let mut out = String::with_capacity(cfg.total_insns.saturating_mul(180) + 8192);
    let mut stats = LiftStats::default();

    emit_preamble_64(&mut out, pe, cfg);

    // Forward declarations for all lifted functions.
    for &va in cfg.functions.keys() {
        let _ = writeln!(
            out,
            "static void fn64_{:016X}(VibeCpu64 * restrict cpu, uint8_t * restrict mem);",
            va
        );
    }
    let _ = writeln!(
        out,
        "\n__attribute__((export_name(\"vibe_dispatch64\")))\nvoid vibe_dispatch64(uint64_t target, VibeCpu64 * restrict cpu, uint8_t * restrict mem);"
    );
    let _ = writeln!(out);

    for func in cfg.functions.values() {
        if func.blocks.is_empty() {
            continue;
        }
        lift_function_64(&mut out, func, cfg, &mut stats, false);
    }

    emit_dispatch_64(&mut out, cfg);

    let _ = writeln!(
        out,
        "__attribute__((export_name(\"vibe_get_entry_va64\")))\nuint64_t vibe_get_entry_va64(void) {{ return 0x{:016X}ULL; }}\n",
        cfg.entry_va
    );
    let _ = writeln!(
        out,
        "__attribute__((export_name(\"vibe_exec64\")))\nvoid vibe_exec64(VibeCpu64 * restrict cpu, uint8_t * restrict mem) {{"
    );
    if cfg.functions.contains_key(&cfg.entry_va) {
        let _ = writeln!(out, "    fn64_{:016X}(cpu, mem);", cfg.entry_va);
    } else {
        let _ = writeln!(
            out,
            "    vibe_dispatch64(0x{:016X}ULL, cpu, mem);",
            cfg.entry_va
        );
    }
    let _ = writeln!(out, "}}");

    stats.c_lines = out.lines().count();
    LiftOutput {
        c_source: out,
        stats,
    }
}

/// Lift a PE32+ (`0x8664`) or PE32 CFG into multiple N-function C99 translation units
/// targeting `VibeCpu64` and sharing `common.h`.
pub fn lift_program_to_c_64_split(
    pe: &LoadedPe,
    cfg: &ProgramCfg64,
    funcs_per_tu: usize,
) -> SplitLiftOutput {
    let per_tu = funcs_per_tu.max(1);
    let mut stats = LiftStats::default();
    let mut header = String::with_capacity(cfg.functions.len().saturating_mul(96) + 8192);
    header.push_str("#ifndef VIBE_EXE2C_COMMON_H\n#define VIBE_EXE2C_COMMON_H\n\n");
    emit_preamble_64(&mut header, pe, cfg);
    header.push_str("#define VIBE64_FN __attribute__((visibility(\"hidden\")))\n\n");
    for (&va, func) in &cfg.functions {
        if func.blocks.is_empty() {
            continue;
        }
        let _ = writeln!(
            header,
            "VIBE64_FN void fn64_{:016X}(VibeCpu64 * restrict cpu, uint8_t * restrict mem);",
            va
        );
    }
    let _ = writeln!(
        header,
        "\n__attribute__((export_name(\"vibe_dispatch64\")))\nvoid vibe_dispatch64(uint64_t target, VibeCpu64 * restrict cpu, uint8_t * restrict mem);"
    );
    header.push_str("\n#endif /* VIBE_EXE2C_COMMON_H */\n");

    let non_empty: Vec<&LiftedFunction64> = cfg
        .functions
        .values()
        .filter(|f| !f.blocks.is_empty())
        .collect();
    let mut chunks = Vec::with_capacity((non_empty.len() + per_tu - 1) / per_tu);
    for (idx, group) in non_empty.chunks(per_tu).enumerate() {
        let mut src = String::with_capacity(group.len().saturating_mul(2560) + 64);
        src.push_str("#include \"common.h\"\n\n");
        for func in group {
            lift_function_64(&mut src, func, cfg, &mut stats, true);
        }
        chunks.push((format!("chunk_{:04}.c", idx), src));
    }

    let mut dispatch_c = String::with_capacity(cfg.functions.len().saturating_mul(72) + 512);
    dispatch_c.push_str("#include \"common.h\"\n\n");
    emit_dispatch_64(&mut dispatch_c, cfg);
    let _ = writeln!(
        dispatch_c,
        "__attribute__((export_name(\"vibe_get_entry_va64\")))\nuint64_t vibe_get_entry_va64(void) {{ return 0x{:016X}ULL; }}\n",
        cfg.entry_va
    );
    let _ = writeln!(
        dispatch_c,
        "__attribute__((export_name(\"vibe_exec64\")))\nvoid vibe_exec64(VibeCpu64 * restrict cpu, uint8_t * restrict mem) {{"
    );
    if cfg.functions.contains_key(&cfg.entry_va) {
        let _ = writeln!(dispatch_c, "    fn64_{:016X}(cpu, mem);", cfg.entry_va);
    } else {
        let _ = writeln!(
            dispatch_c,
            "    vibe_dispatch64(0x{:016X}ULL, cpu, mem);",
            cfg.entry_va
        );
    }
    let _ = writeln!(dispatch_c, "}}");

    stats.c_lines = header.lines().count()
        + chunks.iter().map(|(_, s)| s.lines().count()).sum::<usize>()
        + dispatch_c.lines().count();

    SplitLiftOutput {
        header,
        chunks,
        dispatch_c,
        stats,
    }
}

fn emit_preamble_64(out: &mut String, pe: &LoadedPe, cfg: &ProgramCfg64) {
    let _ = writeln!(
        out,
        "/* Generated by vibe-exe2c (x86-64) from real PE binary: {} */",
        pe.path
    );
    let _ = writeln!(
        out,
        "/* machine=0x{:04X} image_base=0x{:016X} entry_va=0x{:016X} funcs={} blocks={} insns={} */\n",
        cfg.machine,
        pe.image_base,
        cfg.entry_va,
        cfg.functions.len(),
        cfg.total_blocks,
        cfg.total_insns
    );
    if !cfg.used_thunks.is_empty() {
        let _ = writeln!(out, "/* Resolved IAT thunks used by lifted CFG: */");
        for t in cfg.used_thunks.values() {
            let _ = writeln!(
                out,
                "/*   thunk {} -> {}!{} (IAT VA 0x{:016X}) */",
                t.thunk_id, t.dll, t.name, t.iat_va
            );
        }
        let _ = writeln!(out);
    }

    out.push_str(&emit_vibe_cpu64_header());
    out.push('\n');
    out.push_str(
        r#"__attribute__((import_module("env"), import_name("vibe_hle_call64")))
extern void vibe_hle_call64(uint32_t thunk_id, VibeCpu64 *cpu);

__attribute__((import_module("env"), import_name("vibe_fallback64")))
extern void vibe_fallback64(uint64_t rip, VibeCpu64 *cpu);

#define VIBE64_INLINE static inline __attribute__((always_inline))

#ifdef VIBE_CHECKED_MEM
VIBE64_INLINE int vibe64_mem_in_bounds(const VibeCpu64 *cpu, uint64_t addr, uint64_t width) {
    return addr <= cpu->mem_size && width <= (cpu->mem_size - addr);
}
VIBE64_INLINE void vibe64_mem_trap(VibeCpu64 *cpu, uint64_t addr) {
    cpu->halted = 4u;
    vibe_fallback64(addr, cpu);
}
VIBE64_INLINE uint8_t vibe64_r8(VibeCpu64 *cpu, const uint8_t * restrict mem, uint64_t addr) {
    if (!vibe64_mem_in_bounds(cpu, addr, 1ULL)) { vibe64_mem_trap(cpu, addr); return 0u; }
    return mem[(size_t)addr];
}
VIBE64_INLINE uint16_t vibe64_r16(VibeCpu64 *cpu, const uint8_t * restrict mem, uint64_t addr) {
    if (!vibe64_mem_in_bounds(cpu, addr, 2ULL)) { vibe64_mem_trap(cpu, addr); return 0u; }
    uint16_t v;
    __builtin_memcpy(&v, mem + (size_t)addr, sizeof(v));
    return v;
}
VIBE64_INLINE uint32_t vibe64_r32(VibeCpu64 *cpu, const uint8_t * restrict mem, uint64_t addr) {
    if (!vibe64_mem_in_bounds(cpu, addr, 4ULL)) { vibe64_mem_trap(cpu, addr); return 0u; }
    uint32_t v;
    __builtin_memcpy(&v, mem + (size_t)addr, sizeof(v));
    return v;
}
VIBE64_INLINE uint64_t vibe64_r64(VibeCpu64 *cpu, const uint8_t * restrict mem, uint64_t addr) {
    if (!vibe64_mem_in_bounds(cpu, addr, 8ULL)) { vibe64_mem_trap(cpu, addr); return 0ULL; }
    uint64_t v;
    __builtin_memcpy(&v, mem + (size_t)addr, sizeof(v));
    return v;
}
VIBE64_INLINE void vibe64_w8(VibeCpu64 *cpu, uint8_t * restrict mem, uint64_t addr, uint8_t v) {
    if (!vibe64_mem_in_bounds(cpu, addr, 1ULL)) { vibe64_mem_trap(cpu, addr); return; }
    mem[(size_t)addr] = v;
}
VIBE64_INLINE void vibe64_w16(VibeCpu64 *cpu, uint8_t * restrict mem, uint64_t addr, uint16_t v) {
    if (!vibe64_mem_in_bounds(cpu, addr, 2ULL)) { vibe64_mem_trap(cpu, addr); return; }
    __builtin_memcpy(mem + (size_t)addr, &v, sizeof(v));
}
VIBE64_INLINE void vibe64_w32(VibeCpu64 *cpu, uint8_t * restrict mem, uint64_t addr, uint32_t v) {
    if (!vibe64_mem_in_bounds(cpu, addr, 4ULL)) { vibe64_mem_trap(cpu, addr); return; }
    __builtin_memcpy(mem + (size_t)addr, &v, sizeof(v));
}
VIBE64_INLINE void vibe64_w64(VibeCpu64 *cpu, uint8_t * restrict mem, uint64_t addr, uint64_t v) {
    if (!vibe64_mem_in_bounds(cpu, addr, 8ULL)) { vibe64_mem_trap(cpu, addr); return; }
    __builtin_memcpy(mem + (size_t)addr, &v, sizeof(v));
}
VIBE64_INLINE VibeXmm vibe64_r128(VibeCpu64 *cpu, const uint8_t * restrict mem, uint64_t addr) {
    VibeXmm v = { 0ULL, 0ULL };
    if (!vibe64_mem_in_bounds(cpu, addr, 16ULL)) { vibe64_mem_trap(cpu, addr); return v; }
    __builtin_memcpy(&v.lo, mem + (size_t)addr, 8);
    __builtin_memcpy(&v.hi, mem + (size_t)addr + 8, 8);
    return v;
}
VIBE64_INLINE void vibe64_w128(VibeCpu64 *cpu, uint8_t * restrict mem, uint64_t addr, VibeXmm v) {
    if (!vibe64_mem_in_bounds(cpu, addr, 16ULL)) { vibe64_mem_trap(cpu, addr); return; }
    __builtin_memcpy(mem + (size_t)addr, &v.lo, 8);
    __builtin_memcpy(mem + (size_t)addr + 8, &v.hi, 8);
}
#else
VIBE64_INLINE uint8_t vibe64_r8(VibeCpu64 *cpu, const uint8_t * restrict mem, uint64_t addr) {
    (void)cpu;
    return mem[(size_t)addr];
}
VIBE64_INLINE uint16_t vibe64_r16(VibeCpu64 *cpu, const uint8_t * restrict mem, uint64_t addr) {
    (void)cpu;
    uint16_t v;
    __builtin_memcpy(&v, mem + (size_t)addr, sizeof(v));
    return v;
}
VIBE64_INLINE uint32_t vibe64_r32(VibeCpu64 *cpu, const uint8_t * restrict mem, uint64_t addr) {
    (void)cpu;
    uint32_t v;
    __builtin_memcpy(&v, mem + (size_t)addr, sizeof(v));
    return v;
}
VIBE64_INLINE uint64_t vibe64_r64(VibeCpu64 *cpu, const uint8_t * restrict mem, uint64_t addr) {
    (void)cpu;
    uint64_t v;
    __builtin_memcpy(&v, mem + (size_t)addr, sizeof(v));
    return v;
}
VIBE64_INLINE void vibe64_w8(VibeCpu64 *cpu, uint8_t * restrict mem, uint64_t addr, uint8_t v) {
    (void)cpu;
    mem[(size_t)addr] = v;
}
VIBE64_INLINE void vibe64_w16(VibeCpu64 *cpu, uint8_t * restrict mem, uint64_t addr, uint16_t v) {
    (void)cpu;
    __builtin_memcpy(mem + (size_t)addr, &v, sizeof(v));
}
VIBE64_INLINE void vibe64_w32(VibeCpu64 *cpu, uint8_t * restrict mem, uint64_t addr, uint32_t v) {
    (void)cpu;
    __builtin_memcpy(mem + (size_t)addr, &v, sizeof(v));
}
VIBE64_INLINE void vibe64_w64(VibeCpu64 *cpu, uint8_t * restrict mem, uint64_t addr, uint64_t v) {
    (void)cpu;
    __builtin_memcpy(mem + (size_t)addr, &v, sizeof(v));
}
VIBE64_INLINE VibeXmm vibe64_r128(VibeCpu64 *cpu, const uint8_t * restrict mem, uint64_t addr) {
    (void)cpu;
    VibeXmm v;
    __builtin_memcpy(&v.lo, mem + (size_t)addr, 8);
    __builtin_memcpy(&v.hi, mem + (size_t)addr + 8, 8);
    return v;
}
VIBE64_INLINE void vibe64_w128(VibeCpu64 *cpu, uint8_t * restrict mem, uint64_t addr, VibeXmm v) {
    (void)cpu;
    __builtin_memcpy(mem + (size_t)addr, &v.lo, 8);
    __builtin_memcpy(mem + (size_t)addr + 8, &v.hi, 8);
}
#endif

VIBE64_INLINE uint32_t vibe64_parity8(uint64_t v) {
    uint32_t x = (uint32_t)(v & 0xFFULL);
    x ^= x >> 4;
    x ^= x >> 2;
    x ^= x >> 1;
    return (~x) & 1u;
}

VIBE64_INLINE uint64_t vibe64_pack_flags(uint64_t base, uint32_t cf, uint32_t pf, uint32_t af, uint32_t zf, uint32_t sf, uint32_t df, uint32_t of) {
    uint64_t mask = (1ULL << 0) | (1ULL << 2) | (1ULL << 4) | (1ULL << 6) | (1ULL << 7) | (1ULL << 10) | (1ULL << 11);
    return (base & ~mask) | ((uint64_t)(cf & 1u) << 0) | ((uint64_t)(pf & 1u) << 2) | ((uint64_t)(af & 1u) << 4) | ((uint64_t)(zf & 1u) << 6) | ((uint64_t)(sf & 1u) << 7) | ((uint64_t)(df & 1u) << 10) | ((uint64_t)(of & 1u) << 11);
}

VIBE64_INLINE uint32_t vibe64_imul64_of(int64_t a, int64_t b, int64_t r) {
    if (a == 0 || b == 0) return 0u;
    if (a == -1 && (uint64_t)b == 0x8000000000000000ULL) return 1u;
    if (b == -1 && (uint64_t)a == 0x8000000000000000ULL) return 1u;
    return (r / a != b) ? 1u : 0u;
}

#define VIBE64_LOAD_STATE() \
    rax = cpu->rax; rcx = cpu->rcx; rdx = cpu->rdx; rbx = cpu->rbx; \
    rsp = cpu->rsp; rbp = cpu->rbp; rsi = cpu->rsi; rdi = cpu->rdi; \
    r8 = cpu->r8; r9 = cpu->r9; r10 = cpu->r10; r11 = cpu->r11; \
    r12 = cpu->r12; r13 = cpu->r13; r14 = cpu->r14; r15 = cpu->r15; \
    { uint64_t _f = cpu->rflags; \
      cf = (uint32_t)((_f >> 0) & 1ULL); pf = (uint32_t)((_f >> 2) & 1ULL); \
      af = (uint32_t)((_f >> 4) & 1ULL); zf = (uint32_t)((_f >> 6) & 1ULL); \
      sf = (uint32_t)((_f >> 7) & 1ULL); df = (uint32_t)((_f >> 10) & 1ULL); \
      of = (uint32_t)((_f >> 11) & 1ULL); }

#define VIBE64_SAVE_STATE(next_rip) \
    cpu->rax = rax; cpu->rcx = rcx; cpu->rdx = rdx; cpu->rbx = rbx; \
    cpu->rsp = rsp; cpu->rbp = rbp; cpu->rsi = rsi; cpu->rdi = rdi; \
    cpu->r8 = r8; cpu->r9 = r9; cpu->r10 = r10; cpu->r11 = r11; \
    cpu->r12 = r12; cpu->r13 = r13; cpu->r14 = r14; cpu->r15 = r15; \
    cpu->rip = (next_rip); \
    cpu->rflags = vibe64_pack_flags(cpu->rflags, cf, pf, af, zf, sf, df, of);

"#,
    );
}

fn emit_dispatch_64(out: &mut String, cfg: &ProgramCfg64) {
    let _ = writeln!(
        out,
        "void vibe_dispatch64(uint64_t target, VibeCpu64 * restrict cpu, uint8_t * restrict mem) {{"
    );
    let _ = writeln!(out, "    switch (target) {{");
    for (&va, func) in &cfg.functions {
        if func.blocks.is_empty() {
            continue;
        }
        let _ = writeln!(
            out,
            "    case 0x{:016X}ULL: fn64_{:016X}(cpu, mem); return;",
            va, va
        );
    }
    let _ = writeln!(
        out,
        "    default: cpu->rip = target; cpu->halted = 2u; vibe_fallback64(target, cpu); return;"
    );
    let _ = writeln!(out, "    }}\n}}\n");
}

fn lift_function_64(
    out: &mut String,
    func: &LiftedFunction64,
    cfg: &ProgramCfg64,
    stats: &mut LiftStats,
    external: bool,
) {
    let linkage = if external { "VIBE64_FN" } else { "static" };
    let _ = writeln!(
        out,
        "{} void fn64_{:016X}(VibeCpu64 * restrict cpu, uint8_t * restrict mem) {{",
        linkage, func.entry_va
    );
    let _ = writeln!(
        out,
        "    uint64_t rax, rcx, rdx, rbx, rsp, rbp, rsi, rdi;"
    );
    let _ = writeln!(
        out,
        "    uint64_t r8, r9, r10, r11, r12, r13, r14, r15;"
    );
    let _ = writeln!(out, "    uint32_t cf, pf, af, zf, sf, df, of;");
    let _ = writeln!(out, "    uint64_t _a, _b, _r, _t;");
    let _ = writeln!(out, "    VIBE64_LOAD_STATE();");
    if func.internal_labels.contains(&func.entry_va) {
        let _ = writeln!(out, "bb_{:016X}:", func.entry_va);
    }

    let mut order: Vec<u64> = Vec::with_capacity(func.blocks.len());
    if func.blocks.contains_key(&func.entry_va) {
        order.push(func.entry_va);
    }
    for &va in func.blocks.keys() {
        if va != func.entry_va {
            order.push(va);
        }
    }

    for (idx, &bb_va) in order.iter().enumerate() {
        let bb = &func.blocks[&bb_va];
        if bb_va != func.entry_va && func.internal_labels.contains(&bb_va) {
            let _ = writeln!(out, "bb_{:016X}:", bb_va);
        }

        let mut terminated = false;
        for li in &bb.insns {
            if lift_insn_64(out, li, bb, func, cfg) {
                stats.lifted_insns += 1;
            } else {
                stats.fallback_insns += 1;
                *stats
                    .fallback_mnemonics
                    .entry(format!("{:?}", li.insn.mnemonic()))
                    .or_insert(0) += 1;
                terminated = true;
                break;
            }
            if is_terminator(&li.insn) {
                terminated = true;
            }
        }

        if !terminated {
            if let Some(fall_va) = bb.fallthrough_va {
                let is_next = order.get(idx + 1) == Some(&fall_va);
                if !is_next {
                    if func.blocks.contains_key(&fall_va) {
                        let _ = writeln!(out, "    goto bb_{:016X};", fall_va);
                    } else {
                        let _ = writeln!(
                            out,
                            "    VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_fallback64(0x{:016X}ULL, cpu); return;",
                            fall_va, fall_va
                        );
                    }
                }
            }
        }
    }

    let _ = writeln!(out, "}}\n");
}

fn gpr64_info(r: Register) -> Option<(&'static str, u32, bool)> {
    // Returns (base_reg_name, bit_width, is_high_byte)
    match r {
        Register::AL => Some(("rax", 8, false)),
        Register::CL => Some(("rcx", 8, false)),
        Register::DL => Some(("rdx", 8, false)),
        Register::BL => Some(("rbx", 8, false)),
        Register::SPL => Some(("rsp", 8, false)),
        Register::BPL => Some(("rbp", 8, false)),
        Register::SIL => Some(("rsi", 8, false)),
        Register::DIL => Some(("rdi", 8, false)),
        Register::R8L => Some(("r8", 8, false)),
        Register::R9L => Some(("r9", 8, false)),
        Register::R10L => Some(("r10", 8, false)),
        Register::R11L => Some(("r11", 8, false)),
        Register::R12L => Some(("r12", 8, false)),
        Register::R13L => Some(("r13", 8, false)),
        Register::R14L => Some(("r14", 8, false)),
        Register::R15L => Some(("r15", 8, false)),
        Register::AH => Some(("rax", 8, true)),
        Register::CH => Some(("rcx", 8, true)),
        Register::DH => Some(("rdx", 8, true)),
        Register::BH => Some(("rbx", 8, true)),
        Register::AX => Some(("rax", 16, false)),
        Register::CX => Some(("rcx", 16, false)),
        Register::DX => Some(("rdx", 16, false)),
        Register::BX => Some(("rbx", 16, false)),
        Register::SP => Some(("rsp", 16, false)),
        Register::BP => Some(("rbp", 16, false)),
        Register::SI => Some(("rsi", 16, false)),
        Register::DI => Some(("rdi", 16, false)),
        Register::R8W => Some(("r8", 16, false)),
        Register::R9W => Some(("r9", 16, false)),
        Register::R10W => Some(("r10", 16, false)),
        Register::R11W => Some(("r11", 16, false)),
        Register::R12W => Some(("r12", 16, false)),
        Register::R13W => Some(("r13", 16, false)),
        Register::R14W => Some(("r14", 16, false)),
        Register::R15W => Some(("r15", 16, false)),
        Register::EAX => Some(("rax", 32, false)),
        Register::ECX => Some(("rcx", 32, false)),
        Register::EDX => Some(("rdx", 32, false)),
        Register::EBX => Some(("rbx", 32, false)),
        Register::ESP => Some(("rsp", 32, false)),
        Register::EBP => Some(("rbp", 32, false)),
        Register::ESI => Some(("rsi", 32, false)),
        Register::EDI => Some(("rdi", 32, false)),
        Register::R8D => Some(("r8", 32, false)),
        Register::R9D => Some(("r9", 32, false)),
        Register::R10D => Some(("r10", 32, false)),
        Register::R11D => Some(("r11", 32, false)),
        Register::R12D => Some(("r12", 32, false)),
        Register::R13D => Some(("r13", 32, false)),
        Register::R14D => Some(("r14", 32, false)),
        Register::R15D => Some(("r15", 32, false)),
        Register::RAX => Some(("rax", 64, false)),
        Register::RCX => Some(("rcx", 64, false)),
        Register::RDX => Some(("rdx", 64, false)),
        Register::RBX => Some(("rbx", 64, false)),
        Register::RSP => Some(("rsp", 64, false)),
        Register::RBP => Some(("rbp", 64, false)),
        Register::RSI => Some(("rsi", 64, false)),
        Register::RDI => Some(("rdi", 64, false)),
        Register::R8 => Some(("r8", 64, false)),
        Register::R9 => Some(("r9", 64, false)),
        Register::R10 => Some(("r10", 64, false)),
        Register::R11 => Some(("r11", 64, false)),
        Register::R12 => Some(("r12", 64, false)),
        Register::R13 => Some(("r13", 64, false)),
        Register::R14 => Some(("r14", 64, false)),
        Register::R15 => Some(("r15", 64, false)),
        _ => None,
    }
}

fn read_reg_64(r: Register) -> Option<String> {
    let (name, bits, hi) = gpr64_info(r)?;
    if hi {
        return Some(format!("(({name} >> 8) & 0xFFULL)"));
    }
    match bits {
        8 => Some(format!("({name} & 0xFFULL)")),
        16 => Some(format!("({name} & 0xFFFFULL)")),
        32 => Some(format!("({name} & 0xFFFFFFFFULL)")),
        64 => Some(name.to_string()),
        _ => None,
    }
}

fn write_reg_64(r: Register, val_expr: &str) -> Option<String> {
    let (name, bits, hi) = gpr64_info(r)?;
    if hi {
        return Some(format!(
            "{name} = ({name} & 0xFFFFFFFFFFFF00FFULL) | ((({val_expr}) & 0xFFULL) << 8);"
        ));
    }
    match bits {
        8 => Some(format!(
            "{name} = ({name} & 0xFFFFFFFFFFFFFF00ULL) | (({val_expr}) & 0xFFULL);"
        )),
        16 => Some(format!(
            "{name} = ({name} & 0xFFFFFFFFFFFF0000ULL) | (({val_expr}) & 0xFFFFULL);"
        )),
        // x86-64 architectural rule: writes to 32-bit GPRs zero-extend into 64 bits.
        32 => Some(format!("{name} = (uint64_t)(uint32_t)({val_expr});")),
        64 => Some(format!("{name} = (uint64_t)({val_expr});")),
        _ => None,
    }
}

fn xmm_reg_idx_64(reg: Register) -> Option<usize> {
    if reg.is_xmm() && reg.number() < 16 {
        Some(reg.number())
    } else {
        None
    }
}

fn mem_addr_expr_64(insn: &Instruction) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    match insn.segment_prefix() {
        Register::FS => parts.push("cpu->fs_base".into()),
        Register::GS => parts.push("cpu->gs_base".into()),
        Register::None | Register::DS | Register::SS | Register::ES | Register::CS => {}
        _ => return None,
    }
    let base = insn.memory_base();
    if base == Register::RIP {
        parts.push(format!("0x{:016X}ULL", insn.memory_displacement64()));
        return Some(format!("(uint64_t)({})", parts.join(" + ")));
    }
    if base == Register::EIP {
        parts.push(format!("0x{:08X}ULL", insn.memory_displacement32()));
        return Some(format!("(uint64_t)({})", parts.join(" + ")));
    }
    if base != Register::None {
        parts.push(read_reg_64(base)?);
    }
    let index = insn.memory_index();
    if index != Register::None {
        let idx = read_reg_64(index)?;
        let scale = insn.memory_index_scale();
        if scale == 1 {
            parts.push(idx);
        } else {
            parts.push(format!("({} * {}ULL)", idx, scale));
        }
    }
    let disp = insn.memory_displacement64();
    if disp != 0 || parts.is_empty() {
        parts.push(format!("0x{:016X}ULL", disp));
    }
    Some(format!("(uint64_t)({})", parts.join(" + ")))
}

fn op_size_bits_64(insn: &Instruction, idx: u32) -> Option<u32> {
    match insn.op_kind(idx) {
        OpKind::Register => gpr64_info(insn.op_register(idx)).map(|(_, b, _)| b),
        OpKind::Memory => match insn.memory_size().size() {
            1 => Some(8),
            2 => Some(16),
            4 => Some(32),
            8 => Some(64),
            _ => None,
        },
        OpKind::Immediate8 | OpKind::Immediate8_2nd => Some(8),
        OpKind::Immediate16 | OpKind::Immediate8to16 => Some(16),
        OpKind::Immediate32 | OpKind::Immediate8to32 => Some(32),
        OpKind::Immediate64 | OpKind::Immediate8to64 | OpKind::Immediate32to64 => Some(64),
        _ => None,
    }
}

fn read_op_64(insn: &Instruction, idx: u32, force_bits: Option<u32>) -> Option<String> {
    match insn.op_kind(idx) {
        OpKind::Register => read_reg_64(insn.op_register(idx)),
        OpKind::Immediate8 => Some(format!("0x{:02X}ULL", insn.immediate8())),
        OpKind::Immediate8_2nd => Some(format!("0x{:02X}ULL", insn.immediate8_2nd())),
        OpKind::Immediate16 => Some(format!("0x{:04X}ULL", insn.immediate16())),
        OpKind::Immediate32 => Some(format!("0x{:08X}ULL", insn.immediate32())),
        OpKind::Immediate64 => Some(format!("0x{:016X}ULL", insn.immediate64())),
        OpKind::Immediate8to16 => Some(format!("0x{:04X}ULL", insn.immediate8to16() as u16)),
        OpKind::Immediate8to32 => Some(format!("0x{:08X}ULL", insn.immediate8to32() as u32)),
        OpKind::Immediate8to64 => Some(format!("0x{:016X}ULL", insn.immediate8to64() as u64)),
        OpKind::Immediate32to64 => Some(format!("0x{:016X}ULL", insn.immediate32to64() as u64)),
        OpKind::Memory => {
            let addr = mem_addr_expr_64(insn)?;
            let bits = force_bits.or_else(|| op_size_bits_64(insn, idx))?;
            match bits {
                8 => Some(format!("(uint64_t)vibe64_r8(cpu, mem, {})", addr)),
                16 => Some(format!("(uint64_t)vibe64_r16(cpu, mem, {})", addr)),
                32 => Some(format!("(uint64_t)vibe64_r32(cpu, mem, {})", addr)),
                64 => Some(format!("vibe64_r64(cpu, mem, {})", addr)),
                _ => None,
            }
        }
        _ => None,
    }
}

fn write_op_64(
    insn: &Instruction,
    idx: u32,
    val_expr: &str,
    force_bits: Option<u32>,
) -> Option<String> {
    match insn.op_kind(idx) {
        OpKind::Register => write_reg_64(insn.op_register(idx), val_expr),
        OpKind::Memory => {
            let addr = mem_addr_expr_64(insn)?;
            let bits = force_bits.or_else(|| op_size_bits_64(insn, idx))?;
            match bits {
                8 => Some(format!(
                    "vibe64_w8(cpu, mem, {}, (uint8_t)({}));",
                    addr, val_expr
                )),
                16 => Some(format!(
                    "vibe64_w16(cpu, mem, {}, (uint16_t)({}));",
                    addr, val_expr
                )),
                32 => Some(format!(
                    "vibe64_w32(cpu, mem, {}, (uint32_t)({}));",
                    addr, val_expr
                )),
                64 => Some(format!(
                    "vibe64_w64(cpu, mem, {}, (uint64_t)({}));",
                    addr, val_expr
                )),
                _ => None,
            }
        }
        _ => None,
    }
}

fn size_mask_64(bits: u32) -> &'static str {
    match bits {
        8 => "0xFFULL",
        16 => "0xFFFFULL",
        32 => "0xFFFFFFFFULL",
        _ => "0xFFFFFFFFFFFFFFFFULL",
    }
}

fn sign_bit_64(bits: u32) -> &'static str {
    match bits {
        8 => "0x80ULL",
        16 => "0x8000ULL",
        32 => "0x80000000ULL",
        _ => "0x8000000000000000ULL",
    }
}

fn emit_szp_64(out: &mut String, bits: u32) {
    let m = size_mask_64(bits);
    let sb = sign_bit_64(bits);
    let _ = writeln!(
        out,
        "    zf = ((_r & {m}) == 0ULL); sf = ((_r & {sb}) != 0ULL); pf = vibe64_parity8(_r);"
    );
}

fn emit_push64(out: &mut String, val: &str) {
    let _ = writeln!(
        out,
        "    rsp -= 8ULL; vibe64_w64(cpu, mem, rsp, (uint64_t)({}));",
        val
    );
}

fn emit_pop64(out: &mut String, dst_assign: &str) {
    let _ = writeln!(
        out,
        "    _t = vibe64_r64(cpu, mem, rsp); rsp += 8ULL; {}",
        dst_assign
    );
}

fn lift_insn_64(
    out: &mut String,
    li: &LiftedInsn64,
    bb: &BasicBlock64,
    func: &LiftedFunction64,
    _cfg: &ProgramCfg64,
) -> bool {
    let insn = &li.insn;
    let va = li.va;
    let next_va = insn.next_ip();
    let m = insn.mnemonic();

    // Fast path: IAT call or jump stub resolved by CFG discovery.
    if let Some(thunk_id) = li.iat_thunk {
        let is_call = matches!(m, Mnemonic::Call);
        if is_call {
            emit_push64(out, &format!("0x{:016X}ULL", next_va));
        }
        let _ = writeln!(
            out,
            "    /* 0x{:016X}: IAT thunk {} */ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_hle_call64({}u, cpu); VIBE64_LOAD_STATE();",
            va, thunk_id, next_va, thunk_id
        );
        if !is_call {
            let _ = writeln!(out, "    return;");
        }
        return true;
    }

    match m {
        Mnemonic::Nop
        | Mnemonic::Fnop
        | Mnemonic::Endbr32
        | Mnemonic::Endbr64
        | Mnemonic::Pause
        | Mnemonic::Mfence
        | Mnemonic::Sfence
        | Mnemonic::Lfence => {
            return true;
        }
        Mnemonic::Clc => {
            let _ = writeln!(out, "    cf = 0u;");
            return true;
        }
        Mnemonic::Stc => {
            let _ = writeln!(out, "    cf = 1u;");
            return true;
        }
        Mnemonic::Cmc => {
            let _ = writeln!(out, "    cf ^= 1u;");
            return true;
        }
        Mnemonic::Cld => {
            let _ = writeln!(out, "    df = 0u;");
            return true;
        }
        Mnemonic::Std => {
            let _ = writeln!(out, "    df = 1u;");
            return true;
        }
        Mnemonic::Int3 | Mnemonic::Ud2 | Mnemonic::Hlt => {
            let _ = writeln!(
                out,
                "    VIBE64_SAVE_STATE(0x{:016X}ULL); cpu->halted = 1u; return;",
                va
            );
            return true;
        }
        Mnemonic::Leave => {
            let _ = writeln!(
                out,
                "    rsp = rbp; rbp = vibe64_r64(cpu, mem, rsp); rsp += 8ULL;"
            );
            return true;
        }
        Mnemonic::Cqo => {
            let _ = writeln!(
                out,
                "    rdx = (rax & 0x8000000000000000ULL) ? 0xFFFFFFFFFFFFFFFFULL : 0ULL;"
            );
            return true;
        }
        Mnemonic::Cdq => {
            let _ = writeln!(
                out,
                "    rdx = (rax & 0x80000000ULL) ? 0xFFFFFFFFULL : 0ULL;"
            );
            return true;
        }
        Mnemonic::Cdqe => {
            let _ = writeln!(
                out,
                "    rax = (uint64_t)(int64_t)(int32_t)(rax & 0xFFFFFFFFULL);"
            );
            return true;
        }
        Mnemonic::Cwde => {
            let _ = writeln!(
                out,
                "    rax = (uint64_t)(uint32_t)(int32_t)(int16_t)(rax & 0xFFFFULL);"
            );
            return true;
        }
        Mnemonic::Cbw => {
            let _ = writeln!(
                out,
                "    rax = (rax & 0xFFFFFFFFFFFF0000ULL) | ((uint64_t)(uint16_t)(int16_t)(int8_t)(rax & 0xFFULL));"
            );
            return true;
        }
        Mnemonic::Cwd => {
            let _ = writeln!(
                out,
                "    rdx = (rdx & 0xFFFFFFFFFFFF0000ULL) | ((rax & 0x8000ULL) ? 0xFFFFULL : 0ULL);"
            );
            return true;
        }
        Mnemonic::Sahf => {
            let _ = writeln!(
                out,
                "    {{ uint32_t _ah = (uint32_t)((rax >> 8) & 0xFFULL); cf = _ah & 1u; pf = (_ah >> 2) & 1u; af = (_ah >> 4) & 1u; zf = (_ah >> 6) & 1u; sf = (_ah >> 7) & 1u; }}"
            );
            return true;
        }
        Mnemonic::Lahf => {
            let _ = writeln!(
                out,
                "    {{ uint64_t _ah = 0x02ULL | (cf & 1u) | ((uint64_t)(pf & 1u) << 2) | ((uint64_t)(af & 1u) << 4) | ((uint64_t)(zf & 1u) << 6) | ((uint64_t)(sf & 1u) << 7); rax = (rax & 0xFFFFFFFFFFFF00FFULL) | (_ah << 8); }}"
            );
            return true;
        }
        Mnemonic::Push => {
            if let Some(src) = read_op_64(insn, 0, None) {
                emit_push64(out, &src);
                return true;
            }
        }
        Mnemonic::Pop => {
            if let Some(dst_w) = write_op_64(insn, 0, "_t", None) {
                emit_pop64(out, &dst_w);
                return true;
            }
        }
        Mnemonic::Pushfq => {
            let _ = writeln!(
                out,
                "    _t = vibe64_pack_flags(cpu->rflags, cf, pf, af, zf, sf, df, of); rsp -= 8ULL; vibe64_w64(cpu, mem, rsp, _t);"
            );
            return true;
        }
        Mnemonic::Popfq => {
            let _ = writeln!(
                out,
                "    _t = vibe64_r64(cpu, mem, rsp); rsp += 8ULL; cpu->rflags = _t; cf = (uint32_t)((_t >> 0) & 1ULL); pf = (uint32_t)((_t >> 2) & 1ULL); af = (uint32_t)((_t >> 4) & 1ULL); zf = (uint32_t)((_t >> 6) & 1ULL); sf = (uint32_t)((_t >> 7) & 1ULL); df = (uint32_t)((_t >> 10) & 1ULL); of = (uint32_t)((_t >> 11) & 1ULL);"
            );
            return true;
        }
        Mnemonic::Mov => {
            if let (Some(bits), Some(src)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 1, op_size_bits_64(insn, 0)),
            ) {
                if let Some(w) = write_op_64(insn, 0, &src, Some(bits)) {
                    let _ = writeln!(out, "    {}", w);
                    return true;
                }
            }
        }
        Mnemonic::Movzx => {
            if let (Some(dst_bits), Some(src_bits)) =
                (op_size_bits_64(insn, 0), op_size_bits_64(insn, 1))
            {
                if let Some(src) = read_op_64(insn, 1, Some(src_bits)) {
                    let expr = match src_bits {
                        8 => format!("(({}) & 0xFFULL)", src),
                        16 => format!("(({}) & 0xFFFFULL)", src),
                        _ => src,
                    };
                    if let Some(w) = write_op_64(insn, 0, &expr, Some(dst_bits)) {
                        let _ = writeln!(out, "    {}", w);
                        return true;
                    }
                }
            }
        }
        Mnemonic::Movsx | Mnemonic::Movsxd => {
            if let (Some(dst_bits), Some(src_bits)) =
                (op_size_bits_64(insn, 0), op_size_bits_64(insn, 1))
            {
                if let Some(src) = read_op_64(insn, 1, Some(src_bits)) {
                    let expr = match src_bits {
                        8 => format!("(uint64_t)(int64_t)(int8_t)({})", src),
                        16 => format!("(uint64_t)(int64_t)(int16_t)({})", src),
                        32 => format!("(uint64_t)(int64_t)(int32_t)({})", src),
                        _ => src,
                    };
                    if let Some(w) = write_op_64(insn, 0, &expr, Some(dst_bits)) {
                        let _ = writeln!(out, "    {}", w);
                        return true;
                    }
                }
            }
        }
        Mnemonic::Lea => {
            if let (Some(addr), Some(bits)) = (mem_addr_expr_64(insn), op_size_bits_64(insn, 0)) {
                if let Some(w) = write_op_64(insn, 0, &addr, Some(bits)) {
                    let _ = writeln!(out, "    {}", w);
                    return true;
                }
            }
        }
        Mnemonic::Xchg => {
            if let (Some(bits), Some(a), Some(b)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
                read_op_64(insn, 1, op_size_bits_64(insn, 0)),
            ) {
                if let (Some(wa), Some(wb)) = (
                    write_op_64(insn, 0, "_b", Some(bits)),
                    write_op_64(insn, 1, "_a", Some(bits)),
                ) {
                    let _ = writeln!(out, "    _a = {}; _b = {}; {} {}", a, b, wa, wb);
                    return true;
                }
            }
        }
        Mnemonic::Xadd => {
            // Single-threaded cooperative WASM model: LOCK XADD reduces C++/WinRT and COM
            // AddRef/Release fallbacks (top halted=3 sites in win11/StartMenuExperienceHost.wasm).
            if let (Some(bits), Some(a), Some(b)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
                read_op_64(insn, 1, op_size_bits_64(insn, 0)),
            ) {
                if let (Some(wa), Some(wb)) = (
                    write_op_64(insn, 0, "_r", Some(bits)),
                    write_op_64(insn, 1, "_a", Some(bits)),
                ) {
                    let mask = size_mask_64(bits);
                    let sb = sign_bit_64(bits);
                    let _ = writeln!(out, "    _a = ({}) & {mask}; _b = ({}) & {mask};", a, b);
                    let _ = writeln!(out, "    _r = (_a + _b) & {mask};");
                    let _ = writeln!(
                        out,
                        "    cf = (_r < _a); of = (((~(_a ^ _b)) & (_a ^ _r)) & {sb}) != 0ULL;"
                    );
                    let _ = writeln!(out, "    af = (uint32_t)(((_a ^ _b ^ _r) >> 4) & 1ULL);");
                    emit_szp_64(out, bits);
                    if insn.op0_kind() == OpKind::Register && insn.op0_register() == insn.op1_register() {
                        // Intel SDM Vol 2 XADD: SRC <- DEST then DEST <- TEMP, so DEST wins when aliased.
                        let _ = writeln!(out, "    {}", wa);
                    } else {
                        let _ = writeln!(out, "    {} {}", wa, wb);
                    }
                    return true;
                }
            }
        }
        Mnemonic::Cmpxchg => {
            if let (Some(bits), Some(dst), Some(src)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
                read_op_64(insn, 1, op_size_bits_64(insn, 0)),
            ) {
                if let Some(wdst) = write_op_64(insn, 0, "_s", Some(bits)) {
                    let mask = size_mask_64(bits);
                    let sb = sign_bit_64(bits);
                    let acc_update = match bits {
                        64 => "rax = _b;".to_string(),
                        32 => "rax = _b & 0xFFFFFFFFULL;".to_string(),
                        _ => format!("rax = (rax & ~{mask}) | (_b & {mask});"),
                    };
                    let _ = writeln!(out, "    {{ uint64_t _s = ({}) & {mask}; _a = rax & {mask}; _b = ({}) & {mask};", src, dst);
                    let _ = writeln!(out, "      _r = (_a - _b) & {mask};");
                    let _ = writeln!(
                        out,
                        "      cf = (_a < _b); of = (((_a ^ _b) & (_a ^ _r)) & {sb}) != 0ULL;"
                    );
                    let _ = writeln!(out, "      af = (uint32_t)(((_a ^ _b ^ _r) >> 4) & 1ULL);");
                    emit_szp_64(out, bits);
                    let _ = writeln!(out, "      if (zf) {{ {} }} else {{ {} }} }}", wdst, acc_update);
                    return true;
                }
            }
        }
        Mnemonic::Bswap => {
            if let Some(bits) = op_size_bits_64(insn, 0) {
                if let Some(src) = read_op_64(insn, 0, Some(bits)) {
                    let expr = match bits {
                        16 => format!("(uint64_t)__builtin_bswap16((uint16_t)({}))", src),
                        32 => format!("(uint64_t)__builtin_bswap32((uint32_t)({}))", src),
                        64 => format!("__builtin_bswap64((uint64_t)({}))", src),
                        _ => return false,
                    };
                    if let Some(w) = write_op_64(insn, 0, &expr, Some(bits)) {
                        let _ = writeln!(out, "    {}", w);
                        return true;
                    }
                }
            }
        }
        Mnemonic::Movdqa
        | Mnemonic::Movdqu
        | Mnemonic::Movaps
        | Mnemonic::Movups
        | Mnemonic::Movapd
        | Mnemonic::Movupd => {
            // Reuses VibeCpu64.xmm[16] (offset 176) to eliminate __tailMerge_* delay-load
            // fallbacks in shell32.part00 (864x) and twinui.part00 (520x). Aligned variants
            // fall back on misaligned effective addresses so the host raises #GP(0).
            if insn.op_count() == 2 {
                let require_align = matches!(m, Mnemonic::Movdqa | Mnemonic::Movaps | Mnemonic::Movapd);
                match (insn.op_kind(0), insn.op_kind(1)) {
                    (OpKind::Register, OpKind::Register) => {
                        if let (Some(d), Some(s)) = (
                            xmm_reg_idx_64(insn.op_register(0)),
                            xmm_reg_idx_64(insn.op_register(1)),
                        ) {
                            let _ = writeln!(out, "    cpu->xmm[{d}] = cpu->xmm[{s}];");
                            return true;
                        }
                    }
                    (OpKind::Register, OpKind::Memory) => {
                        if let (Some(d), Some(addr)) =
                            (xmm_reg_idx_64(insn.op_register(0)), mem_addr_expr_64(insn))
                        {
                            if require_align {
                                let _ = writeln!(
                                    out,
                                    "    {{ uint64_t _ea = {addr}; if ((_ea & 0xFULL) != 0ULL) {{ VIBE64_SAVE_STATE(0x{va:016X}ULL); cpu->halted = 3u; vibe_fallback64(0x{va:016X}ULL, cpu); return; }} cpu->xmm[{d}] = vibe64_r128(cpu, mem, _ea); }}"
                                );
                            } else {
                                let _ = writeln!(
                                    out,
                                    "    cpu->xmm[{d}] = vibe64_r128(cpu, mem, {addr});"
                                );
                            }
                            return true;
                        }
                    }
                    (OpKind::Memory, OpKind::Register) => {
                        if let (Some(addr), Some(s)) =
                            (mem_addr_expr_64(insn), xmm_reg_idx_64(insn.op_register(1)))
                        {
                            if require_align {
                                let _ = writeln!(
                                    out,
                                    "    {{ uint64_t _ea = {addr}; if ((_ea & 0xFULL) != 0ULL) {{ VIBE64_SAVE_STATE(0x{va:016X}ULL); cpu->halted = 3u; vibe_fallback64(0x{va:016X}ULL, cpu); return; }} vibe64_w128(cpu, mem, _ea, cpu->xmm[{s}]); }}"
                                );
                            } else {
                                let _ = writeln!(
                                    out,
                                    "    vibe64_w128(cpu, mem, {addr}, cpu->xmm[{s}]);"
                                );
                            }
                            return true;
                        }
                    }
                    _ => {}
                }
            }
        }
        Mnemonic::Add | Mnemonic::Adc | Mnemonic::Sub | Mnemonic::Sbb | Mnemonic::Cmp => {
            if let (Some(bits), Some(a), Some(b)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
                read_op_64(insn, 1, op_size_bits_64(insn, 0)),
            ) {
                let mask = size_mask_64(bits);
                let sb = sign_bit_64(bits);
                let _ = writeln!(out, "    _a = ({}) & {mask}; _b = ({}) & {mask};", a, b);
                match m {
                    Mnemonic::Add => {
                        let _ = writeln!(out, "    _r = (_a + _b) & {mask};");
                        let _ = writeln!(
                            out,
                            "    cf = (_r < _a); of = (((~(_a ^ _b)) & (_a ^ _r)) & {sb}) != 0ULL;"
                        );
                    }
                    Mnemonic::Adc => {
                        if bits == 64 {
                            let _ = writeln!(
                                out,
                                "    {{ uint64_t _s = _a + _b; uint32_t _c1 = (_s < _a); _r = _s + cf; cf = _c1 || (_r < _s); }}"
                            );
                        } else {
                            let _ = writeln!(
                                out,
                                "    {{ uint64_t _w = _a + _b + (uint64_t)cf; _r = _w & {mask}; cf = (_w >> {bits}) != 0ULL; }}"
                            );
                        }
                        let _ = writeln!(
                            out,
                            "    of = (((~(_a ^ _b)) & (_a ^ _r)) & {sb}) != 0ULL;"
                        );
                    }
                    Mnemonic::Sub | Mnemonic::Cmp => {
                        let _ = writeln!(out, "    _r = (_a - _b) & {mask};");
                        let _ = writeln!(
                            out,
                            "    cf = (_a < _b); of = (((_a ^ _b) & (_a ^ _r)) & {sb}) != 0ULL;"
                        );
                    }
                    Mnemonic::Sbb => {
                        if bits == 64 {
                            let _ = writeln!(
                                out,
                                "    {{ uint64_t _d = _a - _b; uint32_t _b1 = (_a < _b); _r = _d - cf; cf = _b1 || (_d < cf); }}"
                            );
                        } else {
                            let _ = writeln!(
                                out,
                                "    {{ uint64_t _w = _a - _b - (uint64_t)cf; _r = _w & {mask}; cf = (_w >> {bits}) != 0ULL; }}"
                            );
                        }
                        let _ = writeln!(
                            out,
                            "    of = (((_a ^ _b) & (_a ^ _r)) & {sb}) != 0ULL;"
                        );
                    }
                    _ => unreachable!(),
                }
                let _ = writeln!(out, "    af = (uint32_t)(((_a ^ _b ^ _r) >> 4) & 1ULL);");
                emit_szp_64(out, bits);
                if m != Mnemonic::Cmp {
                    if let Some(w) = write_op_64(insn, 0, "_r", Some(bits)) {
                        let _ = writeln!(out, "    {}", w);
                    } else {
                        return false;
                    }
                }
                return true;
            }
        }
        Mnemonic::And | Mnemonic::Or | Mnemonic::Xor | Mnemonic::Test => {
            if let (Some(bits), Some(a), Some(b)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
                read_op_64(insn, 1, op_size_bits_64(insn, 0)),
            ) {
                let op = match m {
                    Mnemonic::And | Mnemonic::Test => "&",
                    Mnemonic::Or => "|",
                    Mnemonic::Xor => "^",
                    _ => unreachable!(),
                };
                let mask = size_mask_64(bits);
                let _ = writeln!(
                    out,
                    "    _r = (({}) {op} ({})) & {mask}; cf = 0u; of = 0u;",
                    a, b
                );
                emit_szp_64(out, bits);
                if m != Mnemonic::Test {
                    if let Some(w) = write_op_64(insn, 0, "_r", Some(bits)) {
                        let _ = writeln!(out, "    {}", w);
                    } else {
                        return false;
                    }
                }
                return true;
            }
        }
        Mnemonic::Inc | Mnemonic::Dec => {
            if let (Some(bits), Some(a)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
            ) {
                let mask = size_mask_64(bits);
                let sb = sign_bit_64(bits);
                if m == Mnemonic::Inc {
                    let _ = writeln!(
                        out,
                        "    _a = ({}) & {mask}; _r = (_a + 1ULL) & {mask}; af = ((_a & 0x0FULL) == 0x0FULL); of = (_r == {sb});",
                        a
                    );
                } else {
                    let _ = writeln!(
                        out,
                        "    _a = ({}) & {mask}; _r = (_a - 1ULL) & {mask}; af = ((_a & 0x0FULL) == 0x00ULL); of = (_a == {sb});",
                        a
                    );
                }
                emit_szp_64(out, bits);
                if let Some(w) = write_op_64(insn, 0, "_r", Some(bits)) {
                    let _ = writeln!(out, "    {}", w);
                    return true;
                }
            }
        }
        Mnemonic::Not => {
            if let (Some(bits), Some(a)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
            ) {
                if let Some(w) = write_op_64(
                    insn,
                    0,
                    &format!("(~({})) & {}", a, size_mask_64(bits)),
                    Some(bits),
                ) {
                    let _ = writeln!(out, "    {}", w);
                    return true;
                }
            }
        }
        Mnemonic::Neg => {
            if let (Some(bits), Some(a)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
            ) {
                let mask = size_mask_64(bits);
                let sb = sign_bit_64(bits);
                let _ = writeln!(
                    out,
                    "    _a = ({}) & {mask}; _r = (0ULL - _a) & {mask}; cf = (_a != 0ULL); af = ((_a & 0x0FULL) != 0ULL); of = (_a == {sb});",
                    a
                );
                emit_szp_64(out, bits);
                if let Some(w) = write_op_64(insn, 0, "_r", Some(bits)) {
                    let _ = writeln!(out, "    {}", w);
                    return true;
                }
            }
        }
        Mnemonic::Shl | Mnemonic::Sal | Mnemonic::Shr | Mnemonic::Sar => {
            if let (Some(bits), Some(a), Some(cnt)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
                read_op_64(insn, 1, Some(8)),
            ) {
                let mask = size_mask_64(bits);
                let cnt_mask = if bits == 64 { 63u32 } else { 31u32 };
                let _ = writeln!(
                    out,
                    "    _a = ({}) & {mask}; _b = ({}) & {cnt_mask}ULL;",
                    a, cnt
                );
                let _ = writeln!(out, "    if (_b != 0ULL) {{");
                match m {
                    Mnemonic::Shl | Mnemonic::Sal => {
                        let _ = writeln!(
                            out,
                            "        cf = (_b <= {bits}ULL) ? (uint32_t)((_a >> ({bits}ULL - _b)) & 1ULL) : 0u; _r = (_b < 64ULL) ? ((_a << _b) & {mask}) : 0ULL;"
                        );
                        let _ = writeln!(
                            out,
                            "        of = (uint32_t)((_r >> ({bits}ULL - 1ULL)) & 1ULL) ^ cf;"
                        );
                    }
                    Mnemonic::Shr => {
                        let _ = writeln!(
                            out,
                            "        cf = (_b <= {bits}ULL) ? (uint32_t)((_a >> (_b - 1ULL)) & 1ULL) : 0u; _r = (_b < 64ULL) ? (_a >> _b) : 0ULL;"
                        );
                        let _ = writeln!(
                            out,
                            "        of = (uint32_t)((_a >> ({bits}ULL - 1ULL)) & 1ULL);"
                        );
                    }
                    Mnemonic::Sar => {
                        let cast = match bits {
                            8 => "int8_t",
                            16 => "int16_t",
                            32 => "int32_t",
                            _ => "int64_t",
                        };
                        let _ = writeln!(
                            out,
                            "        cf = (_b < {bits}ULL) ? (uint32_t)((_a >> (_b - 1ULL)) & 1ULL) : (uint32_t)((_a >> ({bits}ULL - 1ULL)) & 1ULL); _r = (uint64_t)(({cast})_a >> (_b < {bits}ULL ? _b : ({bits}ULL - 1ULL))) & {mask}; of = 0u;"
                        );
                    }
                    _ => unreachable!(),
                }
                let _ = writeln!(out, "        af = (uint32_t)(((_a ^ _b ^ _r) >> 4) & 1ULL);");
                emit_szp_64(out, bits);
                if let Some(w) = write_op_64(insn, 0, "_r", Some(bits)) {
                    let _ = writeln!(out, "        {}", w);
                    let _ = writeln!(out, "    }}");
                    return true;
                }
            }
        }
        Mnemonic::Rol | Mnemonic::Ror => {
            if let (Some(bits), Some(a), Some(cnt)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
                read_op_64(insn, 1, Some(8)),
            ) {
                let mask = size_mask_64(bits);
                let cnt_mask = if bits == 64 { 63u32 } else { 31u32 };
                let _ = writeln!(
                    out,
                    "    _a = ({}) & {mask}; _b = (({}) & {cnt_mask}ULL) % {bits}ULL;",
                    a, cnt
                );
                let _ = writeln!(out, "    if (_b != 0ULL) {{");
                if m == Mnemonic::Rol {
                    let _ = writeln!(
                        out,
                        "        _r = ((_a << _b) | (_a >> ({bits}ULL - _b))) & {mask}; cf = (uint32_t)(_r & 1ULL); of = (uint32_t)((_r >> ({bits}ULL - 1ULL)) & 1ULL) ^ cf;"
                    );
                } else {
                    let _ = writeln!(
                        out,
                        "        _r = ((_a >> _b) | (_a << ({bits}ULL - _b))) & {mask}; cf = (uint32_t)((_r >> ({bits}ULL - 1ULL)) & 1ULL); of = cf ^ (uint32_t)((_r >> ({bits}ULL - 2ULL)) & 1ULL);"
                    );
                }
                if let Some(w) = write_op_64(insn, 0, "_r", Some(bits)) {
                    let _ = writeln!(out, "        {}", w);
                    let _ = writeln!(out, "    }}");
                    return true;
                }
            }
        }
        Mnemonic::Mul => {
            if let (Some(bits), Some(src)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
            ) {
                match bits {
                    32 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint64_t _w = (rax & 0xFFFFFFFFULL) * (({}) & 0xFFFFFFFFULL); rax = (uint64_t)(uint32_t)_w; rdx = (uint64_t)(uint32_t)(_w >> 32); cf = of = (rdx != 0ULL); }}",
                            src
                        );
                        return true;
                    }
                    16 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint32_t _w = (uint32_t)((rax & 0xFFFFULL) * (({}) & 0xFFFFULL)); rax = (rax & 0xFFFFFFFFFFFF0000ULL) | (_w & 0xFFFFu); rdx = (rdx & 0xFFFFFFFFFFFF0000ULL) | ((_w >> 16) & 0xFFFFu); cf = of = ((_w >> 16) != 0u); }}",
                            src
                        );
                        return true;
                    }
                    8 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint32_t _w = (uint32_t)((rax & 0xFFULL) * (({}) & 0xFFULL)); rax = (rax & 0xFFFFFFFFFFFF0000ULL) | (_w & 0xFFFFu); cf = of = ((_w >> 8) != 0u); }}",
                            src
                        );
                        return true;
                    }
                    _ => {}
                }
            }
        }
        Mnemonic::Imul => {
            if insn.op_count() == 1 {
                if let (Some(bits), Some(src)) = (
                    op_size_bits_64(insn, 0),
                    read_op_64(insn, 0, op_size_bits_64(insn, 0)),
                ) {
                    match bits {
                        32 => {
                            let _ = writeln!(
                                out,
                                "    {{ int64_t _w = (int64_t)(int32_t)rax * (int64_t)(int32_t)({}); rax = (uint64_t)(uint32_t)_w; rdx = (uint64_t)(uint32_t)((uint64_t)_w >> 32); cf = of = (_w != (int64_t)(int32_t)rax); }}",
                                src
                            );
                            return true;
                        }
                        16 => {
                            let _ = writeln!(
                                out,
                                "    {{ int32_t _w = (int32_t)(int16_t)rax * (int32_t)(int16_t)({}); rax = (rax & 0xFFFFFFFFFFFF0000ULL) | ((uint64_t)_w & 0xFFFFULL); rdx = (rdx & 0xFFFFFFFFFFFF0000ULL) | (((uint64_t)_w >> 16) & 0xFFFFULL); cf = of = (_w != (int32_t)(int16_t)rax); }}",
                                src
                            );
                            return true;
                        }
                        8 => {
                            let _ = writeln!(
                                out,
                                "    {{ int16_t _w = (int16_t)(int8_t)rax * (int16_t)(int8_t)({}); rax = (rax & 0xFFFFFFFFFFFF0000ULL) | ((uint64_t)(uint16_t)_w); cf = of = (_w != (int16_t)(int8_t)rax); }}",
                                src
                            );
                            return true;
                        }
                        _ => {}
                    }
                }
            } else if insn.op_count() == 2 || insn.op_count() == 3 {
                let (i1, i2) = if insn.op_count() == 2 { (0, 1) } else { (1, 2) };
                if let (Some(bits), Some(a), Some(b)) = (
                    op_size_bits_64(insn, 0),
                    read_op_64(insn, i1, op_size_bits_64(insn, 0)),
                    read_op_64(insn, i2, op_size_bits_64(insn, 0)),
                ) {
                    match bits {
                        64 => {
                            if let Some(w) = write_op_64(insn, 0, "_r", Some(64)) {
                                let _ = writeln!(
                                    out,
                                    "    _a = ({}); _b = ({}); _r = (uint64_t)((int64_t)_a * (int64_t)_b); cf = of = vibe64_imul64_of((int64_t)_a, (int64_t)_b, (int64_t)_r); {}",
                                    a, b, w
                                );
                                return true;
                            }
                        }
                        32 => {
                            if let Some(w) = write_op_64(insn, 0, "(uint64_t)(uint32_t)_w", Some(32))
                            {
                                let _ = writeln!(
                                    out,
                                    "    {{ int64_t _w = (int64_t)(int32_t)({}) * (int64_t)(int32_t)({}); {} cf = of = (_w != (int64_t)(int32_t)_w); }}",
                                    a, b, w
                                );
                                return true;
                            }
                        }
                        16 => {
                            if let Some(w) = write_op_64(insn, 0, "(uint64_t)_w", Some(16)) {
                                let _ = writeln!(
                                    out,
                                    "    {{ int32_t _w = (int32_t)(int16_t)({}) * (int32_t)(int16_t)({}); {} cf = of = (_w != (int32_t)(int16_t)_w); }}",
                                    a, b, w
                                );
                                return true;
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
        Mnemonic::Div => {
            if let (Some(bits), Some(src)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
            ) {
                match bits {
                    64 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint64_t _d = ({}); if (_d == 0ULL || rdx != 0ULL) {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_fallback64(0x{:016X}ULL, cpu); return; }} uint64_t _n = rax; rax = _n / _d; rdx = _n % _d; }}",
                            src, va, va
                        );
                        return true;
                    }
                    32 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint32_t _d = (uint32_t)({}); if (_d == 0u) {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_fallback64(0x{:016X}ULL, cpu); return; }} uint64_t _n = ((rdx & 0xFFFFFFFFULL) << 32) | (rax & 0xFFFFFFFFULL); rax = (uint64_t)(uint32_t)(_n / _d); rdx = (uint64_t)(uint32_t)(_n % _d); }}",
                            src, va, va
                        );
                        return true;
                    }
                    16 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint32_t _d = (uint32_t)(({}) & 0xFFFFULL); uint32_t _n = (uint32_t)(((rdx & 0xFFFFULL) << 16) | (rax & 0xFFFFULL)); if (_d == 0u || (_n / _d) > 0xFFFFu) {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_fallback64(0x{:016X}ULL, cpu); return; }} rax = (rax & 0xFFFFFFFFFFFF0000ULL) | ((_n / _d) & 0xFFFFu); rdx = (rdx & 0xFFFFFFFFFFFF0000ULL) | ((_n % _d) & 0xFFFFu); }}",
                            src, va, va
                        );
                        return true;
                    }
                    8 => {
                        let _ = writeln!(
                            out,
                            "    {{ uint32_t _d = (uint32_t)(({}) & 0xFFULL); uint32_t _n = (uint32_t)(rax & 0xFFFFULL); if (_d == 0u || (_n / _d) > 0xFFu) {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_fallback64(0x{:016X}ULL, cpu); return; }} rax = (rax & 0xFFFFFFFFFFFF0000ULL) | (((_n % _d) & 0xFFu) << 8) | ((_n / _d) & 0xFFu); }}",
                            src, va, va
                        );
                        return true;
                    }
                    _ => {}
                }
            }
        }
        Mnemonic::Idiv => {
            if let (Some(bits), Some(src)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 0, op_size_bits_64(insn, 0)),
            ) {
                match bits {
                    64 => {
                        let _ = writeln!(
                            out,
                            "    {{ int64_t _d = (int64_t)({}); uint64_t _sign = (rax & 0x8000000000000000ULL) ? 0xFFFFFFFFFFFFFFFFULL : 0ULL; if (_d == 0 || rdx != _sign || (rax == 0x8000000000000000ULL && _d == -1)) {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_fallback64(0x{:016X}ULL, cpu); return; }} int64_t _n = (int64_t)rax; rax = (uint64_t)(_n / _d); rdx = (uint64_t)(_n % _d); }}",
                            src, va, va
                        );
                        return true;
                    }
                    32 => {
                        let _ = writeln!(
                            out,
                            "    {{ int32_t _d = (int32_t)({}); if (_d == 0) {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_fallback64(0x{:016X}ULL, cpu); return; }} int64_t _n = (int64_t)(((rdx & 0xFFFFFFFFULL) << 32) | (rax & 0xFFFFFFFFULL)); rax = (uint64_t)(uint32_t)(_n / _d); rdx = (uint64_t)(uint32_t)(_n % _d); }}",
                            src, va, va
                        );
                        return true;
                    }
                    16 => {
                        let _ = writeln!(
                            out,
                            "    {{ int32_t _d = (int32_t)(int16_t)({}); int32_t _n = (int32_t)(((rdx & 0xFFFFULL) << 16) | (rax & 0xFFFFULL)); if (_d == 0 || (_n == (int32_t)0x80000000u && _d == -1)) {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_fallback64(0x{:016X}ULL, cpu); return; }} int32_t _q = _n / _d, _rm = _n % _d; if (_q < -32768 || _q > 32767) {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_fallback64(0x{:016X}ULL, cpu); return; }} rax = (rax & 0xFFFFFFFFFFFF0000ULL) | ((uint64_t)(uint32_t)_q & 0xFFFFULL); rdx = (rdx & 0xFFFFFFFFFFFF0000ULL) | ((uint64_t)(uint32_t)_rm & 0xFFFFULL); }}",
                            src, va, va, va, va
                        );
                        return true;
                    }
                    8 => {
                        let _ = writeln!(
                            out,
                            "    {{ int32_t _d = (int32_t)(int8_t)({}); int32_t _n = (int32_t)(int16_t)(rax & 0xFFFFULL); if (_d == 0 || (_n == -32768 && _d == -1)) {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_fallback64(0x{:016X}ULL, cpu); return; }} int32_t _q = _n / _d, _rm = _n % _d; if (_q < -128 || _q > 127) {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_fallback64(0x{:016X}ULL, cpu); return; }} rax = (rax & 0xFFFFFFFFFFFF0000ULL) | (((uint64_t)(uint32_t)_rm & 0xFFULL) << 8) | ((uint64_t)(uint32_t)_q & 0xFFULL); }}",
                            src, va, va, va, va
                        );
                        return true;
                    }
                    _ => {}
                }
            }
        }
        Mnemonic::Bt | Mnemonic::Bts | Mnemonic::Btr | Mnemonic::Btc => {
            if let (Some(bits), Some(bit_expr)) =
                (op_size_bits_64(insn, 0), read_op_64(insn, 1, None))
            {
                let mask = size_mask_64(bits);
                let shift_mask = bits - 1;
                if insn.op_kind(0) == OpKind::Register {
                    if let Some(val_expr) = read_op_64(insn, 0, Some(bits)) {
                        let _ = writeln!(
                            out,
                            "    _a = ({}) & {mask}; _b = ({}) & {shift_mask}ULL; cf = (uint32_t)((_a >> _b) & 1ULL);",
                            val_expr, bit_expr
                        );
                        if m != Mnemonic::Bt {
                            let op_expr = match m {
                                Mnemonic::Bts => "_a | (1ULL << _b)",
                                Mnemonic::Btr => "_a & ~(1ULL << _b)",
                                Mnemonic::Btc => "_a ^ (1ULL << _b)",
                                _ => unreachable!(),
                            };
                            if let Some(w) = write_op_64(insn, 0, op_expr, Some(bits)) {
                                let _ = writeln!(out, "    {}", w);
                            } else {
                                return false;
                            }
                        }
                        return true;
                    }
                } else if insn.op_kind(0) == OpKind::Memory {
                    if let Some(addr_expr) = mem_addr_expr_64(insn) {
                        let is_imm =
                            matches!(insn.op_kind(1), OpKind::Immediate8 | OpKind::Immediate8_2nd);
                        if is_imm {
                            let _ = writeln!(
                                out,
                                "    {{ uint64_t _addr = ({}); _b = ({}) & {shift_mask}ULL; uint64_t _byte_addr = _addr + (_b >> 3); uint8_t _bv = vibe64_r8(cpu, mem, _byte_addr); cf = (uint32_t)((_bv >> (_b & 7ULL)) & 1u);",
                                addr_expr, bit_expr
                            );
                        } else {
                            let _ = writeln!(
                                out,
                                "    {{ uint64_t _addr = ({}); uint64_t _boff = ({}); uint64_t _byte_off = (_boff >> 3) | ((_boff & 0x8000000000000000ULL) ? 0xE000000000000000ULL : 0ULL); uint64_t _byte_addr = _addr + _byte_off; uint8_t _bv = vibe64_r8(cpu, mem, _byte_addr); cf = (uint32_t)((_bv >> (_boff & 7ULL)) & 1u);",
                                addr_expr, bit_expr
                            );
                        }
                        let bit_sel = if is_imm { "_b" } else { "_boff" };
                        match m {
                            Mnemonic::Bt => {}
                            Mnemonic::Bts => {
                                let _ = writeln!(
                                    out,
                                    "        vibe64_w8(cpu, mem, _byte_addr, (uint8_t)(_bv | (1u << ({bit_sel} & 7ULL))));"
                                );
                            }
                            Mnemonic::Btr => {
                                let _ = writeln!(
                                    out,
                                    "        vibe64_w8(cpu, mem, _byte_addr, (uint8_t)(_bv & ~(1u << ({bit_sel} & 7ULL))));"
                                );
                            }
                            Mnemonic::Btc => {
                                let _ = writeln!(
                                    out,
                                    "        vibe64_w8(cpu, mem, _byte_addr, (uint8_t)(_bv ^ (1u << ({bit_sel} & 7ULL))));"
                                );
                            }
                            _ => unreachable!(),
                        }
                        let _ = writeln!(out, "    }}");
                        return true;
                    }
                }
            }
        }
        Mnemonic::Bsf | Mnemonic::Bsr => {
            if let (Some(bits), Some(src)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 1, op_size_bits_64(insn, 0)),
            ) {
                let mask = size_mask_64(bits);
                let compute = match (m, bits) {
                    (Mnemonic::Bsf, 64) => "(uint64_t)__builtin_ctzll(_a)",
                    (Mnemonic::Bsf, _) => "(uint64_t)__builtin_ctz((uint32_t)_a)",
                    (Mnemonic::Bsr, 64) => "(63ULL - (uint64_t)__builtin_clzll(_a))",
                    (Mnemonic::Bsr, _) => "(31ULL - (uint64_t)__builtin_clz((uint32_t)_a))",
                    _ => unreachable!(),
                };
                if let Some(w) = write_op_64(insn, 0, compute, Some(bits)) {
                    let _ = writeln!(
                        out,
                        "    _a = ({}) & {mask}; if (_a == 0ULL) {{ zf = 1u; }} else {{ zf = 0u; {} }}",
                        src, w
                    );
                    return true;
                }
            }
        }
        Mnemonic::Stosb | Mnemonic::Stosw | Mnemonic::Stosd | Mnemonic::Stosq => {
            let (sz, wfn, val) = match m {
                Mnemonic::Stosb => (1u64, "vibe64_w8", "(uint8_t)rax"),
                Mnemonic::Stosw => (2u64, "vibe64_w16", "(uint16_t)rax"),
                Mnemonic::Stosd => (4u64, "vibe64_w32", "(uint32_t)rax"),
                _ => (8u64, "vibe64_w64", "rax"),
            };
            let step = format!(
                "{wfn}(cpu, mem, rdi, {val}); rdi += df ? (uint64_t)-{sz}LL : {sz}ULL;"
            );
            if insn.has_rep_prefix() {
                let _ = writeln!(out, "    while (rcx != 0ULL) {{ {step} rcx--; }}");
            } else {
                let _ = writeln!(out, "    {step}");
            }
            return true;
        }
        Mnemonic::Movsb | Mnemonic::Movsw | Mnemonic::Movsd | Mnemonic::Movsq => {
            let (sz, rfn, wfn) = match m {
                Mnemonic::Movsb => (1u64, "vibe64_r8", "vibe64_w8"),
                Mnemonic::Movsw => (2u64, "vibe64_r16", "vibe64_w16"),
                Mnemonic::Movsd => (4u64, "vibe64_r32", "vibe64_w32"),
                _ => (8u64, "vibe64_r64", "vibe64_w64"),
            };
            let step = format!(
                "{wfn}(cpu, mem, rdi, {rfn}(cpu, mem, rsi)); rsi += df ? (uint64_t)-{sz}LL : {sz}ULL; rdi += df ? (uint64_t)-{sz}LL : {sz}ULL;"
            );
            if insn.has_rep_prefix() {
                let _ = writeln!(out, "    while (rcx != 0ULL) {{ {step} rcx--; }}");
            } else {
                let _ = writeln!(out, "    {step}");
            }
            return true;
        }
        Mnemonic::Lodsb | Mnemonic::Lodsw | Mnemonic::Lodsd | Mnemonic::Lodsq => {
            let (sz, rfn, dst_assign) = match m {
                Mnemonic::Lodsb => (
                    1u64,
                    "vibe64_r8(cpu, mem, rsi)",
                    "rax = (rax & 0xFFFFFFFFFFFFFF00ULL) | ((uint64_t)_t & 0xFFULL);",
                ),
                Mnemonic::Lodsw => (
                    2u64,
                    "vibe64_r16(cpu, mem, rsi)",
                    "rax = (rax & 0xFFFFFFFFFFFF0000ULL) | ((uint64_t)_t & 0xFFFFULL);",
                ),
                Mnemonic::Lodsd => (32u64, "vibe64_r32(cpu, mem, rsi)", "rax = (uint64_t)(uint32_t)_t;"),
                _ => (8u64, "vibe64_r64(cpu, mem, rsi)", "rax = _t;"),
            };
            let actual_sz = if sz == 32 { 4u64 } else { sz };
            let step = format!(
                "_t = {rfn}; {dst_assign} rsi += df ? (uint64_t)-{actual_sz}LL : {actual_sz}ULL;"
            );
            if insn.has_rep_prefix() {
                let _ = writeln!(out, "    while (rcx != 0ULL) {{ {step} rcx--; }}");
            } else {
                let _ = writeln!(out, "    {step}");
            }
            return true;
        }
        Mnemonic::Scasb | Mnemonic::Scasw | Mnemonic::Scasd | Mnemonic::Scasq => {
            let (bits, sz, a_expr, b_expr) = match m {
                Mnemonic::Scasb => (8u32, 1u64, "(rax & 0xFFULL)", "(uint64_t)vibe64_r8(cpu, mem, rdi)"),
                Mnemonic::Scasw => (16u32, 2u64, "(rax & 0xFFFFULL)", "(uint64_t)vibe64_r16(cpu, mem, rdi)"),
                Mnemonic::Scasd => (32u32, 4u64, "(rax & 0xFFFFFFFFULL)", "(uint64_t)vibe64_r32(cpu, mem, rdi)"),
                _ => (64u32, 8u64, "rax", "vibe64_r64(cpu, mem, rdi)"),
            };
            let mask = size_mask_64(bits);
            let sb = sign_bit_64(bits);
            let step = format!(
                "_a = {a_expr}; _b = {b_expr}; _r = (_a - _b) & {mask}; cf = (_a < _b); of = (((_a ^ _b) & (_a ^ _r)) & {sb}) != 0ULL; af = (uint32_t)(((_a ^ _b ^ _r) >> 4) & 1ULL); zf = ((_r & {mask}) == 0ULL); sf = ((_r & {sb}) != 0ULL); pf = vibe64_parity8(_r); rdi += df ? (uint64_t)-{sz}LL : {sz}ULL;"
            );
            if insn.has_rep_prefix() || insn.has_repe_prefix() {
                let _ = writeln!(out, "    while (rcx != 0ULL) {{ {step} rcx--; if (zf == 0u) break; }}");
            } else if insn.has_repne_prefix() {
                let _ = writeln!(out, "    while (rcx != 0ULL) {{ {step} rcx--; if (zf != 0u) break; }}");
            } else {
                let _ = writeln!(out, "    {step}");
            }
            return true;
        }
        Mnemonic::Cmpsb | Mnemonic::Cmpsw | Mnemonic::Cmpsd | Mnemonic::Cmpsq => {
            let (bits, sz, a_expr, b_expr) = match m {
                Mnemonic::Cmpsb => (
                    8u32,
                    1u64,
                    "(uint64_t)vibe64_r8(cpu, mem, rsi)",
                    "(uint64_t)vibe64_r8(cpu, mem, rdi)",
                ),
                Mnemonic::Cmpsw => (
                    16u32,
                    2u64,
                    "(uint64_t)vibe64_r16(cpu, mem, rsi)",
                    "(uint64_t)vibe64_r16(cpu, mem, rdi)",
                ),
                Mnemonic::Cmpsd => (
                    32u32,
                    4u64,
                    "(uint64_t)vibe64_r32(cpu, mem, rsi)",
                    "(uint64_t)vibe64_r32(cpu, mem, rdi)",
                ),
                _ => (
                    64u32,
                    8u64,
                    "vibe64_r64(cpu, mem, rsi)",
                    "vibe64_r64(cpu, mem, rdi)",
                ),
            };
            let mask = size_mask_64(bits);
            let sb = sign_bit_64(bits);
            let step = format!(
                "_a = {a_expr}; _b = {b_expr}; _r = (_a - _b) & {mask}; cf = (_a < _b); of = (((_a ^ _b) & (_a ^ _r)) & {sb}) != 0ULL; af = (uint32_t)(((_a ^ _b ^ _r) >> 4) & 1ULL); zf = ((_r & {mask}) == 0ULL); sf = ((_r & {sb}) != 0ULL); pf = vibe64_parity8(_r); rsi += df ? (uint64_t)-{sz}LL : {sz}ULL; rdi += df ? (uint64_t)-{sz}LL : {sz}ULL;"
            );
            if insn.has_rep_prefix() || insn.has_repe_prefix() {
                let _ = writeln!(out, "    while (rcx != 0ULL) {{ {step} rcx--; if (zf == 0u) break; }}");
            } else if insn.has_repne_prefix() {
                let _ = writeln!(out, "    while (rcx != 0ULL) {{ {step} rcx--; if (zf != 0u) break; }}");
            } else {
                let _ = writeln!(out, "    {step}");
            }
            return true;
        }
        Mnemonic::Call => {
            if let Some(target) = li.direct_call_target {
                emit_push64(out, &format!("0x{:016X}ULL", next_va));
                let _ = writeln!(
                    out,
                    "    VIBE64_SAVE_STATE(0x{:016X}ULL); fn64_{:016X}(cpu, mem); VIBE64_LOAD_STATE();",
                    next_va, target
                );
                return true;
            }
            if matches!(
                insn.op0_kind(),
                OpKind::NearBranch64 | OpKind::NearBranch32 | OpKind::NearBranch16
            ) {
                let target = insn.near_branch_target();
                emit_push64(out, &format!("0x{:016X}ULL", next_va));
                let _ = writeln!(
                    out,
                    "    VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_dispatch64(0x{:016X}ULL, cpu, mem); VIBE64_LOAD_STATE();",
                    next_va, target
                );
                return true;
            }
            if let Some(target_expr) = read_op_64(insn, 0, Some(64)) {
                let _ = writeln!(out, "    _t = {};", target_expr);
                emit_push64(out, &format!("0x{:016X}ULL", next_va));
                let _ = writeln!(
                    out,
                    "    VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_dispatch64(_t, cpu, mem); VIBE64_LOAD_STATE();",
                    next_va
                );
                return true;
            }
        }
        Mnemonic::Jmp => {
            if matches!(
                insn.op0_kind(),
                OpKind::NearBranch64 | OpKind::NearBranch32 | OpKind::NearBranch16
            ) {
                let target = insn.near_branch_target();
                if func.blocks.contains_key(&target) {
                    let _ = writeln!(out, "    goto bb_{:016X};", target);
                } else {
                    let _ = writeln!(
                        out,
                        "    VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_dispatch64(0x{:016X}ULL, cpu, mem); return;",
                        target, target
                    );
                }
                return true;
            }
            if let Some(target_expr) = read_op_64(insn, 0, Some(64)) {
                if !bb.indirect_targets.is_empty() {
                    let _ = writeln!(out, "    _t = {}; switch (_t) {{", target_expr);
                    for &t in &bb.indirect_targets {
                        if func.blocks.contains_key(&t) {
                            let _ = writeln!(
                                out,
                                "    case 0x{:016X}ULL: goto bb_{:016X};",
                                t, t
                            );
                        }
                    }
                    let _ = writeln!(
                        out,
                        "    default: VIBE64_SAVE_STATE(_t); vibe_dispatch64(_t, cpu, mem); return; }}"
                    );
                } else {
                    let _ = writeln!(
                        out,
                        "    _t = {}; VIBE64_SAVE_STATE(_t); vibe_dispatch64(_t, cpu, mem); return;",
                        target_expr
                    );
                }
                return true;
            }
        }
        Mnemonic::Ret => {
            let pop_bytes = if insn.op_count() == 1 {
                insn.immediate16() as u64
            } else {
                0
            };
            let _ = writeln!(
                out,
                "    _t = vibe64_r64(cpu, mem, rsp); rsp += {}; VIBE64_SAVE_STATE(_t); return;",
                8u64 + pop_bytes
            );
            return true;
        }
        Mnemonic::Retf => {
            let pop_bytes = if insn.op_count() == 1 {
                insn.immediate16() as u64
            } else {
                0
            };
            let _ = writeln!(
                out,
                "    _t = vibe64_r64(cpu, mem, rsp); rsp += {}; VIBE64_SAVE_STATE(_t); return;",
                16u64 + pop_bytes
            );
            return true;
        }
        Mnemonic::Jrcxz | Mnemonic::Jecxz | Mnemonic::Jcxz => {
            let target = insn.near_branch_target();
            let cond = match m {
                Mnemonic::Jrcxz => "(rcx == 0ULL)",
                Mnemonic::Jecxz => "((rcx & 0xFFFFFFFFULL) == 0ULL)",
                _ => "((rcx & 0xFFFFULL) == 0ULL)",
            };
            if func.blocks.contains_key(&target) {
                let _ = writeln!(out, "    if {} goto bb_{:016X};", cond, target);
            } else {
                let _ = writeln!(
                    out,
                    "    if {} {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_dispatch64(0x{:016X}ULL, cpu, mem); return; }}",
                    cond, target, target
                );
            }
            return true;
        }
        Mnemonic::Loop | Mnemonic::Loope | Mnemonic::Loopne => {
            let target = insn.near_branch_target();
            let extra = match m {
                Mnemonic::Loop => "",
                Mnemonic::Loope => " && zf != 0u",
                Mnemonic::Loopne => " && zf == 0u",
                _ => unreachable!(),
            };
            if func.blocks.contains_key(&target) {
                let _ = writeln!(
                    out,
                    "    rcx -= 1ULL; if (rcx != 0ULL{}) goto bb_{:016X};",
                    extra, target
                );
            } else {
                let _ = writeln!(
                    out,
                    "    rcx -= 1ULL; if (rcx != 0ULL{}) {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_dispatch64(0x{:016X}ULL, cpu, mem); return; }}",
                    extra, target, target
                );
            }
            return true;
        }
        Mnemonic::Jo
        | Mnemonic::Jno
        | Mnemonic::Jb
        | Mnemonic::Jae
        | Mnemonic::Je
        | Mnemonic::Jne
        | Mnemonic::Jbe
        | Mnemonic::Ja
        | Mnemonic::Js
        | Mnemonic::Jns
        | Mnemonic::Jp
        | Mnemonic::Jnp
        | Mnemonic::Jl
        | Mnemonic::Jge
        | Mnemonic::Jle
        | Mnemonic::Jg => {
            let cond = cond_expr(m).unwrap();
            let target = insn.near_branch_target();
            if func.blocks.contains_key(&target) {
                let _ = writeln!(out, "    if {} goto bb_{:016X};", cond, target);
            } else {
                let _ = writeln!(
                    out,
                    "    if {} {{ VIBE64_SAVE_STATE(0x{:016X}ULL); vibe_dispatch64(0x{:016X}ULL, cpu, mem); return; }}",
                    cond, target, target
                );
            }
            return true;
        }
        Mnemonic::Cmovo
        | Mnemonic::Cmovno
        | Mnemonic::Cmovb
        | Mnemonic::Cmovae
        | Mnemonic::Cmove
        | Mnemonic::Cmovne
        | Mnemonic::Cmovbe
        | Mnemonic::Cmova
        | Mnemonic::Cmovs
        | Mnemonic::Cmovns
        | Mnemonic::Cmovp
        | Mnemonic::Cmovnp
        | Mnemonic::Cmovl
        | Mnemonic::Cmovge
        | Mnemonic::Cmovle
        | Mnemonic::Cmovg => {
            let cond = cond_expr(m).unwrap();
            if let (Some(bits), Some(src)) = (
                op_size_bits_64(insn, 0),
                read_op_64(insn, 1, op_size_bits_64(insn, 0)),
            ) {
                if let Some(w) = write_op_64(insn, 0, &src, Some(bits)) {
                    let _ = writeln!(out, "    if {} {{ {} }}", cond, w);
                    return true;
                }
            }
        }
        Mnemonic::Seto
        | Mnemonic::Setno
        | Mnemonic::Setb
        | Mnemonic::Setae
        | Mnemonic::Sete
        | Mnemonic::Setne
        | Mnemonic::Setbe
        | Mnemonic::Seta
        | Mnemonic::Sets
        | Mnemonic::Setns
        | Mnemonic::Setp
        | Mnemonic::Setnp
        | Mnemonic::Setl
        | Mnemonic::Setge
        | Mnemonic::Setle
        | Mnemonic::Setg => {
            let cond = cond_expr(m).unwrap();
            if let Some(w) = write_op_64(insn, 0, &format!("({} ? 1ULL : 0ULL)", cond), Some(8)) {
                let _ = writeln!(out, "    {}", w);
                return true;
            }
        }
        _ => {}
    }

    let _ = writeln!(
        out,
        "    /* 0x{:016X}: fallback {:?} */ VIBE64_SAVE_STATE(0x{:016X}ULL); cpu->halted = 3u; vibe_fallback64(0x{:016X}ULL, cpu); return;",
        va, m, va, va
    );
    false
}

#[cfg(test)]
mod tests {
    use super::{emit_vibe_cpu64_header, lift_program_to_c, lift_program_to_c_64};
    use crate::cfg::{discover_cfg, discover_cfg_64, CfgOptions, CfgOptions64};
    use crate::pe_loader::{ExecSection, LoadedPe, LoadedPe32};
    use std::collections::BTreeMap;
    use std::io::Write;
    use std::process::{Command, Stdio};
    use vibe_pe::pe::machine;

    fn make_test_pe(code: &[u8]) -> LoadedPe32 {
        let mut data = vec![0u8; 0x1000];
        data[..code.len()].copy_from_slice(code);
        LoadedPe32 {
            path: "test_lift.exe".to_string(),
            data,
            image_base: 0x0040_0000,
            size_of_image: 0x2000,
            entry_rva: 0x1000,
            entry_va: 0x0040_1000,
            sections: vec![ExecSection {
                name: ".text".to_string(),
                rva_start: 0x1000,
                rva_end: 0x2000,
                raw_offset: 0,
                raw_size: 0x1000,
                executable: true,
            }],
            iat_by_va: BTreeMap::new(),
            thunks: Vec::new(),
        }
    }

    fn check_c99_syntax(source: &str, extra_args: &[&str]) {
        let Ok(mut child) = Command::new("clang")
            .args(["--target=wasm32", "-std=c99", "-O2", "-fsyntax-only"])
            .args(extra_args)
            .args(["-x", "c", "-"])
            .stdin(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
        else {
            return;
        };
        child
            .stdin
            .as_mut()
            .expect("stdin")
            .write_all(source.as_bytes())
            .expect("write C99 source");
        let out = child.wait_with_output().expect("wait clang");
        assert!(
            out.status.success(),
            "clang syntax check {:?} failed:\n{}",
            extra_args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn preserves_af_flag_bit_4_in_pack_load_save_and_arithmetic() {
        // add eax, 0x0f; pushfd; popfd; sahf; lahf; ret
        let code: [u8; 8] = [0x83, 0xc0, 0x0f, 0x9c, 0x9d, 0x9e, 0x9f, 0xc3];
        let pe = make_test_pe(&code);
        let cfg = discover_cfg(&pe, &CfgOptions::default());
        let lifted = lift_program_to_c(&pe, &cfg);

        assert!(lifted.c_source.contains("vibe_pack_flags(uint32_t base, uint32_t cf, uint32_t pf, uint32_t af, uint32_t zf, uint32_t sf, uint32_t df, uint32_t of)"));
        assert!(lifted.c_source.contains("(1u << 4)"));
        assert!(lifted.c_source.contains("((af & 1u) << 4)"));
        assert!(lifted.c_source.contains("af = (_f >> 4) & 1u;"));
        assert!(lifted.c_source.contains("af = (_t >> 4) & 1u;"));
        assert!(lifted.c_source.contains("af = (_ah >> 4) & 1u;"));
        assert!(lifted.c_source.contains("af = (((_a ^ _b ^ _r) >> 4) & 1u);"));

        check_c99_syntax(&lifted.c_source, &[]);
    }

    #[test]
    fn emits_checked_mem_guards_and_compiles_both_modes() {
        // mov eax, [esp+4]; mov [esp+8], eax; ret
        let code: [u8; 9] = [0x8b, 0x44, 0x24, 0x04, 0x89, 0x44, 0x24, 0x08, 0xc3];
        let pe = make_test_pe(&code);
        let cfg = discover_cfg(&pe, &CfgOptions::default());
        let lifted = lift_program_to_c(&pe, &cfg);

        assert!(lifted.c_source.contains("#ifdef VIBE_CHECKED_MEM"));
        assert!(lifted.c_source.contains("cpu->mem_size"));
        assert!(lifted.c_source.contains("cpu->halted = 4u;"));
        assert!(lifted.c_source.contains("vibe_fallback(addr, cpu);"));
        assert!(lifted.c_source.contains("vibe_mem_in_bounds(cpu, addr, 1u)"));
        assert!(lifted.c_source.contains("vibe_mem_in_bounds(cpu, addr, 2u)"));
        assert!(lifted.c_source.contains("vibe_mem_in_bounds(cpu, addr, 4u)"));

        check_c99_syntax(&lifted.c_source, &[]);
        check_c99_syntax(&lifted.c_source, &["-DVIBE_CHECKED_MEM"]);
    }

    #[test]
    fn emits_valid_vibe_cpu64_header() {
        let hdr = emit_vibe_cpu64_header();

        for field in [
            "uint64_t rax;",
            "uint64_t rcx;",
            "uint64_t rdx;",
            "uint64_t rbx;",
            "uint64_t rsp;",
            "uint64_t rbp;",
            "uint64_t rsi;",
            "uint64_t rdi;",
            "uint64_t r8;",
            "uint64_t r9;",
            "uint64_t r10;",
            "uint64_t r11;",
            "uint64_t r12;",
            "uint64_t r13;",
            "uint64_t r14;",
            "uint64_t r15;",
            "uint64_t rip;",
            "uint64_t rflags;",
            "uint64_t fs_base;",
            "uint64_t gs_base;",
            "uint64_t mem_size;",
            "uint32_t halted;",
            "VibeXmm xmm[16];",
        ] {
            assert!(hdr.contains(field), "missing field in VibeCpu64: {}", field);
        }

        check_c99_syntax(&hdr, &[]);
    }

    fn make_test_pe64(code: &[u8]) -> LoadedPe {
        let image_base = 0x0000_0001_4000_0000u64;
        let mut data = vec![0u8; 0x1000];
        data[..code.len()].copy_from_slice(code);
        LoadedPe {
            path: "test_lift64.exe".to_string(),
            data,
            machine: machine::AMD64,
            is_pe32_plus: true,
            image_base,
            size_of_image: 0x2000,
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
            iat_by_va: BTreeMap::new(),
            thunks: Vec::new(),
            exports: Vec::new(),
        }
    }

    #[test]
    fn records_fallback_mnemonics_histogram() {
        // cpuid (0f a2) -> fallback; followed by ret (c3)
        let code: [u8; 3] = [0x0f, 0xa2, 0xc3];
        let pe = make_test_pe(&code);
        let cfg = discover_cfg(&pe, &CfgOptions::default());
        let lifted = lift_program_to_c(&pe, &cfg);

        assert_eq!(lifted.stats.fallback_insns, 1);
        assert_eq!(lifted.stats.fallback_mnemonics.get("Cpuid"), Some(&1));
        check_c99_syntax(&lifted.c_source, &[]);
    }

    #[test]
    fn lifts_new_high_roi_opcodes_and_compiles() {
        let code: &[u8] = &[
            0xf3, 0x90, // pause
            0x0f, 0xae, 0xf0, // mfence
            0x0f, 0xae, 0xf8, // sfence
            0x0f, 0xae, 0xe8, // lfence
            0xf6, 0xeb, // imul bl (8-bit)
            0x66, 0xf7, 0xeb, // imul bx (16-bit)
            0x66, 0x6b, 0xc3, 0x05, // imul ax, bx, 5 (16-bit 3-op)
            0xf6, 0xf3, // div bl (8-bit)
            0x66, 0xf7, 0xf3, // div bx (16-bit)
            0xf6, 0xfb, // idiv bl (8-bit)
            0x66, 0xf7, 0xfb, // idiv bx (16-bit)
            0x66, 0xab, // stosw
            0x66, 0xa5, // movsw
            0xac, // lodsb
            0x66, 0xad, // lodsw
            0xad, // lodsd
            0xf2, 0xae, // repne scasb
            0x66, 0xaf, // scasw
            0xaf, // scasd
            0xf3, 0xa6, // repe cmpsb
            0x66, 0xa7, // cmpsw
            0xa7, // cmpsd
            0x0f, 0xa3, 0xd8, // bt eax, ebx
            0x0f, 0xab, 0xd8, // bts eax, ebx
            0x0f, 0xb3, 0xd8, // btr eax, ebx
            0x0f, 0xbb, 0xd8, // btc eax, ebx
            0x0f, 0xbc, 0xc3, // bsf eax, ebx
            0x0f, 0xbd, 0xc3, // bsr eax, ebx
            0xcb, // retf
        ];
        let pe = make_test_pe(code);
        let cfg = discover_cfg(&pe, &CfgOptions::default());
        let lifted = lift_program_to_c(&pe, &cfg);

        assert_eq!(
            lifted.stats.fallback_insns, 0,
            "unexpected fallbacks: {:?}",
            lifted.stats.fallback_mnemonics
        );
        assert!(lifted.stats.fallback_mnemonics.is_empty());
        assert!(lifted.c_source.contains("__builtin_ctz"));
        assert!(lifted.c_source.contains("__builtin_clz"));
        assert!(lifted.c_source.contains("vibe_w16"));
        assert!(lifted.c_source.contains("vibe_r16"));

        check_c99_syntax(&lifted.c_source, &[]);
        check_c99_syntax(&lifted.c_source, &["-DVIBE_CHECKED_MEM"]);
    }

    #[test]
    fn lifts_pe32_plus_x64_to_compilable_c99() {
        // sub rsp, 0x28; mov rax, rcx; add rax, rdx; lea r8, [rip+0x10]; mov [rsp], r8;
        // bsf r9, rax; bsr r10, rax; bts rax, 3; imul r11, rax, 7; add rsp, 0x28; ret
        let code: &[u8] = &[
            0x48, 0x83, 0xec, 0x28, // sub rsp, 0x28
            0x48, 0x89, 0xc8, // mov rax, rcx
            0x48, 0x01, 0xd0, // add rax, rdx
            0x4c, 0x8d, 0x05, 0x10, 0x00, 0x00, 0x00, // lea r8, [rip+0x10]
            0x4c, 0x89, 0x04, 0x24, // mov [rsp], r8
            0x4c, 0x0f, 0xbc, 0xc8, // bsf r9, rax
            0x4c, 0x0f, 0xbd, 0xd0, // bsr r10, rax
            0x48, 0x0f, 0xba, 0xe8, 0x03, // bts rax, 3
            0x4c, 0x6b, 0xd8, 0x07, // imul r11, rax, 7
            0x48, 0x83, 0xc4, 0x28, // add rsp, 0x28
            0xc3, // ret
        ];
        let pe = make_test_pe64(code);
        let cfg = discover_cfg_64(&pe, &CfgOptions64::default());
        let lifted = lift_program_to_c_64(&pe, &cfg);

        assert_eq!(
            lifted.stats.fallback_insns, 0,
            "unexpected x64 fallbacks: {:?}",
            lifted.stats.fallback_mnemonics
        );
        assert!(lifted.c_source.contains("typedef struct VibeCpu64"));
        assert!(lifted.c_source.contains("vibe_exec64"));
        assert!(lifted.c_source.contains("vibe_dispatch64"));
        assert!(lifted.c_source.contains("vibe_get_entry_va64"));
        assert!(lifted.c_source.contains("fn64_0000000140001000"));
        assert!(lifted.c_source.contains("vibe64_r64"));
        assert!(lifted.c_source.contains("vibe64_w64"));

        check_c99_syntax(&lifted.c_source, &[]);
        check_c99_syntax(&lifted.c_source, &["-DVIBE_CHECKED_MEM"]);
    }
}
