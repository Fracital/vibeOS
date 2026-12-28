/*
 * Standalone freestanding wasm32 probabilistic data structures suite.
 *
 * Structures:
 *   - Bloom Filter (Kirsch-Mitzenmacher double hashing, optimal m/k helpers,
 *     add, may_contain, merge, popcount)
 *   - Counting Bloom Filter (4-bit saturating counters, add, remove,
 *     may_contain, min_count)
 *   - HyperLogLog cardinality estimator (p=14, 16384 registers, harmonic mean
 *     with linear counting small-range correction, add, estimate, merge)
 *   - Count-Min Sketch (d=4, w=1024 uint32 saturating counters, add,
 *     estimate, merge, clear)
 *
 * Hash and mixing primitives:
 *   - FNV-1a 64-bit (unseeded and seeded)
 *   - MurmurHash3_x86_32 and MurmurHash3 fmix32 / fmix64
 *   - SplitMix64 finalizer
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large pools and scratch buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/libm imports emitted (-fno-builtin + volatile loops).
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

/* ---- Constants ---- */

#define BH_VERSION          0x00010000u
#define BH_SCRATCH_CAP      65536u

#define BH_FNV64_OFFSET     0xcbf29ce484222325ULL
#define BH_FNV64_PRIME      0x100000001b3ULL

#define BH_LN2              0.693147180559945309417232121458176568
#define BH_INV_LN2          1.442695040888963407359924681001892137
#define BH_SQRT2            1.414213562373095048801688724209698079
#define BH_SQRT_HALF        0.707106781186547524400844362104849039

#define BH_BLOOM_MAX_SLOTS  8u
#define BH_BLOOM_MAX_BYTES  16384u
#define BH_BLOOM_MAX_BITS   (BH_BLOOM_MAX_BYTES * 8u)
#define BH_BLOOM_MAX_HASHES 32u

#define BH_CBF_MAX_SLOTS    4u
#define BH_CBF_MAX_COUNTERS 65536u
#define BH_CBF_MAX_BYTES    (BH_CBF_MAX_COUNTERS / 2u)
#define BH_CBF_MAX_HASHES   32u
#define BH_CBF_COUNTER_MAX  15u

#define BH_HLL_MAX_SLOTS    4u
#define BH_HLL_P            14u
#define BH_HLL_M            (1u << BH_HLL_P)
#define BH_HLL_MAX_RANK     ((64u - BH_HLL_P) + 1u)
#define BH_HLL_ALPHA_M      (0.7213 / (1.0 + (1.079 / (double)BH_HLL_M)))

#define BH_CMS_MAX_SLOTS    4u
#define BH_CMS_D            4u
#define BH_CMS_W            1024u

/* ---- Data structures ---- */

typedef struct {
    BYTE     in_use;
    DWORD    num_bits;
    DWORD    num_bytes;
    DWORD    num_hashes;
    DWORD    item_count;
    BYTE     bits[BH_BLOOM_MAX_BYTES];
} BhBloomSlot;

typedef struct {
    BYTE     in_use;
    DWORD    num_counters;
    DWORD    num_bytes;
    DWORD    num_hashes;
    DWORD    item_count;
    BYTE     counters[BH_CBF_MAX_BYTES];
} BhCbfSlot;

typedef struct {
    BYTE     in_use;
    BYTE     regs[BH_HLL_M];
} BhHllSlot;

typedef struct {
    BYTE     in_use;
    QWORD    total;
    DWORD    cells[BH_CMS_D * BH_CMS_W];
} BhCmsSlot;

/* ---- Static storage (avoid 64 KiB wasm32 stack overflow) ---- */

static BYTE        g_scratch[BH_SCRATCH_CAP];
static BhBloomSlot g_blooms[BH_BLOOM_MAX_SLOTS];
static BhCbfSlot   g_cbfs[BH_CBF_MAX_SLOTS];
static BhHllSlot   g_hlls[BH_HLL_MAX_SLOTS];
static BhCmsSlot   g_cmss[BH_CMS_MAX_SLOTS];

static const QWORD g_cms_seeds[BH_CMS_D] = {
    0x9e3779b97f4a7c15ULL,
    0xbf58476d1ce4e5b9ULL,
    0x94d049bb133111ebULL,
    0xd6e8feb86659fd93ULL
};

/* ---- Volatile memory helpers (prevent clang emitting memset/memcpy imports) ---- */

INTERNAL void bh_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL DWORD bh_load_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL DWORD bh_rotl32(DWORD x, unsigned int r) {
    return (x << r) | (x >> (32u - r));
}

INTERNAL DWORD bh_popcount8(BYTE x) {
    DWORD c = 0u;
    DWORD v = (DWORD)x;
    while (v != 0u) {
        v &= (v - 1u);
        c++;
    }
    return c;
}

