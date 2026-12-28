/*
 * NT 5.1 (Windows XP SP1) SoftPC CCPU386 ALU, BCD, Shift/Rotate, Bit-Scan,
 * Parity, and EFLAGS Condition-Code engine ported from real NT 5.1 source to
 * freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/softpc.new/base/ccpu386/c_main.h:
 *       SET_UNDEFINED_FLAG, UNDEFINED_FLAG (0), BIT0_MASK..BIT31_MASK,
 *       BYTE_MASK (0xff), WORD_MASK (0xffff).
 *   - base/mvdm/softpc.new/base/ccpu386/c_main.c:
 *       pf_table[256] even-parity lookup table (lines 439-457).
 *   - base/mvdm/softpc.new/base/ccpu386/c_bsic.c:
 *       do_multiple_shiftrot_of() (default: SET_OF(new_of)),
 *       setFLAGS() / c_setEFLAGS() bit masks (CF=0, PF=2, AF=4, ZF=6,
 *       SF=7, TF=8, IF=9, DF=10, OF=11, IOPL=12..13, NT=14, RF=16, VM=17,
 *       AC=18).
 *   - base/mvdm/softpc.new/base/ccpu386/aaa.c: AAA()
 *   - base/mvdm/softpc.new/base/ccpu386/aas.c: AAS()
 *   - base/mvdm/softpc.new/base/ccpu386/aad.c: AAD(op1)
 *   - base/mvdm/softpc.new/base/ccpu386/aam.c: AAM(op1)
 *   - base/mvdm/softpc.new/base/ccpu386/daa.c: DAA()
 *   - base/mvdm/softpc.new/base/ccpu386/das.c: DAS()
 *   - base/mvdm/softpc.new/base/ccpu386/add.c: ADD(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/adc.c: ADC(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/sub.c: SUB(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/sbb.c: SBB(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/cmp.c: CMP(op1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/shl.c: SHL(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/shr.c: SHR(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/sar.c: SAR(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/rol.c: ROL(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/ror.c: ROR(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/rcl.c: RCL(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/rcr.c: RCR(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/bsf.c: BSF(pop1, op2)
 *   - base/mvdm/softpc.new/base/ccpu386/bsr.c: BSR(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/bt.c:  BT(op1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/bts.c: BTS(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/btr.c: BTR(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/btc.c: BTC(pop1, op2, op_sz)
 *   - base/mvdm/softpc.new/base/ccpu386/jxx.c & setxx.c:
 *       JB, JBE, JL, JLE, JNB, JNBE, JNL, JNLE, JNO, JNP, JNS, JNZ, JO, JP,
 *       JS, JZ and corresponding SETcc predicates.
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Static state only (64 KiB wasm32 stack limit).
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from ccpu386/c_main.h ---- */

#define CCPU_UNDEFINED_FLAG 0u

#define CCPU_BIT0_MASK      0x00000001u
#define CCPU_BIT1_MASK      0x00000002u
#define CCPU_BIT2_MASK      0x00000004u
#define CCPU_BIT4_MASK      0x00000010u
#define CCPU_BIT6_MASK      0x00000040u
#define CCPU_BIT7_MASK      0x00000080u
#define CCPU_BIT8_MASK      0x00000100u
#define CCPU_BIT9_MASK      0x00000200u
#define CCPU_BIT10_MASK     0x00000400u
#define CCPU_BIT11_MASK     0x00000800u
#define CCPU_BIT14_MASK     0x00004000u
#define CCPU_BIT16_MASK     0x00010000u
#define CCPU_BIT17_MASK     0x00020000u
#define CCPU_BIT18_MASK     0x00040000u
#define CCPU_BIT31_MASK     0x80000000u

#define CCPU_BYTE_MASK      0x000000FFu
#define CCPU_WORD_MASK      0x0000FFFFu
#define CCPU_DWORD_MASK     0xFFFFFFFFu

/* EFLAGS arithmetic bits (c_bsic.c setFLAGS) */
#define CCPU_CF_BIT         CCPU_BIT0_MASK
#define CCPU_PF_BIT         CCPU_BIT2_MASK
#define CCPU_AF_BIT         CCPU_BIT4_MASK
#define CCPU_ZF_BIT         CCPU_BIT6_MASK
#define CCPU_SF_BIT         CCPU_BIT7_MASK
#define CCPU_OF_BIT         CCPU_BIT11_MASK

/* Fault codes */
#define CCPU_FAULT_NONE     0u
#define CCPU_FAULT_DIV0     1u  /* Int0() in aam.c */

/* ---- Even-parity lookup table from ccpu386/c_main.c:439 ---- */

static const uint8_t pf_table[256] = {
    1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1,
    0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0,
    0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0,
    1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1,
    0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0,
    1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1,
    1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1,
    0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0,
    0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0,
    1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1,
    1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1,
    0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0,
    1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1,
    0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0,
    0, 1, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1, 0,
    1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1
};

/* ---- Static state for auxiliary return values (32-bit wasm ABI) ---- */

