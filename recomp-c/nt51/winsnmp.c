/*
 * recomp-c/nt51/winsnmp.c - Windows XP SP1 WinSNMP v2 API (wsnmp32.dll)
 *
 * Freestanding C->WASM port of the core WinSNMP v2 handle tables,
 * local database defaults, ASN.1/BER codecs, OID helpers, PDU/error
 * classifiers, and SNMPv1/v2c message header framing.
 *
 * Source references (NT 5.1 XPSP1):
 *   public/sdk/inc/winsnmp.h                     - ASN/BER tags, syntax, PDU types, errors, modes
 *   net/snmp/manager/winsnmp/inc/winsnmpn.h      - table limits, defaults, ports, internal structs
 *   net/snmp/manager/winsnmp/dll/wsnmp_cf.c      - SnmpStartup defaults (v2.0, V2_SUPPORT, UNTRANSLATED_V1)
 *   net/snmp/manager/winsnmp/dll/wsnmp_db.c      - vendor info, translate/retransmit/timeout/retry rules
 *   net/snmp/manager/winsnmp/dll/wsnmp_pd.c      - PDU creation, validation, duplication, free
 *   net/snmp/manager/winsnmp/dll/wsnmp_bn.c      - BER DoLenLen/AddLen/ParseLength, Int/UInt/OID codecs, BuildMessage/ParsePduHdr
 *   net/snmp/manager/winsnmp/dll/wsnmp_ut.c      - SnmpStrToOid, SnmpOidToStr, SnmpOidCompare
 *
 * ABI notes:
 *   - All exported parameters use uint32_t to avoid wasm32 signext i8 issues.
 *   - All large tables and scratch buffers are static (64 KiB wasm stack).
 *   - Zero libc imports: manual byte loops, no memcpy/memset, no 64-bit math.
 */

typedef unsigned char uint8_t;
typedef signed int int32_t;
typedef unsigned int uint32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 WinSNMP constants (public/sdk/inc/winsnmp.h)                */
/* ------------------------------------------------------------------ */

#define ASN_UNIVERSAL              0x00u
#define ASN_APPLICATION            0x40u
#define ASN_CONTEXT                0x80u
#define ASN_PRIVATE                0xC0u
#define ASN_PRIMITIVE              0x00u
#define ASN_CONSTRUCTOR            0x20u

#define SNMP_SYNTAX_SEQUENCE       (ASN_UNIVERSAL | ASN_CONSTRUCTOR | 0x10u)
#define SNMP_SYNTAX_INT            (ASN_UNIVERSAL | ASN_PRIMITIVE | 0x02u)
#define SNMP_SYNTAX_BITS           (ASN_UNIVERSAL | ASN_PRIMITIVE | 0x03u)
#define SNMP_SYNTAX_OCTETS         (ASN_UNIVERSAL | ASN_PRIMITIVE | 0x04u)
#define SNMP_SYNTAX_NULL           (ASN_UNIVERSAL | ASN_PRIMITIVE | 0x05u)
#define SNMP_SYNTAX_OID            (ASN_UNIVERSAL | ASN_PRIMITIVE | 0x06u)
#define SNMP_SYNTAX_INT32          SNMP_SYNTAX_INT
#define SNMP_SYNTAX_IPADDR         (ASN_APPLICATION | ASN_PRIMITIVE | 0x00u)
#define SNMP_SYNTAX_CNTR32         (ASN_APPLICATION | ASN_PRIMITIVE | 0x01u)
#define SNMP_SYNTAX_GAUGE32        (ASN_APPLICATION | ASN_PRIMITIVE | 0x02u)
#define SNMP_SYNTAX_TIMETICKS      (ASN_APPLICATION | ASN_PRIMITIVE | 0x03u)
#define SNMP_SYNTAX_OPAQUE         (ASN_APPLICATION | ASN_PRIMITIVE | 0x04u)
#define SNMP_SYNTAX_NSAPADDR       (ASN_APPLICATION | ASN_PRIMITIVE | 0x05u)
#define SNMP_SYNTAX_CNTR64         (ASN_APPLICATION | ASN_PRIMITIVE | 0x06u)
#define SNMP_SYNTAX_UINT32         (ASN_APPLICATION | ASN_PRIMITIVE | 0x07u)
#define SNMP_SYNTAX_NOSUCHOBJECT   (ASN_CONTEXT | ASN_PRIMITIVE | 0x00u)
#define SNMP_SYNTAX_NOSUCHINSTANCE (ASN_CONTEXT | ASN_PRIMITIVE | 0x01u)
#define SNMP_SYNTAX_ENDOFMIBVIEW   (ASN_CONTEXT | ASN_PRIMITIVE | 0x02u)

#define MAXOBJIDSIZE               128u
#define MAXOBJIDSTRSIZE            1408u

#define SNMP_PDU_GET               (ASN_CONTEXT | ASN_CONSTRUCTOR | 0x0u)
#define SNMP_PDU_GETNEXT           (ASN_CONTEXT | ASN_CONSTRUCTOR | 0x1u)
#define SNMP_PDU_RESPONSE          (ASN_CONTEXT | ASN_CONSTRUCTOR | 0x2u)
#define SNMP_PDU_SET               (ASN_CONTEXT | ASN_CONSTRUCTOR | 0x3u)
#define SNMP_PDU_V1TRAP            (ASN_CONTEXT | ASN_CONSTRUCTOR | 0x4u)
#define SNMP_PDU_GETBULK           (ASN_CONTEXT | ASN_CONSTRUCTOR | 0x5u)
#define SNMP_PDU_INFORM            (ASN_CONTEXT | ASN_CONSTRUCTOR | 0x6u)
#define SNMP_PDU_TRAP              (ASN_CONTEXT | ASN_CONSTRUCTOR | 0x7u)

/* SNMPv1 Trap generic values */
#define SNMP_TRAP_COLDSTART        0u
#define SNMP_TRAP_WARMSTART        1u
#define SNMP_TRAP_LINKDOWN         2u
#define SNMP_TRAP_LINKUP           3u
#define SNMP_TRAP_AUTHFAIL         4u
#define SNMP_TRAP_EGPNEIGHBORLOSS  5u
#define SNMP_TRAP_ENTERPRISESPEC   6u

/* SNMP PDU error_status codes (winsnmp.h) */
#define SNMP_ERROR_NOERROR             0u
#define SNMP_ERROR_TOOBIG              1u
#define SNMP_ERROR_NOSUCHNAME          2u
#define SNMP_ERROR_BADVALUE            3u
#define SNMP_ERROR_READONLY            4u
#define SNMP_ERROR_GENERR              5u
#define SNMP_ERROR_NOACCESS            6u
#define SNMP_ERROR_WRONGTYPE           7u
#define SNMP_ERROR_WRONGLENGTH         8u
#define SNMP_ERROR_WRONGENCODING       9u
#define SNMP_ERROR_WRONGVALUE          10u
#define SNMP_ERROR_NOCREATION          11u
#define SNMP_ERROR_INCONSISTENTVALUE   12u
#define SNMP_ERROR_RESOURCEUNAVAILABLE 13u
#define SNMP_ERROR_COMMITFAILED        14u
#define SNMP_ERROR_UNDOFAILED          15u
#define SNMP_ERROR_AUTHORIZATIONERROR  16u
#define SNMP_ERROR_NOTWRITABLE         17u
#define SNMP_ERROR_INCONSISTENTNAME    18u

/* Translate / support / retransmit modes (winsnmp.h) */
#define SNMPAPI_TRANSLATED         0u
#define SNMPAPI_UNTRANSLATED_V1    1u
#define SNMPAPI_UNTRANSLATED_V2    2u

#define SNMPAPI_NO_SUPPORT         0u
#define SNMPAPI_V1_SUPPORT         1u
#define SNMPAPI_V2_SUPPORT         2u
#define SNMPAPI_M2M_SUPPORT        3u

#define SNMPAPI_OFF                0u
#define SNMPAPI_ON                 1u

