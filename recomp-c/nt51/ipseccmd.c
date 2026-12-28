/*
 * NT 5.1 (Windows XP SP1) IPSec Command Line Tool (ipseccmd)
 * Policy parser & validator ported to standalone freestanding C->WASM.
 *
 * Source tree: /home/dev/src/NT5.1/Source/XPSP1/NT/net/ipsec/ipseccmd/
 * Files referenced:
 *   - ipseccmd.h:   POTF_NO_FILTERS, POTF_STORAGE_OPEN_FAILED,
 *                   POTF_PARPC_SLEEPTIME, POTF_START_GUID, MAX_GUID_DATA3.
 *   - pol2stor.h:   P2STORE_DEFAULT_POLLINT (60*180), P2STORE_MISSING_NAME,
 *                   P2S_MAJOR_VER (0x00010000), P2S_MINOR_VER (0x00000000).
 *   - pol2stor.cpp: IPSECPolicyToStorage::MakeNegotiationPolicy (PFS roll-up,
 *                   soft SA append), MakeRule (default response detection,
 *                   interface type mapping, tunnel flag),
 *                   MakeDefaultResponseNegotiationPolicy (6 standard methods:
 *                   ESP[3DES,SHA1], ESP[3DES,MD5], ESP[DES,SHA1], ESP[DES,MD5],
 *                   AH[SHA1], AH[MD5]).
 *   - text2pol.h:   POTF_MAX_STRLEN, tokens, POTF_DEFAULT_RESPONSE_FLAG,
 *                   POTF_TCP_PROTNUM / UDP / ICMP / RAW, command-line flags,
 *                   POTF_MIN_P2LIFE_BYTES (20480), POTF_MIN_P2LIFE_TIME (300),
 *                   POTF_DEFAULT_P1REKEY_TIME (480*60), StorageType enum.
 *   - t2pmsgs.mc:   T2P_* return codes (T2P_OK = 0x1 .. T2P_P2REKEY_TOO_LOW = 0x1B).
 *   - ../inc/polstore2.h: PAS_INTERFACE_TYPE_{NONE,DIALUP,LAN,ALL}.
 *
 * Freestanding WASM rules: 0 imports, static buffers only, no 64-bit math,
 * no memcpy/memset/memcmp calls, uint8_t/uint32_t exported parameters only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Constants from ipseccmd.h, pol2stor.h, text2pol.h, polstore2.h --- */

#define POTF_MAX_STRLEN             256u
#define POTF_PARPC_SLEEPTIME        60000u
#define POTF_NO_FILTERS             0x80001102u
#define POTF_STORAGE_OPEN_FAILED    0x80001103u

#define P2STORE_DEFAULT_POLLINT     (60u * 180u)
#define P2STORE_MISSING_NAME        0x00000013u
#define P2S_MAJOR_VER               0x00010000u
#define P2S_MINOR_VER               0x00000000u

#define POTF_DEFAULT_RESPONSE_FLAG  0x00001000u
#define POTF_TCP_PROTNUM            6u
#define POTF_UDP_PROTNUM            17u
#define POTF_ICMP_PROTNUM           1u
#define POTF_RAW_PROTNUM            255u

#define POTF_OAKLEY_ALGOKEYLEN      64u
#define POTF_OAKLEY_ALGOROUNDS      8u
#define POTF_MIN_P2LIFE_BYTES       20480u
#define POTF_MIN_P2LIFE_TIME        300u
#define POTF_DEF_P1SOFT_TIME        300u
#define POTF_DEFAULT_P1REKEY_TIME   (480u * 60u)
#define POTF_DEFAULT_P1REKEY_QMS    0u

/* net/ipsec/inc/polstore2.h */
#define PAS_INTERFACE_TYPE_NONE     0
#define PAS_INTERFACE_TYPE_DIALUP   (-1)
#define PAS_INTERFACE_TYPE_LAN      (-2)
#define PAS_INTERFACE_TYPE_ALL      (-3)

/* T2P_* return codes from t2pmsgs.mc (MessageId values) */
#define T2P_OK                      0x01u
#define T2P_WINSOCK_INITFAIL        0x02u
#define T2P_PASSTHRU_NOT_CLOSED     0x03u
#define T2P_DROP_NOT_CLOSED         0x04u
#define T2P_NOSRCDEST_TOKEN         0x05u
#define T2P_NULL_STRING             0x06u
#define T2P_DNSLOOKUP_FAILED        0x07u
#define T2P_INVALID_ADDR            0x08u
#define T2P_INVALID_PROTOCOL        0x09u
#define T2P_INVALID_P2REKEY_UNIT    0x0Au
#define T2P_INVALID_HASH_ALG        0x0Bu
#define T2P_GENERAL_PARSE_ERROR     0x0Cu
#define T2P_DUP_ALGS                0x0Du
#define T2P_NONE_NONE               0x0Eu
#define T2P_INCOMPLETE_ESPALGS      0x0Fu
#define T2P_INVALID_IPSECPROT       0x10u
#define T2P_NO_PRESHARED_KEY        0x11u
#define T2P_INVALID_AUTH_METHOD     0x12u
#define T2P_MB2WC_FAILED            0x13u
#define T2P_INVALID_P1GROUP         0x14u
#define T2P_P1GROUP_MISSING         0x15u
#define T2P_INVALID_P1REKEY_UNIT    0x16u
#define T2P_INVALID_STORAGE_INFO    0x17u
#define T2P_MIXED_MODES             0x18u
#define T2P_NO_STORAGE_INFO         0x19u
#define T2P_NO_DESTADDR             0x1Au
#define T2P_P2REKEY_TOO_LOW         0x1Bu

/* Address types matching winipsec IP_ADDR_* semantics */
#define ADDR_TYPE_UNIQUE            1u
#define ADDR_TYPE_SUBNET            2u
#define ADDR_TYPE_ME                3u
#define ADDR_TYPE_ANY               4u

