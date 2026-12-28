/*
 * Windows XP SP1 (NT 5.1) SoftPC Debug and Branch Trace Helpers
 * Freestanding C port to wasm32-unknown-unknown.
 *
 * Source references in NT 5.1 tree:
 *   base/mvdm/softpc.new/base/debug/btrace.c   (back-trace buffer, DUMP_* flags)
 *   base/mvdm/softpc.new/base/debug/dasm.c     (x86 real-mode opcode decoder)
 *   base/mvdm/softpc.new/base/debug/ega_dump.c (EGA 4-plane state & bin_table)
 *   base/mvdm/softpc.new/base/debug/debuggng.c (mode_strings[37] EGA/CGA names)
 *   base/mvdm/softpc.new/base/inc/trace.h      (DUMP_*, io_verbose, sub_io_verbose)
 *   base/mvdm/softpc.new/base/inc/debug.h      (note_trace* / sub_note_trace* masks)
 */

#include <stdint.h>

#define SPDBG_EXPORT __attribute__((visibility("default")))

/* --------------------------------------------------------------------------
 * Constants from base/mvdm/softpc.new/base/inc/trace.h
 * -------------------------------------------------------------------------- */

#define SPDBG_DUMP_NONE      0x00u
#define SPDBG_DUMP_REG       0x01u
#define SPDBG_DUMP_CODE      0x02u
#define SPDBG_DUMP_SCREEN    0x04u
#define SPDBG_DUMP_FLAGS     0x08u
#define SPDBG_DUMP_INST      0x10u
#define SPDBG_DUMP_CSIP      0x20u
#define SPDBG_DUMP_NPX       0x40u
#define SPDBG_LAST_DEST      0x80u
#define SPDBG_DUMP_ALL       0xFFu

/* io_verbose flags from trace.h */
#define SPDBG_GENERAL_VERBOSE     0x00000001u
#define SPDBG_TIMER_VERBOSE       0x00000002u
#define SPDBG_ICA_VERBOSE         0x00000004u
#define SPDBG_CGA_VERBOSE         0x00000008u
#define SPDBG_FLA_VERBOSE         0x00000010u
#define SPDBG_HDA_VERBOSE         0x00000020u
#define SPDBG_RS232_VERBOSE       0x00000040u
#define SPDBG_PRINTER_VERBOSE     0x00000080u
#define SPDBG_PPI_VERBOSE         0x00000100u
#define SPDBG_DMA_VERBOSE         0x00000200u
#define SPDBG_GFI_VERBOSE         0x00000400u
#define SPDBG_MOUSE_VERBOSE       0x00000800u
#define SPDBG_MDA_VERBOSE         0x00001000u
#define SPDBG_ICA_VERBOSE_LOCK    0x00002000u
#define SPDBG_DISKBIOS_VERBOSE    0x00004000u
#define SPDBG_EGA_PORTS_VERBOSE   0x00008000u
#define SPDBG_EGA_WRITE_VERBOSE   0x00010000u
#define SPDBG_EGA_READ_VERBOSE    0x00020000u
#define SPDBG_EGA_DISPLAY_VERBOSE 0x00040000u
#define SPDBG_EGA_ROUTINE_ENTRY   0x00080000u
#define SPDBG_EGA_VERY_VERBOSE    0x000F8000u
#define SPDBG_FLOPBIOS_VERBOSE    0x00100000u
#define SPDBG_AT_KBD_VERBOSE      0x00200000u
#define SPDBG_BIOS_KB_VERBOSE     0x00400000u
#define SPDBG_CMOS_VERBOSE        0x00800000u
#define SPDBG_HUNTER_VERBOSE      0x01000000u
#define SPDBG_PTY_VERBOSE         0x02000000u
#define SPDBG_GEN_DRVR_VERBOSE    0x04000000u
#define SPDBG_HERC_VERBOSE        0x08000000u
#define SPDBG_IPC_VERBOSE         0x10000000u
#define SPDBG_LIM_VERBOSE         0x20000000u
#define SPDBG_HFX_VERBOSE         0x40000000u
#define SPDBG_NET_VERBOSE         0x80000000u
#define SPDBG_IO_VERBOSE_ALL      0xFFFFFFFFu

