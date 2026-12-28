/*
 * Standalone freestanding C->WASM port of NT 5.1 DFS/RemoteFS metadata helpers.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/remotefs/dfs/:
 *   - inc/dfsheader.h: DFS_OBJECT_MAJOR, DFS_OBJECT_TYPES, DFS_OBJECT_HEADER
 *   - inc/dfsreferraldata.h: CURRENT_DFS_REPLICA_HEADER_VERSION, referral flags,
 *     DFS_DEFAULT_REFERRAL_TIMEOUT, REFERRAL_HEADER, REPLICA_INFORMATION
 *   - dfsserver/serverlibrary/dfsgeneric.hxx: DfsObjectTypeEnumeration tags
 *   - dfsserver/serverlibrary/dfsfolder.hxx: DfsFolderLoadState, DFS_FOLDER_* flags
 *   - dfsserver/serverlibrary/dfsreplica.hxx: DFS_REPLICA_OFFLINE
 *   - dfsserver/serverlibrary/dfsreferraldata.hxx: MAX_DFS_REFERRAL_LOAD_WAIT
 *   - dfsserver/serverlibrary/dfsstore.hxx: REPLICA_STORAGE_STATE_OFFLINE
 *   - dfsserver/serverlibrary/dfsstatistics.hxx: LARGE_TIME_REFERRAL, SMALL_TIME_REFERRAL,
 *     DfsStatistics counters
 *   - dfsserver/serverlibrary/dfsreferral.cxx: DfsGetInterSiteCost, DfsShuffleReplicas,
 *     DfsSortReplicas, DfsGetReferralInformation
 *   - lib/misc/pathmisc.c: DfsGetPathComponents, DfsGetNetbiosName
 *
 * ABI notes:
 *   - Exported parameters use uint32_t only (no signext i8, no 64-bit __multi3).
 *   - All tables and scratch buffers are static (64 KiB WASM stack budget).
 *   - Explicit byte loops avoid compiler-emitted memcpy/memset imports.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Error codes matching NT 5.1 Win32/DFSSTATUS values. */
#define DFS_ERROR_SUCCESS             0u
#define DFS_ERROR_NOT_FOUND           2u
#define DFS_ERROR_INVALID_PARAMETER   87u
#define DFS_ERROR_INSUFFICIENT_BUFFER 122u
#define DFS_ERROR_ALREADY_EXISTS      183u
#define DFS_ERROR_NO_MORE_ITEMS       259u

/* inc/dfsheader.h */
#define DFS_OBJECT_MAJOR              0x81u
#define DFS_OT_UNDEFINED              0x8100u
#define DFS_OT_PREFIX_TABLE           0x8101u
#define DFS_OT_NAME_TABLE             0x8102u
#define DFS_OT_SERVER_INFO            0x8103u
#define DFS_OT_ROOT_OBJECT            0x8104u
#define DFS_OT_LINK_OBJECT            0x8105u
#define DFS_OT_REPLICA_OBJECT         0x8106u
#define DFS_OT_METADATA_STORAGE       0x8107u
#define DFS_OT_REGISTRY_MACHINE       0x8108u
#define DFS_OT_REFERRAL_STRUCT        0x8109u
#define DFS_OT_REGISTRY_STORE         0x810Au
#define DFS_OT_AD_STORE               0x810Bu
#define DFS_OT_POLICY_OBJECT          0x810Cu
#define DFS_OT_REFERRAL_LOAD_CONTEXT  0x810Du
#define DFS_OT_AD_DOMAIN              0x810Eu
#define DFS_OT_ENTERPRISE_STORE       0x810Fu

/* inc/dfsreferraldata.h */
#define CURRENT_DFS_REPLICA_HEADER_VERSION     1u
#define DFS_REFERRAL_DATA_ROOT_REFERRAL        0x0001u
#define DFS_REFERRAL_DATA_DOMAIN_REFERRAL      0x0010u
#define DFS_REFERRAL_DATA_DOMAIN_DC_REFERRAL   0x0020u
#define DFS_DEFAULT_REFERRAL_TIMEOUT           300u
#define DFS_MAX_REFERRAL_TIMEOUT               86400u
#define DFS_OLDDFS_SERVER                      0x00000001u

/* dfsserver/serverlibrary/dfsreferraldata.hxx */
#define MAX_DFS_REFERRAL_LOAD_WAIT             60000u
#define DFS_ROOT_REFERRAL                      0x1u