/* Filter action classification */
#define ACTION_NORMAL_IPSEC         0u
#define ACTION_PASSTHRU             1u
#define ACTION_DROP                 2u
#define ACTION_INBOUND_PASSTHRU     3u
#define ACTION_DEFAULT_RESPONSE     4u

/* Standard RFC 2407 DOI algorithm IDs used by MakeDefaultResponseNegotiationPolicy */
#define IPSEC_DOI_AH_NONE           0u
#define IPSEC_DOI_AH_MD5            1u
#define IPSEC_DOI_AH_SHA1           2u
#define IPSEC_DOI_ESP_NONE          0u
#define IPSEC_DOI_ESP_DES           2u
#define IPSEC_DOI_ESP_3_DES         3u

/* Operation codes matching pol2stor.cpp MakeNegotiationPolicy */
#define OP_NONE                     0u
#define OP_AUTH                     1u
#define OP_ENCRYPT                  2u

/* Auth types matching text2pol.h POTF_OAKAUTH_* */
#define AUTH_NONE                   0u
#define AUTH_PRESHARED              1u
#define AUTH_KERBEROS               2u
#define AUTH_CERT                   3u

/* StorageType enum from text2pol.h */
#define STORAGE_TYPE_NONE           0u
#define STORAGE_TYPE_DS             1u
#define STORAGE_TYPE_REGISTRY       2u
#define STORAGE_TYPE_CACHE          3u

/* Policy mode flags for validate_policy_mode */
#define MODE_FLAG_STATIC            0x01u
#define MODE_FLAG_DYNAMIC           0x02u
#define MODE_FLAG_QUERY             0x04u
#define MODE_FLAG_SET_ACTIVE        0x08u
#define MODE_FLAG_SET_INACTIVE      0x10u
#define MODE_FLAG_DELETE_RULE       0x20u
#define MODE_FLAG_DELETE_POLICY     0x40u
#define MODE_FLAG_DEFAULT_RESP      0x80u
#define MODE_FLAG_TUNNEL            0x100u
#define MODE_FLAG_ALLOW_SOFT        0x200u

/* Buffer sizes (kept static so WASM stack stays well below 64 KiB) */
#define SCRATCH_BUF_CAP             4096u
#define MAX_PARSED_FILTERS          8u
#define MAX_DEFAULT_METHODS         6u

/* --- Data structures --- */

typedef struct {
    uint32_t src_ip;
    uint32_t src_mask;
    uint32_t src_port;
    uint32_t src_type;
    uint32_t dst_ip;
    uint32_t dst_mask;
    uint32_t dst_port;
    uint32_t dst_type;
    uint32_t protocol;
    uint32_t mirrored;
    uint32_t action;
    uint32_t flags;
} parsed_filter_t;

typedef struct {
    uint32_t operation;
    uint32_t algo_id;
    uint32_t sec_algo_id;
    uint32_t key_len;
    uint32_t rounds;
} parsed_algo_t;

typedef struct {
    uint32_t algo_count;
    parsed_algo_t algos[2];
    uint32_t rekey_kb;
    uint32_t rekey_sec;
    uint32_t pfs_required;
    uint32_t allow_soft;
} parsed_offer_t;

typedef struct {
    uint32_t stat_filters_parsed;
    uint32_t stat_mirrors_generated;
    uint32_t stat_offers_parsed;
    uint32_t stat_auths_parsed;
    uint32_t stat_storage_parsed;
    uint32_t stat_errors;
} ipseccmd_stats_t;

/* --- Static module state --- */

static uint8_t g_buf[SCRATCH_BUF_CAP];
static parsed_filter_t g_filters[MAX_PARSED_FILTERS];
static uint32_t g_filter_count = 0u;
static parsed_offer_t g_offer;
static parsed_offer_t g_default_methods[MAX_DEFAULT_METHODS];
static uint32_t g_default_loaded = 0u;
static uint32_t g_last_ip = 0u;
static uint32_t g_last_proto = 0u;
static uint32_t g_last_auth_type = AUTH_NONE;
static uint32_t g_last_auth_len = 0u;
static uint32_t g_last_storage_type = STORAGE_TYPE_NONE;
static uint32_t g_last_storage_has_name = 0u;
static uint32_t g_last_action = ACTION_NORMAL_IPSEC;
static uint32_t g_last_error = T2P_OK;
static ipseccmd_stats_t g_stats;

/* --- Freestanding helpers (no libc imports) --- */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint8_t to_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t slice_eq_ci(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (i < len && lit[i] != '\0') {
        if (to_upper(s[i]) != to_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len && lit[i] == '\0') ? 1u : 0u;
}

static void trim_slice(const uint8_t **ptr, uint32_t *len) {
    const uint8_t *p = *ptr;
    uint32_t n = *len;
    while (n > 0u && is_space(p[0])) {
        p++;
        n--;
    }
    while (n > 0u && is_space(p[n - 1u])) {
        n--;
    }
    *ptr = p;
    *len = n;
}

static uint32_t clamp_slice(uint32_t off, uint32_t len,
                            const uint8_t **out_p, uint32_t *out_len) {
    if (off >= SCRATCH_BUF_CAP) {
        return 0u;
    }
    if (len > SCRATCH_BUF_CAP - off) {
        len = SCRATCH_BUF_CAP - off;
    }
    *out_p = &g_buf[off];
    *out_len = len;
    return 1u;
}

static uint32_t parse_uint_dec(const uint8_t *s, uint32_t len, uint32_t *out_val) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint32_t d;
        if (!is_digit(s[i])) {
            return 0u;
        }
        d = (uint32_t)(s[i] - (uint8_t)'0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0u;
        }
        val = val * 10u + d;
    }
    *out_val = val;
    return 1u;
}