/* sub_io_verbose flags from trace.h (bits 0..21) */
#define SPDBG_SUB_MAP_VERBOSE      0x00000001u
#define SPDBG_SUB_IOS_VERBOSE      0x00004000u
#define SPDBG_SUB_HWCPU_VERBOSE    0x00080000u
#define SPDBG_SUB_API_VERBOSE      0x00200000u
#define SPDBG_SUB_VERBOSE_VALID    0x003FFFFFu

/* High-level SoftPC trace flag groups */
#define SPDBG_GRP_IO      0x0001u
#define SPDBG_GRP_VIDEO   0x0002u
#define SPDBG_GRP_BIOS    0x0004u
#define SPDBG_GRP_DISK    0x0008u
#define SPDBG_GRP_GFI     0x0010u
#define SPDBG_GRP_FLOPPY  0x0020u
#define SPDBG_GRP_ICA     0x0040u
#define SPDBG_GRP_DMA     0x0080u
#define SPDBG_GRP_COMMS   0x0100u
#define SPDBG_GRP_CPU     0x0200u
#define SPDBG_GRP_VERBOSE 0x0400u
#define SPDBG_GRP_VALID   0x07FFu

/* Branch trace ring buffer constants (btrace.c concept) */
#define SPDBG_BTRACE_CAP      64u
#define SPDBG_BR_NONE          0u
#define SPDBG_BR_JMP           1u
#define SPDBG_BR_CALL          2u
#define SPDBG_BR_RET           3u
#define SPDBG_BR_INT           4u
#define SPDBG_BR_IRET          5u
#define SPDBG_BR_LOOP          6u
#define SPDBG_BR_MAX           6u

/* x86 real-mode opcode categories (dasm.c) */
#define SPDBG_OP_UNKNOWN       0u
#define SPDBG_OP_DATA_MOVE     1u
#define SPDBG_OP_ALU           2u
#define SPDBG_OP_BRANCH        3u
#define SPDBG_OP_CALL_RET      4u
#define SPDBG_OP_STACK         5u
#define SPDBG_OP_STRING        6u
#define SPDBG_OP_IO            7u
#define SPDBG_OP_INTERRUPT     8u
#define SPDBG_OP_PREFIX        9u
#define SPDBG_OP_SYSTEM       10u

/* --------------------------------------------------------------------------
 * Static storage (avoid large wasm32 stack frames and memcpy/memset imports)
 * -------------------------------------------------------------------------- */

typedef struct {
    uint32_t from_cs;
    uint32_t from_ip;
    uint32_t to_cs;
    uint32_t to_ip;
    uint32_t flags;
} spdbg_btrace_entry_t;

static spdbg_btrace_entry_t g_btrace_ring[SPDBG_BTRACE_CAP];
static uint32_t g_btrace_head = 0u;
static uint32_t g_btrace_count = 0u;
static uint32_t g_btrace_overflow = 0u;

static uint32_t g_io_verbose = 0u;
static uint32_t g_sub_io_verbose = 0u;

/* Static buffer for formatted EGA plane dump row (null-terminated ASCII) */
#define SPDBG_EGA_ROW_CAP 64u
static uint8_t g_ega_row[SPDBG_EGA_ROW_CAP];
static uint32_t g_ega_row_len = 0u;

static const uint8_t g_hex_digits[16] = {
    '0', '1', '2', '3', '4', '5', '6', '7',
    '8', '9', 'A', 'B', 'C', 'D', 'E', 'F'
};

