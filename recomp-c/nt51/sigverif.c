/*
 * Standalone freestanding C -> WASM port of NT 5.1 sigverif.exe helpers:
 * file-list table (sorted insertion, case-insensitive deduplication, status),
 * wildcard pattern matcher, advanced search/logging option validator,
 * log-file line and summary formatter, and scan counters.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/sigverif/sigverif.h
 *   base/fs/utils/sigverif/filelist.c
 *   base/fs/utils/sigverif/logfile.c
 *   base/fs/utils/sigverif/advanced.c
 *   base/fs/utils/sigverif/walkpath.c
 *   base/fs/utils/sigverif/resource.h
 *   base/fs/utils/sigverif/sigverif.rc
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned int uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from sigverif.h, resource.h, and Windows headers */
#define SV_MAX_PATH             260u
#define SV_HASH_SIZE            100u    /* HASH_SIZE in sigverif.h */
#define SV_NUM_PAGES            2u      /* NUM_PAGES in sigverif.h */

/* SIGVERIF_FLAGS registry bitmask from LogFile_OnOK (logfile.c) */
#define SV_FLAG_LOGGING_ENABLED 0x00000001u
#define SV_FLAG_OVERWRITE       0x00000002u

/* Win32 error constants referenced in logfile.c */
#define SV_ERROR_SUCCESS        0u
#define SV_ERROR_FILE_NOT_FOUND 2u

/* File node scan status values matching FILENODE.bScanned / bSigned */
#define SV_STATUS_UNSCANNED     0u
#define SV_STATUS_SIGNED        1u
#define SV_STATUS_UNSIGNED      2u
#define SV_STATUS_SKIPPED       3u

/* Predefined extension preset IDs from Search_OnInitDialog (advanced.c) */
#define SV_PRESET_EXE           0u  /* IDS_EXE: *.exe */
#define SV_PRESET_DLL           1u  /* IDS_DLL: *.dll */
#define SV_PRESET_SYS           2u  /* IDS_SYS: *.sys */
#define SV_PRESET_DRV           3u  /* IDS_DRV: *.drv */
#define SV_PRESET_OCX           4u  /* IDS_OCX: *.ocx */
#define SV_PRESET_ALL           5u  /* IDS_ALL: *.*   */
#define SV_PRESET_COUNT         6u

/* OS platform IDs checked in PrintFileList (logfile.c) */
#define SV_VER_PLATFORM_WIN32S          0u
#define SV_VER_PLATFORM_WIN32_WINDOWS   1u
#define SV_VER_PLATFORM_WIN32_NT        2u

/* Processor architecture IDs checked in PrintFileList (logfile.c) */
#define SV_PROC_ARCH_INTEL      0u
#define SV_PROC_ARCH_MIPS       1u
#define SV_PROC_ARCH_ALPHA      2u
#define SV_PROC_ARCH_PPC        3u

/* Table and scratch buffer capacities (kept static for 64 KiB wasm stack) */
#define SV_MAX_FILES            64u
#define SV_DIR_CAP              128u
#define SV_NAME_CAP             64u
#define SV_VER_CAP              32u
#define SV_CAT_CAP              64u
#define SV_SIGNER_CAP           64u
#define SV_DATE_CAP             24u
#define SV_TEXT_CAP             256u
#define SV_OUT_CAP              1024u

/*
 * Flat FILENODE representation mirroring struct tagFileNode (sigverif.h).
 * Strings are stored in fixed-size ASCII arrays so no heap is needed.
 */
typedef struct {
    uint8_t  used;
    uint8_t  status;                /* SV_STATUS_* */
    uint8_t  b_scanned;             /* FILENODE.bScanned */
    uint8_t  b_signed;              /* FILENODE.bSigned */
    uint8_t  b_validate_any_os;     /* FILENODE.bValidateAgainstAnyOs */
    uint8_t  pad0;
    uint8_t  pad1;
    uint8_t  pad2;
    uint32_t last_error;            /* FILENODE.LastError */
    uint8_t  dir_name[SV_DIR_CAP];
    uint8_t  file_name[SV_NAME_CAP];
    uint8_t  version[SV_VER_CAP];
    uint8_t  catalog[SV_CAT_CAP];
    uint8_t  signed_by[SV_SIGNER_CAP];
    uint8_t  last_modified[SV_DATE_CAP];
    uint32_t dir_len;
    uint32_t name_len;
    uint32_t ver_len;
    uint32_t cat_len;
    uint32_t signer_len;
    uint32_t date_len;
} SvFileNode;

