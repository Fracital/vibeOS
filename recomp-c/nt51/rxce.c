/*
 * NT 5.1 RDR2 RXCE (Redirected Drive Buffering Subsystem Connection Engine)
 * freestanding C to WASM32 helpers with zero imports.
 *
 * Source references (Windows XP SP1):
 *   base/fs/rdr2/rxce/midatlas.c
 *   base/fs/rdr2/rxce/midatlsp.h
 *   base/fs/rdr2/rxce/fcbtable.c
 *   base/fs/rdr2/rxce/buffring.c
 *   base/fs/rdr2/inc/fcbtable.h
 *   base/fs/rdr2/inc/buffring.h
 *   base/fs/rdr2/inc/fcb.h
 *   base/fs/rdr2/inc/mrxfcb.h
 *   base/fs/rdr2/inc/nodetype.h
 *   base/fs/rdr2/inc/rxpooltg.h
 *   base/fs/rdr2/inc/mrx.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* NTSTATUS values used by RXCE routines */
#define STATUS_SUCCESS                0x00000000u
#define STATUS_UNSUCCESSFUL           0xC0000001u
#define STATUS_INSUFFICIENT_RESOURCES 0xC000009Au
#define STATUS_INVALID_PARAMETER      0xC000000Du
#define STATUS_NOT_FOUND              0xC0000225u

/* nodetype.h */
#define RDBSS_NTC_FCB_TABLE       0xEB09u
#define RDBSS_NTC_FCB_TABLE_ENTRY 0xEB0Au

/* rxpooltg.h: 'aMxR' little-endian */
#define RXCE_MIDATLAS_POOLTAG 0x52784D61u

/* midatlas.c: entry tags and map flags */
#define ENTRY_TYPE_FREE_MID_LIST 0x1u
#define ENTRY_TYPE_VALID_CONTEXT 0x2u
#define ENTRY_TYPE_MID_MAP       0x3u
#define ENTRY_TYPE_MASK          0x3u

#define MID_MAP_FLAGS_CAN_BE_EXPANDED 0x1u
#define MID_MAP_FLAGS_FREE_POOL       0x2u

/* midatlas.c: power-of-two expansion quantum */
#define MID_ATLAS_DEFAULT_QUANTUM       32u
#define MID_ATLAS_DEFAULT_QUANTUM_WIDTH 5u
#define MID_ATLAS_MAX_SLOTS             256u
#define MID_ATLAS_MAX_MAPS              9u /* 1 root + up to 8 expansion maps */
#define MID_ATLAS_NONE                  0xFFFFFFFFu

/* fcbtable.h */
#define RX_FCB_TABLE_NUMBER_OF_HASH_BUCKETS 32u
#define RXCE_FCB_MAX_ENTRIES                64u
#define RXCE_FCB_MAX_PATH_CHARS             64u
#define RXCE_FCB_NONE                       0xFFFFFFFFu

/* buffring.h */
#define RX_REQUEST_PREPARED_FOR_HANDLING 0x10000000u
#define RX_INVALID_SRVOPEN_KEY_ZERO      0x00000000u
#define RX_INVALID_SRVOPEN_KEY_MAX       0xFFFFFFFFu

/* fcb.h: FCB_STATE buffering flags */
#define FCB_STATE_WRITECACHEING_ENABLED          0x08000000u
#define FCB_STATE_WRITEBUFFERING_ENABLED         0x04000000u
#define FCB_STATE_READCACHEING_ENABLED           0x02000000u
#define FCB_STATE_READBUFFERING_ENABLED          0x01000000u
#define FCB_STATE_OPENSHARING_ENABLED            0x00800000u
#define FCB_STATE_COLLAPSING_ENABLED             0x00400000u
#define FCB_STATE_LOCK_BUFFERING_ENABLED         0x00200000u
#define FCB_STATE_FILESIZECACHEING_ENABLED       0x00100000u
#define FCB_STATE_FILETIMECACHEING_ENABLED       0x00080000u
#define FCB_STATE_BUFFERSTATE_CHANGING           0x00002000u
#define FCB_STATE_BUFFERING_STATE_CHANGE_PENDING 0x00000040u
#define FCB_STATE_DISABLE_LOCAL_BUFFERING        0x00000010u

#define FCB_STATE_BUFFERING_STATE_MASK ( \
    FCB_STATE_WRITECACHEING_ENABLED | \
    FCB_STATE_WRITEBUFFERING_ENABLED | \
    FCB_STATE_READCACHEING_ENABLED | \
    FCB_STATE_READBUFFERING_ENABLED | \
    FCB_STATE_OPENSHARING_ENABLED | \
    FCB_STATE_COLLAPSING_ENABLED | \
    FCB_STATE_LOCK_BUFFERING_ENABLED | \
    FCB_STATE_FILESIZECACHEING_ENABLED | \
    FCB_STATE_FILETIMECACHEING_ENABLED )

/* mrxfcb.h: SRVOPEN_FLAG buffering flags */
#define SRVOPEN_FLAG_DONTUSE_READ_CACHEING                  0x00000001u
#define SRVOPEN_FLAG_DONTUSE_WRITE_CACHEING                 0x00000002u
#define SRVOPEN_FLAG_CLOSED                                 0x00000004u
#define SRVOPEN_FLAG_CLOSE_DELAYED                          0x00000008u
#define SRVOPEN_FLAG_FILE_RENAMED                           0x00000010u
#define SRVOPEN_FLAG_FILE_DELETED                           0x00000020u
#define SRVOPEN_FLAG_BUFFERING_STATE_CHANGE_PENDING         0x00000040u
#define SRVOPEN_FLAG_COLLAPSING_DISABLED                    0x00000080u
#define SRVOPEN_FLAG_BUFFERING_STATE_CHANGE_REQUESTS_PURGED 0x00000100u
#define SRVOPEN_FLAG_NO_BUFFERING_STATE_CHANGE              0x00000200u
#define SRVOPEN_FLAG_ORPHANED                               0x00000400u

