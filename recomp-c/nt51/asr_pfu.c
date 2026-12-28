/*
 * Standalone freestanding C -> WASM port of NT 5.1 ASR Protected File Utility
 * (asr_pfu.exe) helpers: special protected-file table, CLI command parser,
 * %systemroot% environment expander, ASR SIF [COMMANDS] entry formatter/parser
 * and validator, registry registration value builder, asr.err log formatter,
 * backup/restore chunk planner, recovery action classifier, and stats.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/asrtools/asr_pfu/asr_pfu.cpp
 *   base/fs/utils/asrtools/asr_pfu/asr_pfu.rc
 *   base/fs/utils/asrtools/asr_pfu/sources
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned int uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from base/fs/utils/asrtools/asr_pfu/asr_pfu.cpp */
#define PFU_NUM_SPECIAL_FILES_DEFAULT   2u
#define PFU_CB_COPY_BUFFER              (1024u * 1024u) /* 1 MB copy chunks */

/* Registry registration limits (PfuRegisterApp) */
#define PFU_REGISTER_MAX_APP_LEN        1000u
#define PFU_REGISTER_BUF_CHARS          1024u

/* Error log buffer limits (PfuLogErrorMessage) */
#define PFU_ERROR_LOG_BUF_CHARS         1024u
#define PFU_ERROR_MSG_MAX_CHARS         964u

/* COMMANDS section entry validation rules (PfuBackupState) */
#define PFU_SIF_SYSTEM_KEY_REQUIRED     1u
#define PFU_SIF_SEQ_MIN                 1000u
#define PFU_SIF_SEQ_MAX                 4999u
#define PFU_SIF_PFU_SEQ_DEFAULT         4990u
#define PFU_SIF_ACTION_MIN              0u
#define PFU_SIF_ACTION_MAX              1u
#define PFU_SIF_PFU_ACTION_DEFAULT      1u

/* CLI modes (wmain) */
#define PFU_MODE_INVALID                0u
#define PFU_MODE_BACKUP                 1u
#define PFU_MODE_RESTORE                2u
#define PFU_MODE_REGISTER               3u

/* Privileges required by PfuBackupState / PfuRestoreState */
#define PFU_PRIV_NONE                   0x00u
#define PFU_PRIV_BACKUP                 0x01u /* SE_BACKUP_NAME */
#define PFU_PRIV_RESTORE                0x02u /* SE_RESTORE_NAME */
#define PFU_PRIV_BOTH                   0x03u

/* Win32 error codes returned by asr_pfu.cpp */
#define PFU_ERR_SUCCESS                 0u
#define PFU_ERR_FILE_NOT_FOUND          2u
#define PFU_ERR_PATH_NOT_FOUND          3u
#define PFU_ERR_ACCESS_DENIED           5u
#define PFU_ERR_INVALID_PARAMETER       87u
#define PFU_ERR_INSUFFICIENT_BUFFER     122u
#define PFU_ERR_PRIVILEGE_NOT_HELD      1314u

/* File flags */
#define PFU_FLAG_ACTIVE                 0x01u
#define PFU_FLAG_BUILTIN                0x02u
#define PFU_FLAG_BACKED_UP              0x04u
#define PFU_FLAG_RESTORED               0x08u
#define PFU_FLAG_SKIPPED                0x10u
#define PFU_FLAG_FAILED                 0x20u
#define PFU_FLAG_TEMP_RENAMED           0x40u
#define PFU_FLAG_VERSION_MISMATCH       0x80u

/* Recovery action classification */
#define PFU_ACTION_NONE                 0u
#define PFU_ACTION_BACKUP_COPY          1u /* BackupRead/BackupWrite to repair\*.ASR */
#define PFU_ACTION_RESTORE_REPLACE      2u /* MoveFileEx to *.TMP then CopyFile back */
#define PFU_ACTION_RESTORE_FRESH        3u /* CopyFile directly (dest missing) */
#define PFU_ACTION_SKIP_UP_TO_DATE      4u
#define PFU_ACTION_ERROR_INVALID        5u
#define PFU_ACTION_ERROR_NO_PRIV        6u
#define PFU_ACTION_ERROR_VERSION        7u

/* State machine */
#define PFU_STATE_IDLE                  0u
#define PFU_STATE_BACKUP_READY          1u
#define PFU_STATE_BACKUP_DONE           2u
#define PFU_STATE_RESTORE_READY         3u
#define PFU_STATE_RESTORE_DONE          4u
#define PFU_STATE_REGISTERED            5u
#define PFU_STATE_ERROR                 6u

/* SIF validation error codes */
#define PFU_SIF_OK                      0u
#define PFU_SIF_ERR_SYNTAX              1u
#define PFU_SIF_ERR_SYSTEM_KEY          2u
#define PFU_SIF_ERR_SEQ_RANGE           3u
#define PFU_SIF_ERR_ACTION_RANGE        4u
#define PFU_SIF_ERR_EMPTY_COMMAND       5u
#define PFU_SIF_ERR_UNTERMINATED_QUOTE  6u
#define PFU_SIF_ERR_BUFFER_TOO_SMALL    7u

/* Fixed static capacities */
#define PFU_MAX_FILES                   32u
#define PFU_MAX_SIF_ENTRIES             32u
#define PFU_MAX_PATH_LEN                128u
#define PFU_MAX_CMD_LEN                 128u
#define PFU_MAX_PARAM_LEN               128u
#define PFU_SCRATCH_SIZE                4096u

typedef struct {
    uint8_t  source[PFU_MAX_PATH_LEN];
    uint8_t  dest[PFU_MAX_PATH_LEN];
    uint8_t  temp[PFU_MAX_PATH_LEN];
    uint32_t file_size;
    uint32_t version_major;
    uint32_t version_minor;
    uint32_t flags;
    uint32_t last_error;
    uint32_t last_action;
} PfuFileEntry;

typedef struct {
    uint32_t active;
    uint32_t system_key;
    uint32_t seq_number;
    uint32_t action_on_completion;
    uint8_t  command[PFU_MAX_CMD_LEN];
    uint8_t  params[PFU_MAX_PARAM_LEN];
} PfuSifEntry;

