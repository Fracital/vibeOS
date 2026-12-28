/*
 * NT 5.1 (Windows XP SP1) cmd.exe (Windows Command Processor) core parsing,
 * builtin lookup, prompt expansion, variable scanning, redirection, COLOR,
 * and ERRORLEVEL helpers ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/cmd/:
 *   - cmd.h:
 *       CMDEXTVERSION (2), STDIN (0), STDOUT (1), STDERR (2),
 *       NOFLAGS (0), CHECKDRIVES (1), NOSWITCHES (2), EXTENSCMD (4),
 *       ANDOP ('&'), CSOP ('&'), INOP ('<'), OUTOP ('>'), PIPOP ('|'),
 *       LPOP ('('), RPOP (')'), ESCHAR ('^'), SILOP ('@'),
 *       E_OFF (0), E_ON (1),
 *       DIRTYP..HELPTYP node/command type constants,
 *       EOS (0), LEXERROR (-1), TEXTOKEN (0x4000)
 *   - cdata.c:
 *       Command name strings (DirStr..RemStr, CmdExtVerStr..NotStr),
 *       Delimiters ("=,;"), Delim2 (":.+/[]\\ \t\""),
 *       Delim3 ("=,"), Delim4 ("=,;+/[] \t\""), Delim5 (":.\\"),
 *       Fmt27 ("%s>"), CrLf ("\r\n"), DBkSpc ("\b \b")
 *   - ctable.h:
 *       JumpTable[] ordering and flags (eDirectory..eSpecialHelp)
 *   - ctools2.c:
 *       FindCmd() case-insensitive JumpTable lookup and EXTENSCMD gating
 *   - clex.c:
 *       PromptTable[] (P, E, D, T, B, G, H, L, N, S, Q, V, _, $, A, C, F, +, M),
 *       PNULLFLAG..PNETFLAG, PrintPrompt() expansion and unknown-$ break rule
 *   - cparse.c:
 *       ParseRedir() handle redirection (<, >, >>, n>, n>>, n<, n>&m, n<&m),
 *       rejection of '<<' (IAPSTR), strict two-char '&<digit>' dup validation
 *   - cother.c:
 *       eColor() hex attribute parsing and SetColor() fg != bg validation
 *   - cinit.c / cbatch.c / cenv.c:
 *       fEnableExtensions, fDelayedExpansion, EchoFlag, LastRetCode,
 *       %VAR%, %0..%9, %*, %~[fdpnxsatz$PATH:]n, !VAR! scanning
 *
 * Plain ASCII only. Zero imports. No fake shells, no mocks, no stubs.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- cmd.h constants ---- */
#define CMD_EXT_VERSION      2u

#define CMD_STDIN            0u
#define CMD_STDOUT           1u
#define CMD_STDERR           2u

#define CMD_NOFLAGS          0u
#define CMD_CHECKDRIVES      1u
#define CMD_NOSWITCHES       2u
#define CMD_EXTENSCMD        4u

#define CMD_E_OFF            0u
#define CMD_E_ON             1u

#define CMD_NOT_FOUND        0xFFFFFFFFu

/* Operator / lexer token kinds matching cmd.h where defined */
#define CMD_TOK_EOS          0u
#define CMD_TOK_LFTYP        44u  /* newline command separator */
#define CMD_TOK_CSTYP        45u  /* & */
#define CMD_TOK_ORTYP        46u  /* || */
#define CMD_TOK_ANDTYP       47u  /* && */
#define CMD_TOK_PIPTYP       48u  /* | */
#define CMD_TOK_PARTYP       49u  /* ( or ) */
#define CMD_TOK_SILTYP       57u  /* @ */
#define CMD_TOK_TEXTOKEN     0x4000u
#define CMD_TOK_REDIR_OUT    0x0101u  /* > or n> */
#define CMD_TOK_REDIR_APP    0x0102u  /* >> or n>> */
#define CMD_TOK_REDIR_IN     0x0103u  /* < or n< */
#define CMD_TOK_REDIR_DUP    0x0104u  /* n>&m or n<&m */
#define CMD_TOK_LEXERROR     0xFFFFFFFFu

/* Token flags */
#define CMD_TFLG_NONE        0u
#define CMD_TFLG_QUOTED      1u
#define CMD_TFLG_ESCAPED     2u
#define CMD_TFLG_LP          4u
#define CMD_TFLG_RP          8u
#define CMD_TFLG_HANDLE      16u

/* Variable scan kinds */
#define CMD_VAR_LITERAL      0u
#define CMD_VAR_ESCAPED_PCT  1u  /* %% */
#define CMD_VAR_BATCH_ARG    2u  /* %0 .. %9 */
#define CMD_VAR_BATCH_ALL    3u  /* %* */
#define CMD_VAR_MODIFIER_ARG 4u  /* %~[fdpnxsatz$PATH:]0..9 or letter */
#define CMD_VAR_ENV          5u  /* %VAR% */
#define CMD_VAR_ENV_SUB      6u  /* %VAR:old=new% */
#define CMD_VAR_ENV_SLICE    7u  /* %VAR:~off[,len]% */
#define CMD_VAR_DELAYED      8u  /* !VAR! */
#define CMD_VAR_DELAYED_SUB  9u  /* !VAR:old=new! */
#define CMD_VAR_DELAYED_SLICE 10u /* !VAR:~off[,len]! */

/* %~ modifier bitmask */
#define CMD_MOD_F            0x0001u
#define CMD_MOD_D            0x0002u
#define CMD_MOD_P            0x0004u
#define CMD_MOD_N            0x0008u
#define CMD_MOD_X            0x0010u
#define CMD_MOD_S            0x0020u
#define CMD_MOD_A            0x0040u
#define CMD_MOD_T            0x0080u
#define CMD_MOD_Z            0x0100u
#define CMD_MOD_PATHSEARCH   0x0200u

/* PromptTable format flags (clex.c) */
#define PNULLFLAG   0u
#define PTIMFLAG    1u
#define PDATFLAG    2u
#define PPATFLAG    3u
#define PVERFLAG    4u
#define PBAKFLAG    5u
#define PNLNFLAG    6u
#define PDRVFLAG    7u
#define PLITFLAG    8u
#define PDPTFLAG    9u
#define PNETFLAG   10u

/* IF keyword indices matching cmd.h */
#define CMDVERTYP   50u
#define ERRTYP      51u
#define DEFTYP      52u
#define EXSTYP      53u
#define NOTTYP      54u

/* Static buffer sizes (kept off stack for 64 KiB wasm32 stack limit) */
#define CMD_SCRATCH_SIZE     8192u
#define CMD_CURDIR_SIZE      512u
#define CMD_META_SIZE        64u
#define CMD_MAX_TOKENS       256u

typedef struct {
    uint32_t start;
    uint32_t end;
    uint32_t kind;
    uint32_t flags;
} CmdToken;

