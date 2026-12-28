/*
 * NT 5.1 (Windows XP SP1) DOS FASTOPEN core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/fastopen/fastopen.asm:
 *       On NT, FASTOPEN.EXE is a stub that exits via INT 21h AH=4Ch AL=0.
 *   - base/mvdm/dos/v86/cmd/fastopen/makefile.sub:
 *       References $(inc)\fastopen.inc for FASTOPEN definitions.
 *   - base/mvdm/dos/v86/inc/fastopen.inc:
 *       Name caching subfunctions:
 *         FONC_Look_up (1), FONC_insert (2), FONC_delete (3),
 *         FONC_update (4), FONC_purge (5), FONC_Rename (6)
 *       Extent caching subfunctions:
 *         FSK_Open (11), FSK_Close (12), FSK_Delete (13),
 *         FSK_Lookup (14), FSK_Insert (15), FSK_Trunc (16)
 *       DOS flags:
 *         FastOpen_Set (0x01), FastOpen_Reset (0xFE),
 *         Lookup_Success (0x02), Lookup_Reset (0xFD),
 *         Special_Fill_Set (0x04), No_Lookup (0x08), Set_For_Search (0x10)
 *       Structures:
 *         CMPCT_DIR_INFO (27 bytes: 11B CDI_file_name + metadata)
 *         FASTOPEN_EXTENDED_INFO (11 bytes)
 *         NAME_RECORD (48 bytes: 5 ptr words + 27B CMPCT_DIR_INFO + 11B FEI)
 *         DRIVE_CACHE_HEADER (13 bytes)
 *         DRIVE_HEADER (16 bytes)
 *         FILE_HEADER (16 bytes)
 *         EXTENT_HEADER (16 bytes: 8 words including LRU prev/next)
 *       EMS constants:
 *         HeaderSize (8), ExtendSize (8), Num_Of_Pages (1), Num_Of_Segs (2)
 *   - base/mvdm/dos/v86/inc/fastxxxx.inc:
 *       FastOpen_ID (1), FastSeek_ID (2), Fast_yes (0x80)
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static buffers and byte loops (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 fastopen.inc subfunction constants ---- */

#define FASTOPEN_FONC_LOOKUP   1u
#define FASTOPEN_FONC_INSERT   2u
#define FASTOPEN_FONC_DELETE   3u
#define FASTOPEN_FONC_UPDATE   4u
#define FASTOPEN_FONC_PURGE    5u
#define FASTOPEN_FONC_RENAME   6u

#define FASTOPEN_FSK_OPEN      11u
#define FASTOPEN_FSK_CLOSE     12u
#define FASTOPEN_FSK_DELETE    13u
#define FASTOPEN_FSK_LOOKUP    14u
#define FASTOPEN_FSK_INSERT    15u
#define FASTOPEN_FSK_TRUNC     16u

/* ---- NT 5.1 fastopen.inc / fastxxxx.inc structure sizes ---- */

#define FASTOPEN_NAME_LEN               11u  /* CDI_file_name: 8.3 FCB name */
#define FASTOPEN_CMPCT_DIR_INFO_SIZE    27u  /* CMPCT_DIR_INFO */
#define FASTOPEN_EXTENDED_INFO_SIZE     11u  /* FASTOPEN_EXTENDED_INFO */
#define FASTOPEN_NAME_RECORD_SIZE       48u  /* NAME_RECORD */
#define FASTOPEN_DRIVE_CACHE_HDR_SIZE   13u  /* DRIVE_CACHE_HEADER */
#define FASTOPEN_DRIVE_HEADER_SIZE      16u  /* DRIVE_HEADER */
#define FASTOPEN_FILE_HEADER_SIZE       16u  /* FILE_HEADER */
#define FASTOPEN_EXTENT_HEADER_SIZE     16u  /* EXTENT_HEADER */

/* Struct ID selectors for fastopen_get_struct_size() */
#define FASTOPEN_STRUCT_NAME_RECORD      0u
#define FASTOPEN_STRUCT_EXTENT_HEADER    1u
#define FASTOPEN_STRUCT_CMPCT_DIR_INFO   2u
#define FASTOPEN_STRUCT_EXTENDED_INFO    3u
#define FASTOPEN_STRUCT_DRIVE_CACHE_HDR  4u
#define FASTOPEN_STRUCT_DRIVE_HEADER     5u
#define FASTOPEN_STRUCT_FILE_HEADER      6u

/* ---- Limits and flags ---- */

#define FASTOPEN_MIN_COUNT       10u
#define FASTOPEN_MAX_COUNT       999u
#define FASTOPEN_MAX_DRIVES      24u   /* C: through Z: */
#define FASTOPEN_CACHE_MAX       64u
#define FASTOPEN_INVALID_IDX     0xFFFFFFFFu
#define FASTOPEN_NOT_FOUND       0xFFFFFFFFu