static uint32_t parse_ipv4_internal(const uint8_t *s, uint32_t len, uint32_t *out_ip) {
    uint32_t octet = 0u;
    uint32_t ip = 0u;
    uint32_t digits = 0u;
    uint32_t val = 0u;
    uint32_t i;

    if (len == 0u) {
        return T2P_NULL_STRING;
    }

    for (i = 0u; i < len; i++) {
        uint8_t c = s[i];
        if (is_digit(c)) {
            val = val * 10u + (uint32_t)(c - (uint8_t)'0');
            digits++;
            if (digits > 3u || val > 255u) {
                return T2P_INVALID_ADDR;
            }
        } else if (c == (uint8_t)'.') {
            if (digits == 0u || octet >= 3u) {
                return T2P_INVALID_ADDR;
            }
            ip = (ip << 8) | val;
            octet++;
            digits = 0u;
            val = 0u;
        } else {
            return T2P_INVALID_ADDR;
        }
    }

    if (digits == 0u || octet != 3u) {
        return T2P_INVALID_ADDR;
    }
    ip = (ip << 8) | val;
    *out_ip = ip;
    return T2P_OK;
}

static uint32_t parse_proto_internal(const uint8_t *s, uint32_t len, uint32_t *out_proto) {
    uint32_t num = 0u;
    trim_slice(&s, &len);
    if (len == 0u) {
        *out_proto = 0u;
        return T2P_OK;
    }
    if (slice_eq_ci(s, len, "TCP")) {
        *out_proto = POTF_TCP_PROTNUM;
        return T2P_OK;
    }
    if (slice_eq_ci(s, len, "UDP")) {
        *out_proto = POTF_UDP_PROTNUM;
        return T2P_OK;
    }
    if (slice_eq_ci(s, len, "ICMP")) {
        *out_proto = POTF_ICMP_PROTNUM;
        return T2P_OK;
    }
    if (slice_eq_ci(s, len, "RAW")) {
        *out_proto = POTF_RAW_PROTNUM;
        return T2P_OK;
    }
    if (slice_eq_ci(s, len, "*")) {
        *out_proto = 0u;
        return T2P_OK;
    }
    if (parse_uint_dec(s, len, &num) && num <= 255u) {
        *out_proto = num;
        return T2P_OK;
    }
    return T2P_INVALID_PROTOCOL;
}

static uint32_t parse_endpoint(const uint8_t *s, uint32_t len,
                               uint32_t *out_ip, uint32_t *out_mask,
                               uint32_t *out_port, uint32_t *out_type,
                               uint32_t *out_proto, uint32_t allow_proto) {
    uint32_t slash_pos = len;
    uint32_t colon1 = len;
    uint32_t colon2 = len;
    uint32_t i;
    const uint8_t *addr_s;
    uint32_t addr_len;
    const uint8_t *mask_s = 0;
    uint32_t mask_len = 0u;
    const uint8_t *port_s = 0;
    uint32_t port_len = 0u;
    const uint8_t *proto_s = 0;
    uint32_t proto_len = 0u;
    uint32_t rc;

    trim_slice(&s, &len);
    if (len == 0u) {
        return T2P_NULL_STRING;
    }

    for (i = 0u; i < len; i++) {
        if (s[i] == (uint8_t)'/' && slash_pos == len && colon1 == len) {
            slash_pos = i;
        } else if (s[i] == (uint8_t)':') {
            if (colon1 == len) {
                colon1 = i;
            } else if (colon2 == len) {
                colon2 = i;
            } else {
                return T2P_GENERAL_PARSE_ERROR;
            }
        }
    }

    addr_s = s;
    if (slash_pos < len) {
        addr_len = slash_pos;
        mask_s = &s[slash_pos + 1u];
        mask_len = ((colon1 < len) ? colon1 : len) - (slash_pos + 1u);
    } else {
        addr_len = (colon1 < len) ? colon1 : len;
    }

    if (colon1 < len) {
        port_s = &s[colon1 + 1u];
        port_len = ((colon2 < len) ? colon2 : len) - (colon1 + 1u);
    }
    if (colon2 < len) {
        if (!allow_proto) {
            return T2P_GENERAL_PARSE_ERROR;
        }
        proto_s = &s[colon2 + 1u];
        proto_len = len - (colon2 + 1u);
    }

    trim_slice(&addr_s, &addr_len);
    if (addr_len == 1u && addr_s[0] == (uint8_t)'0') {
        *out_ip = 0u;
        *out_mask = 0xFFFFFFFFu;
        *out_type = ADDR_TYPE_ME;
    } else if (addr_len == 1u && addr_s[0] == (uint8_t)'*') {
        *out_ip = 0u;
        *out_mask = 0u;
        *out_type = ADDR_TYPE_ANY;
    } else {
        rc = parse_ipv4_internal(addr_s, addr_len, out_ip);
        if (rc != T2P_OK) {
            return rc;
        }
        *out_mask = 0xFFFFFFFFu;
        *out_type = ADDR_TYPE_UNIQUE;
    }

    if (mask_s != 0 && mask_len > 0u) {
        uint32_t prefix = 0u;
        trim_slice(&mask_s, &mask_len);
        rc = parse_ipv4_internal(mask_s, mask_len, out_mask);
        if (rc != T2P_OK) {
            if (parse_uint_dec(mask_s, mask_len, &prefix) && prefix <= 32u) {
                *out_mask = (prefix == 0u) ? 0u : (0xFFFFFFFFu << (32u - prefix));
            } else {
                return T2P_INVALID_ADDR;
            }
        }
        if (*out_type == ADDR_TYPE_UNIQUE && *out_mask != 0xFFFFFFFFu) {
            *out_type = ADDR_TYPE_SUBNET;
        }
    }

    *out_port = 0u;
    if (port_s != 0 && port_len > 0u) {
        uint32_t port = 0u;
        trim_slice(&port_s, &port_len);
        if (port_len == 1u && port_s[0] == (uint8_t)'*') {
            *out_port = 0u;
        } else if (parse_uint_dec(port_s, port_len, &port) && port <= 65535u) {
            *out_port = port;
        } else {
            return T2P_GENERAL_PARSE_ERROR;
        }
    }

    if (allow_proto && out_proto != 0) {
        if (proto_s != 0) {
            rc = parse_proto_internal(proto_s, proto_len, out_proto);
            if (rc != T2P_OK) {
                return rc;
            }
        } else {
            *out_proto = 0u;
        }
    }

    return T2P_OK;
}

