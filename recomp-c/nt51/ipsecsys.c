/*
 * Standalone freestanding C -> WASM port of core NT 5.1 IPSec kernel driver
 * (ipsec.sys) AH, ESP, filter database, SA table, and replay-window helpers.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   net/tcpip/driver/ipsec/sys/ah.h
 *   net/tcpip/driver/ipsec/sys/ah.c
 *   net/tcpip/driver/ipsec/sys/esp.h
 *   net/tcpip/driver/ipsec/sys/esp.c
 *   net/tcpip/driver/ipsec/sys/filter.c
 *   net/tcpip/driver/ipsec/sys/globals.h
 *   net/tcpip/driver/ipsec/sys/globals.c
 *   net/tcpip/driver/ipsec/sys/ipsec.c
 *   net/tcpip/driver/ipsec/sys/ipseceng.h
 *   net/tcpip/driver/ipsec/sys/iperrs.mc
 *   net/tcpip/driver/ipsec/sys/macros.h
 *
 * Freestanding rules:
 *   - uint32_t exported parameters and returns (no signext i8)
 *   - static tables and scratch buffers (well within 64 KiB wasm stack)
 *   - explicit byte loops (no memcpy/memset imports)
 *   - no 64-bit arithmetic (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define IPSEC_EXPORT __attribute__((used, visibility("default")))
#else
#define IPSEC_EXPORT
#endif

/* --- NTSTATUS codes --- */
#define STATUS_SUCCESS                  0x00000000u
#define STATUS_INVALID_PARAMETER        0xC000000Du
#define STATUS_BUFFER_TOO_SMALL         0xC0000023u
#define STATUS_INSUFFICIENT_RESOURCES   0xC000009Au
#define STATUS_NOT_FOUND                0xC0000225u
#define STATUS_DUPLICATE_OBJECTID       0xC000022Au

/* --- Event / error codes from iperrs.mc (Facility=IPSEC=0xBAD, Error=0xC) --- */
#define IPSEC_STATUS_CODE(id)           (0xC0000000u | (0x0BADu << 16) | (uint32_t)(id))
#define IPSEC_INVALID_CLEARTEXT         IPSEC_STATUS_CODE(700u)
#define IPSEC_INVALID_AH                IPSEC_STATUS_CODE(701u)
#define IPSEC_INVALID_ESP               IPSEC_STATUS_CODE(702u)
#define IPSEC_INVALID_REPLAY_WINDOW1    IPSEC_STATUS_CODE(703u)
#define IPSEC_INVALID_REPLAY_WINDOW2    IPSEC_STATUS_CODE(704u)
#define IPSEC_DUPE_PACKET               IPSEC_STATUS_CODE(705u)
#define IPSEC_NEGOTIATION_PENDING       IPSEC_STATUS_CODE(706u)
#define IPSEC_BAD_SPI                   IPSEC_STATUS_CODE(707u)
#define IPSEC_BLOCK                     IPSEC_STATUS_CODE(708u)

/* --- IP protocol numbers --- */
#define FILTER_PROTO_ANY                0x00u
#define FILTER_PROTO_ICMP               0x01u
#define FILTER_PROTO_TCP                0x06u
#define FILTER_PROTO_UDP                0x11u
#define PROTOCOL_ESP                    50u
#define PROTOCOL_AH                     51u

/* --- Well-known exempt ports (ipseceng.h) --- */
#define IPSEC_ISAKMP_PORT_HBO           500u
#define IPSEC_KERBEROS_PORT_HBO         88u
#define IPSEC_LDAP_PORT_HBO             389u

/* --- Algorithm and sizing constants (ah.h, esp.h, globals.h) --- */
#define MD5DIGESTLEN                    16u
#define SHADIGESTLEN                    20u
#define DES_BLOCKLEN                    8u
#define AH_HDR_LEN                      12u
#define AH_SIZE                         (AH_HDR_LEN + MD5DIGESTLEN)
#define ESP_HDR_LEN                     4u
#define ESP_REPLAY_LEN                  4u
#define NUM_EXTRA                       2u
#define ESP_SIZE                        (ESP_HDR_LEN + DES_BLOCKLEN)
#define TRUNCATED_HASH_LEN              12u
#define REPLAY_WINDOW_SIZE              64u
#define MAX_PAD_LEN                     (DES_BLOCKLEN + NUM_EXTRA - 1u)
#define MAX_KEYLEN_SHA                  64u
#define MAX_KEYLEN_MD5                  64u
#define MAX_KEYLEN_DES                  8u
#define MAX_IV_LEN                      DES_BLOCKLEN
#define LOWER_BOUND_SPI                 256u
#define UPPER_BOUND_SPI                 0xFFFFFFFFu
#define INVALID_INDEX                   0xFFFFFFFFu
#define IPV4_HDR_LEN                    20u

/* --- Filter list indices (globals.h) --- */
#define INBOUND_TRANSPORT_FILTER        0u
#define OUTBOUND_TRANSPORT_FILTER       1u
#define INBOUND_TUNNEL_FILTER           2u
#define OUTBOUND_TUNNEL_FILTER          3u
#define NUM_FILTERS                     4u
#define SA_CHAIN_WIDTH                  4u

/* --- Filter flags --- */
#define FILTER_FLAGS_INBOUND            0x0001u
#define FILTER_FLAGS_OUTBOUND           0x0002u
#define FILTER_FLAGS_PASS_THRU          0x0004u
#define FILTER_FLAGS_DROP               0x0008u

/* --- SA flags (globals.h) --- */
#define FLAGS_SA_INITIATOR              0x00000001u
#define FLAGS_SA_OUTBOUND               0x00000002u
#define FLAGS_SA_TUNNEL                 0x00000004u
#define FLAGS_SA_REPLAY                 0x00000008u
#define FLAGS_SA_MANUAL                 0x00000040u
#define FLAGS_SA_EXPIRED                0x00100000u
#define FLAGS_SA_PASSTHRU_FILTER        0x02000000u
#define FLAGS_SA_DISABLE_ANTI_REPLAY    0x08000000u

