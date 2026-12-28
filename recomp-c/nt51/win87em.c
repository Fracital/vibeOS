/*
 * NT 5.1 (Windows XP SP1) WOW16 WIN87EM 8087/80387 x87 FPU helper core
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/win87em/win87em.h:
 *       SIZE_80X87_AREA (94), Win87EmInfoStruct
 *   - base/mvdm/wow16/win87em/emulator.inc:
 *       Size80x87Area (94), WinInfoStruct, WinSaveArea
 *   - base/mvdm/wow16/win87em/emulator.asm:
 *       InitControlWord (0x1332: Affine, Round near, 64-bit, all exceptions unmasked),
 *       ControlWord (CWmask/CWcntl), StatusWord (SWerr/SWcc), UserControlWord,
 *       UserStatusWord, CURerr
 *   - base/mvdm/wow16/win87em/emintern.asm:
 *       Reg87Len (12), IexpBias (0x3FFF), IexpMax (0x7FFF), IexpMin (0),
 *       DexpBias (0x3FF), DexpMax (0x7FF), DexpMin (0),
 *       SexpBias (0x7F), SexpMax (0xFF), SexpMin (0),
 *       InfinityControl (0x10), ICaffine (0x10), ICprojective (0),
 *       RoundControl (0x0C), RCchop (0x0C), RCup (0x08), RCdown (0x04), RCnear (0),
 *       PrecisionControl (0x03), PC24 (0), PC53 (0x02), PC64 (0x03),
 *       SWcc: C0 (0x01), C1 (0x02), C2 (0x04), C3 (0x40),
 *       CCgreater (0), CCless (C0), CCequal (C3), CCincomprable (C3|C2|C0),
 *       CURerr flags: Invalid (0x01), Denormal (0x02), ZeroDivide (0x04),
 *       Overflow (0x08), Underflow (0x10), Precision (0x20),
 *       Unemulated (0x40), SquareRootNeg (0x80), IntegerOverflow (0x100),
 *       StackOverflow (0x200), StackUnderflow (0x400), UStatMask (0x1FFF),
 *       errInvalid (0x81) .. errStackUnderflow (0x8B),
 *       Internal tag bits: Special (0x02), ZROorINF (0x01)
 *   - base/mvdm/wow16/win87em/emconst.asm:
 *       IEEEzero, IEEEinfinity, IEEEindefinite (0xC000000000000000, exp 0x7FFF, neg)
 *   - base/mvdm/wow16/win87em/emspec.asm:
 *       loadcontrolword (masks 0xFF3C for internal CW), storecontrolword,
 *       storestatusword (masks UStatMask 0x1FFF)
 *   - base/mvdm/wow16/win87em/emlstmp.asm:
 *       eFLDtemp 80-bit temp real decoding (exp 0x7FFF INF/NAN, exp 0 ZERO/DENORM)
 *   - base/mvdm/wow16/win87em/emlsdbl.asm:
 *       eFLDdr / eFSTdr 64-bit IEEE double load/store normalization and rounding
 *   - base/mvdm/wow16/win87em/emnormal.asm:
 *       ROUND24, ROUND53, ROUND64 (NEAR/DOWN/UP/CHOP)
 *   - base/mvdm/wow16/win87em/emstack.asm:
 *       PUSHST, POPST, OverStk (StackOverflow), UnderStk (StackUnderflow)
 *   - base/mvdm/wow16/win87em/emdecode.asm:
 *       eMISCELANEOUS (FCLEX clears status word, FSTSW AX)
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3/softfp).
 *   - Static byte loops and static state pools (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from win87em.h / emulator.inc ---- */
#define WIN87EM_SIZE_80X87_AREA 94u

/* ---- Constants from emulator.asm / emspec.asm ---- */
#define WIN87EM_INIT_CW         0x1332u  /* InitControlWord: affine, nearest, 64-bit */
#define WIN87EM_DEFAULT_X87_CW  0x037Fu  /* Standard x87 hardware FINIT CW */
#define WIN87EM_CW_EMUL_MASK    0xFF3Cu  /* emspec.asm loadcontrolword mask */

/* ---- Control Word bitfields (x87 16-bit CW) ---- */
#define X87_CW_IM               0x0001u  /* Invalid Operation Mask */
#define X87_CW_DM               0x0002u  /* Denormal Operand Mask */
#define X87_CW_ZM               0x0004u  /* Zero Divide Mask */
#define X87_CW_OM               0x0008u  /* Overflow Mask */
#define X87_CW_UM               0x0010u  /* Underflow Mask */
#define X87_CW_PM               0x0020u  /* Precision Mask */
#define X87_CW_EXC_MASK         0x003Fu
#define X87_CW_RSVD6            0x0040u
#define X87_CW_IEM              0x0080u  /* Interrupt Enable Mask (8087) */
#define X87_CW_PC_SHIFT         8u
#define X87_CW_PC_MASK          0x0300u
#define X87_CW_RC_SHIFT         10u
#define X87_CW_RC_MASK          0x0C00u
#define X87_CW_IC               0x1000u  /* Infinity Control (InfinityControl << 8) */
#define X87_CW_RSVD_HIGH        0xE000u

/* Precision control values (emintern.asm: PC24=0, PC53=2, PC64=3) */
#define X87_PC_24               0u       /* Single precision (24-bit significand) */
#define X87_PC_RSVD             1u       /* Reserved */
#define X87_PC_53               2u       /* Double precision (53-bit significand) */
#define X87_PC_64               3u       /* Extended precision (64-bit significand) */

/* Rounding control values (emintern.asm: RCnear=0, RCdown=4, RCup=8, RCchop=0x0C) */
#define X87_RC_NEAR             0u       /* Round to nearest or even */
#define X87_RC_DOWN             1u       /* Round down (toward -infinity) */
#define X87_RC_UP               2u       /* Round up (toward +infinity) */
#define X87_RC_CHOP             3u       /* Round toward zero (truncate) */

