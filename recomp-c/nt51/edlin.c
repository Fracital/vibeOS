/*
 * NT 5.1 (Windows XP SP1) DOS EDLIN.EXE core line-address range parser,
 * command dispatcher, search/replace splitter, and line-buffer editor engine
 * ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/dos/v86/cmd/edlin/:
 *   - edlequ.asm:
 *       COMAND_LINE_LENGTH (128), QUOTE_CHAR (0x16, ^V), CR (13),
 *       Def_Disp_Len (25), Def_Disp_Width (80), nul (0x00)
 *   - edlparse.asm:
 *       PARSER_COMMAND, sw_b_switch ("/B"), sw_?_switch ("/?"),
 *       parse_ok (0), too_many (1), nrm_parse_exit (0xFFFF)
 *   - edlin.asm:
 *       COMTAB (13, ";ACDEILMPQRSTW"), NUMCOM (15),
 *       PARAM1..PARAM4, ParamCt, QFLG, CURRENT,
 *       PARSE, GETNUM (., #, +n, -n, 1..65529), CHKRANGE,
 *       SHOWHELP, COPY, MOVE, BLKMOVE (M002 dest relocation), INSERT
 *   - edlcmd1.asm:
 *       APPEND, EWRITE, DELETE, PAGER, LIST, NOCOM,
 *       replac_from_curr, search_from_curr, REPLP (254-byte line limit)
 *   - edlcmd2.asm:
 *       FINDLIN, GETTEXT (0x1A ^Z delimiter, 0x0D CR terminator, ^V quote),
 *       FNDFIRST, FNDNEXT, unquote, make_cntrl, MAKE_CAPS, kill_bl,
 *       EDLIN_DISP_COUNT ((line_len + 10) / screen_width rounded up)
 *
 * Plain ASCII only. Zero imports. No fake apps, shells, or stubs.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- edlequ.asm / edlin.asm constants ---- */
#define EDLIN_COMAND_LINE_LENGTH 128u
#define EDLIN_QUOTE_CHAR         0x16u /* ^V */
#define EDLIN_EOF_CHAR           0x1Au /* ^Z */
#define EDLIN_CR                 0x0Du
#define EDLIN_LF                 0x0Au
#define EDLIN_TAB                0x09u
#define EDLIN_DEF_DISP_LEN       25u
#define EDLIN_DEF_DISP_WIDTH     80u
#define EDLIN_MAX_LINE_LEN       254u  /* edlcmd1.asm REPLP: CMP DX, 254 */
#define EDLIN_MAX_LINE_NUM       65530u /* edlin.asm GETNUM: CMP DX, 6553 */

/* Static buffer limits (keeps wasm32 stack tiny) */
#define EDLIN_MAX_LINES          64u
#define EDLIN_LINE_STRIDE        256u
#define EDLIN_IO_BUF_SIZE        512u
#define EDLIN_SRCH_BUF_SIZE      128u

/* Command IDs matching COMTAB order in edlin.asm: 13, ";ACDEILMPQRSTW" */
#define EDLIN_CMD_BLANK          0u
#define EDLIN_CMD_EDIT           1u  /* ; */
#define EDLIN_CMD_APPEND         2u  /* A */
#define EDLIN_CMD_COPY           3u  /* C */
#define EDLIN_CMD_DELETE         4u  /* D */
#define EDLIN_CMD_EXIT           5u  /* E */
#define EDLIN_CMD_INSERT         6u  /* I */
#define EDLIN_CMD_LIST           7u  /* L */
#define EDLIN_CMD_MOVE           8u  /* M */
#define EDLIN_CMD_PAGE           9u  /* P */
#define EDLIN_CMD_QUIT           10u /* Q */
#define EDLIN_CMD_REPLACE        11u /* R */
#define EDLIN_CMD_SEARCH         12u /* S */
#define EDLIN_CMD_TRANSFER       13u /* T */
#define EDLIN_CMD_WRITE          14u /* W */
#define EDLIN_CMD_HELP           15u /* ? on blank line (SHOWHELP) */
#define EDLIN_CMD_ERROR          0xFFFFFFFFu

/* Return / error codes */
#define EDLIN_OK                 0u
#define EDLIN_ERR_BADCOM         1u
#define EDLIN_ERR_DEST           2u
#define EDLIN_ERR_RANGE          3u
#define EDLIN_ERR_NOT_FOUND      4u
#define EDLIN_ERR_MEMFUL         5u
#define EDLIN_ERR_TOOLNG         6u
#define EDLIN_ERR_PARAM_COUNT    7u

/* External command-line switch flags (edlparse.asm) */
#define EDLIN_SW_B               1u
#define EDLIN_SW_HELP            2u

/* ---- COMTAB matching edlin.asm ---- */
static const uint8_t k_comtab[15] = {
    EDLIN_CR, ';', 'A', 'C', 'D', 'E', 'I', 'L',
    'M', 'P', 'Q', 'R', 'S', 'T', 'W'
};

/* ---- Static state (avoids 64 KiB wasm32 stack limit) ---- */
static uint8_t  g_io_buf[EDLIN_IO_BUF_SIZE];
static uint8_t  g_lines[EDLIN_MAX_LINES][EDLIN_LINE_STRIDE];
static uint16_t g_line_lens[EDLIN_MAX_LINES];
static uint32_t g_line_count = 0u;
static uint32_t g_current = 1u; /* 1-based current line (SAVEND sets 1) */
static uint32_t g_disp_len = EDLIN_DEF_DISP_LEN;
static uint32_t g_disp_width = EDLIN_DEF_DISP_WIDTH;

/* Command parser output (PARAM1..PARAM4, ParamCt, QFLG, COMLINE) */
static uint32_t g_param[4];
static uint32_t g_param_ct = 0u;
static uint8_t  g_qflg = 0u;
static uint32_t g_cmd_id = EDLIN_CMD_ERROR;
static uint8_t  g_cmd_char = 0u;
static uint32_t g_cmd_arg_off = 0u;
static uint32_t g_cmd_arg_len = 0u;
static uint32_t g_last_error = EDLIN_OK;

