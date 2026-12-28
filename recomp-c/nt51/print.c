/*
 * Standalone freestanding C -> WASM port of NT 5.1 print.exe command parser,
 * switch validator, /D:device classifier, file-queue table, path normalizer,
 * stream type detector, and chunk/exit-code accounting.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/print/print.hxx
 *   base/fs/utils/print/print.cxx
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from PRINT::PrintFiles and PRINT::Initialize (print.cxx) */
#define PRINT_CHUNK_SIZE            512u
#define PRINT_FORM_FEED             0x0Cu /* '\f' */
#define PRINT_DEFAULT_DEVICE        "PRN"

/* Stream types matching _BufferStreamType in PRINT::PrintFiles (print.cxx) */
#define PRINT_STREAM_UNKNOWN        0u
#define PRINT_STREAM_ANSI           1u
#define PRINT_STREAM_UNICODE        2u

/* Switch bitmask matching argument members of class PRINT (print.hxx) */
#define PRINT_SW_B                  0x00000001u /* /B:* _BufferSize */
#define PRINT_SW_U                  0x00000002u /* /U:* _Ticks1 */
#define PRINT_SW_M                  0x00000004u /* /M:* _Ticks2 */
#define PRINT_SW_S                  0x00000008u /* /S:* _Ticks3 */
#define PRINT_SW_Q                  0x00000010u /* /Q:* _NumberOfFiles */
#define PRINT_SW_T                  0x00000020u /* /T   _FlagRemoveFiles */
#define PRINT_SW_C                  0x00000040u /* /C   _FlagCancelPrinting */
#define PRINT_SW_P                  0x00000080u /* /P   _FlagAddFiles */
#define PRINT_SW_HELP               0x00000100u /* /?   FlagDisplayHelp */
#define PRINT_SW_DEVICE             0x00000200u /* /D:* DeviceArgument */

#define PRINT_SW_UNIMPL_MASK        0x000000FFu

/* Unimplemented switch selector IDs matching check order in print.cxx */
#define PRINT_UNIMPL_NONE           0u
#define PRINT_UNIMPL_B              1u /* "/B:" */
#define PRINT_UNIMPL_U              2u /* "/U:" */
#define PRINT_UNIMPL_M              3u /* "/M:" */
#define PRINT_UNIMPL_S              4u /* "/S:" */
#define PRINT_UNIMPL_Q              5u /* "/Q:" */
#define PRINT_UNIMPL_T              6u /* "/T:" */
#define PRINT_UNIMPL_C              7u /* "/C:" */
#define PRINT_UNIMPL_P              8u /* "/P:" */

/* Message IDs matching MSG_PRINT_* references in print.cxx */
#define PRINT_MSG_NONE              0u
#define PRINT_MSG_INVALID_SWITCH    1u /* MSG_PRINT_INVALID_SWITCH */
#define PRINT_MSG_NOT_IMPLEMENTED   2u /* MSG_PRINT_NOT_IMPLEMENTED */
#define PRINT_MSG_HELP_MESSAGE      3u /* MSG_PRINT_HELP_MESSAGE */
#define PRINT_MSG_NO_FILE           4u /* MSG_PRINT_NO_FILE */
#define PRINT_MSG_UNABLE_INIT_DEV   5u /* MSG_PRINT_UNABLE_INIT_DEVICE */
#define PRINT_MSG_FILE_NOT_FOUND    6u /* MSG_PRINT_FILE_NOT_FOUND */
#define PRINT_MSG_PRINTING          7u /* MSG_PRINT_PRINTING */

/* Device classification for /D:device (PRINT_STREAM::Initialize target) */
#define PRINT_DEV_INVALID           0u
#define PRINT_DEV_PRN               1u /* PRN or PRN: */
#define PRINT_DEV_LPT               2u /* LPT1..LPT9 (optional trailing ':') */
#define PRINT_DEV_COM               3u /* COM1..COM9 (optional trailing ':') */
#define PRINT_DEV_UNC               4u /* \\server\share... */
#define PRINT_DEV_OTHER             5u /* Other non-empty device path (e.g. AUX, NUL) */

