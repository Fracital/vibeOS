/*
 * Standalone freestanding C -> WASM port of core NT 5.1 DFS driver (dfs.sys)
 * FSCTL classifiers, UNC prefix-table longest-match lookup, referral cache
 * entry state & TTL sweep, volume attachment tracking, and statistics.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   base/fs/dfs/driver/attach.h      (DFS_VOLUME_OBJECT, attach/detach model)
 *   base/fs/dfs/driver/dcfsctl.c     (DfsFsctrlDCSetVolumeState,
 *                                     DfsFsctrlSetServiceState,
 *                                     DfsFsctrlSetVolumeTimeout,
 *                                     DfsFsctrlCheckStgIdInUse,
 *                                     DfspGetServerConfigInfo,
 *                                     IsPathAPrefixOf)
 *   base/fs/dfs/driver/dfsctrl.guid  (d920eeb7-08b4-4ceb-bdc8-2d56660e8187)
 *   base/fs/dfs/driver/fsctrl.h      (IS_DFS_CTL_CODE, POINTER_IN_BUFFER,
 *                                     ALIGNMENT_IS_VALID, internal FSCTLs)
 *   base/fs/dfs/h/pkt.h              (PKT_ENTRY_TYPE_*, DFS_SERVICE_TYPE_*)
 *   base/fs/dfs/h/dfserr.h           (DFS_STATUS_*)
 *   public/internal/base/inc/dfsfsctl.h (FILE_DEVICE_DFS, FSCTL_DFS_*)
 *
 * Freestanding rules:
 *   - uint32_t exported parameters only (no signext i8)
 *   - static state tables (well within 64 KiB wasm stack)
 *   - explicit byte loops (no memcpy/memset imports)
 *   - no 64-bit multiplies (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define DFSDRV_EXPORT __attribute__((used, visibility("default")))
#else
#define DFSDRV_EXPORT
#endif

/* --- NTSTATUS codes (base/fs/dfs/h/dfserr.h and ntstatus.h) --- */
#define STATUS_SUCCESS                      0x00000000u
#define STATUS_INVALID_PARAMETER            0xC000000Du
#define STATUS_OBJECT_TYPE_MISMATCH         0xC0000024u
#define STATUS_OBJECT_NAME_NOT_FOUND        0xC0000034u
#define STATUS_OBJECT_NAME_COLLISION        0xC0000035u
#define STATUS_OBJECT_PATH_INVALID          0xC0000039u
#define STATUS_DEVICE_BUSY                  0x80000011u
#define STATUS_INSUFFICIENT_RESOURCES       0xC000009Au
#define STATUS_CANNOT_DELETE                0xC0000121u
#define STATUS_INTERNAL_DB_CORRUPTION       0xC00000E4u

#define DFS_STATUS_NO_SUCH_ENTRY            STATUS_OBJECT_NAME_NOT_FOUND
#define DFS_STATUS_ENTRY_EXISTS             STATUS_OBJECT_NAME_COLLISION
#define DFS_STATUS_LOCAL_ENTRY              STATUS_CANNOT_DELETE
#define DFS_STATUS_INCONSISTENT             STATUS_INTERNAL_DB_CORRUPTION

/* --- FILE_DEVICE_DFS and CTL_CODE encoding (devioctl.h / dfsfsctl.h) --- */
#define FILE_DEVICE_DFS                     0x00000006u
#define FSCTL_DFS_BASE                      FILE_DEVICE_DFS
#define METHOD_BUFFERED                     0u
#define FILE_ANY_ACCESS                     0u
#define FILE_READ_DATA                      1u
#define FILE_WRITE_DATA                     2u

#define DFS_CTL_CODE(func, method, access) \
    (((FSCTL_DFS_BASE) << 16) | (((uint32_t)(access)) << 14) | \
     (((uint32_t)(func)) << 2) | ((uint32_t)(method)))

/* --- DFS open contexts (public/internal/base/inc/dfsfsctl.h) --- */
#define DFS_OPEN_CONTEXT                    0xFF444653u
#define DFS_DOWNLEVEL_OPEN_CONTEXT          0x11444653u
#define DFS_CSCAGENT_NAME_CONTEXT           0xAAAAAAAAu
#define DFS_USER_NAME_CONTEXT               0xBBBBBBBBu
#define DFS_FLAG_LAST_ALTERNATE             0x00000001u