/* Range resolver output */
static uint32_t g_res_start = 0u;
static uint32_t g_res_end = 0u;
static uint32_t g_res_dest = 0u;

/* Search/replace state (TXT1, TXT2, OLDLEN, NEWLEN, olddat, lstnum) */
static uint8_t  g_old_txt[EDLIN_SRCH_BUF_SIZE];
static uint32_t g_old_len = 0u;
static uint8_t  g_new_txt[EDLIN_SRCH_BUF_SIZE];
static uint32_t g_new_len = 0u;
static uint8_t  g_olddat = 1u;
static uint8_t  g_srch_prompt = 0u;
static uint32_t g_srch_match_line = 0u;
static uint32_t g_srch_match_col = 0u;

/* External command-line parser state (edlparse.asm) */
static uint8_t  g_filespec[EDLIN_COMAND_LINE_LENGTH];
static uint32_t g_filespec_len = 0u;
static uint32_t g_switches = 0u;

/* Scratch buffers for line copy/move/replace */
static uint8_t  g_tmp_line[EDLIN_LINE_STRIDE];
static uint8_t  g_copy_block[EDLIN_MAX_LINES][EDLIN_LINE_STRIDE];
static uint16_t g_copy_lens[EDLIN_MAX_LINES];

/* ---- Freestanding byte helpers (no libc memcpy/memset imports) ---- */
static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t is_blank(uint8_t ch) {
    /* edlcmd2.asm kill_bl: skips space, tab (9), LF (10) */
    return (ch == ' ' || ch == EDLIN_TAB || ch == EDLIN_LF) ? 1u : 0u;
}

static uint32_t skip_blanks(const uint8_t *buf, uint32_t pos, uint32_t len) {
    while (pos < len && is_blank(buf[pos])) {
        pos++;
    }
    return pos;
}

/* ---- edlcmd2.asm MAKE_CAPS ---- */
WASM_EXPORT uint8_t edlin_make_caps(uint8_t ch) {
    if (ch >= 'a' && ch <= 'z') {
        return (uint8_t)(ch & 0xDFu);
    }
    return ch;
}

/* ---- edlcmd2.asm make_cntrl ---- */
WASM_EXPORT uint8_t edlin_make_cntrl(uint8_t ch) {
    /* AL between '@' (0x40) and '_' (0x5F) maps to control char 0x00..0x1F */
    if ((ch & 0xE0u) == 0x40u) {
        return (uint8_t)(ch & 0x1Fu);
    }
    return ch;
}

/* ---- edlcmd2.asm EDLIN_DISP_COUNT ---- */
WASM_EXPORT uint32_t edlin_disp_lines_needed(uint32_t line_len, uint32_t screen_width) {
    uint32_t w = (screen_width == 0u) ? EDLIN_DEF_DISP_WIDTH : screen_width;
    uint32_t total = line_len + 10u; /* adjust for leading line number blanks */
    uint32_t lines = total / w;
    if ((total % w) != 0u) {
        lines++;
    }
    return lines;
}

/* ---- Buffer accessors ---- */
WASM_EXPORT uint32_t edlin_get_io_buf(void) {
    return (uint32_t)(uintptr_t)&g_io_buf[0];
}

