/*
 * NT 5.1 QoS Generic Packet Classifier (msgpc.sys) freestanding C -> WASM port.
 *
 * Real NT 5.1 source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/qos/pclass/gpc/gpcdef.h   (states, object types, blocks, timer wheels)
 *   - net/qos/pclass/gpc/gpcmap.h   (handle mapping prototypes)
 *   - net/qos/pclass/gpc/gpcmap.c   (AllocateHandle, FreeHandle, Suspend/Resume, GetHandleObject*)
 *   - net/qos/pclass/gpc/gpcdb.c    (GpcSpecificCallback, generic/specific DB, CF handle table)
 *   - net/qos/pclass/gpc/gpchlp.c   (CreateNew*Block, AssignNewClientIndex, GpcCalcHash)
 *   - public/internal/net/inc/gpcifc.h (CF IDs, protocol templates, GPC_IP_PATTERN, GPC_STATUS_*)
 *   - net/qos/inc/ntddgpc.h         (PROTOCOL_STAT, CF_STAT, GPC_STAT)
 */

#include <stdint.h>

#ifdef __wasm__
#define QOSGPC_EXPORT __attribute__((used, visibility("default")))
#else
#define QOSGPC_EXPORT
#endif

/* -------------------------------------------------------------------------
 * Real NT 5.1 constants from gpcifc.h
 * ------------------------------------------------------------------------- */

#define GPC_PROTOCOL_TEMPLATE_IP            0u
#define GPC_PROTOCOL_TEMPLATE_IPX           1u
#define GPC_PROTOCOL_TEMPLATE_MAX           2u
#define GPC_PROTOCOL_TEMPLATE_NOT_SPECIFIED 0xFFFFFFFFu

#define GPC_MAJOR_VERSION                   2u
#define GPC_PRIORITY_MAX                    16u
#define GPC_PRIORITY_IPSEC                  2u

#define GPC_CF_QOS                          0u
#define GPC_CF_IPSEC_OUT                    1u
#define GPC_CF_IPSEC_IN                     2u
#define GPC_CF_FILTER                       3u
#define GPC_CF_CLASS_MAP                    4u
#define GPC_CF_MAX                          5u

#define GPC_FLAGS_FRAGMENT                  0x00000001u
#define GPC_INVALID_HANDLE                  0u

/* NTSTATUS-mapped GPC_STATUS_* codes from gpcifc.h */
#define GPC_STATUS_SUCCESS                  0x00000000u
#define GPC_STATUS_PENDING                  0x00000103u
#define GPC_STATUS_FAILURE                  0xC0000001u
#define GPC_STATUS_RESOURCES                0xC000009Au
#define GPC_STATUS_NOTREADY                 0xC00000A3u
#define GPC_STATUS_NOT_FOUND                0xC0000225u
#define GPC_STATUS_CONFLICT                 0xC0000035u
#define GPC_STATUS_INVALID_HANDLE           0xC0000008u
#define GPC_STATUS_INVALID_PARAMETER        0xC000000Du
#define GPC_STATUS_NOT_SUPPORTED            0xC00000BBu
#define GPC_STATUS_NOT_EMPTY                0xC0000101u
#define GPC_STATUS_TOO_MANY_HANDLES         0xC000011Fu
#define GPC_STATUS_NOT_IMPLEMENTED          0xC0000002u
#define GPC_STATUS_INSUFFICIENT_BUFFER      0xC0000023u
#define GPC_STATUS_NO_MEMORY                0xC0000017u
#define GPC_STATUS_IGNORED                  0x00000001u

/* -------------------------------------------------------------------------
 * Real NT 5.1 constants and enums from gpcdef.h
 * ------------------------------------------------------------------------- */

#define MAX_CLIENTS_CTX_PER_BLOB            8u
#define MAX_PATTERN_SIZE                    24u /* sizeof(GPC_IP_PATTERN) == sizeof(GPC_IPX_PATTERN) */

#define PATTERN_SPECIFIC                    0x00000001u
#define PATTERN_AUTO                        0x00000002u
#define PATTERN_REMOVE_CB_BLOB              0x00000004u

#define PATTERN_TIMEOUT                     60000u
#define AUTO_PATTERN_ENTRY_TIMEOUT          300000u
#define NUMBER_OF_WHEELS                    (AUTO_PATTERN_ENTRY_TIMEOUT / PATTERN_TIMEOUT) /* 5 */

#define GPC_ERROR_INIT_MAIN                 0x00010000u
#define GPC_ERROR_INIT_IOCTL                0x00020000u
#define GPC_FLAGS_USERMODE_CLIENT           0x80000000u

#define SHUTDOWN_DELETE_DEVICE              0x00000100u
#define SHUTDOWN_DELETE_SYMLINK             0x00000200u

/* Hash magic constant from gpchlp.c:GpcCalcHash */
#define GPC_CALC_HASH_MAGIC                 0x9E4155B9u

/* GPC_STATE from gpcdef.h */
#define GPC_STATE_READY                     0u
#define GPC_STATE_INIT                      1u
#define GPC_STATE_ADD                       2u
#define GPC_STATE_MODIFY                    3u
#define GPC_STATE_REMOVE                    4u
#define GPC_STATE_FORCE_REMOVE              5u
#define GPC_STATE_DELETE                    6u
#define GPC_STATE_INVALID                   7u
#define GPC_STATE_NOTREADY                  8u
#define GPC_STATE_ERROR                     9u
#define GPC_STATE_PENDING                   10u

/* GPC_COMPLETION_OP from gpcdef.h */
#define OP_ANY_CFINFO                       0u
#define OP_ADD_CFINFO                       1u
#define OP_MODIFY_CFINFO                    2u
#define OP_REMOVE_CFINFO                    3u

/* GPC_ENUM_OBJECT_TYPE from gpcdef.h */
#define GPC_ENUM_INVALID                    0u
#define GPC_ENUM_CLIENT_TYPE                1u
#define GPC_ENUM_CFINFO_TYPE                2u
#define GPC_ENUM_PATTERN_TYPE               3u

/* Standard IPv4 protocol numbers for packet classification helpers */
#define IPPROTO_ICMP                        1u
#define IPPROTO_TCP                         6u
#define IPPROTO_UDP                         17u
#define IPPROTO_RSVP                        46u
#define IPPROTO_GRE                         47u
#define IPPROTO_ESP                         50u
#define IPPROTO_AH                          51u

/* Traffic class hints returned by gpc_classify_well_known_port */
#define GPC_TCLASS_BEST_EFFORT              0u
#define GPC_TCLASS_CONTROL                  1u
#define GPC_TCLASS_INTERACTIVE              2u
#define GPC_TCLASS_STREAMING                3u
#define GPC_TCLASS_BULK                     4u
#define GPC_TCLASS_SECURITY                 5u

/* Static table capacities (kept in BSS, never on the 64 KiB wasm stack) */
#define MAX_HANDLES                         256u
#define MAX_CLIENTS                         32u
#define MAX_BLOBS                           64u
#define MAX_BLOB_DATA_SIZE                  64u
#define MAX_GENERIC_PATTERNS                64u
#define MAX_SPECIFIC_PATTERNS               128u
#define LOOKUP_CACHE_SIZE                   64u /* power of two */
#define LOOKUP_CACHE_MASK                   (LOOKUP_CACHE_SIZE - 1u)

/* Handle bit layout: bits 0..11 = slot+1 (1..256), bits 12..31 = generation (1..0xFFFFF) */
#define HANDLE_SLOT_MASK                    0x00000FFFu
#define HANDLE_GEN_SHIFT                    12u
#define HANDLE_GEN_MASK                     0x000FFFFFu

/* -------------------------------------------------------------------------
 * Real NT 5.1 structure mirrors
 * ------------------------------------------------------------------------- */

/* PROTOCOL_STAT from ntddgpc.h */
typedef struct {
    uint32_t CreatedSp;
    uint32_t DeletedSp;
    uint32_t RejectedSp;
    uint32_t CurrentSp;

    uint32_t CreatedGp;
    uint32_t DeletedGp;
    uint32_t RejectedGp;
    uint32_t CurrentGp;

    uint32_t CreatedAp;
    uint32_t DeletedAp;
    uint32_t RejectedAp;
    uint32_t CurrentAp;

    uint32_t ClassificationRequests;
    uint32_t PatternsClassified;
    uint32_t PacketsClassified;

    uint32_t DerefPattern2Zero;
    uint32_t FirstFragsCount;
    uint32_t LastFragsCount;

    uint32_t InsertedPH;
    uint32_t RemovedPH;

    uint32_t InsertedRz;
    uint32_t RemovedRz;

    uint32_t InsertedCH;
    uint32_t RemovedCH;
} gpc_protocol_stat_t;