/* ---- Status Word bitfields (x87 16-bit SW) ---- */
#define X87_SW_IE               0x0001u  /* Invalid Operation */
#define X87_SW_DE               0x0002u  /* Denormalized Operand */
#define X87_SW_ZE               0x0004u  /* Zero Divide */
#define X87_SW_OE               0x0008u  /* Overflow */
#define X87_SW_UE               0x0010u  /* Underflow */
#define X87_SW_PE               0x0020u  /* Precision (Inexact) */
#define X87_SW_EXC_MASK         0x003Fu
#define X87_SW_SF               0x0040u  /* Stack Fault */
#define X87_SW_ES               0x0080u  /* Error Summary Status */
#define X87_SW_C0               0x0100u  /* emintern.asm SWcc C0 (0x01 << 8) */
#define X87_SW_C1               0x0200u  /* emintern.asm SWcc C1 (0x02 << 8) */
#define X87_SW_C2               0x0400u  /* emintern.asm SWcc C2 (0x04 << 8) */
#define X87_SW_TOP_SHIFT        11u
#define X87_SW_TOP_MASK         0x3800u
#define X87_SW_C3               0x4000u  /* emintern.asm SWcc C3 (0x40 << 8) */
#define X87_SW_B                0x8000u  /* Busy */

/* ---- Internal error flags (emintern.asm CURerr) ---- */
#define EM_ERR_INVALID          0x0001u
#define EM_ERR_DENORMAL         0x0002u
#define EM_ERR_ZERODIVIDE       0x0004u
#define EM_ERR_OVERFLOW         0x0008u
#define EM_ERR_UNDERFLOW        0x0010u
#define EM_ERR_PRECISION        0x0020u
#define EM_ERR_UNEMULATED       0x0040u
#define EM_ERR_SQRTNEG          0x0080u
#define EM_ERR_INTOVERFLOW      0x0100u
#define EM_ERR_STACKOVERFLOW    0x0200u
#define EM_ERR_STACKUNDERFLOW   0x0400u
#define EM_USTAT_MASK           0x1FFFu

/* Signal codes (emintern.asm err* / emerror.asm TESTif) */
#define EM_SIG_INVALID          0x81u
#define EM_SIG_DENORMAL         0x82u
#define EM_SIG_ZERODIVIDE       0x83u
#define EM_SIG_OVERFLOW         0x84u
#define EM_SIG_UNDERFLOW        0x85u
#define EM_SIG_PRECISION        0x86u
#define EM_SIG_UNEMULATED       0x87u
#define EM_SIG_SQRTNEG          0x88u
#define EM_SIG_INTOVERFLOW      0x89u
#define EM_SIG_STACKOVERFLOW    0x8Au
#define EM_SIG_STACKUNDERFLOW   0x8Bu

/* ---- Tag Word (2 bits per physical register) ---- */
#define X87_TAG_VALID           0u
#define X87_TAG_ZERO            1u
#define X87_TAG_SPECIAL         2u
#define X87_TAG_EMPTY           3u

/* Internal register tag byte (emintern.asm) */
#define EM_ITAG_ZERO_OR_INF     0x01u
#define EM_ITAG_SPECIAL         0x02u

/* ---- IEEE 754 exponent constants (emintern.asm) ---- */
#define EXT_EXP_BIAS            0x3FFFu  /* IexpBias = 16383 */
#define EXT_EXP_MAX             0x7FFFu  /* IexpMax  = 32767 */
#define EXT_EXP_MIN             0x0000u  /* IexpMin  = 0 */

#define DBL_EXP_BIAS            0x03FFu  /* DexpBias = 1023 */
#define DBL_EXP_MAX             0x07FFu  /* DexpMax  = 2047 */
#define DBL_EXP_MIN             0x0000u  /* DexpMin  = 0 */

/* ---- 80-bit extended classification enum ---- */
#define EXT_CLASS_ZERO          0u
#define EXT_CLASS_DENORMAL      1u
#define EXT_CLASS_NORMAL        2u
#define EXT_CLASS_PSEUDO_DENORM 3u
#define EXT_CLASS_INF           4u
#define EXT_CLASS_QNAN          5u
#define EXT_CLASS_SNAN          6u
#define EXT_CLASS_UNSUPPORTED   7u

/* ---- Static state (avoids wasm32 64 KiB stack pressure) ---- */
typedef struct {
    uint32_t sig_lo;
    uint32_t sig_hi;
    uint32_t exp_sign;  /* low 16 bits: bit 15 = sign, bits 14..0 = biased exponent */
} X87ExtReg;

static uint32_t g_cw = WIN87EM_INIT_CW;
static uint32_t g_user_cw = WIN87EM_INIT_CW;
static uint32_t g_sw = 0u;
static uint32_t g_tw = 0xFFFFu; /* All 8 registers EMPTY (3) */
static uint32_t g_curerr = 0u;
static X87ExtReg g_regs[8];

/* Static conversion output slots for scalar JS/WASM calls */
static uint32_t g_conv_ext_lo = 0u;
static uint32_t g_conv_ext_hi = 0u;
static uint32_t g_conv_ext_exp = 0u;
static uint32_t g_conv_f64_lo = 0u;
static uint32_t g_conv_f64_hi = 0u;
static uint32_t g_conv_flags = 0u;