/* --- DFS_SERVICE_TYPE_* flags (base/fs/dfs/h/pkt.h) --- */
#define DFS_SERVICE_TYPE_MASTER             0x0001u
#define DFS_SERVICE_TYPE_READONLY           0x0002u
#define DFS_SERVICE_TYPE_LOCAL              0x0004u
#define DFS_SERVICE_TYPE_REFERRAL           0x0008u
#define DFS_SERVICE_TYPE_ACTIVE             0x0010u
#define DFS_SERVICE_TYPE_DOWN_LEVEL         0x0020u
#define DFS_SERVICE_TYPE_COSTLIER           0x0040u
#define DFS_SERVICE_TYPE_OFFLINE            0x0080u

/* --- PKT_ENTRY_TYPE_* flags (base/fs/dfs/h/pkt.h) --- */
#define PKT_ENTRY_TYPE_CAIRO                0x0001u
#define PKT_ENTRY_TYPE_MACHINE              0x0002u
#define PKT_ENTRY_TYPE_NONCAIRO             0x0004u
#define PKT_ENTRY_TYPE_LEAFONLY             0x0008u
#define PKT_ENTRY_TYPE_OUTSIDE_MY_DOM       0x0010u
#define PKT_ENTRY_TYPE_INSITE_ONLY          0x0020u
#define PKT_ENTRY_TYPE_REFERRAL_SVC         0x0080u
#define PKT_ENTRY_TYPE_PERMANENT            0x0100u
#define PKT_ENTRY_TYPE_LOCAL                0x0400u
#define PKT_ENTRY_TYPE_LOCAL_XPOINT         0x0800u
#define PKT_ENTRY_TYPE_MACH_SHARE           0x1000u
#define PKT_ENTRY_TYPE_OFFLINE              0x2000u
#define PKT_ENTRY_TYPE_STALE                0x4000u
#define PKT_ENTRY_TYPE_INHERIT_MASK         PKT_ENTRY_TYPE_INSITE_ONLY

/* --- FSCTL_DFS_* categories returned by dfsdrv_classify_fsctl --- */
#define DFS_CAT_UNKNOWN                     0u
#define DFS_CAT_CLIENT_WNET                 1u
#define DFS_CAT_SRV_SMB                     2u
#define DFS_CAT_CLIENT_PREFIX               3u
#define DFS_CAT_ADMIN_DC                    4u
#define DFS_CAT_PERFMON_TEST                5u
#define DFS_CAT_INTERNAL_DBG                6u

/* --- Stat IDs returned by dfsdrv_get_stat --- */
#define DFS_STAT_INSERTS                    0u
#define DFS_STAT_LOOKUPS                    1u
#define DFS_STAT_HITS                       2u
#define DFS_STAT_MISSES                     3u
#define DFS_STAT_SWEEPS                     4u
#define DFS_STAT_EXPIRED                    5u
#define DFS_STAT_CONFLICTS                  6u
#define DFS_STAT_ATTACHES                   7u
#define DFS_STAT_DETACHES                   8u
#define DFS_STAT_ACTIVE_ENTRIES             9u
#define DFS_STAT_ACTIVE_VOLUMES             10u

/* --- Table limits --- */
#define DFS_SCRATCH_SIZE                    1024u
#define DFS_MAX_PATH_LEN                    128u
#define DFS_MAX_ENTRIES                     32u
#define DFS_MAX_SERVICES                    4u
#define DFS_MAX_VOLUMES                     16u
#define DFS_INVALID_INDEX                   0xFFFFFFFFu

/*
 * Dfs.sys control GUID from base/fs/dfs/driver/dfsctrl.guid:
 *   d920eeb7-08b4-4ceb-bdc8-2d56660e8187
 */
static const uint32_t g_dfs_ctrl_guid[4] = {
    0xD920EEB7u,
    0x4CEB08B4u,
    0x562DC8BDu,
    0x87810E66u
};

