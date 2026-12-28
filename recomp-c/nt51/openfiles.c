/*
 * Standalone freestanding C -> WASM port of NT 5.1 openfiles.exe command
 * parser, filter validator, named-pipe guard, open-file table, and
 * TABLE/LIST/CSV formatter engine.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/openfiles/openfiles.h
 *   base/fs/utils/openfiles/disconnect.h
 *   base/fs/utils/openfiles/query.h
 *   base/fs/utils/openfiles/openfiles.cpp
 *   base/fs/utils/openfiles/disconnect.cpp
 *   base/fs/utils/openfiles/query.cpp
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Option counts from openfiles.h */
#define MAX_OPTIONS                 5u
#define MAX_QUERY_OPTIONS           7u
#define MAX_DISCONNECT_OPTIONS      8u
#define MAX_LOCAL_OPTIONS           1u

/* Main option indexes from openfiles.h */
#define OI_DISCONNECT               0u
#define OI_QUERY                    1u
#define OI_USAGE                    2u
#define OI_LOCAL                    3u
#define OI_DEFAULT                  4u

/* Query option indexes from openfiles.h */
#define OI_Q_QUERY                  0u
#define OI_Q_SERVER_NAME            1u
#define OI_Q_USER_NAME              2u
#define OI_Q_PASSWORD               3u
#define OI_Q_FORMAT                 4u
#define OI_Q_NO_HEADER              5u
#define OI_Q_VERBOSE                6u

/* Disconnect option indexes from openfiles.h */
#define OI_D_DISCONNECT             0u
#define OI_D_SERVER_NAME            1u
#define OI_D_USER_NAME              2u
#define OI_D_PASSWORD               3u
#define OI_D_ID                     4u
#define OI_D_ACCESSED_BY            5u
#define OI_D_OPEN_MODE              6u
#define OI_D_OPEN_FILE              7u

/* Local open file column constants from openfiles.h */
#define LOF_ID                      0u
#define LOF_TYPE                    1u
#define LOF_ACCESSED_BY             2u
#define LOF_PROCESS_NAME            3u
#define LOF_OPEN_FILENAME           4u
#define NO_OF_COL_LOCAL_OPENFILE    5u

#define COL_L_ID                    5u
#define COL_L_TYPE                  10u
#define COL_L_ACCESSED_BY           15u
#define COL_L_PROCESS_NAME          20u
#define COL_L_OPEN_FILENAME         50u

/* Remote/shared query column constants from query.h */
#define COL_WIDTH_HOSTNAME          15u
#define COL_WIDTH_ID                8u
#define COL_WIDTH_ACCESSED_BY       20u
#define COL_WIDTH_TYPE              10u
#define COL_WIDTH_LOCK              10u
#define COL_WIDTH_OPEN_MODE         15u
#define COL_WIDTH_OPEN_FILE         36u
#define MAX_OUTPUT_COLUMN           7u

/* Output format values matching SR_FORMAT_* in query.cpp */
#define OPENFILES_FMT_TABLE         0u
#define OPENFILES_FMT_LIST          1u
#define OPENFILES_FMT_CSV           2u
#define OPENFILES_FMT_INVALID       3u

/* Subcommand mode */
#define OPENFILES_MODE_NONE         0u
#define OPENFILES_MODE_QUERY        1u
#define OPENFILES_MODE_DISCONNECT   2u
#define OPENFILES_MODE_LOCAL        3u
#define OPENFILES_MODE_USAGE        4u

/* Local toggle value */
#define OPENFILES_LOCAL_QUERY       0u
#define OPENFILES_LOCAL_ON          1u
#define OPENFILES_LOCAL_OFF         2u

/* Open mode bitmask constants from openfiles.h / lmshare.h */
#define AFP_OPEN_MODE_NONE          0x00000000u
#define AFP_OPEN_MODE_READ          0x00000001u
#define AFP_OPEN_MODE_WRITE         0x00000002u

#define PERM_FILE_READ              0x00000001u
#define PERM_FILE_WRITE             0x00000002u

/* Fork types from openfiles.h */
#define AFP_FORK_DATA               0x00000000u
#define AFP_FORK_RESOURCE           0x00000001u

/* Open-mode filter classification */
#define OPENFILES_OM_ANY            0u
#define OPENFILES_OM_READ           1u
#define OPENFILES_OM_WRITE          2u
#define OPENFILES_OM_READ_WRITE     3u
#define OPENFILES_OM_INVALID        4u

/* Status / error codes corresponding to openfiles.cpp validation checks */
#define OF_OK                       0u
#define OF_ERR_INVALID_SYNTAX       1u
#define OF_ERR_MUTUAL_EXCLUSION     2u
#define OF_ERR_USAGE_TOO_MANY_ARGS  3u
#define OF_ERR_NH_WITH_LIST         4u
#define OF_ERR_USER_NO_SERVER       5u
#define OF_ERR_PASS_NO_USER         6u
#define OF_ERR_SERVER_EMPTY         7u
#define OF_ERR_USER_EMPTY           8u
#define OF_ERR_NO_FILTER            9u
#define OF_ERR_ACCESSBY_EMPTY       10u
#define OF_ERR_OPENFILE_EMPTY       11u
#define OF_ERR_INVALID_ID           12u
#define OF_ERR_INVALID_FORMAT       13u
#define OF_ERR_INVALID_OPENMODE     14u
#define OF_ERR_INVALID_LOCAL        15u
#define OF_ERR_UNKNOWN_OPTION       16u
#define OF_ERR_MISSING_VALUE        17u
#define OF_ERR_TABLE_FULL           18u

/* Entry type tags */
#define OF_ENTRY_WINDOWS            0u
#define OF_ENTRY_MAC                1u