/* ---- Internal helpers ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static uint32_t read_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void update_sw_summary(void) {
    uint32_t unmasked = (g_sw & ~g_user_cw) & X87_SW_EXC_MASK;
    if (unmasked != 0u) {
        g_sw |= (X87_SW_ES | X87_SW_B);
    } else {
        g_sw &= ~(X87_SW_ES | X87_SW_B);
    }
}

static uint32_t get_top_internal(void) {
    return (g_sw & X87_SW_TOP_MASK) >> X87_SW_TOP_SHIFT;
}

static void set_top_internal(uint32_t top) {
    g_sw = (g_sw & ~X87_SW_TOP_MASK) | ((top & 7u) << X87_SW_TOP_SHIFT);
}

static uint32_t tw_get_phys_internal(uint32_t tw, uint32_t phys) {
    return (tw >> ((phys & 7u) * 2u)) & 3u;
}

static uint32_t tw_set_phys_internal(uint32_t tw, uint32_t phys, uint32_t tag) {
    uint32_t shift = (phys & 7u) * 2u;
    return (tw & ~(3u << shift)) | ((tag & 3u) << shift);
}

static uint32_t clz32(uint32_t v) {
    uint32_t n = 0u;
    if (v == 0u) {
        return 32u;
    }
    if ((v & 0xFFFF0000u) == 0u) { n += 16u; v <<= 16; }
    if ((v & 0xFF000000u) == 0u) { n += 8u;  v <<= 8; }
    if ((v & 0xF0000000u) == 0u) { n += 4u;  v <<= 4; }
    if ((v & 0xC0000000u) == 0u) { n += 2u;  v <<= 2; }
    if ((v & 0x80000000u) == 0u) { n += 1u; }
    return n;
}

static uint32_t classify_ext80_internal(uint32_t sig_lo, uint32_t sig_hi, uint32_t exp_sign) {
    uint32_t exp = exp_sign & 0x7FFFu;
    uint32_t int_bit = (sig_hi >> 31) & 1u;
    uint32_t frac_hi = sig_hi & 0x7FFFFFFFu;
    uint32_t frac_nz = (frac_hi | sig_lo) != 0u;

    if (exp == 0u) {
        if (int_bit == 0u) {
            return frac_nz ? EXT_CLASS_DENORMAL : EXT_CLASS_ZERO;
        }
        /* exp == 0 with integer bit 1 is Intel 80387 pseudo-denormal */
        return EXT_CLASS_PSEUDO_DENORM;
    }

    if (exp == EXT_EXP_MAX) {
        if (int_bit == 0u) {
            /* Pseudo-infinity or pseudo-NaN: unsupported on 387+ */
            return EXT_CLASS_UNSUPPORTED;
        }
        if (!frac_nz) {
            return EXT_CLASS_INF;
        }
        /* Bit 62 (bit 30 of sig_hi) distinguishes quiet vs signaling NaN */
        return ((sig_hi & 0x40000000u) != 0u) ? EXT_CLASS_QNAN : EXT_CLASS_SNAN;
    }

    /* Normal exponent 1..0x7FFE: integer bit must be 1 on 387+ */
    if (int_bit == 0u) {
        return EXT_CLASS_UNSUPPORTED;
    }
    return EXT_CLASS_NORMAL;
}

static uint32_t ext80_class_to_x87_tag(uint32_t cls) {
    if (cls == EXT_CLASS_ZERO) {
        return X87_TAG_ZERO;
    }
    if (cls == EXT_CLASS_NORMAL) {
        return X87_TAG_VALID;
    }
    return X87_TAG_SPECIAL;
}

/* Rounding decision helper matching emnormal.asm (NEAR/DOWN/UP/CHOP). */
static uint32_t should_round_up(uint32_t sign, uint32_t rc, uint32_t lsb,
                                uint32_t guard, uint32_t sticky) {
    if ((guard | sticky) == 0u) {
        return 0u;
    }
    switch (rc & 3u) {
    case X87_RC_NEAR:
        if (guard == 0u) {
            return 0u;
        }
        if (sticky != 0u) {
            return 1u;
        }
        return lsb & 1u; /* ties to even */
    case X87_RC_DOWN:
        return (sign != 0u) ? 1u : 0u;
    case X87_RC_UP:
        return (sign == 0u) ? 1u : 0u;
    case X87_RC_CHOP:
    default:
        return 0u;
    }
}

/* ============================================================================
 * Info and constants
 * ========================================================================== */

WASM_EXPORT uint32_t win87em_info_size_80x87(void) {
    return WIN87EM_SIZE_80X87_AREA;
}

WASM_EXPORT uint32_t win87em_default_cw(void) {
    return WIN87EM_INIT_CW;
}

WASM_EXPORT uint32_t win87em_default_x87_cw(void) {
    return WIN87EM_DEFAULT_X87_CW;
}

/* Map CURerr bitmask to DOS/WIN87EM error signal (emerror.asm TESTif order). */
WASM_EXPORT uint32_t win87em_curerr_to_signal(uint32_t curerr) {
    if ((curerr & EM_ERR_STACKUNDERFLOW) != 0u) return EM_SIG_STACKUNDERFLOW;
    if ((curerr & EM_ERR_STACKOVERFLOW) != 0u)  return EM_SIG_STACKOVERFLOW;
    if ((curerr & EM_ERR_SQRTNEG) != 0u)        return EM_SIG_SQRTNEG;
    if ((curerr & EM_ERR_INTOVERFLOW) != 0u)    return EM_SIG_INTOVERFLOW;
    if ((curerr & EM_ERR_INVALID) != 0u)        return EM_SIG_INVALID;
    if ((curerr & EM_ERR_ZERODIVIDE) != 0u)     return EM_SIG_ZERODIVIDE;
    if ((curerr & EM_ERR_OVERFLOW) != 0u)       return EM_SIG_OVERFLOW;
    if ((curerr & EM_ERR_UNDERFLOW) != 0u)      return EM_SIG_UNDERFLOW;
    if ((curerr & EM_ERR_PRECISION) != 0u)      return EM_SIG_PRECISION;
    if ((curerr & EM_ERR_UNEMULATED) != 0u)     return EM_SIG_UNEMULATED;
    if ((curerr & EM_ERR_DENORMAL) != 0u)       return EM_SIG_DENORMAL;
    return 0u;
}

/* ============================================================================
 * x87 Control Word (CW) encode / decode / validate
 * ========================================================================== */

WASM_EXPORT uint32_t win87em_cw_encode(uint32_t exc_masks, uint32_t pc,
                                       uint32_t rc, uint32_t ic) {
    uint32_t cw = exc_masks & X87_CW_EXC_MASK;
    cw |= ((pc & 3u) << X87_CW_PC_SHIFT);
    cw |= ((rc & 3u) << X87_CW_RC_SHIFT);
    if (ic != 0u) {
        cw |= X87_CW_IC;
    }
    return cw;
}

WASM_EXPORT uint32_t win87em_cw_get_masks(uint32_t cw) {
    return cw & X87_CW_EXC_MASK;
}

WASM_EXPORT uint32_t win87em_cw_get_pc(uint32_t cw) {
    return (cw & X87_CW_PC_MASK) >> X87_CW_PC_SHIFT;
}

/* Return effective precision bits (24, 53, 64; reserved encoding 1 returns 0). */
WASM_EXPORT uint32_t win87em_cw_get_pc_bits(uint32_t cw) {
    uint32_t pc = win87em_cw_get_pc(cw);
    if (pc == X87_PC_24) return 24u;
    if (pc == X87_PC_53) return 53u;
    if (pc == X87_PC_64) return 64u;
    return 0u;
}

