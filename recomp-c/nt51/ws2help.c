/*
 * Standalone freestanding C -> WASM port of NT 5.1 Winsock 2.2 Helper library
 * (ws2help.dll) handle context table, hash/prime expansion, RW-lock counters,
 * and APC helper handle tracking.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   net/sockets/winsock2/ws2help/ws2help/nt/newctx.h
 *   net/sockets/winsock2/ws2help/ws2help/nt/newctx.c
 *   net/sockets/winsock2/ws2help/ws2help/context.c
 *   net/sockets/winsock2/ws2help/ws2help/nt/apc.c
 *   net/sockets/winsock2/ws2help/ws2help/nt/ws2help.def
 *
 * Freestanding WASM ABI rules:
 *   - uint32_t exported parameters and return values only (no signext i8)
 *   - static state pools only (well within 64 KiB wasm stack)
 *   - explicit loops for zeroing/copying (no memcpy/memset imports)
 *   - 32-bit integer arithmetic only (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define WS2H_EXPORT __attribute__((used, visibility("default")))
#else
#define WS2H_EXPORT
#endif

/* --- Win32 / Winsock error codes returned by newctx.c / context.c / apc.c --- */
#define WS2H_ERROR_SUCCESS            0u
#define WS2H_ERROR_NOT_ENOUGH_MEMORY  8u
#define WS2H_ERROR_DEV_NOT_EXIST      55u
#define WS2H_ERROR_FILE_EXISTS        80u
#define WS2H_ERROR_INVALID_PARAMETER  87u

/* --- Constants from nt/newctx.c --- */
#define WS2H_MIN_HANDLE_BUCKETS_WKS   0x8u    /* 8 */
#define WS2H_MAX_HANDLE_BUCKETS_WKS   0x20u   /* 32 */
#define WS2H_MIN_HANDLE_BUCKETS_SRV   0x20u   /* 32 */
#define WS2H_MAX_HANDLE_BUCKETS_SRV   0x100u  /* 256 */

#define WS2H_DEF_SPIN_COUNT           2000u
#define WS2H_MAX_SPIN_COUNT           8000u

/* NT_PRODUCT_TYPE values from ntdef.h / newctx.c */
#define WS2H_PRODUCT_WIN_NT           1u
#define WS2H_PRODUCT_LANMAN_NT        2u
#define WS2H_PRODUCT_SERVER           3u

/* --- Constants from context.c --- */
#define WS2H_INITIAL_ARRAY_ENTRIES    256u
#define WS2H_ARRAY_GROWTH_DELTA       256u
#define WS2H_CONTEXT_FLAG_SERIALIZE   0x00000001u

/* --- Constants from nt/apc.c --- */
#define WS2H_FAKE_HELPER_HANDLE       0x4D4B4320u /* 'MKC ' */

/* --- Static pool limits for freestanding WASM --- */
#define WS2H_MAX_TABLES               4u
#define WS2H_MAX_SUBTABLES            32u    /* MAX_HANDLE_BUCKETS_WKS */
#define WS2H_MAX_PRIME_BUCKETS        257u   /* First 4 SockPrimes: 31, 61, 127, 257 */
#define WS2H_MAX_CONTEXTS             512u
#define WS2H_PRIME_COUNT              14u

/*
 * SockPrimes[] from net/sockets/winsock2/ws2help/ws2help/nt/newctx.c.
 * Sentinel 0xFFFFFFFF indicates end of table.
 */
static const uint32_t g_sock_primes[WS2H_PRIME_COUNT + 1u] = {
    31u, 61u, 127u, 257u, 521u, 1031u, 2053u, 4099u, 8191u,
    16381u, 32749u, 65537u, 131071u, 261983u,
    0xFFFFFFFFu
};

/*
 * Handle context record matching WSHANDLE_CONTEXT semantics:
 *   Handle   - WinNT object / socket handle
 *   RefCount - reference count incremented by WahReferenceContextByHandle
 */
typedef struct {
    uint32_t in_use;
    uint32_t table_id;     /* 1-based table handle, 0 if uninserted */
    uint32_t handle;
    uint32_t ref_count;
    uint32_t context_val;
} ws2h_context_t;

/*
 * Per-subtable lookup state modeled after CTX_LOOKUP_TABLE (nt/newctx.h).
 * Tracks _RW_LOCK_ counters and _PERF_DEBUG_ writer wait statistics.
 */
