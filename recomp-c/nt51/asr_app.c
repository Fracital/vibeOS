/*
 * Standalone freestanding C -> WASM port of NT 5.1 ASR sample application
 * (asr_app.exe) command-line parser, registry value builder, SIF section
 * validators and entry formatters, backup/restore/register phase state
 * machine, error-log formatter, and Win32 error-code mapping.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/asrtools/asr_app/asr_app.cpp
 *   base/fs/utils/asrtools/asr_app/sources
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned int uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Module ABI version */
#define ASR_APP_ABI_VERSION                 1u

/* AsrAppOption enum from base/fs/utils/asrtools/asr_app/asr_app.cpp */
#define ASR_APP_OPT_NONE                    0u
#define ASR_APP_OPT_REGISTER                1u
#define ASR_APP_OPT_BACKUP                  2u
#define ASR_APP_OPT_RESTORE                 3u

/* Win32 constants and limits used in asr_app.cpp */
#define ASR_APP_MAX_PATH                    260u
#define ASR_APP_MAX_REGISTER_APP_LEN        1000u
#define ASR_APP_SIF_BUFFER_LEN              1024u
#define ASR_APP_LOG_BUFFER_LEN              4196u
#define ASR_APP_SCRATCH_BYTES               2048u
#define ASR_APP_MAX_LABEL_LEN               256u

/* COMMANDS section rules documented in BackupState (asr_app.cpp) */
#define ASR_APP_SIF_SYSTEM_KEY              1u
#define ASR_APP_CMD_SEQ_MIN                 1000u
#define ASR_APP_CMD_SEQ_MAX                 4999u
#define ASR_APP_CMD_SEQ_SAMPLE              3500u
#define ASR_APP_CMD_ACTION_MIN              0u
#define ASR_APP_CMD_ACTION_MAX              1u
#define ASR_APP_CMD_ACTION_SAMPLE           1u

/* INSTALLFILES field count from BackupState (asr_app.cpp) */
#define ASR_APP_INSTALLFILES_FIELDS         6u

/* Sample section identifiers passed to asr_app_build_backup_sif_line */
#define ASR_APP_SECTION_APPDATA             0u
#define ASR_APP_SECTION_INSTALLFILES        1u
#define ASR_APP_SECTION_COMMANDS            2u

/* Win32 error codes referenced by asr_app.cpp */
#define ASR_ERR_SUCCESS                     0u
#define ASR_ERR_INVALID_FUNCTION            1u
#define ASR_ERR_FILE_NOT_FOUND              2u
#define ASR_ERR_PATH_NOT_FOUND              3u
#define ASR_ERR_ACCESS_DENIED               5u
#define ASR_ERR_INVALID_HANDLE              6u
#define ASR_ERR_NOT_ENOUGH_MEMORY           8u
#define ASR_ERR_BAD_FORMAT                  11u
#define ASR_ERR_INVALID_DATA                13u
#define ASR_ERR_INVALID_PARAMETER           87u
#define ASR_ERR_OPEN_FAILED                 110u
#define ASR_ERR_INSUFFICIENT_BUFFER         122u
#define ASR_ERR_MOD_NOT_FOUND               126u
#define ASR_ERR_PROC_NOT_FOUND              127u
#define ASR_ERR_NOT_FOUND                   1168u

/* Error categories returned by asr_app_error_category */
#define ASR_ECAT_OK                         0u
#define ASR_ECAT_USAGE                      1u
#define ASR_ECAT_IO_OPEN                    2u
#define ASR_ECAT_ACCESS                     3u
#define ASR_ECAT_MEMORY                     4u
#define ASR_ECAT_DATA                       5u
#define ASR_ECAT_MODULE                     6u
#define ASR_ECAT_OTHER                      7u

/* Deterministic backup/restore/register state machine phases */
#define ASR_PHASE_IDLE                      0u
#define ASR_PHASE_ARGS_PARSED               1u
#define ASR_PHASE_BACKUP_LOAD_SYSSETUP      2u
#define ASR_PHASE_BACKUP_RESOLVE_PROC       3u
#define ASR_PHASE_BACKUP_ADD_APPDATA        4u
#define ASR_PHASE_BACKUP_ADD_INSTALLFILES   5u
#define ASR_PHASE_BACKUP_ADD_COMMANDS       6u
#define ASR_PHASE_BACKUP_CLEANUP            7u
#define ASR_PHASE_RESTORE_OPEN_ERROR_LOG    8u
#define ASR_PHASE_RESTORE_OPEN_SIF          9u
#define ASR_PHASE_RESTORE_FIND_SECTION      10u
#define ASR_PHASE_RESTORE_READ_FIELDS       11u
#define ASR_PHASE_RESTORE_APPLY_STATE       12u
#define ASR_PHASE_RESTORE_CLOSE_SIF         13u
#define ASR_PHASE_RESTORE_CLOSE_ERROR_LOG   14u
#define ASR_PHASE_REGISTER_VALIDATE         15u
#define ASR_PHASE_REGISTER_OPEN_KEY         16u
#define ASR_PHASE_REGISTER_SET_VALUE        17u
#define ASR_PHASE_COMPLETE                  18u
#define ASR_PHASE_ERROR                     19u