/* CF_STAT from ntddgpc.h */
typedef struct {
    uint32_t CreatedBlobs;
    uint32_t ModifiedBlobs;
    uint32_t DeletedBlobs;
    uint32_t RejectedBlobs;
    uint32_t CurrentBlobs;
    uint32_t DerefBlobs2Zero;
} gpc_cf_stat_t;

/* GPC_STAT from ntddgpc.h */
typedef struct {
    uint32_t CreatedCf;
    uint32_t DeletedCf;
    uint32_t RejectedCf;
    uint32_t CurrentCf;

    uint32_t InsertedHF;
    uint32_t RemovedHF;

    gpc_cf_stat_t CfStat[GPC_CF_MAX];
    gpc_protocol_stat_t ProtocolStat[GPC_PROTOCOL_TEMPLATE_MAX];
} gpc_stat_t;

/* Handle mapping entry modeled on handfact.h / gpcmap.c */
typedef struct {
    uint32_t in_use;
    uint32_t suspended;
    uint32_t generation;
    uint32_t obj_type;
    uint32_t obj_index;
    uint32_t ref_count;
} gpc_handle_entry_t;

/* CF_BLOCK from gpcdef.h */
typedef struct {
    uint32_t active;
    uint32_t assigned_index;
    uint32_t num_clients;
    uint32_t client_indexes; /* bitmask over MAX_CLIENTS_CTX_PER_BLOB */
    uint32_t max_priorities;
    uint32_t flags;
} gpc_cf_block_t;

/* CLIENT_BLOCK from gpcdef.h */
typedef struct {
    uint32_t in_use;
    uint32_t obj_type;
    uint32_t cf_id;
    uint32_t assigned_index;
    uint32_t flags;
    uint32_t state;
    uint32_t ref_count;
    uint32_t client_ctx;
    uint32_t cl_handle;
} gpc_client_block_t;

/* BLOB_BLOCK from gpcdef.h */
typedef struct {
    uint32_t in_use;
    uint32_t obj_type;
    uint32_t cf_id;
    uint32_t state;
    uint32_t flags;
    uint32_t ref_count;
    uint32_t owner_client_handle;
    uint32_t owner_client_ctx;
    uint32_t cl_handle;
    uint32_t client_data_size;
    uint32_t client_ctx_slots[MAX_CLIENTS_CTX_PER_BLOB];
    uint8_t  data[MAX_BLOB_DATA_SIZE];
} gpc_blob_block_t;

/* Generic pattern entry (Rhizome DB entry per CF and priority in gpcdb.c) */
typedef struct {
    uint32_t in_use;
    uint32_t obj_type;
    uint32_t state;
    uint32_t flags;
    uint32_t cf_id;
    uint32_t protocol_template;
    uint32_t priority;
    uint32_t mask_bits;       /* popcount of mask for specificity scoring */
    uint32_t client_handle;
    uint32_t blob_handle;
    uint32_t cl_handle;
    uint32_t ref_count;
    uint8_t  pattern[MAX_PATTERN_SIZE];
    uint8_t  mask[MAX_PATTERN_SIZE];
} gpc_generic_pattern_t;

/* Specific pattern entry (PatHashTable + CLASSIFICATION_BLOCK in gpcdb.c) */
typedef struct {
    uint32_t in_use;
    uint32_t obj_type;
    uint32_t state;
    uint32_t flags;
    uint32_t protocol_template;
    uint32_t hash;
    uint32_t cl_handle;
    uint32_t class_handle;
    uint32_t wheel_index;
    uint32_t ttl;
    uint32_t ref_count;
    uint32_t blob_handles[GPC_CF_MAX]; /* arpBlobBlock[GPC_CF_MAX] */
    uint8_t  pattern[MAX_PATTERN_SIZE];
} gpc_specific_pattern_t;

/* Direct-mapped packet classification lookup cache entry */
typedef struct {
    uint32_t valid;
    uint32_t cf_id;
    uint32_t protocol_template;
    uint32_t hash;
    uint32_t blob_handle;
    uint32_t pattern_handle;
    uint32_t priority;
    uint32_t mask_bits;
    uint8_t  pattern[MAX_PATTERN_SIZE];
} gpc_cache_entry_t;

/* -------------------------------------------------------------------------
 * Static module state (BSS)
 * ------------------------------------------------------------------------- */

static uint32_t g_initialized;
static uint32_t g_next_class_handle;
static uint32_t g_cache_epoch;
static uint32_t g_cache_hits;
static uint32_t g_cache_misses;
static uint32_t g_current_wheel[GPC_PROTOCOL_TEMPLATE_MAX];
static uint32_t g_last_match_pattern;
static uint32_t g_last_match_priority;
static uint32_t g_last_match_mask_bits;
static uint32_t g_last_match_blob;
static uint32_t g_last_match_source; /* 0 = none, 1 = cache, 2 = specific, 3 = generic */

static gpc_stat_t g_stat;
static gpc_handle_entry_t g_handles[MAX_HANDLES];
static gpc_cf_block_t g_cfs[GPC_CF_MAX];
static gpc_client_block_t g_clients[MAX_CLIENTS];
static gpc_blob_block_t g_blobs[MAX_BLOBS];
static gpc_generic_pattern_t g_generic_patterns[MAX_GENERIC_PATTERNS];
static gpc_specific_pattern_t g_specific_patterns[MAX_SPECIFIC_PATTERNS];
static gpc_cache_entry_t g_lookup_cache[LOOKUP_CACHE_SIZE];

/* Exported scratch buffers for JS callers passing 24-byte patterns/masks/blobs */
static uint8_t g_scratch_pattern[MAX_PATTERN_SIZE];
static uint8_t g_scratch_mask[MAX_PATTERN_SIZE];
static uint8_t g_scratch_blob[MAX_BLOB_DATA_SIZE];

/* -------------------------------------------------------------------------
 * Freestanding byte helpers (no libc builtins)
 * ------------------------------------------------------------------------- */

static void gpc_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void gpc_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t gpc_equal_bytes(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t gpc_read_u32_le(const uint8_t *buf, uint32_t off) {
    return ((uint32_t)buf[off]) |
           ((uint32_t)buf[off + 1u] << 8) |
           ((uint32_t)buf[off + 2u] << 16) |
           ((uint32_t)buf[off + 3u] << 24);
}

static void gpc_write_u32_le(uint8_t *buf, uint32_t off, uint32_t val) {
    buf[off]      = (uint8_t)(val & 0xFFu);
    buf[off + 1u] = (uint8_t)((val >> 8) & 0xFFu);
    buf[off + 2u] = (uint8_t)((val >> 16) & 0xFFu);
    buf[off + 3u] = (uint8_t)((val >> 24) & 0xFFu);
}

static void gpc_write_u16_le(uint8_t *buf, uint32_t off, uint32_t val) {
    buf[off]      = (uint8_t)(val & 0xFFu);
    buf[off + 1u] = (uint8_t)((val >> 8) & 0xFFu);
}

static uint32_t gpc_popcount_u8(uint8_t v) {
    uint32_t count = 0u;
    uint32_t x = (uint32_t)v;
    while (x != 0u) {
        count += (x & 1u);
        x >>= 1;
    }
    return count;
}

static uint32_t gpc_count_mask_bits(const uint8_t *mask, uint32_t len) {
    uint32_t i;
    uint32_t total = 0u;
    for (i = 0u; i < len; i++) {
        total += gpc_popcount_u8(mask[i]);
    }
    return total;
}

static uint32_t gpc_pattern_matches_mask(
    const uint8_t *pkt,
    const uint8_t *pat,
    const uint8_t *mask,
    uint32_t len
) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if ((pkt[i] & mask[i]) != (pat[i] & mask[i])) {
            return 0u;
        }
    }
    return 1u;
}

/* -------------------------------------------------------------------------
 * Lookup cache helpers
 * ------------------------------------------------------------------------- */

static void gpc_cache_clear_internal(void) {
    uint32_t i;
    for (i = 0u; i < LOOKUP_CACHE_SIZE; i++) {
        g_lookup_cache[i].valid = 0u;
    }
    g_cache_epoch++;
}