static uint32_t g_last_eflags = 0u;
static uint32_t g_last_result = 0u;
static uint32_t g_last_fault  = CCPU_FAULT_NONE;

/* ---- Internal flag and operand-size helpers ---- */

static uint32_t get_flag(uint32_t eflags, uint32_t mask) {
    return (eflags & mask) != 0u ? 1u : 0u;
}

static uint32_t set_flag(uint32_t eflags, uint32_t mask, uint32_t val) {
    return val ? (eflags | mask) : (eflags & ~mask);
}

static uint32_t normalize_op_sz(uint32_t op_sz) {
    if (op_sz == 8u || op_sz == 16u) {
        return op_sz;
    }
    return 32u;
}

static uint32_t sz2mask(uint32_t op_sz) {
    if (op_sz == 8u) {
        return CCPU_BYTE_MASK;
    }
    if (op_sz == 16u) {
        return CCPU_WORD_MASK;
    }
    return CCPU_DWORD_MASK;
}

static uint32_t sz2msb(uint32_t op_sz) {
    if (op_sz == 8u) {
        return CCPU_BIT7_MASK;
    }
    if (op_sz == 16u) {
        return 0x00008000u;
    }
    return CCPU_BIT31_MASK;
}

/*
 * c_bsic.c: do_multiple_shiftrot_of()
 * Default NT 5.1 behavior (SHIFTROT_OF_UNDEF unset) sets OF to new_of.
 */
static uint32_t do_multiple_shiftrot_of(uint32_t eflags, uint32_t new_of) {
    return set_flag(eflags, CCPU_OF_BIT, new_of);
}

static uint32_t pack_bcd_result(uint32_t ax, uint32_t eflags) {
    g_last_result = ax & CCPU_WORD_MASK;
    g_last_eflags = eflags;
    return ((eflags & CCPU_WORD_MASK) << 16) | (ax & CCPU_WORD_MASK);
}

/* ---- State query exports ---- */

WASM_EXPORT uint32_t ccpu386_get_last_eflags(void) {
    return g_last_eflags;
}

WASM_EXPORT uint32_t ccpu386_get_last_result(void) {
    return g_last_result;
}

WASM_EXPORT uint32_t ccpu386_get_last_fault(void) {
    return g_last_fault;
}

/* ---- Parity lookup (c_main.c: pf_table) ---- */

WASM_EXPORT uint32_t ccpu386_parity_byte(uint8_t val) {
    return (uint32_t)pf_table[val];
}

/* ---- BCD adjust instructions (aaa.c, aas.c, aad.c, aam.c, daa.c, das.c) ---- */

/*
 * Returns packed (eflags_lo16 << 16) | (ax & 0xFFFF).
 * Exact flag updates follow NT 5.1 with SET_UNDEFINED_FLAG (UNDEFINED_FLAG=0).
 */
WASM_EXPORT uint32_t ccpu386_aaa(uint32_t ax, uint32_t eflags) {
    uint32_t r_ax = ax & CCPU_WORD_MASK;
    uint8_t al = (uint8_t)(r_ax & CCPU_BYTE_MASK);
    uint8_t ah;

    g_last_fault = CCPU_FAULT_NONE;

    if ((al & 0x0Fu) > 9u || get_flag(eflags, CCPU_AF_BIT)) {
        r_ax = (r_ax + 6u) & CCPU_WORD_MASK;
        ah = (uint8_t)((r_ax >> 8) & CCPU_BYTE_MASK);
        ah = (uint8_t)(ah + 1u);
        r_ax = ((uint32_t)ah << 8) | (r_ax & CCPU_BYTE_MASK);
        eflags = set_flag(eflags, CCPU_CF_BIT, 1u);
        eflags = set_flag(eflags, CCPU_AF_BIT, 1u);
    } else {
        eflags = set_flag(eflags, CCPU_CF_BIT, 0u);
        eflags = set_flag(eflags, CCPU_AF_BIT, 0u);
    }
    al = (uint8_t)(r_ax & 0x0Fu);
    r_ax = (r_ax & 0xFF00u) | (uint32_t)al;

    /* SET_UNDEFINED_FLAG from aaa.c */
    eflags = set_flag(eflags, CCPU_OF_BIT, CCPU_UNDEFINED_FLAG);
    eflags = set_flag(eflags, CCPU_SF_BIT, CCPU_UNDEFINED_FLAG);
    eflags = set_flag(eflags, CCPU_ZF_BIT, CCPU_UNDEFINED_FLAG);
    eflags = set_flag(eflags, CCPU_PF_BIT, CCPU_UNDEFINED_FLAG);

    return pack_bcd_result(r_ax, eflags);
}

