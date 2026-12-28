/*
 * NT 5.1 (Windows XP SP1) IPSec Policy Agent Store (pastore)
 * Source tree: /home/dev/src/NT5.1/Source/XPSP1/NT/net/ipsec/pastore/
 *
 * Files referenced:
 *   - structs.h:   IPSEC_NFA_OBJECT, IPSEC_ISAKMP_OBJECT,
 *                  IPSEC_FILTER_OBJECT, IPSEC_NEGPOL_OBJECT,
 *                  IPSEC_POLICY_OBJECT, BAIL_ON_WIN32_ERROR.
 *   - dsstore.h:   LDAPOBJECT, LDAPOBJECT_* macros, directory query and
 *                  DN helper prototypes.
 *   - dsstore.c:   gpszIpSecContainer, PolicyDNAttributes, NFADNAttributes,
 *                  FilterDNAttributes, NegPolDNAttributes,
 *                  ISAKMPDNAttributes, GenerateFilterQuery,
 *                  GenerateNegPolQuery, GenerateNFAQuery,
 *                  GenerateISAKMPQuery, ComputePrelimCN,
 *                  ComputePolicyContainerDN.
 *   - regstore.h:  REG_RELATIVE_NAME (0), REG_FULLY_QUALIFIED_NAME (1).
 *   - regstore.c:  gpszIpsecRegContainer.
 *   - persist.h:   Persistence and DS-to-registry string conversion APIs.
 *   - persist.c:   Copy*DSToFQRegString, ComputeGUIDName.
 *   - freeobj.c:   FreeIpsecNFAObject, FreeIpsecPolicyObject,
 *                  FreeIpsecFilterObject, FreeIpsecNegPolObject,
 *                  FreeIpsecISAKMPObject, Free*References,
 *                  FreeIpsec*Objects semantics.
 *   - utils.c:     HexStringToDword, wUUIDFromString, wGUIDFromString.
 *
 * Standalone freestanding C->WASM module: 0 imports, static buffers only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Win32 error codes used by pastore (dsstore.c, persist.c) --- */

#define ERROR_SUCCESS              0u
#define ERROR_INVALID_DATA         13u
#define ERROR_OUTOFMEMORY          14u
#define ERROR_INVALID_PARAMETER    87u
#define ERROR_NOT_FOUND            1168u

/* --- Store type and registry name mode constants (regstore.h) --- */

#define REG_RELATIVE_NAME          0u
#define REG_FULLY_QUALIFIED_NAME   1u

#define IPSPA_STORE_DS             1u
#define IPSPA_STORE_REGISTRY       2u
#define IPSPA_STORE_CACHE          3u

/* --- Object types mirroring structs.h --- */

#define IPSPA_OBJ_NONE             0u
#define IPSPA_OBJ_POLICY           1u /* IPSEC_POLICY_OBJECT */
#define IPSPA_OBJ_NFA              2u /* IPSEC_NFA_OBJECT    */
#define IPSPA_OBJ_FILTER           3u /* IPSEC_FILTER_OBJECT */
#define IPSPA_OBJ_NEGPOL           4u /* IPSEC_NEGPOL_OBJECT */
#define IPSPA_OBJ_ISAKMP           5u /* IPSEC_ISAKMP_OBJECT */

/* --- Table and buffer limits (static storage; 64 KiB wasm stack) --- */

#define IPSPA_MAX_OBJECTS          64u
#define IPSPA_MAX_REFS             8u
#define IPSPA_MAX_CN               96u
#define IPSPA_MAX_DN               192u
#define IPSPA_MAX_NAME             64u
#define IPSPA_MAX_GUID_STR         40u
#define IPSPA_MAX_DATA_BYTES       128u
#define IPSPA_QUERY_BUF_SIZE       1024u
#define IPSPA_PATH_BUF_SIZE        256u
#define IPSPA_SCRATCH_SIZE         256u

/* Default polling interval in seconds for change tracking */
#define IPSPA_DEFAULT_POLL_SEC     10800u /* 180 minutes */
#define IPSPA_MIN_POLL_SEC         60u
#define IPSPA_MAX_POLL_SEC         604800u /* 7 days */

/* --- Object state flags --- */

#define IPSPA_FLAG_USED            0x00000001u
#define IPSPA_FLAG_CACHED_REG      0x00000002u
#define IPSPA_FLAG_DIRTY           0x00000004u
#define IPSPA_FLAG_HAS_DATA        0x00000008u
#define IPSPA_FLAG_HAS_GUID        0x00000010u

/* --- Freestanding byte and string helpers (avoid memcpy/memset imports) --- */

static void ipspa_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static void ipspa_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    if (dst == src || n == 0u) {
        return;
    }
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t ipspa_strnlen(const uint8_t *s, uint32_t max_len) {
    uint32_t n = 0u;
    if (!s) {
        return 0u;
    }
    while (n < max_len && s[n] != 0) {
        n++;
    }
    return n;
}