/* Stat selector indices for asr_app_get_stat */
#define ASR_STAT_STEPS                      0u
#define ASR_STAT_ERRORS                     1u
#define ASR_STAT_SIF_ENTRIES_WRITTEN        2u
#define ASR_STAT_FIELDS_READ                3u
#define ASR_STAT_LOG_ENTRIES                4u
#define ASR_STAT_COMMANDS_RUN               5u
#define ASR_STAT_LAST_ERROR                 6u

/* Static buffers kept off the 64 KiB wasm stack */
static uint8_t g_scratch[ASR_APP_SCRATCH_BYTES];
static uint8_t g_error_log[ASR_APP_LOG_BUFFER_LEN];
static uint8_t g_sif_path[ASR_APP_MAX_PATH + 1u];
static uint8_t g_reg_app_path[ASR_APP_MAX_REGISTER_APP_LEN + 1u];
static uint8_t g_appdata_label[ASR_APP_MAX_LABEL_LEN];

static uint32_t g_error_log_len;
static uint32_t g_sif_path_len;
static uint32_t g_reg_app_path_len;
static uint32_t g_appdata_label_len;

static uint32_t g_option;
static uint32_t g_phase;
static uint32_t g_last_error;
static uint32_t g_context;
static uint32_t g_value1;
static uint32_t g_value2;
static uint32_t g_value3;
static uint32_t g_error_file_open;
static uint32_t g_sif_open;
static uint32_t g_syssetup_loaded;

static uint32_t g_stat_steps;
static uint32_t g_stat_errors;
static uint32_t g_stat_sif_entries_written;
static uint32_t g_stat_fields_read;
static uint32_t g_stat_log_entries;
static uint32_t g_stat_commands_run;

/* Real NT 5.1 string constants from asr_app.cpp (ASCII representation) */
static const uint8_t k_opt_backup[] = "/backup";
static const uint8_t k_opt_restore[] = "/restore";
static const uint8_t k_opt_register[] = "/register";
static const uint8_t k_fmt_context[] = "/context=";
static const uint8_t k_fmt_sifpath[] = "/sifpath=";
static const uint8_t k_error_file_path[] = "%systemroot%\\repair\\asr.err";
static const uint8_t k_sif_section[] = "[ASR_APP.APPDATA]";
static const uint8_t k_sif_section_name[] = "ASR_APP.APPDATA";
static const uint8_t k_reg_key[] =
    "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Asr\\Commands";
static const uint8_t k_reg_value_name[] = "ASR Sample Application";

static const uint8_t k_line_appdata[] =
    "1=\"asr_app sample application data\",100,200,300";
static const uint8_t k_line_installfiles[] =
    "1,\"ASR Sample App Disk 1\",\"%FLOPPY%\",\"i386\\asr_app.exe\","
    "\"%temp%\\asr_app.exe\",\"ASR Sample App Company\"";
static const uint8_t k_line_commands[] =
    "1,3500,1,\"%temp%\\asr_app.exe\",\"/restore\"";

/* Local byte helpers to prevent compiler emission of libc memcpy/memset */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i = 0u;
    while (i < len) {
        dst[i] = 0u;
        i += 1u;
    }
}

static uint32_t copy_bytes(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t len) {
    uint32_t i = 0u;
    uint32_t n = len;
    if (n > dst_cap) {
        n = dst_cap;
    }
    while (i < n) {
        dst[i] = src[i];
        i += 1u;
    }
    return n;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t is_ascii_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_ascii_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t cstr_len(const uint8_t *s) {
    uint32_t n = 0u;
    while (s[n] != 0u) {
        n += 1u;
    }
    return n;
}

static uint32_t eq_ascii_ci(const uint8_t *a, uint32_t a_len, const uint8_t *b, uint32_t b_len) {
    uint32_t i = 0u;
    if (a_len != b_len) {
        return 0u;
    }
    while (i < a_len) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
        i += 1u;
    }
    return 1u;
}

static uint32_t starts_with_ci(const uint8_t *s, uint32_t s_len, const uint8_t *prefix, uint32_t p_len) {
    uint32_t i = 0u;
    if (s_len < p_len) {
        return 0u;
    }
    while (i < p_len) {
        if (ascii_lower(s[i]) != ascii_lower(prefix[i])) {
            return 0u;
        }
        i += 1u;
    }
    return 1u;
}