INTERNAL DWORD bh_clz64(QWORD x) {
    DWORD n = 0u;
    if (x == 0ULL) {
        return 64u;
    }
    if ((x & 0xffffffff00000000ULL) == 0ULL) { n += 32u; x <<= 32; }
    if ((x & 0xffff000000000000ULL) == 0ULL) { n += 16u; x <<= 16; }
    if ((x & 0xff00000000000000ULL) == 0ULL) { n += 8u;  x <<= 8; }
    if ((x & 0xf000000000000000ULL) == 0ULL) { n += 4u;  x <<= 4; }
    if ((x & 0xc000000000000000ULL) == 0ULL) { n += 2u;  x <<= 2; }
    if ((x & 0x8000000000000000ULL) == 0ULL) { n += 1u; }
    return n;
}

/* ---- Freestanding IEEE-754 double math (zero libm imports) ---- */

typedef union {
    double d;
    QWORD  u;
} BhDoubleBits;

INTERNAL double bh_exp2_int(LONG e) {
    BhDoubleBits b;
    LONG biased = e + 1023;
    if (biased <= 0) {
        return 0.0;
    }
    if (biased >= 2047) {
        b.u = 0x7ff0000000000000ULL;
        return b.d;
    }
    b.u = ((QWORD)biased) << 52;
    return b.d;
}

INTERNAL double bh_ln(double x) {
    BhDoubleBits b;
    LONG exp2;
    double m;
    double t;
    double t2;
    double term;
    double sum;
    DWORD i;

    if (x <= 0.0) {
        return -1.0e308;
    }
    if (x == 1.0) {
        return 0.0;
    }

    b.d = x;
    exp2 = (LONG)((b.u >> 52) & 0x7ffULL) - 1023;
    b.u = (b.u & 0x000fffffffffffffULL) | (1023ULL << 52);
    m = b.d;

    /* Keep mantissa near 1.0 for rapid convergence of atanh series. */
    if (m > BH_SQRT2) {
        m *= 0.5;
        exp2 += 1;
    } else if (m < BH_SQRT_HALF) {
        m *= 2.0;
        exp2 -= 1;
    }

    t = (m - 1.0) / (m + 1.0);
    t2 = t * t;
    term = t;
    sum = t;
    for (i = 3u; i <= 21u; i += 2u) {
        term *= t2;
        sum += term / (double)i;
    }
    return (2.0 * sum) + ((double)exp2 * BH_LN2);
}

INTERNAL double bh_pow_int(double base, DWORD exp) {
    double result = 1.0;
    double b = base;
    DWORD e = exp;
    while (e != 0u) {
        if ((e & 1u) != 0u) {
            result *= b;
        }
        e >>= 1;
        if (e != 0u) {
            b *= b;
        }
    }
    return result;
}

INTERNAL DWORD bh_ceil_u32(double x) {
    DWORD i;
    if (x <= 0.0) {
        return 0u;
    }
    if (x >= 4294967295.0) {
        return 4294967295u;
    }
    i = (DWORD)x;
    return ((double)i < x) ? (i + 1u) : i;
}

INTERNAL DWORD bh_round_u32(double x) {
    if (x <= 0.0) {
        return 0u;
    }
    if (x >= 4294967295.0) {
        return 4294967295u;
    }
    return (DWORD)(x + 0.5);
}

/* ---- Hash and mixing exports ---- */

WASM_EXPORT QWORD bh_splitmix64(QWORD x) {
    x += 0x9e3779b97f4a7c15ULL;
    x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
    x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
    return x ^ (x >> 31);
}

WASM_EXPORT DWORD bh_murmur3_fmix32(DWORD h) {
    h ^= h >> 16;
    h *= 0x85ebca6bu;
    h ^= h >> 13;
    h *= 0xc2b2ae35u;
    h ^= h >> 16;
    return h;
}

WASM_EXPORT QWORD bh_murmur3_fmix64(QWORD k) {
    k ^= k >> 33;
    k *= 0xff51afd7ed558ccdULL;
    k ^= k >> 33;
    k *= 0xc4ceb9fe1a85ec53ULL;
    k ^= k >> 33;
    return k;
}

WASM_EXPORT QWORD bh_fnv1a_64_seed(const BYTE *data, DWORD len, QWORD seed) {
    QWORD h = seed;
    DWORD i;
    if (data == NULL) {
        return h;
    }
    for (i = 0u; i < len; i++) {
        h ^= (QWORD)data[i];
        h *= BH_FNV64_PRIME;
    }
    return h;
}

WASM_EXPORT QWORD bh_fnv1a_64(const BYTE *data, DWORD len) {
    return bh_fnv1a_64_seed(data, len, BH_FNV64_OFFSET);
}

