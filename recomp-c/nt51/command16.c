/*
 * NT 5.1 (Windows XP SP1) DOS COMMAND.COM core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/command/comequ.asm:
 *       COMBUFLEN (128), EXECPATHLEN (273), BatLen (32), max_nest (10),
 *       fCheckDrive (0x01), fSwitchAllowed (0x02), fLimitHelp (0x04),
 *       labracket ('<'), rabracket ('>'), vbar ('|'),
 *       ARGMAX (64), ARGBLEN (256)
 *   - base/mvdm/dos/v86/cmd/command/tdata.asm:
 *       COMTAB internal command table (37 commands and alias flags)
 *   - base/mvdm/dos/v86/cmd/command/init.asm:
 *       ENVBIG (32768), ENVSML (256, increased from 160 in M015),
 *       startup switches /C, /K, /P, /E:size, /MSG, /Y, /F,
 *       SetESwitch paragraph rounding ((size + 15) >> 4)
 *   - base/mvdm/dos/v86/cmd/command/tbatch.asm:
 *       ReadBat parameter expansion (%%, %0..%9, %NAME%)
 *   - base/mvdm/dos/v86/cmd/command/tbatch2.asm:
 *       SHIFT parameter window shift across BatParm[0..9]
 *   - base/mvdm/dos/v86/cmd/command/tenv.asm:
 *       UPCONV ASCII uppercase conversion, FIND, FIND_NAME_IN_ENVIRONMENT,
 *       ADD_NAME_TO_ENVIRONMENT, DELETE_NAME_IN_ENVIRONMENT,
 *       SCAN_DOUBLE_NULL, STORE_CHAR (max 0x8000 bytes)
 *   - base/mvdm/dos/v86/cmd/command/tpipe.asm:
 *       Pipeline and redirection handling (<, >, >>, |)
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Equates from comequ.asm ---- */

#define CMD16_COMBUFLEN      128u
#define CMD16_EXECPATHLEN    273u
#define CMD16_BATLEN          32u
#define CMD16_MAX_NEST        10u
#define CMD16_ARGMAX          64u
#define CMD16_ARGBLEN        256u

#define CMD16_F_CHECK_DRIVE   0x01u  /* fCheckDrive */
#define CMD16_F_SWITCH_ALLOW  0x02u  /* fSwitchAllowed */
#define CMD16_F_LIMIT_HELP    0x04u  /* fLimitHelp */

/* ---- Startup switch equates from init.asm ---- */

#define CMD16_ENV_MIN         160u   /* Pre-M015 minimum /E: size */
#define CMD16_ENV_DEFAULT     256u   /* ENVSML after M015 */
#define CMD16_ENV_MAX       32768u   /* ENVBIG (0x8000) */

#define CMD16_SW_C           (1u << 0)  /* /C command */
#define CMD16_SW_K           (1u << 1)  /* /K command (implies /P) */
#define CMD16_SW_P           (1u << 2)  /* /P permanent */
#define CMD16_SW_E           (1u << 3)  /* /E:size */
#define CMD16_SW_MSG         (1u << 4)  /* /MSG */
#define CMD16_SW_Y           (1u << 5)  /* /Y */
#define CMD16_SW_F           (1u << 6)  /* /F */

#define CMD16_SW_ERR_NONE      0u
#define CMD16_SW_ERR_BAD_SW    1u
#define CMD16_SW_ERR_DUP_SW    2u
#define CMD16_SW_ERR_BAD_ENV   3u

/* ---- Pipeline / redirection constants ---- */

#define CMD16_MAX_STAGES       8u
#define CMD16_STAGE_CMD_MAX  256u
#define CMD16_STAGE_PATH_MAX 128u

#define CMD16_SF_STDIN       (1u << 0)
#define CMD16_SF_STDOUT      (1u << 1)
#define CMD16_SF_APPEND      (1u << 2)
#define CMD16_SF_PIPE_IN     (1u << 3)
#define CMD16_SF_PIPE_OUT    (1u << 4)

/* ---- Internal command IDs matching tdata.asm COMTAB ---- */

#define CMD16_ID_NONE          0u
#define CMD16_ID_DIR           1u
#define CMD16_ID_TYPE          2u
#define CMD16_ID_REM           3u
#define CMD16_ID_COPY          4u
#define CMD16_ID_PAUSE         5u
#define CMD16_ID_DATE          6u
#define CMD16_ID_TIME          7u
#define CMD16_ID_VER           8u
#define CMD16_ID_VOL           9u
#define CMD16_ID_CD           10u
#define CMD16_ID_CHDIR        11u
#define CMD16_ID_MD           12u
#define CMD16_ID_MKDIR        13u
#define CMD16_ID_RD           14u
#define CMD16_ID_RMDIR        15u
#define CMD16_ID_DEL          16u
#define CMD16_ID_ERASE        17u
#define CMD16_ID_REN          18u
#define CMD16_ID_RENAME       19u
#define CMD16_ID_CLS          20u
#define CMD16_ID_PATH         21u
#define CMD16_ID_PROMPT       22u
#define CMD16_ID_SET          23u
#define CMD16_ID_ECHO         24u
#define CMD16_ID_GOTO         25u
#define CMD16_ID_SHIFT        26u
#define CMD16_ID_IF           27u
#define CMD16_ID_FOR          28u
#define CMD16_ID_CALL         29u
#define CMD16_ID_EXIT         30u
#define CMD16_ID_LH           31u
#define CMD16_ID_LOADHIGH     32u
#define CMD16_ID_TRUENAME     33u
#define CMD16_ID_CHCP         34u
#define CMD16_ID_CTTY         35u
#define CMD16_ID_BREAK        36u
#define CMD16_ID_VERIFY       37u
#define CMD16_CMD_COUNT       37u