WASM_EXPORT uint32_t ccpu386_aas(uint32_t ax, uint32_t eflags) {
    uint32_t r_ax = ax & CCPU_WORD_MASK;
    uint8_t al = (uint8_t)(r_ax & CCPU_BYTE_MASK);
    uint8_t ah;

    g_last_fault = CCPU_FAULT_NONE;

    if ((al & 0x0Fu) > 9u || get_flag(eflags, CCPU_AF_BIT)) {
        r_ax = (r_ax - 6u) & CCPU_WORD_MASK;
        ah = (uint8_t)((r_ax >> 8) & CCPU_BYTE_MASK);
        ah = (uint8_t)(ah - 1u);
        r_ax = ((uint32_t)ah << 8) | (r_ax & CCPU_BYTE_MASK);
        eflags = set_flag(eflags, CCPU_CF_BIT, 1u);
        eflags = set_flag(eflags, CCPU_AF_BIT, 1u);
    } else {
        eflags = set_flag(eflags, CCPU_CF_BIT, 0u);
        eflags = set_flag(eflags, CCPU_AF_BIT, 0u);
    }
    al = (uint8_t)(r_ax & 0x0Fu);
    r_ax = (r_ax & 0xFF00u) | (uint32_t)al;

    /* SET_UNDEFINED_FLAG from aas.c */
    eflags = set_flag(eflags, CCPU_OF_BIT, CCPU_UNDEFINED_FLAG);
    eflags = set_flag(eflags, CCPU_SF_BIT, CCPU_UNDEFINED_FLAG);
    eflags = set_flag(eflags, CCPU_ZF_BIT, CCPU_UNDEFINED_FLAG);
    eflags = set_flag(eflags, CCPU_PF_BIT, CCPU_UNDEFINED_FLAG);

    return pack_bcd_result(r_ax, eflags);
}

WASM_EXPORT uint32_t ccpu386_aad(uint32_t ax, uint32_t base, uint32_t eflags) {
    uint8_t al = (uint8_t)(ax & CCPU_BYTE_MASK);
    uint8_t ah = (uint8_t)((ax >> 8) & CCPU_BYTE_MASK);
    uint8_t temp_al;

    g_last_fault = CCPU_FAULT_NONE;

    temp_al = (uint8_t)((uint32_t)ah * base + (uint32_t)al);

    /* ZF, SF, PF from aad.c */
    eflags = set_flag(eflags, CCPU_ZF_BIT, temp_al == 0u);
    eflags = set_flag(eflags, CCPU_SF_BIT, (temp_al & CCPU_BIT7_MASK) != 0u);
    eflags = set_flag(eflags, CCPU_PF_BIT, (uint32_t)pf_table[temp_al]);

    /* SET_UNDEFINED_FLAG from aad.c */
    eflags = set_flag(eflags, CCPU_AF_BIT, CCPU_UNDEFINED_FLAG);
    eflags = set_flag(eflags, CCPU_OF_BIT, CCPU_UNDEFINED_FLAG);
    eflags = set_flag(eflags, CCPU_CF_BIT, CCPU_UNDEFINED_FLAG);

    return pack_bcd_result((uint32_t)temp_al, eflags);
}

WASM_EXPORT uint32_t ccpu386_aam(uint32_t ax, uint32_t base, uint32_t eflags) {
    uint8_t al = (uint8_t)(ax & CCPU_BYTE_MASK);
    uint8_t new_ah;
    uint8_t new_al;

    if (base == 0u) {
        /* aam.c calls Int0() when op1 == 0; avoid trapping wasm32. */
        g_last_fault = CCPU_FAULT_DIV0;
        return pack_bcd_result(ax & CCPU_WORD_MASK, eflags);
    }

    g_last_fault = CCPU_FAULT_NONE;

    new_ah = (uint8_t)((uint32_t)al / base);
    new_al = (uint8_t)((uint32_t)al % base);

    /* ZF, SF, PF from aam.c */
    eflags = set_flag(eflags, CCPU_ZF_BIT, new_al == 0u);
    eflags = set_flag(eflags, CCPU_SF_BIT, (new_al & CCPU_BIT7_MASK) != 0u);
    eflags = set_flag(eflags, CCPU_PF_BIT, (uint32_t)pf_table[new_al]);

    /* SET_UNDEFINED_FLAG from aam.c */
    eflags = set_flag(eflags, CCPU_AF_BIT, CCPU_UNDEFINED_FLAG);
    eflags = set_flag(eflags, CCPU_OF_BIT, CCPU_UNDEFINED_FLAG);
    eflags = set_flag(eflags, CCPU_CF_BIT, CCPU_UNDEFINED_FLAG);

    return pack_bcd_result(((uint32_t)new_ah << 8) | (uint32_t)new_al, eflags);
}

