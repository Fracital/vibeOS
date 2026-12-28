/*
 * Standalone freestanding wasm32 x86 / x86-64 prefix, REX, opcode,
 * ModR/M, SIB, displacement, immediate, and instruction-length decoder.
 *
 * Specifications & origins:
 *   - Intel 64 and IA-32 Architectures Software Developer's Manual, Vol. 2:
 *       Section 2.1   Instruction Format (legacy prefixes, opcode, ModR/M,
 *                     SIB, displacement, immediate)
 *       Section 2.1.5 Addressing-Mode Encoding of ModR/M and SIB Bytes
 *                     (Tables 2-1, 2-2, 2-3)
 *       Section 2.2.1 REX Prefixes (0x40..0x4F: W/R/X/B fields)
 *       Section 2.2.1.6 RIP-Relative Addressing
 *       Section 2.3.11 Maximum Instruction Length (15 bytes)
 *       Appendix A    Opcode Maps (1-byte, 0x0F, 0x0F 0x38, 0x0F 0x3A)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;
typedef int64_t  INT64;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module version & static buffers ---- */

#define X86_MODRM_VERSION       0x00010000u
#define X86_MAX_INSN_LEN        15u
#define X86_DECODED_SIZE        64u
#define X86_PREFIX_INFO_SIZE    16u
#define X86_MODRM_INFO_SIZE     24u
#define X86_INPUT_CAP           4096u
#define X86_OUTPUT_CAP          4096u

static BYTE g_x86_in[X86_INPUT_CAP];
static BYTE g_x86_out[X86_OUTPUT_CAP];

/* ---- Error codes ---- */

#define X86_OK                  0
#define X86_ERR_NULL            (-1)
#define X86_ERR_BAD_MODE        (-2)
#define X86_ERR_TRUNCATED       (-3)
#define X86_ERR_TOO_LONG        (-4)
#define X86_ERR_INVALID_OPCODE  (-5)
#define X86_ERR_BAD_PARAM       (-6)

/* ---- Decoded instruction flags (offset 3) ---- */

#define X86_FL_HAS_REX          (1u << 0)
#define X86_FL_HAS_MODRM        (1u << 1)
#define X86_FL_HAS_SIB          (1u << 2)
#define X86_FL_HAS_DISP         (1u << 3)
#define X86_FL_HAS_IMM          (1u << 4)
#define X86_FL_IS_RIP_REL       (1u << 5)
#define X86_FL_HAS_LOCK         (1u << 6)
#define X86_FL_HAS_REP          (1u << 7)

/* ---- Legacy prefix flags (offset 4) ---- */

#define X86_PFX_LOCK            (1u << 0)
#define X86_PFX_REPNE           (1u << 1)
#define X86_PFX_REPE            (1u << 2)
#define X86_PFX_OPSIZE          (1u << 3)
#define X86_PFX_ADDRSIZE        (1u << 4)
#define X86_PFX_SEG             (1u << 5)

/* ---- Extended flags (offset 56, uint32_t) ---- */

#define X86_EFL_SIB_NO_INDEX    (1u << 0)
#define X86_EFL_SIB_NO_BASE     (1u << 1)
#define X86_EFL_HAS_IMM2        (1u << 2)
#define X86_EFL_IS_MOFFS        (1u << 3)
#define X86_EFL_IS_BRANCH       (1u << 4)
#define X86_EFL_REX_W           (1u << 5)
#define X86_EFL_REX_R           (1u << 6)
#define X86_EFL_REX_X           (1u << 7)
#define X86_EFL_REX_B           (1u << 8)
#define X86_EFL_REX_IGNORED     (1u << 9)

/* ---- Opcode maps (offset 10) ---- */

#define X86_MAP_1BYTE           0u
#define X86_MAP_0F              1u
#define X86_MAP_0F38            2u
#define X86_MAP_0F3A            3u

/* ---- Opcode descriptor flags for compact lookup tables ---- */

#define OP_NONE                 0x00u
#define OP_MODRM                0x01u  /* Instruction has ModR/M byte */
#define OP_IMM8                 0x02u  /* 1-byte immediate */
#define OP_IMM16                0x04u  /* 2-byte immediate */
#define OP_IMMZ                 0x08u  /* op_size==16 ? 2 : 4 bytes */
#define OP_IMMV                 0x10u  /* op_size==16 ? 2 : (op_size==64 ? 8 : 4) */
#define OP_MOFFS                0x20u  /* addr_size bytes (2, 4, or 8) */
#define OP_REL                  0x40u  /* relative branch (with IMM8 or IMMZ) */
#define OP_SPECIAL              0x80u  /* opcode-specific rule */

/* ---- Internal freestanding helpers ---- */