/* ---- Static buffers (avoid wasm32 64 KiB stack limit and libc imports) ---- */

#define CMD16_IO_BUF_SIZE   4096u
#define CMD16_BAT_MAX_ARGS    32u
#define CMD16_BAT_BUF_SIZE  2048u

static uint8_t g_in_buf[CMD16_IO_BUF_SIZE];
static uint8_t g_out_buf[CMD16_IO_BUF_SIZE];

/* DOS environment block: NUL-separated KEY=VAL\0...\0\0 */
static uint8_t g_env[CMD16_ENV_MAX];
static uint32_t g_env_cap = CMD16_ENV_DEFAULT;

/* Startup switch parser results */
static uint32_t g_sw_flags = 0u;
static uint32_t g_sw_env_size = CMD16_ENV_DEFAULT;
static uint32_t g_sw_env_paras = (CMD16_ENV_DEFAULT + 15u) >> 4;
static uint32_t g_sw_tail_off = 0u;
static uint32_t g_sw_tail_len = 0u;
static uint32_t g_sw_err = CMD16_SW_ERR_NONE;

/* Batch parameter table (%0..%9 plus SHIFT window) */
static uint8_t g_bat_buf[CMD16_BAT_BUF_SIZE];
static uint32_t g_bat_used = 0u;
static uint32_t g_bat_off[CMD16_BAT_MAX_ARGS];
static uint32_t g_bat_len[CMD16_BAT_MAX_ARGS];
static uint8_t g_bat_present[CMD16_BAT_MAX_ARGS];
static uint32_t g_bat_shift = 0u;

/* Pipeline / redirection stage storage */
static uint8_t g_stage_cmd[CMD16_MAX_STAGES][CMD16_STAGE_CMD_MAX];
static uint32_t g_stage_cmd_len[CMD16_MAX_STAGES];
static uint8_t g_stage_in[CMD16_MAX_STAGES][CMD16_STAGE_PATH_MAX];
static uint32_t g_stage_in_len[CMD16_MAX_STAGES];
static uint8_t g_stage_out[CMD16_MAX_STAGES][CMD16_STAGE_PATH_MAX];
static uint32_t g_stage_out_len[CMD16_MAX_STAGES];
static uint32_t g_stage_flags[CMD16_MAX_STAGES];
static uint32_t g_stage_count = 0u;

/* ---- Local freestanding byte helpers (no libc imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t upconv(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 0x20u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t');
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9');
}

static uint32_t ci_eq_n(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        if (upconv(a[i]) != upconv(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

/* ---- Internal command table from tdata.asm COMTAB ---- */

typedef struct {
    uint32_t id;
    uint32_t canon_id;
    uint32_t flags;
    const char *name;
} cmd16_entry_t;

