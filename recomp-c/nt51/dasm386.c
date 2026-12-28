/*
 * Windows XP SP1 (NT 5.1) SoftPC 386 Disassembler (dasm386) Core Helpers
 * Freestanding C port to wasm32-unknown-unknown.
 *
 * Source references in NT 5.1 tree:
 *   base/mvdm/softpc.new/base/dasm386/decode.c
 *     - prefix constants: P_AO (0x67), P_OO (0x66), P_CS (0x2E), P_DS (0x3E),
 *       P_ES (0x26), P_FS (0x64), P_GS (0x65), P_SS (0x36), P_LOCK (0xF0),
 *       P_REPNE (0xF2), P_REPE (0xF3), P_F1 (0xF1)
 *     - displacement codes: D_NO, D_S8, D_S16, D_Z16, D_32
 *     - addr_disp[2][3][8] and addr_default_segment[2][3][8]
 *     - ModR/M & SIB field extractors: GET_MODE, GET_R_M, GET_REG, GET_SS,
 *       GET_INDEX, GET_BASE, SEG_CLR (7), ADDR_32SIB (2)
 *     - P_RULE2..P_RULE8 rule structure and 15-byte max instruction length
 *   base/mvdm/softpc.new/base/dasm386/dasm386.c
 *     - inst_name[] mnemonic categories and disassembly formatting layout
 *   base/mvdm/softpc.new/base/dasm386/build.c
 *     - NT prod variant build stub
 */

#include <stdint.h>

#define DASM386_EXPORT __attribute__((visibility("default")))

/* Maximum x86 instruction length noted in decode.c header */
#define DASM386_MAX_INST_LEN 15u

/* Scratch buffer capacity in linear memory for JS/WASM callers */
#define DASM386_BUF_CAP 64u

/* Prefix flags (decode.c P_* prefix bytes) */
#define DASM386_PFX_NONE   0x00u
#define DASM386_PFX_LOCK   0x01u  /* 0xF0 P_LOCK  */
#define DASM386_PFX_REPNE  0x02u  /* 0xF2 P_REPNE */
#define DASM386_PFX_REPE   0x04u  /* 0xF3 P_REPE  */
#define DASM386_PFX_OPSIZE 0x08u  /* 0x66 P_OO    */
#define DASM386_PFX_ADSIZE 0x10u  /* 0x67 P_AO    */
#define DASM386_PFX_SEG    0x20u  /* 0x26/0x2E/0x36/0x3E/0x64/0x65 */
#define DASM386_PFX_F1     0x40u  /* 0xF1 P_F1    */

/* Segment register IDs; SEG_CLR matches decode.c value 7 */
#define DASM386_SEG_ES   0u
#define DASM386_SEG_CS   1u
#define DASM386_SEG_SS   2u
#define DASM386_SEG_DS   3u
#define DASM386_SEG_FS   4u
#define DASM386_SEG_GS   5u
#define DASM386_SEG_CLR  7u

/* Displacement codes from decode.c addr_disp[2][3][8] */
#define DASM386_D_NO   0u
#define DASM386_D_S8   1u
#define DASM386_D_S16  2u
#define DASM386_D_Z16  3u
#define DASM386_D_32   4u

/* Shifts and masks from decode.c */
#define DASM386_SHIFT_543  3u
#define DASM386_SHIFT_76   6u
#define DASM386_MASK_10    0x03u
#define DASM386_MASK_210   0x07u

/* Mnemonic classes */
#define DASM386_CLS_OTHER   0u
#define DASM386_CLS_ALU     1u
#define DASM386_CLS_MOV     2u
#define DASM386_CLS_STACK   3u
#define DASM386_CLS_STRING  4u
#define DASM386_CLS_JMP     5u
#define DASM386_CLS_JCC     6u
#define DASM386_CLS_CALL    7u
#define DASM386_CLS_RET     8u
#define DASM386_CLS_LOOP    9u
#define DASM386_CLS_INT     10u
#define DASM386_CLS_PREFIX  11u
#define DASM386_CLS_SYSTEM  12u
#define DASM386_CLS_FPU     13u
#define DASM386_CLS_NOP     14u
#define DASM386_CLS_INVALID 15u

/* Error codes returned by length decoder */
#define DASM386_ERR_TRUNCATED -1
#define DASM386_ERR_TOO_LONG  -2
#define DASM386_ERR_BAD_INPUT -3

/* Compact opcode descriptor flags */
#define OP_NONE   0x00u
#define OP_MODRM  0x01u  /* Has ModR/M byte */
#define OP_IB     0x02u  /* 1-byte immediate or rel8 */
#define OP_IW     0x04u  /* Fixed 2-byte immediate (e.g. RET imm16, ENTER) */
#define OP_IZ     0x08u  /* 2 bytes when op16, 4 bytes when op32 */
#define OP_MOFFS  0x10u  /* 2 bytes when addr16, 4 bytes when addr32 (A0..A3) */
#define OP_AP     0x20u  /* 4 bytes when op16, 6 bytes when op32 (9A, EA) */
#define OP_GRP_F6 0x40u  /* F6/F7: TEST (reg 0 or 1) takes imm8 / iz */
#define OP_PFX    0x80u  /* Prefix byte (handled by scanner before lookup) */