/* --- SA states (globals.h) --- */
#define STATE_SA_CREATED                1u
#define STATE_SA_LARVAL                 2u
#define STATE_SA_ASSOCIATED             3u
#define STATE_SA_ACTIVE                 4u
#define STATE_SA_ZOMBIE                 5u

/* --- Signatures (globals.h) --- */
#define IPSEC_SA_SIGNATURE              0x4601u
#define IPSEC_FILTER_SIGNATURE          0x4602u

/* --- Auth algorithm IDs (ah.c auth_algorithms[]) --- */
#define IPSEC_AH_NONE                   0u
#define IPSEC_AH_MD5                    1u
#define IPSEC_AH_SHA1                   2u
#define IPSEC_AH_ALGO_COUNT             3u

/* --- Confidentiality algorithm IDs (esp.c conf_algorithms[]) --- */
#define IPSEC_ESP_NONE                  0u
#define IPSEC_ESP_DES                   1u
#define IPSEC_ESP_DES40                 2u
#define IPSEC_ESP_3DES                  3u
#define IPSEC_ESP_ALGO_COUNT            4u

/* --- SA operation types (ipsec.c IPSecCalcHeaderOverheadFromSA) --- */
#define IPSEC_OP_NONE                   0u
#define IPSEC_OP_AUTH                   1u
#define IPSEC_OP_ENCRYPT                2u

/* --- Static table capacities --- */
#define MAX_FILTERS                     32u
#define MAX_SAS                         32u
#define SCRATCH_BUF_SIZE                1024u

/* --- Auth algorithm descriptor (ah.h AUTH_ALGO) --- */
typedef struct {
    uint32_t algo_id;
    uint32_t output_len;
    uint32_t truncated_len;
    uint32_t key_len;
    uint32_t block_len;
} auth_algo_info_t;

static const auth_algo_info_t g_auth_algos[IPSEC_AH_ALGO_COUNT] = {
    { IPSEC_AH_NONE, MD5DIGESTLEN, 0u,                 0u,             64u },
    { IPSEC_AH_MD5,  MD5DIGESTLEN, TRUNCATED_HASH_LEN, MAX_KEYLEN_MD5, 64u },
    { IPSEC_AH_SHA1, SHADIGESTLEN, TRUNCATED_HASH_LEN, MAX_KEYLEN_SHA, 64u }
};

/* --- Confidentiality algorithm descriptor (esp.h CONFID_ALGO) --- */
typedef struct {
    uint32_t algo_id;
    uint32_t block_len;
    uint32_t iv_len;
    uint32_t key_len;
} conf_algo_info_t;

static const conf_algo_info_t g_conf_algos[IPSEC_ESP_ALGO_COUNT] = {
    { IPSEC_ESP_NONE,  DES_BLOCKLEN, 0u,         0u  },
    { IPSEC_ESP_DES,   DES_BLOCKLEN, MAX_IV_LEN, 8u  },
    { IPSEC_ESP_DES40, DES_BLOCKLEN, MAX_IV_LEN, 8u  },
    { IPSEC_ESP_3DES,  DES_BLOCKLEN, MAX_IV_LEN, 24u }
};

/* --- DefaultPad from globals.c --- */
static const uint8_t g_default_pad[MAX_PAD_LEN] = {
    1u, 2u, 3u, 4u, 5u, 6u, 7u, 8u, 9u
};

/* --- Weak and semi-weak DES keys from globals.c --- */
static const uint8_t g_weak_keys[16][DES_BLOCKLEN] = {
    { 0x01u, 0x01u, 0x01u, 0x01u, 0x01u, 0x01u, 0x01u, 0x01u },
    { 0xfeu, 0xfeu, 0xfeu, 0xfeu, 0xfeu, 0xfeu, 0xfeu, 0xfeu },
    { 0x1fu, 0x1fu, 0x1fu, 0x1fu, 0x1fu, 0x1fu, 0x1fu, 0x1fu },
    { 0xe0u, 0xe0u, 0xe0u, 0xe0u, 0xe0u, 0xe0u, 0xe0u, 0xe0u },
    { 0x01u, 0xfeu, 0x01u, 0xfeu, 0x01u, 0xfeu, 0x01u, 0xfeu },
    { 0x1fu, 0xe0u, 0x1fu, 0xe0u, 0x1fu, 0xe0u, 0x1fu, 0xe0u },
    { 0x01u, 0xe0u, 0x01u, 0xe0u, 0x01u, 0xe0u, 0x01u, 0xe0u },
    { 0x1fu, 0xfeu, 0x1fu, 0xfeu, 0x1fu, 0xfeu, 0x1fu, 0xfeu },
    { 0x01u, 0x1fu, 0x01u, 0x1fu, 0x01u, 0x1fu, 0x01u, 0x1fu },
    { 0xe0u, 0xfeu, 0xe0u, 0xfeu, 0xe0u, 0xfeu, 0xe0u, 0xfeu },
    { 0xfeu, 0x01u, 0xfeu, 0x01u, 0xfeu, 0x01u, 0xfeu, 0x01u },
    { 0xe0u, 0x1fu, 0xe0u, 0x1fu, 0xe0u, 0x1fu, 0xe0u, 0x1fu },
    { 0xe0u, 0x01u, 0xe0u, 0x01u, 0xe0u, 0x01u, 0xe0u, 0x01u },
    { 0xfeu, 0x1fu, 0xfeu, 0x1fu, 0xfeu, 0x1fu, 0xfeu, 0x1fu },
    { 0x1fu, 0x01u, 0x1fu, 0x01u, 0x1fu, 0x01u, 0x1fu, 0x01u },
    { 0xfeu, 0xe0u, 0xfeu, 0xe0u, 0xfeu, 0xe0u, 0xfeu, 0xe0u }
};

