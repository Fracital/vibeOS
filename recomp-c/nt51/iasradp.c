/*
 * Standalone freestanding C->WASM port of NT 5.1 IAS RADIUS protocol helpers.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/net/ias/:
 *   - protocol/radius/clientstrie.h, clientstrie.cpp  (SubNet, ClientNode, ClientTrie)
 *   - protocol/radius/dictionary.h, dictionary.cpp    (CDictionary, default OctetString)
 *   - protocol/radius/vsadnary.h                      (VSADef, HashByIAS, HashByRADIUS)
 *   - protocol/radius/hash.cpp, hashmd5.cpp           (CHash base, CHashMD5::HashIt shape)
 *   - protocol/radius/radpkt.h                        (PACKETTYPE, attrib IDs, packet limits)
 *   - protocol/radius/radutil.cpp                     (RadiusUtil::getEncodedSize)
 *   - inc/iasinfo.h                                   (RadiusServerCounter, RadiusClientCounter)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

#define IASRADP_INVALID_INDEX 0xFFFFFFFFu

/* radpkt.h: RADIUS packet codes (PACKETTYPE) */
#define IASRADP_PKT_ACCESS_REQUEST      1u
#define IASRADP_PKT_ACCESS_ACCEPT       2u
#define IASRADP_PKT_ACCESS_REJECT       3u
#define IASRADP_PKT_ACCOUNTING_REQUEST  4u
#define IASRADP_PKT_ACCOUNTING_RESPONSE 5u
#define IASRADP_PKT_ACCESS_CHALLENGE    11u

/* radpkt.h: RADIUS attribute types */
#define IASRADP_ATTR_USER_NAME          1u
#define IASRADP_ATTR_USER_PASSWORD      2u
#define IASRADP_ATTR_CHAP_PASSWORD      3u
#define IASRADP_ATTR_NAS_IP_ADDRESS     4u
#define IASRADP_ATTR_CLASS              25u
#define IASRADP_ATTR_VENDOR_SPECIFIC    26u
#define IASRADP_ATTR_NAS_IDENTIFIER     32u
#define IASRADP_ATTR_PROXY_STATE        33u
#define IASRADP_ATTR_ACCT_STATUS_TYPE   40u
#define IASRADP_ATTR_ACCT_SESSION_ID    44u
#define IASRADP_ATTR_TUNNEL_PASSWORD    69u
#define IASRADP_ATTR_EAP_MESSAGE        79u
#define IASRADP_ATTR_SIGNATURE          80u

/* radpkt.h: size and limit constants */
#define IASRADP_MAX_ATTRIBUTE_TYPE      255u
#define IASRADP_MAX_PACKET_TYPE         11u
#define IASRADP_COMPONENT_ATTR_COUNT    6u
#define IASRADP_MIN_PACKET_SIZE         20u
#define IASRADP_MAX_PACKET_SIZE         4096u
#define IASRADP_AUTHENTICATOR_SIZE      16u
#define IASRADP_SIGNATURE_SIZE          16u
#define IASRADP_MAX_PASSWORD_SIZE       253u
#define IASRADP_MAX_ATTRIBUTE_LENGTH    253u
#define IASRADP_MAX_VSA_ATTR_LENGTH     247u
#define IASRADP_ATTRIBUTE_HEADER_SIZE   2u
#define IASRADP_PACKET_HEADER_SIZE      20u

/* Local syntax tags mirroring the IASTYPE cases handled in radutil.cpp */
#define IASRADP_TYPE_INVALID            0u
#define IASRADP_TYPE_BOOLEAN            1u
#define IASRADP_TYPE_INTEGER            2u
#define IASRADP_TYPE_ENUM               3u
#define IASRADP_TYPE_INET_ADDR          4u
#define IASRADP_TYPE_STRING             5u
#define IASRADP_TYPE_OCTET_STRING       6u
#define IASRADP_TYPE_PROV_SPECIFIC      7u
#define IASRADP_TYPE_UTC_TIME           8u