/*
 * addr_disp[2][3][8] directly matching base/mvdm/softpc.new/base/dasm386/decode.c
 * Index 0: 0 = 16-bit addressing, 1 = 32-bit addressing
 * Index 1: mod field (0..2)
 * Index 2: r/m field (0..7; replaced by SIB base when addr32 && r_m == 4)
 */
static const uint8_t s_addr_disp[2][3][8] = {
    /* 16-bit addr */
    {
        { DASM386_D_NO,  DASM386_D_NO,  DASM386_D_NO,  DASM386_D_NO,
          DASM386_D_NO,  DASM386_D_NO,  DASM386_D_Z16, DASM386_D_NO  },
        { DASM386_D_S8,  DASM386_D_S8,  DASM386_D_S8,  DASM386_D_S8,
          DASM386_D_S8,  DASM386_D_S8,  DASM386_D_S8,  DASM386_D_S8  },
        { DASM386_D_S16, DASM386_D_S16, DASM386_D_S16, DASM386_D_S16,
          DASM386_D_S16, DASM386_D_S16, DASM386_D_S16, DASM386_D_S16 }
    },
    /* 32-bit addr */
    {
        { DASM386_D_NO,  DASM386_D_NO,  DASM386_D_NO,  DASM386_D_NO,
          DASM386_D_NO,  DASM386_D_32,  DASM386_D_NO,  DASM386_D_NO  },
        { DASM386_D_S8,  DASM386_D_S8,  DASM386_D_S8,  DASM386_D_S8,
          DASM386_D_S8,  DASM386_D_S8,  DASM386_D_S8,  DASM386_D_S8  },
        { DASM386_D_32,  DASM386_D_32,  DASM386_D_32,  DASM386_D_32,
          DASM386_D_32,  DASM386_D_32,  DASM386_D_32,  DASM386_D_32  }
    }
};

/*
 * addr_default_segment[2][3][8] matching decode.c (using DASM386_SEG_* IDs)
 */
static const uint8_t s_addr_default_seg[2][3][8] = {
    /* 16-bit addr */
    {
        { DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_SS, DASM386_SEG_SS,
          DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_DS },
        { DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_SS, DASM386_SEG_SS,
          DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_SS, DASM386_SEG_DS },
        { DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_SS, DASM386_SEG_SS,
          DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_SS, DASM386_SEG_DS }
    },
    /* 32-bit addr */
    {
        { DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_DS,
          DASM386_SEG_SS, DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_DS },
        { DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_DS,
          DASM386_SEG_SS, DASM386_SEG_SS, DASM386_SEG_DS, DASM386_SEG_DS },
        { DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_DS, DASM386_SEG_DS,
          DASM386_SEG_SS, DASM386_SEG_SS, DASM386_SEG_DS, DASM386_SEG_DS }
    }
};

/*
 * 1-byte opcode table (0x00..0xFF) for 386/486 length decoding.
 * Derived from Intel 386/486 encoding and NT 5.1 dasm386/decode.c opcode_info[].
 */