/* --- Filter entry (filter.c / globals.h) --- */
typedef struct {
    uint32_t in_use;
    uint32_t signature;
    uint32_t filter_id;
    uint32_t policy_id;
    uint32_t priority_index;
    uint32_t src_addr;
    uint32_t dest_addr;
    uint32_t src_mask;
    uint32_t dest_mask;
    uint32_t proto;
    uint32_t src_port;
    uint32_t src_port_mask;
    uint32_t dest_port;
    uint32_t dest_port_mask;
    uint32_t tunnel_addr;
    uint32_t tunnel_filter;
    uint32_t flags;
    uint32_t sa_chain_size;
    uint32_t list_bucket;
} ipsec_filter_t;

/* --- SA entry (globals.h SATableEntry) --- */
typedef struct {
    uint32_t in_use;
    uint32_t signature;
    uint32_t sa_id;
    uint32_t spi;
    uint32_t flags;
    uint32_t state;
    uint32_t filter_slot;
    uint32_t op0;
    uint32_t op1;
    uint32_t auth_algo;
    uint32_t conf_algo;
    uint32_t truncated_len;
    uint32_t replay_len;
    uint32_t iv_len;
    uint32_t send_seq;
    uint32_t replay_start;
    uint32_t replay_last_seq;
    uint32_t replay_lo;
    uint32_t replay_hi;
    uint32_t ah_built;
    uint32_t ah_verified;
    uint32_t esp_built;
    uint32_t esp_verified;
    uint32_t replay_dropped;
} ipsec_sa_t;

/* --- Driver statistics --- */
typedef struct {
    uint32_t num_masked_filters;
    uint32_t num_tunnel_filters;
    uint32_t num_policies;
    uint32_t active_sas;
    uint32_t ah_created;
    uint32_t ah_verified;
    uint32_t ah_failed;
    uint32_t esp_created;
    uint32_t esp_verified;
    uint32_t esp_failed;
    uint32_t replay_ok;
    uint32_t replay_invalid;
    uint32_t replay_dupe;
    uint32_t filter_hits;
    uint32_t filter_misses;
} ipsec_stats_t;

static ipsec_filter_t g_filters[MAX_FILTERS];
static ipsec_sa_t g_sas[MAX_SAS];
static ipsec_stats_t g_stats;
static uint8_t g_scratch[SCRATCH_BUF_SIZE];
static uint32_t g_next_sa_id = 1u;
static uint32_t g_next_filter_id = 1u;
static uint32_t g_inited = 0u;

/* --- Explicit freestanding byte helpers (no libc builtins) --- */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void write_be16(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)((val >> 8) & 0xFFu);
    dst[1] = (uint8_t)(val & 0xFFu);
}

static void write_be32(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)((val >> 24) & 0xFFu);
    dst[1] = (uint8_t)((val >> 16) & 0xFFu);
    dst[2] = (uint8_t)((val >> 8) & 0xFFu);
    dst[3] = (uint8_t)(val & 0xFFu);
}

static uint32_t read_be16(const uint8_t *src) {
    return ((uint32_t)src[0] << 8) | (uint32_t)src[1];
}

static uint32_t read_be32(const uint8_t *src) {
    return ((uint32_t)src[0] << 24) |
           ((uint32_t)src[1] << 16) |
           ((uint32_t)src[2] << 8) |
           (uint32_t)src[3];
}

/* CountNumberOfOnes from macros.h */
static uint32_t count_ones(uint32_t mask) {
    uint32_t count = 0u;
    while (mask != 0u) {
        count += (mask & 1u);
        mask >>= 1;
    }
    return count;
}

static uint32_t resolve_filter_bucket(uint32_t tunnel_filter, uint32_t flags) {
    if (tunnel_filter != 0u) {
        return (flags & FILTER_FLAGS_OUTBOUND)
            ? OUTBOUND_TUNNEL_FILTER
            : INBOUND_TUNNEL_FILTER;
    }
    return (flags & FILTER_FLAGS_OUTBOUND)
        ? OUTBOUND_TRANSPORT_FILTER
        : INBOUND_TRANSPORT_FILTER;
}

/* --- 64-bit replay bitmap helpers using two uint32_t words --- */
static void replay_shift_left(ipsec_sa_t *sa, uint32_t diff) {
    if (diff == 0u) {
        return;
    }
    if (diff >= 64u) {
        sa->replay_lo = 0u;
        sa->replay_hi = 0u;
    } else if (diff >= 32u) {
        sa->replay_hi = sa->replay_lo << (diff - 32u);
        sa->replay_lo = 0u;
    } else {
        sa->replay_hi = (sa->replay_hi << diff) | (sa->replay_lo >> (32u - diff));
        sa->replay_lo = sa->replay_lo << diff;
    }
}

static uint32_t replay_test_bit(const ipsec_sa_t *sa, uint32_t bit) {
    if (bit >= 64u) {
        return 0u;
    }
    if (bit >= 32u) {
        return (sa->replay_hi >> (bit - 32u)) & 1u;
    }
    return (sa->replay_lo >> bit) & 1u;
}

static void replay_set_bit(ipsec_sa_t *sa, uint32_t bit) {
    if (bit >= 64u) {
        return;
    }
    if (bit >= 32u) {
        sa->replay_hi |= (1u << (bit - 32u));
    } else {
        sa->replay_lo |= (1u << bit);
    }
}

static void ensure_init(void) {
    if (g_inited == 0u) {
        zero_bytes((uint8_t *)g_filters, (uint32_t)sizeof(g_filters));
        zero_bytes((uint8_t *)g_sas, (uint32_t)sizeof(g_sas));
        zero_bytes((uint8_t *)&g_stats, (uint32_t)sizeof(g_stats));
        zero_bytes(g_scratch, SCRATCH_BUF_SIZE);
        g_next_sa_id = 1u;
        g_next_filter_id = 1u;
        g_inited = 1u;
    }
}

/* --- Exported initialization & scratch buffer --- */