/* WinSNMP API return and error codes (winsnmp.h) */
#define SNMPAPI_FAILURE            0u
#define SNMPAPI_SUCCESS            1u
#define SNMPAPI_ALLOC_ERROR        2u
#define SNMPAPI_CONTEXT_INVALID    3u
#define SNMPAPI_CONTEXT_UNKNOWN    4u
#define SNMPAPI_ENTITY_INVALID     5u
#define SNMPAPI_ENTITY_UNKNOWN     6u
#define SNMPAPI_INDEX_INVALID      7u
#define SNMPAPI_NOOP               8u
#define SNMPAPI_OID_INVALID        9u
#define SNMPAPI_OPERATION_INVALID  10u
#define SNMPAPI_OUTPUT_TRUNCATED   11u
#define SNMPAPI_PDU_INVALID        12u
#define SNMPAPI_SESSION_INVALID    13u
#define SNMPAPI_SYNTAX_INVALID     14u
#define SNMPAPI_VBL_INVALID        15u
#define SNMPAPI_MODE_INVALID       16u
#define SNMPAPI_SIZE_INVALID       17u
#define SNMPAPI_NOT_INITIALIZED    18u
#define SNMPAPI_MESSAGE_INVALID    19u
#define SNMPAPI_HWND_INVALID       20u
#define SNMPAPI_OTHER_ERROR        99u

#define SNMPAPI_TL_NOT_INITIALIZED 100u
#define SNMPAPI_TL_NOT_SUPPORTED   101u
#define SNMPAPI_TL_NOT_AVAILABLE   102u
#define SNMPAPI_TL_RESOURCE_ERROR  103u
#define SNMPAPI_TL_UNDELIVERABLE   104u
#define SNMPAPI_TL_SRC_INVALID     105u
#define SNMPAPI_TL_INVALID_PARAM   106u
#define SNMPAPI_TL_IN_USE          107u
#define SNMPAPI_TL_TIMEOUT         108u
#define SNMPAPI_TL_PDU_TOO_BIG     109u
#define SNMPAPI_TL_OTHER           199u

/* ------------------------------------------------------------------ */
/* NT 5.1 private defaults & limits (winsnmpn.h, wsnmp_cf.c, db.c)    */
/* ------------------------------------------------------------------ */

#define SNMP_MAJOR_VERSION         2u
#define SNMP_MINOR_VERSION         0u
#define SNMP_SUPPORT_LEVEL         SNMPAPI_V2_SUPPORT
#define SNMP_VENDOR_ENTERPRISE     311u

#define DEFSESSIONS                10u
#define DEFVBLS                    100u
#define DEFPDUS                    100u
#define DEFENTITIES                100u
#define DEFCONTEXTS                100u
#define DEFMSGS                    100u
#define DEFTRAPS                   10u
#define DEFAGENTS                  5u

#define MAXCENTISECONDS            429496729u
#define DEFTIMEOUT                 300u   /* centiseconds = 3 s */
#define DEFRETRY                   3u
#define IP_SNMP_PORT               161u
#define IP_TRAP_PORT               162u
#define IPX_SNMP_PORT              36879u
#define IPX_TRAP_PORT              36880u
#define MAXTRAPIDS                 20u
#define MAX_FRIEND_NAME_LEN        31u
#define MAX_CONTEXT_LEN            256u

#define NP_SEND                    1u
#define NP_SENT                    2u
#define NP_RCVD                    3u
#define NP_READY                   4u
#define NP_EXPIRED                 5u
#define NP_REQUEST                 1u
#define NP_RESPONSE                2u
#define NP_TRAP                    3u

/* Internal fixed capacities for freestanding tables */
#define MAX_SESSIONS               DEFSESSIONS
#define MAX_ENTITIES               DEFENTITIES
#define MAX_CONTEXTS               DEFCONTEXTS
#define MAX_VBLS                   DEFVBLS
#define MAX_PDUS                   DEFPDUS
#define MAX_VBS_PER_VBL            16u

#define WSNMP_IO_BUF_SIZE          4096u
#define WSNMP_OUT_BUF_SIZE         2048u

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (no memcpy/memset imports)               */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t str_len_bounded(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

/* ------------------------------------------------------------------ */
/* Static state tables matching winsnmpn.h layouts                    */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t hTask;
    uint32_t nTranslateMode;
    uint32_t nRetransmitMode;
    uint32_t conveyAddress;
    uint32_t nLastReqId;
    uint32_t nLastError;
} WsnmpTask;

typedef struct {
    uint32_t used;
    uint32_t hwnd;
    uint32_t wmsg;
    uint32_t lastError;
} WsnmpSession;

typedef struct {
    uint32_t session;       /* 0 means free slot, matching winsnmpn.h */
    uint32_t refCount;
    uint32_t version;
    uint32_t nPolicyTimeout;
    uint32_t nActualTimeout;
    uint32_t nPolicyRetry;
    uint32_t nActualRetry;
    uint32_t ipv4;          /* network-byte-order packed IPv4 */
    uint32_t port;
} WsnmpEntity;

typedef struct {
    uint32_t session;
    uint32_t refCount;
    uint32_t version;
    uint32_t commLen;
    uint8_t commStr[MAX_CONTEXT_LEN];
} WsnmpContext;

typedef struct {
    uint32_t oidLen;
    uint32_t oid[16];
    uint32_t syntax;
    uint32_t intVal;
    uint32_t uintVal;
} WsnmpVarBind;

typedef struct {
    uint32_t session;
    uint32_t count;
    WsnmpVarBind vbs[MAX_VBS_PER_VBL];
} WsnmpVbl;

typedef struct {
    uint32_t session;
    uint32_t type;
    int32_t appReqId;
    int32_t errStatus;
    int32_t errIndex;
    uint32_t hVbl;
} WsnmpPdu;

typedef struct {
    uint32_t encodedMsgs;
    uint32_t decodedMsgs;
    uint32_t berErrors;
    uint32_t oidEncoded;
    uint32_t oidDecoded;
} WsnmpStats;

static WsnmpTask g_task;
static WsnmpSession g_sessions[MAX_SESSIONS];
static WsnmpEntity g_entities[MAX_ENTITIES];
static WsnmpContext g_contexts[MAX_CONTEXTS];
static WsnmpVbl g_vbls[MAX_VBLS];
static WsnmpPdu g_pdus[MAX_PDUS];
static WsnmpStats g_stats;

static uint8_t g_io_buf[WSNMP_IO_BUF_SIZE];
static uint8_t g_out_buf[WSNMP_OUT_BUF_SIZE];
static uint32_t g_oid_buf[MAXOBJIDSIZE];

static const char g_vendor_name[] = "Microsoft Corporation";
static const char g_vendor_contact[] = "snmpinfo@microsoft.com";
static const char g_vendor_ver_id[] = "v2.32.19980808";
static const char g_vendor_ver_date[] = "August 8, 1998";

static uint32_t save_error(uint32_t hSession, uint32_t nError) {
    if (hSession >= 1u && hSession <= MAX_SESSIONS && g_sessions[hSession - 1u].used != 0u) {
        g_sessions[hSession - 1u].lastError = nError;
    } else {
        g_task.nLastError = nError;
    }
    return SNMPAPI_FAILURE;
}

static uint32_t valid_session(uint32_t hSession) {
    if (hSession < 1u || hSession > MAX_SESSIONS) {
        return 0u;
    }
    return g_sessions[hSession - 1u].used != 0u;
}

static uint32_t valid_entity(uint32_t hEntity) {
    if (hEntity < 1u || hEntity > MAX_ENTITIES) {
        return 0u;
    }
    return g_entities[hEntity - 1u].session != 0u;
}

static uint32_t valid_context(uint32_t hContext) {
    if (hContext < 1u || hContext > MAX_CONTEXTS) {
        return 0u;
    }
    return g_contexts[hContext - 1u].session != 0u;
}

static uint32_t valid_vbl(uint32_t hVbl) {
    if (hVbl < 1u || hVbl > MAX_VBLS) {
        return 0u;
    }
    return g_vbls[hVbl - 1u].session != 0u;
}

static uint32_t valid_pdu(uint32_t hPdu) {
    if (hPdu < 1u || hPdu > MAX_PDUS) {
        return 0u;
    }
    return g_pdus[hPdu - 1u].session != 0u;
}

/* ------------------------------------------------------------------ */
/* Linear memory buffer accessors                                     */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t wsnmp_get_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t wsnmp_get_io_buf_cap(void) {
    return WSNMP_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t wsnmp_get_out_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t wsnmp_get_out_buf_cap(void) {
    return WSNMP_OUT_BUF_SIZE;
}

WASM_EXPORT uint32_t wsnmp_get_oid_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_oid_buf;
}