static const uint8_t s_op1_flags[256] = {
    /* 0x00..0x0F */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IB,    OP_IZ,    OP_NONE,  OP_NONE,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IB,    OP_IZ,    OP_NONE,  OP_NONE, /* 0x0F escape handled explicitly */
    /* 0x10..0x1F */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IB,    OP_IZ,    OP_NONE,  OP_NONE,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IB,    OP_IZ,    OP_NONE,  OP_NONE,
    /* 0x20..0x2F */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IB,    OP_IZ,    OP_PFX,   OP_NONE,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IB,    OP_IZ,    OP_PFX,   OP_NONE,
    /* 0x30..0x3F */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IB,    OP_IZ,    OP_PFX,   OP_NONE,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IB,    OP_IZ,    OP_PFX,   OP_NONE,
    /* 0x40..0x4F: INC/DEC r16/r32 */
    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    /* 0x50..0x5F: PUSH/POP r16/r32 */
    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    /* 0x60..0x6F */
    OP_NONE,  OP_NONE,  OP_MODRM, OP_MODRM, OP_PFX,   OP_PFX,   OP_PFX,   OP_PFX,
    OP_IZ,    OP_MODRM | OP_IZ, OP_IB, OP_MODRM | OP_IB, OP_NONE, OP_NONE, OP_NONE, OP_NONE,
    /* 0x70..0x7F: Jcc rel8 */
    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,
    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,
    /* 0x80..0x8F */
    OP_MODRM | OP_IB, OP_MODRM | OP_IZ, OP_MODRM | OP_IB, OP_MODRM | OP_IB,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x90..0x9F */
    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    OP_NONE,  OP_NONE,  OP_AP,    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    /* 0xA0..0xAF */
    OP_MOFFS, OP_MOFFS, OP_MOFFS, OP_MOFFS, OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    OP_IB,    OP_IZ,    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    /* 0xB0..0xBF: MOV r8, imm8 / MOV rv, immv */
    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,
    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,
    /* 0xC0..0xCF */
    OP_MODRM | OP_IB, OP_MODRM | OP_IB, OP_IW, OP_NONE,
    OP_MODRM, OP_MODRM, OP_MODRM | OP_IB, OP_MODRM | OP_IZ,
    OP_IW | OP_IB, OP_NONE, OP_IW, OP_NONE,
    OP_NONE,  OP_IB,    OP_NONE,  OP_NONE,
    /* 0xD0..0xDF */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_IB,    OP_IB,    OP_NONE,  OP_NONE,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xE0..0xEF */
    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,    OP_IB,
    OP_IZ,    OP_IZ,    OP_AP,    OP_IB,    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    /* 0xF0..0xFF */
    OP_PFX,   OP_PFX,   OP_PFX,   OP_PFX,   OP_NONE,  OP_NONE,
    OP_MODRM | OP_GRP_F6, OP_MODRM | OP_GRP_F6,
    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_MODRM, OP_MODRM
};

/*
 * 2-byte 0x0F opcode table (0x00..0xFF) for 386/486 length decoding.
 */
static const uint8_t s_op2_flags[256] = {
    /* 0x00..0x0F */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_MODRM, OP_NONE,  OP_NONE,
    /* 0x10..0x1F (NOP/SSE/prefetch style ModR/M where valid) */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x20..0x2F: MOV CR/DR/TR */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_NONE,  OP_MODRM, OP_NONE,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x30..0x3F: WRMSR/RDTSC/RDMSR/SYSENTER/SYSEXIT */
    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    /* 0x40..0x4F: CMOVcc */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x50..0x5F */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x60..0x6F */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x70..0x7F */
    OP_MODRM | OP_IB, OP_MODRM | OP_IB, OP_MODRM | OP_IB, OP_MODRM | OP_IB,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_NONE,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0x80..0x8F: Jcc rel16/rel32 */
    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,
    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,    OP_IZ,
    /* 0x90..0x9F: SETcc */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xA0..0xAF */
    OP_NONE,  OP_NONE,  OP_NONE,  OP_MODRM, OP_MODRM | OP_IB, OP_MODRM, OP_NONE, OP_NONE,
    OP_NONE,  OP_NONE,  OP_NONE,  OP_MODRM, OP_MODRM | OP_IB, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xB0..0xBF */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_NONE,  OP_MODRM | OP_IB, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xC0..0xCF */
    OP_MODRM, OP_MODRM, OP_MODRM | OP_IB, OP_MODRM,
    OP_MODRM | OP_IB, OP_MODRM | OP_IB, OP_MODRM | OP_IB, OP_MODRM,
    OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,  OP_NONE,
    /* 0xD0..0xDF */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xE0..0xEF */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    /* 0xF0..0xFF */
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM,
    OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_MODRM, OP_NONE
};

/* Static scratch buffer & last decoded instruction state (avoid wasm stack pressure) */
static uint8_t  g_dasm_buf[DASM386_BUF_CAP];

static uint32_t g_last_prefix_len    = 0u;
static uint32_t g_last_prefix_flags  = 0u;
static uint32_t g_last_seg_override  = DASM386_SEG_CLR;
static uint32_t g_last_op_size       = 32u;
static uint32_t g_last_addr_size     = 32u;
static uint32_t g_last_opcode        = 0u;
static uint32_t g_last_is_0f         = 0u;
static uint32_t g_last_has_modrm     = 0u;
static uint32_t g_last_modrm         = 0u;
static uint32_t g_last_has_sib       = 0u;
static uint32_t g_last_sib           = 0u;
static uint32_t g_last_disp_kind     = DASM386_D_NO;
static uint32_t g_last_disp_len      = 0u;
static int32_t  g_last_disp          = 0;
static uint32_t g_last_imm_len       = 0u;
static uint32_t g_last_inst_len      = 0u;
static uint32_t g_last_class         = DASM386_CLS_OTHER;
static uint32_t g_last_default_seg   = DASM386_SEG_DS;
static uint32_t g_last_is_rel_branch = 0u;
static int32_t  g_last_rel_disp      = 0;
static uint32_t g_last_rel_width     = 0u;