IPSEC_EXPORT uint32_t ipsec_reset(void) {
    g_inited = 0u;
    ensure_init();
    return STATUS_SUCCESS;
}

IPSEC_EXPORT uint32_t ipsec_buf_ptr(void) {
    ensure_init();
    return (uint32_t)(uintptr_t)g_scratch;
}

IPSEC_EXPORT uint32_t ipsec_buf_size(void) {
    return SCRATCH_BUF_SIZE;
}

/* --- Algorithm metadata exports (ah.h / ah.c / esp.h / esp.c) --- */

IPSEC_EXPORT uint32_t ipsec_auth_output_len(uint32_t algo_id) {
    if (algo_id >= IPSEC_AH_ALGO_COUNT) {
        return 0u;
    }
    return g_auth_algos[algo_id].output_len;
}

IPSEC_EXPORT uint32_t ipsec_auth_truncated_len(uint32_t algo_id) {
    if (algo_id >= IPSEC_AH_ALGO_COUNT) {
        return 0u;
    }
    return g_auth_algos[algo_id].truncated_len;
}

IPSEC_EXPORT uint32_t ipsec_auth_key_len(uint32_t algo_id) {
    if (algo_id >= IPSEC_AH_ALGO_COUNT) {
        return 0u;
    }
    return g_auth_algos[algo_id].key_len;
}

IPSEC_EXPORT uint32_t ipsec_conf_block_len(uint32_t algo_id) {
    if (algo_id >= IPSEC_ESP_ALGO_COUNT) {
        return 0u;
    }
    return g_conf_algos[algo_id].block_len;
}

IPSEC_EXPORT uint32_t ipsec_conf_iv_len(uint32_t algo_id) {
    if (algo_id >= IPSEC_ESP_ALGO_COUNT) {
        return 0u;
    }
    return g_conf_algos[algo_id].iv_len;
}

IPSEC_EXPORT uint32_t ipsec_conf_key_len(uint32_t algo_id) {
    if (algo_id >= IPSEC_ESP_ALGO_COUNT) {
        return 0u;
    }
    return g_conf_algos[algo_id].key_len;
}

/* Check 8-byte DES key in g_scratch[offset..offset+8] against globals.c weak_keys */
IPSEC_EXPORT uint32_t ipsec_is_weak_des_key(uint32_t offset) {
    uint32_t k, b;
    ensure_init();
    if (offset + DES_BLOCKLEN > SCRATCH_BUF_SIZE) {
        return 0u;
    }
    for (k = 0u; k < 16u; k++) {
        uint32_t match = 1u;
        for (b = 0u; b < DES_BLOCKLEN; b++) {
            if (g_scratch[offset + b] != g_weak_keys[k][b]) {
                match = 0u;
                break;
            }
        }
        if (match != 0u) {
            return 1u;
        }
    }
    return 0u;
}

/* --- SA table management --- */

IPSEC_EXPORT uint32_t ipsec_sa_create(
    uint32_t spi,
    uint32_t flags,
    uint32_t auth_algo,
    uint32_t conf_algo,
    uint32_t op0,
    uint32_t op1,
    uint32_t filter_slot
) {
    uint32_t i;
    uint32_t trunc_len = 0u;
    uint32_t iv_len = 0u;
    uint32_t replay_len = ESP_REPLAY_LEN;

    ensure_init();
    if (spi < LOWER_BOUND_SPI) {
        return INVALID_INDEX;
    }
    if (auth_algo >= IPSEC_AH_ALGO_COUNT || conf_algo >= IPSEC_ESP_ALGO_COUNT) {
        return INVALID_INDEX;
    }
    if (filter_slot != INVALID_INDEX && filter_slot >= MAX_FILTERS) {
        return INVALID_INDEX;
    }

    for (i = 0u; i < MAX_SAS; i++) {
        if (g_sas[i].in_use != 0u && g_sas[i].spi == spi) {
            return INVALID_INDEX;
        }
    }

    for (i = 0u; i < MAX_SAS; i++) {
        if (g_sas[i].in_use == 0u) {
            zero_bytes((uint8_t *)&g_sas[i], (uint32_t)sizeof(ipsec_sa_t));
            if (auth_algo != IPSEC_AH_NONE) {
                trunc_len = g_auth_algos[auth_algo].truncated_len;
            }
            if (conf_algo != IPSEC_ESP_NONE) {
                iv_len = g_conf_algos[conf_algo].iv_len;
            }
            g_sas[i].in_use = 1u;
            g_sas[i].signature = IPSEC_SA_SIGNATURE;
            g_sas[i].sa_id = g_next_sa_id++;
            g_sas[i].spi = spi;
            g_sas[i].flags = flags;
            g_sas[i].state = STATE_SA_CREATED;
            g_sas[i].filter_slot = filter_slot;
            g_sas[i].op0 = op0;
            g_sas[i].op1 = op1;
            g_sas[i].auth_algo = auth_algo;
            g_sas[i].conf_algo = conf_algo;
            g_sas[i].truncated_len = trunc_len;
            g_sas[i].replay_len = replay_len;
            g_sas[i].iv_len = iv_len;
            g_sas[i].send_seq = 0u;
            g_sas[i].replay_start = 0u;
            g_sas[i].replay_last_seq = 0u;
            g_sas[i].replay_lo = 0u;
            g_sas[i].replay_hi = 0u;
            g_stats.active_sas++;
            return i;
        }
    }
    return INVALID_INDEX;
}

IPSEC_EXPORT uint32_t ipsec_sa_set_state(uint32_t sa_slot, uint32_t state) {
    ensure_init();
    if (sa_slot >= MAX_SAS || g_sas[sa_slot].in_use == 0u) {
        return STATUS_NOT_FOUND;
    }
    if (state < STATE_SA_CREATED || state > STATE_SA_ZOMBIE) {
        return STATUS_INVALID_PARAMETER;
    }
    g_sas[sa_slot].state = state;
    return STATUS_SUCCESS;
}