WASM_EXPORT DWORD bh_murmur3_32(const BYTE *data, DWORD len, DWORD seed) {
    static const DWORD c1 = 0xcc9e2d51u;
    static const DWORD c2 = 0x1b873593u;
    DWORD h1 = seed;
    DWORD nblocks = len >> 2;
    DWORD i;
    DWORD k1;
    const BYTE *tail;

    if (data == NULL) {
        return bh_murmur3_fmix32(h1);
    }

    for (i = 0u; i < nblocks; i++) {
        k1 = bh_load_le32(data + (i << 2));
        k1 *= c1;
        k1 = bh_rotl32(k1, 15u);
        k1 *= c2;
        h1 ^= k1;
        h1 = bh_rotl32(h1, 13u);
        h1 = (h1 * 5u) + 0xe6546b64u;
    }

    tail = data + (nblocks << 2);
    k1 = 0u;
    switch (len & 3u) {
        case 3u: k1 ^= (DWORD)tail[2] << 16; /* fall through */
        case 2u: k1 ^= (DWORD)tail[1] << 8;  /* fall through */
        case 1u:
            k1 ^= (DWORD)tail[0];
            k1 *= c1;
            k1 = bh_rotl32(k1, 15u);
            k1 *= c2;
            h1 ^= k1;
            break;
        default:
            break;
    }

    h1 ^= len;
    return bh_murmur3_fmix32(h1);
}

INTERNAL void bh_hash_pair_bytes(const BYTE *data, DWORD len, QWORD *h1, QWORD *h2) {
    QWORD a = bh_fnv1a_64_seed(data, len, BH_FNV64_OFFSET);
    QWORD b = bh_fnv1a_64_seed(data, len, 0x9e3779b97f4a7c15ULL ^ (QWORD)len);
    DWORD m = bh_murmur3_32(data, len, 0x243f6a88u);
    *h1 = bh_splitmix64(a ^ ((QWORD)m << 32));
    *h2 = bh_murmur3_fmix64(b ^ ((QWORD)m) ^ *h1) | 1ULL;
}

INTERNAL void bh_hash_pair_u64(QWORD value, QWORD *h1, QWORD *h2) {
    *h1 = bh_splitmix64(value);
    *h2 = bh_murmur3_fmix64(value ^ 0x9e3779b97f4a7c15ULL) | 1ULL;
}

INTERNAL QWORD bh_hash_single_bytes(const BYTE *data, DWORD len) {
    QWORD h1, h2;
    bh_hash_pair_bytes(data, len, &h1, &h2);
    return h1 ^ bh_splitmix64(h2);
}

INTERNAL QWORD bh_hash_single_u64(QWORD value) {
    return bh_murmur3_fmix64(bh_splitmix64(value));
}

/* ---- Metadata and scratch exports ---- */

WASM_EXPORT DWORD bh_version(void) {
    return BH_VERSION;
}

WASM_EXPORT BYTE *bh_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD bh_scratch_cap(void) {
    return BH_SCRATCH_CAP;
}

/* ---- Bloom Filter ---- */

WASM_EXPORT DWORD bh_bloom_optimal_bits(DWORD expected_items, double false_pos_rate) {
    double n;
    double p;
    double denom;
    double m;
    if (expected_items == 0u) {
        return 64u;
    }
    p = false_pos_rate;
    if (p <= 1.0e-12) {
        p = 1.0e-12;
    }
    if (p >= 0.999999) {
        p = 0.999999;
    }
    n = (double)expected_items;
    denom = BH_LN2 * BH_LN2;
    m = (-n * bh_ln(p)) / denom;
    return bh_ceil_u32(m);
}

WASM_EXPORT DWORD bh_bloom_optimal_hashes(DWORD num_bits, DWORD expected_items) {
    double k;
    DWORD r;
    if (expected_items == 0u || num_bits == 0u) {
        return 1u;
    }
    k = ((double)num_bits / (double)expected_items) * BH_LN2;
    r = bh_round_u32(k);
    if (r < 1u) {
        r = 1u;
    }
    if (r > BH_BLOOM_MAX_HASHES) {
        r = BH_BLOOM_MAX_HASHES;
    }
    return r;
}

INTERNAL BhBloomSlot *bh_bloom_get(LONG id) {
    if (id < 0 || (DWORD)id >= BH_BLOOM_MAX_SLOTS) {
        return NULL;
    }
    if (!g_blooms[id].in_use) {
        return NULL;
    }
    return &g_blooms[id];
}

WASM_EXPORT LONG bh_bloom_create(DWORD num_bits, DWORD num_hashes) {
    DWORD i;
    DWORD bits;
    DWORD bytes;
    DWORD k;

    if (num_bits == 0u) {
        bits = 64u;
    } else if (num_bits > BH_BLOOM_MAX_BITS) {
        return -1;
    } else {
        bits = num_bits;
    }
    bytes = (bits + 7u) >> 3;
    bits = bytes << 3;
    if (bytes > BH_BLOOM_MAX_BYTES) {
        return -1;
    }

    k = num_hashes;
    if (k < 1u) {
        k = 1u;
    } else if (k > BH_BLOOM_MAX_HASHES) {
        k = BH_BLOOM_MAX_HASHES;
    }

    for (i = 0u; i < BH_BLOOM_MAX_SLOTS; i++) {
        if (!g_blooms[i].in_use) {
            bh_memzero(g_blooms[i].bits, bytes);
            g_blooms[i].in_use = 1u;
            g_blooms[i].num_bits = bits;
            g_blooms[i].num_bytes = bytes;
            g_blooms[i].num_hashes = k;
            g_blooms[i].item_count = 0u;
            return (LONG)i;
        }
    }
    return -1;
}

