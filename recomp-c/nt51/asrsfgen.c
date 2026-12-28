/*
 * Standalone freestanding C -> WASM port of NT 5.1 asrsfgen / ASR tools
 * state-file, critical-volume list, FRS iterator, and logging helpers.
 *
 * Source references (Microsoft Windows XP SP1):
 *   base/fs/utils/asrtools/asrsfgen/asrsfgen.cpp
 *   base/fs/utils/asrtools/asrsfgen/critdrv.h
 *   base/fs/utils/asrtools/asrsfgen/critdrv.cpp
 *   base/fs/utils/asrtools/asrsfgen/log.h
 *   base/fs/utils/asrtools/asrsfgen/log.cpp
 *
 * ABI notes:
 *   - Exported scalar parameters use uint32_t (no signext i8).
 *   - Large buffers are static globals to respect the 64 KiB wasm stack.
 *   - Byte loops are used instead of memcpy/memset/struct copies.
 *   - Only 32-bit arithmetic is used (no __multi3).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Win32 error codes used in asrsfgen.cpp */
#define ASR_ERROR_SUCCESS            0u
#define ASR_ERROR_GEN_FAILURE        1u
#define ASR_ERROR_PRIVILEGE_NOT_HELD 1314u

/* File attributes used in critdrv.cpp TryAddVolumeToList */
#define ASR_INVALID_FILE_ATTRIBUTES  0xFFFFFFFFu
#define ASR_FILE_ATTR_REPARSE_POINT  0x00000400u

/* _MesgLevel from log.h */
#define ASR_MSG_INFO    0u
#define ASR_MSG_WARNING 1u
#define ASR_MSG_ERROR   2u

/* CFRSIter states from critdrv.h */
#define ASR_FRS_ITER_NOT_STARTED 0u
#define ASR_FRS_ITER_STARTED     1u
#define ASR_FRS_ITER_COMPLETE    2u

/* 7 required ntfrsapi.dll entry points in CFRSIter::Init (critdrv.cpp) */
#define ASR_FRS_FN_INIT          (1u << 0)
#define ASR_FRS_FN_DESTROY       (1u << 1)
#define ASR_FRS_FN_GET_SETS      (1u << 2)
#define ASR_FRS_FN_ENUM_SETS     (1u << 3)
#define ASR_FRS_FN_IS_SYSVOL     (1u << 4)
#define ASR_FRS_FN_GET_PATH      (1u << 5)
#define ASR_FRS_FN_GET_OTHER     (1u << 6)
#define ASR_FRS_FN_ALL_MASK      0x7Fu

/* Growth increments and link size from critdrv.h */
#define ASR_PATHS_GROW_INC   8u
#define ASR_VOLUMES_GROW_INC 4u
#define ASR_WSTRING_LINK_LEN 2040u

/* Buffer capacities (log.cpp uses buffer[4196], formatted msg max 4096) */
#define ASR_IN_CAP   4096u
#define ASR_OUT_CAP  8192u
#define ASR_LOG_CAP  4196u

/* Static list limits for freestanding CVolumeList */
#define ASR_MAX_PATHS     32u
#define ASR_MAX_VOLUMES   16u
#define ASR_MAX_ENTRY_LEN 256u

/* State flag bits */
#define ASR_FLAG_BACKUP_PRIV  (1u << 0)
#define ASR_FLAG_LOG_OPEN     (1u << 1)
#define ASR_FLAG_ERR_OPEN     (1u << 2)
#define ASR_FLAG_FRS_INIT     (1u << 3)
#define ASR_FLAG_AUTO_EXTEND  (1u << 4)

/* Default paths and strings from asrsfgen.cpp, critdrv.cpp, log.cpp */
static const char g_default_sif_path[]  = "%systemroot%\\repair\\asr.sif";
static const char g_default_log_path[]  = "%SystemRoot%\\repair\\asr.log";
static const char g_default_err_path[]  = "%SystemRoot%\\repair\\asr.err";
static const char g_default_provider[]  = "ASR Sif Generation Test Application v 0.1";
static const char g_volume_root_name[]  = "\\\\?\\GlobalRoot\\Device\\";
static const char g_win32_vol_prefix[]  = "\\\\?\\GlobalRoot";
static const char g_setup_root[]        = "System\\Setup";
static const char g_svc_root[]          = "System\\CurrentControlSet\\Services";