/* ------------------------------------------------------------------ */
/* Lifecycle and local database (wsnmp_cf.c, wsnmp_db.c)              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t wsnmp_startup(void) {
    /* Defaults match wsnmp_cf.c SnmpStartup() */
    g_task.nRetransmitMode = SNMPAPI_ON;
    g_task.nTranslateMode = SNMPAPI_UNTRANSLATED_V1;
    g_task.conveyAddress = SNMPAPI_ON;
    if (g_task.hTask == 0u) {
        g_task.hTask = 1u;
        g_task.nLastReqId = 0u;
        g_task.nLastError = SNMPAPI_SUCCESS;
        zero_bytes((uint8_t *)g_sessions, sizeof(g_sessions));
        zero_bytes((uint8_t *)g_entities, sizeof(g_entities));
        zero_bytes((uint8_t *)g_contexts, sizeof(g_contexts));
        zero_bytes((uint8_t *)g_vbls, sizeof(g_vbls));
        zero_bytes((uint8_t *)g_pdus, sizeof(g_pdus));
        zero_bytes((uint8_t *)&g_stats, sizeof(g_stats));
    }
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_cleanup(void) {
    zero_bytes((uint8_t *)g_sessions, sizeof(g_sessions));
    zero_bytes((uint8_t *)g_entities, sizeof(g_entities));
    zero_bytes((uint8_t *)g_contexts, sizeof(g_contexts));
    zero_bytes((uint8_t *)g_vbls, sizeof(g_vbls));
    zero_bytes((uint8_t *)g_pdus, sizeof(g_pdus));
    zero_bytes((uint8_t *)&g_task, sizeof(g_task));
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_is_initialized(void) {
    return g_task.hTask != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t wsnmp_get_last_error(uint32_t hSession) {
    if (g_task.hTask == 0u) {
        return SNMPAPI_NOT_INITIALIZED;
    }
    if (valid_session(hSession)) {
        return g_sessions[hSession - 1u].lastError;
    }
    return g_task.nLastError;
}

WASM_EXPORT uint32_t wsnmp_get_vendor_enterprise(void) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    return SNMP_VENDOR_ENTERPRISE;
}

/* Copies vendor string field (0=name, 1=contact, 2=verId, 3=verDate) into g_out_buf. */
WASM_EXPORT uint32_t wsnmp_get_vendor_info_field(uint32_t field_id) {
    const char *src = 0;
    uint32_t i = 0u;
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (field_id == 0u) {
        src = g_vendor_name;
    } else if (field_id == 1u) {
        src = g_vendor_contact;
    } else if (field_id == 2u) {
        src = g_vendor_ver_id;
    } else if (field_id == 3u) {
        src = g_vendor_ver_date;
    } else {
        return save_error(0u, SNMPAPI_NOOP);
    }
    while (src[i] != '\0' && i + 1u < WSNMP_OUT_BUF_SIZE) {
        g_out_buf[i] = (uint8_t)src[i];
        i++;
    }
    g_out_buf[i] = 0u;
    return i;
}

WASM_EXPORT uint32_t wsnmp_get_translate_mode(void) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    return g_task.nTranslateMode;
}

WASM_EXPORT uint32_t wsnmp_set_translate_mode(uint32_t mode) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (mode != SNMPAPI_TRANSLATED &&
        mode != SNMPAPI_UNTRANSLATED_V1 &&
        mode != SNMPAPI_UNTRANSLATED_V2) {
        return save_error(0u, SNMPAPI_MODE_INVALID);
    }
    g_task.nTranslateMode = mode;
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_get_retransmit_mode(void) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    return g_task.nRetransmitMode;
}

WASM_EXPORT uint32_t wsnmp_set_retransmit_mode(uint32_t mode) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (mode != SNMPAPI_OFF && mode != SNMPAPI_ON) {
        return save_error(0u, SNMPAPI_MODE_INVALID);
    }
    g_task.nRetransmitMode = mode;
    return SNMPAPI_SUCCESS;
}

/* ------------------------------------------------------------------ */
/* Sessions                                                           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t wsnmp_session_open(uint32_t hwnd, uint32_t wmsg) {
    uint32_t i;
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    for (i = 0u; i < MAX_SESSIONS; i++) {
        if (g_sessions[i].used == 0u) {
            g_sessions[i].used = 1u;
            g_sessions[i].hwnd = hwnd;
            g_sessions[i].wmsg = wmsg;
            g_sessions[i].lastError = SNMPAPI_SUCCESS;
            return i + 1u;
        }
    }
    return save_error(0u, SNMPAPI_ALLOC_ERROR);
}

WASM_EXPORT uint32_t wsnmp_session_close(uint32_t hSession) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_session(hSession)) {
        return save_error(0u, SNMPAPI_SESSION_INVALID);
    }
    zero_bytes((uint8_t *)&g_sessions[hSession - 1u], sizeof(WsnmpSession));
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_session_valid(uint32_t hSession) {
    return valid_session(hSession);
}

/* ------------------------------------------------------------------ */
/* Entities (winsnmpn.h ENTITY, wsnmp_db.c timeout/retry)             */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t wsnmp_entity_alloc(uint32_t hSession, uint32_t ipv4, uint32_t port) {
    uint32_t i;
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_session(hSession)) {
        return save_error(0u, SNMPAPI_SESSION_INVALID);
    }
    for (i = 0u; i < MAX_ENTITIES; i++) {
        if (g_entities[i].session == 0u) {
            g_entities[i].session = hSession;
            g_entities[i].refCount = 1u;
            g_entities[i].version = 0u;
            g_entities[i].nPolicyTimeout = DEFTIMEOUT;
            g_entities[i].nActualTimeout = DEFTIMEOUT;
            g_entities[i].nPolicyRetry = DEFRETRY;
            g_entities[i].nActualRetry = DEFRETRY;
            g_entities[i].ipv4 = ipv4;
            g_entities[i].port = port != 0u ? port : IP_SNMP_PORT;
            return i + 1u;
        }
    }
    return save_error(hSession, SNMPAPI_ALLOC_ERROR);
}

WASM_EXPORT uint32_t wsnmp_entity_free(uint32_t hEntity) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_entity(hEntity)) {
        return save_error(0u, SNMPAPI_ENTITY_INVALID);
    }
    if (g_entities[hEntity - 1u].refCount > 1u) {
        g_entities[hEntity - 1u].refCount--;
    } else {
        zero_bytes((uint8_t *)&g_entities[hEntity - 1u], sizeof(WsnmpEntity));
    }
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_entity_set_port(uint32_t hEntity, uint32_t port) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_entity(hEntity)) {
        return save_error(0u, SNMPAPI_ENTITY_INVALID);
    }
    g_entities[hEntity - 1u].port = port & 0xFFFFu;
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_entity_get_port(uint32_t hEntity) {
    if (!valid_entity(hEntity)) {
        return 0u;
    }
    return g_entities[hEntity - 1u].port;
}

WASM_EXPORT uint32_t wsnmp_entity_set_timeout(uint32_t hEntity, uint32_t centisecs) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_entity(hEntity)) {
        return save_error(0u, SNMPAPI_ENTITY_INVALID);
    }
    if (centisecs > MAXCENTISECONDS) {
        centisecs = MAXCENTISECONDS;
    }
    g_entities[hEntity - 1u].nPolicyTimeout = centisecs;
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_entity_get_timeout(uint32_t hEntity, uint32_t actual) {
    if (!valid_entity(hEntity)) {
        return 0u;
    }
    return actual != 0u ? g_entities[hEntity - 1u].nActualTimeout
                        : g_entities[hEntity - 1u].nPolicyTimeout;
}

WASM_EXPORT uint32_t wsnmp_entity_set_retry(uint32_t hEntity, uint32_t retries) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_entity(hEntity)) {
        return save_error(0u, SNMPAPI_ENTITY_INVALID);
    }
    g_entities[hEntity - 1u].nPolicyRetry = retries;
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_entity_get_retry(uint32_t hEntity, uint32_t actual) {
    if (!valid_entity(hEntity)) {
        return 0u;
    }
    return actual != 0u ? g_entities[hEntity - 1u].nActualRetry
                        : g_entities[hEntity - 1u].nPolicyRetry;
}

WASM_EXPORT uint32_t wsnmp_entity_get_ipv4(uint32_t hEntity) {
    if (!valid_entity(hEntity)) {
        return 0u;
    }
    return g_entities[hEntity - 1u].ipv4;
}