/* dfsserver/serverlibrary/dfsfolder.hxx */
#define DFS_FOLDER_STATE_UNKNOWN               0u
#define DFS_FOLDER_LOADED                      1u
#define DFS_FOLDER_NOT_LOADED                  2u
#define DFS_FOLDER_LOAD_IN_PROGRESS            3u
#define DFS_FOLDER_LOAD_FAILED                 4u

#define DFS_FOLDER_IN_LOGICAL_TABLE            0x0001u
#define DFS_FOLDER_IN_METADATA_TABLE           0x0002u
#define DFS_FOLDER_ROOT                        0x1000u

/* dfsserver/serverlibrary/dfsreplica.hxx & dfsstore.hxx */
#define DFS_REPLICA_OFFLINE                    0x0001u
#define REPLICA_STORAGE_STATE_OFFLINE          0x0001u

/* dfsserver/serverlibrary/dfsstatistics.hxx */
#define LARGE_TIME_REFERRAL                    1000u
#define SMALL_TIME_REFERRAL                    50u

/* dfsserver/serverlibrary/dfsreferral.cxx DfsGetInterSiteCost */
#define DFS_COST_SAME_SITE                     0u
#define DFS_COST_OTHER_SITE                    100u

/* Static capacity limits. */
#define DFS_IO_BUF_SIZE                        4096u
#define DFS_MAX_FOLDERS                        32u
#define DFS_MAX_REPLICAS                       64u
#define DFS_MAX_LOGICAL_LEN                    64u
#define DFS_MAX_META_LEN                       64u
#define DFS_MAX_SERVER_LEN                     48u
#define DFS_MAX_FOLDER_LEN                     64u
#define DFS_MAX_SITE_LEN                       32u
#define DFS_INVALID_INDEX                      0xFFFFFFFFu

/* DfsObjectTypeEnumeration four-character tags from dfsgeneric.hxx. */
static const uint32_t g_object_tags[16] = {
    0x65525344u, /* 'eRSD' DFS_OBJECT_TYPE_REGISTRY_STORE */
    0x44415344u, /* 'DASD' DFS_OBJECT_TYPE_ADBLOB_STORE */
    0x6E455344u, /* 'nESD' DFS_OBJECT_TYPE_ENTERPRISE_STORE */
    0x61445244u, /* 'aDRD' DFS_OBJECT_TYPE_REFERRAL_DATA */
    0x44524644u, /* 'DRFD' DFS_OBJECT_TYPE_FOLDER_REFERRAL_DATA */
    0x6C6F4644u, /* 'loFD' DFS_OBJECT_TYPE_FOLDER */
    0x70655244u, /* 'peRD' DFS_OBJECT_TYPE_REPLICA */
    0x46525244u, /* 'FRRD' DFS_OBJECT_TYPE_REGISTRY_ROOT_FOLDER */
    0x46524144u, /* 'FRAD' DFS_OBJECT_TYPE_ADBLOB_ROOT_FOLDER */
    0x46524544u, /* 'FRED' DFS_OBJECT_TYPE_ENTERPRISE_ROOT_FOLDER */
    0x49535344u, /* 'ISSD' DFS_OBJECT_TYPE_SERVER_SITE_INFO */
    0x75535344u, /* 'uSSD' DFS_OBJECT_TYPE_SITE_SUPPORT */
    0x61745344u, /* 'atSD' DFS_OBJECT_TYPE_STATISTICS */
    0x61635344u, /* 'acSD' DFS_OBJECT_TYPE_ADBLOB_CACHE */
    0x6F445444u, /* 'oDTD' DFS_OBJECT_TYPE_TRUSTED_DOMAIN */
    0x6E494444u  /* 'nIDD' DFS_OBJECT_TYPE_DOMAIN_INFO */
};

typedef struct DfsObjectHeader {
    uint16_t node_type;
    uint16_t node_size;
    uint32_t ref_count;
} DfsObjectHeader;

typedef struct DfsFolderEntry {
    DfsObjectHeader hdr;
    uint32_t in_use;
    uint32_t parent_idx;
    uint32_t flags;
    uint32_t load_state;
    uint32_t load_status;
    uint32_t timeout;
    uint32_t logical_len;
    uint32_t meta_len;
    uint8_t logical_name[DFS_MAX_LOGICAL_LEN];
    uint8_t meta_name[DFS_MAX_META_LEN];
} DfsFolderEntry;