/* Parse unsigned base-10 integer with overflow protection (32-bit only) */
static uint32_t parse_u32_range(const uint8_t *s, uint32_t start, uint32_t end, uint32_t *out_val) {
    uint32_t i = start;
    uint32_t val = 0u;
    uint32_t saw_digit = 0u;

    while (i < end && is_ascii_space(s[i])) {
        i += 1u;
    }
    while (i < end && is_ascii_digit(s[i])) {
        uint32_t digit = (uint32_t)(s[i] - (uint8_t)'0');
        if (val > 429496729u || (val == 429496729u && digit > 5u)) {
            return 0u;
        }
        val = val * 10u + digit;
        saw_digit = 1u;
        i += 1u;
    }
    while (i < end && is_ascii_space(s[i])) {
        i += 1u;
    }
    if (!saw_digit || i != end) {
        return 0u;
    }
    *out_val = val;
    return 1u;
}

static uint32_t append_byte(uint8_t *dst, uint32_t cap, uint32_t pos, uint8_t b) {
    if (pos < cap) {
        dst[pos] = b;
        return pos + 1u;
    }
    return pos;
}

static uint32_t append_bytes(uint8_t *dst, uint32_t cap, uint32_t pos, const uint8_t *src, uint32_t len) {
    uint32_t i = 0u;
    while (i < len && pos < cap) {
        dst[pos] = src[i];
        pos += 1u;
        i += 1u;
    }
    return pos;
}

static uint32_t append_dec_padded(uint8_t *dst, uint32_t cap, uint32_t pos, uint32_t val, uint32_t width) {
    uint8_t digits[10];
    uint32_t count = 0u;
    uint32_t v = val;
    uint32_t i;

    if (v == 0u) {
        digits[count] = (uint8_t)'0';
        count += 1u;
    } else {
        while (v > 0u && count < 10u) {
            digits[count] = (uint8_t)((uint8_t)'0' + (uint8_t)(v % 10u));
            v = v / 10u;
            count += 1u;
        }
    }
    while (count < width && count < 10u) {
        digits[count] = (uint8_t)'0';
        count += 1u;
    }
    i = count;
    while (i > 0u && pos < cap) {
        i -= 1u;
        dst[pos] = digits[i];
        pos += 1u;
    }
    return pos;
}

static void record_error(uint32_t err) {
    g_last_error = err;
    if (err != ASR_ERR_SUCCESS) {
        g_stat_errors += 1u;
    }
}

WASM_EXPORT uint32_t asr_app_get_version(void) {
    return ASR_APP_ABI_VERSION;
}

WASM_EXPORT uint32_t asr_app_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t asr_app_get_scratch_size(void) {
    return ASR_APP_SCRATCH_BYTES;
}

WASM_EXPORT uint32_t asr_app_get_error_log_ptr(void) {
    return (uint32_t)(uintptr_t)&g_error_log[0];
}

WASM_EXPORT uint32_t asr_app_get_error_log_len(void) {
    return g_error_log_len;
}

WASM_EXPORT void asr_app_reset(void) {
    zero_bytes(g_scratch, ASR_APP_SCRATCH_BYTES);
    zero_bytes(g_error_log, ASR_APP_LOG_BUFFER_LEN);
    zero_bytes(g_sif_path, ASR_APP_MAX_PATH + 1u);
    zero_bytes(g_reg_app_path, ASR_APP_MAX_REGISTER_APP_LEN + 1u);
    zero_bytes(g_appdata_label, ASR_APP_MAX_LABEL_LEN);

    g_error_log_len = 0u;
    g_sif_path_len = 0u;
    g_reg_app_path_len = 0u;
    g_appdata_label_len = 0u;

    g_option = ASR_APP_OPT_NONE;
    g_phase = ASR_PHASE_IDLE;
    g_last_error = ASR_ERR_SUCCESS;
    g_context = 0u;
    g_value1 = 0u;
    g_value2 = 0u;
    g_value3 = 0u;
    g_error_file_open = 0u;
    g_sif_open = 0u;
    g_syssetup_loaded = 0u;

    g_stat_steps = 0u;
    g_stat_errors = 0u;
    g_stat_sif_entries_written = 0u;
    g_stat_fields_read = 0u;
    g_stat_log_entries = 0u;
    g_stat_commands_run = 0u;
}

/* Parse argv[1] option matching wmain in asr_app.cpp */
WASM_EXPORT uint32_t asr_app_parse_option(uint32_t arg_ptr, uint32_t arg_len) {
    const uint8_t *arg = (const uint8_t *)(uintptr_t)arg_ptr;
    if (arg_ptr == 0u || arg_len == 0u) {
        return ASR_APP_OPT_NONE;
    }
    if (eq_ascii_ci(arg, arg_len, k_opt_backup, 7u)) {
        return ASR_APP_OPT_BACKUP;
    }
    if (eq_ascii_ci(arg, arg_len, k_opt_restore, 8u)) {
        return ASR_APP_OPT_RESTORE;
    }
    if (eq_ascii_ci(arg, arg_len, k_opt_register, 9u)) {
        return ASR_APP_OPT_REGISTER;
    }
    return ASR_APP_OPT_NONE;
}