/* --- Prefix / referral cache entry (mirrors DFS_PKT_ENTRY subset) --- */
typedef struct {
    uint32_t active;
    uint32_t type;
    uint32_t timeout_sec;
    uint32_t ttl_remaining;
    uint32_t svc_count;
    uint32_t svc_type[DFS_MAX_SERVICES];
    uint32_t path_len;
    uint8_t  path[DFS_MAX_PATH_LEN];
} dfs_pkt_slot_t;

/* --- Volume attachment entry (mirrors DFS_VOLUME_OBJECT from attach.h) --- */
typedef struct {
    uint32_t active;
    uint32_t attach_count;
    uint32_t dfs_enable;
    uint32_t root_len;
    uint8_t  root[DFS_MAX_PATH_LEN];
} dfs_vdo_slot_t;

static uint8_t        g_scratch[DFS_SCRATCH_SIZE];
static dfs_pkt_slot_t g_entries[DFS_MAX_ENTRIES];
static dfs_vdo_slot_t g_volumes[DFS_MAX_VOLUMES];

static uint32_t g_stat_inserts;
static uint32_t g_stat_lookups;
static uint32_t g_stat_hits;
static uint32_t g_stat_misses;
static uint32_t g_stat_sweeps;
static uint32_t g_stat_expired;
static uint32_t g_stat_conflicts;
static uint32_t g_stat_attaches;
static uint32_t g_stat_detaches;

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = src[i];
    }
}

static uint32_t to_lower_ascii(uint32_t ch) {
    if (ch >= (uint32_t)'A' && ch <= (uint32_t)'Z') {
        return ch + 32u;
    }
    return ch;
}

static uint32_t is_path_sep(uint32_t ch) {
    return (ch == (uint32_t)'\\' || ch == (uint32_t)'/') ? 1u : 0u;
}

/*
 * Mirrors IsPathAPrefixOf in base/fs/dfs/driver/dcfsctl.c:
 * Path1 is a prefix of Path2 only if it matches completely and Path2 either
 * ends at Path1's length or has a path separator immediately after Path1.
 * Prevents "d:\test1" from matching "d:\test10".
 */
static uint32_t path_is_prefix_buf(
    const uint8_t *p1,
    uint32_t p1_len,
    const uint8_t *p2,
    uint32_t p2_len,
    uint32_t case_insensitive)
{
    uint32_t i;
    if (p1_len == 0u || p1_len > p2_len) {
        return 0u;
    }
    for (i = 0; i < p1_len; i++) {
        uint32_t c1 = (uint32_t)p1[i];
        uint32_t c2 = (uint32_t)p2[i];
        if (case_insensitive != 0u) {
            c1 = to_lower_ascii(c1);
            c2 = to_lower_ascii(c2);
        }
        if (c1 != c2) {
            return 0u;
        }
    }
    if (p2_len == p1_len) {
        return 1u;
    }
    if (p1_len == 1u && is_path_sep((uint32_t)p1[0])) {
        return 1u;
    }
    return is_path_sep((uint32_t)p2[p1_len]);
}