static void gpc_cache_store(
    uint32_t cf_id,
    uint32_t proto_template,
    uint32_t hash,
    const uint8_t *pkt,
    uint32_t blob_handle,
    uint32_t pattern_handle,
    uint32_t priority,
    uint32_t mask_bits
) {
    uint32_t idx = (hash ^ (cf_id * 0x9E3779B1u) ^ proto_template) & LOOKUP_CACHE_MASK;
    gpc_cache_entry_t *e = &g_lookup_cache[idx];
    e->valid = 1u;
    e->cf_id = cf_id;
    e->protocol_template = proto_template;
    e->hash = hash;
    e->blob_handle = blob_handle;
    e->pattern_handle = pattern_handle;
    e->priority = priority;
    e->mask_bits = mask_bits;
    gpc_copy_bytes(e->pattern, pkt, MAX_PATTERN_SIZE);
}

static uint32_t gpc_cache_lookup(
    uint32_t cf_id,
    uint32_t proto_template,
    uint32_t hash,
    const uint8_t *pkt,
    uint32_t *out_blob,
    uint32_t *out_pattern,
    uint32_t *out_priority,
    uint32_t *out_mask_bits
) {
    uint32_t idx = (hash ^ (cf_id * 0x9E3779B1u) ^ proto_template) & LOOKUP_CACHE_MASK;
    const gpc_cache_entry_t *e = &g_lookup_cache[idx];
    if (e->valid != 0u &&
        e->cf_id == cf_id &&
        e->protocol_template == proto_template &&
        e->hash == hash &&
        gpc_equal_bytes(e->pattern, pkt, MAX_PATTERN_SIZE) != 0u) {
        *out_blob = e->blob_handle;
        *out_pattern = e->pattern_handle;
        *out_priority = e->priority;
        *out_mask_bits = e->mask_bits;
        return 1u;
    }
    return 0u;
}

/* -------------------------------------------------------------------------
 * Handle mapping table (modeled on gpcmap.c: Allocate/Free/Suspend/Resume/Get)
 * ------------------------------------------------------------------------- */

static uint32_t gpc_make_handle(uint32_t slot, uint32_t gen) {
    return ((slot + 1u) & HANDLE_SLOT_MASK) | ((gen & HANDLE_GEN_MASK) << HANDLE_GEN_SHIFT);
}

static uint32_t gpc_handle_alloc_internal(uint32_t obj_type, uint32_t obj_index) {
    uint32_t i;
    for (i = 0u; i < MAX_HANDLES; i++) {
        if (g_handles[i].in_use == 0u) {
            uint32_t gen = g_handles[i].generation + 1u;
            if (gen == 0u || gen > HANDLE_GEN_MASK) {
                gen = 1u;
            }
            g_handles[i].in_use = 1u;
            g_handles[i].suspended = 0u;
            g_handles[i].generation = gen;
            g_handles[i].obj_type = obj_type;
            g_handles[i].obj_index = obj_index;
            g_handles[i].ref_count = 1u;
            g_stat.InsertedHF++;
            return gpc_make_handle(i, gen);
        }
    }
    return GPC_INVALID_HANDLE;
}

static int32_t gpc_handle_resolve(uint32_t handle, uint32_t expected_type, uint32_t allow_suspended) {
    uint32_t raw_slot;
    uint32_t gen;
    uint32_t slot;
    const gpc_handle_entry_t *e;

    if (handle == GPC_INVALID_HANDLE) {
        return -1;
    }
    raw_slot = handle & HANDLE_SLOT_MASK;
    if (raw_slot == 0u || raw_slot > MAX_HANDLES) {
        return -1;
    }
    slot = raw_slot - 1u;
    gen = (handle >> HANDLE_GEN_SHIFT) & HANDLE_GEN_MASK;
    e = &g_handles[slot];
    if (e->in_use == 0u || e->generation != gen) {
        return -1;
    }
    if (allow_suspended == 0u && e->suspended != 0u) {
        return -1;
    }
    if (expected_type != GPC_ENUM_INVALID && e->obj_type != expected_type) {
        return -1;
    }
    return (int32_t)slot;
}

static uint32_t gpc_handle_free_internal(uint32_t handle) {
    int32_t slot = gpc_handle_resolve(handle, GPC_ENUM_INVALID, 1u);
    if (slot < 0) {
        return GPC_STATUS_INVALID_HANDLE;
    }
    g_handles[slot].in_use = 0u;
    g_handles[slot].suspended = 0u;
    g_handles[slot].obj_type = GPC_ENUM_INVALID;
    g_handles[slot].obj_index = 0u;
    g_handles[slot].ref_count = 0u;
    g_stat.RemovedHF++;
    return GPC_STATUS_SUCCESS;
}

/* -------------------------------------------------------------------------
 * Real hash algorithm from gpchlp.c:GpcCalcHash
 * ------------------------------------------------------------------------- */

QOSGPC_EXPORT uint32_t gpc_calc_hash(uint32_t proto_template, uint32_t pattern_ptr) {
    const uint8_t *p;
    uint32_t key = 0xFFFFFFFFu;
    uint32_t temp;

    if (pattern_ptr == 0u) {
        return 0xFFFFFFFFu;
    }
    p = (const uint8_t *)(uintptr_t)pattern_ptr;

    if (proto_template == GPC_PROTOCOL_TEMPLATE_IP) {
        /* GPC_IP_PATTERN offsets: SrcAddr=8, DstAddr=12, S_un.S_Spi=16, ProtocolId=20 */
        uint32_t src_addr = gpc_read_u32_le(p, 8u);
        uint32_t dst_addr = gpc_read_u32_le(p, 12u);
        uint32_t spi = gpc_read_u32_le(p, 16u);
        uint32_t proto_id = (uint32_t)p[20u];
        temp = (src_addr << 16) ^ (src_addr >> 16) ^ dst_addr ^ proto_id ^ spi;
        key = temp * GPC_CALC_HASH_MAGIC;
    } else if (proto_template == GPC_PROTOCOL_TEMPLATE_IPX) {
        uint32_t c0 = gpc_read_u32_le(p, 0u);
        uint32_t c1 = gpc_read_u32_le(p, 4u);
        uint32_t c2 = gpc_read_u32_le(p, 8u);
        uint32_t c3 = gpc_read_u32_le(p, 12u);
        uint32_t c4 = gpc_read_u32_le(p, 16u);
        uint32_t c5 = gpc_read_u32_le(p, 20u);
        temp = (c0 << 16) ^ (c0 >> 16) ^
               (c1 << 16) ^ (c1 >> 16) ^
               (c2 << 16) ^ (c2 >> 16) ^
               c3 ^ c4 ^ c5;
        key = temp * GPC_CALC_HASH_MAGIC;
    } else {
        return 0xFFFFFFFFu;
    }

    if (key == 0xFFFFFFFFu) {
        key = 0u;
    }
    return key;
}

QOSGPC_EXPORT uint32_t gpc_calc_ip_hash(
    uint32_t src_addr,
    uint32_t dst_addr,
    uint32_t src_port,
    uint32_t dst_port,
    uint8_t proto_id
) {
    uint32_t spi = (src_port & 0xFFFFu) | ((dst_port & 0xFFFFu) << 16);
    uint32_t temp = (src_addr << 16) ^ (src_addr >> 16) ^ dst_addr ^ (uint32_t)proto_id ^ spi;
    uint32_t key = temp * GPC_CALC_HASH_MAGIC;
    if (key == 0xFFFFFFFFu) {
        key = 0u;
    }
    return key;
}

/* -------------------------------------------------------------------------
 * Pattern construction & scoring helpers
 * ------------------------------------------------------------------------- */

QOSGPC_EXPORT void gpc_encode_ip_pattern(
    uint8_t *dst,
    uint32_t iface_id,
    uint32_t src_addr,
    uint32_t dst_addr,
    uint32_t src_port,
    uint32_t dst_port,
    uint8_t proto_id
) {
    gpc_zero_bytes(dst, MAX_PATTERN_SIZE);
    gpc_write_u32_le(dst, 0u, iface_id);
    gpc_write_u32_le(dst, 4u, 0u); /* LinkId */
    gpc_write_u32_le(dst, 8u, src_addr);
    gpc_write_u32_le(dst, 12u, dst_addr);
    gpc_write_u16_le(dst, 16u, src_port);
    gpc_write_u16_le(dst, 18u, dst_port);
    dst[20u] = proto_id;
}

QOSGPC_EXPORT uint32_t gpc_score_mask_specificity(uint32_t mask_ptr, uint32_t len) {
    if (mask_ptr == 0u || len > MAX_PATTERN_SIZE) {
        return 0u;
    }
    return gpc_count_mask_bits((const uint8_t *)(uintptr_t)mask_ptr, len);
}

