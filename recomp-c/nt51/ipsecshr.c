/*
 * nt51-ipsecshr.c - Windows XP SP1 IPSec Shared Utility Library (ipsecshr.lib)
 * Freestanding C->WASM port of real NT 5.1 XPSP1 parameter validation,
 * address/subnet/mask checks, algorithm validation, and SA/filter template
 * matching helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/inc/winipsec.h            - ADDR_TYPE, IF_TYPE, FILTER_FLAG,
 *                                   IPSEC_DOI_ESP_ALGO, IPSEC_DOI_AH_ALGO,
 *                                   IPSEC_OPERATION, HMAC_AH_ALGO,
 *                                   MM_AUTH_ENUM, DH_GROUP_*, PFS_GROUP_*,
 *                                   QM_FILTER_TYPE, IPSEC_MAX_*_OFFERS,
 *                                   QM_MAX_ALGOS, policy/filter/SA flags
 *   net/inc/ipsecshr.h            - IN_CLASSE, exported prototypes
 *   net/ipsec/ipsecshr/utils.c    - ValidateMMPolicy, ValidateMMOffers,
 *                                   ValidateMMAuthMethods, ValidateQMPolicy,
 *                                   ValidateQMOffers, ValidateMMFilter,
 *                                   VerifyAddresses, VerifySubNetAddress,
 *                                   bIsValidIPMask, bIsValidIPAddress,
 *                                   bIsValidSubnet, AddressesConflict,
 *                                   ValidateTransportFilter,
 *                                   ValidateIPSecQMFilter, VerifyProtocols,
 *                                   VerifyPortsForProtocol,
 *                                   ValidateMMFilterTemplate,
 *                                   ValidateTxFilterTemplate,
 *                                   ValidateTunnelFilter,
 *                                   ValidateTnFilterTemplate,
 *                                   ApplyMulticastFilterValidation
 *   net/ipsec/ipsecshr/template.c - IsAllZero, CmpBlob, CmpData,
 *                                   CmpTypeStruct, CmpAddr, CmpFilter,
 *                                   CmpQMAlgo, CmpQMOffer,
 *                                   MatchQMSATemplate, MatchMMSATemplate
 *   net/ipsec/ipsecshr/ikeutils.c - ValidateInitiateIKENegotiation,
 *                                   ValidateQueryIKENegotiationStatus,
 *                                   ValidateCloseIKENegotiationHandle,
 *                                   ValidateEnumMMSAs, ValidateDeleteMMSAs,
 *                                   ValidateQueryIKEStatistics,
 *                                   ValidateRegisterIKENotifyClient,
 *                                   ValidateQueryNotifyData,
 *                                   ValidateCloseNotifyHandle,
 *                                   ValidateIPSecAddSA
 *
 * ABI notes:
 *   All exported parameters use uint32_t (no signext i8).
 *   Zero libc imports: byte-wise static helpers replace memcpy/memset/memcmp.
 *   No 64-bit multiplies (avoids __multi3). Large scratch buffers are static.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* Win32 and IPv4 constants                                           */
/* ------------------------------------------------------------------ */

#define ERROR_SUCCESS                  0u
#define ERROR_NOT_SUPPORTED            50u
#define ERROR_INVALID_PARAMETER        87u

#define FALSE                          0u
#define TRUE                           1u

#define IPPROTO_TCP                    6u
#define IPPROTO_UDP                    17u

#define IN_CLASSA_NET                  0xFF000000u
#define IN_CLASSA_HOST                 0x00FFFFFFu
#define IN_CLASSB_NET                  0xFFFF0000u
#define IN_CLASSB_HOST                 0x0000FFFFu
#define IN_CLASSC_NET                  0xFFFFFF00u
#define IN_CLASSC_HOST                 0x000000FFu

#define IN_CLASSA(i)                   (((uint32_t)(i) & 0x80000000u) == 0u)
#define IN_CLASSB(i)                   (((uint32_t)(i) & 0xC0000000u) == 0x80000000u)
#define IN_CLASSC(i)                   (((uint32_t)(i) & 0xE0000000u) == 0xC0000000u)
#define IN_CLASSD(i)                   (((uint32_t)(i) & 0xF0000000u) == 0xE0000000u)
/* net/inc/ipsecshr.h */
#define IN_CLASSE(i)                   (((uint32_t)(i) & 0xF0000000u) == 0xF0000000u)

/* ------------------------------------------------------------------ */
/* NT 5.1 net/inc/winipsec.h constants and enums                      */
/* ------------------------------------------------------------------ */

#define IP_ADDRESS_ME                  0x00000000u
#define IP_ADDRESS_MASK_NONE           0xFFFFFFFFu
#define SUBNET_ADDRESS_ANY             0x00000000u
#define SUBNET_MASK_ANY                0x00000000u

#define FILTER_NATURE_PASS_THRU        0x00000001u
#define FILTER_NATURE_BLOCKING         0x00000002u
#define FILTER_DIRECTION_INBOUND       0x00000004u
#define FILTER_DIRECTION_OUTBOUND      0x00000008u

#define IPSEC_MM_POLICY_DEFAULT_POLICY 0x00000002u
#define IPSEC_QM_POLICY_DEFAULT_POLICY 0x00000002u
#define IPSEC_MM_AUTH_DEFAULT_AUTH     0x00000001u

#define IPSEC_SA_INBOUND               0x00000040u
#define IPSEC_SA_OUTBOUND              0x00000080u

#define IPSEC_MAX_MM_OFFERS            20u
#define IPSEC_MAX_QM_OFFERS            50u
#define QM_MAX_ALGOS                   2u

#define DH_GROUP_1                     0x00000001u
#define DH_GROUP_2                     0x00000002u

#define PFS_GROUP_NONE                 0x00000000u
#define PFS_GROUP_1                    0x00000001u
#define PFS_GROUP_2                    0x00000002u
#define PFS_GROUP_MM                   0x10000000u

#define DEFAULT_MM_KEY_EXPIRATION_TIME (480u * 60u)
#define DEFAULT_QM_KEY_EXPIRATION_TIME (60u * 60u)
#define DEFAULT_QM_KEY_EXPIRATION_KB   (100u * 1000u)

/* ADDR_TYPE (winipsec.h) */
#define IP_ADDR_UNIQUE                 1u
#define IP_ADDR_SUBNET                 2u
#define IP_ADDR_INTERFACE              3u

/* PROTOCOL_TYPE (winipsec.h) */
#define PROTOCOL_UNIQUE                1u

/* PORT_TYPE (winipsec.h) */
#define PORT_UNIQUE                    1u

/* IF_TYPE (winipsec.h) */
#define INTERFACE_TYPE_ALL             1u
#define INTERFACE_TYPE_LAN             2u
#define INTERFACE_TYPE_DIALUP          3u
#define INTERFACE_TYPE_MAX             4u

/* FILTER_FLAG (winipsec.h) */
#define PASS_THRU                      1u
#define BLOCKING                       2u
#define NEGOTIATE_SECURITY             3u
#define FILTER_FLAG_MAX                4u

/* IPSEC_DOI_ESP_ALGO (winipsec.h) */
#define IPSEC_DOI_ESP_NONE             0u
#define IPSEC_DOI_ESP_DES              1u
#define IPSEC_DOI_ESP_3_DES            3u
#define IPSEC_DOI_ESP_MAX              4u

/* IPSEC_DOI_AH_ALGO (winipsec.h) */
#define IPSEC_DOI_AH_NONE              0u
#define IPSEC_DOI_AH_MD5               1u
#define IPSEC_DOI_AH_SHA1              2u
#define IPSEC_DOI_AH_MAX               3u