/* Mode names copied verbatim from base/mvdm/softpc.new/base/debug/debuggng.c */
#define SPDBG_EGA_MODE_COUNT 37u
static const char g_mode_strings[SPDBG_EGA_MODE_COUNT][20] = {
    "EGA_HI_SP",
    "EGA_HI_SP_WR",
    "EGA_MED_SP",
    "EGA_MED_SP_WR",
    "EGA_LO_SP",
    "EGA_LO_SP_WR",
    "EGA_HI",
    "EGA_HI_WR",
    "EGA_MED",
    "EGA_MED_WR",
    "EGA_LO",
    "EGA_LO_WR",
    "EGA_HI_FUN",
    "EGA_MED_FUN",
    "EGA_LO_FUN",
    "EGA_TEXT_40",
    "EGA_TEXT_40_WR",
    "EGA_TEXT_40_SP",
    "EGA_TEXT_40_SP_WR",
    "CGA_TEXT_40",
    "CGA_TEXT_40_WR",
    "CGA_TEXT_40_SP",
    "CGA_TEXT_40_SP_WR",
    "TEXT_40_FUN",
    "EGA_TEXT_80",
    "EGA_TEXT_80_WR",
    "EGA_TEXT_80_SP",
    "EGA_TEXT_80_SP_WR",
    "CGA_TEXT_80",
    "CGA_TEXT_80_WR",
    "CGA_TEXT_80_SP",
    "CGA_TEXT_80_SP_WR",
    "TEXT_80_FUN",
    "CGA_HI",
    "CGA_HI_FUN",
    "CGA_MED",
    "CGA_MED_FUN"
};

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

/* --------------------------------------------------------------------------
 * 1. Branch trace circular ring buffer (64 entries)
 * -------------------------------------------------------------------------- */

SPDBG_EXPORT void spdbg_btrace_clear(void) {
    uint32_t i;
    for (i = 0u; i < SPDBG_BTRACE_CAP; i++) {
        g_btrace_ring[i].from_cs = 0u;
        g_btrace_ring[i].from_ip = 0u;
        g_btrace_ring[i].to_cs = 0u;
        g_btrace_ring[i].to_ip = 0u;
        g_btrace_ring[i].flags = 0u;
    }
    g_btrace_head = 0u;
    g_btrace_count = 0u;
    g_btrace_overflow = 0u;
}

SPDBG_EXPORT uint32_t spdbg_btrace_capacity(void) {
    return SPDBG_BTRACE_CAP;
}

SPDBG_EXPORT uint32_t spdbg_btrace_count(void) {
    return g_btrace_count;
}

SPDBG_EXPORT uint32_t spdbg_btrace_overflow(void) {
    return g_btrace_overflow;
}

SPDBG_EXPORT uint32_t spdbg_btrace_record(
    uint32_t from_cs,
    uint32_t from_ip,
    uint32_t to_cs,
    uint32_t to_ip,
    uint32_t flags
) {
    uint32_t idx = g_btrace_head;
    g_btrace_ring[idx].from_cs = from_cs & 0xFFFFu;
    g_btrace_ring[idx].from_ip = from_ip & 0xFFFFu;
    g_btrace_ring[idx].to_cs = to_cs & 0xFFFFu;
    g_btrace_ring[idx].to_ip = to_ip & 0xFFFFu;
    g_btrace_ring[idx].flags = flags;

    g_btrace_head = (idx + 1u) & (SPDBG_BTRACE_CAP - 1u);
    if (g_btrace_count < SPDBG_BTRACE_CAP) {
        g_btrace_count++;
    } else {
        g_btrace_overflow++;
    }
    return g_btrace_count;
}

static uint32_t btrace_slot_for_age(uint32_t age, uint32_t *out_idx) {
    if (age >= g_btrace_count) {
        return 0u;
    }
    *out_idx = (g_btrace_head + SPDBG_BTRACE_CAP - 1u - age) & (SPDBG_BTRACE_CAP - 1u);
    return 1u;
}

/* Writes 5 uint32_t words: from_cs, from_ip, to_cs, to_ip, flags. */
SPDBG_EXPORT uint32_t spdbg_btrace_get_recent(uint32_t age, uint32_t *out_words) {
    uint32_t idx;
    if (out_words == (uint32_t *)0) {
        return 0u;
    }
    if (!btrace_slot_for_age(age, &idx)) {
        return 0u;
    }
    out_words[0] = g_btrace_ring[idx].from_cs;
    out_words[1] = g_btrace_ring[idx].from_ip;
    out_words[2] = g_btrace_ring[idx].to_cs;
    out_words[3] = g_btrace_ring[idx].to_ip;
    out_words[4] = g_btrace_ring[idx].flags;
    return 1u;
}

