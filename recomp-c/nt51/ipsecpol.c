/*
 * nt51-ipsecpol.c - Windows XP SP1 IPSec Policy Store (polstore.dll)
 * Freestanding C->WASM port of core policy store validation, handle tables,
 * IPv4 filter spec matching, ISAKMP/QM transform validation, and security
 * method scoring helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/ipsec/polstore/validate.c - ValidateISAKMPData, ValidateNegPolData,
 *     IsClearOnly, IsBlocking, ValidatePolicyData, ValidateNFAData,
 *     ValidateISAKMPDataDeletion, ValidateNegPolDataDeletion,
 *     ValidateFilterDataDeletion, ValidatePolicyDataDeletion
 *   net/ipsec/polstore/reginit.c  - GenerateDefaultInformation,
 *     CreateAllFilter, CreateAllICMPFilter, CreatePermitNegPol,
 *     CreateRequestSecurityNegPol, CreateRequireSecurityNegPol,
 *     CreateDefaultNegPol, CreateISAKMP, CreateNFA,
 *     PS_INTERFACE_TYPE_*
 *   net/ipsec/polstore/api.c      - provider dispatch, open/close/CRUD
 *   net/ipsec/inc/polstructs.h    - IPSEC_REGISTRY_PROVIDER,
 *     IPSEC_DIRECTORY_PROVIDER, IPSEC_FILE_PROVIDER, IPSEC_*_DATA
 *   net/ipsec/inc/polstore2.h     - GUID_NEGOTIATION_ACTION_*,
 *     GUID_NEGOTIATION_TYPE_*, GUID_BUILTIN_*
 *   net/inc/ipsec.h               - FILTER_FLAGS_*, OPERATION_E,
 *     ESP_ALGO, AH_ALGO, IPSEC_FILTER
 *   net/inc/oakdefs.h             - OAK_MD5/SHA/TIGER, OAK_DES_CBC..CAST_CBC,
 *     OAK_PRESHARED_KEY..OAK_SSPI
 *
 * ABI rules:
 *   All exported parameters are uint32_t (no signext i8).
 *   Zero libc imports: static arrays, manual byte loops, no 64-bit math.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* Win32 error codes used by polstore.dll                              */
/* ------------------------------------------------------------------ */

#define IPSEC_ERROR_SUCCESS           0u
#define IPSEC_ERROR_INVALID_DATA      13u
#define IPSEC_ERROR_OUTOFMEMORY       14u
#define IPSEC_ERROR_INVALID_PARAMETER 87u
#define IPSEC_ERROR_ALREADY_EXISTS    183u
#define IPSEC_ERROR_NOT_FOUND         1168u

/* ------------------------------------------------------------------ */
/* NT 5.1 provider and interface constants (polstructs.h, reginit.c)   */
/* ------------------------------------------------------------------ */

#define IPSEC_REGISTRY_PROVIDER       0u
#define IPSEC_DIRECTORY_PROVIDER      1u
#define IPSEC_FILE_PROVIDER           2u

#define PS_INTERFACE_TYPE_NONE        0u
#define PS_INTERFACE_TYPE_DIALUP      0xFFFFFFFFu
#define PS_INTERFACE_TYPE_LAN         0xFFFFFFFEu
#define PS_INTERFACE_TYPE_ALL         0xFFFFFFFDu

/* ------------------------------------------------------------------ */
/* Filter flags (net/inc/ipsec.h)                                      */
/* ------------------------------------------------------------------ */

#define FILTER_FLAGS_PASS_THRU        0x0001u
#define FILTER_FLAGS_DROP             0x0002u
#define FILTER_FLAGS_INBOUND          0x0004u
#define FILTER_FLAGS_OUTBOUND         0x0008u
#define FILTER_FLAGS_MANUAL           0x0010u
#define FILTER_FLAGS_VALID_MASK       0x001Fu

/* ------------------------------------------------------------------ */
/* Quick Mode operation and algorithm enums (net/inc/ipsec.h)          */
/* ------------------------------------------------------------------ */

#define IPSEC_OP_NONE                 0u
#define IPSEC_OP_AUTH                 1u
#define IPSEC_OP_ENCRYPT              2u
#define IPSEC_OP_COMPRESS             3u

#define IPSEC_ESP_NONE                0u
#define IPSEC_ESP_DES                 1u
#define IPSEC_ESP_DES_40              2u
#define IPSEC_ESP_3_DES               3u
#define IPSEC_ESP_MAX                 4u

#define IPSEC_AH_NONE                 0u
#define IPSEC_AH_MD5                  1u
#define IPSEC_AH_SHA                  2u
#define IPSEC_AH_MAX                  3u

/* ------------------------------------------------------------------ */
/* Oakley / ISAKMP constants (net/inc/oakdefs.h, reginit.c)            */
/* ------------------------------------------------------------------ */

#define OAK_MD5                       1u
#define OAK_SHA                       2u
#define OAK_TIGER                     3u

#define OAK_DES_CBC                   1u
#define OAK_IDEA_CBC                  2u
#define OAK_BLOWFISH_CBC              3u
#define OAK_RC5_R12_B64_CBC           4u
#define OAK_3DES_CBC                  5u
#define OAK_CAST_CBC                  6u

#define OAK_PRESHARED_KEY             1u
#define OAK_DSS_SIGNATURE             2u
#define OAK_RSA_SIGNATURE             3u
#define OAK_RSA_ENCRYPTION            4u
#define OAK_SSPI                      5u

#define OAK_GROUP_1                   1u
#define OAK_GROUP_2                   2u
#define OAK_GROUP_14                  14u

#define IPSEC_DEFAULT_POLLING_SEC     10800u
#define IPSEC_DEFAULT_MM_LIFETIME_SEC (480u * 60u)
#define IPSEC_LOCKDOWN_QM_LIFETIME_S  900u
#define IPSEC_LOCKDOWN_QM_LIFETIME_KB 100000u
#define IPSEC_MAX_MM_LIFETIME_SEC     604800u

/* ------------------------------------------------------------------ */
/* Negotiation policy action codes (mapped from polstore2.h GUIDs)     */
/* ------------------------------------------------------------------ */

#define NEGPOL_ACTION_UNKNOWN         0u
#define NEGPOL_ACTION_NORMAL_IPSEC    1u
#define NEGPOL_ACTION_NO_IPSEC        2u
#define NEGPOL_ACTION_BLOCK           3u
#define NEGPOL_ACTION_INBOUND_PASS    4u