#define ASR_VOLUME_ROOT_NAME_LEN 22u
#define ASR_WIN32_VOL_PREFIX_LEN 14u

/*
 * Exact 10 service database entries from x_rgdbparms[] in
 * base/fs/utils/asrtools/asrsfgen/critdrv.cpp
 */
#define ASR_DBPARAM_COUNT 10u

static const char *const g_dbparam_paths[ASR_DBPARAM_COUNT] = {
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

static const char *const g_dbparam_values[ASR_DBPARAM_COUNT] = {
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

/* Static buffers */
static uint8_t g_in_buf[ASR_IN_CAP];
static uint8_t g_out_buf[ASR_OUT_CAP];
static uint8_t g_log_buf[ASR_LOG_CAP];

/* Static CVolumeList storage */
static uint8_t  g_paths[ASR_MAX_PATHS][ASR_MAX_ENTRY_LEN];
static uint32_t g_path_lens[ASR_MAX_PATHS];
static uint32_t g_path_count = 0u;

static uint8_t  g_volumes[ASR_MAX_VOLUMES][ASR_MAX_ENTRY_LEN];
static uint32_t g_vol_lens[ASR_MAX_VOLUMES];
static uint32_t g_vol_count = 0u;

/* Module state */
static uint32_t g_state_flags = ASR_FLAG_AUTO_EXTEND;
static uint32_t g_exit_code = ASR_ERROR_SUCCESS;
static uint32_t g_frs_state = ASR_FRS_ITER_NOT_STARTED;
static uint32_t g_frs_index = 0u;

/* Counters / stats */
static uint32_t g_stat_dupes_skipped = 0u;
static uint32_t g_stat_log_info = 0u;
static uint32_t g_stat_log_warn = 0u;
static uint32_t g_stat_log_err = 0u;
static uint32_t g_stat_err_writes = 0u;
static uint32_t g_stat_sif_records = 0u;
static uint32_t g_stat_bytes_out = 0u;
static uint32_t g_stat_frs_sets = 0u;
static uint32_t g_stat_checksum = 0u;

/* Freestanding helpers (byte loops, no libc imports) */
static uint32_t asr_strlen(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint8_t asr_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t asr_memeq_ci(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (asr_lower(a[i]) != asr_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t asr_prefix_ci(const uint8_t *buf, uint32_t len, const char *prefix, uint32_t plen) {
    uint32_t i;
    if (len < plen) {
        return 0u;
    }
    for (i = 0u; i < plen; i++) {
        if (asr_lower(buf[i]) != asr_lower((uint8_t)prefix[i])) {
            return 0u;
        }
    }
    return 1u;
}

static void asr_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static void asr_zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t asr_append_str(uint8_t *dst, uint32_t pos, uint32_t cap, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && pos < cap) {
        dst[pos++] = (uint8_t)s[i++];
    }
    return pos;
}

static uint32_t asr_append_bytes(uint8_t *dst, uint32_t pos, uint32_t cap, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n && pos < cap; i++) {
        dst[pos++] = src[i];
    }
    return pos;
}

static uint32_t asr_append_dec_pad(uint8_t *dst, uint32_t pos, uint32_t cap, uint32_t val, uint32_t digits) {
    uint8_t tmp[12];
    uint32_t i;
    for (i = 0u; i < digits; i++) {
        uint32_t q = val / 10u;
        uint32_t r = val - (q * 10u);
        tmp[digits - 1u - i] = (uint8_t)('0' + r);
        val = q;
    }
    for (i = 0u; i < digits && pos < cap; i++) {
        dst[pos++] = tmp[i];
    }
    return pos;
}

static uint32_t asr_fnv1a_32(const uint8_t *data, uint32_t len) {
    uint32_t h = 2166136261u;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        h ^= (uint32_t)data[i];
        h *= 16777619u;
    }
    return h;
}

/* Buffer accessors */
WASM_EXPORT uint8_t *asrsfgen_get_in_buf(void) { return g_in_buf; }
WASM_EXPORT uint32_t asrsfgen_get_in_cap(void) { return ASR_IN_CAP; }
WASM_EXPORT uint8_t *asrsfgen_get_out_buf(void) { return g_out_buf; }
WASM_EXPORT uint32_t asrsfgen_get_out_cap(void) { return ASR_OUT_CAP; }
WASM_EXPORT uint8_t *asrsfgen_get_log_buf(void) { return g_log_buf; }
WASM_EXPORT uint32_t asrsfgen_get_log_cap(void) { return ASR_LOG_CAP; }

/* Reset module state and static storage */
WASM_EXPORT void asrsfgen_reset(void) {
    uint32_t i;
    for (i = 0u; i < ASR_MAX_PATHS; i++) {
        g_path_lens[i] = 0u;
        g_paths[i][0] = 0u;
    }
    for (i = 0u; i < ASR_MAX_VOLUMES; i++) {
        g_vol_lens[i] = 0u;
        g_volumes[i][0] = 0u;
    }
    g_path_count = 0u;
    g_vol_count = 0u;
    g_state_flags = ASR_FLAG_AUTO_EXTEND;
    g_exit_code = ASR_ERROR_SUCCESS;
    g_frs_state = ASR_FRS_ITER_NOT_STARTED;
    g_frs_index = 0u;
    g_stat_dupes_skipped = 0u;
    g_stat_log_info = 0u;
    g_stat_log_warn = 0u;
    g_stat_log_err = 0u;
    g_stat_err_writes = 0u;
    g_stat_sif_records = 0u;
    g_stat_bytes_out = 0u;
    g_stat_frs_sets = 0u;
    g_stat_checksum = 0u;
    asr_zero_bytes(g_in_buf, 64u);
    asr_zero_bytes(g_out_buf, 64u);
    asr_zero_bytes(g_log_buf, 64u);
}

WASM_EXPORT void asrsfgen_set_backup_privilege(uint32_t held) {
    if (held != 0u) {
        g_state_flags |= ASR_FLAG_BACKUP_PRIV;
    } else {
        g_state_flags &= ~ASR_FLAG_BACKUP_PRIV;
    }
}

WASM_EXPORT uint32_t asrsfgen_get_state_flags(void) {
    return g_state_flags;
}

WASM_EXPORT uint32_t asrsfgen_get_exit_code(void) {
    return g_exit_code;
}

WASM_EXPORT uint32_t asrsfgen_get_stats(uint32_t which) {
    switch (which) {
        case 0u: return g_path_count;
        case 1u: return g_vol_count;
        case 2u: return g_stat_dupes_skipped;
        case 3u: return g_stat_log_info;
        case 4u: return g_stat_log_warn;
        case 5u: return g_stat_log_err;
        case 6u: return g_stat_err_writes;
        case 7u: return g_stat_sif_records;
        case 8u: return g_stat_bytes_out;
        case 9u: return g_stat_frs_sets;
        case 10u: return g_stat_checksum;
        case 11u: return ASR_WSTRING_LINK_LEN;
        case 12u: return ASR_PATHS_GROW_INC;
        case 13u: return ASR_VOLUMES_GROW_INC;
        default: return 0u;
    }
}

/* Default path & provider strings */
WASM_EXPORT uint32_t asrsfgen_default_path(uint32_t which) {
    uint32_t pos = 0u;
    const char *src;
    switch (which) {
        case 0u: src = g_default_sif_path; break;
        case 1u: src = g_default_log_path; break;
        case 2u: src = g_default_err_path; break;
        case 3u: src = g_default_provider; break;
        case 4u: src = g_setup_root; break;
        case 5u: src = g_svc_root; break;
        default: return 0u;
    }
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, src);
    g_out_buf[pos] = 0u;
    g_stat_bytes_out = pos;
    return pos;
}

/* Service DB parameter table (critdrv.cpp x_rgdbparms) */
WASM_EXPORT uint32_t asrsfgen_dbparam_count(void) {
    return ASR_DBPARAM_COUNT;
}

WASM_EXPORT uint32_t asrsfgen_dbparam_write_entry(uint32_t index) {
    uint32_t pos = 0u;
    if (index >= ASR_DBPARAM_COUNT) {
        return 0u;
    }
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, g_svc_root);
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, "\\");
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, g_dbparam_paths[index]);
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, "\\");
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, g_dbparam_values[index]);
    g_out_buf[pos] = 0u;
    g_stat_bytes_out = pos;
    return pos;
}