/* Exit-code mapping modes */
#define PRINT_EXIT_OK               0u
#define PRINT_EXIT_HELP             0u
#define PRINT_EXIT_INVALID_SWITCH   1u
#define PRINT_EXIT_NOT_IMPLEMENTED  2u
#define PRINT_EXIT_NO_FILE          3u
#define PRINT_EXIT_INVALID_DEVICE   4u
#define PRINT_EXIT_FILE_NOT_FOUND   5u

/* Static buffer limits (kept static for 64 KiB wasm stack) */
#define PRINT_IN_CAP                1024u
#define PRINT_OUT_CAP               1024u
#define PRINT_DEV_CAP               128u
#define PRINT_PATH_CAP              260u /* MAX_PATH */
#define PRINT_QUEUE_CAP             16u
#define PRINT_TOKEN_CAP             260u

static uint8_t g_in_buf[PRINT_IN_CAP];
static uint8_t g_out_buf[PRINT_OUT_CAP];
static uint8_t g_device_buf[PRINT_DEV_CAP];
static uint8_t g_queue[PRINT_QUEUE_CAP][PRINT_PATH_CAP];
static uint32_t g_queue_len[PRINT_QUEUE_CAP];
static uint8_t g_queue_missing[PRINT_QUEUE_CAP];
static uint8_t g_tok_buf[PRINT_TOKEN_CAP];
static uint8_t g_norm_buf[PRINT_PATH_CAP];

static uint32_t g_queue_count;
static uint32_t g_device_len;
static uint32_t g_device_type;
static uint32_t g_device_unit;
static uint32_t g_flags;
static uint32_t g_unimpl_switch;
static uint32_t g_msg_id;
static uint32_t g_init_ok;
static uint32_t g_files_missing;
static uint32_t g_invalid_switch_count;
static uint32_t g_chunks_computed;
static uint32_t g_form_feeds;
static uint32_t g_out_len;
static uint32_t g_arg_buffer_size;
static uint32_t g_arg_ticks1;
static uint32_t g_arg_ticks2;
static uint32_t g_arg_ticks3;
static uint32_t g_arg_num_files;

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t parse_u32_strict(const uint8_t *s, uint32_t len, uint32_t *out_val) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = s[i];
        uint32_t d;
        if (!is_digit(c)) {
            return 0u;
        }
        d = (uint32_t)(c - (uint8_t)'0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0u;
        }
        val = val * 10u + d;
    }
    *out_val = val;
    return 1u;
}