/* Parse /context=<uint32> from argv[2] in AsrAppBackup */
WASM_EXPORT uint32_t asr_app_parse_context_arg(uint32_t arg_ptr, uint32_t arg_len) {
    const uint8_t *arg = (const uint8_t *)(uintptr_t)arg_ptr;
    uint32_t val = 0u;
    if (arg_ptr == 0u || !starts_with_ci(arg, arg_len, k_fmt_context, 9u)) {
        record_error(ASR_ERR_INVALID_PARAMETER);
        return ASR_ERR_INVALID_PARAMETER;
    }
    if (!parse_u32_range(arg, 9u, arg_len, &val)) {
        record_error(ASR_ERR_INVALID_PARAMETER);
        return ASR_ERR_INVALID_PARAMETER;
    }
    g_context = val;
    g_last_error = ASR_ERR_SUCCESS;
    return ASR_ERR_SUCCESS;
}

/* Parse /sifpath=<path> from argv[2] in AsrAppRestore */
WASM_EXPORT uint32_t asr_app_parse_sifpath_arg(uint32_t arg_ptr, uint32_t arg_len) {
    const uint8_t *arg = (const uint8_t *)(uintptr_t)arg_ptr;
    uint32_t start = 9u;
    uint32_t end = arg_len;
    uint32_t path_len;

    if (arg_ptr == 0u || !starts_with_ci(arg, arg_len, k_fmt_sifpath, 9u)) {
        record_error(ASR_ERR_INVALID_PARAMETER);
        return ASR_ERR_INVALID_PARAMETER;
    }
    if (end > start && arg[start] == (uint8_t)'"') {
        start += 1u;
        if (end > start && arg[end - 1u] == (uint8_t)'"') {
            end -= 1u;
        }
    }
    if (end <= start) {
        record_error(ASR_ERR_INVALID_PARAMETER);
        return ASR_ERR_INVALID_PARAMETER;
    }
    path_len = end - start;
    if (path_len > ASR_APP_MAX_PATH) {
        record_error(ASR_ERR_INSUFFICIENT_BUFFER);
        return ASR_ERR_INSUFFICIENT_BUFFER;
    }
    zero_bytes(g_sif_path, ASR_APP_MAX_PATH + 1u);
    g_sif_path_len = copy_bytes(g_sif_path, ASR_APP_MAX_PATH, arg + start, path_len);
    g_last_error = ASR_ERR_SUCCESS;
    return ASR_ERR_SUCCESS;
}

/* Validate application path length from RegisterForAsrBackup (> 1000 fails) */
WASM_EXPORT uint32_t asr_app_validate_register_path(uint32_t path_ptr, uint32_t path_len) {
    const uint8_t *path = (const uint8_t *)(uintptr_t)path_ptr;
    if (path_ptr == 0u || path_len == 0u) {
        return ASR_ERR_INVALID_PARAMETER;
    }
    if (path_len > ASR_APP_MAX_REGISTER_APP_LEN) {
        return ASR_ERR_INSUFFICIENT_BUFFER;
    }
    if (is_ascii_space(path[0])) {
        return ASR_ERR_INVALID_PARAMETER;
    }
    return ASR_ERR_SUCCESS;
}

/* Build "<path> /backup" registry REG_SZ value into g_scratch */
WASM_EXPORT uint32_t asr_app_build_register_value(uint32_t path_ptr, uint32_t path_len) {
    const uint8_t *path = (const uint8_t *)(uintptr_t)path_ptr;
    uint32_t err = asr_app_validate_register_path(path_ptr, path_len);
    uint32_t pos = 0u;

    if (err != ASR_ERR_SUCCESS) {
        record_error(err);
        return 0u;
    }
    zero_bytes(g_reg_app_path, ASR_APP_MAX_REGISTER_APP_LEN + 1u);
    g_reg_app_path_len = copy_bytes(g_reg_app_path, ASR_APP_MAX_REGISTER_APP_LEN, path, path_len);

    pos = append_bytes(g_scratch, ASR_APP_SCRATCH_BYTES - 1u, pos, path, path_len);
    pos = append_byte(g_scratch, ASR_APP_SCRATCH_BYTES - 1u, pos, (uint8_t)' ');
    pos = append_bytes(g_scratch, ASR_APP_SCRATCH_BYTES - 1u, pos, k_opt_backup, 7u);
    g_scratch[pos] = 0u;
    g_last_error = ASR_ERR_SUCCESS;
    return pos;
}