static void reset_last_state(uint32_t is32) {
    uint32_t def_sz = is32 ? 32u : 16u;
    g_last_prefix_len    = 0u;
    g_last_prefix_flags  = DASM386_PFX_NONE;
    g_last_seg_override  = DASM386_SEG_CLR;
    g_last_op_size       = def_sz;
    g_last_addr_size     = def_sz;
    g_last_opcode        = 0u;
    g_last_is_0f         = 0u;
    g_last_has_modrm     = 0u;
    g_last_modrm         = 0u;
    g_last_has_sib       = 0u;
    g_last_sib           = 0u;
    g_last_disp_kind     = DASM386_D_NO;
    g_last_disp_len      = 0u;
    g_last_disp          = 0;
    g_last_imm_len       = 0u;
    g_last_inst_len      = 0u;
    g_last_class         = DASM386_CLS_OTHER;
    g_last_default_seg   = DASM386_SEG_DS;
    g_last_is_rel_branch = 0u;
    g_last_rel_disp      = 0;
    g_last_rel_width     = 0u;
}

static uint32_t disp_len_from_kind(uint32_t kind) {
    switch (kind) {
    case DASM386_D_S8:  return 1u;
    case DASM386_D_S16:
    case DASM386_D_Z16: return 2u;
    case DASM386_D_32:  return 4u;
    default:            return 0u;
    }
}

/* Scratch buffer exports */
DASM386_EXPORT uint32_t dasm386_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_dasm_buf;
}

DASM386_EXPORT uint32_t dasm386_buf_cap(void) {
    return DASM386_BUF_CAP;
}

DASM386_EXPORT void dasm386_buf_clear(void) {
    uint32_t i;
    for (i = 0u; i < DASM386_BUF_CAP; i++) {
        g_dasm_buf[i] = 0u;
    }
}

DASM386_EXPORT void dasm386_buf_set(uint32_t idx, uint8_t val) {
    if (idx < DASM386_BUF_CAP) {
        g_dasm_buf[idx] = val;
    }
}

DASM386_EXPORT uint8_t dasm386_buf_get(uint32_t idx) {
    if (idx < DASM386_BUF_CAP) {
        return g_dasm_buf[idx];
    }
    return 0u;
}

/* Prefix helpers (decode.c P_AO, P_OO, P_CS..P_SS, P_LOCK, P_REPNE, P_REPE, P_F1) */
DASM386_EXPORT uint32_t dasm386_is_prefix(uint8_t b) {
    switch (b) {
    case 0x26u:
    case 0x2Eu:
    case 0x36u:
    case 0x3Eu:
    case 0x64u:
    case 0x65u: return DASM386_PFX_SEG;
    case 0x66u: return DASM386_PFX_OPSIZE;
    case 0x67u: return DASM386_PFX_ADSIZE;
    case 0xF0u: return DASM386_PFX_LOCK;
    case 0xF1u: return DASM386_PFX_F1;
    case 0xF2u: return DASM386_PFX_REPNE;
    case 0xF3u: return DASM386_PFX_REPE;
    default:    return DASM386_PFX_NONE;
    }
}

DASM386_EXPORT uint32_t dasm386_scan_prefixes(const uint8_t *code, uint32_t len, uint32_t is32) {
    uint32_t pos = 0u;
    uint32_t def_sz = is32 ? 32u : 16u;
    uint32_t op_sz = def_sz;
    uint32_t addr_sz = def_sz;
    uint32_t flags = DASM386_PFX_NONE;
    uint32_t seg = DASM386_SEG_CLR;

    reset_last_state(is32);
    if (!code) {
        return 0u;
    }

    while (pos < len && pos < DASM386_MAX_INST_LEN) {
        uint8_t b = code[pos];
        switch (b) {
        case 0x26u: flags |= DASM386_PFX_SEG;    seg = DASM386_SEG_ES; break;
        case 0x2Eu: flags |= DASM386_PFX_SEG;    seg = DASM386_SEG_CS; break;
        case 0x36u: flags |= DASM386_PFX_SEG;    seg = DASM386_SEG_SS; break;
        case 0x3Eu: flags |= DASM386_PFX_SEG;    seg = DASM386_SEG_DS; break;
        case 0x64u: flags |= DASM386_PFX_SEG;    seg = DASM386_SEG_FS; break;
        case 0x65u: flags |= DASM386_PFX_SEG;    seg = DASM386_SEG_GS; break;
        case 0x66u: flags |= DASM386_PFX_OPSIZE; op_sz = (def_sz == 32u) ? 16u : 32u; break;
        case 0x67u: flags |= DASM386_PFX_ADSIZE; addr_sz = (def_sz == 32u) ? 16u : 32u; break;
        case 0xF0u: flags |= DASM386_PFX_LOCK;   break;
        case 0xF1u: flags |= DASM386_PFX_F1;     break;
        case 0xF2u: flags |= DASM386_PFX_REPNE;  break;
        case 0xF3u: flags |= DASM386_PFX_REPE;   break;
        default:
            goto done;
        }
        pos++;
    }

done:
    g_last_prefix_len   = pos;
    g_last_prefix_flags = flags;
    g_last_seg_override = seg;
    g_last_op_size      = op_sz;
    g_last_addr_size    = addr_sz;
    return pos;
}

