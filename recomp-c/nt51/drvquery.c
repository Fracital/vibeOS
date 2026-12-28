/*
 * Standalone freestanding C -> WASM port of Windows NT 5.1 driverquery.exe
 * option parser, driver classifier, PE section accounting, and table/list/csv
 * formatting engine.
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/driverquery/driverquery.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/driverquery/driverquery.cpp
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/driverquery/driverquery.rc
 */

#include <stdint.h>

#ifdef __wasm__
#define DQ_EXPORT __attribute__((used, visibility("default")))
#else
#define DQ_EXPORT
#endif

/* Option indices from driverquery.h */
#define OI_HELP     0u
#define OI_SERVER   1u
#define OI_USERNAME 2u
#define OI_PASSWORD 3u
#define OI_FORMAT   4u
#define OI_HEADER   5u
#define OI_VERBOSE  6u
#define OI_SIGNED   7u
#define MAX_OPTIONS 8u

/* Option bit flags mirroring OI_* */
#define DQ_OPT_HELP     (1u << OI_HELP)
#define DQ_OPT_SERVER   (1u << OI_SERVER)
#define DQ_OPT_USERNAME (1u << OI_USERNAME)
#define DQ_OPT_PASSWORD (1u << OI_PASSWORD)
#define DQ_OPT_FORMAT   (1u << OI_FORMAT)
#define DQ_OPT_HEADER   (1u << OI_HEADER)
#define DQ_OPT_VERBOSE  (1u << OI_VERBOSE)
#define DQ_OPT_SIGNED   (1u << OI_SIGNED)

/* Output formats matching SR_FORMAT_* in ProcessCompSysEnum (driverquery.cpp) */
#define SR_FORMAT_TABLE 0u
#define SR_FORMAT_LIST  1u
#define SR_FORMAT_CSV   2u

/* Column counts from driverquery.h */
#define MAX_COLUMNS        16u
#define MAX_SIGNED_COLUMNS 4u

/* Column flags matching FormHeader / FormSignedHeader (driverquery.cpp) */
#define SR_TYPE_STRING 0x0001u
#define SR_HIDECOLUMN  0x0100u

/* Exit codes from driverquery.h */
#define DQ_SUCCESS              0u
#define DQ_FAILURE              1u
#define DQ_EXIT_FAILURE_FORMAT  2u
#define DQ_EXIT_SUCCESSFUL      3u
#define DQ_EXIT_FAILURE_RESULTS 4u
#define DQ_EXIT_FAILURE_MALLOC  5u

/* System type / WMI error constants from driverquery.h */
#define DQ_ERROR_WMI_VALUES        1u
#define DQ_SYSTEM_64_BIT           2u
#define DQ_SYSTEM_32_BIT           3u
#define DQ_ERROR_RETREIVE_REGISTRY 4u
#define DQ_ERROR_WMI_CONNECT       5u
#define DQ_ERROR_GET               6u

/* Validation error codes mirroring ProcessOptions (driverquery.cpp) */
#define DQ_ERR_OK                  0u
#define DQ_ERR_SYNTAX              1u /* IDS_INVALID_SYNTAX */
#define DQ_ERR_USERNAME_NOMACHINE  2u /* IDS_ERROR_USERNAME_BUT_NOMACHINE */
#define DQ_ERR_PASSWORD_NOUSERNAME 3u /* IDS_ERROR_PASSWORD_BUT_NOUSERNAME */
#define DQ_ERR_INVALID_SERVER      4u /* IDS_INVALID_SERVER */
#define DQ_ERR_INVALID_USER        5u /* IDS_INVALID_USER */
#define DQ_ERR_INVALID_FORMAT      6u /* IDS_ERROR_INVALID_FORMAT */
#define DQ_ERR_NO_HEADERS_LIST     7u /* IDS_NO_HEADERS */
#define DQ_ERR_VERBOSE_WITH_SIGNED 8u /* IDS_INVALID_SIGNED_SYNTAX */

/* PE section characteristics used in GetApiInfo (driverquery.cpp) */
#define DQ_IMAGE_SCN_MEM_EXECUTE 0x20000000u
#define DQ_IMAGE_SCN_MEM_WRITE   0x80000000u

/* Driver type classification IDs */
#define DQ_TYPE_UNKNOWN     0u
#define DQ_TYPE_KERNEL      1u
#define DQ_TYPE_FILESYSTEM  2u
#define DQ_TYPE_RECOGNIZER  3u
#define DQ_TYPE_ADAPTER     4u
#define DQ_TYPE_OWN_PROC    5u
#define DQ_TYPE_SHARE_PROC  6u

/* Driver state classification IDs */
#define DQ_STATE_UNKNOWN  0u
#define DQ_STATE_STOPPED  1u
#define DQ_STATE_RUNNING  2u
#define DQ_STATE_PAUSED   3u
#define DQ_STATE_STARTING 4u
#define DQ_STATE_STOPPING 5u

/* Driver start mode classification IDs */
#define DQ_START_UNKNOWN  0u
#define DQ_START_BOOT     1u
#define DQ_START_SYSTEM   2u
#define DQ_START_AUTO     3u
#define DQ_START_MANUAL   4u
#define DQ_START_DISABLED 5u

/* Language IDs checked by GetSupportedUserLocale (driverquery.cpp:2707) */
#define DQ_LANG_ARABIC  0x01u
#define DQ_LANG_HEBREW  0x0Du
#define DQ_LANG_THAI    0x1Eu
#define DQ_LANG_FARSI   0x29u
#define DQ_LANG_HINDI   0x39u
#define DQ_LANG_TAMIL   0x49u
#define DQ_LCID_ENGLISH 0x0409u

/* MODULE_DATA field indices for dq_mod_get_stat */
#define DQ_MOD_CODE   0u
#define DQ_MOD_DATA   1u
#define DQ_MOD_BSS    2u
#define DQ_MOD_PAGED  3u
#define DQ_MOD_INIT   4u
#define DQ_MOD_IMPORT 5u
#define DQ_MOD_EXPORT 6u
#define DQ_MOD_RSRC   7u

/* Aggregate stats field indices for dq_stats_get */
#define DQ_STAT_TOTAL   0u
#define DQ_STAT_KERNEL  1u
#define DQ_STAT_FS      2u
#define DQ_STAT_RUNNING 3u
#define DQ_STAT_STOPPED 4u
#define DQ_STAT_CODE    5u
#define DQ_STAT_PAGED   6u
#define DQ_STAT_BSS     7u
#define DQ_STAT_INIT    8u

#define DQ_INPUT_CAP   1024u
#define DQ_OUTPUT_CAP  4096u
#define DQ_FIELD_CAP   128u
#define DQ_MAX_TOKENS  32u

