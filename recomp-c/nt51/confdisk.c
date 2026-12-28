/*
 * Standalone freestanding C -> WASM port of NT 5.1 confdisk.exe ASR
 * disk-config confirmation helper, recovery app list sorter, critical
 * volume table, FRS iterator state machine, and disk confirmation validator.
 *
 * Source references (Microsoft Windows XP SP1):
 *   base/fs/utils/asrtools/confdisk/confdisk.h
 *   base/fs/utils/asrtools/confdisk/confdisk.cpp
 *   base/fs/utils/asrtools/confdisk/critdrv.h
 *   base/fs/utils/asrtools/confdisk/critdrv.cpp
 *   base/fs/utils/asrtools/confdisk/resource.h
 *
 * ABI notes:
 *   - Exported scalar parameters use uint32_t (no signext i8).
 *   - Large buffers are static globals to respect the 64 KiB wasm stack.
 *   - Byte loops are used instead of memcpy/memset/struct copies.
 *   - Only 32-bit arithmetic is used (no __multi3).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Resource IDs from resource.h */
#define CONFDISK_IDS_GENERIC_ERROR 1u
#define CONFDISK_IDS_ERROR_USAGE   2u

/* BUFFER_LENGTH from confdisk.h */
#define CONFDISK_BUFFER_LENGTH 1024u

/* Win32 error codes used in confdisk.cpp */
#define CONFDISK_ERROR_SUCCESS             0u
#define CONFDISK_ERROR_INVALID_DATA        13u
#define CONFDISK_ERROR_INVALID_PARAMETER   87u
#define CONFDISK_ERROR_INSUFFICIENT_BUFFER 122u
#define CONFDISK_ERROR_PRIVILEGE_NOT_HELD  1314u

/* File attributes used in critdrv.cpp TryAddVolumeToList */
#define CONFDISK_INVALID_FILE_ATTRIBUTES 0xFFFFFFFFu
#define CONFDISK_FILE_ATTR_REPARSE_POINT 0x00000400u

/* SIF_COMMANDS_FIELD_INDEX from confdisk.h */
#define CONFDISK_FIELD_CMD_KEY         0u
#define CONFDISK_FIELD_SYSTEM_KEY      1u
#define CONFDISK_FIELD_SEQUENCE_NUMBER 2u
#define CONFDISK_FIELD_CRITICAL_APP    3u
#define CONFDISK_FIELD_CMD_STRING      4u
#define CONFDISK_FIELD_CMD_PARAMS      5u
#define CONFDISK_FIELD_NUM_FIELDS      6u

/* Sequence number cutoff from AsrpBuildRecoveryAppList (confdisk.cpp) */
#define CONFDISK_MAX_RESTORE_SEQ 4000u

/* Command-line modes from wmain (confdisk.cpp) */
#define CONFDISK_MODE_NONE    0u
#define CONFDISK_MODE_SAVE    1u
#define CONFDISK_MODE_RESTORE 2u

/* CFRSIter states from critdrv.h */
#define CONFDISK_FRS_ITER_NOT_STARTED 0u
#define CONFDISK_FRS_ITER_STARTED     1u
#define CONFDISK_FRS_ITER_COMPLETE    2u

/* 7 required ntfrsapi.dll entry points in CFRSIter::Init (critdrv.cpp) */
#define CONFDISK_FRS_FN_ALL_MASK 0x7Fu

/* Growth increments and link size from critdrv.h */
#define CONFDISK_PATHS_GROW_INC   8u
#define CONFDISK_VOLUMES_GROW_INC 4u
#define CONFDISK_WSTRING_LINK_LEN 2040u

/* Confirmation state flags */
#define CONFDISK_FLAG_ERROR_MSG_DONE (1u << 0)
#define CONFDISK_FLAG_BACKUP_PRIV    (1u << 1)
#define CONFDISK_FLAG_ENV_SET        (1u << 2)
#define CONFDISK_FLAG_FRS_INIT       (1u << 3)
#define CONFDISK_FLAG_AUTO_EXTEND    (1u << 4)
#define CONFDISK_FLAG_ALL_OR_NOTHING (1u << 5)