WASM_EXPORT uint32_t ccpu386_daa(uint32_t ax, uint32_t eflags) {
    uint8_t orig_al = (uint8_t)(ax & CCPU_BYTE_MASK);
    uint8_t temp_al = orig_al;
    uint32_t r_ax;

    g_last_fault = CCPU_FAULT_NONE;

    if ((temp_al & 0x0Fu) > 9u || get_flag(eflags, CCPU_AF_BIT)) {
        temp_al = (uint8_t)(temp_al + 6u);
        eflags = set_flag(eflags, CCPU_AF_BIT, 1u);
    }

    if (orig_al > 0x99u || get_flag(eflags, CCPU_CF_BIT)) {
        temp_al = (uint8_t)(temp_al + 0x60u);
        eflags = set_flag(eflags, CCPU_CF_BIT, 1u);
    }

    r_ax = (ax & 0xFF00u) | (uint32_t)temp_al;

    /* ZF, SF, PF from daa.c */
    eflags = set_flag(eflags, CCPU_ZF_BIT, temp_al == 0u);
    eflags = set_flag(eflags, CCPU_SF_BIT, (temp_al & CCPU_BIT7_MASK) != 0u);
    eflags = set_flag(eflags, CCPU_PF_BIT, (uint32_t)pf_table[temp_al]);

    /* SET_UNDEFINED_FLAG from daa.c */
    eflags = set_flag(eflags, CCPU_OF_BIT, CCPU_UNDEFINED_FLAG);

    return pack_bcd_result(r_ax, eflags);
}

WASM_EXPORT uint32_t ccpu386_das(uint32_t ax, uint32_t eflags) {
    uint8_t orig_al = (uint8_t)(ax & CCPU_BYTE_MASK);
    uint8_t temp_al = orig_al;
    uint32_t r_ax;

    g_last_fault = CCPU_FAULT_NONE;

    if ((temp_al & 0x0Fu) > 9u || get_flag(eflags, CCPU_AF_BIT)) {
        temp_al = (uint8_t)(temp_al - 6u);
        eflags = set_flag(eflags, CCPU_AF_BIT, 1u);
    }

    if (orig_al > 0x99u || get_flag(eflags, CCPU_CF_BIT)) {
        temp_al = (uint8_t)(temp_al - 0x60u);
        eflags = set_flag(eflags, CCPU_CF_BIT, 1u);
    } else if (temp_al > 0x9Fu) {
        eflags = set_flag(eflags, CCPU_CF_BIT, 1u);
    }

    r_ax = (ax & 0xFF00u) | (uint32_t)temp_al;

    /* ZF, SF, PF from das.c */
    eflags = set_flag(eflags, CCPU_ZF_BIT, temp_al == 0u);
    eflags = set_flag(eflags, CCPU_SF_BIT, (temp_al & CCPU_BIT7_MASK) != 0u);
    eflags = set_flag(eflags, CCPU_PF_BIT, (uint32_t)pf_table[temp_al]);

    /* SET_UNDEFINED_FLAG from das.c */
    eflags = set_flag(eflags, CCPU_OF_BIT, CCPU_UNDEFINED_FLAG);

    return pack_bcd_result(r_ax, eflags);
}

/* ---- 8/16/32-bit ALU helpers (add.c, adc.c, sub.c, sbb.c, cmp.c) ---- */

WASM_EXPORT uint32_t ccpu386_add(uint32_t op1, uint32_t op2, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t msb = sz2msb(sz);
    uint32_t lhs = op1 & mask;
    uint32_t rhs = op2 & mask;
    uint32_t result = (lhs + rhs) & mask;
    uint32_t op1_msb = (lhs & msb) != 0u;
    uint32_t op2_msb = (rhs & msb) != 0u;
    uint32_t res_msb = (result & msb) != 0u;
    uint32_t carry = lhs ^ rhs ^ result;
    uint32_t new_of = (op1_msb == op2_msb) & (op2_msb ^ res_msb);

    eflags = set_flag(eflags, CCPU_OF_BIT, new_of);
    eflags = set_flag(eflags, CCPU_CF_BIT, (((carry & msb) != 0u) ^ new_of));
    eflags = set_flag(eflags, CCPU_PF_BIT, (uint32_t)pf_table[result & CCPU_BYTE_MASK]);
    eflags = set_flag(eflags, CCPU_ZF_BIT, result == 0u);
    eflags = set_flag(eflags, CCPU_SF_BIT, res_msb);
    eflags = set_flag(eflags, CCPU_AF_BIT, (carry & CCPU_BIT4_MASK) != 0u);

    g_last_fault = CCPU_FAULT_NONE;
    g_last_result = result;
    g_last_eflags = eflags;
    return result;
}

WASM_EXPORT uint32_t ccpu386_adc(uint32_t op1, uint32_t op2, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t msb = sz2msb(sz);
    uint32_t lhs = op1 & mask;
    uint32_t rhs = op2 & mask;
    uint32_t cf_in = get_flag(eflags, CCPU_CF_BIT);
    uint32_t result = (lhs + rhs + cf_in) & mask;
    uint32_t op1_msb = (lhs & msb) != 0u;
    uint32_t op2_msb = (rhs & msb) != 0u;
    uint32_t res_msb = (result & msb) != 0u;
    uint32_t carry = lhs ^ rhs ^ result;
    uint32_t new_of = (op1_msb == op2_msb) & (op2_msb ^ res_msb);

    eflags = set_flag(eflags, CCPU_OF_BIT, new_of);
    eflags = set_flag(eflags, CCPU_CF_BIT, (((carry & msb) != 0u) ^ new_of));
    eflags = set_flag(eflags, CCPU_PF_BIT, (uint32_t)pf_table[result & CCPU_BYTE_MASK]);
    eflags = set_flag(eflags, CCPU_ZF_BIT, result == 0u);
    eflags = set_flag(eflags, CCPU_SF_BIT, res_msb);
    eflags = set_flag(eflags, CCPU_AF_BIT, (carry & CCPU_BIT4_MASK) != 0u);

    g_last_fault = CCPU_FAULT_NONE;
    g_last_result = result;
    g_last_eflags = eflags;
    return result;
}

