/*
 * NT 5.1 (Windows XP SP1) DOS DEBUG core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/debug/debug.inc:
 *       BUFLEN (80), BPMAX (10), REGTABLEN (14), OPBUFLEN (35),
 *       CHAR_BLANK, CHAR_TAB, CHAR_COLON, CHAR_COMMA, CHAR_MINUS,
 *       SINGLE_QUOTE, DOUBLE_QUOTE, UPPER_L
 *   - base/mvdm/dos/v86/cmd/debug/debug.asm:
 *       COMTAB ('?'..'Z' dispatch table), HEXADD (16-bit sum and diff)
 *   - base/mvdm/dos/v86/cmd/debug/debems.asm:
 *       DEBEMS (XA, XD, XM, XS subcommand dispatch)
 *   - base/mvdm/dos/v86/cmd/debug/debcom1.asm:
 *       HEXCHK, GETHX, GETHX1, GET_ADDRESS, SEGLET ("CSED"),
 *       DSRANGE, RANGE (DEFLEN=128), LIST, LISTITEM, STRING
 *   - base/mvdm/dos/v86/cmd/debug/debcom2.asm:
 *       REG, NOTPC, FLAG, GETFLG, DISPLAY_FLAGS_2
 *   - base/mvdm/dos/v86/cmd/debug/debconst.asm:
 *       REG8, REG16, SREG, REGTAB, FLAGTAB, DISTAB,
 *       SHFTAB, IMMTAB, GRP1TAB, GRP2TAB
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static scratch buffer (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Equates from debug.inc ---- */

#define DEBUG_BUFLEN       80u
#define DEBUG_BPMAX        10u
#define DEBUG_REGTABLEN    14u
#define DEBUG_OPBUFLEN     35u
#define DEBUG_DEFLEN       128u

/* ---- Command IDs matching debug.asm COMTAB and debems.asm DEBEMS ---- */

#define DEBUG_CMD_INVALID  0u
#define DEBUG_CMD_HELP     1u   /* ? */
#define DEBUG_CMD_A        2u   /* Assemble */
#define DEBUG_CMD_C        3u   /* Compare */
#define DEBUG_CMD_D        4u   /* Dump */
#define DEBUG_CMD_E        5u   /* Enter */
#define DEBUG_CMD_F        6u   /* Fill */
#define DEBUG_CMD_G        7u   /* Go */
#define DEBUG_CMD_H        8u   /* Hex arithmetic */
#define DEBUG_CMD_I        9u   /* Input port */
#define DEBUG_CMD_L        10u  /* Load */
#define DEBUG_CMD_M        11u  /* Move */
#define DEBUG_CMD_N        12u  /* Name */
#define DEBUG_CMD_O        13u  /* Output port */
#define DEBUG_CMD_P        14u  /* Proceed (ZTRACE) */
#define DEBUG_CMD_Q        15u  /* Quit */
#define DEBUG_CMD_R        16u  /* Register */
#define DEBUG_CMD_S        17u  /* Search */
#define DEBUG_CMD_T        18u  /* Trace */
#define DEBUG_CMD_U        19u  /* Unassemble */
#define DEBUG_CMD_W        20u  /* Write */
#define DEBUG_CMD_XA       21u  /* EMS allocate */
#define DEBUG_CMD_XD       22u  /* EMS deallocate */
#define DEBUG_CMD_XM       23u  /* EMS map */
#define DEBUG_CMD_XS       24u  /* EMS status */
#define DEBUG_CMD_X_PREFIX 25u  /* Bare 'X' pending A/D/M/S */

/* ---- Argument mode constants ---- */

#define DEBUG_ARG_INVALID        0u
#define DEBUG_ARG_NONE           1u   /* Q, XS, ? */
#define DEBUG_ARG_OPT_ADDR       2u   /* A, U */
#define DEBUG_ARG_RANGE_ADDR     3u   /* C, M */
#define DEBUG_ARG_OPT_RANGE      4u   /* D */
#define DEBUG_ARG_ADDR_OPT_LIST  5u   /* E */
#define DEBUG_ARG_RANGE_LIST     6u   /* F, S */
#define DEBUG_ARG_GO             7u   /* G */
#define DEBUG_ARG_TWO_HEX        8u   /* H */
#define DEBUG_ARG_PORT           9u   /* I */
#define DEBUG_ARG_OPT_ADDR_SEC   10u  /* L, W */
#define DEBUG_ARG_OPT_FILESPEC   11u  /* N */
#define DEBUG_ARG_PORT_BYTE      12u  /* O */
#define DEBUG_ARG_OPT_COUNT_ADDR 13u  /* P, T */
#define DEBUG_ARG_OPT_REG        14u  /* R */
#define DEBUG_ARG_HEX1           15u  /* XA, XD */
#define DEBUG_ARG_HEX3           16u  /* XM */

/* ---- Register indices matching debconst.asm REGTAB ---- */

#define DEBUG_REG_AX   0u
#define DEBUG_REG_BX   1u
#define DEBUG_REG_CX   2u
#define DEBUG_REG_DX   3u
#define DEBUG_REG_SP   4u
#define DEBUG_REG_BP   5u
#define DEBUG_REG_SI   6u
#define DEBUG_REG_DI   7u
#define DEBUG_REG_DS   8u
#define DEBUG_REG_ES   9u
#define DEBUG_REG_SS   10u
#define DEBUG_REG_CS   11u
#define DEBUG_REG_IP   12u
#define DEBUG_REG_PC   13u  /* Alias for IP (debcom2.asm NOTPC) */
#define DEBUG_REG_F    14u  /* Flags pseudo-register (debcom2.asm FLAG) */
#define DEBUG_REG_NONE 0xFFFFFFFFu

/* ---- Mnemonic group table IDs matching debconst.asm ---- */