/* ------------------------------------------------------------------ */
/* Contexts (winsnmpn.h CTXT)                                         */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t wsnmp_context_alloc(uint32_t hSession, uint32_t comm_len) {
    uint32_t i;
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_session(hSession)) {
        return save_error(0u, SNMPAPI_SESSION_INVALID);
    }
    if (comm_len > MAX_CONTEXT_LEN || comm_len > WSNMP_IO_BUF_SIZE) {
        return save_error(hSession, SNMPAPI_SIZE_INVALID);
    }
    for (i = 0u; i < MAX_CONTEXTS; i++) {
        if (g_contexts[i].session == 0u) {
            g_contexts[i].session = hSession;
            g_contexts[i].refCount = 1u;
            g_contexts[i].version = 0u;
            g_contexts[i].commLen = comm_len;
            if (comm_len > 0u) {
                copy_bytes(g_contexts[i].commStr, g_io_buf, comm_len);
            }
            return i + 1u;
        }
    }
    return save_error(hSession, SNMPAPI_ALLOC_ERROR);
}

WASM_EXPORT uint32_t wsnmp_context_free(uint32_t hContext) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_context(hContext)) {
        return save_error(0u, SNMPAPI_CONTEXT_INVALID);
    }
    zero_bytes((uint8_t *)&g_contexts[hContext - 1u], sizeof(WsnmpContext));
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_context_get_len(uint32_t hContext) {
    if (!valid_context(hContext)) {
        return 0u;
    }
    return g_contexts[hContext - 1u].commLen;
}

/* ------------------------------------------------------------------ */
/* Variable binding lists (VBLs)                                      */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t wsnmp_vbl_create(uint32_t hSession) {
    uint32_t i;
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_session(hSession)) {
        return save_error(0u, SNMPAPI_SESSION_INVALID);
    }
    for (i = 0u; i < MAX_VBLS; i++) {
        if (g_vbls[i].session == 0u) {
            zero_bytes((uint8_t *)&g_vbls[i], sizeof(WsnmpVbl));
            g_vbls[i].session = hSession;
            return i + 1u;
        }
    }
    return save_error(hSession, SNMPAPI_ALLOC_ERROR);
}

WASM_EXPORT uint32_t wsnmp_vbl_dup(uint32_t hSession, uint32_t hVbl) {
    uint32_t i;
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_session(hSession)) {
        return save_error(0u, SNMPAPI_SESSION_INVALID);
    }
    if (!valid_vbl(hVbl)) {
        return save_error(hSession, SNMPAPI_VBL_INVALID);
    }
    for (i = 0u; i < MAX_VBLS; i++) {
        if (g_vbls[i].session == 0u) {
            copy_bytes((uint8_t *)&g_vbls[i], (const uint8_t *)&g_vbls[hVbl - 1u], sizeof(WsnmpVbl));
            g_vbls[i].session = hSession;
            return i + 1u;
        }
    }
    return save_error(hSession, SNMPAPI_ALLOC_ERROR);
}

WASM_EXPORT uint32_t wsnmp_vbl_free(uint32_t hVbl) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_vbl(hVbl)) {
        return save_error(0u, SNMPAPI_VBL_INVALID);
    }
    zero_bytes((uint8_t *)&g_vbls[hVbl - 1u], sizeof(WsnmpVbl));
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_vbl_count(uint32_t hVbl) {
    if (!valid_vbl(hVbl)) {
        return 0u;
    }
    return g_vbls[hVbl - 1u].count;
}

WASM_EXPORT uint32_t wsnmp_vbl_set_int(uint32_t hVbl, uint32_t idx, uint32_t oid_len, uint32_t syntax, uint32_t val) {
    WsnmpVbl *v;
    uint32_t target;
    uint32_t j;
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_vbl(hVbl)) {
        return save_error(0u, SNMPAPI_VBL_INVALID);
    }
    if (oid_len < 2u || oid_len > 16u) {
        return save_error(g_vbls[hVbl - 1u].session, SNMPAPI_OID_INVALID);
    }
    v = &g_vbls[hVbl - 1u];
    if (idx == 0u) {
        if (v->count >= MAX_VBS_PER_VBL) {
            return save_error(v->session, SNMPAPI_ALLOC_ERROR);
        }
        target = v->count++;
    } else if (idx <= v->count) {
        target = idx - 1u;
    } else {
        return save_error(v->session, SNMPAPI_INDEX_INVALID);
    }
    v->vbs[target].oidLen = oid_len;
    for (j = 0u; j < oid_len; j++) {
        v->vbs[target].oid[j] = g_oid_buf[j];
    }
    v->vbs[target].syntax = syntax;
    if (syntax == SNMP_SYNTAX_INT) {
        v->vbs[target].intVal = val;
        v->vbs[target].uintVal = 0u;
    } else {
        v->vbs[target].uintVal = val;
        v->vbs[target].intVal = 0u;
    }
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_vbl_get_syntax(uint32_t hVbl, uint32_t idx) {
    if (!valid_vbl(hVbl) || idx < 1u || idx > g_vbls[hVbl - 1u].count) {
        return 0u;
    }
    return g_vbls[hVbl - 1u].vbs[idx - 1u].syntax;
}

WASM_EXPORT uint32_t wsnmp_vbl_delete(uint32_t hVbl, uint32_t idx) {
    WsnmpVbl *v;
    uint32_t i;
    if (!valid_vbl(hVbl)) {
        return save_error(0u, SNMPAPI_VBL_INVALID);
    }
    v = &g_vbls[hVbl - 1u];
    if (idx < 1u || idx > v->count) {
        return save_error(v->session, SNMPAPI_INDEX_INVALID);
    }
    for (i = idx - 1u; i + 1u < v->count; i++) {
        copy_bytes((uint8_t *)&v->vbs[i], (const uint8_t *)&v->vbs[i + 1u], sizeof(WsnmpVarBind));
    }
    v->count--;
    zero_bytes((uint8_t *)&v->vbs[v->count], sizeof(WsnmpVarBind));
    return SNMPAPI_SUCCESS;
}

/* ------------------------------------------------------------------ */
/* PDUs (wsnmp_pd.c)                                                  */
/* ------------------------------------------------------------------ */

static uint32_t is_valid_v2_pdu_type_internal(uint32_t pdu_type) {
    switch (pdu_type) {
    case SNMP_PDU_GET:
    case SNMP_PDU_GETNEXT:
    case SNMP_PDU_RESPONSE:
    case SNMP_PDU_SET:
    case SNMP_PDU_INFORM:
    case SNMP_PDU_TRAP:
    case SNMP_PDU_GETBULK:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t wsnmp_pdu_create(
    uint32_t hSession,
    uint32_t pdu_type,
    uint32_t req_id,
    uint32_t err_status,
    uint32_t err_index,
    uint32_t hVbl
) {
    uint32_t i;
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_session(hSession)) {
        return save_error(0u, SNMPAPI_SESSION_INVALID);
    }
    if (hVbl != 0u && !valid_vbl(hVbl)) {
        return save_error(hSession, SNMPAPI_VBL_INVALID);
    }
    /* Per wsnmp_pd.c: 0 defaults to SNMP_PDU_GETNEXT; V1TRAP is rejected. */
    if (pdu_type == 0u) {
        pdu_type = SNMP_PDU_GETNEXT;
    }
    if (!is_valid_v2_pdu_type_internal(pdu_type)) {
        return save_error(hSession, SNMPAPI_PDU_INVALID);
    }
    for (i = 0u; i < MAX_PDUS; i++) {
        if (g_pdus[i].session == 0u) {
            g_pdus[i].session = hSession;
            g_pdus[i].type = pdu_type;
            g_pdus[i].errStatus = (int32_t)err_status;
            g_pdus[i].errIndex = (int32_t)err_index;
            g_pdus[i].appReqId = req_id != 0u ? (int32_t)req_id : (int32_t)(++g_task.nLastReqId);
            g_pdus[i].hVbl = hVbl;
            return i + 1u;
        }
    }
    return save_error(hSession, SNMPAPI_ALLOC_ERROR);
}

WASM_EXPORT uint32_t wsnmp_pdu_dup(uint32_t hSession, uint32_t hPdu) {
    uint32_t i;
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_session(hSession)) {
        return save_error(0u, SNMPAPI_SESSION_INVALID);
    }
    if (!valid_pdu(hPdu) || g_pdus[hPdu - 1u].type == SNMP_PDU_V1TRAP) {
        return save_error(hSession, SNMPAPI_PDU_INVALID);
    }
    for (i = 0u; i < MAX_PDUS; i++) {
        if (g_pdus[i].session == 0u) {
            copy_bytes((uint8_t *)&g_pdus[i], (const uint8_t *)&g_pdus[hPdu - 1u], sizeof(WsnmpPdu));
            g_pdus[i].session = hSession;
            return i + 1u;
        }
    }
    return save_error(hSession, SNMPAPI_ALLOC_ERROR);
}

