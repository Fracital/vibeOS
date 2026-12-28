/*
 * nt51-srvoplk.c
 *
 * Standalone freestanding C->WASM port of NT 5.1 SRV (srv.sys) table,
 * transaction, and share management helpers.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/srv/:
 *   - blktable.c, srvtypes.h, srvmacro.h : TABLE_HEADER, TABLE_ENTRY,
 *     SrvAllocateTable, SrvGrowTable, SrvRemoveEntryTable, and UID/TID/FID/SID
 *     index + sequence encoding macros.
 *   - blktrans.c, srvconst.h, smbtrans.c : MAX_TRANSACTION_TAIL_SIZE,
 *     CACHED_TRANSACTION_LIMIT, transaction size/offset bounds validation, and
 *     per-connection cached transaction tracking.
 *   - blkshare.c, srvblock.h : SHARE_TYPE enum, share table, connection use
 *     limits, and share statistics.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef short int16_t;
typedef unsigned int uint32_t;

#define EXPORT __attribute__((visibility("default")))

/* NTSTATUS constants used by srv.sys */
#define STATUS_SUCCESS                  0x00000000u
#define STATUS_INVALID_HANDLE           0xC0000008u
#define STATUS_INVALID_PARAMETER        0xC000000Du
#define STATUS_OBJECT_NAME_NOT_FOUND    0xC0000034u
#define STATUS_INSUFFICIENT_RESOURCES   0xC000009Au
#define STATUS_TOO_MANY_SESSIONS        0xC00000CEu
#define STATUS_INSUFF_SERVER_RESOURCES  0xC0000205u
#define STATUS_INVALID_BUFFER_SIZE      0xC0000206u

/* base/fs/srv/srvconst.h */
#define MAX_TRANSACTION_TAIL_SIZE       (65u * 1024u)

/* base/fs/srv/blktrans.c */
#define CACHED_TRANSACTION_LIMIT        4u
#define CACHED_TRANSACTION_PAD          4u

/* base/fs/srv/srvmacro.h handle kinds */
#define SRV_ID_KIND_TID                 0u
#define SRV_ID_KIND_UID                 1u
#define SRV_ID_KIND_FID                 2u
#define SRV_ID_KIND_SID                 3u

#define TID_INDEX_MASK                  0x07FFu
#define TID_SEQ_SHIFT                   11u
#define TID_SEQ_MASK                    0x001Fu

#define UID_INDEX_MASK                  0x07FFu
#define UID_SEQ_SHIFT                   11u
#define UID_SEQ_MASK                    0x001Fu

#define FID_INDEX_MASK                  0x3FFFu
#define FID_SEQ_SHIFT                   14u
#define FID_SEQ_MASK                    0x0003u

#define SID_INDEX_MASK                  0x07FFu
#define SID_SEQ_SHIFT                   11u
#define SID_SEQ_MASK                    0x0003u

/* base/fs/srv/srvblock.h SHARE_TYPE */
#define SHARE_TYPE_DISK                 0u
#define SHARE_TYPE_PRINT                1u
#define SHARE_TYPE_PIPE                 2u
#define SHARE_TYPE_WILD                 3u

/* Fixed static capacities (keep wasm stack clean) */
#define SRV_TABLE_MAX_ENTRIES           256u
#define SRV_TABLE_INVALID_INDEX         ((int16_t)-1)
#define SRV_SHARE_MAX_ENTRIES           64u
#define SRV_TRANS_MAX_ACTIVE            64u
#define SRV_INVALID_ID                  0xFFFFFFFFu
#define SRV_SHARE_UNLIMITED_USES        0xFFFFFFFFu

/*
 * base/fs/srv/srvtypes.h TABLE_ENTRY and TABLE_HEADER.
 * Owner is modeled as a non-zero 32-bit opaque token (0 means free).
 */
typedef struct srv_table_entry {
    uint32_t owner;
    uint16_t sequence_number;
    int16_t next_free_entry;
} srv_table_entry_t;