#define FASTOPEN_FLAG_EMS        0x01u /* /X expanded memory switch */
#define FASTOPEN_FLAG_HAS_NAME   0x02u
#define FASTOPEN_FLAG_HAS_EXTENT 0x04u

/* Parse status codes */
#define FASTOPEN_OK              0u
#define FASTOPEN_ERR_EMPTY       1u
#define FASTOPEN_ERR_DRIVE       2u
#define FASTOPEN_ERR_COLON_EQ    3u
#define FASTOPEN_ERR_SYNTAX      4u
#define FASTOPEN_ERR_NAME_RANGE  5u
#define FASTOPEN_ERR_EXT_RANGE   6u
#define FASTOPEN_ERR_SWITCH      7u
#define FASTOPEN_ERR_NO_COUNT    8u

#define FASTOPEN_IO_BUF_SIZE     512u

/* ---- Static freestanding storage ---- */

typedef struct {
    uint8_t  drive;      /* 'C'..'Z' */
    uint8_t  pad0;
    uint16_t pad1;
    uint32_t name_count;
    uint32_t extent_count;
    uint32_t flags;
} FastopenSpec;

typedef struct {
    uint8_t  used;
    uint8_t  drive;      /* 'C'..'Z' */
    uint8_t  name[FASTOPEN_NAME_LEN];
    uint8_t  pad;
    uint32_t parent_cluster;
    uint32_t dir_entry_cluster;
    uint32_t lru_prev;   /* towards MRU head */
    uint32_t lru_next;   /* towards LRU tail */
} NameCacheEntry;

typedef struct {
    uint8_t  used;
    uint8_t  drive;      /* 'C'..'Z' */
    uint16_t pad;
    uint32_t first_cluster;
    uint32_t logical_cluster_idx;
    uint32_t physical_cluster;
    uint32_t lru_prev;   /* towards MRU head */
    uint32_t lru_next;   /* towards LRU tail */
} ExtentCacheEntry;

static uint8_t g_io_buf[FASTOPEN_IO_BUF_SIZE];

static FastopenSpec g_specs[FASTOPEN_MAX_DRIVES];
static uint32_t g_spec_count = 0u;

static NameCacheEntry g_name_entries[FASTOPEN_CACHE_MAX];
static uint32_t g_name_head = FASTOPEN_INVALID_IDX;
static uint32_t g_name_tail = FASTOPEN_INVALID_IDX;
static uint32_t g_name_count = 0u;
static uint32_t g_name_cap = FASTOPEN_CACHE_MAX;
static uint32_t g_name_hits = 0u;
static uint32_t g_name_misses = 0u;
static uint32_t g_name_evicts = 0u;

static ExtentCacheEntry g_ext_entries[FASTOPEN_CACHE_MAX];
static uint32_t g_ext_head = FASTOPEN_INVALID_IDX;
static uint32_t g_ext_tail = FASTOPEN_INVALID_IDX;
static uint32_t g_ext_count = 0u;
static uint32_t g_ext_cap = FASTOPEN_CACHE_MAX;
static uint32_t g_ext_hits = 0u;
static uint32_t g_ext_misses = 0u;
static uint32_t g_ext_evicts = 0u;

/* ---- Static byte helpers (avoid memcpy/memset imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - (uint8_t)'a' + (uint8_t)'A');
    }
    return c;
}

static uint8_t is_space_ascii(uint8_t c) {
    return (uint8_t)(c == (uint8_t)' ' || c == (uint8_t)'\t' ||
                     c == (uint8_t)'\r' || c == (uint8_t)'\n');
}

static uint8_t is_digit_ascii(uint8_t c) {
    return (uint8_t)(c >= (uint8_t)'0' && c <= (uint8_t)'9');
}

static uint8_t normalize_drive(uint8_t d) {
    if (d >= (uint8_t)'C' && d <= (uint8_t)'Z') {
        return d;
    }
    if (d >= (uint8_t)'c' && d <= (uint8_t)'z') {
        return (uint8_t)(d - (uint8_t)'a' + (uint8_t)'A');
    }
    if (d >= 2u && d <= 25u) {
        return (uint8_t)((uint8_t)'A' + d);
    }
    return 0u;
}

static void write_u32_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
    dst[2] = (uint8_t)((val >> 16) & 0xFFu);
    dst[3] = (uint8_t)((val >> 24) & 0xFFu);
}

static void copy_name11_upper(uint8_t *dst, const uint8_t *src) {
    uint32_t i;
    for (i = 0u; i < FASTOPEN_NAME_LEN; i++) {
        dst[i] = to_upper_ascii(src[i]);
    }
}

static uint32_t names_equal11(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    for (i = 0u; i < FASTOPEN_NAME_LEN; i++) {
        if (to_upper_ascii(a[i]) != to_upper_ascii(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static void write_spec_out(uint8_t *out, uint8_t drive, uint32_t name_count,
                           uint32_t extent_count, uint32_t flags) {
    write_u32_le(out + 0u, (uint32_t)drive);
    write_u32_le(out + 4u, name_count);
    write_u32_le(out + 8u, extent_count);
    write_u32_le(out + 12u, flags);
}

/* ---- IO buffer and metadata exports ---- */

