/*
 * Standalone freestanding wasm32 high-speed runtime data structures:
 *   1. Power-of-2 SPSC byte ring buffer (64 KiB static, mask indexing)
 *   2. Fixed-size slab / freelist pool allocator (O(1) alloc/free, double-free detection)
 *   3. O(1) hash + intrusive doubly-linked-list LRU cache (uint64 key -> uint64 value)
 *
 * Origins:
 *   - SPSC ring buffer: standard Linux kfifo / Lamport single-producer single-consumer
 *     monotonic-index design (power-of-2 capacity, bitwise mask indexing).
 *   - Slab freelist pool: classic Bonwick slab/freelist allocator with occupancy bitmap
 *     for O(1) double-free and bounds/alignment validation.
 *   - LRU cache: canonical O(1) hash-index + intrusive doubly-linked-list cache with
 *     splitmix64 mixing (Steele/Lea/Vigna) and doubly-linked bucket chains.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - All large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

/* ---- Module version ---- */

#define LFR_VERSION 0x00010000u

/* ---- Volatile memory helpers (prevent clang emitting memcpy/memset imports) ---- */

INTERNAL void lfr_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void lfr_memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

/* ---- Static scratch buffer for JS/wasm interop ---- */

#define LFR_SCRATCH_CAP 65536u
static BYTE g_scratch[LFR_SCRATCH_CAP];

/* ============================================================================
 * 1. Power-of-2 SPSC Byte Ring Buffer (64 KiB static, mask indexing)
 * ============================================================================ */

#define LFR_RING_CAP  65536u
#define LFR_RING_MASK (LFR_RING_CAP - 1u)

typedef struct {
    BYTE  buf[LFR_RING_CAP];
    DWORD head;          /* monotonic producer cursor */
    DWORD tail;          /* monotonic consumer cursor */
    DWORD high_water;    /* peak occupancy in bytes */
    QWORD total_pushed;
    QWORD total_popped;
    QWORD total_dropped;
    QWORD wrap_count;
} LfrRing;

static LfrRing g_ring;

INTERNAL DWORD lfr_ring_used_internal(void) {
    return g_ring.head - g_ring.tail;
}

INTERNAL DWORD lfr_ring_free_internal(void) {
    return LFR_RING_CAP - (g_ring.head - g_ring.tail);
}

WASM_EXPORT void lfr_ring_reset(void) {
    g_ring.head = 0u;
    g_ring.tail = 0u;
    g_ring.high_water = 0u;
    g_ring.total_pushed = 0u;
    g_ring.total_popped = 0u;
    g_ring.total_dropped = 0u;
    g_ring.wrap_count = 0u;
}

WASM_EXPORT DWORD lfr_ring_capacity(void) {
    return LFR_RING_CAP;
}

WASM_EXPORT DWORD lfr_ring_available(void) {
    return lfr_ring_used_internal();
}

WASM_EXPORT DWORD lfr_ring_free(void) {
    return lfr_ring_free_internal();
}

WASM_EXPORT DWORD lfr_ring_head(void) {
    return g_ring.head;
}

WASM_EXPORT DWORD lfr_ring_tail(void) {
    return g_ring.tail;
}

WASM_EXPORT DWORD lfr_ring_is_empty(void) {
    return (g_ring.head == g_ring.tail) ? 1u : 0u;
}

WASM_EXPORT DWORD lfr_ring_is_full(void) {
    return (lfr_ring_used_internal() == LFR_RING_CAP) ? 1u : 0u;
}

INTERNAL DWORD lfr_ring_write_bytes(const BYTE *src, DWORD len) {
    DWORD off = g_ring.head & LFR_RING_MASK;
    DWORD first = LFR_RING_CAP - off;
    DWORD used;

    if (first > len) {
        first = len;
    }
    lfr_memcpy(&g_ring.buf[off], src, first);
    if (len > first) {
        lfr_memcpy(&g_ring.buf[0], src + first, len - first);
        g_ring.wrap_count += 1u;
    } else if (len > 0u && off + first == LFR_RING_CAP) {
        g_ring.wrap_count += 1u;
    }

    g_ring.head += len;
    g_ring.total_pushed += (QWORD)len;
    used = lfr_ring_used_internal();
    if (used > g_ring.high_water) {
        g_ring.high_water = used;
    }
    return len;
}