static uint32_t parse_algo_block(const uint8_t *s, uint32_t len, parsed_algo_t *out) {
    uint32_t open_pos = len;
    uint32_t close_pos = len;
    uint32_t i;
    const uint8_t *prot_s;
    uint32_t prot_len;
    const uint8_t *inner_s;
    uint32_t inner_len;

    trim_slice(&s, &len);
    if (len == 0u) {
        return T2P_NULL_STRING;
    }

    for (i = 0u; i < len; i++) {
        if (s[i] == (uint8_t)'[' && open_pos == len) {
            open_pos = i;
        } else if (s[i] == (uint8_t)']' && close_pos == len) {
            close_pos = i;
        }
    }

    if (open_pos == len || close_pos == len || close_pos <= open_pos) {
        return T2P_GENERAL_PARSE_ERROR;
    }

    prot_s = s;
    prot_len = open_pos;
    trim_slice(&prot_s, &prot_len);
    inner_s = &s[open_pos + 1u];
    inner_len = close_pos - open_pos - 1u;
    trim_slice(&inner_s, &inner_len);

    out->algo_id = 0u;
    out->sec_algo_id = 0u;
    out->key_len = 0u;
    out->rounds = 0u;

    if (slice_eq_ci(prot_s, prot_len, "AH")) {
        out->operation = OP_AUTH;
        if (slice_eq_ci(inner_s, inner_len, "MD5")) {
            out->algo_id = IPSEC_DOI_AH_MD5;
            return T2P_OK;
        }
        if (slice_eq_ci(inner_s, inner_len, "SHA") || slice_eq_ci(inner_s, inner_len, "SHA1")) {
            out->algo_id = IPSEC_DOI_AH_SHA1;
            return T2P_OK;
        }
        return T2P_INVALID_HASH_ALG;
    }

    if (slice_eq_ci(prot_s, prot_len, "ESP")) {
        uint32_t comma = inner_len;
        const uint8_t *conf_s;
        uint32_t conf_len;
        const uint8_t *auth_s;
        uint32_t auth_len;

        out->operation = OP_ENCRYPT;
        for (i = 0u; i < inner_len; i++) {
            if (inner_s[i] == (uint8_t)',') {
                if (comma != inner_len) {
                    return T2P_DUP_ALGS;
                }
                comma = i;
            }
        }
        if (comma == inner_len) {
            return T2P_INCOMPLETE_ESPALGS;
        }

        conf_s = inner_s;
        conf_len = comma;
        auth_s = &inner_s[comma + 1u];
        auth_len = inner_len - comma - 1u;
        trim_slice(&conf_s, &conf_len);
        trim_slice(&auth_s, &auth_len);

        if (slice_eq_ci(conf_s, conf_len, "NONE")) {
            out->algo_id = IPSEC_DOI_ESP_NONE;
        } else if (slice_eq_ci(conf_s, conf_len, "DES")) {
            out->algo_id = IPSEC_DOI_ESP_DES;
        } else if (slice_eq_ci(conf_s, conf_len, "3DES")) {
            out->algo_id = IPSEC_DOI_ESP_3_DES;
        } else {
            return T2P_GENERAL_PARSE_ERROR;
        }

        if (slice_eq_ci(auth_s, auth_len, "NONE")) {
            out->sec_algo_id = IPSEC_DOI_AH_NONE;
        } else if (slice_eq_ci(auth_s, auth_len, "MD5")) {
            out->sec_algo_id = IPSEC_DOI_AH_MD5;
        } else if (slice_eq_ci(auth_s, auth_len, "SHA") || slice_eq_ci(auth_s, auth_len, "SHA1")) {
            out->sec_algo_id = IPSEC_DOI_AH_SHA1;
        } else {
            return T2P_INVALID_HASH_ALG;
        }

        if (out->algo_id == IPSEC_DOI_ESP_NONE && out->sec_algo_id == IPSEC_DOI_AH_NONE) {
            return T2P_NONE_NONE;
        }
        return T2P_OK;
    }

    return T2P_INVALID_IPSECPROT;
}

static void record_error(uint32_t rc) {
    g_last_error = rc;
    if (rc != T2P_OK) {
        g_stats.stat_errors++;
    }
}

/* --- Exported WASM API --- */

WASM_EXPORT uint32_t ipseccmd_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_buf[0];
}

WASM_EXPORT uint32_t ipseccmd_buf_cap(void) {
    return SCRATCH_BUF_CAP;
}

WASM_EXPORT void ipseccmd_reset(void) {
    zero_bytes((uint8_t *)&g_filters[0], (uint32_t)sizeof(g_filters));
    zero_bytes((uint8_t *)&g_offer, (uint32_t)sizeof(g_offer));
    zero_bytes((uint8_t *)&g_stats, (uint32_t)sizeof(g_stats));
    g_filter_count = 0u;
    g_last_ip = 0u;
    g_last_proto = 0u;
    g_last_auth_type = AUTH_NONE;
    g_last_auth_len = 0u;
    g_last_storage_type = STORAGE_TYPE_NONE;
    g_last_storage_has_name = 0u;
    g_last_action = ACTION_NORMAL_IPSEC;
    g_last_error = T2P_OK;
}

WASM_EXPORT uint32_t ipseccmd_parse_ipv4(uint32_t off, uint32_t len) {
    const uint8_t *s;
    uint32_t n;
    uint32_t ip = 0u;
    uint32_t rc;

    if (!clamp_slice(off, len, &s, &n)) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }
    trim_slice(&s, &n);
    rc = parse_ipv4_internal(s, n, &ip);
    if (rc == T2P_OK) {
        g_last_ip = ip;
    }
    record_error(rc);
    return rc;
}