IPSEC_EXPORT uint32_t ipsec_sa_delete(uint32_t sa_slot) {
    ensure_init();
    if (sa_slot >= MAX_SAS || g_sas[sa_slot].in_use == 0u) {
        return STATUS_NOT_FOUND;
    }
    zero_bytes((uint8_t *)&g_sas[sa_slot], (uint32_t)sizeof(ipsec_sa_t));
    if (g_stats.active_sas > 0u) {
        g_stats.active_sas--;
    }
    return STATUS_SUCCESS;
}

IPSEC_EXPORT uint32_t ipsec_sa_lookup_spi(uint32_t spi) {
    uint32_t i;
    ensure_init();
    for (i = 0u; i < MAX_SAS; i++) {
        if (g_sas[i].in_use != 0u && g_sas[i].spi == spi) {
            return i;
        }
    }
    return INVALID_INDEX;
}

IPSEC_EXPORT uint32_t ipsec_sa_get_seq(uint32_t sa_slot) {
    ensure_init();
    if (sa_slot >= MAX_SAS || g_sas[sa_slot].in_use == 0u) {
        return 0u;
    }
    return g_sas[sa_slot].send_seq;
}

/* IPSecCalcHeaderOverheadFromSA from ipsec.c */
IPSEC_EXPORT uint32_t ipsec_sa_calc_overhead(uint32_t sa_slot) {
    const ipsec_sa_t *sa;
    uint32_t overhead = 0u;
    uint32_t ah_size;
    uint32_t esp_size;
    uint32_t ops[2];
    uint32_t i;

    ensure_init();
    if (sa_slot >= MAX_SAS || g_sas[sa_slot].in_use == 0u) {
        return 0u;
    }
    sa = &g_sas[sa_slot];
    ah_size = AH_HDR_LEN + sa->truncated_len;
    esp_size = ESP_HDR_LEN + sa->iv_len + sa->replay_len + MAX_PAD_LEN + sa->truncated_len;
    ops[0] = sa->op0;
    ops[1] = sa->op1;
    for (i = 0u; i < 2u; i++) {
        if (ops[i] == IPSEC_OP_ENCRYPT) {
            overhead += esp_size;
        } else if (ops[i] == IPSEC_OP_AUTH) {
            overhead += ah_size;
        }
    }
    if (sa->flags & FLAGS_SA_TUNNEL) {
        overhead += IPV4_HDR_LEN;
    }
    return overhead;
}

/* --- Anti-replay window check (ipsec.c IPSecChkReplayWindow) --- */

IPSEC_EXPORT uint32_t ipsec_chk_replay_window(uint32_t sa_slot, uint32_t seq) {
    ipsec_sa_t *sa;
    uint32_t diff;

    ensure_init();
    if (sa_slot >= MAX_SAS || g_sas[sa_slot].in_use == 0u) {
        return IPSEC_BAD_SPI;
    }
    sa = &g_sas[sa_slot];

    if (sa->flags & FLAGS_SA_DISABLE_ANTI_REPLAY) {
        g_stats.replay_ok++;
        return STATUS_SUCCESS;
    }

    if (seq == sa->replay_start) {
        sa->replay_dropped++;
        g_stats.replay_invalid++;
        return IPSEC_INVALID_REPLAY_WINDOW1;
    }

    if (seq > sa->replay_last_seq) {
        diff = seq - sa->replay_last_seq;
        if (diff < REPLAY_WINDOW_SIZE) {
            replay_shift_left(sa, diff);
            replay_set_bit(sa, 0u);
        } else {
            sa->replay_lo = 1u;
            sa->replay_hi = 0u;
        }
        sa->replay_last_seq = seq;
        g_stats.replay_ok++;
        return STATUS_SUCCESS;
    }

    diff = sa->replay_last_seq - seq;
    if (diff >= REPLAY_WINDOW_SIZE) {
        sa->replay_dropped++;
        g_stats.replay_invalid++;
        return IPSEC_INVALID_REPLAY_WINDOW2;
    }

    if (replay_test_bit(sa, diff) != 0u) {
        sa->replay_dropped++;
        g_stats.replay_dupe++;
        return IPSEC_DUPE_PACKET;
    }

    replay_set_bit(sa, diff);
    g_stats.replay_ok++;
    return STATUS_SUCCESS;
}

/* --- AH header build/parse (ah.h / ah.c) --- */

/*
 * Builds an AH header at g_scratch[offset].
 * Wire format:
 *   [0]    ah_next (next protocol)
 *   [1]    ah_len = (sa->truncated_len + sa->replay_len) >> 2  (ah.c line 368)
 *   [2..3] ah_reserved = 0
 *   [4..7] ah_spi (big-endian)
 *   [8..11] ah_replay (big-endian, incremented send_seq)
 *   [12..] truncated ICV bytes (deterministic FNV-1a keyed digest over payload
 *          when auth_algo != NONE, zeroed otherwise)
 * Returns total AH header length in bytes (0 on error).
 */