#define DEBUG_GRP_SHF  0u  /* SHFTAB */
#define DEBUG_GRP_IMM  1u  /* IMMTAB */
#define DEBUG_GRP_GRP1 2u  /* GRP1TAB */
#define DEBUG_GRP_GRP2 3u  /* GRP2TAB */

/* ---- Static scratch buffer for WASM callers ---- */

#define DEBUG_SCRATCH_SIZE 4096u
static uint8_t g_scratch[DEBUG_SCRATCH_SIZE];

WASM_EXPORT uint8_t *dbg_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t dbg_scratch_size(void) {
    return DEBUG_SCRATCH_SIZE;
}

/* ---- Internal character and string helpers (no libc) ---- */

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - (uint8_t)('a' - 'A'));
    }
    return c;
}

static uint32_t is_delim(uint8_t c) {
    /* debcom1.asm SCANP skips blanks, tabs, and commas; SCANB skips blanks/tabs. */
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' || c == (uint8_t)',');
}

static uint32_t is_blank(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t');
}

static uint32_t is_eol(uint8_t c) {
    return (c == 0u || c == (uint8_t)'\r' || c == (uint8_t)'\n');
}

static uint32_t skip_delims(const uint8_t *buf, uint32_t len, uint32_t pos) {
    while (pos < len && is_delim(buf[pos])) {
        pos++;
    }
    return pos;
}

static uint32_t skip_blanks(const uint8_t *buf, uint32_t len, uint32_t pos) {
    while (pos < len && is_blank(buf[pos])) {
        pos++;
    }
    return pos;
}