/* Static storage */
static SvFileNode g_nodes[SV_MAX_FILES];
/* Sorted order indices (by lowercase dir_name, then lowercase file_name) */
static uint32_t g_order[SV_MAX_FILES];
static uint32_t g_node_count;

/* Global counters mirroring GAPPDATA (sigverif.h) */
static uint32_t g_dw_files;
static uint32_t g_dw_signed;
static uint32_t g_dw_unsigned;
static uint32_t g_dw_skipped;

/* Advanced / Logging settings mirroring GAPPDATA (advanced.c, logfile.c) */
static uint32_t g_b_user_scan;
static uint32_t g_b_sub_folders;
static uint32_t g_b_logging_enabled;
static uint32_t g_b_overwrite;
static uint32_t g_scan_path_len;
static uint32_t g_scan_pattern_len;
static uint32_t g_log_file_len;
static uint8_t  g_scan_path[SV_DIR_CAP];
static uint8_t  g_scan_pattern[SV_NAME_CAP];
static uint8_t  g_log_file[SV_DIR_CAP];

/* Scratch / IO buffers */
static uint8_t  g_in_a[SV_TEXT_CAP];
static uint8_t  g_in_b[SV_TEXT_CAP];
static uint8_t  g_out[SV_OUT_CAP];
static uint32_t g_out_len;

/* Manual byte helpers avoid emitting libc memcpy/memset imports. */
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

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint8_t to_lower_ascii(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static void lower_buf(uint8_t *buf, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        buf[i] = to_lower_ascii(buf[i]);
    }
}

static uint32_t cmp_bytes_ci(const uint8_t *a, uint32_t alen,
                             const uint8_t *b, uint32_t blen) {
    uint32_t i = 0;
    uint32_t m = alen < blen ? alen : blen;
    for (i = 0; i < m; i++) {
        uint8_t ca = to_lower_ascii(a[i]);
        uint8_t cb = to_lower_ascii(b[i]);
        if (ca < cb) {
            return 0u; /* a < b */
        }
        if (ca > cb) {
            return 2u; /* a > b */
        }
    }
    if (alen < blen) {
        return 0u;
    }
    if (alen > blen) {
        return 2u;
    }
    return 1u; /* a == b */
}

static void out_reset(void) {
    g_out_len = 0;
}

static void out_put_byte(uint8_t c) {
    if (g_out_len + 1u < SV_OUT_CAP) {
        g_out[g_out_len++] = c;
        g_out[g_out_len] = 0;
    }
}

static void out_put_bytes(const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        out_put_byte(src[i]);
    }
}

static void out_put_cstr(const char *s) {
    uint32_t i = 0;
    while (s[i] != '\0') {
        out_put_byte((uint8_t)s[i]);
        i++;
    }
}

/* Format fixed-width column matching IDS_STRING ("%-20.20s") / IDS_STRING2 ("%-10.10s"). */
static void out_put_fixed(const uint8_t *src, uint32_t len, uint32_t width) {
    uint32_t i;
    uint32_t take = len < width ? len : width;
    for (i = 0; i < take; i++) {
        out_put_byte(src[i]);
    }
    for (i = take; i < width; i++) {
        out_put_byte((uint8_t)' ');
    }
}

static void out_put_fixed_cstr(const char *s, uint32_t width) {
    out_put_fixed((const uint8_t *)s, cstr_len(s), width);
}

static void out_put_u32(uint32_t v) {
    uint8_t digits[10];
    uint32_t n = 0;
    if (v == 0u) {
        out_put_byte((uint8_t)'0');
        return;
    }
    while (v > 0u && n < 10u) {
        digits[n++] = (uint8_t)('0' + (v % 10u));
        v /= 10u;
    }
    while (n > 0u) {
        n--;
        out_put_byte(digits[n]);
    }
}