DASM386_EXPORT uint32_t dasm386_scan_prefixes_buf(uint32_t len, uint32_t is32) {
    if (len > DASM386_BUF_CAP) {
        len = DASM386_BUF_CAP;
    }
    return dasm386_scan_prefixes(g_dasm_buf, len, is32);
}

/* ModR/M & SIB unpackers (decode.c GET_MODE, GET_REG, GET_R_M, GET_SS, GET_INDEX, GET_BASE) */
DASM386_EXPORT uint32_t dasm386_modrm_mod(uint8_t modrm) {
    return ((uint32_t)modrm >> DASM386_SHIFT_76) & DASM386_MASK_10;
}

DASM386_EXPORT uint32_t dasm386_modrm_reg(uint8_t modrm) {
    return ((uint32_t)modrm >> DASM386_SHIFT_543) & DASM386_MASK_210;
}

DASM386_EXPORT uint32_t dasm386_modrm_rm(uint8_t modrm) {
    return (uint32_t)modrm & DASM386_MASK_210;
}

DASM386_EXPORT uint32_t dasm386_sib_scale(uint8_t sib) {
    return ((uint32_t)sib >> DASM386_SHIFT_76) & DASM386_MASK_10;
}

DASM386_EXPORT uint32_t dasm386_sib_scale_factor(uint8_t sib) {
    return 1u << (((uint32_t)sib >> DASM386_SHIFT_76) & DASM386_MASK_10);
}

DASM386_EXPORT uint32_t dasm386_sib_index(uint8_t sib) {
    return ((uint32_t)sib >> DASM386_SHIFT_543) & DASM386_MASK_210;
}

DASM386_EXPORT uint32_t dasm386_sib_base(uint8_t sib) {
    return (uint32_t)sib & DASM386_MASK_210;
}

DASM386_EXPORT uint32_t dasm386_needs_sib(uint8_t modrm, uint32_t addr32) {
    uint32_t mod = dasm386_modrm_mod(modrm);
    uint32_t rm  = dasm386_modrm_rm(modrm);
    return (addr32 != 0u && mod != 3u && rm == 4u) ? 1u : 0u;
}

DASM386_EXPORT uint32_t dasm386_disp_kind(uint8_t modrm, uint8_t sib, uint32_t addr32) {
    uint32_t mod = dasm386_modrm_mod(modrm);
    uint32_t rm  = dasm386_modrm_rm(modrm);
    uint32_t aidx = addr32 ? 1u : 0u;

    if (mod == 3u) {
        return DASM386_D_NO;
    }
    if (aidx == 1u && rm == 4u) {
        /* Per decode.c: subvert r_m with SIB base so displacement falls out */
        rm = dasm386_sib_base(sib);
    }
    return (uint32_t)s_addr_disp[aidx][mod][rm];
}

DASM386_EXPORT uint32_t dasm386_disp_len(uint8_t modrm, uint8_t sib, uint32_t addr32) {
    return disp_len_from_kind(dasm386_disp_kind(modrm, sib, addr32));
}

DASM386_EXPORT uint32_t dasm386_default_seg(uint8_t modrm, uint8_t sib, uint32_t addr32) {
    uint32_t mod = dasm386_modrm_mod(modrm);
    uint32_t rm  = dasm386_modrm_rm(modrm);
    uint32_t aidx = addr32 ? 1u : 0u;

    if (mod == 3u) {
        return DASM386_SEG_DS;
    }
    if (aidx == 1u && rm == 4u) {
        rm = dasm386_sib_base(sib);
    }
    return (uint32_t)s_addr_default_seg[aidx][mod][rm];
}