/* Negotiation policy type codes (mapped from polstore2.h GUIDs) */
#define NEGPOL_TYPE_UNKNOWN           0u
#define NEGPOL_TYPE_STANDARD          1u
#define NEGPOL_TYPE_L2TP_BASE         2u
#define NEGPOL_TYPE_L2TP_EXTENDED     3u
#define NEGPOL_TYPE_DEFAULT           4u

/* ------------------------------------------------------------------ */
/* Built-in GUID tags (Data1 values from polstore2.h / reginit.c)      */
/* ------------------------------------------------------------------ */

#define GUID_TAG_ALL_FILTER           0x7238523Au
#define GUID_TAG_ALL_ICMP_FILTER      0x72385235u
#define GUID_TAG_PERMIT_NEGPOL        0x7238523Bu
#define GUID_TAG_REQUEST_SEC_NEGPOL   0x7238523Cu
#define GUID_TAG_LOCKDOWN_NEGPOL      0x7238523Fu
#define GUID_TAG_DEFAULT_ISAKMP       0x72385234u
#define GUID_TAG_RESPONDER_ISAKMP     0x72385237u
#define GUID_TAG_RESPONDER_POLICY     0x72385236u
#define GUID_TAG_SECURE_INIT_ISAKMP   0x72385231u
#define GUID_TAG_SECURE_INIT_POLICY   0x72385230u
#define GUID_TAG_LOCKDOWN_ISAKMP      0x72385239u
#define GUID_TAG_LOCKDOWN_POLICY      0x72385238u

/* ------------------------------------------------------------------ */
/* Static handle table capacities                                      */
/* ------------------------------------------------------------------ */

#define IPSEC_MAX_STORES              8u
#define IPSEC_MAX_ISAKMP              16u
#define IPSEC_MAX_NEGPOL              24u
#define IPSEC_MAX_FILTERS             24u
#define IPSEC_MAX_FILTER_SPECS        64u
#define IPSEC_MAX_POLICIES            16u
#define IPSEC_MAX_NFAS                32u

#define IPSEC_STATS_STORES            0u
#define IPSEC_STATS_ISAKMP            1u
#define IPSEC_STATS_NEGPOLS           2u
#define IPSEC_STATS_FILTERS           3u
#define IPSEC_STATS_FILTER_SPECS      4u
#define IPSEC_STATS_POLICIES          5u
#define IPSEC_STATS_NFAS              6u
#define IPSEC_STATS_VALIDATE_CALLS    7u
#define IPSEC_STATS_VALIDATE_ERRORS   8u
#define IPSEC_STATS_MATCH_CALLS       9u
#define IPSEC_STATS_MATCH_HITS        10u
#define IPSEC_STATS_ASSIGNED_POLICY   11u

/* ------------------------------------------------------------------ */
/* Internal record structs (kept in static BSS, never on stack)        */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t in_use;
    uint32_t provider;
    uint32_t flags;
    uint32_t assigned_policy;
} IpsecStoreSlot;

typedef struct {
    uint32_t in_use;
    uint32_t store;
    uint32_t guid_tag;
    uint32_t num_methods;
    uint32_t lifetime_sec;
    uint32_t oakley_group;
    uint32_t enc_algo;
    uint32_t hash_algo;
    uint32_t auth_method;
    uint32_t when_changed;
} IpsecIsakmpSlot;

typedef struct {
    uint32_t in_use;
    uint32_t store;
    uint32_t guid_tag;
    uint32_t action;
    uint32_t negpol_type;
    uint32_t num_methods;
    uint32_t when_changed;
} IpsecNegPolSlot;

typedef struct {
    uint32_t in_use;
    uint32_t store;
    uint32_t guid_tag;
    uint32_t spec_count;
    uint32_t when_changed;
} IpsecFilterSlot;

typedef struct {
    uint32_t in_use;
    uint32_t filter;
    uint32_t src_addr;
    uint32_t src_mask;
    uint32_t dst_addr;
    uint32_t dst_mask;
    uint32_t tunnel_addr;
    uint32_t protocol;
    uint32_t src_port;
    uint32_t dst_port;
    uint32_t mirror_flag;
    uint32_t tunnel_filter;
    uint32_t flags;
} IpsecFilterSpecSlot;

typedef struct {
    uint32_t in_use;
    uint32_t store;
    uint32_t guid_tag;
    uint32_t isakmp;
    uint32_t polling_interval;
    uint32_t nfa_count;
    uint32_t when_changed;
} IpsecPolicySlot;

typedef struct {
    uint32_t in_use;
    uint32_t store;
    uint32_t guid_tag;
    uint32_t policy;
    uint32_t filter; /* 0 allowed for default rule (validate.c) */
    uint32_t negpol;
    uint32_t iface_type;
    uint32_t auth_type;
    uint32_t tunnel_ip;
    uint32_t active_flag;
    uint32_t when_changed;
} IpsecNfaSlot;

static IpsecStoreSlot g_stores[IPSEC_MAX_STORES];
static IpsecIsakmpSlot g_isakmp[IPSEC_MAX_ISAKMP];
static IpsecNegPolSlot g_negpols[IPSEC_MAX_NEGPOL];
static IpsecFilterSlot g_filters[IPSEC_MAX_FILTERS];
static IpsecFilterSpecSlot g_specs[IPSEC_MAX_FILTER_SPECS];
static IpsecPolicySlot g_policies[IPSEC_MAX_POLICIES];
static IpsecNfaSlot g_nfas[IPSEC_MAX_NFAS];

static uint32_t g_validate_calls;
static uint32_t g_validate_errors;
static uint32_t g_match_calls;
static uint32_t g_match_hits;
static uint32_t g_assigned_policy;
static uint32_t g_clock_tick;

/* ------------------------------------------------------------------ */
/* Static helper routines (no libc)                                    */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t popcount32(uint32_t v) {
    uint32_t c = 0u;
    while (v != 0u) {
        c += (v & 1u);
        v >>= 1u;
    }
    return c;
}

static uint32_t is_contiguous_mask(uint32_t mask) {
    /*
     * Host-order IPv4 netmask check: contiguous 1s followed by 0s.
     * Note: 0x00000000 (wildcard) and 0xFFFFFFFF (host) are valid.
     */
    uint32_t inv = ~mask;
    return ((inv & (inv + 1u)) == 0u) ? 1u : 0u;
}

static uint32_t is_valid_provider(uint32_t provider) {
    return (provider == IPSEC_REGISTRY_PROVIDER ||
            provider == IPSEC_DIRECTORY_PROVIDER ||
            provider == IPSEC_FILE_PROVIDER) ? 1u : 0u;
}

static uint32_t is_valid_store(uint32_t h) {
    if (h == 0u || h > IPSEC_MAX_STORES) {
        return 0u;
    }
    return g_stores[h - 1u].in_use;
}