/* Compare two nodes by dir_name then file_name (InsertFileNodeIntoList, filelist.c). */
static uint32_t cmp_nodes(const SvFileNode *a, const SvFileNode *b) {
    uint32_t r = cmp_bytes_ci(a->dir_name, a->dir_len, b->dir_name, b->dir_len);
    if (r != 1u) {
        return r;
    }
    return cmp_bytes_ci(a->file_name, a->name_len, b->file_name, b->name_len);
}

static void reset_node(SvFileNode *n) {
    zero_bytes(n->dir_name, SV_DIR_CAP);
    zero_bytes(n->file_name, SV_NAME_CAP);
    zero_bytes(n->version, SV_VER_CAP);
    zero_bytes(n->catalog, SV_CAT_CAP);
    zero_bytes(n->signed_by, SV_SIGNER_CAP);
    zero_bytes(n->last_modified, SV_DATE_CAP);
    n->used = 0;
    n->status = SV_STATUS_UNSCANNED;
    n->b_scanned = 0;
    n->b_signed = 0;
    n->b_validate_any_os = 0;
    n->pad0 = 0;
    n->pad1 = 0;
    n->pad2 = 0;
    n->last_error = SV_ERROR_SUCCESS;
    n->dir_len = 0;
    n->name_len = 0;
    n->ver_len = 0;
    n->cat_len = 0;
    n->signer_len = 0;
    n->date_len = 0;
}

static void recompute_counters(void) {
    uint32_t i;
    g_dw_files = g_node_count;
    g_dw_signed = 0;
    g_dw_unsigned = 0;
    g_dw_skipped = 0;
    for (i = 0; i < g_node_count; i++) {
        uint32_t idx = g_order[i];
        const SvFileNode *n = &g_nodes[idx];
        if (!n->used) {
            continue;
        }
        if (n->status == SV_STATUS_SIGNED) {
            g_dw_signed++;
        } else if (n->status == SV_STATUS_UNSIGNED) {
            g_dw_unsigned++;
        } else if (n->status == SV_STATUS_SKIPPED) {
            g_dw_skipped++;
        }
    }
}

/* --- Exported buffer accessors --- */

WASM_EXPORT uint32_t sv_get_in_a_ptr(void) {
    return (uint32_t)(uintptr_t)&g_in_a[0];
}

WASM_EXPORT uint32_t sv_get_in_b_ptr(void) {
    return (uint32_t)(uintptr_t)&g_in_b[0];
}

WASM_EXPORT uint32_t sv_get_out_ptr(void) {
    return (uint32_t)(uintptr_t)&g_out[0];
}

WASM_EXPORT uint32_t sv_get_out_len(void) {
    return g_out_len;
}

WASM_EXPORT uint32_t sv_get_max_files(void) {
    return SV_MAX_FILES;
}

WASM_EXPORT uint32_t sv_get_hash_size(void) {
    return SV_HASH_SIZE;
}

WASM_EXPORT uint32_t sv_get_num_pages(void) {
    return SV_NUM_PAGES;
}

/* --- Lifecycle & DestroyFileList (filelist.c) --- */

WASM_EXPORT void sv_destroy_file_list(uint32_t b_clear) {
    uint32_t i;
    for (i = 0; i < SV_MAX_FILES; i++) {
        reset_node(&g_nodes[i]);
        g_order[i] = 0;
    }
    g_node_count = 0;
    if (b_clear) {
        g_dw_files = 0;
        g_dw_signed = 0;
        g_dw_unsigned = 0;
        g_dw_skipped = 0;
    }
}