SPDBG_EXPORT uint32_t spdbg_btrace_recent_from_cs(uint32_t age) {
    uint32_t idx;
    return btrace_slot_for_age(age, &idx) ? g_btrace_ring[idx].from_cs : 0u;
}

SPDBG_EXPORT uint32_t spdbg_btrace_recent_from_ip(uint32_t age) {
    uint32_t idx;
    return btrace_slot_for_age(age, &idx) ? g_btrace_ring[idx].from_ip : 0u;
}

SPDBG_EXPORT uint32_t spdbg_btrace_recent_to_cs(uint32_t age) {
    uint32_t idx;
    return btrace_slot_for_age(age, &idx) ? g_btrace_ring[idx].to_cs : 0u;
}

SPDBG_EXPORT uint32_t spdbg_btrace_recent_to_ip(uint32_t age) {
    uint32_t idx;
    return btrace_slot_for_age(age, &idx) ? g_btrace_ring[idx].to_ip : 0u;
}

SPDBG_EXPORT uint32_t spdbg_btrace_recent_flags(uint32_t age) {
    uint32_t idx;
    return btrace_slot_for_age(age, &idx) ? g_btrace_ring[idx].flags : 0u;
}

SPDBG_EXPORT uint32_t spdbg_btrace_kind_of(uint32_t flags) {
    uint32_t k = flags & 0x0Fu;
    return (k <= SPDBG_BR_MAX) ? k : SPDBG_BR_NONE;
}

/* --------------------------------------------------------------------------
 * 2. x86 real-mode opcode category classifier (based on dasm.c)
 * -------------------------------------------------------------------------- */

SPDBG_EXPORT uint32_t spdbg_classify_opcode(uint32_t opcode) {
    uint32_t op = opcode & 0xFFu;

    /* Segment, operand/address size, LOCK, REP/REPNE prefixes */
    if (op == 0x26u || op == 0x2Eu || op == 0x36u || op == 0x3Eu ||
        op == 0x64u || op == 0x65u || op == 0x66u || op == 0x67u ||
        op == 0xF0u || op == 0xF2u || op == 0xF3u) {
        return SPDBG_OP_PREFIX;
    }

    /* Interrupts and BOUND */
    if (op == 0x62u || op == 0xCCu || op == 0xCDu || op == 0xCEu || op == 0xCFu) {
        return SPDBG_OP_INTERRUPT;
    }

    /* Call / Ret / Enter / Leave */
    if (op == 0x9Au || op == 0xC2u || op == 0xC3u ||
        op == 0xC8u || op == 0xC9u || op == 0xCAu ||
        op == 0xCBu || op == 0xE8u) {
        return SPDBG_OP_CALL_RET;
    }

    /* Branches: Jcc (70..7F), LOOP (E0..E2), JCXZ (E3), JMP (E9..EB) */
    if ((op >= 0x70u && op <= 0x7Fu) ||
        op == 0xE0u || op == 0xE1u || op == 0xE2u || op == 0xE3u ||
        op == 0xE9u || op == 0xEAu || op == 0xEBu) {
        return SPDBG_OP_BRANCH;
    }

    /* Port I/O */
    if (op == 0xE4u || op == 0xE5u || op == 0xE6u || op == 0xE7u ||
        op == 0xECu || op == 0xEDu || op == 0xEEu || op == 0xEFu) {
        return SPDBG_OP_IO;
    }

    /* String operations (including INS/OUTS) */
    if ((op >= 0x6Cu && op <= 0x6Fu) ||
        (op >= 0xA4u && op <= 0xA7u) ||
        (op >= 0xAAu && op <= 0xAFu)) {
        return SPDBG_OP_STRING;
    }

    /* Stack operations */
    if (op == 0x06u || op == 0x07u || op == 0x0Eu ||
        op == 0x16u || op == 0x17u || op == 0x1Eu || op == 0x1Fu ||
        (op >= 0x50u && op <= 0x5Fu) ||
        op == 0x60u || op == 0x61u || op == 0x68u || op == 0x6Au ||
        op == 0x8Fu || op == 0x9Cu || op == 0x9Du) {
        return SPDBG_OP_STACK;
    }

    /* Data move / register exchange / load pointer / convert */
    if ((op >= 0x88u && op <= 0x8Eu) ||
        (op >= 0x91u && op <= 0x99u) ||
        (op >= 0xA0u && op <= 0xA3u) ||
        (op >= 0xB0u && op <= 0xBFu) ||
        op == 0x9Eu || op == 0x9Fu ||
        op == 0xC4u || op == 0xC5u || op == 0xC6u || op == 0xC7u ||
        op == 0xD7u) {
        return SPDBG_OP_DATA_MOVE;
    }

    /* System / control / escape / NOP */
    if (op == 0x0Fu || op == 0x63u || op == 0x90u || op == 0x9Bu ||
        op == 0xD6u || (op >= 0xD8u && op <= 0xDFu) ||
        op == 0xF1u || op == 0xF4u || op == 0xF5u ||
        (op >= 0xF8u && op <= 0xFDu)) {
        return SPDBG_OP_SYSTEM;
    }

    /* ALU / INC / DEC / TEST / Shifts / Group 1, 2, 3, 4, 5 */
    if ((op <= 0x3Du && (op & 0x07u) <= 0x05u) ||
        op == 0x27u || op == 0x2Fu || op == 0x37u || op == 0x3Fu ||
        (op >= 0x40u && op <= 0x4Fu) ||
        op == 0x69u || op == 0x6Bu ||
        (op >= 0x80u && op <= 0x87u) ||
        op == 0xA8u || op == 0xA9u ||
        op == 0xC0u || op == 0xC1u ||
        (op >= 0xD0u && op <= 0xD5u) ||
        op == 0xF6u || op == 0xF7u || op == 0xFEu || op == 0xFFu) {
        return SPDBG_OP_ALU;
    }

    return SPDBG_OP_UNKNOWN;
}

