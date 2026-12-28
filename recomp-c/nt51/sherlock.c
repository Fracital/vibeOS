/*
 * NT 5.1 (Windows XP SP1) Dr. Watson / Sherlock (base/mvdm/wow16/sherlock)
 * 16-bit x86 fault/exception classifier, UAE error decoder, instruction length
 * decoder, CS:IP/SS:SP/FLAGS register snapshot formatter, and diagnostic fault
 * ring buffer ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/wow16/sherlock/:
 *   - drwatson.h:
 *       eClu..e32b (0..16), bClu..b32b bitmasks,
 *       DefFlag (bDeb | bDis | bErr | bMod | bLin | bLoc | bPar | bSou).
 *   - drwatson.c:
 *       FaultCause() / DecodeFault() (int 0/6/13/20/21, NullSelector,
 *       InvalidSelector, SegmentNotPresent, ExceedSegmentBounds, CodeSegment,
 *       ExecuteOnlySegment, ReadOnlySegment),
 *       SegFlags() (SegRights >> 8, 0x80 present, 0x08 code/data, 0x02 RW/XR),
 *       flBit[] (O=11, D=10, I=9, S=7, Z=6, A=4, P=2, C=0; T=8 added for
 *       complete 16-bit FLAGS reporting),
 *       PrepareToParty() (iFeelLucky bits: 1=continue, 2=skip report,
 *       4=continue in KERNEL, 8=continue in USER, 16=allow sound),
 *       DisAsmAround() context window helper.
 *   - disasm.h:
 *       memNOP..memSegMem (0..5), MemByte..MemTword, memNoSeg..memGS (0..6),
 *       strCX..segGS (1..64), gpSafe, gpRegs, gpStack, memOp, memSeg, memSize.
 *   - disasm.c:
 *       IsPrefix() (0x26/0x2E/0x36/0x3E/0x64/0x65/0x66/0x67/0xF0/0xF2/0xF3),
 *       ModRMGeneral() (16-bit & 32-bit addressing, SIB, disp8/disp16/disp32),
 *       ops[], simple[], dsimple[], stringOp[], DisAsmF() (0x0F extended ops).
 *   - error.c:
 *       LogErrorStr() (ERR_WARNING 0x8000), LogParamErrorStr()
 *       (ERR_FLAGS_MASK, ERR_BAD_* categories).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Constants from drwatson.h --- */

#define SH_E_CLU  0u
#define SH_E_DEB  1u
#define SH_E_DIS  2u
#define SH_E_ERR  3u
#define SH_E_INF  4u
#define SH_E_LIN  5u
#define SH_E_LOC  6u
#define SH_E_MOD  7u
#define SH_E_PAR  8u
#define SH_E_REG  9u
#define SH_E_SUM  10u
#define SH_E_SEG  11u
#define SH_E_SOU  12u
#define SH_E_STA  13u
#define SH_E_TAS  14u
#define SH_E_TIM  15u
#define SH_E_32B  16u

#define SH_B_CLU  (1u << SH_E_CLU)
#define SH_B_DEB  (1u << SH_E_DEB)
#define SH_B_DIS  (1u << SH_E_DIS)
#define SH_B_ERR  (1u << SH_E_ERR)
#define SH_B_INF  (1u << SH_E_INF)
#define SH_B_LIN  (1u << SH_E_LIN)
#define SH_B_LOC  (1u << SH_E_LOC)
#define SH_B_MOD  (1u << SH_E_MOD)
#define SH_B_PAR  (1u << SH_E_PAR)
#define SH_B_REG  (1u << SH_E_REG)
#define SH_B_SUM  (1u << SH_E_SUM)
#define SH_B_SEG  (1u << SH_E_SEG)
#define SH_B_SOU  (1u << SH_E_SOU)
#define SH_B_STA  (1u << SH_E_STA)
#define SH_B_TAS  (1u << SH_E_TAS)
#define SH_B_TIM  (1u << SH_E_TIM)
#define SH_B_32B  (1u << SH_E_32B)

#define SH_DEF_FLAG \
    (SH_B_DEB | SH_B_DIS | SH_B_ERR | SH_B_MOD | \
     SH_B_LIN | SH_B_LOC | SH_B_PAR | SH_B_SOU)

/* --- iFeelLucky policy bits from drwatson.c --- */

#define SH_LUCKY_CONTINUE        1u
#define SH_LUCKY_SKIP_REPORT     2u
#define SH_LUCKY_CONTINUE_KERNEL 4u
#define SH_LUCKY_CONTINUE_USER   8u
#define SH_LUCKY_ALLOW_SOUND     16u

/* Module blame classes for PrepareToParty() */
#define SH_MOD_APP     0u
#define SH_MOD_KERNEL  1u
#define SH_MOD_USER    2u
#define SH_MOD_OTHER   3u

/* --- Constants from disasm.h --- */

#define SH_MEM_NOP     0u
#define SH_MEM_READ    1u
#define SH_MEM_WRITE   2u
#define SH_MEM_RMW     3u
#define SH_MEM_SEG_REG 4u
#define SH_MEM_SEG_MEM 5u

#define SH_SEG_NONE 0u
#define SH_SEG_ES   1u
#define SH_SEG_CS   2u
#define SH_SEG_SS   3u
#define SH_SEG_DS   4u
#define SH_SEG_FS   5u
#define SH_SEG_GS   6u

#define SH_GP_STR_CX 1u
#define SH_GP_STR_SI 2u
#define SH_GP_STR_DI 4u
#define SH_GP_SEG_DS 8u
#define SH_GP_SEG_ES 16u
#define SH_GP_SEG_FS 32u
#define SH_GP_SEG_GS 64u

/* --- Fault vector numbers (x86-16 + drwatson.c/toolhelp.h) --- */

#define SH_VEC_DE   0u   /* Divide Error */
#define SH_VEC_DB   1u   /* Debug */
#define SH_VEC_NMI  2u   /* Non-Maskable Interrupt */
#define SH_VEC_BP   3u   /* Breakpoint */
#define SH_VEC_OF   4u   /* Overflow */
#define SH_VEC_BR   5u   /* BOUND Range Exceeded */
#define SH_VEC_UD   6u   /* Invalid Opcode */
#define SH_VEC_NM   7u   /* Device Not Available (no FPU) */
#define SH_VEC_DF   8u   /* Double Fault */
#define SH_VEC_TS   10u  /* Invalid TSS */
#define SH_VEC_NP   11u  /* Segment Not Present */
#define SH_VEC_SS   12u  /* Stack-Segment Fault */
#define SH_VEC_GP   13u  /* General Protection Fault */
#define SH_VEC_PF   14u  /* Page Fault */
#define SH_VEC_MF   16u  /* x87 FPU Floating-Point Error */
#define SH_VEC_LOG_ERROR  20u  /* drwatson.c FaultCause() case 20 */
#define SH_VEC_LOG_PARAM  21u  /* drwatson.c FaultCause() case 21 */
#define SH_VEC_CTL_SYSRQ  256u /* toolhelp.h INT_CTLALTSYSRQ */

/* Fault classification classes */
#define SH_CLASS_UNKNOWN   0u
#define SH_CLASS_FAULT     1u
#define SH_CLASS_TRAP      2u
#define SH_CLASS_ABORT     3u
#define SH_CLASS_INTERRUPT 4u
#define SH_CLASS_LOG       5u

/* Fault severity levels */
#define SH_SEV_UNKNOWN     0u
#define SH_SEV_INFO        1u
#define SH_SEV_WARNING     2u
#define SH_SEV_RECOVERABLE 3u
#define SH_SEV_FATAL       4u
#define SH_SEV_CRITICAL    5u