/* Validate COMMANDS entry constraints from BackupState comment in asr_app.cpp */
WASM_EXPORT uint32_t asr_app_validate_commands_entry(
    uint32_t system_key,
    uint32_t sequence_num,
    uint32_t action_on_completion
) {
    if (system_key != ASR_APP_SIF_SYSTEM_KEY) {
        return ASR_ERR_INVALID_DATA;
    }
    if (sequence_num < ASR_APP_CMD_SEQ_MIN || sequence_num > ASR_APP_CMD_SEQ_MAX) {
        return ASR_ERR_INVALID_PARAMETER;
    }
    if (action_on_completion > ASR_APP_CMD_ACTION_MAX) {
        return ASR_ERR_INVALID_PARAMETER;
    }
    return ASR_ERR_SUCCESS;
}

/* Validate INSTALLFILES entry: leading system-key 1 and 6 comma-separated fields */
WASM_EXPORT uint32_t asr_app_validate_installfiles_entry(uint32_t entry_ptr, uint32_t entry_len) {
    const uint8_t *entry = (const uint8_t *)(uintptr_t)entry_ptr;
    uint32_t i = 0u;
    uint32_t in_quotes = 0u;
    uint32_t fields = 1u;
    uint32_t first_comma = entry_len;
    uint32_t system_key = 0u;

    if (entry_ptr == 0u || entry_len == 0u) {
        return ASR_ERR_INVALID_DATA;
    }
    while (i < entry_len) {
        uint8_t c = entry[i];
        if (c == (uint8_t)'"') {
            in_quotes = in_quotes ? 0u : 1u;
        } else if (c == (uint8_t)',' && !in_quotes) {
            if (fields == 1u) {
                first_comma = i;
            }
            fields += 1u;
        }
        i += 1u;
    }
    if (in_quotes || fields != ASR_APP_INSTALLFILES_FIELDS) {
        return ASR_ERR_INVALID_DATA;
    }
    if (!parse_u32_range(entry, 0u, first_comma, &system_key) || system_key != ASR_APP_SIF_SYSTEM_KEY) {
        return ASR_ERR_INVALID_DATA;
    }
    return ASR_ERR_SUCCESS;
}

/*
 * Parse [ASR_APP.APPDATA] line: 1="label",v1,v2,v3
 * Matches RestoreState in asr_app.cpp (one string field + three int fields).
 */
WASM_EXPORT uint32_t asr_app_parse_appdata_entry(uint32_t entry_ptr, uint32_t entry_len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)entry_ptr;
    uint32_t pos = 0u;
    uint32_t eq_pos;
    uint32_t key = 0u;
    uint32_t lbl_start;
    uint32_t lbl_end;
    uint32_t c1;
    uint32_t c2;
    uint32_t c3;
    uint32_t v1 = 0u;
    uint32_t v2 = 0u;
    uint32_t v3 = 0u;

    if (entry_ptr == 0u || entry_len == 0u) {
        record_error(ASR_ERR_INVALID_DATA);
        return ASR_ERR_INVALID_DATA;
    }
    while (pos < entry_len && s[pos] != (uint8_t)'=') {
        pos += 1u;
    }
    if (pos >= entry_len) {
        record_error(ASR_ERR_INVALID_DATA);
        return ASR_ERR_INVALID_DATA;
    }
    eq_pos = pos;
    if (!parse_u32_range(s, 0u, eq_pos, &key) || key != ASR_APP_SIF_SYSTEM_KEY) {
        record_error(ASR_ERR_INVALID_DATA);
        return ASR_ERR_INVALID_DATA;
    }
    pos = eq_pos + 1u;
    while (pos < entry_len && is_ascii_space(s[pos])) {
        pos += 1u;
    }
    if (pos >= entry_len || s[pos] != (uint8_t)'"') {
        record_error(ASR_ERR_INVALID_DATA);
        return ASR_ERR_INVALID_DATA;
    }
    pos += 1u;
    lbl_start = pos;
    while (pos < entry_len && s[pos] != (uint8_t)'"') {
        pos += 1u;
    }
    if (pos >= entry_len) {
        record_error(ASR_ERR_INVALID_DATA);
        return ASR_ERR_INVALID_DATA;
    }
    lbl_end = pos;
    pos += 1u;
    while (pos < entry_len && is_ascii_space(s[pos])) {
        pos += 1u;
    }
    if (pos >= entry_len || s[pos] != (uint8_t)',') {
        record_error(ASR_ERR_INVALID_DATA);
        return ASR_ERR_INVALID_DATA;
    }
    c1 = pos;
    pos += 1u;
    while (pos < entry_len && s[pos] != (uint8_t)',') {
        pos += 1u;
    }
    if (pos >= entry_len) {
        record_error(ASR_ERR_INVALID_DATA);
        return ASR_ERR_INVALID_DATA;
    }
    c2 = pos;
    pos += 1u;
    while (pos < entry_len && s[pos] != (uint8_t)',') {
        pos += 1u;
    }
    if (pos >= entry_len) {
        record_error(ASR_ERR_INVALID_DATA);
        return ASR_ERR_INVALID_DATA;
    }
    c3 = pos;

    if (!parse_u32_range(s, c1 + 1u, c2, &v1) ||
        !parse_u32_range(s, c2 + 1u, c3, &v2) ||
        !parse_u32_range(s, c3 + 1u, entry_len, &v3)) {
        record_error(ASR_ERR_INVALID_DATA);
        return ASR_ERR_INVALID_DATA;
    }

    zero_bytes(g_appdata_label, ASR_APP_MAX_LABEL_LEN);
    g_appdata_label_len = copy_bytes(
        g_appdata_label,
        ASR_APP_MAX_LABEL_LEN - 1u,
        s + lbl_start,
        lbl_end - lbl_start
    );
    g_value1 = v1;
    g_value2 = v2;
    g_value3 = v3;
    g_stat_fields_read += 4u;
    g_last_error = ASR_ERR_SUCCESS;
    return ASR_ERR_SUCCESS;
}