/* IPSEC_OPERATION (winipsec.h) */
#define OP_NONE                        0u
#define OP_AUTHENTICATION              1u
#define OP_ENCRYPTION                  2u
#define OP_COMPRESSION                 3u
#define OP_SA_DELETE                   4u

/* HMAC_AH_ALGO (winipsec.h) */
#define HMAC_AH_NONE                   0u
#define HMAC_AH_MD5                    1u
#define HMAC_AH_SHA1                   2u
#define HMAC_AH_MAX                    3u

/* MM_AUTH_ENUM (winipsec.h) */
#define IKE_PRESHARED_KEY              1u
#define IKE_DSS_SIGNATURE              2u
#define IKE_RSA_SIGNATURE              3u
#define IKE_RSA_ENCRYPTION             4u
#define IKE_SSPI                       5u

/* QM_FILTER_TYPE (winipsec.h) */
#define QM_TRANSPORT_FILTER            1u
#define QM_TUNNEL_FILTER               2u

/* ------------------------------------------------------------------ */
/* Fixed-width wasm32 layouts mirroring winipsec.h structures         */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t d[4];
} IPSEC_GUID;

typedef struct {
    uint32_t lo;
    uint32_t hi;
} IPSEC_COOKIE;

typedef struct {
    IPSEC_COOKIE Initiator;
    IPSEC_COOKIE Responder;
} IPSEC_COOKIE_PAIR;

typedef struct {
    uint32_t dwSize;
    uint32_t pBlob;
} IPSEC_BYTE_BLOB_W;

typedef struct {
    uint32_t AddrType;
    uint32_t uIpAddr;
    uint32_t uSubNetMask;
    IPSEC_GUID gInterfaceID;
} IPSEC_ADDR_W;

typedef struct {
    uint32_t ProtocolType;
    uint32_t dwProtocol;
} IPSEC_PROTOCOL_W;

typedef struct {
    uint32_t PortType;
    uint32_t wPort;
} IPSEC_PORT_W;

typedef struct {
    uint32_t uKeyExpirationTime;
    uint32_t uKeyExpirationKBytes;
} IPSEC_KEY_LIFETIME_W;

typedef struct {
    uint32_t uAlgoIdentifier;
    uint32_t uAlgoKeyLen;
    uint32_t uAlgoRounds;
} IPSEC_MM_ALGO_W;

typedef struct {
    IPSEC_KEY_LIFETIME_W Lifetime;
    uint32_t dwFlags;
    uint32_t dwQuickModeLimit;
    uint32_t dwDHGroup;
    IPSEC_MM_ALGO_W EncryptionAlgorithm;
    IPSEC_MM_ALGO_W HashingAlgorithm;
} IPSEC_MM_OFFER_W;

typedef struct {
    IPSEC_GUID gPolicyID;
    uint32_t pszPolicyName; /* pointer to UTF-16LE NUL-terminated string */
    uint32_t dwFlags;
    uint32_t uSoftSAExpirationTime;
    uint32_t dwOfferCount;
    uint32_t pOffers;       /* pointer to IPSEC_MM_OFFER_W[] */
} IPSEC_MM_POLICY_W;

typedef struct {
    uint32_t AuthMethod;
    uint32_t dwAuthInfoSize;
    uint32_t pAuthInfo;
} IPSEC_MM_AUTH_INFO_W;

typedef struct {
    IPSEC_GUID gMMAuthID;
    uint32_t dwFlags;
    uint32_t dwNumAuthInfos;
    uint32_t pAuthenticationInfo; /* pointer to IPSEC_MM_AUTH_INFO_W[] */
} IPSEC_MM_AUTH_METHODS_W;

typedef struct {
    uint32_t Operation;
    uint32_t uAlgoIdentifier;
    uint32_t uSecAlgoIdentifier;
    uint32_t uAlgoKeyLen;
    uint32_t uSecAlgoKeyLen;
    uint32_t uAlgoRounds;
    uint32_t MySpi;
    uint32_t PeerSpi;
} IPSEC_QM_ALGO_W;

typedef struct {
    IPSEC_KEY_LIFETIME_W Lifetime;
    uint32_t dwFlags;
    uint32_t bPFSRequired;
    uint32_t dwPFSGroup;
    uint32_t dwNumAlgos;
    IPSEC_QM_ALGO_W Algos[QM_MAX_ALGOS];
} IPSEC_QM_OFFER_W;

typedef struct {
    IPSEC_GUID gPolicyID;
    uint32_t pszPolicyName;
    uint32_t dwFlags;
    uint32_t dwOfferCount;
    uint32_t pOffers;       /* pointer to IPSEC_QM_OFFER_W[] */
} IPSEC_QM_POLICY_W;

typedef struct {
    IPSEC_GUID gFilterID;
    uint32_t pszFilterName;
    uint32_t InterfaceType;
    uint32_t bCreateMirror;
    uint32_t dwFlags;
    IPSEC_ADDR_W SrcAddr;
    IPSEC_ADDR_W DesAddr;
    uint32_t dwDirection;
    uint32_t dwWeight;
    IPSEC_GUID gMMAuthID;
    IPSEC_GUID gPolicyID;
} IPSEC_MM_FILTER_W;

typedef struct {
    IPSEC_GUID gFilterID;
    uint32_t pszFilterName;
    uint32_t InterfaceType;
    uint32_t bCreateMirror;
    uint32_t dwFlags;
    IPSEC_ADDR_W SrcAddr;
    IPSEC_ADDR_W DesAddr;
    IPSEC_PROTOCOL_W Protocol;
    IPSEC_PORT_W SrcPort;
    IPSEC_PORT_W DesPort;
    uint32_t InboundFilterFlag;
    uint32_t OutboundFilterFlag;
    uint32_t dwDirection;
    uint32_t dwWeight;
    IPSEC_GUID gPolicyID;
} IPSEC_TRANSPORT_FILTER_W;

typedef struct {
    IPSEC_GUID gFilterID;
    uint32_t pszFilterName;
    uint32_t InterfaceType;
    uint32_t bCreateMirror;
    uint32_t dwFlags;
    IPSEC_ADDR_W SrcAddr;
    IPSEC_ADDR_W DesAddr;
    IPSEC_PROTOCOL_W Protocol;
    IPSEC_PORT_W SrcPort;
    IPSEC_PORT_W DesPort;
    IPSEC_ADDR_W SrcTunnelAddr;
    IPSEC_ADDR_W DesTunnelAddr;
    uint32_t InboundFilterFlag;
    uint32_t OutboundFilterFlag;
    uint32_t dwDirection;
    uint32_t dwWeight;
    IPSEC_GUID gPolicyID;
} IPSEC_TUNNEL_FILTER_W;

typedef struct {
    uint32_t QMFilterType;
    IPSEC_ADDR_W SrcAddr;
    IPSEC_ADDR_W DesAddr;
    IPSEC_ADDR_W MyTunnelEndpt;
    IPSEC_ADDR_W PeerTunnelEndpt;
    IPSEC_PROTOCOL_W Protocol;
    IPSEC_PORT_W SrcPort;
    IPSEC_PORT_W DesPort;
} IPSEC_QM_FILTER_W;

typedef struct {
    IPSEC_QM_FILTER_W IpsecQMFilter;
    IPSEC_COOKIE_PAIR MMSpi;
    IPSEC_GUID gQMPolicyID;
    IPSEC_QM_OFFER_W SelectedQMOffer;
} IPSEC_QM_SA_W;

typedef struct {
    IPSEC_GUID gMMPolicyID;
    IPSEC_COOKIE_PAIR MMSpi;
    IPSEC_ADDR_W Me;
    IPSEC_ADDR_W Peer;
    IPSEC_MM_OFFER_W SelectedMMOffer;
    IPSEC_BYTE_BLOB_W MyId;
    IPSEC_BYTE_BLOB_W PeerId;
    IPSEC_BYTE_BLOB_W MyCertificateChain;
    IPSEC_BYTE_BLOB_W PeerCertificateChain;
} IPSEC_MM_SA_W;