QOSGPC_EXPORT uint32_t gpc_match_pattern_bytes(
    uint32_t pkt_ptr,
    uint32_t pat_ptr,
    uint32_t mask_ptr,
    uint32_t len
) {
    if (pkt_ptr == 0u || pat_ptr == 0u || mask_ptr == 0u || len > MAX_PATTERN_SIZE) {
        return 0u;
    }
    return gpc_pattern_matches_mask(
        (const uint8_t *)(uintptr_t)pkt_ptr,
        (const uint8_t *)(uintptr_t)pat_ptr,
        (const uint8_t *)(uintptr_t)mask_ptr,
        len
    );
}

/* -------------------------------------------------------------------------
 * Initialization & scratch buffer accessors
 * ------------------------------------------------------------------------- */

QOSGPC_EXPORT uint32_t gpc_reset(void) {
    uint32_t i;

    gpc_zero_bytes((uint8_t *)&g_stat, (uint32_t)sizeof(g_stat));
    gpc_zero_bytes((uint8_t *)g_handles, (uint32_t)sizeof(g_handles));
    gpc_zero_bytes((uint8_t *)g_cfs, (uint32_t)sizeof(g_cfs));
    gpc_zero_bytes((uint8_t *)g_clients, (uint32_t)sizeof(g_clients));
    gpc_zero_bytes((uint8_t *)g_blobs, (uint32_t)sizeof(g_blobs));
    gpc_zero_bytes((uint8_t *)g_generic_patterns, (uint32_t)sizeof(g_generic_patterns));
    gpc_zero_bytes((uint8_t *)g_specific_patterns, (uint32_t)sizeof(g_specific_patterns));
    gpc_zero_bytes((uint8_t *)g_lookup_cache, (uint32_t)sizeof(g_lookup_cache));
    gpc_zero_bytes(g_scratch_pattern, MAX_PATTERN_SIZE);
    gpc_zero_bytes(g_scratch_mask, MAX_PATTERN_SIZE);
    gpc_zero_bytes(g_scratch_blob, MAX_BLOB_DATA_SIZE);

    for (i = 0u; i < GPC_PROTOCOL_TEMPLATE_MAX; i++) {
        g_current_wheel[i] = 0u;
    }

    g_next_class_handle = 1u;
    g_cache_epoch = 1u;
    g_cache_hits = 0u;
    g_cache_misses = 0u;
    g_last_match_pattern = 0u;
    g_last_match_priority = GPC_PRIORITY_MAX;
    g_last_match_mask_bits = 0u;
    g_last_match_blob = 0u;
    g_last_match_source = 0u;
    g_initialized = 1u;
    return GPC_STATUS_SUCCESS;
}

QOSGPC_EXPORT uint32_t gpc_init(void) {
    if (g_initialized != 0u) {
        return GPC_STATUS_SUCCESS;
    }
    return gpc_reset();
}

QOSGPC_EXPORT uint32_t gpc_get_version(void) {
    return GPC_MAJOR_VERSION;
}

QOSGPC_EXPORT uint32_t gpc_get_pattern_buf(void) {
    return (uint32_t)(uintptr_t)g_scratch_pattern;
}

QOSGPC_EXPORT uint32_t gpc_get_mask_buf(void) {
    return (uint32_t)(uintptr_t)g_scratch_mask;
}

QOSGPC_EXPORT uint32_t gpc_get_blob_buf(void) {
    return (uint32_t)(uintptr_t)g_scratch_blob;
}

QOSGPC_EXPORT uint32_t gpc_get_stats_ptr(void) {
    return (uint32_t)(uintptr_t)&g_stat;
}

/* -------------------------------------------------------------------------
 * Exported handle mapping wrappers (gpcmap.c)
 * ------------------------------------------------------------------------- */

QOSGPC_EXPORT uint32_t gpc_handle_allocate(uint32_t obj_type, uint32_t obj_index) {
    if (g_initialized == 0u) {
        gpc_reset();
    }
    if (obj_type != GPC_ENUM_CLIENT_TYPE &&
        obj_type != GPC_ENUM_CFINFO_TYPE &&
        obj_type != GPC_ENUM_PATTERN_TYPE) {
        return GPC_INVALID_HANDLE;
    }
    return gpc_handle_alloc_internal(obj_type, obj_index);
}

QOSGPC_EXPORT uint32_t gpc_handle_suspend(uint32_t handle) {
    int32_t slot = gpc_handle_resolve(handle, GPC_ENUM_INVALID, 1u);
    if (slot < 0) {
        return GPC_STATUS_INVALID_HANDLE;
    }
    g_handles[slot].suspended = 1u;
    return GPC_STATUS_SUCCESS;
}

QOSGPC_EXPORT uint32_t gpc_handle_resume(uint32_t handle) {
    int32_t slot = gpc_handle_resolve(handle, GPC_ENUM_INVALID, 1u);
    if (slot < 0) {
        return GPC_STATUS_INVALID_HANDLE;
    }
    g_handles[slot].suspended = 0u;
    return GPC_STATUS_SUCCESS;
}

QOSGPC_EXPORT uint32_t gpc_handle_free(uint32_t handle) {
    return gpc_handle_free_internal(handle);
}

QOSGPC_EXPORT uint32_t gpc_handle_get_type(uint32_t handle) {
    int32_t slot = gpc_handle_resolve(handle, GPC_ENUM_INVALID, 0u);
    if (slot < 0) {
        return GPC_ENUM_INVALID;
    }
    return g_handles[slot].obj_type;
}

QOSGPC_EXPORT uint32_t gpc_handle_get_index(uint32_t handle, uint32_t expected_type) {
    int32_t slot = gpc_handle_resolve(handle, expected_type, 0u);
    if (slot < 0) {
        return 0xFFFFFFFFu;
    }
    return g_handles[slot].obj_index;
}

QOSGPC_EXPORT uint32_t gpc_handle_add_ref(uint32_t handle, uint32_t expected_type) {
    int32_t slot = gpc_handle_resolve(handle, expected_type, 0u);
    if (slot < 0) {
        return 0u;
    }
    g_handles[slot].ref_count++;
    return g_handles[slot].ref_count;
}

/* -------------------------------------------------------------------------
 * Classification Family (CF) & Client registration (gpcdef.h / gpchlp.c)
 * ------------------------------------------------------------------------- */

QOSGPC_EXPORT uint32_t gpc_cf_ensure(uint32_t cf_id, uint32_t max_priorities) {
    gpc_cf_block_t *cf;
    if (g_initialized == 0u) {
        gpc_reset();
    }
    if (cf_id >= GPC_CF_MAX || max_priorities == 0u || max_priorities > GPC_PRIORITY_MAX) {
        g_stat.RejectedCf++;
        return GPC_STATUS_INVALID_PARAMETER;
    }
    cf = &g_cfs[cf_id];
    if (cf->active == 0u) {
        cf->active = 1u;
        cf->assigned_index = cf_id;
        cf->num_clients = 0u;
        cf->client_indexes = 0u;
        cf->max_priorities = max_priorities;
        cf->flags = 0u;
        g_stat.CreatedCf++;
        g_stat.CurrentCf++;
    } else if (max_priorities > cf->max_priorities) {
        cf->max_priorities = max_priorities;
    }
    return GPC_STATUS_SUCCESS;
}

/* AssignNewClientIndex from gpchlp.c */
static int32_t gpc_assign_new_client_index(gpc_cf_block_t *cf) {
    uint32_t i;
    for (i = 0u; i < MAX_CLIENTS_CTX_PER_BLOB; i++) {
        uint32_t bit = 1u << i;
        if ((cf->client_indexes & bit) == 0u) {
            cf->client_indexes |= bit;
            return (int32_t)i;
        }
    }
    return -1;
}