/* inc/iasinfo.h: server and client counter counts */
#define IASRADP_NUM_SERVER_COUNTERS     2u
#define IASRADP_NUM_CLIENT_COUNTERS     17u

/* Static pool capacities (kept static to stay well below the 64 KiB wasm stack) */
#define IASRADP_MAX_TRIE_NODES          128u
#define IASRADP_MAX_VSA_DEFS            64u
#define IASRADP_DUP_CACHE_SIZE          64u
#define IASRADP_MAX_STATS_CLIENTS       32u
#define IASRADP_PKT_SCRATCH_SIZE        4096u

/* clientstrie.h: SubNet and ClientNode representation */
typedef struct {
    uint32_t address;
    uint32_t subNetMask;
    uint32_t firstUniqueBitMask;
} IasSubNet;

typedef struct {
    IasSubNet key;
    uint32_t  clientId; /* 0 means internal/no client, matching value == 0 in clientstrie.cpp */
    uint32_t  zero;     /* child index or IASRADP_INVALID_INDEX */
    uint32_t  one;      /* child index or IASRADP_INVALID_INDEX */
} IasClientNode;

/* ClientNode::Relationship enum from clientstrie.h */
#define IASRADP_REL_CHILD               0u
#define IASRADP_REL_PARENT              1u
#define IASRADP_REL_BROTHER             2u
#define IASRADP_REL_SELF                3u

/* vsadnary.h: VSADef entry */
typedef struct {
    uint32_t vendorID;
    uint32_t vendorType;
    uint32_t vendorTypeWidth;
    uint32_t vendorLengthWidth;
    uint32_t iasID;
    uint32_t iasType;
    uint32_t used;
} IasVsaDef;

/* Duplicate packet detection entry */
typedef struct {
    uint32_t clientIp;
    uint32_t code;
    uint32_t identifier;
    uint32_t hashA;
    uint32_t hashB;
    uint32_t used;
} IasDupEntry;

static IasClientNode g_trie_nodes[IASRADP_MAX_TRIE_NODES];
static uint32_t g_trie_node_count = 0u;
static uint32_t g_trie_root = IASRADP_INVALID_INDEX;

static uint8_t g_dict_type[256];
static uint32_t g_dict_ready = 0u;

static IasVsaDef g_vsa_defs[IASRADP_MAX_VSA_DEFS];
static uint32_t g_vsa_count = 0u;

static IasDupEntry g_dup_cache[IASRADP_DUP_CACHE_SIZE];
static uint32_t g_dup_write_pos = 0u;

static uint32_t g_server_counters[IASRADP_NUM_SERVER_COUNTERS];
static uint32_t g_client_counters[IASRADP_MAX_STATS_CLIENTS][IASRADP_NUM_CLIENT_COUNTERS];

static uint8_t g_pkt_scratch[IASRADP_PKT_SCRATCH_SIZE];

/* -------------------------------------------------------------------------
 * Internal helpers (explicit loops avoid implicit memcpy/memset calls)
 * ------------------------------------------------------------------------- */

static void subnet_init(IasSubNet *out, uint32_t ipAddress, uint32_t width) {
    uint32_t mask;
    uint32_t firstBit;
    /* clientstrie.h: if width is greater than 32, treat it as 32 */
    if (width >= 32u) {
        mask = 0xFFFFFFFFu;
        firstBit = 0u;
    } else if (width == 0u) {
        mask = 0u;
        firstBit = 0x80000000u;
    } else {
        uint32_t shift = 32u - width;
        mask = 0xFFFFFFFFu;
        mask >>= shift;
        mask <<= shift;
        firstBit = 0x80000000u;
        firstBit >>= width;
    }
    out->address = ipAddress & mask;
    out->subNetMask = mask;
    out->firstUniqueBitMask = firstBit;
}