SPDBG_EXPORT uint32_t spdbg_opcode_is_prefix(uint32_t opcode) {
    return (spdbg_classify_opcode(opcode) == SPDBG_OP_PREFIX) ? 1u : 0u;
}

SPDBG_EXPORT uint32_t spdbg_opcode_is_branch_or_call(uint32_t opcode) {
    uint32_t cat = spdbg_classify_opcode(opcode);
    return (cat == SPDBG_OP_BRANCH || cat == SPDBG_OP_CALL_RET ||
            cat == SPDBG_OP_INTERRUPT) ? 1u : 0u;
}

SPDBG_EXPORT uint32_t spdbg_opcode_to_branch_kind(uint32_t opcode) {
    uint32_t op = opcode & 0xFFu;
    if ((op >= 0x70u && op <= 0x7Fu) || op == 0xE9u || op == 0xEAu || op == 0xEBu) {
        return SPDBG_BR_JMP;
    }
    if (op >= 0xE0u && op <= 0xE3u) {
        return SPDBG_BR_LOOP;
    }
    if (op == 0xE8u || op == 0x9Au) {
        return SPDBG_BR_CALL;
    }
    if (op == 0xC2u || op == 0xC3u || op == 0xCAu || op == 0xCBu) {
        return SPDBG_BR_RET;
    }
    if (op == 0xCCu || op == 0xCDu || op == 0xCEu) {
        return SPDBG_BR_INT;
    }
    if (op == 0xCFu) {
        return SPDBG_BR_IRET;
    }
    return SPDBG_BR_NONE;
}

/* --------------------------------------------------------------------------
 * 3. EGA 4-plane bit extraction and row formatting (ega_dump.c, debuggng.c)
 * -------------------------------------------------------------------------- */

/* bit_pos: 0 = MSB (leftmost pixel, bit 7) .. 7 = LSB (rightmost pixel, bit 0) */
SPDBG_EXPORT uint32_t spdbg_ega_pixel(
    uint32_t p0,
    uint32_t p1,
    uint32_t p2,
    uint32_t p3,
    uint32_t bit_pos
) {
    uint32_t shift;
    uint32_t color;
    if (bit_pos > 7u) {
        return 0xFFFFFFFFu;
    }
    shift = 7u - bit_pos;
    color  = ((p0 >> shift) & 1u);
    color |= ((p1 >> shift) & 1u) << 1u;
    color |= ((p2 >> shift) & 1u) << 2u;
    color |= ((p3 >> shift) & 1u) << 3u;
    return color;
}