static uint32_t paths_equal_buf(
    const uint8_t *p1,
    uint32_t p1_len,
    const uint8_t *p2,
    uint32_t p2_len,
    uint32_t case_insensitive)
{
    uint32_t i;
    if (p1_len != p2_len) {
        return 0u;
    }
    for (i = 0; i < p1_len; i++) {
        uint32_t c1 = (uint32_t)p1[i];
        uint32_t c2 = (uint32_t)p2[i];
        if (case_insensitive != 0u) {
            c1 = to_lower_ascii(c1);
            c2 = to_lower_ascii(c2);
        }
        if (c1 != c2) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t scratch_range_valid(uint32_t off, uint32_t len) {
    if (off > DFS_SCRATCH_SIZE) {
        return 0u;
    }
    if (len > DFS_SCRATCH_SIZE - off) {
        return 0u;
    }
    return 1u;
}

DFSDRV_EXPORT void dfsdrv_reset(void) {
    uint32_t i;
    zero_bytes(g_scratch, DFS_SCRATCH_SIZE);
    for (i = 0; i < DFS_MAX_ENTRIES; i++) {
        zero_bytes((uint8_t *)&g_entries[i], (uint32_t)sizeof(dfs_pkt_slot_t));
    }
    for (i = 0; i < DFS_MAX_VOLUMES; i++) {
        zero_bytes((uint8_t *)&g_volumes[i], (uint32_t)sizeof(dfs_vdo_slot_t));
    }
    g_stat_inserts   = 0u;
    g_stat_lookups   = 0u;
    g_stat_hits      = 0u;
    g_stat_misses    = 0u;
    g_stat_sweeps    = 0u;
    g_stat_expired   = 0u;
    g_stat_conflicts = 0u;
    g_stat_attaches  = 0u;
    g_stat_detaches  = 0u;
}

DFSDRV_EXPORT uint32_t dfsdrv_get_guid_word(uint32_t index) {
    if (index >= 4u) {
        return 0u;
    }
    return g_dfs_ctrl_guid[index];
}

/* --- Control-code helpers (fsctrl.h / dfsfsctl.h) --- */

DFSDRV_EXPORT uint32_t dfsdrv_ctl_function(uint32_t code) {
    return (code >> 2) & 0x0FFFu;
}

DFSDRV_EXPORT uint32_t dfsdrv_ctl_method(uint32_t code) {
    return code & 0x3u;
}

DFSDRV_EXPORT uint32_t dfsdrv_ctl_access(uint32_t code) {
    return (code >> 14) & 0x3u;
}

/*
 * Mirrors IS_DFS_CTL_CODE(c) from base/fs/dfs/driver/fsctrl.h:
 *   (((c) & CTL_CODE(0xFF, 0, 0, 0)) == CTL_CODE(FSCTL_DFS_BASE, 0, 0, 0))
 */
DFSDRV_EXPORT uint32_t dfsdrv_is_dfs_ctl(uint32_t code) {
    uint32_t device_type = (code >> 16) & 0x00FFu;
    return (device_type == FSCTL_DFS_BASE) ? 1u : 0u;
}

DFSDRV_EXPORT uint32_t dfsdrv_classify_fsctl(uint32_t code) {
    uint32_t func;
    if (dfsdrv_is_dfs_ctl(code) == 0u) {
        return DFS_CAT_UNKNOWN;
    }
    func = dfsdrv_ctl_function(code);

    /* Client WNet provider FSCTLs (dfsfsctl.h) */
    if (func == 0u || func == 1u || func == 2u ||
        func == 47u || func == 48u || func == 49u) {
        return DFS_CAT_CLIENT_WNET;
    }

    /* SMB server DFS FSCTLs (dfsfsctl.h) */
    if (func == 100u || func == 101u || func == 102u ||
        func == 103u || func == 104u || func == 105u || func == 108u) {
        return DFS_CAT_SRV_SMB;
    }

    /* Client quick prefix/root validation (dfsfsctl.h) */
    if (func == 106u || func == 107u) {
        return DFS_CAT_CLIENT_PREFIX;
    }

    /* Perfmon and test FSCTLs (dfsfsctl.h) */
    if (func == 50u || func == 51u || func == 52u ||
        func == 53u || func == 54u || func == 70u || func == 73u) {
        return DFS_CAT_PERFMON_TEST;
    }

    /* Internal debug / PKT diagnostics (fsctrl.h) */
    if (func == 2045u || func == 2046u || func == 2047u ||
        func == 2048u || func == 2049u) {
        return DFS_CAT_INTERNAL_DBG;
    }

    /* Admin, DC, srvsvc, and PKT management FSCTLs (dfsfsctl.h) */
    if (func == 3u || func == 6u || func == 7u ||
        func == 8u || func == 9u || func == 10u ||
        func == 11u || func == 12u || func == 13u ||
        func == 15u || func == 16u || func == 17u ||
        func == 18u || func == 20u || func == 22u ||
        func == 23u || func == 24u || func == 25u ||
        func == 26u || func == 27u || func == 29u ||
        func == 30u || func == 34u || func == 35u ||
        func == 36u || func == 37u || func == 38u ||
        func == 39u || func == 41u ||
        (func >= 56u && func <= 64u) ||
        (func >= 66u && func <= 69u) ||
        func == 71u || func == 72u ||
        (func >= 74u && func <= 82u) ||
        func == 2031u || func == 2032u ||
        func == 2044u || func == 2051u) {
        return DFS_CAT_ADMIN_DC;
    }

    return DFS_CAT_UNKNOWN;
}

/*
 * Overflow-safe mirror of POINTER_IN_BUFFER(ptr, size, buf, len) from fsctrl.h.
 */
DFSDRV_EXPORT uint32_t dfsdrv_validate_buffer_span(
    uint32_t ptr_off,
    uint32_t item_size,
    uint32_t buf_len)
{
    if (ptr_off > buf_len) {
        return 0u;
    }
    if (item_size > buf_len - ptr_off) {
        return 0u;
    }
    return 1u;
}

/*
 * Mirrors ALIGNMENT_IS_VALID(val, type) from fsctrl.h.
 */
DFSDRV_EXPORT uint32_t dfsdrv_validate_alignment(uint32_t addr, uint32_t align) {
    if (align == 0u || (align & (align - 1u)) != 0u) {
        return 0u;
    }
    return ((addr & (align - 1u)) == 0u) ? 1u : 0u;
}

/*
 * Recognizes the four DFS open/name context tags from dfsfsctl.h.
 */
DFSDRV_EXPORT uint32_t dfsdrv_validate_open_context(uint32_t ctx) {
    if (ctx == DFS_OPEN_CONTEXT ||
        ctx == DFS_DOWNLEVEL_OPEN_CONTEXT ||
        ctx == DFS_CSCAGENT_NAME_CONTEXT ||
        ctx == DFS_USER_NAME_CONTEXT) {
        return 1u;
    }
    return 0u;
}

/* --- Scratch buffer I/O for UNC paths --- */

DFSDRV_EXPORT uint32_t dfsdrv_scratch_write_byte(uint32_t offset, uint32_t value) {
    if (offset >= DFS_SCRATCH_SIZE) {
        return 0u;
    }
    g_scratch[offset] = (uint8_t)(value & 0xFFu);
    return 1u;
}

DFSDRV_EXPORT uint32_t dfsdrv_scratch_read_byte(uint32_t offset) {
    if (offset >= DFS_SCRATCH_SIZE) {
        return 0u;
    }
    return (uint32_t)g_scratch[offset];
}

DFSDRV_EXPORT uint32_t dfsdrv_is_path_prefix(
    uint32_t p1_off,
    uint32_t p1_len,
    uint32_t p2_off,
    uint32_t p2_len,
    uint32_t case_insensitive)
{
    if (scratch_range_valid(p1_off, p1_len) == 0u ||
        scratch_range_valid(p2_off, p2_len) == 0u) {
        return 0u;
    }
    return path_is_prefix_buf(
        g_scratch + p1_off, p1_len,
        g_scratch + p2_off, p2_len,
        case_insensitive);
}

/* --- PKT prefix-table / referral cache operations --- */

DFSDRV_EXPORT uint32_t dfsdrv_prefix_insert(
    uint32_t path_off,
    uint32_t path_len,
    uint32_t entry_type,
    uint32_t timeout_sec,
    uint32_t svc_count)
{
    uint32_t i;
    uint32_t free_slot = DFS_INVALID_INDEX;
    uint32_t clamped_svc = svc_count;

    if (path_len == 0u || path_len > DFS_MAX_PATH_LEN ||
        scratch_range_valid(path_off, path_len) == 0u) {
        return DFS_INVALID_INDEX;
    }
    if (clamped_svc > DFS_MAX_SERVICES) {
        clamped_svc = DFS_MAX_SERVICES;
    }

    /* Update in place if prefix already exists (case-insensitive UNC). */
    for (i = 0; i < DFS_MAX_ENTRIES; i++) {
        if (g_entries[i].active != 0u) {
            if (paths_equal_buf(
                    g_entries[i].path, g_entries[i].path_len,
                    g_scratch + path_off, path_len, 1u) != 0u) {
                uint32_t s;
                g_entries[i].type = entry_type & ~PKT_ENTRY_TYPE_STALE;
                g_entries[i].timeout_sec = timeout_sec;
                g_entries[i].ttl_remaining = timeout_sec;
                g_entries[i].svc_count = clamped_svc;
                for (s = 0; s < DFS_MAX_SERVICES; s++) {
                    g_entries[i].svc_type[s] =
                        (s < clamped_svc) ? DFS_SERVICE_TYPE_ACTIVE : 0u;
                }
                g_stat_inserts++;
                return i;
            }
        } else if (free_slot == DFS_INVALID_INDEX) {
            free_slot = i;
        }
    }

    if (free_slot == DFS_INVALID_INDEX) {
        return DFS_INVALID_INDEX;
    }

    {
        uint32_t s;
        dfs_pkt_slot_t *slot = &g_entries[free_slot];
        slot->active = 1u;
        slot->type = entry_type;
        slot->timeout_sec = timeout_sec;
        slot->ttl_remaining = timeout_sec;
        slot->svc_count = clamped_svc;
        slot->path_len = path_len;
        copy_bytes(slot->path, g_scratch + path_off, path_len);
        for (s = 0; s < DFS_MAX_SERVICES; s++) {
            slot->svc_type[s] =
                (s < clamped_svc) ? DFS_SERVICE_TYPE_ACTIVE : 0u;
        }
        g_stat_inserts++;
    }

    return free_slot;
}

DFSDRV_EXPORT uint32_t dfsdrv_prefix_lookup_longest(
    uint32_t path_off,
    uint32_t path_len)
{
    uint32_t i;
    uint32_t best_slot = DFS_INVALID_INDEX;
    uint32_t best_len = 0u;

    g_stat_lookups++;

    if (path_len == 0u || scratch_range_valid(path_off, path_len) == 0u) {
        g_stat_misses++;
        return DFS_INVALID_INDEX;
    }

    for (i = 0; i < DFS_MAX_ENTRIES; i++) {
        dfs_pkt_slot_t *slot = &g_entries[i];
        if (slot->active == 0u || (slot->type & PKT_ENTRY_TYPE_STALE) != 0u) {
            continue;
        }
        if (slot->path_len > best_len &&
            path_is_prefix_buf(
                slot->path, slot->path_len,
                g_scratch + path_off, path_len, 1u) != 0u) {
            best_len = slot->path_len;
            best_slot = i;
        }
    }

    if (best_slot == DFS_INVALID_INDEX) {
        g_stat_misses++;
    } else {
        g_stat_hits++;
    }
    return best_slot;
}

/*
 * Mirrors DfsFsctrlDCSetVolumeState in base/fs/dfs/driver/dcfsctl.c.
 */
DFSDRV_EXPORT uint32_t dfsdrv_set_volume_state(uint32_t slot, uint32_t offline) {
    if (slot >= DFS_MAX_ENTRIES || g_entries[slot].active == 0u) {
        return DFS_STATUS_NO_SUCH_ENTRY;
    }
    if (offline != 0u) {
        g_entries[slot].type |= PKT_ENTRY_TYPE_OFFLINE;
    } else {
        g_entries[slot].type &= ~PKT_ENTRY_TYPE_OFFLINE;
    }
    return STATUS_SUCCESS;
}

/*
 * Mirrors DfsFsctrlSetVolumeTimeout in base/fs/dfs/driver/dcfsctl.c.
 */
DFSDRV_EXPORT uint32_t dfsdrv_set_volume_timeout(uint32_t slot, uint32_t timeout_sec) {
    if (slot >= DFS_MAX_ENTRIES || g_entries[slot].active == 0u) {
        return DFS_STATUS_NO_SUCH_ENTRY;
    }
    g_entries[slot].timeout_sec = timeout_sec;
    g_entries[slot].ttl_remaining = timeout_sec;
    return STATUS_SUCCESS;
}

/*
 * Mirrors DfsFsctrlSetServiceState in base/fs/dfs/driver/dcfsctl.c.
 */
DFSDRV_EXPORT uint32_t dfsdrv_set_service_state(
    uint32_t slot,
    uint32_t svc_index,
    uint32_t offline)
{
    if (slot >= DFS_MAX_ENTRIES || g_entries[slot].active == 0u) {
        return DFS_STATUS_NO_SUCH_ENTRY;
    }
    if (svc_index >= g_entries[slot].svc_count) {
        return DFS_STATUS_NO_SUCH_ENTRY;
    }
    if (offline != 0u) {
        g_entries[slot].svc_type[svc_index] |= DFS_SERVICE_TYPE_OFFLINE;
    } else {
        g_entries[slot].svc_type[svc_index] &= ~DFS_SERVICE_TYPE_OFFLINE;
    }
    return STATUS_SUCCESS;
}

/*
 * Mirrors DfspGetServerConfigInfo guard in base/fs/dfs/driver/dcfsctl.c:
 * machine volumes and root ("\") entries cannot yield local volume config.
 */
DFSDRV_EXPORT uint32_t dfsdrv_get_server_config_check(uint32_t slot) {
    dfs_pkt_slot_t *e;
    if (slot >= DFS_MAX_ENTRIES || g_entries[slot].active == 0u) {
        return DFS_STATUS_NO_SUCH_ENTRY;
    }
    e = &g_entries[slot];
    if ((e->type & PKT_ENTRY_TYPE_MACHINE) != 0u ||
        (e->path_len == 1u && is_path_sep((uint32_t)e->path[0]) != 0u)) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    return STATUS_SUCCESS;
}

/*
 * Mirrors DfsFsctrlCheckStgIdInUse in base/fs/dfs/driver/dcfsctl.c:
 * returns STATUS_DEVICE_BUSY if any active entry is a prefix or child of path.
 */
DFSDRV_EXPORT uint32_t dfsdrv_check_stgid_conflict(
    uint32_t path_off,
    uint32_t path_len)
{
    uint32_t i;
    if (path_len == 0u || scratch_range_valid(path_off, path_len) == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < DFS_MAX_ENTRIES; i++) {
        dfs_pkt_slot_t *e = &g_entries[i];
        if (e->active == 0u || (e->type & PKT_ENTRY_TYPE_STALE) != 0u) {
            continue;
        }
        if (path_is_prefix_buf(
                g_scratch + path_off, path_len,
                e->path, e->path_len, 0u) != 0u ||
            path_is_prefix_buf(
                e->path, e->path_len,
                g_scratch + path_off, path_len, 0u) != 0u) {
            g_stat_conflicts++;
            return STATUS_DEVICE_BUSY;
        }
    }
    return STATUS_SUCCESS;
}

DFSDRV_EXPORT uint32_t dfsdrv_get_entry_type(uint32_t slot) {
    if (slot >= DFS_MAX_ENTRIES || g_entries[slot].active == 0u) {
        return 0u;
    }
    return g_entries[slot].type;
}

DFSDRV_EXPORT uint32_t dfsdrv_get_entry_timeout(uint32_t slot) {
    if (slot >= DFS_MAX_ENTRIES || g_entries[slot].active == 0u) {
        return 0u;
    }
    return g_entries[slot].timeout_sec;
}

DFSDRV_EXPORT uint32_t dfsdrv_get_entry_ttl_remaining(uint32_t slot) {
    if (slot >= DFS_MAX_ENTRIES || g_entries[slot].active == 0u) {
        return 0u;
    }
    return g_entries[slot].ttl_remaining;
}

DFSDRV_EXPORT uint32_t dfsdrv_get_entry_service_type(uint32_t slot, uint32_t svc_index) {
    if (slot >= DFS_MAX_ENTRIES || g_entries[slot].active == 0u) {
        return 0u;
    }
    if (svc_index >= g_entries[slot].svc_count) {
        return 0u;
    }
    return g_entries[slot].svc_type[svc_index];
}

/*
 * Decrements TTL on non-permanent active referral entries; marks expired
 * entries with PKT_ENTRY_TYPE_STALE and returns the count newly expired.
 */
DFSDRV_EXPORT uint32_t dfsdrv_sweep_ttl(uint32_t elapsed_sec) {
    uint32_t i;
    uint32_t swept = 0u;
    g_stat_sweeps++;
    for (i = 0; i < DFS_MAX_ENTRIES; i++) {
        dfs_pkt_slot_t *e = &g_entries[i];
        if (e->active == 0u) {
            continue;
        }
        if ((e->type & PKT_ENTRY_TYPE_PERMANENT) != 0u) {
            continue;
        }
        if ((e->type & PKT_ENTRY_TYPE_STALE) != 0u) {
            continue;
        }
        if (elapsed_sec >= e->ttl_remaining) {
            e->ttl_remaining = 0u;
            e->type |= PKT_ENTRY_TYPE_STALE;
            swept++;
            g_stat_expired++;
        } else {
            e->ttl_remaining -= elapsed_sec;
        }
    }
    return swept;
}

/* --- Volume attachment helpers (base/fs/dfs/driver/attach.h) --- */

DFSDRV_EXPORT uint32_t dfsdrv_attach_volume(
    uint32_t path_off,
    uint32_t path_len,
    uint32_t enable)
{
    uint32_t i;
    uint32_t free_slot = DFS_INVALID_INDEX;

    if (path_len == 0u || path_len > DFS_MAX_PATH_LEN ||
        scratch_range_valid(path_off, path_len) == 0u) {
        return DFS_INVALID_INDEX;
    }

    for (i = 0; i < DFS_MAX_VOLUMES; i++) {
        if (g_volumes[i].active != 0u) {
            if (paths_equal_buf(
                    g_volumes[i].root, g_volumes[i].root_len,
                    g_scratch + path_off, path_len, 1u) != 0u) {
                g_volumes[i].attach_count++;
                g_volumes[i].dfs_enable = (enable != 0u) ? 1u : 0u;
                g_stat_attaches++;
                return i;
            }
        } else if (free_slot == DFS_INVALID_INDEX) {
            free_slot = i;
        }
    }

    if (free_slot == DFS_INVALID_INDEX) {
        return DFS_INVALID_INDEX;
    }

    g_volumes[free_slot].active = 1u;
    g_volumes[free_slot].attach_count = 1u;
    g_volumes[free_slot].dfs_enable = (enable != 0u) ? 1u : 0u;
    g_volumes[free_slot].root_len = path_len;
    copy_bytes(g_volumes[free_slot].root, g_scratch + path_off, path_len);
    g_stat_attaches++;
    return free_slot;
}

DFSDRV_EXPORT uint32_t dfsdrv_detach_volume(uint32_t slot) {
    if (slot >= DFS_MAX_VOLUMES || g_volumes[slot].active == 0u) {
        return DFS_STATUS_NO_SUCH_ENTRY;
    }
    if (g_volumes[slot].attach_count > 1u) {
        g_volumes[slot].attach_count--;
    } else {
        g_volumes[slot].active = 0u;
        g_volumes[slot].attach_count = 0u;
        g_volumes[slot].dfs_enable = 0u;
        g_volumes[slot].root_len = 0u;
    }
    g_stat_detaches++;
    return STATUS_SUCCESS;
}

DFSDRV_EXPORT uint32_t dfsdrv_get_stat(uint32_t stat_id) {
    uint32_t i;
    uint32_t count = 0u;
    switch (stat_id) {
    case DFS_STAT_INSERTS:   return g_stat_inserts;
    case DFS_STAT_LOOKUPS:   return g_stat_lookups;
    case DFS_STAT_HITS:      return g_stat_hits;
    case DFS_STAT_MISSES:    return g_stat_misses;
    case DFS_STAT_SWEEPS:    return g_stat_sweeps;
    case DFS_STAT_EXPIRED:   return g_stat_expired;
    case DFS_STAT_CONFLICTS: return g_stat_conflicts;
    case DFS_STAT_ATTACHES:  return g_stat_attaches;
    case DFS_STAT_DETACHES:  return g_stat_detaches;
    case DFS_STAT_ACTIVE_ENTRIES:
        for (i = 0; i < DFS_MAX_ENTRIES; i++) {
            if (g_entries[i].active != 0u) {
                count++;
            }
        }
        return count;
    case DFS_STAT_ACTIVE_VOLUMES:
        for (i = 0; i < DFS_MAX_VOLUMES; i++) {
            if (g_volumes[i].active != 0u) {
                count++;
            }
        }
        return count;
    default:
        return 0u;
    }
}