WASM_EXPORT uint32_t ccpu386_sub(uint32_t op1, uint32_t op2, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t msb = sz2msb(sz);
    uint32_t lhs = op1 & mask;
    uint32_t rhs = op2 & mask;
    uint32_t result = (lhs - rhs) & mask;
    uint32_t op1_msb = (lhs & msb) != 0u;
    uint32_t op2_msb = (rhs & msb) != 0u;
    uint32_t res_msb = (result & msb) != 0u;
    uint32_t carry = lhs ^ rhs ^ result;
    uint32_t new_of = (op1_msb != op2_msb) & (op1_msb ^ res_msb);

    eflags = set_flag(eflags, CCPU_OF_BIT, new_of);
    eflags = set_flag(eflags, CCPU_CF_BIT, (((carry & msb) != 0u) ^ new_of));
    eflags = set_flag(eflags, CCPU_PF_BIT, (uint32_t)pf_table[result & CCPU_BYTE_MASK]);
    eflags = set_flag(eflags, CCPU_ZF_BIT, result == 0u);
    eflags = set_flag(eflags, CCPU_SF_BIT, res_msb);
    eflags = set_flag(eflags, CCPU_AF_BIT, (carry & CCPU_BIT4_MASK) != 0u);

    g_last_fault = CCPU_FAULT_NONE;
    g_last_result = result;
    g_last_eflags = eflags;
    return result;
}

WASM_EXPORT uint32_t ccpu386_sbb(uint32_t op1, uint32_t op2, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t msb = sz2msb(sz);
    uint32_t lhs = op1 & mask;
    uint32_t rhs = op2 & mask;
    uint32_t cf_in = get_flag(eflags, CCPU_CF_BIT);
    uint32_t result = (lhs - rhs - cf_in) & mask;
    uint32_t op1_msb = (lhs & msb) != 0u;
    uint32_t op2_msb = (rhs & msb) != 0u;
    uint32_t res_msb = (result & msb) != 0u;
    uint32_t carry = lhs ^ rhs ^ result;
    uint32_t new_of = (op1_msb != op2_msb) & (op1_msb ^ res_msb);

    eflags = set_flag(eflags, CCPU_OF_BIT, new_of);
    eflags = set_flag(eflags, CCPU_CF_BIT, (((carry & msb) != 0u) ^ new_of));
    eflags = set_flag(eflags, CCPU_PF_BIT, (uint32_t)pf_table[result & CCPU_BYTE_MASK]);
    eflags = set_flag(eflags, CCPU_ZF_BIT, result == 0u);
    eflags = set_flag(eflags, CCPU_SF_BIT, res_msb);
    eflags = set_flag(eflags, CCPU_AF_BIT, (carry & CCPU_BIT4_MASK) != 0u);

    g_last_fault = CCPU_FAULT_NONE;
    g_last_result = result;
    g_last_eflags = eflags;
    return result;
}

/* CMP returns updated EFLAGS directly; g_last_result holds (op1 - op2) & mask. */
WASM_EXPORT uint32_t ccpu386_cmp(uint32_t op1, uint32_t op2, uint32_t op_sz, uint32_t eflags) {
    (void)ccpu386_sub(op1, op2, op_sz, eflags);
    return g_last_eflags;
}

/* ---- Shift and rotate helpers (shl/shr/sar/rol/ror/rcl/rcr.c) ---- */

WASM_EXPORT uint32_t ccpu386_shl(uint32_t op1, uint32_t count, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t msb = sz2msb(sz);
    uint32_t cnt = count & 0x1Fu;
    uint32_t result = op1 & mask;
    uint32_t cf;
    uint32_t sf;
    uint32_t new_of;

    g_last_fault = CCPU_FAULT_NONE;
    if (cnt == 0u) {
        g_last_result = result;
        g_last_eflags = eflags;
        return result;
    }

    result = (result << (cnt - 1u)) & mask;
    cf = (result & msb) != 0u;
    result = (result << 1) & mask;
    sf = (result & msb) != 0u;

    eflags = set_flag(eflags, CCPU_CF_BIT, cf);
    eflags = set_flag(eflags, CCPU_PF_BIT, (uint32_t)pf_table[result & CCPU_BYTE_MASK]);
    eflags = set_flag(eflags, CCPU_ZF_BIT, result == 0u);
    eflags = set_flag(eflags, CCPU_SF_BIT, sf);

    /* OF = CF ^ SF (MSB) from shl.c */
    new_of = cf ^ sf;
    if (cnt == 1u) {
        eflags = set_flag(eflags, CCPU_OF_BIT, new_of);
    } else {
        eflags = do_multiple_shiftrot_of(eflags, new_of);
    }

    /* SET_UNDEFINED_FLAG from shl.c */
    eflags = set_flag(eflags, CCPU_AF_BIT, CCPU_UNDEFINED_FLAG);

    g_last_result = result;
    g_last_eflags = eflags;
    return result;
}