WASM_EXPORT uint32_t win87em_cw_get_rc(uint32_t cw) {
    return (cw & X87_CW_RC_MASK) >> X87_CW_RC_SHIFT;
}

WASM_EXPORT uint32_t win87em_cw_get_ic(uint32_t cw) {
    return (cw & X87_CW_IC) != 0u ? 1u : 0u;
}

/* Validate CW: returns 1 if PC != reserved(1) and reserved high bits 13..15 are 0. */
WASM_EXPORT uint32_t win87em_cw_validate(uint32_t cw) {
    uint32_t pc = win87em_cw_get_pc(cw);
    if ((cw & ~0xFFFFu) != 0u) {
        return 0u;
    }
    if ((cw & X87_CW_RSVD_HIGH) != 0u) {
        return 0u;
    }
    if (pc == X87_PC_RSVD) {
        return 0u;
    }
    return 1u;
}

/* Apply emspec.asm loadcontrolword masking (UserControlWord vs internal ControlWord). */
WASM_EXPORT uint32_t win87em_cw_emul_mask(uint32_t cw) {
    return cw & WIN87EM_CW_EMUL_MASK;
}

WASM_EXPORT uint32_t win87em_load_cw(uint32_t cw) {
    g_user_cw = cw & 0xFFFFu;
    g_cw = g_user_cw & WIN87EM_CW_EMUL_MASK;
    update_sw_summary();
    return g_cw;
}

WASM_EXPORT uint32_t win87em_get_cw(void) {
    return g_user_cw;
}

WASM_EXPORT uint32_t win87em_get_internal_cw(void) {
    return g_cw;
}

/* ============================================================================
 * x87 Status Word (SW) encode / decode / validate
 * ========================================================================== */

WASM_EXPORT uint32_t win87em_sw_encode(uint32_t exc_flags, uint32_t sf,
                                       uint32_t cc, uint32_t top,
                                       uint32_t cw) {
    uint32_t sw = exc_flags & X87_SW_EXC_MASK;
    uint32_t unmasked = (sw & ~cw) & X87_SW_EXC_MASK;
    if (sf != 0u) {
        sw |= X87_SW_SF;
    }
    /* cc packed as C0=bit0, C1=bit1, C2=bit2, C3=bit3 */
    if ((cc & 1u) != 0u) sw |= X87_SW_C0;
    if ((cc & 2u) != 0u) sw |= X87_SW_C1;
    if ((cc & 4u) != 0u) sw |= X87_SW_C2;
    if ((cc & 8u) != 0u) sw |= X87_SW_C3;
    sw |= ((top & 7u) << X87_SW_TOP_SHIFT);
    if (unmasked != 0u) {
        sw |= (X87_SW_ES | X87_SW_B);
    }
    return sw;
}

WASM_EXPORT uint32_t win87em_sw_get_exc(uint32_t sw) {
    return sw & X87_SW_EXC_MASK;
}