WASM_EXPORT uint32_t edlin_get_io_buf_size(void) {
    return EDLIN_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t edlin_get_max_lines(void) {
    return EDLIN_MAX_LINES;
}

WASM_EXPORT uint32_t edlin_get_line_count(void) {
    return g_line_count;
}

WASM_EXPORT uint32_t edlin_get_current_line(void) {
    return g_current;
}

WASM_EXPORT void edlin_set_current_line(uint32_t line1) {
    if (line1 < 1u) {
        g_current = 1u;
    } else if (g_line_count > 0u && line1 > g_line_count + 1u) {
        g_current = g_line_count + 1u;
    } else {
        g_current = line1;
    }
}

WASM_EXPORT void edlin_set_display_size(uint32_t rows, uint32_t cols) {
    g_disp_len = (rows >= 2u) ? rows : EDLIN_DEF_DISP_LEN;
    g_disp_width = (cols >= 1u) ? cols : EDLIN_DEF_DISP_WIDTH;
}

WASM_EXPORT uint32_t edlin_get_last_error(void) {
    return g_last_error;
}

/* ---- Parser state getters ---- */
WASM_EXPORT uint32_t edlin_get_param(uint32_t idx) {
    if (idx >= 4u) {
        return 0u;
    }
    return g_param[idx];
}

WASM_EXPORT uint32_t edlin_get_param_count(void) {
    return g_param_ct;
}

WASM_EXPORT uint32_t edlin_get_query_flag(void) {
    return (uint32_t)g_qflg;
}

WASM_EXPORT uint32_t edlin_get_cmd_id(void) {
    return g_cmd_id;
}

WASM_EXPORT uint32_t edlin_get_cmd_char(void) {
    return (uint32_t)g_cmd_char;
}

WASM_EXPORT uint32_t edlin_get_cmd_arg_off(void) {
    return g_cmd_arg_off;
}

WASM_EXPORT uint32_t edlin_get_cmd_arg_len(void) {
    return g_cmd_arg_len;
}

/* ---- Range resolver getters ---- */
WASM_EXPORT uint32_t edlin_get_resolved_start(void) {
    return g_res_start;
}

WASM_EXPORT uint32_t edlin_get_resolved_end(void) {
    return g_res_end;
}

WASM_EXPORT uint32_t edlin_get_resolved_dest(void) {
    return g_res_dest;
}

/* ---- Search/replace getters ---- */
WASM_EXPORT uint32_t edlin_get_old_len(void) {
    return g_old_len;
}

WASM_EXPORT uint32_t edlin_get_new_len(void) {
    return g_new_len;
}

WASM_EXPORT uint32_t edlin_get_olddat_flag(void) {
    return (uint32_t)g_olddat;
}

WASM_EXPORT uint32_t edlin_get_search_prompt_flag(void) {
    return (uint32_t)g_srch_prompt;
}

WASM_EXPORT uint32_t edlin_get_search_match_line(void) {
    return g_srch_match_line;
}

WASM_EXPORT uint32_t edlin_get_search_match_col(void) {
    return g_srch_match_col;
}

WASM_EXPORT uint32_t edlin_get_old_text_ptr(void) {
    return (uint32_t)(uintptr_t)&g_old_txt[0];
}

WASM_EXPORT uint32_t edlin_get_new_text_ptr(void) {
    return (uint32_t)(uintptr_t)&g_new_txt[0];
}

/* ---- External command-line parser getters (edlparse.asm) ---- */
WASM_EXPORT uint32_t edlin_get_switches(void) {
    return g_switches;
}

WASM_EXPORT uint32_t edlin_get_filespec_ptr(void) {
    return (uint32_t)(uintptr_t)&g_filespec[0];
}

WASM_EXPORT uint32_t edlin_get_filespec_len(void) {
    return g_filespec_len;
}

/* ---- edlcmd2.asm unquote: expands ^V (0x16) escapes in g_io_buf ---- */
WASM_EXPORT uint32_t edlin_unquote(uint32_t len) {
    uint32_t r = 0u;
    uint32_t w = 0u;
    if (len > EDLIN_IO_BUF_SIZE) {
        len = EDLIN_IO_BUF_SIZE;
    }
    while (r < len) {
        uint8_t ch = g_io_buf[r++];
        if (ch == EDLIN_QUOTE_CHAR && r < len) {
            g_io_buf[w++] = edlin_make_cntrl(g_io_buf[r++]);
        } else {
            g_io_buf[w++] = ch;
        }
    }
    if (w < EDLIN_IO_BUF_SIZE) {
        g_io_buf[w] = 0u;
    }
    return w;
}

/*
 * edlparse.asm PARSER_COMMAND / val_sw:
 * Parses external command line in g_io_buf for required filespec and optional
 * /B and /? switches. Returns 0xFFFF (nrm_parse_exit) on success,
 * 1 (too_many) on duplicate /B or extra filespec, 2 (op_missing) if no
 * filespec and no /?, 3 (sw_missing) on unknown switch.
 */
WASM_EXPORT uint32_t edlin_parse_cmdline(uint32_t len) {
    uint32_t pos = 0u;
    if (len > EDLIN_IO_BUF_SIZE) {
        len = EDLIN_IO_BUF_SIZE;
    }
    g_switches = 0u;
    g_filespec_len = 0u;
    g_filespec[0] = 0u;

    while (pos < len) {
        pos = skip_blanks(g_io_buf, pos, len);
        if (pos >= len || g_io_buf[pos] == EDLIN_CR || g_io_buf[pos] == 0u) {
            break;
        }
        if (g_io_buf[pos] == '/') {
            uint8_t sw;
            pos++;
            if (pos >= len) {
                return 3u; /* sw_missing */
            }
            sw = edlin_make_caps(g_io_buf[pos++]);
            if (sw == 'B') {
                if ((g_switches & EDLIN_SW_B) != 0u) {
                    return 1u; /* too_many (ValSwitchBDone duplicate check) */
                }
                g_switches |= EDLIN_SW_B;
            } else if (sw == '?') {
                g_switches |= EDLIN_SW_HELP;
            } else {
                return 3u; /* sw_missing */
            }
            if (pos < len && !is_blank(g_io_buf[pos]) && g_io_buf[pos] != EDLIN_CR && g_io_buf[pos] != '/') {
                return 3u; /* sw_missing */
            }
        } else {
            uint32_t start = pos;
            uint32_t fslen;
            if (g_filespec_len != 0u) {
                return 1u; /* too_many */
            }
            while (pos < len && !is_blank(g_io_buf[pos]) &&
                   g_io_buf[pos] != EDLIN_CR && g_io_buf[pos] != '/') {
                pos++;
            }
            fslen = pos - start;
            if (fslen >= EDLIN_COMAND_LINE_LENGTH) {
                fslen = EDLIN_COMAND_LINE_LENGTH - 1u;
            }
            byte_copy(g_filespec, &g_io_buf[start], fslen);
            g_filespec[fslen] = 0u;
            g_filespec_len = fslen;
        }
    }

    if ((g_switches & EDLIN_SW_HELP) != 0u) {
        return 0xFFFFu; /* nrm_parse_exit; /? wins in edlin.asm */
    }
    if (g_filespec_len == 0u) {
        return 2u; /* op_missing */
    }
    return 0xFFFFu; /* nrm_parse_exit */
}

/*
 * edlin.asm GETNUM:
 * Parses one line-address argument starting at *pos.
 * Forms:
 *   nnn   (1..65529; 0 rejected per NUMCHK, >= 65530 rejected per CMP DX, 6553)
 *   +nnn  (current + n)
 *   -nnn  (current - n, clamped to 1 per OkLin)
 *   .     (current line)
 *   #     (lastline + 1)
 * Sets is_fourth to reject ., #, +, - as the 4th parameter (COPY repeat count).
 */
static uint32_t parse_getnum(const uint8_t *buf, uint32_t len, uint32_t *pos_io,
                             uint8_t is_fourth, uint32_t *out_val) {
    uint32_t pos = skip_blanks(buf, *pos_io, len);
    uint8_t ch;
    uint32_t val = 0u;
    uint8_t saw_digit = 0u;

    if (pos >= len) {
        *pos_io = pos;
        *out_val = 0u;
        return EDLIN_OK;
    }

    ch = buf[pos];
    if (ch == '.') {
        if (is_fourth) {
            return EDLIN_ERR_BADCOM;
        }
        *out_val = g_current;
        *pos_io = pos + 1u;
        return EDLIN_OK;
    }
    if (ch == '#') {
        if (is_fourth) {
            return EDLIN_ERR_BADCOM;
        }
        *out_val = g_line_count + 1u;
        *pos_io = pos + 1u;
        return EDLIN_OK;
    }
    if (ch == '+') {
        uint32_t sub = 0u;
        uint32_t err;
        if (is_fourth) {
            return EDLIN_ERR_BADCOM;
        }
        pos++;
        err = parse_getnum(buf, len, &pos, 0u, &sub);
        if (err != EDLIN_OK) {
            return err;
        }
        *out_val = g_current + sub;
        *pos_io = pos;
        return EDLIN_OK;
    }
    if (ch == '-') {
        uint32_t sub = 0u;
        uint32_t err;
        if (is_fourth) {
            return EDLIN_ERR_BADCOM;
        }
        pos++;
        err = parse_getnum(buf, len, &pos, 0u, &sub);
        if (err != EDLIN_OK) {
            return err;
        }
        /* edlin.asm BACKLIN / OkLin: clamp negative or zero to 1 */
        *out_val = (g_current > sub) ? (g_current - sub) : 1u;
        *pos_io = pos;
        return EDLIN_OK;
    }

    while (pos < len) {
        ch = buf[pos];
        if (ch < '0' || ch > '9') {
            break;
        }
        /* edlin.asm NUMLP: CMP DX, 6553 / JAE COMERR */
        if (val >= 6553u) {
            return EDLIN_ERR_BADCOM;
        }
        saw_digit = 1u;
        val = val * 10u + (uint32_t)(ch - '0');
        pos++;
    }

    if (saw_digit && val == 0u) {
        /* edlin.asm NUMCHK: OR DX, DX / JZ COMERR */
        return EDLIN_ERR_BADCOM;
    }

    *out_val = val;
    *pos_io = pos;
    return EDLIN_OK;
}

/*
 * edlin.asm PARSE:
 * Parses up to 4 comma-separated line-address params, optional '?' prompt flag,
 * and command letter from g_io_buf[0..len).
 * Returns command ID (0..15) or EDLIN_CMD_ERROR (0xFFFFFFFF) on parse error.
 */
WASM_EXPORT uint32_t edlin_parse_command(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t i;
    uint8_t ch;
    uint32_t cmd_id = EDLIN_CMD_ERROR;

    if (len > EDLIN_IO_BUF_SIZE) {
        len = EDLIN_IO_BUF_SIZE;
    }

    g_param[0] = 0u;
    g_param[1] = 0u;
    g_param[2] = 0u;
    g_param[3] = 0u;
    g_param_ct = 0u;
    g_qflg = 0u;
    g_cmd_id = EDLIN_CMD_ERROR;
    g_cmd_char = 0u;
    g_cmd_arg_off = 0u;
    g_cmd_arg_len = 0u;
    g_last_error = EDLIN_OK;

    /* CHKLP: read up to 4 comma-separated parameters */
    while (1) {
        uint32_t val = 0u;
        uint32_t err;
        uint8_t is_fourth = (g_param_ct == 3u) ? 1u : 0u;

        err = parse_getnum(g_io_buf, len, &pos, is_fourth, &val);
        if (err != EDLIN_OK) {
            g_last_error = err;
            return EDLIN_CMD_ERROR;
        }
        g_param[g_param_ct] = val;
        g_param_ct++;

        pos = skip_blanks(g_io_buf, pos, len);
        if (pos < len && g_io_buf[pos] == ',') {
            pos++;
            if (g_param_ct >= 4u) {
                /* edlin.asm: cmp di, 8 / jb CHKLP / jmp short COMERR */
                g_last_error = EDLIN_ERR_BADCOM;
                return EDLIN_CMD_ERROR;
            }
            continue;
        }
        break;
    }

    /* Optional '?' flag before command letter */
    pos = skip_blanks(g_io_buf, pos, len);
    if (pos < len && g_io_buf[pos] == '?') {
        g_qflg = 1u;
        pos++;
        pos = skip_blanks(g_io_buf, pos, len);
    }

    if (pos >= len || g_io_buf[pos] == 0u || g_io_buf[pos] == EDLIN_CR) {
        /* BLANKLINE: if QFLG set, SHOWHELP; else blank line (NOCOM) */
        ch = EDLIN_CR;
        if (g_qflg != 0u) {
            g_cmd_id = EDLIN_CMD_HELP;
            g_cmd_char = '?';
            g_cmd_arg_off = pos;
            g_cmd_arg_len = 0u;
            return EDLIN_CMD_HELP;
        }
        cmd_id = EDLIN_CMD_BLANK;
    } else {
        ch = edlin_make_caps(g_io_buf[pos]);
        pos++;
        for (i = 0u; i < 15u; i++) {
            if (k_comtab[i] == ch) {
                cmd_id = i;
                break;
            }
        }
        if (cmd_id == EDLIN_CMD_ERROR) {
            g_last_error = EDLIN_ERR_BADCOM;
            return EDLIN_CMD_ERROR;
        }
    }

    /* PARMOK: Param 2 (if non-zero) must be >= Param 1 */
    if (g_param[1] != 0u && g_param[1] < g_param[0]) {
        g_last_error = EDLIN_ERR_RANGE;
        return EDLIN_CMD_ERROR;
    }

    g_cmd_id = cmd_id;
    g_cmd_char = ch;
    g_cmd_arg_off = pos;
    if (pos < len) {
        uint32_t end = len;
        if (end > pos && g_io_buf[end - 1u] == EDLIN_LF) {
            end--;
        }
        if (end > pos && g_io_buf[end - 1u] == EDLIN_CR) {
            end--;
        }
        g_cmd_arg_len = end - pos;
    } else {
        g_cmd_arg_len = 0u;
    }
    return cmd_id;
}

/*
 * Resolves default line ranges per command letter matching edlcmd1.asm /
 * edlcmd2.asm / edlin.asm.
 * Outputs stored in g_res_start, g_res_end, g_res_dest.
 */
WASM_EXPORT uint32_t edlin_resolve_range(uint32_t cmd_id, uint32_t p1, uint32_t p2, uint32_t p3) {
    uint32_t s = p1;
    uint32_t e = p2;
    uint32_t d = p3;
    uint32_t last = g_line_count;

    g_res_start = 0u;
    g_res_end = 0u;
    g_res_dest = 0u;
    g_last_error = EDLIN_OK;

    switch (cmd_id) {
    case EDLIN_CMD_DELETE:
        /* edlcmd1.asm DELETE: default p1=current, p2=p1 */
        if (s == 0u) {
            s = g_current;
        }
        if (e == 0u) {
            e = s;
        }
        if (e < s) {
            g_last_error = EDLIN_ERR_RANGE;
            return EDLIN_ERR_RANGE;
        }
        break;

    case EDLIN_CMD_LIST:
        /* edlcmd1.asm LIST: default p1 = max(1, current - 11), p2 = p1 + disp_len - 1 */
        if (s == 0u) {
            s = (g_current > 11u) ? (g_current - 11u) : 1u;
        }
        if (e == 0u) {
            e = s + g_disp_len - 1u;
        }
        if (last > 0u && e > last) {
            e = last;
        }
        if (e < s) {
            g_last_error = EDLIN_ERR_RANGE;
            return EDLIN_ERR_RANGE;
        }
        break;

    case EDLIN_CMD_PAGE:
        /* edlcmd1.asm PAGER: default p1 = (current==1 ? 1 : current+1), p2 = p1 + disp_len - 2 */
        if (s == 0u) {
            s = (g_current == 1u) ? 1u : (g_current + 1u);
        }
        if (e == 0u) {
            e = s + ((g_disp_len >= 2u) ? (g_disp_len - 2u) : 0u);
        }
        if (last > 0u && e > last) {
            e = last;
        }
        if (e < s) {
            g_last_error = EDLIN_ERR_RANGE;
            return EDLIN_ERR_RANGE;
        }
        break;

    case EDLIN_CMD_SEARCH:
    case EDLIN_CMD_REPLACE:
        /* edlcmd1.asm / edlcmd2.asm FNDFIRST (srchmod=1): default p1=current+1, p2=last */
        if (s == 0u) {
            s = g_current + 1u;
        }
        if (e == 0u) {
            e = last;
        }
        if (e < s && last > 0u) {
            g_last_error = EDLIN_ERR_RANGE;
            return EDLIN_ERR_RANGE;
        }
        break;

    case EDLIN_CMD_COPY:
    case EDLIN_CMD_MOVE:
        /* edlin.asm BLKMOVE: p3 required, p1/p2 default to current, p3 not inside [p1, p2] */
        if (d == 0u) {
            g_last_error = EDLIN_ERR_DEST;
            return EDLIN_ERR_DEST;
        }
        if (s == 0u) {
            s = g_current;
        }
        if (e == 0u) {
            e = g_current;
        }
        if (e < s) {
            g_last_error = EDLIN_ERR_RANGE;
            return EDLIN_ERR_RANGE;
        }
        if (d > s && d <= e) {
            g_last_error = EDLIN_ERR_RANGE;
            return EDLIN_ERR_RANGE;
        }
        break;

    case EDLIN_CMD_INSERT:
    case EDLIN_CMD_TRANSFER:
        /* edlin.asm INSERT / MERGE: default p1 = current */
        if (s == 0u) {
            s = g_current;
        }
        e = s;
        break;

    case EDLIN_CMD_BLANK:
    case EDLIN_CMD_EDIT:
        /* edlcmd1.asm NOCOM: default p1 = current + 1 */
        if (s == 0u) {
            s = g_current + 1u;
        }
        e = s;
        break;

    case EDLIN_CMD_APPEND:
    case EDLIN_CMD_WRITE:
        /* Count argument; 0 means default 3/4 or 1/4 buffer fill */
        e = s;
        break;

    case EDLIN_CMD_EXIT:
    case EDLIN_CMD_QUIT:
        /* No line parameter allowed */
        if (s != 0u || e != 0u) {
            g_last_error = EDLIN_ERR_BADCOM;
            return EDLIN_ERR_BADCOM;
        }
        break;

    case EDLIN_CMD_HELP:
        break;

    default:
        g_last_error = EDLIN_ERR_BADCOM;
        return EDLIN_ERR_BADCOM;
    }

    g_res_start = s;
    g_res_end = e;
    g_res_dest = d;
    return EDLIN_OK;
}

/*
 * edlcmd2.asm GETTEXT / FNDFIRST:
 * Splits search/replace string argument in g_io_buf[0..len) using 0x1A (^Z)
 * delimiter and 0x0D (CR) terminator, honoring 0x16 (^V) quote escapes.
 * Sets g_old_txt/g_old_len, g_new_txt/g_new_len, g_olddat, and g_srch_prompt.
 * Returns EDLIN_OK or EDLIN_ERR_BADCOM if search string is empty and no prior.
 */
WASM_EXPORT uint32_t edlin_split_search_replace(uint32_t len, uint8_t is_replace, uint8_t qflg) {
    uint32_t pos = 0u;
    uint32_t n = 0u;
    uint8_t term = EDLIN_CR;

    if (len > EDLIN_IO_BUF_SIZE) {
        len = EDLIN_IO_BUF_SIZE;
    }

    g_srch_prompt = qflg ? 1u : 0u;
    g_olddat = 1u; /* FNDFIRST: replace with old value if none new */
    g_last_error = EDLIN_OK;

    /* Read old text up to ^Z (0x1A) or CR (0x0D) or end */
    while (pos < len) {
        uint8_t ch = g_io_buf[pos++];
        if (ch == EDLIN_QUOTE_CHAR && pos < len) {
            ch = edlin_make_cntrl(g_io_buf[pos++]);
            if (n < EDLIN_SRCH_BUF_SIZE - 1u) {
                g_old_txt[n++] = ch;
            }
            continue;
        }
        if (ch == EDLIN_EOF_CHAR || ch == EDLIN_CR) {
            term = ch;
            break;
        }
        if (n < EDLIN_SRCH_BUF_SIZE - 1u) {
            g_old_txt[n++] = ch;
        }
    }

    if (n > 0u) {
        g_old_len = n;
        g_old_txt[n] = 0u;
    } else if (g_old_len == 0u) {
        /* Empty search string with no previous saved string */
        g_last_error = EDLIN_ERR_BADCOM;
        return EDLIN_ERR_BADCOM;
    }

    /* FNDFIRST: if terminated with ^Z, do not reuse previous new string */
    if (term == EDLIN_EOF_CHAR) {
        g_olddat = 0u;
    }

    if (is_replace != 0u && term == EDLIN_EOF_CHAR) {
        uint32_t m = 0u;
        while (pos < len) {
            uint8_t ch = g_io_buf[pos++];
            if (ch == EDLIN_QUOTE_CHAR && pos < len) {
                ch = edlin_make_cntrl(g_io_buf[pos++]);
                if (m < EDLIN_SRCH_BUF_SIZE - 1u) {
                    g_new_txt[m++] = ch;
                }
                continue;
            }
            if (ch == EDLIN_EOF_CHAR || ch == EDLIN_CR) {
                break;
            }
            if (m < EDLIN_SRCH_BUF_SIZE - 1u) {
                g_new_txt[m++] = ch;
            }
        }
        if (m > 0u || g_olddat == 0u) {
            g_new_len = m;
            g_new_txt[m] = 0u;
        }
    } else if (is_replace != 0u && term != EDLIN_EOF_CHAR) {
        /* No ^Z delimiter on replace: empty replacement (delete match) */
        g_new_len = 0u;
        g_new_txt[0] = 0u;
    }

    return EDLIN_OK;
}

/* ---- Line-buffer editor engine (up to 64 lines) ---- */
WASM_EXPORT void edlin_buf_reset(void) {
    uint32_t i;
    for (i = 0u; i < EDLIN_MAX_LINES; i++) {
        g_line_lens[i] = 0u;
        g_lines[i][0] = 0u;
    }
    g_line_count = 0u;
    g_current = 1u;
    g_last_error = EDLIN_OK;
    g_old_len = 0u;
    g_old_txt[0] = 0u;
    g_new_len = 0u;
    g_new_txt[0] = 0u;
    g_olddat = 1u;
    g_srch_match_line = 0u;
    g_srch_match_col = 0u;
    byte_zero(g_filespec, EDLIN_COMAND_LINE_LENGTH);
    g_filespec_len = 0u;
    g_switches = 0u;
}

WASM_EXPORT uint32_t edlin_buf_insert_at(uint32_t line1, uint32_t len) {
    uint32_t idx;
    uint32_t i;
    if (g_line_count >= EDLIN_MAX_LINES) {
        g_last_error = EDLIN_ERR_MEMFUL;
        return EDLIN_ERR_MEMFUL;
    }
    if (len > EDLIN_MAX_LINE_LEN) {
        g_last_error = EDLIN_ERR_TOOLNG;
        return EDLIN_ERR_TOOLNG;
    }
    if (line1 < 1u) {
        line1 = 1u;
    }
    if (line1 > g_line_count + 1u) {
        line1 = g_line_count + 1u;
    }
    idx = line1 - 1u;
    for (i = g_line_count; i > idx; i--) {
        uint16_t l = g_line_lens[i - 1u];
        byte_copy(g_lines[i], g_lines[i - 1u], (uint32_t)l);
        g_lines[i][l] = 0u;
        g_line_lens[i] = l;
    }
    byte_copy(g_lines[idx], g_io_buf, len);
    g_lines[idx][len] = 0u;
    g_line_lens[idx] = (uint16_t)len;
    g_line_count++;
    g_current = line1;
    g_last_error = EDLIN_OK;
    return EDLIN_OK;
}

WASM_EXPORT uint32_t edlin_buf_append(uint32_t len) {
    return edlin_buf_insert_at(g_line_count + 1u, len);
}

WASM_EXPORT uint32_t edlin_buf_set_line(uint32_t line1, uint32_t len) {
    uint32_t idx;
    if (line1 < 1u || line1 > g_line_count) {
        g_last_error = EDLIN_ERR_RANGE;
        return EDLIN_ERR_RANGE;
    }
    if (len > EDLIN_MAX_LINE_LEN) {
        g_last_error = EDLIN_ERR_TOOLNG;
        return EDLIN_ERR_TOOLNG;
    }
    idx = line1 - 1u;
    byte_copy(g_lines[idx], g_io_buf, len);
    g_lines[idx][len] = 0u;
    g_line_lens[idx] = (uint16_t)len;
    g_current = line1;
    g_last_error = EDLIN_OK;
    return EDLIN_OK;
}

WASM_EXPORT uint32_t edlin_buf_get_line(uint32_t line1) {
    uint32_t idx;
    uint32_t len;
    if (line1 < 1u || line1 > g_line_count) {
        return 0u;
    }
    idx = line1 - 1u;
    len = (uint32_t)g_line_lens[idx];
    byte_copy(g_io_buf, g_lines[idx], len);
    g_io_buf[len] = 0u;
    return len;
}

/* edlcmd1.asm DELETE */
WASM_EXPORT uint32_t edlin_buf_delete_range(uint32_t start1, uint32_t end1) {
    uint32_t s_idx;
    uint32_t e_idx;
    uint32_t rm;
    uint32_t i;

    if (g_line_count == 0u || start1 < 1u || start1 > g_line_count || end1 < start1) {
        g_last_error = EDLIN_ERR_RANGE;
        return EDLIN_ERR_RANGE;
    }
    if (end1 > g_line_count) {
        end1 = g_line_count;
    }
    s_idx = start1 - 1u;
    e_idx = end1 - 1u;
    rm = (e_idx - s_idx) + 1u;

    for (i = s_idx; i + rm < g_line_count; i++) {
        uint16_t l = g_line_lens[i + rm];
        byte_copy(g_lines[i], g_lines[i + rm], (uint32_t)l);
        g_lines[i][l] = 0u;
        g_line_lens[i] = l;
    }
    g_line_count -= rm;
    for (i = g_line_count; i < EDLIN_MAX_LINES; i++) {
        g_line_lens[i] = 0u;
        g_lines[i][0] = 0u;
    }
    /* Current line is first deleted line (edlcmd1.asm: POP Current) */
    g_current = start1;
    g_last_error = EDLIN_OK;
    return EDLIN_OK;
}

/* edlin.asm COPY / BLKMOVE */
WASM_EXPORT uint32_t edlin_buf_copy_range(uint32_t start1, uint32_t end1,
                                          uint32_t dest1, uint32_t count) {
    uint32_t blk_len;
    uint32_t total_add;
    uint32_t dest_idx;
    uint32_t i;
    uint32_t c;

    if (count == 0u) {
        count = 1u; /* edlin.asm: count 0 and 1 are both 1 */
    }
    if (g_line_count == 0u || start1 < 1u || end1 < start1 || end1 > g_line_count) {
        g_last_error = EDLIN_ERR_RANGE;
        return EDLIN_ERR_RANGE;
    }
    if (dest1 < 1u) {
        g_last_error = EDLIN_ERR_DEST;
        return EDLIN_ERR_DEST;
    }
    if (dest1 > start1 && dest1 <= end1) {
        g_last_error = EDLIN_ERR_RANGE;
        return EDLIN_ERR_RANGE;
    }
    if (dest1 > g_line_count + 1u) {
        dest1 = g_line_count + 1u;
    }

    blk_len = (end1 - start1) + 1u;
    total_add = blk_len * count;
    if (g_line_count + total_add > EDLIN_MAX_LINES) {
        g_last_error = EDLIN_ERR_MEMFUL;
        return EDLIN_ERR_MEMFUL;
    }

    for (i = 0u; i < blk_len; i++) {
        uint16_t l = g_line_lens[(start1 - 1u) + i];
        byte_copy(g_copy_block[i], g_lines[(start1 - 1u) + i], (uint32_t)l);
        g_copy_block[i][l] = 0u;
        g_copy_lens[i] = l;
    }

    dest_idx = dest1 - 1u;
    for (i = g_line_count; i > dest_idx; i--) {
        uint16_t l = g_line_lens[i - 1u];
        byte_copy(g_lines[i - 1u + total_add], g_lines[i - 1u], (uint32_t)l);
        g_lines[i - 1u + total_add][l] = 0u;
        g_line_lens[i - 1u + total_add] = l;
    }

    for (c = 0u; c < count; c++) {
        for (i = 0u; i < blk_len; i++) {
            uint32_t dst = dest_idx + c * blk_len + i;
            uint16_t l = g_copy_lens[i];
            byte_copy(g_lines[dst], g_copy_block[i], (uint32_t)l);
            g_lines[dst][l] = 0u;
            g_line_lens[dst] = l;
        }
    }

    g_line_count += total_add;
    g_current = dest1;
    g_last_error = EDLIN_OK;
    return EDLIN_OK;
}

/* edlin.asm MOVE / BLKMOVE (with M002 current-line relocation) */
WASM_EXPORT uint32_t edlin_buf_move_range(uint32_t start1, uint32_t end1, uint32_t dest1) {
    uint32_t blk_len;
    uint32_t err;
    uint32_t del_start;
    uint32_t del_end;
    uint32_t new_cur;

    if (g_line_count == 0u || start1 < 1u || end1 < start1 || end1 > g_line_count) {
        g_last_error = EDLIN_ERR_RANGE;
        return EDLIN_ERR_RANGE;
    }
    if (dest1 < 1u) {
        g_last_error = EDLIN_ERR_DEST;
        return EDLIN_ERR_DEST;
    }
    if (dest1 > start1 && dest1 <= end1) {
        g_last_error = EDLIN_ERR_RANGE;
        return EDLIN_ERR_RANGE;
    }
    if (dest1 > g_line_count + 1u) {
        dest1 = g_line_count + 1u;
    }

    blk_len = (end1 - start1) + 1u;
    err = edlin_buf_copy_range(start1, end1, dest1, 1u);
    if (err != EDLIN_OK) {
        return err;
    }

    if (dest1 <= start1) {
        del_start = start1 + blk_len;
        del_end = end1 + blk_len;
        new_cur = dest1;
    } else {
        del_start = start1;
        del_end = end1;
        /* M002: current = dest + start - end - 1 = dest - blk_len */
        new_cur = dest1 - blk_len;
    }

    err = edlin_buf_delete_range(del_start, del_end);
    if (err != EDLIN_OK) {
        return err;
    }
    g_current = new_cur;
    g_last_error = EDLIN_OK;
    return EDLIN_OK;
}

static uint32_t find_substr(const uint8_t *hay, uint32_t hay_len,
                            const uint8_t *needle, uint32_t needle_len,
                            uint32_t start_col) {
    uint32_t i;
    uint32_t j;
    if (needle_len == 0u || hay_len < needle_len || start_col > hay_len - needle_len) {
        return 0xFFFFFFFFu;
    }
    for (i = start_col; i <= hay_len - needle_len; i++) {
        uint8_t match = 1u;
        for (j = 0u; j < needle_len; j++) {
            if (hay[i + j] != needle[j]) {
                match = 0u;
                break;
            }
        }
        if (match) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

/* edlcmd1.asm / edlcmd2.asm FNDFIRST/FNDNEXT substring search */
WASM_EXPORT uint32_t edlin_buf_search(uint32_t start1, uint32_t end1) {
    uint32_t line;
    g_srch_match_line = 0u;
    g_srch_match_col = 0u;

    if (g_old_len == 0u || g_line_count == 0u) {
        g_last_error = EDLIN_ERR_NOT_FOUND;
        return 0u;
    }
    if (start1 < 1u) {
        start1 = 1u;
    }
    if (end1 == 0u || end1 > g_line_count) {
        end1 = g_line_count;
    }
    if (start1 > end1) {
        g_last_error = EDLIN_ERR_NOT_FOUND;
        return 0u;
    }

    for (line = start1; line <= end1; line++) {
        uint32_t idx = line - 1u;
        uint32_t col = find_substr(g_lines[idx], (uint32_t)g_line_lens[idx],
                                   g_old_txt, g_old_len, 0u);
        if (col != 0xFFFFFFFFu) {
            g_srch_match_line = line;
            g_srch_match_col = col;
            g_current = line;
            g_last_error = EDLIN_OK;
            return line;
        }
    }

    g_last_error = EDLIN_ERR_NOT_FOUND;
    return 0u;
}

/*
 * edlcmd1.asm REPLP / edlcmd2.asm REPLACE:
 * Replaces g_old_txt with g_new_txt across [start1, end1].
 * Returns number of replacements made. Sets g_last_error to EDLIN_ERR_TOOLNG
 * if a line would exceed 254 bytes.
 */
WASM_EXPORT uint32_t edlin_buf_replace(uint32_t start1, uint32_t end1, uint8_t replace_all) {
    uint32_t line;
    uint32_t count = 0u;

    g_last_error = EDLIN_OK;
    if (g_old_len == 0u || g_line_count == 0u) {
        g_last_error = EDLIN_ERR_NOT_FOUND;
        return 0u;
    }
    if (start1 < 1u) {
        start1 = 1u;
    }
    if (end1 == 0u || end1 > g_line_count) {
        end1 = g_line_count;
    }
    if (start1 > end1) {
        g_last_error = EDLIN_ERR_NOT_FOUND;
        return 0u;
    }

    for (line = start1; line <= end1; line++) {
        uint32_t idx = line - 1u;
        uint32_t cur_len = (uint32_t)g_line_lens[idx];
        uint32_t pos = 0u;

        while (pos < cur_len) {
            uint32_t col = find_substr(g_lines[idx], cur_len, g_old_txt, g_old_len, pos);
            uint32_t tail_len;
            uint32_t new_len;
            if (col == 0xFFFFFFFFu) {
                break;
            }
            new_len = cur_len - g_old_len + g_new_len;
            if (new_len > EDLIN_MAX_LINE_LEN) {
                g_last_error = EDLIN_ERR_TOOLNG;
                return count;
            }
            tail_len = cur_len - (col + g_old_len);
            byte_copy(g_tmp_line, g_lines[idx], col);
            byte_copy(&g_tmp_line[col], g_new_txt, g_new_len);
            byte_copy(&g_tmp_line[col + g_new_len], &g_lines[idx][col + g_old_len], tail_len);
            g_tmp_line[new_len] = 0u;
            byte_copy(g_lines[idx], g_tmp_line, new_len + 1u);
            g_line_lens[idx] = (uint16_t)new_len;
            cur_len = new_len;
            pos = col + g_new_len;
            g_current = line;
            count++;
            if (replace_all == 0u) {
                return count;
            }
        }
    }

    if (count == 0u) {
        g_last_error = EDLIN_ERR_NOT_FOUND;
    }
    return count;
}

/*
 * High-level command dispatcher: parses g_io_buf[0..len), resolves ranges,
 * and executes in-buffer commands (D, C, M, L/P current update, S, R, ?).
 */
WASM_EXPORT uint32_t edlin_dispatch_cmd(uint32_t len) {
    uint32_t cmd = edlin_parse_command(len);
    uint32_t err;

    if (cmd == EDLIN_CMD_ERROR) {
        return g_last_error;
    }
    err = edlin_resolve_range(cmd, g_param[0], g_param[1], g_param[2]);
    if (err != EDLIN_OK) {
        return err;
    }

    switch (cmd) {
    case EDLIN_CMD_DELETE:
        if (g_param_ct > 2u) {
            g_last_error = EDLIN_ERR_PARAM_COUNT;
            return EDLIN_ERR_PARAM_COUNT;
        }
        return edlin_buf_delete_range(g_res_start, g_res_end);

    case EDLIN_CMD_COPY:
        if (g_param_ct < 3u) {
            g_last_error = EDLIN_ERR_PARAM_COUNT;
            return EDLIN_ERR_PARAM_COUNT;
        }
        return edlin_buf_copy_range(g_res_start, g_res_end, g_res_dest, g_param[3]);

    case EDLIN_CMD_MOVE:
        if (g_param_ct != 3u) {
            g_last_error = EDLIN_ERR_PARAM_COUNT;
            return EDLIN_ERR_PARAM_COUNT;
        }
        return edlin_buf_move_range(g_res_start, g_res_end, g_res_dest);

    case EDLIN_CMD_PAGE:
        if (g_param_ct > 2u) {
            g_last_error = EDLIN_ERR_PARAM_COUNT;
            return EDLIN_ERR_PARAM_COUNT;
        }
        if (g_line_count > 0u && g_res_start <= g_line_count) {
            g_current = (g_res_end <= g_line_count) ? g_res_end : g_line_count;
        }
        return EDLIN_OK;

    case EDLIN_CMD_LIST:
        if (g_param_ct > 2u) {
            g_last_error = EDLIN_ERR_PARAM_COUNT;
            return EDLIN_ERR_PARAM_COUNT;
        }
        return EDLIN_OK;

    case EDLIN_CMD_SEARCH:
    case EDLIN_CMD_REPLACE: {
        uint8_t is_rep = (cmd == EDLIN_CMD_REPLACE) ? 1u : 0u;
        uint32_t arg_off = g_cmd_arg_off;
        uint32_t arg_len = g_cmd_arg_len;
        if (g_param_ct > 2u) {
            g_last_error = EDLIN_ERR_PARAM_COUNT;
            return EDLIN_ERR_PARAM_COUNT;
        }
        if (arg_len > 0u) {
            byte_copy(g_io_buf, &g_io_buf[arg_off], arg_len);
        }
        err = edlin_split_search_replace(arg_len, is_rep, g_qflg);
        if (err != EDLIN_OK) {
            return err;
        }
        if (is_rep) {
            (void)edlin_buf_replace(g_res_start, g_res_end, 1u);
            return g_last_error;
        }
        return (edlin_buf_search(g_res_start, g_res_end) != 0u) ? EDLIN_OK : EDLIN_ERR_NOT_FOUND;
    }

    default:
        return EDLIN_OK;
    }
}