typedef struct DfsReplicaEntry {
    DfsObjectHeader hdr;
    uint32_t in_use;
    uint32_t folder_idx;
    uint32_t flags;
    uint32_t server_len;
    uint32_t folder_len;
    uint32_t site_len;
    uint8_t server_name[DFS_MAX_SERVER_LEN];
    uint8_t folder_name[DFS_MAX_FOLDER_LEN];
    uint8_t site_name[DFS_MAX_SITE_LEN];
} DfsReplicaEntry;

typedef struct DfsReplicaCostItem {
    uint32_t replica_idx;
    uint32_t replica_cost;
} DfsReplicaCostItem;

typedef struct DfsStats {
    uint32_t hits;
    uint32_t misses;
    uint32_t total_referrals;
    uint32_t min_referral_time;
    uint32_t max_referral_time;
    uint32_t large_time_referrals;
    uint32_t small_time_referrals;
    uint32_t number_of_errors;
    uint32_t required_memory;
    uint32_t referral_cache_memory;
    uint32_t referrals_in_memory;
    uint32_t links_added;
    uint32_t links_deleted;
    uint32_t links_modified;
    uint32_t forced_cache_flush;
    uint32_t referrals_flushed;
    uint32_t cache_flush_interval;
} DfsStats;

static uint8_t g_io_buf[DFS_IO_BUF_SIZE];
static DfsFolderEntry g_folders[DFS_MAX_FOLDERS];
static DfsReplicaEntry g_replicas[DFS_MAX_REPLICAS];
static DfsReplicaCostItem g_ordered[DFS_MAX_REPLICAS];
static uint32_t g_ordered_count;
static uint32_t g_path_parts[6]; /* server_off, server_len, share_off, share_len, rem_off, rem_len */
static DfsStats g_stats;