WASM_EXPORT LONG bh_bloom_create_optimal(DWORD expected_items, double false_pos_rate) {
    DWORD m = bh_bloom_optimal_bits(expected_items, false_pos_rate);
    DWORD k;
    if (m > BH_BLOOM_MAX_BITS) {
        m = BH_BLOOM_MAX_BITS;
    }
    k = bh_bloom_optimal_hashes(m, expected_items);
    return bh_bloom_create(m, k);
}

WASM_EXPORT void bh_bloom_destroy(LONG id) {
    BhBloomSlot *s = bh_bloom_get(id);
    if (s != NULL) {
        s->in_use = 0u;
        s->num_bits = 0u;
        s->num_bytes = 0u;
        s->num_hashes = 0u;
        s->item_count = 0u;
    }
}

WASM_EXPORT void bh_bloom_clear(LONG id) {
    BhBloomSlot *s = bh_bloom_get(id);
    if (s != NULL) {
        bh_memzero(s->bits, s->num_bytes);
        s->item_count = 0u;
    }
}

INTERNAL void bh_bloom_add_pair(BhBloomSlot *s, QWORD h1, QWORD h2) {
    DWORD i;
    DWORD m = s->num_bits;
    QWORD a = h1 % (QWORD)m;
    QWORD b = h2 % (QWORD)m;
    if (b == 0ULL) {
        b = 1ULL;
    }
    for (i = 0u; i < s->num_hashes; i++) {
        DWORD idx = (DWORD)((a + ((QWORD)i * b)) % (QWORD)m);
        s->bits[idx >> 3] |= (BYTE)(1u << (idx & 7u));
    }
    s->item_count++;
}

INTERNAL DWORD bh_bloom_check_pair(const BhBloomSlot *s, QWORD h1, QWORD h2) {
    DWORD i;
    DWORD m = s->num_bits;
    QWORD a = h1 % (QWORD)m;
    QWORD b = h2 % (QWORD)m;
    if (b == 0ULL) {
        b = 1ULL;
    }
    for (i = 0u; i < s->num_hashes; i++) {
        DWORD idx = (DWORD)((a + ((QWORD)i * b)) % (QWORD)m);
        if ((s->bits[idx >> 3] & (BYTE)(1u << (idx & 7u))) == 0u) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT LONG bh_bloom_add(LONG id, const BYTE *data, DWORD len) {
    BhBloomSlot *s = bh_bloom_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return -1;
    }
    bh_hash_pair_bytes(data, len, &h1, &h2);
    bh_bloom_add_pair(s, h1, h2);
    return 0;
}

WASM_EXPORT LONG bh_bloom_add_u64(LONG id, QWORD value) {
    BhBloomSlot *s = bh_bloom_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return -1;
    }
    bh_hash_pair_u64(value, &h1, &h2);
    bh_bloom_add_pair(s, h1, h2);
    return 0;
}

WASM_EXPORT DWORD bh_bloom_may_contain(LONG id, const BYTE *data, DWORD len) {
    BhBloomSlot *s = bh_bloom_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return 0u;
    }
    bh_hash_pair_bytes(data, len, &h1, &h2);
    return bh_bloom_check_pair(s, h1, h2);
}

WASM_EXPORT DWORD bh_bloom_may_contain_u64(LONG id, QWORD value) {
    BhBloomSlot *s = bh_bloom_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return 0u;
    }
    bh_hash_pair_u64(value, &h1, &h2);
    return bh_bloom_check_pair(s, h1, h2);
}

WASM_EXPORT LONG bh_bloom_merge(LONG dst_id, LONG src_id) {
    BhBloomSlot *dst = bh_bloom_get(dst_id);
    BhBloomSlot *src = bh_bloom_get(src_id);
    DWORD i;
    if (dst == NULL || src == NULL) {
        return -1;
    }
    if (dst->num_bits != src->num_bits || dst->num_hashes != src->num_hashes) {
        return -1;
    }
    for (i = 0u; i < dst->num_bytes; i++) {
        dst->bits[i] |= src->bits[i];
    }
    dst->item_count += src->item_count;
    return 0;
}

WASM_EXPORT DWORD bh_bloom_popcount(LONG id) {
    BhBloomSlot *s = bh_bloom_get(id);
    DWORD i;
    DWORD total = 0u;
    if (s == NULL) {
        return 0u;
    }
    for (i = 0u; i < s->num_bytes; i++) {
        total += bh_popcount8(s->bits[i]);
    }
    return total;
}

WASM_EXPORT double bh_bloom_estimated_fp(LONG id) {
    BhBloomSlot *s = bh_bloom_get(id);
    DWORD pop;
    double fill;
    if (s == NULL || s->num_bits == 0u) {
        return 0.0;
    }
    pop = bh_bloom_popcount(id);
    fill = (double)pop / (double)s->num_bits;
    return bh_pow_int(fill, s->num_hashes);
}