WASM_EXPORT uint32_t fastopen_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_io_buf[0];
}

WASM_EXPORT uint32_t fastopen_io_buf_size(void) {
    return FASTOPEN_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t fastopen_get_struct_size(uint32_t which) {
    switch (which) {
    case FASTOPEN_STRUCT_NAME_RECORD:
        return FASTOPEN_NAME_RECORD_SIZE;
    case FASTOPEN_STRUCT_EXTENT_HEADER:
        return FASTOPEN_EXTENT_HEADER_SIZE;
    case FASTOPEN_STRUCT_CMPCT_DIR_INFO:
        return FASTOPEN_CMPCT_DIR_INFO_SIZE;
    case FASTOPEN_STRUCT_EXTENDED_INFO:
        return FASTOPEN_EXTENDED_INFO_SIZE;
    case FASTOPEN_STRUCT_DRIVE_CACHE_HDR:
        return FASTOPEN_DRIVE_CACHE_HDR_SIZE;
    case FASTOPEN_STRUCT_DRIVE_HEADER:
        return FASTOPEN_DRIVE_HEADER_SIZE;
    case FASTOPEN_STRUCT_FILE_HEADER:
        return FASTOPEN_FILE_HEADER_SIZE;
    default:
        return 0u;
    }
}

/* ---- Drive-letter cache slot parser ---- */

static uint32_t parse_u32_bounded(const uint8_t *s, uint32_t len,
                                  uint32_t *pos, uint32_t *out_val) {
    uint32_t p = *pos;
    uint32_t digits = 0u;
    uint32_t val = 0u;
    while (p < len && is_digit_ascii(s[p])) {
        if (val < 100000u) {
            val = val * 10u + (uint32_t)(s[p] - (uint8_t)'0');
        }
        digits++;
        p++;
    }
    if (digits == 0u) {
        return 0u;
    }
    *pos = p;
    *out_val = val;
    return 1u;
}

static uint32_t parse_one_slot(const uint8_t *s, uint32_t len, uint32_t *pos,
                               uint8_t *out_drive, uint32_t *out_name,
                               uint32_t *out_extent, uint32_t *out_flags) {
    uint32_t p = *pos;
    uint8_t drv;
    uint32_t name_cnt = 0u;
    uint32_t ext_cnt = 0u;
    uint32_t flags = 0u;

    while (p < len && is_space_ascii(s[p])) {
        p++;
    }
    if (p >= len) {
        return FASTOPEN_ERR_EMPTY;
    }

    drv = to_upper_ascii(s[p]);
    if (drv < (uint8_t)'C' || drv > (uint8_t)'Z') {
        return FASTOPEN_ERR_DRIVE;
    }
    p++;

    if (p + 1u >= len || s[p] != (uint8_t)':' || s[p + 1u] != (uint8_t)'=') {
        return FASTOPEN_ERR_COLON_EQ;
    }
    p += 2u;

    if (p >= len) {
        return FASTOPEN_ERR_NO_COUNT;
    }

    if (s[p] == (uint8_t)'(') {
        p++;
        while (p < len && is_space_ascii(s[p])) {
            p++;
        }
        if (p < len && is_digit_ascii(s[p])) {
            if (!parse_u32_bounded(s, len, &p, &name_cnt)) {
                return FASTOPEN_ERR_SYNTAX;
            }
            if (name_cnt < FASTOPEN_MIN_COUNT || name_cnt > FASTOPEN_MAX_COUNT) {
                return FASTOPEN_ERR_NAME_RANGE;
            }
            flags |= FASTOPEN_FLAG_HAS_NAME;
        }
        while (p < len && is_space_ascii(s[p])) {
            p++;
        }
        if (p < len && s[p] == (uint8_t)',') {
            p++;
            while (p < len && is_space_ascii(s[p])) {
                p++;
            }
            if (p < len && is_digit_ascii(s[p])) {
                if (!parse_u32_bounded(s, len, &p, &ext_cnt)) {
                    return FASTOPEN_ERR_SYNTAX;
                }
                if (ext_cnt < FASTOPEN_MIN_COUNT || ext_cnt > FASTOPEN_MAX_COUNT) {
                    return FASTOPEN_ERR_EXT_RANGE;
                }
                flags |= FASTOPEN_FLAG_HAS_EXTENT;
            }
        }
        while (p < len && is_space_ascii(s[p])) {
            p++;
        }
        if (p >= len || s[p] != (uint8_t)')') {
            return FASTOPEN_ERR_SYNTAX;
        }
        p++;
        if ((flags & (FASTOPEN_FLAG_HAS_NAME | FASTOPEN_FLAG_HAS_EXTENT)) == 0u) {
            return FASTOPEN_ERR_NO_COUNT;
        }
    } else if (is_digit_ascii(s[p])) {
        if (!parse_u32_bounded(s, len, &p, &name_cnt)) {
            return FASTOPEN_ERR_SYNTAX;
        }
        if (name_cnt < FASTOPEN_MIN_COUNT || name_cnt > FASTOPEN_MAX_COUNT) {
            return FASTOPEN_ERR_NAME_RANGE;
        }
        flags |= FASTOPEN_FLAG_HAS_NAME;
    } else {
        return FASTOPEN_ERR_SYNTAX;
    }

    /* Optional attached /X switch (e.g. C:=50/X) */
    if (p < len && s[p] == (uint8_t)'/') {
        if (p + 1u < len && to_upper_ascii(s[p + 1u]) == (uint8_t)'X') {
            flags |= FASTOPEN_FLAG_EMS;
            p += 2u;
        } else {
            return FASTOPEN_ERR_SWITCH;
        }
    }

    *pos = p;
    *out_drive = drv;
    *out_name = name_cnt;
    *out_extent = ext_cnt;
    *out_flags = flags;
    return FASTOPEN_OK;
}

WASM_EXPORT uint32_t fastopen_parse_spec(uint32_t ptr, uint32_t len, uint32_t out_ptr) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos = 0u;
    uint8_t drv = 0u;
    uint32_t name_cnt = 0u;
    uint32_t ext_cnt = 0u;
    uint32_t flags = 0u;
    uint32_t rc;

    if (ptr == 0u || len == 0u) {
        return FASTOPEN_ERR_EMPTY;
    }
    rc = parse_one_slot(s, len, &pos, &drv, &name_cnt, &ext_cnt, &flags);
    if (rc != FASTOPEN_OK) {
        return rc;
    }

    while (pos < len) {
        while (pos < len && is_space_ascii(s[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        if (s[pos] == (uint8_t)'/' && pos + 1u < len &&
            to_upper_ascii(s[pos + 1u]) == (uint8_t)'X') {
            flags |= FASTOPEN_FLAG_EMS;
            pos += 2u;
        } else {
            return (s[pos] == (uint8_t)'/') ? FASTOPEN_ERR_SWITCH : FASTOPEN_ERR_SYNTAX;
        }
    }

    if (out_ptr != 0u) {
        write_spec_out(out, drv, name_cnt, ext_cnt, flags);
    }
    return FASTOPEN_OK;
}

WASM_EXPORT uint32_t fastopen_parse_cmdline(uint32_t ptr, uint32_t len,
                                            uint32_t out_slots_ptr, uint32_t max_slots) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_slots_ptr;
    uint32_t pos = 0u;
    uint32_t count = 0u;
    uint32_t global_ems = 0u;
    uint32_t i;

    g_spec_count = 0u;
    zero_bytes((uint8_t *)&g_specs[0], (uint32_t)sizeof(g_specs));

    if (ptr == 0u || len == 0u) {
        return 0u;
    }

    while (pos < len) {
        while (pos < len && is_space_ascii(s[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        if (s[pos] == (uint8_t)'/') {
            if (pos + 1u < len && to_upper_ascii(s[pos + 1u]) == (uint8_t)'X') {
                global_ems = 1u;
                pos += 2u;
                continue;
            }
            return FASTOPEN_INVALID_IDX;
        }
        if (count >= FASTOPEN_MAX_DRIVES) {
            return FASTOPEN_INVALID_IDX;
        }
        {
            uint8_t drv = 0u;
            uint32_t name_cnt = 0u;
            uint32_t ext_cnt = 0u;
            uint32_t flags = 0u;
            uint32_t rc = parse_one_slot(s, len, &pos, &drv, &name_cnt, &ext_cnt, &flags);
            if (rc != FASTOPEN_OK) {
                return FASTOPEN_INVALID_IDX;
            }
            g_specs[count].drive = drv;
            g_specs[count].name_count = name_cnt;
            g_specs[count].extent_count = ext_cnt;
            g_specs[count].flags = flags;
            count++;
        }
    }

    if (global_ems != 0u) {
        for (i = 0u; i < count; i++) {
            g_specs[i].flags |= FASTOPEN_FLAG_EMS;
        }
    }
    g_spec_count = count;

    if (out_slots_ptr != 0u) {
        uint32_t n = (count < max_slots) ? count : max_slots;
        for (i = 0u; i < n; i++) {
            write_spec_out(out + (i * 16u), g_specs[i].drive, g_specs[i].name_count,
                           g_specs[i].extent_count, g_specs[i].flags);
        }
    }
    return count;
}

WASM_EXPORT uint32_t fastopen_get_spec_count(void) {
    return g_spec_count;
}

WASM_EXPORT uint32_t fastopen_get_spec_drive(uint32_t idx) {
    if (idx >= g_spec_count) {
        return 0u;
    }
    return (uint32_t)g_specs[idx].drive;
}

WASM_EXPORT uint32_t fastopen_get_spec_name_count(uint32_t idx) {
    if (idx >= g_spec_count) {
        return 0u;
    }
    return g_specs[idx].name_count;
}

WASM_EXPORT uint32_t fastopen_get_spec_extent_count(uint32_t idx) {
    if (idx >= g_spec_count) {
        return 0u;
    }
    return g_specs[idx].extent_count;
}

WASM_EXPORT uint32_t fastopen_get_spec_flags(uint32_t idx) {
    if (idx >= g_spec_count) {
        return 0u;
    }
    return g_specs[idx].flags;
}

/* ---- LRU Name Cache helpers (NAME_RECORD / nLRU_ptr / nMRU_ptr) ---- */

static void name_lru_unlink(uint32_t idx) {
    uint32_t prev = g_name_entries[idx].lru_prev;
    uint32_t next = g_name_entries[idx].lru_next;

    if (prev != FASTOPEN_INVALID_IDX) {
        g_name_entries[prev].lru_next = next;
    } else if (g_name_head == idx) {
        g_name_head = next;
    }

    if (next != FASTOPEN_INVALID_IDX) {
        g_name_entries[next].lru_prev = prev;
    } else if (g_name_tail == idx) {
        g_name_tail = prev;
    }

    g_name_entries[idx].lru_prev = FASTOPEN_INVALID_IDX;
    g_name_entries[idx].lru_next = FASTOPEN_INVALID_IDX;
}

static void name_lru_push_front(uint32_t idx) {
    g_name_entries[idx].lru_prev = FASTOPEN_INVALID_IDX;
    g_name_entries[idx].lru_next = g_name_head;
    if (g_name_head != FASTOPEN_INVALID_IDX) {
        g_name_entries[g_name_head].lru_prev = idx;
    } else {
        g_name_tail = idx;
    }
    g_name_head = idx;
}

static uint32_t name_find(uint8_t drv, uint32_t parent_cluster, const uint8_t *name11) {
    uint32_t cur = g_name_head;
    while (cur != FASTOPEN_INVALID_IDX) {
        if (g_name_entries[cur].used != 0u &&
            g_name_entries[cur].drive == drv &&
            g_name_entries[cur].parent_cluster == parent_cluster &&
            names_equal11(&g_name_entries[cur].name[0], name11) != 0u) {
            return cur;
        }
        cur = g_name_entries[cur].lru_next;
    }
    return FASTOPEN_INVALID_IDX;
}

static uint32_t name_alloc_slot(void) {
    uint32_t i;
    if (g_name_count < g_name_cap) {
        for (i = 0u; i < FASTOPEN_CACHE_MAX; i++) {
            if (g_name_entries[i].used == 0u) {
                return i;
            }
        }
    }
    if (g_name_tail != FASTOPEN_INVALID_IDX) {
        uint32_t victim = g_name_tail;
        name_lru_unlink(victim);
        g_name_entries[victim].used = 0u;
        g_name_count--;
        g_name_evicts++;
        return victim;
    }
    return FASTOPEN_INVALID_IDX;
}

WASM_EXPORT void fastopen_name_reset(void) {
    zero_bytes((uint8_t *)&g_name_entries[0], (uint32_t)sizeof(g_name_entries));
    g_name_head = FASTOPEN_INVALID_IDX;
    g_name_tail = FASTOPEN_INVALID_IDX;
    g_name_count = 0u;
    g_name_cap = FASTOPEN_CACHE_MAX;
    g_name_hits = 0u;
    g_name_misses = 0u;
    g_name_evicts = 0u;
}

WASM_EXPORT uint32_t fastopen_name_set_capacity(uint32_t cap) {
    if (cap == 0u || cap > FASTOPEN_CACHE_MAX) {
        return 0u;
    }
    while (g_name_count > cap && g_name_tail != FASTOPEN_INVALID_IDX) {
        uint32_t victim = g_name_tail;
        name_lru_unlink(victim);
        g_name_entries[victim].used = 0u;
        g_name_count--;
        g_name_evicts++;
    }
    g_name_cap = cap;
    return 1u;
}

WASM_EXPORT uint32_t fastopen_name_insert(uint8_t drive, uint32_t parent_cluster,
                                          uint32_t name11_ptr, uint32_t dir_entry_cluster) {
    uint8_t drv = normalize_drive(drive);
    const uint8_t *name11 = (const uint8_t *)(uintptr_t)name11_ptr;
    uint32_t idx;

    if (drv == 0u || name11_ptr == 0u) {
        return 0u;
    }

    idx = name_find(drv, parent_cluster, name11);
    if (idx != FASTOPEN_INVALID_IDX) {
        g_name_entries[idx].dir_entry_cluster = dir_entry_cluster;
        name_lru_unlink(idx);
        name_lru_push_front(idx);
        return 1u;
    }

    idx = name_alloc_slot();
    if (idx == FASTOPEN_INVALID_IDX) {
        return 0u;
    }

    g_name_entries[idx].used = 1u;
    g_name_entries[idx].drive = drv;
    copy_name11_upper(&g_name_entries[idx].name[0], name11);
    g_name_entries[idx].parent_cluster = parent_cluster;
    g_name_entries[idx].dir_entry_cluster = dir_entry_cluster;
    name_lru_push_front(idx);
    g_name_count++;
    return 1u;
}

WASM_EXPORT uint32_t fastopen_name_lookup(uint8_t drive, uint32_t parent_cluster,
                                          uint32_t name11_ptr) {
    uint8_t drv = normalize_drive(drive);
    const uint8_t *name11 = (const uint8_t *)(uintptr_t)name11_ptr;
    uint32_t idx;

    if (drv == 0u || name11_ptr == 0u) {
        g_name_misses++;
        return FASTOPEN_NOT_FOUND;
    }

    idx = name_find(drv, parent_cluster, name11);
    if (idx == FASTOPEN_INVALID_IDX) {
        g_name_misses++;
        return FASTOPEN_NOT_FOUND;
    }

    g_name_hits++;
    if (idx != g_name_head) {
        name_lru_unlink(idx);
        name_lru_push_front(idx);
    }
    return g_name_entries[idx].dir_entry_cluster;
}

WASM_EXPORT uint32_t fastopen_name_delete(uint8_t drive, uint32_t parent_cluster,
                                          uint32_t name11_ptr) {
    uint8_t drv = normalize_drive(drive);
    const uint8_t *name11 = (const uint8_t *)(uintptr_t)name11_ptr;
    uint32_t idx;

    if (drv == 0u || name11_ptr == 0u) {
        return 0u;
    }

    idx = name_find(drv, parent_cluster, name11);
    if (idx == FASTOPEN_INVALID_IDX) {
        return 0u;
    }

    name_lru_unlink(idx);
    g_name_entries[idx].used = 0u;
    g_name_count--;
    return 1u;
}

WASM_EXPORT uint32_t fastopen_name_invalidate_drive(uint8_t drive) {
    uint8_t drv = normalize_drive(drive);
    uint32_t cur = g_name_head;
    uint32_t removed = 0u;

    if (drv == 0u) {
        return 0u;
    }

    while (cur != FASTOPEN_INVALID_IDX) {
        uint32_t next = g_name_entries[cur].lru_next;
        if (g_name_entries[cur].used != 0u && g_name_entries[cur].drive == drv) {
            name_lru_unlink(cur);
            g_name_entries[cur].used = 0u;
            g_name_count--;
            removed++;
        }
        cur = next;
    }
    return removed;
}

WASM_EXPORT uint32_t fastopen_name_count(void) {
    return g_name_count;
}

WASM_EXPORT uint32_t fastopen_name_capacity(void) {
    return g_name_cap;
}

WASM_EXPORT uint32_t fastopen_name_hits(void) {
    return g_name_hits;
}

WASM_EXPORT uint32_t fastopen_name_misses(void) {
    return g_name_misses;
}

WASM_EXPORT uint32_t fastopen_name_evicts(void) {
    return g_name_evicts;
}

WASM_EXPORT uint32_t fastopen_name_get_mru_cluster(void) {
    if (g_name_head == FASTOPEN_INVALID_IDX) {
        return FASTOPEN_NOT_FOUND;
    }
    return g_name_entries[g_name_head].dir_entry_cluster;
}

WASM_EXPORT uint32_t fastopen_name_get_lru_cluster(void) {
    if (g_name_tail == FASTOPEN_INVALID_IDX) {
        return FASTOPEN_NOT_FOUND;
    }
    return g_name_entries[g_name_tail].dir_entry_cluster;
}

/* ---- LRU Extent Cache helpers (EXTENT_HEADER / EH_Next_LRU_Ptr / EH_Prev_LRU_Ptr) ---- */

static void ext_lru_unlink(uint32_t idx) {
    uint32_t prev = g_ext_entries[idx].lru_prev;
    uint32_t next = g_ext_entries[idx].lru_next;

    if (prev != FASTOPEN_INVALID_IDX) {
        g_ext_entries[prev].lru_next = next;
    } else if (g_ext_head == idx) {
        g_ext_head = next;
    }

    if (next != FASTOPEN_INVALID_IDX) {
        g_ext_entries[next].lru_prev = prev;
    } else if (g_ext_tail == idx) {
        g_ext_tail = prev;
    }

    g_ext_entries[idx].lru_prev = FASTOPEN_INVALID_IDX;
    g_ext_entries[idx].lru_next = FASTOPEN_INVALID_IDX;
}

static void ext_lru_push_front(uint32_t idx) {
    g_ext_entries[idx].lru_prev = FASTOPEN_INVALID_IDX;
    g_ext_entries[idx].lru_next = g_ext_head;
    if (g_ext_head != FASTOPEN_INVALID_IDX) {
        g_ext_entries[g_ext_head].lru_prev = idx;
    } else {
        g_ext_tail = idx;
    }
    g_ext_head = idx;
}

static uint32_t ext_find(uint8_t drv, uint32_t first_cluster, uint32_t logical_cluster_idx) {
    uint32_t cur = g_ext_head;
    while (cur != FASTOPEN_INVALID_IDX) {
        if (g_ext_entries[cur].used != 0u &&
            g_ext_entries[cur].drive == drv &&
            g_ext_entries[cur].first_cluster == first_cluster &&
            g_ext_entries[cur].logical_cluster_idx == logical_cluster_idx) {
            return cur;
        }
        cur = g_ext_entries[cur].lru_next;
    }
    return FASTOPEN_INVALID_IDX;
}

static uint32_t ext_alloc_slot(void) {
    uint32_t i;
    if (g_ext_count < g_ext_cap) {
        for (i = 0u; i < FASTOPEN_CACHE_MAX; i++) {
            if (g_ext_entries[i].used == 0u) {
                return i;
            }
        }
    }
    if (g_ext_tail != FASTOPEN_INVALID_IDX) {
        uint32_t victim = g_ext_tail;
        ext_lru_unlink(victim);
        g_ext_entries[victim].used = 0u;
        g_ext_count--;
        g_ext_evicts++;
        return victim;
    }
    return FASTOPEN_INVALID_IDX;
}

WASM_EXPORT void fastopen_extent_reset(void) {
    zero_bytes((uint8_t *)&g_ext_entries[0], (uint32_t)sizeof(g_ext_entries));
    g_ext_head = FASTOPEN_INVALID_IDX;
    g_ext_tail = FASTOPEN_INVALID_IDX;
    g_ext_count = 0u;
    g_ext_cap = FASTOPEN_CACHE_MAX;
    g_ext_hits = 0u;
    g_ext_misses = 0u;
    g_ext_evicts = 0u;
}

WASM_EXPORT uint32_t fastopen_extent_set_capacity(uint32_t cap) {
    if (cap == 0u || cap > FASTOPEN_CACHE_MAX) {
        return 0u;
    }
    while (g_ext_count > cap && g_ext_tail != FASTOPEN_INVALID_IDX) {
        uint32_t victim = g_ext_tail;
        ext_lru_unlink(victim);
        g_ext_entries[victim].used = 0u;
        g_ext_count--;
        g_ext_evicts++;
    }
    g_ext_cap = cap;
    return 1u;
}

WASM_EXPORT uint32_t fastopen_extent_insert(uint8_t drive, uint32_t first_cluster,
                                            uint32_t logical_cluster_idx,
                                            uint32_t physical_cluster) {
    uint8_t drv = normalize_drive(drive);
    uint32_t idx;

    if (drv == 0u) {
        return 0u;
    }

    idx = ext_find(drv, first_cluster, logical_cluster_idx);
    if (idx != FASTOPEN_INVALID_IDX) {
        g_ext_entries[idx].physical_cluster = physical_cluster;
        ext_lru_unlink(idx);
        ext_lru_push_front(idx);
        return 1u;
    }

    idx = ext_alloc_slot();
    if (idx == FASTOPEN_INVALID_IDX) {
        return 0u;
    }

    g_ext_entries[idx].used = 1u;
    g_ext_entries[idx].drive = drv;
    g_ext_entries[idx].first_cluster = first_cluster;
    g_ext_entries[idx].logical_cluster_idx = logical_cluster_idx;
    g_ext_entries[idx].physical_cluster = physical_cluster;
    ext_lru_push_front(idx);
    g_ext_count++;
    return 1u;
}

WASM_EXPORT uint32_t fastopen_extent_lookup(uint8_t drive, uint32_t first_cluster,
                                            uint32_t logical_cluster_idx) {
    uint8_t drv = normalize_drive(drive);
    uint32_t idx;

    if (drv == 0u) {
        g_ext_misses++;
        return FASTOPEN_NOT_FOUND;
    }

    idx = ext_find(drv, first_cluster, logical_cluster_idx);
    if (idx == FASTOPEN_INVALID_IDX) {
        g_ext_misses++;
        return FASTOPEN_NOT_FOUND;
    }

    g_ext_hits++;
    if (idx != g_ext_head) {
        ext_lru_unlink(idx);
        ext_lru_push_front(idx);
    }
    return g_ext_entries[idx].physical_cluster;
}

WASM_EXPORT uint32_t fastopen_extent_delete(uint8_t drive, uint32_t first_cluster,
                                            uint32_t logical_cluster_idx) {
    uint8_t drv = normalize_drive(drive);
    uint32_t idx;

    if (drv == 0u) {
        return 0u;
    }

    idx = ext_find(drv, first_cluster, logical_cluster_idx);
    if (idx == FASTOPEN_INVALID_IDX) {
        return 0u;
    }

    ext_lru_unlink(idx);
    g_ext_entries[idx].used = 0u;
    g_ext_count--;
    return 1u;
}

WASM_EXPORT uint32_t fastopen_extent_truncate(uint8_t drive, uint32_t first_cluster,
                                              uint32_t min_logical_cluster) {
    uint8_t drv = normalize_drive(drive);
    uint32_t cur = g_ext_head;
    uint32_t removed = 0u;

    if (drv == 0u) {
        return 0u;
    }

    while (cur != FASTOPEN_INVALID_IDX) {
        uint32_t next = g_ext_entries[cur].lru_next;
        if (g_ext_entries[cur].used != 0u &&
            g_ext_entries[cur].drive == drv &&
            g_ext_entries[cur].first_cluster == first_cluster &&
            g_ext_entries[cur].logical_cluster_idx >= min_logical_cluster) {
            ext_lru_unlink(cur);
            g_ext_entries[cur].used = 0u;
            g_ext_count--;
            removed++;
        }
        cur = next;
    }
    return removed;
}

WASM_EXPORT uint32_t fastopen_extent_invalidate_drive(uint8_t drive) {
    uint8_t drv = normalize_drive(drive);
    uint32_t cur = g_ext_head;
    uint32_t removed = 0u;

    if (drv == 0u) {
        return 0u;
    }

    while (cur != FASTOPEN_INVALID_IDX) {
        uint32_t next = g_ext_entries[cur].lru_next;
        if (g_ext_entries[cur].used != 0u && g_ext_entries[cur].drive == drv) {
            ext_lru_unlink(cur);
            g_ext_entries[cur].used = 0u;
            g_ext_count--;
            removed++;
        }
        cur = next;
    }
    return removed;
}

WASM_EXPORT uint32_t fastopen_extent_count(void) {
    return g_ext_count;
}

WASM_EXPORT uint32_t fastopen_extent_capacity(void) {
    return g_ext_cap;
}

WASM_EXPORT uint32_t fastopen_extent_hits(void) {
    return g_ext_hits;
}

WASM_EXPORT uint32_t fastopen_extent_misses(void) {
    return g_ext_misses;
}

WASM_EXPORT uint32_t fastopen_extent_evicts(void) {
    return g_ext_evicts;
}

/* ---- Global reset and memory footprint estimator ---- */

WASM_EXPORT void fastopen_reset_all(void) {
    zero_bytes((uint8_t *)&g_specs[0], (uint32_t)sizeof(g_specs));
    g_spec_count = 0u;
    fastopen_name_reset();
    fastopen_extent_reset();
}

WASM_EXPORT uint32_t fastopen_estimate_entry_bytes(uint32_t name_entries,
                                                   uint32_t extent_entries) {
    return name_entries * FASTOPEN_NAME_RECORD_SIZE +
           extent_entries * FASTOPEN_EXTENT_HEADER_SIZE;
}

WASM_EXPORT uint32_t fastopen_estimate_memory_bytes(uint32_t name_entries,
                                                    uint32_t extent_entries,
                                                    uint32_t drive_count) {
    uint32_t entry_bytes = name_entries * FASTOPEN_NAME_RECORD_SIZE +
                           extent_entries * FASTOPEN_EXTENT_HEADER_SIZE;
    uint32_t hdr_bytes = drive_count * (FASTOPEN_DRIVE_CACHE_HDR_SIZE +
                                        FASTOPEN_DRIVE_HEADER_SIZE);
    return entry_bytes + hdr_bytes;
}