static uint32_t at_eol(const uint8_t *buf, uint32_t len, uint32_t pos) {
    pos = skip_blanks(buf, len, pos);
    return (pos >= len || is_eol(buf[pos]));
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t copy_cstr(const char *src, uint8_t *out, uint32_t out_cap) {
    uint32_t n = cstr_len(src);
    uint32_t i;
    if (!out || out_cap == 0u) {
        return 0u;
    }
    if (n >= out_cap) {
        n = out_cap - 1u;
    }
    for (i = 0u; i < n; i++) {
        out[i] = (uint8_t)src[i];
    }
    out[n] = 0u;
    return n;
}

/* ---- Hex helpers matching debcom1.asm HEXCHK / GETHX ---- */

WASM_EXPORT uint32_t dbg_hex_digit(uint8_t ch) {
    if (ch >= (uint8_t)'0' && ch <= (uint8_t)'9') {
        return (uint32_t)(ch - (uint8_t)'0');
    }
    ch = to_upper_ascii(ch);
    if (ch >= (uint8_t)'A' && ch <= (uint8_t)'F') {
        return (uint32_t)(ch - (uint8_t)'A' + 10u);
    }
    return 0xFFFFFFFFu;
}

/*
 * Parse a hexadecimal number of 1..max_digits digits (max 8).
 * Advances *pos_io past the digits. Returns 1 on success, 0 on error.
 * Matches debcom1.asm GETHX / GETHX1.
 */
WASM_EXPORT uint32_t dbg_parse_hex(
    const uint8_t *buf,
    uint32_t len,
    uint32_t max_digits,
    uint32_t *pos_io,
    uint32_t *val_out
) {
    uint32_t pos;
    uint32_t digits = 0u;
    uint32_t val = 0u;

    if (!buf || !pos_io || !val_out || max_digits == 0u || max_digits > 8u) {
        return 0u;
    }
    pos = skip_delims(buf, len, *pos_io);
    if (pos >= len) {
        return 0u;
    }
    while (pos < len) {
        uint32_t d = dbg_hex_digit(buf[pos]);
        if (d == 0xFFFFFFFFu) {
            break;
        }
        digits++;
        if (digits > max_digits) {
            return 0u;
        }
        val = (val << 4u) | d;
        pos++;
    }
    if (digits == 0u) {
        return 0u;
    }
    *pos_io = pos;
    *val_out = val;
    return 1u;
}

/* ---- Register lookup tables from debconst.asm ---- */

static const char *const k_regtab[15] = {
    "AX", "BX", "CX", "DX", "SP", "BP", "SI", "DI",
    "DS", "ES", "SS", "CS", "IP", "PC", "F"
};

static const char *const k_reg8[8] = {
    "AL", "CL", "DL", "BL", "AH", "CH", "DH", "BH"
};

static const char *const k_reg16[8] = {
    "AX", "CX", "DX", "BX", "SP", "BP", "SI", "DI"
};

static const char *const k_sreg[4] = {
    "ES", "CS", "SS", "DS"
};

WASM_EXPORT uint32_t dbg_reg_count(void) {
    return DEBUG_REGTABLEN;
}

/*
 * Lookup register name (case-insensitive) returning index 0..14
 * (AX..IP, PC, F) or DEBUG_REG_NONE (0xFFFFFFFF) if not found.
 * Matches debconst.asm REGTAB and debcom2.asm REG / FLAG.
 */
WASM_EXPORT uint32_t dbg_reg_lookup(const uint8_t *name, uint32_t len) {
    uint32_t start = 0u;
    uint32_t end;
    uint32_t n;
    uint8_t c0;
    uint8_t c1;
    uint32_t i;

    if (!name) {
        return DEBUG_REG_NONE;
    }
    start = skip_blanks(name, len, start);
    end = start;
    while (end < len && !is_delim(name[end]) && !is_eol(name[end])) {
        end++;
    }
    n = end - start;
    if (n == 1u) {
        if (to_upper_ascii(name[start]) == (uint8_t)'F') {
            return DEBUG_REG_F;
        }
        return DEBUG_REG_NONE;
    }
    if (n != 2u) {
        return DEBUG_REG_NONE;
    }
    c0 = to_upper_ascii(name[start]);
    c1 = to_upper_ascii(name[start + 1u]);
    for (i = 0u; i < 14u; i++) {
        if ((uint8_t)k_regtab[i][0] == c0 && (uint8_t)k_regtab[i][1] == c1) {
            return i;
        }
    }
    return DEBUG_REG_NONE;
}

WASM_EXPORT uint32_t dbg_reg_name(uint32_t index, uint8_t *out, uint32_t out_cap) {
    if (index > DEBUG_REG_F) {
        return 0u;
    }
    return copy_cstr(k_regtab[index], out, out_cap);
}

WASM_EXPORT uint32_t dbg_reg8_name(uint32_t index, uint8_t *out, uint32_t out_cap) {
    if (index >= 8u) {
        return 0u;
    }
    return copy_cstr(k_reg8[index], out, out_cap);
}

WASM_EXPORT uint32_t dbg_reg16_name(uint32_t index, uint8_t *out, uint32_t out_cap) {
    if (index >= 8u) {
        return 0u;
    }
    return copy_cstr(k_reg16[index], out, out_cap);
}

WASM_EXPORT uint32_t dbg_sreg_name(uint32_t index, uint8_t *out, uint32_t out_cap) {
    if (index >= 4u) {
        return 0u;
    }
    return copy_cstr(k_sreg[index], out, out_cap);
}

/* ---- FLAGS bit-name table from debconst.asm FLAGTAB ---- */

/*
 * Bit order in NT 5.1 FLAGTAB (MSB to LSB):
 *   bit 11 (OF): OV / NV
 *   bit 10 (DF): DN / UP
 *   bit  9 (IF): EI / DI
 *   bit  7 (SF): NG / PL
 *   bit  6 (ZF): ZR / NZ
 *   bit  4 (AF): AC / NA
 *   bit  2 (PF): PE / PO
 *   bit  0 (CF): CY / NC
 */
typedef struct {
    uint8_t bit;
    char set_name[3];
    char clr_name[3];
} FlagEntry;

static const FlagEntry k_flagtab[8] = {
    { 11u, "OV", "NV" },
    { 10u, "DN", "UP" },
    {  9u, "EI", "DI" },
    {  7u, "NG", "PL" },
    {  6u, "ZR", "NZ" },
    {  4u, "AC", "NA" },
    {  2u, "PE", "PO" },
    {  0u, "CY", "NC" }
};

/*
 * Format 16-bit FLAGS register into space-separated 2-letter names matching
 * debcom2.asm DISPLAY_FLAGS_2 (e.g. "NV UP EI PL NZ NA PO NC").
 * Returns length written (excluding trailing NUL), 0 if out_cap is too small.
 */
WASM_EXPORT uint32_t dbg_format_flags(uint32_t flags, uint8_t *out, uint32_t out_cap) {
    uint32_t pos = 0u;
    uint32_t i;

    /* 8 * 2 chars + 7 spaces + NUL = 24 bytes minimum */
    if (!out || out_cap < 24u) {
        return 0u;
    }
    for (i = 0u; i < 8u; i++) {
        uint32_t is_set = (flags >> k_flagtab[i].bit) & 1u;
        const char *name = is_set ? k_flagtab[i].set_name : k_flagtab[i].clr_name;
        if (i > 0u) {
            out[pos++] = (uint8_t)' ';
        }
        out[pos++] = (uint8_t)name[0];
        out[pos++] = (uint8_t)name[1];
    }
    out[pos] = 0u;
    return pos;
}

/*
 * Parse a 2-letter flag token (e.g. "OV", "NV", "CY", "NC") matching
 * debcom2.asm GETFLG. Sets *bit_mask_out and *set_val_out (1 or 0).
 * Returns 1 if recognized, 0 otherwise.
 */
WASM_EXPORT uint32_t dbg_parse_flag_token(
    const uint8_t *tok,
    uint32_t len,
    uint32_t *bit_mask_out,
    uint32_t *set_val_out
) {
    uint8_t c0;
    uint8_t c1;
    uint32_t i;

    if (!tok || len < 2u || !bit_mask_out || !set_val_out) {
        return 0u;
    }
    c0 = to_upper_ascii(tok[0]);
    c1 = to_upper_ascii(tok[1]);
    for (i = 0u; i < 8u; i++) {
        if ((uint8_t)k_flagtab[i].set_name[0] == c0 &&
            (uint8_t)k_flagtab[i].set_name[1] == c1) {
            *bit_mask_out = 1u << k_flagtab[i].bit;
            *set_val_out = 1u;
            return 1u;
        }
        if ((uint8_t)k_flagtab[i].clr_name[0] == c0 &&
            (uint8_t)k_flagtab[i].clr_name[1] == c1) {
            *bit_mask_out = 1u << k_flagtab[i].bit;
            *set_val_out = 0u;
            return 1u;
        }
    }
    return 0u;
}

/* ---- Address and range parsers from debcom1.asm ---- */

/*
 * Parse a segment register prefix matching debcom1.asm SEGLET = "CSED" + 'S'.
 * Returns DEBUG_REG_CS/SS/ES/DS or DEBUG_REG_NONE.
 */
static uint32_t match_segreg_prefix(const uint8_t *buf, uint32_t len, uint32_t pos) {
    uint8_t c0;
    uint8_t c1;

    if (pos + 2u >= len) {
        return DEBUG_REG_NONE;
    }
    c0 = to_upper_ascii(buf[pos]);
    c1 = to_upper_ascii(buf[pos + 1u]);
    if (c1 != (uint8_t)'S' || buf[pos + 2u] != (uint8_t)':') {
        return DEBUG_REG_NONE;
    }
    if (c0 == (uint8_t)'C') {
        return DEBUG_REG_CS;
    }
    if (c0 == (uint8_t)'S') {
        return DEBUG_REG_SS;
    }
    if (c0 == (uint8_t)'E') {
        return DEBUG_REG_ES;
    }
    if (c0 == (uint8_t)'D') {
        return DEBUG_REG_DS;
    }
    return DEBUG_REG_NONE;
}

/*
 * Parse address in "OFF", "SEG:OFF", or "CS:OFF" format.
 * Matches debcom1.asm GET_ADDRESS.
 * Outputs:
 *   *seg_out:        parsed literal segment, or default_seg if omitted,
 *                    or 0 if symbolic segment register (check *seg_reg_id_out).
 *   *off_out:        parsed 16-bit offset.
 *   *has_seg_out:    1 if an explicit segment or seg register was given, 0 otherwise.
 *   *seg_reg_id_out: DEBUG_REG_CS/DS/ES/SS if symbolic, DEBUG_REG_NONE otherwise.
 * Returns 1 on success, 0 on syntax error.
 */
WASM_EXPORT uint32_t dbg_parse_address(
    const uint8_t *buf,
    uint32_t len,
    uint32_t default_seg,
    uint32_t *pos_io,
    uint32_t *seg_out,
    uint32_t *off_out,
    uint32_t *has_seg_out,
    uint32_t *seg_reg_id_out
) {
    uint32_t pos;
    uint32_t seg_reg;
    uint32_t first = 0u;
    uint32_t off = 0u;

    if (!buf || !pos_io || !seg_out || !off_out || !has_seg_out || !seg_reg_id_out) {
        return 0u;
    }
    pos = skip_delims(buf, len, *pos_io);
    if (pos >= len || is_eol(buf[pos])) {
        return 0u;
    }

    seg_reg = match_segreg_prefix(buf, len, pos);
    if (seg_reg != DEBUG_REG_NONE) {
        pos += 3u;
        if (!dbg_parse_hex(buf, len, 4u, &pos, &off)) {
            return 0u;
        }
        *pos_io = pos;
        *seg_out = 0u;
        *off_out = off & 0xFFFFu;
        *has_seg_out = 1u;
        *seg_reg_id_out = seg_reg;
        return 1u;
    }

    if (!dbg_parse_hex(buf, len, 4u, &pos, &first)) {
        return 0u;
    }
    if (pos < len && buf[pos] == (uint8_t)':') {
        pos++;
        if (!dbg_parse_hex(buf, len, 4u, &pos, &off)) {
            return 0u;
        }
        *pos_io = pos;
        *seg_out = first & 0xFFFFu;
        *off_out = off & 0xFFFFu;
        *has_seg_out = 1u;
        *seg_reg_id_out = DEBUG_REG_NONE;
        return 1u;
    }

    *pos_io = pos;
    *seg_out = default_seg & 0xFFFFu;
    *off_out = first & 0xFFFFu;
    *has_seg_out = 0u;
    *seg_reg_id_out = DEBUG_REG_NONE;
    return 1u;
}

/*
 * Parse address range:
 *   "100"         -> seg=default, off=0x100, len=default_len (clamped to seg end)
 *   "CS:0100"     -> seg_reg=CS, off=0x100, len=default_len, has_seg=1
 *   "100 1FF"     -> off=0x100, len=0x100
 *   "100 L 20"    -> off=0x100, len=0x20
 * Matches debcom1.asm DSRANGE / RANGE.
 * Returns 1 on success, 0 on error (including negative range or wrap > 0x10000).
 */
WASM_EXPORT uint32_t dbg_parse_range(
    const uint8_t *buf,
    uint32_t len,
    uint32_t default_seg,
    uint32_t default_len,
    uint32_t *pos_io,
    uint32_t *seg_out,
    uint32_t *off_out,
    uint32_t *len_out,
    uint32_t *has_seg_out,
    uint32_t *seg_reg_id_out
) {
    uint32_t pos;
    uint32_t seg = 0u;
    uint32_t off = 0u;
    uint32_t has_seg = 0u;
    uint32_t seg_reg = DEBUG_REG_NONE;
    uint32_t def_len = (default_len == 0u) ? DEBUG_DEFLEN : default_len;
    uint32_t rlen = 0u;

    if (!buf || !pos_io || !seg_out || !off_out || !len_out ||
        !has_seg_out || !seg_reg_id_out) {
        return 0u;
    }
    pos = *pos_io;
    if (!dbg_parse_address(buf, len, default_seg, &pos, &seg, &off, &has_seg, &seg_reg)) {
        return 0u;
    }

    pos = skip_delims(buf, len, pos);
    if (pos < len && to_upper_ascii(buf[pos]) == (uint8_t)'L') {
        pos++;
        if (!dbg_parse_hex(buf, len, 4u, &pos, &rlen)) {
            return 0u;
        }
        /* Match debcom1.asm OKRET wrap check: off + rlen must be <= 0x10000. */
        if (off + rlen > 0x10000u) {
            return 0u;
        }
    } else if (pos < len && dbg_hex_digit(buf[pos]) != 0xFFFFFFFFu) {
        uint32_t end_off = 0u;
        if (!dbg_parse_hex(buf, len, 4u, &pos, &end_off)) {
            return 0u;
        }
        if (end_off < off) {
            return 0u;
        }
        rlen = (end_off - off) + 1u;
    } else {
        /* Match debcom1.asm GETDEF: clamp default length to rest of 64 KiB segment. */
        uint32_t room = 0x10000u - off;
        if (off == 0u) {
            rlen = def_len;
        } else if (room >= def_len) {
            rlen = def_len;
        } else {
            rlen = room;
        }
    }

    *pos_io = pos;
    *seg_out = seg;
    *off_out = off;
    *len_out = rlen;
    *has_seg_out = has_seg;
    *seg_reg_id_out = seg_reg;
    return 1u;
}

/* ---- Hex byte-stream parser matching debcom1.asm LIST / LISTITEM ---- */

/*
 * Parse a list of 1-or-2-digit hex bytes and/or quoted ASCII strings
 * (e.g. "B8 00 4C CD 21" or "48 'ello' 00") into raw bytes.
 * Returns 1 on success (with at least 1 byte parsed), 0 on error.
 */
WASM_EXPORT uint32_t dbg_parse_bytes(
    const uint8_t *buf,
    uint32_t len,
    uint8_t *out,
    uint32_t out_cap,
    uint32_t *count_out
) {
    uint32_t pos = 0u;
    uint32_t count = 0u;

    if (!buf || !out || !count_out) {
        return 0u;
    }

    while (1) {
        uint8_t ch;
        pos = skip_delims(buf, len, pos);
        if (pos >= len || is_eol(buf[pos])) {
            break;
        }
        ch = buf[pos];
        if (dbg_hex_digit(ch) != 0xFFFFFFFFu) {
            uint32_t byte_val = 0u;
            if (!dbg_parse_hex(buf, len, 2u, &pos, &byte_val)) {
                return 0u;
            }
            if (count >= out_cap) {
                return 0u;
            }
            out[count++] = (uint8_t)(byte_val & 0xFFu);
        } else if (ch == (uint8_t)'\'' || ch == (uint8_t)'"') {
            uint8_t quote = ch;
            uint32_t closed = 0u;
            pos++;
            while (pos < len) {
                uint8_t sc = buf[pos++];
                if (sc == (uint8_t)'\r' || sc == (uint8_t)'\n') {
                    return 0u;
                }
                if (sc == quote) {
                    if (pos < len && buf[pos] == quote) {
                        pos++;
                    } else {
                        closed = 1u;
                        break;
                    }
                }
                if (count >= out_cap) {
                    return 0u;
                }
                out[count++] = sc;
            }
            if (!closed) {
                return 0u;
            }
        } else {
            return 0u;
        }
    }

    if (count == 0u) {
        return 0u;
    }
    *count_out = count;
    return 1u;
}

/* ---- 16-bit hex arithmetic matching debug.asm HEXADD (H command) ---- */

WASM_EXPORT void dbg_hex_add(
    uint32_t a,
    uint32_t b,
    uint32_t *sum_out,
    uint32_t *diff_out
) {
    uint32_t x = a & 0xFFFFu;
    uint32_t y = b & 0xFFFFu;
    if (sum_out) {
        *sum_out = (x + y) & 0xFFFFu;
    }
    if (diff_out) {
        *diff_out = (x - y) & 0xFFFFu;
    }
}

WASM_EXPORT uint32_t dbg_hex_add_sum(uint32_t a, uint32_t b) {
    return ((a & 0xFFFFu) + (b & 0xFFFFu)) & 0xFFFFu;
}

WASM_EXPORT uint32_t dbg_hex_add_diff(uint32_t a, uint32_t b) {
    return ((a & 0xFFFFu) - (b & 0xFFFFu)) & 0xFFFFu;
}

/* ---- Command classifier matching debug.asm COMTAB & debems.asm DEBEMS ---- */

WASM_EXPORT uint32_t dbg_classify_char(uint8_t c) {
    c = to_upper_ascii(c);
    switch (c) {
        case '?': return DEBUG_CMD_HELP;
        case 'A': return DEBUG_CMD_A;
        case 'C': return DEBUG_CMD_C;
        case 'D': return DEBUG_CMD_D;
        case 'E': return DEBUG_CMD_E;
        case 'F': return DEBUG_CMD_F;
        case 'G': return DEBUG_CMD_G;
        case 'H': return DEBUG_CMD_H;
        case 'I': return DEBUG_CMD_I;
        case 'L': return DEBUG_CMD_L;
        case 'M': return DEBUG_CMD_M;
        case 'N': return DEBUG_CMD_N;
        case 'O': return DEBUG_CMD_O;
        case 'P': return DEBUG_CMD_P;
        case 'Q': return DEBUG_CMD_Q;
        case 'R': return DEBUG_CMD_R;
        case 'S': return DEBUG_CMD_S;
        case 'T': return DEBUG_CMD_T;
        case 'U': return DEBUG_CMD_U;
        case 'W': return DEBUG_CMD_W;
        case 'X': return DEBUG_CMD_X_PREFIX;
        default:  return DEBUG_CMD_INVALID;
    }
}

WASM_EXPORT uint32_t dbg_classify_x_sub(uint8_t sub) {
    sub = to_upper_ascii(sub);
    switch (sub) {
        case 'A': return DEBUG_CMD_XA;
        case 'D': return DEBUG_CMD_XD;
        case 'M': return DEBUG_CMD_XM;
        case 'S': return DEBUG_CMD_XS;
        default:  return DEBUG_CMD_INVALID;
    }
}

WASM_EXPORT uint32_t dbg_get_arg_mode(uint32_t cmd_id) {
    switch (cmd_id) {
        case DEBUG_CMD_HELP:
        case DEBUG_CMD_Q:
        case DEBUG_CMD_XS:
            return DEBUG_ARG_NONE;
        case DEBUG_CMD_A:
        case DEBUG_CMD_U:
            return DEBUG_ARG_OPT_ADDR;
        case DEBUG_CMD_C:
        case DEBUG_CMD_M:
            return DEBUG_ARG_RANGE_ADDR;
        case DEBUG_CMD_D:
            return DEBUG_ARG_OPT_RANGE;
        case DEBUG_CMD_E:
            return DEBUG_ARG_ADDR_OPT_LIST;
        case DEBUG_CMD_F:
        case DEBUG_CMD_S:
            return DEBUG_ARG_RANGE_LIST;
        case DEBUG_CMD_G:
            return DEBUG_ARG_GO;
        case DEBUG_CMD_H:
            return DEBUG_ARG_TWO_HEX;
        case DEBUG_CMD_I:
            return DEBUG_ARG_PORT;
        case DEBUG_CMD_L:
        case DEBUG_CMD_W:
            return DEBUG_ARG_OPT_ADDR_SEC;
        case DEBUG_CMD_N:
            return DEBUG_ARG_OPT_FILESPEC;
        case DEBUG_CMD_O:
            return DEBUG_ARG_PORT_BYTE;
        case DEBUG_CMD_P:
        case DEBUG_CMD_T:
            return DEBUG_ARG_OPT_COUNT_ADDR;
        case DEBUG_CMD_R:
            return DEBUG_ARG_OPT_REG;
        case DEBUG_CMD_XA:
        case DEBUG_CMD_XD:
            return DEBUG_ARG_HEX1;
        case DEBUG_CMD_XM:
            return DEBUG_ARG_HEX3;
        default:
            return DEBUG_ARG_INVALID;
    }
}

/*
 * Classify a full DEBUG command line into (cmd_id, arg_mode, arg_offset).
 * Returns 1 if a valid command was recognized, 0 otherwise.
 */
WASM_EXPORT uint32_t dbg_classify_cmd(
    const uint8_t *line,
    uint32_t len,
    uint32_t *cmd_id_out,
    uint32_t *arg_mode_out,
    uint32_t *arg_offset_out
) {
    uint32_t pos = 0u;
    uint32_t cmd;

    if (!line || !cmd_id_out || !arg_mode_out || !arg_offset_out) {
        return 0u;
    }
    *cmd_id_out = DEBUG_CMD_INVALID;
    *arg_mode_out = DEBUG_ARG_INVALID;
    *arg_offset_out = 0u;

    pos = skip_blanks(line, len, pos);
    if (pos >= len || is_eol(line[pos])) {
        return 0u;
    }

    cmd = dbg_classify_char(line[pos]);
    pos++;
    if (cmd == DEBUG_CMD_INVALID) {
        return 0u;
    }

    if (cmd == DEBUG_CMD_X_PREFIX) {
        pos = skip_delims(line, len, pos);
        if (pos >= len || is_eol(line[pos])) {
            return 0u;
        }
        cmd = dbg_classify_x_sub(line[pos]);
        if (cmd == DEBUG_CMD_INVALID) {
            return 0u;
        }
        pos++;
    }

    *cmd_id_out = cmd;
    *arg_mode_out = dbg_get_arg_mode(cmd);
    *arg_offset_out = pos;
    return 1u;
}

/*
 * Validate argument syntax for a classified command ID.
 * Returns 1 if arguments satisfy the command's mode, 0 otherwise.
 */
WASM_EXPORT uint32_t dbg_validate_args(
    uint32_t cmd_id,
    const uint8_t *args,
    uint32_t len
) {
    uint32_t mode = dbg_get_arg_mode(cmd_id);
    uint32_t pos = 0u;
    uint32_t seg = 0u;
    uint32_t off = 0u;
    uint32_t rlen = 0u;
    uint32_t has_seg = 0u;
    uint32_t seg_reg = DEBUG_REG_NONE;
    uint32_t v1 = 0u;
    uint32_t v2 = 0u;
    uint32_t v3 = 0u;
    uint32_t count = 0u;

    if (mode == DEBUG_ARG_INVALID) {
        return 0u;
    }
    if (!args && len > 0u) {
        return 0u;
    }

    switch (mode) {
        case DEBUG_ARG_NONE:
            return at_eol(args, len, 0u);

        case DEBUG_ARG_OPT_ADDR:
            if (at_eol(args, len, 0u)) {
                return 1u;
            }
            if (!dbg_parse_address(args, len, 0u, &pos, &seg, &off, &has_seg, &seg_reg)) {
                return 0u;
            }
            return at_eol(args, len, pos);

        case DEBUG_ARG_OPT_RANGE:
            if (at_eol(args, len, 0u)) {
                return 1u;
            }
            if (!dbg_parse_range(args, len, 0u, DEBUG_DEFLEN, &pos,
                                 &seg, &off, &rlen, &has_seg, &seg_reg)) {
                return 0u;
            }
            return at_eol(args, len, pos);

        case DEBUG_ARG_RANGE_ADDR:
            if (!dbg_parse_range(args, len, 0u, DEBUG_DEFLEN, &pos,
                                 &seg, &off, &rlen, &has_seg, &seg_reg)) {
                return 0u;
            }
            if (!dbg_parse_address(args, len, 0u, &pos, &seg, &off, &has_seg, &seg_reg)) {
                return 0u;
            }
            return at_eol(args, len, pos);

        case DEBUG_ARG_ADDR_OPT_LIST:
            if (!dbg_parse_address(args, len, 0u, &pos, &seg, &off, &has_seg, &seg_reg)) {
                return 0u;
            }
            if (at_eol(args, len, pos)) {
                return 1u;
            }
            return dbg_parse_bytes(args + pos, len - pos, g_scratch, DEBUG_SCRATCH_SIZE, &count);

        case DEBUG_ARG_RANGE_LIST:
            if (!dbg_parse_range(args, len, 0u, DEBUG_DEFLEN, &pos,
                                 &seg, &off, &rlen, &has_seg, &seg_reg)) {
                return 0u;
            }
            return dbg_parse_bytes(args + pos, len - pos, g_scratch, DEBUG_SCRATCH_SIZE, &count);

        case DEBUG_ARG_TWO_HEX:
            if (!dbg_parse_hex(args, len, 4u, &pos, &v1)) {
                return 0u;
            }
            if (!dbg_parse_hex(args, len, 4u, &pos, &v2)) {
                return 0u;
            }
            return at_eol(args, len, pos);

        case DEBUG_ARG_PORT:
        case DEBUG_ARG_HEX1:
            if (!dbg_parse_hex(args, len, 4u, &pos, &v1)) {
                return 0u;
            }
            return at_eol(args, len, pos);

        case DEBUG_ARG_PORT_BYTE:
            if (!dbg_parse_hex(args, len, 4u, &pos, &v1)) {
                return 0u;
            }
            if (!dbg_parse_hex(args, len, 2u, &pos, &v2)) {
                return 0u;
            }
            return at_eol(args, len, pos);

        case DEBUG_ARG_HEX3:
            if (!dbg_parse_hex(args, len, 4u, &pos, &v1)) {
                return 0u;
            }
            if (!dbg_parse_hex(args, len, 4u, &pos, &v2)) {
                return 0u;
            }
            if (!dbg_parse_hex(args, len, 4u, &pos, &v3)) {
                return 0u;
            }
            return at_eol(args, len, pos);

        case DEBUG_ARG_OPT_REG:
            if (at_eol(args, len, 0u)) {
                return 1u;
            }
            pos = skip_blanks(args, len, 0u);
            if (dbg_reg_lookup(args + pos, len - pos) == DEBUG_REG_NONE) {
                return 0u;
            }
            while (pos < len && !is_delim(args[pos]) && !is_eol(args[pos])) {
                pos++;
            }
            return at_eol(args, len, pos);

        case DEBUG_ARG_GO:
            pos = skip_delims(args, len, 0u);
            if (pos >= len || is_eol(args[pos])) {
                return 1u;
            }
            if (args[pos] == (uint8_t)'=') {
                pos++;
                if (!dbg_parse_address(args, len, 0u, &pos, &seg, &off, &has_seg, &seg_reg)) {
                    return 0u;
                }
            }
            while (count < DEBUG_BPMAX) {
                pos = skip_delims(args, len, pos);
                if (pos >= len || is_eol(args[pos])) {
                    return 1u;
                }
                if (!dbg_parse_address(args, len, 0u, &pos, &seg, &off, &has_seg, &seg_reg)) {
                    return 0u;
                }
                count++;
            }
            return at_eol(args, len, pos);

        case DEBUG_ARG_OPT_COUNT_ADDR:
            pos = skip_delims(args, len, 0u);
            if (pos >= len || is_eol(args[pos])) {
                return 1u;
            }
            if (args[pos] == (uint8_t)'=') {
                pos++;
                if (!dbg_parse_address(args, len, 0u, &pos, &seg, &off, &has_seg, &seg_reg)) {
                    return 0u;
                }
                pos = skip_delims(args, len, pos);
                if (pos >= len || is_eol(args[pos])) {
                    return 1u;
                }
            }
            if (!dbg_parse_hex(args, len, 4u, &pos, &v1)) {
                return 0u;
            }
            return at_eol(args, len, pos);

        case DEBUG_ARG_OPT_ADDR_SEC:
            if (at_eol(args, len, 0u)) {
                return 1u;
            }
            if (!dbg_parse_address(args, len, 0u, &pos, &seg, &off, &has_seg, &seg_reg)) {
                return 0u;
            }
            if (at_eol(args, len, pos)) {
                return 1u;
            }
            /* Optional sector form: addr drive start_sector count */
            if (!dbg_parse_hex(args, len, 2u, &pos, &v1)) {
                return 0u;
            }
            if (!dbg_parse_hex(args, len, 8u, &pos, &v2)) {
                return 0u;
            }
            if (!dbg_parse_hex(args, len, 4u, &pos, &v3)) {
                return 0u;
            }
            return at_eol(args, len, pos);

        case DEBUG_ARG_OPT_FILESPEC:
            return 1u;

        default:
            return 0u;
    }
}

/* ---- x86-16 instruction mnemonic tables from debconst.asm ---- */

static const char *const k_shftab[8] = {
    "ROL", "ROR", "RCL", "RCR", "SHL", "SHR", "???", "SAR"
};

static const char *const k_immtab[8] = {
    "ADD", "OR", "ADC", "SBB", "AND", "SUB", "XOR", "CMP"
};

static const char *const k_grp1tab[8] = {
    "TEST", "???", "NOT", "NEG", "MUL", "IMUL", "DIV", "IDIV"
};

static const char *const k_grp2tab[8] = {
    "INC", "DEC", "CALL", "CALL", "JMP", "JMP", "PUSH", "???"
};

WASM_EXPORT uint32_t dbg_group_mnemonic(
    uint32_t table_id,
    uint32_t reg_field,
    uint8_t *out,
    uint32_t out_cap
) {
    uint32_t idx = reg_field & 7u;
    switch (table_id) {
        case DEBUG_GRP_SHF:  return copy_cstr(k_shftab[idx], out, out_cap);
        case DEBUG_GRP_IMM:  return copy_cstr(k_immtab[idx], out, out_cap);
        case DEBUG_GRP_GRP1: return copy_cstr(k_grp1tab[idx], out, out_cap);
        case DEBUG_GRP_GRP2: return copy_cstr(k_grp2tab[idx], out, out_cap);
        default:             return 0u;
    }
}

/*
 * Return NT 5.1 DEBUG primary mnemonic string for a 1-byte x86-16 opcode
 * matching debconst.asm DISTAB. Opcodes requiring ModRM reg-field dispatch
 * (80-83, D0-D3, F6-F7, FE-FF) return "GRP" so callers can invoke
 * dbg_group_mnemonic.
 */
WASM_EXPORT uint32_t dbg_opcode_mnemonic(uint8_t opcode, uint8_t *out, uint32_t out_cap) {
    const char *m = "DB";
    switch (opcode) {
        case 0x00: case 0x01: case 0x02: case 0x03: case 0x04: case 0x05: m = "ADD"; break;
        case 0x06: case 0x0E: case 0x16: case 0x1E: m = "PUSH"; break;
        case 0x07: case 0x17: case 0x1F: m = "POP"; break;
        case 0x08: case 0x09: case 0x0A: case 0x0B: case 0x0C: case 0x0D: m = "OR"; break;
        case 0x10: case 0x11: case 0x12: case 0x13: case 0x14: case 0x15: m = "ADC"; break;
        case 0x18: case 0x19: case 0x1A: case 0x1B: case 0x1C: case 0x1D: m = "SBB"; break;
        case 0x20: case 0x21: case 0x22: case 0x23: case 0x24: case 0x25: m = "AND"; break;
        case 0x26: m = "ES:"; break;
        case 0x27: m = "DAA"; break;
        case 0x28: case 0x29: case 0x2A: case 0x2B: case 0x2C: case 0x2D: m = "SUB"; break;
        case 0x2E: m = "CS:"; break;
        case 0x2F: m = "DAS"; break;
        case 0x30: case 0x31: case 0x32: case 0x33: case 0x34: case 0x35: m = "XOR"; break;
        case 0x36: m = "SS:"; break;
        case 0x37: m = "AAA"; break;
        case 0x38: case 0x39: case 0x3A: case 0x3B: case 0x3C: case 0x3D: m = "CMP"; break;
        case 0x3E: m = "DS:"; break;
        case 0x3F: m = "AAS"; break;
        case 0x40: case 0x41: case 0x42: case 0x43:
        case 0x44: case 0x45: case 0x46: case 0x47: m = "INC"; break;
        case 0x48: case 0x49: case 0x4A: case 0x4B:
        case 0x4C: case 0x4D: case 0x4E: case 0x4F: m = "DEC"; break;
        case 0x50: case 0x51: case 0x52: case 0x53:
        case 0x54: case 0x55: case 0x56: case 0x57: m = "PUSH"; break;
        case 0x58: case 0x59: case 0x5A: case 0x5B:
        case 0x5C: case 0x5D: case 0x5E: case 0x5F: m = "POP"; break;
        case 0x70: m = "JO"; break;
        case 0x71: m = "JNO"; break;
        case 0x72: m = "JB"; break;
        case 0x73: m = "JNB"; break;
        case 0x74: m = "JZ"; break;
        case 0x75: m = "JNZ"; break;
        case 0x76: m = "JBE"; break;
        case 0x77: m = "JA"; break;
        case 0x78: m = "JS"; break;
        case 0x79: m = "JNS"; break;
        case 0x7A: m = "JPE"; break;
        case 0x7B: m = "JPO"; break;
        case 0x7C: m = "JL"; break;
        case 0x7D: m = "JGE"; break;
        case 0x7E: m = "JLE"; break;
        case 0x7F: m = "JG"; break;
        case 0x80: case 0x81: case 0x82: case 0x83: m = "GRP"; break;
        case 0x84: case 0x85: m = "TEST"; break;
        case 0x86: case 0x87: m = "XCHG"; break;
        case 0x88: case 0x89: case 0x8A: case 0x8B:
        case 0x8C: case 0x8E: m = "MOV"; break;
        case 0x8D: m = "LEA"; break;
        case 0x8F: m = "POP"; break;
        case 0x90: m = "NOP"; break;
        case 0x91: case 0x92: case 0x93: case 0x94:
        case 0x95: case 0x96: case 0x97: m = "XCHG"; break;
        case 0x98: m = "CBW"; break;
        case 0x99: m = "CWD"; break;
        case 0x9A: m = "CALL"; break;
        case 0x9B: m = "WAIT"; break;
        case 0x9C: m = "PUSHF"; break;
        case 0x9D: m = "POPF"; break;
        case 0x9E: m = "SAHF"; break;
        case 0x9F: m = "LAHF"; break;
        case 0xA0: case 0xA1: case 0xA2: case 0xA3: m = "MOV"; break;
        case 0xA4: m = "MOVSB"; break;
        case 0xA5: m = "MOVSW"; break;
        case 0xA6: m = "CMPSB"; break;
        case 0xA7: m = "CMPSW"; break;
        case 0xA8: case 0xA9: m = "TEST"; break;
        case 0xAA: m = "STOSB"; break;
        case 0xAB: m = "STOSW"; break;
        case 0xAC: m = "LODSB"; break;
        case 0xAD: m = "LODSW"; break;
        case 0xAE: m = "SCASB"; break;
        case 0xAF: m = "SCASW"; break;
        case 0xB0: case 0xB1: case 0xB2: case 0xB3:
        case 0xB4: case 0xB5: case 0xB6: case 0xB7:
        case 0xB8: case 0xB9: case 0xBA: case 0xBB:
        case 0xBC: case 0xBD: case 0xBE: case 0xBF: m = "MOV"; break;
        case 0xC2: case 0xC3: m = "RET"; break;
        case 0xC4: m = "LES"; break;
        case 0xC5: m = "LDS"; break;
        case 0xC6: case 0xC7: m = "MOV"; break;
        case 0xCA: case 0xCB: m = "RETF"; break;
        case 0xCC: case 0xCD: m = "INT"; break;
        case 0xCE: m = "INTO"; break;
        case 0xCF: m = "IRET"; break;
        case 0xD0: case 0xD1: case 0xD2: case 0xD3: m = "GRP"; break;
        case 0xD4: m = "AAM"; break;
        case 0xD5: m = "AAD"; break;
        case 0xD7: m = "XLAT"; break;
        case 0xE0: m = "LOOPNZ"; break;
        case 0xE1: m = "LOOPZ"; break;
        case 0xE2: m = "LOOP"; break;
        case 0xE3: m = "JCXZ"; break;
        case 0xE4: case 0xE5: case 0xEC: case 0xED: m = "IN"; break;
        case 0xE6: case 0xE7: case 0xEE: case 0xEF: m = "OUT"; break;
        case 0xE8: m = "CALL"; break;
        case 0xE9: case 0xEA: case 0xEB: m = "JMP"; break;
        case 0xF0: m = "LOCK"; break;
        case 0xF2: m = "REPNZ"; break;
        case 0xF3: m = "REPZ"; break;
        case 0xF4: m = "HLT"; break;
        case 0xF5: m = "CMC"; break;
        case 0xF6: case 0xF7: m = "GRP"; break;
        case 0xF8: m = "CLC"; break;
        case 0xF9: m = "STC"; break;
        case 0xFA: m = "CLI"; break;
        case 0xFB: m = "STI"; break;
        case 0xFC: m = "CLD"; break;
        case 0xFD: m = "STD"; break;
        case 0xFE: case 0xFF: m = "GRP"; break;
        default:   m = "DB"; break;
    }
    return copy_cstr(m, out, out_cap);
}