INTERNAL DWORD lfr_ring_read_bytes(BYTE *dst, DWORD len, DWORD advance) {
    DWORD off = g_ring.tail & LFR_RING_MASK;
    DWORD first = LFR_RING_CAP - off;

    if (first > len) {
        first = len;
    }
    if (dst != NULL) {
        lfr_memcpy(dst, &g_ring.buf[off], first);
        if (len > first) {
            lfr_memcpy(dst + first, &g_ring.buf[0], len - first);
        }
    }
    if (advance != 0u) {
        g_ring.tail += len;
        g_ring.total_popped += (QWORD)len;
    }
    return len;
}

WASM_EXPORT DWORD lfr_ring_push(const BYTE *src, DWORD len) {
    DWORD avail;
    DWORD n;
    if (src == NULL || len == 0u) {
        return 0u;
    }
    avail = lfr_ring_free_internal();
    n = (len <= avail) ? len : avail;
    if (n < len) {
        g_ring.total_dropped += (QWORD)(len - n);
    }
    if (n == 0u) {
        return 0u;
    }
    return lfr_ring_write_bytes(src, n);
}

WASM_EXPORT DWORD lfr_ring_push_all(const BYTE *src, DWORD len) {
    if (src == NULL) {
        return 0u;
    }
    if (len == 0u) {
        return 1u;
    }
    if (len > lfr_ring_free_internal()) {
        g_ring.total_dropped += (QWORD)len;
        return 0u;
    }
    (void)lfr_ring_write_bytes(src, len);
    return 1u;
}

WASM_EXPORT DWORD lfr_ring_push_byte(BYTE b) {
    DWORD off;
    DWORD used;
    if (lfr_ring_free_internal() == 0u) {
        g_ring.total_dropped += 1u;
        return 0u;
    }
    off = g_ring.head & LFR_RING_MASK;
    g_ring.buf[off] = b;
    if (off == LFR_RING_MASK) {
        g_ring.wrap_count += 1u;
    }
    g_ring.head += 1u;
    g_ring.total_pushed += 1u;
    used = lfr_ring_used_internal();
    if (used > g_ring.high_water) {
        g_ring.high_water = used;
    }
    return 1u;
}

WASM_EXPORT DWORD lfr_ring_pop(BYTE *dst, DWORD len) {
    DWORD avail;
    DWORD n;
    if (dst == NULL || len == 0u) {
        return 0u;
    }
    avail = lfr_ring_used_internal();
    n = (len <= avail) ? len : avail;
    if (n == 0u) {
        return 0u;
    }
    return lfr_ring_read_bytes(dst, n, 1u);
}

WASM_EXPORT DWORD lfr_ring_pop_all(BYTE *dst, DWORD len) {
    if (dst == NULL) {
        return 0u;
    }
    if (len == 0u) {
        return 1u;
    }
    if (len > lfr_ring_used_internal()) {
        return 0u;
    }
    (void)lfr_ring_read_bytes(dst, len, 1u);
    return 1u;
}

WASM_EXPORT DWORD lfr_ring_pop_byte(BYTE *out) {
    if (out == NULL || g_ring.head == g_ring.tail) {
        return 0u;
    }
    *out = g_ring.buf[g_ring.tail & LFR_RING_MASK];
    g_ring.tail += 1u;
    g_ring.total_popped += 1u;
    return 1u;
}

WASM_EXPORT DWORD lfr_ring_peek(BYTE *dst, DWORD offset, DWORD len) {
    DWORD avail;
    DWORD n;
    DWORD start;
    DWORD off;
    DWORD first;
    if (dst == NULL || len == 0u) {
        return 0u;
    }
    avail = lfr_ring_used_internal();
    if (offset >= avail) {
        return 0u;
    }
    n = avail - offset;
    if (n > len) {
        n = len;
    }
    start = g_ring.tail + offset;
    off = start & LFR_RING_MASK;
    first = LFR_RING_CAP - off;
    if (first > n) {
        first = n;
    }
    lfr_memcpy(dst, &g_ring.buf[off], first);
    if (n > first) {
        lfr_memcpy(dst + first, &g_ring.buf[0], n - first);
    }
    return n;
}