static const cmd16_entry_t g_comtab[CMD16_CMD_COUNT] = {
    { CMD16_ID_DIR,      CMD16_ID_DIR,      CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "DIR" },
    { CMD16_ID_TYPE,     CMD16_ID_TYPE,     CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "TYPE" },
    { CMD16_ID_REM,      CMD16_ID_REM,      CMD16_F_SWITCH_ALLOW | CMD16_F_LIMIT_HELP,  "REM" },
    { CMD16_ID_COPY,     CMD16_ID_COPY,     CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "COPY" },
    { CMD16_ID_PAUSE,    CMD16_ID_PAUSE,    CMD16_F_SWITCH_ALLOW | CMD16_F_LIMIT_HELP,  "PAUSE" },
    { CMD16_ID_DATE,     CMD16_ID_DATE,     CMD16_F_SWITCH_ALLOW,                       "DATE" },
    { CMD16_ID_TIME,     CMD16_ID_TIME,     CMD16_F_SWITCH_ALLOW,                       "TIME" },
    { CMD16_ID_VER,      CMD16_ID_VER,      CMD16_F_SWITCH_ALLOW,                       "VER" },
    { CMD16_ID_VOL,      CMD16_ID_VOL,      CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "VOL" },
    { CMD16_ID_CD,       CMD16_ID_CD,       CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "CD" },
    { CMD16_ID_CHDIR,    CMD16_ID_CD,       CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "CHDIR" },
    { CMD16_ID_MD,       CMD16_ID_MD,       CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "MD" },
    { CMD16_ID_MKDIR,    CMD16_ID_MD,       CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "MKDIR" },
    { CMD16_ID_RD,       CMD16_ID_RD,       CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "RD" },
    { CMD16_ID_RMDIR,    CMD16_ID_RD,       CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "RMDIR" },
    { CMD16_ID_DEL,      CMD16_ID_DEL,      CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "DEL" },
    { CMD16_ID_ERASE,    CMD16_ID_DEL,      CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "ERASE" },
    { CMD16_ID_REN,      CMD16_ID_REN,      CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "REN" },
    { CMD16_ID_RENAME,   CMD16_ID_REN,      CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "RENAME" },
    { CMD16_ID_CLS,      CMD16_ID_CLS,      0u,                                         "CLS" },
    { CMD16_ID_PATH,     CMD16_ID_PATH,     CMD16_F_SWITCH_ALLOW,                       "PATH" },
    { CMD16_ID_PROMPT,   CMD16_ID_PROMPT,   CMD16_F_SWITCH_ALLOW | CMD16_F_LIMIT_HELP,  "PROMPT" },
    { CMD16_ID_SET,      CMD16_ID_SET,      CMD16_F_SWITCH_ALLOW | CMD16_F_LIMIT_HELP,  "SET" },
    { CMD16_ID_ECHO,     CMD16_ID_ECHO,     CMD16_F_SWITCH_ALLOW | CMD16_F_LIMIT_HELP,  "ECHO" },
    { CMD16_ID_GOTO,     CMD16_ID_GOTO,     CMD16_F_SWITCH_ALLOW | CMD16_F_LIMIT_HELP,  "GOTO" },
    { CMD16_ID_SHIFT,    CMD16_ID_SHIFT,    CMD16_F_SWITCH_ALLOW,                       "SHIFT" },
    { CMD16_ID_IF,       CMD16_ID_IF,       CMD16_F_SWITCH_ALLOW | CMD16_F_LIMIT_HELP,  "IF" },
    { CMD16_ID_FOR,      CMD16_ID_FOR,      CMD16_F_SWITCH_ALLOW | CMD16_F_LIMIT_HELP,  "FOR" },
    { CMD16_ID_CALL,     CMD16_ID_CALL,     CMD16_F_SWITCH_ALLOW,                       "CALL" },
    { CMD16_ID_EXIT,     CMD16_ID_EXIT,     0u,                                         "EXIT" },
    { CMD16_ID_LH,       CMD16_ID_LH,       CMD16_F_SWITCH_ALLOW,                       "LH" },
    { CMD16_ID_LOADHIGH, CMD16_ID_LH,       CMD16_F_SWITCH_ALLOW,                       "LOADHIGH" },
    { CMD16_ID_TRUENAME, CMD16_ID_TRUENAME, CMD16_F_SWITCH_ALLOW | CMD16_F_CHECK_DRIVE, "TRUENAME" },
    { CMD16_ID_CHCP,     CMD16_ID_CHCP,     CMD16_F_SWITCH_ALLOW,                       "CHCP" },
    { CMD16_ID_CTTY,     CMD16_ID_CTTY,     CMD16_F_CHECK_DRIVE | CMD16_F_SWITCH_ALLOW, "CTTY" },
    { CMD16_ID_BREAK,    CMD16_ID_BREAK,    CMD16_F_SWITCH_ALLOW,                       "BREAK" },
    { CMD16_ID_VERIFY,   CMD16_ID_VERIFY,   CMD16_F_SWITCH_ALLOW,                       "VERIFY" }
};

/* ---- Exported buffer accessors ---- */

