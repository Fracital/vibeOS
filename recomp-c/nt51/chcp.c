/*
 * Standalone freestanding C -> WASM port of Windows NT 5.1 chcp.com utility
 * parser, classifier, and console code-page state machine.
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/chcp/chcp.hxx
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/chcp/chcp.cxx
 */

#include <stdint.h>

#ifdef __wasm__
#define CHCP_EXPORT __attribute__((used, visibility("default")))
#else
#define CHCP_EXPORT
#endif

/* Exit codes from chcp.hxx */
#define CHCP_EXIT_NORMAL 0u
#define CHCP_EXIT_ERROR  1u

/* Message / result identifiers corresponding to chcp.cxx rtmsg.h usage */
#define CHCP_MSG_NONE              0u
#define CHCP_MSG_USAGE             1u /* MSG_CHCP_USAGE */
#define CHCP_MSG_ACTIVE_CODEPAGE   2u /* MSG_CHCP_ACTIVE_CODEPAGE */
#define CHCP_MSG_INTERNAL_ERROR    3u /* MSG_CHCP_INTERNAL_ERROR */
#define CHCP_MSG_INVALID_PARAMETER 4u /* MSG_CHCP_INVALID_PARAMETER */
#define CHCP_MSG_INVALID_CODEPAGE  5u /* MSG_CHCP_INVALID_CODEPAGE */

/* Parse modes from CHCP::ParseArguments (chcp.cxx) */
#define CHCP_MODE_DISPLAY 0u
#define CHCP_MODE_SET     1u
#define CHCP_MODE_USAGE   2u
#define CHCP_MODE_ERROR   3u

/* Code-page classification flags */
#define CHCP_CLASS_UNKNOWN   0u
#define CHCP_CLASS_OEM       1u
#define CHCP_CLASS_DBCS      2u
#define CHCP_CLASS_WINDOWS   4u
#define CHCP_CLASS_UNICODE   8u
#define CHCP_CLASS_FAR_EAST 16u

/* Common code pages */
#define CHCP_CP_US_OEM    437u
#define CHCP_CP_LATIN1    850u
#define CHCP_CP_LATIN2    852u
#define CHCP_CP_CYRILLIC  866u
#define CHCP_CP_JAPANESE  932u
#define CHCP_CP_CHS       936u
#define CHCP_CP_KOREAN    949u
#define CHCP_CP_CHT       950u
#define CHCP_CP_WIN1252  1252u
#define CHCP_CP_UTF8    65001u

/* Win32 language constants used by CHCP::SetCodePage (chcp.cxx) */
#define CHCP_LANG_CHINESE   0x04u
#define CHCP_LANG_ENGLISH   0x09u
#define CHCP_LANG_JAPANESE  0x11u
#define CHCP_LANG_KOREAN    0x12u

#define CHCP_SUBLANG_DEFAULT             0x01u
#define CHCP_SUBLANG_ENGLISH_US          0x01u
#define CHCP_SUBLANG_KOREAN              0x01u
#define CHCP_SUBLANG_CHINESE_TRADITIONAL 0x01u
#define CHCP_SUBLANG_CHINESE_SIMPLIFIED  0x02u

#define CHCP_SORT_DEFAULT 0x0u

#define CHCP_PRIMARYLANGID(lgid) ((lgid) & 0x3FFu)
#define CHCP_MAKELANGID(p, s)    ((((uint32_t)(s)) << 10) | ((uint32_t)(p)))
#define CHCP_MAKELCID(lgid, srt) ((((uint32_t)(srt)) << 16) | ((uint32_t)(lgid)))

#define CHCP_DEFAULT_CP 437u
#define CHCP_DEFAULT_SYS_LANGID CHCP_MAKELANGID(CHCP_LANG_ENGLISH, CHCP_SUBLANG_ENGLISH_US)
#define CHCP_MAX_CMDLINE 512u
#define CHCP_MAX_SUPPORTED_CPS 10u

/* Failure injection / simulation flags for testing rollback in CHCP::SetCodePage */
#define CHCP_FAIL_OUTPUT_CP 1u
#define CHCP_FAIL_INPUT_CP  2u

/* Static input/output buffer in linear memory (avoids large wasm stack frames) */
static uint8_t g_cmdline[CHCP_MAX_CMDLINE];