static uint32_t ipspa_eq_ci(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        uint8_t ca = a[i];
        uint8_t cb = b[i];
        if (ca >= 'A' && ca <= 'Z') {
            ca = (uint8_t)(ca + 32u);
        }
        if (cb >= 'A' && cb <= 'Z') {
            cb = (uint8_t)(cb + 32u);
        }
        if (ca != cb) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t ipspa_append_bytes(uint8_t *dst, uint32_t cap, uint32_t pos,
                                   const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (pos >= cap) {
        return pos;
    }
    for (i = 0; i < len && pos + 1u < cap; i++) {
        dst[pos++] = src[i];
    }
    dst[pos] = 0;
    return pos;
}

static uint32_t ipspa_append_cstr(uint8_t *dst, uint32_t cap, uint32_t pos,
                                  const char *src) {
    while (*src != 0 && pos + 1u < cap) {
        dst[pos++] = (uint8_t)*src;
        src++;
    }
    if (pos < cap) {
        dst[pos] = 0;
    }
    return pos;
}

/* --- NT 5.1 pastore GUID struct and parsers (utils.c) --- */

typedef struct ipspa_guid {
    uint32_t data1;
    uint16_t data2;
    uint16_t data3;
    uint8_t  data4[8];
} IPSPA_GUID;

/*
 * HexStringToDword (utils.c):
 * Scan lpsz for cDigits hex digits, store in *ret_value, and verify delimiter
 * if ch_delim != 0.
 */
static uint32_t ipspa_hex_to_dword(const uint8_t *s, uint32_t *ret_val,
                                   uint32_t c_digits, uint8_t ch_delim) {
    uint32_t i;
    uint32_t val = 0u;
    for (i = 0; i < c_digits; i++) {
        uint8_t c = s[i];
        if (c >= '0' && c <= '9') {
            val = (val << 4) + (uint32_t)(c - '0');
        } else if (c >= 'A' && c <= 'F') {
            val = (val << 4) + (uint32_t)(c - 'A' + 10u);
        } else if (c >= 'a' && c <= 'f') {
            val = (val << 4) + (uint32_t)(c - 'a' + 10u);
        } else {
            return 0u;
        }
    }
    *ret_val = val;
    if (ch_delim != 0u) {
        return s[c_digits] == ch_delim ? 1u : 0u;
    }
    return 1u;
}

/*
 * wUUIDFromString (utils.c):
 * Parse 00000000-0000-0000-0000-000000000000.
 */
static uint32_t ipspa_uuid_from_ascii(const uint8_t *s, IPSPA_GUID *g) {
    uint32_t dw = 0u;
    uint32_t off = 0u;
    uint32_t i;

    if (!ipspa_hex_to_dword(s + off, &g->data1, 8u, '-')) {
        return 0u;
    }
    off += 9u;

    if (!ipspa_hex_to_dword(s + off, &dw, 4u, '-')) {
        return 0u;
    }
    g->data2 = (uint16_t)dw;
    off += 5u;

    if (!ipspa_hex_to_dword(s + off, &dw, 4u, '-')) {
        return 0u;
    }
    g->data3 = (uint16_t)dw;
    off += 5u;

    if (!ipspa_hex_to_dword(s + off, &dw, 2u, 0u)) {
        return 0u;
    }
    g->data4[0] = (uint8_t)dw;
    off += 2u;

    if (!ipspa_hex_to_dword(s + off, &dw, 2u, '-')) {
        return 0u;
    }
    g->data4[1] = (uint8_t)dw;
    off += 3u;

    for (i = 2u; i < 8u; i++) {
        if (!ipspa_hex_to_dword(s + off, &dw, 2u, 0u)) {
            return 0u;
        }
        g->data4[i] = (uint8_t)dw;
        off += 2u;
    }
    return 1u;
}

/*
 * wGUIDFromString (utils.c):
 * Parse {00000000-0000-0000-0000-000000000000} or bare UUID.
 */
static uint32_t ipspa_guid_from_ascii(const uint8_t *s, uint32_t len,
                                      IPSPA_GUID *g) {
    uint32_t off = 0u;
    uint32_t had_brace = 0u;
    if (!s || !g || len < 36u) {
        return 0u;
    }
    if (s[off] == '{') {
        had_brace = 1u;
        off++;
    }
    if (off + 36u > len) {
        return 0u;
    }
    if (!ipspa_uuid_from_ascii(s + off, g)) {
        return 0u;
    }
    off += 36u;
    if (off < len && s[off] == '}') {
        if (!had_brace) {
            return 0u;
        }
        off++;
    } else if (had_brace) {
        return 0u;
    }
    if (off != len && s[off] != 0u) {
        return 0u;
    }
    return 1u;
}

/* --- NT 5.1 pastore object record (unified slot for structs.h types) --- */

typedef struct ipspa_object {
    uint32_t flags;
    uint32_t obj_type;      /* IPSPA_OBJ_* */
    uint32_t store_type;    /* IPSPA_STORE_* */
    uint32_t data_type;     /* dwIpsecDataType */
    uint32_t data_len;      /* dwIpsecDataLen */
    uint32_t when_changed;  /* dwWhenChanged */
    uint32_t ref_count;     /* dwNFACount / NumberofRules */
    uint32_t refs[IPSPA_MAX_REFS];
    uint32_t parent_id;     /* owning policy slot + 1, or 0 */
    uint32_t gen;           /* monotonic generation for change tracking */
    uint32_t name_len;
    uint32_t dn_len;
    uint32_t guid_len;
    IPSPA_GUID guid;
    uint8_t  name[IPSPA_MAX_NAME];
    uint8_t  dn[IPSPA_MAX_DN];
    uint8_t  guid_str[IPSPA_MAX_GUID_STR];
    uint8_t  data[IPSPA_MAX_DATA_BYTES];
} IPSPA_OBJECT;

/* --- Statistics and polling/change-tracking state --- */

typedef struct ipspa_stats {
    uint32_t objects_added;
    uint32_t objects_freed;
    uint32_t objects_persisted;
    uint32_t objects_cloned;
    uint32_t queries_generated;
    uint32_t dn_parses;
    uint32_t guid_parses_ok;
    uint32_t guid_parses_fail;
    uint32_t invalid_errors;
    uint32_t ref_links;
    uint32_t ref_unlinks;
    uint32_t polls_run;
    uint32_t changes_detected;
    uint32_t active_policy_count;
    uint32_t active_nfa_count;
    uint32_t active_filter_count;
    uint32_t active_negpol_count;
    uint32_t active_isakmp_count;
} IPSPA_STATS;

/* --- Static module state --- */

static IPSPA_OBJECT g_objects[IPSPA_MAX_OBJECTS];
static IPSPA_STATS  g_stats;

static uint32_t g_generation = 0u;
static uint32_t g_last_poll_ts = 0u;
static uint32_t g_poll_interval_sec = IPSPA_DEFAULT_POLL_SEC;
static uint32_t g_last_change_ts = 0u;
static uint32_t g_last_when_changed = 0u;
static uint32_t g_last_error = ERROR_SUCCESS;

/* Static I/O buffers in linear memory (never on 64 KiB wasm stack) */
static uint8_t g_in_buf[IPSPA_SCRATCH_SIZE];
static uint8_t g_out_buf[IPSPA_PATH_BUF_SIZE];
static uint8_t g_query_buf[IPSPA_QUERY_BUF_SIZE];
static uint8_t g_cn_buf[IPSPA_MAX_CN];
static uint8_t g_multi_dn_buf[IPSPA_QUERY_BUF_SIZE];

/* Default containers from dsstore.c and regstore.c */
static const char k_default_reg_cache[] =
    "SOFTWARE\\Policies\\Microsoft\\Windows\\IPSec\\Cache";
static const char k_default_reg_local[] =
    "SOFTWARE\\Policies\\Microsoft\\Windows\\IPSec\\Policy\\Local";

/* LDAP objectClass names used in dsstore.c Generate*Query */
static const char k_ldap_cls_policy[] = "ipsecPolicy";
static const char k_ldap_cls_nfa[]    = "ipsecNFA";
static const char k_ldap_cls_filter[] = "ipsecFilter";
static const char k_ldap_cls_negpol[] = "ipsecNegotiationPolicy";
static const char k_ldap_cls_isakmp[] = "ipsecISAKMPPolicy";

/* --- Internal helpers --- */

static void ipspa_adjust_active_count(uint32_t obj_type, uint32_t inc) {
    uint32_t *counter = 0;
    if (obj_type == IPSPA_OBJ_POLICY) {
        counter = &g_stats.active_policy_count;
    } else if (obj_type == IPSPA_OBJ_NFA) {
        counter = &g_stats.active_nfa_count;
    } else if (obj_type == IPSPA_OBJ_FILTER) {
        counter = &g_stats.active_filter_count;
    } else if (obj_type == IPSPA_OBJ_NEGPOL) {
        counter = &g_stats.active_negpol_count;
    } else if (obj_type == IPSPA_OBJ_ISAKMP) {
        counter = &g_stats.active_isakmp_count;
    }
    if (!counter) {
        return;
    }
    if (inc) {
        (*counter)++;
    } else if (*counter > 0u) {
        (*counter)--;
    }
}

static uint32_t ipspa_valid_obj_type(uint32_t obj_type) {
    return (obj_type >= IPSPA_OBJ_POLICY && obj_type <= IPSPA_OBJ_ISAKMP) ? 1u : 0u;
}

static uint32_t ipspa_valid_store_type(uint32_t store_type) {
    return (store_type >= IPSPA_STORE_DS && store_type <= IPSPA_STORE_CACHE) ? 1u : 0u;
}

static const char *ipspa_class_for_type(uint32_t obj_type) {
    switch (obj_type) {
        case IPSPA_OBJ_POLICY: return k_ldap_cls_policy;
        case IPSPA_OBJ_NFA:    return k_ldap_cls_nfa;
        case IPSPA_OBJ_FILTER: return k_ldap_cls_filter;
        case IPSPA_OBJ_NEGPOL: return k_ldap_cls_negpol;
        case IPSPA_OBJ_ISAKMP: return k_ldap_cls_isakmp;
        default:               return 0;
    }
}

static void ipspa_free_slot(uint32_t slot) {
    IPSPA_OBJECT *obj;
    if (slot >= IPSPA_MAX_OBJECTS) {
        return;
    }
    obj = &g_objects[slot];
    if ((obj->flags & IPSPA_FLAG_USED) == 0u) {
        return;
    }
    ipspa_adjust_active_count(obj->obj_type, 0u);
    ipspa_zero((uint8_t *)obj, (uint32_t)sizeof(IPSPA_OBJECT));
    g_stats.objects_freed++;
}

/*
 * ComputePrelimCN (dsstore.c):
 * Copy prefix of DN up to the first comma into dst.
 * Returns ERROR_SUCCESS or ERROR_INVALID_DATA.
 */
static uint32_t ipspa_compute_prelim_cn_internal(const uint8_t *dn, uint32_t dn_len,
                                                 uint8_t *dst, uint32_t dst_cap,
                                                 uint32_t *out_len) {
    uint32_t i;
    uint32_t comma = dn_len;
    if (!dn || dn_len == 0u || !dst || dst_cap < 2u) {
        return ERROR_INVALID_DATA;
    }
    for (i = 0; i < dn_len; i++) {
        if (dn[i] == ',') {
            comma = i;
            break;
        }
    }
    if (comma == dn_len || comma == 0u) {
        return ERROR_INVALID_DATA;
    }
    if (comma + 1u > dst_cap) {
        return ERROR_INVALID_PARAMETER;
    }
    ipspa_copy(dst, dn, comma);
    dst[comma] = 0;
    *out_len = comma;
    return ERROR_SUCCESS;
}

/*
 * ComputeGUIDName (persist.c):
 * Return slice after first '=' in CN string.
 */
static uint32_t ipspa_compute_guid_name_internal(const uint8_t *cn, uint32_t cn_len,
                                                 const uint8_t **out_ptr,
                                                 uint32_t *out_len) {
    uint32_t i;
    if (!cn || cn_len == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < cn_len; i++) {
        if (cn[i] == '=') {
            if (i + 1u >= cn_len) {
                return ERROR_INVALID_PARAMETER;
            }
            *out_ptr = cn + i + 1u;
            *out_len = cn_len - (i + 1u);
            return ERROR_SUCCESS;
        }
    }
    return ERROR_INVALID_PARAMETER;
}

static uint32_t ipspa_record_error(uint32_t err) {
    g_last_error = err;
    if (err != ERROR_SUCCESS) {
        g_stats.invalid_errors++;
    }
    return err;
}

/* --- Exported buffer accessors for host/WASM callers --- */

WASM_EXPORT uint32_t ipsecpa_get_in_buf(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

WASM_EXPORT uint32_t ipsecpa_get_in_buf_cap(void) {
    return IPSPA_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t ipsecpa_get_out_buf(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t ipsecpa_get_query_buf(void) {
    return (uint32_t)(uintptr_t)g_query_buf;
}

WASM_EXPORT uint32_t ipsecpa_get_multi_dn_buf(void) {
    return (uint32_t)(uintptr_t)g_multi_dn_buf;
}

/* --- Initialization and reset --- */

WASM_EXPORT void ipsecpa_init(void) {
    uint32_t i;
    for (i = 0; i < IPSPA_MAX_OBJECTS; i++) {
        ipspa_zero((uint8_t *)&g_objects[i], (uint32_t)sizeof(IPSPA_OBJECT));
    }
    ipspa_zero((uint8_t *)&g_stats, (uint32_t)sizeof(IPSPA_STATS));
    ipspa_zero(g_in_buf, IPSPA_SCRATCH_SIZE);
    ipspa_zero(g_out_buf, IPSPA_PATH_BUF_SIZE);
    ipspa_zero(g_query_buf, IPSPA_QUERY_BUF_SIZE);
    ipspa_zero(g_cn_buf, IPSPA_MAX_CN);
    ipspa_zero(g_multi_dn_buf, IPSPA_QUERY_BUF_SIZE);

    g_generation = 0u;
    g_last_poll_ts = 0u;
    g_poll_interval_sec = IPSPA_DEFAULT_POLL_SEC;
    g_last_change_ts = 0u;
    g_last_when_changed = 0u;
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecpa_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t ipsecpa_get_generation(void) {
    return g_generation;
}

/* --- Object type and LDAP attribute metadata classifiers (dsstore.c) --- */

WASM_EXPORT uint32_t ipsecpa_classify_dn_type(uint32_t len) {
    uint32_t i;
    if (len == 0u || len > IPSPA_SCRATCH_SIZE) {
        return IPSPA_OBJ_NONE;
    }
    /* Search for canonical NT 5.1 pastore CN prefixes in g_in_buf */
    if (len >= 13u && ipspa_eq_ci(g_in_buf, (const uint8_t *)"CN=ipsecPolicy", 14u)) {
        return IPSPA_OBJ_POLICY;
    }
    if (len >= 11u && ipspa_eq_ci(g_in_buf, (const uint8_t *)"CN=ipsecNFA", 11u)) {
        return IPSPA_OBJ_NFA;
    }
    if (len >= 14u && ipspa_eq_ci(g_in_buf, (const uint8_t *)"CN=ipsecFilter", 14u)) {
        return IPSPA_OBJ_FILTER;
    }
    if (len >= 14u && ipspa_eq_ci(g_in_buf, (const uint8_t *)"CN=ipsecNegPol", 14u)) {
        return IPSPA_OBJ_NEGPOL;
    }
    if (len >= 14u && ipspa_eq_ci(g_in_buf, (const uint8_t *)"CN=ipsecISAKMP", 14u)) {
        return IPSPA_OBJ_ISAKMP;
    }
    /* Fallback: scan for object class tokens anywhere in buffer */
    for (i = 0; i + 11u <= len; i++) {
        if (i + 22u <= len &&
            ipspa_eq_ci(g_in_buf + i, (const uint8_t *)"ipsecNegotiationPolicy", 22u)) {
            return IPSPA_OBJ_NEGPOL;
        }
        if (i + 17u <= len &&
            ipspa_eq_ci(g_in_buf + i, (const uint8_t *)"ipsecISAKMPPolicy", 17u)) {
            return IPSPA_OBJ_ISAKMP;
        }
        if (i + 11u <= len &&
            ipspa_eq_ci(g_in_buf + i, (const uint8_t *)"ipsecPolicy", 11u)) {
            return IPSPA_OBJ_POLICY;
        }
        if (i + 11u <= len &&
            ipspa_eq_ci(g_in_buf + i, (const uint8_t *)"ipsecFilter", 11u)) {
            return IPSPA_OBJ_FILTER;
        }
        if (i + 8u <= len &&
            ipspa_eq_ci(g_in_buf + i, (const uint8_t *)"ipsecNFA", 8u)) {
            return IPSPA_OBJ_NFA;
        }
    }
    return IPSPA_OBJ_NONE;
}

/*
 * Attribute counts match the NULL-terminated arrays in dsstore.c:
 * PolicyDNAttributes=9, NFADNAttributes=10, FilterDNAttributes=8,
 * NegPolDNAttributes=10, ISAKMPDNAttributes=7.
 */
WASM_EXPORT uint32_t ipsecpa_get_ldap_attr_count(uint32_t obj_type) {
    switch (obj_type) {
        case IPSPA_OBJ_POLICY: return 9u;
        case IPSPA_OBJ_NFA:    return 10u;
        case IPSPA_OBJ_FILTER: return 8u;
        case IPSPA_OBJ_NEGPOL: return 10u;
        case IPSPA_OBJ_ISAKMP: return 7u;
        default:               return 0u;
    }
}

/* --- DN and registry path format helpers (dsstore.c, persist.c) --- */

/*
 * ComputePrelimCN (dsstore.c): reads DN from g_in_buf[0..len),
 * writes CN prefix (before first ',') to g_out_buf, returns length or 0 on error.
 */
WASM_EXPORT uint32_t ipsecpa_compute_prelim_cn(uint32_t len) {
    uint32_t out_len = 0u;
    uint32_t err;
    g_stats.dn_parses++;
    if (len > IPSPA_SCRATCH_SIZE) {
        ipspa_record_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    err = ipspa_compute_prelim_cn_internal(g_in_buf, len, g_out_buf,
                                           IPSPA_PATH_BUF_SIZE, &out_len);
    if (err != ERROR_SUCCESS) {
        ipspa_record_error(err);
        return 0u;
    }
    ipspa_record_error(ERROR_SUCCESS);
    return out_len;
}

/*
 * ComputePolicyContainerDN (dsstore.c): reads policy DN from g_in_buf[0..len),
 * writes substring after first ',' to g_out_buf, returns length or 0 on error.
 */
WASM_EXPORT uint32_t ipsecpa_compute_container_dn(uint32_t len) {
    uint32_t i;
    g_stats.dn_parses++;
    if (len == 0u || len > IPSPA_SCRATCH_SIZE) {
        ipspa_record_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    for (i = 0; i < len; i++) {
        if (g_in_buf[i] == ',') {
            uint32_t rem = len - (i + 1u);
            if (rem == 0u || rem + 1u > IPSPA_PATH_BUF_SIZE) {
                ipspa_record_error(ERROR_INVALID_DATA);
                return 0u;
            }
            ipspa_copy(g_out_buf, g_in_buf + i + 1u, rem);
            g_out_buf[rem] = 0;
            ipspa_record_error(ERROR_SUCCESS);
            return rem;
        }
    }
    ipspa_record_error(ERROR_INVALID_DATA);
    return 0u;
}

/*
 * ComputeGUIDName (persist.c): reads CN from g_in_buf[0..len),
 * writes value after '=' to g_out_buf, returns length or 0 on error.
 */
WASM_EXPORT uint32_t ipsecpa_compute_guid_name(uint32_t len) {
    const uint8_t *ptr = 0;
    uint32_t out_len = 0u;
    uint32_t err;
    if (len > IPSPA_SCRATCH_SIZE) {
        ipspa_record_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    err = ipspa_compute_guid_name_internal(g_in_buf, len, &ptr, &out_len);
    if (err != ERROR_SUCCESS || out_len + 1u > IPSPA_PATH_BUF_SIZE) {
        ipspa_record_error(err != ERROR_SUCCESS ? err : ERROR_INVALID_PARAMETER);
        return 0u;
    }
    ipspa_copy(g_out_buf, ptr, out_len);
    g_out_buf[out_len] = 0;
    ipspa_record_error(ERROR_SUCCESS);
    return out_len;
}

/*
 * Copy*DSToFQRegString (persist.c):
 * Reads DS DN from g_in_buf[0..len), extracts CN via ComputePrelimCN, extracts
 * GUID via ComputeGUIDName, and formats either:
 *   REG_FULLY_QUALIFIED_NAME: gpszIpsecCacheKey + "\\" + guid (or local container)
 *   REG_RELATIVE_NAME:        guid only
 * Writes result to g_out_buf, returns length or 0 on error.
 */
WASM_EXPORT uint32_t ipsecpa_ds_dn_to_reg_path(uint32_t len, uint32_t name_type,
                                               uint32_t use_cache_root) {
    uint32_t cn_len = 0u;
    const uint8_t *guid_ptr = 0;
    uint32_t guid_len = 0u;
    uint32_t err;
    uint32_t pos = 0u;

    if (len > IPSPA_SCRATCH_SIZE ||
        (name_type != REG_RELATIVE_NAME && name_type != REG_FULLY_QUALIFIED_NAME)) {
        ipspa_record_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    err = ipspa_compute_prelim_cn_internal(g_in_buf, len, g_cn_buf,
                                           IPSPA_MAX_CN, &cn_len);
    if (err != ERROR_SUCCESS) {
        ipspa_record_error(err);
        return 0u;
    }
    err = ipspa_compute_guid_name_internal(g_cn_buf, cn_len, &guid_ptr, &guid_len);
    if (err != ERROR_SUCCESS) {
        ipspa_record_error(err);
        return 0u;
    }
    if (name_type == REG_FULLY_QUALIFIED_NAME) {
        const char *root = use_cache_root ? k_default_reg_cache : k_default_reg_local;
        pos = ipspa_append_cstr(g_out_buf, IPSPA_PATH_BUF_SIZE, pos, root);
        pos = ipspa_append_cstr(g_out_buf, IPSPA_PATH_BUF_SIZE, pos, "\\");
    }
    pos = ipspa_append_bytes(g_out_buf, IPSPA_PATH_BUF_SIZE, pos, guid_ptr, guid_len);
    ipspa_record_error(ERROR_SUCCESS);
    return pos;
}

/*
 * Generate*Query (dsstore.c):
 * Reads NUL-separated DNs from g_multi_dn_buf[0..total_len) and generates:
 *   (&(objectclass=<class>)(|(<cn0>)(<cn1>)...))
 * Writes query to g_query_buf, returns length or 0 on error.
 */
WASM_EXPORT uint32_t ipsecpa_generate_ldap_query(uint32_t obj_type,
                                                 uint32_t total_len,
                                                 uint32_t count) {
    const char *cls = ipspa_class_for_type(obj_type);
    uint32_t pos = 0u;
    uint32_t in_off = 0u;
    uint32_t i;

    if (!cls || count == 0u || total_len == 0u || total_len > IPSPA_QUERY_BUF_SIZE) {
        ipspa_record_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }

    pos = ipspa_append_cstr(g_query_buf, IPSPA_QUERY_BUF_SIZE, pos, "(&(objectclass=");
    pos = ipspa_append_cstr(g_query_buf, IPSPA_QUERY_BUF_SIZE, pos, cls);
    pos = ipspa_append_cstr(g_query_buf, IPSPA_QUERY_BUF_SIZE, pos, ")(|");

    for (i = 0; i < count; i++) {
        uint32_t dn_len;
        uint32_t cn_len = 0u;
        uint32_t err;
        if (in_off >= total_len) {
            ipspa_record_error(ERROR_INVALID_DATA);
            return 0u;
        }
        dn_len = ipspa_strnlen(g_multi_dn_buf + in_off, total_len - in_off);
        err = ipspa_compute_prelim_cn_internal(g_multi_dn_buf + in_off, dn_len,
                                               g_cn_buf, IPSPA_MAX_CN, &cn_len);
        if (err != ERROR_SUCCESS) {
            ipspa_record_error(err);
            return 0u;
        }
        pos = ipspa_append_cstr(g_query_buf, IPSPA_QUERY_BUF_SIZE, pos, "(");
        pos = ipspa_append_bytes(g_query_buf, IPSPA_QUERY_BUF_SIZE, pos, g_cn_buf, cn_len);
        pos = ipspa_append_cstr(g_query_buf, IPSPA_QUERY_BUF_SIZE, pos, ")");
        in_off += dn_len + 1u;
    }

    pos = ipspa_append_cstr(g_query_buf, IPSPA_QUERY_BUF_SIZE, pos, "))");
    g_stats.queries_generated++;
    ipspa_record_error(ERROR_SUCCESS);
    return pos;
}

/*
 * wGUIDFromString validator (utils.c): reads ASCII GUID from g_in_buf[0..len).
 * Returns 1 if valid, 0 if invalid.
 */
WASM_EXPORT uint32_t ipsecpa_validate_guid(uint32_t len) {
    IPSPA_GUID g;
    if (len > IPSPA_SCRATCH_SIZE) {
        g_stats.guid_parses_fail++;
        ipspa_record_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    if (ipspa_guid_from_ascii(g_in_buf, len, &g)) {
        g_stats.guid_parses_ok++;
        ipspa_record_error(ERROR_SUCCESS);
        return 1u;
    }
    g_stats.guid_parses_fail++;
    ipspa_record_error(ERROR_INVALID_DATA);
    return 0u;
}

/* --- Policy store object table (structs.h, freeobj.c, persist.h) --- */

WASM_EXPORT uint32_t ipsecpa_alloc_object(uint32_t obj_type, uint32_t store_type,
                                          uint32_t when_changed, uint32_t data_type) {
    uint32_t i;
    if (!ipspa_valid_obj_type(obj_type) || !ipspa_valid_store_type(store_type)) {
        ipspa_record_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    for (i = 0; i < IPSPA_MAX_OBJECTS; i++) {
        if ((g_objects[i].flags & IPSPA_FLAG_USED) == 0u) {
            IPSPA_OBJECT *obj = &g_objects[i];
            ipspa_zero((uint8_t *)obj, (uint32_t)sizeof(IPSPA_OBJECT));
            obj->flags = IPSPA_FLAG_USED | IPSPA_FLAG_DIRTY;
            obj->obj_type = obj_type;
            obj->store_type = store_type;
            obj->data_type = data_type;
            obj->when_changed = when_changed;
            g_generation++;
            obj->gen = g_generation;
            if (when_changed > g_last_when_changed) {
                g_last_when_changed = when_changed;
            }
            g_stats.objects_added++;
            ipspa_adjust_active_count(obj_type, 1u);
            ipspa_record_error(ERROR_SUCCESS);
            return i + 1u; /* 1-based handle */
        }
    }
    ipspa_record_error(ERROR_OUTOFMEMORY);
    return 0u;
}

WASM_EXPORT uint32_t ipsecpa_set_object_dn(uint32_t handle, uint32_t len) {
    IPSPA_OBJECT *obj;
    if (handle == 0u || handle > IPSPA_MAX_OBJECTS ||
        len == 0u || len >= IPSPA_MAX_DN || len > IPSPA_SCRATCH_SIZE) {
        return ipspa_record_error(ERROR_INVALID_PARAMETER);
    }
    obj = &g_objects[handle - 1u];
    if ((obj->flags & IPSPA_FLAG_USED) == 0u) {
        return ipspa_record_error(ERROR_NOT_FOUND);
    }
    ipspa_copy(obj->dn, g_in_buf, len);
    obj->dn[len] = 0;
    obj->dn_len = len;
    obj->flags |= IPSPA_FLAG_DIRTY;
    g_generation++;
    obj->gen = g_generation;
    return ipspa_record_error(ERROR_SUCCESS);
}

WASM_EXPORT uint32_t ipsecpa_set_object_guid(uint32_t handle, uint32_t len) {
    IPSPA_OBJECT *obj;
    IPSPA_GUID g;
    if (handle == 0u || handle > IPSPA_MAX_OBJECTS ||
        len == 0u || len >= IPSPA_MAX_GUID_STR || len > IPSPA_SCRATCH_SIZE) {
        return ipspa_record_error(ERROR_INVALID_PARAMETER);
    }
    obj = &g_objects[handle - 1u];
    if ((obj->flags & IPSPA_FLAG_USED) == 0u) {
        return ipspa_record_error(ERROR_NOT_FOUND);
    }
    if (!ipspa_guid_from_ascii(g_in_buf, len, &g)) {
        g_stats.guid_parses_fail++;
        return ipspa_record_error(ERROR_INVALID_DATA);
    }
    g_stats.guid_parses_ok++;
    obj->guid = g;
    ipspa_copy(obj->guid_str, g_in_buf, len);
    obj->guid_str[len] = 0;
    obj->guid_len = len;
    obj->flags |= (IPSPA_FLAG_HAS_GUID | IPSPA_FLAG_DIRTY);
    return ipspa_record_error(ERROR_SUCCESS);
}

WASM_EXPORT uint32_t ipsecpa_set_object_data(uint32_t handle, uint32_t len) {
    IPSPA_OBJECT *obj;
    if (handle == 0u || handle > IPSPA_MAX_OBJECTS ||
        len > IPSPA_MAX_DATA_BYTES || len > IPSPA_SCRATCH_SIZE) {
        return ipspa_record_error(ERROR_INVALID_PARAMETER);
    }
    obj = &g_objects[handle - 1u];
    if ((obj->flags & IPSPA_FLAG_USED) == 0u) {
        return ipspa_record_error(ERROR_NOT_FOUND);
    }
    if (len > 0u) {
        ipspa_copy(obj->data, g_in_buf, len);
        obj->flags |= IPSPA_FLAG_HAS_DATA;
    } else {
        obj->flags &= ~IPSPA_FLAG_HAS_DATA;
    }
    obj->data_len = len;
    obj->flags |= IPSPA_FLAG_DIRTY;
    g_generation++;
    obj->gen = g_generation;
    return ipspa_record_error(ERROR_SUCCESS);
}

WASM_EXPORT uint32_t ipsecpa_add_ref(uint32_t parent_handle, uint32_t child_handle) {
    IPSPA_OBJECT *parent;
    IPSPA_OBJECT *child;
    uint32_t i;
    if (parent_handle == 0u || parent_handle > IPSPA_MAX_OBJECTS ||
        child_handle == 0u || child_handle > IPSPA_MAX_OBJECTS ||
        parent_handle == child_handle) {
        return ipspa_record_error(ERROR_INVALID_PARAMETER);
    }
    parent = &g_objects[parent_handle - 1u];
    child = &g_objects[child_handle - 1u];
    if ((parent->flags & IPSPA_FLAG_USED) == 0u ||
        (child->flags & IPSPA_FLAG_USED) == 0u) {
        return ipspa_record_error(ERROR_NOT_FOUND);
    }
    for (i = 0; i < parent->ref_count; i++) {
        if (parent->refs[i] == child_handle) {
            return ipspa_record_error(ERROR_SUCCESS);
        }
    }
    if (parent->ref_count >= IPSPA_MAX_REFS) {
        return ipspa_record_error(ERROR_OUTOFMEMORY);
    }
    parent->refs[parent->ref_count++] = child_handle;
    child->parent_id = parent_handle;
    parent->flags |= IPSPA_FLAG_DIRTY;
    g_stats.ref_links++;
    return ipspa_record_error(ERROR_SUCCESS);
}

/*
 * FreeIpsec*Object semantics (freeobj.c):
 * Freeing a Policy object also releases its referenced child objects.
 */
WASM_EXPORT uint32_t ipsecpa_free_object(uint32_t handle) {
    IPSPA_OBJECT *obj;
    uint32_t i;
    if (handle == 0u || handle > IPSPA_MAX_OBJECTS) {
        return ipspa_record_error(ERROR_INVALID_PARAMETER);
    }
    obj = &g_objects[handle - 1u];
    if ((obj->flags & IPSPA_FLAG_USED) == 0u) {
        return ipspa_record_error(ERROR_NOT_FOUND);
    }
    if (obj->obj_type == IPSPA_OBJ_POLICY) {
        for (i = 0; i < obj->ref_count; i++) {
            uint32_t child_h = obj->refs[i];
            if (child_h > 0u && child_h <= IPSPA_MAX_OBJECTS) {
                ipspa_free_slot(child_h - 1u);
                g_stats.ref_unlinks++;
            }
        }
    }
    ipspa_free_slot(handle - 1u);
    g_generation++;
    return ipspa_record_error(ERROR_SUCCESS);
}

/*
 * CloneDirectory*Object -> Registry cache semantics (persist.h / persist.c).
 * Creates a cloned slot with store_type = IPSPA_STORE_CACHE and marks cached.
 */
WASM_EXPORT uint32_t ipsecpa_clone_to_cache(uint32_t handle) {
    IPSPA_OBJECT *src;
    IPSPA_OBJECT *dst;
    uint32_t i;
    if (handle == 0u || handle > IPSPA_MAX_OBJECTS) {
        ipspa_record_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    src = &g_objects[handle - 1u];
    if ((src->flags & IPSPA_FLAG_USED) == 0u) {
        ipspa_record_error(ERROR_NOT_FOUND);
        return 0u;
    }
    for (i = 0; i < IPSPA_MAX_OBJECTS; i++) {
        if ((g_objects[i].flags & IPSPA_FLAG_USED) == 0u) {
            dst = &g_objects[i];
            ipspa_copy((uint8_t *)dst, (const uint8_t *)src,
                       (uint32_t)sizeof(IPSPA_OBJECT));
            dst->store_type = IPSPA_STORE_CACHE;
            dst->flags |= IPSPA_FLAG_CACHED_REG;
            dst->flags &= ~IPSPA_FLAG_DIRTY;
            dst->ref_count = 0u;
            dst->parent_id = 0u;
            g_generation++;
            dst->gen = g_generation;
            g_stats.objects_added++;
            g_stats.objects_cloned++;
            g_stats.objects_persisted++;
            ipspa_adjust_active_count(dst->obj_type, 1u);
            ipspa_record_error(ERROR_SUCCESS);
            return i + 1u;
        }
    }
    ipspa_record_error(ERROR_OUTOFMEMORY);
    return 0u;
}

/* DeleteRegistryCache (persist.h): remove all IPSPA_STORE_CACHE entries. */
WASM_EXPORT uint32_t ipsecpa_delete_registry_cache(void) {
    uint32_t i;
    uint32_t deleted = 0u;
    for (i = 0; i < IPSPA_MAX_OBJECTS; i++) {
        if ((g_objects[i].flags & IPSPA_FLAG_USED) != 0u &&
            g_objects[i].store_type == IPSPA_STORE_CACHE) {
            ipspa_free_slot(i);
            deleted++;
        }
    }
    if (deleted > 0u) {
        g_generation++;
    }
    ipspa_record_error(ERROR_SUCCESS);
    return deleted;
}

/* --- Timestamp, polling, and change-tracking --- */

WASM_EXPORT uint32_t ipsecpa_set_poll_interval(uint32_t seconds) {
    if (seconds < IPSPA_MIN_POLL_SEC || seconds > IPSPA_MAX_POLL_SEC) {
        return ipspa_record_error(ERROR_INVALID_PARAMETER);
    }
    g_poll_interval_sec = seconds;
    return ipspa_record_error(ERROR_SUCCESS);
}

/*
 * Check whether polling is due and detect if any object's dwWhenChanged
 * exceeds g_last_when_changed or is marked dirty.
 * Returns 1 if a change was detected, 0 otherwise.
 */
WASM_EXPORT uint32_t ipsecpa_poll(uint32_t now_ts, uint32_t remote_when_changed) {
    uint32_t changed = 0u;
    uint32_t i;

    if (g_last_poll_ts != 0u &&
        now_ts >= g_last_poll_ts &&
        (now_ts - g_last_poll_ts) < g_poll_interval_sec &&
        remote_when_changed <= g_last_when_changed) {
        return 0u;
    }

    g_last_poll_ts = now_ts;
    g_stats.polls_run++;

    if (remote_when_changed > g_last_when_changed) {
        g_last_when_changed = remote_when_changed;
        changed = 1u;
    }

    for (i = 0; i < IPSPA_MAX_OBJECTS; i++) {
        if ((g_objects[i].flags & IPSPA_FLAG_USED) != 0u &&
            (g_objects[i].flags & IPSPA_FLAG_DIRTY) != 0u) {
            g_objects[i].flags &= ~IPSPA_FLAG_DIRTY;
            changed = 1u;
        }
    }

    if (changed) {
        g_last_change_ts = now_ts;
        g_stats.changes_detected++;
    }
    return changed;
}

WASM_EXPORT uint32_t ipsecpa_get_last_change_ts(void) {
    return g_last_change_ts;
}

WASM_EXPORT uint32_t ipsecpa_get_last_when_changed(void) {
    return g_last_when_changed;
}

/* --- Stats accessors --- */

WASM_EXPORT uint32_t ipsecpa_get_active_count(uint32_t obj_type) {
    switch (obj_type) {
        case IPSPA_OBJ_NONE:
            return g_stats.active_policy_count +
                   g_stats.active_nfa_count +
                   g_stats.active_filter_count +
                   g_stats.active_negpol_count +
                   g_stats.active_isakmp_count;
        case IPSPA_OBJ_POLICY: return g_stats.active_policy_count;
        case IPSPA_OBJ_NFA:    return g_stats.active_nfa_count;
        case IPSPA_OBJ_FILTER: return g_stats.active_filter_count;
        case IPSPA_OBJ_NEGPOL: return g_stats.active_negpol_count;
        case IPSPA_OBJ_ISAKMP: return g_stats.active_isakmp_count;
        default:               return 0u;
    }
}

WASM_EXPORT uint32_t ipsecpa_get_stat(uint32_t stat_id) {
    switch (stat_id) {
        case 0u:  return g_stats.objects_added;
        case 1u:  return g_stats.objects_freed;
        case 2u:  return g_stats.objects_persisted;
        case 3u:  return g_stats.objects_cloned;
        case 4u:  return g_stats.queries_generated;
        case 5u:  return g_stats.dn_parses;
        case 6u:  return g_stats.guid_parses_ok;
        case 7u:  return g_stats.guid_parses_fail;
        case 8u:  return g_stats.invalid_errors;
        case 9u:  return g_stats.ref_links;
        case 10u: return g_stats.ref_unlinks;
        case 11u: return g_stats.polls_run;
        case 12u: return g_stats.changes_detected;
        default:  return 0u;
    }
}