WASM_EXPORT uint32_t cmd16_in_ptr(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

WASM_EXPORT uint32_t cmd16_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t cmd16_io_buf_size(void) {
    return CMD16_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t cmd16_env_data_ptr(void) {
    return (uint32_t)(uintptr_t)g_env;
}

/* ---- Exported COMTAB lookup helpers ---- */

WASM_EXPORT uint32_t cmd16_cmd_count(void) {
    return CMD16_CMD_COUNT;
}

WASM_EXPORT uint32_t cmd16_lookup_cmd(uint32_t name_ptr, uint32_t name_len) {
    const uint8_t *name = (const uint8_t *)(uintptr_t)name_ptr;
    uint32_t i;

    if (name_len == 0u || name_len > 16u) {
        return CMD16_ID_NONE;
    }

    for (i = 0u; i < CMD16_CMD_COUNT; i++) {
        uint32_t elen = cstr_len(g_comtab[i].name);
        if (elen == name_len && ci_eq_n(name, (const uint8_t *)g_comtab[i].name, elen)) {
            return g_comtab[i].id;
        }
    }
    return CMD16_ID_NONE;
}

WASM_EXPORT uint32_t cmd16_cmd_flags(uint32_t id) {
    uint32_t i;
    for (i = 0u; i < CMD16_CMD_COUNT; i++) {
        if (g_comtab[i].id == id) {
            return g_comtab[i].flags;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t cmd16_cmd_canonical_id(uint32_t id) {
    uint32_t i;
    for (i = 0u; i < CMD16_CMD_COUNT; i++) {
        if (g_comtab[i].id == id) {
            return g_comtab[i].canon_id;
        }
    }
    return CMD16_ID_NONE;
}

WASM_EXPORT uint32_t cmd16_cmd_name_at(uint32_t idx, uint32_t out_ptr, uint32_t max_len) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t len;
    uint32_t copy_len;

    if (idx >= CMD16_CMD_COUNT) {
        return 0u;
    }
    len = cstr_len(g_comtab[idx].name);
    copy_len = len;
    if (copy_len > max_len) {
        copy_len = max_len;
    }
    if (copy_len > 0u) {
        copy_bytes(out, (const uint8_t *)g_comtab[idx].name, copy_len);
    }
    return len;
}

/* ---- Startup switch parser from init.asm ---- */

static uint32_t clamp_env_size(uint32_t val) {
    if (val < CMD16_ENV_MIN) {
        return CMD16_ENV_MIN;
    }
    if (val > CMD16_ENV_MAX) {
        return CMD16_ENV_MAX;
    }
    return val;
}

WASM_EXPORT uint32_t cmd16_parse_switches(uint32_t line_ptr, uint32_t line_len) {
    const uint8_t *line = (const uint8_t *)(uintptr_t)line_ptr;
    uint32_t pos = 0u;

    g_sw_flags = 0u;
    g_sw_env_size = CMD16_ENV_DEFAULT;
    g_sw_env_paras = (CMD16_ENV_DEFAULT + 15u) >> 4;
    g_sw_tail_off = 0u;
    g_sw_tail_len = 0u;
    g_sw_err = CMD16_SW_ERR_NONE;

    while (pos < line_len) {
        while (pos < line_len && is_space(line[pos])) {
            pos++;
        }
        if (pos >= line_len) {
            break;
        }
        if (line[pos] != (uint8_t)'/') {
            /* First non-switch token: record tail offset and stop */
            g_sw_tail_off = pos;
            g_sw_tail_len = line_len - pos;
            break;
        }

        pos++; /* skip '/' */
        if (pos >= line_len) {
            g_sw_err = CMD16_SW_ERR_BAD_SW;
            break;
        }

        {
            uint8_t ch = upconv(line[pos]);
            if (ch == (uint8_t)'C') {
                pos++;
                g_sw_flags |= CMD16_SW_C;
                while (pos < line_len && is_space(line[pos])) {
                    pos++;
                }
                g_sw_tail_off = pos;
                g_sw_tail_len = line_len - pos;
                break;
            } else if (ch == (uint8_t)'K') {
                pos++;
                /* init.asm: /K turns on /P if not already specified */
                g_sw_flags |= (CMD16_SW_K | CMD16_SW_P);
                while (pos < line_len && is_space(line[pos])) {
                    pos++;
                }
                g_sw_tail_off = pos;
                g_sw_tail_len = line_len - pos;
                break;
            } else if (ch == (uint8_t)'P') {
                pos++;
                if ((g_sw_flags & CMD16_SW_P) != 0u) {
                    g_sw_err = CMD16_SW_ERR_DUP_SW;
                }
                g_sw_flags |= CMD16_SW_P;
            } else if (ch == (uint8_t)'Y') {
                pos++;
                g_sw_flags |= CMD16_SW_Y;
            } else if (ch == (uint8_t)'F') {
                pos++;
                if ((g_sw_flags & CMD16_SW_F) != 0u) {
                    g_sw_err = CMD16_SW_ERR_DUP_SW;
                }
                g_sw_flags |= CMD16_SW_F;
            } else if (ch == (uint8_t)'M') {
                if (pos + 2u < line_len &&
                    upconv(line[pos + 1u]) == (uint8_t)'S' &&
                    upconv(line[pos + 2u]) == (uint8_t)'G') {
                    pos += 3u;
                    if ((g_sw_flags & CMD16_SW_MSG) != 0u) {
                        g_sw_err = CMD16_SW_ERR_DUP_SW;
                    }
                    g_sw_flags |= CMD16_SW_MSG;
                } else {
                    g_sw_err = CMD16_SW_ERR_BAD_SW;
                    break;
                }
            } else if (ch == (uint8_t)'E') {
                uint32_t val = 0u;
                uint32_t digits = 0u;
                pos++;
                if (pos >= line_len || line[pos] != (uint8_t)':') {
                    g_sw_err = CMD16_SW_ERR_BAD_ENV;
                    break;
                }
                pos++;
                while (pos < line_len && is_digit(line[pos])) {
                    uint32_t d = (uint32_t)(line[pos] - (uint8_t)'0');
                    if (val < 1000000u) {
                        val = (val * 10u) + d;
                    }
                    digits++;
                    pos++;
                }
                if (digits == 0u) {
                    g_sw_err = CMD16_SW_ERR_BAD_ENV;
                    break;
                }
                if ((g_sw_flags & CMD16_SW_E) != 0u) {
                    g_sw_err = CMD16_SW_ERR_DUP_SW;
                }
                g_sw_flags |= CMD16_SW_E;
                g_sw_env_size = clamp_env_size(val);
                g_sw_env_paras = (g_sw_env_size + 15u) >> 4;
            } else {
                g_sw_err = CMD16_SW_ERR_BAD_SW;
                break;
            }
        }
    }

    return g_sw_flags;
}

WASM_EXPORT uint32_t cmd16_sw_flags(void) {
    return g_sw_flags;
}

WASM_EXPORT uint32_t cmd16_sw_env_size(void) {
    return g_sw_env_size;
}

WASM_EXPORT uint32_t cmd16_sw_env_paras(void) {
    return g_sw_env_paras;
}

WASM_EXPORT uint32_t cmd16_sw_tail_offset(void) {
    return g_sw_tail_off;
}

WASM_EXPORT uint32_t cmd16_sw_tail_len(void) {
    return g_sw_tail_len;
}

WASM_EXPORT uint32_t cmd16_sw_error(void) {
    return g_sw_err;
}

/* ---- DOS environment block helpers from tenv.asm ---- */

static uint32_t env_scan_double_null(void) {
    uint32_t pos = 0u;
    while (pos < g_env_cap) {
        if (g_env[pos] == 0u) {
            return pos;
        }
        while (pos < g_env_cap && g_env[pos] != 0u) {
            pos++;
        }
        if (pos < g_env_cap) {
            pos++; /* skip NUL terminator of this entry */
        }
    }
    return g_env_cap > 0u ? (g_env_cap - 1u) : 0u;
}

/* Find entry offset by case-insensitive key, returns 0xFFFFFFFFu if not found */
static uint32_t env_find_entry(const uint8_t *key, uint32_t key_len) {
    uint32_t pos = 0u;

    if (key_len == 0u) {
        return 0xFFFFFFFFu;
    }

    while (pos < g_env_cap && g_env[pos] != 0u) {
        uint32_t start = pos;
        uint32_t eq = 0u;
        uint32_t has_eq = 0u;
        while (pos < g_env_cap && g_env[pos] != 0u) {
            if (!has_eq && g_env[pos] == (uint8_t)'=') {
                eq = pos - start;
                has_eq = 1u;
            }
            pos++;
        }
        if (has_eq && eq == key_len && ci_eq_n(g_env + start, key, key_len)) {
            return start;
        }
        if (pos < g_env_cap) {
            pos++;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t cmd16_env_init(uint32_t capacity) {
    g_env_cap = clamp_env_size(capacity);
    zero_bytes(g_env, g_env_cap);
    return g_env_cap;
}

WASM_EXPORT uint32_t cmd16_env_capacity(void) {
    return g_env_cap;
}

WASM_EXPORT uint32_t cmd16_env_bytes_used(void) {
    uint32_t end = env_scan_double_null();
    if (end == 0u) {
        /* Empty env has a single NUL (or double NUL reserved) */
        return 1u;
    }
    return end + 1u;
}

WASM_EXPORT uint32_t cmd16_env_bytes_free(void) {
    uint32_t used = cmd16_env_bytes_used();
    if (used >= g_env_cap) {
        return 0u;
    }
    return g_env_cap - used;
}

WASM_EXPORT uint32_t cmd16_env_count(void) {
    uint32_t pos = 0u;
    uint32_t count = 0u;
    while (pos < g_env_cap && g_env[pos] != 0u) {
        count++;
        while (pos < g_env_cap && g_env[pos] != 0u) {
            pos++;
        }
        if (pos < g_env_cap) {
            pos++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t cmd16_env_delete(uint32_t key_ptr, uint32_t key_len) {
    const uint8_t *key = (const uint8_t *)(uintptr_t)key_ptr;
    uint32_t start = env_find_entry(key, key_len);
    uint32_t next;
    uint32_t end;
    uint32_t i;

    if (start == 0xFFFFFFFFu) {
        return 0u;
    }

    next = start;
    while (next < g_env_cap && g_env[next] != 0u) {
        next++;
    }
    if (next < g_env_cap) {
        next++; /* skip entry NUL */
    }

    end = env_scan_double_null();
    if (end < next) {
        /* Deleted the last entry */
        g_env[start] = 0u;
        if (start + 1u < g_env_cap) {
            g_env[start + 1u] = 0u;
        }
        return 1u;
    }

    /* Compact remaining entries including the terminating double NUL */
    {
        uint32_t move_len = (end - next) + 1u;
        for (i = 0u; i < move_len; i++) {
            g_env[start + i] = g_env[next + i];
        }
        if (start + move_len < g_env_cap) {
            g_env[start + move_len] = 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t cmd16_env_get(uint32_t key_ptr, uint32_t key_len,
                                   uint32_t out_ptr, uint32_t out_max) {
    const uint8_t *key = (const uint8_t *)(uintptr_t)key_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t start = env_find_entry(key, key_len);
    uint32_t val_start;
    uint32_t val_len = 0u;
    uint32_t copy_len;

    if (start == 0xFFFFFFFFu) {
        return 0xFFFFFFFFu;
    }

    val_start = start + key_len + 1u; /* skip key and '=' */
    while (val_start + val_len < g_env_cap && g_env[val_start + val_len] != 0u) {
        val_len++;
    }

    copy_len = val_len;
    if (copy_len > out_max) {
        copy_len = out_max;
    }
    if (copy_len > 0u) {
        copy_bytes(out, g_env + val_start, copy_len);
    }
    return val_len;
}

WASM_EXPORT uint32_t cmd16_env_set(uint32_t key_ptr, uint32_t key_len,
                                   uint32_t val_ptr, uint32_t val_len) {
    const uint8_t *key = (const uint8_t *)(uintptr_t)key_ptr;
    const uint8_t *val = (const uint8_t *)(uintptr_t)val_ptr;
    uint32_t i;
    uint32_t need;
    uint32_t end;

    if (key_len == 0u) {
        return 0u;
    }
    for (i = 0u; i < key_len; i++) {
        if (key[i] == 0u || key[i] == (uint8_t)'=') {
            return 0u;
        }
    }

    /* Empty value deletes the variable, matching SET KEY= in tenv.asm */
    if (val_len == 0u) {
        (void)cmd16_env_delete(key_ptr, key_len);
        return 1u;
    }

    /* Check space before deleting existing entry? Calculate needed bytes. */
    need = key_len + 1u + val_len + 1u; /* KEY=VAL\0 */
    {
        uint32_t existing = env_find_entry(key, key_len);
        uint32_t reclaimed = 0u;
        uint32_t free_bytes = cmd16_env_bytes_free();
        if (existing != 0xFFFFFFFFu) {
            uint32_t p = existing;
            while (p < g_env_cap && g_env[p] != 0u) {
                p++;
            }
            reclaimed = (p - existing) + 1u;
        }
        /* Keep room for final terminating NUL */
        if (need + 1u > free_bytes + reclaimed + 1u) {
            return 0u;
        }
    }

    if (env_find_entry(key, key_len) != 0xFFFFFFFFu) {
        (void)cmd16_env_delete(key_ptr, key_len);
    }

    end = env_scan_double_null();
    if (end + need + 1u > g_env_cap) {
        return 0u;
    }

    /* tenv.asm MOVE_NAME uppercases the variable name */
    for (i = 0u; i < key_len; i++) {
        g_env[end + i] = upconv(key[i]);
    }
    g_env[end + key_len] = (uint8_t)'=';
    for (i = 0u; i < val_len; i++) {
        g_env[end + key_len + 1u + i] = val[i];
    }
    g_env[end + key_len + 1u + val_len] = 0u;
    g_env[end + key_len + 1u + val_len + 1u] = 0u;
    return 1u;
}

/* ---- Batch parameter (%0..%9, %%) and env (%NAME%) expander from tbatch.asm / tbatch2.asm ---- */

WASM_EXPORT void cmd16_batch_reset(void) {
    uint32_t i;
    g_bat_used = 0u;
    g_bat_shift = 0u;
    for (i = 0u; i < CMD16_BAT_MAX_ARGS; i++) {
        g_bat_off[i] = 0u;
        g_bat_len[i] = 0u;
        g_bat_present[i] = 0u;
    }
}

WASM_EXPORT uint32_t cmd16_batch_set_arg(uint32_t idx, uint32_t arg_ptr, uint32_t arg_len) {
    const uint8_t *arg = (const uint8_t *)(uintptr_t)arg_ptr;

    if (idx >= CMD16_BAT_MAX_ARGS) {
        return 0u;
    }
    if (g_bat_used + arg_len > CMD16_BAT_BUF_SIZE) {
        return 0u;
    }

    g_bat_off[idx] = g_bat_used;
    g_bat_len[idx] = arg_len;
    g_bat_present[idx] = 1u;
    if (arg_len > 0u) {
        copy_bytes(g_bat_buf + g_bat_used, arg, arg_len);
        g_bat_used += arg_len;
    }
    return 1u;
}

WASM_EXPORT uint32_t cmd16_batch_shift(uint32_t count) {
    g_bat_shift += count;
    if (g_bat_shift > CMD16_BAT_MAX_ARGS) {
        g_bat_shift = CMD16_BAT_MAX_ARGS;
    }
    return g_bat_shift;
}

WASM_EXPORT uint32_t cmd16_batch_shift_offset(void) {
    return g_bat_shift;
}

static uint32_t append_byte(uint8_t *dst, uint32_t dst_pos, uint32_t dst_max, uint8_t c) {
    if (dst_pos < dst_max) {
        dst[dst_pos] = c;
    }
    return dst_pos + 1u;
}

WASM_EXPORT uint32_t cmd16_batch_expand(uint32_t src_ptr, uint32_t src_len,
                                        uint32_t dst_ptr, uint32_t dst_max) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t sp = 0u;
    uint32_t dp = 0u;

    while (sp < src_len) {
        if (src[sp] != (uint8_t)'%') {
            dp = append_byte(dst, dp, dst_max, src[sp]);
            sp++;
            continue;
        }

        if (sp + 1u >= src_len) {
            /* Trailing '%' at end of line: copy literally */
            dp = append_byte(dst, dp, dst_max, (uint8_t)'%');
            sp++;
            break;
        }

        {
            uint8_t next = src[sp + 1u];
            if (next == (uint8_t)'%') {
                /* tbatch.asm: two consecutive '%' collapse to a single '%' */
                dp = append_byte(dst, dp, dst_max, (uint8_t)'%');
                sp += 2u;
                continue;
            }
            if (is_digit(next)) {
                uint32_t slot = (uint32_t)(next - (uint8_t)'0') + g_bat_shift;
                sp += 2u;
                if (slot < CMD16_BAT_MAX_ARGS && g_bat_present[slot]) {
                    uint32_t off = g_bat_off[slot];
                    uint32_t len = g_bat_len[slot];
                    uint32_t k;
                    for (k = 0u; k < len; k++) {
                        dp = append_byte(dst, dp, dst_max, g_bat_buf[off + k]);
                    }
                }
                continue;
            }

            /* %NAME% environment lookup */
            {
                uint32_t name_start = sp + 1u;
                uint32_t p = name_start;
                while (p < src_len && src[p] != (uint8_t)'%') {
                    p++;
                }
                if (p >= src_len) {
                    /* Unterminated '%' - copy literally as in tbatch.asm GETENV1 */
                    uint32_t k;
                    for (k = sp; k < src_len; k++) {
                        dp = append_byte(dst, dp, dst_max, src[k]);
                    }
                    sp = src_len;
                    break;
                }
                {
                    uint32_t name_len = p - name_start;
                    uint32_t entry = env_find_entry(src + name_start, name_len);
                    sp = p + 1u;
                    if (entry != 0xFFFFFFFFu) {
                        uint32_t vp = entry + name_len + 1u;
                        while (vp < g_env_cap && g_env[vp] != 0u) {
                            dp = append_byte(dst, dp, dst_max, g_env[vp]);
                            vp++;
                        }
                    }
                }
            }
        }
    }

    return dp;
}

/* ---- Redirection and pipe splitter (<, >, >>, |) respecting double quotes ---- */

static uint32_t trim_copy(uint8_t *dst, uint32_t dst_max, const uint8_t *src, uint32_t len) {
    uint32_t s = 0u;
    uint32_t e = len;
    uint32_t out_len;
    while (s < e && is_space(src[s])) {
        s++;
    }
    while (e > s && is_space(src[e - 1u])) {
        e--;
    }
    out_len = e - s;
    if (out_len > dst_max) {
        out_len = dst_max;
    }
    if (out_len > 0u) {
        copy_bytes(dst, src + s, out_len);
    }
    return out_len;
}

static uint32_t parse_stage_redir(uint32_t st, const uint8_t *seg, uint32_t seg_len) {
    uint32_t p = 0u;
    uint32_t cmd_pos = 0u;
    uint32_t in_quote = 0u;
    uint8_t raw_cmd[CMD16_STAGE_CMD_MAX];

    g_stage_cmd_len[st] = 0u;
    g_stage_in_len[st] = 0u;
    g_stage_out_len[st] = 0u;
    g_stage_flags[st] = 0u;

    while (p < seg_len) {
        uint8_t c = seg[p];
        if (c == (uint8_t)'"') {
            in_quote = !in_quote;
            if (cmd_pos < CMD16_STAGE_CMD_MAX) {
                raw_cmd[cmd_pos++] = c;
            }
            p++;
            continue;
        }
        if (!in_quote && (c == (uint8_t)'<' || c == (uint8_t)'>')) {
            uint32_t is_out = (c == (uint8_t)'>');
            uint32_t is_append = 0u;
            uint32_t fname_start;
            uint32_t fname_len = 0u;
            uint32_t fquote = 0u;
            uint8_t *dest = is_out ? g_stage_out[st] : g_stage_in[st];

            p++;
            if (is_out && p < seg_len && seg[p] == (uint8_t)'>') {
                is_append = 1u;
                p++;
            }
            while (p < seg_len && is_space(seg[p])) {
                p++;
            }
            if (p >= seg_len) {
                return 0u; /* missing filename */
            }
            fname_start = p;
            while (p < seg_len) {
                uint8_t fc = seg[p];
                if (fc == (uint8_t)'"') {
                    fquote = !fquote;
                    p++;
                    continue;
                }
                if (!fquote && (is_space(fc) || fc == (uint8_t)'<' || fc == (uint8_t)'>')) {
                    break;
                }
                if (fname_len < CMD16_STAGE_PATH_MAX) {
                    dest[fname_len++] = fc;
                }
                p++;
            }
            if (p == fname_start || fname_len == 0u) {
                return 0u;
            }
            if (is_out) {
                g_stage_out_len[st] = fname_len;
                g_stage_flags[st] |= CMD16_SF_STDOUT;
                if (is_append) {
                    g_stage_flags[st] |= CMD16_SF_APPEND;
                } else {
                    g_stage_flags[st] &= ~CMD16_SF_APPEND;
                }
            } else {
                g_stage_in_len[st] = fname_len;
                g_stage_flags[st] |= CMD16_SF_STDIN;
            }
            continue;
        }

        if (cmd_pos < CMD16_STAGE_CMD_MAX) {
            raw_cmd[cmd_pos++] = c;
        }
        p++;
    }

    g_stage_cmd_len[st] = trim_copy(g_stage_cmd[st], CMD16_STAGE_CMD_MAX, raw_cmd, cmd_pos);
    return 1u;
}

WASM_EXPORT uint32_t cmd16_split_pipeline(uint32_t line_ptr, uint32_t line_len) {
    const uint8_t *line = (const uint8_t *)(uintptr_t)line_ptr;
    uint32_t p = 0u;
    uint32_t seg_start = 0u;
    uint32_t in_quote = 0u;
    uint32_t st = 0u;
    uint32_t i;

    g_stage_count = 0u;

    /* Skip leading/trailing whitespace check for empty line */
    {
        uint32_t any = 0u;
        for (i = 0u; i < line_len; i++) {
            if (!is_space(line[i])) {
                any = 1u;
                break;
            }
        }
        if (!any) {
            return 0u;
        }
    }

    while (p <= line_len) {
        uint32_t at_pipe = 0u;
        if (p < line_len) {
            if (line[p] == (uint8_t)'"') {
                in_quote = !in_quote;
            } else if (!in_quote && line[p] == (uint8_t)'|') {
                at_pipe = 1u;
            }
        }
        if (p == line_len || at_pipe) {
            if (st >= CMD16_MAX_STAGES) {
                return 0xFFFFFFFFu;
            }
            if (!parse_stage_redir(st, line + seg_start, p - seg_start)) {
                return 0xFFFFFFFFu;
            }
            if (g_stage_cmd_len[st] == 0u) {
                return 0xFFFFFFFFu;
            }
            st++;
            seg_start = p + 1u;
        }
        p++;
    }

    for (i = 0u; i < st; i++) {
        if (i > 0u) {
            g_stage_flags[i] |= CMD16_SF_PIPE_IN;
        }
        if (i + 1u < st) {
            g_stage_flags[i] |= CMD16_SF_PIPE_OUT;
        }
    }

    g_stage_count = st;
    return st;
}

WASM_EXPORT uint32_t cmd16_stage_count(void) {
    return g_stage_count;
}

WASM_EXPORT uint32_t cmd16_stage_cmd(uint32_t idx, uint32_t out_ptr, uint32_t max_len) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t len;
    uint32_t copy_len;
    if (idx >= g_stage_count) {
        return 0u;
    }
    len = g_stage_cmd_len[idx];
    copy_len = len > max_len ? max_len : len;
    if (copy_len > 0u) {
        copy_bytes(out, g_stage_cmd[idx], copy_len);
    }
    return len;
}

WASM_EXPORT uint32_t cmd16_stage_stdin(uint32_t idx, uint32_t out_ptr, uint32_t max_len) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t len;
    uint32_t copy_len;
    if (idx >= g_stage_count) {
        return 0u;
    }
    len = g_stage_in_len[idx];
    copy_len = len > max_len ? max_len : len;
    if (copy_len > 0u) {
        copy_bytes(out, g_stage_in[idx], copy_len);
    }
    return len;
}

WASM_EXPORT uint32_t cmd16_stage_stdout(uint32_t idx, uint32_t out_ptr, uint32_t max_len) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t len;
    uint32_t copy_len;
    if (idx >= g_stage_count) {
        return 0u;
    }
    len = g_stage_out_len[idx];
    copy_len = len > max_len ? max_len : len;
    if (copy_len > 0u) {
        copy_bytes(out, g_stage_out[idx], copy_len);
    }
    return len;
}

WASM_EXPORT uint32_t cmd16_stage_stdout_append(uint32_t idx) {
    if (idx >= g_stage_count) {
        return 0u;
    }
    return (g_stage_flags[idx] & CMD16_SF_APPEND) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t cmd16_stage_flags(uint32_t idx) {
    if (idx >= g_stage_count) {
        return 0u;
    }
    return g_stage_flags[idx];
}