WASM_EXPORT uint32_t asrsfgen_dbparam_match_input(uint32_t path_len, uint32_t val_len) {
    uint32_t i;
    if (path_len + val_len > ASR_IN_CAP) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i < ASR_DBPARAM_COUNT; i++) {
        uint32_t plen = asr_strlen(g_dbparam_paths[i]);
        uint32_t vlen = asr_strlen(g_dbparam_values[i]);
        if (asr_memeq_ci(g_in_buf, path_len, (const uint8_t *)g_dbparam_paths[i], plen) &&
            asr_memeq_ci(g_in_buf + path_len, val_len, (const uint8_t *)g_dbparam_values[i], vlen)) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

/*
 * critdrv.cpp CVolumeList::AddPath root check:
 *   (cwc == 3 && wszCopy[1] == ':') ||
 *   (cwc > x_cwcVolumeRootName && prefix matches "\\\\?\\GlobalRoot\\Device\\")
 */
WASM_EXPORT uint32_t asrsfgen_is_volume_root(uint32_t len) {
    if (len > ASR_IN_CAP) {
        return 0u;
    }
    if (len == 3u && g_in_buf[1] == (uint8_t)':' && g_in_buf[2] == (uint8_t)'\\') {
        uint8_t d = asr_lower(g_in_buf[0]);
        if (d >= (uint8_t)'a' && d <= (uint8_t)'z') {
            return 1u;
        }
    }
    if (len > ASR_VOLUME_ROOT_NAME_LEN &&
        asr_prefix_ci(g_in_buf, len, g_volume_root_name, ASR_VOLUME_ROOT_NAME_LEN)) {
        return 1u;
    }
    return 0u;
}

/*
 * critdrv.cpp CVolumeList::TryAddVolumeToList attribute check:
 *   if fVolumeRoot -> accept (EFI fallback passes path directly)
 *   else require attrs != INVALID_FILE_ATTRIBUTES and FILE_ATTRIBUTE_REPARSE_POINT set
 */
WASM_EXPORT uint32_t asrsfgen_check_mount_point_attrs(uint32_t attrs, uint32_t is_volume_root) {
    if (is_volume_root != 0u) {
        return 1u;
    }
    if (attrs == ASR_INVALID_FILE_ATTRIBUTES) {
        return 0u;
    }
    if ((attrs & ASR_FILE_ATTR_REPARSE_POINT) == 0u) {
        return 0u;
    }
    return 1u;
}

/* CVolumeList::AddPathToList with case-insensitive deduplication */
WASM_EXPORT uint32_t asrsfgen_add_path(uint32_t len) {
    uint32_t i;
    if (len == 0u || len >= ASR_MAX_ENTRY_LEN || len > ASR_IN_CAP) {
        return 0u;
    }
    for (i = 0u; i < g_path_count; i++) {
        if (asr_memeq_ci(g_in_buf, len, g_paths[i], g_path_lens[i])) {
            g_stat_dupes_skipped++;
            return 0u;
        }
    }
    if (g_path_count >= ASR_MAX_PATHS) {
        return 0u;
    }
    asr_copy_bytes(g_paths[g_path_count], g_in_buf, len);
    g_paths[g_path_count][len] = 0u;
    g_path_lens[g_path_count] = len;
    g_path_count++;
    return 1u;
}

/* CVolumeList::AddVolumeToList with case-insensitive deduplication */
WASM_EXPORT uint32_t asrsfgen_add_volume(uint32_t len) {
    uint32_t i;
    if (len == 0u || len >= ASR_MAX_ENTRY_LEN || len > ASR_IN_CAP) {
        return 0u;
    }
    for (i = 0u; i < g_vol_count; i++) {
        if (asr_memeq_ci(g_in_buf, len, g_volumes[i], g_vol_lens[i])) {
            g_stat_dupes_skipped++;
            return 0u;
        }
    }
    if (g_vol_count >= ASR_MAX_VOLUMES) {
        return 0u;
    }
    asr_copy_bytes(g_volumes[g_vol_count], g_in_buf, len);
    g_volumes[g_vol_count][len] = 0u;
    g_vol_lens[g_vol_count] = len;
    g_vol_count++;
    return 1u;
}

WASM_EXPORT uint32_t asrsfgen_get_path_count(void) { return g_path_count; }
WASM_EXPORT uint32_t asrsfgen_get_volume_count(void) { return g_vol_count; }

/*
 * critdrv.cpp AddSystemPartitionRoot:
 *   prepend "\\\\?\\GlobalRoot" to device path in g_in_buf
 */
WASM_EXPORT uint32_t asrsfgen_normalize_system_partition(uint32_t len) {
    uint32_t pos = 0u;
    if (len == 0u || len > ASR_IN_CAP) {
        return 0u;
    }
    if (ASR_WIN32_VOL_PREFIX_LEN + len + 1u > ASR_OUT_CAP) {
        return 0u;
    }
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, g_win32_vol_prefix);
    pos = asr_append_bytes(g_out_buf, pos, ASR_OUT_CAP - 1u, g_in_buf, len);
    g_out_buf[pos] = 0u;
    g_stat_bytes_out = pos;
    return pos;
}