/* Static linear-memory buffers (keeps wasm stack frames well under 64 KiB) */
static uint8_t g_input[DQ_INPUT_CAP];
static uint8_t g_output[DQ_OUTPUT_CAP];
static uint8_t g_server[DQ_FIELD_CAP];
static uint8_t g_user[DQ_FIELD_CAP];
static uint8_t g_password[DQ_FIELD_CAP];
static uint8_t g_entry_name[DQ_FIELD_CAP];
static uint8_t g_entry_disp[DQ_FIELD_CAP];
static uint8_t g_entry_date[DQ_FIELD_CAP];
static uint8_t g_entry_path[DQ_FIELD_CAP];

static uint32_t g_tok_off[DQ_MAX_TOKENS];
static uint32_t g_tok_len[DQ_MAX_TOKENS];

/* Parsed option state */
static uint32_t g_opt_flags = 0u;
static uint32_t g_format = SR_FORMAT_TABLE;
static uint32_t g_error = DQ_ERR_OK;
static uint32_t g_need_password = 0u;
static uint32_t g_server_len = 0u;
static uint32_t g_user_len = 0u;
static uint32_t g_password_len = 0u;

/* MODULE_DATA mirror from driverquery.h */
static uint32_t g_mod_code = 0u;
static uint32_t g_mod_data = 0u;
static uint32_t g_mod_bss = 0u;
static uint32_t g_mod_paged = 0u;
static uint32_t g_mod_init = 0u;
static uint32_t g_mod_import = 0u;
static uint32_t g_mod_export = 0u;
static uint32_t g_mod_rsrc = 0u;

/* Aggregate driver stats */
static uint32_t g_stat_total = 0u;
static uint32_t g_stat_kernel = 0u;
static uint32_t g_stat_fs = 0u;
static uint32_t g_stat_running = 0u;
static uint32_t g_stat_stopped = 0u;
static uint32_t g_stat_code = 0u;
static uint32_t g_stat_paged = 0u;
static uint32_t g_stat_bss = 0u;
static uint32_t g_stat_init = 0u;

/* Column widths from driverquery.rc IDS_COL_*_SIZE */
static const uint32_t g_col_widths[MAX_COLUMNS] = {
    9u,  /* COL0:  HostName     */
    12u, /* COL1:  Module Name  */
    22u, /* COL2:  Display Name */
    22u, /* COL3:  Description  */
    13u, /* COL4:  Driver Type  */
    10u, /* COL5:  Start Mode   */
    10u, /* COL6:  State        */
    10u, /* COL7:  Status       */
    11u, /* COL8:  Accept Stop  */
    12u, /* COL9:  Accept Pause */
    10u, /* COL10: Paged Pool   */
    10u, /* COL11: Code(bytes)  */
    6u,  /* COL12: BSS(bytes)   */
    22u, /* COL13: Link Date    */
    48u, /* COL14: Path         */
    10u  /* COL15: Init(bytes)  */
};

/* Column titles from driverquery.rc IDS_COL_* */
static const char *const g_col_names[MAX_COLUMNS] = {
    "HostName",
    "Module Name",
    "Display Name",
    "Description",
    "Driver Type",
    "Start Mode",
    "State",
    "Status",
    "Accept Stop",
    "Accept Pause",
    "Paged Pool(bytes)",
    "Code(bytes)",
    "BSS(bytes)",
    "Link Date",
    "Path",
    "Init(bytes)"
};

/* Signed column widths and titles from driverquery.rc / FormSignedHeader */
static const uint32_t g_signed_col_widths[MAX_SIGNED_COLUMNS] = {
    30u, /* COL0: DeviceName   */
    13u, /* COL1: InfName      */
    8u,  /* COL2: IsSigned     */
    20u  /* COL3: Manufacturer */
};

static const char *const g_signed_col_names[MAX_SIGNED_COLUMNS] = {
    "DeviceName",
    "InfName",
    "IsSigned",
    "Manufacturer"
};