/* Copy exact NT 5.1 backup SIF line for a given section into g_scratch */
WASM_EXPORT uint32_t asr_app_build_backup_sif_line(uint32_t section_id) {
    const uint8_t *src = (const uint8_t *)0;
    uint32_t len = 0u;

    if (section_id == ASR_APP_SECTION_APPDATA) {
        src = k_line_appdata;
        len = cstr_len(k_line_appdata);
    } else if (section_id == ASR_APP_SECTION_INSTALLFILES) {
        src = k_line_installfiles;
        len = cstr_len(k_line_installfiles);
    } else if (section_id == ASR_APP_SECTION_COMMANDS) {
        src = k_line_commands;
        len = cstr_len(k_line_commands);
    } else {
        record_error(ASR_ERR_INVALID_PARAMETER);
        return 0u;
    }
    len = copy_bytes(g_scratch, ASR_APP_SCRATCH_BYTES - 1u, src, len);
    g_scratch[len] = 0u;
    g_last_error = ASR_ERR_SUCCESS;
    return len;
}

/* Copy real NT 5.1 constant string into g_scratch (0=reg_key, 1=reg_value, 2=sif_section, 3=sif_name, 4=err_file) */
WASM_EXPORT uint32_t asr_app_get_constant_str(uint32_t which) {
    const uint8_t *src = (const uint8_t *)0;
    uint32_t len = 0u;

    if (which == 0u) {
        src = k_reg_key;
    } else if (which == 1u) {
        src = k_reg_value_name;
    } else if (which == 2u) {
        src = k_sif_section;
    } else if (which == 3u) {
        src = k_sif_section_name;
    } else if (which == 4u) {
        src = k_error_file_path;
    } else {
        return 0u;
    }
    len = copy_bytes(g_scratch, ASR_APP_SCRATCH_BYTES - 1u, src, cstr_len(src));
    g_scratch[len] = 0u;
    return len;
}

/* Initialize a command run matching wmain switch in asr_app.cpp */
WASM_EXPORT uint32_t asr_app_begin_command(uint32_t option, uint32_t arg2_ptr, uint32_t arg2_len) {
    uint32_t err = ASR_ERR_SUCCESS;
    g_stat_commands_run += 1u;
    g_option = option;
    g_last_error = ASR_ERR_SUCCESS;

    if (option == ASR_APP_OPT_BACKUP) {
        err = asr_app_parse_context_arg(arg2_ptr, arg2_len);
        if (err != ASR_ERR_SUCCESS) {
            g_phase = ASR_PHASE_ERROR;
            return err;
        }
        g_phase = ASR_PHASE_BACKUP_LOAD_SYSSETUP;
        return ASR_ERR_SUCCESS;
    }
    if (option == ASR_APP_OPT_RESTORE) {
        err = asr_app_parse_sifpath_arg(arg2_ptr, arg2_len);
        if (err != ASR_ERR_SUCCESS) {
            g_phase = ASR_PHASE_ERROR;
            return err;
        }
        g_phase = ASR_PHASE_RESTORE_OPEN_ERROR_LOG;
        return ASR_ERR_SUCCESS;
    }
    if (option == ASR_APP_OPT_REGISTER) {
        uint32_t built = asr_app_build_register_value(arg2_ptr, arg2_len);
        if (built == 0u) {
            g_phase = ASR_PHASE_ERROR;
            return g_last_error ? g_last_error : ASR_ERR_INVALID_PARAMETER;
        }
        g_phase = ASR_PHASE_REGISTER_VALIDATE;
        return ASR_ERR_SUCCESS;
    }

    g_option = ASR_APP_OPT_NONE;
    g_phase = ASR_PHASE_ERROR;
    record_error(ASR_ERR_INVALID_PARAMETER);
    return ASR_ERR_INVALID_PARAMETER;
}