/*
 * critdrv.cpp CVolumeList::GetVolumeList:
 *   Build MULTI_SZ in g_out_buf.
 *   Replace leading "\\\\?\\" with "\\??\\" and strip trailing backslash.
 *   Terminate with double NUL.
 */
WASM_EXPORT uint32_t asrsfgen_build_multi_sz(void) {
    uint32_t pos = 0u;
    uint32_t i;
    for (i = 0u; i < g_vol_count; i++) {
        uint32_t start = pos;
        uint32_t vlen = g_vol_lens[i];
        if (pos + vlen + 2u > ASR_OUT_CAP) {
            return 0u;
        }
        pos = asr_append_bytes(g_out_buf, pos, ASR_OUT_CAP - 2u, g_volumes[i], vlen);
        /* Replace \\?\ with \??\ (critdrv.cpp line 608) */
        if (vlen >= 4u &&
            g_out_buf[start] == (uint8_t)'\\' &&
            g_out_buf[start + 1u] == (uint8_t)'\\' &&
            g_out_buf[start + 2u] == (uint8_t)'?' &&
            g_out_buf[start + 3u] == (uint8_t)'\\') {
            g_out_buf[start + 0u] = (uint8_t)'\\';
            g_out_buf[start + 1u] = (uint8_t)'?';
            g_out_buf[start + 2u] = (uint8_t)'?';
        }
        /* Strip trailing backslash if present (critdrv.cpp line 611) */
        if (pos > start && g_out_buf[pos - 1u] == (uint8_t)'\\') {
            pos--;
        }
        g_out_buf[pos++] = 0u;
    }
    if (pos >= ASR_OUT_CAP) {
        return 0u;
    }
    g_out_buf[pos++] = 0u;
    g_stat_bytes_out = pos;
    g_stat_checksum = asr_fnv1a_32(g_out_buf, pos);
    return pos;
}