/* Table of supported/known common code pages */
static const uint32_t g_known_cps[CHCP_MAX_SUPPORTED_CPS] = {
    CHCP_CP_US_OEM,
    CHCP_CP_LATIN1,
    CHCP_CP_LATIN2,
    CHCP_CP_CYRILLIC,
    CHCP_CP_JAPANESE,
    CHCP_CP_CHS,
    CHCP_CP_KOREAN,
    CHCP_CP_CHT,
    CHCP_CP_WIN1252,
    CHCP_CP_UTF8
};

/* Global CHCP runtime state matching chcp.hxx members and console CP pair */
static uint32_t g_output_cp;
static uint32_t g_input_cp;
static uint32_t g_system_langid;
static uint32_t g_thread_locale;
static uint32_t g_set_codepage_flag;
static uint32_t g_requested_cp;
static uint32_t g_last_mode;
static uint32_t g_last_exit_code;
static uint32_t g_last_message;
static uint32_t g_last_need_cls;
static uint32_t g_last_rollback;
static uint32_t g_fail_mask;

/* Cumulative statistics */
static uint32_t g_stat_commands;
static uint32_t g_stat_display_ops;
static uint32_t g_stat_usage_ops;
static uint32_t g_stat_set_ok;
static uint32_t g_stat_set_fail;
static uint32_t g_stat_rollbacks;
static uint32_t g_stat_cls_events;
static uint32_t g_stat_parse_errors;
static uint32_t g_stat_locale_updates;

static uint32_t is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= '0' && c <= '9') ? 1u : 0u;
}

static void zero_cmdline(void) {
    uint32_t i;
    for (i = 0u; i < CHCP_MAX_CMDLINE; i++) {
        g_cmdline[i] = 0u;
    }
}

/* Matches IsFarEastCodePage() in base/fs/utils/chcp/chcp.cxx */
CHCP_EXPORT uint32_t chcp_is_far_east_codepage(uint32_t cp) {
    return (cp == CHCP_CP_JAPANESE ||
            cp == CHCP_CP_KOREAN   ||
            cp == CHCP_CP_CHS      ||
            cp == CHCP_CP_CHT) ? 1u : 0u;
}

/* Matches IsFarEastLocale() in base/fs/utils/chcp/chcp.cxx */
CHCP_EXPORT uint32_t chcp_is_far_east_locale(uint32_t primary_langid) {
    return (primary_langid == CHCP_LANG_JAPANESE ||
            primary_langid == CHCP_LANG_KOREAN   ||
            primary_langid == CHCP_LANG_CHINESE) ? 1u : 0u;
}

/* Matches IsFarEastSystemLocale() in base/fs/utils/chcp/chcp.cxx */
CHCP_EXPORT uint32_t chcp_is_far_east_system_locale(void) {
    return chcp_is_far_east_locale(CHCP_PRIMARYLANGID(g_system_langid));
}

/* Matches the switch in CHCP::SetCodePage() for TEB locale update */
CHCP_EXPORT uint32_t chcp_locale_for_codepage(uint32_t cp) {
    uint32_t langid;
    switch (cp) {
    case CHCP_CP_JAPANESE:
        langid = CHCP_MAKELANGID(CHCP_LANG_JAPANESE, CHCP_SUBLANG_DEFAULT);
        break;
    case CHCP_CP_KOREAN:
        langid = CHCP_MAKELANGID(CHCP_LANG_KOREAN, CHCP_SUBLANG_KOREAN);
        break;
    case CHCP_CP_CHS:
        langid = CHCP_MAKELANGID(CHCP_LANG_CHINESE, CHCP_SUBLANG_CHINESE_SIMPLIFIED);
        break;
    case CHCP_CP_CHT:
        langid = CHCP_MAKELANGID(CHCP_LANG_CHINESE, CHCP_SUBLANG_CHINESE_TRADITIONAL);
        break;
    default:
        langid = CHCP_MAKELANGID(CHCP_LANG_ENGLISH, CHCP_SUBLANG_ENGLISH_US);
        break;
    }
    return CHCP_MAKELCID(langid, CHCP_SORT_DEFAULT);
}