/* Buffer capacities (all static to stay under the 64 KiB wasm stack). */
#define OF_INPUT_CAP                1024u
#define OF_OUTPUT_CAP               4096u
#define OF_STR_CAP                  64u
#define OF_PATH_CAP                 160u
#define OF_MAX_TOKENS               32u
#define OF_MAX_ENTRIES              32u

struct of_entry {
    uint32_t in_use;
    uint32_t id;
    uint32_t open_mode;
    uint32_t num_locks;
    uint32_t fork_type;
    uint32_t entry_type;
    uint8_t  hostname[OF_STR_CAP];
    uint32_t hostname_len;
    uint8_t  username[OF_STR_CAP];
    uint32_t username_len;
    uint8_t  path[OF_PATH_CAP];
    uint32_t path_len;
};

static uint8_t g_input[OF_INPUT_CAP];
static uint8_t g_output[OF_OUTPUT_CAP];
static uint32_t g_output_len;

static uint32_t g_tok_off[OF_MAX_TOKENS];
static uint32_t g_tok_len[OF_MAX_TOKENS];

static uint8_t g_server[OF_STR_CAP];
static uint32_t g_server_len;
static uint8_t g_user[OF_STR_CAP];
static uint32_t g_user_len;
static uint8_t g_pass[OF_STR_CAP];
static uint32_t g_pass_len;
static uint8_t g_id_str[OF_STR_CAP];
static uint32_t g_id_str_len;
static uint8_t g_accessed_by[OF_STR_CAP];
static uint32_t g_accessed_by_len;
static uint8_t g_open_mode_str[OF_STR_CAP];
static uint32_t g_open_mode_str_len;
static uint8_t g_open_file[OF_PATH_CAP];
static uint32_t g_open_file_len;

static uint32_t g_mode;
static uint32_t g_format;
static uint32_t g_no_header;
static uint32_t g_verbose;
static uint32_t g_need_password;
static uint32_t g_local_state;
static uint32_t g_open_mode_filter;
static uint32_t g_id_is_wild;
static uint32_t g_id_value;
static uint32_t g_last_status;

static uint32_t g_has_server;
static uint32_t g_has_user;
static uint32_t g_has_pass;
static uint32_t g_has_id;
static uint32_t g_has_accessed_by;
static uint32_t g_has_open_mode;
static uint32_t g_has_open_file;
static uint32_t g_has_format;

static struct of_entry g_entries[OF_MAX_ENTRIES];
static uint32_t g_stat_added;
static uint32_t g_stat_active;
static uint32_t g_stat_disconnected;
static uint32_t g_stat_pipes_skipped;
static uint32_t g_stat_mac_entries;
static uint32_t g_stat_win_entries;

/* Manual byte loops prevent clang from emitting memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t to_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t str_eq_ci_lit(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0;
    while (i < len && lit[i] != '\0') {
        if (to_upper(s[i]) != to_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len && lit[i] == '\0') ? 1u : 0u;
}

static uint32_t str_eq_ci(const uint8_t *a, uint32_t alen,
                          const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0; i < alen; i++) {
        if (to_upper(a[i]) != to_upper(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t trim_right(const uint8_t *s, uint32_t len) {
    while (len > 0 && is_space(s[len - 1u])) {
        len--;
    }
    return len;
}

static uint32_t is_wild(const uint8_t *s, uint32_t len) {
    return (len == 1u && s[0] == (uint8_t)'*') ? 1u : 0u;
}

/* Output buffer helpers */
static void out_reset(void) {
    g_output_len = 0;
    g_output[0] = 0;
}

static void out_char(uint8_t c) {
    if (g_output_len + 1u < OF_OUTPUT_CAP) {
        g_output[g_output_len++] = c;
        g_output[g_output_len] = 0;
    }
}

static void out_lit(const char *lit) {
    uint32_t i = 0;
    while (lit[i] != '\0') {
        out_char((uint8_t)lit[i]);
        i++;
    }
}

static void out_bytes(const uint8_t *s, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        out_char(s[i]);
    }
}

static void out_u32(uint32_t v) {
    uint8_t tmp[12];
    uint32_t n = 0;
    if (v == 0u) {
        out_char((uint8_t)'0');
        return;
    }
    while (v > 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (v % 10u));
        v /= 10u;
    }
    while (n > 0u) {
        out_char(tmp[--n]);
    }
}

static void out_padded(const uint8_t *s, uint32_t len, uint32_t width) {
    uint32_t i;
    uint32_t take = len < width ? len : width;
    for (i = 0; i < take; i++) {
        out_char(s[i]);
    }
    for (i = take; i < width; i++) {
        out_char((uint8_t)' ');
    }
}

static void out_padded_lit(const char *lit, uint32_t width) {
    uint32_t i = 0;
    while (lit[i] != '\0' && i < width) {
        out_char((uint8_t)lit[i]);
        i++;
    }
    while (i < width) {
        out_char((uint8_t)' ');
        i++;
    }
}

static void out_csv_field(const uint8_t *s, uint32_t len) {
    uint32_t i;
    out_char((uint8_t)'"');
    for (i = 0; i < len; i++) {
        if (s[i] == (uint8_t)'"') {
            out_char((uint8_t)'"');
        }
        out_char(s[i]);
    }
    out_char((uint8_t)'"');
}

static void out_csv_lit(const char *lit) {
    uint32_t i = 0;
    out_char((uint8_t)'"');
    while (lit[i] != '\0') {
        out_char((uint8_t)lit[i]);
        i++;
    }
    out_char((uint8_t)'"');
}