WASM_EXPORT DWORD bh_bloom_num_bits(LONG id) {
    BhBloomSlot *s = bh_bloom_get(id);
    return (s != NULL) ? s->num_bits : 0u;
}

WASM_EXPORT DWORD bh_bloom_num_hashes(LONG id) {
    BhBloomSlot *s = bh_bloom_get(id);
    return (s != NULL) ? s->num_hashes : 0u;
}

WASM_EXPORT DWORD bh_bloom_item_count(LONG id) {
    BhBloomSlot *s = bh_bloom_get(id);
    return (s != NULL) ? s->item_count : 0u;
}

WASM_EXPORT BYTE *bh_bloom_get_data_ptr(LONG id) {
    BhBloomSlot *s = bh_bloom_get(id);
    return (s != NULL) ? s->bits : NULL;
}

WASM_EXPORT DWORD bh_bloom_get_data_len(LONG id) {
    BhBloomSlot *s = bh_bloom_get(id);
    return (s != NULL) ? s->num_bytes : 0u;
}

/* ---- Counting Bloom Filter (4-bit saturating counters) ---- */

INTERNAL BhCbfSlot *bh_cbf_get(LONG id) {
    if (id < 0 || (DWORD)id >= BH_CBF_MAX_SLOTS) {
        return NULL;
    }
    if (!g_cbfs[id].in_use) {
        return NULL;
    }
    return &g_cbfs[id];
}

INTERNAL BYTE bh_cbf_get_nibble(const BhCbfSlot *s, DWORD idx) {
    BYTE packed = s->counters[idx >> 1];
    return ((idx & 1u) == 0u) ? (BYTE)(packed & 0x0fu) : (BYTE)((packed >> 4) & 0x0fu);
}

INTERNAL void bh_cbf_set_nibble(BhCbfSlot *s, DWORD idx, BYTE val) {
    DWORD byte_idx = idx >> 1;
    BYTE v = (BYTE)(val & 0x0fu);
    if ((idx & 1u) == 0u) {
        s->counters[byte_idx] = (BYTE)((s->counters[byte_idx] & 0xf0u) | v);
    } else {
        s->counters[byte_idx] = (BYTE)((s->counters[byte_idx] & 0x0fu) | (BYTE)(v << 4));
    }
}

WASM_EXPORT LONG bh_cbf_create(DWORD num_counters, DWORD num_hashes) {
    DWORD i;
    DWORD count;
    DWORD bytes;
    DWORD k;

    if (num_counters == 0u) {
        count = 64u;
    } else if (num_counters > BH_CBF_MAX_COUNTERS) {
        return -1;
    } else {
        count = num_counters;
    }
    if ((count & 1u) != 0u) {
        count += 1u;
    }
    bytes = count >> 1;
    if (bytes > BH_CBF_MAX_BYTES) {
        return -1;
    }

    k = num_hashes;
    if (k < 1u) {
        k = 1u;
    } else if (k > BH_CBF_MAX_HASHES) {
        k = BH_CBF_MAX_HASHES;
    }

    for (i = 0u; i < BH_CBF_MAX_SLOTS; i++) {
        if (!g_cbfs[i].in_use) {
            bh_memzero(g_cbfs[i].counters, bytes);
            g_cbfs[i].in_use = 1u;
            g_cbfs[i].num_counters = count;
            g_cbfs[i].num_bytes = bytes;
            g_cbfs[i].num_hashes = k;
            g_cbfs[i].item_count = 0u;
            return (LONG)i;
        }
    }
    return -1;
}

WASM_EXPORT void bh_cbf_destroy(LONG id) {
    BhCbfSlot *s = bh_cbf_get(id);
    if (s != NULL) {
        s->in_use = 0u;
        s->num_counters = 0u;
        s->num_bytes = 0u;
        s->num_hashes = 0u;
        s->item_count = 0u;
    }
}

WASM_EXPORT void bh_cbf_clear(LONG id) {
    BhCbfSlot *s = bh_cbf_get(id);
    if (s != NULL) {
        bh_memzero(s->counters, s->num_bytes);
        s->item_count = 0u;
    }
}

INTERNAL void bh_cbf_add_pair(BhCbfSlot *s, QWORD h1, QWORD h2) {
    DWORD i;
    DWORD m = s->num_counters;
    QWORD a = h1 % (QWORD)m;
    QWORD b = h2 % (QWORD)m;
    if (b == 0ULL) {
        b = 1ULL;
    }
    for (i = 0u; i < s->num_hashes; i++) {
        DWORD idx = (DWORD)((a + ((QWORD)i * b)) % (QWORD)m);
        BYTE c = bh_cbf_get_nibble(s, idx);
        if (c < BH_CBF_COUNTER_MAX) {
            bh_cbf_set_nibble(s, idx, (BYTE)(c + 1u));
        }
    }
    s->item_count++;
}