static uint32_t eq_ci(const uint8_t *a, uint32_t a_len, const char *b, uint32_t b_len) {
    uint32_t i;
    if (a_len != b_len) {
        return 0u;
    }
    for (i = 0u; i < a_len; i++) {
        if (to_upper_ascii(a[i]) != to_upper_ascii((uint8_t)b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t write_out_cstr(const char *s, uint32_t len) {
    uint32_t i;
    uint32_t n = (len >= PRINT_OUT_CAP) ? (PRINT_OUT_CAP - 1u) : len;
    for (i = 0u; i < n; i++) {
        g_out_buf[i] = (uint8_t)s[i];
    }
    g_out_buf[n] = 0u;
    g_out_len = n;
    return n;
}

static uint32_t write_out_bytes(const uint8_t *s, uint32_t len) {
    uint32_t i;
    uint32_t n = (len >= PRINT_OUT_CAP) ? (PRINT_OUT_CAP - 1u) : len;
    for (i = 0u; i < n; i++) {
        g_out_buf[i] = s[i];
    }
    g_out_buf[n] = 0u;
    g_out_len = n;
    return n;
}

/*
 * Classify a printer device string from /D:device or default "PRN".
 * Sets *out_unit to 1..9 for LPT1..LPT9 and COM1..COM9, else 0.
 * Returns one of PRINT_DEV_*.
 */
static uint32_t classify_device_internal(const uint8_t *s, uint32_t len, uint32_t *out_unit) {
    uint32_t eff_len = len;
    uint32_t i;
    *out_unit = 0u;

    /* Trim leading/trailing ASCII whitespace */
    while (eff_len > 0u && is_space(s[eff_len - 1u])) {
        eff_len--;
    }
    while (eff_len > 0u && is_space(*s)) {
        s++;
        eff_len--;
    }
    if (eff_len == 0u || eff_len >= PRINT_DEV_CAP) {
        return PRINT_DEV_INVALID;
    }

    /* Check UNC device path: \\server\share (at least one char in server and share) */
    if (eff_len >= 5u &&
        (s[0] == (uint8_t)'\\' || s[0] == (uint8_t)'/') &&
        (s[1] == (uint8_t)'\\' || s[1] == (uint8_t)'/')) {
        uint32_t sep = 0u;
        uint32_t server_len = 0u;
        uint32_t share_len = 0u;
        for (i = 2u; i < eff_len; i++) {
            uint8_t c = s[i];
            if (c == (uint8_t)'\\' || c == (uint8_t)'/') {
                if (sep == 0u) {
                    sep = 1u;
                } else {
                    break;
                }
            } else {
                if (sep == 0u) {
                    server_len++;
                } else {
                    share_len++;
                }
            }
        }
        if (server_len > 0u && share_len > 0u) {
            return PRINT_DEV_UNC;
        }
        return PRINT_DEV_INVALID;
    }

    /* Reject embedded control characters or invalid wildcards in device names */
    for (i = 0u; i < eff_len; i++) {
        uint8_t c = s[i];
        if (c < 0x20u || c == (uint8_t)'*' || c == (uint8_t)'?') {
            return PRINT_DEV_INVALID;
        }
    }

    /* Strip single optional trailing ':' for DOS device names */
    if (eff_len > 1u && s[eff_len - 1u] == (uint8_t)':') {
        eff_len--;
    }

    if (eq_ci(s, eff_len, "PRN", 3u)) {
        return PRINT_DEV_PRN;
    }

    if (eff_len == 4u &&
        to_upper_ascii(s[0]) == (uint8_t)'L' &&
        to_upper_ascii(s[1]) == (uint8_t)'P' &&
        to_upper_ascii(s[2]) == (uint8_t)'T' &&
        s[3] >= (uint8_t)'1' && s[3] <= (uint8_t)'9') {
        *out_unit = (uint32_t)(s[3] - (uint8_t)'0');
        return PRINT_DEV_LPT;
    }

    if (eff_len == 4u &&
        to_upper_ascii(s[0]) == (uint8_t)'C' &&
        to_upper_ascii(s[1]) == (uint8_t)'O' &&
        to_upper_ascii(s[2]) == (uint8_t)'M' &&
        s[3] >= (uint8_t)'1' && s[3] <= (uint8_t)'9') {
        *out_unit = (uint32_t)(s[3] - (uint8_t)'0');
        return PRINT_DEV_COM;
    }

    return PRINT_DEV_OTHER;
}

/*
 * Normalize a Win32/DOS file path for _FsnFileArray queue storage:
 * - convert '/' to '\'
 * - collapse duplicate '\' (preserving leading UNC '\\')
 * - uppercase drive prefix letter before ':'
 * - reject empty paths or control characters
 * Returns normalized length, or 0 on invalid path.
 */
static uint32_t normalize_path_internal(const uint8_t *src, uint32_t len, uint8_t *dst, uint32_t dst_cap) {
    uint32_t i = 0u;
    uint32_t out = 0u;
    uint32_t prev_slash = 0u;
    uint32_t is_unc = 0u;

    while (len > 0u && is_space(src[len - 1u])) {
        len--;
    }
    while (len > 0u && is_space(src[0])) {
        src++;
        len--;
    }
    if (len == 0u || dst_cap < 2u) {
        return 0u;
    }

    if (len >= 2u &&
        (src[0] == (uint8_t)'\\' || src[0] == (uint8_t)'/') &&
        (src[1] == (uint8_t)'\\' || src[1] == (uint8_t)'/')) {
        is_unc = 1u;
    }

    if (is_unc != 0u) {
        if (dst_cap < 3u) {
            return 0u;
        }
        dst[out++] = (uint8_t)'\\';
        dst[out++] = (uint8_t)'\\';
        i = 2u;
        prev_slash = 1u;
    }

    for (; i < len; i++) {
        uint8_t c = src[i];
        if (c < 0x20u) {
            return 0u;
        }
        if (c == (uint8_t)'/') {
            c = (uint8_t)'\\';
        }
        if (c == (uint8_t)'\\') {
            if (prev_slash != 0u) {
                continue;
            }
            prev_slash = 1u;
        } else {
            prev_slash = 0u;
        }
        if (out + 1u >= dst_cap) {
            return 0u;
        }
        dst[out++] = c;
    }

    /* Uppercase single-letter drive prefix (e.g. c:\foo -> C:\foo) */
    if (is_unc == 0u && out >= 2u && dst[1] == (uint8_t)':') {
        dst[0] = to_upper_ascii(dst[0]);
    }

    /* Strip trailing backslash unless root ("C:\" or "\\") */
    while (out > 1u && dst[out - 1u] == (uint8_t)'\\') {
        if (out == 2u && is_unc != 0u) {
            break;
        }
        if (out == 3u && dst[1] == (uint8_t)':') {
            break;
        }
        out--;
    }

    dst[out] = 0u;
    return out;
}

static uint32_t queue_add_internal(const uint8_t *path, uint32_t len) {
    uint32_t norm_len;
    if (g_queue_count >= PRINT_QUEUE_CAP) {
        return 0u;
    }
    norm_len = normalize_path_internal(path, len, g_norm_buf, PRINT_PATH_CAP);
    if (norm_len == 0u) {
        return 0u;
    }
    copy_bytes(g_queue[g_queue_count], g_norm_buf, norm_len);
    g_queue[g_queue_count][norm_len] = 0u;
    g_queue_len[g_queue_count] = norm_len;
    g_queue_missing[g_queue_count] = 0u;
    g_queue_count++;
    return 1u;
}

static void set_default_device(void) {
    g_device_buf[0] = (uint8_t)'P';
    g_device_buf[1] = (uint8_t)'R';
    g_device_buf[2] = (uint8_t)'N';
    g_device_buf[3] = 0u;
    g_device_len = 3u;
    g_device_type = PRINT_DEV_PRN;
    g_device_unit = 0u;
}

WASM_EXPORT void print_reset(void) {
    uint32_t i;
    zero_bytes(g_out_buf, PRINT_OUT_CAP);
    zero_bytes(g_device_buf, PRINT_DEV_CAP);
    for (i = 0u; i < PRINT_QUEUE_CAP; i++) {
        g_queue_len[i] = 0u;
        g_queue_missing[i] = 0u;
        g_queue[i][0] = 0u;
    }
    g_queue_count = 0u;
    g_device_len = 0u;
    g_device_type = PRINT_DEV_INVALID;
    g_device_unit = 0u;
    g_flags = 0u;
    g_unimpl_switch = PRINT_UNIMPL_NONE;
    g_msg_id = PRINT_MSG_NONE;
    g_init_ok = 0u;
    g_files_missing = 0u;
    g_invalid_switch_count = 0u;
    g_chunks_computed = 0u;
    g_form_feeds = 0u;
    g_out_len = 0u;
    g_arg_buffer_size = 0u;
    g_arg_ticks1 = 0u;
    g_arg_ticks2 = 0u;
    g_arg_ticks3 = 0u;
    g_arg_num_files = 0u;
}

WASM_EXPORT uint8_t *print_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT uint8_t *print_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t print_out_len(void) {
    return g_out_len;
}

WASM_EXPORT uint32_t print_classify_device(uint32_t len) {
    uint32_t unit = 0u;
    uint32_t clamped = (len > PRINT_IN_CAP) ? PRINT_IN_CAP : len;
    uint32_t cls = classify_device_internal(g_in_buf, clamped, &unit);
    g_device_unit = unit;
    return cls;
}

WASM_EXPORT uint32_t print_normalize_path(uint32_t len) {
    uint32_t clamped = (len > PRINT_IN_CAP) ? PRINT_IN_CAP : len;
    uint32_t n = normalize_path_internal(g_in_buf, clamped, g_out_buf, PRINT_OUT_CAP);
    g_out_len = n;
    return n;
}

/*
 * Parse a command line from g_in_buf[0..len) following PRINT::Initialize (print.cxx).
 * Handles quoted tokens, case-insensitive '/' switches, /D:device, /?,
 * unimplemented switches (/B: /U: /M: /S: /Q: /T /C /P), and file queue population.
 *
 * Returns g_msg_id (PRINT_MSG_NONE when initialization succeeds and files are queued).
 */
WASM_EXPORT uint32_t print_parse_cmdline(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t clamped = (len > PRINT_IN_CAP) ? PRINT_IN_CAP : len;
    uint32_t saw_invalid = 0u;
    uint32_t unit = 0u;

    print_reset();

    while (pos < clamped) {
        uint32_t tok_len = 0u;
        uint32_t in_quote = 0u;
        uint32_t starts_quote = 0u;

        while (pos < clamped && is_space(g_in_buf[pos])) {
            pos++;
        }
        if (pos >= clamped) {
            break;
        }

        if (g_in_buf[pos] == (uint8_t)'"') {
            starts_quote = 1u;
        }

        while (pos < clamped) {
            uint8_t c = g_in_buf[pos];
            if (c == (uint8_t)'"') {
                in_quote = (in_quote == 0u) ? 1u : 0u;
                pos++;
                continue;
            }
            if (in_quote == 0u && is_space(c)) {
                break;
            }
            if (tok_len + 1u < PRINT_TOKEN_CAP) {
                g_tok_buf[tok_len++] = c;
            }
            pos++;
        }
        g_tok_buf[tok_len] = 0u;

        if (tok_len == 0u) {
            continue;
        }

        /* Switches begin with '/' when not quoted (ArgLex.PutSwitches("/")) */
        if (starts_quote == 0u && g_tok_buf[0] == (uint8_t)'/') {
            uint8_t sw = (tok_len >= 2u) ? to_upper_ascii(g_tok_buf[1]) : 0u;

            if (tok_len == 2u && sw == (uint8_t)'?') {
                g_flags |= PRINT_SW_HELP;
                continue;
            }
            if (tok_len >= 3u && sw == (uint8_t)'D' && g_tok_buf[2] == (uint8_t)':') {
                uint32_t dlen = tok_len - 3u;
                if (dlen >= PRINT_DEV_CAP) {
                    dlen = PRINT_DEV_CAP - 1u;
                }
                copy_bytes(g_device_buf, g_tok_buf + 3u, dlen);
                g_device_buf[dlen] = 0u;
                g_device_len = dlen;
                g_flags |= PRINT_SW_DEVICE;
                continue;
            }
            if (tok_len >= 3u && sw == (uint8_t)'B' && g_tok_buf[2] == (uint8_t)':') {
                g_flags |= PRINT_SW_B;
                (void)parse_u32_strict(g_tok_buf + 3u, tok_len - 3u, &g_arg_buffer_size);
                continue;
            }
            if (tok_len >= 3u && sw == (uint8_t)'U' && g_tok_buf[2] == (uint8_t)':') {
                g_flags |= PRINT_SW_U;
                (void)parse_u32_strict(g_tok_buf + 3u, tok_len - 3u, &g_arg_ticks1);
                continue;
            }
            if (tok_len >= 3u && sw == (uint8_t)'M' && g_tok_buf[2] == (uint8_t)':') {
                g_flags |= PRINT_SW_M;
                (void)parse_u32_strict(g_tok_buf + 3u, tok_len - 3u, &g_arg_ticks2);
                continue;
            }
            if (tok_len >= 3u && sw == (uint8_t)'S' && g_tok_buf[2] == (uint8_t)':') {
                g_flags |= PRINT_SW_S;
                (void)parse_u32_strict(g_tok_buf + 3u, tok_len - 3u, &g_arg_ticks3);
                continue;
            }
            if (tok_len >= 3u && sw == (uint8_t)'Q' && g_tok_buf[2] == (uint8_t)':') {
                g_flags |= PRINT_SW_Q;
                (void)parse_u32_strict(g_tok_buf + 3u, tok_len - 3u, &g_arg_num_files);
                continue;
            }
            if (tok_len == 2u && sw == (uint8_t)'T') {
                g_flags |= PRINT_SW_T;
                continue;
            }
            if (tok_len == 2u && sw == (uint8_t)'C') {
                g_flags |= PRINT_SW_C;
                continue;
            }
            if (tok_len == 2u && sw == (uint8_t)'P') {
                g_flags |= PRINT_SW_P;
                continue;
            }

            if (saw_invalid == 0u) {
                saw_invalid = 1u;
                (void)write_out_bytes(g_tok_buf, tok_len);
            }
            g_invalid_switch_count++;
            continue;
        }

        /* Positional file argument (_Files) */
        (void)queue_add_internal(g_tok_buf, tok_len);
    }

    if (saw_invalid != 0u) {
        g_msg_id = PRINT_MSG_INVALID_SWITCH;
        return g_msg_id;
    }

    /* Exact check order from PRINT::Initialize (print.cxx lines 168-206) */
    if ((g_flags & PRINT_SW_B) != 0u) {
        g_unimpl_switch = PRINT_UNIMPL_B;
        g_msg_id = PRINT_MSG_NOT_IMPLEMENTED;
        (void)write_out_cstr("/B:", 3u);
        return g_msg_id;
    }
    if ((g_flags & PRINT_SW_U) != 0u) {
        g_unimpl_switch = PRINT_UNIMPL_U;
        g_msg_id = PRINT_MSG_NOT_IMPLEMENTED;
        (void)write_out_cstr("/U:", 3u);
        return g_msg_id;
    }
    if ((g_flags & PRINT_SW_M) != 0u) {
        g_unimpl_switch = PRINT_UNIMPL_M;
        g_msg_id = PRINT_MSG_NOT_IMPLEMENTED;
        (void)write_out_cstr("/M:", 3u);
        return g_msg_id;
    }
    if ((g_flags & PRINT_SW_S) != 0u) {
        g_unimpl_switch = PRINT_UNIMPL_S;
        g_msg_id = PRINT_MSG_NOT_IMPLEMENTED;
        (void)write_out_cstr("/S:", 3u);
        return g_msg_id;
    }
    if ((g_flags & PRINT_SW_Q) != 0u) {
        g_unimpl_switch = PRINT_UNIMPL_Q;
        g_msg_id = PRINT_MSG_NOT_IMPLEMENTED;
        (void)write_out_cstr("/Q:", 3u);
        return g_msg_id;
    }
    if ((g_flags & PRINT_SW_T) != 0u) {
        g_unimpl_switch = PRINT_UNIMPL_T;
        g_msg_id = PRINT_MSG_NOT_IMPLEMENTED;
        (void)write_out_cstr("/T:", 3u);
        return g_msg_id;
    }
    if ((g_flags & PRINT_SW_C) != 0u) {
        g_unimpl_switch = PRINT_UNIMPL_C;
        g_msg_id = PRINT_MSG_NOT_IMPLEMENTED;
        (void)write_out_cstr("/C:", 3u);
        return g_msg_id;
    }
    if ((g_flags & PRINT_SW_P) != 0u) {
        g_unimpl_switch = PRINT_UNIMPL_P;
        g_msg_id = PRINT_MSG_NOT_IMPLEMENTED;
        (void)write_out_cstr("/P:", 3u);
        return g_msg_id;
    }

    if ((g_flags & PRINT_SW_HELP) != 0u) {
        g_msg_id = PRINT_MSG_HELP_MESSAGE;
        return g_msg_id;
    }

    if (g_queue_count == 0u) {
        g_msg_id = PRINT_MSG_NO_FILE;
        return g_msg_id;
    }

    if ((g_flags & PRINT_SW_DEVICE) == 0u) {
        set_default_device();
    } else {
        g_device_type = classify_device_internal(g_device_buf, g_device_len, &unit);
        g_device_unit = unit;
        if (g_device_type == PRINT_DEV_INVALID) {
            g_msg_id = PRINT_MSG_UNABLE_INIT_DEV;
            (void)write_out_bytes(g_device_buf, g_device_len);
            return g_msg_id;
        }
    }

    g_init_ok = 1u;
    g_msg_id = PRINT_MSG_NONE;
    return g_msg_id;
}

WASM_EXPORT uint32_t print_queue_add(uint32_t len) {
    uint32_t clamped = (len > PRINT_IN_CAP) ? PRINT_IN_CAP : len;
    return queue_add_internal(g_in_buf, clamped);
}

WASM_EXPORT uint32_t print_queue_count(void) {
    return g_queue_count;
}

WASM_EXPORT uint32_t print_queue_get(uint32_t index) {
    if (index >= g_queue_count) {
        g_out_buf[0] = 0u;
        g_out_len = 0u;
        return 0u;
    }
    return write_out_bytes(g_queue[index], g_queue_len[index]);
}

WASM_EXPORT uint32_t print_queue_mark_missing(uint32_t index) {
    if (index >= g_queue_count) {
        return 0u;
    }
    if (g_queue_missing[index] == 0u) {
        g_queue_missing[index] = 1u;
        g_files_missing++;
    }
    return 1u;
}

/*
 * Detect UTF-16LE BOM or null-interleaved ASCII (PRINT::PrintFiles IsTextUnicode).
 * Reads g_in_buf[0..len). Returns PRINT_STREAM_UNICODE or PRINT_STREAM_ANSI.
 */
WASM_EXPORT uint32_t print_detect_stream_type(uint32_t len) {
    uint32_t clamped = (len > PRINT_IN_CAP) ? PRINT_IN_CAP : len;
    uint32_t sample = (clamped > PRINT_CHUNK_SIZE) ? PRINT_CHUNK_SIZE : clamped;
    uint32_t i;
    uint32_t pairs = 0u;
    uint32_t zero_high = 0u;

    if (sample >= 2u && g_in_buf[0] == 0xFFu && g_in_buf[1] == 0xFEu) {
        return PRINT_STREAM_UNICODE;
    }
    if (sample < 4u) {
        return PRINT_STREAM_ANSI;
    }
    for (i = 0u; i + 1u < sample; i += 2u) {
        pairs++;
        if (g_in_buf[i + 1u] == 0u && g_in_buf[i] != 0u) {
            zero_high++;
        }
    }
    if (pairs > 0u && zero_high * 4u >= pairs * 3u) {
        return PRINT_STREAM_UNICODE;
    }
    return PRINT_STREAM_ANSI;
}

/*
 * Compute number of 512-byte print chunks (PRINT_CHUNK_SIZE) for byte_len
 * and update cumulative chunk and form-feed ('\f') counters.
 */
WASM_EXPORT uint32_t print_compute_chunk_stats(uint32_t byte_len) {
    uint32_t chunks = 0u;
    if (byte_len > 0u) {
        chunks = (byte_len + PRINT_CHUNK_SIZE - 1u) / PRINT_CHUNK_SIZE;
    }
    g_chunks_computed += chunks;
    g_form_feeds += 1u;
    return chunks;
}

WASM_EXPORT uint32_t print_chunk_size(void) {
    return PRINT_CHUNK_SIZE;
}

WASM_EXPORT uint32_t print_form_feed_byte(void) {
    return PRINT_FORM_FEED;
}

WASM_EXPORT uint32_t print_msg_id(void) {
    return g_msg_id;
}

WASM_EXPORT uint32_t print_init_ok(void) {
    return g_init_ok;
}

WASM_EXPORT uint32_t print_unimpl_switch(void) {
    return g_unimpl_switch;
}

WASM_EXPORT uint32_t print_device_type(void) {
    return g_device_type;
}

WASM_EXPORT uint32_t print_device_unit(void) {
    return g_device_unit;
}

WASM_EXPORT uint32_t print_device_name(void) {
    return write_out_bytes(g_device_buf, g_device_len);
}

WASM_EXPORT uint32_t print_flags(void) {
    return g_flags;
}

WASM_EXPORT uint32_t print_stats_files_queued(void) {
    return g_queue_count;
}

WASM_EXPORT uint32_t print_stats_files_missing(void) {
    return g_files_missing;
}

WASM_EXPORT uint32_t print_stats_chunks(void) {
    return g_chunks_computed;
}

WASM_EXPORT uint32_t print_stats_form_feeds(void) {
    return g_form_feeds;
}

WASM_EXPORT uint32_t print_stats_invalid_switch(void) {
    return g_invalid_switch_count;
}

WASM_EXPORT uint32_t print_arg_buffer_size(void) {
    return g_arg_buffer_size;
}

WASM_EXPORT uint32_t print_exit_code(void) {
    switch (g_msg_id) {
        case PRINT_MSG_NONE:
            return (g_files_missing > 0u && g_files_missing >= g_queue_count)
                ? PRINT_EXIT_FILE_NOT_FOUND
                : PRINT_EXIT_OK;
        case PRINT_MSG_HELP_MESSAGE:
            return PRINT_EXIT_HELP;
        case PRINT_MSG_INVALID_SWITCH:
            return PRINT_EXIT_INVALID_SWITCH;
        case PRINT_MSG_NOT_IMPLEMENTED:
            return PRINT_EXIT_NOT_IMPLEMENTED;
        case PRINT_MSG_NO_FILE:
            return PRINT_EXIT_NO_FILE;
        case PRINT_MSG_UNABLE_INIT_DEV:
            return PRINT_EXIT_INVALID_DEVICE;
        case PRINT_MSG_FILE_NOT_FOUND:
            return PRINT_EXIT_FILE_NOT_FOUND;
        default:
            return PRINT_EXIT_OK;
    }
}