WASM_EXPORT DWORD lfr_ring_skip(DWORD len) {
    DWORD avail = lfr_ring_used_internal();
    DWORD n = (len <= avail) ? len : avail;
    g_ring.tail += n;
    g_ring.total_popped += (QWORD)n;
    return n;
}

WASM_EXPORT DWORD lfr_ring_high_water(void) {
    return g_ring.high_water;
}

WASM_EXPORT QWORD lfr_ring_total_pushed(void) {
    return g_ring.total_pushed;
}

WASM_EXPORT QWORD lfr_ring_total_popped(void) {
    return g_ring.total_popped;
}

WASM_EXPORT QWORD lfr_ring_total_dropped(void) {
    return g_ring.total_dropped;
}

WASM_EXPORT QWORD lfr_ring_wrap_count(void) {
    return g_ring.wrap_count;
}

/* Writes up to 8 QWORD stats:
 *   [0] total_pushed, [1] total_popped, [2] total_dropped, [3] wrap_count,
 *   [4] high_water,   [5] available,    [6] free,          [7] capacity
 */
WASM_EXPORT DWORD lfr_ring_stats(QWORD *out_buf, DWORD count) {
    QWORD vals[8];
    DWORD n;
    DWORD i;
    if (out_buf == NULL || count == 0u) {
        return 0u;
    }
    vals[0] = g_ring.total_pushed;
    vals[1] = g_ring.total_popped;
    vals[2] = g_ring.total_dropped;
    vals[3] = g_ring.wrap_count;
    vals[4] = (QWORD)g_ring.high_water;
    vals[5] = (QWORD)lfr_ring_used_internal();
    vals[6] = (QWORD)lfr_ring_free_internal();
    vals[7] = (QWORD)LFR_RING_CAP;
    n = (count < 8u) ? count : 8u;
    for (i = 0u; i < n; i++) {
        out_buf[i] = vals[i];
    }
    return n;
}

/* ============================================================================
 * 2. Fixed-Size Slab / Freelist Pool Allocator
 * ============================================================================ */

#define LFR_SLAB_MAX_SLOTS 1024u
#define LFR_SLAB_MAX_SIZE  64u
#define LFR_SLAB_WORDS     (LFR_SLAB_MAX_SLOTS / 32u)
#define LFR_SLAB_NONE      0xFFFFFFFFu

typedef struct {
    BYTE  storage[LFR_SLAB_MAX_SLOTS * LFR_SLAB_MAX_SIZE];
    DWORD next_free[LFR_SLAB_MAX_SLOTS];
    DWORD in_use_bits[LFR_SLAB_WORDS];
    DWORD slot_count;
    DWORD slot_size;
    DWORD slot_stride;
    DWORD free_head;
    DWORD used;
    DWORD high_water;
    DWORD initialized;
    QWORD alloc_count;
    QWORD free_count;
    QWORD double_free_count;
    QWORD invalid_free_count;
    QWORD oom_count;
} LfrSlab;

static LfrSlab g_slab;

INTERNAL DWORD lfr_slab_align8(DWORD sz) {
    DWORD rem = sz & 7u;
    if (rem == 0u) {
        return sz;
    }
    return sz + (8u - rem);
}

INTERNAL void lfr_slab_rebuild_locked(DWORD slot_count, DWORD slot_size) {
    DWORD i;
    DWORD stride = lfr_slab_align8(slot_size);
    if (stride > LFR_SLAB_MAX_SIZE) {
        stride = LFR_SLAB_MAX_SIZE;
    }
    g_slab.slot_count = slot_count;
    g_slab.slot_size = slot_size;
    g_slab.slot_stride = stride;
    g_slab.used = 0u;
    g_slab.high_water = 0u;
    g_slab.alloc_count = 0u;
    g_slab.free_count = 0u;
    g_slab.double_free_count = 0u;
    g_slab.invalid_free_count = 0u;
    g_slab.oom_count = 0u;
    g_slab.initialized = 1u;

    for (i = 0u; i < LFR_SLAB_WORDS; i++) {
        g_slab.in_use_bits[i] = 0u;
    }
    for (i = 0u; i + 1u < slot_count; i++) {
        g_slab.next_free[i] = i + 1u;
    }
    if (slot_count > 0u) {
        g_slab.next_free[slot_count - 1u] = LFR_SLAB_NONE;
        g_slab.free_head = 0u;
    } else {
        g_slab.free_head = LFR_SLAB_NONE;
    }
}