/* Disk check result bits */
#define CONFDISK_DISK_SIG_MATCH   (1u << 0)
#define CONFDISK_DISK_SIZE_OK     (1u << 1)
#define CONFDISK_DISK_SIZE_EXACT  (1u << 2)
#define CONFDISK_DISK_CONFIRMED   (1u << 3)

/* Static buffer capacities */
#define CONFDISK_IN_CAP        4096u
#define CONFDISK_OUT_CAP       8192u
#define CONFDISK_MAX_PATHS     32u
#define CONFDISK_MAX_VOLUMES   16u
#define CONFDISK_MAX_ENTRY_LEN 256u

/* Static recovery app list capacities (ASR_RECOVERY_APP_LIST) */
#define CONFDISK_MAX_APPS      32u
#define CONFDISK_APP_CMD_CAP   192u
#define CONFDISK_APP_PARAM_CAP 128u
#define CONFDISK_INVALID_INDEX 0xFFFFFFFFu

/* Prefix constants from critdrv.cpp */
static const char g_volume_root_name[] = "\\\\?\\GlobalRoot\\Device\\";
#define CONFDISK_VOLUME_ROOT_NAME_LEN 22u

static const char g_sifpath_switch[] = " /sifpath=";
#define CONFDISK_SIFPATH_SWITCH_LEN 10u

/* Exact 10 service database entries from x_rgdbparms[] in critdrv.cpp */
#define CONFDISK_DBPARAM_COUNT 10u

static const char *const g_dbparam_paths[CONFDISK_DBPARAM_COUNT] = {
    "CertSvc\\Configuration",
    "CertSvc\\Configuration",
    "CertSvc\\Configuration",
    "CertSvc\\Configuration",
    "DHCPServer\\Parameters",
    "DHCPServer\\Parameters",
    "DHCPServer\\Parameters",
    "NTDS\\Parameters",
    "NTDS\\Parameters",
    "Ntfrs\\Parameters\\Replica Sets"
};

static const char *const g_dbparam_values[CONFDISK_DBPARAM_COUNT] = {
    "DBDirectory",
    "DBLogDirectory",
    "DBSystemDirectory",
    "DBTempDirectory",
    "DatabasePath",
    "DatabaseName",
    "BackupDatabasePath",
    "Database backup path",
    "Databases log files path",
    "Database Directory"
};

/* Freestanding ASR_RECOVERY_APP_NODE storage */
struct confdisk_app_node {
    uint32_t next;
    uint32_t in_use;
    uint32_t system_key;
    uint32_t sequence_number;
    uint32_t critical_app;
    uint32_t cmd_len;
    uint32_t params_len;
    uint8_t cmd[CONFDISK_APP_CMD_CAP];
    uint8_t params[CONFDISK_APP_PARAM_CAP];
};

/* Static state (kept off the 64 KiB wasm stack) */
static uint8_t g_in_buf[CONFDISK_IN_CAP];
static uint8_t g_out_buf[CONFDISK_OUT_CAP];

static uint32_t g_flags;
static uint32_t g_last_error;
static uint32_t g_frs_state;
static uint32_t g_mode;

static uint8_t g_paths[CONFDISK_MAX_PATHS][CONFDISK_MAX_ENTRY_LEN];
static uint32_t g_path_lens[CONFDISK_MAX_PATHS];
static uint32_t g_path_count;

static uint8_t g_volumes[CONFDISK_MAX_VOLUMES][CONFDISK_MAX_ENTRY_LEN];
static uint32_t g_volume_lens[CONFDISK_MAX_VOLUMES];
static uint32_t g_volume_count;

static struct confdisk_app_node g_apps[CONFDISK_MAX_APPS];
static uint32_t g_app_head;
static uint32_t g_app_count;

static uint32_t g_last_pop_syskey;
static uint32_t g_last_pop_seq;
static uint32_t g_last_pop_crit;

/* Stats */
static uint32_t g_stat_apps_inserted;
static uint32_t g_stat_apps_skipped;
static uint32_t g_stat_apps_popped;
static uint32_t g_stat_disk_checks;
static uint32_t g_stat_disk_confirmed;
static uint32_t g_stat_errors;