/* Byte helpers (avoid compiler-emitted memset/memcpy calls) */
static void dq_zero_buf(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint8_t dq_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t dq_cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t dq_eq_ci_buf_cstr(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (i < len && lit[i] != '\0') {
        if (dq_lower(buf[i]) != dq_lower((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len && lit[i] == '\0') ? 1u : 0u;
}

static uint32_t dq_prefix_ci_buf_cstr(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len || dq_lower(buf[i]) != dq_lower((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

static uint32_t dq_contains_ci_buf_cstr(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t lit_len = dq_cstr_len(lit);
    uint32_t i;
    if (lit_len == 0u || lit_len > len) {
        return 0u;
    }
    for (i = 0u; i + lit_len <= len; i++) {
        uint32_t j = 0u;
        while (j < lit_len && dq_lower(buf[i + j]) == dq_lower((uint8_t)lit[j])) {
            j++;
        }
        if (j == lit_len) {
            return 1u;
        }
    }
    return 0u;
}

static uint32_t dq_out_char(uint32_t pos, uint8_t c) {
    if (pos + 1u < DQ_OUTPUT_CAP) {
        g_output[pos] = c;
        return pos + 1u;
    }
    return pos;
}

static uint32_t dq_out_cstr(uint32_t pos, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && pos + 1u < DQ_OUTPUT_CAP) {
        g_output[pos++] = (uint8_t)s[i++];
    }
    return pos;
}

static uint32_t dq_out_buf(uint32_t pos, const uint8_t *buf, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len && pos + 1u < DQ_OUTPUT_CAP; i++) {
        g_output[pos++] = buf[i];
    }
    return pos;
}

static uint32_t dq_out_pad(uint32_t pos, const uint8_t *buf, uint32_t len, uint32_t width) {
    uint32_t i;
    uint32_t written = 0u;
    for (i = 0u; i < len && i < width; i++) {
        pos = dq_out_char(pos, buf[i]);
        written++;
    }
    while (written < width) {
        pos = dq_out_char(pos, (uint8_t)' ');
        written++;
    }
    return pos;
}

static uint32_t dq_out_pad_cstr(uint32_t pos, const char *s, uint32_t width) {
    return dq_out_pad(pos, (const uint8_t *)s, dq_cstr_len(s), width);
}

static uint32_t dq_out_repeat(uint32_t pos, uint8_t c, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        pos = dq_out_char(pos, c);
    }
    return pos;
}

static uint32_t dq_out_u32(uint32_t pos, uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (val == 0u) {
        return dq_out_char(pos, (uint8_t)'0');
    }
    while (val > 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    while (n > 0u) {
        n--;
        pos = dq_out_char(pos, tmp[n]);
    }
    return pos;
}

static uint32_t dq_u32_to_buf(uint8_t *dst, uint32_t cap, uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    uint32_t i = 0u;
    if (cap == 0u) {
        return 0u;
    }
    if (val == 0u) {
        dst[0] = (uint8_t)'0';
        return 1u;
    }
    while (val > 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    while (n > 0u && i < cap) {
        n--;
        dst[i++] = tmp[n];
    }
    return i;
}

static uint32_t dq_out_csv_buf(uint32_t pos, const uint8_t *buf, uint32_t len) {
    uint32_t i;
    pos = dq_out_char(pos, (uint8_t)'"');
    for (i = 0u; i < len; i++) {
        if (buf[i] == (uint8_t)'"') {
            pos = dq_out_char(pos, (uint8_t)'"');
        }
        pos = dq_out_char(pos, buf[i]);
    }
    pos = dq_out_char(pos, (uint8_t)'"');
    return pos;
}

static uint32_t dq_out_csv_cstr(uint32_t pos, const char *s) {
    return dq_out_csv_buf(pos, (const uint8_t *)s, dq_cstr_len(s));
}

static void dq_store_field(uint8_t *dst, uint32_t *out_len, const uint8_t *src, uint32_t len) {
    uint32_t i;
    uint32_t n = (len < (DQ_FIELD_CAP - 1u)) ? len : (DQ_FIELD_CAP - 1u);
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
    dst[n] = 0u;
    if (out_len != 0) {
        *out_len = n;
    }
}

static uint32_t dq_copy_field_to_out(const uint8_t *src, uint32_t len) {
    uint32_t pos = dq_out_buf(0u, src, len);
    g_output[pos] = 0u;
    return pos;
}

static uint32_t dq_is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' || c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t dq_is_switch_prefix(uint8_t c) {
    return (c == (uint8_t)'/' || c == (uint8_t)'-') ? 1u : 0u;
}

/* Strip leading "\\\\" (if not "\\\\\\") matching driverquery.cpp:1671-1678 */
static void dq_normalize_server(const uint8_t *src, uint32_t len) {
    uint32_t off = 0u;
    if (len >= 2u && src[0] == (uint8_t)'\\' && src[1] == (uint8_t)'\\') {
        if (!(len >= 3u && src[2] == (uint8_t)'\\')) {
            off = 2u;
        }
    }
    dq_store_field(g_server, &g_server_len, src + off, len - off);
}

/* Local system check matching IsLocalSystem() semantics in driverquery.cpp */
static uint32_t dq_check_local_buf(const uint8_t *buf, uint32_t len) {
    if (len == 0u) {
        return 1u;
    }
    if (dq_eq_ci_buf_cstr(buf, len, ".")) {
        return 1u;
    }
    if (dq_eq_ci_buf_cstr(buf, len, "localhost")) {
        return 1u;
    }
    if (dq_eq_ci_buf_cstr(buf, len, "127.0.0.1")) {
        return 1u;
    }
    return 0u;
}

/* Tokenize command line in g_input respecting double quotes */
static uint32_t dq_tokenize(uint32_t len) {
    uint32_t i = 0u;
    uint32_t count = 0u;
    if (len > DQ_INPUT_CAP) {
        len = DQ_INPUT_CAP;
    }
    while (i < len && count < DQ_MAX_TOKENS) {
        while (i < len && dq_is_space(g_input[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }
        if (g_input[i] == (uint8_t)'"') {
            i++;
            g_tok_off[count] = i;
            while (i < len && g_input[i] != (uint8_t)'"') {
                i++;
            }
            g_tok_len[count] = i - g_tok_off[count];
            if (i < len && g_input[i] == (uint8_t)'"') {
                i++;
            }
        } else {
            g_tok_off[count] = i;
            while (i < len && !dq_is_space(g_input[i])) {
                i++;
            }
            g_tok_len[count] = i - g_tok_off[count];
        }
        count++;
    }
    return count;
}

static uint32_t dq_parse_format_token(const uint8_t *buf, uint32_t len, uint32_t *out_fmt) {
    if (dq_eq_ci_buf_cstr(buf, len, "TABLE")) {
        *out_fmt = SR_FORMAT_TABLE;
        return 1u;
    }
    if (dq_eq_ci_buf_cstr(buf, len, "LIST")) {
        *out_fmt = SR_FORMAT_LIST;
        return 1u;
    }
    if (dq_eq_ci_buf_cstr(buf, len, "CSV")) {
        *out_fmt = SR_FORMAT_CSV;
        return 1u;
    }
    return 0u;
}

static const char *dq_type_name(uint32_t type_id) {
    switch (type_id) {
        case DQ_TYPE_KERNEL:     return "Kernel";
        case DQ_TYPE_FILESYSTEM: return "File System";
        case DQ_TYPE_RECOGNIZER: return "Recognizer";
        case DQ_TYPE_ADAPTER:    return "Adapter";
        case DQ_TYPE_OWN_PROC:   return "Own Process";
        case DQ_TYPE_SHARE_PROC: return "Share Process";
        default:                 return "N/A";
    }
}

static const char *dq_state_name(uint32_t state_id) {
    switch (state_id) {
        case DQ_STATE_STOPPED:  return "Stopped";
        case DQ_STATE_RUNNING:  return "Running";
        case DQ_STATE_PAUSED:   return "Paused";
        case DQ_STATE_STARTING: return "Start Pending";
        case DQ_STATE_STOPPING: return "Stop Pending";
        default:                return "N/A";
    }
}

static const char *dq_start_mode_name(uint32_t mode_id) {
    switch (mode_id) {
        case DQ_START_BOOT:     return "Boot";
        case DQ_START_SYSTEM:   return "System";
        case DQ_START_AUTO:     return "Auto";
        case DQ_START_MANUAL:   return "Manual";
        case DQ_START_DISABLED: return "Disabled";
        default:                return "N/A";
    }
}

static uint32_t dq_col_is_visible(uint32_t col_idx, uint32_t verbose) {
    if (col_idx >= MAX_COLUMNS) {
        return 0u;
    }
    if (col_idx == 0u) {
        /* COL0 HostName is always SR_HIDECOLUMN in FormHeader (driverquery.cpp:1726) */
        return 0u;
    }
    if (col_idx == 1u || col_idx == 2u || col_idx == 4u || col_idx == 13u) {
        /* Module Name, Display Name, Driver Type, Link Date are always shown */
        return 1u;
    }
    return verbose ? 1u : 0u;
}

static uint32_t dq_format_table_header(uint32_t verbose, uint32_t signed_mode) {
    uint32_t pos = 0u;
    uint32_t i;
    uint32_t first = 1u;
    if (signed_mode) {
        for (i = 0u; i < MAX_SIGNED_COLUMNS; i++) {
            if (!first) {
                pos = dq_out_char(pos, (uint8_t)' ');
            }
            pos = dq_out_pad_cstr(pos, g_signed_col_names[i], g_signed_col_widths[i]);
            first = 0u;
        }
        pos = dq_out_char(pos, (uint8_t)'\n');
        first = 1u;
        for (i = 0u; i < MAX_SIGNED_COLUMNS; i++) {
            if (!first) {
                pos = dq_out_char(pos, (uint8_t)' ');
            }
            pos = dq_out_repeat(pos, (uint8_t)'=', g_signed_col_widths[i]);
            first = 0u;
        }
        pos = dq_out_char(pos, (uint8_t)'\n');
    } else {
        for (i = 0u; i < MAX_COLUMNS; i++) {
            if (!dq_col_is_visible(i, verbose)) {
                continue;
            }
            if (!first) {
                pos = dq_out_char(pos, (uint8_t)' ');
            }
            pos = dq_out_pad_cstr(pos, g_col_names[i], g_col_widths[i]);
            first = 0u;
        }
        pos = dq_out_char(pos, (uint8_t)'\n');
        first = 1u;
        for (i = 0u; i < MAX_COLUMNS; i++) {
            if (!dq_col_is_visible(i, verbose)) {
                continue;
            }
            if (!first) {
                pos = dq_out_char(pos, (uint8_t)' ');
            }
            pos = dq_out_repeat(pos, (uint8_t)'=', g_col_widths[i]);
            first = 0u;
        }
        pos = dq_out_char(pos, (uint8_t)'\n');
    }
    g_output[pos] = 0u;
    return pos;
}

static uint32_t dq_format_csv_header(uint32_t verbose, uint32_t signed_mode) {
    uint32_t pos = 0u;
    uint32_t i;
    uint32_t first = 1u;
    if (signed_mode) {
        for (i = 0u; i < MAX_SIGNED_COLUMNS; i++) {
            if (!first) {
                pos = dq_out_char(pos, (uint8_t)',');
            }
            pos = dq_out_csv_cstr(pos, g_signed_col_names[i]);
            first = 0u;
        }
        pos = dq_out_char(pos, (uint8_t)'\n');
    } else {
        for (i = 0u; i < MAX_COLUMNS; i++) {
            if (!dq_col_is_visible(i, verbose)) {
                continue;
            }
            if (!first) {
                pos = dq_out_char(pos, (uint8_t)',');
            }
            pos = dq_out_csv_cstr(pos, g_col_names[i]);
            first = 0u;
        }
        pos = dq_out_char(pos, (uint8_t)'\n');
    }
    g_output[pos] = 0u;
    return pos;
}

/* ---- Exported API ---- */

DQ_EXPORT uint8_t *dq_get_input_ptr(void) {
    return g_input;
}

DQ_EXPORT uint32_t dq_get_input_cap(void) {
    return DQ_INPUT_CAP;
}

DQ_EXPORT uint8_t *dq_get_output_ptr(void) {
    return g_output;
}

DQ_EXPORT uint32_t dq_get_output_cap(void) {
    return DQ_OUTPUT_CAP;
}

DQ_EXPORT void dq_reset(void) {
    dq_zero_buf(g_server, DQ_FIELD_CAP);
    dq_zero_buf(g_user, DQ_FIELD_CAP);
    dq_zero_buf(g_password, DQ_FIELD_CAP);
    dq_zero_buf(g_output, DQ_OUTPUT_CAP);
    g_opt_flags = 0u;
    g_format = SR_FORMAT_TABLE;
    g_error = DQ_ERR_OK;
    g_need_password = 0u;
    g_server_len = 0u;
    g_user_len = 0u;
    g_password_len = 0u;
}

/*
 * Parse command line stored in g_input[0..len).
 * Includes optional program name token (argv[0]) if first token does not start
 * with '/' or '-'.
 * Returns DQ_ERR_OK (0) on valid options, or DQ_ERR_* error code matching
 * ProcessOptions() in driverquery.cpp:1502-1702.
 */
DQ_EXPORT uint32_t dq_parse_cmdline(uint32_t len) {
    uint32_t argc;
    uint32_t i = 0u;

    dq_reset();
    /* Default password sentinel "*" matching driverquery.cpp:1512 */
    g_password[0] = (uint8_t)'*';
    g_password[1] = 0u;
    g_password_len = 1u;

    argc = dq_tokenize(len);
    if (argc > 0u) {
        const uint8_t *t0 = g_input + g_tok_off[0];
        if (g_tok_len[0] == 0u || !dq_is_switch_prefix(t0[0])) {
            /* Skip argv[0] program name */
            i = 1u;
        }
    }

    while (i < argc) {
        const uint8_t *tok = g_input + g_tok_off[i];
        uint32_t tlen = g_tok_len[i];
        const uint8_t *sw;
        uint32_t swlen;

        if (tlen < 2u || !dq_is_switch_prefix(tok[0])) {
            g_error = DQ_ERR_SYNTAX;
            return g_error;
        }
        sw = tok + 1u;
        swlen = tlen - 1u;

        if (dq_eq_ci_buf_cstr(sw, swlen, "?")) {
            if (g_opt_flags & DQ_OPT_HELP) {
                g_error = DQ_ERR_SYNTAX;
                return g_error;
            }
            g_opt_flags |= DQ_OPT_HELP;
        } else if (dq_eq_ci_buf_cstr(sw, swlen, "s")) {
            if ((g_opt_flags & DQ_OPT_SERVER) || (i + 1u >= argc)) {
                g_error = DQ_ERR_SYNTAX;
                return g_error;
            }
            g_opt_flags |= DQ_OPT_SERVER;
            i++;
            dq_normalize_server(g_input + g_tok_off[i], g_tok_len[i]);
        } else if (dq_eq_ci_buf_cstr(sw, swlen, "u")) {
            if ((g_opt_flags & DQ_OPT_USERNAME) || (i + 1u >= argc)) {
                g_error = DQ_ERR_SYNTAX;
                return g_error;
            }
            g_opt_flags |= DQ_OPT_USERNAME;
            i++;
            dq_store_field(g_user, &g_user_len, g_input + g_tok_off[i], g_tok_len[i]);
        } else if (dq_eq_ci_buf_cstr(sw, swlen, "p")) {
            if (g_opt_flags & DQ_OPT_PASSWORD) {
                g_error = DQ_ERR_SYNTAX;
                return g_error;
            }
            g_opt_flags |= DQ_OPT_PASSWORD;
            /* CP_VALUE_OPTIONAL: consume next token if it does not begin with a switch */
            if (i + 1u < argc) {
                const uint8_t *nxt = g_input + g_tok_off[i + 1u];
                uint32_t nlen = g_tok_len[i + 1u];
                if (nlen == 0u || !dq_is_switch_prefix(nxt[0])) {
                    i++;
                    dq_store_field(g_password, &g_password_len, nxt, nlen);
                }
            }
        } else if (dq_eq_ci_buf_cstr(sw, swlen, "fo")) {
            uint32_t fmt = SR_FORMAT_TABLE;
            if ((g_opt_flags & DQ_OPT_FORMAT) || (i + 1u >= argc)) {
                g_error = DQ_ERR_SYNTAX;
                return g_error;
            }
            g_opt_flags |= DQ_OPT_FORMAT;
            i++;
            if (!dq_parse_format_token(g_input + g_tok_off[i], g_tok_len[i], &fmt)) {
                g_error = DQ_ERR_INVALID_FORMAT;
                return g_error;
            }
            g_format = fmt;
        } else if (dq_eq_ci_buf_cstr(sw, swlen, "nh")) {
            if (g_opt_flags & DQ_OPT_HEADER) {
                g_error = DQ_ERR_SYNTAX;
                return g_error;
            }
            g_opt_flags |= DQ_OPT_HEADER;
        } else if (dq_eq_ci_buf_cstr(sw, swlen, "v")) {
            if (g_opt_flags & DQ_OPT_VERBOSE) {
                g_error = DQ_ERR_SYNTAX;
                return g_error;
            }
            g_opt_flags |= DQ_OPT_VERBOSE;
        } else if (dq_eq_ci_buf_cstr(sw, swlen, "si")) {
            if (g_opt_flags & DQ_OPT_SIGNED) {
                g_error = DQ_ERR_SYNTAX;
                return g_error;
            }
            g_opt_flags |= DQ_OPT_SIGNED;
        } else {
            g_error = DQ_ERR_SYNTAX;
            return g_error;
        }
        i++;
    }

    /* Validate option combinations matching driverquery.cpp:1615-1670 */
    if ((g_opt_flags & DQ_OPT_HELP) && (g_opt_flags != DQ_OPT_HELP)) {
        g_error = DQ_ERR_SYNTAX;
        return g_error;
    }
    if (!(g_opt_flags & DQ_OPT_SERVER) && (g_opt_flags & DQ_OPT_USERNAME)) {
        g_error = DQ_ERR_USERNAME_NOMACHINE;
        return g_error;
    }
    if (!(g_opt_flags & DQ_OPT_USERNAME) && (g_opt_flags & DQ_OPT_PASSWORD)) {
        g_error = DQ_ERR_PASSWORD_NOUSERNAME;
        return g_error;
    }
    if ((g_opt_flags & DQ_OPT_SERVER) && g_server_len == 0u) {
        g_error = DQ_ERR_INVALID_SERVER;
        return g_error;
    }
    if ((g_opt_flags & DQ_OPT_USERNAME) && g_user_len == 0u) {
        g_error = DQ_ERR_INVALID_USER;
        return g_error;
    }
    if ((g_opt_flags & DQ_OPT_FORMAT) && g_format == SR_FORMAT_LIST && (g_opt_flags & DQ_OPT_HEADER)) {
        g_error = DQ_ERR_NO_HEADERS_LIST;
        return g_error;
    }
    if ((g_opt_flags & DQ_OPT_SIGNED) && (g_opt_flags & DQ_OPT_VERBOSE)) {
        g_error = DQ_ERR_VERBOSE_WITH_SIGNED;
        return g_error;
    }

    /* Password prompt decision matching driverquery.cpp:1680-1700 */
    if (!dq_check_local_buf(g_server, g_server_len)) {
        if ((g_opt_flags & DQ_OPT_PASSWORD) && g_password_len == 1u && g_password[0] == (uint8_t)'*') {
            g_need_password = 1u;
        } else if (!(g_opt_flags & DQ_OPT_PASSWORD) &&
                   ((g_opt_flags & DQ_OPT_SERVER) || (g_opt_flags & DQ_OPT_USERNAME))) {
            g_need_password = 1u;
            g_password[0] = 0u;
            g_password_len = 0u;
        }
    }

    g_error = DQ_ERR_OK;
    return DQ_ERR_OK;
}

DQ_EXPORT uint32_t dq_get_opt_flags(void) {
    return g_opt_flags;
}

DQ_EXPORT uint32_t dq_get_format(void) {
    return g_format;
}

DQ_EXPORT uint32_t dq_get_error(void) {
    return g_error;
}

DQ_EXPORT uint32_t dq_get_need_password(void) {
    return g_need_password;
}

DQ_EXPORT uint32_t dq_get_server_len(void) {
    return g_server_len;
}

DQ_EXPORT uint32_t dq_get_user_len(void) {
    return g_user_len;
}

DQ_EXPORT uint32_t dq_copy_server(void) {
    return dq_copy_field_to_out(g_server, g_server_len);
}

DQ_EXPORT uint32_t dq_copy_user(void) {
    return dq_copy_field_to_out(g_user, g_user_len);
}

DQ_EXPORT uint32_t dq_is_local_system(void) {
    return dq_check_local_buf(g_server, g_server_len);
}

/*
 * Classify a WMI ServiceType string in g_input[0..len) into DQ_TYPE_*.
 * Matches ProcessCompSysEnum handling of Win32_SystemDriver.ServiceType.
 */
DQ_EXPORT uint32_t dq_classify_driver_type(uint32_t len) {
    if (len > DQ_INPUT_CAP) {
        len = DQ_INPUT_CAP;
    }
    if (dq_contains_ci_buf_cstr(g_input, len, "File System") ||
        dq_contains_ci_buf_cstr(g_input, len, "FileSystem")) {
        return DQ_TYPE_FILESYSTEM;
    }
    if (dq_contains_ci_buf_cstr(g_input, len, "Kernel")) {
        return DQ_TYPE_KERNEL;
    }
    if (dq_contains_ci_buf_cstr(g_input, len, "Recognizer")) {
        return DQ_TYPE_RECOGNIZER;
    }
    if (dq_contains_ci_buf_cstr(g_input, len, "Adapter")) {
        return DQ_TYPE_ADAPTER;
    }
    if (dq_contains_ci_buf_cstr(g_input, len, "Own Process")) {
        return DQ_TYPE_OWN_PROC;
    }
    if (dq_contains_ci_buf_cstr(g_input, len, "Share Process")) {
        return DQ_TYPE_SHARE_PROC;
    }
    return DQ_TYPE_UNKNOWN;
}

/*
 * Strip trailing "Driver" tag (IDS_DRIVER_TAG) matching driverquery.cpp:891-897.
 * Reads g_input[0..len), writes stripped + trimmed string to g_output.
 */
DQ_EXPORT uint32_t dq_strip_driver_tag(uint32_t len) {
    uint32_t n = (len > DQ_INPUT_CAP) ? DQ_INPUT_CAP : len;
    if (n >= 6u && dq_eq_ci_buf_cstr(g_input + n - 6u, 6u, "Driver")) {
        n -= 6u;
        while (n > 0u && dq_is_space(g_input[n - 1u])) {
            n--;
        }
    }
    return dq_copy_field_to_out(g_input, n);
}

/* Classify a driver state string in g_input[0..len) into DQ_STATE_*. */
DQ_EXPORT uint32_t dq_classify_driver_state(uint32_t len) {
    if (len > DQ_INPUT_CAP) {
        len = DQ_INPUT_CAP;
    }
    if (dq_eq_ci_buf_cstr(g_input, len, "Running")) {
        return DQ_STATE_RUNNING;
    }
    if (dq_eq_ci_buf_cstr(g_input, len, "Stopped")) {
        return DQ_STATE_STOPPED;
    }
    if (dq_eq_ci_buf_cstr(g_input, len, "Paused")) {
        return DQ_STATE_PAUSED;
    }
    if (dq_prefix_ci_buf_cstr(g_input, len, "Start")) {
        return DQ_STATE_STARTING;
    }
    if (dq_prefix_ci_buf_cstr(g_input, len, "Stop")) {
        return DQ_STATE_STOPPING;
    }
    return DQ_STATE_UNKNOWN;
}

/* Classify a driver start mode string in g_input[0..len) into DQ_START_*. */
DQ_EXPORT uint32_t dq_classify_start_mode(uint32_t len) {
    if (len > DQ_INPUT_CAP) {
        len = DQ_INPUT_CAP;
    }
    if (dq_eq_ci_buf_cstr(g_input, len, "Boot")) {
        return DQ_START_BOOT;
    }
    if (dq_eq_ci_buf_cstr(g_input, len, "System")) {
        return DQ_START_SYSTEM;
    }
    if (dq_eq_ci_buf_cstr(g_input, len, "Auto")) {
        return DQ_START_AUTO;
    }
    if (dq_eq_ci_buf_cstr(g_input, len, "Manual")) {
        return DQ_START_MANUAL;
    }
    if (dq_eq_ci_buf_cstr(g_input, len, "Disabled")) {
        return DQ_START_DISABLED;
    }
    return DQ_START_UNKNOWN;
}

/* Format boolean value as "TRUE" / "FALSE" (TRUE_VALUE/FALSE_VALUE, driverquery.h) */
DQ_EXPORT uint32_t dq_format_bool_str(uint32_t val) {
    const char *s = val ? "TRUE" : "FALSE";
    uint32_t pos = dq_out_cstr(0u, s);
    g_output[pos] = 0u;
    return pos;
}

/*
 * Check whether an LCID is supported by driverquery.exe without fallback to
 * English (0x0409), matching GetSupportedUserLocale() in driverquery.cpp:2697-2718.
 */
DQ_EXPORT uint32_t dq_get_supported_lcid(uint32_t lcid) {
    uint32_t primary = lcid & 0x3FFu;
    if (primary == DQ_LANG_ARABIC || primary == DQ_LANG_HEBREW ||
        primary == DQ_LANG_THAI   || primary == DQ_LANG_HINDI  ||
        primary == DQ_LANG_TAMIL  || primary == DQ_LANG_FARSI) {
        return DQ_LCID_ENGLISH;
    }
    return lcid;
}

/* PE section accounting mirroring MODULE_DATA and GetApiInfo (driverquery.cpp:1381-1425) */
DQ_EXPORT void dq_mod_reset(void) {
    g_mod_code = 0u;
    g_mod_data = 0u;
    g_mod_bss = 0u;
    g_mod_paged = 0u;
    g_mod_init = 0u;
    g_mod_import = 0u;
    g_mod_export = 0u;
    g_mod_rsrc = 0u;
}

/*
 * Add one PE section to g_mod_* using section name in g_input[0..name_len).
 * Matches exact precedence and assignment semantics of GetApiInfo():
 *   PAGE -> +=, INIT -> +=, .bss -> =, .edata -> =, .idata -> =, .rsrc -> =,
 *   IMAGE_SCN_MEM_EXECUTE -> code +=, else -> data +=.
 */
DQ_EXPORT uint32_t dq_mod_add_section(
    uint32_t name_len,
    uint32_t virtual_size,
    uint32_t raw_size,
    uint32_t section_alignment,
    uint32_t characteristics
) {
    uint32_t sz = (virtual_size != 0u) ? virtual_size : raw_size;
    if (name_len > DQ_INPUT_CAP) {
        name_len = DQ_INPUT_CAP;
    }
    if (section_alignment > 1u && (section_alignment & (section_alignment - 1u)) == 0u) {
        sz = (sz + section_alignment - 1u) & ~(section_alignment - 1u);
    }

    if (dq_prefix_ci_buf_cstr(g_input, name_len, "PAGE")) {
        g_mod_paged += sz;
    } else if (dq_eq_ci_buf_cstr(g_input, name_len, "INIT")) {
        g_mod_init += sz;
    } else if (dq_eq_ci_buf_cstr(g_input, name_len, ".bss")) {
        g_mod_bss = sz;
    } else if (dq_eq_ci_buf_cstr(g_input, name_len, ".edata")) {
        g_mod_export = sz;
    } else if (dq_eq_ci_buf_cstr(g_input, name_len, ".idata")) {
        g_mod_import = sz;
    } else if (dq_eq_ci_buf_cstr(g_input, name_len, ".rsrc")) {
        g_mod_rsrc = sz;
    } else if (characteristics & DQ_IMAGE_SCN_MEM_EXECUTE) {
        g_mod_code += sz;
    } else if (characteristics & DQ_IMAGE_SCN_MEM_WRITE) {
        g_mod_data += sz;
    } else {
        g_mod_data += sz;
    }
    return sz;
}

DQ_EXPORT uint32_t dq_mod_get_stat(uint32_t field) {
    switch (field) {
        case DQ_MOD_CODE:   return g_mod_code;
        case DQ_MOD_DATA:   return g_mod_data;
        case DQ_MOD_BSS:    return g_mod_bss;
        case DQ_MOD_PAGED:  return g_mod_paged;
        case DQ_MOD_INIT:   return g_mod_init;
        case DQ_MOD_IMPORT: return g_mod_import;
        case DQ_MOD_EXPORT: return g_mod_export;
        case DQ_MOD_RSRC:   return g_mod_rsrc;
        default:            return 0u;
    }
}

DQ_EXPORT uint32_t dq_mod_total_bytes(void) {
    return g_mod_code + g_mod_data + g_mod_bss + g_mod_paged +
           g_mod_init + g_mod_import + g_mod_export + g_mod_rsrc;
}

/* Column metadata matching FormHeader / FormSignedHeader */
DQ_EXPORT uint32_t dq_get_column_width(uint32_t col_idx, uint32_t signed_mode) {
    if (signed_mode) {
        return (col_idx < MAX_SIGNED_COLUMNS) ? g_signed_col_widths[col_idx] : 0u;
    }
    return (col_idx < MAX_COLUMNS) ? g_col_widths[col_idx] : 0u;
}

DQ_EXPORT uint32_t dq_get_column_flags(uint32_t col_idx, uint32_t signed_mode, uint32_t verbose) {
    if (signed_mode) {
        return (col_idx < MAX_SIGNED_COLUMNS) ? SR_TYPE_STRING : 0u;
    }
    if (col_idx >= MAX_COLUMNS) {
        return 0u;
    }
    return dq_col_is_visible(col_idx, verbose) ? SR_TYPE_STRING : (SR_TYPE_STRING | SR_HIDECOLUMN);
}

DQ_EXPORT uint32_t dq_get_column_name(uint32_t col_idx, uint32_t signed_mode) {
    const char *name;
    uint32_t pos;
    if (signed_mode) {
        if (col_idx >= MAX_SIGNED_COLUMNS) {
            g_output[0] = 0u;
            return 0u;
        }
        name = g_signed_col_names[col_idx];
    } else {
        if (col_idx >= MAX_COLUMNS) {
            g_output[0] = 0u;
            return 0u;
        }
        name = g_col_names[col_idx];
    }
    pos = dq_out_cstr(0u, name);
    g_output[pos] = 0u;
    return pos;
}

/* Set entry string fields from g_input[0..len) before calling dq_format_entry */
DQ_EXPORT void dq_set_entry_field(uint32_t field_id, uint32_t len) {
    uint32_t n = (len > DQ_INPUT_CAP) ? DQ_INPUT_CAP : len;
    switch (field_id) {
        case 0u: dq_store_field(g_entry_name, 0, g_input, n); break;
        case 1u: dq_store_field(g_entry_disp, 0, g_input, n); break;
        case 2u: dq_store_field(g_entry_date, 0, g_input, n); break;
        case 3u: dq_store_field(g_entry_path, 0, g_input, n); break;
        default: break;
    }
}

/* Format header row into g_output according to /FO, /NH, /V, /SI */
DQ_EXPORT uint32_t dq_format_header(uint32_t format, uint32_t no_header, uint32_t verbose, uint32_t signed_mode) {
    if (no_header || format == SR_FORMAT_LIST) {
        g_output[0] = 0u;
        return 0u;
    }
    if (format == SR_FORMAT_CSV) {
        return dq_format_csv_header(verbose, signed_mode);
    }
    return dq_format_table_header(verbose, signed_mode);
}

/* Format a driver entry row into g_output using the fields set via dq_set_entry_field */
DQ_EXPORT uint32_t dq_format_entry(
    uint32_t format,
    uint32_t verbose,
    uint32_t type_id,
    uint32_t state_id,
    uint32_t start_mode_id,
    uint32_t accept_stop,
    uint32_t accept_pause,
    uint32_t paged_bytes,
    uint32_t code_bytes,
    uint32_t bss_bytes,
    uint32_t init_bytes
) {
    uint8_t num_buf[12];
    uint32_t num_len;
    const char *tname = dq_type_name(type_id);
    const char *sname = dq_state_name(state_id);
    const char *mname = dq_start_mode_name(start_mode_id);
    const char *stop_s = accept_stop ? "TRUE" : "FALSE";
    const char *pause_s = accept_pause ? "TRUE" : "FALSE";
    uint32_t name_len = dq_cstr_len((const char *)g_entry_name);
    uint32_t disp_len = dq_cstr_len((const char *)g_entry_disp);
    uint32_t date_len = dq_cstr_len((const char *)g_entry_date);
    uint32_t path_len = dq_cstr_len((const char *)g_entry_path);
    uint32_t pos = 0u;

    if (format == SR_FORMAT_CSV) {
        pos = dq_out_csv_buf(pos, g_entry_name, name_len);
        pos = dq_out_char(pos, (uint8_t)',');
        pos = dq_out_csv_buf(pos, g_entry_disp, disp_len);
        if (verbose) {
            pos = dq_out_char(pos, (uint8_t)',');
            pos = dq_out_csv_buf(pos, g_entry_disp, disp_len);
        }
        pos = dq_out_char(pos, (uint8_t)',');
        pos = dq_out_csv_cstr(pos, tname);
        if (verbose) {
            pos = dq_out_char(pos, (uint8_t)',');
            pos = dq_out_csv_cstr(pos, mname);
            pos = dq_out_char(pos, (uint8_t)',');
            pos = dq_out_csv_cstr(pos, sname);
            pos = dq_out_char(pos, (uint8_t)',');
            pos = dq_out_csv_cstr(pos, "OK");
            pos = dq_out_char(pos, (uint8_t)',');
            pos = dq_out_csv_cstr(pos, stop_s);
            pos = dq_out_char(pos, (uint8_t)',');
            pos = dq_out_csv_cstr(pos, pause_s);
            pos = dq_out_char(pos, (uint8_t)',');
            num_len = dq_u32_to_buf(num_buf, 12u, paged_bytes);
            pos = dq_out_csv_buf(pos, num_buf, num_len);
            pos = dq_out_char(pos, (uint8_t)',');
            num_len = dq_u32_to_buf(num_buf, 12u, code_bytes);
            pos = dq_out_csv_buf(pos, num_buf, num_len);
            pos = dq_out_char(pos, (uint8_t)',');
            num_len = dq_u32_to_buf(num_buf, 12u, bss_bytes);
            pos = dq_out_csv_buf(pos, num_buf, num_len);
        }
        pos = dq_out_char(pos, (uint8_t)',');
        pos = dq_out_csv_buf(pos, g_entry_date, date_len);
        if (verbose) {
            pos = dq_out_char(pos, (uint8_t)',');
            pos = dq_out_csv_buf(pos, g_entry_path, path_len);
            pos = dq_out_char(pos, (uint8_t)',');
            num_len = dq_u32_to_buf(num_buf, 12u, init_bytes);
            pos = dq_out_csv_buf(pos, num_buf, num_len);
        }
        pos = dq_out_char(pos, (uint8_t)'\n');
    } else if (format == SR_FORMAT_LIST) {
        pos = dq_out_cstr(pos, "Module Name:  ");
        pos = dq_out_buf(pos, g_entry_name, name_len);
        pos = dq_out_cstr(pos, "\nDisplay Name: ");
        pos = dq_out_buf(pos, g_entry_disp, disp_len);
        if (verbose) {
            pos = dq_out_cstr(pos, "\nDescription:  ");
            pos = dq_out_buf(pos, g_entry_disp, disp_len);
        }
        pos = dq_out_cstr(pos, "\nDriver Type:  ");
        pos = dq_out_cstr(pos, tname);
        if (verbose) {
            pos = dq_out_cstr(pos, "\nStart Mode:   ");
            pos = dq_out_cstr(pos, mname);
            pos = dq_out_cstr(pos, "\nState:        ");
            pos = dq_out_cstr(pos, sname);
            pos = dq_out_cstr(pos, "\nStatus:       OK");
            pos = dq_out_cstr(pos, "\nAccept Stop:  ");
            pos = dq_out_cstr(pos, stop_s);
            pos = dq_out_cstr(pos, "\nAccept Pause: ");
            pos = dq_out_cstr(pos, pause_s);
            pos = dq_out_cstr(pos, "\nPaged Pool(bytes): ");
            pos = dq_out_u32(pos, paged_bytes);
            pos = dq_out_cstr(pos, "\nCode(bytes):  ");
            pos = dq_out_u32(pos, code_bytes);
            pos = dq_out_cstr(pos, "\nBSS(bytes):   ");
            pos = dq_out_u32(pos, bss_bytes);
        }
        pos = dq_out_cstr(pos, "\nLink Date:    ");
        pos = dq_out_buf(pos, g_entry_date, date_len);
        if (verbose) {
            pos = dq_out_cstr(pos, "\nPath:         ");
            pos = dq_out_buf(pos, g_entry_path, path_len);
            pos = dq_out_cstr(pos, "\nInit(bytes):  ");
            pos = dq_out_u32(pos, init_bytes);
        }
        pos = dq_out_char(pos, (uint8_t)'\n');
    } else {
        /* SR_FORMAT_TABLE */
        pos = dq_out_pad(pos, g_entry_name, name_len, g_col_widths[1]);
        pos = dq_out_char(pos, (uint8_t)' ');
        pos = dq_out_pad(pos, g_entry_disp, disp_len, g_col_widths[2]);
        if (verbose) {
            pos = dq_out_char(pos, (uint8_t)' ');
            pos = dq_out_pad(pos, g_entry_disp, disp_len, g_col_widths[3]);
        }
        pos = dq_out_char(pos, (uint8_t)' ');
        pos = dq_out_pad_cstr(pos, tname, g_col_widths[4]);
        if (verbose) {
            pos = dq_out_char(pos, (uint8_t)' ');
            pos = dq_out_pad_cstr(pos, mname, g_col_widths[5]);
            pos = dq_out_char(pos, (uint8_t)' ');
            pos = dq_out_pad_cstr(pos, sname, g_col_widths[6]);
            pos = dq_out_char(pos, (uint8_t)' ');
            pos = dq_out_pad_cstr(pos, "OK", g_col_widths[7]);
            pos = dq_out_char(pos, (uint8_t)' ');
            pos = dq_out_pad_cstr(pos, stop_s, g_col_widths[8]);
            pos = dq_out_char(pos, (uint8_t)' ');
            pos = dq_out_pad_cstr(pos, pause_s, g_col_widths[9]);
            pos = dq_out_char(pos, (uint8_t)' ');
            num_len = dq_u32_to_buf(num_buf, 12u, paged_bytes);
            pos = dq_out_pad(pos, num_buf, num_len, g_col_widths[10]);
            pos = dq_out_char(pos, (uint8_t)' ');
            num_len = dq_u32_to_buf(num_buf, 12u, code_bytes);
            pos = dq_out_pad(pos, num_buf, num_len, g_col_widths[11]);
            pos = dq_out_char(pos, (uint8_t)' ');
            num_len = dq_u32_to_buf(num_buf, 12u, bss_bytes);
            pos = dq_out_pad(pos, num_buf, num_len, g_col_widths[12]);
        }
        pos = dq_out_char(pos, (uint8_t)' ');
        pos = dq_out_pad(pos, g_entry_date, date_len, g_col_widths[13]);
        if (verbose) {
            pos = dq_out_char(pos, (uint8_t)' ');
            pos = dq_out_pad(pos, g_entry_path, path_len, g_col_widths[14]);
            pos = dq_out_char(pos, (uint8_t)' ');
            num_len = dq_u32_to_buf(num_buf, 12u, init_bytes);
            pos = dq_out_pad(pos, num_buf, num_len, g_col_widths[15]);
        }
        pos = dq_out_char(pos, (uint8_t)'\n');
    }

    g_output[pos] = 0u;
    return pos;
}

/* Aggregate stats across enumerated drivers */
DQ_EXPORT void dq_stats_reset(void) {
    g_stat_total = 0u;
    g_stat_kernel = 0u;
    g_stat_fs = 0u;
    g_stat_running = 0u;
    g_stat_stopped = 0u;
    g_stat_code = 0u;
    g_stat_paged = 0u;
    g_stat_bss = 0u;
    g_stat_init = 0u;
}

DQ_EXPORT void dq_stats_record(
    uint32_t type_id,
    uint32_t state_id,
    uint32_t paged_bytes,
    uint32_t code_bytes,
    uint32_t bss_bytes,
    uint32_t init_bytes
) {
    g_stat_total++;
    if (type_id == DQ_TYPE_KERNEL) {
        g_stat_kernel++;
    } else if (type_id == DQ_TYPE_FILESYSTEM) {
        g_stat_fs++;
    }
    if (state_id == DQ_STATE_RUNNING) {
        g_stat_running++;
    } else if (state_id == DQ_STATE_STOPPED) {
        g_stat_stopped++;
    }
    g_stat_paged += paged_bytes;
    g_stat_code += code_bytes;
    g_stat_bss += bss_bytes;
    g_stat_init += init_bytes;
}

DQ_EXPORT uint32_t dq_stats_get(uint32_t field) {
    switch (field) {
        case DQ_STAT_TOTAL:   return g_stat_total;
        case DQ_STAT_KERNEL:  return g_stat_kernel;
        case DQ_STAT_FS:      return g_stat_fs;
        case DQ_STAT_RUNNING: return g_stat_running;
        case DQ_STAT_STOPPED: return g_stat_stopped;
        case DQ_STAT_CODE:    return g_stat_code;
        case DQ_STAT_PAGED:   return g_stat_paged;
        case DQ_STAT_BSS:     return g_stat_bss;
        case DQ_STAT_INIT:    return g_stat_init;
        default:              return 0u;
    }
}