/* Returns bitmask of CHCP_CLASS_* for a code page */
CHCP_EXPORT uint32_t chcp_classify_codepage(uint32_t cp) {
    switch (cp) {
    case CHCP_CP_US_OEM:
    case CHCP_CP_LATIN1:
    case CHCP_CP_LATIN2:
    case CHCP_CP_CYRILLIC:
        return CHCP_CLASS_OEM;
    case CHCP_CP_JAPANESE:
    case CHCP_CP_CHS:
    case CHCP_CP_KOREAN:
    case CHCP_CP_CHT:
        return CHCP_CLASS_OEM | CHCP_CLASS_DBCS | CHCP_CLASS_FAR_EAST;
    case CHCP_CP_WIN1252:
        return CHCP_CLASS_WINDOWS;
    case CHCP_CP_UTF8:
        return CHCP_CLASS_UNICODE;
    default:
        return CHCP_CLASS_UNKNOWN;
    }
}

CHCP_EXPORT uint32_t chcp_is_supported_codepage(uint32_t cp) {
    uint32_t i;
    for (i = 0u; i < CHCP_MAX_SUPPORTED_CPS; i++) {
        if (g_known_cps[i] == cp) {
            return 1u;
        }
    }
    return 0u;
}

CHCP_EXPORT uint32_t chcp_max_char_bytes(uint32_t cp) {
    if (chcp_is_far_east_codepage(cp)) {
        return 2u;
    }
    if (cp == CHCP_CP_UTF8) {
        return 4u;
    }
    if (chcp_is_supported_codepage(cp)) {
        return 1u;
    }
    return 0u;
}

/* Initialize or reset CHCP state (matches CHCP::Initialize in chcp.cxx) */
CHCP_EXPORT void chcp_reset(void) {
    zero_cmdline();
    g_output_cp = CHCP_DEFAULT_CP;
    g_input_cp = CHCP_DEFAULT_CP;
    g_system_langid = CHCP_DEFAULT_SYS_LANGID;
    g_thread_locale = CHCP_MAKELCID(CHCP_DEFAULT_SYS_LANGID, CHCP_SORT_DEFAULT);
    g_set_codepage_flag = 0u;
    g_requested_cp = 0u;
    g_last_mode = CHCP_MODE_DISPLAY;
    g_last_exit_code = CHCP_EXIT_NORMAL;
    g_last_message = CHCP_MSG_NONE;
    g_last_need_cls = 0u;
    g_last_rollback = 0u;
    g_fail_mask = 0u;

    g_stat_commands = 0u;
    g_stat_display_ops = 0u;
    g_stat_usage_ops = 0u;
    g_stat_set_ok = 0u;
    g_stat_set_fail = 0u;
    g_stat_rollbacks = 0u;
    g_stat_cls_events = 0u;
    g_stat_parse_errors = 0u;
    g_stat_locale_updates = 0u;
}

/* Accessors and test configuration helpers */
CHCP_EXPORT uint32_t chcp_get_cmdline_ptr(void) {
    return (uint32_t)(uintptr_t)g_cmdline;
}

CHCP_EXPORT uint32_t chcp_get_cmdline_cap(void) {
    return CHCP_MAX_CMDLINE;
}

CHCP_EXPORT void chcp_set_cmdline_byte(uint32_t index, uint8_t value) {
    if (index < CHCP_MAX_CMDLINE) {
        g_cmdline[index] = value;
    }
}

CHCP_EXPORT void chcp_set_system_langid(uint32_t langid) {
    g_system_langid = langid & 0xFFFFu;
}

CHCP_EXPORT void chcp_set_fail_mask(uint32_t mask) {
    g_fail_mask = mask;
}

CHCP_EXPORT uint32_t chcp_get_output_cp(void) { return g_output_cp; }
CHCP_EXPORT uint32_t chcp_get_input_cp(void) { return g_input_cp; }
CHCP_EXPORT uint32_t chcp_get_thread_locale(void) { return g_thread_locale; }
CHCP_EXPORT uint32_t chcp_get_requested_cp(void) { return g_requested_cp; }
CHCP_EXPORT uint32_t chcp_get_last_mode(void) { return g_last_mode; }
CHCP_EXPORT uint32_t chcp_get_last_exit_code(void) { return g_last_exit_code; }
CHCP_EXPORT uint32_t chcp_get_last_message(void) { return g_last_message; }
CHCP_EXPORT uint32_t chcp_get_last_need_cls(void) { return g_last_need_cls; }
CHCP_EXPORT uint32_t chcp_get_last_rollback(void) { return g_last_rollback; }