/* Validate MULTI_SZ in g_out_buf: double-NUL terminated, returns entry count or 0xFFFFFFFF */
WASM_EXPORT uint32_t asrsfgen_validate_multi_sz(uint32_t len) {
    uint32_t i = 0u;
    uint32_t count = 0u;
    if (len == 0u || len > ASR_OUT_CAP) {
        return 0xFFFFFFFFu;
    }
    if (len == 1u) {
        return (g_out_buf[0] == 0u) ? 0u : 0xFFFFFFFFu;
    }
    if (g_out_buf[len - 1u] != 0u) {
        return 0xFFFFFFFFu;
    }
    while (i < len) {
        uint32_t start = i;
        if (g_out_buf[i] == 0u) {
            /* Terminating NUL of MULTI_SZ */
            return (i + 1u == len) ? count : 0xFFFFFFFFu;
        }
        while (i < len && g_out_buf[i] != 0u) {
            i++;
        }
        if (i >= len || i == start) {
            return 0xFFFFFFFFu;
        }
        count++;
        i++; /* skip single NUL separator */
    }
    return 0xFFFFFFFFu;
}

/* CFRSIter state machine from critdrv.h / critdrv.cpp */
WASM_EXPORT uint32_t asrsfgen_frs_init(uint32_t entry_mask) {
    if ((entry_mask & ASR_FRS_FN_ALL_MASK) == ASR_FRS_FN_ALL_MASK) {
        g_state_flags |= ASR_FLAG_FRS_INIT;
        g_frs_state = ASR_FRS_ITER_NOT_STARTED;
        g_frs_index = 0u;
        return 1u;
    }
    g_state_flags &= ~ASR_FLAG_FRS_INIT;
    return 0u;
}