/* DecodeFault() cause codes (drwatson.c) */
#define SH_CAUSE_NONE               0u
#define SH_CAUSE_NULL_SELECTOR      1u
#define SH_CAUSE_INVALID_SELECTOR   2u
#define SH_CAUSE_SEG_NOT_PRESENT    3u
#define SH_CAUSE_EXCEED_SEG_BOUNDS  4u
#define SH_CAUSE_WRITE_CODE_SEG     5u
#define SH_CAUSE_READ_EXEC_ONLY     6u
#define SH_CAUSE_WRITE_READ_ONLY    7u
#define SH_CAUSE_WRAP_AROUND        8u
#define SH_CAUSE_UNKNOWN            9u

/* SegFlags() result codes (drwatson.c) */
#define SH_SEGFLAG_NULL        0u
#define SH_SEGFLAG_INVALID     1u
#define SH_SEGFLAG_NOT_PRESENT 2u
#define SH_SEGFLAG_CODE_EXO    3u
#define SH_SEGFLAG_CODE_EXR    4u
#define SH_SEGFLAG_DATA_RO     5u
#define SH_SEGFLAG_DATA_RW     6u

/* LogError / LogParamError categories (error.c) */
#define SH_ERR_WARNING_BIT   0x8000u
#define SH_ERR_PARAM_BIT     0x4000u
#define SH_ERR_FLAGS_MASK    0xC000u

#define SH_PARAM_CAT_GENERIC 0u
#define SH_PARAM_CAT_INT     1u
#define SH_PARAM_CAT_FLAGS   2u
#define SH_PARAM_CAT_DWORD   3u
#define SH_PARAM_CAT_PTR     4u
#define SH_PARAM_CAT_HANDLE  5u

/* --- Global state (static to keep wasm32 stack minimal) --- */

static uint32_t g_dd_flag = SH_DEF_FLAG;
static uint32_t g_trap_zero = 0u;
static uint32_t g_feel_lucky = SH_LUCKY_CONTINUE;
static uint32_t g_im_trying = 0u;

/* Last decoded instruction metadata (mirrors disasm.h globals) */
static uint32_t g_last_len = 0u;
static uint32_t g_last_mem_op = SH_MEM_NOP;
static uint32_t g_last_mem_seg = SH_SEG_DS;
static uint32_t g_last_mem_size = 0u;
static uint32_t g_last_gp_safe = 0u;
static uint32_t g_last_gp_regs = 0u;
static int32_t  g_last_gp_stack = 0;
static uint32_t g_last_prefix_cnt = 0u;
static uint32_t g_last_has_0f = 0u;
static uint32_t g_last_has_modrm = 0u;
static uint32_t g_last_opcode = 0u;
static uint32_t g_last_data32 = 0u;
static uint32_t g_last_adr32 = 0u;
static uint32_t g_last_disp_len = 0u;
static uint32_t g_last_imm_len = 0u;
static uint32_t g_last_valid = 0u;

/* Diagnostic log ring buffer */
#define SH_RING_CAP 64u

typedef struct {
    uint32_t module_hash;
    uint32_t fault_code;
    uint32_t cs;
    uint32_t ip;
    uint32_t timestamp;
    uint32_t cause;
    uint32_t flags;
    uint32_t seq;
} ShFaultEntry;

static ShFaultEntry g_ring[SH_RING_CAP];
static uint32_t g_ring_head = 0u;
static uint32_t g_ring_count = 0u;
static uint32_t g_ring_total = 0u;
static uint32_t g_ring_overflow = 0u;

/* --- Static string helpers (no libc imports) --- */

static void sh_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t sh_cstr_copy(uint8_t *dst, uint32_t cap, const char *src) {
    uint32_t i = 0u;
    if (dst == 0 || cap == 0u) {
        return 0u;
    }
    while (src[i] != '\0' && (i + 1u) < cap) {
        dst[i] = (uint8_t)src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static uint32_t sh_append_char(uint8_t *dst, uint32_t cap, uint32_t pos, char ch) {
    if (pos + 1u < cap) {
        dst[pos] = (uint8_t)ch;
        dst[pos + 1u] = 0u;
        return pos + 1u;
    }
    return pos;
}

static uint32_t sh_append_str(uint8_t *dst, uint32_t cap, uint32_t pos, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && (pos + 1u) < cap) {
        dst[pos++] = (uint8_t)s[i++];
    }
    if (cap > 0u) {
        dst[pos] = 0u;
    }
    return pos;
}

static uint32_t sh_append_hex16(uint8_t *dst, uint32_t cap, uint32_t pos, uint32_t val) {
    static const char hex[] = "0123456789abcdef";
    uint32_t shift;
    for (shift = 12u; ; shift -= 4u) {
        pos = sh_append_char(dst, cap, pos, hex[(val >> shift) & 0xFu]);
        if (shift == 0u) {
            break;
        }
    }
    return pos;
}

static uint32_t sh_append_hex8(uint8_t *dst, uint32_t cap, uint32_t pos, uint32_t val) {
    static const char hex[] = "0123456789abcdef";
    pos = sh_append_char(dst, cap, pos, hex[(val >> 4u) & 0xFu]);
    pos = sh_append_char(dst, cap, pos, hex[val & 0xFu]);
    return pos;
}

/* FNV-1a 32-bit hash for module names (uses only 32-bit ops) */
WASM_EXPORT
uint32_t sherlock_hash_module_name(const uint8_t *name, uint32_t len) {
    uint32_t h = 2166136261u;
    uint32_t i;
    if (name == 0) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint32_t c = (uint32_t)name[i];
        if (c >= 'a' && c <= 'z') {
            c -= 32u;
        }
        h ^= c;
        h *= 16777619u;
    }
    return h;
}

/* --- drwatson.h configuration flags --- */

WASM_EXPORT
uint32_t sherlock_get_default_flags(void) {
    return SH_DEF_FLAG;
}

WASM_EXPORT
void sherlock_set_flags(uint32_t flags) {
    g_dd_flag = flags;
}

WASM_EXPORT
uint32_t sherlock_get_flags(void) {
    return g_dd_flag;
}

WASM_EXPORT
void sherlock_set_flag_bit(uint32_t bit, uint32_t enable) {
    if (bit >= 32u) {
        return;
    }
    if (enable) {
        g_dd_flag |= (1u << bit);
    } else {
        g_dd_flag &= ~(1u << bit);
    }
}

WASM_EXPORT
uint32_t sherlock_test_flag_bit(uint32_t bit) {
    if (bit >= 32u) {
        return 0u;
    }
    return (g_dd_flag >> bit) & 1u;
}

WASM_EXPORT
void sherlock_set_options(uint32_t trap_zero, uint32_t feel_lucky) {
    g_trap_zero = trap_zero ? 1u : 0u;
    g_feel_lucky = feel_lucky;
}

WASM_EXPORT
void sherlock_reset_retry_state(void) {
    g_im_trying = 0u;
}

/* --- Fault / Exception Vector Classifier --- */

WASM_EXPORT
uint32_t sherlock_classify_vector(uint32_t vector) {
    switch (vector) {
        case SH_VEC_DE:  return SH_CLASS_FAULT;
        case SH_VEC_DB:  return SH_CLASS_TRAP;
        case SH_VEC_NMI: return SH_CLASS_INTERRUPT;
        case SH_VEC_BP:  return SH_CLASS_TRAP;
        case SH_VEC_OF:  return SH_CLASS_TRAP;
        case SH_VEC_BR:  return SH_CLASS_FAULT;
        case SH_VEC_UD:  return SH_CLASS_FAULT;
        case SH_VEC_NM:  return SH_CLASS_FAULT;
        case SH_VEC_DF:  return SH_CLASS_ABORT;
        case SH_VEC_TS:  return SH_CLASS_FAULT;
        case SH_VEC_NP:  return SH_CLASS_FAULT;
        case SH_VEC_SS:  return SH_CLASS_FAULT;
        case SH_VEC_GP:  return SH_CLASS_FAULT;
        case SH_VEC_PF:  return SH_CLASS_FAULT;
        case SH_VEC_MF:  return SH_CLASS_FAULT;
        case SH_VEC_LOG_ERROR:
        case SH_VEC_LOG_PARAM:
            return SH_CLASS_LOG;
        case SH_VEC_CTL_SYSRQ:
            return SH_CLASS_INTERRUPT;
        default:
            return SH_CLASS_UNKNOWN;
    }
}