typedef struct srv_table_header {
    uint32_t table_size;
    uint32_t max_entries;
    int16_t first_free_entry;
    int16_t last_free_entry;
    uint32_t active_count;
    uint32_t id_kind;
    uint32_t nonpaged;
} srv_table_header_t;

/*
 * base/fs/srv/blktrans.c transaction slot and cache accounting.
 */
typedef struct srv_trans_entry {
    uint32_t in_use;
    uint32_t tid;
    uint32_t uid;
    uint32_t mid;
    uint32_t name_length;
    uint32_t trailing_bytes;
    uint32_t block_size;
    uint32_t total_param_count;
    uint32_t total_data_count;
    uint32_t received_param_count;
    uint32_t received_data_count;
    uint32_t remote_api;
} srv_trans_entry_t;

typedef struct srv_trans_stats {
    uint32_t cached_count;
    uint32_t active_count;
    uint32_t allocations;
    uint32_t cache_hits;
    uint32_t cache_misses;
    uint32_t frees;
    uint32_t rejected_oversize;
    uint32_t rejected_bounds;
} srv_trans_stats_t;

/*
 * base/fs/srv/blkshare.c share slot and stats.
 */
typedef struct srv_share_entry {
    uint32_t in_use;
    uint32_t share_id;
    uint32_t share_type;
    uint32_t max_uses;
    uint32_t current_uses;
    uint32_t flags;
    uint32_t name_hash;
} srv_share_entry_t;

typedef struct srv_share_stats {
    uint32_t active_shares;
    uint32_t disk_shares;
    uint32_t print_shares;
    uint32_t pipe_shares;
    uint32_t total_connects;
    uint32_t total_disconnects;
    uint32_t rejected_full;
    uint32_t total_removed;
} srv_share_stats_t;

/* Static module state in .bss */
static srv_table_entry_t g_table_entries[SRV_TABLE_MAX_ENTRIES];
static srv_table_header_t g_table_hdr;
static uint32_t g_table_initialized;

static srv_trans_entry_t g_trans_slots[SRV_TRANS_MAX_ACTIVE];
static srv_trans_stats_t g_trans_stats;

static srv_share_entry_t g_shares[SRV_SHARE_MAX_ENTRIES];
static srv_share_stats_t g_share_stats;
static uint32_t g_next_share_id;

/* Freestanding byte-loop zero helper (avoids emitting memset import). */
static void zero_bytes(void *ptr, uint32_t len) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

static uint32_t srv_make_id(uint32_t kind, uint32_t index, uint32_t seq) {
    if (kind == SRV_ID_KIND_FID) {
        return (((seq & FID_SEQ_MASK) << FID_SEQ_SHIFT) | (index & FID_INDEX_MASK));
    }
    if (kind == SRV_ID_KIND_SID) {
        return (((seq & SID_SEQ_MASK) << SID_SEQ_SHIFT) | (index & SID_INDEX_MASK));
    }
    if (kind == SRV_ID_KIND_UID) {
        return (((seq & UID_SEQ_MASK) << UID_SEQ_SHIFT) | (index & UID_INDEX_MASK));
    }
    return (((seq & TID_SEQ_MASK) << TID_SEQ_SHIFT) | (index & TID_INDEX_MASK));
}

static uint32_t srv_id_index(uint32_t kind, uint32_t id) {
    if (kind == SRV_ID_KIND_FID) {
        return id & FID_INDEX_MASK;
    }
    if (kind == SRV_ID_KIND_SID) {
        return id & SID_INDEX_MASK;
    }
    if (kind == SRV_ID_KIND_UID) {
        return id & UID_INDEX_MASK;
    }
    return id & TID_INDEX_MASK;
}

static uint32_t srv_id_seq(uint32_t kind, uint32_t id) {
    if (kind == SRV_ID_KIND_FID) {
        return (id >> FID_SEQ_SHIFT) & FID_SEQ_MASK;
    }
    if (kind == SRV_ID_KIND_SID) {
        return (id >> SID_SEQ_SHIFT) & SID_SEQ_MASK;
    }
    if (kind == SRV_ID_KIND_UID) {
        return (id >> UID_SEQ_SHIFT) & UID_SEQ_MASK;
    }
    return (id >> TID_SEQ_SHIFT) & TID_SEQ_MASK;
}