WASM_EXPORT uint32_t asrsfgen_frs_begin(void) {
    if ((g_state_flags & ASR_FLAG_FRS_INIT) == 0u) {
        g_frs_state = ASR_FRS_ITER_COMPLETE;
        return 0u;
    }
    g_frs_state = ASR_FRS_ITER_STARTED;
    g_frs_index = 0u;
    return 1u;
}

WASM_EXPORT uint32_t asrsfgen_frs_next(uint32_t is_sysvol, uint32_t skip_to_sysvol) {
    if (g_frs_state != ASR_FRS_ITER_STARTED) {
        return 0u;
    }
    g_frs_index++;
    if (skip_to_sysvol != 0u && is_sysvol == 0u) {
        return 0u;
    }
    g_stat_frs_sets++;
    return 1u;
}

WASM_EXPORT void asrsfgen_frs_end(void) {
    g_frs_state = ASR_FRS_ITER_NOT_STARTED;
}

WASM_EXPORT uint32_t asrsfgen_frs_get_state(void) {
    return g_frs_state;
}

/* Logging helpers from log.h / log.cpp */
WASM_EXPORT void asrsfgen_log_init(uint32_t log_ok, uint32_t err_ok) {
    if (log_ok != 0u) {
        g_state_flags |= ASR_FLAG_LOG_OPEN;
    } else {
        g_state_flags &= ~ASR_FLAG_LOG_OPEN;
    }
    if (err_ok != 0u) {
        g_state_flags |= ASR_FLAG_ERR_OPEN;
    } else {
        g_state_flags &= ~ASR_FLAG_ERR_OPEN;
    }
}

WASM_EXPORT void asrsfgen_log_close(void) {
    g_state_flags &= ~(ASR_FLAG_LOG_OPEN | ASR_FLAG_ERR_OPEN);
}

/*
 * log.cpp AsrpLogMessage format:
 *   "[%02hu%02hu%02hu %02hu%02hu%02hu sfgen] %s%s\r\n"
 *   (year % 2000, matching log.cpp line 95)
 */
WASM_EXPORT uint32_t asrsfgen_format_log(
    uint32_t level,
    uint32_t year,
    uint32_t month,
    uint32_t day,
    uint32_t hour,
    uint32_t min,
    uint32_t sec,
    uint32_t msg_len
) {
    uint32_t pos = 0u;
    uint32_t yy = (year >= 2000u) ? (year % 100u) : (year % 100u);
    if (msg_len > ASR_IN_CAP) {
        msg_len = ASR_IN_CAP;
    }
    if (level == ASR_MSG_ERROR) {
        g_stat_log_err++;
    } else if (level == ASR_MSG_WARNING) {
        g_stat_log_warn++;
    } else {
        g_stat_log_info++;
    }
    g_log_buf[pos++] = (uint8_t)'[';
    pos = asr_append_dec_pad(g_log_buf, pos, ASR_LOG_CAP - 3u, yy, 2u);
    pos = asr_append_dec_pad(g_log_buf, pos, ASR_LOG_CAP - 3u, month % 100u, 2u);
    pos = asr_append_dec_pad(g_log_buf, pos, ASR_LOG_CAP - 3u, day % 100u, 2u);
    g_log_buf[pos++] = (uint8_t)' ';
    pos = asr_append_dec_pad(g_log_buf, pos, ASR_LOG_CAP - 3u, hour % 100u, 2u);
    pos = asr_append_dec_pad(g_log_buf, pos, ASR_LOG_CAP - 3u, min % 100u, 2u);
    pos = asr_append_dec_pad(g_log_buf, pos, ASR_LOG_CAP - 3u, sec % 100u, 2u);
    pos = asr_append_str(g_log_buf, pos, ASR_LOG_CAP - 3u, " sfgen] ");
    if (level == ASR_MSG_ERROR) {
        pos = asr_append_str(g_log_buf, pos, ASR_LOG_CAP - 3u, "(ERROR) ");
    } else if (level == ASR_MSG_WARNING) {
        pos = asr_append_str(g_log_buf, pos, ASR_LOG_CAP - 3u, "(warning) ");
    }
    pos = asr_append_bytes(g_log_buf, pos, ASR_LOG_CAP - 3u, g_in_buf, msg_len);
    g_log_buf[pos++] = (uint8_t)'\r';
    g_log_buf[pos++] = (uint8_t)'\n';
    g_log_buf[pos] = 0u;
    return pos;
}