static uint32_t is_valid_isakmp(uint32_t h) {
    if (h == 0u || h > IPSEC_MAX_ISAKMP) {
        return 0u;
    }
    return g_isakmp[h - 1u].in_use;
}

static uint32_t is_valid_negpol(uint32_t h) {
    if (h == 0u || h > IPSEC_MAX_NEGPOL) {
        return 0u;
    }
    return g_negpols[h - 1u].in_use;
}

static uint32_t is_valid_filter(uint32_t h) {
    if (h == 0u || h > IPSEC_MAX_FILTERS) {
        return 0u;
    }
    return g_filters[h - 1u].in_use;
}

static uint32_t is_valid_policy(uint32_t h) {
    if (h == 0u || h > IPSEC_MAX_POLICIES) {
        return 0u;
    }
    return g_policies[h - 1u].in_use;
}

static uint32_t is_valid_nfa(uint32_t h) {
    if (h == 0u || h > IPSEC_MAX_NFAS) {
        return 0u;
    }
    return g_nfas[h - 1u].in_use;
}

static uint32_t is_clear_only_action(uint32_t action) {
    return (action == NEGPOL_ACTION_NO_IPSEC) ? 1u : 0u;
}

static uint32_t is_blocking_action(uint32_t action) {
    return (action == NEGPOL_ACTION_BLOCK) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* Exact GUID classification helpers (polstore2.h, validate.c)         */
/* Each GUID is passed as 4 uint32_t words:                            */
/*   d1   = Data1                                                      */
/*   d23  = (Data2 << 16) | Data3                                      */
/*   d4lo = (b0<<24)|(b1<<16)|(b2<<8)|b3                               */
/*   d4hi = (b4<<24)|(b5<<16)|(b6<<8)|b7                               */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipsecpol_classify_action_guid(
    uint32_t d1, uint32_t d23, uint32_t d4lo, uint32_t d4hi) {
    /* GUID_NEGOTIATION_ACTION_BLOCK: {3F91A819-7647-11d1-864D-D46A00000000} */
    if (d1 == 0x3F91A819u && d23 == 0x764711D1u &&
        d4lo == 0x864DD46Au && d4hi == 0x00000000u) {
        return NEGPOL_ACTION_BLOCK;
    }
    /* GUID_NEGOTIATION_ACTION_INBOUND_PASSTHRU: {3F91A81A-7647-11d1-864D-D46A00000000} */
    if (d1 == 0x3F91A81Au && d23 == 0x764711D1u &&
        d4lo == 0x864DD46Au && d4hi == 0x00000000u) {
        return NEGPOL_ACTION_INBOUND_PASS;
    }
    /* GUID_NEGOTIATION_ACTION_NO_IPSEC: {8A171DD2-77E3-11d1-8659-A04F00000000} */
    if (d1 == 0x8A171DD2u && d23 == 0x77E311D1u &&
        d4lo == 0x8659A04Fu && d4hi == 0x00000000u) {
        return NEGPOL_ACTION_NO_IPSEC;
    }
    /* GUID_NEGOTIATION_ACTION_NORMAL_IPSEC: {8A171DD3-77E3-11d1-8659-A04F00000000} */
    if (d1 == 0x8A171DD3u && d23 == 0x77E311D1u &&
        d4lo == 0x8659A04Fu && d4hi == 0x00000000u) {
        return NEGPOL_ACTION_NORMAL_IPSEC;
    }
    return NEGPOL_ACTION_UNKNOWN;
}

WASM_EXPORT uint32_t ipsecpol_is_clear_only_guid(
    uint32_t d1, uint32_t d23, uint32_t d4lo, uint32_t d4hi) {
    /* IsClearOnly() in validate.c */
    return (ipsecpol_classify_action_guid(d1, d23, d4lo, d4hi) == NEGPOL_ACTION_NO_IPSEC)
        ? 1u : 0u;
}

WASM_EXPORT uint32_t ipsecpol_is_blocking_guid(
    uint32_t d1, uint32_t d23, uint32_t d4lo, uint32_t d4hi) {
    /* IsBlocking() in validate.c */
    return (ipsecpol_classify_action_guid(d1, d23, d4lo, d4hi) == NEGPOL_ACTION_BLOCK)
        ? 1u : 0u;
}

WASM_EXPORT uint32_t ipsecpol_classify_negpol_type_guid(
    uint32_t d1, uint32_t d23, uint32_t d4lo, uint32_t d4hi) {
    if (d23 != 0x6C3711D1u || d4lo != 0x864C14A3u || d4hi != 0x00000000u) {
        return NEGPOL_TYPE_UNKNOWN;
    }
    switch (d1) {
        case 0x62F49E10u: return NEGPOL_TYPE_STANDARD;
        case 0x62F49E11u: return NEGPOL_TYPE_L2TP_BASE;
        case 0x62F49E12u: return NEGPOL_TYPE_L2TP_EXTENDED;
        case 0x62F49E13u: return NEGPOL_TYPE_DEFAULT;
        default:          return NEGPOL_TYPE_UNKNOWN;
    }
}

/* ------------------------------------------------------------------ */
/* Quick Mode and ISAKMP transform validation and scoring              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipsecpol_validate_qm_method(
    uint32_t op, uint32_t algo_id, uint32_t sec_algo_id,
    uint32_t key_exp_sec, uint32_t key_exp_kb, uint32_t pfs_qm) {
    g_validate_calls++;
    (void)key_exp_kb;
    if (pfs_qm > 1u) {
        g_validate_errors++;
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    if (key_exp_sec > IPSEC_MAX_MM_LIFETIME_SEC) {
        g_validate_errors++;
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    switch (op) {
        case IPSEC_OP_NONE:
            if (algo_id != 0u || sec_algo_id != 0u) {
                g_validate_errors++;
                return IPSEC_ERROR_INVALID_PARAMETER;
            }
            return IPSEC_ERROR_SUCCESS;
        case IPSEC_OP_AUTH:
            if (algo_id != IPSEC_AH_MD5 && algo_id != IPSEC_AH_SHA) {
                g_validate_errors++;
                return IPSEC_ERROR_INVALID_PARAMETER;
            }
            if (sec_algo_id != IPSEC_AH_NONE) {
                g_validate_errors++;
                return IPSEC_ERROR_INVALID_PARAMETER;
            }
            return IPSEC_ERROR_SUCCESS;
        case IPSEC_OP_ENCRYPT:
            if (algo_id != IPSEC_ESP_DES &&
                algo_id != IPSEC_ESP_DES_40 &&
                algo_id != IPSEC_ESP_3_DES) {
                g_validate_errors++;
                return IPSEC_ERROR_INVALID_PARAMETER;
            }
            if (sec_algo_id >= IPSEC_AH_MAX) {
                g_validate_errors++;
                return IPSEC_ERROR_INVALID_PARAMETER;
            }
            return IPSEC_ERROR_SUCCESS;
        case IPSEC_OP_COMPRESS:
            if (algo_id > 1u || sec_algo_id != 0u) {
                g_validate_errors++;
                return IPSEC_ERROR_INVALID_PARAMETER;
            }
            return IPSEC_ERROR_SUCCESS;
        default:
            g_validate_errors++;
            return IPSEC_ERROR_INVALID_PARAMETER;
    }
}

WASM_EXPORT uint32_t ipsecpol_score_qm_method(
    uint32_t op, uint32_t algo_id, uint32_t sec_algo_id, uint32_t pfs_qm) {
    /*
     * Preference ordering matching reginit.c CreateDefaultNegPol():
     *   3DES+SHA > 3DES+MD5 > DES+SHA > DES+MD5 > AH_SHA > AH_MD5 > none.
     */
    uint32_t score = 0u;
    if (op == IPSEC_OP_ENCRYPT) {
        if (algo_id == IPSEC_ESP_3_DES) {
            score = 600u;
        } else if (algo_id == IPSEC_ESP_DES) {
            score = 400u;
        } else if (algo_id == IPSEC_ESP_DES_40) {
            score = 300u;
        } else {
            return 0u;
        }
        if (sec_algo_id == IPSEC_AH_SHA) {
            score += 40u;
        } else if (sec_algo_id == IPSEC_AH_MD5) {
            score += 20u;
        }
    } else if (op == IPSEC_OP_AUTH) {
        if (algo_id == IPSEC_AH_SHA) {
            score = 140u;
        } else if (algo_id == IPSEC_AH_MD5) {
            score = 120u;
        } else {
            return 0u;
        }
    } else if (op == IPSEC_OP_COMPRESS) {
        score = (algo_id == 1u) ? 50u : 0u;
    } else {
        return 0u;
    }
    if (pfs_qm != 0u) {
        score += 10u;
    }
    return score;
}