/* Container headers used by ikeutils.c */
typedef struct {
    uint32_t dwNumFilters;
    uint32_t pQMFilters;
} IPSEC_QM_FILTER_CONTAINER_W;

typedef struct {
    uint32_t dwNumPolicies;
    uint32_t pPolicies;
} IPSEC_QM_POLICY_CONTAINER_W;

typedef struct {
    uint32_t dwNumMMSAs;
    uint32_t pMMSAs;
} IPSEC_MM_SA_CONTAINER_W;

typedef struct {
    uint32_t dwNumQMSAs;
    uint32_t pQMSAs;
} IPSEC_QM_SA_CONTAINER_W;

/* ------------------------------------------------------------------ */
/* Static scratch buffers for JS callers                              */
/* ------------------------------------------------------------------ */

#define IPSEC_WORK_BUF_SIZE 2048u

static uint8_t g_buf_a[IPSEC_WORK_BUF_SIZE];
static uint8_t g_buf_b[IPSEC_WORK_BUF_SIZE];

WASM_EXPORT uint32_t ipsec_get_buf_a(void) {
    return (uint32_t)(uintptr_t)g_buf_a;
}

WASM_EXPORT uint32_t ipsec_get_buf_b(void) {
    return (uint32_t)(uintptr_t)g_buf_b;
}

WASM_EXPORT uint32_t ipsec_get_buf_size(void) {
    return IPSEC_WORK_BUF_SIZE;
}

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (no libc imports)                        */
/* ------------------------------------------------------------------ */

static uint32_t ipsec_memcmp_local(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        if (a[i] != b[i]) {
            return (uint32_t)(a[i] < b[i] ? 0xFFFFFFFFu : 1u);
        }
    }
    return 0u;
}

static uint32_t ipsec_wstr_nonempty(uint32_t ptr) {
    const uint16_t *w;
    if (ptr == 0u) {
        return FALSE;
    }
    w = (const uint16_t *)(uintptr_t)ptr;
    return w[0] != 0u ? TRUE : FALSE;
}

WASM_EXPORT uint32_t ipsec_ntohl(uint32_t net) {
    return ((net & 0x000000FFu) << 24) |
           ((net & 0x0000FF00u) << 8)  |
           ((net & 0x00FF0000u) >> 8)  |
           ((net & 0xFF000000u) >> 24);
}

/* ------------------------------------------------------------------ */
/* net/ipsec/ipsecshr/template.c                                      */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipsec_is_all_zero(uint32_t ptr, uint32_t dwSize) {
    const uint8_t *c = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i;
    for (i = 0u; i < dwSize; i++) {
        if (c[i] != 0u) {
            return FALSE;
        }
    }
    return TRUE;
}

static uint32_t cmp_blob_internal(const IPSEC_BYTE_BLOB_W *c1, const IPSEC_BYTE_BLOB_W *c2) {
    const uint8_t *b1;
    const uint8_t *b2;
    if (c1->dwSize == 0u) {
        return TRUE;
    }
    if (c1->dwSize != c2->dwSize) {
        return FALSE;
    }
    if (c1->pBlob == 0u || c2->pBlob == 0u) {
        return FALSE;
    }
    b1 = (const uint8_t *)(uintptr_t)c1->pBlob;
    b2 = (const uint8_t *)(uintptr_t)c2->pBlob;
    return ipsec_memcmp_local(b1, b2, c1->dwSize) == 0u ? TRUE : FALSE;
}

WASM_EXPORT uint32_t ipsec_cmp_blob(uint32_t c1_ptr, uint32_t c2_ptr) {
    return cmp_blob_internal(
        (const IPSEC_BYTE_BLOB_W *)(uintptr_t)c1_ptr,
        (const IPSEC_BYTE_BLOB_W *)(uintptr_t)c2_ptr
    );
}