INTERNAL void lfr_slab_ensure_init(void) {
    if (g_slab.initialized == 0u) {
        lfr_slab_rebuild_locked(LFR_SLAB_MAX_SLOTS, LFR_SLAB_MAX_SIZE);
    }
}

INTERNAL DWORD lfr_slab_bit_get(DWORD idx) {
    return (g_slab.in_use_bits[idx >> 5] >> (idx & 31u)) & 1u;
}

INTERNAL void lfr_slab_bit_set(DWORD idx) {
    g_slab.in_use_bits[idx >> 5] |= (1u << (idx & 31u));
}

INTERNAL void lfr_slab_bit_clear(DWORD idx) {
    g_slab.in_use_bits[idx >> 5] &= ~(1u << (idx & 31u));
}

WASM_EXPORT LONG lfr_slab_init(DWORD slot_count, DWORD slot_size) {
    if (slot_count == 0u || slot_count > LFR_SLAB_MAX_SLOTS) {
        return -1;
    }
    if (slot_size == 0u || slot_size > LFR_SLAB_MAX_SIZE) {
        return -1;
    }
    lfr_slab_rebuild_locked(slot_count, slot_size);
    return 0;
}

WASM_EXPORT void lfr_slab_reset(void) {
    if (g_slab.initialized == 0u) {
        lfr_slab_rebuild_locked(LFR_SLAB_MAX_SLOTS, LFR_SLAB_MAX_SIZE);
    } else {
        lfr_slab_rebuild_locked(g_slab.slot_count, g_slab.slot_size);
    }
}

WASM_EXPORT LONG lfr_slab_alloc_index(void) {
    DWORD idx;
    lfr_slab_ensure_init();
    if (g_slab.free_head == LFR_SLAB_NONE) {
        g_slab.oom_count += 1u;
        return -1;
    }
    idx = g_slab.free_head;
    g_slab.free_head = g_slab.next_free[idx];
    g_slab.next_free[idx] = LFR_SLAB_NONE;
    lfr_slab_bit_set(idx);
    g_slab.used += 1u;
    g_slab.alloc_count += 1u;
    if (g_slab.used > g_slab.high_water) {
        g_slab.high_water = g_slab.used;
    }
    return (LONG)idx;
}

WASM_EXPORT BYTE *lfr_slab_alloc(void) {
    LONG idx = lfr_slab_alloc_index();
    if (idx < 0) {
        return NULL;
    }
    return &g_slab.storage[(DWORD)idx * g_slab.slot_stride];
}

WASM_EXPORT LONG lfr_slab_free_index(DWORD idx) {
    lfr_slab_ensure_init();
    if (idx >= g_slab.slot_count) {
        g_slab.invalid_free_count += 1u;
        return -1;
    }
    if (lfr_slab_bit_get(idx) == 0u) {
        g_slab.double_free_count += 1u;
        return -2;
    }
    lfr_slab_bit_clear(idx);
    g_slab.next_free[idx] = g_slab.free_head;
    g_slab.free_head = idx;
    g_slab.used -= 1u;
    g_slab.free_count += 1u;
    return 0;
}

WASM_EXPORT LONG lfr_slab_free(BYTE *ptr) {
    uintptr_t base;
    uintptr_t addr;
    uintptr_t span;
    uintptr_t rel;
    DWORD idx;
    lfr_slab_ensure_init();
    if (ptr == NULL) {
        g_slab.invalid_free_count += 1u;
        return -1;
    }
    base = (uintptr_t)&g_slab.storage[0];
    addr = (uintptr_t)ptr;
    span = (uintptr_t)g_slab.slot_count * (uintptr_t)g_slab.slot_stride;
    if (addr < base || addr >= base + span) {
        g_slab.invalid_free_count += 1u;
        return -1;
    }
    rel = addr - base;
    if ((rel % (uintptr_t)g_slab.slot_stride) != 0u) {
        g_slab.invalid_free_count += 1u;
        return -1;
    }
    idx = (DWORD)(rel / (uintptr_t)g_slab.slot_stride);
    return lfr_slab_free_index(idx);
}

WASM_EXPORT BYTE *lfr_slab_slot_ptr(DWORD idx) {
    lfr_slab_ensure_init();
    if (idx >= g_slab.slot_count) {
        return NULL;
    }
    return &g_slab.storage[idx * g_slab.slot_stride];
}