WASM_EXPORT void sv_reset(void) {
    sv_destroy_file_list(1u);
    g_b_user_scan = 0;
    g_b_sub_folders = 0;
    g_b_logging_enabled = 0;
    g_b_overwrite = 0;
    zero_bytes(g_scan_path, SV_DIR_CAP);
    zero_bytes(g_scan_pattern, SV_NAME_CAP);
    zero_bytes(g_log_file, SV_DIR_CAP);
    g_scan_path_len = 0;
    g_scan_pattern_len = 3u;
    g_scan_pattern[0] = (uint8_t)'*';
    g_scan_pattern[1] = (uint8_t)'.';
    g_scan_pattern[2] = (uint8_t)'*';
    /* IDS_LOGNAME default from sigverif.rc */
    copy_bytes(g_log_file, (const uint8_t *)"SIGVERIF.TXT", 12u);
    g_log_file_len = 12u;
    zero_bytes(g_in_a, SV_TEXT_CAP);
    zero_bytes(g_in_b, SV_TEXT_CAP);
    zero_bytes(g_out, SV_OUT_CAP);
    g_out_len = 0;
}

/* --- Case-insensitive substring helper (MyStrStr, filelist.c) --- */

/* Returns 0-based index of g_in_b[0..sub_len] in g_in_a[0..str_len], or 0xFFFFFFFFu. */
WASM_EXPORT uint32_t sv_mystrstr(uint32_t str_len, uint32_t sub_len) {
    uint32_t i;
    uint32_t j;
    if (str_len > SV_TEXT_CAP) {
        str_len = SV_TEXT_CAP;
    }
    if (sub_len > SV_TEXT_CAP) {
        sub_len = SV_TEXT_CAP;
    }
    if (sub_len == 0u) {
        return 0u;
    }
    if (sub_len > str_len) {
        return 0xFFFFFFFFu;
    }
    for (i = 0; i <= str_len - sub_len; i++) {
        uint32_t match = 1u;
        for (j = 0; j < sub_len; j++) {
            if (to_lower_ascii(g_in_a[i + j]) != to_lower_ascii(g_in_b[j])) {
                match = 0u;
                break;
            }
        }
        if (match) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

/* --- File-list operations (filelist.c) --- */

/* Check IsFileAlreadyInList using g_in_a = dir, g_in_b = file. */
WASM_EXPORT uint32_t sv_is_file_in_list(uint32_t dir_len, uint32_t name_len) {
    uint32_t i;
    if (dir_len >= SV_DIR_CAP) {
        dir_len = SV_DIR_CAP - 1u;
    }
    if (name_len >= SV_NAME_CAP) {
        name_len = SV_NAME_CAP - 1u;
    }
    for (i = 0; i < g_node_count; i++) {
        const SvFileNode *n = &g_nodes[g_order[i]];
        if (!n->used) {
            continue;
        }
        if (cmp_bytes_ci(n->file_name, n->name_len, g_in_b, name_len) == 1u &&
            cmp_bytes_ci(n->dir_name, n->dir_len, g_in_a, dir_len) == 1u) {
            return 1u;
        }
    }
    return 0u;
}

/*
 * Insert a new FILENODE sorted by lowercase directory then filename
 * (InsertFileNodeIntoList, filelist.c). Uses g_in_a = dir, g_in_b = filename.
 * Returns sorted slot index or 0xFFFFFFFFu if table is full or invalid.
 */
WASM_EXPORT uint32_t sv_add_file(uint32_t dir_len, uint32_t name_len) {
    uint32_t slot;
    uint32_t pos;
    uint32_t i;
    SvFileNode *n;

    if (name_len == 0u || g_node_count >= SV_MAX_FILES) {
        return 0xFFFFFFFFu;
    }
    if (dir_len >= SV_DIR_CAP) {
        dir_len = SV_DIR_CAP - 1u;
    }
    if (name_len >= SV_NAME_CAP) {
        name_len = SV_NAME_CAP - 1u;
    }

    slot = g_node_count;
    n = &g_nodes[slot];
    reset_node(n);
    n->used = 1u;
    n->dir_len = dir_len;
    n->name_len = name_len;
    copy_bytes(n->dir_name, g_in_a, dir_len);
    copy_bytes(n->file_name, g_in_b, name_len);
    /* CreateFileNode calls CharLowerBuff on dir and file names for catalog lookup. */
    lower_buf(n->dir_name, dir_len);
    lower_buf(n->file_name, name_len);

    /* Find sorted insertion position. */
    pos = g_node_count;
    for (i = 0; i < g_node_count; i++) {
        uint32_t cmp = cmp_nodes(&g_nodes[g_order[i]], n);
        if (cmp >= 1u) {
            pos = i;
            break;
        }
    }
    for (i = g_node_count; i > pos; i--) {
        g_order[i] = g_order[i - 1u];
    }
    g_order[pos] = slot;
    g_node_count++;
    recompute_counters();
    return pos;
}

WASM_EXPORT uint32_t sv_set_file_status(uint32_t sorted_idx,
                                        uint32_t status,
                                        uint32_t last_error) {
    SvFileNode *n;
    if (sorted_idx >= g_node_count) {
        return 0u;
    }
    if (status > SV_STATUS_SKIPPED) {
        return 0u;
    }
    n = &g_nodes[g_order[sorted_idx]];
    n->status = (uint8_t)status;
    n->last_error = last_error;
    if (status == SV_STATUS_SIGNED) {
        n->b_scanned = 1u;
        n->b_signed = 1u;
    } else if (status == SV_STATUS_UNSIGNED) {
        n->b_scanned = 1u;
        n->b_signed = 0u;
    } else {
        n->b_scanned = 0u;
        n->b_signed = 0u;
    }
    recompute_counters();
    return 1u;
}

/* Set metadata strings from g_in_a: field 0=version, 1=catalog, 2=signed_by, 3=date. */
WASM_EXPORT uint32_t sv_set_file_meta(uint32_t sorted_idx,
                                      uint32_t field,
                                      uint32_t len) {
    SvFileNode *n;
    if (sorted_idx >= g_node_count) {
        return 0u;
    }
    n = &g_nodes[g_order[sorted_idx]];
    if (field == 0u) {
        if (len >= SV_VER_CAP) {
            len = SV_VER_CAP - 1u;
        }
        zero_bytes(n->version, SV_VER_CAP);
        copy_bytes(n->version, g_in_a, len);
        n->ver_len = len;
        return 1u;
    }
    if (field == 1u) {
        if (len >= SV_CAT_CAP) {
            len = SV_CAT_CAP - 1u;
        }
        zero_bytes(n->catalog, SV_CAT_CAP);
        copy_bytes(n->catalog, g_in_a, len);
        n->cat_len = len;
        return 1u;
    }
    if (field == 2u) {
        if (len >= SV_SIGNER_CAP) {
            len = SV_SIGNER_CAP - 1u;
        }
        zero_bytes(n->signed_by, SV_SIGNER_CAP);
        copy_bytes(n->signed_by, g_in_a, len);
        n->signer_len = len;
        return 1u;
    }
    if (field == 3u) {
        if (len >= SV_DATE_CAP) {
            len = SV_DATE_CAP - 1u;
        }
        zero_bytes(n->last_modified, SV_DATE_CAP);
        copy_bytes(n->last_modified, g_in_a, len);
        n->date_len = len;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t sv_get_file_status(uint32_t sorted_idx) {
    if (sorted_idx >= g_node_count) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)g_nodes[g_order[sorted_idx]].status;
}

WASM_EXPORT uint32_t sv_get_file_name(uint32_t sorted_idx) {
    const SvFileNode *n;
    if (sorted_idx >= g_node_count) {
        return 0u;
    }
    n = &g_nodes[g_order[sorted_idx]];
    out_reset();
    out_put_bytes(n->file_name, n->name_len);
    return g_out_len;
}

WASM_EXPORT uint32_t sv_get_file_dir(uint32_t sorted_idx) {
    const SvFileNode *n;
    if (sorted_idx >= g_node_count) {
        return 0u;
    }
    n = &g_nodes[g_order[sorted_idx]];
    out_reset();
    out_put_bytes(n->dir_name, n->dir_len);
    return g_out_len;
}

/* --- Scan counters (GAPPDATA in sigverif.h) --- */

WASM_EXPORT uint32_t sv_get_total_files(void) {
    return g_dw_files;
}

WASM_EXPORT uint32_t sv_get_signed_count(void) {
    return g_dw_signed;
}

WASM_EXPORT uint32_t sv_get_unsigned_count(void) {
    return g_dw_unsigned;
}

WASM_EXPORT uint32_t sv_get_unscanned_count(void) {
    uint32_t scanned = g_dw_signed + g_dw_unsigned;
    return g_dw_files > scanned ? (g_dw_files - scanned) : 0u;
}

WASM_EXPORT uint32_t sv_get_skipped_count(void) {
    return g_dw_skipped;
}

/* --- Wildcard pattern matcher (walkpath.c / FindFirstFile semantics) --- */

/*
 * Case-insensitive wildcard match: g_in_a = filename, g_in_b = pattern.
 * Supports '*' (zero or more chars) and '?' (single char).
 * Skips "." and ".." entries as FindFile in walkpath.c does.
 */
WASM_EXPORT uint32_t sv_match_pattern(uint32_t name_len, uint32_t pat_len) {
    uint32_t ni = 0;
    uint32_t pi = 0;
    uint32_t star_pi = 0xFFFFFFFFu;
    uint32_t star_ni = 0;

    if (name_len > SV_TEXT_CAP) {
        name_len = SV_TEXT_CAP;
    }
    if (pat_len > SV_TEXT_CAP) {
        pat_len = SV_TEXT_CAP;
    }

    /* walkpath.c: ignore "." and ".." */
    if (name_len == 1u && g_in_a[0] == (uint8_t)'.') {
        return 0u;
    }
    if (name_len == 2u && g_in_a[0] == (uint8_t)'.' && g_in_a[1] == (uint8_t)'.') {
        return 0u;
    }

    /* Win32 FindFirstFile treats "*.*" as matching all filenames. */
    if (pat_len == 3u &&
        g_in_b[0] == (uint8_t)'*' &&
        g_in_b[1] == (uint8_t)'.' &&
        g_in_b[2] == (uint8_t)'*') {
        return 1u;
    }

    while (ni < name_len) {
        if (pi < pat_len && g_in_b[pi] == (uint8_t)'*') {
            star_pi = pi++;
            star_ni = ni;
        } else if (pi < pat_len &&
                   (g_in_b[pi] == (uint8_t)'?' ||
                    to_lower_ascii(g_in_b[pi]) == to_lower_ascii(g_in_a[ni]))) {
            ni++;
            pi++;
        } else if (star_pi != 0xFFFFFFFFu) {
            pi = star_pi + 1u;
            ni = ++star_ni;
        } else {
            return 0u;
        }
    }

    while (pi < pat_len && g_in_b[pi] == (uint8_t)'*') {
        pi++;
    }
    return (pi == pat_len) ? 1u : 0u;
}

/* --- Advanced dialog presets & validation (advanced.c) --- */

WASM_EXPORT uint32_t sv_get_extension_preset(uint32_t preset_id) {
    out_reset();
    switch (preset_id) {
    case SV_PRESET_EXE: out_put_cstr("*.exe"); break;
    case SV_PRESET_DLL: out_put_cstr("*.dll"); break;
    case SV_PRESET_SYS: out_put_cstr("*.sys"); break;
    case SV_PRESET_DRV: out_put_cstr("*.drv"); break;
    case SV_PRESET_OCX: out_put_cstr("*.ocx"); break;
    case SV_PRESET_ALL: out_put_cstr("*.*");   break;
    default:            return 0u;
    }
    return g_out_len;
}

WASM_EXPORT uint32_t sv_get_preset_count(void) {
    return SV_PRESET_COUNT;
}

WASM_EXPORT void sv_set_search_options(uint32_t b_user_scan,
                                       uint32_t b_sub_folders,
                                       uint32_t path_len,
                                       uint32_t pat_len) {
    g_b_user_scan = b_user_scan ? 1u : 0u;
    g_b_sub_folders = b_sub_folders ? 1u : 0u;
    if (path_len >= SV_DIR_CAP) {
        path_len = SV_DIR_CAP - 1u;
    }
    if (pat_len >= SV_NAME_CAP) {
        pat_len = SV_NAME_CAP - 1u;
    }
    if (path_len > 0u) {
        zero_bytes(g_scan_path, SV_DIR_CAP);
        copy_bytes(g_scan_path, g_in_a, path_len);
        g_scan_path_len = path_len;
    }
    if (pat_len > 0u) {
        zero_bytes(g_scan_pattern, SV_NAME_CAP);
        copy_bytes(g_scan_pattern, g_in_b, pat_len);
        g_scan_pattern_len = pat_len;
    }
}

/* Pack/unpack SIGVERIF_FLAGS (logfile.c: LogFile_OnOK). */
WASM_EXPORT uint32_t sv_get_registry_flags(void) {
    uint32_t flags = 0u;
    if (g_b_logging_enabled) {
        flags |= SV_FLAG_LOGGING_ENABLED;
    }
    if (g_b_overwrite) {
        flags |= SV_FLAG_OVERWRITE;
    }
    return flags;
}

WASM_EXPORT void sv_set_registry_flags(uint32_t flags) {
    g_b_logging_enabled = (flags & SV_FLAG_LOGGING_ENABLED) ? 1u : 0u;
    g_b_overwrite = (flags & SV_FLAG_OVERWRITE) ? 1u : 0u;
}

/* Validate log filename in g_in_a[0..len]: reject empty, invalid path chars, trailing dot/space. */
WASM_EXPORT uint32_t sv_validate_log_name(uint32_t len) {
    uint32_t i;
    if (len == 0u || len >= SV_MAX_PATH) {
        return 0u;
    }
    if (len > SV_TEXT_CAP) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        uint8_t c = g_in_a[i];
        if (c < 0x20u || c == (uint8_t)'<' || c == (uint8_t)'>' ||
            c == (uint8_t)'"' || c == (uint8_t)'|' ||
            c == (uint8_t)'?' || c == (uint8_t)'*') {
            return 0u;
        }
        /* Colon only valid as drive letter separator at index 1. */
        if (c == (uint8_t)':' && i != 1u) {
            return 0u;
        }
    }
    if (g_in_a[len - 1u] == (uint8_t)' ' || g_in_a[len - 1u] == (uint8_t)'.') {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t sv_set_log_file(uint32_t len) {
    if (!sv_validate_log_name(len)) {
        return 0u;
    }
    if (len >= SV_DIR_CAP) {
        len = SV_DIR_CAP - 1u;
    }
    zero_bytes(g_log_file, SV_DIR_CAP);
    copy_bytes(g_log_file, g_in_a, len);
    g_log_file_len = len;
    return 1u;
}

/* --- Log-file line and header formatters (logfile.c / sigverif.rc) --- */

/*
 * Format summary line matching IDS_TOTALS in sigverif.rc:
 * "Scan Results:  Total Files: %d, Signed: %d, Unsigned: %d, Not Scanned: %d\r\n\r\n"
 */
WASM_EXPORT uint32_t sv_format_summary(void) {
    uint32_t not_scanned = sv_get_unscanned_count();
    out_reset();
    out_put_cstr("Scan Results:  Total Files: ");
    out_put_u32(g_dw_files);
    out_put_cstr(", Signed: ");
    out_put_u32(g_dw_signed);
    out_put_cstr(", Unsigned: ");
    out_put_u32(g_dw_unsigned);
    out_put_cstr(", Not Scanned: ");
    out_put_u32(not_scanned);
    out_put_cstr("\r\n\r\n");
    return g_out_len;
}

/* Format OS platform + architecture string matching PrintFileList (logfile.c). */
WASM_EXPORT uint32_t sv_format_os_line(uint32_t platform_id,
                                       uint32_t proc_arch,
                                       uint32_t major_ver,
                                       uint32_t minor_ver,
                                       uint32_t build_num) {
    out_reset();
    out_put_cstr("OS Platform:  ");
    switch (platform_id) {
    case SV_VER_PLATFORM_WIN32_NT:
        out_put_cstr("Windows 2000");
        switch (proc_arch) {
        case SV_PROC_ARCH_INTEL: out_put_cstr(" (x86)"); break;
        case SV_PROC_ARCH_MIPS:  out_put_cstr(" (MIPS)"); break;
        case SV_PROC_ARCH_ALPHA: out_put_cstr(" (Alpha)"); break;
        case SV_PROC_ARCH_PPC:   out_put_cstr(" (PPC)"); break;
        default: break;
        }
        break;
    case SV_VER_PLATFORM_WIN32_WINDOWS:
        out_put_cstr("Windows 9x");
        break;
    case SV_VER_PLATFORM_WIN32S:
        out_put_cstr("Windows 3.x");
        break;
    default:
        out_put_cstr("Unknown");
        break;
    }
    out_put_cstr(", Version:  ");
    out_put_u32(major_ver);
    out_put_byte((uint8_t)'.');
    out_put_u32(minor_ver);
    out_put_cstr(", Build: ");
    out_put_u32(build_num & 0xFFFFu);
    out_put_cstr(", CSDVersion:  ");
    out_put_cstr("\r\n");
    return g_out_len;
}

/*
 * Format one scanned file entry matching PrintFileListItems (logfile.c):
 * IDS_STRING(name) + IDS_SPACES + IDS_STRING2(date) + IDS_SPACES +
 * IDS_STRING(version|"None") + IDS_STRING("Signed"|"Not Signed") +
 * IDS_STRING(catalog|"N/A") + signed_by + "\r\n"
 */
WASM_EXPORT uint32_t sv_format_file_line(uint32_t sorted_idx) {
    const SvFileNode *n;
    if (sorted_idx >= g_node_count) {
        return 0u;
    }
    n = &g_nodes[g_order[sorted_idx]];
    out_reset();
    if (!n->b_scanned) {
        out_put_fixed(n->file_name, n->name_len, 20u);
        if (n->last_error == SV_ERROR_FILE_NOT_FOUND) {
            out_put_cstr("The file is not installed.\r\n");
        } else if (n->status == SV_STATUS_SKIPPED) {
            out_put_cstr("Skipped.\r\n");
        } else {
            out_put_cstr("\r\n");
        }
        return g_out_len;
    }
    out_put_fixed(n->file_name, n->name_len, 20u);
    out_put_cstr("     ");
    if (n->date_len > 0u) {
        out_put_fixed(n->last_modified, n->date_len, 10u);
    } else {
        out_put_fixed_cstr("Unknown", 10u);
    }
    out_put_cstr("     ");
    if (n->ver_len > 0u) {
        out_put_fixed(n->version, n->ver_len, 20u);
    } else {
        out_put_fixed_cstr("None", 20u);
    }
    out_put_fixed_cstr(n->b_signed ? "Signed" : "Not Signed", 20u);
    if (n->cat_len > 0u) {
        out_put_fixed(n->catalog, n->cat_len, 20u);
    } else {
        out_put_fixed_cstr("N/A", 20u);
    }
    if (n->signer_len > 0u) {
        out_put_bytes(n->signed_by, n->signer_len);
    }
    out_put_cstr("\r\n");
    return g_out_len;
}

/* Format directory header matching IDS_DIR ("[%s]\r\n") in sigverif.rc. */
WASM_EXPORT uint32_t sv_format_dir_header(uint32_t sorted_idx) {
    const SvFileNode *n;
    if (sorted_idx >= g_node_count) {
        return 0u;
    }
    n = &g_nodes[g_order[sorted_idx]];
    out_reset();
    out_put_byte((uint8_t)'[');
    out_put_bytes(n->dir_name, n->dir_len);
    out_put_cstr("]\r\n");
    return g_out_len;
}

/* Format log banner header matching IDS_LOGHEADER1 in sigverif.rc. */
WASM_EXPORT uint32_t sv_format_log_banner(void) {
    out_reset();
    out_put_cstr("********************************\r\n\r\nMicrosoft Signature Verification\r\n");
    return g_out_len;
}