WASM_EXPORT uint32_t ccpu386_shr(uint32_t op1, uint32_t count, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t msb = sz2msb(sz);
    uint32_t cnt = count & 0x1Fu;
    uint32_t prelim = op1 & mask;
    uint32_t result;
    uint32_t new_of;

    g_last_fault = CCPU_FAULT_NONE;
    if (cnt == 0u) {
        g_last_result = prelim;
        g_last_eflags = eflags;
        return prelim;
    }

    prelim = prelim >> (cnt - 1u);
    eflags = set_flag(eflags, CCPU_CF_BIT, (prelim & CCPU_BIT0_MASK) != 0u);

    /* OF = MSB of operand before final shift (shr.c) */
    new_of = (prelim & msb) != 0u;

    result = prelim >> 1;
    eflags = set_flag(eflags, CCPU_PF_BIT, (uint32_t)pf_table[result & CCPU_BYTE_MASK]);
    eflags = set_flag(eflags, CCPU_ZF_BIT, result == 0u);
    eflags = set_flag(eflags, CCPU_SF_BIT, 0u);

    if (cnt == 1u) {
        eflags = set_flag(eflags, CCPU_OF_BIT, new_of);
    } else {
        eflags = do_multiple_shiftrot_of(eflags, new_of);
    }

    /* SET_UNDEFINED_FLAG from shr.c */
    eflags = set_flag(eflags, CCPU_AF_BIT, CCPU_UNDEFINED_FLAG);

    g_last_result = result;
    g_last_eflags = eflags;
    return result;
}

WASM_EXPORT uint32_t ccpu386_sar(uint32_t op1, uint32_t count, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t msb = sz2msb(sz);
    uint32_t cnt = count & 0x1Fu;
    uint32_t prelim = op1 & mask;
    uint32_t feedback;
    uint32_t result;
    uint32_t i;

    g_last_fault = CCPU_FAULT_NONE;
    if (cnt == 0u) {
        g_last_result = prelim;
        g_last_eflags = eflags;
        return prelim;
    }

    feedback = prelim & msb;
    for (i = 0u; i < (cnt - 1u); i++) {
        prelim = (prelim >> 1) | feedback;
    }
    eflags = set_flag(eflags, CCPU_CF_BIT, (prelim & CCPU_BIT0_MASK) != 0u);
    result = ((prelim >> 1) | feedback) & mask;

    eflags = set_flag(eflags, CCPU_OF_BIT, 0u);
    eflags = set_flag(eflags, CCPU_PF_BIT, (uint32_t)pf_table[result & CCPU_BYTE_MASK]);
    eflags = set_flag(eflags, CCPU_ZF_BIT, result == 0u);
    eflags = set_flag(eflags, CCPU_SF_BIT, feedback != 0u);

    /* SET_UNDEFINED_FLAG from sar.c */
    eflags = set_flag(eflags, CCPU_AF_BIT, CCPU_UNDEFINED_FLAG);

    g_last_result = result;
    g_last_eflags = eflags;
    return result;
}

WASM_EXPORT uint32_t ccpu386_rol(uint32_t op1, uint32_t count, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t feedback = sz2msb(sz);
    uint32_t cnt = count & 0x1Fu;
    uint32_t result = op1 & mask;
    uint32_t cf = get_flag(eflags, CCPU_CF_BIT);
    uint32_t new_of;
    uint32_t i;

    g_last_fault = CCPU_FAULT_NONE;
    if (cnt == 0u) {
        g_last_result = result;
        g_last_eflags = eflags;
        return result;
    }

    for (i = 0u; i < cnt; i++) {
        if (result & feedback) {
            result = ((result << 1) | 1u) & mask;
            cf = 1u;
        } else {
            result = (result << 1) & mask;
            cf = 0u;
        }
    }
    eflags = set_flag(eflags, CCPU_CF_BIT, cf);

    /* OF = CF ^ MSB of result (rol.c) */
    new_of = cf ^ ((result & feedback) != 0u);
    if (cnt == 1u) {
        eflags = set_flag(eflags, CCPU_OF_BIT, new_of);
    } else {
        eflags = do_multiple_shiftrot_of(eflags, new_of);
    }

    g_last_result = result;
    g_last_eflags = eflags;
    return result;
}