static uint32_t subnet_has_member(const IasSubNet *sn, uint32_t ipAddress) {
    return ((ipAddress & sn->subNetMask) == sn->address) ? 1u : 0u;
}

static uint32_t subnet_has_subnet(const IasSubNet *outer, const IasSubNet *inner) {
    return subnet_has_member(outer, inner->address);
}

static void subnet_smallest_containing(
    const IasSubNet *a,
    const IasSubNet *b,
    IasSubNet *out
) {
    /* clientstrie.cpp: find the most significant bit where addresses differ */
    uint32_t width = 0u;
    uint32_t mask = 0x80000000u;
    while (mask != 0u && (b->address & mask) == (a->address & mask)) {
        mask >>= 1u;
        width += 1u;
    }
    subnet_init(out, a->address, width);
}

static uint32_t node_relationship(const IasClientNode *a, const IasClientNode *b) {
    if (subnet_has_subnet(&a->key, &b->key)) {
        return subnet_has_subnet(&b->key, &a->key) ? IASRADP_REL_SELF : IASRADP_REL_PARENT;
    }
    if (subnet_has_subnet(&b->key, &a->key)) {
        return IASRADP_REL_CHILD;
    }
    return IASRADP_REL_BROTHER;
}

static uint32_t trie_alloc_node(const IasSubNet *sn, uint32_t clientId) {
    uint32_t idx;
    if (g_trie_node_count >= IASRADP_MAX_TRIE_NODES) {
        return IASRADP_INVALID_INDEX;
    }
    idx = g_trie_node_count;
    g_trie_node_count += 1u;
    g_trie_nodes[idx].key.address = sn->address;
    g_trie_nodes[idx].key.subNetMask = sn->subNetMask;
    g_trie_nodes[idx].key.firstUniqueBitMask = sn->firstUniqueBitMask;
    g_trie_nodes[idx].clientId = clientId;
    g_trie_nodes[idx].zero = IASRADP_INVALID_INDEX;
    g_trie_nodes[idx].one = IASRADP_INVALID_INDEX;
    return idx;
}

static void node_set_child(uint32_t parentIdx, uint32_t childIdx) {
    IasClientNode *p = &g_trie_nodes[parentIdx];
    const IasClientNode *c = &g_trie_nodes[childIdx];
    if ((c->key.address & p->key.firstUniqueBitMask) != 0u) {
        p->one = childIdx;
    } else {
        p->zero = childIdx;
    }
}

