/*
 * Standalone freestanding wasm32 Intel x86 FXSAVE/FXRSTOR and XSAVE/XRSTOR
 * state area codec and pure C layout helpers.
 *
 * Reference: Intel 64 and IA-32 Architectures Software Developer's Manual,
 * Volume 1, Chapter 10 (SSE / FXSAVE) and Chapter 13 (XSAVE / XRSTOR).
 *
 * Implemented features:
 *   - 512-byte FXSAVE/FXRSTOR area encode/decode (both 32-bit legacy and
 *     64-bit FXSAVE64 layouts for FIP/FCS/FDP/FDS).
 *   - x87 FTW full (16-bit, 2 bits/reg) <-> abridged (8-bit, 1 bit/reg)
 *     conversion, including register-payload classification from 80-bit ST slots.
 *   - MXCSR bitfield pack/unpack, effective MXCSR_MASK handling, and validation.
 *   - 64-byte XSAVE header encode/decode (offset 0x200) and reserved-byte /
 *     XSTATE_BV / XCOMP_BV validation.
 *   - Standard and compacted XSAVE component offset/size calculator for XCR0
 *     bits 0=x87, 1=SSE, 2=AVX (YMM_Hi128 256B @ 0x240), 3=BNDREGS (64B @ 0x3C0),
 *     4=BNDCSR (64B @ 0x400), 5=opmask (64B @ 0x440), 6=ZMM_Hi256 (512B @ 0x480),
 *     7=Hi16_ZMM (1024B @ 0x680), 9=PKRU (8B @ 0xA80), with optional 64-byte
 *     alignment mask and total area size helper.
 *   - XSAVE init-state check helpers for XSTATE_BV / XCOMP_BV and legacy
 *     component init writer.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 *   - All exported parameters use uint8_t / uint32_t (no signext i8 issues).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define XS_VERSION 0x00010000u

/* ---- Architectural sizes and offsets ---- */

#define FXSAVE_SIZE          512u
#define XSAVE_HDR_OFFSET     512u /* 0x200 */
#define XSAVE_HDR_SIZE        64u /* 0x040 */
#define XSAVE_EXT_OFFSET     576u /* 0x240 */

#define FX_OFF_FCW           0x000u
#define FX_OFF_FSW           0x002u
#define FX_OFF_FTW           0x004u
#define FX_OFF_FOP           0x006u
#define FX_OFF_FIP           0x008u
#define FX_OFF_FCS           0x00Cu
#define FX_OFF_FDP           0x010u
#define FX_OFF_FDS           0x014u
#define FX_OFF_MXCSR         0x018u
#define FX_OFF_MXCSR_MASK    0x01Cu
#define FX_OFF_ST0           0x020u
#define FX_OFF_XMM0          0x0A0u
#define FX_OFF_RESERVED_TAIL 0x1A0u

#define FX_ST_COUNT          8u
#define FX_ST_STRIDE        16u
#define FX_ST_DATA_BYTES    10u
#define FX_XMM_COUNT        16u
#define FX_XMM_STRIDE       16u

/* Default architectural init values */
#define FX_INIT_FCW          0x037Fu
#define FX_INIT_MXCSR        0x1F80u
#define FX_DEFAULT_MXCSR_MASK 0x0000FFBFu
#define FX_FULL_MXCSR_MASK   0x0000FFFFu

/* XSAVE header field offsets (relative to header start at 0x200) */
#define XHDR_OFF_XSTATE_LO   0x00u
#define XHDR_OFF_XSTATE_HI   0x04u
#define XHDR_OFF_XCOMP_LO    0x08u
#define XHDR_OFF_XCOMP_HI    0x0Cu
#define XHDR_OFF_RESERVED    0x10u
#define XHDR_RESERVED_LEN    48u
#define XCOMP_COMPACTED_HI   0x80000000u /* bit 63 */

/* MXCSR bit masks */
#define MXCSR_EXC_MASK       0x0000003Fu /* bits 0..5 */
#define MXCSR_DAZ_BIT        0x00000040u /* bit 6 */
#define MXCSR_MASK_SHIFT     7u
#define MXCSR_MASK_BITS      0x00001F80u /* bits 7..12 */
#define MXCSR_RC_SHIFT       13u
#define MXCSR_RC_BITS        0x00006000u /* bits 13..14 */
#define MXCSR_FTZ_BIT        0x00008000u /* bit 15 */

/* x87 tag encoding (full 2-bit FTW) */
#define X87_TAG_VALID        0u
#define X87_TAG_ZERO         1u
#define X87_TAG_SPECIAL      2u
#define X87_TAG_EMPTY        3u

/* XCR0 component bits */
#define XCR0_BIT_X87         0u
#define XCR0_BIT_SSE         1u
#define XCR0_BIT_AVX         2u
#define XCR0_BIT_BNDREGS     3u
#define XCR0_BIT_BNDCSR      4u
#define XCR0_BIT_OPMASK      5u
#define XCR0_BIT_ZMM_HI256   6u
#define XCR0_BIT_HI16_ZMM    7u
#define XCR0_BIT_PKRU        9u