WASM_EXPORT DWORD lfr_slab_is_used(DWORD idx) {
    lfr_slab_ensure_init();
    if (idx >= g_slab.slot_count) {
        return 0u;
    }
    return lfr_slab_bit_get(idx);
}

WASM_EXPORT DWORD lfr_slab_capacity(void) {
    lfr_slab_ensure_init();
    return g_slab.slot_count;
}

WASM_EXPORT DWORD lfr_slab_slot_size(void) {
    lfr_slab_ensure_init();
    return g_slab.slot_size;
}

WASM_EXPORT DWORD lfr_slab_slot_stride(void) {
    lfr_slab_ensure_init();
    return g_slab.slot_stride;
}

WASM_EXPORT DWORD lfr_slab_used(void) {
    lfr_slab_ensure_init();
    return g_slab.used;
}

WASM_EXPORT DWORD lfr_slab_available(void) {
    lfr_slab_ensure_init();
    return g_slab.slot_count - g_slab.used;
}

WASM_EXPORT DWORD lfr_slab_high_water(void) {
    lfr_slab_ensure_init();
    return g_slab.high_water;
}

WASM_EXPORT DWORD lfr_slab_utilization_bp(void) {
    lfr_slab_ensure_init();
    if (g_slab.slot_count == 0u) {
        return 0u;
    }
    return (g_slab.used * 10000u) / g_slab.slot_count;
}

WASM_EXPORT QWORD lfr_slab_alloc_count(void) {
    lfr_slab_ensure_init();
    return g_slab.alloc_count;
}

WASM_EXPORT QWORD lfr_slab_free_count(void) {
    lfr_slab_ensure_init();
    return g_slab.free_count;
}

WASM_EXPORT QWORD lfr_slab_double_free_count(void) {
    lfr_slab_ensure_init();
    return g_slab.double_free_count;
}

WASM_EXPORT QWORD lfr_slab_invalid_free_count(void) {
    lfr_slab_ensure_init();
    return g_slab.invalid_free_count;
}

WASM_EXPORT QWORD lfr_slab_oom_count(void) {
    lfr_slab_ensure_init();
    return g_slab.oom_count;
}

/* ============================================================================
 * 3. O(1) Hash + Intrusive Doubly-Linked-List LRU Cache (uint64 -> uint64)
 * ============================================================================ */

#define LFR_LRU_MAX_CAP 1024u
#define LFR_LRU_BUCKETS 2048u
#define LFR_LRU_BMASK   (LFR_LRU_BUCKETS - 1u)
#define LFR_LRU_NONE    0xFFFFFFFFu

typedef struct {
    QWORD key;
    QWORD val;
    DWORD lru_prev;
    DWORD lru_next;
    DWORD hash_prev;
    DWORD hash_next;
    DWORD bucket;
    DWORD in_use;
} LfrLruNode;

typedef struct {
    LfrLruNode nodes[LFR_LRU_MAX_CAP];
    DWORD      buckets[LFR_LRU_BUCKETS];
    DWORD      capacity;
    DWORD      size;
    DWORD      lru_head;    /* MRU */
    DWORD      lru_tail;    /* LRU */
    DWORD      free_head;
    DWORD      initialized;
    QWORD      hits;
    QWORD      misses;
    QWORD      inserts;
    QWORD      updates;
    QWORD      evictions;
    QWORD      deletes;
    QWORD      last_evicted_key;
    QWORD      last_evicted_val;
} LfrLru;

static LfrLru g_lru;

/* splitmix64 mixer for uniform bucket distribution on sequential/pointer keys */
INTERNAL DWORD lfr_lru_hash(QWORD key) {
    QWORD x = key;
    x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9ULL;
    x = (x ^ (x >> 27)) * 0x94D049BB133111EBULL;
    x = x ^ (x >> 31);
    return (DWORD)(x & (QWORD)LFR_LRU_BMASK);
}