WASM_EXPORT uint32_t ipseccmd_last_ip(void) {
    return g_last_ip;
}

WASM_EXPORT uint32_t ipseccmd_parse_protocol(uint32_t off, uint32_t len) {
    const uint8_t *s;
    uint32_t n;
    uint32_t proto = 0u;
    uint32_t rc;

    if (!clamp_slice(off, len, &s, &n)) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }
    rc = parse_proto_internal(s, n, &proto);
    if (rc == T2P_OK) {
        g_last_proto = proto;
    }
    record_error(rc);
    return rc;
}

WASM_EXPORT uint32_t ipseccmd_last_proto(void) {
    return g_last_proto;
}

/*
 * Parses NT 5.1 TextToFilter format:
 *   [(]A.B.C.D/mask:port(=|+)A.B.C.D/mask:port:proto[)]
 *   or [...] for drop/block, or DEFAULT for default response rule.
 */
WASM_EXPORT uint32_t ipseccmd_parse_filter(uint32_t off, uint32_t len) {
    const uint8_t *s;
    uint32_t n;
    uint32_t action = ACTION_NORMAL_IPSEC;
    uint32_t flags = 0u;
    uint32_t sep_pos = 0u;
    uint32_t found_sep = 0u;
    uint32_t mirrored = 0u;
    uint32_t i;
    parsed_filter_t f;
    uint32_t rc;

    zero_bytes((uint8_t *)&f, (uint32_t)sizeof(f));
    g_filter_count = 0u;

    if (!clamp_slice(off, len, &s, &n)) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }
    trim_slice(&s, &n);
    if (n == 0u) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }

    if (slice_eq_ci(s, n, "DEFAULT")) {
        f.src_type = ADDR_TYPE_ME;
        f.dst_type = ADDR_TYPE_ME;
        f.src_mask = 0xFFFFFFFFu;
        f.dst_mask = 0xFFFFFFFFu;
        f.action = ACTION_DEFAULT_RESPONSE;
        f.flags = POTF_DEFAULT_RESPONSE_FLAG;
        g_filters[0] = f;
        g_filter_count = 1u;
        g_stats.stat_filters_parsed++;
        record_error(T2P_OK);
        return T2P_OK;
    }

    if (s[0] == (uint8_t)'(') {
        if (s[n - 1u] != (uint8_t)')') {
            record_error(T2P_PASSTHRU_NOT_CLOSED);
            return T2P_PASSTHRU_NOT_CLOSED;
        }
        action = ACTION_PASSTHRU;
        s++;
        n -= 2u;
        trim_slice(&s, &n);
    } else if (s[0] == (uint8_t)'[') {
        if (s[n - 1u] != (uint8_t)']') {
            record_error(T2P_DROP_NOT_CLOSED);
            return T2P_DROP_NOT_CLOSED;
        }
        action = ACTION_DROP;
        s++;
        n -= 2u;
        trim_slice(&s, &n);
    }

    for (i = 0u; i < n; i++) {
        if (s[i] == (uint8_t)'=' || s[i] == (uint8_t)'+') {
            sep_pos = i;
            found_sep = 1u;
            mirrored = (s[i] == (uint8_t)'+') ? 1u : 0u;
            break;
        }
    }

    if (!found_sep) {
        record_error(T2P_NOSRCDEST_TOKEN);
        return T2P_NOSRCDEST_TOKEN;
    }
    if (sep_pos + 1u >= n) {
        record_error(T2P_NO_DESTADDR);
        return T2P_NO_DESTADDR;
    }

    rc = parse_endpoint(s, sep_pos,
                        &f.src_ip, &f.src_mask, &f.src_port, &f.src_type,
                        0, 0u);
    if (rc != T2P_OK) {
        record_error(rc);
        return rc;
    }

    rc = parse_endpoint(&s[sep_pos + 1u], n - sep_pos - 1u,
                        &f.dst_ip, &f.dst_mask, &f.dst_port, &f.dst_type,
                        &f.protocol, 1u);
    if (rc != T2P_OK) {
        record_error(rc);
        return rc;
    }

    f.mirrored = mirrored;
    f.action = action;
    f.flags = flags;
    g_filters[0] = f;
    g_filter_count = 1u;
    g_stats.stat_filters_parsed++;

    if (mirrored) {
        parsed_filter_t rev;
        zero_bytes((uint8_t *)&rev, (uint32_t)sizeof(rev));
        rev.src_ip = f.dst_ip;
        rev.src_mask = f.dst_mask;
        rev.src_port = f.dst_port;
        rev.src_type = f.dst_type;
        rev.dst_ip = f.src_ip;
        rev.dst_mask = f.src_mask;
        rev.dst_port = f.src_port;
        rev.dst_type = f.src_type;
        rev.protocol = f.protocol;
        rev.mirrored = 1u;
        rev.action = f.action;
        rev.flags = f.flags;
        g_filters[1] = rev;
        g_filter_count = 2u;
        g_stats.stat_mirrors_generated++;
    }

    record_error(T2P_OK);
    return T2P_OK;
}

WASM_EXPORT uint32_t ipseccmd_filter_count(void) {
    return g_filter_count;
}

/*
 * field:
 *   0=src_ip, 1=src_mask, 2=src_port, 3=src_type,
 *   4=dst_ip, 5=dst_mask, 6=dst_port, 7=dst_type,
 *   8=protocol, 9=mirrored, 10=action, 11=flags
 */
WASM_EXPORT uint32_t ipseccmd_filter_field(uint32_t idx, uint32_t field) {
    const parsed_filter_t *f;
    if (idx >= g_filter_count) {
        return 0u;
    }
    f = &g_filters[idx];
    switch (field) {
        case 0u:  return f->src_ip;
        case 1u:  return f->src_mask;
        case 2u:  return f->src_port;
        case 3u:  return f->src_type;
        case 4u:  return f->dst_ip;
        case 5u:  return f->dst_mask;
        case 6u:  return f->dst_port;
        case 7u:  return f->dst_type;
        case 8u:  return f->protocol;
        case 9u:  return f->mirrored;
        case 10u: return f->action;
        case 11u: return f->flags;
        default:  return 0u;
    }
}