/* -------------------------------------------------------------------------
 * SubNet / ClientTrie exports (clientstrie.h, clientstrie.cpp)
 * ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t iasradp_subnet_mask(uint32_t width) {
    IasSubNet sn;
    subnet_init(&sn, 0u, width);
    return sn.subNetMask;
}

WASM_EXPORT uint32_t iasradp_subnet_first_unique_bit_mask(uint32_t width) {
    IasSubNet sn;
    subnet_init(&sn, 0u, width);
    return sn.firstUniqueBitMask;
}

WASM_EXPORT uint32_t iasradp_subnet_has_member(uint32_t netIp, uint32_t width, uint32_t testIp) {
    IasSubNet sn;
    subnet_init(&sn, netIp, width);
    return subnet_has_member(&sn, testIp);
}

WASM_EXPORT void iasradp_trie_clear(void) {
    uint32_t i;
    for (i = 0u; i < IASRADP_MAX_TRIE_NODES; i += 1u) {
        g_trie_nodes[i].key.address = 0u;
        g_trie_nodes[i].key.subNetMask = 0u;
        g_trie_nodes[i].key.firstUniqueBitMask = 0u;
        g_trie_nodes[i].clientId = 0u;
        g_trie_nodes[i].zero = IASRADP_INVALID_INDEX;
        g_trie_nodes[i].one = IASRADP_INVALID_INDEX;
    }
    g_trie_node_count = 0u;
    g_trie_root = IASRADP_INVALID_INDEX;
}

WASM_EXPORT uint32_t iasradp_trie_node_count(void) {
    return g_trie_node_count;
}

WASM_EXPORT uint32_t iasradp_trie_insert(uint32_t ipAddress, uint32_t width, uint32_t clientId) {
    IasSubNet sn;
    uint32_t newIdx;
    uint32_t *slot;

    subnet_init(&sn, ipAddress, width);
    newIdx = trie_alloc_node(&sn, clientId);
    if (newIdx == IASRADP_INVALID_INDEX) {
        return 0u;
    }

    slot = &g_trie_root;
    for (;;) {
        uint32_t curIdx = *slot;
        if (curIdx == IASRADP_INVALID_INDEX) {
            *slot = newIdx;
            return 1u;
        }
        {
            uint32_t rel = node_relationship(&g_trie_nodes[curIdx], &g_trie_nodes[newIdx]);
            if (rel == IASRADP_REL_PARENT) {
                IasClientNode *cur = &g_trie_nodes[curIdx];
                if ((g_trie_nodes[newIdx].key.address & cur->key.firstUniqueBitMask) != 0u) {
                    slot = &cur->one;
                } else {
                    slot = &cur->zero;
                }
            } else if (rel == IASRADP_REL_CHILD) {
                node_set_child(newIdx, curIdx);
                *slot = newIdx;
                return 1u;
            } else if (rel == IASRADP_REL_BROTHER) {
                IasSubNet parentSn;
                uint32_t parentIdx;
                subnet_smallest_containing(
                    &g_trie_nodes[curIdx].key,
                    &g_trie_nodes[newIdx].key,
                    &parentSn
                );
                parentIdx = trie_alloc_node(&parentSn, 0u);
                if (parentIdx == IASRADP_INVALID_INDEX) {
                    return 0u;
                }
                node_set_child(parentIdx, curIdx);
                node_set_child(parentIdx, newIdx);
                *slot = parentIdx;
                return 1u;
            } else {
                /* IASRADP_REL_SELF: first entry takes precedence (clientstrie.cpp) */
                return 2u;
            }
        }
    }
}

WASM_EXPORT uint32_t iasradp_trie_find(uint32_t ipAddress) {
    uint32_t bestClient = 0u;
    uint32_t curIdx = g_trie_root;

    while (curIdx != IASRADP_INVALID_INDEX) {
        const IasClientNode *n = &g_trie_nodes[curIdx];
        if (!subnet_has_member(&n->key, ipAddress)) {
            break;
        }
        if (n->clientId != 0u) {
            bestClient = n->clientId;
        }
        if ((ipAddress & n->key.firstUniqueBitMask) != 0u) {
            curIdx = n->one;
        } else {
            curIdx = n->zero;
        }
    }
    return bestClient;
}

/* -------------------------------------------------------------------------
 * CDictionary & VSADictionary exports (dictionary.h, dictionary.cpp, vsadnary.h)
 * ------------------------------------------------------------------------- */