INTERNAL void lfr_lru_rebuild_locked(DWORD capacity) {
    DWORD i;
    g_lru.capacity = capacity;
    g_lru.size = 0u;
    g_lru.lru_head = LFR_LRU_NONE;
    g_lru.lru_tail = LFR_LRU_NONE;
    g_lru.initialized = 1u;
    g_lru.hits = 0u;
    g_lru.misses = 0u;
    g_lru.inserts = 0u;
    g_lru.updates = 0u;
    g_lru.evictions = 0u;
    g_lru.deletes = 0u;
    g_lru.last_evicted_key = 0u;
    g_lru.last_evicted_val = 0u;

    for (i = 0u; i < LFR_LRU_BUCKETS; i++) {
        g_lru.buckets[i] = LFR_LRU_NONE;
    }
    for (i = 0u; i < LFR_LRU_MAX_CAP; i++) {
        g_lru.nodes[i].key = 0u;
        g_lru.nodes[i].val = 0u;
        g_lru.nodes[i].lru_prev = LFR_LRU_NONE;
        g_lru.nodes[i].lru_next = (i + 1u < capacity) ? (i + 1u) : LFR_LRU_NONE;
        g_lru.nodes[i].hash_prev = LFR_LRU_NONE;
        g_lru.nodes[i].hash_next = LFR_LRU_NONE;
        g_lru.nodes[i].bucket = 0u;
        g_lru.nodes[i].in_use = 0u;
    }
    g_lru.free_head = (capacity > 0u) ? 0u : LFR_LRU_NONE;
}

INTERNAL void lfr_lru_ensure_init(void) {
    if (g_lru.initialized == 0u) {
        lfr_lru_rebuild_locked(LFR_LRU_MAX_CAP);
    }
}

INTERNAL void lfr_lru_list_unlink(DWORD idx) {
    DWORD p = g_lru.nodes[idx].lru_prev;
    DWORD n = g_lru.nodes[idx].lru_next;
    if (p != LFR_LRU_NONE) {
        g_lru.nodes[p].lru_next = n;
    } else {
        g_lru.lru_head = n;
    }
    if (n != LFR_LRU_NONE) {
        g_lru.nodes[n].lru_prev = p;
    } else {
        g_lru.lru_tail = p;
    }
    g_lru.nodes[idx].lru_prev = LFR_LRU_NONE;
    g_lru.nodes[idx].lru_next = LFR_LRU_NONE;
}

INTERNAL void lfr_lru_list_push_front(DWORD idx) {
    g_lru.nodes[idx].lru_prev = LFR_LRU_NONE;
    g_lru.nodes[idx].lru_next = g_lru.lru_head;
    if (g_lru.lru_head != LFR_LRU_NONE) {
        g_lru.nodes[g_lru.lru_head].lru_prev = idx;
    } else {
        g_lru.lru_tail = idx;
    }
    g_lru.lru_head = idx;
}

INTERNAL void lfr_lru_hash_unlink(DWORD idx) {
    DWORD b = g_lru.nodes[idx].bucket;
    DWORD p = g_lru.nodes[idx].hash_prev;
    DWORD n = g_lru.nodes[idx].hash_next;
    if (p != LFR_LRU_NONE) {
        g_lru.nodes[p].hash_next = n;
    } else {
        g_lru.buckets[b] = n;
    }
    if (n != LFR_LRU_NONE) {
        g_lru.nodes[n].hash_prev = p;
    }
    g_lru.nodes[idx].hash_prev = LFR_LRU_NONE;
    g_lru.nodes[idx].hash_next = LFR_LRU_NONE;
}

INTERNAL void lfr_lru_hash_insert(DWORD idx, DWORD bucket) {
    DWORD head = g_lru.buckets[bucket];
    g_lru.nodes[idx].bucket = bucket;
    g_lru.nodes[idx].hash_prev = LFR_LRU_NONE;
    g_lru.nodes[idx].hash_next = head;
    if (head != LFR_LRU_NONE) {
        g_lru.nodes[head].hash_prev = idx;
    }
    g_lru.buckets[bucket] = idx;
}

INTERNAL DWORD lfr_lru_find_node(QWORD key, DWORD bucket) {
    DWORD idx = g_lru.buckets[bucket];
    while (idx != LFR_LRU_NONE) {
        if (g_lru.nodes[idx].key == key) {
            return idx;
        }
        idx = g_lru.nodes[idx].hash_next;
    }
    return LFR_LRU_NONE;
}

WASM_EXPORT LONG lfr_lru_init(DWORD capacity) {
    if (capacity == 0u || capacity > LFR_LRU_MAX_CAP) {
        return -1;
    }
    lfr_lru_rebuild_locked(capacity);
    return 0;
}