CHCP_EXPORT uint32_t chcp_get_stat_commands(void) { return g_stat_commands; }
CHCP_EXPORT uint32_t chcp_get_stat_display_ops(void) { return g_stat_display_ops; }
CHCP_EXPORT uint32_t chcp_get_stat_usage_ops(void) { return g_stat_usage_ops; }
CHCP_EXPORT uint32_t chcp_get_stat_set_ok(void) { return g_stat_set_ok; }
CHCP_EXPORT uint32_t chcp_get_stat_set_fail(void) { return g_stat_set_fail; }
CHCP_EXPORT uint32_t chcp_get_stat_rollbacks(void) { return g_stat_rollbacks; }
CHCP_EXPORT uint32_t chcp_get_stat_cls_events(void) { return g_stat_cls_events; }
CHCP_EXPORT uint32_t chcp_get_stat_parse_errors(void) { return g_stat_parse_errors; }
CHCP_EXPORT uint32_t chcp_get_stat_locale_updates(void) { return g_stat_locale_updates; }

/*
 * Parse a decimal code-page number in [start, start + len).
 * Matches ulib LONG_ARGUMENT decimal parsing semantics without overflow.
 * Returns 1 on success and writes parsed value to *out_cp.
 */
static uint32_t parse_cp_number(const uint8_t *buf, uint32_t start, uint32_t len, uint32_t *out_cp) {
    uint32_t i = start;
    uint32_t end = start + len;
    uint32_t val = 0u;
    uint32_t digits = 0u;

    if (len == 0u) {
        return 0u;
    }

    if (buf[i] == '+') {
        i++;
    } else if (buf[i] == '-') {
        return 0u;
    }

    while (i < end) {
        uint8_t c = buf[i];
        uint32_t d;
        if (!is_digit(c)) {
            return 0u;
        }
        d = (uint32_t)(c - '0');
        /* 32-bit overflow guard: val * 10 + d <= 0xFFFFFFFF */
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0u;
        }
        val = val * 10u + d;
        digits++;
        i++;
    }

    if (digits == 0u) {
        return 0u;
    }

    *out_cp = val;
    return 1u;
}

/*
 * Parse command-line arguments in g_cmdline[0..len).
 * Follows CHCP::ParseArguments() in base/fs/utils/chcp/chcp.cxx:
 *   - no args: CHCP_MODE_DISPLAY
 *   - /?: CHCP_MODE_USAGE
 *   - <number>: CHCP_MODE_SET with g_requested_cp set
 *   - extra args or invalid switch or non-numeric cp: CHCP_MODE_ERROR
 */