/* ---- Global state (all static, zero heap, zero imports) ---- */
static uint8_t  g_scratch[CMD_SCRATCH_SIZE];
static uint8_t  g_curdir[CMD_CURDIR_SIZE];
static uint32_t g_curdir_len;
static uint8_t  g_date_str[CMD_META_SIZE];
static uint32_t g_date_len;
static uint8_t  g_time_str[CMD_META_SIZE];
static uint32_t g_time_len;
static uint8_t  g_ver_str[CMD_META_SIZE];
static uint32_t g_ver_len;
static uint8_t  g_net_str[CMD_CURDIR_SIZE];
static uint32_t g_net_len;

static CmdToken g_tokens[CMD_MAX_TOKENS];
static uint32_t g_token_count;

/* Generic small uint32 out-parameter slots for JS callers */
static uint32_t g_out[8];

static uint32_t g_last_ret_code;      /* LastRetCode (ERRORLEVEL) */
static uint32_t g_default_color;      /* wDefaultColor (default 0x07) */
static uint32_t g_current_color;      /* active console attribute */
static uint32_t g_echo_flag;          /* EchoFlag: E_ON (1) / E_OFF (0) */
static uint32_t g_enable_extensions;  /* fEnableExtensions */
static uint32_t g_delayed_expansion;  /* fDelayedExpansion */
static uint32_t g_dirstack_depth;     /* PUSHD stack depth for $+ */