WASM_EXPORT void lfr_lru_clear(void) {
    if (g_lru.initialized == 0u) {
        lfr_lru_rebuild_locked(LFR_LRU_MAX_CAP);
    } else {
        lfr_lru_rebuild_locked(g_lru.capacity);
    }
}

WASM_EXPORT DWORD lfr_lru_capacity(void) {
    lfr_lru_ensure_init();
    return g_lru.capacity;
}

WASM_EXPORT DWORD lfr_lru_size(void) {
    lfr_lru_ensure_init();
    return g_lru.size;
}

WASM_EXPORT DWORD lfr_lru_get(QWORD key, QWORD *out_val) {
    DWORD b;
    DWORD idx;
    lfr_lru_ensure_init();
    b = lfr_lru_hash(key);
    idx = lfr_lru_find_node(key, b);
    if (idx == LFR_LRU_NONE) {
        g_lru.misses += 1u;
        return 0u;
    }
    g_lru.hits += 1u;
    if (idx != g_lru.lru_head) {
        lfr_lru_list_unlink(idx);
        lfr_lru_list_push_front(idx);
    }
    if (out_val != NULL) {
        *out_val = g_lru.nodes[idx].val;
    }
    return 1u;
}

WASM_EXPORT DWORD lfr_lru_peek(QWORD key, QWORD *out_val) {
    DWORD b;
    DWORD idx;
    lfr_lru_ensure_init();
    b = lfr_lru_hash(key);
    idx = lfr_lru_find_node(key, b);
    if (idx == LFR_LRU_NONE) {
        return 0u;
    }
    if (out_val != NULL) {
        *out_val = g_lru.nodes[idx].val;
    }
    return 1u;
}

WASM_EXPORT DWORD lfr_lru_contains(QWORD key) {
    DWORD b;
    lfr_lru_ensure_init();
    b = lfr_lru_hash(key);
    return (lfr_lru_find_node(key, b) != LFR_LRU_NONE) ? 1u : 0u;
}

/* Returns:
 *   0 = inserted (no eviction)
 *   1 = updated existing key (promoted to MRU)
 *   2 = inserted after evicting LRU tail
 *  -1 = invalid state
 */
WASM_EXPORT LONG lfr_lru_put(QWORD key, QWORD value) {
    DWORD b;
    DWORD idx;
    DWORD evicted = 0u;
    lfr_lru_ensure_init();
    if (g_lru.capacity == 0u) {
        return -1;
    }
    b = lfr_lru_hash(key);
    idx = lfr_lru_find_node(key, b);
    if (idx != LFR_LRU_NONE) {
        g_lru.nodes[idx].val = value;
        if (idx != g_lru.lru_head) {
            lfr_lru_list_unlink(idx);
            lfr_lru_list_push_front(idx);
        }
        g_lru.updates += 1u;
        return 1;
    }

    if (g_lru.free_head != LFR_LRU_NONE) {
        idx = g_lru.free_head;
        g_lru.free_head = g_lru.nodes[idx].lru_next;
        g_lru.size += 1u;
    } else {
        idx = g_lru.lru_tail;
        if (idx == LFR_LRU_NONE) {
            return -1;
        }
        g_lru.last_evicted_key = g_lru.nodes[idx].key;
        g_lru.last_evicted_val = g_lru.nodes[idx].val;
        g_lru.evictions += 1u;
        evicted = 1u;
        lfr_lru_list_unlink(idx);
        lfr_lru_hash_unlink(idx);
    }

    g_lru.nodes[idx].key = key;
    g_lru.nodes[idx].val = value;
    g_lru.nodes[idx].in_use = 1u;
    lfr_lru_hash_insert(idx, b);
    lfr_lru_list_push_front(idx);
    g_lru.inserts += 1u;
    return evicted ? 2 : 0;
}

WASM_EXPORT DWORD lfr_lru_del(QWORD key) {
    DWORD b;
    DWORD idx;
    lfr_lru_ensure_init();
    b = lfr_lru_hash(key);
    idx = lfr_lru_find_node(key, b);
    if (idx == LFR_LRU_NONE) {
        return 0u;
    }
    lfr_lru_list_unlink(idx);
    lfr_lru_hash_unlink(idx);
    g_lru.nodes[idx].in_use = 0u;
    g_lru.nodes[idx].key = 0u;
    g_lru.nodes[idx].val = 0u;
    g_lru.nodes[idx].lru_next = g_lru.free_head;
    g_lru.free_head = idx;
    g_lru.size -= 1u;
    g_lru.deletes += 1u;
    return 1u;
}