WASM_EXPORT uint32_t wsnmp_pdu_free(uint32_t hPdu) {
    if (g_task.hTask == 0u) {
        return save_error(0u, SNMPAPI_NOT_INITIALIZED);
    }
    if (!valid_pdu(hPdu)) {
        return save_error(0u, SNMPAPI_PDU_INVALID);
    }
    zero_bytes((uint8_t *)&g_pdus[hPdu - 1u], sizeof(WsnmpPdu));
    return SNMPAPI_SUCCESS;
}

WASM_EXPORT uint32_t wsnmp_pdu_get_field(uint32_t hPdu, uint32_t field_id) {
    WsnmpPdu *p;
    if (!valid_pdu(hPdu)) {
        return 0u;
    }
    p = &g_pdus[hPdu - 1u];
    if (field_id == 0u) {
        return p->type;
    }
    if (field_id == 1u) {
        return (uint32_t)p->appReqId;
    }
    if (field_id == 2u) {
        return (uint32_t)p->errStatus;
    }
    if (field_id == 3u) {
        return (uint32_t)p->errIndex;
    }
    if (field_id == 4u) {
        return p->hVbl;
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* ASN.1 / BER codecs (wsnmp_bn.c)                                    */
/* ------------------------------------------------------------------ */

static int32_t ber_do_len_len(uint32_t len) {
    if (len < 128u) {
        return 1;
    }
    if (len < 0x100u) {
        return 2;
    }
    if (len < 0x10000u) {
        return 3;
    }
    if (len < 0x1000000u) {
        return 4;
    }
    return -1;
}

static uint32_t ber_write_len(uint8_t *dst, uint32_t len) {
    int32_t ll = ber_do_len_len(len);
    int32_t i;
    if (ll < 0) {
        return 0u;
    }
    if (ll == 1) {
        dst[0] = (uint8_t)len;
        return 1u;
    }
    dst[0] = (uint8_t)(0x80u + (uint32_t)(ll - 1));
    for (i = 1; i < ll; i++) {
        dst[i] = (uint8_t)((len >> (8u * (uint32_t)(ll - i - 1))) & 0xFFu);
    }
    return (uint32_t)ll;
}

static int32_t ber_parse_len(const uint8_t *src, uint32_t *pos, uint32_t total_len) {
    uint32_t b;
    uint32_t lenlen;
    uint32_t val = 0u;
    if (*pos >= total_len) {
        return -1;
    }
    b = src[(*pos)++];
    if (b < 0x80u) {
        return (int32_t)b;
    }
    lenlen = b & 0x7Fu;
    if (lenlen < 1u || lenlen > 4u || *pos + lenlen > total_len) {
        return -1;
    }
    while (lenlen > 0u) {
        val = (val << 8) | src[(*pos)++];
        lenlen--;
    }
    return (int32_t)val;
}

static uint32_t ber_find_len_uint_data(uint32_t value) {
    uint32_t datalen;
    if (((value >> 24) & 0xFFu) != 0u) {
        datalen = 4u;
    } else if (((value >> 16) & 0xFFu) != 0u) {
        datalen = 3u;
    } else if (((value >> 8) & 0xFFu) != 0u) {
        datalen = 2u;
    } else {
        datalen = 1u;
    }
    if (((value >> (8u * (datalen - 1u))) & 0x80u) != 0u) {
        datalen++;
    }
    return datalen;
}

static uint32_t ber_find_len_int_data(int32_t value) {
    uint32_t u = (uint32_t)value;
    uint32_t msb = (u >> 24) & 0xFFu;
    uint32_t datalen;
    if (msb == 0x00u) {
        if (((u >> 16) & 0xFFu) != 0u) {
            datalen = 3u;
        } else if (((u >> 8) & 0xFFu) != 0u) {
            datalen = 2u;
        } else {
            datalen = 1u;
        }
        if (((u >> (8u * (datalen - 1u))) & 0x80u) != 0u) {
            datalen++;
        }
        return datalen;
    }
    if (msb == 0xFFu) {
        if (((u >> 16) & 0xFFu) != 0xFFu) {
            datalen = 3u;
        } else if (((u >> 8) & 0xFFu) != 0xFFu) {
            datalen = 2u;
        } else {
            datalen = 1u;
        }
        if (((u >> (8u * (datalen - 1u))) & 0x80u) == 0u) {
            datalen++;
        }
        return datalen;
    }
    return 4u;
}

static uint32_t ber_encode_int_at(uint8_t *dst, int32_t value) {
    uint32_t datalen = ber_find_len_int_data(value);
    uint32_t u = (uint32_t)value;
    uint32_t i;
    dst[0] = (uint8_t)SNMP_SYNTAX_INT;
    dst[1] = (uint8_t)datalen;
    for (i = 0u; i < datalen; i++) {
        dst[2u + i] = (uint8_t)((u >> (8u * (datalen - 1u - i))) & 0xFFu);
    }
    return 2u + datalen;
}

static uint32_t ber_encode_uint_at(uint8_t *dst, uint32_t tag, uint32_t value) {
    uint32_t datalen = ber_find_len_uint_data(value);
    uint32_t i;
    dst[0] = (uint8_t)tag;
    dst[1] = (uint8_t)datalen;
    if (datalen == 5u) {
        dst[2] = 0u;
        for (i = 1u; i < datalen; i++) {
            dst[2u + i] = (uint8_t)((value >> (8u * (datalen - 1u - i))) & 0xFFu);
        }
    } else {
        for (i = 0u; i < datalen; i++) {
            dst[2u + i] = (uint8_t)((value >> (8u * (datalen - 1u - i))) & 0xFFu);
        }
    }
    return 2u + datalen;
}

static uint32_t ber_oid_encoded_payload_len(const uint32_t *oid, uint32_t oid_len) {
    uint32_t encoded_len = 1u;
    uint32_t i;
    for (i = 2u; i < oid_len; i++) {
        uint32_t s = oid[i];
        if (s < 0x80u) {
            encoded_len += 1u;
        } else if (s < 0x4000u) {
            encoded_len += 2u;
        } else if (s < 0x200000u) {
            encoded_len += 3u;
        } else if (s < 0x10000000u) {
            encoded_len += 4u;
        } else {
            encoded_len += 5u;
        }
    }
    return encoded_len;
}

static uint32_t ber_encode_oid_at(uint8_t *dst, uint32_t cap, const uint32_t *oid, uint32_t oid_len) {
    uint32_t encoded_len;
    int32_t ll;
    uint32_t pos = 0u;
    uint32_t i;
    if (oid_len == 0u || oid_len > MAXOBJIDSIZE) {
        return 0u;
    }
    encoded_len = ber_oid_encoded_payload_len(oid, oid_len);
    ll = ber_do_len_len(encoded_len);
    if (ll < 0 || 1u + (uint32_t)ll + encoded_len > cap) {
        return 0u;
    }
    dst[pos++] = (uint8_t)SNMP_SYNTAX_OID;
    pos += ber_write_len(&dst[pos], encoded_len);
    if (oid_len < 2u) {
        dst[pos++] = (uint8_t)(oid[0] * 40u);
    } else {
        dst[pos++] = (uint8_t)(oid[0] * 40u + oid[1]);
    }
    for (i = 2u; i < oid_len; i++) {
        uint32_t s = oid[i];
        if (s < 0x80u) {
            dst[pos++] = (uint8_t)s;
        } else if (s < 0x4000u) {
            dst[pos++] = (uint8_t)((s >> 7) | 0x80u);
            dst[pos++] = (uint8_t)(s & 0x7Fu);
        } else if (s < 0x200000u) {
            dst[pos++] = (uint8_t)((s >> 14) | 0x80u);
            dst[pos++] = (uint8_t)((s >> 7) | 0x80u);
            dst[pos++] = (uint8_t)(s & 0x7Fu);
        } else if (s < 0x10000000u) {
            dst[pos++] = (uint8_t)((s >> 21) | 0x80u);
            dst[pos++] = (uint8_t)((s >> 14) | 0x80u);
            dst[pos++] = (uint8_t)((s >> 7) | 0x80u);
            dst[pos++] = (uint8_t)(s & 0x7Fu);
        } else {
            dst[pos++] = (uint8_t)((s >> 28) | 0x80u);
            dst[pos++] = (uint8_t)((s >> 21) | 0x80u);
            dst[pos++] = (uint8_t)((s >> 14) | 0x80u);
            dst[pos++] = (uint8_t)((s >> 7) | 0x80u);
            dst[pos++] = (uint8_t)(s & 0x7Fu);
        }
    }
    return pos;
}

WASM_EXPORT uint32_t wsnmp_ber_len_len(uint32_t len) {
    int32_t r = ber_do_len_len(len);
    return r < 0 ? 0u : (uint32_t)r;
}

WASM_EXPORT uint32_t wsnmp_ber_encode_len(uint32_t len) {
    return ber_write_len(g_out_buf, len);
}

WASM_EXPORT uint32_t wsnmp_ber_decode_len(uint32_t buf_len) {
    uint32_t pos = 0u;
    int32_t r;
    if (buf_len > WSNMP_IO_BUF_SIZE) {
        g_stats.berErrors++;
        return 0xFFFFFFFFu;
    }
    r = ber_parse_len(g_io_buf, &pos, buf_len);
    if (r < 0) {
        g_stats.berErrors++;
        return 0xFFFFFFFFu;
    }
    return (uint32_t)r;
}

WASM_EXPORT uint32_t wsnmp_ber_find_len_int(uint32_t val) {
    return 2u + ber_find_len_int_data((int32_t)val);
}

WASM_EXPORT uint32_t wsnmp_ber_find_len_uint(uint32_t val) {
    return 2u + ber_find_len_uint_data(val);
}

WASM_EXPORT uint32_t wsnmp_ber_encode_int(uint32_t val) {
    return ber_encode_int_at(g_out_buf, (int32_t)val);
}

WASM_EXPORT uint32_t wsnmp_ber_decode_int(uint32_t buf_len) {
    uint32_t pos = 0u;
    int32_t length;
    int32_t i;
    uint32_t sign;
    uint32_t val = 0u;
    if (buf_len < 3u || buf_len > WSNMP_IO_BUF_SIZE) {
        g_stats.berErrors++;
        return 0u;
    }
    if (g_io_buf[pos++] != SNMP_SYNTAX_INT) {
        g_stats.berErrors++;
        return 0u;
    }
    length = ber_parse_len(g_io_buf, &pos, buf_len);
    if (length < 1 || length > 4 || pos + (uint32_t)length > buf_len) {
        g_stats.berErrors++;
        return 0u;
    }
    sign = (g_io_buf[pos] & 0x80u) == 0u ? 0x00u : 0xFFu;
    for (i = 0; i < length; i++) {
        val = (val << 8) + (uint32_t)g_io_buf[pos++];
    }
    for (i = length; i < 4; i++) {
        val = val + (sign << ((uint32_t)i * 8u));
    }
    return val;
}

WASM_EXPORT uint32_t wsnmp_ber_encode_uint(uint32_t tag, uint32_t val) {
    return ber_encode_uint_at(g_out_buf, tag, val);
}

WASM_EXPORT uint32_t wsnmp_ber_decode_uint(uint32_t buf_len) {
    uint32_t pos = 0u;
    int32_t length;
    uint32_t val = 0u;
    int32_t i;
    if (buf_len < 3u || buf_len > WSNMP_IO_BUF_SIZE) {
        g_stats.berErrors++;
        return 0u;
    }
    pos++; /* skip tag */
    length = ber_parse_len(g_io_buf, &pos, buf_len);
    if (length < 0 || pos + (uint32_t)length > buf_len) {
        g_stats.berErrors++;
        return 0u;
    }
    if (length > 5 || (length > 4 && g_io_buf[pos] != 0x00u)) {
        g_stats.berErrors++;
        return 0u;
    }
    while (length > 0 && g_io_buf[pos] == 0x00u) {
        pos++;
        length--;
    }
    for (i = 0; i < length; i++) {
        val = (val << 8) + (uint32_t)g_io_buf[pos++];
    }
    return val;
}

WASM_EXPORT uint32_t wsnmp_ber_encode_oid(uint32_t oid_len) {
    uint32_t n = ber_encode_oid_at(g_out_buf, WSNMP_OUT_BUF_SIZE, g_oid_buf, oid_len);
    if (n > 0u) {
        g_stats.oidEncoded++;
    } else {
        g_stats.berErrors++;
    }
    return n;
}

/* Decodes BER OID from g_io_buf[0..buf_len) into g_oid_buf. Returns sub-id count or 0. */
WASM_EXPORT uint32_t wsnmp_ber_decode_oid(uint32_t buf_len) {
    uint32_t pos = 0u;
    int32_t length;
    uint32_t out_len = 0u;
    uint32_t rem;
    if (buf_len < 3u || buf_len > WSNMP_IO_BUF_SIZE) {
        g_stats.berErrors++;
        return 0u;
    }
    if (g_io_buf[pos++] != SNMP_SYNTAX_OID) {
        g_stats.berErrors++;
        return 0u;
    }
    length = ber_parse_len(g_io_buf, &pos, buf_len);
    /* NT 5.1 BUG#347175: check sub-id count (< MAXOBJIDSIZE), not byte length. */
    if (length <= 0 || pos + (uint32_t)length > buf_len) {
        g_stats.berErrors++;
        return 0u;
    }
    zero_bytes((uint8_t *)g_oid_buf, sizeof(g_oid_buf));
    rem = (uint32_t)length;
    while (rem > 0u && out_len < MAXOBJIDSIZE) {
        uint32_t b = g_io_buf[pos++];
        g_oid_buf[out_len] = (g_oid_buf[out_len] << 7) + (b & 0x7Fu);
        if ((b & 0x80u) == 0u) {
            if (out_len == 0u) {
                g_oid_buf[1] = g_oid_buf[0];
                g_oid_buf[0] /= 40u;
                if (g_oid_buf[0] > 2u) {
                    g_oid_buf[0] = 2u;
                }
                g_oid_buf[1] -= g_oid_buf[0] * 40u;
                out_len++;
            }
            out_len++;
        }
        rem--;
    }
    /* NT 5.1 BUG#506192: reject unterminated multi-byte sub-id sequences. */
    if (rem != 0u || out_len == 0u) {
        zero_bytes((uint8_t *)g_oid_buf, sizeof(g_oid_buf));
        g_stats.berErrors++;
        return 0u;
    }
    g_stats.oidDecoded++;
    return out_len;
}

WASM_EXPORT uint32_t wsnmp_ber_is_valid_type(uint32_t tag) {
    switch (tag) {
    case SNMP_SYNTAX_INT:
    case SNMP_SYNTAX_OCTETS:
    case SNMP_SYNTAX_OID:
    case SNMP_SYNTAX_SEQUENCE:
    case SNMP_SYNTAX_IPADDR:
    case SNMP_SYNTAX_CNTR32:
    case SNMP_SYNTAX_GAUGE32:
    case SNMP_SYNTAX_TIMETICKS:
    case SNMP_SYNTAX_OPAQUE:
    case SNMP_SYNTAX_UINT32:
    case SNMP_SYNTAX_CNTR64:
    case SNMP_SYNTAX_NULL:
    case SNMP_SYNTAX_NOSUCHOBJECT:
    case SNMP_SYNTAX_NOSUCHINSTANCE:
    case SNMP_SYNTAX_ENDOFMIBVIEW:
    case SNMP_PDU_GET:
    case SNMP_PDU_GETNEXT:
    case SNMP_PDU_RESPONSE:
    case SNMP_PDU_SET:
    case SNMP_PDU_V1TRAP:
    case SNMP_PDU_GETBULK:
    case SNMP_PDU_INFORM:
    case SNMP_PDU_TRAP:
        return 1u;
    default:
        return 0u;
    }
}

/*
 * Encodes an SNMPv1/v2c message with an optional single OID+NULL/INT varbind
 * from g_io_buf (community string of length comm_len) into g_out_buf.
 * Mirrors BuildMessage() in wsnmp_bn.c including GetBulk->GetNext downgrade on v1.
 */
WASM_EXPORT uint32_t wsnmp_ber_encode_msg(
    uint32_t version,
    uint32_t comm_len,
    uint32_t pdu_type,
    uint32_t req_id,
    uint32_t oid_len
) {
    uint32_t vb_data_len = 0u;
    uint32_t vb_item_data_len = 0u;
    int32_t vb_item_ll = 0;
    int32_t vb_ll;
    uint32_t vb_total_len;
    uint32_t pdu_data_len;
    int32_t pdu_ll;
    uint32_t pdu_total_len;
    int32_t comm_ll;
    uint32_t comm_total_len;
    uint32_t msg_data_len;
    int32_t msg_ll;
    uint32_t msg_total_len;
    uint32_t pos = 0u;

    if (comm_len > MAX_CONTEXT_LEN || comm_len > WSNMP_IO_BUF_SIZE) {
        g_stats.berErrors++;
        return 0u;
    }
    if (version != 0u && version != 1u) {
        g_stats.berErrors++;
        return 0u;
    }
    if (!is_valid_v2_pdu_type_internal(pdu_type)) {
        g_stats.berErrors++;
        return 0u;
    }
    if (oid_len > 0u) {
        uint32_t oid_pay;
        int32_t oid_ll;
        if (oid_len > MAXOBJIDSIZE) {
            g_stats.berErrors++;
            return 0u;
        }
        oid_pay = ber_oid_encoded_payload_len(g_oid_buf, oid_len);
        oid_ll = ber_do_len_len(oid_pay);
        if (oid_ll < 0) {
            g_stats.berErrors++;
            return 0u;
        }
        vb_item_data_len = (1u + (uint32_t)oid_ll + oid_pay) + 2u; /* OID + NULL(05 00) */
        vb_item_ll = ber_do_len_len(vb_item_data_len);
        if (vb_item_ll < 0) {
            g_stats.berErrors++;
            return 0u;
        }
        vb_data_len = 1u + (uint32_t)vb_item_ll + vb_item_data_len;
    }
    vb_ll = ber_do_len_len(vb_data_len);
    if (vb_ll < 0) {
        g_stats.berErrors++;
        return 0u;
    }
    vb_total_len = 1u + (uint32_t)vb_ll + vb_data_len;

    pdu_data_len = (2u + ber_find_len_int_data((int32_t)req_id)) + 3u + 3u + vb_total_len;
    pdu_ll = ber_do_len_len(pdu_data_len);
    if (pdu_ll < 0) {
        g_stats.berErrors++;
        return 0u;
    }
    pdu_total_len = 1u + (uint32_t)pdu_ll + pdu_data_len;

    comm_ll = ber_do_len_len(comm_len);
    if (comm_ll < 0) {
        g_stats.berErrors++;
        return 0u;
    }
    comm_total_len = 1u + (uint32_t)comm_ll + comm_len;

    msg_data_len = (2u + ber_find_len_uint_data(version)) + comm_total_len + pdu_total_len;
    msg_ll = ber_do_len_len(msg_data_len);
    if (msg_ll < 0) {
        g_stats.berErrors++;
        return 0u;
    }
    msg_total_len = 1u + (uint32_t)msg_ll + msg_data_len;
    if (msg_total_len > WSNMP_OUT_BUF_SIZE) {
        g_stats.berErrors++;
        return 0u;
    }

    g_out_buf[pos++] = (uint8_t)SNMP_SYNTAX_SEQUENCE;
    pos += ber_write_len(&g_out_buf[pos], msg_data_len);
    pos += ber_encode_int_at(&g_out_buf[pos], (int32_t)version);

    g_out_buf[pos++] = (uint8_t)SNMP_SYNTAX_OCTETS;
    pos += ber_write_len(&g_out_buf[pos], comm_len);
    if (comm_len > 0u) {
        copy_bytes(&g_out_buf[pos], g_io_buf, comm_len);
        pos += comm_len;
    }

    /* Per BuildMessage(): downgrade GetBulk to GetNext for SNMPv1. */
    if (pdu_type == SNMP_PDU_GETBULK && version == 0u) {
        g_out_buf[pos++] = (uint8_t)SNMP_PDU_GETNEXT;
    } else {
        g_out_buf[pos++] = (uint8_t)pdu_type;
    }
    pos += ber_write_len(&g_out_buf[pos], pdu_data_len);
    pos += ber_encode_int_at(&g_out_buf[pos], (int32_t)req_id);
    pos += ber_encode_int_at(&g_out_buf[pos], 0);
    pos += ber_encode_int_at(&g_out_buf[pos], 0);

    g_out_buf[pos++] = (uint8_t)SNMP_SYNTAX_SEQUENCE;
    pos += ber_write_len(&g_out_buf[pos], vb_data_len);
    if (oid_len > 0u) {
        g_out_buf[pos++] = (uint8_t)SNMP_SYNTAX_SEQUENCE;
        pos += ber_write_len(&g_out_buf[pos], vb_item_data_len);
        pos += ber_encode_oid_at(&g_out_buf[pos], WSNMP_OUT_BUF_SIZE - pos, g_oid_buf, oid_len);
        g_out_buf[pos++] = (uint8_t)SNMP_SYNTAX_NULL;
        g_out_buf[pos++] = 0x00u;
    }

    g_stats.encodedMsgs++;
    return pos;
}

/*
 * Mirrors ParsePduHdr() in wsnmp_bn.c.
 * Reads g_io_buf[0..msg_len) and writes version, pdu_type, req_id as u32 LE
 * words into g_out_buf[0..12). Returns 0 on success, or non-zero errcode.
 */
WASM_EXPORT uint32_t wsnmp_ber_parse_pdu_hdr(uint32_t msg_len) {
    uint32_t pos = 0u;
    int32_t pdu_len;
    int32_t comm_len;
    uint32_t version = 0u;
    uint32_t pdu_type = 0u;
    uint32_t req_id = 0u;
    int32_t vlen;
    int32_t rlen;
    int32_t i;
    uint32_t sign;

    if (msg_len == 0u || msg_len > WSNMP_IO_BUF_SIZE) {
        g_stats.berErrors++;
        return 1u;
    }
    if (g_io_buf[pos++] != SNMP_SYNTAX_SEQUENCE) {
        g_stats.berErrors++;
        return 2u;
    }
    pdu_len = ber_parse_len(g_io_buf, &pos, msg_len);
    if (pdu_len < 0 || pos + (uint32_t)pdu_len > msg_len) {
        g_stats.berErrors++;
        return 3u;
    }
    msg_len = pos + (uint32_t)pdu_len;

    if (pos >= msg_len || g_io_buf[pos++] != SNMP_SYNTAX_INT) {
        g_stats.berErrors++;
        return 5u;
    }
    vlen = ber_parse_len(g_io_buf, &pos, msg_len);
    if (vlen < 1 || vlen > 4 || pos + (uint32_t)vlen > msg_len) {
        g_stats.berErrors++;
        return 5u;
    }
    for (i = 0; i < vlen; i++) {
        version = (version << 8) | g_io_buf[pos++];
    }

    if (pos >= msg_len || !wsnmp_ber_is_valid_type(g_io_buf[pos++])) {
        g_stats.berErrors++;
        return 6u;
    }
    comm_len = ber_parse_len(g_io_buf, &pos, msg_len);
    if (comm_len < 0 || pos + (uint32_t)comm_len > msg_len) {
        g_stats.berErrors++;
        return 7u;
    }
    pos += (uint32_t)comm_len;

    if (pos >= msg_len || !wsnmp_ber_is_valid_type(g_io_buf[pos])) {
        g_stats.berErrors++;
        return 9u;
    }
    pdu_type = g_io_buf[pos++];
    if (pdu_type == SNMP_PDU_V1TRAP) {
        req_id = 0u;
    } else {
        if (ber_parse_len(g_io_buf, &pos, msg_len) < 0) {
            g_stats.berErrors++;
            return 10u;
        }
        if (pos >= msg_len || g_io_buf[pos++] != SNMP_SYNTAX_INT) {
            g_stats.berErrors++;
            return 11u;
        }
        rlen = ber_parse_len(g_io_buf, &pos, msg_len);
        if (rlen < 1 || rlen > 4 || pos + (uint32_t)rlen > msg_len) {
            g_stats.berErrors++;
            return 11u;
        }
        sign = (g_io_buf[pos] & 0x80u) == 0u ? 0x00u : 0xFFu;
        for (i = 0; i < rlen; i++) {
            req_id = (req_id << 8) | g_io_buf[pos++];
        }
        for (i = rlen; i < 4; i++) {
            req_id += (sign << ((uint32_t)i * 8u));
        }
    }

    g_out_buf[0] = (uint8_t)(version & 0xFFu);
    g_out_buf[1] = (uint8_t)((version >> 8) & 0xFFu);
    g_out_buf[2] = (uint8_t)((version >> 16) & 0xFFu);
    g_out_buf[3] = (uint8_t)((version >> 24) & 0xFFu);
    g_out_buf[4] = (uint8_t)(pdu_type & 0xFFu);
    g_out_buf[5] = (uint8_t)((pdu_type >> 8) & 0xFFu);
    g_out_buf[6] = (uint8_t)((pdu_type >> 16) & 0xFFu);
    g_out_buf[7] = (uint8_t)((pdu_type >> 24) & 0xFFu);
    g_out_buf[8] = (uint8_t)(req_id & 0xFFu);
    g_out_buf[9] = (uint8_t)((req_id >> 8) & 0xFFu);
    g_out_buf[10] = (uint8_t)((req_id >> 16) & 0xFFu);
    g_out_buf[11] = (uint8_t)((req_id >> 24) & 0xFFu);
    g_stats.decodedMsgs++;
    return 0u;
}

/* ------------------------------------------------------------------ */
/* OID string helpers (wsnmp_ut.c)                                    */
/* ------------------------------------------------------------------ */

/* Parses dotted ASCII OID from g_io_buf[0..str_len) into g_oid_buf. Returns count or 0. */
WASM_EXPORT uint32_t wsnmp_str_to_oid(uint32_t str_len) {
    uint32_t i = 0u;
    uint32_t comp = 0u;
    if (str_len == 0u || str_len >= MAXOBJIDSTRSIZE || str_len > WSNMP_IO_BUF_SIZE) {
        return 0u;
    }
    if (g_io_buf[0] == (uint8_t)'.') {
        i = 1u;
    }
    if (i >= str_len) {
        return 0u;
    }
    while (i < str_len) {
        uint32_t val = 0u;
        uint32_t digits = 0u;
        if (comp >= MAXOBJIDSIZE) {
            return 0u;
        }
        while (i < str_len && g_io_buf[i] != (uint8_t)'.' && g_io_buf[i] != 0u) {
            uint8_t ch = g_io_buf[i];
            uint32_t d;
            if (ch < (uint8_t)'0' || ch > (uint8_t)'9') {
                return 0u;
            }
            d = (uint32_t)(ch - (uint8_t)'0');
            if (val > 429496729u || (val == 429496729u && d > 5u)) {
                return 0u;
            }
            val = val * 10u + d;
            digits++;
            i++;
        }
        if (digits == 0u) {
            return 0u;
        }
        g_oid_buf[comp++] = val;
        if (i < str_len && g_io_buf[i] == 0u) {
            break;
        }
        if (i < str_len && g_io_buf[i] == (uint8_t)'.') {
            i++;
            /* Trailing dot treated as .0 per wsnmp_ut.c comment. */
            if (i == str_len || g_io_buf[i] == 0u) {
                if (comp >= MAXOBJIDSIZE) {
                    return 0u;
                }
                g_oid_buf[comp++] = 0u;
                break;
            }
        }
    }
    if (comp < 2u) {
        return 0u;
    }
    return comp;
}

/* Formats g_oid_buf[0..oid_len) as dotted ASCII string in g_out_buf. Returns length or 0. */
WASM_EXPORT uint32_t wsnmp_oid_to_str(uint32_t oid_len) {
    uint32_t pos = 0u;
    uint32_t i;
    uint8_t rev[12];
    if (oid_len == 0u || oid_len > MAXOBJIDSIZE) {
        return 0u;
    }
    for (i = 0u; i < oid_len; i++) {
        uint32_t v = g_oid_buf[i];
        uint32_t n = 0u;
        if (i > 0u) {
            if (pos + 1u >= WSNMP_OUT_BUF_SIZE) {
                return 0u;
            }
            g_out_buf[pos++] = (uint8_t)'.';
        }
        if (v == 0u) {
            rev[n++] = (uint8_t)'0';
        } else {
            while (v > 0u) {
                uint32_t q = v / 10u;
                uint32_t r = v - q * 10u;
                rev[n++] = (uint8_t)('0' + r);
                v = q;
            }
        }
        if (pos + n >= WSNMP_OUT_BUF_SIZE) {
            return 0u;
        }
        while (n > 0u) {
            n--;
            g_out_buf[pos++] = rev[n];
        }
    }
    g_out_buf[pos] = 0u;
    return pos;
}

/* ------------------------------------------------------------------ */
/* Classifiers, defaults, and statistics                              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t wsnmp_is_v2_pdu_type(uint32_t pdu_type) {
    return is_valid_v2_pdu_type_internal(pdu_type);
}

WASM_EXPORT uint32_t wsnmp_classify_pdu_type(uint32_t pdu_type) {
    switch (pdu_type) {
    case SNMP_PDU_GET:      return 1u;
    case SNMP_PDU_GETNEXT:  return 2u;
    case SNMP_PDU_RESPONSE: return 3u;
    case SNMP_PDU_SET:      return 4u;
    case SNMP_PDU_V1TRAP:   return 5u;
    case SNMP_PDU_GETBULK:  return 6u;
    case SNMP_PDU_INFORM:   return 7u;
    case SNMP_PDU_TRAP:     return 8u;
    default:                return 0u;
    }
}

WASM_EXPORT uint32_t wsnmp_classify_pdu_error(uint32_t err_status) {
    if (err_status == SNMP_ERROR_NOERROR) {
        return 0u;
    }
    if (err_status <= SNMP_ERROR_GENERR) {
        return 1u; /* SNMPv1/v2 common error */
    }
    if (err_status <= SNMP_ERROR_INCONSISTENTNAME) {
        return 2u; /* SNMPv2-only error */
    }
    return 3u; /* unknown */
}