/*
 * log.cpp AsrpLogMessage error-file format (only for s_Warning or s_Error):
 *   "\r\n[%04hu/%02hu/%02hu %02hu:%02hu:%02hu AsrSFGen] %ws%S\r\n"
 */
WASM_EXPORT uint32_t asrsfgen_format_err(
    uint32_t level,
    uint32_t year,
    uint32_t month,
    uint32_t day,
    uint32_t hour,
    uint32_t min,
    uint32_t sec,
    uint32_t msg_len
) {
    uint32_t pos = 0u;
    if (level != ASR_MSG_WARNING && level != ASR_MSG_ERROR) {
        return 0u;
    }
    if (msg_len > ASR_IN_CAP) {
        msg_len = ASR_IN_CAP;
    }
    g_stat_err_writes++;
    g_out_buf[pos++] = (uint8_t)'\r';
    g_out_buf[pos++] = (uint8_t)'\n';
    g_out_buf[pos++] = (uint8_t)'[';
    pos = asr_append_dec_pad(g_out_buf, pos, ASR_OUT_CAP - 3u, year % 10000u, 4u);
    g_out_buf[pos++] = (uint8_t)'/';
    pos = asr_append_dec_pad(g_out_buf, pos, ASR_OUT_CAP - 3u, month % 100u, 2u);
    g_out_buf[pos++] = (uint8_t)'/';
    pos = asr_append_dec_pad(g_out_buf, pos, ASR_OUT_CAP - 3u, day % 100u, 2u);
    g_out_buf[pos++] = (uint8_t)' ';
    pos = asr_append_dec_pad(g_out_buf, pos, ASR_OUT_CAP - 3u, hour % 100u, 2u);
    g_out_buf[pos++] = (uint8_t)':';
    pos = asr_append_dec_pad(g_out_buf, pos, ASR_OUT_CAP - 3u, min % 100u, 2u);
    g_out_buf[pos++] = (uint8_t)':';
    pos = asr_append_dec_pad(g_out_buf, pos, ASR_OUT_CAP - 3u, sec % 100u, 2u);
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 3u, " AsrSFGen] ");
    if (level == ASR_MSG_ERROR) {
        pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 3u, "(ERROR) ");
    } else {
        pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 3u, "(warning) ");
    }
    pos = asr_append_bytes(g_out_buf, pos, ASR_OUT_CAP - 3u, g_in_buf, msg_len);
    g_out_buf[pos++] = (uint8_t)'\r';
    g_out_buf[pos++] = (uint8_t)'\n';
    g_out_buf[pos] = 0u;
    g_stat_bytes_out = pos;
    return pos;
}

/* Escape a SIF value string from g_in_buf into g_out_buf */
WASM_EXPORT uint32_t asrsfgen_escape_sif_value(uint32_t len) {
    uint32_t i;
    uint32_t pos = 0u;
    if (len > ASR_IN_CAP) {
        return 0u;
    }
    for (i = 0u; i < len && pos + 2u < ASR_OUT_CAP; i++) {
        uint8_t c = g_in_buf[i];
        if (c == (uint8_t)'"' || c == (uint8_t)'\\') {
            g_out_buf[pos++] = (uint8_t)'\\';
            g_out_buf[pos++] = c;
        } else if (c == (uint8_t)'\r' || c == (uint8_t)'\n') {
            g_out_buf[pos++] = (uint8_t)'\\';
            g_out_buf[pos++] = (c == (uint8_t)'\r') ? (uint8_t)'r' : (uint8_t)'n';
        } else {
            g_out_buf[pos++] = c;
        }
    }
    g_out_buf[pos] = 0u;
    g_stat_bytes_out = pos;
    return pos;
}