/* mrx.h: MINIRDR_BUFSTATE_COMMAND_FORCEPURGE */
#define MINIRDR_BUFSTATE_COMMAND_FORCEPURGE 0x00000001u

/* Buffering manager queue identifiers (buffring.c) */
#define RXCE_BUFQ_FREE        0u
#define RXCE_BUFQ_DISPATCHER  1u
#define RXCE_BUFQ_HANDLER     2u
#define RXCE_BUFQ_LAST_CHANCE 3u

#define RXCE_BUF_MAX_REQUESTS 64u

static void rxce_zero_u32(uint32_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0;
    }
}

static void rxce_zero_u8(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0;
    }
}

static uint16_t rxce_upcase_char(uint16_t ch) {
    if (ch >= (uint16_t)'a' && ch <= (uint16_t)'z') {
        return (uint16_t)(ch - 32u);
    }
    return ch;
}

/* =========================================================================
 * 1. MID Atlas (base/fs/rdr2/rxce/midatlas.c, midatlsp.h)
 * ========================================================================= */

typedef struct {
    uint32_t used;
    uint32_t flags;
    uint32_t level;
    uint32_t max_mids;
    uint32_t mids_in_use;
    uint32_t base_mid;
    uint32_t index_mask;
    uint32_t index_align;
    uint32_t index_width;
    uint32_t free_head; /* slot index within entries[], or MID_ATLAS_NONE */
    uint32_t next_free_map;
    uint32_t next_expand_map;
    uint32_t entries[MID_ATLAS_MAX_SLOTS];
} RxceMidMap;

typedef struct {
    uint32_t initialized;
    uint32_t max_mids;
    uint32_t mids_allocated;
    uint32_t mids_in_use;
    uint32_t mids_discarded;
    uint32_t max_mid_field_width;
    uint32_t mid_quantum;
    uint32_t mid_quantum_field_width;
    uint32_t number_of_levels;
    uint32_t map_count;
    uint32_t free_list_head;
    uint32_t expansion_list_head;
    uint32_t root_map;
    uint32_t last_mid;
    RxceMidMap maps[MID_ATLAS_MAX_MAPS];
} RxceMidAtlas;

static RxceMidAtlas g_atlas;

static uint32_t rxce_make_entry(uint32_t val, uint32_t entry_type) {
    return (val << 2) | (entry_type & ENTRY_TYPE_MASK);
}

static uint32_t rxce_get_entry_type(uint32_t entry) {
    return entry & ENTRY_TYPE_MASK;
}

static uint32_t rxce_get_entry_value(uint32_t entry) {
    return entry >> 2;
}

/* Round up using the exact loop structure from RxCreateMidAtlas */
static uint32_t rxce_round_pow2(uint32_t value, uint32_t *out_width) {
    uint32_t rounded = 0x100u;
    uint32_t width = 8u;

    if (rounded != value) {
        if (value > rounded) {
            while (value > rounded && width < 16u) {
                rounded <<= 1;
                width++;
            }
        } else {
            while (value < rounded && width > 1u) {
                rounded >>= 1;
                width--;
            }
            width++;
            rounded <<= 1;
        }
    }
    *out_width = width;
    return rounded;
}

static void rxce_init_mid_map_free_list(uint32_t map_idx) {
    RxceMidMap *map = &g_atlas.maps[map_idx];
    uint32_t i;

    if (map->max_mids > 0u) {
        map->free_head = 0u;
        for (i = 0u; i + 1u < map->max_mids; i++) {
            map->entries[i] = rxce_make_entry(i + 1u, ENTRY_TYPE_FREE_MID_LIST);
        }
        map->entries[map->max_mids - 1u] = rxce_make_entry(0x3FFFFFFFu, ENTRY_TYPE_FREE_MID_LIST);
    } else {
        map->free_head = MID_ATLAS_NONE;
    }
}

static void rxce_list_add_sorted(uint32_t *head, uint32_t map_idx, uint32_t is_free_list) {
    uint32_t cur = *head;
    uint32_t prev = MID_ATLAS_NONE;
    uint32_t target_level = g_atlas.maps[map_idx].level;

    while (cur != MID_ATLAS_NONE && g_atlas.maps[cur].level < target_level) {
        prev = cur;
        cur = is_free_list ? g_atlas.maps[cur].next_free_map : g_atlas.maps[cur].next_expand_map;
    }

    if (is_free_list) {
        g_atlas.maps[map_idx].next_free_map = cur;
        if (prev == MID_ATLAS_NONE) {
            *head = map_idx;
        } else {
            g_atlas.maps[prev].next_free_map = map_idx;
        }
    } else {
        g_atlas.maps[map_idx].next_expand_map = cur;
        if (prev == MID_ATLAS_NONE) {
            *head = map_idx;
        } else {
            g_atlas.maps[prev].next_expand_map = map_idx;
        }
    }
}