WASM_EXPORT void iasradp_dict_init(void) {
    uint32_t i;
    /* dictionary.cpp: when in doubt, assume OctetString */
    for (i = 0u; i < 256u; i += 1u) {
        g_dict_type[i] = (uint8_t)IASRADP_TYPE_OCTET_STRING;
    }

    /* Seed standard RADIUS attributes cited in radpkt.h */
    g_dict_type[IASRADP_ATTR_USER_NAME]        = (uint8_t)IASRADP_TYPE_STRING;
    g_dict_type[IASRADP_ATTR_USER_PASSWORD]    = (uint8_t)IASRADP_TYPE_OCTET_STRING;
    g_dict_type[IASRADP_ATTR_CHAP_PASSWORD]    = (uint8_t)IASRADP_TYPE_OCTET_STRING;
    g_dict_type[IASRADP_ATTR_NAS_IP_ADDRESS]   = (uint8_t)IASRADP_TYPE_INET_ADDR;
    g_dict_type[IASRADP_ATTR_CLASS]            = (uint8_t)IASRADP_TYPE_OCTET_STRING;
    g_dict_type[IASRADP_ATTR_VENDOR_SPECIFIC]  = (uint8_t)IASRADP_TYPE_OCTET_STRING;
    g_dict_type[IASRADP_ATTR_NAS_IDENTIFIER]   = (uint8_t)IASRADP_TYPE_STRING;
    g_dict_type[IASRADP_ATTR_PROXY_STATE]      = (uint8_t)IASRADP_TYPE_OCTET_STRING;
    g_dict_type[IASRADP_ATTR_ACCT_STATUS_TYPE] = (uint8_t)IASRADP_TYPE_ENUM;
    g_dict_type[IASRADP_ATTR_ACCT_SESSION_ID]  = (uint8_t)IASRADP_TYPE_STRING;
    g_dict_type[IASRADP_ATTR_TUNNEL_PASSWORD]  = (uint8_t)IASRADP_TYPE_OCTET_STRING;
    g_dict_type[IASRADP_ATTR_EAP_MESSAGE]      = (uint8_t)IASRADP_TYPE_OCTET_STRING;
    g_dict_type[IASRADP_ATTR_SIGNATURE]        = (uint8_t)IASRADP_TYPE_OCTET_STRING;

    g_dict_ready = 1u;
}

WASM_EXPORT void iasradp_dict_set_type(uint32_t radiusId, uint32_t iasType) {
    if (!g_dict_ready) {
        iasradp_dict_init();
    }
    if (radiusId <= IASRADP_MAX_ATTRIBUTE_TYPE) {
        g_dict_type[radiusId] = (uint8_t)iasType;
    }
}

WASM_EXPORT uint32_t iasradp_dict_get_type(uint32_t radiusId) {
    if (!g_dict_ready) {
        iasradp_dict_init();
    }
    if (radiusId > IASRADP_MAX_ATTRIBUTE_TYPE) {
        return IASRADP_TYPE_OCTET_STRING;
    }
    return (uint32_t)g_dict_type[radiusId];
}

WASM_EXPORT uint32_t iasradp_dict_encoded_size(uint32_t iasType, uint32_t octetLen) {
    /* radutil.cpp: RadiusUtil::getEncodedSize */
    switch (iasType) {
        case IASRADP_TYPE_BOOLEAN:
        case IASRADP_TYPE_INTEGER:
        case IASRADP_TYPE_ENUM:
        case IASRADP_TYPE_INET_ADDR:
        case IASRADP_TYPE_UTC_TIME:
            return 4u;
        case IASRADP_TYPE_STRING:
        case IASRADP_TYPE_OCTET_STRING:
        case IASRADP_TYPE_PROV_SPECIFIC:
            return octetLen;
        default:
            return 0u;
    }
}

WASM_EXPORT void iasradp_vsa_clear(void) {
    uint32_t i;
    for (i = 0u; i < IASRADP_MAX_VSA_DEFS; i += 1u) {
        g_vsa_defs[i].vendorID = 0u;
        g_vsa_defs[i].vendorType = 0u;
        g_vsa_defs[i].vendorTypeWidth = 0u;
        g_vsa_defs[i].vendorLengthWidth = 0u;
        g_vsa_defs[i].iasID = 0u;
        g_vsa_defs[i].iasType = 0u;
        g_vsa_defs[i].used = 0u;
    }
    g_vsa_count = 0u;
}

WASM_EXPORT uint32_t iasradp_vsa_hash_radius(uint32_t vendorId, uint32_t vendorType) {
    /* vsadnary.h: VSADef::HashByRADIUS */
    return vendorId ^ vendorType;
}