WASM_EXPORT uint32_t win87em_sw_get_sf(uint32_t sw) {
    return (sw & X87_SW_SF) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t win87em_sw_get_es(uint32_t sw) {
    return (sw & X87_SW_ES) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t win87em_sw_get_b(uint32_t sw) {
    return (sw & X87_SW_B) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t win87em_sw_get_top(uint32_t sw) {
    return (sw & X87_SW_TOP_MASK) >> X87_SW_TOP_SHIFT;
}

/* Return packed condition codes: C0=bit0, C1=bit1, C2=bit2, C3=bit3. */
WASM_EXPORT uint32_t win87em_sw_get_cc(uint32_t sw) {
    uint32_t cc = 0u;
    if ((sw & X87_SW_C0) != 0u) cc |= 1u;
    if ((sw & X87_SW_C1) != 0u) cc |= 2u;
    if ((sw & X87_SW_C2) != 0u) cc |= 4u;
    if ((sw & X87_SW_C3) != 0u) cc |= 8u;
    return cc;
}

/* Validate SW consistency: fits in 16 bits, ES matches unmasked exceptions, B == ES. */
WASM_EXPORT uint32_t win87em_sw_validate(uint32_t sw, uint32_t cw) {
    uint32_t es, b, expected_es;
    if ((sw & ~0xFFFFu) != 0u) {
        return 0u;
    }
    es = (sw & X87_SW_ES) != 0u ? 1u : 0u;
    b  = (sw & X87_SW_B)  != 0u ? 1u : 0u;
    expected_es = (((sw & ~cw) & X87_SW_EXC_MASK) != 0u) ? 1u : 0u;
    if (es != expected_es || b != es) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t win87em_sw_store_user(uint32_t sw) {
    return sw & EM_USTAT_MASK;
}

WASM_EXPORT uint32_t win87em_get_sw(void) {
    return g_sw;
}

WASM_EXPORT uint32_t win87em_get_top(void) {
    return get_top_internal();
}

WASM_EXPORT uint32_t win87em_get_curerr(void) {
    return g_curerr;
}

WASM_EXPORT void win87em_fclex(void) {
    /* Clear exception flags, SF, ES, B; preserve TOP and C0..C3 (emdecode.asm FCLEX clears SW, here x87 FCLEX). */
    g_sw &= ~(X87_SW_EXC_MASK | X87_SW_SF | X87_SW_ES | X87_SW_B);
    g_curerr = 0u;
}

/* ============================================================================
 * x87 Tag Word (TW 16-bit <-> abridged 8-bit FTW)
 * ========================================================================== */

WASM_EXPORT uint32_t win87em_tw_get_phys(uint32_t tw, uint32_t phys_idx) {
    return tw_get_phys_internal(tw, phys_idx);
}

WASM_EXPORT uint32_t win87em_tw_set_phys(uint32_t tw, uint32_t phys_idx, uint32_t tag) {
    return tw_set_phys_internal(tw, phys_idx, tag);
}

WASM_EXPORT uint32_t win87em_tw_get_top_rel(uint32_t tw, uint32_t top, uint32_t st_idx) {
    return tw_get_phys_internal(tw, (top + st_idx) & 7u);
}

WASM_EXPORT uint32_t win87em_tw_set_top_rel(uint32_t tw, uint32_t top,
                                            uint32_t st_idx, uint32_t tag) {
    return tw_set_phys_internal(tw, (top + st_idx) & 7u, tag);
}

/* Convert 16-bit full TW (2 bits/reg) to 8-bit FXSAVE abridged FTW (1=valid, 0=empty). */
WASM_EXPORT uint32_t win87em_tw_to_abridged(uint32_t tw) {
    uint32_t ftw = 0u;
    uint32_t i;
    for (i = 0u; i < 8u; i++) {
        if (tw_get_phys_internal(tw, i) != X87_TAG_EMPTY) {
            ftw |= (1u << i);
        }
    }
    return ftw;
}

/* Convert 8-bit abridged FTW back to 16-bit full TW using default VALID(0) for non-empty. */
WASM_EXPORT uint32_t win87em_tw_from_abridged(uint32_t ftw) {
    uint32_t tw = 0u;
    uint32_t i;
    for (i = 0u; i < 8u; i++) {
        uint32_t tag = ((ftw & (1u << i)) != 0u) ? X87_TAG_VALID : X87_TAG_EMPTY;
        tw = tw_set_phys_internal(tw, i, tag);
    }
    return tw;
}

/* Convert 8-bit abridged FTW to 16-bit full TW by classifying the active stack slots. */
WASM_EXPORT uint32_t win87em_tw_from_abridged_regs(uint32_t ftw) {
    uint32_t tw = 0u;
    uint32_t i;
    for (i = 0u; i < 8u; i++) {
        uint32_t tag;
        if ((ftw & (1u << i)) == 0u) {
            tag = X87_TAG_EMPTY;
        } else {
            uint32_t cls = classify_ext80_internal(g_regs[i].sig_lo,
                                                   g_regs[i].sig_hi,
                                                   g_regs[i].exp_sign);
            tag = ext80_class_to_x87_tag(cls);
        }
        tw = tw_set_phys_internal(tw, i, tag);
    }
    return tw;
}

WASM_EXPORT uint32_t win87em_get_tw(void) {
    return g_tw;
}

WASM_EXPORT void win87em_set_tw(uint32_t tw) {
    g_tw = tw & 0xFFFFu;
}

/* ============================================================================
 * 80-bit IEEE 754 extended-precision float classifier & conversions
 * ========================================================================== */

WASM_EXPORT uint32_t win87em_ext80_classify(uint32_t sig_lo, uint32_t sig_hi,
                                            uint32_t exp_sign) {
    return classify_ext80_internal(sig_lo, sig_hi, exp_sign);
}

WASM_EXPORT uint32_t win87em_ext80_classify_buf(const uint8_t *ext10) {
    if (!ext10) {
        return EXT_CLASS_UNSUPPORTED;
    }
    return classify_ext80_internal(read_le32(ext10),
                                   read_le32(ext10 + 4),
                                   read_le16(ext10 + 8));
}

/* Return WIN87EM internal 2-bit tag (emintern.asm: Special=2, ZROorINF=1). */
WASM_EXPORT uint32_t win87em_ext80_to_internal_tag(uint32_t sig_lo, uint32_t sig_hi,
                                                   uint32_t exp_sign) {
    uint32_t cls = classify_ext80_internal(sig_lo, sig_hi, exp_sign);
    if (cls == EXT_CLASS_ZERO) {
        return EM_ITAG_ZERO_OR_INF;
    }
    if (cls == EXT_CLASS_INF) {
        return EM_ITAG_SPECIAL | EM_ITAG_ZERO_OR_INF;
    }
    if (cls == EXT_CLASS_NORMAL) {
        return 0u;
    }
    return EM_ITAG_SPECIAL;
}

WASM_EXPORT uint32_t win87em_ext80_to_x87_tag(uint32_t sig_lo, uint32_t sig_hi,
                                              uint32_t exp_sign) {
    return ext80_class_to_x87_tag(classify_ext80_internal(sig_lo, sig_hi, exp_sign));
}

/*
 * Convert 64-bit IEEE double (packed lo/hi uint32_t) to 80-bit extended.
 * Matches emlsdbl.asm eFLDdr normalization of normals, zeros, denormals, inf, NaN.
 * Outputs stored in g_conv_ext_{lo,hi,exp} and g_conv_flags.
 */
WASM_EXPORT uint32_t win87em_ext80_from_f64_bits(uint32_t f64_lo, uint32_t f64_hi) {
    uint32_t sign = (f64_hi >> 31) & 1u;
    uint32_t exp = (f64_hi >> 20) & DBL_EXP_MAX;
    uint32_t frac_hi = f64_hi & 0x000FFFFFu;
    uint32_t frac_lo = f64_lo;
    uint32_t sig_hi, sig_lo, ext_exp;
    uint32_t flags = 0u;

    if (exp == 0u) {
        if ((frac_hi | frac_lo) == 0u) {
            sig_hi = 0u;
            sig_lo = 0u;
            ext_exp = 0u;
        } else {
            /* Subnormal double -> normalize to normal 80-bit extended (emlsdbl.asm DDenormal) */
            int32_t e = 1 - (int32_t)DBL_EXP_BIAS;
            uint32_t m_hi = frac_hi;
            uint32_t m_lo = frac_lo;
            uint32_t shift;
            flags |= X87_SW_DE;
            if (m_hi != 0u) {
                shift = clz32(m_hi);
                m_hi = (m_hi << shift) | (m_lo >> (32u - shift));
                m_lo = m_lo << shift;
                e -= (int32_t)(shift - 11u);
            } else {
                shift = clz32(m_lo);
                m_hi = m_lo << shift;
                m_lo = 0u;
                e -= (int32_t)(shift + 21u);
            }
            sig_hi = m_hi;
            sig_lo = m_lo;
            ext_exp = (uint32_t)(e + (int32_t)EXT_EXP_BIAS);
        }
    } else if (exp == DBL_EXP_MAX) {
        ext_exp = EXT_EXP_MAX;
        if ((frac_hi | frac_lo) == 0u) {
            sig_hi = 0x80000000u;
            sig_lo = 0u;
        } else {
            /* Preserve NaN payload shifted left by 11, with integer bit 1 */
            sig_hi = 0x80000000u | (frac_hi << 11) | (frac_lo >> 21);
            sig_lo = frac_lo << 11;
            if ((sig_hi & 0x40000000u) == 0u) {
                flags |= X87_SW_IE;
            }
        }
    } else {
        /* Normal double: explicit integer bit 1, shift 52-bit frac left by 11 */
        ext_exp = exp + (EXT_EXP_BIAS - DBL_EXP_BIAS);
        sig_hi = 0x80000000u | (frac_hi << 11) | (frac_lo >> 21);
        sig_lo = frac_lo << 11;
    }

    g_conv_ext_lo = sig_lo;
    g_conv_ext_hi = sig_hi;
    g_conv_ext_exp = (sign << 15) | (ext_exp & 0x7FFFu);
    g_conv_flags = flags;
    return flags;
}

WASM_EXPORT uint32_t win87em_conv_ext_lo(void)  { return g_conv_ext_lo; }
WASM_EXPORT uint32_t win87em_conv_ext_hi(void)  { return g_conv_ext_hi; }
WASM_EXPORT uint32_t win87em_conv_ext_exp(void) { return g_conv_ext_exp; }
WASM_EXPORT uint32_t win87em_conv_f64_lo(void)  { return g_conv_f64_lo; }
WASM_EXPORT uint32_t win87em_conv_f64_hi(void)  { return g_conv_f64_hi; }
WASM_EXPORT uint32_t win87em_conv_flags(void)   { return g_conv_flags; }

/*
 * Convert 80-bit extended to 64-bit IEEE double (packed lo/hi uint32_t)
 * with rounding control rc (0=near, 1=down, 2=up, 3=chop).
 * Matches emlsdbl.asm eFSTdr special handling and rounding.
 */
WASM_EXPORT uint32_t win87em_ext80_to_f64_bits(uint32_t sig_lo, uint32_t sig_hi,
                                               uint32_t exp_sign, uint32_t rc) {
    uint32_t sign = (exp_sign >> 15) & 1u;
    uint32_t ext_exp = exp_sign & 0x7FFFu;
    uint32_t cls = classify_ext80_internal(sig_lo, sig_hi, exp_sign);
    uint32_t flags = 0u;
    uint32_t out_hi = 0u;
    uint32_t out_lo = 0u;
    int32_t unb_exp;
    int32_t dbl_exp;

    if (cls == EXT_CLASS_ZERO) {
        out_hi = sign << 31;
        out_lo = 0u;
    } else if (cls == EXT_CLASS_INF) {
        out_hi = (sign << 31) | (DBL_EXP_MAX << 20);
        out_lo = 0u;
    } else if (cls == EXT_CLASS_QNAN || cls == EXT_CLASS_SNAN) {
        uint32_t p_hi = (sig_hi >> 11) & 0x000FFFFFu;
        uint32_t p_lo = ((sig_hi & 0x7FFu) << 21) | (sig_lo >> 11);
        if (cls == EXT_CLASS_SNAN) {
            flags |= X87_SW_IE;
        }
        /* Quiet the NaN */
        p_hi |= 0x00080000u;
        out_hi = (sign << 31) | (DBL_EXP_MAX << 20) | p_hi;
        out_lo = p_lo;
    } else if (cls == EXT_CLASS_UNSUPPORTED) {
        /* Return negative indefinite QNaN and raise IE */
        flags |= X87_SW_IE;
        out_hi = 0xFFF80000u;
        out_lo = 0u;
    } else {
        /* NORMAL, DENORMAL, or PSEUDO_DENORM */
        unb_exp = (int32_t)ext_exp - (int32_t)EXT_EXP_BIAS;
        if (cls == EXT_CLASS_DENORMAL || cls == EXT_CLASS_PSEUDO_DENORM) {
            flags |= X87_SW_DE;
            /* Effectively underflows double range */
            unb_exp = -16382;
        }

        dbl_exp = unb_exp + (int32_t)DBL_EXP_BIAS;

        if (dbl_exp >= (int32_t)DBL_EXP_MAX) {
            /* Overflow: return signed infinity or max finite depending on rc/sign */
            flags |= (X87_SW_OE | X87_SW_PE);
            if ((rc == X87_RC_CHOP) ||
                (rc == X87_RC_DOWN && sign == 0u) ||
                (rc == X87_RC_UP && sign != 0u)) {
                out_hi = (sign << 31) | 0x7FEFFFFFu;
                out_lo = 0xFFFFFFFFu;
            } else {
                out_hi = (sign << 31) | (DBL_EXP_MAX << 20);
                out_lo = 0u;
            }
        } else if (dbl_exp <= 0) {
            /* Underflow to double subnormal or zero */
            uint32_t rshift = (uint32_t)(1 - dbl_exp) + 11u;
            uint32_t m_hi = sig_hi;
            uint32_t m_lo = sig_lo;
            uint32_t kept_hi = 0u;
            uint32_t kept_lo = 0u;
            uint32_t guard = 0u;
            uint32_t sticky = 0u;

            flags |= X87_SW_UE;

            if (rshift < 32u) {
                kept_hi = m_hi >> rshift;
                kept_lo = (m_hi << (32u - rshift)) | (m_lo >> rshift);
                guard = (m_lo >> (rshift - 1u)) & 1u;
                sticky = (m_lo & ((1u << (rshift - 1u)) - 1u)) != 0u ? 1u : 0u;
            } else if (rshift == 32u) {
                kept_hi = 0u;
                kept_lo = m_hi;
                guard = (m_lo >> 31) & 1u;
                sticky = (m_lo & 0x7FFFFFFFu) != 0u ? 1u : 0u;
            } else if (rshift < 64u) {
                uint32_t s = rshift - 32u;
                kept_hi = 0u;
                kept_lo = m_hi >> s;
                guard = (m_hi >> (s - 1u)) & 1u;
                sticky = ((m_hi & ((1u << (s - 1u)) - 1u)) | m_lo) != 0u ? 1u : 0u;
            } else if (rshift == 64u) {
                kept_hi = 0u;
                kept_lo = 0u;
                guard = (m_hi >> 31) & 1u;
                sticky = ((m_hi & 0x7FFFFFFFu) | m_lo) != 0u ? 1u : 0u;
            } else {
                kept_hi = 0u;
                kept_lo = 0u;
                guard = 0u;
                sticky = (m_hi | m_lo) != 0u ? 1u : 0u;
            }

            if ((guard | sticky) != 0u) {
                flags |= X87_SW_PE;
                if (should_round_up(sign, rc, kept_lo & 1u, guard, sticky) != 0u) {
                    kept_lo += 1u;
                    if (kept_lo == 0u) {
                        kept_hi += 1u;
                    }
                }
            }

            out_hi = (sign << 31) | kept_hi;
            out_lo = kept_lo;
        } else {
            /* Normal double range: drop lower 11 bits of 64-bit significand */
            uint32_t kept_hi = (sig_hi >> 11) & 0x000FFFFFu; /* strips integer bit */
            uint32_t kept_lo = ((sig_hi & 0x7FFu) << 21) | (sig_lo >> 11);
            uint32_t guard = (sig_lo >> 10) & 1u;
            uint32_t sticky = (sig_lo & 0x3FFu) != 0u ? 1u : 0u;

            if ((guard | sticky) != 0u) {
                flags |= X87_SW_PE;
                if (should_round_up(sign, rc, kept_lo & 1u, guard, sticky) != 0u) {
                    kept_lo += 1u;
                    if (kept_lo == 0u) {
                        kept_hi += 1u;
                        if (kept_hi == 0x00100000u) {
                            kept_hi = 0u;
                            dbl_exp += 1;
                            if (dbl_exp >= (int32_t)DBL_EXP_MAX) {
                                flags |= X87_SW_OE;
                                out_hi = (sign << 31) | (DBL_EXP_MAX << 20);
                                out_lo = 0u;
                                goto done_f64;
                            }
                        }
                    }
                }
            }

            out_hi = (sign << 31) | ((uint32_t)dbl_exp << 20) | kept_hi;
            out_lo = kept_lo;
        }
    }

done_f64:
    g_conv_f64_lo = out_lo;
    g_conv_f64_hi = out_hi;
    g_conv_flags = flags;
    return flags;
}

/* Buffer-based convenience wrappers */
WASM_EXPORT uint32_t win87em_ext80_from_f64_buf(uint32_t f64_lo, uint32_t f64_hi,
                                                uint8_t *ext10_out) {
    uint32_t flags = win87em_ext80_from_f64_bits(f64_lo, f64_hi);
    if (ext10_out) {
        write_le32(ext10_out, g_conv_ext_lo);
        write_le32(ext10_out + 4, g_conv_ext_hi);
        write_le16(ext10_out + 8, g_conv_ext_exp);
    }
    return flags;
}

WASM_EXPORT uint32_t win87em_ext80_to_f64_buf(const uint8_t *ext10, uint32_t rc,
                                              uint32_t *f64_out) {
    uint32_t flags;
    if (!ext10) {
        return X87_SW_IE;
    }
    flags = win87em_ext80_to_f64_bits(read_le32(ext10),
                                      read_le32(ext10 + 4),
                                      read_le16(ext10 + 8),
                                      rc);
    if (f64_out) {
        f64_out[0] = g_conv_f64_lo;
        f64_out[1] = g_conv_f64_hi;
    }
    return flags;
}

/*
 * Round an 80-bit extended value to the target precision control (PC24/PC53/PC64)
 * using rounding control (RCnear/RCdown/RCup/RCchop), matching emnormal.asm.
 * Outputs stored in g_conv_ext_{lo,hi,exp} and g_conv_flags.
 */
WASM_EXPORT uint32_t win87em_ext80_round(uint32_t sig_lo, uint32_t sig_hi,
                                         uint32_t exp_sign, uint32_t pc, uint32_t rc) {
    uint32_t sign = (exp_sign >> 15) & 1u;
    uint32_t ext_exp = exp_sign & 0x7FFFu;
    uint32_t cls = classify_ext80_internal(sig_lo, sig_hi, exp_sign);
    uint32_t flags = 0u;
    uint32_t out_lo = sig_lo;
    uint32_t out_hi = sig_hi;
    uint32_t out_exp = ext_exp;

    if (cls == EXT_CLASS_NORMAL) {
        if (pc == X87_PC_24) {
            /* Keep top 24 bits of sig_hi (bits 31..8) */
            uint32_t lsb = (out_hi >> 8) & 1u;
            uint32_t guard = (out_hi >> 7) & 1u;
            uint32_t sticky = ((out_hi & 0x7Fu) | out_lo) != 0u ? 1u : 0u;
            out_hi &= 0xFFFFFF00u;
            out_lo = 0u;
            if ((guard | sticky) != 0u) {
                flags |= X87_SW_PE;
                if (should_round_up(sign, rc, lsb, guard, sticky) != 0u) {
                    out_hi += 0x00000100u;
                    if (out_hi == 0u) {
                        out_hi = 0x80000000u;
                        out_exp += 1u;
                    }
                }
            }
        } else if (pc == X87_PC_53) {
            /* Keep top 53 bits (sig_hi + top 21 bits of sig_lo) */
            uint32_t lsb = (out_lo >> 11) & 1u;
            uint32_t guard = (out_lo >> 10) & 1u;
            uint32_t sticky = (out_lo & 0x3FFu) != 0u ? 1u : 0u;
            out_lo &= 0xFFFFF800u;
            if ((guard | sticky) != 0u) {
                flags |= X87_SW_PE;
                if (should_round_up(sign, rc, lsb, guard, sticky) != 0u) {
                    out_lo += 0x00000800u;
                    if (out_lo == 0u) {
                        out_hi += 1u;
                        if (out_hi == 0u) {
                            out_hi = 0x80000000u;
                            out_exp += 1u;
                        }
                    }
                }
            }
        }
        if (out_exp >= EXT_EXP_MAX) {
            flags |= (X87_SW_OE | X87_SW_PE);
            out_exp = EXT_EXP_MAX;
            out_hi = 0x80000000u;
            out_lo = 0u;
        }
    }

    g_conv_ext_lo = out_lo;
    g_conv_ext_hi = out_hi;
    g_conv_ext_exp = (sign << 15) | (out_exp & 0x7FFFu);
    g_conv_flags = flags;
    return flags;
}

/* ============================================================================
 * x87 8-slot Register Stack (push/pop/TOP wrap, SF/C1/IE overflow/underflow)
 * ========================================================================== */

WASM_EXPORT void win87em_reset(void) {
    uint32_t i;
    g_user_cw = WIN87EM_INIT_CW;
    g_cw = WIN87EM_INIT_CW & WIN87EM_CW_EMUL_MASK;
    g_sw = 0u;
    g_tw = 0xFFFFu; /* all EMPTY */
    g_curerr = 0u;
    for (i = 0u; i < 8u; i++) {
        g_regs[i].sig_lo = 0u;
        g_regs[i].sig_hi = 0u;
        g_regs[i].exp_sign = 0u;
    }
    g_conv_ext_lo = 0u;
    g_conv_ext_hi = 0u;
    g_conv_ext_exp = 0u;
    g_conv_f64_lo = 0u;
    g_conv_f64_hi = 0u;
    g_conv_flags = 0u;
}

WASM_EXPORT uint32_t win87em_stack_push_ext80(uint32_t sig_lo, uint32_t sig_hi,
                                              uint32_t exp_sign) {
    uint32_t new_top = (get_top_internal() - 1u) & 7u;
    set_top_internal(new_top);

    if (tw_get_phys_internal(g_tw, new_top) != X87_TAG_EMPTY) {
        /* Stack overflow (emstack.asm OverStk): set IE, SF, C1 */
        g_curerr |= EM_ERR_STACKOVERFLOW | EM_ERR_INVALID;
        g_sw |= X87_SW_IE | X87_SW_SF | X87_SW_C1;
        update_sw_summary();
        if ((g_user_cw & X87_CW_IM) != 0u) {
            /* Masked IE: store IEEEindefinite (emconst.asm) */
            g_regs[new_top].sig_lo = 0u;
            g_regs[new_top].sig_hi = 0xC0000000u;
            g_regs[new_top].exp_sign = 0xFFFFu;
            g_tw = tw_set_phys_internal(g_tw, new_top, X87_TAG_SPECIAL);
        }
        return 0u;
    }

    g_regs[new_top].sig_lo = sig_lo;
    g_regs[new_top].sig_hi = sig_hi;
    g_regs[new_top].exp_sign = exp_sign & 0xFFFFu;
    g_tw = tw_set_phys_internal(g_tw, new_top,
                                ext80_class_to_x87_tag(classify_ext80_internal(sig_lo, sig_hi, exp_sign)));
    return 1u;
}

WASM_EXPORT uint32_t win87em_stack_pop(void) {
    uint32_t top = get_top_internal();
    uint32_t ok = 1u;

    if (tw_get_phys_internal(g_tw, top) == X87_TAG_EMPTY) {
        /* Stack underflow (emstack.asm UnderStk): set IE, SF, clear C1 */
        g_curerr |= EM_ERR_STACKUNDERFLOW | EM_ERR_INVALID;
        g_sw |= X87_SW_IE | X87_SW_SF;
        g_sw &= ~X87_SW_C1;
        update_sw_summary();
        ok = 0u;
    } else {
        g_tw = tw_set_phys_internal(g_tw, top, X87_TAG_EMPTY);
    }

    set_top_internal((top + 1u) & 7u);
    return ok;
}

WASM_EXPORT uint32_t win87em_stack_push_f64_bits(uint32_t f64_lo, uint32_t f64_hi) {
    uint32_t flags = win87em_ext80_from_f64_bits(f64_lo, f64_hi);
    if ((flags & X87_SW_EXC_MASK) != 0u) {
        g_sw |= (flags & X87_SW_EXC_MASK);
        update_sw_summary();
    }
    return win87em_stack_push_ext80(g_conv_ext_lo, g_conv_ext_hi, g_conv_ext_exp);
}

WASM_EXPORT uint32_t win87em_stack_peek_slot(uint32_t st_idx) {
    uint32_t phys = (get_top_internal() + st_idx) & 7u;
    uint32_t tag = tw_get_phys_internal(g_tw, phys);
    g_conv_ext_lo = g_regs[phys].sig_lo;
    g_conv_ext_hi = g_regs[phys].sig_hi;
    g_conv_ext_exp = g_regs[phys].exp_sign;
    return tag;
}

WASM_EXPORT uint32_t win87em_stack_fxch(uint32_t st_idx) {
    uint32_t top = get_top_internal();
    uint32_t other = (top + st_idx) & 7u;
    uint32_t t0 = tw_get_phys_internal(g_tw, top);
    uint32_t t1 = tw_get_phys_internal(g_tw, other);
    uint32_t lo, hi, ex;

    if (t0 == X87_TAG_EMPTY || t1 == X87_TAG_EMPTY) {
        g_curerr |= EM_ERR_STACKUNDERFLOW | EM_ERR_INVALID;
        g_sw |= X87_SW_IE | X87_SW_SF;
        g_sw &= ~X87_SW_C1;
        update_sw_summary();
        return 0u;
    }

    lo = g_regs[top].sig_lo;
    hi = g_regs[top].sig_hi;
    ex = g_regs[top].exp_sign;
    g_regs[top].sig_lo = g_regs[other].sig_lo;
    g_regs[top].sig_hi = g_regs[other].sig_hi;
    g_regs[top].exp_sign = g_regs[other].exp_sign;
    g_regs[other].sig_lo = lo;
    g_regs[other].sig_hi = hi;
    g_regs[other].exp_sign = ex;

    g_tw = tw_set_phys_internal(g_tw, top, t1);
    g_tw = tw_set_phys_internal(g_tw, other, t0);
    return 1u;
}

WASM_EXPORT void win87em_stack_ffree(uint32_t st_idx) {
    uint32_t phys = (get_top_internal() + st_idx) & 7u;
    g_tw = tw_set_phys_internal(g_tw, phys, X87_TAG_EMPTY);
}

WASM_EXPORT uint32_t win87em_stack_fincstp(void) {
    uint32_t new_top = (get_top_internal() + 1u) & 7u;
    set_top_internal(new_top);
    g_sw &= ~X87_SW_C1;
    return new_top;
}

WASM_EXPORT uint32_t win87em_stack_fdecstp(void) {
    uint32_t new_top = (get_top_internal() - 1u) & 7u;
    set_top_internal(new_top);
    g_sw &= ~X87_SW_C1;
    return new_top;
}

WASM_EXPORT void win87em_stack_clear_bytes(uint8_t *buf, uint32_t len) {
    if (buf) {
        zero_bytes(buf, len);
    }
}