IPSEC_EXPORT uint32_t ipsec_ah_build(
    uint32_t sa_slot,
    uint32_t next_proto,
    uint32_t offset,
    uint32_t payload_offset,
    uint32_t payload_len
) {
    ipsec_sa_t *sa;
    uint32_t ah_len_bytes;
    uint32_t seq;
    uint32_t i;

    ensure_init();
    if (sa_slot >= MAX_SAS || g_sas[sa_slot].in_use == 0u) {
        g_stats.ah_failed++;
        return 0u;
    }
    sa = &g_sas[sa_slot];
    ah_len_bytes = AH_HDR_LEN + sa->truncated_len;
    if (offset + ah_len_bytes > SCRATCH_BUF_SIZE ||
        payload_offset + payload_len > SCRATCH_BUF_SIZE) {
        g_stats.ah_failed++;
        return 0u;
    }

    seq = ++sa->send_seq;
    g_scratch[offset + 0u] = (uint8_t)(next_proto & 0xFFu);
    g_scratch[offset + 1u] = (uint8_t)((sa->truncated_len + sa->replay_len) >> 2);
    write_be16(&g_scratch[offset + 2u], 0u);
    write_be32(&g_scratch[offset + 4u], sa->spi);
    write_be32(&g_scratch[offset + 8u], seq);

    zero_bytes(&g_scratch[offset + AH_HDR_LEN], sa->truncated_len);
    if (sa->truncated_len > 0u) {
        uint32_t h = 0x811C9DC5u ^ sa->spi ^ seq;
        for (i = 0u; i < payload_len; i++) {
            h ^= (uint32_t)g_scratch[payload_offset + i];
            h *= 0x01000193u;
        }
        for (i = 0u; i < sa->truncated_len; i += 4u) {
            if (i + 4u <= sa->truncated_len) {
                write_be32(&g_scratch[offset + AH_HDR_LEN + i], h);
                h = (h * 0x01000193u) ^ (i + 1u);
            }
        }
    }

    sa->ah_built++;
    g_stats.ah_created++;
    return ah_len_bytes;
}

/*
 * Parses and verifies an AH header at g_scratch[offset..offset+len].
 * Checks ah_reserved == 0, ah_len == (trunc + replay) >> 2 (ah.c line 542),
 * SPI lookup, and replay window.
 * Returns NTSTATUS / IPSEC_* status code.
 */
IPSEC_EXPORT uint32_t ipsec_ah_parse_verify(uint32_t offset, uint32_t len) {
    uint32_t ah_len_field;
    uint32_t reserved;
    uint32_t spi;
    uint32_t seq;
    uint32_t sa_slot;
    ipsec_sa_t *sa;
    uint32_t status;

    ensure_init();
    if (len < AH_HDR_LEN || offset + len > SCRATCH_BUF_SIZE) {
        g_stats.ah_failed++;
        return IPSEC_INVALID_AH;
    }

    ah_len_field = (uint32_t)g_scratch[offset + 1u];
    reserved = read_be16(&g_scratch[offset + 2u]);
    spi = read_be32(&g_scratch[offset + 4u]);
    seq = read_be32(&g_scratch[offset + 8u]);

    if (reserved != 0u) {
        g_stats.ah_failed++;
        return IPSEC_INVALID_AH;
    }

    sa_slot = ipsec_sa_lookup_spi(spi);
    if (sa_slot == INVALID_INDEX) {
        g_stats.ah_failed++;
        return IPSEC_BAD_SPI;
    }
    sa = &g_sas[sa_slot];

    if (ah_len_field != ((sa->truncated_len + sa->replay_len) >> 2)) {
        g_stats.ah_failed++;
        return STATUS_INVALID_PARAMETER;
    }
    if (len < AH_HDR_LEN + sa->truncated_len) {
        g_stats.ah_failed++;
        return STATUS_BUFFER_TOO_SMALL;
    }

    status = ipsec_chk_replay_window(sa_slot, seq);
    if (status != STATUS_SUCCESS) {
        g_stats.ah_failed++;
        return status;
    }

    sa->ah_verified++;
    g_stats.ah_verified++;
    return STATUS_SUCCESS;
}

/* --- ESP header/trailer helpers (esp.h / esp.c / globals.c) --- */

/* Compute ESP padding length to align (payload_len + NUM_EXTRA) to block_len. */
IPSEC_EXPORT uint32_t ipsec_esp_calc_pad_len(uint32_t payload_len, uint32_t block_len) {
    uint32_t rem;
    if (block_len == 0u) {
        block_len = DES_BLOCKLEN;
    }
    rem = (payload_len + NUM_EXTRA) % block_len;
    if (rem == 0u) {
        return 0u;
    }
    return block_len - rem;
}

/*
 * Builds an ESP header at g_scratch[offset], writes IV (if any), and appends
 * DefaultPad (globals.c) + pad_len + next_proto trailer after payload_len.
 * Payload bytes are assumed already placed at g_scratch[offset + hdr_len].
 * Returns total ESP packet size in bytes (0 on error).
 */
IPSEC_EXPORT uint32_t ipsec_esp_build(
    uint32_t sa_slot,
    uint32_t next_proto,
    uint32_t offset,
    uint32_t payload_len
) {
    ipsec_sa_t *sa;
    uint32_t block_len;
    uint32_t pad_len;
    uint32_t hdr_len;
    uint32_t seq;
    uint32_t total_len;
    uint32_t i;
    uint32_t trailer_off;

    ensure_init();
    if (sa_slot >= MAX_SAS || g_sas[sa_slot].in_use == 0u) {
        g_stats.esp_failed++;
        return 0u;
    }
    sa = &g_sas[sa_slot];
    block_len = g_conf_algos[sa->conf_algo].block_len;
    pad_len = ipsec_esp_calc_pad_len(payload_len, block_len);
    hdr_len = ESP_HDR_LEN + sa->replay_len + sa->iv_len;
    total_len = hdr_len + payload_len + pad_len + NUM_EXTRA + sa->truncated_len;

    if (offset + total_len > SCRATCH_BUF_SIZE) {
        g_stats.esp_failed++;
        return 0u;
    }

    seq = ++sa->send_seq;
    write_be32(&g_scratch[offset + 0u], sa->spi);
    write_be32(&g_scratch[offset + 4u], seq);

    for (i = 0u; i < sa->iv_len; i++) {
        g_scratch[offset + ESP_HDR_LEN + sa->replay_len + i] =
            (uint8_t)((sa->spi ^ seq ^ (i * 0x5Au)) & 0xFFu);
    }

    trailer_off = offset + hdr_len + payload_len;
    for (i = 0u; i < pad_len && i < MAX_PAD_LEN; i++) {
        g_scratch[trailer_off + i] = g_default_pad[i];
    }
    g_scratch[trailer_off + pad_len] = (uint8_t)(pad_len & 0xFFu);
    g_scratch[trailer_off + pad_len + 1u] = (uint8_t)(next_proto & 0xFFu);

    if (sa->truncated_len > 0u) {
        zero_bytes(&g_scratch[trailer_off + pad_len + NUM_EXTRA], sa->truncated_len);
    }

    sa->esp_built++;
    g_stats.esp_created++;
    return total_len;
}