static uint32_t cmp_data_internal(const uint8_t *c1, const uint8_t *c2, uint32_t size) {
    if (!ipsec_is_all_zero((uint32_t)(uintptr_t)c1, size) &&
        ipsec_memcmp_local(c1, c2, size) != 0u) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT uint32_t ipsec_cmp_data(uint32_t c1_ptr, uint32_t c2_ptr, uint32_t size) {
    return cmp_data_internal(
        (const uint8_t *)(uintptr_t)c1_ptr,
        (const uint8_t *)(uintptr_t)c2_ptr,
        size
    );
}

static uint32_t cmp_type_struct_internal(
    const uint8_t *tmpl,
    const uint8_t *comp,
    uint32_t dwTypeSize,
    uint32_t dwStructSize
) {
    if (dwTypeSize > dwStructSize) {
        return FALSE;
    }
    if (ipsec_is_all_zero((uint32_t)(uintptr_t)tmpl, dwStructSize)) {
        return TRUE;
    }
    if (ipsec_is_all_zero((uint32_t)(uintptr_t)tmpl, dwTypeSize)) {
        return ipsec_memcmp_local(
            tmpl + dwTypeSize,
            comp + dwTypeSize,
            dwStructSize - dwTypeSize
        ) == 0u ? TRUE : FALSE;
    }
    if (ipsec_memcmp_local(tmpl, comp, dwTypeSize) != 0u) {
        return FALSE;
    }
    if (ipsec_is_all_zero((uint32_t)(uintptr_t)(tmpl + dwTypeSize), dwStructSize - dwTypeSize)) {
        return TRUE;
    }
    return ipsec_memcmp_local(
        tmpl + dwTypeSize,
        comp + dwTypeSize,
        dwStructSize - dwTypeSize
    ) == 0u ? TRUE : FALSE;
}

WASM_EXPORT uint32_t ipsec_cmp_type_struct(
    uint32_t tmpl_ptr,
    uint32_t comp_ptr,
    uint32_t dwTypeSize,
    uint32_t dwStructSize
) {
    return cmp_type_struct_internal(
        (const uint8_t *)(uintptr_t)tmpl_ptr,
        (const uint8_t *)(uintptr_t)comp_ptr,
        dwTypeSize,
        dwStructSize
    );
}

static uint32_t cmp_addr_internal(const IPSEC_ADDR_W *tmpl, const IPSEC_ADDR_W *a2) {
    if (tmpl->AddrType == IP_ADDR_UNIQUE && tmpl->uIpAddr != 0u) {
        if (tmpl->uIpAddr != a2->uIpAddr) {
            return FALSE;
        }
        if (a2->AddrType != IP_ADDR_UNIQUE) {
            return FALSE;
        }
    }

    if (tmpl->AddrType == IP_ADDR_SUBNET && tmpl->uIpAddr != 0u) {
        if ((tmpl->uIpAddr & tmpl->uSubNetMask) != (a2->uIpAddr & tmpl->uSubNetMask)) {
            return FALSE;
        }
        if (a2->AddrType == IP_ADDR_SUBNET &&
            ((tmpl->uSubNetMask & a2->uSubNetMask) != tmpl->uSubNetMask)) {
            return FALSE;
        }
    }

    return TRUE;
}

WASM_EXPORT uint32_t ipsec_cmp_addr(uint32_t tmpl_ptr, uint32_t a2_ptr) {
    return cmp_addr_internal(
        (const IPSEC_ADDR_W *)(uintptr_t)tmpl_ptr,
        (const IPSEC_ADDR_W *)(uintptr_t)a2_ptr
    );
}

static uint32_t cmp_filter_internal(const IPSEC_QM_FILTER_W *tmpl, const IPSEC_QM_FILTER_W *f2) {
    if (!cmp_type_struct_internal(
            (const uint8_t *)&tmpl->Protocol,
            (const uint8_t *)&f2->Protocol,
            (uint32_t)sizeof(uint32_t),
            (uint32_t)sizeof(IPSEC_PROTOCOL_W))) {
        return FALSE;
    }
    if (!cmp_type_struct_internal(
            (const uint8_t *)&tmpl->SrcPort,
            (const uint8_t *)&f2->SrcPort,
            (uint32_t)sizeof(uint32_t),
            (uint32_t)sizeof(IPSEC_PORT_W))) {
        return FALSE;
    }
    if (!cmp_type_struct_internal(
            (const uint8_t *)&tmpl->DesPort,
            (const uint8_t *)&f2->DesPort,
            (uint32_t)sizeof(uint32_t),
            (uint32_t)sizeof(IPSEC_PORT_W))) {
        return FALSE;
    }
    if (tmpl->QMFilterType != 0u && tmpl->QMFilterType != f2->QMFilterType) {
        return FALSE;
    }
    if (!cmp_data_internal(
            (const uint8_t *)&tmpl->MyTunnelEndpt,
            (const uint8_t *)&f2->MyTunnelEndpt,
            (uint32_t)sizeof(IPSEC_ADDR_W))) {
        return FALSE;
    }
    if (!cmp_data_internal(
            (const uint8_t *)&tmpl->PeerTunnelEndpt,
            (const uint8_t *)&f2->PeerTunnelEndpt,
            (uint32_t)sizeof(IPSEC_ADDR_W))) {
        return FALSE;
    }
    if (!cmp_addr_internal(&tmpl->SrcAddr, &f2->SrcAddr)) {
        return FALSE;
    }
    if (!cmp_addr_internal(&tmpl->DesAddr, &f2->DesAddr)) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT uint32_t ipsec_cmp_filter(uint32_t tmpl_ptr, uint32_t f2_ptr) {
    return cmp_filter_internal(
        (const IPSEC_QM_FILTER_W *)(uintptr_t)tmpl_ptr,
        (const IPSEC_QM_FILTER_W *)(uintptr_t)f2_ptr
    );
}

static uint32_t cmp_qm_algo_internal(const IPSEC_QM_ALGO_W *tmpl, const IPSEC_QM_ALGO_W *a2) {
    if (!cmp_data_internal((const uint8_t *)&tmpl->Operation, (const uint8_t *)&a2->Operation, 4u)) {
        return FALSE;
    }
    if (!cmp_data_internal((const uint8_t *)&tmpl->uAlgoIdentifier, (const uint8_t *)&a2->uAlgoIdentifier, 4u)) {
        return FALSE;
    }
    if (!cmp_data_internal((const uint8_t *)&tmpl->uSecAlgoIdentifier, (const uint8_t *)&a2->uSecAlgoIdentifier, 4u)) {
        return FALSE;
    }
    if (!cmp_data_internal((const uint8_t *)&tmpl->MySpi, (const uint8_t *)&a2->MySpi, 4u)) {
        return FALSE;
    }
    if (!cmp_data_internal((const uint8_t *)&tmpl->PeerSpi, (const uint8_t *)&a2->PeerSpi, 4u)) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT uint32_t ipsec_cmp_qm_algo(uint32_t tmpl_ptr, uint32_t a2_ptr) {
    return cmp_qm_algo_internal(
        (const IPSEC_QM_ALGO_W *)(uintptr_t)tmpl_ptr,
        (const IPSEC_QM_ALGO_W *)(uintptr_t)a2_ptr
    );
}

static uint32_t cmp_qm_offer_internal(const IPSEC_QM_OFFER_W *tmpl, const IPSEC_QM_OFFER_W *o2) {
    uint32_t i;
    if (!cmp_data_internal(
            (const uint8_t *)&tmpl->Lifetime,
            (const uint8_t *)&o2->Lifetime,
            (uint32_t)sizeof(IPSEC_KEY_LIFETIME_W))) {
        return FALSE;
    }
    if (tmpl->bPFSRequired != 0u && tmpl->bPFSRequired != o2->bPFSRequired) {
        return FALSE;
    }
    if (tmpl->dwPFSGroup != 0u && tmpl->dwPFSGroup != o2->dwPFSGroup) {
        return FALSE;
    }
    if (tmpl->dwNumAlgos != 0u) {
        if (tmpl->dwNumAlgos != o2->dwNumAlgos || tmpl->dwNumAlgos > QM_MAX_ALGOS) {
            return FALSE;
        }
        for (i = 0u; i < tmpl->dwNumAlgos; i++) {
            if (!cmp_qm_algo_internal(&tmpl->Algos[i], &o2->Algos[i])) {
                return FALSE;
            }
        }
    }
    return TRUE;
}

WASM_EXPORT uint32_t ipsec_cmp_qm_offer(uint32_t tmpl_ptr, uint32_t o2_ptr) {
    return cmp_qm_offer_internal(
        (const IPSEC_QM_OFFER_W *)(uintptr_t)tmpl_ptr,
        (const IPSEC_QM_OFFER_W *)(uintptr_t)o2_ptr
    );
}

WASM_EXPORT uint32_t ipsec_match_qm_sa_template(uint32_t tmpl_ptr, uint32_t cur_ptr) {
    const IPSEC_QM_SA_W *tmpl = (const IPSEC_QM_SA_W *)(uintptr_t)tmpl_ptr;
    const IPSEC_QM_SA_W *cur = (const IPSEC_QM_SA_W *)(uintptr_t)cur_ptr;
    if (tmpl == 0) {
        return TRUE;
    }
    if (cur == 0) {
        return FALSE;
    }
    if (!cmp_filter_internal(&tmpl->IpsecQMFilter, &cur->IpsecQMFilter)) {
        return FALSE;
    }
    if (!cmp_data_internal((const uint8_t *)&tmpl->MMSpi.Initiator, (const uint8_t *)&cur->MMSpi.Initiator, 8u)) {
        return FALSE;
    }
    if (!cmp_data_internal((const uint8_t *)&tmpl->MMSpi.Responder, (const uint8_t *)&cur->MMSpi.Responder, 8u)) {
        return FALSE;
    }
    if (!cmp_data_internal((const uint8_t *)&tmpl->gQMPolicyID, (const uint8_t *)&cur->gQMPolicyID, 16u)) {
        return FALSE;
    }
    if (!cmp_qm_offer_internal(&tmpl->SelectedQMOffer, &cur->SelectedQMOffer)) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT uint32_t ipsec_match_mm_sa_template(uint32_t tmpl_ptr, uint32_t sa_ptr) {
    const IPSEC_MM_SA_W *tmpl = (const IPSEC_MM_SA_W *)(uintptr_t)tmpl_ptr;
    const IPSEC_MM_SA_W *sa = (const IPSEC_MM_SA_W *)(uintptr_t)sa_ptr;
    if (tmpl == 0) {
        return TRUE;
    }
    if (sa == 0) {
        return FALSE;
    }
    if (!cmp_data_internal((const uint8_t *)&tmpl->gMMPolicyID, (const uint8_t *)&sa->gMMPolicyID, 16u)) {
        return FALSE;
    }
    if (!cmp_data_internal((const uint8_t *)&tmpl->MMSpi.Initiator, (const uint8_t *)&sa->MMSpi.Initiator, 8u)) {
        return FALSE;
    }
    if (!cmp_data_internal((const uint8_t *)&tmpl->MMSpi.Responder, (const uint8_t *)&sa->MMSpi.Responder, 8u)) {
        return FALSE;
    }
    if (!cmp_addr_internal(&tmpl->Me, &sa->Me)) {
        return FALSE;
    }
    if (!cmp_addr_internal(&tmpl->Peer, &sa->Peer)) {
        return FALSE;
    }
    if (!cmp_data_internal(
            (const uint8_t *)&tmpl->SelectedMMOffer.EncryptionAlgorithm,
            (const uint8_t *)&sa->SelectedMMOffer.EncryptionAlgorithm,
            (uint32_t)sizeof(IPSEC_MM_ALGO_W))) {
        return FALSE;
    }
    if (!cmp_data_internal(
            (const uint8_t *)&tmpl->SelectedMMOffer.HashingAlgorithm,
            (const uint8_t *)&sa->SelectedMMOffer.HashingAlgorithm,
            (uint32_t)sizeof(IPSEC_MM_ALGO_W))) {
        return FALSE;
    }
    if (!cmp_data_internal(
            (const uint8_t *)&tmpl->SelectedMMOffer.dwDHGroup,
            (const uint8_t *)&sa->SelectedMMOffer.dwDHGroup,
            4u)) {
        return FALSE;
    }
    if (!cmp_data_internal(
            (const uint8_t *)&tmpl->SelectedMMOffer.Lifetime,
            (const uint8_t *)&sa->SelectedMMOffer.Lifetime,
            (uint32_t)sizeof(IPSEC_KEY_LIFETIME_W))) {
        return FALSE;
    }
    if (!cmp_data_internal(
            (const uint8_t *)&tmpl->SelectedMMOffer.dwQuickModeLimit,
            (const uint8_t *)&sa->SelectedMMOffer.dwQuickModeLimit,
            4u)) {
        return FALSE;
    }
    if (!cmp_blob_internal(&tmpl->MyId, &sa->MyId)) {
        return FALSE;
    }
    if (!cmp_blob_internal(&tmpl->PeerId, &sa->PeerId)) {
        return FALSE;
    }
    if (!cmp_blob_internal(&tmpl->MyCertificateChain, &sa->MyCertificateChain)) {
        return FALSE;
    }
    if (!cmp_blob_internal(&tmpl->PeerCertificateChain, &sa->PeerCertificateChain)) {
        return FALSE;
    }
    return TRUE;
}

/* ------------------------------------------------------------------ */
/* net/ipsec/ipsecshr/utils.c - address, mask, subnet helpers         */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipsec_is_valid_ip_mask(uint32_t uMask) {
    uint32_t uTestMask;
    for (uTestMask = 0xFFFFFFFFu; uTestMask != 0u; uTestMask <<= 1) {
        if (uTestMask == uMask) {
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT uint32_t ipsec_is_valid_ip_address(
    uint32_t uIpAddr,
    uint32_t bAcceptMe,
    uint32_t bIsDesAddr
) {
    uint32_t uHostMask = IN_CLASSA_HOST;

    if (bAcceptMe && uIpAddr == IP_ADDRESS_ME) {
        return TRUE;
    }

    if (IN_CLASSD(uIpAddr)) {
        return bIsDesAddr ? TRUE : FALSE;
    }

    if (IN_CLASSE(uIpAddr)) {
        return FALSE;
    }

    if ((IN_CLASSA_NET & uIpAddr) == 0u) {
        return FALSE;
    }

    if (IN_CLASSA(uIpAddr)) {
        uHostMask = IN_CLASSA_HOST;
    } else if (IN_CLASSB(uIpAddr)) {
        uHostMask = IN_CLASSB_HOST;
    } else if (IN_CLASSC(uIpAddr)) {
        uHostMask = IN_CLASSC_HOST;
    }

    return (uHostMask & uIpAddr) != 0u ? TRUE : FALSE;
}

WASM_EXPORT uint32_t ipsec_is_valid_subnet(
    uint32_t uIpAddr,
    uint32_t uMask,
    uint32_t bIsDesAddr
) {
    uint32_t uHostMask;

    if (IN_CLASSD(uIpAddr)) {
        if (!bIsDesAddr) {
            return FALSE;
        }
    }

    if (IN_CLASSE(uIpAddr)) {
        return FALSE;
    }

    if ((IN_CLASSA_NET & uIpAddr) == 0u) {
        return FALSE;
    }

    if (!ipsec_is_valid_ip_mask(uMask)) {
        return FALSE;
    }

    uHostMask = 0xFFFFFFFFu ^ uMask;

    if (IN_CLASSA(uIpAddr)) {
        if (IN_CLASSA_NET > uMask) {
            return FALSE;
        }
    } else if (IN_CLASSB(uIpAddr)) {
        if (IN_CLASSB_NET > uMask) {
            return FALSE;
        }
    } else if (IN_CLASSC(uIpAddr)) {
        /* Matches NT 5.1 utils.c:653 literally (supernetted Class C returns TRUE). */
        if (IN_CLASSC_NET > uMask) {
            return TRUE;
        }
    }

    if ((uHostMask & uIpAddr) == 0u &&
        (uMask & uIpAddr) != 0u &&
        (IN_CLASSA_NET & uIpAddr) != 0u) {
        return TRUE;
    }

    return FALSE;
}

WASM_EXPORT uint32_t ipsec_verify_subnet_address(
    uint32_t uSubNetAddr,
    uint32_t uSubNetMask,
    uint32_t bIsDesAddr
) {
    if (uSubNetAddr == SUBNET_ADDRESS_ANY) {
        if (uSubNetMask != SUBNET_MASK_ANY) {
            return ERROR_INVALID_PARAMETER;
        }
        return ERROR_SUCCESS;
    }
    if (!ipsec_is_valid_subnet(uSubNetAddr, uSubNetMask, bIsDesAddr)) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_verify_address(
    uint32_t addrType,
    uint32_t uIpAddrNet,
    uint32_t uSubNetMaskNet,
    uint32_t bAcceptMe,
    uint32_t bIsDesAddr
) {
    switch (addrType) {
    case IP_ADDR_UNIQUE:
        if (!ipsec_is_valid_ip_address(ipsec_ntohl(uIpAddrNet), bAcceptMe, bIsDesAddr)) {
            return ERROR_INVALID_PARAMETER;
        }
        return ERROR_SUCCESS;

    case IP_ADDR_SUBNET:
        return ipsec_verify_subnet_address(
            ipsec_ntohl(uIpAddrNet),
            ipsec_ntohl(uSubNetMaskNet),
            bIsDesAddr
        );

    case IP_ADDR_INTERFACE:
        if (uIpAddrNet != 0u) {
            return ERROR_INVALID_PARAMETER;
        }
        return ERROR_SUCCESS;

    default:
        return ERROR_INVALID_PARAMETER;
    }
}

static uint32_t verify_addr_struct(
    const IPSEC_ADDR_W *addr,
    uint32_t bAcceptMe,
    uint32_t bIsDesAddr
) {
    return ipsec_verify_address(
        addr->AddrType,
        addr->uIpAddr,
        addr->uSubNetMask,
        bAcceptMe,
        bIsDesAddr
    );
}

WASM_EXPORT uint32_t ipsec_addresses_conflict(
    uint32_t srcType,
    uint32_t srcIp,
    uint32_t desType,
    uint32_t desIp
) {
    if (srcType == IP_ADDR_UNIQUE && desType == IP_ADDR_UNIQUE) {
        if (srcIp == desIp) {
            return TRUE;
        }
    }
    if (srcType == IP_ADDR_INTERFACE && desType == IP_ADDR_INTERFACE) {
        return TRUE;
    }
    return FALSE;
}

static uint32_t addresses_conflict_struct(const IPSEC_ADDR_W *src, const IPSEC_ADDR_W *des) {
    return ipsec_addresses_conflict(src->AddrType, src->uIpAddr, des->AddrType, des->uIpAddr);
}

WASM_EXPORT uint32_t ipsec_apply_multicast_filter_validation(
    uint32_t addrType,
    uint32_t uIpAddrNet,
    uint32_t bCreateMirror
) {
    if ((addrType == IP_ADDR_UNIQUE || addrType == IP_ADDR_SUBNET) &&
        IN_CLASSD(ipsec_ntohl(uIpAddrNet)) &&
        bCreateMirror != 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_verify_protocol(uint32_t protocolType, uint32_t dwProtocol) {
    switch (protocolType) {
    case PROTOCOL_UNIQUE:
        if (dwProtocol > 255u) {
            return ERROR_INVALID_PARAMETER;
        }
        return ERROR_SUCCESS;
    default:
        return ERROR_INVALID_PARAMETER;
    }
}

WASM_EXPORT uint32_t ipsec_verify_port_for_protocol(
    uint32_t portType,
    uint32_t wPort,
    uint32_t protocolType,
    uint32_t dwProtocol
) {
    switch (portType) {
    case PORT_UNIQUE:
        /* Note: WORD in NT 5.1 is unsigned 16-bit (0..65535). */
        if (wPort > 0xFFFFu) {
            return ERROR_INVALID_PARAMETER;
        }
        switch (protocolType) {
        case PROTOCOL_UNIQUE:
            if (dwProtocol != IPPROTO_TCP && dwProtocol != IPPROTO_UDP) {
                if (wPort != 0u) {
                    return ERROR_INVALID_PARAMETER;
                }
            }
            return ERROR_SUCCESS;
        default:
            return ERROR_INVALID_PARAMETER;
        }
    default:
        return ERROR_INVALID_PARAMETER;
    }
}

/* ------------------------------------------------------------------ */
/* net/ipsec/ipsecshr/utils.c - MM/QM policy, offer, auth validation  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipsec_validate_mm_offer_raw(
    uint32_t dwDHGroup,
    uint32_t encAlgoId,
    uint32_t hashAlgoId
) {
    if (dwDHGroup != DH_GROUP_1 && dwDHGroup != DH_GROUP_2) {
        return ERROR_INVALID_PARAMETER;
    }
    if (encAlgoId >= IPSEC_DOI_ESP_MAX) {
        return ERROR_INVALID_PARAMETER;
    }
    if (hashAlgoId >= IPSEC_DOI_AH_MAX) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_mm_offers(uint32_t dwOfferCount, uint32_t pOffers_ptr) {
    const IPSEC_MM_OFFER_W *offers = (const IPSEC_MM_OFFER_W *)(uintptr_t)pOffers_ptr;
    uint32_t i;

    if (dwOfferCount == 0u || offers == 0 || dwOfferCount > IPSEC_MAX_MM_OFFERS) {
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < dwOfferCount; i++) {
        uint32_t err = ipsec_validate_mm_offer_raw(
            offers[i].dwDHGroup,
            offers[i].EncryptionAlgorithm.uAlgoIdentifier,
            offers[i].HashingAlgorithm.uAlgoIdentifier
        );
        if (err != ERROR_SUCCESS) {
            return err;
        }
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_mm_policy(uint32_t pPolicy_ptr) {
    const IPSEC_MM_POLICY_W *pol = (const IPSEC_MM_POLICY_W *)(uintptr_t)pPolicy_ptr;
    if (pol == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!ipsec_wstr_nonempty(pol->pszPolicyName)) {
        return ERROR_INVALID_PARAMETER;
    }
    return ipsec_validate_mm_offers(pol->dwOfferCount, pol->pOffers);
}

WASM_EXPORT uint32_t ipsec_validate_mm_auth_methods(uint32_t pAuth_ptr) {
    const IPSEC_MM_AUTH_METHODS_W *auth = (const IPSEC_MM_AUTH_METHODS_W *)(uintptr_t)pAuth_ptr;
    const IPSEC_MM_AUTH_INFO_W *infos;
    uint32_t i;
    uint32_t bSSPI = FALSE;
    uint32_t bPresharedKey = FALSE;

    if (auth == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    if (auth->dwNumAuthInfos == 0u || auth->pAuthenticationInfo == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    infos = (const IPSEC_MM_AUTH_INFO_W *)(uintptr_t)auth->pAuthenticationInfo;
    for (i = 0u; i < auth->dwNumAuthInfos; i++) {
        uint32_t method = infos[i].AuthMethod;
        if (method != IKE_PRESHARED_KEY &&
            method != IKE_RSA_SIGNATURE &&
            method != IKE_SSPI) {
            return ERROR_INVALID_PARAMETER;
        }
        if (method != IKE_SSPI) {
            if (infos[i].dwAuthInfoSize == 0u || infos[i].pAuthInfo == 0u) {
                return ERROR_INVALID_PARAMETER;
            }
        }
        if (method == IKE_SSPI) {
            if (bSSPI) {
                return ERROR_INVALID_PARAMETER;
            }
            bSSPI = TRUE;
        }
        if (method == IKE_PRESHARED_KEY) {
            if (bPresharedKey) {
                return ERROR_INVALID_PARAMETER;
            }
            bPresharedKey = TRUE;
        }
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_qm_algo_raw(
    uint32_t operation,
    uint32_t uAlgoIdentifier,
    uint32_t uSecAlgoIdentifier
) {
    switch (operation) {
    case OP_AUTHENTICATION:
        if (uAlgoIdentifier == IPSEC_DOI_AH_NONE || uAlgoIdentifier >= IPSEC_DOI_AH_MAX) {
            return ERROR_INVALID_PARAMETER;
        }
        if (uSecAlgoIdentifier != HMAC_AH_NONE) {
            return ERROR_INVALID_PARAMETER;
        }
        return ERROR_SUCCESS;

    case OP_ENCRYPTION:
        if (uAlgoIdentifier >= IPSEC_DOI_ESP_MAX) {
            return ERROR_INVALID_PARAMETER;
        }
        if (uSecAlgoIdentifier >= HMAC_AH_MAX) {
            return ERROR_INVALID_PARAMETER;
        }
        if (uAlgoIdentifier == IPSEC_DOI_ESP_NONE && uSecAlgoIdentifier == HMAC_AH_NONE) {
            return ERROR_INVALID_PARAMETER;
        }
        return ERROR_SUCCESS;

    case OP_NONE:
    case OP_COMPRESSION:
    default:
        return ERROR_INVALID_PARAMETER;
    }
}

WASM_EXPORT uint32_t ipsec_validate_qm_offers(uint32_t dwOfferCount, uint32_t pOffers_ptr) {
    const IPSEC_QM_OFFER_W *offers = (const IPSEC_QM_OFFER_W *)(uintptr_t)pOffers_ptr;
    uint32_t dwQMGroup = PFS_GROUP_NONE;
    uint32_t i;
    uint32_t j;

    if (dwOfferCount == 0u || offers == 0 || dwOfferCount > IPSEC_MAX_QM_OFFERS) {
        return ERROR_INVALID_PARAMETER;
    }

    if (offers[0].bPFSRequired) {
        if (offers[0].dwPFSGroup != PFS_GROUP_1 &&
            offers[0].dwPFSGroup != PFS_GROUP_2 &&
            offers[0].dwPFSGroup != PFS_GROUP_MM) {
            return ERROR_INVALID_PARAMETER;
        }
        dwQMGroup = offers[0].dwPFSGroup;
    } else {
        if (offers[0].dwPFSGroup != PFS_GROUP_NONE) {
            return ERROR_INVALID_PARAMETER;
        }
    }

    for (i = 0u; i < dwOfferCount; i++) {
        uint32_t bAH = FALSE;
        uint32_t bESP = FALSE;

        if (dwQMGroup != PFS_GROUP_NONE) {
            if (!offers[i].bPFSRequired || offers[i].dwPFSGroup != dwQMGroup) {
                return ERROR_INVALID_PARAMETER;
            }
        } else {
            if (offers[i].bPFSRequired || offers[i].dwPFSGroup != PFS_GROUP_NONE) {
                return ERROR_INVALID_PARAMETER;
            }
        }

        if (offers[i].dwNumAlgos == 0u || offers[i].dwNumAlgos > QM_MAX_ALGOS) {
            return ERROR_INVALID_PARAMETER;
        }

        for (j = 0u; j < offers[i].dwNumAlgos; j++) {
            const IPSEC_QM_ALGO_W *algo = &offers[i].Algos[j];
            uint32_t err;

            if (algo->Operation == OP_AUTHENTICATION) {
                if (bAH) {
                    return ERROR_INVALID_PARAMETER;
                }
                bAH = TRUE;
            } else if (algo->Operation == OP_ENCRYPTION) {
                if (bESP) {
                    return ERROR_INVALID_PARAMETER;
                }
                bESP = TRUE;
            }

            err = ipsec_validate_qm_algo_raw(
                algo->Operation,
                algo->uAlgoIdentifier,
                algo->uSecAlgoIdentifier
            );
            if (err != ERROR_SUCCESS) {
                return err;
            }
        }
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_qm_policy(uint32_t pPolicy_ptr) {
    const IPSEC_QM_POLICY_W *pol = (const IPSEC_QM_POLICY_W *)(uintptr_t)pPolicy_ptr;
    if (pol == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!ipsec_wstr_nonempty(pol->pszPolicyName)) {
        return ERROR_INVALID_PARAMETER;
    }
    return ipsec_validate_qm_offers(pol->dwOfferCount, pol->pOffers);
}

/* ------------------------------------------------------------------ */
/* net/ipsec/ipsecshr/utils.c - MM, Transport, Tunnel, QM filters     */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipsec_validate_mm_filter(uint32_t pFilter_ptr) {
    const IPSEC_MM_FILTER_W *f = (const IPSEC_MM_FILTER_W *)(uintptr_t)pFilter_ptr;
    uint32_t err;

    if (f == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    err = verify_addr_struct(&f->SrcAddr, TRUE, FALSE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = verify_addr_struct(&f->DesAddr, TRUE, TRUE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (addresses_conflict_struct(&f->SrcAddr, &f->DesAddr)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!ipsec_wstr_nonempty(f->pszFilterName)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (f->InterfaceType >= INTERFACE_TYPE_MAX) {
        return ERROR_INVALID_PARAMETER;
    }
    if (f->dwFlags != 0u &&
        (f->dwFlags & IPSEC_MM_POLICY_DEFAULT_POLICY) == 0u &&
        (f->dwFlags & IPSEC_MM_AUTH_DEFAULT_AUTH) == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ipsec_apply_multicast_filter_validation(
        f->DesAddr.AddrType,
        f->DesAddr.uIpAddr,
        f->bCreateMirror
    );
}

WASM_EXPORT uint32_t ipsec_validate_mm_filter_template(uint32_t pFilter_ptr) {
    const IPSEC_MM_FILTER_W *f = (const IPSEC_MM_FILTER_W *)(uintptr_t)pFilter_ptr;
    uint32_t err;

    if (f == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    err = verify_addr_struct(&f->SrcAddr, TRUE, FALSE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = verify_addr_struct(&f->DesAddr, TRUE, TRUE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (addresses_conflict_struct(&f->SrcAddr, &f->DesAddr)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (f->dwDirection != 0u &&
        f->dwDirection != FILTER_DIRECTION_INBOUND &&
        f->dwDirection != FILTER_DIRECTION_OUTBOUND) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_transport_filter(uint32_t pFilter_ptr) {
    const IPSEC_TRANSPORT_FILTER_W *f = (const IPSEC_TRANSPORT_FILTER_W *)(uintptr_t)pFilter_ptr;
    uint32_t err;

    if (f == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    err = verify_addr_struct(&f->SrcAddr, TRUE, FALSE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = verify_addr_struct(&f->DesAddr, TRUE, TRUE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (addresses_conflict_struct(&f->SrcAddr, &f->DesAddr)) {
        return ERROR_INVALID_PARAMETER;
    }
    err = ipsec_verify_protocol(f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_port_for_protocol(f->SrcPort.PortType, f->SrcPort.wPort, f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_port_for_protocol(f->DesPort.PortType, f->DesPort.wPort, f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (!ipsec_wstr_nonempty(f->pszFilterName)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (f->InterfaceType >= INTERFACE_TYPE_MAX) {
        return ERROR_INVALID_PARAMETER;
    }
    if (f->InboundFilterFlag >= FILTER_FLAG_MAX || f->OutboundFilterFlag >= FILTER_FLAG_MAX) {
        return ERROR_INVALID_PARAMETER;
    }
    if (f->dwFlags != 0u && (f->dwFlags & IPSEC_QM_POLICY_DEFAULT_POLICY) == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ipsec_apply_multicast_filter_validation(
        f->DesAddr.AddrType,
        f->DesAddr.uIpAddr,
        f->bCreateMirror
    );
}

WASM_EXPORT uint32_t ipsec_validate_tx_filter_template(uint32_t pFilter_ptr) {
    const IPSEC_TRANSPORT_FILTER_W *f = (const IPSEC_TRANSPORT_FILTER_W *)(uintptr_t)pFilter_ptr;
    uint32_t err;

    if (f == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    err = verify_addr_struct(&f->SrcAddr, TRUE, FALSE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = verify_addr_struct(&f->DesAddr, TRUE, TRUE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (addresses_conflict_struct(&f->SrcAddr, &f->DesAddr)) {
        return ERROR_INVALID_PARAMETER;
    }
    err = ipsec_verify_protocol(f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_port_for_protocol(f->SrcPort.PortType, f->SrcPort.wPort, f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_port_for_protocol(f->DesPort.PortType, f->DesPort.wPort, f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (f->dwDirection != 0u &&
        f->dwDirection != FILTER_DIRECTION_INBOUND &&
        f->dwDirection != FILTER_DIRECTION_OUTBOUND) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_tunnel_filter(uint32_t pFilter_ptr) {
    const IPSEC_TUNNEL_FILTER_W *f = (const IPSEC_TUNNEL_FILTER_W *)(uintptr_t)pFilter_ptr;
    uint32_t err;

    if (f == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    err = verify_addr_struct(&f->SrcAddr, TRUE, FALSE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = verify_addr_struct(&f->DesAddr, TRUE, TRUE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (addresses_conflict_struct(&f->SrcAddr, &f->DesAddr)) {
        return ERROR_INVALID_PARAMETER;
    }
    err = verify_addr_struct(&f->DesTunnelAddr, TRUE, FALSE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_protocol(f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_port_for_protocol(f->SrcPort.PortType, f->SrcPort.wPort, f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_port_for_protocol(f->DesPort.PortType, f->DesPort.wPort, f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (!ipsec_wstr_nonempty(f->pszFilterName)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (f->InterfaceType >= INTERFACE_TYPE_MAX) {
        return ERROR_INVALID_PARAMETER;
    }
    if (f->bCreateMirror != 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (f->InboundFilterFlag >= FILTER_FLAG_MAX || f->OutboundFilterFlag >= FILTER_FLAG_MAX) {
        return ERROR_INVALID_PARAMETER;
    }
    if (f->dwFlags != 0u && (f->dwFlags & IPSEC_QM_POLICY_DEFAULT_POLICY) == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_tn_filter_template(uint32_t pFilter_ptr) {
    const IPSEC_TUNNEL_FILTER_W *f = (const IPSEC_TUNNEL_FILTER_W *)(uintptr_t)pFilter_ptr;
    uint32_t err;

    if (f == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    err = verify_addr_struct(&f->SrcAddr, TRUE, FALSE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = verify_addr_struct(&f->DesAddr, TRUE, TRUE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (addresses_conflict_struct(&f->SrcAddr, &f->DesAddr)) {
        return ERROR_INVALID_PARAMETER;
    }
    err = verify_addr_struct(&f->DesTunnelAddr, TRUE, FALSE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_protocol(f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_port_for_protocol(f->SrcPort.PortType, f->SrcPort.wPort, f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_port_for_protocol(f->DesPort.PortType, f->DesPort.wPort, f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (f->dwDirection != 0u &&
        f->dwDirection != FILTER_DIRECTION_INBOUND &&
        f->dwDirection != FILTER_DIRECTION_OUTBOUND) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_qm_filter(uint32_t pFilter_ptr) {
    const IPSEC_QM_FILTER_W *f = (const IPSEC_QM_FILTER_W *)(uintptr_t)pFilter_ptr;
    uint32_t err;

    if (f == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    err = verify_addr_struct(&f->SrcAddr, FALSE, FALSE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = verify_addr_struct(&f->DesAddr, FALSE, TRUE);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (addresses_conflict_struct(&f->SrcAddr, &f->DesAddr)) {
        return ERROR_INVALID_PARAMETER;
    }
    err = ipsec_verify_protocol(f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_port_for_protocol(f->SrcPort.PortType, f->SrcPort.wPort, f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    err = ipsec_verify_port_for_protocol(f->DesPort.PortType, f->DesPort.wPort, f->Protocol.ProtocolType, f->Protocol.dwProtocol);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (f->QMFilterType == QM_TUNNEL_FILTER) {
        if (f->MyTunnelEndpt.AddrType != IP_ADDR_UNIQUE ||
            f->PeerTunnelEndpt.AddrType != IP_ADDR_UNIQUE) {
            return ERROR_INVALID_PARAMETER;
        }
        err = verify_addr_struct(&f->MyTunnelEndpt, FALSE, FALSE);
        if (err != ERROR_SUCCESS) {
            return err;
        }
        err = verify_addr_struct(&f->PeerTunnelEndpt, FALSE, FALSE);
        if (err != ERROR_SUCCESS) {
            return err;
        }
    }
    if (f->QMFilterType != QM_TUNNEL_FILTER && f->QMFilterType != QM_TRANSPORT_FILTER) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

/* ------------------------------------------------------------------ */
/* net/ipsec/ipsecshr/ikeutils.c - IKE RPC parameter validation       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t ipsec_validate_initiate_ike_negotiation(
    uint32_t pServerName,
    uint32_t pQMFilterContainer_ptr,
    uint32_t dwClientProcessId,
    uint32_t uhClientEvent,
    uint32_t phIKENegotiation
) {
    const IPSEC_QM_FILTER_CONTAINER_W *c = (const IPSEC_QM_FILTER_CONTAINER_W *)(uintptr_t)pQMFilterContainer_ptr;

    if (c == 0 || c->pQMFilters == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (ipsec_wstr_nonempty(pServerName)) {
        if (uhClientEvent != 0u || phIKENegotiation != 0u || dwClientProcessId != 0u) {
            return ERROR_NOT_SUPPORTED;
        }
    } else {
        if (phIKENegotiation != 0u || dwClientProcessId != 0u || uhClientEvent != 0u) {
            if (phIKENegotiation == 0u || dwClientProcessId == 0u || uhClientEvent == 0u) {
                return ERROR_INVALID_PARAMETER;
            }
        }
    }
    if (c->pQMFilters == 0u || c->dwNumFilters == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ipsec_validate_qm_filter(c->pQMFilters);
}

WASM_EXPORT uint32_t ipsec_validate_query_ike_negotiation_status(
    uint32_t hIKENegotiation,
    uint32_t pNegotiationStatus
) {
    if (hIKENegotiation == 0u || pNegotiationStatus == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_close_ike_negotiation_handle(uint32_t phIKENegotiation) {
    return phIKENegotiation == 0u ? ERROR_INVALID_PARAMETER : ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_enum_mmsas(
    uint32_t pMMTemplate_ptr,
    uint32_t ppMMSAContainer_ptr,
    uint32_t pdwNumEntries,
    uint32_t pdwTotalMMsAvailable,
    uint32_t pdwEnumHandle
) {
    const IPSEC_MM_SA_CONTAINER_W *tmpl = (const IPSEC_MM_SA_CONTAINER_W *)(uintptr_t)pMMTemplate_ptr;
    const uint32_t *ppOut = (const uint32_t *)(uintptr_t)ppMMSAContainer_ptr;

    if (tmpl == 0 || tmpl->pMMSAs == 0u ||
        ppOut == 0 || *ppOut == 0u ||
        pdwNumEntries == 0u ||
        pdwTotalMMsAvailable == 0u ||
        pdwEnumHandle == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_delete_mmsas(uint32_t pMMTemplate_ptr) {
    const IPSEC_MM_SA_CONTAINER_W *tmpl = (const IPSEC_MM_SA_CONTAINER_W *)(uintptr_t)pMMTemplate_ptr;
    if (tmpl == 0 || tmpl->pMMSAs == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_query_ike_statistics(uint32_t pIKEStatistics) {
    return pIKEStatistics == 0u ? ERROR_INVALID_PARAMETER : ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_register_ike_notify_client(
    uint32_t pServerName,
    uint32_t pQMSATemplateContainer_ptr,
    uint32_t phNotifyHandle
) {
    const IPSEC_QM_SA_CONTAINER_W *c = (const IPSEC_QM_SA_CONTAINER_W *)(uintptr_t)pQMSATemplateContainer_ptr;
    if (ipsec_wstr_nonempty(pServerName)) {
        return ERROR_NOT_SUPPORTED;
    }
    if (c == 0 || c->pQMSAs == 0u || phNotifyHandle == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_query_notify_data(
    uint32_t pdwNumEntries_ptr,
    uint32_t ppQMSAContainer_ptr
) {
    const uint32_t *ppOut = (const uint32_t *)(uintptr_t)ppQMSAContainer_ptr;
    const uint32_t *pNum = (const uint32_t *)(uintptr_t)pdwNumEntries_ptr;
    if (ppOut == 0 || *ppOut == 0u || pNum == 0 || *pNum == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_close_notify_handle(uint32_t phHandle) {
    return phHandle == 0u ? ERROR_INVALID_PARAMETER : ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ipsec_validate_add_sa(
    uint32_t pQMPolicyContainer_ptr,
    uint32_t pQMFilterContainer_ptr,
    uint32_t uhLarvalContext,
    uint32_t pContextInfo,
    uint32_t dwFlags
) {
    const IPSEC_QM_FILTER_CONTAINER_W *fc = (const IPSEC_QM_FILTER_CONTAINER_W *)(uintptr_t)pQMFilterContainer_ptr;
    const IPSEC_QM_POLICY_CONTAINER_W *pc = (const IPSEC_QM_POLICY_CONTAINER_W *)(uintptr_t)pQMPolicyContainer_ptr;
    const IPSEC_QM_POLICY_W *pol;
    uint32_t err;

    if (fc == 0 || pc == 0 || pContextInfo == 0u || uhLarvalContext == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (fc->pQMFilters == 0u || fc->dwNumFilters == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pc->pPolicies == 0u || pc->dwNumPolicies == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    err = ipsec_validate_qm_filter(fc->pQMFilters);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    pol = (const IPSEC_QM_POLICY_W *)(uintptr_t)pc->pPolicies;
    err = ipsec_validate_qm_offers(1u, pol->pOffers);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if ((dwFlags & IPSEC_SA_INBOUND) != 0u && (dwFlags & IPSEC_SA_OUTBOUND) != 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}