WASM_EXPORT DWORD lfr_lru_evict_one(QWORD *out_key, QWORD *out_val) {
    DWORD idx;
    lfr_lru_ensure_init();
    idx = g_lru.lru_tail;
    if (idx == LFR_LRU_NONE) {
        return 0u;
    }
    if (out_key != NULL) {
        *out_key = g_lru.nodes[idx].key;
    }
    if (out_val != NULL) {
        *out_val = g_lru.nodes[idx].val;
    }
    g_lru.last_evicted_key = g_lru.nodes[idx].key;
    g_lru.last_evicted_val = g_lru.nodes[idx].val;
    lfr_lru_list_unlink(idx);
    lfr_lru_hash_unlink(idx);
    g_lru.nodes[idx].in_use = 0u;
    g_lru.nodes[idx].key = 0u;
    g_lru.nodes[idx].val = 0u;
    g_lru.nodes[idx].lru_next = g_lru.free_head;
    g_lru.free_head = idx;
    g_lru.size -= 1u;
    g_lru.evictions += 1u;
    return 1u;
}

WASM_EXPORT DWORD lfr_lru_mru_key(QWORD *out_key) {
    lfr_lru_ensure_init();
    if (g_lru.lru_head == LFR_LRU_NONE) {
        return 0u;
    }
    if (out_key != NULL) {
        *out_key = g_lru.nodes[g_lru.lru_head].key;
    }
    return 1u;
}

WASM_EXPORT DWORD lfr_lru_lru_key(QWORD *out_key) {
    lfr_lru_ensure_init();
    if (g_lru.lru_tail == LFR_LRU_NONE) {
        return 0u;
    }
    if (out_key != NULL) {
        *out_key = g_lru.nodes[g_lru.lru_tail].key;
    }
    return 1u;
}

WASM_EXPORT QWORD lfr_lru_hits(void) {
    lfr_lru_ensure_init();
    return g_lru.hits;
}

WASM_EXPORT QWORD lfr_lru_misses(void) {
    lfr_lru_ensure_init();
    return g_lru.misses;
}

WASM_EXPORT QWORD lfr_lru_inserts(void) {
    lfr_lru_ensure_init();
    return g_lru.inserts;
}

WASM_EXPORT QWORD lfr_lru_updates(void) {
    lfr_lru_ensure_init();
    return g_lru.updates;
}

WASM_EXPORT QWORD lfr_lru_evictions(void) {
    lfr_lru_ensure_init();
    return g_lru.evictions;
}

WASM_EXPORT QWORD lfr_lru_deletes(void) {
    lfr_lru_ensure_init();
    return g_lru.deletes;
}

WASM_EXPORT QWORD lfr_lru_last_evicted_key(void) {
    lfr_lru_ensure_init();
    return g_lru.last_evicted_key;
}

WASM_EXPORT QWORD lfr_lru_last_evicted_val(void) {
    lfr_lru_ensure_init();
    return g_lru.last_evicted_val;
}

WASM_EXPORT DWORD lfr_lru_hit_rate_bp(void) {
    QWORD total;
    lfr_lru_ensure_init();
    total = g_lru.hits + g_lru.misses;
    if (total == 0u) {
        return 0u;
    }
    return (DWORD)((g_lru.hits * 10000ULL) / total);
}

/* ============================================================================
 * 4. Module / Scratch Interop Exports
 * ============================================================================ */

WASM_EXPORT DWORD lfr_version(void) {
    return LFR_VERSION;
}

WASM_EXPORT BYTE *lfr_scratch_ptr(void) {
    return &g_scratch[0];
}

WASM_EXPORT DWORD lfr_scratch_cap(void) {
    return LFR_SCRATCH_CAP;
}

WASM_EXPORT void lfr_reset_all(void) {
    lfr_ring_reset();
    lfr_slab_reset();
    lfr_lru_clear();
    lfr_memzero(g_scratch, sizeof(g_scratch));
}