INTERNAL DWORD bh_cbf_min_pair(const BhCbfSlot *s, QWORD h1, QWORD h2) {
    DWORD i;
    DWORD m = s->num_counters;
    QWORD a = h1 % (QWORD)m;
    QWORD b = h2 % (QWORD)m;
    DWORD min_c = BH_CBF_COUNTER_MAX;
    if (b == 0ULL) {
        b = 1ULL;
    }
    for (i = 0u; i < s->num_hashes; i++) {
        DWORD idx = (DWORD)((a + ((QWORD)i * b)) % (QWORD)m);
        DWORD c = (DWORD)bh_cbf_get_nibble(s, idx);
        if (c < min_c) {
            min_c = c;
        }
    }
    return min_c;
}

INTERNAL LONG bh_cbf_remove_pair(BhCbfSlot *s, QWORD h1, QWORD h2) {
    DWORD i;
    DWORD m = s->num_counters;
    QWORD a = h1 % (QWORD)m;
    QWORD b = h2 % (QWORD)m;
    if (bh_cbf_min_pair(s, h1, h2) == 0u) {
        return 0;
    }
    if (b == 0ULL) {
        b = 1ULL;
    }
    for (i = 0u; i < s->num_hashes; i++) {
        DWORD idx = (DWORD)((a + ((QWORD)i * b)) % (QWORD)m);
        BYTE c = bh_cbf_get_nibble(s, idx);
        /* Saturating counters at 15 stay pinned on decrement to avoid false negatives. */
        if (c > 0u && c < BH_CBF_COUNTER_MAX) {
            bh_cbf_set_nibble(s, idx, (BYTE)(c - 1u));
        }
    }
    if (s->item_count > 0u) {
        s->item_count--;
    }
    return 1;
}

WASM_EXPORT LONG bh_cbf_add(LONG id, const BYTE *data, DWORD len) {
    BhCbfSlot *s = bh_cbf_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return -1;
    }
    bh_hash_pair_bytes(data, len, &h1, &h2);
    bh_cbf_add_pair(s, h1, h2);
    return 0;
}

WASM_EXPORT LONG bh_cbf_add_u64(LONG id, QWORD value) {
    BhCbfSlot *s = bh_cbf_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return -1;
    }
    bh_hash_pair_u64(value, &h1, &h2);
    bh_cbf_add_pair(s, h1, h2);
    return 0;
}

WASM_EXPORT LONG bh_cbf_remove(LONG id, const BYTE *data, DWORD len) {
    BhCbfSlot *s = bh_cbf_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return -1;
    }
    bh_hash_pair_bytes(data, len, &h1, &h2);
    return bh_cbf_remove_pair(s, h1, h2);
}

WASM_EXPORT LONG bh_cbf_remove_u64(LONG id, QWORD value) {
    BhCbfSlot *s = bh_cbf_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return -1;
    }
    bh_hash_pair_u64(value, &h1, &h2);
    return bh_cbf_remove_pair(s, h1, h2);
}