/* Static storage (no large stack allocations, 64 KiB wasm stack safe) */
static PfuFileEntry g_files[PFU_MAX_FILES];
static PfuSifEntry  g_sif_entries[PFU_MAX_SIF_ENTRIES];
static uint8_t      g_scratch[PFU_SCRATCH_SIZE];
static uint8_t      g_sysroot[PFU_MAX_PATH_LEN];
static uint8_t      g_last_reg_data[PFU_REGISTER_BUF_CHARS];

static uint32_t g_file_count = 0u;
static uint32_t g_sif_count = 0u;
static uint32_t g_state = PFU_STATE_IDLE;
static uint32_t g_mode = PFU_MODE_INVALID;
static uint32_t g_privileges = PFU_PRIV_NONE;
static uint32_t g_asr_context = 0u;
static uint32_t g_last_error = PFU_ERR_SUCCESS;
static uint32_t g_backups_ok = 0u;
static uint32_t g_restores_ok = 0u;
static uint32_t g_failures = 0u;
static uint32_t g_skipped = 0u;
static uint32_t g_total_chunks = 0u;
static uint32_t g_total_bytes = 0u;
static uint32_t g_initialized = 0u;

/* String constants from asr_pfu.cpp */
static const uint8_t STR_BACKUP_OPT[]   = "/backup";
static const uint8_t STR_RESTORE_OPT[]  = "/restore";
static const uint8_t STR_REGISTER_OPT[] = "/register";
static const uint8_t STR_CONTEXT_PFX[]  = "/context=";
static const uint8_t STR_SIFPATH_PFX[]  = "/sifpath=";
static const uint8_t STR_ERROR_PATH[]   = "%systemroot%\\repair\\asr.err";
static const uint8_t STR_REG_KEY[]      = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Asr\\Commands";
static const uint8_t STR_REG_NAME[]     = "ASR protected file utility";
static const uint8_t STR_SYSROOT_VAR[]  = "%systemroot%";
static const uint8_t STR_DEFAULT_SYSROOT[] = "C:\\WINDOWS";
static const uint8_t STR_DEFAULT_CMD[]  = "%SystemRoot%\\system32\\asr_pfu.exe";
static const uint8_t STR_DEFAULT_PAR[]  = "/restore";

static const uint8_t STR_BUILTIN_SRC_0[] = "%systemroot%\\system32\\ntdll.dll";
static const uint8_t STR_BUILTIN_DST_0[] = "%systemroot%\\repair\\ntdll.ASR";
static const uint8_t STR_BUILTIN_TMP_0[] = "%systemroot%\\system32\\ntdll.TMP";

static const uint8_t STR_BUILTIN_SRC_1[] = "%systemroot%\\system32\\smss.exe";
static const uint8_t STR_BUILTIN_DST_1[] = "%systemroot%\\repair\\smss.ASR";
static const uint8_t STR_BUILTIN_TMP_1[] = "%systemroot%\\system32\\smss.TMP";