SPDBG_EXPORT uint32_t spdbg_ega_unpack_8pixels(
    uint32_t p0,
    uint32_t p1,
    uint32_t p2,
    uint32_t p3,
    uint8_t *out8
) {
    uint32_t i;
    if (out8 == (uint8_t *)0) {
        return 0u;
    }
    for (i = 0u; i < 8u; i++) {
        out8[i] = (uint8_t)spdbg_ega_pixel(p0, p1, p2, p3, i);
    }
    return 8u;
}

static uint32_t append_hex_byte(uint8_t *buf, uint32_t pos, uint32_t val) {
    buf[pos++] = g_hex_digits[(val >> 4u) & 0x0Fu];
    buf[pos++] = g_hex_digits[val & 0x0Fu];
    return pos;
}

/*
 * Formats: "XXXX: XX XX XX XX | HHHHHHHH"
 * where XXXX is the 16-bit offset, the four XX bytes are planes 0..3,
 * and HHHHHHHH are the 8 extracted EGA pixel color nibbles (0..F).
 */
SPDBG_EXPORT uint32_t spdbg_ega_format_row(
    uint32_t addr,
    uint32_t p0,
    uint32_t p1,
    uint32_t p2,
    uint32_t p3
) {
    uint32_t pos = 0u;
    uint32_t i;
    zero_bytes(g_ega_row, SPDBG_EGA_ROW_CAP);

    pos = append_hex_byte(g_ega_row, pos, (addr >> 8u) & 0xFFu);
    pos = append_hex_byte(g_ega_row, pos, addr & 0xFFu);
    g_ega_row[pos++] = ':';
    g_ega_row[pos++] = ' ';

    pos = append_hex_byte(g_ega_row, pos, p0 & 0xFFu);
    g_ega_row[pos++] = ' ';
    pos = append_hex_byte(g_ega_row, pos, p1 & 0xFFu);
    g_ega_row[pos++] = ' ';
    pos = append_hex_byte(g_ega_row, pos, p2 & 0xFFu);
    g_ega_row[pos++] = ' ';
    pos = append_hex_byte(g_ega_row, pos, p3 & 0xFFu);
    g_ega_row[pos++] = ' ';
    g_ega_row[pos++] = '|';
    g_ega_row[pos++] = ' ';

    for (i = 0u; i < 8u; i++) {
        uint32_t px = spdbg_ega_pixel(p0, p1, p2, p3, i);
        g_ega_row[pos++] = g_hex_digits[px & 0x0Fu];
    }

    g_ega_row[pos] = 0u;
    g_ega_row_len = pos;
    return pos;
}

SPDBG_EXPORT const uint8_t *spdbg_ega_row_ptr(void) {
    return g_ega_row;
}

SPDBG_EXPORT uint32_t spdbg_ega_row_len(void) {
    return g_ega_row_len;
}

SPDBG_EXPORT uint32_t spdbg_ega_row_byte(uint32_t idx) {
    if (idx >= SPDBG_EGA_ROW_CAP) {
        return 0u;
    }
    return (uint32_t)g_ega_row[idx];
}

SPDBG_EXPORT uint32_t spdbg_ega_mode_count(void) {
    return SPDBG_EGA_MODE_COUNT;
}

SPDBG_EXPORT uint32_t spdbg_ega_mode_name_byte(uint32_t mode_idx, uint32_t char_idx) {
    if (mode_idx >= SPDBG_EGA_MODE_COUNT || char_idx >= 20u) {
        return 0u;
    }
    return (uint32_t)(uint8_t)g_mode_strings[mode_idx][char_idx];
}

/* --------------------------------------------------------------------------
 * 4. SoftPC trace-flag bitmask validator (trace.h)
 * -------------------------------------------------------------------------- */