/* Mnemonic classification helper */
DASM386_EXPORT uint32_t dasm386_mnemonic_class(uint8_t opcode, uint32_t is0f, uint8_t modrm_reg) {
    uint32_t reg = (uint32_t)modrm_reg & 0x07u;

    if (is0f) {
        if (opcode >= 0x80u && opcode <= 0x8Fu) {
            return DASM386_CLS_JCC;
        }
        if (opcode == 0x1Fu) {
            return DASM386_CLS_NOP;
        }
        if (opcode <= 0x09u || opcode == 0x0Bu ||
            (opcode >= 0x20u && opcode <= 0x26u) ||
            (opcode >= 0x30u && opcode <= 0x32u) ||
            opcode == 0xA2u || opcode == 0xAAu) {
            return DASM386_CLS_SYSTEM;
        }
        if (opcode == 0xB6u || opcode == 0xB7u ||
            opcode == 0xBEu || opcode == 0xBFu ||
            (opcode >= 0x40u && opcode <= 0x4Fu)) {
            return DASM386_CLS_MOV;
        }
        if (opcode == 0xA3u || opcode == 0xA4u || opcode == 0xA5u ||
            opcode == 0xABu || opcode == 0xACu || opcode == 0xADu ||
            opcode == 0xAFu || opcode == 0xB0u || opcode == 0xB1u ||
            opcode == 0xBAu || opcode == 0xBBu || opcode == 0xBCu ||
            opcode == 0xBDu || opcode == 0xC0u || opcode == 0xC1u) {
            return DASM386_CLS_ALU;
        }
        if (opcode == 0xA0u || opcode == 0xA1u || opcode == 0xA8u || opcode == 0xA9u) {
            return DASM386_CLS_STACK;
        }
        return DASM386_CLS_OTHER;
    }

    if (dasm386_is_prefix(opcode) != DASM386_PFX_NONE) {
        return DASM386_CLS_PREFIX;
    }
    if (opcode <= 0x3Fu || (opcode >= 0x80u && opcode <= 0x85u) ||
        opcode == 0xA8u || opcode == 0xA9u ||
        (opcode >= 0x40u && opcode <= 0x4Fu) ||
        (opcode >= 0xC0u && opcode <= 0xC1u) ||
        (opcode >= 0xD0u && opcode <= 0xD3u) ||
        opcode == 0xF6u || opcode == 0xF7u ||
        opcode == 0x69u || opcode == 0x6Bu) {
        return DASM386_CLS_ALU;
    }
    if ((opcode >= 0x50u && opcode <= 0x61u) ||
        opcode == 0x68u || opcode == 0x6Au || opcode == 0x8Fu ||
        opcode == 0x9Cu || opcode == 0x9Du || opcode == 0xC8u || opcode == 0xC9u) {
        return DASM386_CLS_STACK;
    }
    if (opcode >= 0x70u && opcode <= 0x7Fu) {
        return DASM386_CLS_JCC;
    }
    if ((opcode >= 0x86u && opcode <= 0x8Eu) ||
        (opcode >= 0xA0u && opcode <= 0xA3u) ||
        (opcode >= 0xB0u && opcode <= 0xBFu) ||
        opcode == 0xC6u || opcode == 0xC7u ||
        opcode == 0x91u || opcode == 0x92u || opcode == 0x93u ||
        opcode == 0x94u || opcode == 0x95u || opcode == 0x96u || opcode == 0x97u) {
        return DASM386_CLS_MOV;
    }
    if (opcode == 0x90u) {
        return DASM386_CLS_NOP;
    }
    if (opcode == 0x9Au || opcode == 0xE8u) {
        return DASM386_CLS_CALL;
    }
    if (opcode == 0xE9u || opcode == 0xEAu || opcode == 0xEBu) {
        return DASM386_CLS_JMP;
    }
    if (opcode >= 0xE0u && opcode <= 0xE3u) {
        return DASM386_CLS_LOOP;
    }
    if (opcode == 0xC2u || opcode == 0xC3u || opcode == 0xCAu ||
        opcode == 0xCBu || opcode == 0xCFu) {
        return DASM386_CLS_RET;
    }
    if (opcode == 0xCCu || opcode == 0xCDu || opcode == 0xCEu) {
        return DASM386_CLS_INT;
    }
    if (opcode == 0x6Cu || opcode == 0x6Du || opcode == 0x6Eu || opcode == 0x6Fu ||
        opcode == 0xA4u || opcode == 0xA5u || opcode == 0xA6u || opcode == 0xA7u ||
        opcode == 0xAAu || opcode == 0xABu || opcode == 0xACu || opcode == 0xADu ||
        opcode == 0xAEu || opcode == 0xAFu) {
        return DASM386_CLS_STRING;
    }
    if (opcode >= 0xD8u && opcode <= 0xDFu) {
        return DASM386_CLS_FPU;
    }
    if (opcode == 0xF4u || opcode == 0xFAu || opcode == 0xFBu ||
        opcode == 0xFCu || opcode == 0xFDu || opcode == 0xF5u ||
        opcode == 0xF8u || opcode == 0xF9u) {
        return DASM386_CLS_SYSTEM;
    }
    if (opcode == 0xFFu) {
        if (reg == 2u || reg == 3u) return DASM386_CLS_CALL;
        if (reg == 4u || reg == 5u) return DASM386_CLS_JMP;
        if (reg == 6u)              return DASM386_CLS_STACK;
        return DASM386_CLS_ALU;
    }
    if (opcode == 0xFEu) {
        return (reg <= 1u) ? DASM386_CLS_ALU : DASM386_CLS_INVALID;
    }
    return DASM386_CLS_OTHER;
}