WASM_EXPORT uint32_t wsnmp_classify_api_error(uint32_t err_code) {
    if (err_code == SNMPAPI_SUCCESS) {
        return 0u;
    }
    if (err_code == SNMPAPI_FAILURE) {
        return 1u;
    }
    if (err_code >= SNMPAPI_ALLOC_ERROR && err_code <= SNMPAPI_HWND_INVALID) {
        return 2u; /* API error */
    }
    if (err_code >= SNMPAPI_TL_NOT_INITIALIZED && err_code <= SNMPAPI_TL_OTHER) {
        return 3u; /* transport layer error */
    }
    return 4u; /* other/unknown */
}

WASM_EXPORT uint32_t wsnmp_get_default(uint32_t selector) {
    switch (selector) {
    case 0u:  return SNMP_MAJOR_VERSION;
    case 1u:  return SNMP_MINOR_VERSION;
    case 2u:  return SNMP_SUPPORT_LEVEL;
    case 3u:  return SNMPAPI_UNTRANSLATED_V1;
    case 4u:  return SNMPAPI_ON;
    case 5u:  return DEFTIMEOUT;
    case 6u:  return DEFRETRY;
    case 7u:  return IP_SNMP_PORT;
    case 8u:  return IP_TRAP_PORT;
    case 9u:  return IPX_SNMP_PORT;
    case 10u: return IPX_TRAP_PORT;
    case 11u: return DEFSESSIONS;
    case 12u: return DEFVBLS;
    case 13u: return DEFPDUS;
    case 14u: return DEFENTITIES;
    case 15u: return DEFCONTEXTS;
    case 16u: return DEFMSGS;
    case 17u: return DEFTRAPS;
    case 18u: return DEFAGENTS;
    case 19u: return SNMP_VENDOR_ENTERPRISE;
    case 20u: return MAXOBJIDSIZE;
    case 21u: return MAXOBJIDSTRSIZE;
    default:  return 0u;
    }
}