/* Validation error bits for xsave_hdr_validate */
#define XHDR_ERR_RESERVED    0x01u
#define XHDR_ERR_XCOMP_STD   0x02u
#define XHDR_ERR_XSTATE_XCR0 0x04u
#define XHDR_ERR_XCOMP_XCR0  0x08u
#define XHDR_ERR_XSTATE_COMP 0x10u

/* Scratch buffer capacity (4 KiB holds full XSAVE area with AVX-512 + PKRU) */
#define XS_SCRATCH_CAP       4096u

/* ---- Static state (avoids 64 KiB wasm32 stack limit) ---- */

static uint8_t g_scratch[XS_SCRATCH_CAP];

typedef struct {
    uint16_t fcw;
    uint16_t fsw;
    uint8_t  ftw_abridged;
    uint16_t fop;
    uint32_t fip_lo;
    uint32_t fip_hi;
    uint16_t fcs;
    uint32_t fdp_lo;
    uint32_t fdp_hi;
    uint16_t fds;
    uint32_t mxcsr;
    uint32_t mxcsr_mask;
    uint8_t  st[FX_ST_COUNT][FX_ST_DATA_BYTES];
    uint8_t  xmm[FX_XMM_COUNT][FX_XMM_STRIDE];
} FxState;

static FxState g_fx;

typedef struct {
    uint32_t xstate_lo;
    uint32_t xstate_hi;
    uint32_t xcomp_lo;
    uint32_t xcomp_hi;
    uint32_t reserved_zero;
} XsaveHeader;

static XsaveHeader g_hdr;

/* ---- Volatile memory and little-endian helpers ---- */