/* ---- Freestanding byte/char helpers (no libc, no signext i8) ---- */
static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_ascii_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_ascii_alpha(uint8_t c) {
    uint8_t u = ascii_upper(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t is_ascii_xdigit(uint8_t c) {
    if (c >= (uint8_t)'0' && c <= (uint8_t)'9') {
        return 1u;
    }
    uint8_t u = ascii_upper(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'F') ? 1u : 0u;
}

static uint32_t xdigit_val(uint8_t c) {
    if (c >= (uint8_t)'0' && c <= (uint8_t)'9') {
        return (uint32_t)(c - (uint8_t)'0');
    }
    return (uint32_t)(ascii_upper(c) - (uint8_t)'A' + 10u);
}

static uint32_t is_ws(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_cmd_sep_ws(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)',' || c == (uint8_t)';' ||
            c == (uint8_t)'=') ? 1u : 0u;
}

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    for (uint32_t i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static void byte_zero(uint8_t *dst, uint32_t n) {
    for (uint32_t i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t str_ieq_cstr(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (i < len && lit[i] != '\0') {
        if (ascii_upper(buf[i]) != ascii_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len && lit[i] == '\0') ? 1u : 0u;
}

static uint32_t append_bytes(uint8_t *out, uint32_t pos, uint32_t cap,
                             const uint8_t *src, uint32_t n) {
    for (uint32_t i = 0; i < n && pos < cap; i++) {
        out[pos++] = src[i];
    }
    return pos;
}

static uint32_t append_char(uint8_t *out, uint32_t pos, uint32_t cap, uint8_t ch) {
    if (pos < cap) {
        out[pos++] = ch;
    }
    return pos;
}

static uint32_t append_cstr(uint8_t *out, uint32_t pos, uint32_t cap, const char *s) {
    for (uint32_t i = 0; s[i] != '\0' && pos < cap; i++) {
        out[pos++] = (uint8_t)s[i];
    }
    return pos;
}

/* ---- Builtin JumpTable matching ctable.h and cdata.c ----
 * Note: ctable.h places TITLE at index 30 (cmd.h comments CHPTYP at 30)
 * and ASSOC/FTYPE/BREAK at 37/38/39 (cmd.h comments BRKTYP at 37).
 * We follow ctable.h's actual runtime JumpTable[] ordering.
 */
typedef struct {
    const char *name;
    uint32_t    flags;
} CmdBuiltinEntry;

static const CmdBuiltinEntry g_builtins[] = {
    { "DIR",      CMD_NOFLAGS },                     /*  0 DIRTYP */
    { "ERASE",    CMD_NOFLAGS },                     /*  1 DELTYP */
    { "DEL",      CMD_NOFLAGS },                     /*  2 */
    { "TYPE",     CMD_NOSWITCHES },                  /*  3 TYTYP */
    { "COPY",     CMD_CHECKDRIVES },                 /*  4 CPYTYP */
    { "CD",       CMD_CHECKDRIVES },                 /*  5 CDTYP */
    { "CHDIR",    CMD_CHECKDRIVES },                 /*  6 */
    { "RENAME",   CMD_CHECKDRIVES | CMD_NOSWITCHES },/*  7 RENTYP */
    { "REN",      CMD_CHECKDRIVES | CMD_NOSWITCHES },/*  8 */
    { "ECHO",     CMD_NOFLAGS },                     /*  9 ECHTYP */
    { "SET",      CMD_NOFLAGS },                     /* 10 SETTYP */
    { "PAUSE",    CMD_NOFLAGS },                     /* 11 PAUTYP */
    { "DATE",     CMD_NOFLAGS },                     /* 12 DATTYP */
    { "TIME",     CMD_NOFLAGS },                     /* 13 TIMTYP */
    { "PROMPT",   CMD_NOFLAGS },                     /* 14 PROTYP */
    { "MD",       CMD_NOSWITCHES },                  /* 15 */
    { "MKDIR",    CMD_NOSWITCHES },                  /* 16 MDTYP */
    { "RD",       CMD_NOFLAGS },                     /* 17 */
    { "RMDIR",    CMD_NOFLAGS },                     /* 18 RDTYP */
    { "PATH",     CMD_NOFLAGS },                     /* 19 PATTYP */
    { "GOTO",     CMD_NOFLAGS },                     /* 20 GOTYP */
    { "SHIFT",    CMD_NOFLAGS },                     /* 21 SHFTYP */
    { "CLS",      CMD_NOSWITCHES },                  /* 22 CLSTYP */
    { "CALL",     CMD_NOFLAGS },                     /* 23 CALTYP */
    { "VERIFY",   CMD_NOSWITCHES },                  /* 24 VRITYP */
    { "VER",      CMD_NOSWITCHES },                  /* 25 VERTYP */
    { "VOL",      CMD_NOSWITCHES },                  /* 26 VOLTYP */
    { "EXIT",     CMD_NOFLAGS },                     /* 27 EXITYP */
    { "SETLOCAL", CMD_NOFLAGS },                     /* 28 SLTYP */
    { "ENDLOCAL", CMD_NOFLAGS },                     /* 29 ELTYP */
    { "TITLE",    CMD_NOFLAGS },                     /* 30 (ctable.h TitleStr) */
    { "START",    CMD_NOFLAGS },                     /* 31 STRTTYP */
    { "DPATH",    CMD_NOFLAGS },                     /* 32 APPDTYP (AppendStr) */
    { "KEYS",     CMD_NOSWITCHES },                  /* 33 KEYSTYP */
    { "MOVE",     CMD_CHECKDRIVES },                 /* 34 MOVETYP */
    { "PUSHD",    CMD_CHECKDRIVES | CMD_NOSWITCHES },/* 35 PUSHTYP */
    { "POPD",     CMD_CHECKDRIVES | CMD_NOSWITCHES },/* 36 POPTYP */
    { "ASSOC",    CMD_EXTENSCMD },                   /* 37 (ctable.h AssocStr) */
    { "FTYPE",    CMD_EXTENSCMD },                   /* 38 (ctable.h FTypeStr) */
    { "BREAK",    CMD_NOFLAGS },                     /* 39 (ctable.h BreakStr) */
    { "COLOR",    CMD_EXTENSCMD },                   /* 40 COLORTYP */
    { "FOR",      CMD_NOFLAGS },                     /* 41 FORTYP */
    { "IF",       CMD_NOFLAGS },                     /* 42 IFTYP */
    { "REM",      CMD_NOFLAGS }                      /* 43 REMTYP */
};

#define CMD_BUILTIN_COUNT (sizeof(g_builtins) / sizeof(g_builtins[0]))

/* PromptTable matching clex.c:104-125 */
typedef struct {
    uint8_t ch;
    uint8_t fmt;
    uint8_t literal;
    uint8_t pad;
} PromptEntry;

static const PromptEntry g_prompt_table[] = {
    { (uint8_t)'P', PPATFLAG, 0u,             0u },
    { (uint8_t)'E', PLITFLAG, 0x1Bu,          0u }, /* ESC (\033) */
    { (uint8_t)'D', PDATFLAG, 0u,             0u },
    { (uint8_t)'T', PTIMFLAG, 0u,             0u },
    { (uint8_t)'B', PLITFLAG, (uint8_t)'|',   0u }, /* PIPOP */
    { (uint8_t)'G', PLITFLAG, (uint8_t)'>',   0u }, /* OUTOP */
    { (uint8_t)'H', PBAKFLAG, 0u,             0u }, /* destructive backspace */
    { (uint8_t)'L', PLITFLAG, (uint8_t)'<',   0u }, /* INOP */
    { (uint8_t)'N', PDRVFLAG, 0u,             0u },
    { (uint8_t)'S', PLITFLAG, (uint8_t)' ',   0u }, /* SPACE */
    { (uint8_t)'Q', PLITFLAG, (uint8_t)'=',   0u }, /* EQ */
    { (uint8_t)'V', PVERFLAG, 0u,             0u },
    { (uint8_t)'_', PNLNFLAG, 0u,             0u }, /* CrLf */
    { (uint8_t)'$', PLITFLAG, (uint8_t)'$',   0u }, /* DOLLAR */
    { (uint8_t)'A', PLITFLAG, (uint8_t)'&',   0u }, /* ANDOP */
    { (uint8_t)'C', PLITFLAG, (uint8_t)'(',   0u }, /* LPOP */
    { (uint8_t)'F', PLITFLAG, (uint8_t)')',   0u }, /* RPOP */
    { (uint8_t)'+', PDPTFLAG, 0u,             0u }, /* pushd stack depth */
    { (uint8_t)'M', PNETFLAG, 0u,             0u }, /* \\server\share */
    { 0u,           PNULLFLAG, 0u,            0u }
};

/* ---- Init & buffer access ---- */
WASM_EXPORT
void cmd_init(void) {
    byte_zero(g_scratch, CMD_SCRATCH_SIZE);
    byte_zero(g_curdir, CMD_CURDIR_SIZE);
    byte_zero(g_date_str, CMD_META_SIZE);
    byte_zero(g_time_str, CMD_META_SIZE);
    byte_zero(g_ver_str, CMD_META_SIZE);
    byte_zero(g_net_str, CMD_CURDIR_SIZE);
    for (uint32_t i = 0; i < 8u; i++) {
        g_out[i] = 0u;
    }

    static const char default_dir[] = "C:\\";
    static const char default_ver[] = "Microsoft Windows XP [Version 5.1.2600]";
    g_curdir_len = cstr_len(default_dir);
    byte_copy(g_curdir, (const uint8_t *)default_dir, g_curdir_len);
    g_ver_len = cstr_len(default_ver);
    byte_copy(g_ver_str, (const uint8_t *)default_ver, g_ver_len);
    g_date_len = 0u;
    g_time_len = 0u;
    g_net_len = 0u;

    g_token_count = 0u;
    g_last_ret_code = 0u;
    g_default_color = 0x07u;
    g_current_color = 0x07u;
    g_echo_flag = CMD_E_ON;
    g_enable_extensions = 1u;
    g_delayed_expansion = 0u;
    g_dirstack_depth = 0u;
}

WASM_EXPORT
uint32_t cmd_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT
uint32_t cmd_get_scratch_size(void) {
    return CMD_SCRATCH_SIZE;
}

WASM_EXPORT
uint32_t cmd_get_out(uint32_t idx) {
    if (idx >= 8u) {
        return 0u;
    }
    return g_out[idx];
}

/* ---- State helpers: ERRORLEVEL, COLOR, Echo, Extensions, Delayed ---- */
WASM_EXPORT
uint32_t cmd_get_ext_version(void) {
    return CMD_EXT_VERSION;
}

WASM_EXPORT
void cmd_set_errorlevel(uint32_t code) {
    g_last_ret_code = code;
}

WASM_EXPORT
uint32_t cmd_get_errorlevel(void) {
    return g_last_ret_code;
}

/* IF ERRORLEVEL N matches when LastRetCode >= N (signed compare in NT 5.1) */
WASM_EXPORT
uint32_t cmd_check_errorlevel(uint32_t threshold) {
    return ((int32_t)g_last_ret_code >= (int32_t)threshold) ? 1u : 0u;
}

WASM_EXPORT
void cmd_set_echo(uint32_t on) {
    g_echo_flag = (on != 0u) ? CMD_E_ON : CMD_E_OFF;
}

WASM_EXPORT
uint32_t cmd_get_echo(void) {
    return g_echo_flag;
}

WASM_EXPORT
void cmd_set_extensions(uint32_t on) {
    g_enable_extensions = (on != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t cmd_get_extensions(void) {
    return g_enable_extensions;
}

WASM_EXPORT
void cmd_set_delayed_expansion(uint32_t on) {
    g_delayed_expansion = (on != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t cmd_get_delayed_expansion(void) {
    return g_delayed_expansion;
}

WASM_EXPORT
void cmd_set_dirstack_depth(uint32_t depth) {
    g_dirstack_depth = depth;
}

WASM_EXPORT
uint32_t cmd_get_dirstack_depth(void) {
    return g_dirstack_depth;
}

/* SetColor() validation from cother.c:315: bg nibble != fg nibble, attr < 0x100 */
WASM_EXPORT
uint32_t cmd_color_validate(uint32_t attr) {
    if (attr >= 0x100u) {
        return 0u;
    }
    uint32_t fg = attr & 0x0Fu;
    uint32_t bg = (attr >> 4) & 0x0Fu;
    return (fg != bg) ? 1u : 0u;
}

WASM_EXPORT
void cmd_set_default_color(uint32_t attr) {
    if (cmd_color_validate(attr) != 0u) {
        g_default_color = attr;
    }
}

WASM_EXPORT
uint32_t cmd_get_color(void) {
    return g_current_color;
}

WASM_EXPORT
uint32_t cmd_set_color(uint32_t attr) {
    if (cmd_color_validate(attr) == 0u) {
        g_last_ret_code = 1u;
        return 0u;
    }
    g_current_color = attr;
    g_last_ret_code = 0u;
    return 1u;
}

/*
 * eColor() hex argument parser from cother.c:260-302.
 * Returns:
 *   0 = invalid argument (display help)
 *   1 = valid explicit hex attribute parsed into g_out[0]
 *   2 = empty argument (reset to g_default_color, placed in g_out[0])
 */
WASM_EXPORT
uint32_t cmd_color_parse_hex(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i = 0u;
    while (i < len && is_ws(s[i]) != 0u) {
        i++;
    }
    if (i == len) {
        g_out[0] = g_default_color;
        return 2u;
    }
    uint32_t attr = 0u;
    uint32_t digits = 0u;
    while (i < len && is_ascii_xdigit(s[i]) != 0u) {
        attr = (attr << 4) + xdigit_val(s[i]);
        i++;
        digits++;
    }
    while (i < len && is_ws(s[i]) != 0u) {
        i++;
    }
    if (i != len || digits == 0u || attr >= 0x100u) {
        g_out[0] = 0u;
        return 0u;
    }
    g_out[0] = attr;
    return 1u;
}

/* ---- Builtin lookup & delimiters (cdata.c, ctable.h, ctools2.c) ---- */
WASM_EXPORT
uint32_t cmd_get_builtin_count(void) {
    return (uint32_t)CMD_BUILTIN_COUNT;
}

WASM_EXPORT
uint32_t cmd_find_builtin(uint32_t ptr, uint32_t len, uint32_t extensions_enabled) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    if (len == 0u) {
        return CMD_NOT_FOUND;
    }
    for (uint32_t i = 0u; i < (uint32_t)CMD_BUILTIN_COUNT; i++) {
        if (str_ieq_cstr(s, len, g_builtins[i].name) != 0u) {
            if ((g_builtins[i].flags & CMD_EXTENSCMD) == 0u || extensions_enabled != 0u) {
                return i;
            }
            return CMD_NOT_FOUND;
        }
    }
    return CMD_NOT_FOUND;
}

WASM_EXPORT
uint32_t cmd_get_builtin_flags(uint32_t idx) {
    if (idx >= (uint32_t)CMD_BUILTIN_COUNT) {
        return 0u;
    }
    return g_builtins[idx].flags;
}

WASM_EXPORT
uint32_t cmd_get_builtin_name(uint32_t idx, uint32_t out_ptr, uint32_t out_cap) {
    if (idx >= (uint32_t)CMD_BUILTIN_COUNT) {
        return 0u;
    }
    const char *name = g_builtins[idx].name;
    uint32_t n = cstr_len(name);
    if (n > out_cap) {
        n = out_cap;
    }
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    for (uint32_t i = 0u; i < n; i++) {
        out[i] = (uint8_t)name[i];
    }
    return n;
}

WASM_EXPORT
uint32_t cmd_classify_if_keyword(uint32_t ptr, uint32_t len, uint32_t extensions_enabled) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    if (str_ieq_cstr(s, len, "ERRORLEVEL") != 0u) {
        return ERRTYP;
    }
    if (str_ieq_cstr(s, len, "EXIST") != 0u) {
        return EXSTYP;
    }
    if (str_ieq_cstr(s, len, "NOT") != 0u) {
        return NOTTYP;
    }
    if (extensions_enabled != 0u) {
        if (str_ieq_cstr(s, len, "CMDEXTVERSION") != 0u) {
            return CMDVERTYP;
        }
        if (str_ieq_cstr(s, len, "DEFINED") != 0u) {
            return DEFTYP;
        }
    }
    return CMD_NOT_FOUND;
}

/* Matches Delimiters ("=,;") from cdata.c */
WASM_EXPORT
uint32_t cmd_is_delimiter(uint8_t ch) {
    return (ch == (uint8_t)'=' || ch == (uint8_t)',' || ch == (uint8_t)';') ? 1u : 0u;
}

/* Matches Delim4 ("=,;+/[] \t\"") from cdata.c */
WASM_EXPORT
uint32_t cmd_is_cmd_delimiter(uint8_t ch) {
    switch (ch) {
        case (uint8_t)'=':
        case (uint8_t)',':
        case (uint8_t)';':
        case (uint8_t)'+':
        case (uint8_t)'/':
        case (uint8_t)'[':
        case (uint8_t)']':
        case (uint8_t)' ':
        case (uint8_t)'\t':
        case (uint8_t)'"':
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT
uint32_t cmd_is_operator_char(uint8_t ch) {
    switch (ch) {
        case (uint8_t)'&':
        case (uint8_t)'|':
        case (uint8_t)'<':
        case (uint8_t)'>':
        case (uint8_t)'(':
        case (uint8_t)')':
        case (uint8_t)'@':
            return 1u;
        default:
            return 0u;
    }
}

/* ---- Lexer / Tokenizer & Redirection (cmd.h, clex.c, cparse.c:ParseRedir) ---- */

/*
 * Parse a redirection operator at s[pos..len].
 * Matches cparse.c:ParseRedir() rules:
 *   - Forms: >, >>, <, n>, n>>, n<, n>&m, n<&m (n, m single ASCII digit 0..9)
 *   - Rejects '<<' (IAPSTR)
 *   - Requires '&' immediately followed by a single digit (no trailing non-sep)
 * Output slots:
 *   g_out[0] = token kind (REDIR_OUT / REDIR_APP / REDIR_IN / REDIR_DUP)
 *   g_out[1] = source handle (defaults to STDOUT=1 for >, STDIN=0 for <)
 *   g_out[2] = destination handle (for REDIR_DUP, else CMD_NOT_FOUND)
 *   g_out[3] = append flag (1 for >>, 0 otherwise)
 *   g_out[4] = next position after operator
 * Returns:
 *   1 = valid redirection operator parsed
 *   0 = not a redirection operator at pos
 *   CMD_NOT_FOUND = syntax error (PSError)
 */
WASM_EXPORT
uint32_t cmd_parse_redir(uint32_t ptr, uint32_t len, uint32_t pos) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    if (pos >= len) {
        return 0u;
    }
    uint32_t i = pos;
    uint32_t has_hndl = 0u;
    uint32_t src_hndl = 0u;

    if (is_ascii_digit(s[i]) != 0u) {
        if (i + 1u < len && (s[i + 1u] == (uint8_t)'>' || s[i + 1u] == (uint8_t)'<')) {
            src_hndl = (uint32_t)(s[i] - (uint8_t)'0');
            has_hndl = 1u;
            i++;
        } else {
            return 0u;
        }
    }

    uint8_t op = s[i];
    if (op != (uint8_t)'>' && op != (uint8_t)'<') {
        return 0u;
    }
    if (has_hndl == 0u) {
        src_hndl = (op == (uint8_t)'>') ? CMD_STDOUT : CMD_STDIN;
    }

    uint32_t append = 0u;
    i++;
    if (i < len && s[i] == op) {
        if (op == (uint8_t)'<') {
            /* cparse.c:1468: disallow '<<' */
            return CMD_NOT_FOUND;
        }
        append = 1u;
        i++;
    }

    /* Handle duplication: &m where m is single digit */
    if (i < len && s[i] == (uint8_t)'&') {
        if (i + 1u >= len || is_ascii_digit(s[i + 1u]) == 0u) {
            return CMD_NOT_FOUND;
        }
        uint32_t dst_hndl = (uint32_t)(s[i + 1u] - (uint8_t)'0');
        i += 2u;
        /* cparse.c:1478: mystrlen(i) == 2 && _istdigit(*(i+1)) */
        if (i < len && is_ws(s[i]) == 0u && cmd_is_operator_char(s[i]) == 0u &&
            cmd_is_delimiter(s[i]) == 0u) {
            return CMD_NOT_FOUND;
        }
        g_out[0] = CMD_TOK_REDIR_DUP;
        g_out[1] = src_hndl;
        g_out[2] = dst_hndl;
        g_out[3] = append;
        g_out[4] = i;
        return 1u;
    }

    g_out[0] = (op == (uint8_t)'<') ? CMD_TOK_REDIR_IN
             : (append != 0u ? CMD_TOK_REDIR_APP : CMD_TOK_REDIR_OUT);
    g_out[1] = src_hndl;
    g_out[2] = CMD_NOT_FOUND;
    g_out[3] = append;
    g_out[4] = i;
    return 1u;
}

/*
 * Fetch next token starting at pos from s[0..len].
 * Output slots:
 *   g_out[0] = token start offset
 *   g_out[1] = token end offset (exclusive)
 *   g_out[2] = token kind (CMD_TOK_*)
 *   g_out[3] = token flags (CMD_TFLG_*)
 *   g_out[4] = next scan position
 * Returns token kind (CMD_TOK_EOS when done, CMD_TOK_LEXERROR on syntax error).
 */
WASM_EXPORT
uint32_t cmd_next_token(uint32_t ptr, uint32_t len, uint32_t pos) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i = pos;

    while (i < len && (s[i] == (uint8_t)' ' || s[i] == (uint8_t)'\t' || s[i] == (uint8_t)'\r')) {
        i++;
    }

    if (i >= len) {
        g_out[0] = len;
        g_out[1] = len;
        g_out[2] = CMD_TOK_EOS;
        g_out[3] = CMD_TFLG_NONE;
        g_out[4] = len;
        return CMD_TOK_EOS;
    }

    uint8_t c = s[i];

    /* Newline separator (LFTYP) */
    if (c == (uint8_t)'\n') {
        g_out[0] = i;
        g_out[1] = i + 1u;
        g_out[2] = CMD_TOK_LFTYP;
        g_out[3] = CMD_TFLG_NONE;
        g_out[4] = i + 1u;
        return CMD_TOK_LFTYP;
    }

    /* & or && */
    if (c == (uint8_t)'&') {
        if (i + 1u < len && s[i + 1u] == (uint8_t)'&') {
            g_out[0] = i;
            g_out[1] = i + 2u;
            g_out[2] = CMD_TOK_ANDTYP;
            g_out[3] = CMD_TFLG_NONE;
            g_out[4] = i + 2u;
            return CMD_TOK_ANDTYP;
        }
        g_out[0] = i;
        g_out[1] = i + 1u;
        g_out[2] = CMD_TOK_CSTYP;
        g_out[3] = CMD_TFLG_NONE;
        g_out[4] = i + 1u;
        return CMD_TOK_CSTYP;
    }

    /* | or || */
    if (c == (uint8_t)'|') {
        if (i + 1u < len && s[i + 1u] == (uint8_t)'|') {
            g_out[0] = i;
            g_out[1] = i + 2u;
            g_out[2] = CMD_TOK_ORTYP;
            g_out[3] = CMD_TFLG_NONE;
            g_out[4] = i + 2u;
            return CMD_TOK_ORTYP;
        }
        g_out[0] = i;
        g_out[1] = i + 1u;
        g_out[2] = CMD_TOK_PIPTYP;
        g_out[3] = CMD_TFLG_NONE;
        g_out[4] = i + 1u;
        return CMD_TOK_PIPTYP;
    }

    /* Parentheses (PARTYP) */
    if (c == (uint8_t)'(' || c == (uint8_t)')') {
        g_out[0] = i;
        g_out[1] = i + 1u;
        g_out[2] = CMD_TOK_PARTYP;
        g_out[3] = (c == (uint8_t)'(') ? CMD_TFLG_LP : CMD_TFLG_RP;
        g_out[4] = i + 1u;
        return CMD_TOK_PARTYP;
    }

    /* Silent prefix @ (SILTYP) */
    if (c == (uint8_t)'@') {
        g_out[0] = i;
        g_out[1] = i + 1u;
        g_out[2] = CMD_TOK_SILTYP;
        g_out[3] = CMD_TFLG_NONE;
        g_out[4] = i + 1u;
        return CMD_TOK_SILTYP;
    }

    /* Redirection operators: >, >>, <, n>, n>>, n<, n>&m, n<&m */
    uint32_t redir_rc = cmd_parse_redir(ptr, len, i);
    if (redir_rc == CMD_NOT_FOUND) {
        g_out[0] = i;
        g_out[1] = i + 1u;
        g_out[2] = CMD_TOK_LEXERROR;
        g_out[3] = CMD_TFLG_NONE;
        g_out[4] = i + 1u;
        return CMD_TOK_LEXERROR;
    }
    if (redir_rc == 1u) {
        uint32_t rkind = g_out[0];
        uint32_t rhndl = g_out[1];
        uint32_t rend = g_out[4];
        g_out[0] = i;
        g_out[1] = rend;
        g_out[2] = rkind;
        g_out[3] = CMD_TFLG_HANDLE | (rhndl << 8);
        g_out[4] = rend;
        return rkind;
    }

    /* Text token with quoting ("...") and caret escape (^) */
    uint32_t start = i;
    uint32_t flags = CMD_TFLG_NONE;
    uint32_t in_quote = 0u;

    while (i < len) {
        uint8_t ch = s[i];
        if (in_quote != 0u) {
            if (ch == (uint8_t)'"') {
                in_quote = 0u;
            }
            i++;
            continue;
        }
        if (ch == (uint8_t)'^') {
            flags |= CMD_TFLG_ESCAPED;
            i++;
            if (i < len) {
                i++;
            }
            continue;
        }
        if (ch == (uint8_t)'"') {
            in_quote = 1u;
            flags |= CMD_TFLG_QUOTED;
            i++;
            continue;
        }
        if (is_ws(ch) != 0u || cmd_is_operator_char(ch) != 0u) {
            break;
        }
        /* Stop before an adjacent handle redirection like "foo2>&1" or "1>out" */
        if (is_ascii_digit(ch) != 0u && i + 1u < len &&
            (s[i + 1u] == (uint8_t)'>' || s[i + 1u] == (uint8_t)'<') &&
            i > start && is_cmd_sep_ws(s[i - 1u]) != 0u) {
            break;
        }
        i++;
    }

    g_out[0] = start;
    g_out[1] = i;
    g_out[2] = CMD_TOK_TEXTOKEN;
    g_out[3] = flags;
    g_out[4] = i;
    return CMD_TOK_TEXTOKEN;
}

/* Tokenize a full line into g_tokens[]. Returns token count. */
WASM_EXPORT
uint32_t cmd_tokenize_line(uint32_t ptr, uint32_t len, uint32_t max_tokens) {
    uint32_t limit = (max_tokens < CMD_MAX_TOKENS) ? max_tokens : CMD_MAX_TOKENS;
    uint32_t count = 0u;
    uint32_t pos = 0u;

    while (count < limit) {
        uint32_t kind = cmd_next_token(ptr, len, pos);
        if (kind == CMD_TOK_EOS) {
            break;
        }
        g_tokens[count].start = g_out[0];
        g_tokens[count].end = g_out[1];
        g_tokens[count].kind = kind;
        g_tokens[count].flags = g_out[3];
        count++;
        pos = g_out[4];
        if (kind == CMD_TOK_LEXERROR) {
            break;
        }
    }
    g_token_count = count;
    return count;
}

WASM_EXPORT
uint32_t cmd_get_token_count(void) {
    return g_token_count;
}

WASM_EXPORT
uint32_t cmd_get_token_field(uint32_t idx, uint32_t field) {
    if (idx >= g_token_count) {
        return 0u;
    }
    switch (field) {
        case 0u: return g_tokens[idx].start;
        case 1u: return g_tokens[idx].end;
        case 2u: return g_tokens[idx].kind;
        case 3u: return g_tokens[idx].flags;
        default: return 0u;
    }
}

/*
 * Strip outer quotes and unescape caret (^) outside quotes.
 * Inside quotes, '^' is treated as a literal character (NT 5.1 cmd.exe rule).
 */
WASM_EXPORT
uint32_t cmd_strip_quotes_and_escapes(uint32_t in_ptr, uint32_t in_len,
                                      uint32_t out_ptr, uint32_t out_cap) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t i = 0u;
    uint32_t o = 0u;
    uint32_t in_quote = 0u;

    while (i < in_len && o < out_cap) {
        uint8_t ch = in[i];
        if (in_quote != 0u) {
            if (ch == (uint8_t)'"') {
                in_quote = 0u;
            } else {
                out[o++] = ch;
            }
            i++;
        } else if (ch == (uint8_t)'^') {
            i++;
            if (i < in_len) {
                out[o++] = in[i++];
            }
        } else if (ch == (uint8_t)'"') {
            in_quote = 1u;
            i++;
        } else {
            out[o++] = ch;
            i++;
        }
    }
    return o;
}

/* ---- Prompt expansion (clex.c:PromptTable and PrintPrompt) ---- */
WASM_EXPORT
void cmd_set_curdir(uint32_t ptr, uint32_t len) {
    uint32_t n = (len < CMD_CURDIR_SIZE) ? len : CMD_CURDIR_SIZE;
    byte_copy(g_curdir, (const uint8_t *)(uintptr_t)ptr, n);
    g_curdir_len = n;
}

WASM_EXPORT
void cmd_set_date_str(uint32_t ptr, uint32_t len) {
    uint32_t n = (len < CMD_META_SIZE) ? len : CMD_META_SIZE;
    byte_copy(g_date_str, (const uint8_t *)(uintptr_t)ptr, n);
    g_date_len = n;
}

WASM_EXPORT
void cmd_set_time_str(uint32_t ptr, uint32_t len) {
    uint32_t n = (len < CMD_META_SIZE) ? len : CMD_META_SIZE;
    byte_copy(g_time_str, (const uint8_t *)(uintptr_t)ptr, n);
    g_time_len = n;
}

WASM_EXPORT
void cmd_set_version_str(uint32_t ptr, uint32_t len) {
    uint32_t n = (len < CMD_META_SIZE) ? len : CMD_META_SIZE;
    byte_copy(g_ver_str, (const uint8_t *)(uintptr_t)ptr, n);
    g_ver_len = n;
}

WASM_EXPORT
void cmd_set_net_path(uint32_t ptr, uint32_t len) {
    uint32_t n = (len < CMD_CURDIR_SIZE) ? len : CMD_CURDIR_SIZE;
    byte_copy(g_net_str, (const uint8_t *)(uintptr_t)ptr, n);
    g_net_len = n;
}

/*
 * Expands prompt template at fmt_ptr[0..fmt_len] into out_ptr[0..out_cap].
 * Empty template defaults to "<CurDrvDir>>" (cdata.c Fmt27).
 * Unknown "$x" breaks out of the loop (clex.c:1004).
 * Returns number of bytes written.
 */
WASM_EXPORT
uint32_t cmd_expand_prompt(uint32_t fmt_ptr, uint32_t fmt_len,
                           uint32_t out_ptr, uint32_t out_cap) {
    const uint8_t *fmt = (const uint8_t *)(uintptr_t)fmt_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t o = 0u;

    if (fmt_len == 0u) {
        o = append_bytes(out, o, out_cap, g_curdir, g_curdir_len);
        o = append_char(out, o, out_cap, (uint8_t)'>');
        return o;
    }

    for (uint32_t i = 0u; i < fmt_len; i++) {
        uint8_t ch = fmt[i];
        if (ch != (uint8_t)'$') {
            o = append_char(out, o, out_cap, ch);
            continue;
        }
        i++;
        if (i >= fmt_len) {
            break;
        }
        uint8_t key = ascii_upper(fmt[i]);
        uint32_t matched = 0u;
        uint32_t e = 0u;
        while (g_prompt_table[e].ch != 0u) {
            if (g_prompt_table[e].ch == key) {
                matched = 1u;
                break;
            }
            e++;
        }
        if (matched == 0u) {
            /* clex.c:1004: unknown escape stops expansion */
            break;
        }
        uint8_t code = g_prompt_table[e].fmt;
        if (code == PLITFLAG) {
            o = append_char(out, o, out_cap, g_prompt_table[e].literal);
        } else if (code == PPATFLAG) {
            o = append_bytes(out, o, out_cap, g_curdir, g_curdir_len);
        } else if (code == PDRVFLAG) {
            if (g_curdir_len > 0u) {
                o = append_char(out, o, out_cap, g_curdir[0]);
            }
        } else if (code == PNLNFLAG) {
            o = append_cstr(out, o, out_cap, "\r\n");
        } else if (code == PBAKFLAG) {
            if (o > 0u) {
                o--;
            } else {
                o = append_cstr(out, o, out_cap, "\b \b");
            }
        } else if (code == PDATFLAG) {
            if (g_date_len > 0u) {
                o = append_bytes(out, o, out_cap, g_date_str, g_date_len);
            } else {
                o = append_cstr(out, o, out_cap, "2026-12-28");
            }
        } else if (code == PTIMFLAG) {
            if (g_time_len > 0u) {
                o = append_bytes(out, o, out_cap, g_time_str, g_time_len);
            } else {
                o = append_cstr(out, o, out_cap, "00:00:00.00");
            }
        } else if (code == PVERFLAG) {
            o = append_bytes(out, o, out_cap, g_ver_str, g_ver_len);
        } else if (code == PDPTFLAG) {
            if (g_enable_extensions != 0u) {
                for (uint32_t d = 0u; d < g_dirstack_depth && o < out_cap; d++) {
                    out[o++] = (uint8_t)'+';
                }
            }
        } else if (code == PNETFLAG) {
            if (g_enable_extensions != 0u && g_net_len > 0u) {
                o = append_bytes(out, o, out_cap, g_net_str, g_net_len);
                o = append_char(out, o, out_cap, (uint8_t)' ');
            }
        }
    }

    return o;
}

/* ---- %VAR% / %~1 / delayed !VAR! scanner (cbatch.c, cenv.c) ---- */
static uint32_t parse_modifier_flags(const uint8_t *s, uint32_t len, uint32_t pos,
                                     uint32_t *out_next) {
    uint32_t i = pos;
    uint32_t mods = 0u;
    while (i < len) {
        uint8_t u = ascii_upper(s[i]);
        if (u == (uint8_t)'F') { mods |= CMD_MOD_F; i++; }
        else if (u == (uint8_t)'D') { mods |= CMD_MOD_D; i++; }
        else if (u == (uint8_t)'P') { mods |= CMD_MOD_P; i++; }
        else if (u == (uint8_t)'N') { mods |= CMD_MOD_N; i++; }
        else if (u == (uint8_t)'X') { mods |= CMD_MOD_X; i++; }
        else if (u == (uint8_t)'S') { mods |= CMD_MOD_S; i++; }
        else if (u == (uint8_t)'A') { mods |= CMD_MOD_A; i++; }
        else if (u == (uint8_t)'T') { mods |= CMD_MOD_T; i++; }
        else if (u == (uint8_t)'Z') { mods |= CMD_MOD_Z; i++; }
        else if (s[i] == (uint8_t)'$') {
            /* $VAR: modifier (e.g. %~$PATH:1) */
            uint32_t colon = i + 1u;
            while (colon < len && s[colon] != (uint8_t)':' && s[colon] != (uint8_t)'%') {
                colon++;
            }
            if (colon < len && s[colon] == (uint8_t)':') {
                mods |= CMD_MOD_PATHSEARCH;
                i = colon + 1u;
            } else {
                break;
            }
        } else {
            break;
        }
    }
    *out_next = i;
    return mods;
}

static uint32_t scan_delimited_var(const uint8_t *s, uint32_t len, uint32_t start,
                                   uint8_t delim, uint32_t kind_plain,
                                   uint32_t kind_sub, uint32_t kind_slice) {
    uint32_t i = start + 1u;
    uint32_t colon_pos = CMD_NOT_FOUND;
    uint32_t eq_pos = CMD_NOT_FOUND;

    while (i < len && s[i] != delim) {
        if (s[i] == (uint8_t)'\r' || s[i] == (uint8_t)'\n') {
            return CMD_NOT_FOUND;
        }
        if (s[i] == (uint8_t)':' && colon_pos == CMD_NOT_FOUND) {
            colon_pos = i;
        } else if (s[i] == (uint8_t)'=' && colon_pos != CMD_NOT_FOUND &&
                   eq_pos == CMD_NOT_FOUND) {
            eq_pos = i;
        }
        i++;
    }
    if (i >= len || s[i] != delim || i == start + 1u) {
        return CMD_NOT_FOUND;
    }

    uint32_t kind = kind_plain;
    uint32_t name_end = i;
    if (colon_pos != CMD_NOT_FOUND) {
        name_end = colon_pos;
        if (colon_pos + 1u < i && s[colon_pos + 1u] == (uint8_t)'~') {
            kind = kind_slice;
        } else if (eq_pos != CMD_NOT_FOUND) {
            kind = kind_sub;
        }
    }

    g_out[0] = start;
    g_out[1] = i + 1u;       /* end exclusive including closing delim */
    g_out[2] = kind;
    g_out[3] = start + 1u;   /* variable name start */
    g_out[4] = name_end;     /* variable name end */
    g_out[5] = colon_pos;    /* ':' offset or CMD_NOT_FOUND */
    g_out[6] = eq_pos;       /* '=' offset or CMD_NOT_FOUND */
    return kind;
}

/*
 * Scans a '%' expression starting at pos.
 * Output slots:
 *   g_out[0] = full match start
 *   g_out[1] = full match end (exclusive)
 *   g_out[2] = CMD_VAR_* kind
 *   g_out[3] = name start / batch arg digit / modifier mask
 *   g_out[4] = name end / target char for %~...x
 *   g_out[5] = ':' offset (env sub/slice) or CMD_NOT_FOUND
 *   g_out[6] = '=' offset (env sub) or CMD_NOT_FOUND
 * Returns CMD_VAR_* kind.
 */
WASM_EXPORT
uint32_t cmd_scan_percent_var(uint32_t ptr, uint32_t len, uint32_t pos) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    if (pos >= len || s[pos] != (uint8_t)'%') {
        g_out[0] = pos;
        g_out[1] = pos;
        g_out[2] = CMD_VAR_LITERAL;
        g_out[3] = 0u;
        g_out[4] = 0u;
        g_out[5] = CMD_NOT_FOUND;
        g_out[6] = CMD_NOT_FOUND;
        return CMD_VAR_LITERAL;
    }

    if (pos + 1u >= len) {
        g_out[0] = pos;
        g_out[1] = pos + 1u;
        g_out[2] = CMD_VAR_LITERAL;
        g_out[3] = 0u;
        g_out[4] = 0u;
        g_out[5] = CMD_NOT_FOUND;
        g_out[6] = CMD_NOT_FOUND;
        return CMD_VAR_LITERAL;
    }

    uint8_t next = s[pos + 1u];

    /* %% escaped percent */
    if (next == (uint8_t)'%') {
        g_out[0] = pos;
        g_out[1] = pos + 2u;
        g_out[2] = CMD_VAR_ESCAPED_PCT;
        g_out[3] = 0u;
        g_out[4] = 0u;
        g_out[5] = CMD_NOT_FOUND;
        g_out[6] = CMD_NOT_FOUND;
        return CMD_VAR_ESCAPED_PCT;
    }

    /* %0 .. %9 */
    if (is_ascii_digit(next) != 0u) {
        g_out[0] = pos;
        g_out[1] = pos + 2u;
        g_out[2] = CMD_VAR_BATCH_ARG;
        g_out[3] = (uint32_t)(next - (uint8_t)'0');
        g_out[4] = next;
        g_out[5] = CMD_NOT_FOUND;
        g_out[6] = CMD_NOT_FOUND;
        return CMD_VAR_BATCH_ARG;
    }

    /* %* */
    if (next == (uint8_t)'*') {
        g_out[0] = pos;
        g_out[1] = pos + 2u;
        g_out[2] = CMD_VAR_BATCH_ALL;
        g_out[3] = 0u;
        g_out[4] = (uint32_t)'*';
        g_out[5] = CMD_NOT_FOUND;
        g_out[6] = CMD_NOT_FOUND;
        return CMD_VAR_BATCH_ALL;
    }

    /* %~[fdpnxsatz$VAR:]0..9 or FOR letter (when extensions enabled) */
    if (next == (uint8_t)'~' && g_enable_extensions != 0u) {
        uint32_t target_pos = pos + 2u;
        uint32_t mods = parse_modifier_flags(s, len, pos + 2u, &target_pos);
        if (target_pos < len &&
            (is_ascii_digit(s[target_pos]) != 0u || is_ascii_alpha(s[target_pos]) != 0u)) {
            g_out[0] = pos;
            g_out[1] = target_pos + 1u;
            g_out[2] = CMD_VAR_MODIFIER_ARG;
            g_out[3] = mods;
            g_out[4] = s[target_pos];
            g_out[5] = CMD_NOT_FOUND;
            g_out[6] = CMD_NOT_FOUND;
            return CMD_VAR_MODIFIER_ARG;
        }
    }

    /* %VAR%, %VAR:old=new%, %VAR:~off[,len]% */
    uint32_t env_kind = scan_delimited_var(
        s, len, pos, (uint8_t)'%',
        CMD_VAR_ENV, CMD_VAR_ENV_SUB, CMD_VAR_ENV_SLICE);
    if (env_kind != CMD_NOT_FOUND) {
        return env_kind;
    }

    /* Unclosed '%' treated as literal */
    g_out[0] = pos;
    g_out[1] = pos + 1u;
    g_out[2] = CMD_VAR_LITERAL;
    g_out[3] = 0u;
    g_out[4] = 0u;
    g_out[5] = CMD_NOT_FOUND;
    g_out[6] = CMD_NOT_FOUND;
    return CMD_VAR_LITERAL;
}

/*
 * Scans a delayed expansion '!VAR!' expression starting at pos.
 * Returns CMD_VAR_DELAYED* when enabled and valid, else CMD_VAR_LITERAL.
 */
WASM_EXPORT
uint32_t cmd_scan_delayed_var(uint32_t ptr, uint32_t len, uint32_t pos, uint32_t enabled) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    if (enabled == 0u || pos >= len || s[pos] != (uint8_t)'!') {
        g_out[0] = pos;
        g_out[1] = (pos < len) ? (pos + 1u) : pos;
        g_out[2] = CMD_VAR_LITERAL;
        g_out[3] = 0u;
        g_out[4] = 0u;
        g_out[5] = CMD_NOT_FOUND;
        g_out[6] = CMD_NOT_FOUND;
        return CMD_VAR_LITERAL;
    }

    uint32_t kind = scan_delimited_var(
        s, len, pos, (uint8_t)'!',
        CMD_VAR_DELAYED, CMD_VAR_DELAYED_SUB, CMD_VAR_DELAYED_SLICE);
    if (kind != CMD_NOT_FOUND) {
        return kind;
    }

    g_out[0] = pos;
    g_out[1] = pos + 1u;
    g_out[2] = CMD_VAR_LITERAL;
    g_out[3] = 0u;
    g_out[4] = 0u;
    g_out[5] = CMD_NOT_FOUND;
    g_out[6] = CMD_NOT_FOUND;
    return CMD_VAR_LITERAL;
}

/*
 * Parse a ":~offset[,length]" substring modifier slice (e.g. from %VAR:~1,3%).
 * Returns 1 on valid syntax, 0 on invalid.
 * Output slots:
 *   g_out[0] = signed offset (as uint32_t two's complement)
 *   g_out[1] = has_length (1 if ",len" present, else 0)
 *   g_out[2] = signed length (as uint32_t two's complement, 0 if omitted)
 */
static uint32_t parse_signed_dec(const uint8_t *s, uint32_t len, uint32_t *pos, int32_t *out_val) {
    uint32_t i = *pos;
    int32_t sign = 1;
    if (i < len && s[i] == (uint8_t)'-') {
        sign = -1;
        i++;
    } else if (i < len && s[i] == (uint8_t)'+') {
        i++;
    }
    if (i >= len || is_ascii_digit(s[i]) == 0u) {
        return 0u;
    }
    uint32_t acc = 0u;
    while (i < len && is_ascii_digit(s[i]) != 0u) {
        acc = acc * 10u + (uint32_t)(s[i] - (uint8_t)'0');
        i++;
    }
    *pos = i;
    *out_val = (sign < 0) ? -(int32_t)acc : (int32_t)acc;
    return 1u;
}

WASM_EXPORT
uint32_t cmd_parse_slice_spec(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i = 0u;
    if (len < 2u || s[0] != (uint8_t)':' || s[1] != (uint8_t)'~') {
        return 0u;
    }
    i = 2u;
    int32_t off = 0;
    if (parse_signed_dec(s, len, &i, &off) == 0u) {
        return 0u;
    }
    uint32_t has_len = 0u;
    int32_t slen = 0;
    if (i < len) {
        if (s[i] != (uint8_t)',') {
            return 0u;
        }
        i++;
        if (parse_signed_dec(s, len, &i, &slen) == 0u) {
            return 0u;
        }
        has_len = 1u;
    }
    if (i != len) {
        return 0u;
    }
    g_out[0] = (uint32_t)off;
    g_out[1] = has_len;
    g_out[2] = (uint32_t)slen;
    return 1u;
}