QOSGPC_EXPORT uint32_t gpc_client_register(
    uint32_t cf_id,
    uint32_t flags,
    uint32_t max_priorities,
    uint32_t client_ctx
) {
    uint32_t i;
    int32_t cidx;
    uint32_t h;
    gpc_cf_block_t *cf;

    if (g_initialized == 0u) {
        gpc_reset();
    }
    if (cf_id >= GPC_CF_MAX) {
        return GPC_INVALID_HANDLE;
    }
    if (max_priorities == 0u) {
        max_priorities = GPC_PRIORITY_MAX;
    }
    if (gpc_cf_ensure(cf_id, max_priorities) != GPC_STATUS_SUCCESS) {
        return GPC_INVALID_HANDLE;
    }

    cf = &g_cfs[cf_id];
    cidx = gpc_assign_new_client_index(cf);
    if (cidx < 0) {
        return GPC_INVALID_HANDLE;
    }

    for (i = 0u; i < MAX_CLIENTS; i++) {
        if (g_clients[i].in_use == 0u) {
            h = gpc_handle_alloc_internal(GPC_ENUM_CLIENT_TYPE, i);
            if (h == GPC_INVALID_HANDLE) {
                cf->client_indexes &= ~(1u << (uint32_t)cidx);
                return GPC_INVALID_HANDLE;
            }
            g_clients[i].in_use = 1u;
            g_clients[i].obj_type = GPC_ENUM_CLIENT_TYPE;
            g_clients[i].cf_id = cf_id;
            g_clients[i].assigned_index = (uint32_t)cidx;
            g_clients[i].flags = flags;
            g_clients[i].state = GPC_STATE_READY;
            g_clients[i].ref_count = 1u;
            g_clients[i].client_ctx = client_ctx;
            g_clients[i].cl_handle = h;
            cf->num_clients++;
            return h;
        }
    }

    cf->client_indexes &= ~(1u << (uint32_t)cidx);
    return GPC_INVALID_HANDLE;
}

QOSGPC_EXPORT uint32_t gpc_client_deregister(uint32_t client_handle) {
    int32_t slot = gpc_handle_resolve(client_handle, GPC_ENUM_CLIENT_TYPE, 1u);
    gpc_client_block_t *cl;
    gpc_cf_block_t *cf;
    uint32_t i;

    if (slot < 0) {
        return GPC_STATUS_INVALID_HANDLE;
    }
    cl = &g_clients[g_handles[slot].obj_index];

    /* Reject if client still owns active blobs or patterns */
    for (i = 0u; i < MAX_BLOBS; i++) {
        if (g_blobs[i].in_use != 0u && g_blobs[i].owner_client_handle == client_handle) {
            return GPC_STATUS_NOT_EMPTY;
        }
    }
    for (i = 0u; i < MAX_GENERIC_PATTERNS; i++) {
        if (g_generic_patterns[i].in_use != 0u && g_generic_patterns[i].client_handle == client_handle) {
            return GPC_STATUS_NOT_EMPTY;
        }
    }

    cf = &g_cfs[cl->cf_id];
    cf->client_indexes &= ~(1u << cl->assigned_index);
    if (cf->num_clients > 0u) {
        cf->num_clients--;
    }
    if (cf->num_clients == 0u && cf->active != 0u) {
        cf->active = 0u;
        g_stat.DeletedCf++;
        if (g_stat.CurrentCf > 0u) {
            g_stat.CurrentCf--;
        }
    }

    cl->state = GPC_STATE_DELETE;
    cl->in_use = 0u;
    cl->cl_handle = GPC_INVALID_HANDLE;
    gpc_handle_free_internal(client_handle);
    return GPC_STATUS_SUCCESS;
}

QOSGPC_EXPORT uint32_t gpc_client_get_cf(uint32_t client_handle) {
    int32_t slot = gpc_handle_resolve(client_handle, GPC_ENUM_CLIENT_TYPE, 0u);
    if (slot < 0) {
        return 0xFFFFFFFFu;
    }
    return g_clients[g_handles[slot].obj_index].cf_id;
}

QOSGPC_EXPORT uint32_t gpc_client_get_index(uint32_t client_handle) {
    int32_t slot = gpc_handle_resolve(client_handle, GPC_ENUM_CLIENT_TYPE, 0u);
    if (slot < 0) {
        return 0xFFFFFFFFu;
    }
    return g_clients[g_handles[slot].obj_index].assigned_index;
}

/* -------------------------------------------------------------------------
 * Blob (CF_INFO) management (gpcdef.h / gpchlp.c)
 * ------------------------------------------------------------------------- */

QOSGPC_EXPORT uint32_t gpc_blob_add(uint32_t client_handle, uint32_t data_ptr, uint32_t data_size) {
    int32_t cslot = gpc_handle_resolve(client_handle, GPC_ENUM_CLIENT_TYPE, 0u);
    gpc_client_block_t *cl;
    uint32_t i;
    uint32_t h;

    if (cslot < 0) {
        return GPC_INVALID_HANDLE;
    }
    cl = &g_clients[g_handles[cslot].obj_index];

    if (data_size > MAX_BLOB_DATA_SIZE || (data_size > 0u && data_ptr == 0u)) {
        g_stat.CfStat[cl->cf_id].RejectedBlobs++;
        return GPC_INVALID_HANDLE;
    }

    for (i = 0u; i < MAX_BLOBS; i++) {
        if (g_blobs[i].in_use == 0u) {
            h = gpc_handle_alloc_internal(GPC_ENUM_CFINFO_TYPE, i);
            if (h == GPC_INVALID_HANDLE) {
                g_stat.CfStat[cl->cf_id].RejectedBlobs++;
                return GPC_INVALID_HANDLE;
            }
            gpc_zero_bytes((uint8_t *)&g_blobs[i], (uint32_t)sizeof(g_blobs[i]));
            g_blobs[i].in_use = 1u;
            g_blobs[i].obj_type = GPC_ENUM_CFINFO_TYPE;
            g_blobs[i].cf_id = cl->cf_id;
            g_blobs[i].state = GPC_STATE_READY;
            g_blobs[i].ref_count = 1u;
            g_blobs[i].owner_client_handle = client_handle;
            g_blobs[i].owner_client_ctx = cl->client_ctx;
            g_blobs[i].cl_handle = h;
            g_blobs[i].client_data_size = data_size;
            if (data_size > 0u) {
                gpc_copy_bytes(g_blobs[i].data, (const uint8_t *)(uintptr_t)data_ptr, data_size);
            }
            g_stat.CfStat[cl->cf_id].CreatedBlobs++;
            g_stat.CfStat[cl->cf_id].CurrentBlobs++;
            return h;
        }
    }

    g_stat.CfStat[cl->cf_id].RejectedBlobs++;
    return GPC_INVALID_HANDLE;
}

QOSGPC_EXPORT uint32_t gpc_blob_modify(uint32_t blob_handle, uint32_t data_ptr, uint32_t data_size) {
    int32_t bslot = gpc_handle_resolve(blob_handle, GPC_ENUM_CFINFO_TYPE, 0u);
    gpc_blob_block_t *b;

    if (bslot < 0) {
        return GPC_STATUS_INVALID_HANDLE;
    }
    if (data_size > MAX_BLOB_DATA_SIZE || (data_size > 0u && data_ptr == 0u)) {
        return GPC_STATUS_INVALID_PARAMETER;
    }
    b = &g_blobs[g_handles[bslot].obj_index];
    b->state = GPC_STATE_MODIFY;
    gpc_zero_bytes(b->data, MAX_BLOB_DATA_SIZE);
    if (data_size > 0u) {
        gpc_copy_bytes(b->data, (const uint8_t *)(uintptr_t)data_ptr, data_size);
    }
    b->client_data_size = data_size;
    b->state = GPC_STATE_READY;
    g_stat.CfStat[b->cf_id].ModifiedBlobs++;
    return GPC_STATUS_SUCCESS;
}

QOSGPC_EXPORT uint32_t gpc_blob_remove(uint32_t blob_handle) {
    int32_t bslot = gpc_handle_resolve(blob_handle, GPC_ENUM_CFINFO_TYPE, 1u);
    gpc_blob_block_t *b;
    uint32_t i;

    if (bslot < 0) {
        return GPC_STATUS_INVALID_HANDLE;
    }
    b = &g_blobs[g_handles[bslot].obj_index];

    /* Check generic patterns referencing this blob */
    for (i = 0u; i < MAX_GENERIC_PATTERNS; i++) {
        if (g_generic_patterns[i].in_use != 0u && g_generic_patterns[i].blob_handle == blob_handle) {
            return GPC_STATUS_NOT_EMPTY;
        }
    }

    /* Detach from specific pattern classification blocks */
    for (i = 0u; i < MAX_SPECIFIC_PATTERNS; i++) {
        if (g_specific_patterns[i].in_use != 0u &&
            g_specific_patterns[i].blob_handles[b->cf_id] == blob_handle) {
            g_specific_patterns[i].blob_handles[b->cf_id] = GPC_INVALID_HANDLE;
        }
    }

    g_stat.CfStat[b->cf_id].DeletedBlobs++;
    if (g_stat.CfStat[b->cf_id].CurrentBlobs > 0u) {
        g_stat.CfStat[b->cf_id].CurrentBlobs--;
    }
    g_stat.CfStat[b->cf_id].DerefBlobs2Zero++;
    b->in_use = 0u;
    b->state = GPC_STATE_DELETE;
    b->cl_handle = GPC_INVALID_HANDLE;
    gpc_handle_free_internal(blob_handle);
    gpc_cache_clear_internal();
    return GPC_STATUS_SUCCESS;
}