static void rxce_list_remove(uint32_t *head, uint32_t map_idx, uint32_t is_free_list) {
    uint32_t cur = *head;
    uint32_t prev = MID_ATLAS_NONE;

    while (cur != MID_ATLAS_NONE) {
        if (cur == map_idx) {
            uint32_t next = is_free_list ? g_atlas.maps[cur].next_free_map
                                         : g_atlas.maps[cur].next_expand_map;
            if (prev == MID_ATLAS_NONE) {
                *head = next;
            } else if (is_free_list) {
                g_atlas.maps[prev].next_free_map = next;
            } else {
                g_atlas.maps[prev].next_expand_map = next;
            }
            if (is_free_list) {
                g_atlas.maps[cur].next_free_map = MID_ATLAS_NONE;
            } else {
                g_atlas.maps[cur].next_expand_map = MID_ATLAS_NONE;
            }
            return;
        }
        prev = cur;
        cur = is_free_list ? g_atlas.maps[cur].next_free_map : g_atlas.maps[cur].next_expand_map;
    }
}

/* RxCreateMidAtlas equivalent with static backing storage */
WASM_EXPORT uint32_t rxce_mid_atlas_init(uint32_t max_mids, uint32_t mids_at_start) {
    uint32_t max_width = 0u;
    uint32_t start_width = 0u;
    uint32_t max_pow2;
    uint32_t start_pow2;
    uint32_t i;
    RxceMidMap *root;

    if (mids_at_start == 0u || mids_at_start > MID_ATLAS_MAX_SLOTS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (max_mids < mids_at_start) {
        return STATUS_INVALID_PARAMETER;
    }

    max_pow2 = rxce_round_pow2(max_mids, &max_width);
    start_pow2 = rxce_round_pow2(mids_at_start, &start_width);

    rxce_zero_u32((uint32_t *)&g_atlas, (uint32_t)(sizeof(g_atlas) / sizeof(uint32_t)));
    for (i = 0u; i < MID_ATLAS_MAX_MAPS; i++) {
        g_atlas.maps[i].free_head = MID_ATLAS_NONE;
        g_atlas.maps[i].next_free_map = MID_ATLAS_NONE;
        g_atlas.maps[i].next_expand_map = MID_ATLAS_NONE;
    }

    root = &g_atlas.maps[0];
    root->used = 1u;
    root->flags = 0u;
    root->level = 1u;
    root->max_mids = mids_at_start;
    root->mids_in_use = 0u;
    root->base_mid = 0u;
    root->index_mask = start_pow2 - 1u;
    root->index_align = 0u;
    root->index_width = start_width;

    rxce_init_mid_map_free_list(0u);

    g_atlas.initialized = 1u;
    g_atlas.max_mids = max_mids;
    g_atlas.mids_allocated = mids_at_start;
    g_atlas.mids_in_use = 0u;
    g_atlas.mids_discarded = 0u;
    g_atlas.max_mid_field_width = max_width;
    g_atlas.map_count = 1u;
    g_atlas.root_map = 0u;
    g_atlas.free_list_head = MID_ATLAS_NONE;
    g_atlas.expansion_list_head = MID_ATLAS_NONE;
    g_atlas.last_mid = 0u;

    rxce_list_add_sorted(&g_atlas.free_list_head, 0u, 1u);

    if (max_mids > mids_at_start) {
        root->flags |= MID_MAP_FLAGS_CAN_BE_EXPANDED;
        g_atlas.mid_quantum = MID_ATLAS_DEFAULT_QUANTUM;
        g_atlas.mid_quantum_field_width = MID_ATLAS_DEFAULT_QUANTUM_WIDTH;
        max_pow2 >>= (root->index_align + MID_ATLAS_DEFAULT_QUANTUM_WIDTH);
        g_atlas.number_of_levels = (max_pow2 > 0u) ? 3u : 2u;
    } else {
        g_atlas.mid_quantum = 0u;
        g_atlas.mid_quantum_field_width = 0u;
        g_atlas.number_of_levels = 1u;
        root->flags &= ~MID_MAP_FLAGS_CAN_BE_EXPANDED;
    }

    return STATUS_SUCCESS;
}

/* RxAssociateContextWithMid; returns STATUS_SUCCESS and stores MID in rxce_mid_atlas_last_mid() */
WASM_EXPORT uint32_t rxce_mid_associate(uint32_t context_tag) {
    uint32_t map_idx;
    RxceMidMap *map;
    uint32_t slot;
    uint32_t next_slot;
    uint32_t mid;

    if (!g_atlas.initialized) {
        return STATUS_INVALID_PARAMETER;
    }
    /* Upper 2 bits are reserved for ENTRY_TYPE_* tags in midatlas.c */
    if (context_tag > 0x3FFFFFFEu) {
        return STATUS_INVALID_PARAMETER;
    }

    map_idx = g_atlas.free_list_head;
    if (map_idx != MID_ATLAS_NONE) {
        map = &g_atlas.maps[map_idx];
        slot = map->free_head;
        next_slot = rxce_get_entry_value(map->entries[slot]);
        map->entries[slot] = rxce_make_entry(context_tag, ENTRY_TYPE_VALID_CONTEXT);
        map->mids_in_use++;
        if (next_slot == 0x3FFFFFFFu) {
            map->free_head = MID_ATLAS_NONE;
            rxce_list_remove(&g_atlas.free_list_head, map_idx, 1u);
            if (g_atlas.number_of_levels > map->level) {
                rxce_list_add_sorted(&g_atlas.expansion_list_head, map_idx, 0u);
            }
        } else {
            map->free_head = next_slot;
        }
        mid = (slot << map->index_align) | map->base_mid;
        g_atlas.last_mid = mid;
        g_atlas.mids_in_use++;
        return STATUS_SUCCESS;
    }

    /* Try expansion list (matching midatlas.c expansion path) */
    map_idx = g_atlas.expansion_list_head;
    while (map_idx != MID_ATLAS_NONE) {
        uint32_t i;
        map = &g_atlas.maps[map_idx];
        for (i = 0u; i < map->max_mids; i++) {
            if (rxce_get_entry_type(map->entries[i]) != ENTRY_TYPE_MID_MAP) {
                break;
            }
        }
        if (i < map->max_mids) {
            uint32_t entries_in_map = g_atlas.max_mids - g_atlas.mids_in_use;
            uint32_t new_idx;
            RxceMidMap *new_map;

            if (entries_in_map > g_atlas.mid_quantum) {
                entries_in_map = g_atlas.mid_quantum;
            } else if (entries_in_map == 1u) {
                /* midatlas.c: MID_MAP design does not allow maps of length 1 */
                entries_in_map = 2u;
            }
            if (entries_in_map == 0u || g_atlas.map_count >= MID_ATLAS_MAX_MAPS) {
                return STATUS_INSUFFICIENT_RESOURCES;
            }

            new_idx = g_atlas.map_count++;
            new_map = &g_atlas.maps[new_idx];
            new_map->used = 1u;
            new_map->flags = MID_MAP_FLAGS_FREE_POOL;
            new_map->max_mids = entries_in_map;
            new_map->mids_in_use = 0u;
            new_map->base_mid = map->base_mid | (i << map->index_align);
            new_map->index_align = map->index_align + map->index_width;
            new_map->index_mask = (g_atlas.mid_quantum - 1u) << new_map->index_align;
            new_map->index_width = g_atlas.mid_quantum_field_width;
            new_map->level = map->level + 1u;
            new_map->next_free_map = MID_ATLAS_NONE;
            new_map->next_expand_map = MID_ATLAS_NONE;

            rxce_init_mid_map_free_list(new_idx);
            new_map->free_head = rxce_get_entry_value(new_map->entries[0]);
            new_map->entries[0] = map->entries[i];
            new_map->mids_in_use = 1u;

            map->entries[i] = rxce_make_entry(new_idx, ENTRY_TYPE_MID_MAP);
            rxce_list_add_sorted(&g_atlas.free_list_head, new_idx, 1u);

            slot = new_map->free_head;
            next_slot = rxce_get_entry_value(new_map->entries[slot]);
            new_map->entries[slot] = rxce_make_entry(context_tag, ENTRY_TYPE_VALID_CONTEXT);
            new_map->mids_in_use++;
            new_map->free_head = (next_slot == 0x3FFFFFFFu) ? MID_ATLAS_NONE : next_slot;
            if (new_map->free_head == MID_ATLAS_NONE) {
                rxce_list_remove(&g_atlas.free_list_head, new_idx, 1u);
            }

            mid = (slot << new_map->index_align) | new_map->base_mid;
            g_atlas.last_mid = mid;
            g_atlas.mids_in_use++;
            g_atlas.mids_allocated += (entries_in_map - 1u);
            return STATUS_SUCCESS;
        } else {
            uint32_t next_exp = map->next_expand_map;
            map->flags &= ~MID_MAP_FLAGS_CAN_BE_EXPANDED;
            rxce_list_remove(&g_atlas.expansion_list_head, map_idx, 0u);
            map_idx = next_exp;
        }
    }

    return STATUS_UNSUCCESSFUL;
}

WASM_EXPORT uint32_t rxce_mid_atlas_last_mid(void) {
    return g_atlas.last_mid;
}

/* RxMapMidToContext; returns context_tag or MID_ATLAS_NONE if unmapped */
WASM_EXPORT uint32_t rxce_mid_lookup(uint32_t mid) {
    uint32_t map_idx = g_atlas.root_map;
    uint32_t guard;

    if (!g_atlas.initialized) {
        return MID_ATLAS_NONE;
    }

    for (guard = 0u; guard < MID_ATLAS_MAX_MAPS; guard++) {
        RxceMidMap *map = &g_atlas.maps[map_idx];
        uint32_t index = (mid & map->index_mask) >> map->index_align;
        uint32_t entry;
        uint32_t entry_type;

        if (index >= map->max_mids) {
            return MID_ATLAS_NONE;
        }

        entry = map->entries[index];
        entry_type = rxce_get_entry_type(entry);
        if (entry_type == ENTRY_TYPE_VALID_CONTEXT) {
            return rxce_get_entry_value(entry);
        } else if (entry_type == ENTRY_TYPE_MID_MAP) {
            uint32_t child = rxce_get_entry_value(entry);
            if (child >= g_atlas.map_count) {
                return MID_ATLAS_NONE;
            }
            map_idx = child;
        } else {
            return MID_ATLAS_NONE;
        }
    }
    return MID_ATLAS_NONE;
}

/* RxReassociateMid */
WASM_EXPORT uint32_t rxce_mid_reassociate(uint32_t mid, uint32_t new_context_tag) {
    uint32_t map_idx = g_atlas.root_map;
    uint32_t guard;

    if (!g_atlas.initialized || new_context_tag > 0x3FFFFFFEu) {
        return STATUS_INVALID_PARAMETER;
    }

    for (guard = 0u; guard < MID_ATLAS_MAX_MAPS; guard++) {
        RxceMidMap *map = &g_atlas.maps[map_idx];
        uint32_t index = (mid & map->index_mask) >> map->index_align;
        uint32_t entry;
        uint32_t entry_type;

        if (index >= map->max_mids) {
            return STATUS_NOT_FOUND;
        }

        entry = map->entries[index];
        entry_type = rxce_get_entry_type(entry);
        if (entry_type == ENTRY_TYPE_VALID_CONTEXT) {
            map->entries[index] = rxce_make_entry(new_context_tag, ENTRY_TYPE_VALID_CONTEXT);
            return STATUS_SUCCESS;
        } else if (entry_type == ENTRY_TYPE_MID_MAP) {
            uint32_t child = rxce_get_entry_value(entry);
            if (child >= g_atlas.map_count) {
                return STATUS_NOT_FOUND;
            }
            map_idx = child;
        } else {
            return STATUS_NOT_FOUND;
        }
    }
    return STATUS_NOT_FOUND;
}

/* RxMapAndDissociateMidFromContext; returns previous context_tag or MID_ATLAS_NONE */
WASM_EXPORT uint32_t rxce_mid_dissociate(uint32_t mid) {
    uint32_t map_idx = g_atlas.root_map;
    uint32_t guard;

    if (!g_atlas.initialized) {
        return MID_ATLAS_NONE;
    }

    for (guard = 0u; guard < MID_ATLAS_MAX_MAPS; guard++) {
        RxceMidMap *map = &g_atlas.maps[map_idx];
        uint32_t index = (mid & map->index_mask) >> map->index_align;
        uint32_t entry;
        uint32_t entry_type;

        if (index >= map->max_mids) {
            return MID_ATLAS_NONE;
        }

        entry = map->entries[index];
        entry_type = rxce_get_entry_type(entry);
        if (entry_type == ENTRY_TYPE_VALID_CONTEXT) {
            uint32_t prev_ctx = rxce_get_entry_value(entry);
            uint32_t prev_head = map->free_head;

            map->mids_in_use--;
            if (prev_head == MID_ATLAS_NONE) {
                rxce_list_remove(&g_atlas.expansion_list_head, map_idx, 0u);
                rxce_list_add_sorted(&g_atlas.free_list_head, map_idx, 1u);
                map->entries[index] = rxce_make_entry(0x3FFFFFFFu, ENTRY_TYPE_FREE_MID_LIST);
            } else {
                map->entries[index] = rxce_make_entry(prev_head, ENTRY_TYPE_FREE_MID_LIST);
            }
            map->free_head = index;
            g_atlas.mids_in_use--;
            return prev_ctx;
        } else if (entry_type == ENTRY_TYPE_MID_MAP) {
            uint32_t child = rxce_get_entry_value(entry);
            if (child >= g_atlas.map_count) {
                return MID_ATLAS_NONE;
            }
            map_idx = child;
        } else {
            return MID_ATLAS_NONE;
        }
    }
    return MID_ATLAS_NONE;
}

WASM_EXPORT uint32_t rxce_mid_atlas_in_use(void) {
    return g_atlas.mids_in_use;
}

WASM_EXPORT uint32_t rxce_mid_atlas_allocated(void) {
    return g_atlas.mids_allocated;
}

WASM_EXPORT uint32_t rxce_mid_atlas_levels(void) {
    return g_atlas.number_of_levels;
}

WASM_EXPORT uint32_t rxce_mid_atlas_map_count(void) {
    return g_atlas.map_count;
}

/* =========================================================================
 * 2. FCB Hash Table (base/fs/rdr2/rxce/fcbtable.c, inc/fcbtable.h)
 * ========================================================================= */

typedef struct {
    uint32_t used;
    uint32_t node_type_code;
    uint32_t hash_value;
    uint32_t fcb_id;
    uint32_t path_len;
    uint32_t lookups;
    uint32_t next_in_bucket; /* entry index or RXCE_FCB_NONE */
    uint16_t path[RXCE_FCB_MAX_PATH_CHARS];
} RxceFcbEntry;

typedef struct {
    uint32_t node_type_code;
    uint32_t version;
    uint32_t case_insensitive;
    uint32_t num_buckets;
    uint32_t lookups;
    uint32_t failed_lookups;
    uint32_t compares;
    uint32_t null_entry; /* entry index or RXCE_FCB_NONE */
    uint32_t buckets[RX_FCB_TABLE_NUMBER_OF_HASH_BUCKETS];
    RxceFcbEntry entries[RXCE_FCB_MAX_ENTRIES];
} RxceFcbTable;

static RxceFcbTable g_fcb_table;
static uint16_t g_scratch_path[RXCE_FCB_MAX_PATH_CHARS];
static uint32_t g_scratch_len;

/* Exact RxTableComputePathHashValue probe schedule from fcbtable.c */
static uint32_t rxce_compute_path_hash(const uint16_t *buf, uint32_t length) {
    uint32_t hash_value = 0u;
    int probe[8];
    uint32_t i;
    int len = (int)length;

    probe[0] = 1;
    probe[1] = len - 1;
    probe[2] = len - 2;
    probe[3] = len - 3;
    probe[4] = len - 4;
    probe[5] = len >> 2;
    probe[6] = (2 * len) >> 2;
    probe[7] = (3 * len) >> 2;

    for (i = 0u; i < 8u; i++) {
        int j = probe[i];
        if (j < 0 || j >= len) {
            continue;
        }
        hash_value = (hash_value << 3) + (uint32_t)rxce_upcase_char(buf[j]);
    }
    return hash_value;
}

static uint32_t rxce_paths_equal(const uint16_t *a, uint32_t len_a,
                                 const uint16_t *b, uint32_t len_b,
                                 uint32_t case_insensitive) {
    uint32_t i;
    if (len_a != len_b) {
        return 0u;
    }
    for (i = 0u; i < len_a; i++) {
        uint16_t ca = a[i];
        uint16_t cb = b[i];
        if (case_insensitive) {
            ca = rxce_upcase_char(ca);
            cb = rxce_upcase_char(cb);
        }
        if (ca != cb) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT void rxce_scratch_clear(void) {
    rxce_zero_u8((uint8_t *)g_scratch_path, (uint32_t)sizeof(g_scratch_path));
    g_scratch_len = 0u;
}

WASM_EXPORT uint32_t rxce_scratch_push_char(uint32_t ch) {
    if (g_scratch_len >= RXCE_FCB_MAX_PATH_CHARS) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    g_scratch_path[g_scratch_len++] = (uint16_t)(ch & 0xFFFFu);
    return g_scratch_len;
}

WASM_EXPORT uint32_t rxce_scratch_hash(void) {
    return rxce_compute_path_hash(g_scratch_path, g_scratch_len);
}

/* RxInitializeFcbTable */
WASM_EXPORT void rxce_fcb_table_init(uint8_t case_insensitive) {
    uint32_t i;

    rxce_zero_u32((uint32_t *)&g_fcb_table, (uint32_t)(sizeof(g_fcb_table) / sizeof(uint32_t)));
    g_fcb_table.node_type_code = RDBSS_NTC_FCB_TABLE;
    g_fcb_table.version = 0u;
    g_fcb_table.case_insensitive = case_insensitive ? 1u : 0u;
    g_fcb_table.num_buckets = RX_FCB_TABLE_NUMBER_OF_HASH_BUCKETS;
    g_fcb_table.null_entry = RXCE_FCB_NONE;

    for (i = 0u; i < RX_FCB_TABLE_NUMBER_OF_HASH_BUCKETS; i++) {
        g_fcb_table.buckets[i] = RXCE_FCB_NONE;
    }
    for (i = 0u; i < RXCE_FCB_MAX_ENTRIES; i++) {
        g_fcb_table.entries[i].next_in_bucket = RXCE_FCB_NONE;
    }
}

/* RxFcbTableInsertFcb using g_scratch_path */
WASM_EXPORT uint32_t rxce_fcb_table_insert(uint32_t fcb_id) {
    uint32_t slot = RXCE_FCB_NONE;
    uint32_t i;
    RxceFcbEntry *e;

    if (g_fcb_table.node_type_code != RDBSS_NTC_FCB_TABLE) {
        return STATUS_INVALID_PARAMETER;
    }

    for (i = 0u; i < RXCE_FCB_MAX_ENTRIES; i++) {
        if (!g_fcb_table.entries[i].used) {
            slot = i;
            break;
        }
    }
    if (slot == RXCE_FCB_NONE) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    e = &g_fcb_table.entries[slot];
    e->used = 1u;
    e->node_type_code = RDBSS_NTC_FCB_TABLE_ENTRY;
    e->fcb_id = fcb_id;
    e->path_len = g_scratch_len;
    e->lookups = 0u;
    e->hash_value = rxce_compute_path_hash(g_scratch_path, g_scratch_len);
    for (i = 0u; i < g_scratch_len; i++) {
        e->path[i] = g_scratch_path[i];
    }

    if (g_scratch_len > 0u) {
        uint32_t bucket = e->hash_value % g_fcb_table.num_buckets;
        e->next_in_bucket = g_fcb_table.buckets[bucket];
        g_fcb_table.buckets[bucket] = slot;
    } else {
        e->next_in_bucket = RXCE_FCB_NONE;
        g_fcb_table.null_entry = slot;
    }

    g_fcb_table.version++;
    return STATUS_SUCCESS;
}

/* RxFcbTableLookupFcb using g_scratch_path; returns fcb_id or RXCE_FCB_NONE */
WASM_EXPORT uint32_t rxce_fcb_table_lookup(void) {
    uint32_t found = RXCE_FCB_NONE;

    if (g_fcb_table.node_type_code != RDBSS_NTC_FCB_TABLE) {
        return RXCE_FCB_NONE;
    }

    if (g_scratch_len == 0u) {
        found = g_fcb_table.null_entry;
    } else {
        uint32_t hash = rxce_compute_path_hash(g_scratch_path, g_scratch_len);
        uint32_t bucket = hash % g_fcb_table.num_buckets;
        uint32_t cur = g_fcb_table.buckets[bucket];

        while (cur != RXCE_FCB_NONE) {
            RxceFcbEntry *e = &g_fcb_table.entries[cur];
            g_fcb_table.compares++;
            if (e->hash_value == hash &&
                rxce_paths_equal(g_scratch_path, g_scratch_len,
                                 e->path, e->path_len,
                                 g_fcb_table.case_insensitive)) {
                found = cur;
                break;
            }
            cur = e->next_in_bucket;
        }
    }

    g_fcb_table.lookups++;
    if (found == RXCE_FCB_NONE) {
        g_fcb_table.failed_lookups++;
        return RXCE_FCB_NONE;
    }
    g_fcb_table.entries[found].lookups++;
    return g_fcb_table.entries[found].fcb_id;
}

/* RxFcbTableRemoveFcb by fcb_id */
WASM_EXPORT uint32_t rxce_fcb_table_remove(uint32_t fcb_id) {
    uint32_t i;

    if (g_fcb_table.node_type_code != RDBSS_NTC_FCB_TABLE) {
        return STATUS_INVALID_PARAMETER;
    }

    if (g_fcb_table.null_entry != RXCE_FCB_NONE &&
        g_fcb_table.entries[g_fcb_table.null_entry].fcb_id == fcb_id) {
        uint32_t slot = g_fcb_table.null_entry;
        g_fcb_table.entries[slot].used = 0u;
        g_fcb_table.entries[slot].next_in_bucket = RXCE_FCB_NONE;
        g_fcb_table.null_entry = RXCE_FCB_NONE;
        g_fcb_table.version++;
        return STATUS_SUCCESS;
    }

    for (i = 0u; i < g_fcb_table.num_buckets; i++) {
        uint32_t cur = g_fcb_table.buckets[i];
        uint32_t prev = RXCE_FCB_NONE;
        while (cur != RXCE_FCB_NONE) {
            RxceFcbEntry *e = &g_fcb_table.entries[cur];
            if (e->fcb_id == fcb_id) {
                if (prev == RXCE_FCB_NONE) {
                    g_fcb_table.buckets[i] = e->next_in_bucket;
                } else {
                    g_fcb_table.entries[prev].next_in_bucket = e->next_in_bucket;
                }
                e->used = 0u;
                e->next_in_bucket = RXCE_FCB_NONE;
                g_fcb_table.version++;
                return STATUS_SUCCESS;
            }
            prev = cur;
            cur = e->next_in_bucket;
        }
    }
    return STATUS_NOT_FOUND;
}

WASM_EXPORT uint32_t rxce_fcb_table_version(void) {
    return g_fcb_table.version;
}

WASM_EXPORT uint32_t rxce_fcb_table_lookups(void) {
    return g_fcb_table.lookups;
}

WASM_EXPORT uint32_t rxce_fcb_table_failed_lookups(void) {
    return g_fcb_table.failed_lookups;
}

WASM_EXPORT uint32_t rxce_fcb_table_compares(void) {
    return g_fcb_table.compares;
}

/* =========================================================================
 * 3. Buffering Manager (base/fs/rdr2/rxce/buffring.c, inc/buffring.h)
 * ========================================================================= */

typedef struct {
    uint32_t queue;        /* RXCE_BUFQ_* */
    uint32_t flags;        /* RX_REQUEST_PREPARED_FOR_HANDLING etc. */
    uint32_t srv_open_key; /* 0 and 0xffffffff are invalid per buffring.h */
    uint32_t mrx_context;
} RxceBufRequest;

typedef struct {
    uint32_t dispatcher_active;
    uint32_t nowait_handler_active;
    uint32_t last_chance_handler_active;
    uint32_t cumulative_requests;
    uint32_t unhandled_requests;
    uint32_t undispatched_requests;
    uint32_t outstanding_opens;
    uint32_t purged_requests;
    uint32_t completed_requests;
    RxceBufRequest requests[RXCE_BUF_MAX_REQUESTS];
} RxceBufferingManager;

static RxceBufferingManager g_bufmgr;

WASM_EXPORT void rxce_bufmgr_init(void) {
    rxce_zero_u32((uint32_t *)&g_bufmgr, (uint32_t)(sizeof(g_bufmgr) / sizeof(uint32_t)));
}

/* buffring.h: 0 and 0xffffffff are not valid keys for SRV_OPEN */
WASM_EXPORT uint32_t rxce_bufmgr_is_valid_key(uint32_t srv_open_key) {
    if (srv_open_key == RX_INVALID_SRVOPEN_KEY_ZERO ||
        srv_open_key == RX_INVALID_SRVOPEN_KEY_MAX) {
        return 0u;
    }
    return 1u;
}

/* RxRegisterChangeBufferingStateRequest */
WASM_EXPORT uint32_t rxce_bufmgr_register(uint32_t srv_open_key, uint32_t mrx_context,
                                          uint8_t srv_open_known) {
    uint32_t i;

    if (!rxce_bufmgr_is_valid_key(srv_open_key)) {
        return STATUS_INVALID_PARAMETER;
    }

    for (i = 0u; i < RXCE_BUF_MAX_REQUESTS; i++) {
        if (g_bufmgr.requests[i].queue == RXCE_BUFQ_FREE) {
            RxceBufRequest *r = &g_bufmgr.requests[i];
            r->srv_open_key = srv_open_key;
            r->mrx_context = mrx_context;
            g_bufmgr.cumulative_requests++;
            if (srv_open_known) {
                r->queue = RXCE_BUFQ_HANDLER;
                r->flags = RX_REQUEST_PREPARED_FOR_HANDLING;
                g_bufmgr.unhandled_requests++;
                g_bufmgr.nowait_handler_active = 1u;
            } else {
                r->queue = RXCE_BUFQ_DISPATCHER;
                r->flags = 0u;
                g_bufmgr.undispatched_requests++;
                g_bufmgr.dispatcher_active = 1u;
            }
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

/* Promote matching dispatcher entries to handler list */
WASM_EXPORT uint32_t rxce_bufmgr_dispatch(uint32_t srv_open_key) {
    uint32_t i;
    uint32_t moved = 0u;

    for (i = 0u; i < RXCE_BUF_MAX_REQUESTS; i++) {
        RxceBufRequest *r = &g_bufmgr.requests[i];
        if (r->queue == RXCE_BUFQ_DISPATCHER && r->srv_open_key == srv_open_key) {
            r->queue = RXCE_BUFQ_HANDLER;
            r->flags |= RX_REQUEST_PREPARED_FOR_HANDLING;
            if (g_bufmgr.undispatched_requests > 0u) {
                g_bufmgr.undispatched_requests--;
            }
            g_bufmgr.unhandled_requests++;
            g_bufmgr.nowait_handler_active = 1u;
            moved++;
        }
    }
    if (g_bufmgr.undispatched_requests == 0u) {
        g_bufmgr.dispatcher_active = 0u;
    }
    return moved;
}

/* Process handler list: if fcb_exclusive is 0, defer to LastChanceHandlerList */
WASM_EXPORT uint32_t rxce_bufmgr_process_handler(uint8_t fcb_exclusive) {
    uint32_t i;
    uint32_t handled = 0u;

    for (i = 0u; i < RXCE_BUF_MAX_REQUESTS; i++) {
        RxceBufRequest *r = &g_bufmgr.requests[i];
        if (r->queue == RXCE_BUFQ_HANDLER) {
            if (fcb_exclusive) {
                r->queue = RXCE_BUFQ_FREE;
                r->flags = 0u;
                if (g_bufmgr.unhandled_requests > 0u) {
                    g_bufmgr.unhandled_requests--;
                }
                g_bufmgr.completed_requests++;
                handled++;
            } else {
                r->queue = RXCE_BUFQ_LAST_CHANCE;
                g_bufmgr.last_chance_handler_active = 1u;
            }
        }
    }
    if (fcb_exclusive && g_bufmgr.unhandled_requests == 0u) {
        g_bufmgr.nowait_handler_active = 0u;
    }
    return handled;
}

/* RxPurgeChangeBufferingStateRequestsForSrvOpen */
WASM_EXPORT uint32_t rxce_bufmgr_purge_key(uint32_t srv_open_key) {
    uint32_t i;
    uint32_t purged = 0u;

    for (i = 0u; i < RXCE_BUF_MAX_REQUESTS; i++) {
        RxceBufRequest *r = &g_bufmgr.requests[i];
        if (r->queue != RXCE_BUFQ_FREE && r->srv_open_key == srv_open_key) {
            if (r->queue == RXCE_BUFQ_DISPATCHER && g_bufmgr.undispatched_requests > 0u) {
                g_bufmgr.undispatched_requests--;
            } else if ((r->queue == RXCE_BUFQ_HANDLER || r->queue == RXCE_BUFQ_LAST_CHANCE) &&
                       g_bufmgr.unhandled_requests > 0u) {
                g_bufmgr.unhandled_requests--;
            }
            r->queue = RXCE_BUFQ_FREE;
            r->flags = 0u;
            g_bufmgr.purged_requests++;
            purged++;
        }
    }
    if (g_bufmgr.undispatched_requests == 0u) {
        g_bufmgr.dispatcher_active = 0u;
    }
    if (g_bufmgr.unhandled_requests == 0u) {
        g_bufmgr.nowait_handler_active = 0u;
        g_bufmgr.last_chance_handler_active = 0u;
    }
    return purged;
}

WASM_EXPORT uint32_t rxce_bufmgr_stats_cumulative(void) {
    return g_bufmgr.cumulative_requests;
}

WASM_EXPORT uint32_t rxce_bufmgr_stats_undispatched(void) {
    return g_bufmgr.undispatched_requests;
}

WASM_EXPORT uint32_t rxce_bufmgr_stats_unhandled(void) {
    return g_bufmgr.unhandled_requests;
}

WASM_EXPORT uint32_t rxce_bufmgr_stats_completed(void) {
    return g_bufmgr.completed_requests;
}

WASM_EXPORT uint32_t rxce_bufmgr_stats_purged(void) {
    return g_bufmgr.purged_requests;
}

/* Compute next FCB_STATE after a buffering state change (fcb.h, mrxfcb.h, mrx.h) */
WASM_EXPORT uint32_t rxce_fcb_buffering_mask(void) {
    return FCB_STATE_BUFFERING_STATE_MASK;
}

WASM_EXPORT uint32_t rxce_fcb_apply_buffering_state(uint32_t fcb_state,
                                                    uint32_t new_buffering_flags,
                                                    uint32_t command_flags) {
    uint32_t next = fcb_state & ~FCB_STATE_BUFFERING_STATE_MASK;

    if (command_flags & MINIRDR_BUFSTATE_COMMAND_FORCEPURGE) {
        next &= ~(FCB_STATE_BUFFERING_STATE_CHANGE_PENDING | FCB_STATE_BUFFERSTATE_CHANGING);
        return next;
    }
    if (fcb_state & FCB_STATE_DISABLE_LOCAL_BUFFERING) {
        return next;
    }
    next |= (new_buffering_flags & FCB_STATE_BUFFERING_STATE_MASK);
    next &= ~FCB_STATE_BUFFERING_STATE_CHANGE_PENDING;
    return next;
}

/* Export key NT 5.1 constants for verification */
WASM_EXPORT uint32_t rxce_get_pooltag(void) {
    return RXCE_MIDATLAS_POOLTAG;
}

WASM_EXPORT uint32_t rxce_get_fcb_table_ntc(void) {
    return RDBSS_NTC_FCB_TABLE;
}

WASM_EXPORT uint32_t rxce_get_fcb_bucket_count(void) {
    return RX_FCB_TABLE_NUMBER_OF_HASH_BUCKETS;
}

WASM_EXPORT uint32_t rxce_get_srvopen_purged_flag(void) {
    return SRVOPEN_FLAG_BUFFERING_STATE_CHANGE_REQUESTS_PURGED;
}