/* Advance backup/restore/register state machine by one phase */
WASM_EXPORT uint32_t asr_app_step_phase(uint32_t ok_flag, uint32_t error_code) {
    g_stat_steps += 1u;

    if (g_phase == ASR_PHASE_IDLE || g_phase == ASR_PHASE_COMPLETE || g_phase == ASR_PHASE_ERROR) {
        return g_phase;
    }

    if (!ok_flag) {
        uint32_t err = error_code ? error_code : ASR_ERR_INVALID_FUNCTION;
        record_error(err);
        g_error_file_open = 0u;
        g_sif_open = 0u;
        g_syssetup_loaded = 0u;
        g_phase = ASR_PHASE_ERROR;
        return g_phase;
    }

    if (g_phase == ASR_PHASE_BACKUP_LOAD_SYSSETUP) {
        g_syssetup_loaded = 1u;
        g_phase = ASR_PHASE_BACKUP_RESOLVE_PROC;
    } else if (g_phase == ASR_PHASE_BACKUP_RESOLVE_PROC) {
        g_phase = ASR_PHASE_BACKUP_ADD_APPDATA;
    } else if (g_phase == ASR_PHASE_BACKUP_ADD_APPDATA) {
        g_stat_sif_entries_written += 1u;
        g_phase = ASR_PHASE_BACKUP_ADD_INSTALLFILES;
    } else if (g_phase == ASR_PHASE_BACKUP_ADD_INSTALLFILES) {
        g_stat_sif_entries_written += 1u;
        g_phase = ASR_PHASE_BACKUP_ADD_COMMANDS;
    } else if (g_phase == ASR_PHASE_BACKUP_ADD_COMMANDS) {
        g_stat_sif_entries_written += 1u;
        g_phase = ASR_PHASE_BACKUP_CLEANUP;
    } else if (g_phase == ASR_PHASE_BACKUP_CLEANUP) {
        g_syssetup_loaded = 0u;
        g_phase = ASR_PHASE_COMPLETE;
    } else if (g_phase == ASR_PHASE_RESTORE_OPEN_ERROR_LOG) {
        g_error_file_open = 1u;
        g_phase = ASR_PHASE_RESTORE_OPEN_SIF;
    } else if (g_phase == ASR_PHASE_RESTORE_OPEN_SIF) {
        g_sif_open = 1u;
        g_phase = ASR_PHASE_RESTORE_FIND_SECTION;
    } else if (g_phase == ASR_PHASE_RESTORE_FIND_SECTION) {
        g_phase = ASR_PHASE_RESTORE_READ_FIELDS;
    } else if (g_phase == ASR_PHASE_RESTORE_READ_FIELDS) {
        g_stat_fields_read += 4u;
        g_phase = ASR_PHASE_RESTORE_APPLY_STATE;
    } else if (g_phase == ASR_PHASE_RESTORE_APPLY_STATE) {
        g_phase = ASR_PHASE_RESTORE_CLOSE_SIF;
    } else if (g_phase == ASR_PHASE_RESTORE_CLOSE_SIF) {
        g_sif_open = 0u;
        g_phase = ASR_PHASE_RESTORE_CLOSE_ERROR_LOG;
    } else if (g_phase == ASR_PHASE_RESTORE_CLOSE_ERROR_LOG) {
        g_error_file_open = 0u;
        g_phase = ASR_PHASE_COMPLETE;
    } else if (g_phase == ASR_PHASE_REGISTER_VALIDATE) {
        g_phase = ASR_PHASE_REGISTER_OPEN_KEY;
    } else if (g_phase == ASR_PHASE_REGISTER_OPEN_KEY) {
        g_phase = ASR_PHASE_REGISTER_SET_VALUE;
    } else if (g_phase == ASR_PHASE_REGISTER_SET_VALUE) {
        g_phase = ASR_PHASE_COMPLETE;
    }

    return g_phase;
}

/*
 * Format error entry matching LogErrorMessage in asr_app.cpp:
 *   \r\n[YYYY/MM/DD HH:MM:SS ASR_APP] (ERROR) <Message>\r\n
 */