static uint16_t srv_next_seq(uint32_t kind, uint16_t seq) {
    uint32_t next = (uint32_t)seq + 1u;
    if (kind == SRV_ID_KIND_FID) {
        return (uint16_t)(next & FID_SEQ_MASK);
    }
    if (kind == SRV_ID_KIND_SID) {
        return (uint16_t)(next & SID_SEQ_MASK);
    }
    if (kind == SRV_ID_KIND_UID) {
        return (uint16_t)(next & UID_SEQ_MASK);
    }
    return (uint16_t)(next & TID_SEQ_MASK);
}

/*
 * Reset all SRV subsystems to deterministic initial state.
 */
EXPORT uint32_t srv_reset_all(void) {
    zero_bytes(g_table_entries, (uint32_t)sizeof(g_table_entries));
    zero_bytes(&g_table_hdr, (uint32_t)sizeof(g_table_hdr));
    g_table_hdr.first_free_entry = SRV_TABLE_INVALID_INDEX;
    g_table_hdr.last_free_entry = SRV_TABLE_INVALID_INDEX;
    g_table_initialized = 0u;

    zero_bytes(g_trans_slots, (uint32_t)sizeof(g_trans_slots));
    zero_bytes(&g_trans_stats, (uint32_t)sizeof(g_trans_stats));

    zero_bytes(g_shares, (uint32_t)sizeof(g_shares));
    zero_bytes(&g_share_stats, (uint32_t)sizeof(g_share_stats));
    g_next_share_id = 1u;
    return STATUS_SUCCESS;
}

/* -------------------------------------------------------------------------
 * SRV ordered handle table (base/fs/srv/blktable.c)
 * ------------------------------------------------------------------------- */

/*
 * Mirrors SrvAllocateTable: initializes a FIFO free list across
 * [0, initial_entries - 1] with NextFreeEntry terminator -1.
 */
EXPORT uint32_t srv_table_init(
    uint32_t initial_entries,
    uint32_t max_entries,
    uint32_t id_kind,
    uint32_t nonpaged
) {
    uint32_t i;

    if (initial_entries == 0u || max_entries == 0u ||
        initial_entries > max_entries || max_entries > SRV_TABLE_MAX_ENTRIES) {
        return STATUS_INVALID_PARAMETER;
    }
    if (id_kind > SRV_ID_KIND_SID) {
        return STATUS_INVALID_PARAMETER;
    }

    zero_bytes(g_table_entries, (uint32_t)sizeof(g_table_entries));
    for (i = 0u; i + 1u < initial_entries; i++) {
        g_table_entries[i].next_free_entry = (int16_t)(i + 1u);
    }
    g_table_entries[initial_entries - 1u].next_free_entry = SRV_TABLE_INVALID_INDEX;

    g_table_hdr.table_size = initial_entries;
    g_table_hdr.max_entries = max_entries;
    g_table_hdr.first_free_entry = 0;
    g_table_hdr.last_free_entry = (int16_t)(initial_entries - 1u);
    g_table_hdr.active_count = 0u;
    g_table_hdr.id_kind = id_kind;
    g_table_hdr.nonpaged = nonpaged ? 1u : 0u;
    g_table_initialized = 1u;
    return STATUS_SUCCESS;
}

/*
 * Mirrors SrvGrowTable: expands table_size up to max_entries, appending the
 * new range onto the free list. Returns STATUS_INSUFF_SERVER_RESOURCES if
 * already at maximum size.
 */