/* Low-level freestanding byte helpers (no libc, no memcpy/memset emission) */
static void pfu_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t pfu_str_len(const uint8_t *s) {
    uint32_t n = 0u;
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static uint32_t pfu_str_copy(uint8_t *dst, uint32_t cap, const uint8_t *src) {
    uint32_t i = 0u;
    if (cap == 0u) {
        return 0u;
    }
    while (i + 1u < cap && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static uint32_t pfu_str_copy_n(uint8_t *dst, uint32_t cap, const uint8_t *src, uint32_t src_len) {
    uint32_t i = 0u;
    if (cap == 0u) {
        return 0u;
    }
    while (i + 1u < cap && i < src_len && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static uint8_t pfu_ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t pfu_str_ieq(const uint8_t *a, const uint8_t *b) {
    uint32_t i = 0u;
    while (a[i] != 0u && b[i] != 0u) {
        if (pfu_ascii_lower(a[i]) != pfu_ascii_lower(b[i])) {
            return 0u;
        }
        i++;
    }
    return (a[i] == 0u && b[i] == 0u) ? 1u : 0u;
}

static uint32_t pfu_str_iprefix(const uint8_t *s, const uint8_t *prefix, uint32_t prefix_len) {
    uint32_t i;
    for (i = 0u; i < prefix_len; i++) {
        if (s[i] == 0u) {
            return 0u;
        }
        if (pfu_ascii_lower(s[i]) != pfu_ascii_lower(prefix[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t pfu_is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t pfu_is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t') ? 1u : 0u;
}

static uint32_t pfu_append_char(uint8_t *dst, uint32_t cap, uint32_t pos, uint8_t c) {
    if (pos + 1u < cap) {
        dst[pos] = c;
        dst[pos + 1u] = 0u;
        return pos + 1u;
    }
    return pos;
}

static uint32_t pfu_append_str(uint8_t *dst, uint32_t cap, uint32_t pos, const uint8_t *src) {
    uint32_t i = 0u;
    while (src[i] != 0u && pos + 1u < cap) {
        dst[pos] = src[i];
        pos++;
        i++;
    }
    if (cap > 0u) {
        dst[pos] = 0u;
    }
    return pos;
}

static uint32_t pfu_append_u32(uint8_t *dst, uint32_t cap, uint32_t pos, uint32_t val) {
    uint8_t tmp[12];
    uint32_t len = 0u;
    uint32_t i;
    if (val == 0u) {
        return pfu_append_char(dst, cap, pos, (uint8_t)'0');
    }
    while (val > 0u && len < 12u) {
        tmp[len] = (uint8_t)('0' + (val % 10u));
        val = val / 10u;
        len++;
    }
    for (i = len; i > 0u; i--) {
        pos = pfu_append_char(dst, cap, pos, tmp[i - 1u]);
    }
    return pos;
}

static uint32_t pfu_append_u32_pad(uint8_t *dst, uint32_t cap, uint32_t pos, uint32_t val, uint32_t width) {
    uint8_t tmp[12];
    uint32_t len = 0u;
    uint32_t i;
    if (val == 0u) {
        tmp[0] = (uint8_t)'0';
        len = 1u;
    } else {
        while (val > 0u && len < 12u) {
            tmp[len] = (uint8_t)('0' + (val % 10u));
            val = val / 10u;
            len++;
        }
    }
    while (len < width) {
        pos = pfu_append_char(dst, cap, pos, (uint8_t)'0');
        width--;
    }
    for (i = len; i > 0u; i--) {
        pos = pfu_append_char(dst, cap, pos, tmp[i - 1u]);
    }
    return pos;
}

static uint32_t pfu_parse_u32(const uint8_t *s, uint32_t *pos_io, uint32_t *out_val) {
    uint32_t p = *pos_io;
    uint32_t val = 0u;
    uint32_t digits = 0u;
    while (s[p] != 0u && pfu_is_digit(s[p])) {
        uint32_t d = (uint32_t)(s[p] - (uint8_t)'0');
        /* Guard against 32-bit overflow */
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0u;
        }
        val = val * 10u + d;
        digits++;
        p++;
    }
    if (digits == 0u) {
        return 0u;
    }
    *pos_io = p;
    *out_val = val;
    return 1u;
}

static void pfu_seed_builtins(void) {
    pfu_zero_bytes(g_files[0].source, PFU_MAX_PATH_LEN);
    pfu_zero_bytes(g_files[0].dest, PFU_MAX_PATH_LEN);
    pfu_zero_bytes(g_files[0].temp, PFU_MAX_PATH_LEN);
    pfu_str_copy(g_files[0].source, PFU_MAX_PATH_LEN, STR_BUILTIN_SRC_0);
    pfu_str_copy(g_files[0].dest, PFU_MAX_PATH_LEN, STR_BUILTIN_DST_0);
    pfu_str_copy(g_files[0].temp, PFU_MAX_PATH_LEN, STR_BUILTIN_TMP_0);
    g_files[0].file_size = 0u;
    g_files[0].version_major = 5u;
    g_files[0].version_minor = 1u;
    g_files[0].flags = PFU_FLAG_ACTIVE | PFU_FLAG_BUILTIN;
    g_files[0].last_error = PFU_ERR_SUCCESS;
    g_files[0].last_action = PFU_ACTION_NONE;

    pfu_zero_bytes(g_files[1].source, PFU_MAX_PATH_LEN);
    pfu_zero_bytes(g_files[1].dest, PFU_MAX_PATH_LEN);
    pfu_zero_bytes(g_files[1].temp, PFU_MAX_PATH_LEN);
    pfu_str_copy(g_files[1].source, PFU_MAX_PATH_LEN, STR_BUILTIN_SRC_1);
    pfu_str_copy(g_files[1].dest, PFU_MAX_PATH_LEN, STR_BUILTIN_DST_1);
    pfu_str_copy(g_files[1].temp, PFU_MAX_PATH_LEN, STR_BUILTIN_TMP_1);
    g_files[1].file_size = 0u;
    g_files[1].version_major = 5u;
    g_files[1].version_minor = 1u;
    g_files[1].flags = PFU_FLAG_ACTIVE | PFU_FLAG_BUILTIN;
    g_files[1].last_error = PFU_ERR_SUCCESS;
    g_files[1].last_action = PFU_ACTION_NONE;

    g_file_count = PFU_NUM_SPECIAL_FILES_DEFAULT;
}

/* Public WASM exports */

WASM_EXPORT uint32_t asr_pfu_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t asr_pfu_scratch_size(void) {
    return PFU_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t asr_pfu_init(void) {
    uint32_t i;
    for (i = 0u; i < PFU_MAX_FILES; i++) {
        pfu_zero_bytes(g_files[i].source, PFU_MAX_PATH_LEN);
        pfu_zero_bytes(g_files[i].dest, PFU_MAX_PATH_LEN);
        pfu_zero_bytes(g_files[i].temp, PFU_MAX_PATH_LEN);
        g_files[i].file_size = 0u;
        g_files[i].version_major = 0u;
        g_files[i].version_minor = 0u;
        g_files[i].flags = 0u;
        g_files[i].last_error = PFU_ERR_SUCCESS;
        g_files[i].last_action = PFU_ACTION_NONE;
    }
    for (i = 0u; i < PFU_MAX_SIF_ENTRIES; i++) {
        g_sif_entries[i].active = 0u;
        g_sif_entries[i].system_key = 0u;
        g_sif_entries[i].seq_number = 0u;
        g_sif_entries[i].action_on_completion = 0u;
        pfu_zero_bytes(g_sif_entries[i].command, PFU_MAX_CMD_LEN);
        pfu_zero_bytes(g_sif_entries[i].params, PFU_MAX_PARAM_LEN);
    }
    pfu_zero_bytes(g_scratch, PFU_SCRATCH_SIZE);
    pfu_zero_bytes(g_sysroot, PFU_MAX_PATH_LEN);
    pfu_zero_bytes(g_last_reg_data, PFU_REGISTER_BUF_CHARS);
    pfu_str_copy(g_sysroot, PFU_MAX_PATH_LEN, STR_DEFAULT_SYSROOT);

    g_sif_count = 0u;
    g_state = PFU_STATE_IDLE;
    g_mode = PFU_MODE_INVALID;
    g_privileges = PFU_PRIV_NONE;
    g_asr_context = 0u;
    g_last_error = PFU_ERR_SUCCESS;
    g_backups_ok = 0u;
    g_restores_ok = 0u;
    g_failures = 0u;
    g_skipped = 0u;
    g_total_chunks = 0u;
    g_total_bytes = 0u;

    pfu_seed_builtins();
    g_initialized = 1u;
    return PFU_ERR_SUCCESS;
}

WASM_EXPORT uint32_t asr_pfu_reset(void) {
    return asr_pfu_init();
}

WASM_EXPORT uint32_t asr_pfu_copy_buffer_size(void) {
    return PFU_CB_COPY_BUFFER;
}

WASM_EXPORT uint32_t asr_pfu_get_file_count(void) {
    if (!g_initialized) {
        asr_pfu_init();
    }
    return g_file_count;
}

WASM_EXPORT uint32_t asr_pfu_get_sif_count(void) {
    if (!g_initialized) {
        asr_pfu_init();
    }
    return g_sif_count;
}

WASM_EXPORT uint32_t asr_pfu_get_state(void) {
    return g_state;
}

WASM_EXPORT uint32_t asr_pfu_get_mode(void) {
    return g_mode;
}

WASM_EXPORT uint32_t asr_pfu_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t asr_pfu_get_context(void) {
    return g_asr_context;
}

WASM_EXPORT uint32_t asr_pfu_set_privileges(uint32_t priv_mask) {
    g_privileges = priv_mask & PFU_PRIV_BOTH;
    return g_privileges;
}

WASM_EXPORT uint32_t asr_pfu_get_privileges(void) {
    return g_privileges;
}

WASM_EXPORT uint32_t asr_pfu_set_systemroot(uint32_t ptr, uint32_t len) {
    if (!g_initialized) {
        asr_pfu_init();
    }
    if (ptr == 0u || len == 0u || len >= PFU_MAX_PATH_LEN) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return PFU_ERR_INVALID_PARAMETER;
    }
    pfu_str_copy_n(g_sysroot, PFU_MAX_PATH_LEN, (const uint8_t *)(uintptr_t)ptr, len);
    g_last_error = PFU_ERR_SUCCESS;
    return PFU_ERR_SUCCESS;
}

/* Expand %systemroot% (case-insensitive) into out_ptr; returns written length */
WASM_EXPORT uint32_t asr_pfu_expand_env(uint32_t src_ptr, uint32_t src_len, uint32_t out_ptr, uint32_t out_cap) {
    const uint8_t *src;
    uint8_t *out;
    uint32_t i = 0u;
    uint32_t pos = 0u;
    uint32_t var_len;

    if (!g_initialized) {
        asr_pfu_init();
    }
    if (src_ptr == 0u || out_ptr == 0u || out_cap == 0u) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return 0u;
    }
    src = (const uint8_t *)(uintptr_t)src_ptr;
    out = (uint8_t *)(uintptr_t)out_ptr;
    var_len = pfu_str_len(STR_SYSROOT_VAR);

    while (i < src_len && src[i] != 0u) {
        if (i + var_len <= src_len && pfu_str_iprefix(&src[i], STR_SYSROOT_VAR, var_len)) {
            pos = pfu_append_str(out, out_cap, pos, g_sysroot);
            i += var_len;
        } else {
            if (pos + 1u >= out_cap) {
                g_last_error = PFU_ERR_INSUFFICIENT_BUFFER;
                out[pos] = 0u;
                return pos;
            }
            out[pos] = src[i];
            pos++;
            i++;
        }
    }
    out[pos] = 0u;
    g_last_error = PFU_ERR_SUCCESS;
    return pos;
}

/* Query well-known constants into caller buffer */
WASM_EXPORT uint32_t asr_pfu_get_error_file_path(uint32_t out_ptr, uint32_t out_cap) {
    if (out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    return pfu_str_copy((uint8_t *)(uintptr_t)out_ptr, out_cap, STR_ERROR_PATH);
}

WASM_EXPORT uint32_t asr_pfu_get_register_key(uint32_t out_ptr, uint32_t out_cap) {
    if (out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    return pfu_str_copy((uint8_t *)(uintptr_t)out_ptr, out_cap, STR_REG_KEY);
}

WASM_EXPORT uint32_t asr_pfu_get_register_name(uint32_t out_ptr, uint32_t out_cap) {
    if (out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    return pfu_str_copy((uint8_t *)(uintptr_t)out_ptr, out_cap, STR_REG_NAME);
}

/* Read built-in or registered special file paths (kind: 0=source, 1=dest, 2=temp) */
WASM_EXPORT uint32_t asr_pfu_get_file_path(uint32_t index, uint32_t kind, uint32_t out_ptr, uint32_t out_cap) {
    const uint8_t *src;
    if (!g_initialized) {
        asr_pfu_init();
    }
    if (index >= g_file_count || out_ptr == 0u || out_cap == 0u) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return 0u;
    }
    if (kind == 0u) {
        src = g_files[index].source;
    } else if (kind == 1u) {
        src = g_files[index].dest;
    } else if (kind == 2u) {
        src = g_files[index].temp;
    } else {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return 0u;
    }
    g_last_error = PFU_ERR_SUCCESS;
    return pfu_str_copy((uint8_t *)(uintptr_t)out_ptr, out_cap, src);
}

/* Validate a Windows/ASR protected file path (non-empty, no null, no invalid wildcards) */
WASM_EXPORT uint32_t asr_pfu_validate_path(uint32_t ptr, uint32_t len) {
    const uint8_t *s;
    uint32_t i;
    if (ptr == 0u || len == 0u || len >= PFU_MAX_PATH_LEN) {
        return 0u;
    }
    s = (const uint8_t *)(uintptr_t)ptr;
    for (i = 0u; i < len; i++) {
        uint8_t c = s[i];
        if (c < 32u || c == (uint8_t)'*' || c == (uint8_t)'?' || c == (uint8_t)'<' ||
            c == (uint8_t)'>' || c == (uint8_t)'|' || c == (uint8_t)'"') {
            return 0u;
        }
    }
    return 1u;
}

/* Add a custom protected file entry; returns index or 0xFFFFFFFF on failure */
WASM_EXPORT uint32_t asr_pfu_add_file(
    uint32_t src_ptr, uint32_t src_len,
    uint32_t dst_ptr, uint32_t dst_len,
    uint32_t tmp_ptr, uint32_t tmp_len,
    uint32_t file_size,
    uint32_t ver_major,
    uint32_t ver_minor
) {
    uint32_t idx;
    if (!g_initialized) {
        asr_pfu_init();
    }
    if (g_file_count >= PFU_MAX_FILES) {
        g_last_error = PFU_ERR_INSUFFICIENT_BUFFER;
        return 0xFFFFFFFFu;
    }
    if (!asr_pfu_validate_path(src_ptr, src_len) ||
        !asr_pfu_validate_path(dst_ptr, dst_len) ||
        !asr_pfu_validate_path(tmp_ptr, tmp_len)) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return 0xFFFFFFFFu;
    }
    idx = g_file_count;
    pfu_str_copy_n(g_files[idx].source, PFU_MAX_PATH_LEN, (const uint8_t *)(uintptr_t)src_ptr, src_len);
    pfu_str_copy_n(g_files[idx].dest, PFU_MAX_PATH_LEN, (const uint8_t *)(uintptr_t)dst_ptr, dst_len);
    pfu_str_copy_n(g_files[idx].temp, PFU_MAX_PATH_LEN, (const uint8_t *)(uintptr_t)tmp_ptr, tmp_len);
    g_files[idx].file_size = file_size;
    g_files[idx].version_major = ver_major;
    g_files[idx].version_minor = ver_minor;
    g_files[idx].flags = PFU_FLAG_ACTIVE;
    g_files[idx].last_error = PFU_ERR_SUCCESS;
    g_files[idx].last_action = PFU_ACTION_NONE;
    g_file_count++;
    g_last_error = PFU_ERR_SUCCESS;
    return idx;
}

WASM_EXPORT uint32_t asr_pfu_set_file_meta(uint32_t index, uint32_t file_size, uint32_t ver_major, uint32_t ver_minor) {
    if (!g_initialized) {
        asr_pfu_init();
    }
    if (index >= g_file_count) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return PFU_ERR_INVALID_PARAMETER;
    }
    g_files[index].file_size = file_size;
    g_files[index].version_major = ver_major;
    g_files[index].version_minor = ver_minor;
    g_last_error = PFU_ERR_SUCCESS;
    return PFU_ERR_SUCCESS;
}

WASM_EXPORT uint32_t asr_pfu_get_file_flags(uint32_t index) {
    if (!g_initialized || index >= g_file_count) {
        return 0u;
    }
    return g_files[index].flags;
}

WASM_EXPORT uint32_t asr_pfu_get_file_last_action(uint32_t index) {
    if (!g_initialized || index >= g_file_count) {
        return PFU_ACTION_NONE;
    }
    return g_files[index].last_action;
}

/* Compute number of 1 MB BackupRead/BackupWrite chunks required for a file */
WASM_EXPORT uint32_t asr_pfu_calc_copy_chunks(uint32_t file_size) {
    if (file_size == 0u) {
        return 0u;
    }
    return (file_size + (PFU_CB_COPY_BUFFER - 1u)) / PFU_CB_COPY_BUFFER;
}

/* Validate NT 5.1 version match (major must match; minor >= required) */
WASM_EXPORT uint32_t asr_pfu_check_version(uint32_t major, uint32_t minor, uint32_t req_major, uint32_t req_minor) {
    if (major != req_major) {
        return 0u;
    }
    return (minor >= req_minor) ? 1u : 0u;
}

/* Classify recovery action for a protected file entry */
WASM_EXPORT uint32_t asr_pfu_classify_action(
    uint32_t mode,
    uint32_t priv_mask,
    uint32_t src_exists,
    uint32_t dst_exists,
    uint32_t ver_ok
) {
    if (mode != PFU_MODE_BACKUP && mode != PFU_MODE_RESTORE) {
        return PFU_ACTION_ERROR_INVALID;
    }
    if ((priv_mask & PFU_PRIV_BOTH) != PFU_PRIV_BOTH) {
        return PFU_ACTION_ERROR_NO_PRIV;
    }
    if (!ver_ok) {
        return PFU_ACTION_ERROR_VERSION;
    }
    if (mode == PFU_MODE_BACKUP) {
        if (!src_exists) {
            return PFU_ACTION_ERROR_INVALID;
        }
        return PFU_ACTION_BACKUP_COPY;
    }
    /* RESTORE mode: MoveFileEx(dest, temp, MOVEFILE_REPLACE_EXISTING) then CopyFile(src, dest, FALSE) */
    if (!src_exists) {
        return PFU_ACTION_ERROR_INVALID;
    }
    return dst_exists ? PFU_ACTION_RESTORE_REPLACE : PFU_ACTION_RESTORE_FRESH;
}

/* Execute simulated state transition for one entry and record stats */
WASM_EXPORT uint32_t asr_pfu_process_entry(
    uint32_t index,
    uint32_t mode,
    uint32_t src_exists,
    uint32_t dst_exists,
    uint32_t req_major,
    uint32_t req_minor
) {
    uint32_t ver_ok;
    uint32_t action;
    uint32_t chunks;

    if (!g_initialized) {
        asr_pfu_init();
    }
    if (index >= g_file_count) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        g_failures++;
        return PFU_ACTION_ERROR_INVALID;
    }

    ver_ok = asr_pfu_check_version(g_files[index].version_major, g_files[index].version_minor, req_major, req_minor);
    action = asr_pfu_classify_action(mode, g_privileges, src_exists, dst_exists, ver_ok);
    g_files[index].last_action = action;

    if (action == PFU_ACTION_ERROR_NO_PRIV) {
        g_files[index].flags |= PFU_FLAG_FAILED;
        g_files[index].last_error = PFU_ERR_PRIVILEGE_NOT_HELD;
        g_last_error = PFU_ERR_PRIVILEGE_NOT_HELD;
        g_failures++;
        g_state = PFU_STATE_ERROR;
        return action;
    }
    if (action == PFU_ACTION_ERROR_VERSION) {
        g_files[index].flags |= (PFU_FLAG_FAILED | PFU_FLAG_VERSION_MISMATCH);
        g_files[index].last_error = PFU_ERR_INVALID_PARAMETER;
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        g_failures++;
        g_state = PFU_STATE_ERROR;
        return action;
    }
    if (action == PFU_ACTION_ERROR_INVALID) {
        g_files[index].flags |= PFU_FLAG_FAILED;
        g_files[index].last_error = PFU_ERR_FILE_NOT_FOUND;
        g_last_error = PFU_ERR_FILE_NOT_FOUND;
        g_failures++;
        g_state = PFU_STATE_ERROR;
        return action;
    }

    if (action == PFU_ACTION_BACKUP_COPY) {
        chunks = asr_pfu_calc_copy_chunks(g_files[index].file_size);
        g_files[index].flags |= PFU_FLAG_BACKED_UP;
        g_files[index].last_error = PFU_ERR_SUCCESS;
        g_total_chunks += chunks;
        g_total_bytes += g_files[index].file_size;
        g_backups_ok++;
        g_state = PFU_STATE_BACKUP_DONE;
    } else if (action == PFU_ACTION_RESTORE_REPLACE || action == PFU_ACTION_RESTORE_FRESH) {
        if (action == PFU_ACTION_RESTORE_REPLACE) {
            g_files[index].flags |= PFU_FLAG_TEMP_RENAMED;
        }
        g_files[index].flags |= PFU_FLAG_RESTORED;
        g_files[index].last_error = PFU_ERR_SUCCESS;
        g_total_bytes += g_files[index].file_size;
        g_restores_ok++;
        g_state = PFU_STATE_RESTORE_DONE;
    } else if (action == PFU_ACTION_SKIP_UP_TO_DATE) {
        g_files[index].flags |= PFU_FLAG_SKIPPED;
        g_skipped++;
    }

    g_last_error = PFU_ERR_SUCCESS;
    return action;
}

/* Parse CLI arguments matching wmain():
 *   /backup /context=nnn
 *   /restore /sifpath="..."
 *   /register "path\to\asr_pfu.exe"
 */
WASM_EXPORT uint32_t asr_pfu_parse_cli(uint32_t arg1_ptr, uint32_t arg1_len, uint32_t arg2_ptr, uint32_t arg2_len) {
    uint8_t a1[64];
    uint8_t a2[PFU_MAX_PATH_LEN];
    uint32_t pfx_len;
    uint32_t pos;
    uint32_t ctx = 0u;

    if (!g_initialized) {
        asr_pfu_init();
    }
    if (arg1_ptr == 0u || arg1_len == 0u || arg2_ptr == 0u || arg2_len == 0u) {
        g_mode = PFU_MODE_INVALID;
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return PFU_MODE_INVALID;
    }
    pfu_str_copy_n(a1, 64u, (const uint8_t *)(uintptr_t)arg1_ptr, arg1_len);
    pfu_str_copy_n(a2, PFU_MAX_PATH_LEN, (const uint8_t *)(uintptr_t)arg2_ptr, arg2_len);

    if (pfu_str_ieq(a1, STR_BACKUP_OPT)) {
        pfx_len = pfu_str_len(STR_CONTEXT_PFX);
        if (!pfu_str_iprefix(a2, STR_CONTEXT_PFX, pfx_len)) {
            g_mode = PFU_MODE_INVALID;
            g_last_error = PFU_ERR_INVALID_PARAMETER;
            return PFU_MODE_INVALID;
        }
        pos = pfx_len;
        if (!pfu_parse_u32(a2, &pos, &ctx) || a2[pos] != 0u) {
            g_mode = PFU_MODE_INVALID;
            g_last_error = PFU_ERR_INVALID_PARAMETER;
            return PFU_MODE_INVALID;
        }
        g_asr_context = ctx;
        g_mode = PFU_MODE_BACKUP;
        g_state = PFU_STATE_BACKUP_READY;
        g_last_error = PFU_ERR_SUCCESS;
        return PFU_MODE_BACKUP;
    }

    if (pfu_str_ieq(a1, STR_RESTORE_OPT)) {
        pfx_len = pfu_str_len(STR_SIFPATH_PFX);
        if (pfu_str_iprefix(a2, STR_SIFPATH_PFX, pfx_len)) {
            g_mode = PFU_MODE_RESTORE;
            g_state = PFU_STATE_RESTORE_READY;
            g_last_error = PFU_ERR_SUCCESS;
            return PFU_MODE_RESTORE;
        }
        g_mode = PFU_MODE_INVALID;
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return PFU_MODE_INVALID;
    }

    if (pfu_str_ieq(a1, STR_REGISTER_OPT)) {
        if (arg2_len > PFU_REGISTER_MAX_APP_LEN) {
            g_mode = PFU_MODE_INVALID;
            g_last_error = PFU_ERR_INSUFFICIENT_BUFFER;
            return PFU_MODE_INVALID;
        }
        g_mode = PFU_MODE_REGISTER;
        g_state = PFU_STATE_REGISTERED;
        g_last_error = PFU_ERR_SUCCESS;
        return PFU_MODE_REGISTER;
    }

    g_mode = PFU_MODE_INVALID;
    g_last_error = PFU_ERR_INVALID_PARAMETER;
    return PFU_MODE_INVALID;
}

/* Build registry value data for PfuRegisterApp: "<app_path> /backup" */
WASM_EXPORT uint32_t asr_pfu_build_register_data(uint32_t app_ptr, uint32_t app_len, uint32_t out_ptr, uint32_t out_cap) {
    uint32_t pos = 0u;
    uint8_t *out;
    const uint8_t *app;
    uint32_t i;

    if (!g_initialized) {
        asr_pfu_init();
    }
    if (app_ptr == 0u || app_len == 0u || out_ptr == 0u || out_cap == 0u) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return 0u;
    }
    if (app_len > PFU_REGISTER_MAX_APP_LEN) {
        g_last_error = PFU_ERR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    if (app_len + 1u + pfu_str_len(STR_BACKUP_OPT) + 1u > out_cap) {
        g_last_error = PFU_ERR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    app = (const uint8_t *)(uintptr_t)app_ptr;
    out = (uint8_t *)(uintptr_t)out_ptr;
    for (i = 0u; i < app_len && app[i] != 0u; i++) {
        pos = pfu_append_char(out, out_cap, pos, app[i]);
    }
    pos = pfu_append_char(out, out_cap, pos, (uint8_t)' ');
    pos = pfu_append_str(out, out_cap, pos, STR_BACKUP_OPT);
    pfu_str_copy(g_last_reg_data, PFU_REGISTER_BUF_CHARS, out);
    g_state = PFU_STATE_REGISTERED;
    g_last_error = PFU_ERR_SUCCESS;
    return pos;
}

/* Format ASR [COMMANDS] SIF entry:
 * system-key,sequence-number,action-on-completion,"command","parameters"
 * Validates: system_key == 1, 1000 <= seq <= 4999, 0 <= action <= 1
 */
WASM_EXPORT uint32_t asr_pfu_format_sif_command(
    uint32_t system_key,
    uint32_t seq_number,
    uint32_t action_on_completion,
    uint32_t cmd_ptr, uint32_t cmd_len,
    uint32_t par_ptr, uint32_t par_len,
    uint32_t out_ptr, uint32_t out_cap
) {
    uint8_t *out;
    const uint8_t *cmd;
    const uint8_t *par;
    uint32_t pos = 0u;
    uint32_t i;

    if (out_ptr == 0u || out_cap == 0u) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return 0u;
    }
    if (system_key != PFU_SIF_SYSTEM_KEY_REQUIRED) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return 0u;
    }
    if (seq_number < PFU_SIF_SEQ_MIN || seq_number > PFU_SIF_SEQ_MAX) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return 0u;
    }
    if (action_on_completion > PFU_SIF_ACTION_MAX) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return 0u;
    }
    if (cmd_ptr == 0u || cmd_len == 0u) {
        g_last_error = PFU_ERR_INVALID_PARAMETER;
        return 0u;
    }

    out = (uint8_t *)(uintptr_t)out_ptr;
    cmd = (const uint8_t *)(uintptr_t)cmd_ptr;
    par = (const uint8_t *)(uintptr_t)par_ptr;

    pos = pfu_append_u32(out, out_cap, pos, system_key);
    pos = pfu_append_char(out, out_cap, pos, (uint8_t)',');
    pos = pfu_append_u32(out, out_cap, pos, seq_number);
    pos = pfu_append_char(out, out_cap, pos, (uint8_t)',');
    pos = pfu_append_u32(out, out_cap, pos, action_on_completion);
    pos = pfu_append_char(out, out_cap, pos, (uint8_t)',');
    pos = pfu_append_char(out, out_cap, pos, (uint8_t)'"');
    for (i = 0u; i < cmd_len && cmd[i] != 0u; i++) {
        pos = pfu_append_char(out, out_cap, pos, cmd[i]);
    }
    pos = pfu_append_char(out, out_cap, pos, (uint8_t)'"');
    pos = pfu_append_char(out, out_cap, pos, (uint8_t)',');
    pos = pfu_append_char(out, out_cap, pos, (uint8_t)'"');
    if (par_ptr != 0u) {
        for (i = 0u; i < par_len && par[i] != 0u; i++) {
            pos = pfu_append_char(out, out_cap, pos, par[i]);
        }
    }
    pos = pfu_append_char(out, out_cap, pos, (uint8_t)'"');

    g_last_error = PFU_ERR_SUCCESS;
    return pos;
}

/* Format the exact default asr_pfu.cpp [COMMANDS] line */
WASM_EXPORT uint32_t asr_pfu_format_default_sif_command(uint32_t out_ptr, uint32_t out_cap) {
    return asr_pfu_format_sif_command(
        PFU_SIF_SYSTEM_KEY_REQUIRED,
        PFU_SIF_PFU_SEQ_DEFAULT,
        PFU_SIF_PFU_ACTION_DEFAULT,
        (uint32_t)(uintptr_t)STR_DEFAULT_CMD,
        pfu_str_len(STR_DEFAULT_CMD),
        (uint32_t)(uintptr_t)STR_DEFAULT_PAR,
        pfu_str_len(STR_DEFAULT_PAR),
        out_ptr,
        out_cap
    );
}

/* Parse & validate an ASR [COMMANDS] SIF line and store into g_sif_entries if valid.
 * Returns PFU_SIF_OK (0) on success or PFU_SIF_ERR_* code on error.
 */
WASM_EXPORT uint32_t asr_pfu_parse_sif_command(uint32_t line_ptr, uint32_t line_len) {
    const uint8_t *s;
    uint32_t p = 0u;
    uint32_t sys_key = 0u;
    uint32_t seq = 0u;
    uint32_t action = 0u;
    uint8_t  cmd[PFU_MAX_CMD_LEN];
    uint8_t  par[PFU_MAX_PARAM_LEN];
    uint32_t cpos = 0u;
    uint32_t ppos = 0u;
    uint32_t idx;

    if (!g_initialized) {
        asr_pfu_init();
    }
    if (line_ptr == 0u || line_len == 0u) {
        return PFU_SIF_ERR_SYNTAX;
    }
    s = (const uint8_t *)(uintptr_t)line_ptr;
    pfu_zero_bytes(cmd, PFU_MAX_CMD_LEN);
    pfu_zero_bytes(par, PFU_MAX_PARAM_LEN);

    while (p < line_len && pfu_is_space(s[p])) { p++; }
    if (!pfu_parse_u32(s, &p, &sys_key)) { return PFU_SIF_ERR_SYNTAX; }
    if (sys_key != PFU_SIF_SYSTEM_KEY_REQUIRED) { return PFU_SIF_ERR_SYSTEM_KEY; }

    while (p < line_len && pfu_is_space(s[p])) { p++; }
    if (p >= line_len || s[p] != (uint8_t)',') { return PFU_SIF_ERR_SYNTAX; }
    p++;

    while (p < line_len && pfu_is_space(s[p])) { p++; }
    if (!pfu_parse_u32(s, &p, &seq)) { return PFU_SIF_ERR_SYNTAX; }
    if (seq < PFU_SIF_SEQ_MIN || seq > PFU_SIF_SEQ_MAX) { return PFU_SIF_ERR_SEQ_RANGE; }

    while (p < line_len && pfu_is_space(s[p])) { p++; }
    if (p >= line_len || s[p] != (uint8_t)',') { return PFU_SIF_ERR_SYNTAX; }
    p++;

    while (p < line_len && pfu_is_space(s[p])) { p++; }
    if (!pfu_parse_u32(s, &p, &action)) { return PFU_SIF_ERR_SYNTAX; }
    if (action > PFU_SIF_ACTION_MAX) { return PFU_SIF_ERR_ACTION_RANGE; }

    while (p < line_len && pfu_is_space(s[p])) { p++; }
    if (p >= line_len || s[p] != (uint8_t)',') { return PFU_SIF_ERR_SYNTAX; }
    p++;

    while (p < line_len && pfu_is_space(s[p])) { p++; }
    if (p >= line_len || s[p] != (uint8_t)'"') { return PFU_SIF_ERR_SYNTAX; }
    p++;
    while (p < line_len && s[p] != (uint8_t)'"') {
        cpos = pfu_append_char(cmd, PFU_MAX_CMD_LEN, cpos, s[p]);
        p++;
    }
    if (p >= line_len || s[p] != (uint8_t)'"') { return PFU_SIF_ERR_UNTERMINATED_QUOTE; }
    if (cpos == 0u) { return PFU_SIF_ERR_EMPTY_COMMAND; }
    p++;

    while (p < line_len && pfu_is_space(s[p])) { p++; }
    if (p < line_len && s[p] == (uint8_t)',') {
        p++;
        while (p < line_len && pfu_is_space(s[p])) { p++; }
        if (p >= line_len || s[p] != (uint8_t)'"') { return PFU_SIF_ERR_SYNTAX; }
        p++;
        while (p < line_len && s[p] != (uint8_t)'"') {
            ppos = pfu_append_char(par, PFU_MAX_PARAM_LEN, ppos, s[p]);
            p++;
        }
        if (p >= line_len || s[p] != (uint8_t)'"') { return PFU_SIF_ERR_UNTERMINATED_QUOTE; }
    }

    if (g_sif_count >= PFU_MAX_SIF_ENTRIES) {
        return PFU_SIF_ERR_BUFFER_TOO_SMALL;
    }

    idx = g_sif_count;
    g_sif_entries[idx].active = 1u;
    g_sif_entries[idx].system_key = sys_key;
    g_sif_entries[idx].seq_number = seq;
    g_sif_entries[idx].action_on_completion = action;
    pfu_str_copy(g_sif_entries[idx].command, PFU_MAX_CMD_LEN, cmd);
    pfu_str_copy(g_sif_entries[idx].params, PFU_MAX_PARAM_LEN, par);
    g_sif_count++;
    return PFU_SIF_OK;
}

WASM_EXPORT uint32_t asr_pfu_get_sif_seq(uint32_t index) {
    if (!g_initialized || index >= g_sif_count) {
        return 0u;
    }
    return g_sif_entries[index].seq_number;
}

WASM_EXPORT uint32_t asr_pfu_get_sif_action(uint32_t index) {
    if (!g_initialized || index >= g_sif_count) {
        return 0xFFFFFFFFu;
    }
    return g_sif_entries[index].action_on_completion;
}

/* Format error log line matching PfuLogErrorMessage():
 *   "\r\n[YYYY/MM/DD HH:MM:SS ASR_PFU] (ERROR) <msg>"
 * Truncates message to 964 chars and total buffer to 1023 + NUL.
 */
WASM_EXPORT uint32_t asr_pfu_format_error_log(
    uint32_t year, uint32_t month, uint32_t day,
    uint32_t hour, uint32_t minute, uint32_t second,
    uint32_t msg_ptr, uint32_t msg_len,
    uint32_t out_ptr, uint32_t out_cap
) {
    uint8_t *out;
    const uint8_t *msg;
    uint32_t cap = out_cap;
    uint32_t pos = 0u;
    uint32_t limit;
    uint32_t i;

    if (out_ptr == 0u || out_cap == 0u || msg_ptr == 0u) {
        return 0u;
    }
    if (cap > PFU_ERROR_LOG_BUF_CHARS) {
        cap = PFU_ERROR_LOG_BUF_CHARS;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    msg = (const uint8_t *)(uintptr_t)msg_ptr;

    pos = pfu_append_str(out, cap, pos, (const uint8_t *)"\r\n[");
    pos = pfu_append_u32_pad(out, cap, pos, year % 10000u, 4u);
    pos = pfu_append_char(out, cap, pos, (uint8_t)'/');
    pos = pfu_append_u32_pad(out, cap, pos, month % 100u, 2u);
    pos = pfu_append_char(out, cap, pos, (uint8_t)'/');
    pos = pfu_append_u32_pad(out, cap, pos, day % 100u, 2u);
    pos = pfu_append_char(out, cap, pos, (uint8_t)' ');
    pos = pfu_append_u32_pad(out, cap, pos, hour % 100u, 2u);
    pos = pfu_append_char(out, cap, pos, (uint8_t)':');
    pos = pfu_append_u32_pad(out, cap, pos, minute % 100u, 2u);
    pos = pfu_append_char(out, cap, pos, (uint8_t)':');
    pos = pfu_append_u32_pad(out, cap, pos, second % 100u, 2u);
    pos = pfu_append_str(out, cap, pos, (const uint8_t *)" ASR_PFU] (ERROR) ");

    limit = (msg_len > PFU_ERROR_MSG_MAX_CHARS) ? PFU_ERROR_MSG_MAX_CHARS : msg_len;
    for (i = 0u; i < limit && msg[i] != 0u; i++) {
        if (pos + 1u >= cap) {
            break;
        }
        out[pos] = msg[i];
        pos++;
    }
    out[pos] = 0u;
    return pos;
}

/* Stats getters */
WASM_EXPORT uint32_t asr_pfu_get_stats_backups(void) { return g_backups_ok; }
WASM_EXPORT uint32_t asr_pfu_get_stats_restores(void) { return g_restores_ok; }
WASM_EXPORT uint32_t asr_pfu_get_stats_failures(void) { return g_failures; }
WASM_EXPORT uint32_t asr_pfu_get_stats_skipped(void) { return g_skipped; }
WASM_EXPORT uint32_t asr_pfu_get_stats_chunks(void) { return g_total_chunks; }
WASM_EXPORT uint32_t asr_pfu_get_stats_bytes(void) { return g_total_bytes; }