/*
 * Parses and verifies an ESP header + trailer at g_scratch[offset..offset+len].
 * Checks SPI, replay window, pad length bounds, and monotonic DefaultPad bytes.
 * Returns STATUS_SUCCESS or IPSEC_* error code.
 */
IPSEC_EXPORT uint32_t ipsec_esp_parse_verify(uint32_t offset, uint32_t len) {
    uint32_t spi;
    uint32_t seq;
    uint32_t sa_slot;
    ipsec_sa_t *sa;
    uint32_t hdr_len;
    uint32_t trailer_end;
    uint32_t pad_len;
    uint32_t i;
    uint32_t status;

    ensure_init();
    if (len < ESP_HDR_LEN + ESP_REPLAY_LEN + NUM_EXTRA ||
        offset + len > SCRATCH_BUF_SIZE) {
        g_stats.esp_failed++;
        return IPSEC_INVALID_ESP;
    }

    spi = read_be32(&g_scratch[offset + 0u]);
    seq = read_be32(&g_scratch[offset + 4u]);

    sa_slot = ipsec_sa_lookup_spi(spi);
    if (sa_slot == INVALID_INDEX) {
        g_stats.esp_failed++;
        return IPSEC_BAD_SPI;
    }
    sa = &g_sas[sa_slot];

    hdr_len = ESP_HDR_LEN + sa->replay_len + sa->iv_len;
    if (len < hdr_len + NUM_EXTRA + sa->truncated_len) {
        g_stats.esp_failed++;
        return STATUS_BUFFER_TOO_SMALL;
    }

    trailer_end = offset + len - sa->truncated_len;
    pad_len = (uint32_t)g_scratch[trailer_end - 2u];
    if (pad_len > MAX_PAD_LEN || hdr_len + pad_len + NUM_EXTRA + sa->truncated_len > len) {
        g_stats.esp_failed++;
        return IPSEC_INVALID_ESP;
    }

    for (i = 0u; i < pad_len; i++) {
        if (g_scratch[trailer_end - 2u - pad_len + i] != g_default_pad[i]) {
            g_stats.esp_failed++;
            return IPSEC_INVALID_ESP;
        }
    }

    status = ipsec_chk_replay_window(sa_slot, seq);
    if (status != STATUS_SUCCESS) {
        g_stats.esp_failed++;
        return status;
    }

    sa->esp_verified++;
    g_stats.esp_verified++;
    return STATUS_SUCCESS;
}

/* --- Filter database (filter.c IPSecPopulateFilter/Create/Insert/Search/Delete) --- */

IPSEC_EXPORT uint32_t ipsec_filter_add(
    uint32_t src_addr,
    uint32_t src_mask,
    uint32_t dest_addr,
    uint32_t dest_mask,
    uint32_t proto,
    uint32_t src_port,
    uint32_t dest_port,
    uint32_t tunnel_addr,
    uint32_t flags,
    uint32_t priority_index
) {
    uint32_t i;
    uint32_t tunnel_filter = (tunnel_addr != 0u) ? 1u : 0u;
    uint32_t src_port_mask = 0u;
    uint32_t dest_port_mask = 0u;
    uint32_t ones;
    uint32_t chain_size;

    ensure_init();

    if (proto == FILTER_PROTO_TCP || proto == FILTER_PROTO_UDP) {
        if (src_port != 0u) {
            src_port_mask = 0xFFFFu;
        }
        if (dest_port != 0u) {
            dest_port_mask = 0xFFFFu;
        }
    } else {
        src_port = 0u;
        dest_port = 0u;
    }

    /* Duplicate check (IPSecSearchFilter in filter.c) */
    for (i = 0u; i < MAX_FILTERS; i++) {
        const ipsec_filter_t *f = &g_filters[i];
        if (f->in_use != 0u &&
            f->src_addr == src_addr &&
            f->src_mask == src_mask &&
            f->dest_addr == dest_addr &&
            f->dest_mask == dest_mask &&
            f->proto == proto &&
            f->src_port == src_port &&
            f->dest_port == dest_port &&
            f->tunnel_filter == tunnel_filter &&
            (f->flags & (FILTER_FLAGS_INBOUND | FILTER_FLAGS_OUTBOUND)) ==
                (flags & (FILTER_FLAGS_INBOUND | FILTER_FLAGS_OUTBOUND))) {
            return INVALID_INDEX;
        }
    }

    for (i = 0u; i < MAX_FILTERS; i++) {
        if (g_filters[i].in_use == 0u) {
            ipsec_filter_t *f = &g_filters[i];
            zero_bytes((uint8_t *)f, (uint32_t)sizeof(ipsec_filter_t));
            if (tunnel_filter != 0u) {
                chain_size = 1u;
            } else {
                ones = (flags & FILTER_FLAGS_INBOUND)
                    ? count_ones(src_mask)
                    : count_ones(dest_mask);
                chain_size = 1u << ((32u - ones) / SA_CHAIN_WIDTH);
            }
            f->in_use = 1u;
            f->signature = IPSEC_FILTER_SIGNATURE;
            f->filter_id = g_next_filter_id++;
            f->policy_id = f->filter_id;
            f->priority_index = priority_index;
            f->src_addr = src_addr;
            f->src_mask = src_mask;
            f->dest_addr = dest_addr;
            f->dest_mask = dest_mask;
            f->proto = proto;
            f->src_port = src_port;
            f->src_port_mask = src_port_mask;
            f->dest_port = dest_port;
            f->dest_port_mask = dest_port_mask;
            f->tunnel_addr = tunnel_addr;
            f->tunnel_filter = tunnel_filter;
            f->flags = flags;
            f->sa_chain_size = chain_size;
            f->list_bucket = resolve_filter_bucket(tunnel_filter, flags);

            if (tunnel_filter != 0u) {
                g_stats.num_tunnel_filters++;
            } else {
                g_stats.num_masked_filters++;
            }
            g_stats.num_policies++;
            return i;
        }
    }
    return INVALID_INDEX;
}