/*
 * Parses NT 5.1 TextToOffer format:
 *   ESP[DES|3DES|NONE,MD5|SHA1|NONE][/<num>K|S][P]
 *   AH[MD5|SHA1][+ESP[...]][/<num>K|S][P]
 */
WASM_EXPORT uint32_t ipseccmd_parse_offer(uint32_t off, uint32_t len) {
    const uint8_t *s;
    uint32_t n;
    uint32_t plus_pos;
    uint32_t end_pos;
    uint32_t i;
    uint32_t depth = 0u;
    uint32_t rc;
    parsed_offer_t tmp;

    zero_bytes((uint8_t *)&tmp, (uint32_t)sizeof(tmp));
    if (!clamp_slice(off, len, &s, &n)) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }
    trim_slice(&s, &n);
    if (n == 0u) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }

    plus_pos = n;
    end_pos = n;
    for (i = 0u; i < n; i++) {
        if (s[i] == (uint8_t)'[') {
            depth++;
        } else if (s[i] == (uint8_t)']') {
            if (depth > 0u) {
                depth--;
            }
            if (depth == 0u) {
                end_pos = i + 1u;
            }
        } else if (s[i] == (uint8_t)'+' && depth == 0u && plus_pos == n) {
            plus_pos = i;
        }
    }

    if (plus_pos < n) {
        rc = parse_algo_block(s, plus_pos, &tmp.algos[0]);
        if (rc != T2P_OK) {
            record_error(rc);
            return rc;
        }
        rc = parse_algo_block(&s[plus_pos + 1u], end_pos - plus_pos - 1u, &tmp.algos[1]);
        if (rc != T2P_OK) {
            record_error(rc);
            return rc;
        }
        if (tmp.algos[0].operation == tmp.algos[1].operation) {
            record_error(T2P_DUP_ALGS);
            return T2P_DUP_ALGS;
        }
        tmp.algo_count = 2u;
    } else {
        rc = parse_algo_block(s, end_pos, &tmp.algos[0]);
        if (rc != T2P_OK) {
            record_error(rc);
            return rc;
        }
        tmp.algo_count = 1u;
    }

    /* Optional trailing rekey (<num>K or <num>S, separated by '/') and PFS ('P') */
    i = end_pos;
    while (i < n) {
        uint8_t c = s[i];
        if (c == (uint8_t)'/' || is_space(c)) {
            i++;
            continue;
        }
        if (to_upper(c) == (uint8_t)'P') {
            tmp.pfs_required = 1u;
            i++;
            continue;
        }
        if (is_digit(c)) {
            uint32_t start = i;
            uint32_t val = 0u;
            uint8_t unit;
            while (i < n && is_digit(s[i])) {
                i++;
            }
            if (!parse_uint_dec(&s[start], i - start, &val)) {
                record_error(T2P_GENERAL_PARSE_ERROR);
                return T2P_GENERAL_PARSE_ERROR;
            }
            if (i >= n) {
                record_error(T2P_INVALID_P2REKEY_UNIT);
                return T2P_INVALID_P2REKEY_UNIT;
            }
            unit = to_upper(s[i]);
            i++;
            if (unit == (uint8_t)'K') {
                if (val < POTF_MIN_P2LIFE_BYTES) {
                    record_error(T2P_P2REKEY_TOO_LOW);
                    return T2P_P2REKEY_TOO_LOW;
                }
                tmp.rekey_kb = val;
            } else if (unit == (uint8_t)'S') {
                if (val < POTF_MIN_P2LIFE_TIME) {
                    record_error(T2P_P2REKEY_TOO_LOW);
                    return T2P_P2REKEY_TOO_LOW;
                }
                tmp.rekey_sec = val;
            } else {
                record_error(T2P_INVALID_P2REKEY_UNIT);
                return T2P_INVALID_P2REKEY_UNIT;
            }
            continue;
        }
        record_error(T2P_GENERAL_PARSE_ERROR);
        return T2P_GENERAL_PARSE_ERROR;
    }

    g_offer = tmp;
    g_stats.stat_offers_parsed++;
    record_error(T2P_OK);
    return T2P_OK;
}

/*
 * field:
 *   0=algo_count, 1=op0, 2=algo0, 3=sec0, 4=op1, 5=algo1, 6=sec1,
 *   7=rekey_kb, 8=rekey_sec, 9=pfs_required
 */