static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t ascii_ieq(const uint8_t *a, uint32_t len_a, const uint8_t *b, uint32_t len_b) {
    uint32_t i;
    if (len_a != len_b) {
        return 0u;
    }
    for (i = 0u; i < len_a; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t rng_next(uint32_t *seed) {
    /* Simple LCG matching deterministic test replay without NtQuerySystemTime. */
    uint32_t x = (*seed) * 1103515245u + 12345u;
    *seed = x;
    return (x >> 16) & 0x7FFFu;
}

static void write_le32(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
    dst[2] = (uint8_t)((val >> 16) & 0xFFu);
    dst[3] = (uint8_t)((val >> 24) & 0xFFu);
}

static uint32_t clamp_timeout_internal(uint32_t timeout_sec) {
    if (timeout_sec == 0u) {
        return DFS_DEFAULT_REFERRAL_TIMEOUT;
    }
    if (timeout_sec > DFS_MAX_REFERRAL_TIMEOUT) {
        return DFS_MAX_REFERRAL_TIMEOUT;
    }
    return timeout_sec;
}

static uint32_t intersite_cost_internal(const uint8_t *a, uint32_t len_a, const uint8_t *b, uint32_t len_b) {
    /* DfsGetInterSiteCost (dfsreferral.cxx): 0 if non-empty and equal case-insensitively, else 100. */
    if (len_a > 0u && len_b > 0u) {
        if (ascii_ieq(a, len_a, b, len_b)) {
            return DFS_COST_SAME_SITE;
        }
    }
    return DFS_COST_OTHER_SITE;
}

static void reset_stats(void) {
    byte_zero((uint8_t *)&g_stats, (uint32_t)sizeof(g_stats));
    g_stats.min_referral_time = 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t dfs_io_ptr(void) {
    return (uint32_t)(uintptr_t)&g_io_buf[0];
}

WASM_EXPORT uint32_t dfs_io_size(void) {
    return DFS_IO_BUF_SIZE;
}

WASM_EXPORT void dfs_reset(void) {
    byte_zero(g_io_buf, DFS_IO_BUF_SIZE);
    byte_zero((uint8_t *)g_folders, (uint32_t)sizeof(g_folders));
    byte_zero((uint8_t *)g_replicas, (uint32_t)sizeof(g_replicas));
    byte_zero((uint8_t *)g_ordered, (uint32_t)sizeof(g_ordered));
    byte_zero((uint8_t *)g_path_parts, (uint32_t)sizeof(g_path_parts));
    g_ordered_count = 0u;
    reset_stats();
}

WASM_EXPORT uint32_t dfs_get_object_tag(uint32_t index) {
    if (index >= 16u) {
        return 0u;
    }
    return g_object_tags[index];
}

WASM_EXPORT uint32_t dfs_validate_header(uint32_t node_type, uint32_t node_size, uint32_t ref_count) {
    /* Validates DFS_OBJECT_HEADER fields from inc/dfsheader.h. */
    uint32_t major = (node_type >> 8) & 0xFFu;
    if (major != DFS_OBJECT_MAJOR) {
        return DFS_ERROR_INVALID_PARAMETER;
    }
    if (node_type <= DFS_OT_UNDEFINED || node_type > DFS_OT_ENTERPRISE_STORE) {
        return DFS_ERROR_INVALID_PARAMETER;
    }
    if (node_size < (uint32_t)sizeof(DfsObjectHeader) || node_size > 4096u) {
        return DFS_ERROR_INVALID_PARAMETER;
    }
    if (ref_count == 0u) {
        return DFS_ERROR_INVALID_PARAMETER;
    }
    return DFS_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t dfs_clamp_timeout(uint32_t timeout_sec) {
    return clamp_timeout_internal(timeout_sec);
}

WASM_EXPORT uint32_t dfs_intersite_cost(uint32_t off_a, uint32_t len_a, uint32_t off_b, uint32_t len_b) {
    if (off_a > DFS_IO_BUF_SIZE || len_a > DFS_IO_BUF_SIZE - off_a) {
        return DFS_COST_OTHER_SITE;
    }
    if (off_b > DFS_IO_BUF_SIZE || len_b > DFS_IO_BUF_SIZE - off_b) {
        return DFS_COST_OTHER_SITE;
    }
    return intersite_cost_internal(&g_io_buf[off_a], len_a, &g_io_buf[off_b], len_b);
}

WASM_EXPORT uint32_t dfs_split_path(uint32_t len) {
    /* Port of DfsGetPathComponents from lib/misc/pathmisc.c on ASCII bytes in g_io_buf. */
    uint32_t i = 0u;
    uint32_t j = 0u;
    uint32_t status = DFS_ERROR_INVALID_PARAMETER;

    byte_zero((uint8_t *)g_path_parts, (uint32_t)sizeof(g_path_parts));
    if (len > DFS_IO_BUF_SIZE) {
        return DFS_ERROR_INVALID_PARAMETER;
    }

    while (i < len && g_io_buf[i] == (uint8_t)'\\') {
        i++;
    }
    j = i;
    while (j < len && g_io_buf[j] != (uint8_t)'\\') {
        j++;
    }
    if (j != i) {
        g_path_parts[0] = i;
        g_path_parts[1] = j - i;
        status = DFS_ERROR_SUCCESS;
    }

    i = j;
    while (i < len && g_io_buf[i] == (uint8_t)'\\') {
        i++;
    }
    j = i;
    while (j < len && g_io_buf[j] != (uint8_t)'\\') {
        j++;
    }
    if (j != i) {
        g_path_parts[2] = i;
        g_path_parts[3] = j - i;
    }

    i = j;
    while (i < len && g_io_buf[i] == (uint8_t)'\\') {
        i++;
    }
    if (i < len) {
        g_path_parts[4] = i;
        g_path_parts[5] = len - i;
    }

    return status;
}

WASM_EXPORT uint32_t dfs_get_path_part(uint32_t part) {
    if (part >= 6u) {
        return 0u;
    }
    return g_path_parts[part];
}

WASM_EXPORT uint32_t dfs_folder_add(
    uint32_t parent_idx,
    uint32_t flags,
    uint32_t timeout,
    uint32_t logical_off,
    uint32_t logical_len,
    uint32_t meta_off,
    uint32_t meta_len
) {
    uint32_t i;
    uint32_t slot = DFS_INVALID_INDEX;
    DfsFolderEntry *f;

    if (logical_len == 0u || logical_len > DFS_MAX_LOGICAL_LEN || meta_len > DFS_MAX_META_LEN) {
        return DFS_INVALID_INDEX;
    }
    if (logical_off > DFS_IO_BUF_SIZE || logical_len > DFS_IO_BUF_SIZE - logical_off) {
        return DFS_INVALID_INDEX;
    }
    if (meta_off > DFS_IO_BUF_SIZE || meta_len > DFS_IO_BUF_SIZE - meta_off) {
        return DFS_INVALID_INDEX;
    }
    if (parent_idx != DFS_INVALID_INDEX && (parent_idx >= DFS_MAX_FOLDERS || g_folders[parent_idx].in_use == 0u)) {
        return DFS_INVALID_INDEX;
    }

    for (i = 0u; i < DFS_MAX_FOLDERS; i++) {
        if (g_folders[i].in_use != 0u) {
            if (ascii_ieq(g_folders[i].logical_name, g_folders[i].logical_len, &g_io_buf[logical_off], logical_len)) {
                return DFS_INVALID_INDEX;
            }
        } else if (slot == DFS_INVALID_INDEX) {
            slot = i;
        }
    }
    if (slot == DFS_INVALID_INDEX) {
        return DFS_INVALID_INDEX;
    }

    f = &g_folders[slot];
    byte_zero((uint8_t *)f, (uint32_t)sizeof(*f));
    f->hdr.node_type = (uint16_t)((flags & DFS_FOLDER_ROOT) ? DFS_OT_ROOT_OBJECT : DFS_OT_LINK_OBJECT);
    f->hdr.node_size = (uint16_t)sizeof(DfsFolderEntry);
    f->hdr.ref_count = 1u;
    f->in_use = 1u;
    f->parent_idx = (parent_idx == DFS_INVALID_INDEX) ? slot : parent_idx;
    f->flags = flags | DFS_FOLDER_IN_LOGICAL_TABLE;
    if (meta_len > 0u) {
        f->flags |= DFS_FOLDER_IN_METADATA_TABLE;
    }
    f->load_state = DFS_FOLDER_NOT_LOADED;
    f->load_status = DFS_ERROR_SUCCESS;
    f->timeout = clamp_timeout_internal(timeout);
    f->logical_len = logical_len;
    f->meta_len = meta_len;
    byte_copy(f->logical_name, &g_io_buf[logical_off], logical_len);
    if (meta_len > 0u) {
        byte_copy(f->meta_name, &g_io_buf[meta_off], meta_len);
    }

    g_stats.links_added++;
    g_stats.required_memory += (uint32_t)sizeof(DfsFolderEntry);
    return slot;
}

WASM_EXPORT uint32_t dfs_folder_remove(uint32_t idx) {
    uint32_t i;
    if (idx >= DFS_MAX_FOLDERS || g_folders[idx].in_use == 0u) {
        return DFS_ERROR_NOT_FOUND;
    }
    for (i = 0u; i < DFS_MAX_REPLICAS; i++) {
        if (g_replicas[i].in_use != 0u && g_replicas[i].folder_idx == idx) {
            byte_zero((uint8_t *)&g_replicas[i], (uint32_t)sizeof(DfsReplicaEntry));
            if (g_stats.required_memory >= (uint32_t)sizeof(DfsReplicaEntry)) {
                g_stats.required_memory -= (uint32_t)sizeof(DfsReplicaEntry);
            }
        }
    }
    byte_zero((uint8_t *)&g_folders[idx], (uint32_t)sizeof(DfsFolderEntry));
    if (g_stats.required_memory >= (uint32_t)sizeof(DfsFolderEntry)) {
        g_stats.required_memory -= (uint32_t)sizeof(DfsFolderEntry);
    }
    g_stats.links_deleted++;
    return DFS_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t dfs_folder_set_state(uint32_t idx, uint32_t load_state, uint32_t load_status) {
    if (idx >= DFS_MAX_FOLDERS || g_folders[idx].in_use == 0u) {
        return DFS_ERROR_NOT_FOUND;
    }
    if (load_state > DFS_FOLDER_LOAD_FAILED) {
        return DFS_ERROR_INVALID_PARAMETER;
    }
    g_folders[idx].load_state = load_state;
    g_folders[idx].load_status = load_status;
    g_stats.links_modified++;
    return DFS_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t dfs_folder_set_flags(uint32_t idx, uint32_t set_mask, uint32_t clear_mask) {
    if (idx >= DFS_MAX_FOLDERS || g_folders[idx].in_use == 0u) {
        return DFS_ERROR_NOT_FOUND;
    }
    g_folders[idx].flags = (g_folders[idx].flags & ~clear_mask) | set_mask;
    g_stats.links_modified++;
    return g_folders[idx].flags;
}

WASM_EXPORT uint32_t dfs_folder_set_timeout(uint32_t idx, uint32_t timeout) {
    if (idx >= DFS_MAX_FOLDERS || g_folders[idx].in_use == 0u) {
        return DFS_ERROR_NOT_FOUND;
    }
    g_folders[idx].timeout = clamp_timeout_internal(timeout);
    g_stats.links_modified++;
    return g_folders[idx].timeout;
}

WASM_EXPORT uint32_t dfs_folder_add_ref(uint32_t idx) {
    if (idx >= DFS_MAX_FOLDERS || g_folders[idx].in_use == 0u) {
        return 0u;
    }
    g_folders[idx].hdr.ref_count++;
    return g_folders[idx].hdr.ref_count;
}

WASM_EXPORT uint32_t dfs_folder_release(uint32_t idx) {
    if (idx >= DFS_MAX_FOLDERS || g_folders[idx].in_use == 0u) {
        return 0u;
    }
    if (g_folders[idx].hdr.ref_count > 0u) {
        g_folders[idx].hdr.ref_count--;
    }
    return g_folders[idx].hdr.ref_count;
}

WASM_EXPORT uint32_t dfs_folder_get_field(uint32_t idx, uint32_t field) {
    const DfsFolderEntry *f;
    if (idx >= DFS_MAX_FOLDERS || g_folders[idx].in_use == 0u) {
        return 0u;
    }
    f = &g_folders[idx];
    switch (field) {
    case 0u: return f->hdr.node_type;
    case 1u: return f->hdr.ref_count;
    case 2u: return f->parent_idx;
    case 3u: return f->flags;
    case 4u: return f->load_state;
    case 5u: return f->load_status;
    case 6u: return f->timeout;
    case 7u: return f->logical_len;
    case 8u: return f->meta_len;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t dfs_folder_count(void) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < DFS_MAX_FOLDERS; i++) {
        if (g_folders[i].in_use != 0u) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT uint32_t dfs_replica_add(
    uint32_t folder_idx,
    uint32_t flags,
    uint32_t srv_off,
    uint32_t srv_len,
    uint32_t fld_off,
    uint32_t fld_len,
    uint32_t site_off,
    uint32_t site_len
) {
    uint32_t i;
    DfsReplicaEntry *r;

    if (folder_idx >= DFS_MAX_FOLDERS || g_folders[folder_idx].in_use == 0u) {
        return DFS_INVALID_INDEX;
    }
    if (srv_len == 0u || srv_len > DFS_MAX_SERVER_LEN || fld_len > DFS_MAX_FOLDER_LEN || site_len > DFS_MAX_SITE_LEN) {
        return DFS_INVALID_INDEX;
    }
    if (srv_off > DFS_IO_BUF_SIZE || srv_len > DFS_IO_BUF_SIZE - srv_off) {
        return DFS_INVALID_INDEX;
    }
    if (fld_off > DFS_IO_BUF_SIZE || fld_len > DFS_IO_BUF_SIZE - fld_off) {
        return DFS_INVALID_INDEX;
    }
    if (site_off > DFS_IO_BUF_SIZE || site_len > DFS_IO_BUF_SIZE - site_off) {
        return DFS_INVALID_INDEX;
    }

    for (i = 0u; i < DFS_MAX_REPLICAS; i++) {
        if (g_replicas[i].in_use == 0u) {
            r = &g_replicas[i];
            byte_zero((uint8_t *)r, (uint32_t)sizeof(*r));
            r->hdr.node_type = DFS_OT_REPLICA_OBJECT;
            r->hdr.node_size = (uint16_t)sizeof(DfsReplicaEntry);
            r->hdr.ref_count = 1u;
            r->in_use = 1u;
            r->folder_idx = folder_idx;
            r->flags = flags;
            r->server_len = srv_len;
            r->folder_len = fld_len;
            r->site_len = site_len;
            byte_copy(r->server_name, &g_io_buf[srv_off], srv_len);
            if (fld_len > 0u) {
                byte_copy(r->folder_name, &g_io_buf[fld_off], fld_len);
            }
            if (site_len > 0u) {
                byte_copy(r->site_name, &g_io_buf[site_off], site_len);
            }
            g_stats.required_memory += (uint32_t)sizeof(DfsReplicaEntry);
            g_stats.links_modified++;
            return i;
        }
    }
    return DFS_INVALID_INDEX;
}

WASM_EXPORT uint32_t dfs_replica_set_offline(uint32_t idx, uint32_t offline) {
    if (idx >= DFS_MAX_REPLICAS || g_replicas[idx].in_use == 0u) {
        return DFS_ERROR_NOT_FOUND;
    }
    if (offline != 0u) {
        g_replicas[idx].flags |= DFS_REPLICA_OFFLINE;
    } else {
        g_replicas[idx].flags &= ~DFS_REPLICA_OFFLINE;
    }
    return g_replicas[idx].flags;
}

WASM_EXPORT uint32_t dfs_replica_get_field(uint32_t idx, uint32_t field) {
    const DfsReplicaEntry *r;
    if (idx >= DFS_MAX_REPLICAS || g_replicas[idx].in_use == 0u) {
        return 0u;
    }
    r = &g_replicas[idx];
    switch (field) {
    case 0u: return r->folder_idx;
    case 1u: return r->flags;
    case 2u: return r->server_len;
    case 3u: return r->folder_len;
    case 4u: return r->site_len;
    case 5u: return (r->flags & DFS_REPLICA_OFFLINE) ? 0u : 1u;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t dfs_replica_count(uint32_t folder_idx) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < DFS_MAX_REPLICAS; i++) {
        if (g_replicas[i].in_use != 0u) {
            if (folder_idx == DFS_INVALID_INDEX || g_replicas[i].folder_idx == folder_idx) {
                n++;
            }
        }
    }
    return n;
}

WASM_EXPORT uint32_t dfs_build_referral_order(
    uint32_t folder_idx,
    uint32_t site_off,
    uint32_t site_len,
    uint32_t cost_limit,
    uint32_t max_return,
    uint32_t seed
) {
    /*
     * Mirrors DfsGetReferralInformation + DfsShuffleReplicas + DfsSortReplicas
     * from dfsserver/serverlibrary/dfsreferral.cxx.
     */
    uint32_t i;
    uint32_t j;
    uint32_t count = 0u;
    uint32_t cost;
    uint32_t tmp_idx;
    uint32_t tmp_cost;
    uint32_t cur_seed = seed;

    g_ordered_count = 0u;
    if (folder_idx >= DFS_MAX_FOLDERS || g_folders[folder_idx].in_use == 0u) {
        return 0u;
    }
    if (site_off > DFS_IO_BUF_SIZE || site_len > DFS_IO_BUF_SIZE - site_off) {
        return 0u;
    }

    for (i = 0u; i < DFS_MAX_REPLICAS; i++) {
        const DfsReplicaEntry *r = &g_replicas[i];
        if (r->in_use == 0u || r->folder_idx != folder_idx) {
            continue;
        }
        if ((r->flags & DFS_REPLICA_OFFLINE) != 0u) {
            continue;
        }
        cost = intersite_cost_internal(r->site_name, r->site_len, &g_io_buf[site_off], site_len);
        if (cost < cost_limit) {
            g_ordered[count].replica_idx = i;
            g_ordered[count].replica_cost = cost;
            count++;
        }
    }

    /* DfsShuffleReplicas (deterministic when seed is fixed). */
    if (count > 1u && seed != 0u) {
        for (i = 0u; i < count; i++) {
            j = rng_next(&cur_seed) % count;
            tmp_idx = g_ordered[i].replica_idx;
            tmp_cost = g_ordered[i].replica_cost;
            g_ordered[i] = g_ordered[j];
            g_ordered[j].replica_idx = tmp_idx;
            g_ordered[j].replica_cost = tmp_cost;
        }
    }

    /* DfsSortReplicas (insertion sort ascending by replica_cost). */
    for (i = 1u; i < count; i++) {
        tmp_idx = g_ordered[i].replica_idx;
        tmp_cost = g_ordered[i].replica_cost;
        j = i;
        while (j > 0u && g_ordered[j - 1u].replica_cost > tmp_cost) {
            g_ordered[j].replica_idx = g_ordered[j - 1u].replica_idx;
            g_ordered[j].replica_cost = g_ordered[j - 1u].replica_cost;
            j--;
        }
        g_ordered[j].replica_idx = tmp_idx;
        g_ordered[j].replica_cost = tmp_cost;
    }

    if (max_return > 0u && count > max_return) {
        count = max_return;
    }
    g_ordered_count = count;
    return count;
}

WASM_EXPORT uint32_t dfs_get_ordered_replica(uint32_t pos) {
    if (pos >= g_ordered_count) {
        return DFS_INVALID_INDEX;
    }
    return g_ordered[pos].replica_idx;
}

WASM_EXPORT uint32_t dfs_get_ordered_cost(uint32_t pos) {
    if (pos >= g_ordered_count) {
        return DFS_INVALID_INDEX;
    }
    return g_ordered[pos].replica_cost;
}

WASM_EXPORT uint32_t dfs_pack_referral_header(
    uint32_t referral_flags,
    uint32_t replica_count,
    uint32_t timeout,
    uint32_t link_name_len
) {
    /*
     * Packs REFERRAL_HEADER (inc/dfsreferraldata.h) as 7 little-endian uint32 fields:
     * VersionNumber, ReferralFlags, TotalSize, ReplicaCount, Timeout,
     * OffsetToReplicas, LinkNameLength.
     */
    uint32_t header_bytes = 28u;
    uint32_t offset_to_replicas = header_bytes + ((link_name_len + 3u) & ~3u);
    uint32_t total_size = offset_to_replicas + replica_count * 16u;
    if (header_bytes > DFS_IO_BUF_SIZE) {
        return 0u;
    }
    write_le32(&g_io_buf[0], CURRENT_DFS_REPLICA_HEADER_VERSION);
    write_le32(&g_io_buf[4], referral_flags);
    write_le32(&g_io_buf[8], total_size);
    write_le32(&g_io_buf[12], replica_count);
    write_le32(&g_io_buf[16], clamp_timeout_internal(timeout));
    write_le32(&g_io_buf[20], offset_to_replicas);
    write_le32(&g_io_buf[24], link_name_len);
    return total_size;
}

WASM_EXPORT void dfs_stats_record_referral(uint32_t cache_hit, uint32_t time_ms, uint32_t status) {
    /* Mirrors DfsStatistics::UpdateReferralStat in dfsstatistics.hxx. */
    g_stats.total_referrals++;
    if (status != DFS_ERROR_SUCCESS) {
        g_stats.number_of_errors++;
        return;
    }
    if (cache_hit != 0u) {
        g_stats.hits++;
    } else {
        g_stats.misses++;
    }
    if (time_ms < g_stats.min_referral_time) {
        g_stats.min_referral_time = time_ms;
    }
    if (time_ms > g_stats.max_referral_time) {
        g_stats.max_referral_time = time_ms;
    }
    if (time_ms > LARGE_TIME_REFERRAL) {
        g_stats.large_time_referrals++;
    } else if (time_ms < SMALL_TIME_REFERRAL) {
        g_stats.small_time_referrals++;
    }
}

WASM_EXPORT void dfs_stats_add_cache_mem(uint32_t bytes) {
    g_stats.referral_cache_memory += bytes;
    g_stats.referrals_in_memory++;
}

WASM_EXPORT void dfs_stats_sub_cache_mem(uint32_t bytes) {
    if (g_stats.referral_cache_memory >= bytes) {
        g_stats.referral_cache_memory -= bytes;
    } else {
        g_stats.referral_cache_memory = 0u;
    }
    if (g_stats.referrals_in_memory > 0u) {
        g_stats.referrals_in_memory--;
    }
}

WASM_EXPORT void dfs_stats_flush_cache(uint32_t forced, uint32_t count) {
    if (forced != 0u) {
        g_stats.forced_cache_flush++;
    }
    g_stats.referrals_flushed += count;
    if (g_stats.referrals_in_memory >= count) {
        g_stats.referrals_in_memory -= count;
    } else {
        g_stats.referrals_in_memory = 0u;
    }
}

WASM_EXPORT uint32_t dfs_stats_get(uint32_t field) {
    switch (field) {
    case 0u: return g_stats.hits;
    case 1u: return g_stats.misses;
    case 2u: return g_stats.total_referrals;
    case 3u: return g_stats.min_referral_time;
    case 4u: return g_stats.max_referral_time;
    case 5u: return g_stats.large_time_referrals;
    case 6u: return g_stats.small_time_referrals;
    case 7u: return g_stats.number_of_errors;
    case 8u: return g_stats.required_memory;
    case 9u: return g_stats.referral_cache_memory;
    case 10u: return g_stats.referrals_in_memory;
    case 11u: return g_stats.links_added;
    case 12u: return g_stats.links_deleted;
    case 13u: return g_stats.links_modified;
    case 14u: return g_stats.forced_cache_flush;
    case 15u: return g_stats.referrals_flushed;
    default: return 0u;
    }
}