SPDBG_EXPORT uint32_t spdbg_validate_dump_flags(uint32_t dump_mask) {
    return ((dump_mask & ~SPDBG_DUMP_ALL) == 0u) ? 1u : 0u;
}

SPDBG_EXPORT uint32_t spdbg_validate_io_verbose(uint32_t io_mask) {
    /* All 32 bits are assigned in NT 5.1 trace.h (GENERAL..NET_VERBOSE). */
    (void)io_mask;
    return 1u;
}

SPDBG_EXPORT uint32_t spdbg_validate_sub_verbose(uint32_t sub_mask) {
    return ((sub_mask & ~SPDBG_SUB_VERBOSE_VALID) == 0u) ? 1u : 0u;
}

SPDBG_EXPORT uint32_t spdbg_validate_group_flags(uint32_t group_mask) {
    return ((group_mask & ~SPDBG_GRP_VALID) == 0u) ? 1u : 0u;
}

SPDBG_EXPORT void spdbg_set_io_verbose(uint32_t io_mask) {
    g_io_verbose = io_mask;
}

SPDBG_EXPORT uint32_t spdbg_get_io_verbose(void) {
    return g_io_verbose;
}

SPDBG_EXPORT uint32_t spdbg_set_sub_verbose(uint32_t sub_mask) {
    if ((sub_mask & ~SPDBG_SUB_VERBOSE_VALID) != 0u) {
        return 0u;
    }
    g_sub_io_verbose = sub_mask;
    return 1u;
}

SPDBG_EXPORT uint32_t spdbg_get_sub_verbose(void) {
    return g_sub_io_verbose;
}

SPDBG_EXPORT uint32_t spdbg_trace_flag_group(uint32_t io_mask) {
    uint32_t grp = 0u;
    if (io_mask & (SPDBG_GENERAL_VERBOSE | SPDBG_TIMER_VERBOSE |
                   SPDBG_PRINTER_VERBOSE | SPDBG_PPI_VERBOSE |
                   SPDBG_MOUSE_VERBOSE | SPDBG_AT_KBD_VERBOSE |
                   SPDBG_CMOS_VERBOSE | SPDBG_GEN_DRVR_VERBOSE)) {
        grp |= SPDBG_GRP_IO;
    }
    if (io_mask & (SPDBG_CGA_VERBOSE | SPDBG_MDA_VERBOSE |
                   SPDBG_EGA_VERY_VERBOSE | SPDBG_HERC_VERBOSE)) {
        grp |= SPDBG_GRP_VIDEO;
    }
    if (io_mask & (SPDBG_DISKBIOS_VERBOSE | SPDBG_FLOPBIOS_VERBOSE |
                   SPDBG_BIOS_KB_VERBOSE)) {
        grp |= SPDBG_GRP_BIOS;
    }
    if (io_mask & (SPDBG_HDA_VERBOSE | SPDBG_DISKBIOS_VERBOSE)) {
        grp |= SPDBG_GRP_DISK;
    }
    if (io_mask & SPDBG_GFI_VERBOSE) {
        grp |= SPDBG_GRP_GFI;
    }
    if (io_mask & (SPDBG_FLA_VERBOSE | SPDBG_FLOPBIOS_VERBOSE)) {
        grp |= SPDBG_GRP_FLOPPY;
    }
    if (io_mask & (SPDBG_ICA_VERBOSE | SPDBG_ICA_VERBOSE_LOCK)) {
        grp |= SPDBG_GRP_ICA;
    }
    if (io_mask & SPDBG_DMA_VERBOSE) {
        grp |= SPDBG_GRP_DMA;
    }
    if (io_mask & (SPDBG_RS232_VERBOSE | SPDBG_PTY_VERBOSE |
                   SPDBG_IPC_VERBOSE | SPDBG_NET_VERBOSE)) {
        grp |= SPDBG_GRP_COMMS;
    }
    if (io_mask & (SPDBG_HUNTER_VERBOSE | SPDBG_LIM_VERBOSE |
                   SPDBG_HFX_VERBOSE)) {
        grp |= SPDBG_GRP_CPU;
    }
    if (io_mask != 0u) {
        grp |= SPDBG_GRP_VERBOSE;
    }
    return grp;
}