typedef struct {
    uint32_t num_buckets;         /* 0 if empty, else prime in SockPrimes[] */
    uint32_t entry_count;         /* active contexts in this subtable */
    uint32_t expansions;          /* number of hash table growths/rehashes */
    uint32_t collisions;          /* number of insert collisions triggering expansion */
    uint32_t enter_counter;       /* _RW_LOCK_ EnterCounter */
    uint32_t exit_counter[2];     /* _RW_LOCK_ ExitCounter[2] */
    uint32_t spin_count;          /* _RW_LOCK_ SpinCount */
    uint32_t expansion_in_prog;   /* _RW_LOCK_ ExpansionInProgress */
    uint32_t writer_waits;        /* _PERF_DEBUG_ WriterWaits */
    uint32_t failed_spins;        /* _PERF_DEBUG_ FailedSpins */
    uint32_t failed_switches;     /* _PERF_DEBUG_ FailedSwitches */
    uint32_t completed_waits;     /* _PERF_DEBUG_ CompletedWaits */
    uint32_t buckets[WS2H_MAX_PRIME_BUCKETS]; /* 1-based ctx index, 0 = empty */
} ws2h_lookup_table_t;

/*
 * Handle context table modeled after struct _CONTEXT_TABLE (nt/newctx.h).
 */
typedef struct {
    uint32_t in_use;
    uint32_t handle_to_index_mask;
    uint32_t num_subtables;
    uint32_t total_entries;
    uint32_t total_inserts;
    uint32_t total_replacements;
    uint32_t total_lookups;
    uint32_t total_lookup_hits;
    uint32_t total_removes;
    uint32_t total_expansions;
    uint32_t total_collisions;
    uint32_t flags;
    ws2h_lookup_table_t subtables[WS2H_MAX_SUBTABLES];
} ws2h_table_t;

/* Global state matching NewCtxInit globals in nt/newctx.c */
static uint32_t g_spin_count = 0u;
static uint32_t g_handle_to_index_mask = WS2H_MIN_HANDLE_BUCKETS_WKS - 1u;
static uint32_t g_num_lookup_tables = WS2H_MIN_HANDLE_BUCKETS_WKS;
static uint32_t g_product_type = WS2H_PRODUCT_WIN_NT;
static uint32_t g_num_processors = 1u;
static uint32_t g_apc_open_count = 0u;
static uint32_t g_initialized = 0u;

/* Static pools in .bss */
static ws2h_table_t g_tables[WS2H_MAX_TABLES];
static ws2h_context_t g_contexts[WS2H_MAX_CONTEXTS];
static uint32_t g_scratch_buckets[WS2H_MAX_PRIME_BUCKETS];