WASM_EXPORT uint32_t ipsecpol_validate_isakmp_bundle(
    uint32_t enc_algo, uint32_t hash_algo, uint32_t oak_group,
    uint32_t auth_method, uint32_t lifetime_sec, uint32_t qm_limit) {
    g_validate_calls++;
    (void)qm_limit;
    /* reginit.c stores IPSEC_ESP_3_DES/IPSEC_ESP_DES and IPSEC_AH_SHA/MD5 in bundles */
    if (enc_algo != OAK_DES_CBC && enc_algo != OAK_3DES_CBC &&
        enc_algo != IPSEC_ESP_DES && enc_algo != IPSEC_ESP_3_DES) {
        g_validate_errors++;
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    if (hash_algo != OAK_MD5 && hash_algo != OAK_SHA) {
        g_validate_errors++;
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    if (oak_group != OAK_GROUP_1 && oak_group != OAK_GROUP_2 && oak_group != OAK_GROUP_14) {
        g_validate_errors++;
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    if (auth_method != 0u &&
        (auth_method < OAK_PRESHARED_KEY || auth_method > OAK_SSPI)) {
        g_validate_errors++;
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    if (lifetime_sec == 0u || lifetime_sec > IPSEC_MAX_MM_LIFETIME_SEC) {
        g_validate_errors++;
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    return IPSEC_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecpol_score_isakmp_bundle(
    uint32_t enc_algo, uint32_t hash_algo, uint32_t oak_group, uint32_t auth_method) {
    uint32_t score = 0u;
    if (enc_algo == OAK_3DES_CBC || enc_algo == IPSEC_ESP_3_DES) {
        score += 300u;
    } else if (enc_algo == OAK_DES_CBC || enc_algo == IPSEC_ESP_DES) {
        score += 100u;
    } else {
        return 0u;
    }
    if (hash_algo == OAK_SHA) {
        score += 40u;
    } else if (hash_algo == OAK_MD5) {
        score += 20u;
    } else {
        return 0u;
    }
    if (oak_group == OAK_GROUP_14) {
        score += 30u;
    } else if (oak_group == OAK_GROUP_2) {
        score += 20u;
    } else if (oak_group == OAK_GROUP_1) {
        score += 10u;
    }
    if (auth_method == OAK_RSA_SIGNATURE || auth_method == OAK_DSS_SIGNATURE) {
        score += 15u;
    } else if (auth_method == OAK_SSPI) {
        score += 10u;
    } else if (auth_method == OAK_PRESHARED_KEY) {
        score += 5u;
    }
    return score;
}

/* ------------------------------------------------------------------ */
/* Default NT 5.1 security methods (reginit.c)                         */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipsecpol_default_qm_method_count(void) {
    return 6u;
}

WASM_EXPORT uint32_t ipsecpol_default_qm_method_pack(uint32_t index) {
    /* Packed: (operation << 16) | (algoIdentifier << 8) | secondaryAlgoIdentifier */
    switch (index) {
        case 0u: return (IPSEC_OP_ENCRYPT << 16) | (IPSEC_ESP_3_DES << 8) | IPSEC_AH_SHA;
        case 1u: return (IPSEC_OP_ENCRYPT << 16) | (IPSEC_ESP_3_DES << 8) | IPSEC_AH_MD5;
        case 2u: return (IPSEC_OP_ENCRYPT << 16) | (IPSEC_ESP_DES << 8) | IPSEC_AH_SHA;
        case 3u: return (IPSEC_OP_ENCRYPT << 16) | (IPSEC_ESP_DES << 8) | IPSEC_AH_MD5;
        case 4u: return (IPSEC_OP_AUTH << 16) | (IPSEC_AH_SHA << 8) | IPSEC_AH_NONE;
        case 5u: return (IPSEC_OP_AUTH << 16) | (IPSEC_AH_MD5 << 8) | IPSEC_AH_NONE;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t ipsecpol_default_isakmp_bundle_count(void) {
    return 4u;
}

WASM_EXPORT uint32_t ipsecpol_default_isakmp_bundle_pack(uint32_t index) {
    /* Packed: (oakley_group << 16) | (enc_algo << 8) | hash_algo */
    switch (index) {
        case 0u: return (OAK_GROUP_2 << 16) | (IPSEC_ESP_3_DES << 8) | IPSEC_AH_SHA;
        case 1u: return (OAK_GROUP_2 << 16) | (IPSEC_ESP_3_DES << 8) | IPSEC_AH_MD5;
        case 2u: return (OAK_GROUP_1 << 16) | (IPSEC_ESP_DES << 8) | IPSEC_AH_SHA;
        case 3u: return (OAK_GROUP_1 << 16) | (IPSEC_ESP_DES << 8) | IPSEC_AH_MD5;
        default: return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* IPv4 filter validation, matching, and specificity scoring           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipsecpol_filter_validate(
    uint32_t src_addr, uint32_t src_mask, uint32_t dst_addr, uint32_t dst_mask,
    uint32_t proto, uint32_t src_port, uint32_t dst_port,
    uint32_t tunnel_filter, uint32_t tunnel_addr, uint32_t flags) {
    g_validate_calls++;
    (void)src_addr;
    (void)dst_addr;
    if (!is_contiguous_mask(src_mask) || !is_contiguous_mask(dst_mask)) {
        g_validate_errors++;
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    if (proto > 255u || src_port > 65535u || dst_port > 65535u) {
        g_validate_errors++;
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    if ((flags & ~FILTER_FLAGS_VALID_MASK) != 0u) {
        g_validate_errors++;
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    if (tunnel_filter != 0u && tunnel_addr == 0u) {
        g_validate_errors++;
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    return IPSEC_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecpol_filter_match(
    uint32_t f_src, uint32_t f_smask, uint32_t f_dst, uint32_t f_dmask,
    uint32_t f_proto, uint32_t f_sport, uint32_t f_dport, uint32_t mirror,
    uint32_t p_src, uint32_t p_dst, uint32_t p_proto,
    uint32_t p_sport, uint32_t p_dport) {
    uint32_t proto_ok;
    g_match_calls++;
    proto_ok = (f_proto == 0u || f_proto == p_proto) ? 1u : 0u;
    if (proto_ok != 0u) {
        uint32_t fwd_addr = ((p_src & f_smask) == (f_src & f_smask) &&
                             (p_dst & f_dmask) == (f_dst & f_dmask)) ? 1u : 0u;
        uint32_t fwd_port = ((f_sport == 0u || f_sport == p_sport) &&
                             (f_dport == 0u || f_dport == p_dport)) ? 1u : 0u;
        if (fwd_addr != 0u && fwd_port != 0u) {
            g_match_hits++;
            return 1u; /* forward match */
        }
        if (mirror != 0u) {
            uint32_t rev_addr = ((p_dst & f_smask) == (f_src & f_smask) &&
                                 (p_src & f_dmask) == (f_dst & f_dmask)) ? 1u : 0u;
            uint32_t rev_port = ((f_sport == 0u || f_sport == p_dport) &&
                                 (f_dport == 0u || f_dport == p_sport)) ? 1u : 0u;
            if (rev_addr != 0u && rev_port != 0u) {
                g_match_hits++;
                return 2u; /* mirrored match */
            }
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ipsecpol_filter_specificity(
    uint32_t src_mask, uint32_t dst_mask,
    uint32_t proto, uint32_t src_port, uint32_t dst_port) {
    uint32_t score = popcount32(src_mask) + popcount32(dst_mask);
    if (proto != 0u) {
        score += 16u;
    }
    if (src_port != 0u) {
        score += 8u;
    }
    if (dst_port != 0u) {
        score += 8u;
    }
    return score;
}

/* ------------------------------------------------------------------ */
/* Policy store handle tables and CRUD (polstore.def / api.c)          */
/* ------------------------------------------------------------------ */

WASM_EXPORT void ipsecpol_reset(void) {
    zero_bytes((uint8_t *)g_stores, (uint32_t)sizeof(g_stores));
    zero_bytes((uint8_t *)g_isakmp, (uint32_t)sizeof(g_isakmp));
    zero_bytes((uint8_t *)g_negpols, (uint32_t)sizeof(g_negpols));
    zero_bytes((uint8_t *)g_filters, (uint32_t)sizeof(g_filters));
    zero_bytes((uint8_t *)g_specs, (uint32_t)sizeof(g_specs));
    zero_bytes((uint8_t *)g_policies, (uint32_t)sizeof(g_policies));
    zero_bytes((uint8_t *)g_nfas, (uint32_t)sizeof(g_nfas));
    g_validate_calls = 0u;
    g_validate_errors = 0u;
    g_match_calls = 0u;
    g_match_hits = 0u;
    g_assigned_policy = 0u;
    g_clock_tick = 1u;
}

WASM_EXPORT uint32_t ipsecpol_open_store(uint32_t provider, uint32_t flags) {
    uint32_t i;
    if (!is_valid_provider(provider)) {
        return 0u;
    }
    for (i = 0u; i < IPSEC_MAX_STORES; i++) {
        if (!g_stores[i].in_use) {
            g_stores[i].in_use = 1u;
            g_stores[i].provider = provider;
            g_stores[i].flags = flags;
            g_stores[i].assigned_policy = 0u;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ipsecpol_close_store(uint32_t h_store) {
    if (!is_valid_store(h_store)) {
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    g_stores[h_store - 1u].in_use = 0u;
    return IPSEC_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecpol_create_isakmp(
    uint32_t h_store, uint32_t guid_tag, uint32_t num_methods,
    uint32_t lifetime_sec, uint32_t oak_group, uint32_t enc_algo,
    uint32_t hash_algo, uint32_t auth_method) {
    uint32_t i;
    if (!is_valid_store(h_store) || num_methods == 0u) {
        g_validate_calls++;
        g_validate_errors++;
        return 0u;
    }
    if (ipsecpol_validate_isakmp_bundle(enc_algo, hash_algo, oak_group,
                                        auth_method, lifetime_sec, 0u) != IPSEC_ERROR_SUCCESS) {
        return 0u;
    }
    for (i = 0u; i < IPSEC_MAX_ISAKMP; i++) {
        if (!g_isakmp[i].in_use) {
            g_isakmp[i].in_use = 1u;
            g_isakmp[i].store = h_store;
            g_isakmp[i].guid_tag = guid_tag;
            g_isakmp[i].num_methods = num_methods;
            g_isakmp[i].lifetime_sec = lifetime_sec;
            g_isakmp[i].oakley_group = oak_group;
            g_isakmp[i].enc_algo = enc_algo;
            g_isakmp[i].hash_algo = hash_algo;
            g_isakmp[i].auth_method = auth_method;
            g_isakmp[i].when_changed = g_clock_tick++;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ipsecpol_delete_isakmp(uint32_t h_isakmp) {
    uint32_t i;
    if (!is_valid_isakmp(h_isakmp)) {
        return IPSEC_ERROR_NOT_FOUND;
    }
    /* ValidateISAKMPDataDeletion(): reject if referenced by any policy */
    for (i = 0u; i < IPSEC_MAX_POLICIES; i++) {
        if (g_policies[i].in_use && g_policies[i].isakmp == h_isakmp) {
            return IPSEC_ERROR_INVALID_DATA;
        }
    }
    g_isakmp[h_isakmp - 1u].in_use = 0u;
    return IPSEC_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecpol_create_negpol(
    uint32_t h_store, uint32_t guid_tag, uint32_t action,
    uint32_t negpol_type, uint32_t num_methods) {
    uint32_t i;
    g_validate_calls++;
    if (!is_valid_store(h_store) || action == NEGPOL_ACTION_UNKNOWN ||
        action > NEGPOL_ACTION_INBOUND_PASS) {
        g_validate_errors++;
        return 0u;
    }
    /* ValidateNegPolData(): non-clear/non-blocking require >= 1 security method */
    if (!is_clear_only_action(action) && !is_blocking_action(action) && num_methods == 0u) {
        g_validate_errors++;
        return 0u;
    }
    for (i = 0u; i < IPSEC_MAX_NEGPOL; i++) {
        if (!g_negpols[i].in_use) {
            g_negpols[i].in_use = 1u;
            g_negpols[i].store = h_store;
            g_negpols[i].guid_tag = guid_tag;
            g_negpols[i].action = action;
            g_negpols[i].negpol_type = negpol_type;
            g_negpols[i].num_methods = num_methods;
            g_negpols[i].when_changed = g_clock_tick++;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ipsecpol_delete_negpol(uint32_t h_negpol) {
    uint32_t i;
    if (!is_valid_negpol(h_negpol)) {
        return IPSEC_ERROR_NOT_FOUND;
    }
    /* ValidateNegPolDataDeletion(): reject if referenced by any NFA */
    for (i = 0u; i < IPSEC_MAX_NFAS; i++) {
        if (g_nfas[i].in_use && g_nfas[i].negpol == h_negpol) {
            return IPSEC_ERROR_INVALID_DATA;
        }
    }
    g_negpols[h_negpol - 1u].in_use = 0u;
    return IPSEC_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecpol_create_filter(uint32_t h_store, uint32_t guid_tag) {
    uint32_t i;
    if (!is_valid_store(h_store)) {
        return 0u;
    }
    for (i = 0u; i < IPSEC_MAX_FILTERS; i++) {
        if (!g_filters[i].in_use) {
            g_filters[i].in_use = 1u;
            g_filters[i].store = h_store;
            g_filters[i].guid_tag = guid_tag;
            g_filters[i].spec_count = 0u;
            g_filters[i].when_changed = g_clock_tick++;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ipsecpol_add_filter_spec(
    uint32_t h_filter, uint32_t src_addr, uint32_t src_mask,
    uint32_t dst_addr, uint32_t dst_mask, uint32_t proto,
    uint32_t src_port, uint32_t dst_port, uint32_t mirror_flag,
    uint32_t tunnel_filter, uint32_t tunnel_addr, uint32_t flags) {
    uint32_t i;
    if (!is_valid_filter(h_filter)) {
        return IPSEC_ERROR_NOT_FOUND;
    }
    if (ipsecpol_filter_validate(src_addr, src_mask, dst_addr, dst_mask,
                                 proto, src_port, dst_port,
                                 tunnel_filter, tunnel_addr, flags) != IPSEC_ERROR_SUCCESS) {
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < IPSEC_MAX_FILTER_SPECS; i++) {
        if (!g_specs[i].in_use) {
            g_specs[i].in_use = 1u;
            g_specs[i].filter = h_filter;
            g_specs[i].src_addr = src_addr;
            g_specs[i].src_mask = src_mask;
            g_specs[i].dst_addr = dst_addr;
            g_specs[i].dst_mask = dst_mask;
            g_specs[i].tunnel_addr = tunnel_addr;
            g_specs[i].protocol = proto;
            g_specs[i].src_port = src_port;
            g_specs[i].dst_port = dst_port;
            g_specs[i].mirror_flag = mirror_flag ? 1u : 0u;
            g_specs[i].tunnel_filter = tunnel_filter ? 1u : 0u;
            g_specs[i].flags = flags;
            g_filters[h_filter - 1u].spec_count++;
            g_filters[h_filter - 1u].when_changed = g_clock_tick++;
            return IPSEC_ERROR_SUCCESS;
        }
    }
    return IPSEC_ERROR_OUTOFMEMORY;
}

WASM_EXPORT uint32_t ipsecpol_delete_filter(uint32_t h_filter) {
    uint32_t i;
    if (!is_valid_filter(h_filter)) {
        return IPSEC_ERROR_NOT_FOUND;
    }
    /* ValidateFilterDataDeletion(): reject if referenced by any NFA */
    for (i = 0u; i < IPSEC_MAX_NFAS; i++) {
        if (g_nfas[i].in_use && g_nfas[i].filter == h_filter) {
            return IPSEC_ERROR_INVALID_DATA;
        }
    }
    for (i = 0u; i < IPSEC_MAX_FILTER_SPECS; i++) {
        if (g_specs[i].in_use && g_specs[i].filter == h_filter) {
            g_specs[i].in_use = 0u;
        }
    }
    g_filters[h_filter - 1u].in_use = 0u;
    return IPSEC_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecpol_create_policy(
    uint32_t h_store, uint32_t guid_tag, uint32_t h_isakmp, uint32_t polling_interval) {
    uint32_t i;
    g_validate_calls++;
    /* ValidatePolicyData(): ISAKMP record must exist */
    if (!is_valid_store(h_store) || !is_valid_isakmp(h_isakmp)) {
        g_validate_errors++;
        return 0u;
    }
    for (i = 0u; i < IPSEC_MAX_POLICIES; i++) {
        if (!g_policies[i].in_use) {
            g_policies[i].in_use = 1u;
            g_policies[i].store = h_store;
            g_policies[i].guid_tag = guid_tag;
            g_policies[i].isakmp = h_isakmp;
            g_policies[i].polling_interval = polling_interval;
            g_policies[i].nfa_count = 0u;
            g_policies[i].when_changed = g_clock_tick++;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ipsecpol_delete_policy(uint32_t h_policy) {
    uint32_t i;
    if (!is_valid_policy(h_policy)) {
        return IPSEC_ERROR_NOT_FOUND;
    }
    /* ValidatePolicyDataDeletion(): reject if referenced by any NFA */
    for (i = 0u; i < IPSEC_MAX_NFAS; i++) {
        if (g_nfas[i].in_use && g_nfas[i].policy == h_policy) {
            return IPSEC_ERROR_INVALID_DATA;
        }
    }
    if (g_assigned_policy == h_policy) {
        g_assigned_policy = 0u;
    }
    g_policies[h_policy - 1u].in_use = 0u;
    return IPSEC_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecpol_create_nfa(
    uint32_t h_store, uint32_t guid_tag, uint32_t h_policy,
    uint32_t h_filter, uint32_t h_negpol, uint32_t iface_type,
    uint32_t auth_type, uint32_t tunnel_ip, uint32_t active_flag) {
    uint32_t i;
    g_validate_calls++;
    /* ValidateNFAData(): non-zero filter must exist; negpol and policy must exist */
    if (!is_valid_store(h_store) || !is_valid_policy(h_policy) || !is_valid_negpol(h_negpol)) {
        g_validate_errors++;
        return 0u;
    }
    if (h_filter != 0u && !is_valid_filter(h_filter)) {
        g_validate_errors++;
        return 0u;
    }
    for (i = 0u; i < IPSEC_MAX_NFAS; i++) {
        if (!g_nfas[i].in_use) {
            g_nfas[i].in_use = 1u;
            g_nfas[i].store = h_store;
            g_nfas[i].guid_tag = guid_tag;
            g_nfas[i].policy = h_policy;
            g_nfas[i].filter = h_filter;
            g_nfas[i].negpol = h_negpol;
            g_nfas[i].iface_type = iface_type;
            g_nfas[i].auth_type = auth_type;
            g_nfas[i].tunnel_ip = tunnel_ip;
            g_nfas[i].active_flag = active_flag ? 1u : 0u;
            g_nfas[i].when_changed = g_clock_tick++;
            g_policies[h_policy - 1u].nfa_count++;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ipsecpol_delete_nfa(uint32_t h_nfa) {
    uint32_t h_policy;
    if (!is_valid_nfa(h_nfa)) {
        return IPSEC_ERROR_NOT_FOUND;
    }
    h_policy = g_nfas[h_nfa - 1u].policy;
    if (is_valid_policy(h_policy) && g_policies[h_policy - 1u].nfa_count > 0u) {
        g_policies[h_policy - 1u].nfa_count--;
    }
    g_nfas[h_nfa - 1u].in_use = 0u;
    return IPSEC_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecpol_assign_policy(uint32_t h_store, uint32_t h_policy) {
    if (!is_valid_store(h_store) || !is_valid_policy(h_policy)) {
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    g_stores[h_store - 1u].assigned_policy = h_policy;
    g_assigned_policy = h_policy;
    return IPSEC_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsecpol_unassign_policy(uint32_t h_store) {
    if (!is_valid_store(h_store)) {
        return IPSEC_ERROR_INVALID_PARAMETER;
    }
    if (g_stores[h_store - 1u].assigned_policy == g_assigned_policy) {
        g_assigned_policy = 0u;
    }
    g_stores[h_store - 1u].assigned_policy = 0u;
    return IPSEC_ERROR_SUCCESS;
}

/* Match packet against all active NFAs of a policy; returns winning NFA handle or 0. */
WASM_EXPORT uint32_t ipsecpol_match_packet(
    uint32_t h_policy, uint32_t p_src, uint32_t p_dst,
    uint32_t p_proto, uint32_t p_sport, uint32_t p_dport) {
    uint32_t i, j;
    uint32_t best_nfa = 0u;
    uint32_t best_spec = 0u;
    uint32_t matched_any = 0u;

    if (!is_valid_policy(h_policy)) {
        return 0u;
    }
    for (i = 0u; i < IPSEC_MAX_NFAS; i++) {
        uint32_t h_filter;
        if (!g_nfas[i].in_use || g_nfas[i].policy != h_policy || !g_nfas[i].active_flag) {
            continue;
        }
        h_filter = g_nfas[i].filter;
        if (h_filter == 0u) {
            /* Default rule (filter == 0) has specificity 0 */
            if (!matched_any) {
                matched_any = 1u;
                best_nfa = i + 1u;
                best_spec = 0u;
            }
            continue;
        }
        for (j = 0u; j < IPSEC_MAX_FILTER_SPECS; j++) {
            if (!g_specs[j].in_use || g_specs[j].filter != h_filter) {
                continue;
            }
            if (ipsecpol_filter_match(
                    g_specs[j].src_addr, g_specs[j].src_mask,
                    g_specs[j].dst_addr, g_specs[j].dst_mask,
                    g_specs[j].protocol, g_specs[j].src_port, g_specs[j].dst_port,
                    g_specs[j].mirror_flag,
                    p_src, p_dst, p_proto, p_sport, p_dport) != 0u) {
                uint32_t spec = ipsecpol_filter_specificity(
                    g_specs[j].src_mask, g_specs[j].dst_mask,
                    g_specs[j].protocol, g_specs[j].src_port, g_specs[j].dst_port);
                if (!matched_any || spec > best_spec) {
                    matched_any = 1u;
                    best_nfa = i + 1u;
                    best_spec = spec;
                }
            }
        }
    }
    return best_nfa;
}

/* Seed NT 5.1 default policy store objects (mirrors GenerateDefaultInformation in reginit.c). */
WASM_EXPORT uint32_t ipsecpol_seed_defaults(uint32_t h_store) {
    uint32_t h_all_f, h_icmp_f;
    uint32_t h_permit_np, h_req_np, h_lock_np, h_def_np;
    uint32_t h_def_ike, h_cli_ike, h_req_ike, h_lock_ike;
    uint32_t h_cli_pol, h_req_pol, h_lock_pol;

    if (!is_valid_store(h_store)) {
        return 0u;
    }

    h_all_f = ipsecpol_create_filter(h_store, GUID_TAG_ALL_FILTER);
    h_icmp_f = ipsecpol_create_filter(h_store, GUID_TAG_ALL_ICMP_FILTER);
    if (!h_all_f || !h_icmp_f) {
        return 0u;
    }
    /*
     * reginit.c sets SrcAddr=0, SrcMask=-1 as the "My IP Address" sentinel
     * resolved by SPD at runtime; use wildcard SrcMask=0 here so static
     * policy matching matches any IPv4 source address deterministically.
     */
    (void)ipsecpol_add_filter_spec(h_all_f, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 1u, 0u, 0u, 0u);
    /* All ICMP Traffic: Proto=1 (ICMP), Mirror=1 */
    (void)ipsecpol_add_filter_spec(h_icmp_f, 0u, 0u, 0u, 0u, 1u, 0u, 0u, 1u, 0u, 0u, 0u);

    h_permit_np = ipsecpol_create_negpol(h_store, GUID_TAG_PERMIT_NEGPOL,
                                         NEGPOL_ACTION_NO_IPSEC, NEGPOL_TYPE_STANDARD, 0u);
    h_req_np = ipsecpol_create_negpol(h_store, GUID_TAG_REQUEST_SEC_NEGPOL,
                                      NEGPOL_ACTION_INBOUND_PASS, NEGPOL_TYPE_STANDARD, 5u);
    h_lock_np = ipsecpol_create_negpol(h_store, GUID_TAG_LOCKDOWN_NEGPOL,
                                       NEGPOL_ACTION_INBOUND_PASS, NEGPOL_TYPE_STANDARD, 4u);
    h_def_np = ipsecpol_create_negpol(h_store, 0u,
                                      NEGPOL_ACTION_NORMAL_IPSEC, NEGPOL_TYPE_DEFAULT, 6u);
    if (!h_permit_np || !h_req_np || !h_lock_np || !h_def_np) {
        return 0u;
    }

    h_def_ike = ipsecpol_create_isakmp(h_store, GUID_TAG_DEFAULT_ISAKMP, 4u,
                                       IPSEC_DEFAULT_MM_LIFETIME_SEC, OAK_GROUP_2,
                                       IPSEC_ESP_3_DES, OAK_SHA, OAK_SSPI);
    h_cli_ike = ipsecpol_create_isakmp(h_store, GUID_TAG_RESPONDER_ISAKMP, 4u,
                                       IPSEC_DEFAULT_MM_LIFETIME_SEC, OAK_GROUP_2,
                                       IPSEC_ESP_3_DES, OAK_SHA, OAK_SSPI);
    h_req_ike = ipsecpol_create_isakmp(h_store, GUID_TAG_SECURE_INIT_ISAKMP, 4u,
                                       IPSEC_DEFAULT_MM_LIFETIME_SEC, OAK_GROUP_2,
                                       IPSEC_ESP_3_DES, OAK_SHA, OAK_SSPI);
    h_lock_ike = ipsecpol_create_isakmp(h_store, GUID_TAG_LOCKDOWN_ISAKMP, 4u,
                                        IPSEC_DEFAULT_MM_LIFETIME_SEC, OAK_GROUP_2,
                                        IPSEC_ESP_3_DES, OAK_SHA, OAK_SSPI);
    if (!h_def_ike || !h_cli_ike || !h_req_ike || !h_lock_ike) {
        return 0u;
    }

    h_cli_pol = ipsecpol_create_policy(h_store, GUID_TAG_RESPONDER_POLICY,
                                       h_cli_ike, IPSEC_DEFAULT_POLLING_SEC);
    h_req_pol = ipsecpol_create_policy(h_store, GUID_TAG_SECURE_INIT_POLICY,
                                       h_req_ike, IPSEC_DEFAULT_POLLING_SEC);
    h_lock_pol = ipsecpol_create_policy(h_store, GUID_TAG_LOCKDOWN_POLICY,
                                        h_lock_ike, IPSEC_DEFAULT_POLLING_SEC);
    if (!h_cli_pol || !h_req_pol || !h_lock_pol) {
        return 0u;
    }

    /* Client (Respond Only) default rule */
    (void)ipsecpol_create_nfa(h_store, 1u, h_cli_pol, 0u, h_def_np,
                              PS_INTERFACE_TYPE_ALL, OAK_SSPI, 0u, 1u);
    /* Server (Request Security) rules */
    (void)ipsecpol_create_nfa(h_store, 2u, h_req_pol, 0u, h_def_np,
                              PS_INTERFACE_TYPE_ALL, OAK_SSPI, 0u, 1u);
    (void)ipsecpol_create_nfa(h_store, 3u, h_req_pol, h_icmp_f, h_permit_np,
                              PS_INTERFACE_TYPE_ALL, OAK_SSPI, 0u, 1u);
    (void)ipsecpol_create_nfa(h_store, 4u, h_req_pol, h_all_f, h_req_np,
                              PS_INTERFACE_TYPE_ALL, OAK_SSPI, 0u, 1u);
    /* Secure Server (Require Security) rules */
    (void)ipsecpol_create_nfa(h_store, 5u, h_lock_pol, 0u, h_def_np,
                              PS_INTERFACE_TYPE_ALL, OAK_SSPI, 0u, 1u);
    (void)ipsecpol_create_nfa(h_store, 6u, h_lock_pol, h_icmp_f, h_permit_np,
                              PS_INTERFACE_TYPE_ALL, OAK_SSPI, 0u, 1u);
    (void)ipsecpol_create_nfa(h_store, 7u, h_lock_pol, h_all_f, h_lock_np,
                              PS_INTERFACE_TYPE_ALL, OAK_SSPI, 0u, 1u);

    return h_req_pol;
}

WASM_EXPORT uint32_t ipsecpol_stats_get(uint32_t which) {
    uint32_t i, c = 0u;
    switch (which) {
        case IPSEC_STATS_STORES:
            for (i = 0u; i < IPSEC_MAX_STORES; i++) c += g_stores[i].in_use;
            return c;
        case IPSEC_STATS_ISAKMP:
            for (i = 0u; i < IPSEC_MAX_ISAKMP; i++) c += g_isakmp[i].in_use;
            return c;
        case IPSEC_STATS_NEGPOLS:
            for (i = 0u; i < IPSEC_MAX_NEGPOL; i++) c += g_negpols[i].in_use;
            return c;
        case IPSEC_STATS_FILTERS:
            for (i = 0u; i < IPSEC_MAX_FILTERS; i++) c += g_filters[i].in_use;
            return c;
        case IPSEC_STATS_FILTER_SPECS:
            for (i = 0u; i < IPSEC_MAX_FILTER_SPECS; i++) c += g_specs[i].in_use;
            return c;
        case IPSEC_STATS_POLICIES:
            for (i = 0u; i < IPSEC_MAX_POLICIES; i++) c += g_policies[i].in_use;
            return c;
        case IPSEC_STATS_NFAS:
            for (i = 0u; i < IPSEC_MAX_NFAS; i++) c += g_nfas[i].in_use;
            return c;
        case IPSEC_STATS_VALIDATE_CALLS:
            return g_validate_calls;
        case IPSEC_STATS_VALIDATE_ERRORS:
            return g_validate_errors;
        case IPSEC_STATS_MATCH_CALLS:
            return g_match_calls;
        case IPSEC_STATS_MATCH_HITS:
            return g_match_hits;
        case IPSEC_STATS_ASSIGNED_POLICY:
            return g_assigned_policy;
        default:
            return 0u;
    }
}