/* Static byte helpers (avoid emitting memcpy/memset) */
static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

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

static uint32_t eq_icase_n(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t starts_with_icase(const uint8_t *s, uint32_t slen, const char *prefix, uint32_t plen) {
    uint32_t i;
    if (slen < plen) {
        return 0u;
    }
    for (i = 0u; i < plen; i++) {
        if (ascii_lower(s[i]) != ascii_lower((uint8_t)prefix[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t write_cstr_out(const char *s) {
    uint32_t n = cstr_len(s);
    uint32_t i;
    if (n >= CONFDISK_OUT_CAP) {
        n = CONFDISK_OUT_CAP - 1u;
    }
    for (i = 0u; i < n; i++) {
        g_out_buf[i] = (uint8_t)s[i];
    }
    g_out_buf[n] = 0u;
    return n;
}

static void record_error(uint32_t err) {
    g_last_error = err;
    if (err != CONFDISK_ERROR_SUCCESS) {
        g_stat_errors++;
        g_flags |= CONFDISK_FLAG_ERROR_MSG_DONE;
    }
}

static uint32_t is_volume_root_buf(const uint8_t *buf, uint32_t len) {
    /* critdrv.cpp AddPath: x:\ or \\?\GlobalRoot\Device\<...> */
    if (len == 3u && buf[1] == (uint8_t)':' && buf[2] == (uint8_t)'\\') {
        uint8_t d = ascii_lower(buf[0]);
        if (d >= (uint8_t)'a' && d <= (uint8_t)'z') {
            return 1u;
        }
    }
    if (len > CONFDISK_VOLUME_ROOT_NAME_LEN &&
        starts_with_icase(buf, len, g_volume_root_name, CONFDISK_VOLUME_ROOT_NAME_LEN)) {
        return 1u;
    }
    return 0u;
}

static uint32_t add_volume_unique(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t out_len = len;
    uint8_t norm[CONFDISK_MAX_ENTRY_LEN];

    if (len == 0u || len >= CONFDISK_MAX_ENTRY_LEN) {
        return 0u;
    }

    copy_bytes(norm, buf, len);

    /* critdrv.cpp GetVolumeList: replace \\?\ with \??\ */
    if (out_len >= 4u &&
        norm[0] == (uint8_t)'\\' &&
        norm[1] == (uint8_t)'\\' &&
        norm[2] == (uint8_t)'?' &&
        norm[3] == (uint8_t)'\\') {
        norm[1] = (uint8_t)'?';
        norm[2] = (uint8_t)'?';
    }

    /* critdrv.cpp GetVolumeList: delete trailing backslash if it exists */
    if (out_len > 0u && norm[out_len - 1u] == (uint8_t)'\\') {
        out_len--;
    }
    if (out_len == 0u) {
        return 0u;
    }
    norm[out_len] = 0u;

    for (i = 0u; i < g_volume_count; i++) {
        if (eq_icase_n(g_volumes[i], g_volume_lens[i], norm, out_len)) {
            return 0u;
        }
    }
    if (g_volume_count >= CONFDISK_MAX_VOLUMES) {
        record_error(CONFDISK_ERROR_INSUFFICIENT_BUFFER);
        return 0u;
    }
    copy_bytes(g_volumes[g_volume_count], norm, out_len);
    g_volumes[g_volume_count][out_len] = 0u;
    g_volume_lens[g_volume_count] = out_len;
    g_volume_count++;
    return 1u;
}

static uint32_t alloc_app_slot(void) {
    uint32_t i;
    for (i = 0u; i < CONFDISK_MAX_APPS; i++) {
        if (g_apps[i].in_use == 0u) {
            return i;
        }
    }
    return CONFDISK_INVALID_INDEX;
}

/* ---------------- Exported WASM API ---------------- */

WASM_EXPORT uint32_t confdisk_in_ptr(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

WASM_EXPORT uint32_t confdisk_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t confdisk_in_cap(void) {
    return CONFDISK_IN_CAP;
}

WASM_EXPORT uint32_t confdisk_out_cap(void) {
    return CONFDISK_OUT_CAP;
}

WASM_EXPORT void confdisk_reset(void) {
    uint32_t i;
    g_flags = CONFDISK_FLAG_AUTO_EXTEND;
    g_last_error = CONFDISK_ERROR_SUCCESS;
    g_frs_state = CONFDISK_FRS_ITER_NOT_STARTED;
    g_mode = CONFDISK_MODE_NONE;

    g_path_count = 0u;
    for (i = 0u; i < CONFDISK_MAX_PATHS; i++) {
        g_path_lens[i] = 0u;
    }

    g_volume_count = 0u;
    for (i = 0u; i < CONFDISK_MAX_VOLUMES; i++) {
        g_volume_lens[i] = 0u;
    }

    g_app_head = CONFDISK_INVALID_INDEX;
    g_app_count = 0u;
    for (i = 0u; i < CONFDISK_MAX_APPS; i++) {
        g_apps[i].next = CONFDISK_INVALID_INDEX;
        g_apps[i].in_use = 0u;
        g_apps[i].system_key = 0u;
        g_apps[i].sequence_number = 0u;
        g_apps[i].critical_app = 0u;
        g_apps[i].cmd_len = 0u;
        g_apps[i].params_len = 0u;
    }

    g_last_pop_syskey = 0u;
    g_last_pop_seq = 0u;
    g_last_pop_crit = 0u;

    g_stat_apps_inserted = 0u;
    g_stat_apps_skipped = 0u;
    g_stat_apps_popped = 0u;
    g_stat_disk_checks = 0u;
    g_stat_disk_confirmed = 0u;
    g_stat_errors = 0u;

    zero_bytes(g_in_buf, 64u);
    zero_bytes(g_out_buf, 64u);
}

WASM_EXPORT uint32_t confdisk_set_flags(uint32_t flags) {
    g_flags = flags;
    return g_flags;
}

WASM_EXPORT uint32_t confdisk_get_flags(void) {
    return g_flags;
}

WASM_EXPORT uint32_t confdisk_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t confdisk_parse_mode(uint32_t cmd_len, uint32_t argc) {
    /*
     * Matches wmain() argument dispatch in confdisk.cpp:
     *   /save, -save, save       (argc >= 2)
     *   /restore, -restore, restore (argc >= 3)
     */
    static const uint8_t s_save[] = "save";
    static const uint8_t s_restore[] = "restore";
    const uint8_t *p = g_in_buf;
    uint32_t len = cmd_len;

    if (len > CONFDISK_IN_CAP) {
        len = CONFDISK_IN_CAP;
    }
    if (len > 0u && (p[0] == (uint8_t)'/' || p[0] == (uint8_t)'-')) {
        p++;
        len--;
    }

    if (argc >= 2u && eq_icase_n(p, len, s_save, 4u)) {
        g_mode = CONFDISK_MODE_SAVE;
        g_last_error = CONFDISK_ERROR_SUCCESS;
        return CONFDISK_MODE_SAVE;
    }
    if (argc >= 3u && eq_icase_n(p, len, s_restore, 7u)) {
        g_mode = CONFDISK_MODE_RESTORE;
        g_last_error = CONFDISK_ERROR_SUCCESS;
        return CONFDISK_MODE_RESTORE;
    }

    g_mode = CONFDISK_MODE_NONE;
    record_error(CONFDISK_ERROR_INVALID_PARAMETER);
    return CONFDISK_MODE_NONE;
}

WASM_EXPORT uint32_t confdisk_is_volume_root(uint32_t path_len) {
    uint32_t len = path_len;
    if (len > CONFDISK_IN_CAP) {
        len = CONFDISK_IN_CAP;
    }
    return is_volume_root_buf(g_in_buf, len);
}

WASM_EXPORT uint32_t confdisk_add_path(uint32_t path_len, uint32_t file_attr, uint32_t is_root) {
    /*
     * Matches CVolumeList::AddPath and TryAddVolumeToList (critdrv.cpp).
     * Returns:
     *   0 = duplicate or invalid
     *   1 = path added (not a volume root or reparse point)
     *   2 = path and normalized volume added
     */
    uint32_t i;
    uint32_t len = path_len;
    uint32_t treat_as_root = is_root;

    if (len == 0u || len >= CONFDISK_MAX_ENTRY_LEN || len > CONFDISK_IN_CAP) {
        record_error(CONFDISK_ERROR_INVALID_PARAMETER);
        return 0u;
    }

    for (i = 0u; i < g_path_count; i++) {
        if (eq_icase_n(g_paths[i], g_path_lens[i], g_in_buf, len)) {
            return 0u;
        }
    }
    if (g_path_count >= CONFDISK_MAX_PATHS) {
        record_error(CONFDISK_ERROR_INSUFFICIENT_BUFFER);
        return 0u;
    }

    copy_bytes(g_paths[g_path_count], g_in_buf, len);
    g_paths[g_path_count][len] = 0u;
    g_path_lens[g_path_count] = len;
    g_path_count++;

    if (!treat_as_root) {
        treat_as_root = is_volume_root_buf(g_in_buf, len);
    }
    if (treat_as_root) {
        if (add_volume_unique(g_in_buf, len)) {
            return 2u;
        }
        return 1u;
    }

    if (file_attr != CONFDISK_INVALID_FILE_ATTRIBUTES &&
        (file_attr & CONFDISK_FILE_ATTR_REPARSE_POINT) != 0u) {
        if (add_volume_unique(g_in_buf, len)) {
            return 2u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t confdisk_get_volume_list(void) {
    /*
     * Serializes CVolumeList as MULTI_SZ (NUL-separated, double-NUL terminated)
     * into g_out_buf. Returns total byte length including trailing double NUL.
     */
    uint32_t i;
    uint32_t pos = 0u;
    for (i = 0u; i < g_volume_count; i++) {
        uint32_t n = g_volume_lens[i];
        if (pos + n + 2u > CONFDISK_OUT_CAP) {
            record_error(CONFDISK_ERROR_INSUFFICIENT_BUFFER);
            break;
        }
        copy_bytes(g_out_buf + pos, g_volumes[i], n);
        pos += n;
        g_out_buf[pos++] = 0u;
    }
    if (pos < CONFDISK_OUT_CAP) {
        g_out_buf[pos++] = 0u;
    }
    return pos;
}

WASM_EXPORT uint32_t confdisk_get_dbparam_count(void) {
    return CONFDISK_DBPARAM_COUNT;
}

WASM_EXPORT uint32_t confdisk_get_dbparam_path(uint32_t idx) {
    if (idx >= CONFDISK_DBPARAM_COUNT) {
        record_error(CONFDISK_ERROR_INVALID_PARAMETER);
        return 0u;
    }
    return write_cstr_out(g_dbparam_paths[idx]);
}

WASM_EXPORT uint32_t confdisk_get_dbparam_value(uint32_t idx) {
    if (idx >= CONFDISK_DBPARAM_COUNT) {
        record_error(CONFDISK_ERROR_INVALID_PARAMETER);
        return 0u;
    }
    return write_cstr_out(g_dbparam_values[idx]);
}

WASM_EXPORT uint32_t confdisk_app_insert(
    uint32_t system_key,
    uint32_t seq_num,
    uint32_t critical_app,
    uint32_t cmd_len,
    uint32_t params_len
) {
    /*
     * Matches AsrpBuildRecoveryAppList + AsrpInsertNodeToList (confdisk.cpp).
     * Reads cmd bytes at g_in_buf[0..cmd_len) and params bytes immediately
     * after at g_in_buf[cmd_len..cmd_len+params_len).
     * Skips entries with SequenceNumber >= 4000 (returns 2).
     * Inserts valid entries sorted ascending by SequenceNumber (returns 1).
     */
    uint32_t slot;
    uint32_t prev;
    uint32_t curr;

    if (seq_num >= CONFDISK_MAX_RESTORE_SEQ) {
        g_stat_apps_skipped++;
        return 2u;
    }
    if (system_key != 1u || cmd_len == 0u || cmd_len >= CONFDISK_APP_CMD_CAP ||
        params_len >= CONFDISK_APP_PARAM_CAP || cmd_len + params_len > CONFDISK_IN_CAP) {
        record_error(CONFDISK_ERROR_INVALID_DATA);
        return 0u;
    }

    slot = alloc_app_slot();
    if (slot == CONFDISK_INVALID_INDEX) {
        record_error(CONFDISK_ERROR_INSUFFICIENT_BUFFER);
        return 0u;
    }

    g_apps[slot].in_use = 1u;
    g_apps[slot].system_key = system_key;
    g_apps[slot].sequence_number = seq_num;
    g_apps[slot].critical_app = critical_app;
    g_apps[slot].cmd_len = cmd_len;
    g_apps[slot].params_len = params_len;
    copy_bytes(g_apps[slot].cmd, g_in_buf, cmd_len);
    g_apps[slot].cmd[cmd_len] = 0u;
    if (params_len > 0u) {
        copy_bytes(g_apps[slot].params, g_in_buf + cmd_len, params_len);
    }
    g_apps[slot].params[params_len] = 0u;

    /* Insertion sort matching confdisk.cpp line 552: curr->SequenceNumber < node->SequenceNumber */
    if (g_app_count == 0u) {
        g_apps[slot].next = CONFDISK_INVALID_INDEX;
        g_app_head = slot;
    } else {
        curr = g_app_head;
        prev = CONFDISK_INVALID_INDEX;
        while (curr != CONFDISK_INVALID_INDEX &&
               g_apps[curr].sequence_number < g_apps[slot].sequence_number) {
            prev = curr;
            curr = g_apps[curr].next;
        }
        if (prev != CONFDISK_INVALID_INDEX) {
            g_apps[prev].next = slot;
        } else {
            g_app_head = slot;
        }
        g_apps[slot].next = curr;
    }

    g_app_count++;
    g_stat_apps_inserted++;
    return 1u;
}

WASM_EXPORT uint32_t confdisk_app_count(void) {
    return g_app_count;
}

WASM_EXPORT uint32_t confdisk_app_build_invocation(uint32_t sif_len) {
    /*
     * Matches AsrpGetNextRecoveryApp + AsrpBuildInvocationString (confdisk.cpp).
     * Reads sif_path from g_in_buf[0..sif_len), pops head app node, formats:
     *   "<cmd> <params> /sifpath=<sif_path>"
     * into g_out_buf, and returns output byte length (0 if queue empty).
     */
    uint32_t slot;
    uint32_t pos = 0u;
    uint32_t s_len = sif_len;

    if (g_app_count == 0u || g_app_head == CONFDISK_INVALID_INDEX) {
        return 0u;
    }
    if (s_len > CONFDISK_IN_CAP) {
        s_len = CONFDISK_IN_CAP;
    }

    slot = g_app_head;
    g_app_head = g_apps[slot].next;
    g_app_count--;
    g_stat_apps_popped++;

    g_last_pop_syskey = g_apps[slot].system_key;
    g_last_pop_seq = g_apps[slot].sequence_number;
    g_last_pop_crit = g_apps[slot].critical_app;

    if (g_apps[slot].cmd_len + 1u + g_apps[slot].params_len +
        CONFDISK_SIFPATH_SWITCH_LEN + s_len + 1u > CONFDISK_OUT_CAP) {
        g_apps[slot].in_use = 0u;
        g_apps[slot].next = CONFDISK_INVALID_INDEX;
        record_error(CONFDISK_ERROR_INSUFFICIENT_BUFFER);
        return 0u;
    }

    copy_bytes(g_out_buf + pos, g_apps[slot].cmd, g_apps[slot].cmd_len);
    pos += g_apps[slot].cmd_len;
    g_out_buf[pos++] = (uint8_t)' ';
    if (g_apps[slot].params_len > 0u) {
        copy_bytes(g_out_buf + pos, g_apps[slot].params, g_apps[slot].params_len);
        pos += g_apps[slot].params_len;
    }
    copy_bytes(g_out_buf + pos, (const uint8_t *)g_sifpath_switch, CONFDISK_SIFPATH_SWITCH_LEN);
    pos += CONFDISK_SIFPATH_SWITCH_LEN;
    if (s_len > 0u) {
        copy_bytes(g_out_buf + pos, g_in_buf, s_len);
        pos += s_len;
    }
    g_out_buf[pos] = 0u;

    g_apps[slot].in_use = 0u;
    g_apps[slot].next = CONFDISK_INVALID_INDEX;
    return pos;
}

WASM_EXPORT uint32_t confdisk_app_last_meta(uint32_t field_idx) {
    if (field_idx == CONFDISK_FIELD_SYSTEM_KEY) {
        return g_last_pop_syskey;
    }
    if (field_idx == CONFDISK_FIELD_SEQUENCE_NUMBER) {
        return g_last_pop_seq;
    }
    if (field_idx == CONFDISK_FIELD_CRITICAL_APP) {
        return g_last_pop_crit;
    }
    return 0u;
}

WASM_EXPORT uint32_t confdisk_disk_check(
    uint32_t signature,
    uint32_t disk_bytes_lo,
    uint32_t disk_bytes_hi,
    uint32_t req_sig,
    uint32_t req_lo,
    uint32_t req_hi
) {
    /*
     * 32-bit split comparison (no 64-bit ops) for disk signature and size
     * confirmation matching ASR restore requirements.
     */
    uint32_t mask = 0u;
    uint32_t sig_ok = (signature != 0u && signature == req_sig) ? 1u : 0u;
    uint32_t size_ge = 0u;
    uint32_t size_eq = 0u;

    if (disk_bytes_hi > req_hi || (disk_bytes_hi == req_hi && disk_bytes_lo >= req_lo)) {
        size_ge = 1u;
    }
    if (disk_bytes_hi == req_hi && disk_bytes_lo == req_lo) {
        size_eq = 1u;
    }

    if (sig_ok) {
        mask |= CONFDISK_DISK_SIG_MATCH;
    }
    if (size_ge) {
        mask |= CONFDISK_DISK_SIZE_OK;
    }
    if (size_eq) {
        mask |= CONFDISK_DISK_SIZE_EXACT;
    }
    if (sig_ok && size_ge) {
        mask |= CONFDISK_DISK_CONFIRMED;
        g_stat_disk_confirmed++;
    }
    g_stat_disk_checks++;
    return mask;
}

WASM_EXPORT uint32_t confdisk_frs_init(uint32_t fn_mask) {
    if ((fn_mask & CONFDISK_FRS_FN_ALL_MASK) == CONFDISK_FRS_FN_ALL_MASK) {
        g_flags |= CONFDISK_FLAG_FRS_INIT;
        g_frs_state = CONFDISK_FRS_ITER_NOT_STARTED;
        return 1u;
    }
    g_flags &= ~CONFDISK_FLAG_FRS_INIT;
    g_frs_state = CONFDISK_FRS_ITER_COMPLETE;
    return 0u;
}

WASM_EXPORT uint32_t confdisk_frs_step(uint32_t action) {
    /* action: 1 = BeginIteration, 2 = EndIteration */
    if (action == 1u) {
        if ((g_flags & CONFDISK_FLAG_FRS_INIT) == 0u) {
            g_frs_state = CONFDISK_FRS_ITER_COMPLETE;
        } else {
            g_frs_state = CONFDISK_FRS_ITER_STARTED;
        }
    } else if (action == 2u) {
        g_frs_state = CONFDISK_FRS_ITER_COMPLETE;
    } else {
        g_frs_state = CONFDISK_FRS_ITER_NOT_STARTED;
    }
    return g_frs_state;
}

WASM_EXPORT uint32_t confdisk_frs_state(void) {
    return g_frs_state;
}

WASM_EXPORT uint32_t confdisk_get_stat(uint32_t id) {
    switch (id) {
    case 0u: return g_path_count;
    case 1u: return g_volume_count;
    case 2u: return g_app_count;
    case 3u: return g_stat_apps_inserted;
    case 4u: return g_stat_apps_skipped;
    case 5u: return g_stat_apps_popped;
    case 6u: return g_stat_disk_checks;
    case 7u: return g_stat_disk_confirmed;
    case 8u: return g_stat_errors;
    default: return 0u;
    }
}