static int32_t read_signed_le(const uint8_t *p, uint32_t width) {
    uint32_t v = 0u;
    if (width == 1u) {
        v = (uint32_t)p[0];
        if (v & 0x80u) v |= 0xFFFFFF00u;
    } else if (width == 2u) {
        v = (uint32_t)p[0] | ((uint32_t)p[1] << 8);
        if (v & 0x8000u) v |= 0xFFFF0000u;
    } else if (width == 4u) {
        v = (uint32_t)p[0] |
            ((uint32_t)p[1] << 8) |
            ((uint32_t)p[2] << 16) |
            ((uint32_t)p[3] << 24);
    }
    return (int32_t)v;
}

static uint32_t read_unsigned_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

/* Complete 1-byte and 2-byte 0x0F instruction length decoder for 16-bit and 32-bit modes */
DASM386_EXPORT int32_t dasm386_decode_len(const uint8_t *code, uint32_t len, uint32_t is32) {
    uint32_t pos;
    uint32_t op_size;
    uint32_t addr_size;
    uint32_t addr32;
    uint32_t op32;
    uint8_t  opcode;
    uint32_t is0f = 0u;
    uint8_t  flags;
    uint8_t  modrm = 0u;
    uint8_t  sib = 0u;
    uint32_t modrm_reg = 0u;
    uint32_t disp_kind = DASM386_D_NO;
    uint32_t disp_len = 0u;
    uint32_t imm_len = 0u;
    uint32_t is_rel = 0u;
    uint32_t rel_width = 0u;
    uint32_t rel_off = 0u;

    if (!code || len == 0u) {
        reset_last_state(is32);
        return DASM386_ERR_BAD_INPUT;
    }

    pos = dasm386_scan_prefixes(code, len, is32);
    op_size = g_last_op_size;
    addr_size = g_last_addr_size;
    op32 = (op_size == 32u) ? 1u : 0u;
    addr32 = (addr_size == 32u) ? 1u : 0u;

    if (pos >= len) {
        return DASM386_ERR_TRUNCATED;
    }
    if (pos >= DASM386_MAX_INST_LEN) {
        return DASM386_ERR_TOO_LONG;
    }

    opcode = code[pos++];
    if (opcode == 0x0Fu) {
        is0f = 1u;
        if (pos >= len) {
            return DASM386_ERR_TRUNCATED;
        }
        opcode = code[pos++];
        flags = s_op2_flags[opcode];
    } else {
        flags = s_op1_flags[opcode];
    }

    g_last_opcode = (uint32_t)opcode;
    g_last_is_0f  = is0f;

    /* ModR/M, SIB, and displacement */
    if (flags & OP_MODRM) {
        if (pos >= len) {
            return DASM386_ERR_TRUNCATED;
        }
        modrm = code[pos++];
        modrm_reg = dasm386_modrm_reg(modrm);
        g_last_has_modrm = 1u;
        g_last_modrm = (uint32_t)modrm;

        if (dasm386_needs_sib(modrm, addr32)) {
            if (pos >= len) {
                return DASM386_ERR_TRUNCATED;
            }
            sib = code[pos++];
            g_last_has_sib = 1u;
            g_last_sib = (uint32_t)sib;
        }

        disp_kind = dasm386_disp_kind(modrm, sib, addr32);
        disp_len = disp_len_from_kind(disp_kind);
        if (pos + disp_len > len) {
            return DASM386_ERR_TRUNCATED;
        }

        g_last_disp_kind = disp_kind;
        g_last_disp_len  = disp_len;
        g_last_default_seg = dasm386_default_seg(modrm, sib, addr32);

        if (disp_kind == DASM386_D_Z16) {
            g_last_disp = (int32_t)read_unsigned_le16(&code[pos]);
        } else if (disp_len > 0u) {
            g_last_disp = read_signed_le(&code[pos], disp_len);
        } else {
            g_last_disp = 0;
        }
        pos += disp_len;
    }

    /* Immediate / relative / moffs / far pointer lengths */
    if (flags & OP_IB) {
        imm_len += 1u;
    }
    if (flags & OP_IW) {
        imm_len += 2u;
    }
    if (flags & OP_IZ) {
        imm_len += op32 ? 4u : 2u;
    }
    if (flags & OP_MOFFS) {
        imm_len += addr32 ? 4u : 2u;
    }
    if (flags & OP_AP) {
        imm_len += op32 ? 6u : 4u;
    }
    if (flags & OP_GRP_F6) {
        if (modrm_reg == 0u || modrm_reg == 1u) {
            imm_len += (opcode == 0xF6u) ? 1u : (op32 ? 4u : 2u);
        }
    }

    if (pos + imm_len > len) {
        return DASM386_ERR_TRUNCATED;
    }

    /* Detect relative control-flow instructions */
    if (!is0f) {
        if ((opcode >= 0x70u && opcode <= 0x7Fu) ||
            (opcode >= 0xE0u && opcode <= 0xE3u) ||
            opcode == 0xEBu) {
            is_rel = 1u;
            rel_width = 1u;
            rel_off = pos;
        } else if (opcode == 0xE8u || opcode == 0xE9u) {
            is_rel = 1u;
            rel_width = op32 ? 4u : 2u;
            rel_off = pos;
        }
    } else if (opcode >= 0x80u && opcode <= 0x8Fu) {
        is_rel = 1u;
        rel_width = op32 ? 4u : 2u;
        rel_off = pos;
    }

    if (is_rel) {
        g_last_is_rel_branch = 1u;
        g_last_rel_width = rel_width;
        g_last_rel_disp = read_signed_le(&code[rel_off], rel_width);
    }

    pos += imm_len;
    if (pos > DASM386_MAX_INST_LEN) {
        return DASM386_ERR_TOO_LONG;
    }

    g_last_imm_len  = imm_len;
    g_last_inst_len = pos;
    g_last_class    = dasm386_mnemonic_class(opcode, is0f, (uint8_t)modrm_reg);
    return (int32_t)pos;
}