WASM_EXPORT
uint32_t sherlock_vector_severity(uint32_t vector) {
    switch (vector) {
        case SH_VEC_DB:
        case SH_VEC_BP:
            return SH_SEV_INFO;
        case SH_VEC_OF:
        case SH_VEC_LOG_PARAM:
        case SH_VEC_CTL_SYSRQ:
            return SH_SEV_WARNING;
        case SH_VEC_DE:
        case SH_VEC_BR:
        case SH_VEC_NM:
        case SH_VEC_MF:
            return SH_SEV_RECOVERABLE;
        case SH_VEC_UD:
        case SH_VEC_TS:
        case SH_VEC_NP:
        case SH_VEC_SS:
        case SH_VEC_GP:
        case SH_VEC_PF:
        case SH_VEC_LOG_ERROR:
            return SH_SEV_FATAL;
        case SH_VEC_NMI:
        case SH_VEC_DF:
            return SH_SEV_CRITICAL;
        default:
            return SH_SEV_UNKNOWN;
    }
}

/* drwatson.c Sherlock(): traps #UD(6), #GP(13), and #DE(0) when trapZero != 0 */
WASM_EXPORT
uint32_t sherlock_should_trap(uint32_t vector) {
    if (vector == SH_VEC_UD || vector == SH_VEC_GP) {
        return 1u;
    }
    if (vector == SH_VEC_DE && g_trap_zero != 0u) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT
uint32_t sherlock_vector_has_error_code(uint32_t vector) {
    switch (vector) {
        case SH_VEC_DF:
        case SH_VEC_TS:
        case SH_VEC_NP:
        case SH_VEC_SS:
        case SH_VEC_GP:
        case SH_VEC_PF:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT
uint32_t sherlock_vector_name(uint32_t vector, uint8_t *out, uint32_t cap) {
    const char *s;
    switch (vector) {
        case SH_VEC_DE:  s = "#DE Divide Error"; break;
        case SH_VEC_DB:  s = "#DB Debug"; break;
        case SH_VEC_NMI: s = "#NMI Non-Maskable Interrupt"; break;
        case SH_VEC_BP:  s = "#BP Breakpoint"; break;
        case SH_VEC_OF:  s = "#OF Overflow"; break;
        case SH_VEC_BR:  s = "#BR BOUND Range Exceeded"; break;
        case SH_VEC_UD:  s = "#UD Invalid Opcode"; break;
        case SH_VEC_NM:  s = "#NM Device Not Available"; break;
        case SH_VEC_DF:  s = "#DF Double Fault"; break;
        case SH_VEC_TS:  s = "#TS Invalid TSS"; break;
        case SH_VEC_NP:  s = "#NP Segment Not Present"; break;
        case SH_VEC_SS:  s = "#SS Stack-Segment Fault"; break;
        case SH_VEC_GP:  s = "#GP General Protection Fault"; break;
        case SH_VEC_PF:  s = "#PF Page Fault"; break;
        case SH_VEC_MF:  s = "#MF Floating-Point Error"; break;
        case SH_VEC_LOG_ERROR: s = "ErrorLog"; break;
        case SH_VEC_LOG_PARAM: s = "ParameterErrorLog"; break;
        case SH_VEC_CTL_SYSRQ: s = "Ctrl-Alt-SysRq"; break;
        default: s = "Unknown"; break;
    }
    return sh_cstr_copy(out, cap, s);
}

/* SegFlags() from drwatson.c: decode DPMI access-rights word */
WASM_EXPORT
uint32_t sherlock_seg_flags(uint32_t selector, uint32_t seg_rights) {
    uint32_t ar;
    if ((selector & 0xFFFFu) == 0u) {
        return SH_SEGFLAG_NULL;
    }
    if ((seg_rights & 0xFFFFu) == 0u) {
        return SH_SEGFLAG_INVALID;
    }
    ar = (seg_rights >> 8u) & 0xFFu;
    if ((ar & 0x80u) == 0u) {
        return SH_SEGFLAG_NOT_PRESENT;
    }
    if ((ar & 0x08u) != 0u) {
        return (ar & 0x02u) ? SH_SEGFLAG_CODE_EXR : SH_SEGFLAG_CODE_EXO;
    }
    return (ar & 0x02u) ? SH_SEGFLAG_DATA_RW : SH_SEGFLAG_DATA_RO;
}

/* DecodeFault() from drwatson.c: diagnose UAE memory access cause */
WASM_EXPORT
uint32_t sherlock_decode_fault_cause(
    uint32_t mem_op,
    uint32_t selector,
    uint32_t seg_rights,
    uint32_t seg_limit,
    uint32_t offset,
    uint32_t access_size
) {
    uint32_t ar;
    switch (mem_op) {
        case SH_MEM_NOP:
            return SH_CAUSE_NONE;

        case SH_MEM_SEG_REG:
        case SH_MEM_SEG_MEM:
            if ((seg_rights & 0xFFFFu) == 0u) {
                return SH_CAUSE_INVALID_SELECTOR;
            }
            return SH_CAUSE_NONE;

        case SH_MEM_READ:
        case SH_MEM_RMW:
        case SH_MEM_WRITE:
            if ((selector & 0xFFFFu) == 0u) {
                return SH_CAUSE_NULL_SELECTOR;
            }
            if ((seg_rights & 0xFFFFu) == 0u) {
                return SH_CAUSE_INVALID_SELECTOR;
            }
            ar = (seg_rights >> 8u) & 0xFFu;
            if ((ar & 0x80u) == 0u) {
                return SH_CAUSE_SEG_NOT_PRESENT;
            }
            if (offset > (0xFFFFFFFFu - access_size)) {
                return SH_CAUSE_WRAP_AROUND;
            }
            if (seg_limit < (offset + access_size)) {
                return SH_CAUSE_EXCEED_SEG_BOUNDS;
            }
            if ((ar & 0x08u) != 0u) {
                if (mem_op == SH_MEM_RMW || mem_op == SH_MEM_WRITE) {
                    return SH_CAUSE_WRITE_CODE_SEG;
                }
                if ((ar & 0x02u) == 0u) {
                    return SH_CAUSE_READ_EXEC_ONLY;
                }
            } else {
                if ((mem_op == SH_MEM_RMW || mem_op == SH_MEM_WRITE) &&
                    (ar & 0x02u) == 0u) {
                    return SH_CAUSE_WRITE_READ_ONLY;
                }
            }
            return SH_CAUSE_NONE;

        default:
            return SH_CAUSE_UNKNOWN;
    }
}

WASM_EXPORT
uint32_t sherlock_cause_name(uint32_t cause, uint8_t *out, uint32_t cap) {
    const char *s;
    switch (cause) {
        case SH_CAUSE_NONE:              s = "None"; break;
        case SH_CAUSE_NULL_SELECTOR:     s = "Null Selector"; break;
        case SH_CAUSE_INVALID_SELECTOR:  s = "Invalid Selector"; break;
        case SH_CAUSE_SEG_NOT_PRESENT:   s = "Segment Not Present"; break;
        case SH_CAUSE_EXCEED_SEG_BOUNDS: s = "Exceeds Segment Bounds"; break;
        case SH_CAUSE_WRITE_CODE_SEG:    s = "Write to Code Segment"; break;
        case SH_CAUSE_READ_EXEC_ONLY:    s = "Read Execute-Only Segment"; break;
        case SH_CAUSE_WRITE_READ_ONLY:   s = "Write to Read-Only Segment"; break;
        case SH_CAUSE_WRAP_AROUND:       s = "Segment Wrap-Around"; break;
        default:                         s = "Unknown Cause"; break;
    }
    return sh_cstr_copy(out, cap, s);
}

/* PrepareToParty() from drwatson.c: determine if UAE may continue */
WASM_EXPORT
uint32_t sherlock_can_continue_uae(
    uint32_t vector,
    uint32_t gp_safe,
    uint32_t mod_class,
    uint32_t user_ignore
) {
    if (vector != SH_VEC_GP && vector != SH_VEC_UD &&
        !(vector == SH_VEC_DE && g_trap_zero != 0u)) {
        return 0u;
    }
    if ((g_feel_lucky & SH_LUCKY_CONTINUE) == 0u) {
        return 0u;
    }
    if (gp_safe == 0u) {
        return 0u;
    }
    if (mod_class == SH_MOD_KERNEL && (g_feel_lucky & SH_LUCKY_CONTINUE_KERNEL) == 0u) {
        return 0u;
    }
    if (mod_class == SH_MOD_USER && (g_feel_lucky & SH_LUCKY_CONTINUE_USER) == 0u) {
        return 0u;
    }
    if (g_im_trying > 0u) {
        g_im_trying--;
        return 1u;
    }
    if (user_ignore == 0u) {
        return 0u;
    }
    g_im_trying = 100u;
    return 1u;
}

/* LogErrorStr() / LogParamErrorStr() classifier from error.c */
WASM_EXPORT
uint32_t sherlock_log_error_is_warning(uint32_t err_code) {
    return (err_code & SH_ERR_WARNING_BIT) ? 1u : 0u;
}

WASM_EXPORT
uint32_t sherlock_classify_param_error(uint32_t err_code) {
    uint32_t normalized = (err_code & ~SH_ERR_FLAGS_MASK) | SH_ERR_PARAM_BIT;
    uint32_t low = normalized & 0x0FFFu;
    /* NT 5.1 logerror.h ERR_BAD_* ranges (low 12 bits) */
    if (low == 0x0001u || low == 0x0002u) {
        return SH_PARAM_CAT_INT;     /* ERR_BAD_VALUE / ERR_BAD_INDEX */
    }
    if (low == 0x0003u || low == 0x0004u) {
        return SH_PARAM_CAT_FLAGS;   /* ERR_BAD_FLAGS / ERR_BAD_SELECTOR */
    }
    if (low == 0x0005u || low == 0x0006u || low == 0x0007u) {
        return SH_PARAM_CAT_DWORD;   /* ERR_BAD_DFLAGS / DVALUE / DINDEX */
    }
    if (low == 0x0008u || low == 0x0009u || low == 0x000Au) {
        return SH_PARAM_CAT_PTR;     /* ERR_BAD_PTR / FUNC_PTR / STRING_PTR */
    }
    if (low >= 0x0010u && low <= 0x002Fu) {
        return SH_PARAM_CAT_HANDLE;  /* ERR_BAD_H* / ERR_BAD_HANDLE */
    }
    return SH_PARAM_CAT_GENERIC;
}

/* --- 16-bit x86 Instruction Prefix / Opcode / ModRM Length Decoder --- */
/* Ported from NT 5.1 base/mvdm/wow16/sherlock/disasm.c */

static uint32_t sh_is_prefix(uint8_t op, uint32_t *data32, uint32_t *adr32,
                             uint32_t *seg_ovr, uint32_t *gp_regs) {
    switch (op) {
        case 0x26u: *seg_ovr = SH_SEG_ES; return 1u;
        case 0x2Eu: *seg_ovr = SH_SEG_CS; return 1u;
        case 0x36u: *seg_ovr = SH_SEG_SS; return 1u;
        case 0x3Eu: *seg_ovr = SH_SEG_DS; return 1u;
        case 0x64u: *seg_ovr = SH_SEG_FS; return 1u;
        case 0x65u: *seg_ovr = SH_SEG_GS; return 1u;
        case 0x66u: *data32 = (*data32) ? 0u : 1u; return 1u;
        case 0x67u: *adr32 = (*adr32) ? 0u : 1u; return 1u;
        case 0xF0u: return 1u; /* LOCK */
        case 0xF2u: *gp_regs |= SH_GP_STR_CX; return 1u; /* REPNE */
        case 0xF3u: *gp_regs |= SH_GP_STR_CX; return 1u; /* REP/REPE */
        default: return 0u;
    }
}

/* Decode ModRM (+ optional SIB + disp8/disp16/disp32). Returns 1 on success. */
static uint32_t sh_decode_modrm(
    const uint8_t *code,
    uint32_t max_len,
    uint32_t *pos,
    uint32_t adr32,
    uint32_t *reg_field,
    uint32_t *is_mem,
    uint32_t *disp_len,
    uint32_t *seg_ovr,
    uint32_t seg_explicit
) {
    uint8_t modrm;
    uint32_t mod, rm;

    if (*pos >= max_len) {
        return 0u;
    }
    modrm = code[(*pos)++];
    mod = (uint32_t)((modrm >> 6u) & 3u);
    *reg_field = (uint32_t)((modrm >> 3u) & 7u);
    rm = (uint32_t)(modrm & 7u);
    *disp_len = 0u;

    if (mod == 3u) {
        *is_mem = 0u;
        return 1u;
    }
    *is_mem = 1u;

    if (adr32) {
        uint32_t eff_mod = mod;
        if (rm == 4u) {
            uint8_t sib;
            uint32_t base;
            if (*pos >= max_len) {
                return 0u;
            }
            sib = code[(*pos)++];
            base = (uint32_t)(sib & 7u);
            if (base == 5u && eff_mod == 0u) {
                eff_mod = 2u;
            } else if ((base == 4u || base == 5u) && !seg_explicit) {
                *seg_ovr = SH_SEG_SS;
            }
        } else if (rm == 5u && eff_mod == 0u) {
            eff_mod = 2u;
        } else if (rm == 5u && !seg_explicit) {
            *seg_ovr = SH_SEG_SS;
        }

        if (eff_mod == 1u) {
            *disp_len = 1u;
        } else if (eff_mod == 2u) {
            *disp_len = 4u;
        }
    } else {
        if (mod == 0u && rm == 6u) {
            *disp_len = 2u;
        } else {
            if (!seg_explicit && (rm == 2u || rm == 3u || rm == 6u)) {
                *seg_ovr = SH_SEG_SS;
            }
            if (mod == 1u) {
                *disp_len = 1u;
            } else if (mod == 2u) {
                *disp_len = 2u;
            }
        }
    }

    if (*pos + *disp_len > max_len) {
        return 0u;
    }
    *pos += *disp_len;
    return 1u;
}

static uint32_t sh_decode_0f(
    const uint8_t *code,
    uint32_t max_len,
    uint32_t *pos,
    uint32_t data32,
    uint32_t adr32,
    uint32_t seg_explicit,
    uint32_t *seg_ovr,
    uint32_t *mem_op,
    uint32_t *mem_size,
    uint32_t *disp_len,
    uint32_t *imm_len,
    uint32_t *has_modrm,
    uint32_t *gp_safe
) {
    uint8_t op;
    uint32_t reg_f = 0u, is_mem = 0u;

    if (*pos >= max_len) {
        return 0u;
    }
    op = code[(*pos)++];
    g_last_opcode = (uint32_t)op;

    /* Jcc near (0x80..0x8F) */
    if (op >= 0x80u && op <= 0x8Fu) {
        *imm_len = data32 ? 4u : 2u;
        if (*pos + *imm_len > max_len) {
            return 0u;
        }
        *pos += *imm_len;
        return 1u;
    }

    /* SETcc r/m8 (0x90..0x9F) */
    if (op >= 0x90u && op <= 0x9Fu) {
        *has_modrm = 1u;
        if (!sh_decode_modrm(code, max_len, pos, adr32, &reg_f, &is_mem,
                             disp_len, seg_ovr, seg_explicit)) {
            return 0u;
        }
        if (is_mem) {
            *mem_op = SH_MEM_WRITE;
            *mem_size = 1u;
        }
        *gp_safe = 1u;
        return 1u;
    }

    /* 0x0F BSWAP (0xC8..0xCF) */
    if (op >= 0xC8u && op <= 0xCFu) {
        return 1u;
    }

    switch (op) {
        /* 0x0F no-operand ops */
        case 0x06u: /* CLTS */
        case 0x08u: /* INVD */
        case 0x09u: /* WBINVD */
        case 0x0Bu: /* UD2 */
        case 0x31u: /* RDTSC */
        case 0xA0u: /* PUSH FS */
        case 0xA1u: /* POP FS */
        case 0xA2u: /* CPUID */
        case 0xA8u: /* PUSH GS */
        case 0xA9u: /* POP GS */
            return 1u;

        /* ModRM 16/32-bit groups (grp6, grp7, LAR, LSL, MOV CR/DR/TR) */
        case 0x00u: /* Grp6: sldt/str/lldt/ltr/verr/verw */
        case 0x01u: /* Grp7: sgdt/sidt/lgdt/lidt/smsw/lmsw/invlpg */
        case 0x02u: /* LAR */
        case 0x03u: /* LSL */
        case 0x20u: /* MOV r32, CRn */
        case 0x21u: /* MOV r32, DRn */
        case 0x22u: /* MOV CRn, r32 */
        case 0x23u: /* MOV DRn, r32 */
        case 0x24u: /* MOV r32, TRn */
        case 0x26u: /* MOV TRn, r32 */
        case 0xA3u: /* BT */
        case 0xA5u: /* SHLD CL */
        case 0xABu: /* BTS */
        case 0xADu: /* SHRD CL */
        case 0xAFu: /* IMUL */
        case 0xB0u: /* CMPXCHG r/m8 */
        case 0xB1u: /* CMPXCHG r/m16/32 */
        case 0xB2u: /* LSS */
        case 0xB3u: /* BTR */
        case 0xB4u: /* LFS */
        case 0xB5u: /* LGS */
        case 0xB6u: /* MOVZX r, r/m8 */
        case 0xB7u: /* MOVZX r, r/m16 */
        case 0xBBu: /* BTC */
        case 0xBCu: /* BSF */
        case 0xBDu: /* BSR */
        case 0xBEu: /* MOVSX r, r/m8 */
        case 0xBFu: /* MOVSX r, r/m16 */
        case 0xC0u: /* XADD r/m8 */
        case 0xC1u: /* XADD r/m16/32 */
            *has_modrm = 1u;
            if (!sh_decode_modrm(code, max_len, pos, adr32, &reg_f, &is_mem,
                                 disp_len, seg_ovr, seg_explicit)) {
                return 0u;
            }
            if (is_mem) {
                if (op == 0xB0u || op == 0xB6u || op == 0xBEu || op == 0xC0u) {
                    *mem_size = 1u;
                } else if (op == 0xB7u || op == 0xBFu) {
                    *mem_size = 2u;
                } else {
                    *mem_size = data32 ? 4u : 2u;
                }
                if (op == 0x02u || op == 0x03u || op == 0xAFu || op == 0xB2u ||
                    op == 0xB4u || op == 0xB5u || op == 0xB6u || op == 0xB7u ||
                    op == 0xBCu || op == 0xBDu || op == 0xBEu || op == 0xBFu) {
                    *mem_op = SH_MEM_READ;
                } else if (op >= 0x20u && op <= 0x26u) {
                    *mem_op = SH_MEM_NOP;
                } else {
                    *mem_op = SH_MEM_RMW;
                }
            }
            return 1u;

        /* ModRM + imm8 */
        case 0xA4u: /* SHLD ib */
        case 0xACu: /* SHRD ib */
        case 0xBAu: /* Grp8: bt/bts/btr/btc r/m, ib */
            *has_modrm = 1u;
            if (!sh_decode_modrm(code, max_len, pos, adr32, &reg_f, &is_mem,
                                 disp_len, seg_ovr, seg_explicit)) {
                return 0u;
            }
            *imm_len = 1u;
            if (*pos + 1u > max_len) {
                return 0u;
            }
            (*pos)++;
            if (is_mem) {
                *mem_op = SH_MEM_RMW;
                *mem_size = data32 ? 4u : 2u;
            }
            return 1u;

        default:
            return 1u;
    }
}

/*
 * Decode 16-bit x86 instruction length and metadata (mirrors DisAsm86).
 * Returns instruction length in bytes (1..15) or 0 if truncated/invalid.
 */
WASM_EXPORT
uint32_t sherlock_decode_insn_len(const uint8_t *code, uint32_t max_len, uint32_t mode32) {
    uint32_t limit = max_len > 15u ? 15u : max_len;
    uint32_t pos = 0u;
    uint32_t data32 = mode32 ? 1u : 0u;
    uint32_t adr32 = mode32 ? 1u : 0u;
    uint32_t seg_ovr = SH_SEG_NONE;
    uint32_t seg_explicit = 0u;
    uint32_t prefix_cnt = 0u;
    uint32_t gp_regs = 0u;
    uint32_t gp_safe = 0u;
    int32_t  gp_stack = 0;
    uint32_t mem_op = SH_MEM_NOP;
    uint32_t mem_size = 0u;
    uint32_t disp_len = 0u;
    uint32_t imm_len = 0u;
    uint32_t has_0f = 0u;
    uint32_t has_modrm = 0u;
    uint32_t reg_f = 0u;
    uint32_t is_mem = 0u;
    uint32_t ok = 1u;
    uint8_t op;

    g_last_valid = 0u;
    g_last_len = 0u;

    if (code == 0 || limit == 0u) {
        return 0u;
    }

    while (pos < limit) {
        uint32_t prev_seg = seg_ovr;
        if (!sh_is_prefix(code[pos], &data32, &adr32, &seg_ovr, &gp_regs)) {
            break;
        }
        if (seg_ovr != prev_seg) {
            seg_explicit = 1u;
        }
        pos++;
        prefix_cnt++;
    }

    if (pos >= limit) {
        return 0u;
    }

    if (seg_ovr == SH_SEG_NONE) {
        seg_ovr = SH_SEG_DS;
    }

    op = code[pos++];
    g_last_opcode = (uint32_t)op;

    if (op == 0x0Fu) {
        has_0f = 1u;
        ok = sh_decode_0f(code, limit, &pos, data32, adr32, seg_explicit,
                          &seg_ovr, &mem_op, &mem_size, &disp_len, &imm_len,
                          &has_modrm, &gp_safe);
        goto done;
    }

    /* ALU r/m, r and r, r/m (0x00..0x3B, except seg/DAA/DAS/AAA/AAS) */
    if (op <= 0x3Bu && (op & 7u) <= 3u) {
        has_modrm = 1u;
        ok = sh_decode_modrm(code, limit, &pos, adr32, &reg_f, &is_mem,
                             &disp_len, &seg_ovr, seg_explicit);
        if (ok && is_mem) {
            mem_size = (op & 1u) ? (data32 ? 4u : 2u) : 1u;
            if ((op & 0xF8u) == 0x38u) {
                mem_op = SH_MEM_READ;
            } else {
                mem_op = (op & 2u) ? SH_MEM_READ : SH_MEM_RMW;
            }
            gp_safe = 1u;
        }
        goto done;
    }

    /* ALU AL/AX/EAX, imm (0x04/05 .. 0x3C/3D) */
    if (op <= 0x3Du && ((op & 7u) == 4u || (op & 7u) == 5u)) {
        imm_len = (op & 1u) ? (data32 ? 4u : 2u) : 1u;
        if (pos + imm_len > limit) {
            ok = 0u;
        } else {
            pos += imm_len;
        }
        goto done;
    }

    /* INC/DEC/PUSH/POP reg (0x40..0x5F), XCHG ax, r (0x90..0x97) */
    if ((op >= 0x40u && op <= 0x5Fu) || (op >= 0x90u && op <= 0x97u)) {
        goto done;
    }

    /* Jcc short (0x70..0x7F) */
    if (op >= 0x70u && op <= 0x7Fu) {
        imm_len = 1u;
        if (pos + 1u > limit) {
            ok = 0u;
        } else {
            pos++;
        }
        goto done;
    }

    /* MOV r8, imm8 (0xB0..0xB7) */
    if (op >= 0xB0u && op <= 0xB7u) {
        imm_len = 1u;
        if (pos + 1u > limit) {
            ok = 0u;
        } else {
            pos++;
        }
        goto done;
    }

    /* MOV r16/32, imm16/32 (0xB8..0xBF) */
    if (op >= 0xB8u && op <= 0xBFu) {
        imm_len = data32 ? 4u : 2u;
        if (pos + imm_len > limit) {
            ok = 0u;
        } else {
            pos += imm_len;
        }
        goto done;
    }

    /* x87 FPU escape opcodes (0xD8..0xDF) */
    if (op >= 0xD8u && op <= 0xDFu) {
        has_modrm = 1u;
        ok = sh_decode_modrm(code, limit, &pos, adr32, &reg_f, &is_mem,
                             &disp_len, &seg_ovr, seg_explicit);
        goto done;
    }

    /* Single-byte opcodes & string ops & remaining complex classes */
    switch (op) {
        /* 1-byte simple opcodes (disasm.c simple[] & dsimple[]) */
        case 0x06u: case 0x07u: case 0x0Eu: case 0x16u: case 0x17u:
        case 0x1Eu: case 0x1Fu: case 0x27u: case 0x2Fu: case 0x37u:
        case 0x3Fu: case 0x60u: case 0x61u: case 0x98u: case 0x99u:
        case 0x9Bu: case 0x9Cu: case 0x9Du: case 0x9Eu: case 0x9Fu:
        case 0xC3u: case 0xC9u: case 0xCBu: case 0xCCu: case 0xCEu:
        case 0xCFu: case 0xD6u: case 0xD7u: case 0xECu: case 0xEDu:
        case 0xEEu: case 0xEFu: case 0xF1u: case 0xF4u: case 0xF5u:
        case 0xF8u: case 0xF9u: case 0xFAu: case 0xFBu: case 0xFCu:
        case 0xFDu:
            if (op == 0x07u) {
                gp_regs = SH_GP_SEG_ES;
                gp_safe = 1u;
                gp_stack = 1;
            } else if (op == 0x1Fu) {
                gp_regs = SH_GP_SEG_DS;
                gp_safe = 1u;
                gp_stack = 1;
            }
            break;

        /* String operations (disasm.c stringOp[]) */
        case 0x6Cu: case 0x6Du: /* INS */
        case 0x6Eu: case 0x6Fu: /* OUTS */
        case 0xA4u: case 0xA5u: /* MOVS */
        case 0xA6u: case 0xA7u: /* CMPS */
        case 0xAAu: case 0xABu: /* STOS */
        case 0xACu: case 0xADu: /* LODS */
        case 0xAEu: case 0xAFu: /* SCAS */
            mem_size = (op & 1u) ? (data32 ? 4u : 2u) : 1u;
            if (op == 0x6Cu || op == 0x6Du || op == 0xAAu || op == 0xABu) {
                gp_regs |= SH_GP_STR_DI;
                mem_op = SH_MEM_WRITE;
                seg_ovr = SH_SEG_ES;
            } else if (op == 0xAEu || op == 0xAFu) {
                gp_regs |= SH_GP_STR_DI;
                mem_op = SH_MEM_READ;
                seg_ovr = SH_SEG_ES;
            } else if (op == 0xA4u || op == 0xA5u || op == 0xA6u || op == 0xA7u) {
                gp_regs |= (SH_GP_STR_SI | SH_GP_STR_DI);
                mem_op = SH_MEM_READ;
            } else {
                gp_regs |= SH_GP_STR_SI;
                mem_op = SH_MEM_READ;
            }
            break;

        /* ModRM without immediate */
        case 0x62u: /* BOUND */
        case 0x63u: /* ARPL */
        case 0x84u: case 0x85u: /* TEST r/m, r */
        case 0x86u: case 0x87u: /* XCHG r/m, r */
        case 0x88u: case 0x89u: case 0x8Au: case 0x8Bu: /* MOV */
        case 0x8Cu: case 0x8Eu: /* MOV sreg */
        case 0x8Du: /* LEA */
        case 0x8Fu: /* POP r/m */
        case 0xC4u: /* LES */
        case 0xC5u: /* LDS */
        case 0xD0u: case 0xD1u: case 0xD2u: case 0xD3u: /* Grp2 */
        case 0xFEu: /* Grp4 */
        case 0xFFu: /* Grp5 */
            has_modrm = 1u;
            ok = sh_decode_modrm(code, limit, &pos, adr32, &reg_f, &is_mem,
                                 &disp_len, &seg_ovr, seg_explicit);
            if (!ok) {
                break;
            }
            if (op == 0xC4u) {
                gp_regs = SH_GP_SEG_ES;
                gp_safe = 1u;
            } else if (op == 0xC5u) {
                gp_regs = SH_GP_SEG_DS;
                gp_safe = 1u;
            } else if (op == 0x8Eu) {
                if (reg_f == 0u) { gp_regs = SH_GP_SEG_ES; gp_safe = 1u; }
                else if (reg_f == 3u) { gp_regs = SH_GP_SEG_DS; gp_safe = 1u; }
                else if (reg_f == 4u) { gp_regs = SH_GP_SEG_FS; gp_safe = 1u; }
                else if (reg_f == 5u) { gp_regs = SH_GP_SEG_GS; gp_safe = 1u; }
            } else if (op == 0x8Fu) {
                gp_safe = 1u;
                gp_stack = data32 ? 2 : 1;
            } else if (op == 0xFFu && reg_f == 2u) {
                gp_safe = 1u;
                gp_stack = data32 ? -2 : -1;
            } else if (op == 0x88u || op == 0x89u || op == 0x8Au || op == 0x8Bu ||
                       op == 0x84u || op == 0x85u || op == 0x86u || op == 0x87u ||
                       op == 0xFEu) {
                gp_safe = 1u;
            }
            if (is_mem) {
                mem_size = (op == 0x84u || op == 0x86u || op == 0x88u ||
                            op == 0x8Au || op == 0xD0u || op == 0xD2u ||
                            op == 0xFEu) ? 1u : (data32 ? 4u : 2u);
                if (op == 0x8Du) {
                    mem_op = SH_MEM_NOP;
                } else if (op == 0x88u || op == 0x89u || op == 0x8Fu ||
                           op == 0x8Cu) {
                    mem_op = SH_MEM_WRITE;
                } else if (op == 0x8Au || op == 0x8Bu || op == 0x8Eu ||
                           op == 0xC4u || op == 0xC5u || op == 0x62u) {
                    mem_op = SH_MEM_READ;
                } else {
                    mem_op = SH_MEM_RMW;
                }
            }
            break;

        /* Grp1 / IMUL / Grp2 imm8 / MOV r/m, imm / Grp3 */
        case 0x69u: /* IMUL r, r/m, imm16/32 */
        case 0x6Bu: /* IMUL r, r/m, imm8 */
        case 0x80u: case 0x81u: case 0x82u: case 0x83u: /* Grp1 */
        case 0xC0u: case 0xC1u: /* Grp2 r/m, imm8 */
        case 0xC6u: case 0xC7u: /* MOV r/m, imm */
        case 0xF6u: case 0xF7u: /* Grp3 (only /0 and /1 take imm) */
            has_modrm = 1u;
            ok = sh_decode_modrm(code, limit, &pos, adr32, &reg_f, &is_mem,
                                 &disp_len, &seg_ovr, seg_explicit);
            if (!ok) {
                break;
            }
            if (op == 0x69u || op == 0x81u || op == 0xC7u) {
                imm_len = data32 ? 4u : 2u;
            } else if (op == 0xF6u) {
                imm_len = (reg_f < 2u) ? 1u : 0u;
            } else if (op == 0xF7u) {
                imm_len = (reg_f < 2u) ? (data32 ? 4u : 2u) : 0u;
            } else {
                imm_len = 1u;
            }
            if (pos + imm_len > limit) {
                ok = 0u;
                break;
            }
            pos += imm_len;
            gp_safe = 1u;
            if (is_mem) {
                mem_size = (op == 0x80u || op == 0x82u || op == 0xC0u ||
                            op == 0xC6u || op == 0xF6u) ? 1u : (data32 ? 4u : 2u);
                if (op == 0xC6u || op == 0xC7u) {
                    mem_op = SH_MEM_WRITE;
                } else if (op == 0x69u || op == 0x6Bu ||
                           ((op == 0xF6u || op == 0xF7u) && reg_f < 2u) ||
                           ((op >= 0x80u && op <= 0x83u) && reg_f == 7u)) {
                    mem_op = SH_MEM_READ;
                } else {
                    mem_op = SH_MEM_RMW;
                }
            }
            break;

        /* Imm8 */
        case 0x6Au: /* PUSH imm8 */
        case 0xA8u: /* TEST AL, imm8 */
        case 0xCDu: /* INT imm8 */
        case 0xD4u: /* AAM */
        case 0xD5u: /* AAD */
        case 0xE0u: /* LOOPNE */
        case 0xE1u: /* LOOPE */
        case 0xE2u: /* LOOP */
        case 0xE3u: /* JCXZ */
        case 0xE4u: /* IN AL, imm8 */
        case 0xE5u: /* IN AX, imm8 */
        case 0xE6u: /* OUT imm8, AL */
        case 0xE7u: /* OUT imm8, AX */
        case 0xEBu: /* JMP short */
            imm_len = 1u;
            if (pos + 1u > limit) {
                ok = 0u;
            } else {
                pos++;
            }
            break;

        /* Imm16 fixed */
        case 0xC2u: /* RETN imm16 */
        case 0xCAu: /* RETF imm16 */
            imm_len = 2u;
            if (pos + 2u > limit) {
                ok = 0u;
            } else {
                pos += 2u;
            }
            break;

        /* ENTER imm16, imm8 */
        case 0xC8u:
            imm_len = 3u;
            if (pos + 3u > limit) {
                ok = 0u;
            } else {
                pos += 3u;
            }
            break;

        /* Imm16/32 (operand size) */
        case 0x68u: /* PUSH imm */
        case 0xA9u: /* TEST AX/EAX, imm */
        case 0xE8u: /* CALL rel */
        case 0xE9u: /* JMP rel */
            imm_len = data32 ? 4u : 2u;
            if (pos + imm_len > limit) {
                ok = 0u;
            } else {
                pos += imm_len;
            }
            break;

        /* Far pointer ptr16:16 / ptr16:32 */
        case 0x9Au: /* CALLF */
        case 0xEAu: /* JMPF */
            imm_len = (adr32 ? 4u : 2u) + 2u;
            if (pos + imm_len > limit) {
                ok = 0u;
            } else {
                pos += imm_len;
            }
            break;

        /* MOV moffs <-> accum (0xA0..0xA3) */
        case 0xA0u: case 0xA1u: case 0xA2u: case 0xA3u:
            disp_len = adr32 ? 4u : 2u;
            if (pos + disp_len > limit) {
                ok = 0u;
                break;
            }
            pos += disp_len;
            mem_op = (op & 2u) ? SH_MEM_WRITE : SH_MEM_READ;
            mem_size = (op & 1u) ? (data32 ? 4u : 2u) : 1u;
            gp_safe = 1u;
            break;

        default:
            ok = 0u;
            break;
    }

done:
    g_last_valid = ok;
    g_last_len = ok ? pos : 0u;
    g_last_mem_op = mem_op;
    g_last_mem_seg = seg_ovr;
    g_last_mem_size = mem_size;
    g_last_gp_safe = gp_safe;
    g_last_gp_regs = gp_regs;
    g_last_gp_stack = gp_stack;
    g_last_prefix_cnt = prefix_cnt;
    g_last_has_0f = has_0f;
    g_last_has_modrm = has_modrm;
    g_last_data32 = data32;
    g_last_adr32 = adr32;
    g_last_disp_len = disp_len;
    g_last_imm_len = imm_len;
    return g_last_len;
}

/* Metadata getters for last decoded instruction (disasm.h globals) */
WASM_EXPORT uint32_t sherlock_last_insn_valid(void) { return g_last_valid; }
WASM_EXPORT uint32_t sherlock_last_insn_len(void) { return g_last_len; }
WASM_EXPORT uint32_t sherlock_last_mem_op(void) { return g_last_mem_op; }
WASM_EXPORT uint32_t sherlock_last_mem_seg(void) { return g_last_mem_seg; }
WASM_EXPORT uint32_t sherlock_last_mem_size(void) { return g_last_mem_size; }
WASM_EXPORT uint32_t sherlock_last_gp_safe(void) { return g_last_gp_safe; }
WASM_EXPORT uint32_t sherlock_last_gp_regs(void) { return g_last_gp_regs; }
WASM_EXPORT int32_t  sherlock_last_gp_stack(void) { return g_last_gp_stack; }
WASM_EXPORT uint32_t sherlock_last_prefix_count(void) { return g_last_prefix_cnt; }
WASM_EXPORT uint32_t sherlock_last_has_0f(void) { return g_last_has_0f; }
WASM_EXPORT uint32_t sherlock_last_has_modrm(void) { return g_last_has_modrm; }
WASM_EXPORT uint32_t sherlock_last_opcode(void) { return g_last_opcode; }
WASM_EXPORT uint32_t sherlock_last_data32(void) { return g_last_data32; }
WASM_EXPORT uint32_t sherlock_last_adr32(void) { return g_last_adr32; }
WASM_EXPORT uint32_t sherlock_last_disp_len(void) { return g_last_disp_len; }
WASM_EXPORT uint32_t sherlock_last_imm_len(void) { return g_last_imm_len; }

/*
 * Step through a code window starting at offset 0 and return the number of
 * instructions decoded (mirrors DisAsmAround instruction window stepping).
 */
WASM_EXPORT
uint32_t sherlock_decode_window_count(
    const uint8_t *buf,
    uint32_t buf_len,
    uint32_t max_insns,
    uint32_t mode32
) {
    uint32_t pos = 0u;
    uint32_t count = 0u;
    if (buf == 0) {
        return 0u;
    }
    while (pos < buf_len && count < max_insns) {
        uint32_t ilen = sherlock_decode_insn_len(buf + pos, buf_len - pos, mode32);
        if (ilen == 0u) {
            break;
        }
        pos += ilen;
        count++;
    }
    return count;
}

/* --- CS:IP / SS:SP / FLAGS Register Snapshot Formatter --- */
/* flBit[] from drwatson.c with Trap flag (bit 8) included: O/D/I/T/S/Z/A/P/C */

typedef struct {
    uint8_t bit;
    char name;
} ShFlagBit;

static const ShFlagBit k_flag_bits[9] = {
    { 11u, 'O' },
    { 10u, 'D' },
    {  9u, 'I' },
    {  8u, 'T' },
    {  7u, 'S' },
    {  6u, 'Z' },
    {  4u, 'A' },
    {  2u, 'P' },
    {  0u, 'C' }
};

/*
 * Format FLAGS as "O- D- I+ T- S- Z+ A- P+ C-" matching drwatson.c.
 * Returns string length (excluding NUL terminator).
 */
WASM_EXPORT
uint32_t sherlock_format_flags(uint32_t flags, uint8_t *out, uint32_t cap) {
    uint32_t pos = 0u;
    uint32_t i;
    if (out == 0 || cap == 0u) {
        return 0u;
    }
    out[0] = 0u;
    for (i = 0u; i < 9u; i++) {
        if (i > 0u) {
            pos = sh_append_char(out, cap, pos, ' ');
        }
        pos = sh_append_char(out, cap, pos, k_flag_bits[i].name);
        pos = sh_append_char(out, cap, pos,
                             ((flags >> k_flag_bits[i].bit) & 1u) ? '+' : '-');
    }
    return pos;
}

/*
 * Format faulting CS:IP / SS:SP / FLAGS register snapshot:
 * "cs:ip=XXXX:XXXX ss:sp=XXXX:XXXX flags=XXXX [O- D- I+ T- S- Z+ A- P+ C-]"
 */
WASM_EXPORT
uint32_t sherlock_format_fault_regs(
    uint32_t cs,
    uint32_t ip,
    uint32_t ss,
    uint32_t sp,
    uint32_t flags,
    uint8_t *out,
    uint32_t cap
) {
    uint32_t pos = 0u;
    uint32_t flen;
    if (out == 0 || cap == 0u) {
        return 0u;
    }
    out[0] = 0u;
    pos = sh_append_str(out, cap, pos, "cs:ip=");
    pos = sh_append_hex16(out, cap, pos, cs);
    pos = sh_append_char(out, cap, pos, ':');
    pos = sh_append_hex16(out, cap, pos, ip);
    pos = sh_append_str(out, cap, pos, " ss:sp=");
    pos = sh_append_hex16(out, cap, pos, ss);
    pos = sh_append_char(out, cap, pos, ':');
    pos = sh_append_hex16(out, cap, pos, sp);
    pos = sh_append_str(out, cap, pos, " flags=");
    pos = sh_append_hex16(out, cap, pos, flags);
    pos = sh_append_str(out, cap, pos, " [");
    if (pos + 1u < cap) {
        flen = sherlock_format_flags(flags, out + pos, cap - pos);
        pos += flen;
    }
    pos = sh_append_char(out, cap, pos, ']');
    return pos;
}

/* Format opcode bytes as hex pairs (mirrors disasm.c hexData[]) */
WASM_EXPORT
uint32_t sherlock_format_hex_bytes(
    const uint8_t *bytes,
    uint32_t len,
    uint8_t *out,
    uint32_t cap
) {
    uint32_t pos = 0u;
    uint32_t i;
    if (bytes == 0 || out == 0 || cap == 0u) {
        return 0u;
    }
    out[0] = 0u;
    for (i = 0u; i < len; i++) {
        if (i > 0u) {
            pos = sh_append_char(out, cap, pos, ' ');
        }
        pos = sh_append_hex8(out, cap, pos, (uint32_t)bytes[i]);
    }
    return pos;
}

/* --- Diagnostic Log Ring Buffer --- */

WASM_EXPORT
void sherlock_ring_reset(void) {
    sh_zero_bytes((uint8_t *)g_ring, (uint32_t)sizeof(g_ring));
    g_ring_head = 0u;
    g_ring_count = 0u;
    g_ring_total = 0u;
    g_ring_overflow = 0u;
}

WASM_EXPORT
uint32_t sherlock_ring_push(
    uint32_t module_hash,
    uint32_t fault_code,
    uint32_t cs,
    uint32_t ip,
    uint32_t timestamp,
    uint32_t cause,
    uint32_t flags
) {
    uint32_t idx = g_ring_head;
    g_ring_total++;
    g_ring[idx].module_hash = module_hash;
    g_ring[idx].fault_code = fault_code;
    g_ring[idx].cs = cs & 0xFFFFu;
    g_ring[idx].ip = ip & 0xFFFFu;
    g_ring[idx].timestamp = timestamp;
    g_ring[idx].cause = cause;
    g_ring[idx].flags = flags & 0xFFFFu;
    g_ring[idx].seq = g_ring_total;

    g_ring_head = (g_ring_head + 1u) % SH_RING_CAP;
    if (g_ring_count < SH_RING_CAP) {
        g_ring_count++;
    } else {
        g_ring_overflow++;
    }
    return g_ring_total;
}

WASM_EXPORT uint32_t sherlock_ring_capacity(void) { return SH_RING_CAP; }
WASM_EXPORT uint32_t sherlock_ring_count(void) { return g_ring_count; }
WASM_EXPORT uint32_t sherlock_ring_total_count(void) { return g_ring_total; }
WASM_EXPORT uint32_t sherlock_ring_overflow_count(void) { return g_ring_overflow; }

/*
 * Field lookup by age_index (0 = oldest retained, count-1 = newest):
 *   field: 0=module_hash, 1=fault_code, 2=cs, 3=ip, 4=timestamp,
 *          5=cause, 6=flags, 7=seq.
 */
WASM_EXPORT
uint32_t sherlock_ring_get_field(uint32_t age_index, uint32_t field) {
    uint32_t oldest;
    uint32_t idx;
    if (age_index >= g_ring_count) {
        return 0u;
    }
    oldest = (g_ring_head + SH_RING_CAP - g_ring_count) % SH_RING_CAP;
    idx = (oldest + age_index) % SH_RING_CAP;
    switch (field) {
        case 0u: return g_ring[idx].module_hash;
        case 1u: return g_ring[idx].fault_code;
        case 2u: return g_ring[idx].cs;
        case 3u: return g_ring[idx].ip;
        case 4u: return g_ring[idx].timestamp;
        case 5u: return g_ring[idx].cause;
        case 6u: return g_ring[idx].flags;
        case 7u: return g_ring[idx].seq;
        default: return 0u;
    }
}

/*
 * Write a packed 32-byte entry (8 x uint32_t) to caller buffer.
 * Returns 1 if entry exists, 0 otherwise.
 */
WASM_EXPORT
uint32_t sherlock_ring_get_entry(uint32_t age_index, uint32_t *out8) {
    uint32_t oldest;
    uint32_t idx;
    if (out8 == 0 || age_index >= g_ring_count) {
        return 0u;
    }
    oldest = (g_ring_head + SH_RING_CAP - g_ring_count) % SH_RING_CAP;
    idx = (oldest + age_index) % SH_RING_CAP;
    out8[0] = g_ring[idx].module_hash;
    out8[1] = g_ring[idx].fault_code;
    out8[2] = g_ring[idx].cs;
    out8[3] = g_ring[idx].ip;
    out8[4] = g_ring[idx].timestamp;
    out8[5] = g_ring[idx].cause;
    out8[6] = g_ring[idx].flags;
    out8[7] = g_ring[idx].seq;
    return 1u;
}