WASM_EXPORT uint32_t iasradp_vsa_insert(
    uint32_t vendorId,
    uint32_t vendorType,
    uint32_t vendorTypeWidth,
    uint32_t vendorLengthWidth,
    uint32_t iasId,
    uint32_t iasType
) {
    uint32_t idx;
    if (g_vsa_count >= IASRADP_MAX_VSA_DEFS) {
        return IASRADP_INVALID_INDEX;
    }
    idx = g_vsa_count;
    g_vsa_count += 1u;
    g_vsa_defs[idx].vendorID = vendorId;
    g_vsa_defs[idx].vendorType = vendorType;
    g_vsa_defs[idx].vendorTypeWidth = vendorTypeWidth;
    g_vsa_defs[idx].vendorLengthWidth = vendorLengthWidth;
    g_vsa_defs[idx].iasID = iasId;
    g_vsa_defs[idx].iasType = iasType;
    g_vsa_defs[idx].used = 1u;
    return idx;
}

WASM_EXPORT uint32_t iasradp_vsa_find_by_ias(uint32_t iasId) {
    uint32_t i;
    for (i = 0u; i < g_vsa_count; i += 1u) {
        if (g_vsa_defs[i].used != 0u && g_vsa_defs[i].iasID == iasId) {
            return i;
        }
    }
    return IASRADP_INVALID_INDEX;
}

WASM_EXPORT uint32_t iasradp_vsa_find_by_radius(uint32_t vendorId, uint32_t vendorType, uint32_t vendorTypeWidth) {
    uint32_t i;
    /* vsadnary.h: EqualByRADIUS compares first 3 DWORDs (vendorID, vendorType, vendorTypeWidth) */
    for (i = 0u; i < g_vsa_count; i += 1u) {
        if (g_vsa_defs[i].used != 0u &&
            g_vsa_defs[i].vendorID == vendorId &&
            g_vsa_defs[i].vendorType == vendorType &&
            g_vsa_defs[i].vendorTypeWidth == vendorTypeWidth) {
            return i;
        }
    }
    return IASRADP_INVALID_INDEX;
}

WASM_EXPORT uint32_t iasradp_vsa_get_ias_type(uint32_t idx) {
    if (idx >= g_vsa_count || g_vsa_defs[idx].used == 0u) {
        return IASRADP_TYPE_INVALID;
    }
    return g_vsa_defs[idx].iasType;
}