DASM386_EXPORT int32_t dasm386_decode_buf(uint32_t len, uint32_t is32) {
    if (len > DASM386_BUF_CAP) {
        len = DASM386_BUF_CAP;
    }
    return dasm386_decode_len(g_dasm_buf, len, is32);
}

/* Control-flow target calculator for relative JMP/Jcc/CALL/LOOP */
DASM386_EXPORT uint32_t dasm386_calc_rel_target(uint32_t eip, uint32_t inst_len, int32_t disp, uint32_t op32) {
    uint32_t next_ip = eip + inst_len;
    uint32_t target = next_ip + (uint32_t)disp;
    return op32 ? target : (target & 0xFFFFu);
}

DASM386_EXPORT uint32_t dasm386_is_rel_branch_buf(uint32_t len, uint32_t is32) {
    int32_t res = dasm386_decode_buf(len, is32);
    if (res < 0) {
        return 0u;
    }
    return g_last_is_rel_branch;
}

DASM386_EXPORT uint32_t dasm386_branch_target_buf(uint32_t eip, uint32_t len, uint32_t is32) {
    int32_t res = dasm386_decode_buf(len, is32);
    if (res < 0 || !g_last_is_rel_branch) {
        return 0xFFFFFFFFu;
    }
    return dasm386_calc_rel_target(eip, (uint32_t)res, g_last_rel_disp, (g_last_op_size == 32u) ? 1u : 0u);
}

/* Last-decode state accessors */
DASM386_EXPORT uint32_t dasm386_last_prefix_len(void)    { return g_last_prefix_len; }
DASM386_EXPORT uint32_t dasm386_last_prefix_flags(void)  { return g_last_prefix_flags; }
DASM386_EXPORT uint32_t dasm386_last_seg_override(void)  { return g_last_seg_override; }
DASM386_EXPORT uint32_t dasm386_last_op_size(void)       { return g_last_op_size; }
DASM386_EXPORT uint32_t dasm386_last_addr_size(void)     { return g_last_addr_size; }
DASM386_EXPORT uint32_t dasm386_last_opcode(void)        { return g_last_opcode; }
DASM386_EXPORT uint32_t dasm386_last_is_0f(void)         { return g_last_is_0f; }
DASM386_EXPORT uint32_t dasm386_last_has_modrm(void)     { return g_last_has_modrm; }
DASM386_EXPORT uint32_t dasm386_last_modrm(void)         { return g_last_modrm; }
DASM386_EXPORT uint32_t dasm386_last_has_sib(void)       { return g_last_has_sib; }
DASM386_EXPORT uint32_t dasm386_last_sib(void)           { return g_last_sib; }
DASM386_EXPORT uint32_t dasm386_last_disp_kind(void)     { return g_last_disp_kind; }
DASM386_EXPORT uint32_t dasm386_last_disp_len(void)      { return g_last_disp_len; }
DASM386_EXPORT int32_t  dasm386_last_disp(void)          { return g_last_disp; }
DASM386_EXPORT uint32_t dasm386_last_imm_len(void)       { return g_last_imm_len; }
DASM386_EXPORT uint32_t dasm386_last_inst_len(void)      { return g_last_inst_len; }
DASM386_EXPORT uint32_t dasm386_last_class(void)         { return g_last_class; }
DASM386_EXPORT uint32_t dasm386_last_default_seg(void)   { return g_last_default_seg; }
DASM386_EXPORT uint32_t dasm386_last_is_rel_branch(void) { return g_last_is_rel_branch; }
DASM386_EXPORT int32_t  dasm386_last_rel_disp(void)      { return g_last_rel_disp; }
DASM386_EXPORT uint32_t dasm386_last_rel_width(void)     { return g_last_rel_width; }