/* Explicit zeroing helper to avoid emitting libc memset imports. */
static void zero_u32(uint32_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

/* Next prime strictly greater than current from SockPrimes[] (nt/newctx.c). */
static uint32_t next_prime_internal(uint32_t current) {
    uint32_t i;
    for (i = 0u; i < WS2H_PRIME_COUNT; i++) {
        if (current < g_sock_primes[i]) {
            return g_sock_primes[i];
        }
    }
    /* Past end of table: double size (nt/newctx.c TryAgain path). */
    return current << 1u;
}

/* TABLE_FROM_HANDLE(_h, _tbls) macro from nt/newctx.c. */
static uint32_t table_index_for_handle(uint32_t handle, uint32_t mask) {
    return (handle >> 2u) & mask;
}

/* HASH_BUCKET_FROM_HANDLE(_h, _hash) macro from nt/newctx.c. */
static uint32_t bucket_index_for_handle(uint32_t handle, uint32_t num_buckets) {
    return handle % num_buckets;
}

/* Validate 1-based table ID and return pointer, or 0. */
static ws2h_table_t *get_table(uint32_t table_id) {
    ws2h_table_t *tbl;
    if (table_id == 0u || table_id > WS2H_MAX_TABLES) {
        return 0;
    }
    tbl = &g_tables[table_id - 1u];
    return tbl->in_use ? tbl : 0;
}

/* Validate 1-based context ID and return pointer, or 0. */
static ws2h_context_t *get_context(uint32_t ctx_id) {
    ws2h_context_t *ctx;
    if (ctx_id == 0u || ctx_id > WS2H_MAX_CONTEXTS) {
        return 0;
    }
    ctx = &g_contexts[ctx_id - 1u];
    return ctx->in_use ? ctx : 0;
}

/* Clamp lookup table count as implemented in NewCtxInit (nt/newctx.c). */
static uint32_t compute_num_lookup_tables(uint32_t product_type, uint32_t requested) {
    uint32_t bit_mask = WS2H_MAX_HANDLE_BUCKETS_SRV;
    uint32_t num_tables;

    while (bit_mask != 0u && (bit_mask & requested) == 0u) {
        bit_mask >>= 1u;
    }
    num_tables = bit_mask;

    if (product_type == WS2H_PRODUCT_WIN_NT) {
        if (num_tables > WS2H_MAX_HANDLE_BUCKETS_WKS) {
            num_tables = WS2H_MAX_HANDLE_BUCKETS_WKS;
        } else if (num_tables < WS2H_MIN_HANDLE_BUCKETS_WKS) {
            num_tables = WS2H_MIN_HANDLE_BUCKETS_WKS;
        }
    } else {
        if (num_tables > WS2H_MAX_HANDLE_BUCKETS_SRV) {
            num_tables = WS2H_MAX_HANDLE_BUCKETS_SRV;
        } else if (num_tables < WS2H_MIN_HANDLE_BUCKETS_SRV) {
            num_tables = WS2H_MIN_HANDLE_BUCKETS_SRV;
        }
    }
    return num_tables;
}

/* Initialize a single lookup subtable (WahCreateHandleContextTable loop). */
static void init_subtable(ws2h_lookup_table_t *sub, uint32_t spin_count) {
    sub->num_buckets = 0u;
    sub->entry_count = 0u;
    sub->expansions = 0u;
    sub->collisions = 0u;
    sub->enter_counter = 0u;
    sub->exit_counter[0] = 1u;
    sub->exit_counter[1] = 0u;
    sub->spin_count = spin_count;
    sub->expansion_in_prog = 0u;
    sub->writer_waits = 0u;
    sub->failed_spins = 0u;
    sub->failed_switches = 0u;
    sub->completed_waits = 0u;
    zero_u32(sub->buckets, WS2H_MAX_PRIME_BUCKETS);
}

/* Clear all state and re-initialize globals. */
WS2H_EXPORT uint32_t ws2help_reset(void) {
    uint32_t i;
    for (i = 0u; i < WS2H_MAX_TABLES; i++) {
        g_tables[i].in_use = 0u;
        g_tables[i].handle_to_index_mask = 0u;
        g_tables[i].num_subtables = 0u;
        g_tables[i].total_entries = 0u;
        g_tables[i].total_inserts = 0u;
        g_tables[i].total_replacements = 0u;
        g_tables[i].total_lookups = 0u;
        g_tables[i].total_lookup_hits = 0u;
        g_tables[i].total_removes = 0u;
        g_tables[i].total_expansions = 0u;
        g_tables[i].total_collisions = 0u;
        g_tables[i].flags = 0u;
    }
    for (i = 0u; i < WS2H_MAX_CONTEXTS; i++) {
        g_contexts[i].in_use = 0u;
        g_contexts[i].table_id = 0u;
        g_contexts[i].handle = 0u;
        g_contexts[i].ref_count = 0u;
        g_contexts[i].context_val = 0u;
    }
    zero_u32(g_scratch_buckets, WS2H_MAX_PRIME_BUCKETS);
    g_spin_count = 0u;
    g_num_lookup_tables = WS2H_MIN_HANDLE_BUCKETS_WKS;
    g_handle_to_index_mask = WS2H_MIN_HANDLE_BUCKETS_WKS - 1u;
    g_product_type = WS2H_PRODUCT_WIN_NT;
    g_num_processors = 1u;
    g_apc_open_count = 0u;
    g_initialized = 0u;
    return WS2H_ERROR_SUCCESS;
}

/*
 * NewCtxInit equivalent (net/sockets/winsock2/ws2help/ws2help/nt/newctx.c).
 * product_type: 1 = NtProductWinNt (WKS), else server (SRV).
 * num_processors: spin count defaults to DEF_SPIN_COUNT (2000) only if > 1.
 * requested_buckets: registry Ws2_32NumHandleBuckets (0 uses platform default).
 * requested_spin: registry Ws2_32SpinCount (clamped to MAX_SPIN_COUNT = 8000).
 * Returns computed gHandleToIndexMask.
 */
WS2H_EXPORT uint32_t ws2help_new_ctx_init(
    uint32_t product_type,
    uint32_t num_processors,
    uint32_t requested_buckets,
    uint32_t requested_spin
) {
    uint32_t num_tables;
    uint32_t spin = 0u;

    g_product_type = product_type;
    g_num_processors = (num_processors == 0u) ? 1u : num_processors;

    if (g_num_processors > 1u) {
        spin = (requested_spin != 0u) ? requested_spin : WS2H_DEF_SPIN_COUNT;
        if (spin > WS2H_MAX_SPIN_COUNT) {
            spin = WS2H_MAX_SPIN_COUNT;
        }
    }
    g_spin_count = spin;

    if (requested_buckets == 0u) {
        requested_buckets = (product_type == WS2H_PRODUCT_WIN_NT)
            ? WS2H_MIN_HANDLE_BUCKETS_WKS
            : WS2H_MIN_HANDLE_BUCKETS_SRV;
    }

    num_tables = compute_num_lookup_tables(product_type, requested_buckets);
    g_num_lookup_tables = num_tables;
    g_handle_to_index_mask = num_tables - 1u;
    g_initialized = 1u;
    return g_handle_to_index_mask;
}

WS2H_EXPORT uint32_t ws2help_get_handle_index_mask(void) {
    return g_handle_to_index_mask;
}

WS2H_EXPORT uint32_t ws2help_get_spin_count(void) {
    return g_spin_count;
}

WS2H_EXPORT uint32_t ws2help_get_num_lookup_tables(void) {
    return g_num_lookup_tables;
}

/* Query entry from SockPrimes[] by index (0..14). */
WS2H_EXPORT uint32_t ws2help_get_prime(uint32_t index) {
    if (index > WS2H_PRIME_COUNT) {
        return 0xFFFFFFFFu;
    }
    return g_sock_primes[index];
}

/* Exported next-prime selector matching nt/newctx.c TryAgain loop. */
WS2H_EXPORT uint32_t ws2help_next_prime(uint32_t current) {
    return next_prime_internal(current);
}

/* Exported TABLE_FROM_HANDLE index computation (handle >> 2) & mask. */
WS2H_EXPORT uint32_t ws2help_hash_subtable(uint32_t handle, uint32_t mask) {
    return table_index_for_handle(handle, mask);
}

/* Exported HASH_BUCKET_FROM_HANDLE computation (handle % num_buckets). */
WS2H_EXPORT uint32_t ws2help_hash_bucket(uint32_t handle, uint32_t num_buckets) {
    if (num_buckets == 0u) {
        return 0u;
    }
    return bucket_index_for_handle(handle, num_buckets);
}

/* SOCKET_TO_KEY(s) from context.c: ((DWORD)(s) >> 2). */
WS2H_EXPORT uint32_t ws2help_socket_to_key(uint32_t socket_handle) {
    return socket_handle >> 2u;
}

/*
 * Legacy lookup array growth calculation from context.c WahSetContext:
 *   newSize = curSize + ARRAY_GROWTH_DELTA * (((key - curSize) / ARRAY_GROWTH_DELTA) + 1)
 */
WS2H_EXPORT uint32_t ws2help_calc_array_growth(uint32_t cur_size, uint32_t key) {
    uint32_t base = (cur_size == 0u) ? WS2H_INITIAL_ARRAY_ENTRIES : cur_size;
    if (key < base) {
        return base;
    }
    return base + WS2H_ARRAY_GROWTH_DELTA *
        (((key - base) / WS2H_ARRAY_GROWTH_DELTA) + 1u);
}

/*
 * WahOpenApcHelper / WahCloseApcHelper (nt/apc.c).
 * Returns FAKE_HELPER_HANDLE ('MKC ' = 0x4D4B4320).
 */
WS2H_EXPORT uint32_t ws2help_open_apc_helper(void) {
    g_apc_open_count++;
    return WS2H_FAKE_HELPER_HANDLE;
}

WS2H_EXPORT uint32_t ws2help_close_apc_helper(uint32_t helper_handle) {
    if (helper_handle != WS2H_FAKE_HELPER_HANDLE) {
        return WS2H_ERROR_INVALID_PARAMETER;
    }
    if (g_apc_open_count > 0u) {
        g_apc_open_count--;
    }
    return WS2H_ERROR_SUCCESS;
}

WS2H_EXPORT uint32_t ws2help_get_apc_open_count(void) {
    return g_apc_open_count;
}

/*
 * Allocate a WSHANDLE_CONTEXT record from the static pool.
 * Initializes RefCount = 1 (caller reference).
 * Returns 1-based context ID, or 0 if pool exhausted.
 */
WS2H_EXPORT uint32_t ws2help_alloc_context(uint32_t handle, uint32_t context_val) {
    uint32_t i;
    for (i = 0u; i < WS2H_MAX_CONTEXTS; i++) {
        if (!g_contexts[i].in_use) {
            g_contexts[i].in_use = 1u;
            g_contexts[i].table_id = 0u;
            g_contexts[i].handle = handle;
            g_contexts[i].ref_count = 1u;
            g_contexts[i].context_val = context_val;
            return i + 1u;
        }
    }
    return 0u;
}

/*
 * WahReferenceHandleContext: atomically increment RefCount.
 * Returns new RefCount, or 0 if invalid context ID.
 */
WS2H_EXPORT uint32_t ws2help_ref_context(uint32_t ctx_id) {
    ws2h_context_t *ctx = get_context(ctx_id);
    if (!ctx) {
        return 0u;
    }
    ctx->ref_count++;
    return ctx->ref_count;
}

/*
 * WahDereferenceHandleContext: decrement RefCount; frees slot when count hits 0.
 * Returns remaining RefCount (0 if freed or invalid).
 */
WS2H_EXPORT uint32_t ws2help_deref_context(uint32_t ctx_id) {
    ws2h_context_t *ctx = get_context(ctx_id);
    if (!ctx) {
        return 0u;
    }
    if (ctx->ref_count > 0u) {
        ctx->ref_count--;
    }
    if (ctx->ref_count == 0u && ctx->table_id == 0u) {
        ctx->in_use = 0u;
        ctx->handle = 0u;
        ctx->context_val = 0u;
        return 0u;
    }
    return ctx->ref_count;
}

WS2H_EXPORT uint32_t ws2help_get_context_refcount(uint32_t ctx_id) {
    ws2h_context_t *ctx = get_context(ctx_id);
    return ctx ? ctx->ref_count : 0u;
}

WS2H_EXPORT uint32_t ws2help_get_context_handle(uint32_t ctx_id) {
    ws2h_context_t *ctx = get_context(ctx_id);
    return ctx ? ctx->handle : 0u;
}

WS2H_EXPORT uint32_t ws2help_get_context_value(uint32_t ctx_id) {
    ws2h_context_t *ctx = get_context(ctx_id);
    return ctx ? ctx->context_val : 0u;
}

/*
 * WahCreateHandleContextTable (nt/newctx.c).
 * Uses g_num_lookup_tables from ws2help_new_ctx_init, capped to WS2H_MAX_SUBTABLES
 * for the static WASM pool. Returns 1-based table ID, or 0 on failure.
 */
WS2H_EXPORT uint32_t ws2help_create_table(uint32_t flags) {
    uint32_t i;
    uint32_t sub_count;

    if (!g_initialized) {
        ws2help_new_ctx_init(WS2H_PRODUCT_WIN_NT, 1u, 0u, 0u);
    }

    sub_count = g_num_lookup_tables;
    if (sub_count > WS2H_MAX_SUBTABLES) {
        sub_count = WS2H_MAX_SUBTABLES;
    }

    for (i = 0u; i < WS2H_MAX_TABLES; i++) {
        if (!g_tables[i].in_use) {
            uint32_t s;
            ws2h_table_t *tbl = &g_tables[i];
            tbl->in_use = 1u;
            tbl->num_subtables = sub_count;
            tbl->handle_to_index_mask = sub_count - 1u;
            tbl->total_entries = 0u;
            tbl->total_inserts = 0u;
            tbl->total_replacements = 0u;
            tbl->total_lookups = 0u;
            tbl->total_lookup_hits = 0u;
            tbl->total_removes = 0u;
            tbl->total_expansions = 0u;
            tbl->total_collisions = 0u;
            tbl->flags = flags;
            for (s = 0u; s < sub_count; s++) {
                init_subtable(&tbl->subtables[s], g_spin_count);
            }
            return i + 1u;
        }
    }
    return 0u;
}

/*
 * WahDestroyHandleContextTable (nt/newctx.c).
 * Detaches all contexts referencing this table and frees the table slot.
 */
WS2H_EXPORT uint32_t ws2help_destroy_table(uint32_t table_id) {
    ws2h_table_t *tbl = get_table(table_id);
    uint32_t s;
    uint32_t b;

    if (!tbl) {
        return WS2H_ERROR_INVALID_PARAMETER;
    }

    for (s = 0u; s < tbl->num_subtables; s++) {
        ws2h_lookup_table_t *sub = &tbl->subtables[s];
        for (b = 0u; b < sub->num_buckets; b++) {
            uint32_t cid = sub->buckets[b];
            if (cid != 0u) {
                ws2h_context_t *ctx = get_context(cid);
                if (ctx && ctx->table_id == table_id) {
                    ctx->table_id = 0u;
                }
                sub->buckets[b] = 0u;
            }
        }
        sub->num_buckets = 0u;
        sub->entry_count = 0u;
    }

    tbl->in_use = 0u;
    tbl->total_entries = 0u;
    return WS2H_ERROR_SUCCESS;
}

/*
 * Expand and rehash a subtable using SockPrimes[] (nt/newctx.c TryAgain loop).
 * Returns 1 on success, 0 if no prime <= WS2H_MAX_PRIME_BUCKETS resolves collisions.
 */
static uint32_t expand_subtable(
    ws2h_table_t *tbl,
    ws2h_lookup_table_t *sub,
    uint32_t new_ctx_id,
    uint32_t new_handle
) {
    uint32_t new_num = sub->num_buckets;
    uint32_t old_num = sub->num_buckets;
    uint32_t i;

    sub->expansion_in_prog = 1u;
    sub->writer_waits++;

    for (;;) {
        uint32_t slot;
        uint32_t collision = 0u;

        new_num = next_prime_internal(new_num);
        if (new_num > WS2H_MAX_PRIME_BUCKETS) {
            sub->expansion_in_prog = 0u;
            return 0u;
        }

        zero_u32(g_scratch_buckets, new_num);

        /* Insert the new context first, matching nt/newctx.c. */
        slot = bucket_index_for_handle(new_handle, new_num);
        g_scratch_buckets[slot] = new_ctx_id;

        /* Rehash all existing entries into the candidate prime-sized table. */
        for (i = 0u; i < old_num; i++) {
            uint32_t existing_id = sub->buckets[i];
            if (existing_id != 0u) {
                ws2h_context_t *existing_ctx = get_context(existing_id);
                uint32_t existing_slot;
                if (!existing_ctx) {
                    continue;
                }
                existing_slot = bucket_index_for_handle(existing_ctx->handle, new_num);
                if (g_scratch_buckets[existing_slot] != 0u) {
                    collision = 1u;
                    sub->collisions++;
                    tbl->total_collisions++;
                    break;
                }
                g_scratch_buckets[existing_slot] = existing_id;
            }
        }

        if (!collision) {
            /* Commit the expanded hash table. */
            for (i = 0u; i < new_num; i++) {
                sub->buckets[i] = g_scratch_buckets[i];
            }
            sub->num_buckets = new_num;
            sub->entry_count++;
            sub->expansions++;
            tbl->total_entries++;
            tbl->total_expansions++;
            sub->completed_waits++;
            sub->expansion_in_prog = 0u;
            return 1u;
        }
    }
}

/*
 * WahInsertHandleContext (nt/newctx.c).
 * Return value matches nt/newctx.c contract:
 *   0           - allocation/expansion failure (or invalid args)
 *   ctx_id      - inserted into empty cell
 *   other_id    - replaced an existing context for the same handle (returned to caller)
 */
WS2H_EXPORT uint32_t ws2help_insert_context(uint32_t table_id, uint32_t ctx_id) {
    ws2h_table_t *tbl = get_table(table_id);
    ws2h_context_t *ctx = get_context(ctx_id);
    ws2h_lookup_table_t *sub;
    uint32_t sub_idx;
    uint32_t bucket_idx;
    uint32_t existing_id;

    if (!tbl || !ctx) {
        return 0u;
    }

    sub_idx = table_index_for_handle(ctx->handle, tbl->handle_to_index_mask);
    sub = &tbl->subtables[sub_idx];
    tbl->total_inserts++;

    if (sub->num_buckets == 0u) {
        /* First insert into empty subtable: initialize to SockPrimes[0] (31). */
        uint32_t init_buckets = g_sock_primes[0];
        zero_u32(sub->buckets, init_buckets);
        sub->num_buckets = init_buckets;
        bucket_idx = bucket_index_for_handle(ctx->handle, init_buckets);
        sub->buckets[bucket_idx] = ctx_id;
        sub->entry_count = 1u;
        sub->expansions = 1u;
        ctx->table_id = table_id;
        tbl->total_entries++;
        tbl->total_expansions++;
        return ctx_id;
    }

    bucket_idx = bucket_index_for_handle(ctx->handle, sub->num_buckets);
    existing_id = sub->buckets[bucket_idx];

    if (existing_id == 0u) {
        /* Fast path: empty bucket. */
        sub->buckets[bucket_idx] = ctx_id;
        sub->entry_count++;
        ctx->table_id = table_id;
        tbl->total_entries++;
        return ctx_id;
    }

    {
        ws2h_context_t *existing_ctx = get_context(existing_id);
        if (existing_ctx && existing_ctx->handle == ctx->handle) {
            /* Replace existing context for the same handle. */
            sub->buckets[bucket_idx] = ctx_id;
            existing_ctx->table_id = 0u;
            ctx->table_id = table_id;
            tbl->total_replacements++;
            return existing_id;
        }
    }

    /* Hash collision: expand subtable to next prime in SockPrimes[]. */
    sub->collisions++;
    tbl->total_collisions++;
    if (!expand_subtable(tbl, sub, ctx_id, ctx->handle)) {
        return 0u;
    }
    ctx->table_id = table_id;
    return ctx_id;
}

/*
 * WahReferenceContextByHandle (nt/newctx.c).
 * Uses _RW_LOCK_ EnterCounter/ExitCounter reader lock protocol.
 * Returns context ID with incremented RefCount, or 0 if not found.
 */
WS2H_EXPORT uint32_t ws2help_lookup_context(uint32_t table_id, uint32_t handle) {
    ws2h_table_t *tbl = get_table(table_id);
    ws2h_lookup_table_t *sub;
    uint32_t sub_idx;
    uint32_t lock_idx;
    uint32_t found_id = 0u;

    if (!tbl) {
        return 0u;
    }

    sub_idx = table_index_for_handle(handle, tbl->handle_to_index_mask);
    sub = &tbl->subtables[sub_idx];
    tbl->total_lookups++;

    /* AcquireTableReaderLock(sub, lock_idx) */
    lock_idx = sub->enter_counter & 1u;
    sub->enter_counter += 2u;

    if (sub->num_buckets != 0u) {
        uint32_t bucket_idx = bucket_index_for_handle(handle, sub->num_buckets);
        uint32_t cid = sub->buckets[bucket_idx];
        if (cid != 0u) {
            ws2h_context_t *ctx = get_context(cid);
            if (ctx && ctx->handle == handle) {
                ctx->ref_count++;
                found_id = cid;
                tbl->total_lookup_hits++;
            }
        }
    }

    /* ReleaseTableReaderLock(sub, lock_idx) */
    sub->exit_counter[lock_idx] += 2u;
    return found_id;
}

/*
 * WahRemoveHandleContext (nt/newctx.c).
 * Removes ctx_id only if it currently occupies the bucket for its handle.
 * Returns ERROR_SUCCESS (0) or ERROR_INVALID_PARAMETER (87).
 */
WS2H_EXPORT uint32_t ws2help_remove_context(uint32_t table_id, uint32_t ctx_id) {
    ws2h_table_t *tbl = get_table(table_id);
    ws2h_context_t *ctx = get_context(ctx_id);
    ws2h_lookup_table_t *sub;
    uint32_t sub_idx;
    uint32_t bucket_idx;

    if (!tbl || !ctx) {
        return WS2H_ERROR_INVALID_PARAMETER;
    }

    sub_idx = table_index_for_handle(ctx->handle, tbl->handle_to_index_mask);
    sub = &tbl->subtables[sub_idx];

    if (sub->num_buckets == 0u) {
        return WS2H_ERROR_INVALID_PARAMETER;
    }

    bucket_idx = bucket_index_for_handle(ctx->handle, sub->num_buckets);
    if (sub->buckets[bucket_idx] != ctx_id) {
        return WS2H_ERROR_INVALID_PARAMETER;
    }

    sub->buckets[bucket_idx] = 0u;
    if (sub->entry_count > 0u) {
        sub->entry_count--;
    }
    if (tbl->total_entries > 0u) {
        tbl->total_entries--;
    }
    ctx->table_id = 0u;
    tbl->total_removes++;
    return WS2H_ERROR_SUCCESS;
}

/*
 * WahEnumerateHandleContexts count/step helper (nt/newctx.c).
 * Returns the number of active contexts across all subtables.
 */
WS2H_EXPORT uint32_t ws2help_enum_count(uint32_t table_id) {
    ws2h_table_t *tbl = get_table(table_id);
    uint32_t s;
    uint32_t b;
    uint32_t count = 0u;

    if (!tbl) {
        return 0u;
    }

    for (s = 0u; s < tbl->num_subtables; s++) {
        ws2h_lookup_table_t *sub = &tbl->subtables[s];
        for (b = 0u; b < sub->num_buckets; b++) {
            if (sub->buckets[b] != 0u) {
                count++;
            }
        }
    }
    return count;
}

/*
 * Deterministic enumeration by ordinal (0..count-1).
 * Returns the ctx_id at ordinal position, or 0 if out of range.
 */
WS2H_EXPORT uint32_t ws2help_enum_at(uint32_t table_id, uint32_t ordinal) {
    ws2h_table_t *tbl = get_table(table_id);
    uint32_t s;
    uint32_t b;
    uint32_t seen = 0u;

    if (!tbl) {
        return 0u;
    }

    for (s = 0u; s < tbl->num_subtables; s++) {
        ws2h_lookup_table_t *sub = &tbl->subtables[s];
        for (b = 0u; b < sub->num_buckets; b++) {
            uint32_t cid = sub->buckets[b];
            if (cid != 0u) {
                if (seen == ordinal) {
                    return cid;
                }
                seen++;
            }
        }
    }
    return 0u;
}

/*
 * Table statistics selector:
 *   0 = num_subtables
 *   1 = handle_to_index_mask
 *   2 = total_entries
 *   3 = total_inserts
 *   4 = total_replacements
 *   5 = total_lookups
 *   6 = total_lookup_hits
 *   7 = total_removes
 *   8 = total_expansions
 *   9 = total_collisions
 */
WS2H_EXPORT uint32_t ws2help_get_table_stat(uint32_t table_id, uint32_t stat_id) {
    ws2h_table_t *tbl = get_table(table_id);
    if (!tbl) {
        return 0u;
    }
    switch (stat_id) {
        case 0u: return tbl->num_subtables;
        case 1u: return tbl->handle_to_index_mask;
        case 2u: return tbl->total_entries;
        case 3u: return tbl->total_inserts;
        case 4u: return tbl->total_replacements;
        case 5u: return tbl->total_lookups;
        case 6u: return tbl->total_lookup_hits;
        case 7u: return tbl->total_removes;
        case 8u: return tbl->total_expansions;
        case 9u: return tbl->total_collisions;
        default: return 0u;
    }
}

/*
 * Subtable statistics selector (nt/newctx.h _RW_LOCK_ / _PERF_DEBUG_):
 *   0 = num_buckets
 *   1 = entry_count
 *   2 = expansions
 *   3 = collisions
 *   4 = enter_counter
 *   5 = exit_counter[0]
 *   6 = exit_counter[1]
 *   7 = writer_waits
 *   8 = completed_waits
 */
WS2H_EXPORT uint32_t ws2help_get_subtable_stat(
    uint32_t table_id,
    uint32_t sub_idx,
    uint32_t stat_id
) {
    ws2h_table_t *tbl = get_table(table_id);
    ws2h_lookup_table_t *sub;
    if (!tbl || sub_idx >= tbl->num_subtables) {
        return 0u;
    }
    sub = &tbl->subtables[sub_idx];
    switch (stat_id) {
        case 0u: return sub->num_buckets;
        case 1u: return sub->entry_count;
        case 2u: return sub->expansions;
        case 3u: return sub->collisions;
        case 4u: return sub->enter_counter;
        case 5u: return sub->exit_counter[0];
        case 6u: return sub->exit_counter[1];
        case 7u: return sub->writer_waits;
        case 8u: return sub->completed_waits;
        default: return 0u;
    }
}