QOSGPC_EXPORT uint32_t gpc_blob_get_size(uint32_t blob_handle) {
    int32_t bslot = gpc_handle_resolve(blob_handle, GPC_ENUM_CFINFO_TYPE, 0u);
    if (bslot < 0) {
        return 0u;
    }
    return g_blobs[g_handles[bslot].obj_index].client_data_size;
}

QOSGPC_EXPORT uint32_t gpc_blob_get_data_ptr(uint32_t blob_handle) {
    int32_t bslot = gpc_handle_resolve(blob_handle, GPC_ENUM_CFINFO_TYPE, 0u);
    if (bslot < 0) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)g_blobs[g_handles[bslot].obj_index].data;
}

/* -------------------------------------------------------------------------
 * Generic pattern matching and GpcSpecificCallback update logic (gpcdb.c)
 * ------------------------------------------------------------------------- */

static uint32_t gpc_find_best_generic(
    uint32_t cf_id,
    uint32_t proto_template,
    const uint8_t *pkt,
    uint32_t *out_pat_handle,
    uint32_t *out_blob_handle,
    uint32_t *out_priority,
    uint32_t *out_mask_bits
) {
    uint32_t i;
    uint32_t found = 0u;
    uint32_t best_prio = GPC_PRIORITY_MAX;
    uint32_t best_bits = 0u;
    uint32_t best_pat = GPC_INVALID_HANDLE;
    uint32_t best_blob = GPC_INVALID_HANDLE;

    for (i = 0u; i < MAX_GENERIC_PATTERNS; i++) {
        const gpc_generic_pattern_t *gp = &g_generic_patterns[i];
        if (gp->in_use == 0u ||
            gp->state != GPC_STATE_READY ||
            gp->cf_id != cf_id ||
            gp->protocol_template != proto_template) {
            continue;
        }
        if (gpc_pattern_matches_mask(pkt, gp->pattern, gp->mask, MAX_PATTERN_SIZE) == 0u) {
            continue;
        }
        /* Lower priority number wins (gpcdb.c scans Priority 0..p->Priority).
         * Within the same priority, higher mask specificity (more 1-bits) wins. */
        if (found == 0u ||
            gp->priority < best_prio ||
            (gp->priority == best_prio && gp->mask_bits > best_bits)) {
            found = 1u;
            best_prio = gp->priority;
            best_bits = gp->mask_bits;
            best_pat = gp->cl_handle;
            best_blob = gp->blob_handle;
        }
    }

    if (found != 0u) {
        *out_pat_handle = best_pat;
        *out_blob_handle = best_blob;
        *out_priority = best_prio;
        *out_mask_bits = best_bits;
    }
    return found;
}

static void gpc_resync_specific_for_cf(uint32_t cf_id, uint32_t proto_template) {
    uint32_t i;
    for (i = 0u; i < MAX_SPECIFIC_PATTERNS; i++) {
        gpc_specific_pattern_t *sp = &g_specific_patterns[i];
        uint32_t pat_h = GPC_INVALID_HANDLE;
        uint32_t blob_h = GPC_INVALID_HANDLE;
        uint32_t prio = GPC_PRIORITY_MAX;
        uint32_t bits = 0u;
        if (sp->in_use == 0u || sp->protocol_template != proto_template) {
            continue;
        }
        if (gpc_find_best_generic(cf_id, proto_template, sp->pattern, &pat_h, &blob_h, &prio, &bits) != 0u) {
            sp->blob_handles[cf_id] = blob_h;
        } else {
            sp->blob_handles[cf_id] = GPC_INVALID_HANDLE;
        }
    }
}

QOSGPC_EXPORT uint32_t gpc_pattern_add_generic(
    uint32_t client_handle,
    uint32_t blob_handle,
    uint32_t proto_template,
    uint32_t priority,
    uint32_t pattern_ptr,
    uint32_t mask_ptr
) {
    int32_t cslot = gpc_handle_resolve(client_handle, GPC_ENUM_CLIENT_TYPE, 0u);
    int32_t bslot = gpc_handle_resolve(blob_handle, GPC_ENUM_CFINFO_TYPE, 0u);
    gpc_client_block_t *cl;
    gpc_blob_block_t *b;
    uint32_t i;
    uint32_t h;
    const uint8_t *pat_bytes;
    const uint8_t *mask_bytes;

    if (proto_template >= GPC_PROTOCOL_TEMPLATE_MAX) {
        return GPC_INVALID_HANDLE;
    }
    if (cslot < 0 || bslot < 0 || pattern_ptr == 0u || mask_ptr == 0u) {
        g_stat.ProtocolStat[proto_template].RejectedGp++;
        return GPC_INVALID_HANDLE;
    }
    cl = &g_clients[g_handles[cslot].obj_index];
    b = &g_blobs[g_handles[bslot].obj_index];
    if (cl->cf_id != b->cf_id || priority >= g_cfs[cl->cf_id].max_priorities) {
        g_stat.ProtocolStat[proto_template].RejectedGp++;
        return GPC_INVALID_HANDLE;
    }

    pat_bytes = (const uint8_t *)(uintptr_t)pattern_ptr;
    mask_bytes = (const uint8_t *)(uintptr_t)mask_ptr;

    for (i = 0u; i < MAX_GENERIC_PATTERNS; i++) {
        if (g_generic_patterns[i].in_use == 0u) {
            h = gpc_handle_alloc_internal(GPC_ENUM_PATTERN_TYPE, i);
            if (h == GPC_INVALID_HANDLE) {
                g_stat.ProtocolStat[proto_template].RejectedGp++;
                return GPC_INVALID_HANDLE;
            }
            g_generic_patterns[i].in_use = 1u;
            g_generic_patterns[i].obj_type = GPC_ENUM_PATTERN_TYPE;
            g_generic_patterns[i].state = GPC_STATE_READY;
            g_generic_patterns[i].flags = 0u;
            g_generic_patterns[i].cf_id = cl->cf_id;
            g_generic_patterns[i].protocol_template = proto_template;
            g_generic_patterns[i].priority = priority;
            g_generic_patterns[i].mask_bits = gpc_count_mask_bits(mask_bytes, MAX_PATTERN_SIZE);
            g_generic_patterns[i].client_handle = client_handle;
            g_generic_patterns[i].blob_handle = blob_handle;
            g_generic_patterns[i].cl_handle = h;
            g_generic_patterns[i].ref_count = 1u;
            gpc_copy_bytes(g_generic_patterns[i].pattern, pat_bytes, MAX_PATTERN_SIZE);
            gpc_copy_bytes(g_generic_patterns[i].mask, mask_bytes, MAX_PATTERN_SIZE);

            g_stat.ProtocolStat[proto_template].CreatedGp++;
            g_stat.ProtocolStat[proto_template].CurrentGp++;
            g_stat.ProtocolStat[proto_template].InsertedRz++;

            gpc_resync_specific_for_cf(cl->cf_id, proto_template);
            gpc_cache_clear_internal();
            return h;
        }
    }

    g_stat.ProtocolStat[proto_template].RejectedGp++;
    return GPC_INVALID_HANDLE;
}

QOSGPC_EXPORT uint32_t gpc_pattern_add_generic_ip(
    uint32_t client_handle,
    uint32_t blob_handle,
    uint32_t priority,
    uint32_t src_addr,
    uint32_t src_mask,
    uint32_t dst_addr,
    uint32_t dst_mask,
    uint32_t src_port,
    uint32_t src_port_mask,
    uint32_t dst_port,
    uint32_t dst_port_mask,
    uint8_t proto_id,
    uint8_t proto_mask
) {
    gpc_encode_ip_pattern(g_scratch_pattern, 0u, src_addr, dst_addr, src_port, dst_port, proto_id);
    gpc_encode_ip_pattern(g_scratch_mask, 0u, src_mask, dst_mask, src_port_mask, dst_port_mask, proto_mask);
    return gpc_pattern_add_generic(
        client_handle,
        blob_handle,
        GPC_PROTOCOL_TEMPLATE_IP,
        priority,
        (uint32_t)(uintptr_t)g_scratch_pattern,
        (uint32_t)(uintptr_t)g_scratch_mask
    );
}