WASM_EXPORT DWORD bh_cbf_may_contain(LONG id, const BYTE *data, DWORD len) {
    BhCbfSlot *s = bh_cbf_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return 0u;
    }
    bh_hash_pair_bytes(data, len, &h1, &h2);
    return (bh_cbf_min_pair(s, h1, h2) > 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD bh_cbf_may_contain_u64(LONG id, QWORD value) {
    BhCbfSlot *s = bh_cbf_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return 0u;
    }
    bh_hash_pair_u64(value, &h1, &h2);
    return (bh_cbf_min_pair(s, h1, h2) > 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD bh_cbf_min_count(LONG id, const BYTE *data, DWORD len) {
    BhCbfSlot *s = bh_cbf_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return 0u;
    }
    bh_hash_pair_bytes(data, len, &h1, &h2);
    return bh_cbf_min_pair(s, h1, h2);
}

WASM_EXPORT DWORD bh_cbf_nonzero_count(LONG id) {
    BhCbfSlot *s = bh_cbf_get(id);
    DWORD i;
    DWORD nz = 0u;
    if (s == NULL) {
        return 0u;
    }
    for (i = 0u; i < s->num_bytes; i++) {
        BYTE b = s->counters[i];
        if ((b & 0x0fu) != 0u) { nz++; }
        if ((b & 0xf0u) != 0u) { nz++; }
    }
    return nz;
}

WASM_EXPORT DWORD bh_cbf_num_counters(LONG id) {
    BhCbfSlot *s = bh_cbf_get(id);
    return (s != NULL) ? s->num_counters : 0u;
}

WASM_EXPORT DWORD bh_cbf_num_hashes(LONG id) {
    BhCbfSlot *s = bh_cbf_get(id);
    return (s != NULL) ? s->num_hashes : 0u;
}

WASM_EXPORT BYTE *bh_cbf_get_data_ptr(LONG id) {
    BhCbfSlot *s = bh_cbf_get(id);
    return (s != NULL) ? s->counters : NULL;
}

/* ---- HyperLogLog (p=14, 16384 registers) ---- */

INTERNAL BhHllSlot *bh_hll_get(LONG id) {
    if (id < 0 || (DWORD)id >= BH_HLL_MAX_SLOTS) {
        return NULL;
    }
    if (!g_hlls[id].in_use) {
        return NULL;
    }
    return &g_hlls[id];
}

WASM_EXPORT LONG bh_hll_create(void) {
    DWORD i;
    for (i = 0u; i < BH_HLL_MAX_SLOTS; i++) {
        if (!g_hlls[i].in_use) {
            bh_memzero(g_hlls[i].regs, BH_HLL_M);
            g_hlls[i].in_use = 1u;
            return (LONG)i;
        }
    }
    return -1;
}

WASM_EXPORT void bh_hll_destroy(LONG id) {
    BhHllSlot *s = bh_hll_get(id);
    if (s != NULL) {
        s->in_use = 0u;
    }
}

WASM_EXPORT void bh_hll_clear(LONG id) {
    BhHllSlot *s = bh_hll_get(id);
    if (s != NULL) {
        bh_memzero(s->regs, BH_HLL_M);
    }
}

INTERNAL void bh_hll_add_hash(BhHllSlot *s, QWORD h) {
    DWORD idx = (DWORD)(h >> (64u - BH_HLL_P));
    QWORD w = h << BH_HLL_P;
    DWORD rho;
    if (w == 0ULL) {
        rho = BH_HLL_MAX_RANK;
    } else {
        rho = bh_clz64(w) + 1u;
        if (rho > BH_HLL_MAX_RANK) {
            rho = BH_HLL_MAX_RANK;
        }
    }
    if ((BYTE)rho > s->regs[idx]) {
        s->regs[idx] = (BYTE)rho;
    }
}

WASM_EXPORT LONG bh_hll_add(LONG id, const BYTE *data, DWORD len) {
    BhHllSlot *s = bh_hll_get(id);
    if (s == NULL) {
        return -1;
    }
    bh_hll_add_hash(s, bh_hash_single_bytes(data, len));
    return 0;
}

WASM_EXPORT LONG bh_hll_add_u64(LONG id, QWORD value) {
    BhHllSlot *s = bh_hll_get(id);
    if (s == NULL) {
        return -1;
    }
    bh_hll_add_hash(s, bh_hash_single_u64(value));
    return 0;
}

WASM_EXPORT double bh_hll_estimate(LONG id) {
    BhHllSlot *s = bh_hll_get(id);
    DWORD i;
    DWORD zeros = 0u;
    double sum = 0.0;
    double est;
    double m = (double)BH_HLL_M;

    if (s == NULL) {
        return 0.0;
    }

    for (i = 0u; i < BH_HLL_M; i++) {
        BYTE r = s->regs[i];
        if (r == 0u) {
            zeros++;
            sum += 1.0;
        } else {
            sum += bh_exp2_int(-(LONG)r);
        }
    }

    est = (BH_HLL_ALPHA_M * m * m) / sum;
    if (est <= (2.5 * m) && zeros > 0u) {
        est = m * bh_ln(m / (double)zeros);
    }
    return est;
}

WASM_EXPORT LONG bh_hll_merge(LONG dst_id, LONG src_id) {
    BhHllSlot *dst = bh_hll_get(dst_id);
    BhHllSlot *src = bh_hll_get(src_id);
    DWORD i;
    if (dst == NULL || src == NULL) {
        return -1;
    }
    for (i = 0u; i < BH_HLL_M; i++) {
        if (src->regs[i] > dst->regs[i]) {
            dst->regs[i] = src->regs[i];
        }
    }
    return 0;
}

WASM_EXPORT DWORD bh_hll_nonzero_registers(LONG id) {
    BhHllSlot *s = bh_hll_get(id);
    DWORD i;
    DWORD nz = 0u;
    if (s == NULL) {
        return 0u;
    }
    for (i = 0u; i < BH_HLL_M; i++) {
        if (s->regs[i] != 0u) {
            nz++;
        }
    }
    return nz;
}

WASM_EXPORT DWORD bh_hll_num_registers(void) {
    return BH_HLL_M;
}

WASM_EXPORT DWORD bh_hll_precision(void) {
    return BH_HLL_P;
}

WASM_EXPORT BYTE *bh_hll_get_data_ptr(LONG id) {
    BhHllSlot *s = bh_hll_get(id);
    return (s != NULL) ? s->regs : NULL;
}

/* ---- Count-Min Sketch (d=4, w=1024 uint32 counters) ---- */

INTERNAL BhCmsSlot *bh_cms_get(LONG id) {
    if (id < 0 || (DWORD)id >= BH_CMS_MAX_SLOTS) {
        return NULL;
    }
    if (!g_cmss[id].in_use) {
        return NULL;
    }
    return &g_cmss[id];
}

INTERNAL DWORD bh_cms_col(QWORD h1, QWORD h2, DWORD row) {
    QWORD mixed = bh_splitmix64((h1 ^ g_cms_seeds[row]) + ((QWORD)(row + 1u) * h2));
    return (DWORD)(mixed & (QWORD)(BH_CMS_W - 1u));
}

WASM_EXPORT LONG bh_cms_create(void) {
    DWORD i;
    for (i = 0u; i < BH_CMS_MAX_SLOTS; i++) {
        if (!g_cmss[i].in_use) {
            bh_memzero(g_cmss[i].cells, sizeof(g_cmss[i].cells));
            g_cmss[i].total = 0ULL;
            g_cmss[i].in_use = 1u;
            return (LONG)i;
        }
    }
    return -1;
}

WASM_EXPORT void bh_cms_destroy(LONG id) {
    BhCmsSlot *s = bh_cms_get(id);
    if (s != NULL) {
        s->in_use = 0u;
        s->total = 0ULL;
    }
}

WASM_EXPORT void bh_cms_clear(LONG id) {
    BhCmsSlot *s = bh_cms_get(id);
    if (s != NULL) {
        bh_memzero(s->cells, sizeof(s->cells));
        s->total = 0ULL;
    }
}

INTERNAL DWORD bh_cms_add_pair(BhCmsSlot *s, QWORD h1, QWORD h2, DWORD count) {
    DWORD r;
    DWORD min_val = 0xffffffffu;
    for (r = 0u; r < BH_CMS_D; r++) {
        DWORD col = bh_cms_col(h1, h2, r);
        DWORD idx = (r * BH_CMS_W) + col;
        DWORD cur = s->cells[idx];
        DWORD next;
        if (0xffffffffu - cur < count) {
            next = 0xffffffffu;
        } else {
            next = cur + count;
        }
        s->cells[idx] = next;
        if (next < min_val) {
            min_val = next;
        }
    }
    s->total += (QWORD)count;
    return min_val;
}

INTERNAL DWORD bh_cms_estimate_pair(const BhCmsSlot *s, QWORD h1, QWORD h2) {
    DWORD r;
    DWORD min_val = 0xffffffffu;
    for (r = 0u; r < BH_CMS_D; r++) {
        DWORD col = bh_cms_col(h1, h2, r);
        DWORD v = s->cells[(r * BH_CMS_W) + col];
        if (v < min_val) {
            min_val = v;
        }
    }
    return min_val;
}

WASM_EXPORT DWORD bh_cms_add(LONG id, const BYTE *data, DWORD len, DWORD count) {
    BhCmsSlot *s = bh_cms_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return 0u;
    }
    bh_hash_pair_bytes(data, len, &h1, &h2);
    return bh_cms_add_pair(s, h1, h2, count);
}