WASM_EXPORT uint32_t ccpu386_ror(uint32_t op1, uint32_t count, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t feedback = sz2msb(sz);
    uint32_t cnt = count & 0x1Fu;
    uint32_t result = op1 & mask;
    uint32_t cf = get_flag(eflags, CCPU_CF_BIT);
    uint32_t new_of;
    uint32_t i;

    g_last_fault = CCPU_FAULT_NONE;
    if (cnt == 0u) {
        g_last_result = result;
        g_last_eflags = eflags;
        return result;
    }

    for (i = 0u; i < cnt; i++) {
        if (result & CCPU_BIT0_MASK) {
            result = (result >> 1) | feedback;
            cf = 1u;
        } else {
            result = result >> 1;
            cf = 0u;
        }
    }
    eflags = set_flag(eflags, CCPU_CF_BIT, cf);

    /* OF = MSB of result ^ (MSB-1) of result (ror.c) */
    new_of = ((result ^ (result << 1)) & feedback) != 0u;
    if (cnt == 1u) {
        eflags = set_flag(eflags, CCPU_OF_BIT, new_of);
    } else {
        eflags = do_multiple_shiftrot_of(eflags, new_of);
    }

    g_last_result = result;
    g_last_eflags = eflags;
    return result;
}

WASM_EXPORT uint32_t ccpu386_rcl(uint32_t op1, uint32_t count, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t feedback = sz2msb(sz);
    uint32_t cnt = count & 0x1Fu;
    uint32_t result = op1 & mask;
    uint32_t cf = get_flag(eflags, CCPU_CF_BIT);
    uint32_t new_of;
    uint32_t i;

    g_last_fault = CCPU_FAULT_NONE;
    if (cnt == 0u) {
        g_last_result = result;
        g_last_eflags = eflags;
        return result;
    }

    for (i = 0u; i < cnt; i++) {
        uint32_t old_cf = cf;
        cf = (result & feedback) != 0u;
        result = ((result << 1) | old_cf) & mask;
    }
    eflags = set_flag(eflags, CCPU_CF_BIT, cf);

    /* OF = CF ^ MSB of result (rcl.c) */
    new_of = cf ^ ((result & feedback) != 0u);
    if (cnt == 1u) {
        eflags = set_flag(eflags, CCPU_OF_BIT, new_of);
    } else {
        eflags = do_multiple_shiftrot_of(eflags, new_of);
    }

    g_last_result = result;
    g_last_eflags = eflags;
    return result;
}

WASM_EXPORT uint32_t ccpu386_rcr(uint32_t op1, uint32_t count, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t feedback = sz2msb(sz);
    uint32_t cnt = count & 0x1Fu;
    uint32_t result = op1 & mask;
    uint32_t cf = get_flag(eflags, CCPU_CF_BIT);
    uint32_t new_of;
    uint32_t i;

    g_last_fault = CCPU_FAULT_NONE;
    if (cnt == 0u) {
        g_last_result = result;
        g_last_eflags = eflags;
        return result;
    }

    for (i = 0u; i < cnt; i++) {
        uint32_t old_cf = cf;
        cf = (result & CCPU_BIT0_MASK) != 0u;
        result = result >> 1;
        if (old_cf) {
            result |= feedback;
        }
    }
    eflags = set_flag(eflags, CCPU_CF_BIT, cf);

    /* OF = MSB of result ^ (MSB-1) of result (rcr.c) */
    new_of = ((result ^ (result << 1)) & feedback) != 0u;
    if (cnt == 1u) {
        eflags = set_flag(eflags, CCPU_OF_BIT, new_of);
    } else {
        eflags = do_multiple_shiftrot_of(eflags, new_of);
    }

    g_last_result = result;
    g_last_eflags = eflags;
    return result;
}

/* ---- Bit scan and bit test helpers (bsf.c, bsr.c, bt/bts/btr/btc.c) ---- */

WASM_EXPORT uint32_t ccpu386_bsf(uint32_t dst, uint32_t op2, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t src = op2 & mask;
    uint32_t temp = 0u;

    g_last_fault = CCPU_FAULT_NONE;
    if (src == 0u) {
        eflags = set_flag(eflags, CCPU_ZF_BIT, 1u);
        g_last_result = dst & mask;
        g_last_eflags = eflags;
        return g_last_result;
    }

    eflags = set_flag(eflags, CCPU_ZF_BIT, 0u);
    while ((src & CCPU_BIT0_MASK) == 0u) {
        temp += 1u;
        src >>= 1;
    }

    g_last_result = temp;
    g_last_eflags = eflags;
    return temp;
}

WASM_EXPORT uint32_t ccpu386_bsr(uint32_t dst, uint32_t op2, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t msb = sz2msb(sz);
    uint32_t src = op2 & mask;
    uint32_t temp;

    g_last_fault = CCPU_FAULT_NONE;
    if (src == 0u) {
        eflags = set_flag(eflags, CCPU_ZF_BIT, 1u);
        g_last_result = dst & mask;
        g_last_eflags = eflags;
        return g_last_result;
    }

    eflags = set_flag(eflags, CCPU_ZF_BIT, 0u);
    temp = sz - 1u;
    while ((src & msb) == 0u) {
        temp -= 1u;
        src = (src << 1) & mask;
    }

    g_last_result = temp;
    g_last_eflags = eflags;
    return temp;
}