QOSGPC_EXPORT uint32_t gpc_pattern_add_specific(
    uint32_t client_handle,
    uint32_t blob_handle,
    uint32_t proto_template,
    uint32_t pattern_ptr,
    uint32_t flags
) {
    int32_t cslot = gpc_handle_resolve(client_handle, GPC_ENUM_CLIENT_TYPE, 0u);
    int32_t bslot = gpc_handle_resolve(blob_handle, GPC_ENUM_CFINFO_TYPE, 0u);
    gpc_client_block_t *cl;
    gpc_blob_block_t *b;
    uint32_t hash;
    uint32_t i;
    uint32_t h;
    const uint8_t *pat_bytes;

    if (proto_template >= GPC_PROTOCOL_TEMPLATE_MAX) {
        return GPC_INVALID_HANDLE;
    }
    if (cslot < 0 || bslot < 0 || pattern_ptr == 0u) {
        g_stat.ProtocolStat[proto_template].RejectedSp++;
        return GPC_INVALID_HANDLE;
    }
    cl = &g_clients[g_handles[cslot].obj_index];
    b = &g_blobs[g_handles[bslot].obj_index];
    if (cl->cf_id != b->cf_id) {
        g_stat.ProtocolStat[proto_template].RejectedSp++;
        return GPC_INVALID_HANDLE;
    }

    pat_bytes = (const uint8_t *)(uintptr_t)pattern_ptr;
    hash = gpc_calc_hash(proto_template, pattern_ptr);

    /* Detect duplicate specific pattern */
    for (i = 0u; i < MAX_SPECIFIC_PATTERNS; i++) {
        if (g_specific_patterns[i].in_use != 0u &&
            g_specific_patterns[i].protocol_template == proto_template &&
            g_specific_patterns[i].hash == hash &&
            gpc_equal_bytes(g_specific_patterns[i].pattern, pat_bytes, MAX_PATTERN_SIZE) != 0u) {
            g_stat.ProtocolStat[proto_template].RejectedSp++;
            return GPC_INVALID_HANDLE;
        }
    }

    for (i = 0u; i < MAX_SPECIFIC_PATTERNS; i++) {
        if (g_specific_patterns[i].in_use == 0u) {
            uint32_t k;
            h = gpc_handle_alloc_internal(GPC_ENUM_PATTERN_TYPE, i | 0x80000000u);
            if (h == GPC_INVALID_HANDLE) {
                g_stat.ProtocolStat[proto_template].RejectedSp++;
                return GPC_INVALID_HANDLE;
            }
            g_specific_patterns[i].in_use = 1u;
            g_specific_patterns[i].obj_type = GPC_ENUM_PATTERN_TYPE;
            g_specific_patterns[i].state = GPC_STATE_READY;
            g_specific_patterns[i].flags = flags | PATTERN_SPECIFIC;
            g_specific_patterns[i].protocol_template = proto_template;
            g_specific_patterns[i].hash = hash;
            g_specific_patterns[i].cl_handle = h;
            g_specific_patterns[i].class_handle = g_next_class_handle++;
            g_specific_patterns[i].wheel_index = g_current_wheel[proto_template];
            g_specific_patterns[i].ttl = ((flags & PATTERN_AUTO) != 0u) ? NUMBER_OF_WHEELS : 0u;
            g_specific_patterns[i].ref_count = 1u;
            for (k = 0u; k < GPC_CF_MAX; k++) {
                g_specific_patterns[i].blob_handles[k] = GPC_INVALID_HANDLE;
            }
            g_specific_patterns[i].blob_handles[cl->cf_id] = blob_handle;
            gpc_copy_bytes(g_specific_patterns[i].pattern, pat_bytes, MAX_PATTERN_SIZE);

            g_stat.ProtocolStat[proto_template].InsertedPH++;
            g_stat.ProtocolStat[proto_template].InsertedCH++;
            if ((flags & PATTERN_AUTO) != 0u) {
                g_stat.ProtocolStat[proto_template].CreatedAp++;
                g_stat.ProtocolStat[proto_template].CurrentAp++;
            } else {
                g_stat.ProtocolStat[proto_template].CreatedSp++;
                g_stat.ProtocolStat[proto_template].CurrentSp++;
            }
            gpc_cache_clear_internal();
            return h;
        }
    }

    g_stat.ProtocolStat[proto_template].RejectedSp++;
    return GPC_INVALID_HANDLE;
}

QOSGPC_EXPORT uint32_t gpc_pattern_remove(uint32_t pattern_handle) {
    int32_t pslot = gpc_handle_resolve(pattern_handle, GPC_ENUM_PATTERN_TYPE, 1u);
    uint32_t obj_index;

    if (pslot < 0) {
        return GPC_STATUS_INVALID_HANDLE;
    }
    obj_index = g_handles[pslot].obj_index;

    if ((obj_index & 0x80000000u) != 0u) {
        uint32_t sp_idx = obj_index & 0x7FFFFFFFu;
        gpc_specific_pattern_t *sp = &g_specific_patterns[sp_idx];
        uint32_t pt = sp->protocol_template;
        if ((sp->flags & PATTERN_AUTO) != 0u) {
            g_stat.ProtocolStat[pt].DeletedAp++;
            if (g_stat.ProtocolStat[pt].CurrentAp > 0u) {
                g_stat.ProtocolStat[pt].CurrentAp--;
            }
        } else {
            g_stat.ProtocolStat[pt].DeletedSp++;
            if (g_stat.ProtocolStat[pt].CurrentSp > 0u) {
                g_stat.ProtocolStat[pt].CurrentSp--;
            }
        }
        g_stat.ProtocolStat[pt].RemovedPH++;
        g_stat.ProtocolStat[pt].RemovedCH++;
        g_stat.ProtocolStat[pt].DerefPattern2Zero++;
        sp->in_use = 0u;
        sp->state = GPC_STATE_DELETE;
        sp->cl_handle = GPC_INVALID_HANDLE;
    } else {
        gpc_generic_pattern_t *gp = &g_generic_patterns[obj_index];
        uint32_t cf_id = gp->cf_id;
        uint32_t pt = gp->protocol_template;
        gp->in_use = 0u;
        gp->state = GPC_STATE_DELETE;
        gp->cl_handle = GPC_INVALID_HANDLE;
        g_stat.ProtocolStat[pt].DeletedGp++;
        if (g_stat.ProtocolStat[pt].CurrentGp > 0u) {
            g_stat.ProtocolStat[pt].CurrentGp--;
        }
        g_stat.ProtocolStat[pt].RemovedRz++;
        g_stat.ProtocolStat[pt].DerefPattern2Zero++;
        gpc_resync_specific_for_cf(cf_id, pt);
    }

    gpc_handle_free_internal(pattern_handle);
    gpc_cache_clear_internal();
    return GPC_STATUS_SUCCESS;
}

/* -------------------------------------------------------------------------
 * Auto-pattern timer wheel expiry (NUMBER_OF_WHEELS = 5 from gpcdef.h)
 * ------------------------------------------------------------------------- */

QOSGPC_EXPORT uint32_t gpc_timer_tick(uint32_t proto_template) {
    uint32_t i;
    uint32_t expired = 0u;
    uint32_t wheel;

    if (g_initialized == 0u || proto_template >= GPC_PROTOCOL_TEMPLATE_MAX) {
        return 0u;
    }

    wheel = g_current_wheel[proto_template];
    for (i = 0u; i < MAX_SPECIFIC_PATTERNS; i++) {
        gpc_specific_pattern_t *sp = &g_specific_patterns[i];
        if (sp->in_use == 0u ||
            sp->protocol_template != proto_template ||
            (sp->flags & PATTERN_AUTO) == 0u) {
            continue;
        }
        if (sp->wheel_index == wheel) {
            if (sp->ttl > 1u) {
                sp->ttl--;
            } else {
                gpc_pattern_remove(sp->cl_handle);
                expired++;
            }
        }
    }

    g_current_wheel[proto_template] = (wheel + 1u) % NUMBER_OF_WHEELS;
    return expired;
}

/* -------------------------------------------------------------------------
 * Packet classification & lookup cache
 * ------------------------------------------------------------------------- */