WASM_EXPORT DWORD bh_cms_add_u64(LONG id, QWORD value, DWORD count) {
    BhCmsSlot *s = bh_cms_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return 0u;
    }
    bh_hash_pair_u64(value, &h1, &h2);
    return bh_cms_add_pair(s, h1, h2, count);
}

WASM_EXPORT DWORD bh_cms_estimate(LONG id, const BYTE *data, DWORD len) {
    BhCmsSlot *s = bh_cms_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return 0u;
    }
    bh_hash_pair_bytes(data, len, &h1, &h2);
    return bh_cms_estimate_pair(s, h1, h2);
}

WASM_EXPORT DWORD bh_cms_estimate_u64(LONG id, QWORD value) {
    BhCmsSlot *s = bh_cms_get(id);
    QWORD h1, h2;
    if (s == NULL) {
        return 0u;
    }
    bh_hash_pair_u64(value, &h1, &h2);
    return bh_cms_estimate_pair(s, h1, h2);
}

WASM_EXPORT LONG bh_cms_merge(LONG dst_id, LONG src_id) {
    BhCmsSlot *dst = bh_cms_get(dst_id);
    BhCmsSlot *src = bh_cms_get(src_id);
    DWORD i;
    DWORD total_cells = BH_CMS_D * BH_CMS_W;
    if (dst == NULL || src == NULL) {
        return -1;
    }
    for (i = 0u; i < total_cells; i++) {
        DWORD a = dst->cells[i];
        DWORD b = src->cells[i];
        dst->cells[i] = (0xffffffffu - a < b) ? 0xffffffffu : (a + b);
    }
    dst->total += src->total;
    return 0;
}

WASM_EXPORT QWORD bh_cms_total_count(LONG id) {
    BhCmsSlot *s = bh_cms_get(id);
    return (s != NULL) ? s->total : 0ULL;
}

WASM_EXPORT DWORD bh_cms_depth(void) {
    return BH_CMS_D;
}

WASM_EXPORT DWORD bh_cms_width(void) {
    return BH_CMS_W;
}

WASM_EXPORT DWORD *bh_cms_get_data_ptr(LONG id) {
    BhCmsSlot *s = bh_cms_get(id);
    return (s != NULL) ? s->cells : NULL;
}