/* -------------------------------------------------------------------------
 * Packet header validation, hashing & duplicate cache
 * (radpkt.h, hash.cpp base, hashmd5.cpp 5-buffer shape)
 * ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t iasradp_validate_packet_header(uint32_t code, uint32_t length) {
    if (length < IASRADP_MIN_PACKET_SIZE || length > IASRADP_MAX_PACKET_SIZE) {
        return 0u;
    }
    switch (code) {
        case IASRADP_PKT_ACCESS_REQUEST:
        case IASRADP_PKT_ACCESS_ACCEPT:
        case IASRADP_PKT_ACCESS_REJECT:
        case IASRADP_PKT_ACCOUNTING_REQUEST:
        case IASRADP_PKT_ACCOUNTING_RESPONSE:
        case IASRADP_PKT_ACCESS_CHALLENGE:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint8_t *iasradp_packet_buf_ptr(void) {
    return g_pkt_scratch;
}

WASM_EXPORT uint32_t iasradp_hash_bytes(uint32_t len, uint32_t seed) {
    uint32_t h = (seed == 0u) ? 2166136261u : seed;
    uint32_t i;
    if (len > IASRADP_PKT_SCRATCH_SIZE) {
        len = IASRADP_PKT_SCRATCH_SIZE;
    }
    for (i = 0u; i < len; i += 1u) {
        h ^= (uint32_t)g_pkt_scratch[i];
        h *= 16777619u;
    }
    return h;
}

WASM_EXPORT void iasradp_dup_cache_clear(void) {
    uint32_t i;
    for (i = 0u; i < IASRADP_DUP_CACHE_SIZE; i += 1u) {
        g_dup_cache[i].clientIp = 0u;
        g_dup_cache[i].code = 0u;
        g_dup_cache[i].identifier = 0u;
        g_dup_cache[i].hashA = 0u;
        g_dup_cache[i].hashB = 0u;
        g_dup_cache[i].used = 0u;
    }
    g_dup_write_pos = 0u;
}

WASM_EXPORT uint32_t iasradp_dup_cache_check_and_insert(
    uint32_t clientIp,
    uint32_t code,
    uint32_t identifier,
    uint32_t packetLen
) {
    uint32_t hA = iasradp_hash_bytes(packetLen, 2166136261u ^ clientIp);
    uint32_t hB = iasradp_hash_bytes(packetLen, 0x9E3779B9u ^ identifier ^ (code << 8u));
    uint32_t i;

    for (i = 0u; i < IASRADP_DUP_CACHE_SIZE; i += 1u) {
        if (g_dup_cache[i].used != 0u &&
            g_dup_cache[i].clientIp == clientIp &&
            g_dup_cache[i].code == code &&
            g_dup_cache[i].identifier == identifier &&
            g_dup_cache[i].hashA == hA &&
            g_dup_cache[i].hashB == hB) {
            return 1u;
        }
    }

    g_dup_cache[g_dup_write_pos].clientIp = clientIp;
    g_dup_cache[g_dup_write_pos].code = code;
    g_dup_cache[g_dup_write_pos].identifier = identifier;
    g_dup_cache[g_dup_write_pos].hashA = hA;
    g_dup_cache[g_dup_write_pos].hashB = hB;
    g_dup_cache[g_dup_write_pos].used = 1u;
    g_dup_write_pos = (g_dup_write_pos + 1u) % IASRADP_DUP_CACHE_SIZE;
    return 0u;
}

/* -------------------------------------------------------------------------
 * Statistics counters (inc/iasinfo.h)
 * ------------------------------------------------------------------------- */

WASM_EXPORT void iasradp_stats_reset(void) {
    uint32_t i;
    uint32_t j;
    for (i = 0u; i < IASRADP_NUM_SERVER_COUNTERS; i += 1u) {
        g_server_counters[i] = 0u;
    }
    for (i = 0u; i < IASRADP_MAX_STATS_CLIENTS; i += 1u) {
        for (j = 0u; j < IASRADP_NUM_CLIENT_COUNTERS; j += 1u) {
            g_client_counters[i][j] = 0u;
        }
    }
}

WASM_EXPORT uint32_t iasradp_server_counter_inc(uint32_t counterId) {
    if (counterId >= IASRADP_NUM_SERVER_COUNTERS) {
        return 0u;
    }
    g_server_counters[counterId] += 1u;
    return g_server_counters[counterId];
}

WASM_EXPORT uint32_t iasradp_server_counter_get(uint32_t counterId) {
    if (counterId >= IASRADP_NUM_SERVER_COUNTERS) {
        return 0u;
    }
    return g_server_counters[counterId];
}

WASM_EXPORT uint32_t iasradp_client_counter_inc(uint32_t clientSlot, uint32_t counterId) {
    if (clientSlot >= IASRADP_MAX_STATS_CLIENTS || counterId >= IASRADP_NUM_CLIENT_COUNTERS) {
        return 0u;
    }
    g_client_counters[clientSlot][counterId] += 1u;
    return g_client_counters[clientSlot][counterId];
}

WASM_EXPORT uint32_t iasradp_client_counter_get(uint32_t clientSlot, uint32_t counterId) {
    if (clientSlot >= IASRADP_MAX_STATS_CLIENTS || counterId >= IASRADP_NUM_CLIENT_COUNTERS) {
        return 0u;
    }
    return g_client_counters[clientSlot][counterId];
}