WASM_EXPORT uint32_t ipseccmd_offer_field(uint32_t field) {
    switch (field) {
        case 0u: return g_offer.algo_count;
        case 1u: return g_offer.algos[0].operation;
        case 2u: return g_offer.algos[0].algo_id;
        case 3u: return g_offer.algos[0].sec_algo_id;
        case 4u: return g_offer.algos[1].operation;
        case 5u: return g_offer.algos[1].algo_id;
        case 6u: return g_offer.algos[1].sec_algo_id;
        case 7u: return g_offer.rekey_kb;
        case 8u: return g_offer.rekey_sec;
        case 9u: return g_offer.pfs_required;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t ipseccmd_parse_auth(uint32_t off, uint32_t len) {
    const uint8_t *s;
    uint32_t n;
    uint32_t colon = 0u;
    uint32_t has_colon = 0u;
    uint32_t i;
    const uint8_t *meth_s;
    uint32_t meth_len;
    const uint8_t *arg_s = 0;
    uint32_t arg_len = 0u;

    if (!clamp_slice(off, len, &s, &n)) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }
    trim_slice(&s, &n);
    if (n == 0u) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }

    for (i = 0u; i < n; i++) {
        if (s[i] == (uint8_t)':') {
            colon = i;
            has_colon = 1u;
            break;
        }
    }

    meth_s = s;
    meth_len = has_colon ? colon : n;
    trim_slice(&meth_s, &meth_len);
    if (has_colon) {
        arg_s = &s[colon + 1u];
        arg_len = n - colon - 1u;
        trim_slice(&arg_s, &arg_len);
    }

    if (slice_eq_ci(meth_s, meth_len, "PRESHARE")) {
        if (!has_colon || arg_len == 0u) {
            record_error(T2P_NO_PRESHARED_KEY);
            return T2P_NO_PRESHARED_KEY;
        }
        g_last_auth_type = AUTH_PRESHARED;
        g_last_auth_len = arg_len;
        g_stats.stat_auths_parsed++;
        record_error(T2P_OK);
        return T2P_OK;
    }
    if (slice_eq_ci(meth_s, meth_len, "KERBEROS")) {
        g_last_auth_type = AUTH_KERBEROS;
        g_last_auth_len = 0u;
        g_stats.stat_auths_parsed++;
        record_error(T2P_OK);
        return T2P_OK;
    }
    if (slice_eq_ci(meth_s, meth_len, "CERT")) {
        g_last_auth_type = AUTH_CERT;
        g_last_auth_len = arg_len;
        g_stats.stat_auths_parsed++;
        record_error(T2P_OK);
        return T2P_OK;
    }

    record_error(T2P_INVALID_AUTH_METHOD);
    return T2P_INVALID_AUTH_METHOD;
}

WASM_EXPORT uint32_t ipseccmd_last_auth_type(void) {
    return g_last_auth_type;
}

WASM_EXPORT uint32_t ipseccmd_last_auth_len(void) {
    return g_last_auth_len;
}

WASM_EXPORT uint32_t ipseccmd_parse_storage(uint32_t off, uint32_t len) {
    const uint8_t *s;
    uint32_t n;
    uint32_t colon = 0u;
    uint32_t has_colon = 0u;
    uint32_t i;
    const uint8_t *type_s;
    uint32_t type_len;
    const uint8_t *name_s = 0;
    uint32_t name_len = 0u;

    if (!clamp_slice(off, len, &s, &n)) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }
    trim_slice(&s, &n);
    if (n == 0u) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }

    for (i = 0u; i < n; i++) {
        if (s[i] == (uint8_t)':') {
            colon = i;
            has_colon = 1u;
            break;
        }
    }

    type_s = s;
    type_len = has_colon ? colon : n;
    trim_slice(&type_s, &type_len);
    if (has_colon) {
        name_s = &s[colon + 1u];
        name_len = n - colon - 1u;
        trim_slice(&name_s, &name_len);
    }

    if (slice_eq_ci(type_s, type_len, "REG")) {
        g_last_storage_type = STORAGE_TYPE_REGISTRY;
    } else if (slice_eq_ci(type_s, type_len, "DS")) {
        g_last_storage_type = STORAGE_TYPE_DS;
    } else if (slice_eq_ci(type_s, type_len, "CACHE")) {
        g_last_storage_type = STORAGE_TYPE_CACHE;
    } else {
        record_error(T2P_INVALID_STORAGE_INFO);
        return T2P_INVALID_STORAGE_INFO;
    }

    g_last_storage_has_name = (name_len > 0u) ? 1u : 0u;
    g_stats.stat_storage_parsed++;
    record_error(T2P_OK);
    return T2P_OK;
}

WASM_EXPORT uint32_t ipseccmd_last_storage_type(void) {
    return g_last_storage_type;
}

WASM_EXPORT uint32_t ipseccmd_last_storage_has_name(void) {
    return g_last_storage_has_name;
}

WASM_EXPORT uint32_t ipseccmd_parse_action(uint32_t off, uint32_t len) {
    const uint8_t *s;
    uint32_t n;

    if (!clamp_slice(off, len, &s, &n)) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }
    trim_slice(&s, &n);
    if (n == 0u) {
        record_error(T2P_NULL_STRING);
        return T2P_NULL_STRING;
    }

    if (slice_eq_ci(s, n, "PASS")) {
        g_last_action = ACTION_PASSTHRU;
        record_error(T2P_OK);
        return T2P_OK;
    }
    if (slice_eq_ci(s, n, "INPASS")) {
        g_last_action = ACTION_INBOUND_PASSTHRU;
        record_error(T2P_OK);
        return T2P_OK;
    }
    if (slice_eq_ci(s, n, "BLOCK")) {
        g_last_action = ACTION_DROP;
        record_error(T2P_OK);
        return T2P_OK;
    }
    if (slice_eq_ci(s, n, "DEFAULT")) {
        g_last_action = ACTION_DEFAULT_RESPONSE;
        record_error(T2P_OK);
        return T2P_OK;
    }

    g_last_action = ACTION_NORMAL_IPSEC;
    return ipseccmd_parse_offer(off, len);
}

WASM_EXPORT uint32_t ipseccmd_last_action(void) {
    return g_last_action;
}

/*
 * Populates the 6 default response negotiation methods from
 * pol2stor.cpp: IPSECPolicyToStorage::MakeDefaultResponseNegotiationPolicy()
 */