WASM_EXPORT uint32_t wsnmp_get_stat(uint32_t selector) {
    uint32_t count = 0u;
    uint32_t i;
    if (selector == 0u) {
        for (i = 0u; i < MAX_SESSIONS; i++) {
            if (g_sessions[i].used != 0u) {
                count++;
            }
        }
        return count;
    }
    if (selector == 1u) {
        for (i = 0u; i < MAX_ENTITIES; i++) {
            if (g_entities[i].session != 0u) {
                count++;
            }
        }
        return count;
    }
    if (selector == 2u) {
        for (i = 0u; i < MAX_CONTEXTS; i++) {
            if (g_contexts[i].session != 0u) {
                count++;
            }
        }
        return count;
    }
    if (selector == 3u) {
        for (i = 0u; i < MAX_VBLS; i++) {
            if (g_vbls[i].session != 0u) {
                count++;
            }
        }
        return count;
    }
    if (selector == 4u) {
        for (i = 0u; i < MAX_PDUS; i++) {
            if (g_pdus[i].session != 0u) {
                count++;
            }
        }
        return count;
    }
    if (selector == 5u) return g_stats.encodedMsgs;
    if (selector == 6u) return g_stats.decodedMsgs;
    if (selector == 7u) return g_stats.berErrors;
    if (selector == 8u) return g_stats.oidEncoded;
    if (selector == 9u) return g_stats.oidDecoded;
    return str_len_bounded(g_out_buf, WSNMP_OUT_BUF_SIZE);
}