/* Build deterministic ASR SIF header and critical volume section into g_out_buf */
WASM_EXPORT uint32_t asrsfgen_build_sif_header(uint32_t auto_extend, uint32_t provider_len) {
    uint32_t pos = 0u;
    uint32_t i;
    if (auto_extend != 0u) {
        g_state_flags |= ASR_FLAG_AUTO_EXTEND;
    } else {
        g_state_flags &= ~ASR_FLAG_AUTO_EXTEND;
    }
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, "[Version]\r\n");
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, "Signature=\"$Windows NT$\"\r\n");
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, "ASR=\"1.0\"\r\n");
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, "Provider=\"");
    if (provider_len > 0u && provider_len <= ASR_IN_CAP) {
        pos = asr_append_bytes(g_out_buf, pos, ASR_OUT_CAP - 1u, g_in_buf, provider_len);
    } else {
        pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, g_default_provider);
    }
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, "\"\r\n\r\n[SYSTEMS]\r\n");
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, "1=AutoExtend,");
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, (auto_extend != 0u) ? "1" : "0");
    pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, "\r\n\r\n[CRITICAL_VOLUMES]\r\n");
    g_stat_sif_records = 0u;
    for (i = 0u; i < g_vol_count; i++) {
        pos = asr_append_dec_pad(g_out_buf, pos, ASR_OUT_CAP - 1u, i + 1u, 1u);
        if (i + 1u >= 10u) {
            /* handle two digits cleanly */
            pos--;
            pos = asr_append_dec_pad(g_out_buf, pos, ASR_OUT_CAP - 1u, i + 1u, 2u);
        }
        pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, "=\"");
        pos = asr_append_bytes(g_out_buf, pos, ASR_OUT_CAP - 1u, g_volumes[i], g_vol_lens[i]);
        pos = asr_append_str(g_out_buf, pos, ASR_OUT_CAP - 1u, "\"\r\n");
        g_stat_sif_records++;
    }
    g_out_buf[pos] = 0u;
    g_stat_bytes_out = pos;
    g_stat_checksum = asr_fnv1a_32(g_out_buf, pos);
    return pos;
}

/* Validate SIF text in g_out_buf: returns section count or 0xFFFFFFFF on syntax error */
WASM_EXPORT uint32_t asrsfgen_validate_sif_buffer(uint32_t len) {
    uint32_t i = 0u;
    uint32_t sections = 0u;
    if (len == 0u || len > ASR_OUT_CAP) {
        return 0xFFFFFFFFu;
    }
    while (i < len) {
        uint32_t line_start;
        uint32_t line_end;
        uint32_t has_eq = 0u;
        uint32_t j;
        while (i < len && (g_out_buf[i] == (uint8_t)'\r' || g_out_buf[i] == (uint8_t)'\n')) {
            i++;
        }
        if (i >= len) {
            break;
        }
        line_start = i;
        while (i < len && g_out_buf[i] != (uint8_t)'\r' && g_out_buf[i] != (uint8_t)'\n') {
            uint8_t c = g_out_buf[i];
            if (c < 0x20u && c != (uint8_t)'\t') {
                return 0xFFFFFFFFu;
            }
            i++;
        }
        line_end = i;
        if (g_out_buf[line_start] == (uint8_t)';') {
            continue;
        }
        if (g_out_buf[line_start] == (uint8_t)'[') {
            if (line_end - line_start < 3u || g_out_buf[line_end - 1u] != (uint8_t)']') {
                return 0xFFFFFFFFu;
            }
            sections++;
            continue;
        }
        if (sections == 0u) {
            return 0xFFFFFFFFu;
        }
        for (j = line_start; j < line_end; j++) {
            if (g_out_buf[j] == (uint8_t)'=') {
                has_eq = 1u;
                break;
            }
        }
        if (has_eq == 0u) {
            return 0xFFFFFFFFu;
        }
    }
    return sections;
}

WASM_EXPORT uint32_t asrsfgen_checksum_fnv1a(uint32_t len) {
    if (len > ASR_OUT_CAP) {
        len = ASR_OUT_CAP;
    }
    g_stat_checksum = asr_fnv1a_32(g_out_buf, len);
    return g_stat_checksum;
}

/* Mirror wmain precondition checks in asrsfgen.cpp */
WASM_EXPORT uint32_t asrsfgen_run_sfgen_check(void) {
    if ((g_state_flags & ASR_FLAG_BACKUP_PRIV) == 0u) {
        g_exit_code = ASR_ERROR_PRIVILEGE_NOT_HELD;
        return g_exit_code;
    }
    if (g_vol_count == 0u) {
        g_exit_code = ASR_ERROR_GEN_FAILURE;
        return g_exit_code;
    }
    g_exit_code = ASR_ERROR_SUCCESS;
    return g_exit_code;
}