INTERNAL void x86_zero(BYTE *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void x86_store_u32_le(BYTE *dst, DWORD v) {
    dst[0] = (BYTE)(v & 0xFFu);
    dst[1] = (BYTE)((v >> 8) & 0xFFu);
    dst[2] = (BYTE)((v >> 16) & 0xFFu);
    dst[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void x86_store_u64_le(BYTE *dst, QWORD v) {
    dst[0] = (BYTE)(v & 0xFFu);
    dst[1] = (BYTE)((v >> 8) & 0xFFu);
    dst[2] = (BYTE)((v >> 16) & 0xFFu);
    dst[3] = (BYTE)((v >> 24) & 0xFFu);
    dst[4] = (BYTE)((v >> 32) & 0xFFu);
    dst[5] = (BYTE)((v >> 40) & 0xFFu);
    dst[6] = (BYTE)((v >> 48) & 0xFFu);
    dst[7] = (BYTE)((v >> 56) & 0xFFu);
}

INTERNAL QWORD x86_read_unsigned(const BYTE *src, DWORD n) {
    QWORD v = 0u;
    DWORD i;
    for (i = 0; i < n; i++) {
        v |= ((QWORD)src[i]) << (i * 8u);
    }
    return v;
}

INTERNAL INT64 x86_read_signed(const BYTE *src, DWORD n) {
    QWORD v = x86_read_unsigned(src, n);
    if (n == 1u && (v & 0x80u)) {
        v |= 0xFFFFFFFFFFFFFF00ULL;
    } else if (n == 2u && (v & 0x8000u)) {
        v |= 0xFFFFFFFFFFFF0000ULL;
    } else if (n == 4u && (v & 0x80000000ULL)) {
        v |= 0xFFFFFFFF00000000ULL;
    }
    return (INT64)v;
}

/* ---- One-byte opcode map (Intel SDM Vol. 2 Appendix A Table A-2) ---- */

static const BYTE g_op1_flags[256] = {
    /* 0x00..0x07 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IMM8, OP_IMMZ, OP_NONE, OP_NONE,
    /* 0x08..0x0F */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IMM8, OP_IMMZ, OP_NONE, OP_SPECIAL,
    /* 0x10..0x17 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IMM8, OP_IMMZ, OP_NONE, OP_NONE,
    /* 0x18..0x1F */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IMM8, OP_IMMZ, OP_NONE, OP_NONE,
    /* 0x20..0x27 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IMM8, OP_IMMZ, OP_NONE, OP_NONE,
    /* 0x28..0x2F */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IMM8, OP_IMMZ, OP_NONE, OP_NONE,
    /* 0x30..0x37 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IMM8, OP_IMMZ, OP_NONE, OP_NONE,
    /* 0x38..0x3F */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IMM8, OP_IMMZ, OP_NONE, OP_NONE,
    /* 0x40..0x47 */ OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0x48..0x4F */ OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0x50..0x57 */ OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0x58..0x5F */ OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0x60..0x67 */ OP_NONE, OP_NONE, OP_MODRM, OP_MODRM, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0x68..0x6F */ OP_IMMZ, (BYTE)(OP_MODRM | OP_IMMZ), OP_IMM8, (BYTE)(OP_MODRM | OP_IMM8), OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0x70..0x77 */ (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL),
                     (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL),
    /* 0x78..0x7F */ (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL),
                     (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL),
    /* 0x80..0x87 */ (BYTE)(OP_MODRM | OP_IMM8), (BYTE)(OP_MODRM | OP_IMMZ), (BYTE)(OP_MODRM | OP_IMM8), (BYTE)(OP_MODRM | OP_IMM8),
                     OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x88..0x8F */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x90..0x97 */ OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0x98..0x9F */ OP_NONE, OP_NONE, OP_SPECIAL, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0xA0..0xA7 */ OP_MOFFS, OP_MOFFS, OP_MOFFS, OP_MOFFS, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0xA8..0xAF */ OP_IMM8, OP_IMMZ, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0xB0..0xB7 */ OP_IMM8, OP_IMM8, OP_IMM8, OP_IMM8, OP_IMM8, OP_IMM8, OP_IMM8, OP_IMM8,
    /* 0xB8..0xBF */ OP_IMMV, OP_IMMV, OP_IMMV, OP_IMMV, OP_IMMV, OP_IMMV, OP_IMMV, OP_IMMV,
    /* 0xC0..0xC7 */ (BYTE)(OP_MODRM | OP_IMM8), (BYTE)(OP_MODRM | OP_IMM8), OP_IMM16, OP_NONE,
                     OP_MODRM, OP_MODRM, (BYTE)(OP_MODRM | OP_IMM8), (BYTE)(OP_MODRM | OP_IMMZ),
    /* 0xC8..0xCF */ OP_SPECIAL, OP_NONE, OP_IMM16, OP_NONE, OP_NONE, OP_IMM8, OP_NONE, OP_NONE,
    /* 0xD0..0xD7 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IMM8, OP_IMM8, OP_NONE, OP_NONE,
    /* 0xD8..0xDF */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xE0..0xE7 */ (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL), (BYTE)(OP_IMM8 | OP_REL),
                     OP_IMM8, OP_IMM8, OP_IMM8, OP_IMM8,
    /* 0xE8..0xEF */ (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL), OP_SPECIAL, (BYTE)(OP_IMM8 | OP_REL),
                     OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0xF0..0xF7 */ OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
                     (BYTE)(OP_MODRM | OP_SPECIAL), (BYTE)(OP_MODRM | OP_SPECIAL),
    /* 0xF8..0xFF */ OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_MODRM, OP_MODRM
};

/* ---- Two-byte 0x0F opcode map (Intel SDM Vol. 2 Appendix A Table A-3) ---- */

static const BYTE g_op2_flags[256] = {
    /* 0x00..0x07 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0x08..0x0F */ OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_MODRM, OP_NONE, (BYTE)(OP_MODRM | OP_IMM8),
    /* 0x10..0x17 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x18..0x1F */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x20..0x27 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x28..0x2F */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x30..0x37 */ OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0x38..0x3F */ OP_SPECIAL, OP_NONE, OP_SPECIAL, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0x40..0x47 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x48..0x4F */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x50..0x57 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x58..0x5F */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x60..0x67 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x68..0x6F */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x70..0x77 */ (BYTE)(OP_MODRM | OP_IMM8), (BYTE)(OP_MODRM | OP_IMM8), (BYTE)(OP_MODRM | OP_IMM8), (BYTE)(OP_MODRM | OP_IMM8),
                     OP_MODRM, OP_MODRM, OP_MODRM, OP_NONE,
    /* 0x78..0x7F */ OP_MODRM, OP_MODRM, OP_NONE, OP_NONE, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x80..0x87 */ (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL),
                     (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL),
    /* 0x88..0x8F */ (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL),
                     (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL), (BYTE)(OP_IMMZ | OP_REL),
    /* 0x90..0x97 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x98..0x9F */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xA0..0xA7 */ OP_NONE, OP_NONE, OP_NONE, OP_MODRM, (BYTE)(OP_MODRM | OP_IMM8), OP_MODRM, OP_NONE, OP_NONE,
    /* 0xA8..0xAF */ OP_NONE, OP_NONE, OP_NONE, OP_MODRM, (BYTE)(OP_MODRM | OP_IMM8), OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xB0..0xB7 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xB8..0xBF */ OP_MODRM, OP_MODRM, (BYTE)(OP_MODRM | OP_IMM8), OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xC0..0xC7 */ OP_MODRM, OP_MODRM, (BYTE)(OP_MODRM | OP_IMM8), OP_MODRM, (BYTE)(OP_MODRM | OP_IMM8), (BYTE)(OP_MODRM | OP_IMM8), (BYTE)(OP_MODRM | OP_IMM8), OP_MODRM,
    /* 0xC8..0xCF */ OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0xD0..0xD7 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xD8..0xDF */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xE0..0xE7 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xE8..0xEF */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xF0..0xF7 */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xF8..0xFF */ OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_NONE
};

/* ---- Basic field accessors ---- */

WASM_EXPORT DWORD x86_get_version(void) {
    return X86_MODRM_VERSION;
}

WASM_EXPORT void x86_reset(void) {
    x86_zero(g_x86_in, X86_INPUT_CAP);
    x86_zero(g_x86_out, X86_OUTPUT_CAP);
}

WASM_EXPORT BYTE *x86_get_input_buf(void) {
    return g_x86_in;
}

WASM_EXPORT DWORD x86_get_input_cap(void) {
    return X86_INPUT_CAP;
}

WASM_EXPORT BYTE *x86_get_output_buf(void) {
    return g_x86_out;
}

WASM_EXPORT DWORD x86_get_output_cap(void) {
    return X86_OUTPUT_CAP;
}

WASM_EXPORT DWORD x86_is_seg_prefix(BYTE b) {
    return (b == 0x26u || b == 0x2Eu || b == 0x36u ||
            b == 0x3Eu || b == 0x64u || b == 0x65u) ? 1u : 0u;
}

WASM_EXPORT DWORD x86_is_legacy_prefix(BYTE b) {
    return (b == 0xF0u || b == 0xF2u || b == 0xF3u ||
            b == 0x66u || b == 0x67u ||
            x86_is_seg_prefix(b)) ? 1u : 0u;
}

WASM_EXPORT DWORD x86_is_rex_byte(BYTE b) {
    return ((b & 0xF0u) == 0x40u) ? 1u : 0u;
}

WASM_EXPORT BYTE x86_rex_w(BYTE rex) {
    return ((rex & 0xF0u) == 0x40u) ? (BYTE)((rex >> 3) & 1u) : 0u;
}

WASM_EXPORT BYTE x86_rex_r(BYTE rex) {
    return ((rex & 0xF0u) == 0x40u) ? (BYTE)((rex >> 2) & 1u) : 0u;
}

WASM_EXPORT BYTE x86_rex_x(BYTE rex) {
    return ((rex & 0xF0u) == 0x40u) ? (BYTE)((rex >> 1) & 1u) : 0u;
}

WASM_EXPORT BYTE x86_rex_b(BYTE rex) {
    return ((rex & 0xF0u) == 0x40u) ? (BYTE)(rex & 1u) : 0u;
}

WASM_EXPORT BYTE x86_modrm_mod(BYTE modrm) {
    return (BYTE)((modrm >> 6) & 3u);
}

WASM_EXPORT BYTE x86_modrm_reg(BYTE modrm) {
    return (BYTE)((modrm >> 3) & 7u);
}

WASM_EXPORT BYTE x86_modrm_rm(BYTE modrm) {
    return (BYTE)(modrm & 7u);
}

WASM_EXPORT BYTE x86_sib_scale(BYTE sib) {
    return (BYTE)((sib >> 6) & 3u);
}

WASM_EXPORT BYTE x86_sib_index(BYTE sib) {
    return (BYTE)((sib >> 3) & 7u);
}

WASM_EXPORT BYTE x86_sib_base(BYTE sib) {
    return (BYTE)(sib & 7u);
}

WASM_EXPORT BYTE x86_eff_reg(BYTE modrm, BYTE rex) {
    return (BYTE)(x86_modrm_reg(modrm) | (x86_rex_r(rex) << 3));
}

WASM_EXPORT BYTE x86_eff_rm(BYTE modrm, BYTE rex) {
    return (BYTE)(x86_modrm_rm(modrm) | (x86_rex_b(rex) << 3));
}

WASM_EXPORT BYTE x86_eff_index(BYTE sib, BYTE rex) {
    return (BYTE)(x86_sib_index(sib) | (x86_rex_x(rex) << 3));
}

WASM_EXPORT BYTE x86_eff_base(BYTE sib, BYTE rex) {
    return (BYTE)(x86_sib_base(sib) | (x86_rex_b(rex) << 3));
}

WASM_EXPORT DWORD x86_modrm_has_sib(BYTE modrm, DWORD addr_size) {
    BYTE mod = x86_modrm_mod(modrm);
    BYTE rm  = x86_modrm_rm(modrm);
    if (addr_size == 16u || mod == 3u) {
        return 0u;
    }
    return (rm == 4u) ? 1u : 0u;
}

WASM_EXPORT DWORD x86_modrm_is_rip_rel(BYTE modrm, DWORD mode, DWORD addr_size) {
    BYTE mod = x86_modrm_mod(modrm);
    BYTE rm  = x86_modrm_rm(modrm);
    if (mode != 64u) {
        return 0u;
    }
    if (addr_size == 16u) {
        return 0u;
    }
    return (mod == 0u && rm == 5u) ? 1u : 0u;
}

WASM_EXPORT DWORD x86_modrm_disp_size(BYTE modrm, BYTE sib, DWORD addr_size, DWORD has_sib) {
    BYTE mod = x86_modrm_mod(modrm);
    BYTE rm  = x86_modrm_rm(modrm);
    if (mod == 3u) {
        return 0u;
    }
    if (addr_size == 16u) {
        if (mod == 0u && rm == 6u) {
            return 2u;
        }
        if (mod == 1u) {
            return 1u;
        }
        if (mod == 2u) {
            return 2u;
        }
        return 0u;
    }
    if (mod == 1u) {
        return 1u;
    }
    if (mod == 2u) {
        return 4u;
    }
    /* mod == 0 */
    if (has_sib) {
        return (x86_sib_base(sib) == 5u) ? 4u : 0u;
    }
    return (rm == 5u) ? 4u : 0u;
}

/* ---- Internal prefix scanner ---- */

INTERNAL INT32 x86_scan_prefixes_internal(
    const BYTE *code,
    DWORD len,
    DWORD mode,
    DWORD *out_pos,
    BYTE *out_pfx_flags,
    BYTE *out_seg,
    BYTE *out_pfx_len,
    BYTE *out_rex,
    BYTE *out_rex_ignored
) {
    DWORD pos = 0u;
    DWORD max_scan = (len < X86_MAX_INSN_LEN) ? len : X86_MAX_INSN_LEN;
    BYTE pfx_flags = 0u;
    BYTE seg = 0u;
    BYTE pfx_len = 0u;
    BYTE rex = 0u;
    BYTE rex_ignored = 0u;
    BYTE last_rep = 0u;

    while (pos < max_scan) {
        BYTE b = code[pos];
        if (b == 0xF0u) {
            pfx_flags |= X86_PFX_LOCK;
            if (rex != 0u) {
                rex = 0u;
                rex_ignored = 1u;
            }
            pfx_len++;
            pos++;
        } else if (b == 0xF2u) {
            last_rep = 0xF2u;
            if (rex != 0u) {
                rex = 0u;
                rex_ignored = 1u;
            }
            pfx_len++;
            pos++;
        } else if (b == 0xF3u) {
            last_rep = 0xF3u;
            if (rex != 0u) {
                rex = 0u;
                rex_ignored = 1u;
            }
            pfx_len++;
            pos++;
        } else if (b == 0x66u) {
            pfx_flags |= X86_PFX_OPSIZE;
            if (rex != 0u) {
                rex = 0u;
                rex_ignored = 1u;
            }
            pfx_len++;
            pos++;
        } else if (b == 0x67u) {
            pfx_flags |= X86_PFX_ADDRSIZE;
            if (rex != 0u) {
                rex = 0u;
                rex_ignored = 1u;
            }
            pfx_len++;
            pos++;
        } else if (x86_is_seg_prefix(b)) {
            pfx_flags |= X86_PFX_SEG;
            seg = b;
            if (rex != 0u) {
                rex = 0u;
                rex_ignored = 1u;
            }
            pfx_len++;
            pos++;
        } else if (mode == 64u && x86_is_rex_byte(b)) {
            if (rex != 0u) {
                rex_ignored = 1u;
            }
            rex = b;
            pos++;
        } else {
            break;
        }
    }

    if (last_rep == 0xF2u) {
        pfx_flags |= X86_PFX_REPNE;
    } else if (last_rep == 0xF3u) {
        pfx_flags |= X86_PFX_REPE;
    }

    if (pos >= len) {
        return (len >= X86_MAX_INSN_LEN) ? X86_ERR_TOO_LONG : X86_ERR_TRUNCATED;
    }
    if (pos >= X86_MAX_INSN_LEN) {
        return X86_ERR_TOO_LONG;
    }

    *out_pos = pos;
    *out_pfx_flags = pfx_flags;
    *out_seg = seg;
    *out_pfx_len = pfx_len;
    *out_rex = rex;
    *out_rex_ignored = rex_ignored;
    return X86_OK;
}

/*
 * Decode legacy prefixes and REX prefix into a 16-byte buffer:
 *   [0] bytes consumed (legacy + REX)
 *   [1] prefix_flags (X86_PFX_*)
 *   [2] seg_override (0 or 0x26/2E/36/3E/64/65)
 *   [3] legacy prefix count
 *   [4] rex byte (0 if none)
 *   [5] rex_w
 *   [6] rex_r
 *   [7] rex_x
 *   [8] rex_b
 *   [9] effective op_size (16/32/64)
 *   [10] effective addr_size (16/32/64)
 *   [11] rex_ignored flag
 *   [12..15] reserved (0)
 */
WASM_EXPORT INT32 x86_decode_prefixes(const BYTE *code, DWORD len, DWORD mode, BYTE *out) {
    DWORD pos = 0u;
    BYTE pfx_flags = 0u;
    BYTE seg = 0u;
    BYTE pfx_len = 0u;
    BYTE rex = 0u;
    BYTE rex_ignored = 0u;
    BYTE op_size;
    BYTE addr_size;
    INT32 rc;

    if (code == NULL || out == NULL) {
        return X86_ERR_NULL;
    }
    if (mode != 16u && mode != 32u && mode != 64u) {
        return X86_ERR_BAD_MODE;
    }
    x86_zero(out, X86_PREFIX_INFO_SIZE);

    rc = x86_scan_prefixes_internal(
        code, len, mode, &pos, &pfx_flags, &seg, &pfx_len, &rex, &rex_ignored
    );
    if (rc != X86_OK) {
        return rc;
    }

    if (mode == 64u) {
        if (x86_rex_w(rex)) {
            op_size = 64u;
        } else if (pfx_flags & X86_PFX_OPSIZE) {
            op_size = 16u;
        } else {
            op_size = 32u;
        }
        addr_size = (pfx_flags & X86_PFX_ADDRSIZE) ? 32u : 64u;
    } else if (mode == 32u) {
        op_size = (pfx_flags & X86_PFX_OPSIZE) ? 16u : 32u;
        addr_size = (pfx_flags & X86_PFX_ADDRSIZE) ? 16u : 32u;
    } else {
        op_size = (pfx_flags & X86_PFX_OPSIZE) ? 32u : 16u;
        addr_size = (pfx_flags & X86_PFX_ADDRSIZE) ? 32u : 16u;
    }

    out[0]  = (BYTE)pos;
    out[1]  = pfx_flags;
    out[2]  = seg;
    out[3]  = pfx_len;
    out[4]  = rex;
    out[5]  = x86_rex_w(rex);
    out[6]  = x86_rex_r(rex);
    out[7]  = x86_rex_x(rex);
    out[8]  = x86_rex_b(rex);
    out[9]  = op_size;
    out[10] = addr_size;
    out[11] = rex_ignored;
    return (INT32)pos;
}

/*
 * Decode ModR/M + optional SIB + optional displacement into a 24-byte buffer:
 *   [0] total bytes consumed (ModR/M + SIB + disp)
 *   [1] modrm
 *   [2] mod
 *   [3] reg
 *   [4] rm
 *   [5] eff_reg (with REX.R)
 *   [6] eff_rm (with REX.B)
 *   [7] has_sib (0/1)
 *   [8] sib
 *   [9] scale (0..3)
 *   [10] index
 *   [11] base
 *   [12] eff_index (with REX.X)
 *   [13] eff_base (with REX.B)
 *   [14] disp_len (0/1/2/4)
 *   [15] flags (bit0=is_rip_rel, bit1=sib_no_index, bit2=sib_no_base)
 *   [16..23] sign-extended displacement (int64_t LE)
 */
WASM_EXPORT INT32 x86_decode_modrm_sib(
    const BYTE *code,
    DWORD len,
    DWORD addr_size,
    BYTE rex,
    BYTE *out
) {
    BYTE modrm, mod, reg, rm;
    BYTE sib = 0u;
    BYTE has_sib = 0u;
    BYTE sib_no_index = 0u;
    BYTE sib_no_base = 0u;
    BYTE is_rip_rel = 0u;
    DWORD disp_len;
    DWORD pos = 0u;
    INT64 disp = 0;

    if (code == NULL || out == NULL) {
        return X86_ERR_NULL;
    }
    if (addr_size != 16u && addr_size != 32u && addr_size != 64u) {
        return X86_ERR_BAD_PARAM;
    }
    if (len < 1u) {
        return X86_ERR_TRUNCATED;
    }
    x86_zero(out, X86_MODRM_INFO_SIZE);

    modrm = code[pos++];
    mod = x86_modrm_mod(modrm);
    reg = x86_modrm_reg(modrm);
    rm  = x86_modrm_rm(modrm);

    if (x86_modrm_has_sib(modrm, addr_size)) {
        if (pos >= len) {
            return X86_ERR_TRUNCATED;
        }
        has_sib = 1u;
        sib = code[pos++];
        if (x86_sib_index(sib) == 4u && x86_rex_x(rex) == 0u) {
            sib_no_index = 1u;
        }
        if (x86_sib_base(sib) == 5u && mod == 0u) {
            sib_no_base = 1u;
        }
    } else if (addr_size != 16u && mod == 0u && rm == 5u) {
        /* Calling without explicit mode assumes RIP-rel when addr_size==64 */
        if (addr_size == 64u) {
            is_rip_rel = 1u;
        }
    }

    disp_len = x86_modrm_disp_size(modrm, sib, addr_size, has_sib);
    if (disp_len > 0u) {
        if (pos + disp_len > len) {
            return X86_ERR_TRUNCATED;
        }
        disp = x86_read_signed(code + pos, disp_len);
        pos += disp_len;
    }

    out[0]  = (BYTE)pos;
    out[1]  = modrm;
    out[2]  = mod;
    out[3]  = reg;
    out[4]  = rm;
    out[5]  = x86_eff_reg(modrm, rex);
    out[6]  = x86_eff_rm(modrm, rex);
    out[7]  = has_sib;
    out[8]  = sib;
    out[9]  = has_sib ? x86_sib_scale(sib) : 0u;
    out[10] = has_sib ? x86_sib_index(sib) : 0u;
    out[11] = has_sib ? x86_sib_base(sib) : 0u;
    out[12] = has_sib ? x86_eff_index(sib, rex) : 0u;
    out[13] = has_sib ? x86_eff_base(sib, rex) : 0u;
    out[14] = (BYTE)disp_len;
    out[15] = (BYTE)(is_rip_rel | (sib_no_index << 1) | (sib_no_base << 2));
    x86_store_u64_le(out + 16, (QWORD)disp);
    return (INT32)pos;
}

/* ---- Full instruction decoder (64-byte serialized record) ---- */

/*
 * Serialized output layout (64 bytes):
 *   [0]     length (1..15)
 *   [1]     status (0 = OK)
 *   [2]     mode (16, 32, or 64)
 *   [3]     flags (X86_FL_*)
 *   [4]     prefix_flags (X86_PFX_*)
 *   [5]     seg_override (0 or 0x26/2E/36/3E/64/65)
 *   [6]     prefix_len (legacy prefix count, excluding REX)
 *   [7]     rex (raw REX byte 0x40..0x4F, or 0)
 *   [8]     op_size (16, 32, or 64)
 *   [9]     addr_size (16, 32, or 64)
 *   [10]    opcode_map (0=1byte, 1=0F, 2=0F38, 3=0F3A)
 *   [11]    opcode_len (1, 2, or 3)
 *   [12]    opcode (final opcode byte)
 *   [13]    opcode_offset
 *   [14]    modrm
 *   [15]    modrm_mod
 *   [16]    modrm_reg
 *   [17]    modrm_rm
 *   [18]    eff_reg
 *   [19]    eff_rm
 *   [20]    sib
 *   [21]    sib_scale
 *   [22]    sib_index
 *   [23]    sib_base
 *   [24]    eff_index
 *   [25]    eff_base
 *   [26]    disp_len
 *   [27]    disp_offset
 *   [28]    imm_len
 *   [29]    imm_offset
 *   [30]    imm2_len
 *   [31]    mandatory_pfx (0, 0x66, 0xF2, or 0xF3 for 2/3-byte maps)
 *   [32..39] disp (int64_t LE)
 *   [40..47] imm (int64_t LE, sign-extended for rel/imm8/16/32; raw for imm64)
 *   [48..55] imm2 (uint64_t LE)
 *   [56..59] ext_flags (X86_EFL_*)
 *   [60..63] reserved (0)
 */
WASM_EXPORT INT32 x86_decode_insn(const BYTE *code, DWORD len, DWORD mode, BYTE *out) {
    DWORD pos = 0u;
    DWORD opcode_offset;
    BYTE pfx_flags = 0u;
    BYTE seg = 0u;
    BYTE pfx_len = 0u;
    BYTE rex = 0u;
    BYTE rex_ignored = 0u;
    BYTE flags = 0u;
    DWORD ext_flags = 0u;
    BYTE op_size;
    BYTE addr_size;
    BYTE opcode_map = X86_MAP_1BYTE;
    BYTE opcode_len = 1u;
    BYTE opcode;
    BYTE mandatory_pfx = 0u;
    BYTE desc;
    BYTE has_modrm = 0u;
    BYTE modrm = 0u;
    BYTE modrm_mod = 0u;
    BYTE modrm_reg = 0u;
    BYTE modrm_rm = 0u;
    BYTE has_sib = 0u;
    BYTE sib = 0u;
    DWORD disp_len = 0u;
    BYTE disp_offset = 0u;
    INT64 disp = 0;
    DWORD imm_len = 0u;
    BYTE imm_offset = 0u;
    INT64 imm = 0;
    DWORD imm2_len = 0u;
    QWORD imm2 = 0u;
    INT32 rc;

    if (code == NULL || out == NULL) {
        return X86_ERR_NULL;
    }
    if (mode != 16u && mode != 32u && mode != 64u) {
        return X86_ERR_BAD_MODE;
    }
    x86_zero(out, X86_DECODED_SIZE);

    if (len == 0u) {
        return X86_ERR_TRUNCATED;
    }

    rc = x86_scan_prefixes_internal(
        code, len, mode, &pos, &pfx_flags, &seg, &pfx_len, &rex, &rex_ignored
    );
    if (rc != X86_OK) {
        out[1] = (BYTE)(-rc);
        return rc;
    }

    if (rex != 0u) {
        flags |= X86_FL_HAS_REX;
        if (x86_rex_w(rex)) ext_flags |= X86_EFL_REX_W;
        if (x86_rex_r(rex)) ext_flags |= X86_EFL_REX_R;
        if (x86_rex_x(rex)) ext_flags |= X86_EFL_REX_X;
        if (x86_rex_b(rex)) ext_flags |= X86_EFL_REX_B;
    }
    if (rex_ignored) {
        ext_flags |= X86_EFL_REX_IGNORED;
    }
    if (pfx_flags & X86_PFX_LOCK) {
        flags |= X86_FL_HAS_LOCK;
    }
    if (pfx_flags & (X86_PFX_REPNE | X86_PFX_REPE)) {
        flags |= X86_FL_HAS_REP;
    }

    if (mode == 64u) {
        if (x86_rex_w(rex)) {
            op_size = 64u;
        } else if (pfx_flags & X86_PFX_OPSIZE) {
            op_size = 16u;
        } else {
            op_size = 32u;
        }
        addr_size = (pfx_flags & X86_PFX_ADDRSIZE) ? 32u : 64u;
    } else if (mode == 32u) {
        op_size = (pfx_flags & X86_PFX_OPSIZE) ? 16u : 32u;
        addr_size = (pfx_flags & X86_PFX_ADDRSIZE) ? 16u : 32u;
    } else {
        op_size = (pfx_flags & X86_PFX_OPSIZE) ? 32u : 16u;
        addr_size = (pfx_flags & X86_PFX_ADDRSIZE) ? 32u : 16u;
    }

    opcode_offset = pos;
    opcode = code[pos++];

    if (opcode == 0x0Fu) {
        if (pos >= len) {
            out[1] = (BYTE)(-X86_ERR_TRUNCATED);
            return X86_ERR_TRUNCATED;
        }
        if (pos >= X86_MAX_INSN_LEN) {
            out[1] = (BYTE)(-X86_ERR_TOO_LONG);
            return X86_ERR_TOO_LONG;
        }
        if (pfx_flags & X86_PFX_REPNE) {
            mandatory_pfx = 0xF2u;
        } else if (pfx_flags & X86_PFX_REPE) {
            mandatory_pfx = 0xF3u;
        } else if (pfx_flags & X86_PFX_OPSIZE) {
            mandatory_pfx = 0x66u;
        }

        opcode = code[pos++];
        if (opcode == 0x38u) {
            if (pos >= len) {
                out[1] = (BYTE)(-X86_ERR_TRUNCATED);
                return X86_ERR_TRUNCATED;
            }
            if (pos >= X86_MAX_INSN_LEN) {
                out[1] = (BYTE)(-X86_ERR_TOO_LONG);
                return X86_ERR_TOO_LONG;
            }
            opcode_map = X86_MAP_0F38;
            opcode_len = 3u;
            opcode = code[pos++];
            desc = OP_MODRM;
        } else if (opcode == 0x3Au) {
            if (pos >= len) {
                out[1] = (BYTE)(-X86_ERR_TRUNCATED);
                return X86_ERR_TRUNCATED;
            }
            if (pos >= X86_MAX_INSN_LEN) {
                out[1] = (BYTE)(-X86_ERR_TOO_LONG);
                return X86_ERR_TOO_LONG;
            }
            opcode_map = X86_MAP_0F3A;
            opcode_len = 3u;
            opcode = code[pos++];
            desc = (BYTE)(OP_MODRM | OP_IMM8);
        } else {
            opcode_map = X86_MAP_0F;
            opcode_len = 2u;
            desc = g_op2_flags[opcode];
        }
    } else {
        opcode_map = X86_MAP_1BYTE;
        opcode_len = 1u;
        desc = g_op1_flags[opcode];
    }

    if (desc & OP_MODRM) {
        if (pos >= len) {
            out[1] = (BYTE)(-X86_ERR_TRUNCATED);
            return X86_ERR_TRUNCATED;
        }
        if (pos >= X86_MAX_INSN_LEN) {
            out[1] = (BYTE)(-X86_ERR_TOO_LONG);
            return X86_ERR_TOO_LONG;
        }
        has_modrm = 1u;
        flags |= X86_FL_HAS_MODRM;
        modrm = code[pos++];
        modrm_mod = x86_modrm_mod(modrm);
        modrm_reg = x86_modrm_reg(modrm);
        modrm_rm  = x86_modrm_rm(modrm);

        if (x86_modrm_has_sib(modrm, addr_size)) {
            if (pos >= len) {
                out[1] = (BYTE)(-X86_ERR_TRUNCATED);
                return X86_ERR_TRUNCATED;
            }
            if (pos >= X86_MAX_INSN_LEN) {
                out[1] = (BYTE)(-X86_ERR_TOO_LONG);
                return X86_ERR_TOO_LONG;
            }
            has_sib = 1u;
            flags |= X86_FL_HAS_SIB;
            sib = code[pos++];
            if (x86_sib_index(sib) == 4u && x86_rex_x(rex) == 0u) {
                ext_flags |= X86_EFL_SIB_NO_INDEX;
            }
            if (x86_sib_base(sib) == 5u && modrm_mod == 0u) {
                ext_flags |= X86_EFL_SIB_NO_BASE;
            }
        } else if (x86_modrm_is_rip_rel(modrm, mode, addr_size)) {
            flags |= X86_FL_IS_RIP_REL;
        }

        disp_len = x86_modrm_disp_size(modrm, sib, addr_size, has_sib);
        if (disp_len > 0u) {
            if (pos + disp_len > len) {
                out[1] = (BYTE)(-X86_ERR_TRUNCATED);
                return X86_ERR_TRUNCATED;
            }
            if (pos + disp_len > X86_MAX_INSN_LEN) {
                out[1] = (BYTE)(-X86_ERR_TOO_LONG);
                return X86_ERR_TOO_LONG;
            }
            flags |= X86_FL_HAS_DISP;
            disp_offset = (BYTE)pos;
            disp = x86_read_signed(code + pos, disp_len);
            pos += disp_len;
        }
    }

    /* Immediate / moffs size determination */
    if (desc & OP_REL) {
        ext_flags |= X86_EFL_IS_BRANCH;
    }

    if (opcode_map == X86_MAP_1BYTE && (desc & OP_SPECIAL)) {
        if (opcode == 0xF6u) {
            /* Group 3 byte: /0 TEST r/m8, imm8; /1 alias */
            if (modrm_reg == 0u || modrm_reg == 1u) {
                imm_len = 1u;
            }
        } else if (opcode == 0xF7u) {
            /* Group 3 word/dword/qword: /0 TEST r/m, immz; /1 alias */
            if (modrm_reg == 0u || modrm_reg == 1u) {
                imm_len = (op_size == 16u) ? 2u : 4u;
            }
        } else if (opcode == 0xC8u) {
            /* ENTER imm16, imm8 */
            imm_len = 2u;
            imm2_len = 1u;
            ext_flags |= X86_EFL_HAS_IMM2;
        } else if (opcode == 0x9Au || opcode == 0xEAu) {
            /* CALL/JMP ptr16:16 or ptr16:32 */
            imm_len = (op_size == 16u) ? 2u : 4u;
            imm2_len = 2u;
            ext_flags |= X86_EFL_HAS_IMM2;
        }
    } else if (desc & OP_MOFFS) {
        ext_flags |= X86_EFL_IS_MOFFS;
        imm_len = (addr_size == 64u) ? 8u : ((addr_size == 32u) ? 4u : 2u);
    } else if (desc & OP_IMM8) {
        imm_len = 1u;
    } else if (desc & OP_IMM16) {
        imm_len = 2u;
    } else if (desc & OP_IMMZ) {
        imm_len = (op_size == 16u) ? 2u : 4u;
    } else if (desc & OP_IMMV) {
        if (op_size == 64u) {
            imm_len = 8u;
        } else if (op_size == 16u) {
            imm_len = 2u;
        } else {
            imm_len = 4u;
        }
    }

    if (imm_len > 0u) {
        if (pos + imm_len > len) {
            out[1] = (BYTE)(-X86_ERR_TRUNCATED);
            return X86_ERR_TRUNCATED;
        }
        if (pos + imm_len > X86_MAX_INSN_LEN) {
            out[1] = (BYTE)(-X86_ERR_TOO_LONG);
            return X86_ERR_TOO_LONG;
        }
        flags |= X86_FL_HAS_IMM;
        imm_offset = (BYTE)pos;
        if (imm_len == 8u) {
            imm = (INT64)x86_read_unsigned(code + pos, 8u);
        } else {
            imm = x86_read_signed(code + pos, imm_len);
        }
        pos += imm_len;
    }

    if (imm2_len > 0u) {
        if (pos + imm2_len > len) {
            out[1] = (BYTE)(-X86_ERR_TRUNCATED);
            return X86_ERR_TRUNCATED;
        }
        if (pos + imm2_len > X86_MAX_INSN_LEN) {
            out[1] = (BYTE)(-X86_ERR_TOO_LONG);
            return X86_ERR_TOO_LONG;
        }
        imm2 = x86_read_unsigned(code + pos, imm2_len);
        pos += imm2_len;
    }

    if (pos > X86_MAX_INSN_LEN) {
        out[1] = (BYTE)(-X86_ERR_TOO_LONG);
        return X86_ERR_TOO_LONG;
    }

    out[0]  = (BYTE)pos;
    out[1]  = X86_OK;
    out[2]  = (BYTE)mode;
    out[3]  = flags;
    out[4]  = pfx_flags;
    out[5]  = seg;
    out[6]  = pfx_len;
    out[7]  = rex;
    out[8]  = op_size;
    out[9]  = addr_size;
    out[10] = opcode_map;
    out[11] = opcode_len;
    out[12] = opcode;
    out[13] = (BYTE)opcode_offset;
    out[14] = modrm;
    out[15] = modrm_mod;
    out[16] = modrm_reg;
    out[17] = modrm_rm;
    out[18] = has_modrm ? x86_eff_reg(modrm, rex) : 0u;
    out[19] = has_modrm ? x86_eff_rm(modrm, rex) : 0u;
    out[20] = sib;
    out[21] = has_sib ? x86_sib_scale(sib) : 0u;
    out[22] = has_sib ? x86_sib_index(sib) : 0u;
    out[23] = has_sib ? x86_sib_base(sib) : 0u;
    out[24] = has_sib ? x86_eff_index(sib, rex) : 0u;
    out[25] = has_sib ? x86_eff_base(sib, rex) : 0u;
    out[26] = (BYTE)disp_len;
    out[27] = disp_offset;
    out[28] = (BYTE)imm_len;
    out[29] = imm_offset;
    out[30] = (BYTE)imm2_len;
    out[31] = mandatory_pfx;
    x86_store_u64_le(out + 32, (QWORD)disp);
    x86_store_u64_le(out + 40, (QWORD)imm);
    x86_store_u64_le(out + 48, imm2);
    x86_store_u32_le(out + 56, ext_flags);
    x86_store_u32_le(out + 60, 0u);
    return (INT32)pos;
}

WASM_EXPORT INT32 x86_decode_insn_from_buf(DWORD len, DWORD mode) {
    if (len > X86_INPUT_CAP) {
        return X86_ERR_BAD_PARAM;
    }
    return x86_decode_insn(g_x86_in, len, mode, g_x86_out);
}

WASM_EXPORT INT32 x86_insn_len(const BYTE *code, DWORD len, DWORD mode) {
    static BYTE tmp_out[X86_DECODED_SIZE];
    return x86_decode_insn(code, len, mode, tmp_out);
}

WASM_EXPORT INT32 x86_insn_len_from_buf(DWORD len, DWORD mode) {
    if (len > X86_INPUT_CAP) {
        return X86_ERR_BAD_PARAM;
    }
    return x86_decode_insn(g_x86_in, len, mode, g_x86_out);
}

WASM_EXPORT INT32 x86_decode_stream(
    const BYTE *code,
    DWORD len,
    DWORD mode,
    DWORD max_insns,
    BYTE *out_lengths
) {
    static BYTE tmp_out[X86_DECODED_SIZE];
    DWORD offset = 0u;
    DWORD count = 0u;

    if (code == NULL || out_lengths == NULL) {
        return X86_ERR_NULL;
    }
    if (mode != 16u && mode != 32u && mode != 64u) {
        return X86_ERR_BAD_MODE;
    }

    while (offset < len && count < max_insns) {
        INT32 n = x86_decode_insn(code + offset, len - offset, mode, tmp_out);
        if (n <= 0) {
            return n;
        }
        out_lengths[count++] = (BYTE)n;
        offset += (DWORD)n;
    }
    return (INT32)count;
}