/* Format classifier for /FO TABLE|LIST|CSV (query.cpp). */
static uint32_t classify_format(const uint8_t *s, uint32_t len) {
    if (len == 0u || str_eq_ci_lit(s, len, "TABLE")) {
        return OPENFILES_FMT_TABLE;
    }
    if (str_eq_ci_lit(s, len, "LIST")) {
        return OPENFILES_FMT_LIST;
    }
    if (str_eq_ci_lit(s, len, "CSV")) {
        return OPENFILES_FMT_CSV;
    }
    return OPENFILES_FMT_INVALID;
}

/* Open mode filter classifier for /O (openfiles.cpp / disconnect.cpp). */
static uint32_t classify_open_mode(const uint8_t *s, uint32_t len) {
    if (len == 0u || is_wild(s, len)) {
        return OPENFILES_OM_ANY;
    }
    if (str_eq_ci_lit(s, len, "READ")) {
        return OPENFILES_OM_READ;
    }
    if (str_eq_ci_lit(s, len, "WRITE")) {
        return OPENFILES_OM_WRITE;
    }
    if (str_eq_ci_lit(s, len, "READ/WRITE") ||
        str_eq_ci_lit(s, len, "WRITE/READ")) {
        return OPENFILES_OM_READ_WRITE;
    }
    return OPENFILES_OM_INVALID;
}

/* Strict unsigned 32-bit decimal parser for /ID (openfiles.cpp range [1..UINT_MAX]). */
static uint32_t parse_u32_strict(const uint8_t *s, uint32_t len, uint32_t *out) {
    uint32_t i;
    uint32_t acc = 0;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        uint8_t c = s[i];
        uint32_t d;
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            return 0u;
        }
        d = (uint32_t)(c - (uint8_t)'0');
        if (acc > 429496729u || (acc == 429496729u && d > 5u)) {
            return 0u;
        }
        acc = acc * 10u + d;
    }
    *out = acc;
    return 1u;
}

/* IsNamedPipePath from disconnect.cpp searching for PIPE_STRING ("\\PIPE\\srvsvc"). */
static uint32_t is_named_pipe_path(const uint8_t *s, uint32_t len) {
    static const char pipe_str[] = "\\PIPE\\srvsvc";
    const uint32_t plen = 12u;
    uint32_t i, j;
    if (len < plen) {
        return 0u;
    }
    for (i = 0; i + plen <= len; i++) {
        uint32_t match = 1u;
        for (j = 0; j < plen; j++) {
            if (to_upper(s[i + j]) != to_upper((uint8_t)pipe_str[j])) {
                match = 0u;
                break;
            }
        }
        if (match) {
            return 1u;
        }
    }
    return 0u;
}

/* IsSpecifiedID from disconnect.cpp. */
static uint32_t is_specified_id(const uint8_t *filter, uint32_t flen, uint32_t dw_id) {
    uint32_t parsed = 0;
    if (flen == 0u || is_wild(filter, flen)) {
        return 1u;
    }
    if (!parse_u32_strict(filter, flen, &parsed)) {
        return 0u;
    }
    return (parsed == dw_id) ? 1u : 0u;
}

/* IsSpecifiedAccessedBy from disconnect.cpp. */
static uint32_t is_specified_accessed_by(const uint8_t *filter, uint32_t flen,
                                         const uint8_t *user, uint32_t ulen) {
    if (flen == 0u || is_wild(filter, flen)) {
        return 1u;
    }
    return str_eq_ci(filter, flen, user, ulen);
}

/* IsSpecifiedOpenmode from disconnect.cpp using PERM_FILE_READ/PERM_FILE_WRITE. */
static uint32_t is_specified_openmode(uint32_t filter_kind, uint32_t open_mode) {
    uint32_t has_r = (open_mode & PERM_FILE_READ) != 0u ? 1u : 0u;
    uint32_t has_w = (open_mode & PERM_FILE_WRITE) != 0u ? 1u : 0u;
    if (filter_kind == OPENFILES_OM_ANY) {
        return 1u;
    }
    if (filter_kind == OPENFILES_OM_READ) {
        return (has_r && !has_w) ? 1u : 0u;
    }
    if (filter_kind == OPENFILES_OM_WRITE) {
        return (has_w && !has_r) ? 1u : 0u;
    }
    if (filter_kind == OPENFILES_OM_READ_WRITE) {
        return (has_r && has_w) ? 1u : 0u;
    }
    return 0u;
}

/* IsSpecifiedOpenfile from disconnect.cpp. */
static uint32_t is_specified_openfile(const uint8_t *filter, uint32_t flen,
                                      const uint8_t *path, uint32_t plen) {
    if (flen == 0u || is_wild(filter, flen)) {
        return 1u;
    }
    return str_eq_ci(filter, flen, path, plen);
}

static uint32_t copy_str_cap(uint8_t *dst, uint32_t cap, const uint8_t *src, uint32_t len) {
    uint32_t n = len < (cap - 1u) ? len : (cap - 1u);
    copy_bytes(dst, src, n);
    dst[n] = 0;
    return n;
}