INTERNAL void xs_memzero(void *dst, size_t n) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL uint16_t xs_rd16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL uint32_t xs_rd32(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

INTERNAL void xs_wr16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

INTERNAL void xs_wr32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* ---- Version and scratch buffer helpers ---- */

WASM_EXPORT uint32_t xs_version(void) {
    return XS_VERSION;
}

WASM_EXPORT uint32_t xs_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t xs_scratch_cap(void) {
    return XS_SCRATCH_CAP;
}

WASM_EXPORT void xs_scratch_clear(void) {
    xs_memzero(&g_scratch[0], XS_SCRATCH_CAP);
}

WASM_EXPORT uint32_t xs_scratch_rd8(uint32_t off) {
    if (off >= XS_SCRATCH_CAP) {
        return 0u;
    }
    return (uint32_t)g_scratch[off];
}

WASM_EXPORT uint32_t xs_scratch_rd16(uint32_t off) {
    if (off + 2u > XS_SCRATCH_CAP) {
        return 0u;
    }
    return (uint32_t)xs_rd16(&g_scratch[off]);
}

WASM_EXPORT uint32_t xs_scratch_rd32(uint32_t off) {
    if (off + 4u > XS_SCRATCH_CAP) {
        return 0u;
    }
    return xs_rd32(&g_scratch[off]);
}

WASM_EXPORT void xs_scratch_wr8(uint32_t off, uint8_t val) {
    if (off < XS_SCRATCH_CAP) {
        g_scratch[off] = val;
    }
}

WASM_EXPORT void xs_scratch_wr16(uint32_t off, uint32_t val) {
    if (off + 2u <= XS_SCRATCH_CAP) {
        xs_wr16(&g_scratch[off], (uint16_t)(val & 0xFFFFu));
    }
}

WASM_EXPORT void xs_scratch_wr32(uint32_t off, uint32_t val) {
    if (off + 4u <= XS_SCRATCH_CAP) {
        xs_wr32(&g_scratch[off], val);
    }
}

/* ---- FXSAVE state accessors ---- */

WASM_EXPORT void fx_state_reset(void) {
    uint32_t r;
    g_fx.fcw = 0u;
    g_fx.fsw = 0u;
    g_fx.ftw_abridged = 0u;
    g_fx.fop = 0u;
    g_fx.fip_lo = 0u;
    g_fx.fip_hi = 0u;
    g_fx.fcs = 0u;
    g_fx.fdp_lo = 0u;
    g_fx.fdp_hi = 0u;
    g_fx.fds = 0u;
    g_fx.mxcsr = 0u;
    g_fx.mxcsr_mask = 0u;
    for (r = 0u; r < FX_ST_COUNT; r++) {
        xs_memzero(&g_fx.st[r][0], FX_ST_DATA_BYTES);
    }
    for (r = 0u; r < FX_XMM_COUNT; r++) {
        xs_memzero(&g_fx.xmm[r][0], FX_XMM_STRIDE);
    }
}

WASM_EXPORT void fx_state_init_default(void) {
    fx_state_reset();
    g_fx.fcw = FX_INIT_FCW;
    g_fx.mxcsr = FX_INIT_MXCSR;
    g_fx.mxcsr_mask = FX_FULL_MXCSR_MASK;
}

WASM_EXPORT void fx_set_fcw(uint32_t v) { g_fx.fcw = (uint16_t)(v & 0xFFFFu); }
WASM_EXPORT uint32_t fx_get_fcw(void) { return (uint32_t)g_fx.fcw; }

WASM_EXPORT void fx_set_fsw(uint32_t v) { g_fx.fsw = (uint16_t)(v & 0xFFFFu); }
WASM_EXPORT uint32_t fx_get_fsw(void) { return (uint32_t)g_fx.fsw; }

WASM_EXPORT void fx_set_ftw_abridged(uint8_t v) { g_fx.ftw_abridged = v; }
WASM_EXPORT uint32_t fx_get_ftw_abridged(void) { return (uint32_t)g_fx.ftw_abridged; }

WASM_EXPORT void fx_set_fop(uint32_t v) { g_fx.fop = (uint16_t)(v & 0x07FFu); }
WASM_EXPORT uint32_t fx_get_fop(void) { return (uint32_t)g_fx.fop; }

WASM_EXPORT void fx_set_fip(uint32_t lo, uint32_t hi) { g_fx.fip_lo = lo; g_fx.fip_hi = hi; }
WASM_EXPORT uint32_t fx_get_fip_lo(void) { return g_fx.fip_lo; }
WASM_EXPORT uint32_t fx_get_fip_hi(void) { return g_fx.fip_hi; }

WASM_EXPORT void fx_set_fcs(uint32_t v) { g_fx.fcs = (uint16_t)(v & 0xFFFFu); }
WASM_EXPORT uint32_t fx_get_fcs(void) { return (uint32_t)g_fx.fcs; }

WASM_EXPORT void fx_set_fdp(uint32_t lo, uint32_t hi) { g_fx.fdp_lo = lo; g_fx.fdp_hi = hi; }
WASM_EXPORT uint32_t fx_get_fdp_lo(void) { return g_fx.fdp_lo; }
WASM_EXPORT uint32_t fx_get_fdp_hi(void) { return g_fx.fdp_hi; }

WASM_EXPORT void fx_set_fds(uint32_t v) { g_fx.fds = (uint16_t)(v & 0xFFFFu); }
WASM_EXPORT uint32_t fx_get_fds(void) { return (uint32_t)g_fx.fds; }

WASM_EXPORT void fx_set_mxcsr(uint32_t v) { g_fx.mxcsr = v; }
WASM_EXPORT uint32_t fx_get_mxcsr(void) { return g_fx.mxcsr; }

WASM_EXPORT void fx_set_mxcsr_mask(uint32_t v) { g_fx.mxcsr_mask = v; }
WASM_EXPORT uint32_t fx_get_mxcsr_mask(void) { return g_fx.mxcsr_mask; }

WASM_EXPORT void fx_set_st_byte(uint32_t reg, uint32_t byte_idx, uint8_t val) {
    if (reg < FX_ST_COUNT && byte_idx < FX_ST_DATA_BYTES) {
        g_fx.st[reg][byte_idx] = val;
    }
}

WASM_EXPORT uint32_t fx_get_st_byte(uint32_t reg, uint32_t byte_idx) {
    if (reg < FX_ST_COUNT && byte_idx < FX_ST_DATA_BYTES) {
        return (uint32_t)g_fx.st[reg][byte_idx];
    }
    return 0u;
}

WASM_EXPORT void fx_set_xmm_byte(uint32_t reg, uint32_t byte_idx, uint8_t val) {
    if (reg < FX_XMM_COUNT && byte_idx < FX_XMM_STRIDE) {
        g_fx.xmm[reg][byte_idx] = val;
    }
}

WASM_EXPORT uint32_t fx_get_xmm_byte(uint32_t reg, uint32_t byte_idx) {
    if (reg < FX_XMM_COUNT && byte_idx < FX_XMM_STRIDE) {
        return (uint32_t)g_fx.xmm[reg][byte_idx];
    }
    return 0u;
}

WASM_EXPORT void fx_set_xmm_u32(uint32_t reg, uint32_t lane, uint32_t val) {
    if (reg < FX_XMM_COUNT && lane < 4u) {
        xs_wr32(&g_fx.xmm[reg][lane * 4u], val);
    }
}

WASM_EXPORT uint32_t fx_get_xmm_u32(uint32_t reg, uint32_t lane) {
    if (reg < FX_XMM_COUNT && lane < 4u) {
        return xs_rd32(&g_fx.xmm[reg][lane * 4u]);
    }
    return 0u;
}

/* ---- 512-byte FXSAVE / FXRSTOR encode and decode ---- */

INTERNAL void fxsave_encode_internal(uint8_t *out, uint32_t is_64bit) {
    uint32_t r;
    uint32_t b;
    uint32_t base;

    xs_memzero(out, FXSAVE_SIZE);
    xs_wr16(&out[FX_OFF_FCW], g_fx.fcw);
    xs_wr16(&out[FX_OFF_FSW], g_fx.fsw);
    out[FX_OFF_FTW] = g_fx.ftw_abridged;
    out[FX_OFF_FTW + 1u] = 0u;
    xs_wr16(&out[FX_OFF_FOP], (uint16_t)(g_fx.fop & 0x07FFu));

    if (is_64bit != 0u) {
        xs_wr32(&out[FX_OFF_FIP], g_fx.fip_lo);
        xs_wr32(&out[FX_OFF_FIP + 4u], g_fx.fip_hi);
        xs_wr32(&out[FX_OFF_FDP], g_fx.fdp_lo);
        xs_wr32(&out[FX_OFF_FDP + 4u], g_fx.fdp_hi);
    } else {
        xs_wr32(&out[FX_OFF_FIP], g_fx.fip_lo);
        xs_wr16(&out[FX_OFF_FCS], g_fx.fcs);
        xs_wr16(&out[FX_OFF_FCS + 2u], 0u);
        xs_wr32(&out[FX_OFF_FDP], g_fx.fdp_lo);
        xs_wr16(&out[FX_OFF_FDS], g_fx.fds);
        xs_wr16(&out[FX_OFF_FDS + 2u], 0u);
    }

    xs_wr32(&out[FX_OFF_MXCSR], g_fx.mxcsr);
    xs_wr32(&out[FX_OFF_MXCSR_MASK], g_fx.mxcsr_mask);

    for (r = 0u; r < FX_ST_COUNT; r++) {
        base = FX_OFF_ST0 + r * FX_ST_STRIDE;
        for (b = 0u; b < FX_ST_DATA_BYTES; b++) {
            out[base + b] = g_fx.st[r][b];
        }
        /* Bytes 10..15 remain zero (reserved) */
    }

    for (r = 0u; r < FX_XMM_COUNT; r++) {
        base = FX_OFF_XMM0 + r * FX_XMM_STRIDE;
        for (b = 0u; b < FX_XMM_STRIDE; b++) {
            out[base + b] = g_fx.xmm[r][b];
        }
    }
}

INTERNAL void fxsave_decode_internal(const uint8_t *in, uint32_t is_64bit) {
    uint32_t r;
    uint32_t b;
    uint32_t base;

    g_fx.fcw = xs_rd16(&in[FX_OFF_FCW]);
    g_fx.fsw = xs_rd16(&in[FX_OFF_FSW]);
    g_fx.ftw_abridged = in[FX_OFF_FTW];
    g_fx.fop = (uint16_t)(xs_rd16(&in[FX_OFF_FOP]) & 0x07FFu);

    if (is_64bit != 0u) {
        g_fx.fip_lo = xs_rd32(&in[FX_OFF_FIP]);
        g_fx.fip_hi = xs_rd32(&in[FX_OFF_FIP + 4u]);
        g_fx.fcs = 0u;
        g_fx.fdp_lo = xs_rd32(&in[FX_OFF_FDP]);
        g_fx.fdp_hi = xs_rd32(&in[FX_OFF_FDP + 4u]);
        g_fx.fds = 0u;
    } else {
        g_fx.fip_lo = xs_rd32(&in[FX_OFF_FIP]);
        g_fx.fip_hi = 0u;
        g_fx.fcs = xs_rd16(&in[FX_OFF_FCS]);
        g_fx.fdp_lo = xs_rd32(&in[FX_OFF_FDP]);
        g_fx.fdp_hi = 0u;
        g_fx.fds = xs_rd16(&in[FX_OFF_FDS]);
    }

    g_fx.mxcsr = xs_rd32(&in[FX_OFF_MXCSR]);
    g_fx.mxcsr_mask = xs_rd32(&in[FX_OFF_MXCSR_MASK]);

    for (r = 0u; r < FX_ST_COUNT; r++) {
        base = FX_OFF_ST0 + r * FX_ST_STRIDE;
        for (b = 0u; b < FX_ST_DATA_BYTES; b++) {
            g_fx.st[r][b] = in[base + b];
        }
    }

    for (r = 0u; r < FX_XMM_COUNT; r++) {
        base = FX_OFF_XMM0 + r * FX_XMM_STRIDE;
        for (b = 0u; b < FX_XMM_STRIDE; b++) {
            g_fx.xmm[r][b] = in[base + b];
        }
    }
}

WASM_EXPORT uint32_t fxsave_encode(uint8_t *out, uint32_t out_len, uint32_t is_64bit) {
    if (out == NULL || out_len < FXSAVE_SIZE) {
        return 0u;
    }
    fxsave_encode_internal(out, is_64bit);
    return FXSAVE_SIZE;
}

WASM_EXPORT uint32_t fxsave_decode(const uint8_t *in, uint32_t in_len, uint32_t is_64bit) {
    if (in == NULL || in_len < FXSAVE_SIZE) {
        return 0u;
    }
    fxsave_decode_internal(in, is_64bit);
    return 1u;
}

WASM_EXPORT uint32_t fxsave_encode_scratch(uint32_t is_64bit) {
    fxsave_encode_internal(&g_scratch[0], is_64bit);
    return FXSAVE_SIZE;
}

WASM_EXPORT uint32_t fxsave_decode_scratch(uint32_t is_64bit) {
    fxsave_decode_internal(&g_scratch[0], is_64bit);
    return 1u;
}

WASM_EXPORT uint32_t fxsave_validate_st_reserved(const uint8_t *in, uint32_t in_len) {
    uint32_t r;
    uint32_t b;
    uint32_t base;

    if (in == NULL || in_len < FXSAVE_SIZE) {
        return 0u;
    }
    for (r = 0u; r < FX_ST_COUNT; r++) {
        base = FX_OFF_ST0 + r * FX_ST_STRIDE;
        for (b = FX_ST_DATA_BYTES; b < FX_ST_STRIDE; b++) {
            if (in[base + b] != 0u) {
                return 0u;
            }
        }
    }
    return 1u;
}

/* ---- x87 FTW full (16-bit) <-> abridged (8-bit) conversion ---- */

WASM_EXPORT uint32_t x87_ftw_full_to_abridged(uint32_t full_ftw) {
    uint32_t i;
    uint32_t abridged = 0u;
    for (i = 0u; i < FX_ST_COUNT; i++) {
        uint32_t tag = (full_ftw >> (i * 2u)) & 0x3u;
        if (tag != X87_TAG_EMPTY) {
            abridged |= (1u << i);
        }
    }
    return abridged;
}

WASM_EXPORT uint32_t x87_ftw_abridged_to_full(uint32_t abridged_ftw) {
    uint32_t i;
    uint32_t full = 0u;
    for (i = 0u; i < FX_ST_COUNT; i++) {
        uint32_t tag = ((abridged_ftw & (1u << i)) != 0u) ? X87_TAG_VALID : X87_TAG_EMPTY;
        full |= (tag << (i * 2u));
    }
    return full;
}

INTERNAL uint32_t x87_classify_st80(const uint8_t *st10) {
    uint32_t sig_lo = xs_rd32(&st10[0]);
    uint32_t sig_hi = xs_rd32(&st10[4]);
    uint32_t exp = (uint32_t)(xs_rd16(&st10[8]) & 0x7FFFu);

    if (exp == 0u) {
        if (sig_lo == 0u && sig_hi == 0u) {
            return X87_TAG_ZERO;
        }
        return X87_TAG_SPECIAL; /* denormal or pseudo-denormal */
    }
    if (exp == 0x7FFFu) {
        return X87_TAG_SPECIAL; /* infinity or NaN */
    }
    if ((sig_hi & 0x80000000u) == 0u) {
        return X87_TAG_SPECIAL; /* unnormal (unsupported format) */
    }
    return X87_TAG_VALID;
}

WASM_EXPORT uint32_t x87_ftw_abridged_to_full_from_regs(uint32_t abridged_ftw, const uint8_t *st_area, uint32_t st_area_len) {
    uint32_t i;
    uint32_t full = 0u;
    if (st_area == NULL || st_area_len < FX_ST_COUNT * FX_ST_STRIDE) {
        return x87_ftw_abridged_to_full(abridged_ftw);
    }
    for (i = 0u; i < FX_ST_COUNT; i++) {
        uint32_t tag;
        if ((abridged_ftw & (1u << i)) == 0u) {
            tag = X87_TAG_EMPTY;
        } else {
            tag = x87_classify_st80(&st_area[i * FX_ST_STRIDE]);
        }
        full |= (tag << (i * 2u));
    }
    return full;
}

WASM_EXPORT uint32_t x87_ftw_abridged_to_full_from_state(uint32_t abridged_ftw) {
    uint32_t i;
    uint32_t full = 0u;
    for (i = 0u; i < FX_ST_COUNT; i++) {
        uint32_t tag;
        if ((abridged_ftw & (1u << i)) == 0u) {
            tag = X87_TAG_EMPTY;
        } else {
            tag = x87_classify_st80(&g_fx.st[i][0]);
        }
        full |= (tag << (i * 2u));
    }
    return full;
}

/* ---- MXCSR bitfield pack/unpack and validation ---- */

WASM_EXPORT uint32_t mxcsr_pack(uint32_t exc_flags, uint32_t daz, uint32_t exc_masks, uint32_t rc, uint32_t ftz) {
    uint32_t v = 0u;
    v |= (exc_flags & 0x3Fu);
    if (daz != 0u) {
        v |= MXCSR_DAZ_BIT;
    }
    v |= ((exc_masks & 0x3Fu) << MXCSR_MASK_SHIFT);
    v |= ((rc & 0x3u) << MXCSR_RC_SHIFT);
    if (ftz != 0u) {
        v |= MXCSR_FTZ_BIT;
    }
    return v;
}

WASM_EXPORT uint32_t mxcsr_get_exceptions(uint32_t mxcsr) {
    return mxcsr & MXCSR_EXC_MASK;
}

WASM_EXPORT uint32_t mxcsr_get_daz(uint32_t mxcsr) {
    return (mxcsr & MXCSR_DAZ_BIT) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t mxcsr_get_masks(uint32_t mxcsr) {
    return (mxcsr & MXCSR_MASK_BITS) >> MXCSR_MASK_SHIFT;
}

WASM_EXPORT uint32_t mxcsr_get_rc(uint32_t mxcsr) {
    return (mxcsr & MXCSR_RC_BITS) >> MXCSR_RC_SHIFT;
}

WASM_EXPORT uint32_t mxcsr_get_ftz(uint32_t mxcsr) {
    return (mxcsr & MXCSR_FTZ_BIT) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t mxcsr_effective_mask(uint32_t mxcsr_mask) {
    /* Intel SDM Vol. 1 10.5.1.1: zero MXCSR_MASK implies default 0x0000FFBF */
    return (mxcsr_mask != 0u) ? mxcsr_mask : FX_DEFAULT_MXCSR_MASK;
}

WASM_EXPORT uint32_t mxcsr_check_daz_supported(uint32_t mxcsr_mask) {
    return (mxcsr_effective_mask(mxcsr_mask) & MXCSR_DAZ_BIT) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t mxcsr_validate(uint32_t mxcsr, uint32_t mxcsr_mask) {
    uint32_t eff = mxcsr_effective_mask(mxcsr_mask);
    return ((mxcsr & ~eff) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t mxcsr_sanitize(uint32_t mxcsr, uint32_t mxcsr_mask) {
    return mxcsr & mxcsr_effective_mask(mxcsr_mask);
}

/* ---- 64-byte XSAVE header codec and validation ---- */

WASM_EXPORT uint32_t xsave_hdr_encode(uint8_t *hdr_out, uint32_t hdr_len,
                                      uint32_t xstate_lo, uint32_t xstate_hi,
                                      uint32_t xcomp_lo, uint32_t xcomp_hi) {
    if (hdr_out == NULL || hdr_len < XSAVE_HDR_SIZE) {
        return 0u;
    }
    xs_memzero(hdr_out, XSAVE_HDR_SIZE);
    xs_wr32(&hdr_out[XHDR_OFF_XSTATE_LO], xstate_lo);
    xs_wr32(&hdr_out[XHDR_OFF_XSTATE_HI], xstate_hi);
    xs_wr32(&hdr_out[XHDR_OFF_XCOMP_LO], xcomp_lo);
    xs_wr32(&hdr_out[XHDR_OFF_XCOMP_HI], xcomp_hi);
    return XSAVE_HDR_SIZE;
}

WASM_EXPORT uint32_t xsave_hdr_encode_scratch(uint32_t xstate_lo, uint32_t xstate_hi,
                                              uint32_t xcomp_lo, uint32_t xcomp_hi) {
    return xsave_hdr_encode(&g_scratch[XSAVE_HDR_OFFSET], XSAVE_HDR_SIZE,
                            xstate_lo, xstate_hi, xcomp_lo, xcomp_hi);
}

WASM_EXPORT uint32_t xsave_hdr_validate_reserved(const uint8_t *hdr_in, uint32_t hdr_len) {
    uint32_t i;
    if (hdr_in == NULL || hdr_len < XSAVE_HDR_SIZE) {
        return 0u;
    }
    for (i = XHDR_OFF_RESERVED; i < XSAVE_HDR_SIZE; i++) {
        if (hdr_in[i] != 0u) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t xsave_hdr_decode(const uint8_t *hdr_in, uint32_t hdr_len) {
    if (hdr_in == NULL || hdr_len < XSAVE_HDR_SIZE) {
        return 0u;
    }
    g_hdr.xstate_lo = xs_rd32(&hdr_in[XHDR_OFF_XSTATE_LO]);
    g_hdr.xstate_hi = xs_rd32(&hdr_in[XHDR_OFF_XSTATE_HI]);
    g_hdr.xcomp_lo = xs_rd32(&hdr_in[XHDR_OFF_XCOMP_LO]);
    g_hdr.xcomp_hi = xs_rd32(&hdr_in[XHDR_OFF_XCOMP_HI]);
    g_hdr.reserved_zero = xsave_hdr_validate_reserved(hdr_in, hdr_len);
    return 1u;
}

WASM_EXPORT uint32_t xsave_hdr_decode_scratch(void) {
    return xsave_hdr_decode(&g_scratch[XSAVE_HDR_OFFSET], XSAVE_HDR_SIZE);
}

WASM_EXPORT uint32_t xsave_hdr_get_xstate_lo(void) { return g_hdr.xstate_lo; }
WASM_EXPORT uint32_t xsave_hdr_get_xstate_hi(void) { return g_hdr.xstate_hi; }
WASM_EXPORT uint32_t xsave_hdr_get_xcomp_lo(void)  { return g_hdr.xcomp_lo; }
WASM_EXPORT uint32_t xsave_hdr_get_xcomp_hi(void)  { return g_hdr.xcomp_hi; }
WASM_EXPORT uint32_t xsave_hdr_is_compacted(void)  {
    return (g_hdr.xcomp_hi & XCOMP_COMPACTED_HI) != 0u ? 1u : 0u;
}
WASM_EXPORT uint32_t xsave_hdr_is_reserved_zero(void) { return g_hdr.reserved_zero; }

WASM_EXPORT uint32_t xsave_hdr_validate(const uint8_t *hdr_in, uint32_t hdr_len,
                                        uint32_t xcr0_lo, uint32_t xcr0_hi) {
    uint32_t errs = 0u;
    uint32_t xstate_lo;
    uint32_t xstate_hi;
    uint32_t xcomp_lo;
    uint32_t xcomp_hi;
    uint32_t xcomp_hi_nomode;

    if (hdr_in == NULL || hdr_len < XSAVE_HDR_SIZE) {
        return XHDR_ERR_RESERVED;
    }

    xstate_lo = xs_rd32(&hdr_in[XHDR_OFF_XSTATE_LO]);
    xstate_hi = xs_rd32(&hdr_in[XHDR_OFF_XSTATE_HI]);
    xcomp_lo = xs_rd32(&hdr_in[XHDR_OFF_XCOMP_LO]);
    xcomp_hi = xs_rd32(&hdr_in[XHDR_OFF_XCOMP_HI]);

    if (xsave_hdr_validate_reserved(hdr_in, hdr_len) == 0u) {
        errs |= XHDR_ERR_RESERVED;
    }

    if ((xcomp_hi & XCOMP_COMPACTED_HI) == 0u) {
        /* Standard format: XCOMP_BV must be completely zero */
        if (xcomp_lo != 0u || xcomp_hi != 0u) {
            errs |= XHDR_ERR_XCOMP_STD;
        }
        if (((xstate_lo & ~xcr0_lo) != 0u) || ((xstate_hi & ~xcr0_hi) != 0u)) {
            errs |= XHDR_ERR_XSTATE_XCR0;
        }
    } else {
        /* Compacted format: XCOMP_BV[62:0] <= XCR0, XSTATE_BV <= XCOMP_BV[62:0] */
        xcomp_hi_nomode = xcomp_hi & ~XCOMP_COMPACTED_HI;
        if (((xcomp_lo & ~xcr0_lo) != 0u) || ((xcomp_hi_nomode & ~xcr0_hi) != 0u)) {
            errs |= XHDR_ERR_XCOMP_XCR0;
        }
        if (((xstate_lo & ~xcomp_lo) != 0u) || ((xstate_hi & ~xcomp_hi_nomode) != 0u)) {
            errs |= XHDR_ERR_XSTATE_COMP;
        }
    }

    return errs;
}

WASM_EXPORT uint32_t xsave_hdr_validate_scratch(uint32_t xcr0_lo, uint32_t xcr0_hi) {
    return xsave_hdr_validate(&g_scratch[XSAVE_HDR_OFFSET], XSAVE_HDR_SIZE, xcr0_lo, xcr0_hi);
}

/* ---- Standard and compacted XSAVE component offset/size calculator ---- */

WASM_EXPORT uint32_t xsave_component_size(uint32_t bit) {
    switch (bit) {
        case XCR0_BIT_X87:       return 160u;
        case XCR0_BIT_SSE:       return 256u;
        case XCR0_BIT_AVX:       return 256u;  /* YMM_Hi128 */
        case XCR0_BIT_BNDREGS:   return 64u;
        case XCR0_BIT_BNDCSR:    return 64u;
        case XCR0_BIT_OPMASK:    return 64u;
        case XCR0_BIT_ZMM_HI256: return 512u;
        case XCR0_BIT_HI16_ZMM:  return 1024u;
        case XCR0_BIT_PKRU:      return 8u;
        default:                 return 0u;
    }
}

WASM_EXPORT uint32_t xsave_component_is_supported(uint32_t bit) {
    return xsave_component_size(bit) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t xsave_standard_offset(uint32_t bit) {
    switch (bit) {
        case XCR0_BIT_X87:       return 0x000u; /* 0 */
        case XCR0_BIT_SSE:       return 0x0A0u; /* 160 */
        case XCR0_BIT_AVX:       return 0x240u; /* 576 */
        case XCR0_BIT_BNDREGS:   return 0x3C0u; /* 960 */
        case XCR0_BIT_BNDCSR:    return 0x400u; /* 1024 */
        case XCR0_BIT_OPMASK:    return 0x440u; /* 1088 */
        case XCR0_BIT_ZMM_HI256: return 0x480u; /* 1152 */
        case XCR0_BIT_HI16_ZMM:  return 0x680u; /* 1664 */
        case XCR0_BIT_PKRU:      return 0xA80u; /* 2688 */
        default:                 return 0xFFFFFFFFu;
    }
}

WASM_EXPORT uint32_t xsave_compacted_offset(uint32_t bit, uint32_t xcomp_lo, uint32_t align_mask_lo) {
    uint32_t i;
    uint32_t off;
    uint32_t sz;

    if (bit == XCR0_BIT_X87) {
        return 0x000u;
    }
    if (bit == XCR0_BIT_SSE) {
        return 0x0A0u;
    }
    if (bit >= 32u || xsave_component_size(bit) == 0u) {
        return 0xFFFFFFFFu;
    }
    if ((xcomp_lo & (1u << bit)) == 0u) {
        return 0xFFFFFFFFu;
    }

    off = XSAVE_EXT_OFFSET;
    for (i = 2u; i < 32u; i++) {
        if ((xcomp_lo & (1u << i)) == 0u) {
            continue;
        }
        sz = xsave_component_size(i);
        if (sz == 0u) {
            continue;
        }
        if ((align_mask_lo & (1u << i)) != 0u) {
            off = (off + 63u) & ~63u;
        }
        if (i == bit) {
            return off;
        }
        off += sz;
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t xsave_component_offset(uint32_t bit, uint32_t xcomp_lo, uint32_t xcomp_hi, uint32_t align_mask_lo) {
    if ((xcomp_hi & XCOMP_COMPACTED_HI) != 0u) {
        return xsave_compacted_offset(bit, xcomp_lo, align_mask_lo);
    }
    return xsave_standard_offset(bit);
}

WASM_EXPORT uint32_t xsave_total_size(uint32_t xcr0_lo, uint32_t xcr0_hi, uint32_t compacted, uint32_t align_mask_lo) {
    uint32_t i;
    uint32_t total = XSAVE_EXT_OFFSET;
    uint32_t sz;
    uint32_t off;
    (void)xcr0_hi;

    if (compacted != 0u) {
        for (i = 2u; i < 32u; i++) {
            if ((xcr0_lo & (1u << i)) == 0u) {
                continue;
            }
            sz = xsave_component_size(i);
            if (sz == 0u) {
                continue;
            }
            if ((align_mask_lo & (1u << i)) != 0u) {
                total = (total + 63u) & ~63u;
            }
            total += sz;
        }
        return total;
    }

    for (i = 2u; i < 32u; i++) {
        if ((xcr0_lo & (1u << i)) == 0u) {
            continue;
        }
        sz = xsave_component_size(i);
        off = xsave_standard_offset(i);
        if (sz != 0u && off != 0xFFFFFFFFu) {
            if (off + sz > total) {
                total = off + sz;
            }
        }
    }
    return total;
}

/* ---- XSAVE init-state check helpers ---- */

WASM_EXPORT uint32_t xsave_component_is_init(uint32_t bit, uint32_t xstate_lo, uint32_t xstate_hi) {
    if (bit < 32u) {
        return ((xstate_lo & (1u << bit)) == 0u) ? 1u : 0u;
    }
    if (bit < 64u) {
        return ((xstate_hi & (1u << (bit - 32u))) == 0u) ? 1u : 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t xsave_component_is_present(uint32_t bit, uint32_t xcomp_lo, uint32_t xcomp_hi) {
    if ((xcomp_hi & XCOMP_COMPACTED_HI) != 0u) {
        if (bit < 32u) {
            return ((xcomp_lo & (1u << bit)) != 0u) ? 1u : 0u;
        }
        if (bit < 63u) {
            return ((xcomp_hi & (1u << (bit - 32u))) != 0u) ? 1u : 0u;
        }
        return 0u;
    }
    return xsave_component_is_supported(bit);
}

WASM_EXPORT uint32_t xsave_is_all_init(uint32_t mask_lo, uint32_t mask_hi,
                                       uint32_t xstate_lo, uint32_t xstate_hi) {
    return (((xstate_lo & mask_lo) == 0u) && ((xstate_hi & mask_hi) == 0u)) ? 1u : 0u;
}

WASM_EXPORT uint32_t xsave_init_mask_lo(uint32_t mask_lo, uint32_t xstate_lo) {
    return mask_lo & ~xstate_lo;
}

WASM_EXPORT uint32_t xsave_modified_mask_lo(uint32_t mask_lo, uint32_t xstate_lo) {
    return mask_lo & xstate_lo;
}

/*
 * Returns XRSTOR action for a component bit:
 *   0 = not present (init)
 *   1 = present, XSTATE_BV bit is 0 (init)
 *   2 = present, XSTATE_BV bit is 1 (restore from state area)
 */
WASM_EXPORT uint32_t xsave_restore_action(uint32_t bit,
                                          uint32_t xstate_lo, uint32_t xstate_hi,
                                          uint32_t xcomp_lo, uint32_t xcomp_hi) {
    if (xsave_component_is_present(bit, xcomp_lo, xcomp_hi) == 0u) {
        return 0u;
    }
    if (xsave_component_is_init(bit, xstate_lo, xstate_hi) != 0u) {
        return 1u;
    }
    return 2u;
}

WASM_EXPORT uint32_t xsave_write_init_legacy(uint8_t *out, uint32_t out_len, uint32_t req_mask_lo) {
    if (out == NULL || out_len < FXSAVE_SIZE) {
        return 0u;
    }
    if ((req_mask_lo & (1u << XCR0_BIT_X87)) != 0u) {
        xs_wr16(&out[FX_OFF_FCW], FX_INIT_FCW);
        xs_wr16(&out[FX_OFF_FSW], 0u);
        out[FX_OFF_FTW] = 0u;
        out[FX_OFF_FTW + 1u] = 0u;
        xs_wr16(&out[FX_OFF_FOP], 0u);
        xs_memzero(&out[FX_OFF_FIP], 16u);
        xs_memzero(&out[FX_OFF_ST0], FX_ST_COUNT * FX_ST_STRIDE);
    }
    if ((req_mask_lo & (1u << XCR0_BIT_SSE)) != 0u) {
        xs_wr32(&out[FX_OFF_MXCSR], FX_INIT_MXCSR);
        xs_memzero(&out[FX_OFF_XMM0], FX_XMM_COUNT * FX_XMM_STRIDE);
    }
    return 1u;
}