WASM_EXPORT uint32_t asr_app_format_error_log(
    uint32_t year,
    uint32_t month,
    uint32_t day,
    uint32_t hour,
    uint32_t minute,
    uint32_t second,
    uint32_t msg_ptr,
    uint32_t msg_len
) {
    const uint8_t *msg = (const uint8_t *)(uintptr_t)msg_ptr;
    const uint8_t prefix[] = " ASR_APP] (ERROR) ";
    uint32_t pos = 0u;
    uint32_t cap = ASR_APP_LOG_BUFFER_LEN - 1u;

    pos = append_byte(g_error_log, cap, pos, (uint8_t)'\r');
    pos = append_byte(g_error_log, cap, pos, (uint8_t)'\n');
    pos = append_byte(g_error_log, cap, pos, (uint8_t)'[');
    pos = append_dec_padded(g_error_log, cap, pos, year % 10000u, 4u);
    pos = append_byte(g_error_log, cap, pos, (uint8_t)'/');
    pos = append_dec_padded(g_error_log, cap, pos, month % 100u, 2u);
    pos = append_byte(g_error_log, cap, pos, (uint8_t)'/');
    pos = append_dec_padded(g_error_log, cap, pos, day % 100u, 2u);
    pos = append_byte(g_error_log, cap, pos, (uint8_t)' ');
    pos = append_dec_padded(g_error_log, cap, pos, hour % 100u, 2u);
    pos = append_byte(g_error_log, cap, pos, (uint8_t)':');
    pos = append_dec_padded(g_error_log, cap, pos, minute % 100u, 2u);
    pos = append_byte(g_error_log, cap, pos, (uint8_t)':');
    pos = append_dec_padded(g_error_log, cap, pos, second % 100u, 2u);
    pos = append_bytes(g_error_log, cap, pos, prefix, cstr_len(prefix));
    if (msg_ptr != 0u && msg_len > 0u) {
        pos = append_bytes(g_error_log, cap, pos, msg, msg_len);
    }
    pos = append_byte(g_error_log, cap, pos, (uint8_t)'\r');
    pos = append_byte(g_error_log, cap, pos, (uint8_t)'\n');
    g_error_log[pos] = 0u;
    g_error_log_len = pos;
    g_stat_log_entries += 1u;
    return pos;
}

/* Map Win32 error codes used by asr_app.cpp to diagnostic category */
WASM_EXPORT uint32_t asr_app_error_category(uint32_t error_code) {
    if (error_code == ASR_ERR_SUCCESS) {
        return ASR_ECAT_OK;
    }
    if (error_code == ASR_ERR_INVALID_PARAMETER || error_code == ASR_ERR_INVALID_FUNCTION) {
        return ASR_ECAT_USAGE;
    }
    if (error_code == ASR_ERR_FILE_NOT_FOUND ||
        error_code == ASR_ERR_PATH_NOT_FOUND ||
        error_code == ASR_ERR_OPEN_FAILED ||
        error_code == ASR_ERR_INVALID_HANDLE) {
        return ASR_ECAT_IO_OPEN;
    }
    if (error_code == ASR_ERR_ACCESS_DENIED) {
        return ASR_ECAT_ACCESS;
    }
    if (error_code == ASR_ERR_NOT_ENOUGH_MEMORY || error_code == ASR_ERR_INSUFFICIENT_BUFFER) {
        return ASR_ECAT_MEMORY;
    }
    if (error_code == ASR_ERR_INVALID_DATA ||
        error_code == ASR_ERR_BAD_FORMAT ||
        error_code == ASR_ERR_NOT_FOUND) {
        return ASR_ECAT_DATA;
    }
    if (error_code == ASR_ERR_MOD_NOT_FOUND || error_code == ASR_ERR_PROC_NOT_FOUND) {
        return ASR_ECAT_MODULE;
    }
    return ASR_ECAT_OTHER;
}

WASM_EXPORT uint32_t asr_app_get_option(void) {
    return g_option;
}

WASM_EXPORT uint32_t asr_app_get_phase(void) {
    return g_phase;
}

WASM_EXPORT uint32_t asr_app_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t asr_app_get_context(void) {
    return g_context;
}

WASM_EXPORT uint32_t asr_app_get_value(uint32_t index) {
    if (index == 0u) {
        return g_value1;
    }
    if (index == 1u) {
        return g_value2;
    }
    if (index == 2u) {
        return g_value3;
    }
    return 0u;
}

WASM_EXPORT uint32_t asr_app_get_stat(uint32_t which) {
    if (which == ASR_STAT_STEPS) {
        return g_stat_steps;
    }
    if (which == ASR_STAT_ERRORS) {
        return g_stat_errors;
    }
    if (which == ASR_STAT_SIF_ENTRIES_WRITTEN) {
        return g_stat_sif_entries_written;
    }
    if (which == ASR_STAT_FIELDS_READ) {
        return g_stat_fields_read;
    }
    if (which == ASR_STAT_LOG_ENTRIES) {
        return g_stat_log_entries;
    }
    if (which == ASR_STAT_COMMANDS_RUN) {
        return g_stat_commands_run;
    }
    if (which == ASR_STAT_LAST_ERROR) {
        return g_last_error;
    }
    return 0u;
}