IPSEC_EXPORT uint32_t ipsec_filter_delete(uint32_t filter_slot) {
    ipsec_filter_t *f;
    ensure_init();
    if (filter_slot >= MAX_FILTERS || g_filters[filter_slot].in_use == 0u) {
        return STATUS_NOT_FOUND;
    }
    f = &g_filters[filter_slot];
    if (f->tunnel_filter != 0u && g_stats.num_tunnel_filters > 0u) {
        g_stats.num_tunnel_filters--;
    } else if (f->tunnel_filter == 0u && g_stats.num_masked_filters > 0u) {
        g_stats.num_masked_filters--;
    }
    if (g_stats.num_policies > 0u) {
        g_stats.num_policies--;
    }
    zero_bytes((uint8_t *)f, (uint32_t)sizeof(ipsec_filter_t));
    return STATUS_SUCCESS;
}

IPSEC_EXPORT uint32_t ipsec_filter_get_chain_size(uint32_t filter_slot) {
    ensure_init();
    if (filter_slot >= MAX_FILTERS || g_filters[filter_slot].in_use == 0u) {
        return 0u;
    }
    return g_filters[filter_slot].sa_chain_size;
}

IPSEC_EXPORT uint32_t ipsec_filter_get_bucket(uint32_t filter_slot) {
    ensure_init();
    if (filter_slot >= MAX_FILTERS || g_filters[filter_slot].in_use == 0u) {
        return INVALID_INDEX;
    }
    return g_filters[filter_slot].list_bucket;
}

/*
 * Matches a packet tuple against installed filters in the given direction.
 * Highest priority_index wins (matching filter.c IPSecInsertFilter ordering).
 * Returns winning filter slot or INVALID_INDEX if no filter matches.
 */
IPSEC_EXPORT uint32_t ipsec_filter_match(
    uint32_t src_addr,
    uint32_t dest_addr,
    uint32_t proto,
    uint32_t src_port,
    uint32_t dest_port,
    uint32_t is_outbound
) {
    uint32_t i;
    uint32_t dir_flag = is_outbound ? FILTER_FLAGS_OUTBOUND : FILTER_FLAGS_INBOUND;
    uint32_t best_slot = INVALID_INDEX;
    uint32_t best_prio = 0u;

    ensure_init();
    for (i = 0u; i < MAX_FILTERS; i++) {
        const ipsec_filter_t *f = &g_filters[i];
        if (f->in_use == 0u) {
            continue;
        }
        if ((f->flags & dir_flag) == 0u) {
            continue;
        }
        if ((src_addr & f->src_mask) != (f->src_addr & f->src_mask)) {
            continue;
        }
        if ((dest_addr & f->dest_mask) != (f->dest_addr & f->dest_mask)) {
            continue;
        }
        if (f->proto != FILTER_PROTO_ANY && f->proto != proto) {
            continue;
        }
        if ((src_port & f->src_port_mask) != (f->src_port & f->src_port_mask)) {
            continue;
        }
        if ((dest_port & f->dest_port_mask) != (f->dest_port & f->dest_port_mask)) {
            continue;
        }
        if (best_slot == INVALID_INDEX || f->priority_index > best_prio) {
            best_slot = i;
            best_prio = f->priority_index;
        }
    }

    if (best_slot != INVALID_INDEX) {
        g_stats.filter_hits++;
    } else {
        g_stats.filter_misses++;
    }
    return best_slot;
}

/* Exempt-port bypass check (ipseceng.h) */
IPSEC_EXPORT uint32_t ipsec_is_exempt_port(uint32_t proto, uint32_t src_port, uint32_t dest_port) {
    if (proto == FILTER_PROTO_UDP) {
        if (src_port == IPSEC_ISAKMP_PORT_HBO || dest_port == IPSEC_ISAKMP_PORT_HBO) {
            return 1u;
        }
        if (src_port == IPSEC_KERBEROS_PORT_HBO || dest_port == IPSEC_KERBEROS_PORT_HBO) {
            return 1u;
        }
        if (src_port == IPSEC_LDAP_PORT_HBO || dest_port == IPSEC_LDAP_PORT_HBO) {
            return 1u;
        }
    }
    return 0u;
}

/* --- Stats getter --- */
/*
 * stat_id:
 *   0=num_masked_filters, 1=num_tunnel_filters, 2=num_policies, 3=active_sas,
 *   4=ah_created, 5=ah_verified, 6=ah_failed,
 *   7=esp_created, 8=esp_verified, 9=esp_failed,
 *   10=replay_ok, 11=replay_invalid, 12=replay_dupe,
 *   13=filter_hits, 14=filter_misses
 */
IPSEC_EXPORT uint32_t ipsec_get_stat(uint32_t stat_id) {
    ensure_init();
    switch (stat_id) {
        case 0u:  return g_stats.num_masked_filters;
        case 1u:  return g_stats.num_tunnel_filters;
        case 2u:  return g_stats.num_policies;
        case 3u:  return g_stats.active_sas;
        case 4u:  return g_stats.ah_created;
        case 5u:  return g_stats.ah_verified;
        case 6u:  return g_stats.ah_failed;
        case 7u:  return g_stats.esp_created;
        case 8u:  return g_stats.esp_verified;
        case 9u:  return g_stats.esp_failed;
        case 10u: return g_stats.replay_ok;
        case 11u: return g_stats.replay_invalid;
        case 12u: return g_stats.replay_dupe;
        case 13u: return g_stats.filter_hits;
        case 14u: return g_stats.filter_misses;
        default:  return 0u;
    }
}