CHCP_EXPORT uint32_t chcp_parse_args(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t have_cp = 0u;
    uint32_t cp = 0u;

    if (len > CHCP_MAX_CMDLINE) {
        g_last_mode = CHCP_MODE_ERROR;
        g_last_message = CHCP_MSG_INTERNAL_ERROR;
        g_last_exit_code = CHCP_EXIT_ERROR;
        g_stat_parse_errors++;
        return CHCP_MODE_ERROR;
    }

    g_set_codepage_flag = 0u;
    g_requested_cp = 0u;

    while (pos < len) {
        uint32_t tok_start;
        uint32_t tok_len;

        while (pos < len && is_space(g_cmdline[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }

        tok_start = pos;
        while (pos < len && !is_space(g_cmdline[pos])) {
            pos++;
        }
        tok_len = pos - tok_start;

        if (g_cmdline[tok_start] == '/') {
            if (tok_len == 2u && g_cmdline[tok_start + 1u] == '?') {
                g_last_mode = CHCP_MODE_USAGE;
                g_last_message = CHCP_MSG_USAGE;
                g_last_exit_code = CHCP_EXIT_NORMAL;
                return CHCP_MODE_USAGE;
            }
            g_last_mode = CHCP_MODE_ERROR;
            g_last_message = CHCP_MSG_INVALID_PARAMETER;
            g_last_exit_code = CHCP_EXIT_ERROR;
            g_stat_parse_errors++;
            return CHCP_MODE_ERROR;
        }

        if (have_cp) {
            g_last_mode = CHCP_MODE_ERROR;
            g_last_message = CHCP_MSG_INVALID_PARAMETER;
            g_last_exit_code = CHCP_EXIT_ERROR;
            g_stat_parse_errors++;
            return CHCP_MODE_ERROR;
        }

        if (!parse_cp_number(g_cmdline, tok_start, tok_len, &cp)) {
            g_last_mode = CHCP_MODE_ERROR;
            g_last_message = CHCP_MSG_INVALID_PARAMETER;
            g_last_exit_code = CHCP_EXIT_ERROR;
            g_stat_parse_errors++;
            return CHCP_MODE_ERROR;
        }

        have_cp = 1u;
    }

    if (have_cp) {
        g_set_codepage_flag = 1u;
        g_requested_cp = cp;
        g_last_mode = CHCP_MODE_SET;
        return CHCP_MODE_SET;
    }

    g_last_mode = CHCP_MODE_DISPLAY;
    return CHCP_MODE_DISPLAY;
}

/*
 * Direct code-page setter matching CHCP::SetCodePage() in chcp.cxx.
 * Performs Far East CLS check, SetOutputCodePage, SetCodePage (input),
 * rollback of output CP on input failure, and TEB locale update for FE systems.
 * Returns CHCP_EXIT_NORMAL (0) or CHCP_EXIT_ERROR (1).
 */
CHCP_EXPORT uint32_t chcp_apply_codepage(uint32_t new_cp) {
    uint32_t old_cp = g_output_cp;
    uint32_t fe_sys = chcp_is_far_east_system_locale();
    uint32_t need_cls = 0u;

    g_last_rollback = 0u;
    g_last_need_cls = 0u;
    g_requested_cp = new_cp;

    if (fe_sys &&
        (chcp_is_far_east_codepage(new_cp) || chcp_is_far_east_codepage(old_cp)) &&
        new_cp != old_cp) {
        need_cls = 1u;
        g_last_need_cls = 1u;
        g_stat_cls_events++;
    }

    /* Validate code page against known set and injected output failure flag */
    if ((g_fail_mask & CHCP_FAIL_OUTPUT_CP) == 0u && chcp_is_supported_codepage(new_cp)) {
        g_output_cp = new_cp;

        if ((g_fail_mask & CHCP_FAIL_INPUT_CP) == 0u) {
            g_input_cp = new_cp;

            if (fe_sys) {
                g_thread_locale = chcp_locale_for_codepage(new_cp);
                g_stat_locale_updates++;
            }

            g_last_message = CHCP_MSG_ACTIVE_CODEPAGE;
            g_last_exit_code = CHCP_EXIT_NORMAL;
            g_stat_set_ok++;
            return CHCP_EXIT_NORMAL;
        }

        /* Input CP failed: restore previous output CP as in chcp.cxx */
        g_output_cp = old_cp;
        g_last_rollback = 1u;
        g_stat_rollbacks++;
    }

    (void)need_cls;
    g_last_message = CHCP_MSG_INVALID_CODEPAGE;
    g_last_exit_code = CHCP_EXIT_ERROR;
    g_stat_set_fail++;
    return CHCP_EXIT_ERROR;
}

/*
 * Execute a full CHCP command line from g_cmdline[0..len).
 * Matches CHCP::Chcp() in base/fs/utils/chcp/chcp.cxx.
 * Returns CHCP_EXIT_NORMAL (0) or CHCP_EXIT_ERROR (1).
 */
CHCP_EXPORT uint32_t chcp_execute(uint32_t len) {
    uint32_t mode;

    g_stat_commands++;
    mode = chcp_parse_args(len);

    if (mode == CHCP_MODE_USAGE) {
        g_stat_usage_ops++;
        return CHCP_EXIT_NORMAL;
    }

    if (mode == CHCP_MODE_ERROR) {
        return CHCP_EXIT_ERROR;
    }

    if (mode == CHCP_MODE_SET) {
        return chcp_apply_codepage(g_requested_cp);
    }

    g_last_message = CHCP_MSG_ACTIVE_CODEPAGE;
    g_last_exit_code = CHCP_EXIT_NORMAL;
    g_stat_display_ops++;
    return CHCP_EXIT_NORMAL;
}

/* Direct number validator helper for callers bypassing g_cmdline */
CHCP_EXPORT uint32_t chcp_validate_number_value(uint32_t cp) {
    return chcp_is_supported_codepage(cp);
}

/* Returns known code page at table index [0..9], or 0 if out of bounds */
CHCP_EXPORT uint32_t chcp_get_known_codepage(uint32_t index) {
    if (index < CHCP_MAX_SUPPORTED_CPS) {
        return g_known_cps[index];
    }
    return 0u;
}