WASM_EXPORT uint32_t ipseccmd_load_default_response_policy(void) {
    zero_bytes((uint8_t *)&g_default_methods[0], (uint32_t)sizeof(g_default_methods));

    /* method 0: ESP[3DES, SHA1] */
    g_default_methods[0].algo_count = 1u;
    g_default_methods[0].algos[0].operation = OP_ENCRYPT;
    g_default_methods[0].algos[0].algo_id = IPSEC_DOI_ESP_3_DES;
    g_default_methods[0].algos[0].sec_algo_id = IPSEC_DOI_AH_SHA1;

    /* method 1: ESP[3DES, MD5] */
    g_default_methods[1].algo_count = 1u;
    g_default_methods[1].algos[0].operation = OP_ENCRYPT;
    g_default_methods[1].algos[0].algo_id = IPSEC_DOI_ESP_3_DES;
    g_default_methods[1].algos[0].sec_algo_id = IPSEC_DOI_AH_MD5;

    /* method 2: ESP[DES, SHA1] */
    g_default_methods[2].algo_count = 1u;
    g_default_methods[2].algos[0].operation = OP_ENCRYPT;
    g_default_methods[2].algos[0].algo_id = IPSEC_DOI_ESP_DES;
    g_default_methods[2].algos[0].sec_algo_id = IPSEC_DOI_AH_SHA1;

    /* method 3: ESP[DES, MD5] */
    g_default_methods[3].algo_count = 1u;
    g_default_methods[3].algos[0].operation = OP_ENCRYPT;
    g_default_methods[3].algos[0].algo_id = IPSEC_DOI_ESP_DES;
    g_default_methods[3].algos[0].sec_algo_id = IPSEC_DOI_AH_MD5;

    /* method 4: AH[SHA1] */
    g_default_methods[4].algo_count = 1u;
    g_default_methods[4].algos[0].operation = OP_AUTH;
    g_default_methods[4].algos[0].algo_id = IPSEC_DOI_AH_SHA1;
    g_default_methods[4].algos[0].sec_algo_id = IPSEC_DOI_AH_NONE;

    /* method 5: AH[MD5] */
    g_default_methods[5].algo_count = 1u;
    g_default_methods[5].algos[0].operation = OP_AUTH;
    g_default_methods[5].algos[0].algo_id = IPSEC_DOI_AH_MD5;
    g_default_methods[5].algos[0].sec_algo_id = IPSEC_DOI_AH_NONE;

    g_default_loaded = 1u;
    return MAX_DEFAULT_METHODS;
}

WASM_EXPORT uint32_t ipseccmd_default_method_field(uint32_t idx, uint32_t field) {
    if (!g_default_loaded || idx >= MAX_DEFAULT_METHODS) {
        return 0u;
    }
    switch (field) {
        case 0u: return g_default_methods[idx].algo_count;
        case 1u: return g_default_methods[idx].algos[0].operation;
        case 2u: return g_default_methods[idx].algos[0].algo_id;
        case 3u: return g_default_methods[idx].algos[0].sec_algo_id;
        default: return 0u;
    }
}

/*
 * Maps interface selector (0=none, 1=dialup, 2=lan, 3=all) to
 * PAS_INTERFACE_TYPE_* from polstore2.h (as used in pol2stor.cpp MakeRule).
 */
WASM_EXPORT uint32_t ipseccmd_classify_interface_type(uint32_t iface_sel) {
    switch (iface_sel) {
        case 1u:  return (uint32_t)PAS_INTERFACE_TYPE_DIALUP;
        case 2u:  return (uint32_t)PAS_INTERFACE_TYPE_LAN;
        case 3u:  return (uint32_t)PAS_INTERFACE_TYPE_ALL;
        default:  return (uint32_t)PAS_INTERFACE_TYPE_NONE;
    }
}

/*
 * Validates mutually exclusive static, dynamic, and query mode flags
 * (overview.txt + t2pmsgs.mc T2P_MIXED_MODES).
 */
WASM_EXPORT uint32_t ipseccmd_validate_policy_mode(uint32_t flags) {
    uint32_t modes = 0u;
    if (flags & MODE_FLAG_STATIC) {
        modes++;
    }
    if (flags & MODE_FLAG_DYNAMIC) {
        modes++;
    }
    if (flags & MODE_FLAG_QUERY) {
        modes++;
    }
    if (modes > 1u) {
        record_error(T2P_MIXED_MODES);
        return T2P_MIXED_MODES;
    }
    if ((flags & MODE_FLAG_SET_ACTIVE) && (flags & MODE_FLAG_SET_INACTIVE)) {
        record_error(T2P_MIXED_MODES);
        return T2P_MIXED_MODES;
    }
    if (!(flags & MODE_FLAG_STATIC) &&
        ((flags & MODE_FLAG_SET_ACTIVE) || (flags & MODE_FLAG_SET_INACTIVE) ||
         (flags & MODE_FLAG_DELETE_RULE) || (flags & MODE_FLAG_DELETE_POLICY))) {
        record_error(T2P_MIXED_MODES);
        return T2P_MIXED_MODES;
    }
    record_error(T2P_OK);
    return T2P_OK;
}

WASM_EXPORT uint32_t ipseccmd_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t ipseccmd_stat(uint32_t which) {
    switch (which) {
        case 0u: return g_stats.stat_filters_parsed;
        case 1u: return g_stats.stat_mirrors_generated;
        case 2u: return g_stats.stat_offers_parsed;
        case 3u: return g_stats.stat_auths_parsed;
        case 4u: return g_stats.stat_storage_parsed;
        case 5u: return g_stats.stat_errors;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t ipseccmd_constant(uint32_t id) {
    switch (id) {
        case 0u:  return P2STORE_DEFAULT_POLLINT;
        case 1u:  return P2S_MAJOR_VER;
        case 2u:  return P2S_MINOR_VER;
        case 3u:  return P2STORE_MISSING_NAME;
        case 4u:  return POTF_DEFAULT_RESPONSE_FLAG;
        case 5u:  return POTF_MIN_P2LIFE_BYTES;
        case 6u:  return POTF_MIN_P2LIFE_TIME;
        case 7u:  return POTF_DEFAULT_P1REKEY_TIME;
        case 8u:  return POTF_DEF_P1SOFT_TIME;
        case 9u:  return POTF_MAX_STRLEN;
        case 10u: return POTF_PARPC_SLEEPTIME;
        case 11u: return POTF_NO_FILTERS;
        case 12u: return POTF_STORAGE_OPEN_FAILED;
        case 13u: return POTF_OAKLEY_ALGOKEYLEN;
        case 14u: return POTF_OAKLEY_ALGOROUNDS;
        default:  return 0u;
    }
}