EXPORT uint32_t srv_table_grow(uint32_t new_entries) {
    uint32_t old_size;
    uint32_t total;
    uint32_t i;

    if (!g_table_initialized) {
        return STATUS_INVALID_PARAMETER;
    }
    if (new_entries == 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    old_size = g_table_hdr.table_size;
    if (old_size >= g_table_hdr.max_entries) {
        return STATUS_INSUFF_SERVER_RESOURCES;
    }

    total = old_size + new_entries;
    if (total < old_size || total > g_table_hdr.max_entries) {
        total = g_table_hdr.max_entries;
    }

    for (i = old_size; i < total; i++) {
        g_table_entries[i].owner = 0u;
        g_table_entries[i].sequence_number = 0u;
        if (i + 1u < total) {
            g_table_entries[i].next_free_entry = (int16_t)(i + 1u);
        } else {
            g_table_entries[i].next_free_entry = SRV_TABLE_INVALID_INDEX;
        }
    }

    if (g_table_hdr.last_free_entry >= 0) {
        g_table_entries[g_table_hdr.last_free_entry].next_free_entry = (int16_t)old_size;
    } else {
        g_table_hdr.first_free_entry = (int16_t)old_size;
    }
    g_table_hdr.last_free_entry = (int16_t)(total - 1u);
    g_table_hdr.table_size = total;
    return STATUS_SUCCESS;
}

/*
 * Allocates the head entry from FirstFreeEntry, advances its SequenceNumber
 * using the NT 5.1 bit width for the table's id_kind, and returns the encoded
 * UID/TID/FID/SID handle (or SRV_INVALID_ID if empty or owner == 0).
 */
EXPORT uint32_t srv_table_alloc_entry(uint32_t owner_token) {
    int16_t idx;
    srv_table_entry_t *entry;
    uint16_t seq;

    if (!g_table_initialized || owner_token == 0u) {
        return SRV_INVALID_ID;
    }

    idx = g_table_hdr.first_free_entry;
    if (idx < 0 || (uint32_t)idx >= g_table_hdr.table_size) {
        return SRV_INVALID_ID;
    }

    entry = &g_table_entries[idx];
    g_table_hdr.first_free_entry = entry->next_free_entry;
    if (g_table_hdr.first_free_entry < 0) {
        g_table_hdr.last_free_entry = SRV_TABLE_INVALID_INDEX;
    }

    entry->next_free_entry = SRV_TABLE_INVALID_INDEX;
    entry->owner = owner_token;
    seq = srv_next_seq(g_table_hdr.id_kind, entry->sequence_number);
    entry->sequence_number = seq;
    g_table_hdr.active_count++;

    return srv_make_id(g_table_hdr.id_kind, (uint32_t)idx, (uint32_t)seq);
}

/*
 * Looks up an encoded handle, verifying both bounds and exact sequence match.
 * Returns the owner token, or 0 if invalid/stale/removed.
 */
EXPORT uint32_t srv_table_lookup(uint32_t handle) {
    uint32_t idx;
    uint32_t seq;
    srv_table_entry_t *entry;

    if (!g_table_initialized || handle == SRV_INVALID_ID) {
        return 0u;
    }

    idx = srv_id_index(g_table_hdr.id_kind, handle);
    seq = srv_id_seq(g_table_hdr.id_kind, handle);
    if (idx >= g_table_hdr.table_size) {
        return 0u;
    }

    entry = &g_table_entries[idx];
    if (entry->owner == 0u || (uint32_t)entry->sequence_number != seq) {
        return 0u;
    }
    return entry->owner;
}

/*
 * Mirrors SrvRemoveEntryTable: verifies handle index and sequence, clears
 * Owner, and appends the entry to the tail (LastFreeEntry) of the free list
 * so slots cycle in FIFO order and stale handles are rejected.
 */
EXPORT uint32_t srv_table_remove_entry(uint32_t handle) {
    uint32_t idx;
    uint32_t seq;
    srv_table_entry_t *entry;

    if (!g_table_initialized || handle == SRV_INVALID_ID) {
        return STATUS_INVALID_HANDLE;
    }

    idx = srv_id_index(g_table_hdr.id_kind, handle);
    seq = srv_id_seq(g_table_hdr.id_kind, handle);
    if (idx >= g_table_hdr.table_size) {
        return STATUS_INVALID_HANDLE;
    }

    entry = &g_table_entries[idx];
    if (entry->owner == 0u || (uint32_t)entry->sequence_number != seq) {
        return STATUS_INVALID_HANDLE;
    }

    if (g_table_hdr.last_free_entry >= 0) {
        g_table_entries[g_table_hdr.last_free_entry].next_free_entry = (int16_t)idx;
        g_table_hdr.last_free_entry = (int16_t)idx;
    } else {
        g_table_hdr.first_free_entry = (int16_t)idx;
        g_table_hdr.last_free_entry = (int16_t)idx;
    }

    entry->owner = 0u;
    entry->next_free_entry = SRV_TABLE_INVALID_INDEX;
    if (g_table_hdr.active_count > 0u) {
        g_table_hdr.active_count--;
    }
    return STATUS_SUCCESS;
}

EXPORT uint32_t srv_table_size(void) {
    return g_table_hdr.table_size;
}

EXPORT uint32_t srv_table_active_count(void) {
    return g_table_hdr.active_count;
}

EXPORT uint32_t srv_table_first_free(void) {
    return (uint32_t)(int16_t)g_table_hdr.first_free_entry;
}

EXPORT uint32_t srv_table_last_free(void) {
    return (uint32_t)(int16_t)g_table_hdr.last_free_entry;
}

/* Direct handle encoding helpers matching base/fs/srv/srvmacro.h */
EXPORT uint32_t srv_encode_id(uint32_t kind, uint32_t index, uint32_t seq) {
    return srv_make_id(kind, index, seq);
}

EXPORT uint32_t srv_decode_index(uint32_t kind, uint32_t id) {
    return srv_id_index(kind, id);
}

EXPORT uint32_t srv_decode_seq(uint32_t kind, uint32_t id) {
    return srv_id_seq(kind, id);
}

/* -------------------------------------------------------------------------
 * SMB Transaction validation & cache accounting (base/fs/srv/blktrans.c)
 * ------------------------------------------------------------------------- */

/*
 * Computes aligned extraLength = ((nameLength + 3) & ~3) + trailingByteCount
 * as in SrvAllocateTransaction. Returns STATUS_INVALID_BUFFER_SIZE when
 * trailing_bytes > MAX_TRANSACTION_TAIL_SIZE (65 KiB) or on uint32 overflow.
 */
EXPORT uint32_t srv_trans_calc_extra_length(
    uint32_t name_bytes,
    uint32_t source_is_unicode,
    uint32_t trailing_bytes
) {
    uint32_t eff_name;
    uint32_t aligned;
    uint32_t total;

    if (trailing_bytes > MAX_TRANSACTION_TAIL_SIZE) {
        return SRV_INVALID_ID;
    }

    if (name_bytes == 0u) {
        /* SrvAllocateTransaction assumes L'\0' (2 bytes) when empty/invalid */
        eff_name = 2u;
    } else if (source_is_unicode) {
        eff_name = name_bytes;
    } else {
        if (name_bytes > 0x7FFFFFFFu) {
            return SRV_INVALID_ID;
        }
        eff_name = name_bytes * 2u;
    }

    aligned = (eff_name + 3u) & ~3u;
    if (aligned < eff_name) {
        return SRV_INVALID_ID;
    }

    total = aligned + trailing_bytes;
    if (total < aligned) {
        return SRV_INVALID_ID;
    }
    return total;
}

/*
 * Overflow-safe SMB transaction parameter/data offset bounds validation.
 * Validates both the current packet slice (against smb_length) and the
 * declared totals (against MAX_TRANSACTION_TAIL_SIZE).
 */
EXPORT uint32_t srv_trans_validate_bounds(
    uint32_t smb_length,
    uint32_t param_offset,
    uint32_t param_count,
    uint32_t total_param_count,
    uint32_t data_offset,
    uint32_t data_count,
    uint32_t total_data_count
) {
    uint32_t param_end;
    uint32_t data_end;
    uint32_t combined_total;

    if (param_count > total_param_count || data_count > total_data_count) {
        g_trans_stats.rejected_bounds++;
        return STATUS_INVALID_PARAMETER;
    }

    if (param_count > 0u) {
        param_end = param_offset + param_count;
        if (param_end < param_offset || param_end > smb_length) {
            g_trans_stats.rejected_bounds++;
            return STATUS_INVALID_BUFFER_SIZE;
        }
    }

    if (data_count > 0u) {
        data_end = data_offset + data_count;
        if (data_end < data_offset || data_end > smb_length) {
            g_trans_stats.rejected_bounds++;
            return STATUS_INVALID_BUFFER_SIZE;
        }
    }

    combined_total = total_param_count + total_data_count;
    if (combined_total < total_param_count || combined_total > MAX_TRANSACTION_TAIL_SIZE) {
        g_trans_stats.rejected_oversize++;
        return STATUS_INVALID_BUFFER_SIZE;
    }

    return STATUS_SUCCESS;
}

/*
 * Allocates a transaction tracking slot mirroring SrvAllocateTransaction:
 * checks MAX_TRANSACTION_TAIL_SIZE and uses the per-connection cache when
 * eligible (extra length == CACHED_TRANSACTION_PAD and !remote_api).
 * Returns slot index [0, SRV_TRANS_MAX_ACTIVE-1] or SRV_INVALID_ID.
 */
EXPORT uint32_t srv_trans_alloc(
    uint32_t tid,
    uint32_t uid,
    uint32_t mid,
    uint32_t name_bytes,
    uint32_t source_is_unicode,
    uint32_t trailing_bytes,
    uint32_t total_param_count,
    uint32_t total_data_count,
    uint32_t remote_api
) {
    uint32_t extra;
    uint32_t i;
    uint32_t slot = SRV_INVALID_ID;
    uint32_t total_pd;

    if (trailing_bytes > MAX_TRANSACTION_TAIL_SIZE) {
        g_trans_stats.rejected_oversize++;
        return SRV_INVALID_ID;
    }

    total_pd = total_param_count + total_data_count;
    if (total_pd < total_param_count || total_pd > MAX_TRANSACTION_TAIL_SIZE) {
        g_trans_stats.rejected_oversize++;
        return SRV_INVALID_ID;
    }

    extra = srv_trans_calc_extra_length(name_bytes, source_is_unicode, trailing_bytes);
    if (extra == SRV_INVALID_ID) {
        g_trans_stats.rejected_oversize++;
        return SRV_INVALID_ID;
    }

    for (i = 0u; i < SRV_TRANS_MAX_ACTIVE; i++) {
        if (!g_trans_slots[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == SRV_INVALID_ID) {
        return SRV_INVALID_ID;
    }

    if (!remote_api && extra == CACHED_TRANSACTION_PAD && g_trans_stats.cached_count > 0u) {
        g_trans_stats.cached_count--;
        g_trans_stats.cache_hits++;
    } else {
        g_trans_stats.cache_misses++;
    }

    g_trans_slots[slot].in_use = 1u;
    g_trans_slots[slot].tid = tid;
    g_trans_slots[slot].uid = uid;
    g_trans_slots[slot].mid = mid;
    g_trans_slots[slot].name_length = name_bytes;
    g_trans_slots[slot].trailing_bytes = trailing_bytes;
    g_trans_slots[slot].block_size = extra;
    g_trans_slots[slot].total_param_count = total_param_count;
    g_trans_slots[slot].total_data_count = total_data_count;
    g_trans_slots[slot].received_param_count = 0u;
    g_trans_slots[slot].received_data_count = 0u;
    g_trans_slots[slot].remote_api = remote_api ? 1u : 0u;

    g_trans_stats.allocations++;
    g_trans_stats.active_count++;
    return slot;
}

/*
 * Records received parameter/data bytes for an in-flight transaction.
 * Rejects overflow past total_param_count or total_data_count.
 */
EXPORT uint32_t srv_trans_add_chunk(
    uint32_t slot,
    uint32_t param_count,
    uint32_t data_count
) {
    srv_trans_entry_t *tx;
    uint32_t new_p;
    uint32_t new_d;

    if (slot >= SRV_TRANS_MAX_ACTIVE || !g_trans_slots[slot].in_use) {
        return STATUS_INVALID_HANDLE;
    }

    tx = &g_trans_slots[slot];
    new_p = tx->received_param_count + param_count;
    new_d = tx->received_data_count + data_count;
    if (new_p < tx->received_param_count || new_p > tx->total_param_count ||
        new_d < tx->received_data_count || new_d > tx->total_data_count) {
        g_trans_stats.rejected_bounds++;
        return STATUS_INVALID_BUFFER_SIZE;
    }

    tx->received_param_count = new_p;
    tx->received_data_count = new_d;
    return STATUS_SUCCESS;
}

/*
 * Frees a transaction slot. Eligible blocks (extra == CACHED_TRANSACTION_PAD
 * and !remote_api) are returned to the cache up to CACHED_TRANSACTION_LIMIT.
 */
EXPORT uint32_t srv_trans_free(uint32_t slot) {
    srv_trans_entry_t *tx;

    if (slot >= SRV_TRANS_MAX_ACTIVE || !g_trans_slots[slot].in_use) {
        return STATUS_INVALID_HANDLE;
    }

    tx = &g_trans_slots[slot];
    if (!tx->remote_api && tx->block_size == CACHED_TRANSACTION_PAD &&
        g_trans_stats.cached_count < CACHED_TRANSACTION_LIMIT) {
        g_trans_stats.cached_count++;
    }

    zero_bytes(tx, (uint32_t)sizeof(*tx));
    g_trans_stats.frees++;
    if (g_trans_stats.active_count > 0u) {
        g_trans_stats.active_count--;
    }
    return STATUS_SUCCESS;
}

EXPORT uint32_t srv_trans_is_complete(uint32_t slot) {
    srv_trans_entry_t *tx;
    if (slot >= SRV_TRANS_MAX_ACTIVE || !g_trans_slots[slot].in_use) {
        return 0u;
    }
    tx = &g_trans_slots[slot];
    return (tx->received_param_count == tx->total_param_count &&
            tx->received_data_count == tx->total_data_count) ? 1u : 0u;
}

EXPORT uint32_t srv_trans_get_stat(uint32_t stat_id) {
    switch (stat_id) {
    case 0u: return g_trans_stats.cached_count;
    case 1u: return g_trans_stats.active_count;
    case 2u: return g_trans_stats.allocations;
    case 3u: return g_trans_stats.cache_hits;
    case 4u: return g_trans_stats.cache_misses;
    case 5u: return g_trans_stats.frees;
    case 6u: return g_trans_stats.rejected_oversize;
    case 7u: return g_trans_stats.rejected_bounds;
    default: return 0u;
    }
}

/* -------------------------------------------------------------------------
 * Share type / limit table & stats (base/fs/srv/blkshare.c)
 * ------------------------------------------------------------------------- */

EXPORT uint32_t srv_share_add(
    uint32_t share_type,
    uint32_t max_uses,
    uint32_t flags,
    uint32_t name_hash
) {
    uint32_t i;
    uint32_t id;

    if (share_type > SHARE_TYPE_PIPE) {
        return SRV_INVALID_ID;
    }

    for (i = 0u; i < SRV_SHARE_MAX_ENTRIES; i++) {
        if (!g_shares[i].in_use) {
            id = g_next_share_id++;
            if (g_next_share_id == 0u || g_next_share_id == SRV_INVALID_ID) {
                g_next_share_id = 1u;
            }
            g_shares[i].in_use = 1u;
            g_shares[i].share_id = id;
            g_shares[i].share_type = share_type;
            g_shares[i].max_uses = max_uses;
            g_shares[i].current_uses = 0u;
            g_shares[i].flags = flags;
            g_shares[i].name_hash = name_hash;

            g_share_stats.active_shares++;
            if (share_type == SHARE_TYPE_DISK) {
                g_share_stats.disk_shares++;
            } else if (share_type == SHARE_TYPE_PRINT) {
                g_share_stats.print_shares++;
            } else if (share_type == SHARE_TYPE_PIPE) {
                g_share_stats.pipe_shares++;
            }
            return id;
        }
    }
    return SRV_INVALID_ID;
}

/*
 * Attempts a tree-connect reference on a share. Matches ShareTypeWild against
 * any real share type (base/fs/srv/srvblock.h). Enforces MaxUses.
 */
EXPORT uint32_t srv_share_connect(uint32_t share_id, uint32_t requested_type) {
    uint32_t i;
    srv_share_entry_t *sh;

    if (requested_type > SHARE_TYPE_WILD) {
        return STATUS_INVALID_PARAMETER;
    }

    for (i = 0u; i < SRV_SHARE_MAX_ENTRIES; i++) {
        sh = &g_shares[i];
        if (!sh->in_use || sh->share_id != share_id) {
            continue;
        }
        if (requested_type != SHARE_TYPE_WILD && sh->share_type != requested_type) {
            return STATUS_OBJECT_NAME_NOT_FOUND;
        }
        if (sh->max_uses != SRV_SHARE_UNLIMITED_USES &&
            sh->current_uses >= sh->max_uses) {
            g_share_stats.rejected_full++;
            return STATUS_TOO_MANY_SESSIONS;
        }
        sh->current_uses++;
        g_share_stats.total_connects++;
        return STATUS_SUCCESS;
    }
    return STATUS_OBJECT_NAME_NOT_FOUND;
}

EXPORT uint32_t srv_share_disconnect(uint32_t share_id) {
    uint32_t i;
    srv_share_entry_t *sh;

    for (i = 0u; i < SRV_SHARE_MAX_ENTRIES; i++) {
        sh = &g_shares[i];
        if (!sh->in_use || sh->share_id != share_id) {
            continue;
        }
        if (sh->current_uses == 0u) {
            return STATUS_INVALID_PARAMETER;
        }
        sh->current_uses--;
        g_share_stats.total_disconnects++;
        return STATUS_SUCCESS;
    }
    return STATUS_OBJECT_NAME_NOT_FOUND;
}

EXPORT uint32_t srv_share_remove(uint32_t share_id) {
    uint32_t i;
    srv_share_entry_t *sh;

    for (i = 0u; i < SRV_SHARE_MAX_ENTRIES; i++) {
        sh = &g_shares[i];
        if (!sh->in_use || sh->share_id != share_id) {
            continue;
        }
        if (g_share_stats.active_shares > 0u) {
            g_share_stats.active_shares--;
        }
        if (sh->share_type == SHARE_TYPE_DISK && g_share_stats.disk_shares > 0u) {
            g_share_stats.disk_shares--;
        } else if (sh->share_type == SHARE_TYPE_PRINT && g_share_stats.print_shares > 0u) {
            g_share_stats.print_shares--;
        } else if (sh->share_type == SHARE_TYPE_PIPE && g_share_stats.pipe_shares > 0u) {
            g_share_stats.pipe_shares--;
        }
        zero_bytes(sh, (uint32_t)sizeof(*sh));
        g_share_stats.total_removed++;
        return STATUS_SUCCESS;
    }
    return STATUS_OBJECT_NAME_NOT_FOUND;
}

EXPORT uint32_t srv_share_get_uses(uint32_t share_id) {
    uint32_t i;
    for (i = 0u; i < SRV_SHARE_MAX_ENTRIES; i++) {
        if (g_shares[i].in_use && g_shares[i].share_id == share_id) {
            return g_shares[i].current_uses;
        }
    }
    return SRV_INVALID_ID;
}

EXPORT uint32_t srv_share_get_stat(uint32_t stat_id) {
    switch (stat_id) {
    case 0u: return g_share_stats.active_shares;
    case 1u: return g_share_stats.disk_shares;
    case 2u: return g_share_stats.print_shares;
    case 3u: return g_share_stats.pipe_shares;
    case 4u: return g_share_stats.total_connects;
    case 5u: return g_share_stats.total_disconnects;
    case 6u: return g_share_stats.rejected_full;
    case 7u: return g_share_stats.total_removed;
    default: return 0u;
    }
}