/* BT returns updated EFLAGS directly; g_last_result holds op1 & mask. */
WASM_EXPORT uint32_t ccpu386_bt(uint32_t op1, uint32_t bit_nr, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t val = op1 & mask;
    uint32_t bit_mask = 1u << (bit_nr % sz);

    eflags = set_flag(eflags, CCPU_CF_BIT, (val & bit_mask) != 0u);
    g_last_fault = CCPU_FAULT_NONE;
    g_last_result = val;
    g_last_eflags = eflags;
    return eflags;
}

WASM_EXPORT uint32_t ccpu386_bts(uint32_t op1, uint32_t bit_nr, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t val = op1 & mask;
    uint32_t bit_mask = 1u << (bit_nr % sz);

    eflags = set_flag(eflags, CCPU_CF_BIT, (val & bit_mask) != 0u);
    val = (val | bit_mask) & mask;
    g_last_fault = CCPU_FAULT_NONE;
    g_last_result = val;
    g_last_eflags = eflags;
    return val;
}

WASM_EXPORT uint32_t ccpu386_btr(uint32_t op1, uint32_t bit_nr, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t val = op1 & mask;
    uint32_t bit_mask = 1u << (bit_nr % sz);

    eflags = set_flag(eflags, CCPU_CF_BIT, (val & bit_mask) != 0u);
    val = (val & ~bit_mask) & mask;
    g_last_fault = CCPU_FAULT_NONE;
    g_last_result = val;
    g_last_eflags = eflags;
    return val;
}

WASM_EXPORT uint32_t ccpu386_btc(uint32_t op1, uint32_t bit_nr, uint32_t op_sz, uint32_t eflags) {
    uint32_t sz = normalize_op_sz(op_sz);
    uint32_t mask = sz2mask(sz);
    uint32_t val = op1 & mask;
    uint32_t bit_mask = 1u << (bit_nr % sz);

    eflags = set_flag(eflags, CCPU_CF_BIT, (val & bit_mask) != 0u);
    val = (val ^ bit_mask) & mask;
    g_last_fault = CCPU_FAULT_NONE;
    g_last_result = val;
    g_last_eflags = eflags;
    return val;
}

/* ---- EFLAGS condition-code evaluator (jxx.c, setxx.c) ---- */

/*
 * Evaluates all 16 x86 condition codes 0x0..0xF:
 *   0x0 O,  0x1 NO,  0x2 B/C, 0x3 NB/NC,
 *   0x4 Z,  0x5 NZ,  0x6 BE,  0x7 NBE,
 *   0x8 S,  0x9 NS,  0xA P,   0xB NP,
 *   0xC L,  0xD NL,  0xE LE,  0xF NLE.
 */
WASM_EXPORT uint32_t ccpu386_eval_cc(uint32_t cc, uint32_t eflags) {
    uint32_t cf = get_flag(eflags, CCPU_CF_BIT);
    uint32_t pf = get_flag(eflags, CCPU_PF_BIT);
    uint32_t zf = get_flag(eflags, CCPU_ZF_BIT);
    uint32_t sf = get_flag(eflags, CCPU_SF_BIT);
    uint32_t of = get_flag(eflags, CCPU_OF_BIT);

    switch (cc & 0x0Fu) {
    case 0x0u: return of;                              /* JO / SETO */
    case 0x1u: return !of;                             /* JNO / SETNO */
    case 0x2u: return cf;                              /* JB / SETB */
    case 0x3u: return !cf;                             /* JNB / SETNB */
    case 0x4u: return zf;                              /* JZ / SETZ */
    case 0x5u: return !zf;                             /* JNZ / SETNZ */
    case 0x6u: return (cf || zf) ? 1u : 0u;            /* JBE / SETBE */
    case 0x7u: return (!cf && !zf) ? 1u : 0u;          /* JNBE / SETNBE */
    case 0x8u: return sf;                              /* JS / SETS */
    case 0x9u: return !sf;                             /* JNS / SETNS */
    case 0xAu: return pf;                              /* JP / SETP */
    case 0xBu: return !pf;                             /* JNP / SETNP */
    case 0xCu: return (sf != of) ? 1u : 0u;            /* JL / SETL */
    case 0xDu: return (sf == of) ? 1u : 0u;            /* JNL / SETNL */
    case 0xEu: return (zf || (sf != of)) ? 1u : 0u;    /* JLE / SETLE */
    case 0xFu: return (!zf && (sf == of)) ? 1u : 0u;   /* JNLE / SETNLE */
    default:   return 0u;
    }
}

WASM_EXPORT uint32_t ccpu386_setcc(uint32_t cc, uint32_t eflags) {
    return ccpu386_eval_cc(cc, eflags);
}