static uint32_t tokenize_input(uint32_t len) {
    uint32_t i = 0;
    uint32_t count = 0;
    if (len >= OF_INPUT_CAP) {
        len = OF_INPUT_CAP - 1u;
    }
    while (i < len && count < OF_MAX_TOKENS) {
        uint32_t start;
        uint32_t tok_end;
        while (i < len && is_space(g_input[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }
        if (g_input[i] == (uint8_t)'"') {
            i++;
            start = i;
            while (i < len && g_input[i] != (uint8_t)'"') {
                i++;
            }
            tok_end = i;
            if (i < len && g_input[i] == (uint8_t)'"') {
                i++;
            }
        } else {
            start = i;
            while (i < len && !is_space(g_input[i])) {
                i++;
            }
            tok_end = i;
        }
        g_tok_off[count] = start;
        g_tok_len[count] = tok_end - start;
        count++;
    }
    return count;
}

static void reset_parsed(void) {
    zero_bytes(g_server, OF_STR_CAP);
    g_server_len = 0;
    zero_bytes(g_user, OF_STR_CAP);
    g_user_len = 0;
    zero_bytes(g_pass, OF_STR_CAP);
    g_pass_len = 0;
    zero_bytes(g_id_str, OF_STR_CAP);
    g_id_str_len = 0;
    zero_bytes(g_accessed_by, OF_STR_CAP);
    g_accessed_by_len = 0;
    zero_bytes(g_open_mode_str, OF_STR_CAP);
    g_open_mode_str_len = 0;
    zero_bytes(g_open_file, OF_PATH_CAP);
    g_open_file_len = 0;

    g_mode = OPENFILES_MODE_NONE;
    g_format = OPENFILES_FMT_TABLE;
    g_no_header = 0;
    g_verbose = 0;
    g_need_password = 0;
    g_local_state = OPENFILES_LOCAL_QUERY;
    g_open_mode_filter = OPENFILES_OM_ANY;
    g_id_is_wild = 0;
    g_id_value = 0;
    g_last_status = OF_OK;

    g_has_server = 0;
    g_has_user = 0;
    g_has_pass = 0;
    g_has_id = 0;
    g_has_accessed_by = 0;
    g_has_open_mode = 0;
    g_has_open_file = 0;
    g_has_format = 0;
}

static uint32_t is_switch_prefix(uint8_t c) {
    return (c == (uint8_t)'/' || c == (uint8_t)'-') ? 1u : 0u;
}

static void format_open_mode_label(uint32_t open_mode) {
    uint32_t r = (open_mode & PERM_FILE_READ) != 0u ? 1u : 0u;
    uint32_t w = (open_mode & PERM_FILE_WRITE) != 0u ? 1u : 0u;
    if (r && w) {
        out_lit("Read/Write");
    } else if (r) {
        out_lit("Read");
    } else if (w) {
        out_lit("Write");
    } else {
        out_lit("No Access");
    }
}

static void format_open_mode_label_padded(uint32_t open_mode, uint32_t width) {
    uint32_t r = (open_mode & PERM_FILE_READ) != 0u ? 1u : 0u;
    uint32_t w = (open_mode & PERM_FILE_WRITE) != 0u ? 1u : 0u;
    if (r && w) {
        out_padded_lit("Read/Write", width);
    } else if (r) {
        out_padded_lit("Read", width);
    } else if (w) {
        out_padded_lit("Write", width);
    } else {
        out_padded_lit("No Access", width);
    }
}

/* ---- Exported WASM API ---- */

WASM_EXPORT uint32_t openfiles_input_ptr(void) {
    return (uint32_t)g_input;
}

WASM_EXPORT uint32_t openfiles_input_cap(void) {
    return OF_INPUT_CAP;
}

WASM_EXPORT uint32_t openfiles_output_ptr(void) {
    return (uint32_t)g_output;
}

WASM_EXPORT uint32_t openfiles_output_len(void) {
    return g_output_len;
}

WASM_EXPORT uint32_t openfiles_get_col_width(uint32_t col_index) {
    switch (col_index) {
        case 0u: return COL_WIDTH_HOSTNAME;
        case 1u: return COL_WIDTH_ID;
        case 2u: return COL_WIDTH_ACCESSED_BY;
        case 3u: return COL_WIDTH_TYPE;
        case 4u: return COL_WIDTH_LOCK;
        case 5u: return COL_WIDTH_OPEN_MODE;
        case 6u: return COL_WIDTH_OPEN_FILE;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t openfiles_get_local_col_width(uint32_t col_index) {
    switch (col_index) {
        case LOF_ID:            return COL_L_ID;
        case LOF_TYPE:          return COL_L_TYPE;
        case LOF_ACCESSED_BY:   return COL_L_ACCESSED_BY;
        case LOF_PROCESS_NAME:  return COL_L_PROCESS_NAME;
        case LOF_OPEN_FILENAME: return COL_L_OPEN_FILENAME;
        default:                return 0u;
    }
}

WASM_EXPORT uint32_t openfiles_classify_format(uint32_t len) {
    if (len >= OF_INPUT_CAP) {
        len = OF_INPUT_CAP - 1u;
    }
    return classify_format(g_input, len);
}

WASM_EXPORT uint32_t openfiles_classify_open_mode(uint32_t len) {
    if (len >= OF_INPUT_CAP) {
        len = OF_INPUT_CAP - 1u;
    }
    return classify_open_mode(g_input, len);
}

WASM_EXPORT uint32_t openfiles_is_named_pipe(uint32_t len) {
    if (len >= OF_INPUT_CAP) {
        len = OF_INPUT_CAP - 1u;
    }
    return is_named_pipe_path(g_input, len);
}

WASM_EXPORT uint32_t openfiles_validate_id(uint32_t len) {
    uint32_t v = 0;
    if (len >= OF_INPUT_CAP) {
        len = OF_INPUT_CAP - 1u;
    }
    if (is_wild(g_input, len)) {
        return 1u;
    }
    if (!parse_u32_strict(g_input, len, &v)) {
        return 0u;
    }
    return (v >= 1u) ? 1u : 0u;
}

WASM_EXPORT uint32_t openfiles_parse_cmdline(uint32_t len) {
    uint32_t ntok;
    uint32_t i;
    uint32_t has_query = 0;
    uint32_t has_disc = 0;
    uint32_t has_local = 0;
    uint32_t has_usage = 0;
    uint32_t fmt_val_len = 0;
    uint8_t fmt_val[OF_STR_CAP];

    reset_parsed();
    ntok = tokenize_input(len);
    zero_bytes(fmt_val, OF_STR_CAP);

    /* NT 5.1 _tmain: no args defaults to /Query. */
    if (ntok == 0u) {
        g_mode = OPENFILES_MODE_QUERY;
        return OF_OK;
    }

    for (i = 0; i < ntok; i++) {
        const uint8_t *t = g_input + g_tok_off[i];
        uint32_t tl = g_tok_len[i];

        if (tl < 2u || !is_switch_prefix(t[0])) {
            g_last_status = OF_ERR_INVALID_SYNTAX;
            return g_last_status;
        }
        t++;
        tl--;

        if (str_eq_ci_lit(t, tl, "QUERY")) {
            has_query = 1u;
        } else if (str_eq_ci_lit(t, tl, "DISCONNECT")) {
            has_disc = 1u;
        } else if (str_eq_ci_lit(t, tl, "LOCAL")) {
            has_local = 1u;
            if (i + 1u < ntok && !is_switch_prefix(g_input[g_tok_off[i + 1u]])) {
                const uint8_t *v = g_input + g_tok_off[i + 1u];
                uint32_t vl = g_tok_len[i + 1u];
                if (str_eq_ci_lit(v, vl, "ON")) {
                    g_local_state = OPENFILES_LOCAL_ON;
                } else if (str_eq_ci_lit(v, vl, "OFF")) {
                    g_local_state = OPENFILES_LOCAL_OFF;
                } else {
                    g_last_status = OF_ERR_INVALID_LOCAL;
                    return g_last_status;
                }
                i++;
            }
        } else if (str_eq_ci_lit(t, tl, "?")) {
            has_usage = 1u;
        } else if (str_eq_ci_lit(t, tl, "S")) {
            if (i + 1u >= ntok) {
                g_last_status = OF_ERR_MISSING_VALUE;
                return g_last_status;
            }
            i++;
            g_has_server = 1u;
            g_server_len = copy_str_cap(g_server, OF_STR_CAP,
                                        g_input + g_tok_off[i], g_tok_len[i]);
            g_server_len = trim_right(g_server, g_server_len);
        } else if (str_eq_ci_lit(t, tl, "U")) {
            if (i + 1u >= ntok) {
                g_last_status = OF_ERR_MISSING_VALUE;
                return g_last_status;
            }
            i++;
            g_has_user = 1u;
            g_user_len = copy_str_cap(g_user, OF_STR_CAP,
                                      g_input + g_tok_off[i], g_tok_len[i]);
            g_user_len = trim_right(g_user, g_user_len);
        } else if (str_eq_ci_lit(t, tl, "P")) {
            g_has_pass = 1u;
            if (i + 1u < ntok && !is_switch_prefix(g_input[g_tok_off[i + 1u]])) {
                i++;
                g_pass_len = copy_str_cap(g_pass, OF_STR_CAP,
                                          g_input + g_tok_off[i], g_tok_len[i]);
            } else {
                g_pass[0] = (uint8_t)'*';
                g_pass[1] = 0;
                g_pass_len = 1u;
            }
        } else if (str_eq_ci_lit(t, tl, "FO")) {
            if (i + 1u >= ntok) {
                g_last_status = OF_ERR_MISSING_VALUE;
                return g_last_status;
            }
            i++;
            g_has_format = 1u;
            fmt_val_len = copy_str_cap(fmt_val, OF_STR_CAP,
                                       g_input + g_tok_off[i], g_tok_len[i]);
        } else if (str_eq_ci_lit(t, tl, "NH")) {
            g_no_header = 1u;
        } else if (str_eq_ci_lit(t, tl, "V")) {
            g_verbose = 1u;
        } else if (str_eq_ci_lit(t, tl, "ID")) {
            if (i + 1u >= ntok) {
                g_last_status = OF_ERR_MISSING_VALUE;
                return g_last_status;
            }
            i++;
            g_has_id = 1u;
            g_id_str_len = copy_str_cap(g_id_str, OF_STR_CAP,
                                        g_input + g_tok_off[i], g_tok_len[i]);
        } else if (str_eq_ci_lit(t, tl, "A")) {
            if (i + 1u >= ntok) {
                g_last_status = OF_ERR_MISSING_VALUE;
                return g_last_status;
            }
            i++;
            g_has_accessed_by = 1u;
            g_accessed_by_len = copy_str_cap(g_accessed_by, OF_STR_CAP,
                                             g_input + g_tok_off[i], g_tok_len[i]);
            g_accessed_by_len = trim_right(g_accessed_by, g_accessed_by_len);
        } else if (str_eq_ci_lit(t, tl, "O")) {
            if (i + 1u >= ntok) {
                g_last_status = OF_ERR_MISSING_VALUE;
                return g_last_status;
            }
            i++;
            g_has_open_mode = 1u;
            g_open_mode_str_len = copy_str_cap(g_open_mode_str, OF_STR_CAP,
                                               g_input + g_tok_off[i], g_tok_len[i]);
        } else if (str_eq_ci_lit(t, tl, "OP")) {
            if (i + 1u >= ntok) {
                g_last_status = OF_ERR_MISSING_VALUE;
                return g_last_status;
            }
            i++;
            g_has_open_file = 1u;
            g_open_file_len = copy_str_cap(g_open_file, OF_PATH_CAP,
                                           g_input + g_tok_off[i], g_tok_len[i]);
            g_open_file_len = trim_right(g_open_file, g_open_file_len);
        } else {
            g_last_status = OF_ERR_UNKNOWN_OPTION;
            return g_last_status;
        }
    }

    /* Main option validation from openfiles.cpp ProcessOptions. */
    if (has_usage && ntok > 2u) {
        g_last_status = OF_ERR_USAGE_TOO_MANY_ARGS;
        return g_last_status;
    }
    if ((has_query + has_disc + has_local) > 1u) {
        g_last_status = OF_ERR_MUTUAL_EXCLUSION;
        return g_last_status;
    }
    if (has_usage) {
        g_mode = OPENFILES_MODE_USAGE;
        return OF_OK;
    }
    if ((has_query + has_disc + has_local) == 0u) {
        g_last_status = OF_ERR_INVALID_SYNTAX;
        return g_last_status;
    }

    if (has_local) {
        g_mode = OPENFILES_MODE_LOCAL;
        return OF_OK;
    }

    /* Common remote-credential checks (/S, /U, /P). */
    if (!g_has_user && g_has_pass) {
        g_last_status = OF_ERR_PASS_NO_USER;
        return g_last_status;
    }
    if (!g_has_server && g_has_user) {
        g_last_status = OF_ERR_USER_NO_SERVER;
        return g_last_status;
    }
    if (g_has_server && g_server_len == 0u) {
        g_last_status = OF_ERR_SERVER_EMPTY;
        return g_last_status;
    }
    if (g_has_user && g_user_len == 0u) {
        g_last_status = OF_ERR_USER_EMPTY;
        return g_last_status;
    }
    if (g_has_pass && g_pass_len == 1u && g_pass[0] == (uint8_t)'*') {
        g_need_password = 1u;
    } else if (!g_has_pass && (g_has_server || g_has_user)) {
        g_need_password = 1u;
    }

    if (has_query) {
        if (g_has_id || g_has_accessed_by || g_has_open_mode || g_has_open_file) {
            g_last_status = OF_ERR_INVALID_SYNTAX;
            return g_last_status;
        }
        if (g_has_format) {
            uint32_t fmt = classify_format(fmt_val, fmt_val_len);
            if (fmt == OPENFILES_FMT_INVALID) {
                g_last_status = OF_ERR_INVALID_FORMAT;
                return g_last_status;
            }
            g_format = fmt;
        }
        if (g_no_header && g_format == OPENFILES_FMT_LIST) {
            g_last_status = OF_ERR_NH_WITH_LIST;
            return g_last_status;
        }
        g_mode = OPENFILES_MODE_QUERY;
        return OF_OK;
    }

    /* /Disconnect validation from openfiles.cpp ProcessOptions. */
    if (g_has_format || g_no_header || g_verbose) {
        g_last_status = OF_ERR_INVALID_SYNTAX;
        return g_last_status;
    }
    if (!g_has_id && !g_has_accessed_by && !g_has_open_mode) {
        g_last_status = OF_ERR_NO_FILTER;
        return g_last_status;
    }
    if (g_has_accessed_by && g_accessed_by_len == 0u) {
        g_last_status = OF_ERR_ACCESSBY_EMPTY;
        return g_last_status;
    }
    if (g_has_open_file && g_open_file_len == 0u) {
        g_last_status = OF_ERR_OPENFILE_EMPTY;
        return g_last_status;
    }
    if (g_has_id) {
        if (is_wild(g_id_str, g_id_str_len)) {
            g_id_is_wild = 1u;
        } else {
            uint32_t parsed_id = 0;
            if (!parse_u32_strict(g_id_str, g_id_str_len, &parsed_id) || parsed_id < 1u) {
                g_last_status = OF_ERR_INVALID_ID;
                return g_last_status;
            }
            g_id_value = parsed_id;
        }
    }
    if (g_has_open_mode) {
        uint32_t om = classify_open_mode(g_open_mode_str, g_open_mode_str_len);
        if (om == OPENFILES_OM_INVALID) {
            g_last_status = OF_ERR_INVALID_OPENMODE;
            return g_last_status;
        }
        g_open_mode_filter = om;
    }

    g_mode = OPENFILES_MODE_DISCONNECT;
    return OF_OK;
}

WASM_EXPORT uint32_t openfiles_get_mode(void) { return g_mode; }
WASM_EXPORT uint32_t openfiles_get_format(void) { return g_format; }
WASM_EXPORT uint32_t openfiles_get_no_header(void) { return g_no_header; }
WASM_EXPORT uint32_t openfiles_get_verbose(void) { return g_verbose; }
WASM_EXPORT uint32_t openfiles_get_need_password(void) { return g_need_password; }
WASM_EXPORT uint32_t openfiles_get_local_state(void) { return g_local_state; }
WASM_EXPORT uint32_t openfiles_get_open_mode_filter(void) { return g_open_mode_filter; }
WASM_EXPORT uint32_t openfiles_get_id_value(void) { return g_id_value; }
WASM_EXPORT uint32_t openfiles_get_id_is_wild(void) { return g_id_is_wild; }
WASM_EXPORT uint32_t openfiles_get_last_status(void) { return g_last_status; }

/* ---- Open-file table & stats ---- */

WASM_EXPORT void openfiles_table_reset(void) {
    uint32_t i;
    for (i = 0; i < OF_MAX_ENTRIES; i++) {
        g_entries[i].in_use = 0;
        g_entries[i].id = 0;
        g_entries[i].open_mode = 0;
        g_entries[i].num_locks = 0;
        g_entries[i].fork_type = 0;
        g_entries[i].entry_type = OF_ENTRY_WINDOWS;
        g_entries[i].hostname_len = 0;
        g_entries[i].username_len = 0;
        g_entries[i].path_len = 0;
        zero_bytes(g_entries[i].hostname, OF_STR_CAP);
        zero_bytes(g_entries[i].username, OF_STR_CAP);
        zero_bytes(g_entries[i].path, OF_PATH_CAP);
    }
    g_stat_added = 0;
    g_stat_active = 0;
    g_stat_disconnected = 0;
    g_stat_pipes_skipped = 0;
    g_stat_mac_entries = 0;
    g_stat_win_entries = 0;
    out_reset();
}

/*
 * Adds an entry using g_input formatted as: "hostname|username|path"
 */
WASM_EXPORT uint32_t openfiles_table_add(uint32_t id,
                                         uint32_t open_mode,
                                         uint32_t num_locks,
                                         uint32_t fork_type,
                                         uint32_t entry_type,
                                         uint32_t str_len) {
    uint32_t i;
    uint32_t slot = OF_MAX_ENTRIES;
    uint32_t p1 = 0;
    uint32_t p2 = 0;
    uint32_t sep_count = 0;
    struct of_entry *e;

    for (i = 0; i < OF_MAX_ENTRIES; i++) {
        if (!g_entries[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == OF_MAX_ENTRIES) {
        g_last_status = OF_ERR_TABLE_FULL;
        return OF_ERR_TABLE_FULL;
    }

    if (str_len >= OF_INPUT_CAP) {
        str_len = OF_INPUT_CAP - 1u;
    }
    for (i = 0; i < str_len; i++) {
        if (g_input[i] == (uint8_t)'|') {
            if (sep_count == 0u) {
                p1 = i;
            } else if (sep_count == 1u) {
                p2 = i;
            }
            sep_count++;
        }
    }
    if (sep_count < 2u) {
        g_last_status = OF_ERR_INVALID_SYNTAX;
        return OF_ERR_INVALID_SYNTAX;
    }

    e = &g_entries[slot];
    e->in_use = 1u;
    e->id = id;
    e->open_mode = open_mode;
    e->num_locks = num_locks;
    e->fork_type = (fork_type == AFP_FORK_RESOURCE) ? AFP_FORK_RESOURCE : AFP_FORK_DATA;
    e->entry_type = (entry_type == OF_ENTRY_MAC) ? OF_ENTRY_MAC : OF_ENTRY_WINDOWS;
    e->hostname_len = copy_str_cap(e->hostname, OF_STR_CAP, g_input, p1);
    e->username_len = copy_str_cap(e->username, OF_STR_CAP, g_input + p1 + 1u, p2 - p1 - 1u);
    e->path_len = copy_str_cap(e->path, OF_PATH_CAP, g_input + p2 + 1u, str_len - p2 - 1u);

    g_stat_added++;
    g_stat_active++;
    if (e->entry_type == OF_ENTRY_MAC) {
        g_stat_mac_entries++;
    } else {
        g_stat_win_entries++;
    }
    g_last_status = OF_OK;
    return OF_OK;
}

/*
 * Disconnects entries matching the last parsed /Disconnect filters.
 * Named pipes matching PIPE_STRING ("\\PIPE\\srvsvc") are skipped.
 * Returns number of disconnected entries.
 */
WASM_EXPORT uint32_t openfiles_table_disconnect_matching(void) {
    uint32_t i;
    uint32_t closed = 0;

    for (i = 0; i < OF_MAX_ENTRIES; i++) {
        struct of_entry *e = &g_entries[i];
        if (!e->in_use) {
            continue;
        }
        if (is_named_pipe_path(e->path, e->path_len)) {
            g_stat_pipes_skipped++;
            continue;
        }
        if (!is_specified_id(g_id_str, g_id_str_len, e->id)) {
            continue;
        }
        if (!is_specified_accessed_by(g_accessed_by, g_accessed_by_len,
                                      e->username, e->username_len)) {
            continue;
        }
        if (!is_specified_openmode(g_open_mode_filter, e->open_mode)) {
            continue;
        }
        if (!is_specified_openfile(g_open_file, g_open_file_len,
                                   e->path, e->path_len)) {
            continue;
        }
        e->in_use = 0;
        closed++;
        g_stat_disconnected++;
        if (g_stat_active > 0u) {
            g_stat_active--;
        }
    }
    return closed;
}

/*
 * Formats active entries into g_output according to fmt, no_header, verbose.
 * Returns output byte length.
 */
WASM_EXPORT uint32_t openfiles_table_format(uint32_t fmt,
                                            uint32_t no_header,
                                            uint32_t verbose) {
    uint32_t i;
    uint32_t emitted = 0;
    out_reset();

    if (fmt == OPENFILES_FMT_TABLE) {
        if (!no_header) {
            if (verbose) {
                out_padded_lit("Hostname", COL_WIDTH_HOSTNAME);
                out_char((uint8_t)' ');
            }
            out_padded_lit("ID", COL_WIDTH_ID);
            out_char((uint8_t)' ');
            out_padded_lit("Accessed By", COL_WIDTH_ACCESSED_BY);
            out_char((uint8_t)' ');
            out_padded_lit("Type", COL_WIDTH_TYPE);
            out_char((uint8_t)' ');
            if (verbose) {
                out_padded_lit("Locks", COL_WIDTH_LOCK);
                out_char((uint8_t)' ');
                out_padded_lit("Open Mode", COL_WIDTH_OPEN_MODE);
                out_char((uint8_t)' ');
            }
            out_lit("Open File\n");
        }
        for (i = 0; i < OF_MAX_ENTRIES; i++) {
            const struct of_entry *e = &g_entries[i];
            if (!e->in_use) {
                continue;
            }
            if (verbose) {
                out_padded(e->hostname, e->hostname_len, COL_WIDTH_HOSTNAME);
                out_char((uint8_t)' ');
            }
            {
                uint8_t idbuf[12];
                uint32_t n = 0;
                uint32_t v = e->id;
                uint32_t k;
                if (v == 0u) {
                    idbuf[n++] = (uint8_t)'0';
                } else {
                    uint8_t rev[12];
                    uint32_t rn = 0;
                    while (v > 0u && rn < 12u) {
                        rev[rn++] = (uint8_t)('0' + (v % 10u));
                        v /= 10u;
                    }
                    for (k = 0; k < rn; k++) {
                        idbuf[n++] = rev[rn - 1u - k];
                    }
                }
                out_padded(idbuf, n, COL_WIDTH_ID);
                out_char((uint8_t)' ');
            }
            if (e->username_len == 0u) {
                out_padded_lit("N/A", COL_WIDTH_ACCESSED_BY);
            } else {
                out_padded(e->username, e->username_len, COL_WIDTH_ACCESSED_BY);
            }
            out_char((uint8_t)' ');
            out_padded_lit(e->entry_type == OF_ENTRY_MAC ? "Macintosh" : "Windows",
                           COL_WIDTH_TYPE);
            out_char((uint8_t)' ');
            if (verbose) {
                uint8_t lkbuf[12];
                uint32_t n = 0;
                uint32_t v = e->num_locks;
                uint32_t k;
                if (v == 0u) {
                    lkbuf[n++] = (uint8_t)'0';
                } else {
                    uint8_t rev[12];
                    uint32_t rn = 0;
                    while (v > 0u && rn < 12u) {
                        rev[rn++] = (uint8_t)('0' + (v % 10u));
                        v /= 10u;
                    }
                    for (k = 0; k < rn; k++) {
                        lkbuf[n++] = rev[rn - 1u - k];
                    }
                }
                out_padded(lkbuf, n, COL_WIDTH_LOCK);
                out_char((uint8_t)' ');
                format_open_mode_label_padded(e->open_mode, COL_WIDTH_OPEN_MODE);
                out_char((uint8_t)' ');
            }
            out_bytes(e->path, e->path_len);
            out_char((uint8_t)'\n');
            emitted++;
        }
    } else if (fmt == OPENFILES_FMT_CSV) {
        if (!no_header) {
            if (verbose) {
                out_csv_lit("Hostname");
                out_char((uint8_t)',');
            }
            out_csv_lit("ID");
            out_char((uint8_t)',');
            out_csv_lit("Accessed By");
            out_char((uint8_t)',');
            out_csv_lit("Type");
            if (verbose) {
                out_char((uint8_t)',');
                out_csv_lit("Locks");
                out_char((uint8_t)',');
                out_csv_lit("Open Mode");
            }
            out_char((uint8_t)',');
            out_csv_lit("Open File");
            out_char((uint8_t)'\n');
        }
        for (i = 0; i < OF_MAX_ENTRIES; i++) {
            const struct of_entry *e = &g_entries[i];
            if (!e->in_use) {
                continue;
            }
            if (verbose) {
                out_csv_field(e->hostname, e->hostname_len);
                out_char((uint8_t)',');
            }
            out_char((uint8_t)'"');
            out_u32(e->id);
            out_char((uint8_t)'"');
            out_char((uint8_t)',');
            if (e->username_len == 0u) {
                out_csv_lit("N/A");
            } else {
                out_csv_field(e->username, e->username_len);
            }
            out_char((uint8_t)',');
            out_csv_lit(e->entry_type == OF_ENTRY_MAC ? "Macintosh" : "Windows");
            if (verbose) {
                out_char((uint8_t)',');
                out_char((uint8_t)'"');
                out_u32(e->num_locks);
                out_char((uint8_t)'"');
                out_char((uint8_t)',');
                out_char((uint8_t)'"');
                format_open_mode_label(e->open_mode);
                out_char((uint8_t)'"');
            }
            out_char((uint8_t)',');
            out_csv_field(e->path, e->path_len);
            out_char((uint8_t)'\n');
            emitted++;
        }
    } else if (fmt == OPENFILES_FMT_LIST) {
        for (i = 0; i < OF_MAX_ENTRIES; i++) {
            const struct of_entry *e = &g_entries[i];
            if (!e->in_use) {
                continue;
            }
            if (emitted > 0u) {
                out_char((uint8_t)'\n');
            }
            if (verbose) {
                out_lit("Hostname: ");
                out_bytes(e->hostname, e->hostname_len);
                out_char((uint8_t)'\n');
            }
            out_lit("ID: ");
            out_u32(e->id);
            out_char((uint8_t)'\n');
            out_lit("Accessed By: ");
            if (e->username_len == 0u) {
                out_lit("N/A");
            } else {
                out_bytes(e->username, e->username_len);
            }
            out_char((uint8_t)'\n');
            out_lit("Type: ");
            out_lit(e->entry_type == OF_ENTRY_MAC ? "Macintosh" : "Windows");
            out_char((uint8_t)'\n');
            if (verbose) {
                out_lit("Locks: ");
                out_u32(e->num_locks);
                out_char((uint8_t)'\n');
                out_lit("Open Mode: ");
                format_open_mode_label(e->open_mode);
                out_char((uint8_t)'\n');
            }
            out_lit("Open File: ");
            out_bytes(e->path, e->path_len);
            out_char((uint8_t)'\n');
            emitted++;
        }
    }

    return g_output_len;
}

WASM_EXPORT uint32_t openfiles_stat_added(void) { return g_stat_added; }
WASM_EXPORT uint32_t openfiles_stat_active(void) { return g_stat_active; }
WASM_EXPORT uint32_t openfiles_stat_disconnected(void) { return g_stat_disconnected; }
WASM_EXPORT uint32_t openfiles_stat_pipes_skipped(void) { return g_stat_pipes_skipped; }
WASM_EXPORT uint32_t openfiles_stat_mac(void) { return g_stat_mac_entries; }
WASM_EXPORT uint32_t openfiles_stat_win(void) { return g_stat_win_entries; }