QOSGPC_EXPORT uint32_t gpc_classify_pattern(uint32_t cf_id, uint32_t proto_template, uint32_t packet_ptr) {
    const uint8_t *pkt;
    uint32_t hash;
    uint32_t i;
    uint32_t out_blob = GPC_INVALID_HANDLE;
    uint32_t out_pat = GPC_INVALID_HANDLE;
    uint32_t out_prio = GPC_PRIORITY_MAX;
    uint32_t out_bits = 0u;

    g_last_match_pattern = GPC_INVALID_HANDLE;
    g_last_match_priority = GPC_PRIORITY_MAX;
    g_last_match_mask_bits = 0u;
    g_last_match_blob = GPC_INVALID_HANDLE;
    g_last_match_source = 0u;

    if (g_initialized == 0u ||
        cf_id >= GPC_CF_MAX ||
        proto_template >= GPC_PROTOCOL_TEMPLATE_MAX ||
        packet_ptr == 0u) {
        return GPC_INVALID_HANDLE;
    }

    pkt = (const uint8_t *)(uintptr_t)packet_ptr;
    hash = gpc_calc_hash(proto_template, packet_ptr);

    g_stat.ProtocolStat[proto_template].ClassificationRequests++;
    g_stat.ProtocolStat[proto_template].PacketsClassified++;

    /* 1. Direct-mapped lookup cache */
    if (gpc_cache_lookup(cf_id, proto_template, hash, pkt, &out_blob, &out_pat, &out_prio, &out_bits) != 0u) {
        g_cache_hits++;
        g_last_match_blob = out_blob;
        g_last_match_pattern = out_pat;
        g_last_match_priority = out_prio;
        g_last_match_mask_bits = out_bits;
        g_last_match_source = 1u;
        return out_blob;
    }
    g_cache_misses++;

    /* 2. Exact specific-pattern table */
    for (i = 0u; i < MAX_SPECIFIC_PATTERNS; i++) {
        gpc_specific_pattern_t *sp = &g_specific_patterns[i];
        if (sp->in_use != 0u &&
            sp->protocol_template == proto_template &&
            sp->hash == hash &&
            gpc_equal_bytes(sp->pattern, pkt, MAX_PATTERN_SIZE) != 0u) {
            if ((sp->flags & PATTERN_AUTO) != 0u) {
                sp->ttl = NUMBER_OF_WHEELS;
            }
            out_blob = sp->blob_handles[cf_id];
            if (out_blob != GPC_INVALID_HANDLE) {
                g_stat.ProtocolStat[proto_template].PatternsClassified++;
                g_last_match_blob = out_blob;
                g_last_match_pattern = sp->cl_handle;
                g_last_match_priority = 0u;
                g_last_match_mask_bits = MAX_PATTERN_SIZE * 8u;
                g_last_match_source = 2u;
                gpc_cache_store(cf_id, proto_template, hash, pkt, out_blob, sp->cl_handle, 0u, MAX_PATTERN_SIZE * 8u);
                return out_blob;
            }
            break;
        }
    }

    /* 3. Generic pattern database (priority order, then mask bit count) */
    if (gpc_find_best_generic(cf_id, proto_template, pkt, &out_pat, &out_blob, &out_prio, &out_bits) != 0u) {
        g_stat.ProtocolStat[proto_template].PatternsClassified++;
        g_last_match_blob = out_blob;
        g_last_match_pattern = out_pat;
        g_last_match_priority = out_prio;
        g_last_match_mask_bits = out_bits;
        g_last_match_source = 3u;
        gpc_cache_store(cf_id, proto_template, hash, pkt, out_blob, out_pat, out_prio, out_bits);
        return out_blob;
    }

    return GPC_INVALID_HANDLE;
}

QOSGPC_EXPORT uint32_t gpc_classify_ipv4_5tuple(
    uint32_t cf_id,
    uint32_t src_addr,
    uint32_t dst_addr,
    uint32_t src_port,
    uint32_t dst_port,
    uint8_t proto_id
) {
    gpc_encode_ip_pattern(g_scratch_pattern, 0u, src_addr, dst_addr, src_port, dst_port, proto_id);
    return gpc_classify_pattern(cf_id, GPC_PROTOCOL_TEMPLATE_IP, (uint32_t)(uintptr_t)g_scratch_pattern);
}

/* Well-known IPv4 protocol/port QoS traffic class helper */
QOSGPC_EXPORT uint32_t gpc_classify_well_known_port(uint8_t proto_id, uint32_t dst_port) {
    uint32_t port = dst_port & 0xFFFFu;

    if (proto_id == IPPROTO_ESP || proto_id == IPPROTO_AH || port == 500u || port == 4500u) {
        return GPC_TCLASS_SECURITY;
    }
    if (proto_id == IPPROTO_RSVP || proto_id == IPPROTO_ICMP) {
        return GPC_TCLASS_CONTROL;
    }
    if (proto_id == IPPROTO_UDP) {
        if (port == 53u || port == 123u || port == 161u || port == 162u) {
            return GPC_TCLASS_CONTROL;
        }
        if (port == 5004u || port == 5005u || port == 5060u || (port >= 16384u && port <= 32767u)) {
            return GPC_TCLASS_STREAMING;
        }
        return GPC_TCLASS_BEST_EFFORT;
    }
    if (proto_id == IPPROTO_TCP) {
        if (port == 22u || port == 23u || port == 3389u || port == 5900u) {
            return GPC_TCLASS_INTERACTIVE;
        }
        if (port == 53u || port == 88u || port == 179u || port == 389u) {
            return GPC_TCLASS_CONTROL;
        }
        if (port == 20u || port == 21u || port == 445u || port == 139u) {
            return GPC_TCLASS_BULK;
        }
        if (port == 80u || port == 443u || port == 554u || port == 8080u) {
            return GPC_TCLASS_STREAMING;
        }
    }
    return GPC_TCLASS_BEST_EFFORT;
}

/* -------------------------------------------------------------------------
 * Diagnostics, last-match inspection, and stats accessors
 * ------------------------------------------------------------------------- */

QOSGPC_EXPORT uint32_t gpc_get_last_match_pattern(void) {
    return g_last_match_pattern;
}

QOSGPC_EXPORT uint32_t gpc_get_last_match_priority(void) {
    return g_last_match_priority;
}

QOSGPC_EXPORT uint32_t gpc_get_last_match_mask_bits(void) {
    return g_last_match_mask_bits;
}

QOSGPC_EXPORT uint32_t gpc_get_last_match_blob(void) {
    return g_last_match_blob;
}

QOSGPC_EXPORT uint32_t gpc_get_last_match_source(void) {
    return g_last_match_source;
}

QOSGPC_EXPORT uint32_t gpc_cache_clear(void) {
    gpc_cache_clear_internal();
    return g_cache_epoch;
}

QOSGPC_EXPORT uint32_t gpc_cache_get_hits(void) {
    return g_cache_hits;
}

QOSGPC_EXPORT uint32_t gpc_cache_get_misses(void) {
    return g_cache_misses;
}

QOSGPC_EXPORT uint32_t gpc_cache_get_epoch(void) {
    return g_cache_epoch;
}

QOSGPC_EXPORT uint32_t gpc_stat_get_inserted_hf(void) {
    return g_stat.InsertedHF;
}

QOSGPC_EXPORT uint32_t gpc_stat_get_removed_hf(void) {
    return g_stat.RemovedHF;
}

QOSGPC_EXPORT uint32_t gpc_stat_get_current_cf(void) {
    return g_stat.CurrentCf;
}

QOSGPC_EXPORT uint32_t gpc_stat_get_current_blobs(uint32_t cf_id) {
    if (cf_id >= GPC_CF_MAX) {
        return 0u;
    }
    return g_stat.CfStat[cf_id].CurrentBlobs;
}

QOSGPC_EXPORT uint32_t gpc_stat_get_current_gp(uint32_t proto_template) {
    if (proto_template >= GPC_PROTOCOL_TEMPLATE_MAX) {
        return 0u;
    }
    return g_stat.ProtocolStat[proto_template].CurrentGp;
}

QOSGPC_EXPORT uint32_t gpc_stat_get_current_sp(uint32_t proto_template) {
    if (proto_template >= GPC_PROTOCOL_TEMPLATE_MAX) {
        return 0u;
    }
    return g_stat.ProtocolStat[proto_template].CurrentSp;
}

QOSGPC_EXPORT uint32_t gpc_stat_get_packets_classified(uint32_t proto_template) {
    if (proto_template >= GPC_PROTOCOL_TEMPLATE_MAX) {
        return 0u;
    }
    return g_stat.ProtocolStat[proto_template].PacketsClassified;
}

QOSGPC_EXPORT uint32_t gpc_stat_get_patterns_classified(uint32_t proto_template) {
    if (proto_template >= GPC_PROTOCOL_TEMPLATE_MAX) {
        return 0u;
    }
    return g_stat.ProtocolStat[proto_template].PatternsClassified;
}
