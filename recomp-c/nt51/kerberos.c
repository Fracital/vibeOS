/*
 * NT 5.1 (Windows XP SP1) kerberos.dll / Kerberos 5 ASN.1 core ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - ds/security/protocols/kerberos/inc/kerberr.h:
 *       KERBERR, KDC_ERR_*, KRB_AP_ERR_*, KRB_ERR_*
 *   - ds/security/protocols/kerberos/inc/kerbcomm.h:
 *       KRB_AS_REQ..KRB_ERROR message types, KERB_KDC_PORT, KERB_KPASSWD_PORT,
 *       KERB_PKINIT_CLIENT_NAME_MISMATCH, STATUS_USER2USER_REQUIRED
 *   - ds/security/protocols/kerberos/common2/tickets.cxx:
 *       KerbMapKerbError, KerbConvertFlagsToUlong,
 *       KerbConvertUlongToFlagUlong, KerbConvertGeneralizedTimeToLargeInt,
 *       KerbConvertLargeIntToGeneralizedTime
 *   - ds/security/protocols/kerberos/common2/names.cxx:
 *       KerbComparePrincipalNames, KerbCompareRealmNames
 *   - ds/security/protocols/kerberos/server/tktutil.cxx:
 *       Ticket flag derivation rules for TGS requests
 *   - public/sdk/inc/ntsecapi.h:
 *       KERB_TICKET_FLAGS_*, KRB_NT_*, KERB_ETYPE_*, KERB_CHECKSUM_*
 *   - public/sdk/inc/ntstatus.h & winerror.h:
 *       Exact NTSTATUS / HRESULT values returned by KerbMapKerbError
 *
 * Also implements RFC 4120 PrincipalName@REALM parse/format/compare,
 * GeneralizedTime ASN.1 pack/parse, minimal X.690 DER TLV KRB-ERROR,
 * AS-REQ, and AP-REQ header framing, and a static credential/ticket cache
 * pool with expiry and skew enforcement.
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t       BOOL;
typedef uint8_t       BYTE;
typedef uint16_t      WORD;
typedef int32_t       INT;
typedef int32_t       LONG;
typedef uint32_t      DWORD;
typedef uint32_t      NTSTATUS;
typedef int64_t       LONGLONG;
typedef uint64_t      ULONGLONG;
typedef BYTE *        LPBYTE;
typedef const BYTE *  LPCBYTE;
typedef char *        LPSTR;
typedef const char *  LPCSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Kerberos error codes (kerberr.h) ---- */

typedef LONG KERBERR;

#define KDC_ERR_NONE                          ((KERBERR)0x00)
#define KDC_ERR_NAME_EXP                      ((KERBERR)0x01)
#define KDC_ERR_SERVICE_EXP                   ((KERBERR)0x02)
#define KDC_ERR_BAD_PVNO                      ((KERBERR)0x03)
#define KDC_ERR_C_OLD_MAST_KVNO               ((KERBERR)0x04)
#define KDC_ERR_S_OLD_MAST_KVNO               ((KERBERR)0x05)
#define KDC_ERR_C_PRINCIPAL_UNKNOWN           ((KERBERR)0x06)
#define KDC_ERR_S_PRINCIPAL_UNKNOWN           ((KERBERR)0x07)
#define KDC_ERR_PRINCIPAL_NOT_UNIQUE          ((KERBERR)0x08)
#define KDC_ERR_NULL_KEY                      ((KERBERR)0x09)
#define KDC_ERR_CANNOT_POSTDATE               ((KERBERR)0x0A)
#define KDC_ERR_NEVER_VALID                   ((KERBERR)0x0B)
#define KDC_ERR_POLICY                        ((KERBERR)0x0C)
#define KDC_ERR_BADOPTION                     ((KERBERR)0x0D)
#define KDC_ERR_ETYPE_NOTSUPP                 ((KERBERR)0x0E)
#define KDC_ERR_SUMTYPE_NOSUPP                ((KERBERR)0x0F)
#define KDC_ERR_PADATA_TYPE_NOSUPP            ((KERBERR)0x10)
#define KDC_ERR_TRTYPE_NO_SUPP                ((KERBERR)0x11)
#define KDC_ERR_CLIENT_REVOKED                ((KERBERR)0x12)
#define KDC_ERR_SERVICE_REVOKED               ((KERBERR)0x13)
#define KDC_ERR_TGT_REVOKED                   ((KERBERR)0x14)
#define KDC_ERR_CLIENT_NOTYET                 ((KERBERR)0x15)
#define KDC_ERR_SERVICE_NOTYET                ((KERBERR)0x16)
#define KDC_ERR_KEY_EXPIRED                   ((KERBERR)0x17)
#define KDC_ERR_PREAUTH_FAILED                ((KERBERR)0x18)
#define KDC_ERR_PREAUTH_REQUIRED              ((KERBERR)0x19)
#define KDC_ERR_SERVER_NOMATCH                ((KERBERR)0x1A)
#define KDC_ERR_MUST_USE_USER2USER            ((KERBERR)0x1B)
#define KDC_ERR_PATH_NOT_ACCEPTED             ((KERBERR)0x1C)
#define KDC_ERR_SVC_UNAVAILABLE               ((KERBERR)0x1D)
#define KRB_AP_ERR_BAD_INTEGRITY              ((KERBERR)0x1F)
#define KRB_AP_ERR_TKT_EXPIRED                ((KERBERR)0x20)
#define KRB_AP_ERR_TKT_NYV                    ((KERBERR)0x21)
#define KRB_AP_ERR_REPEAT                     ((KERBERR)0x22)
#define KRB_AP_ERR_NOT_US                     ((KERBERR)0x23)
#define KRB_AP_ERR_BADMATCH                   ((KERBERR)0x24)
#define KRB_AP_ERR_SKEW                       ((KERBERR)0x25)
#define KRB_AP_ERR_BADADDR                    ((KERBERR)0x26)
#define KRB_AP_ERR_BADVERSION                 ((KERBERR)0x27)
#define KRB_AP_ERR_MSG_TYPE                   ((KERBERR)0x28)
#define KRB_AP_ERR_MODIFIED                   ((KERBERR)0x29)
#define KRB_AP_ERR_BADORDER                   ((KERBERR)0x2A)
#define KRB_AP_ERR_ILL_CR_TKT                 ((KERBERR)0x2B)
#define KRB_AP_ERR_BADKEYVER                  ((KERBERR)0x2C)
#define KRB_AP_ERR_NOKEY                      ((KERBERR)0x2D)
#define KRB_AP_ERR_MUT_FAIL                   ((KERBERR)0x2E)
#define KRB_AP_ERR_BADDIRECTION               ((KERBERR)0x2F)
#define KRB_AP_ERR_METHOD                     ((KERBERR)0x30)
#define KRB_AP_ERR_BADSEQ                     ((KERBERR)0x31)
#define KRB_AP_ERR_INAPP_CKSUM                ((KERBERR)0x32)
#define KRB_AP_PATH_NOT_ACCEPTED              ((KERBERR)0x33)
#define KRB_ERR_RESPONSE_TOO_BIG              ((KERBERR)0x34)
#define KRB_ERR_GENERIC                       ((KERBERR)0x3C)
#define KRB_ERR_FIELD_TOOLONG                 ((KERBERR)0x3D)
#define KDC_ERR_CLIENT_NOT_TRUSTED            ((KERBERR)0x3E)
#define KDC_ERR_KDC_NOT_TRUSTED               ((KERBERR)0x3F)
#define KDC_ERR_INVALID_SIG                   ((KERBERR)0x40)
#define KDC_ERR_KEY_TOO_WEAK                  ((KERBERR)0x41)
#define KDC_ERR_CERTIFICATE_MISMATCH          ((KERBERR)0x42)
#define KRB_AP_ERR_NO_TGT                     ((KERBERR)0x43)
#define KDC_ERR_WRONG_REALM                   ((KERBERR)0x44)
#define KRB_AP_ERR_USER_TO_USER_REQUIRED      ((KERBERR)0x45)
#define KDC_ERR_CANT_VERIFY_CERTIFICATE       ((KERBERR)0x46)
#define KDC_ERR_INVALID_CERTIFICATE           ((KERBERR)0x47)
#define KDC_ERR_REVOKED_CERTIFICATE           ((KERBERR)0x48)
#define KDC_ERR_REVOCATION_STATUS_UNKNOWN     ((KERBERR)0x49)
#define KDC_ERR_REVOCATION_STATUS_UNAVAILABLE ((KERBERR)0x4A)
#define KDC_ERR_CLIENT_NAME_MISMATCH          ((KERBERR)0x4B)
#define KDC_ERR_KDC_NAME_MISMATCH             ((KERBERR)0x4C)
#define KERB_PKINIT_CLIENT_NAME_MISMATCH      ((KERBERR)0x05)

#define KDC_ERR_MORE_DATA                     ((KERBERR)0x80000001)
#define KDC_ERR_NOT_RUNNING                   ((KERBERR)0x80000002)
#define KDC_ERR_NO_RESPONSE                   ((KERBERR)0x80000003)

/* ---- NTSTATUS / HRESULT values (ntstatus.h / winerror.h / kerbcomm.h) ---- */

#define STATUS_SUCCESS                   ((NTSTATUS)0x00000000U)
#define STATUS_INVALID_PARAMETER         ((NTSTATUS)0xC000000DU)
#define STATUS_NO_LOGON_SERVERS          ((NTSTATUS)0xC000005EU)
#define STATUS_NO_SUCH_USER              ((NTSTATUS)0xC0000064U)
#define STATUS_WRONG_PASSWORD            ((NTSTATUS)0xC000006AU)
#define STATUS_LOGON_FAILURE             ((NTSTATUS)0xC000006DU)
#define STATUS_ACCOUNT_RESTRICTION       ((NTSTATUS)0xC000006EU)
#define STATUS_PASSWORD_EXPIRED          ((NTSTATUS)0xC0000071U)
#define STATUS_ACCOUNT_DISABLED          ((NTSTATUS)0xC0000072U)
#define STATUS_INSUFFICIENT_RESOURCES    ((NTSTATUS)0xC000009AU)
#define STATUS_NOT_SUPPORTED             ((NTSTATUS)0xC00000BBU)
#define STATUS_TIME_DIFFERENCE_AT_DC     ((NTSTATUS)0xC0000133U)
#define STATUS_NO_TRUST_SAM_ACCOUNT      ((NTSTATUS)0xC000018BU)
#define STATUS_TRUST_FAILURE             ((NTSTATUS)0xC0000190U)
#define STATUS_INVALID_BUFFER_SIZE       ((NTSTATUS)0xC0000206U)
#define STATUS_PKINIT_NAME_MISMATCH      ((NTSTATUS)0xC00002F9U)
#define STATUS_KDC_UNKNOWN_ETYPE         ((NTSTATUS)0xC00002FDU)
#define STATUS_NO_KERB_KEY               ((NTSTATUS)0xC0000322U)
#define STATUS_USER2USER_REQUIRED        ((NTSTATUS)0xC0000408U)
#define SEC_E_WRONG_PRINCIPAL            ((NTSTATUS)0x80090322U)
#define CRYPT_E_REVOKED                  ((NTSTATUS)0x80092010U)
#define CRYPT_E_NO_REVOCATION_CHECK      ((NTSTATUS)0x80092012U)
#define CRYPT_E_REVOCATION_OFFLINE       ((NTSTATUS)0x80092013U)
#define TRUST_E_SYSTEM_ERROR             ((NTSTATUS)0x80096001U)

/* ---- Message types & protocol constants (kerbcomm.h) ---- */

#define KERB_PVNO       5U
#define KERB_KDC_PORT   88U
#define KERB_KPASSWD_PORT 464U

#define KRB_AS_REQ      10U
#define KRB_AS_REP      11U
#define KRB_TGS_REQ     12U
#define KRB_TGS_REP     13U
#define KRB_AP_REQ      14U
#define KRB_AP_REP      15U
#define KRB_TGT_REQ     16U
#define KRB_TGT_REP     17U
#define KRB_SAFE        20U
#define KRB_PRIV        21U
#define KRB_CRED        22U
#define KRB_ERROR       30U

/* ---- Ticket flags (public/sdk/inc/ntsecapi.h) ---- */

#define KERB_TICKET_FLAGS_reserved          0x80000000U
#define KERB_TICKET_FLAGS_forwardable       0x40000000U
#define KERB_TICKET_FLAGS_forwarded         0x20000000U
#define KERB_TICKET_FLAGS_proxiable         0x10000000U
#define KERB_TICKET_FLAGS_proxy             0x08000000U
#define KERB_TICKET_FLAGS_may_postdate      0x04000000U
#define KERB_TICKET_FLAGS_postdated         0x02000000U
#define KERB_TICKET_FLAGS_invalid           0x01000000U
#define KERB_TICKET_FLAGS_renewable         0x00800000U
#define KERB_TICKET_FLAGS_initial           0x00400000U
#define KERB_TICKET_FLAGS_pre_authent       0x00200000U
#define KERB_TICKET_FLAGS_hw_authent        0x00100000U
#define KERB_TICKET_FLAGS_ok_as_delegate    0x00040000U
#define KERB_TICKET_FLAGS_name_canonicalize 0x00010000U
#define KERB_TICKET_FLAGS_reserved1         0x00000001U

#define KERB_TICKET_FLAGS_KNOWN_MASK ( \
    KERB_TICKET_FLAGS_forwardable | \
    KERB_TICKET_FLAGS_forwarded | \
    KERB_TICKET_FLAGS_proxiable | \
    KERB_TICKET_FLAGS_proxy | \
    KERB_TICKET_FLAGS_may_postdate | \
    KERB_TICKET_FLAGS_postdated | \
    KERB_TICKET_FLAGS_invalid | \
    KERB_TICKET_FLAGS_renewable | \
    KERB_TICKET_FLAGS_initial | \
    KERB_TICKET_FLAGS_pre_authent | \
    KERB_TICKET_FLAGS_hw_authent | \
    KERB_TICKET_FLAGS_ok_as_delegate | \
    KERB_TICKET_FLAGS_name_canonicalize )

/* ---- KDC options subset (RFC 4120 section 5.4.1) ---- */

#define KERB_KDC_OPT_forwardable     0x40000000U
#define KERB_KDC_OPT_forwarded       0x20000000U
#define KERB_KDC_OPT_proxiable       0x10000000U
#define KERB_KDC_OPT_proxy           0x08000000U
#define KERB_KDC_OPT_allow_postdate  0x04000000U
#define KERB_KDC_OPT_postdated       0x02000000U
#define KERB_KDC_OPT_renewable       0x00800000U
#define KERB_KDC_OPT_canonicalize    0x00010000U
#define KERB_KDC_OPT_renewable_ok    0x00000010U
#define KERB_KDC_OPT_enc_tkt_in_skey 0x00000008U
#define KERB_KDC_OPT_renew           0x00000002U
#define KERB_KDC_OPT_validate        0x00000001U

/* ---- Principal name types (ntsecapi.h) ---- */

#define KRB_NT_UNKNOWN              0
#define KRB_NT_PRINCIPAL            1
#define KRB_NT_SRV_INST             2
#define KRB_NT_SRV_HST              3
#define KRB_NT_SRV_XHST             4
#define KRB_NT_UID                  5
#define KRB_NT_ENTERPRISE_PRINCIPAL 10
#define KRB_NT_MS_PRINCIPAL         (-128)
#define KRB_NT_MS_PRINCIPAL_AND_ID  (-129)
#define KRB_NT_ENT_PRINCIPAL_AND_ID (-130)
#define KRB_NT_PRINCIPAL_AND_ID     (-131)
#define KRB_NT_SRV_INST_AND_ID      (-132)

/* ---- Encryption types (ntsecapi.h) ---- */

#define KERB_ETYPE_NULL            0
#define KERB_ETYPE_DES_CBC_CRC     1
#define KERB_ETYPE_DES_CBC_MD4     2
#define KERB_ETYPE_DES_CBC_MD5     3
#define KERB_ETYPE_DES_CBC_MD5_NT  20
#define KERB_ETYPE_RC4_HMAC_NT     23
#define KERB_ETYPE_RC4_HMAC_NT_EXP 24

/* ---- ASN.1 / DER tags ---- */

#define ASN1_TAG_INTEGER         0x02U
#define ASN1_TAG_BIT_STRING      0x03U
#define ASN1_TAG_OCTET_STRING    0x04U
#define ASN1_TAG_GENERAL_STRING  0x1BU
#define ASN1_TAG_GENERALIZED_TIME 0x18U
#define ASN1_TAG_SEQUENCE        0x30U
#define ASN1_APP_TAG(n)          ((BYTE)(0x60U | ((n) & 0x1FU)))
#define ASN1_CTX_TAG(n)          ((BYTE)(0xA0U | ((n) & 0x1FU)))

/* ---- Static pools & scratch buffer ---- */

#define KERB_SCRATCH_SIZE        8192U
#define KERB_PRINCIPAL_POOL_MAX  16
#define KERB_MAX_COMPONENTS      4
#define KERB_MAX_COMP_LEN        128U
#define KERB_MAX_REALM_LEN       128U
#define KERB_TKT_CACHE_MAX       32
#define KERB_MAX_TICKET_BYTES    512U

static BYTE g_scratch[KERB_SCRATCH_SIZE];
static KERBERR g_last_error = KDC_ERR_NONE;

typedef struct {
    BOOL  used;
    LONG  name_type;
    DWORD comp_count;
    DWORD comp_len[KERB_MAX_COMPONENTS];
    BYTE  comp[KERB_MAX_COMPONENTS][KERB_MAX_COMP_LEN];
    DWORD realm_len;
    BYTE  realm[KERB_MAX_REALM_LEN];
} KERB_PRINCIPAL_ENTRY;

static KERB_PRINCIPAL_ENTRY g_principals[KERB_PRINCIPAL_POOL_MAX];

typedef struct {
    BOOL     used;
    DWORD    flags;
    LONG     etype;
    LONGLONG auth_time;
    LONGLONG start_time;
    LONGLONG end_time;
    LONGLONG renew_till;
    LONG     client_name_type;
    DWORD    client_comp_count;
    DWORD    client_comp_len[KERB_MAX_COMPONENTS];
    BYTE     client_comp[KERB_MAX_COMPONENTS][KERB_MAX_COMP_LEN];
    DWORD    client_realm_len;
    BYTE     client_realm[KERB_MAX_REALM_LEN];
    LONG     server_name_type;
    DWORD    server_comp_count;
    DWORD    server_comp_len[KERB_MAX_COMPONENTS];
    BYTE     server_comp[KERB_MAX_COMPONENTS][KERB_MAX_COMP_LEN];
    DWORD    server_realm_len;
    BYTE     server_realm[KERB_MAX_REALM_LEN];
    DWORD    ticket_len;
    BYTE     ticket_data[KERB_MAX_TICKET_BYTES];
} KERB_CACHE_ENTRY;

static KERB_CACHE_ENTRY g_cache[KERB_TKT_CACHE_MAX];

/* ---- Freestanding memory & ASCII helpers ---- */

static void kerb_zero(void *dst, DWORD n) {
    BYTE *p = (BYTE *)dst;
    for (DWORD i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void kerb_copy(void *dst, const void *src, DWORD n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (DWORD i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static DWORD kerb_strlen(LPCSTR s) {
    DWORD n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static BYTE kerb_ascii_upper(BYTE c) {
    if (c >= (BYTE)'a' && c <= (BYTE)'z') {
        return (BYTE)(c - ((BYTE)'a' - (BYTE)'A'));
    }
    return c;
}

static BOOL kerb_memeq(const BYTE *a, const BYTE *b, DWORD n) {
    for (DWORD i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOL kerb_memeq_ci(const BYTE *a, const BYTE *b, DWORD n) {
    for (DWORD i = 0; i < n; i++) {
        if (kerb_ascii_upper(a[i]) != kerb_ascii_upper(b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

static DWORD kerb_copy_str_out(LPCSTR s, BYTE *outBuf, DWORD outCap) {
    DWORD n = kerb_strlen(s);
    if (!outBuf || outCap == 0) {
        return n;
    }
    DWORD toCopy = (n < outCap - 1U) ? n : (outCap - 1U);
    kerb_copy(outBuf, s, toCopy);
    outBuf[toCopy] = 0;
    return toCopy;
}

static BOOL kerb_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9') ? TRUE : FALSE;
}

static BOOL kerb_parse_digits(const BYTE *p, DWORD count, INT *outVal) {
    INT v = 0;
    for (DWORD i = 0; i < count; i++) {
        if (!kerb_is_digit(p[i])) {
            return FALSE;
        }
        v = v * 10 + (INT)(p[i] - (BYTE)'0');
    }
    *outVal = v;
    return TRUE;
}

static void kerb_write_digits(BYTE *p, DWORD count, INT val) {
    INT v = val;
    if (v < 0) {
        v = 0;
    }
    for (DWORD i = count; i > 0; i--) {
        p[i - 1U] = (BYTE)('0' + (v % 10));
        v /= 10;
    }
}

/* ---- Scratch buffer exports ---- */

WASM_EXPORT BYTE *KerbGetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD KerbGetScratchSize(void) {
    return KERB_SCRATCH_SIZE;
}

WASM_EXPORT KERBERR KerbGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void KerbSetLastError(KERBERR err) {
    g_last_error = err;
}

/* ---- Error mapping (common2/tickets.cxx KerbMapKerbError) ---- */

WASM_EXPORT BOOL KerbIsSuccess(KERBERR kerbError) {
    return (kerbError == KDC_ERR_NONE) ? TRUE : FALSE;
}

WASM_EXPORT BOOL KerbIsRetryableError(KERBERR kerbError) {
    switch (kerbError) {
    case KDC_ERR_PREAUTH_REQUIRED:
    case KDC_ERR_SVC_UNAVAILABLE:
    case KRB_ERR_RESPONSE_TOO_BIG:
    case KDC_ERR_MORE_DATA:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT NTSTATUS KerbMapKerbError(KERBERR kerbError) {
    switch (kerbError) {
    case KDC_ERR_NONE:
        return STATUS_SUCCESS;
    case KDC_ERR_CLIENT_REVOKED:
        return STATUS_ACCOUNT_DISABLED;
    case KDC_ERR_KEY_EXPIRED:
        return STATUS_PASSWORD_EXPIRED;
    case KRB_ERR_GENERIC:
        return STATUS_INSUFFICIENT_RESOURCES;
    case KRB_AP_ERR_SKEW:
    case KRB_AP_ERR_TKT_NYV:
    case KRB_AP_ERR_TKT_EXPIRED:
        return STATUS_TIME_DIFFERENCE_AT_DC;
    case KDC_ERR_POLICY:
        return STATUS_ACCOUNT_RESTRICTION;
    case KDC_ERR_C_PRINCIPAL_UNKNOWN:
        return STATUS_NO_SUCH_USER;
    case KDC_ERR_S_PRINCIPAL_UNKNOWN:
        return STATUS_NO_TRUST_SAM_ACCOUNT;
    case KRB_AP_ERR_MODIFIED:
    case KDC_ERR_PREAUTH_FAILED:
        return STATUS_WRONG_PASSWORD;
    case KRB_ERR_RESPONSE_TOO_BIG:
        return STATUS_INVALID_BUFFER_SIZE;
    case KDC_ERR_PADATA_TYPE_NOSUPP:
        return STATUS_NOT_SUPPORTED;
    case KRB_AP_ERR_NOT_US:
        return SEC_E_WRONG_PRINCIPAL;
    case KDC_ERR_SVC_UNAVAILABLE:
    case KDC_ERR_WRONG_REALM:
        return STATUS_NO_LOGON_SERVERS;
    case KDC_ERR_CANT_VERIFY_CERTIFICATE:
        return TRUST_E_SYSTEM_ERROR;
    case KDC_ERR_INVALID_CERTIFICATE:
        return STATUS_INVALID_PARAMETER;
    case KDC_ERR_REVOKED_CERTIFICATE:
        return CRYPT_E_REVOKED;
    case KDC_ERR_REVOCATION_STATUS_UNKNOWN:
        return CRYPT_E_NO_REVOCATION_CHECK;
    case KDC_ERR_REVOCATION_STATUS_UNAVAILABLE:
        return CRYPT_E_REVOCATION_OFFLINE;
    case KDC_ERR_CLIENT_NAME_MISMATCH:
    case KERB_PKINIT_CLIENT_NAME_MISMATCH:
    case KDC_ERR_KDC_NAME_MISMATCH:
        return STATUS_PKINIT_NAME_MISMATCH;
    case KDC_ERR_PATH_NOT_ACCEPTED:
        return STATUS_TRUST_FAILURE;
    case KDC_ERR_ETYPE_NOTSUPP:
        return STATUS_KDC_UNKNOWN_ETYPE;
    case KDC_ERR_MUST_USE_USER2USER:
    case KRB_AP_ERR_USER_TO_USER_REQUIRED:
        return STATUS_USER2USER_REQUIRED;
    case KRB_AP_ERR_NOKEY:
        return STATUS_NO_KERB_KEY;
    default:
        return STATUS_LOGON_FAILURE;
    }
}

WASM_EXPORT DWORD KerbErrorNameA(KERBERR kerbError, BYTE *outBuf, DWORD outCap) {
    LPCSTR name;
    switch (kerbError) {
    case KDC_ERR_NONE:                          name = "KDC_ERR_NONE"; break;
    case KDC_ERR_NAME_EXP:                      name = "KDC_ERR_NAME_EXP"; break;
    case KDC_ERR_SERVICE_EXP:                   name = "KDC_ERR_SERVICE_EXP"; break;
    case KDC_ERR_BAD_PVNO:                      name = "KDC_ERR_BAD_PVNO"; break;
    case KDC_ERR_C_OLD_MAST_KVNO:               name = "KDC_ERR_C_OLD_MAST_KVNO"; break;
    case KDC_ERR_S_OLD_MAST_KVNO:               name = "KDC_ERR_S_OLD_MAST_KVNO"; break;
    case KDC_ERR_C_PRINCIPAL_UNKNOWN:           name = "KDC_ERR_C_PRINCIPAL_UNKNOWN"; break;
    case KDC_ERR_S_PRINCIPAL_UNKNOWN:           name = "KDC_ERR_S_PRINCIPAL_UNKNOWN"; break;
    case KDC_ERR_PRINCIPAL_NOT_UNIQUE:          name = "KDC_ERR_PRINCIPAL_NOT_UNIQUE"; break;
    case KDC_ERR_NULL_KEY:                      name = "KDC_ERR_NULL_KEY"; break;
    case KDC_ERR_CANNOT_POSTDATE:               name = "KDC_ERR_CANNOT_POSTDATE"; break;
    case KDC_ERR_NEVER_VALID:                   name = "KDC_ERR_NEVER_VALID"; break;
    case KDC_ERR_POLICY:                        name = "KDC_ERR_POLICY"; break;
    case KDC_ERR_BADOPTION:                     name = "KDC_ERR_BADOPTION"; break;
    case KDC_ERR_ETYPE_NOTSUPP:                 name = "KDC_ERR_ETYPE_NOTSUPP"; break;
    case KDC_ERR_SUMTYPE_NOSUPP:                name = "KDC_ERR_SUMTYPE_NOSUPP"; break;
    case KDC_ERR_PADATA_TYPE_NOSUPP:            name = "KDC_ERR_PADATA_TYPE_NOSUPP"; break;
    case KDC_ERR_TRTYPE_NO_SUPP:                name = "KDC_ERR_TRTYPE_NO_SUPP"; break;
    case KDC_ERR_CLIENT_REVOKED:                name = "KDC_ERR_CLIENT_REVOKED"; break;
    case KDC_ERR_SERVICE_REVOKED:               name = "KDC_ERR_SERVICE_REVOKED"; break;
    case KDC_ERR_TGT_REVOKED:                   name = "KDC_ERR_TGT_REVOKED"; break;
    case KDC_ERR_CLIENT_NOTYET:                 name = "KDC_ERR_CLIENT_NOTYET"; break;
    case KDC_ERR_SERVICE_NOTYET:                name = "KDC_ERR_SERVICE_NOTYET"; break;
    case KDC_ERR_KEY_EXPIRED:                   name = "KDC_ERR_KEY_EXPIRED"; break;
    case KDC_ERR_PREAUTH_FAILED:                name = "KDC_ERR_PREAUTH_FAILED"; break;
    case KDC_ERR_PREAUTH_REQUIRED:              name = "KDC_ERR_PREAUTH_REQUIRED"; break;
    case KDC_ERR_SERVER_NOMATCH:                name = "KDC_ERR_SERVER_NOMATCH"; break;
    case KDC_ERR_MUST_USE_USER2USER:            name = "KDC_ERR_MUST_USE_USER2USER"; break;
    case KDC_ERR_PATH_NOT_ACCEPTED:             name = "KDC_ERR_PATH_NOT_ACCEPTED"; break;
    case KDC_ERR_SVC_UNAVAILABLE:               name = "KDC_ERR_SVC_UNAVAILABLE"; break;
    case KRB_AP_ERR_BAD_INTEGRITY:              name = "KRB_AP_ERR_BAD_INTEGRITY"; break;
    case KRB_AP_ERR_TKT_EXPIRED:                name = "KRB_AP_ERR_TKT_EXPIRED"; break;
    case KRB_AP_ERR_TKT_NYV:                    name = "KRB_AP_ERR_TKT_NYV"; break;
    case KRB_AP_ERR_REPEAT:                     name = "KRB_AP_ERR_REPEAT"; break;
    case KRB_AP_ERR_NOT_US:                     name = "KRB_AP_ERR_NOT_US"; break;
    case KRB_AP_ERR_BADMATCH:                   name = "KRB_AP_ERR_BADMATCH"; break;
    case KRB_AP_ERR_SKEW:                       name = "KRB_AP_ERR_SKEW"; break;
    case KRB_AP_ERR_BADADDR:                    name = "KRB_AP_ERR_BADADDR"; break;
    case KRB_AP_ERR_BADVERSION:                 name = "KRB_AP_ERR_BADVERSION"; break;
    case KRB_AP_ERR_MSG_TYPE:                   name = "KRB_AP_ERR_MSG_TYPE"; break;
    case KRB_AP_ERR_MODIFIED:                   name = "KRB_AP_ERR_MODIFIED"; break;
    case KRB_AP_ERR_BADORDER:                   name = "KRB_AP_ERR_BADORDER"; break;
    case KRB_AP_ERR_ILL_CR_TKT:                 name = "KRB_AP_ERR_ILL_CR_TKT"; break;
    case KRB_AP_ERR_BADKEYVER:                  name = "KRB_AP_ERR_BADKEYVER"; break;
    case KRB_AP_ERR_NOKEY:                      name = "KRB_AP_ERR_NOKEY"; break;
    case KRB_AP_ERR_MUT_FAIL:                   name = "KRB_AP_ERR_MUT_FAIL"; break;
    case KRB_AP_ERR_BADDIRECTION:               name = "KRB_AP_ERR_BADDIRECTION"; break;
    case KRB_AP_ERR_METHOD:                     name = "KRB_AP_ERR_METHOD"; break;
    case KRB_AP_ERR_BADSEQ:                     name = "KRB_AP_ERR_BADSEQ"; break;
    case KRB_AP_ERR_INAPP_CKSUM:                name = "KRB_AP_ERR_INAPP_CKSUM"; break;
    case KRB_AP_PATH_NOT_ACCEPTED:              name = "KRB_AP_PATH_NOT_ACCEPTED"; break;
    case KRB_ERR_RESPONSE_TOO_BIG:              name = "KRB_ERR_RESPONSE_TOO_BIG"; break;
    case KRB_ERR_GENERIC:                       name = "KRB_ERR_GENERIC"; break;
    case KRB_ERR_FIELD_TOOLONG:                 name = "KRB_ERR_FIELD_TOOLONG"; break;
    case KDC_ERR_CLIENT_NOT_TRUSTED:            name = "KDC_ERR_CLIENT_NOT_TRUSTED"; break;
    case KDC_ERR_KDC_NOT_TRUSTED:               name = "KDC_ERR_KDC_NOT_TRUSTED"; break;
    case KDC_ERR_INVALID_SIG:                   name = "KDC_ERR_INVALID_SIG"; break;
    case KDC_ERR_KEY_TOO_WEAK:                  name = "KDC_ERR_KEY_TOO_WEAK"; break;
    case KDC_ERR_CERTIFICATE_MISMATCH:          name = "KDC_ERR_CERTIFICATE_MISMATCH"; break;
    case KRB_AP_ERR_NO_TGT:                     name = "KRB_AP_ERR_NO_TGT"; break;
    case KDC_ERR_WRONG_REALM:                   name = "KDC_ERR_WRONG_REALM"; break;
    case KRB_AP_ERR_USER_TO_USER_REQUIRED:      name = "KRB_AP_ERR_USER_TO_USER_REQUIRED"; break;
    case KDC_ERR_CANT_VERIFY_CERTIFICATE:       name = "KDC_ERR_CANT_VERIFY_CERTIFICATE"; break;
    case KDC_ERR_INVALID_CERTIFICATE:           name = "KDC_ERR_INVALID_CERTIFICATE"; break;
    case KDC_ERR_REVOKED_CERTIFICATE:           name = "KDC_ERR_REVOKED_CERTIFICATE"; break;
    case KDC_ERR_REVOCATION_STATUS_UNKNOWN:     name = "KDC_ERR_REVOCATION_STATUS_UNKNOWN"; break;
    case KDC_ERR_REVOCATION_STATUS_UNAVAILABLE: name = "KDC_ERR_REVOCATION_STATUS_UNAVAILABLE"; break;
    case KDC_ERR_CLIENT_NAME_MISMATCH:          name = "KDC_ERR_CLIENT_NAME_MISMATCH"; break;
    case KDC_ERR_KDC_NAME_MISMATCH:             name = "KDC_ERR_KDC_NAME_MISMATCH"; break;
    case KDC_ERR_MORE_DATA:                     name = "KDC_ERR_MORE_DATA"; break;
    case KDC_ERR_NOT_RUNNING:                   name = "KDC_ERR_NOT_RUNNING"; break;
    case KDC_ERR_NO_RESPONSE:                   name = "KDC_ERR_NO_RESPONSE"; break;
    default:                                    name = "UNKNOWN_KERB_ERROR"; break;
    }
    return kerb_copy_str_out(name, outBuf, outCap);
}

/* ---- Ticket flags conversion & validation (tickets.cxx, tktutil.cxx) ---- */

WASM_EXPORT DWORD KerbConvertFlagsToUlong(const BYTE *bytes, DWORD bitLen) {
    DWORD output = 0;
    BYTE outBytes[4] = {0, 0, 0, 0};
    DWORD idx = 0;
    DWORD rem = (bitLen > 32U) ? 32U : bitLen;

    if (!bytes) {
        return 0;
    }

    DWORD pos = 3;
    while (rem > 7U) {
        outBytes[pos] = bytes[idx++];
        pos--;
        rem -= 8U;
    }
    if (rem != 0U) {
        BYTE mask = (BYTE)~((1U << (8U - rem)) - 1U);
        outBytes[pos] = (BYTE)(bytes[idx] & mask);
    }

    output = ((DWORD)outBytes[0]) |
             ((DWORD)outBytes[1] << 8) |
             ((DWORD)outBytes[2] << 16) |
             ((DWORD)outBytes[3] << 24);
    return output;
}

WASM_EXPORT DWORD KerbConvertUlongToFlagUlong(DWORD flag) {
    return ((flag & 0x000000FFU) << 24) |
           ((flag & 0x0000FF00U) << 8) |
           ((flag & 0x00FF0000U) >> 8) |
           ((flag & 0xFF000000U) >> 24);
}

WASM_EXPORT DWORD KerbConvertUlongToFlags(DWORD flags, BYTE *outBytes, DWORD outCap) {
    if (!outBytes || outCap < 4U) {
        return 0;
    }
    outBytes[0] = (BYTE)((flags >> 24) & 0xFFU);
    outBytes[1] = (BYTE)((flags >> 16) & 0xFFU);
    outBytes[2] = (BYTE)((flags >> 8) & 0xFFU);
    outBytes[3] = (BYTE)(flags & 0xFFU);
    return 4U;
}

WASM_EXPORT KERBERR KerbValidateTicketFlags(DWORD flags) {
    if ((flags & (KERB_TICKET_FLAGS_reserved | KERB_TICKET_FLAGS_reserved1)) != 0U) {
        return KDC_ERR_BADOPTION;
    }
    if ((flags & ~KERB_TICKET_FLAGS_KNOWN_MASK) != 0U) {
        return KDC_ERR_BADOPTION;
    }
    if ((flags & KERB_TICKET_FLAGS_invalid) != 0U &&
        (flags & KERB_TICKET_FLAGS_postdated) == 0U) {
        return KDC_ERR_BADOPTION;
    }
    return KDC_ERR_NONE;
}

WASM_EXPORT KERBERR KerbDeriveTgsFlags(
    DWORD sourceFlags,
    DWORD requestedOptions,
    DWORD *outFinalFlags
) {
    DWORD finalFlags = 0U;

    if (!outFinalFlags) {
        return KRB_ERR_GENERIC;
    }

    if ((requestedOptions & KERB_KDC_OPT_forwardable) != 0U) {
        if ((sourceFlags & KERB_TICKET_FLAGS_forwardable) == 0U) {
            return KDC_ERR_BADOPTION;
        }
        finalFlags |= KERB_TICKET_FLAGS_forwardable;
    }
    if ((requestedOptions & KERB_KDC_OPT_forwarded) != 0U) {
        if ((sourceFlags & KERB_TICKET_FLAGS_forwardable) == 0U) {
            return KDC_ERR_BADOPTION;
        }
        finalFlags |= KERB_TICKET_FLAGS_forwarded;
    }
    if ((sourceFlags & KERB_TICKET_FLAGS_forwarded) != 0U) {
        finalFlags |= KERB_TICKET_FLAGS_forwarded;
    }
    if ((sourceFlags & KERB_TICKET_FLAGS_pre_authent) != 0U) {
        finalFlags |= KERB_TICKET_FLAGS_pre_authent;
    }
    if ((requestedOptions & KERB_KDC_OPT_proxiable) != 0U) {
        if ((sourceFlags & KERB_TICKET_FLAGS_proxiable) == 0U) {
            return KDC_ERR_BADOPTION;
        }
        finalFlags |= KERB_TICKET_FLAGS_proxiable;
    }
    if ((requestedOptions & KERB_KDC_OPT_proxy) != 0U) {
        if ((sourceFlags & KERB_TICKET_FLAGS_proxiable) == 0U) {
            return KDC_ERR_BADOPTION;
        }
        finalFlags |= KERB_TICKET_FLAGS_proxy;
    }
    if ((requestedOptions & KERB_KDC_OPT_allow_postdate) != 0U) {
        if ((sourceFlags & KERB_TICKET_FLAGS_may_postdate) == 0U) {
            return KDC_ERR_CANNOT_POSTDATE;
        }
        finalFlags |= KERB_TICKET_FLAGS_may_postdate;
    }
    if ((requestedOptions & KERB_KDC_OPT_postdated) != 0U) {
        if ((sourceFlags & KERB_TICKET_FLAGS_may_postdate) == 0U) {
            return KDC_ERR_CANNOT_POSTDATE;
        }
        finalFlags |= (KERB_TICKET_FLAGS_postdated | KERB_TICKET_FLAGS_invalid);
    }
    if ((requestedOptions & KERB_KDC_OPT_validate) != 0U) {
        if ((sourceFlags & KERB_TICKET_FLAGS_invalid) == 0U) {
            return KDC_ERR_BADOPTION;
        }
        finalFlags |= (sourceFlags & ~KERB_TICKET_FLAGS_invalid);
    }
    if ((requestedOptions & (KERB_KDC_OPT_renewable | KERB_KDC_OPT_renew)) != 0U) {
        if ((sourceFlags & KERB_TICKET_FLAGS_renewable) == 0U) {
            return KDC_ERR_BADOPTION;
        }
        finalFlags |= KERB_TICKET_FLAGS_renewable;
    }
    if ((sourceFlags & KERB_TICKET_FLAGS_hw_authent) != 0U) {
        finalFlags |= KERB_TICKET_FLAGS_hw_authent;
    }
    if ((sourceFlags & KERB_TICKET_FLAGS_ok_as_delegate) != 0U) {
        finalFlags |= KERB_TICKET_FLAGS_ok_as_delegate;
    }

    *outFinalFlags = finalFlags;
    return KDC_ERR_NONE;
}

WASM_EXPORT KERBERR KerbIsTicketUsable(
    DWORD flags,
    DWORD requireFlags,
    DWORD forbidFlags,
    LONGLONG nowSec,
    LONGLONG startSec,
    LONGLONG endSec,
    INT skewSec
) {
    LONGLONG skew = (skewSec < 0) ? 0 : (LONGLONG)skewSec;

    if ((flags & KERB_TICKET_FLAGS_invalid) != 0U) {
        return KRB_AP_ERR_TKT_NYV;
    }
    if ((flags & requireFlags) != requireFlags) {
        return KDC_ERR_BADOPTION;
    }
    if ((flags & forbidFlags) != 0U) {
        return KDC_ERR_BADOPTION;
    }
    if (startSec > endSec) {
        return KDC_ERR_NEVER_VALID;
    }
    if (nowSec > endSec + skew) {
        return KRB_AP_ERR_TKT_EXPIRED;
    }
    if (nowSec + skew < startSec) {
        return KRB_AP_ERR_TKT_NYV;
    }
    return KDC_ERR_NONE;
}

/* ---- PrincipalName@REALM pool (names.cxx, RFC 4120 section 5.2.2) ---- */

WASM_EXPORT void KerbPrincipalPoolReset(void) {
    kerb_zero(g_principals, (DWORD)sizeof(g_principals));
}

WASM_EXPORT INT KerbPrincipalPoolAlloc(void) {
    for (INT i = 0; i < KERB_PRINCIPAL_POOL_MAX; i++) {
        if (!g_principals[i].used) {
            kerb_zero(&g_principals[i], (DWORD)sizeof(g_principals[i]));
            g_principals[i].used = TRUE;
            g_principals[i].name_type = KRB_NT_PRINCIPAL;
            return i;
        }
    }
    return -1;
}

WASM_EXPORT BOOL KerbPrincipalPoolFree(INT handle) {
    if (handle < 0 || handle >= KERB_PRINCIPAL_POOL_MAX) {
        return FALSE;
    }
    if (!g_principals[handle].used) {
        return FALSE;
    }
    kerb_zero(&g_principals[handle], (DWORD)sizeof(g_principals[handle]));
    return TRUE;
}

static BOOL kerb_valid_principal_handle(INT handle) {
    if (handle < 0 || handle >= KERB_PRINCIPAL_POOL_MAX) {
        return FALSE;
    }
    return g_principals[handle].used;
}

WASM_EXPORT KERBERR KerbPrincipalParseA(
    INT handle,
    const BYTE *text,
    DWORD textLen,
    LONG nameType
) {
    if (!kerb_valid_principal_handle(handle) || !text || textLen == 0U) {
        g_last_error = KRB_ERR_GENERIC;
        return KRB_ERR_GENERIC;
    }

    KERB_PRINCIPAL_ENTRY *e = &g_principals[handle];
    kerb_zero(e, (DWORD)sizeof(*e));
    e->used = TRUE;
    e->name_type = nameType;

    DWORD compIdx = 0U;
    DWORD compPos = 0U;
    BOOL inRealm = FALSE;
    DWORD realmPos = 0U;
    BOOL escaped = FALSE;

    for (DWORD i = 0; i < textLen; i++) {
        BYTE c = text[i];
        if (c == 0) {
            break;
        }
        if (escaped) {
            escaped = FALSE;
            if (inRealm) {
                if (realmPos >= KERB_MAX_REALM_LEN - 1U) {
                    g_last_error = KRB_ERR_FIELD_TOOLONG;
                    return KRB_ERR_FIELD_TOOLONG;
                }
                e->realm[realmPos++] = c;
            } else {
                if (compPos >= KERB_MAX_COMP_LEN - 1U) {
                    g_last_error = KRB_ERR_FIELD_TOOLONG;
                    return KRB_ERR_FIELD_TOOLONG;
                }
                e->comp[compIdx][compPos++] = c;
            }
            continue;
        }
        if (c == (BYTE)'\\') {
            escaped = TRUE;
            continue;
        }
        if (!inRealm && c == (BYTE)'/') {
            if (compPos == 0U || compIdx + 1U >= KERB_MAX_COMPONENTS) {
                g_last_error = KRB_ERR_GENERIC;
                return KRB_ERR_GENERIC;
            }
            e->comp_len[compIdx] = compPos;
            e->comp[compIdx][compPos] = 0;
            compIdx++;
            compPos = 0U;
            continue;
        }
        if (!inRealm && c == (BYTE)'@') {
            if (compPos == 0U) {
                g_last_error = KRB_ERR_GENERIC;
                return KRB_ERR_GENERIC;
            }
            e->comp_len[compIdx] = compPos;
            e->comp[compIdx][compPos] = 0;
            inRealm = TRUE;
            continue;
        }
        if (inRealm) {
            if (realmPos >= KERB_MAX_REALM_LEN - 1U) {
                g_last_error = KRB_ERR_FIELD_TOOLONG;
                return KRB_ERR_FIELD_TOOLONG;
            }
            e->realm[realmPos++] = c;
        } else {
            if (compPos >= KERB_MAX_COMP_LEN - 1U) {
                g_last_error = KRB_ERR_FIELD_TOOLONG;
                return KRB_ERR_FIELD_TOOLONG;
            }
            e->comp[compIdx][compPos++] = c;
        }
    }

    if (escaped) {
        g_last_error = KRB_ERR_GENERIC;
        return KRB_ERR_GENERIC;
    }

    if (inRealm) {
        if (realmPos == 0U) {
            g_last_error = KRB_ERR_GENERIC;
            return KRB_ERR_GENERIC;
        }
        e->realm[realmPos] = 0;
        e->realm_len = realmPos;
        e->comp_count = compIdx + 1U;
    } else {
        if (compPos == 0U) {
            g_last_error = KRB_ERR_GENERIC;
            return KRB_ERR_GENERIC;
        }
        e->comp_len[compIdx] = compPos;
        e->comp[compIdx][compPos] = 0;
        e->comp_count = compIdx + 1U;
    }

    g_last_error = KDC_ERR_NONE;
    return KDC_ERR_NONE;
}

WASM_EXPORT LONG KerbPrincipalGetNameType(INT handle) {
    if (!kerb_valid_principal_handle(handle)) {
        return KRB_NT_UNKNOWN;
    }
    return g_principals[handle].name_type;
}

WASM_EXPORT DWORD KerbPrincipalGetCompCount(INT handle) {
    if (!kerb_valid_principal_handle(handle)) {
        return 0U;
    }
    return g_principals[handle].comp_count;
}

WASM_EXPORT DWORD KerbPrincipalGetCompA(INT handle, DWORD idx, BYTE *outBuf, DWORD outCap) {
    if (!kerb_valid_principal_handle(handle)) {
        return 0U;
    }
    KERB_PRINCIPAL_ENTRY *e = &g_principals[handle];
    if (idx >= e->comp_count) {
        return 0U;
    }
    DWORD n = e->comp_len[idx];
    if (!outBuf || outCap == 0U) {
        return n;
    }
    DWORD toCopy = (n < outCap - 1U) ? n : (outCap - 1U);
    kerb_copy(outBuf, e->comp[idx], toCopy);
    outBuf[toCopy] = 0;
    return toCopy;
}

WASM_EXPORT DWORD KerbPrincipalGetRealmA(INT handle, BYTE *outBuf, DWORD outCap) {
    if (!kerb_valid_principal_handle(handle)) {
        return 0U;
    }
    KERB_PRINCIPAL_ENTRY *e = &g_principals[handle];
    DWORD n = e->realm_len;
    if (!outBuf || outCap == 0U) {
        return n;
    }
    DWORD toCopy = (n < outCap - 1U) ? n : (outCap - 1U);
    kerb_copy(outBuf, e->realm, toCopy);
    outBuf[toCopy] = 0;
    return toCopy;
}

WASM_EXPORT DWORD KerbPrincipalFormatA(INT handle, BYTE *outBuf, DWORD outCap) {
    if (!kerb_valid_principal_handle(handle) || !outBuf || outCap == 0U) {
        return 0U;
    }
    KERB_PRINCIPAL_ENTRY *e = &g_principals[handle];
    DWORD pos = 0U;
    DWORD limit = outCap - 1U;

    for (DWORD i = 0; i < e->comp_count; i++) {
        if (i > 0U && pos < limit) {
            outBuf[pos++] = (BYTE)'/';
        }
        for (DWORD j = 0; j < e->comp_len[i]; j++) {
            BYTE c = e->comp[i][j];
            if (c == (BYTE)'/' || c == (BYTE)'@' || c == (BYTE)'\\') {
                if (pos + 2U > limit) {
                    outBuf[pos] = 0;
                    return pos;
                }
                outBuf[pos++] = (BYTE)'\\';
                outBuf[pos++] = c;
            } else {
                if (pos >= limit) {
                    outBuf[pos] = 0;
                    return pos;
                }
                outBuf[pos++] = c;
            }
        }
    }

    if (e->realm_len > 0U && pos < limit) {
        outBuf[pos++] = (BYTE)'@';
        for (DWORD j = 0; j < e->realm_len && pos < limit; j++) {
            outBuf[pos++] = e->realm[j];
        }
    }

    outBuf[pos] = 0;
    return pos;
}

WASM_EXPORT BOOL KerbCompareRealmNamesA(
    const BYTE *a,
    DWORD aLen,
    const BYTE *b,
    DWORD bLen
) {
    if (!a || !b || aLen != bLen) {
        return FALSE;
    }
    return kerb_memeq_ci(a, b, aLen);
}

WASM_EXPORT BOOL KerbComparePrincipals(
    INT handleA,
    INT handleB,
    BOOL caseSensitiveRealm
) {
    if (!kerb_valid_principal_handle(handleA) || !kerb_valid_principal_handle(handleB)) {
        return FALSE;
    }
    KERB_PRINCIPAL_ENTRY *a = &g_principals[handleA];
    KERB_PRINCIPAL_ENTRY *b = &g_principals[handleB];

    if (a->comp_count != b->comp_count) {
        return FALSE;
    }
    for (DWORD i = 0; i < a->comp_count; i++) {
        if (a->comp_len[i] != b->comp_len[i]) {
            return FALSE;
        }
        if (!kerb_memeq_ci(a->comp[i], b->comp[i], a->comp_len[i])) {
            return FALSE;
        }
    }
    if (a->realm_len != b->realm_len) {
        return FALSE;
    }
    if (a->realm_len > 0U) {
        if (caseSensitiveRealm) {
            return kerb_memeq(a->realm, b->realm, a->realm_len);
        }
        return kerb_memeq_ci(a->realm, b->realm, a->realm_len);
    }
    return TRUE;
}

WASM_EXPORT BOOL KerbIsTgtPrincipal(INT handle) {
    if (!kerb_valid_principal_handle(handle)) {
        return FALSE;
    }
    KERB_PRINCIPAL_ENTRY *e = &g_principals[handle];
    if (e->comp_count != 2U || e->comp_len[0] != 6U) {
        return FALSE;
    }
    static const BYTE k_krbtgt[6] = { 'k', 'r', 'b', 't', 'g', 't' };
    return kerb_memeq_ci(e->comp[0], k_krbtgt, 6U);
}

/* ---- GeneralizedTime & NT FILETIME conversion (tickets.cxx) ---- */

static BOOL kerb_is_leap_year(INT year) {
    if ((year % 400) == 0) {
        return TRUE;
    }
    if ((year % 100) == 0) {
        return FALSE;
    }
    return ((year % 4) == 0) ? TRUE : FALSE;
}

static INT kerb_days_in_month(INT year, INT month) {
    static const INT mdays[12] = { 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 };
    if (month < 1 || month > 12) {
        return 0;
    }
    if (month == 2 && kerb_is_leap_year(year)) {
        return 29;
    }
    return mdays[month - 1];
}

static BOOL kerb_validate_datetime(INT year, INT month, INT day, INT hour, INT minute, INT second) {
    if (year < 1601 || year > 9999) {
        return FALSE;
    }
    if (month < 1 || month > 12) {
        return FALSE;
    }
    INT dim = kerb_days_in_month(year, month);
    if (day < 1 || day > dim) {
        return FALSE;
    }
    if (hour < 0 || hour > 23) {
        return FALSE;
    }
    if (minute < 0 || minute > 59) {
        return FALSE;
    }
    if (second < 0 || second > 59) {
        return FALSE;
    }
    return TRUE;
}

/* Civil date to days since 1970-01-01 (Howard Hinnant algorithm). */
static LONGLONG kerb_days_from_civil(INT y, INT m, INT d) {
    LONGLONG yy = (LONGLONG)y - ((m <= 2) ? 1LL : 0LL);
    LONGLONG era = (yy >= 0LL ? yy : yy - 399LL) / 400LL;
    LONGLONG yoe = yy - era * 400LL;
    LONGLONG mm = (LONGLONG)m;
    LONGLONG doy = (153LL * (mm + (mm > 2LL ? -3LL : 9LL)) + 2LL) / 5LL + (LONGLONG)d - 1LL;
    LONGLONG doe = yoe * 365LL + yoe / 4LL - yoe / 100LL + doy;
    return era * 146097LL + doe - 719468LL;
}

static void kerb_civil_from_days(LONGLONG z, INT *outY, INT *outM, INT *outD) {
    LONGLONG zz = z + 719468LL;
    LONGLONG era = (zz >= 0LL ? zz : zz - 146096LL) / 146097LL;
    LONGLONG doe = zz - era * 146097LL;
    LONGLONG yoe = (doe - doe / 1460LL + doe / 36524LL - doe / 146096LL) / 365LL;
    LONGLONG y = yoe + era * 400LL;
    LONGLONG doy = doe - (365LL * yoe + yoe / 4LL - yoe / 100LL);
    LONGLONG mp = (5LL * doy + 2LL) / 153LL;
    LONGLONG d = doy - (153LL * mp + 2LL) / 5LL + 1LL;
    LONGLONG m = mp + (mp < 10LL ? 3LL : -9LL);
    y += (m <= 2LL) ? 1LL : 0LL;
    *outY = (INT)y;
    *outM = (INT)m;
    *outD = (INT)d;
}

WASM_EXPORT DWORD KerbPackGeneralizedTimeA(
    INT year,
    INT month,
    INT day,
    INT hour,
    INT minute,
    INT second,
    BYTE *outBuf,
    DWORD outCap
) {
    if (!outBuf || outCap < 15U) {
        return 0U;
    }
    if (!kerb_validate_datetime(year, month, day, hour, minute, second)) {
        return 0U;
    }
    kerb_write_digits(&outBuf[0], 4U, year);
    kerb_write_digits(&outBuf[4], 2U, month);
    kerb_write_digits(&outBuf[6], 2U, day);
    kerb_write_digits(&outBuf[8], 2U, hour);
    kerb_write_digits(&outBuf[10], 2U, minute);
    kerb_write_digits(&outBuf[12], 2U, second);
    outBuf[14] = (BYTE)'Z';
    if (outCap > 15U) {
        outBuf[15] = 0;
    }
    return 15U;
}

WASM_EXPORT BOOL KerbParseGeneralizedTimeA(
    const BYTE *text,
    DWORD textLen,
    INT *outFields
) {
    if (!text || !outFields || textLen < 15U) {
        return FALSE;
    }
    INT y = 0, m = 0, d = 0, hh = 0, mm = 0, ss = 0;
    if (!kerb_parse_digits(&text[0], 4U, &y) ||
        !kerb_parse_digits(&text[4], 2U, &m) ||
        !kerb_parse_digits(&text[6], 2U, &d) ||
        !kerb_parse_digits(&text[8], 2U, &hh) ||
        !kerb_parse_digits(&text[10], 2U, &mm) ||
        !kerb_parse_digits(&text[12], 2U, &ss)) {
        return FALSE;
    }
    DWORD pos = 14U;
    if (pos < textLen && text[pos] == (BYTE)'.') {
        pos++;
        DWORD frac = 0U;
        while (pos < textLen && kerb_is_digit(text[pos])) {
            pos++;
            frac++;
        }
        if (frac == 0U) {
            return FALSE;
        }
    }
    if (pos >= textLen || text[pos] != (BYTE)'Z' || pos + 1U != textLen) {
        return FALSE;
    }
    if (!kerb_validate_datetime(y, m, d, hh, mm, ss)) {
        return FALSE;
    }
    outFields[0] = y;
    outFields[1] = m;
    outFields[2] = d;
    outFields[3] = hh;
    outFields[4] = mm;
    outFields[5] = ss;
    return TRUE;
}

WASM_EXPORT LONGLONG KerbGeneralizedTimeToUnix(
    INT year,
    INT month,
    INT day,
    INT hour,
    INT minute,
    INT second
) {
    if (!kerb_validate_datetime(year, month, day, hour, minute, second)) {
        return -1LL;
    }
    LONGLONG days = kerb_days_from_civil(year, month, day);
    return days * 86400LL + (LONGLONG)hour * 3600LL + (LONGLONG)minute * 60LL + (LONGLONG)second;
}

WASM_EXPORT DWORD KerbUnixToGeneralizedTimeA(
    LONGLONG unixSec,
    BYTE *outBuf,
    DWORD outCap
) {
    LONGLONG days = unixSec / 86400LL;
    LONGLONG rem = unixSec % 86400LL;
    if (rem < 0LL) {
        rem += 86400LL;
        days -= 1LL;
    }
    INT y = 0, m = 0, d = 0;
    kerb_civil_from_days(days, &y, &m, &d);
    INT hh = (INT)(rem / 3600LL);
    INT mm = (INT)((rem % 3600LL) / 60LL);
    INT ss = (INT)(rem % 60LL);
    return KerbPackGeneralizedTimeA(y, m, d, hh, mm, ss, outBuf, outCap);
}

#define NT_EPOCH_OFFSET_SEC 11644473600LL
#define NT_TICKS_PER_SEC    10000000LL

WASM_EXPORT LONGLONG KerbUnixToNtTime(LONGLONG unixSec, INT usec) {
    if (unixSec == 0LL && usec == 0) {
        return 0LL;
    }
    return (unixSec + NT_EPOCH_OFFSET_SEC) * NT_TICKS_PER_SEC + (LONGLONG)usec * 10LL;
}

WASM_EXPORT LONGLONG KerbNtTimeToUnix(LONGLONG ntTime) {
    if (ntTime == 0LL) {
        return 0LL;
    }
    return (ntTime / NT_TICKS_PER_SEC) - NT_EPOCH_OFFSET_SEC;
}

/* ---- Minimal X.690 DER TLV encode/decode & RFC 4120 framing ---- */

static DWORD kerb_der_len_size(DWORD len) {
    if (len < 128U) {
        return 1U;
    }
    if (len <= 0xFFU) {
        return 2U;
    }
    if (len <= 0xFFFFU) {
        return 3U;
    }
    if (len <= 0xFFFFFFU) {
        return 4U;
    }
    return 5U;
}

WASM_EXPORT DWORD KerbDerWriteHeader(BYTE *outBuf, DWORD outCap, BYTE tag, DWORD contentLen) {
    DWORD lenSize = kerb_der_len_size(contentLen);
    if (!outBuf || outCap < 1U + lenSize) {
        return 0U;
    }
    outBuf[0] = tag;
    if (contentLen < 128U) {
        outBuf[1] = (BYTE)contentLen;
        return 2U;
    }
    DWORD numBytes = lenSize - 1U;
    outBuf[1] = (BYTE)(0x80U | numBytes);
    for (DWORD i = 0; i < numBytes; i++) {
        outBuf[2U + i] = (BYTE)((contentLen >> ((numBytes - 1U - i) * 8U)) & 0xFFU);
    }
    return 1U + lenSize;
}

WASM_EXPORT BOOL KerbDerReadTlv(
    const BYTE *buf,
    DWORD bufLen,
    DWORD offset,
    DWORD *outTag,
    DWORD *outValOff,
    DWORD *outValLen,
    DWORD *outNextOff
) {
    if (!buf || !outTag || !outValOff || !outValLen || !outNextOff) {
        return FALSE;
    }
    if (offset >= bufLen || bufLen - offset < 2U) {
        return FALSE;
    }
    BYTE tag = buf[offset];
    BYTE lb = buf[offset + 1U];
    DWORD pos = offset + 2U;
    DWORD vlen = 0U;

    if ((lb & 0x80U) == 0U) {
        vlen = (DWORD)lb;
    } else {
        DWORD count = (DWORD)(lb & 0x7FU);
        if (count == 0U || count > 4U || bufLen - pos < count) {
            return FALSE;
        }
        for (DWORD i = 0; i < count; i++) {
            vlen = (vlen << 8) | (DWORD)buf[pos++];
        }
    }

    if (bufLen - pos < vlen) {
        return FALSE;
    }
    *outTag = (DWORD)tag;
    *outValOff = pos;
    *outValLen = vlen;
    *outNextOff = pos + vlen;
    return TRUE;
}

static DWORD kerb_der_int_encoded_size(LONG val) {
    if (val >= -128 && val <= 127) {
        return 1U;
    }
    if (val >= -32768 && val <= 32767) {
        return 2U;
    }
    if (val >= -8388608 && val <= 8388607) {
        return 3U;
    }
    return 4U;
}

static DWORD kerb_der_write_int(BYTE *outBuf, DWORD outCap, LONG val) {
    DWORD n = kerb_der_int_encoded_size(val);
    DWORD hdr = KerbDerWriteHeader(outBuf, outCap, ASN1_TAG_INTEGER, n);
    if (hdr == 0U || outCap < hdr + n) {
        return 0U;
    }
    for (DWORD i = 0; i < n; i++) {
        outBuf[hdr + i] = (BYTE)(((DWORD)val >> ((n - 1U - i) * 8U)) & 0xFFU);
    }
    return hdr + n;
}

static BOOL kerb_der_read_int(const BYTE *buf, DWORD valOff, DWORD valLen, LONG *outVal) {
    if (valLen == 0U || valLen > 4U) {
        return FALSE;
    }
    DWORD u = ((buf[valOff] & 0x80U) != 0U) ? 0xFFFFFFFFU : 0U;
    for (DWORD i = 0; i < valLen; i++) {
        u = (u << 8) | (DWORD)buf[valOff + i];
    }
    *outVal = (LONG)u;
    return TRUE;
}

static DWORD kerb_der_write_ctx_int(BYTE *outBuf, DWORD outCap, BYTE ctxNum, LONG val) {
    BYTE tmp[16];
    DWORD inner = kerb_der_write_int(tmp, (DWORD)sizeof(tmp), val);
    DWORD hdr = KerbDerWriteHeader(outBuf, outCap, ASN1_CTX_TAG(ctxNum), inner);
    if (hdr == 0U || outCap < hdr + inner) {
        return 0U;
    }
    kerb_copy(outBuf + hdr, tmp, inner);
    return hdr + inner;
}

static DWORD kerb_der_write_ctx_bytes(BYTE *outBuf, DWORD outCap, BYTE ctxNum, BYTE innerTag, const BYTE *data, DWORD len) {
    DWORD innerHdrLen = 1U + kerb_der_len_size(len);
    DWORD innerTotal = innerHdrLen + len;
    DWORD outerHdr = KerbDerWriteHeader(outBuf, outCap, ASN1_CTX_TAG(ctxNum), innerTotal);
    if (outerHdr == 0U || outCap < outerHdr + innerTotal) {
        return 0U;
    }
    DWORD written = KerbDerWriteHeader(outBuf + outerHdr, outCap - outerHdr, innerTag, len);
    if (written == 0U) {
        return 0U;
    }
    if (len > 0U) {
        kerb_copy(outBuf + outerHdr + written, data, len);
    }
    return outerHdr + written + len;
}

static DWORD kerb_der_write_ctx_bitstring_u32(BYTE *outBuf, DWORD outCap, BYTE ctxNum, DWORD flags) {
    BYTE bs[5];
    bs[0] = 0; /* 0 unused bits */
    bs[1] = (BYTE)((flags >> 24) & 0xFFU);
    bs[2] = (BYTE)((flags >> 16) & 0xFFU);
    bs[3] = (BYTE)((flags >> 8) & 0xFFU);
    bs[4] = (BYTE)(flags & 0xFFU);
    return kerb_der_write_ctx_bytes(outBuf, outCap, ctxNum, ASN1_TAG_BIT_STRING, bs, 5U);
}

static DWORD kerb_der_write_principal(BYTE *outBuf, DWORD outCap, const KERB_PRINCIPAL_ENTRY *e) {
    BYTE nameList[560];
    DWORD listPos = 0U;
    for (DWORD i = 0; i < e->comp_count; i++) {
        DWORD h = KerbDerWriteHeader(nameList + listPos, (DWORD)sizeof(nameList) - listPos,
                                     ASN1_TAG_GENERAL_STRING, e->comp_len[i]);
        if (h == 0U || listPos + h + e->comp_len[i] > (DWORD)sizeof(nameList)) {
            return 0U;
        }
        listPos += h;
        kerb_copy(nameList + listPos, e->comp[i], e->comp_len[i]);
        listPos += e->comp_len[i];
    }

    BYTE seqBody[600];
    DWORD bodyPos = 0U;
    DWORD n = kerb_der_write_ctx_int(seqBody + bodyPos, (DWORD)sizeof(seqBody) - bodyPos, 0U, e->name_type);
    if (n == 0U) {
        return 0U;
    }
    bodyPos += n;

    n = kerb_der_write_ctx_bytes(seqBody + bodyPos, (DWORD)sizeof(seqBody) - bodyPos, 1U,
                                 ASN1_TAG_SEQUENCE, nameList, listPos);
    if (n == 0U) {
        return 0U;
    }
    bodyPos += n;

    DWORD hdr = KerbDerWriteHeader(outBuf, outCap, ASN1_TAG_SEQUENCE, bodyPos);
    if (hdr == 0U || outCap < hdr + bodyPos) {
        return 0U;
    }
    kerb_copy(outBuf + hdr, seqBody, bodyPos);
    return hdr + bodyPos;
}

static DWORD kerb_der_write_ctx_principal(BYTE *outBuf, DWORD outCap, BYTE ctxNum, const KERB_PRINCIPAL_ENTRY *e) {
    BYTE tmp[620];
    DWORD inner = kerb_der_write_principal(tmp, (DWORD)sizeof(tmp), e);
    if (inner == 0U) {
        return 0U;
    }
    DWORD hdr = KerbDerWriteHeader(outBuf, outCap, ASN1_CTX_TAG(ctxNum), inner);
    if (hdr == 0U || outCap < hdr + inner) {
        return 0U;
    }
    kerb_copy(outBuf + hdr, tmp, inner);
    return hdr + inner;
}

/*
 * Build RFC 4120 KRB-ERROR (APPLICATION 30, tag 0x7E):
 *   [0] pvno (5)
 *   [1] msg-type (30)
 *   [4] stime (GeneralizedTime)
 *   [5] susec (INTEGER)
 *   [6] error-code (INTEGER)
 *   [9] realm (GeneralString)
 *   [10] sname (PrincipalName)
 *   [11] e-text (GeneralString, optional)
 */
WASM_EXPORT DWORD KerbBuildKrbError(
    LONG errorCode,
    LONGLONG stimeUnix,
    INT susec,
    INT snameHandle,
    const BYTE *eText,
    DWORD eTextLen,
    BYTE *outBuf,
    DWORD outCap
) {
    if (!outBuf || outCap == 0U || !kerb_valid_principal_handle(snameHandle)) {
        return 0U;
    }
    KERB_PRINCIPAL_ENTRY *s = &g_principals[snameHandle];
    BYTE seqBody[1024];
    DWORD pos = 0U;
    DWORD n;

    n = kerb_der_write_ctx_int(seqBody + pos, (DWORD)sizeof(seqBody) - pos, 0U, (LONG)KERB_PVNO);
    if (n == 0U) return 0U;
    pos += n;

    n = kerb_der_write_ctx_int(seqBody + pos, (DWORD)sizeof(seqBody) - pos, 1U, (LONG)KRB_ERROR);
    if (n == 0U) return 0U;
    pos += n;

    BYTE gtime[16];
    DWORD gtimeLen = KerbUnixToGeneralizedTimeA(stimeUnix, gtime, (DWORD)sizeof(gtime));
    if (gtimeLen != 15U) return 0U;

    n = kerb_der_write_ctx_bytes(seqBody + pos, (DWORD)sizeof(seqBody) - pos, 4U,
                                 ASN1_TAG_GENERALIZED_TIME, gtime, gtimeLen);
    if (n == 0U) return 0U;
    pos += n;

    n = kerb_der_write_ctx_int(seqBody + pos, (DWORD)sizeof(seqBody) - pos, 5U, susec);
    if (n == 0U) return 0U;
    pos += n;

    n = kerb_der_write_ctx_int(seqBody + pos, (DWORD)sizeof(seqBody) - pos, 6U, errorCode);
    if (n == 0U) return 0U;
    pos += n;

    n = kerb_der_write_ctx_bytes(seqBody + pos, (DWORD)sizeof(seqBody) - pos, 9U,
                                 ASN1_TAG_GENERAL_STRING, s->realm, s->realm_len);
    if (n == 0U) return 0U;
    pos += n;

    n = kerb_der_write_ctx_principal(seqBody + pos, (DWORD)sizeof(seqBody) - pos, 10U, s);
    if (n == 0U) return 0U;
    pos += n;

    if (eText && eTextLen > 0U) {
        n = kerb_der_write_ctx_bytes(seqBody + pos, (DWORD)sizeof(seqBody) - pos, 11U,
                                     ASN1_TAG_GENERAL_STRING, eText, eTextLen);
        if (n == 0U) return 0U;
        pos += n;
    }

    DWORD seqHdrLen = 1U + kerb_der_len_size(pos);
    DWORD appHdrLen = KerbDerWriteHeader(outBuf, outCap, ASN1_APP_TAG(KRB_ERROR), seqHdrLen + pos);
    if (appHdrLen == 0U || outCap < appHdrLen + seqHdrLen + pos) {
        return 0U;
    }
    DWORD seqHdr = KerbDerWriteHeader(outBuf + appHdrLen, outCap - appHdrLen, ASN1_TAG_SEQUENCE, pos);
    if (seqHdr == 0U) {
        return 0U;
    }
    kerb_copy(outBuf + appHdrLen + seqHdr, seqBody, pos);
    return appHdrLen + seqHdr + pos;
}

WASM_EXPORT KERBERR KerbParseKdcMsgHeader(
    const BYTE *buf,
    DWORD bufLen,
    DWORD *outAppTag,
    DWORD *outPvno,
    DWORD *outMsgType
) {
    if (!buf || !outAppTag || !outPvno || !outMsgType) {
        return KRB_ERR_GENERIC;
    }
    DWORD appTag = 0U, appValOff = 0U, appValLen = 0U, appNext = 0U;
    if (!KerbDerReadTlv(buf, bufLen, 0U, &appTag, &appValOff, &appValLen, &appNext)) {
        return KRB_ERR_GENERIC;
    }
    if ((appTag & 0xE0U) != 0x60U) {
        return KRB_AP_ERR_MSG_TYPE;
    }
    DWORD seqTag = 0U, seqOff = 0U, seqLen = 0U, seqNext = 0U;
    if (!KerbDerReadTlv(buf, appNext, appValOff, &seqTag, &seqOff, &seqLen, &seqNext) ||
        seqTag != ASN1_TAG_SEQUENCE) {
        return KRB_ERR_GENERIC;
    }

    DWORD cur = seqOff;
    DWORD end = seqOff + seqLen;
    BOOL hasPvno = FALSE;
    BOOL hasMsgType = FALSE;
    DWORD pvno = 0U;
    DWORD msgType = 0U;

    while (cur < end) {
        DWORD fTag = 0U, fOff = 0U, fLen = 0U, fNext = 0U;
        if (!KerbDerReadTlv(buf, end, cur, &fTag, &fOff, &fLen, &fNext)) {
            return KRB_ERR_GENERIC;
        }
        cur = fNext;
        DWORD innerTag = 0U, innerOff = 0U, innerLen = 0U, innerNext = 0U;
        if (!KerbDerReadTlv(buf, fNext, fOff, &innerTag, &innerOff, &innerLen, &innerNext)) {
            continue;
        }
        if (innerTag == ASN1_TAG_INTEGER) {
            LONG v = 0;
            if (kerb_der_read_int(buf, innerOff, innerLen, &v)) {
                DWORD ctx = fTag & 0x1FU;
                DWORD appNum = appTag & 0x1FU;
                /* KDC-REQ/REP (10..13) use [1] pvno, [2] msg-type; AP-REQ/REP & KRB-ERROR (14,15,30) use [0] pvno, [1] msg-type. */
                BOOL kdcReqRep = (appNum >= KRB_AS_REQ && appNum <= KRB_TGS_REP);
                DWORD pvnoCtx = kdcReqRep ? 1U : 0U;
                DWORD typeCtx = kdcReqRep ? 2U : 1U;
                if (ctx == pvnoCtx) {
                    pvno = (DWORD)v;
                    hasPvno = TRUE;
                } else if (ctx == typeCtx) {
                    msgType = (DWORD)v;
                    hasMsgType = TRUE;
                }
            }
        }
        if (hasPvno && hasMsgType) {
            break;
        }
    }

    if (!hasPvno || !hasMsgType) {
        return KRB_ERR_GENERIC;
    }
    *outAppTag = appTag & 0x1FU;
    *outPvno = pvno;
    *outMsgType = msgType;
    return KDC_ERR_NONE;
}

WASM_EXPORT KERBERR KerbParseKrbError(
    const BYTE *buf,
    DWORD bufLen,
    LONG *outErrorCode,
    DWORD *outPvno,
    DWORD *outMsgType,
    BYTE *outRealm,
    DWORD realmCap,
    DWORD *outRealmLen,
    BYTE *outEText,
    DWORD eTextCap,
    DWORD *outETextLen
) {
    if (!buf || !outErrorCode || !outPvno || !outMsgType) {
        return KRB_ERR_GENERIC;
    }
    if (outRealmLen) *outRealmLen = 0U;
    if (outETextLen) *outETextLen = 0U;

    DWORD appTag = 0U, appValOff = 0U, appValLen = 0U, appNext = 0U;
    if (!KerbDerReadTlv(buf, bufLen, 0U, &appTag, &appValOff, &appValLen, &appNext)) {
        return KRB_ERR_GENERIC;
    }
    if (appTag != ASN1_APP_TAG(KRB_ERROR)) {
        return KRB_AP_ERR_MSG_TYPE;
    }
    DWORD seqTag = 0U, seqOff = 0U, seqLen = 0U, seqNext = 0U;
    if (!KerbDerReadTlv(buf, appNext, appValOff, &seqTag, &seqOff, &seqLen, &seqNext) ||
        seqTag != ASN1_TAG_SEQUENCE) {
        return KRB_ERR_GENERIC;
    }

    BOOL hasPvno = FALSE, hasMsgType = FALSE, hasErr = FALSE;
    DWORD pvno = 0U, msgType = 0U;
    LONG errCode = 0;

    DWORD cur = seqOff;
    DWORD end = seqOff + seqLen;
    while (cur < end) {
        DWORD fTag = 0U, fOff = 0U, fLen = 0U, fNext = 0U;
        if (!KerbDerReadTlv(buf, end, cur, &fTag, &fOff, &fLen, &fNext)) {
            return KRB_ERR_GENERIC;
        }
        cur = fNext;
        if ((fTag & 0xE0U) != 0xA0U) {
            continue;
        }
        DWORD ctx = fTag & 0x1FU;
        DWORD iTag = 0U, iOff = 0U, iLen = 0U, iNext = 0U;
        if (!KerbDerReadTlv(buf, fNext, fOff, &iTag, &iOff, &iLen, &iNext)) {
            return KRB_ERR_GENERIC;
        }
        if (ctx == 0U && iTag == ASN1_TAG_INTEGER) {
            LONG v = 0;
            if (kerb_der_read_int(buf, iOff, iLen, &v)) {
                pvno = (DWORD)v;
                hasPvno = TRUE;
            }
        } else if (ctx == 1U && iTag == ASN1_TAG_INTEGER) {
            LONG v = 0;
            if (kerb_der_read_int(buf, iOff, iLen, &v)) {
                msgType = (DWORD)v;
                hasMsgType = TRUE;
            }
        } else if (ctx == 6U && iTag == ASN1_TAG_INTEGER) {
            if (kerb_der_read_int(buf, iOff, iLen, &errCode)) {
                hasErr = TRUE;
            }
        } else if (ctx == 9U && iTag == ASN1_TAG_GENERAL_STRING) {
            if (outRealm && realmCap > 0U) {
                DWORD n = (iLen < realmCap - 1U) ? iLen : (realmCap - 1U);
                kerb_copy(outRealm, buf + iOff, n);
                outRealm[n] = 0;
                if (outRealmLen) *outRealmLen = n;
            } else if (outRealmLen) {
                *outRealmLen = iLen;
            }
        } else if (ctx == 11U && iTag == ASN1_TAG_GENERAL_STRING) {
            if (outEText && eTextCap > 0U) {
                DWORD n = (iLen < eTextCap - 1U) ? iLen : (eTextCap - 1U);
                kerb_copy(outEText, buf + iOff, n);
                outEText[n] = 0;
                if (outETextLen) *outETextLen = n;
            } else if (outETextLen) {
                *outETextLen = iLen;
            }
        }
    }

    if (!hasPvno || !hasMsgType || !hasErr) {
        return KRB_ERR_GENERIC;
    }
    if (pvno != KERB_PVNO) {
        return KDC_ERR_BAD_PVNO;
    }
    if (msgType != KRB_ERROR) {
        return KRB_AP_ERR_MSG_TYPE;
    }

    *outErrorCode = errCode;
    *outPvno = pvno;
    *outMsgType = msgType;
    return KDC_ERR_NONE;
}

/*
 * Build minimal RFC 4120 AS-REQ (APPLICATION 10, tag 0x6A):
 *   [1] pvno (5)
 *   [2] msg-type (10)
 *   [4] req-body KDC-REQ-BODY:
 *         [0] kdc-options (BIT STRING)
 *         [1] cname (PrincipalName)
 *         [2] realm (GeneralString)
 *         [3] sname (PrincipalName)
 *         [5] till (GeneralizedTime)
 *         [7] nonce (INTEGER)
 *         [8] etype (SEQUENCE OF INTEGER)
 */
WASM_EXPORT DWORD KerbBuildAsReqHeader(
    DWORD kdcOptions,
    INT cnameHandle,
    INT snameHandle,
    LONGLONG tillUnix,
    LONG etype,
    DWORD nonce,
    BYTE *outBuf,
    DWORD outCap
) {
    if (!outBuf || outCap == 0U ||
        !kerb_valid_principal_handle(cnameHandle) ||
        !kerb_valid_principal_handle(snameHandle)) {
        return 0U;
    }
    KERB_PRINCIPAL_ENTRY *c = &g_principals[cnameHandle];
    KERB_PRINCIPAL_ENTRY *s = &g_principals[snameHandle];
    const BYTE *realm = (c->realm_len > 0U) ? c->realm : s->realm;
    DWORD realmLen = (c->realm_len > 0U) ? c->realm_len : s->realm_len;

    BYTE body[1280];
    DWORD bp = 0U;
    DWORD n;

    n = kerb_der_write_ctx_bitstring_u32(body + bp, (DWORD)sizeof(body) - bp, 0U, kdcOptions);
    if (n == 0U) return 0U;
    bp += n;

    n = kerb_der_write_ctx_principal(body + bp, (DWORD)sizeof(body) - bp, 1U, c);
    if (n == 0U) return 0U;
    bp += n;

    n = kerb_der_write_ctx_bytes(body + bp, (DWORD)sizeof(body) - bp, 2U,
                                 ASN1_TAG_GENERAL_STRING, realm, realmLen);
    if (n == 0U) return 0U;
    bp += n;

    n = kerb_der_write_ctx_principal(body + bp, (DWORD)sizeof(body) - bp, 3U, s);
    if (n == 0U) return 0U;
    bp += n;

    BYTE gtime[16];
    DWORD gtimeLen = KerbUnixToGeneralizedTimeA(tillUnix, gtime, (DWORD)sizeof(gtime));
    if (gtimeLen != 15U) return 0U;

    n = kerb_der_write_ctx_bytes(body + bp, (DWORD)sizeof(body) - bp, 5U,
                                 ASN1_TAG_GENERALIZED_TIME, gtime, gtimeLen);
    if (n == 0U) return 0U;
    bp += n;

    n = kerb_der_write_ctx_int(body + bp, (DWORD)sizeof(body) - bp, 7U, (LONG)(nonce & 0x7FFFFFFFU));
    if (n == 0U) return 0U;
    bp += n;

    BYTE etypeInt[16];
    DWORD etypeLen = kerb_der_write_int(etypeInt, (DWORD)sizeof(etypeInt), etype);
    n = kerb_der_write_ctx_bytes(body + bp, (DWORD)sizeof(body) - bp, 8U,
                                 ASN1_TAG_SEQUENCE, etypeInt, etypeLen);
    if (n == 0U) return 0U;
    bp += n;

    BYTE reqSeq[1360];
    DWORD rp = 0U;

    n = kerb_der_write_ctx_int(reqSeq + rp, (DWORD)sizeof(reqSeq) - rp, 1U, (LONG)KERB_PVNO);
    if (n == 0U) return 0U;
    rp += n;

    n = kerb_der_write_ctx_int(reqSeq + rp, (DWORD)sizeof(reqSeq) - rp, 2U, (LONG)KRB_AS_REQ);
    if (n == 0U) return 0U;
    rp += n;

    n = kerb_der_write_ctx_bytes(reqSeq + rp, (DWORD)sizeof(reqSeq) - rp, 4U,
                                 ASN1_TAG_SEQUENCE, body, bp);
    if (n == 0U) return 0U;
    rp += n;

    DWORD seqHdrLen = 1U + kerb_der_len_size(rp);
    DWORD appHdrLen = KerbDerWriteHeader(outBuf, outCap, ASN1_APP_TAG(KRB_AS_REQ), seqHdrLen + rp);
    if (appHdrLen == 0U || outCap < appHdrLen + seqHdrLen + rp) {
        return 0U;
    }
    DWORD seqHdr = KerbDerWriteHeader(outBuf + appHdrLen, outCap - appHdrLen, ASN1_TAG_SEQUENCE, rp);
    if (seqHdr == 0U) {
        return 0U;
    }
    kerb_copy(outBuf + appHdrLen + seqHdr, reqSeq, rp);
    return appHdrLen + seqHdr + rp;
}

/*
 * Build RFC 4120 AP-REQ (APPLICATION 14, tag 0x6E):
 *   [0] pvno (5)
 *   [1] msg-type (14)
 *   [2] ap-options (BIT STRING)
 *   [3] ticket (raw DER Ticket bytes)
 *   [4] authenticator (raw DER EncryptedData bytes)
 */
WASM_EXPORT DWORD KerbBuildApReqHeader(
    DWORD apOptions,
    const BYTE *ticketDer,
    DWORD ticketLen,
    const BYTE *authDer,
    DWORD authLen,
    BYTE *outBuf,
    DWORD outCap
) {
    if (!outBuf || outCap == 0U) {
        return 0U;
    }
    if ((ticketLen > 0U && !ticketDer) || (authLen > 0U && !authDer)) {
        return 0U;
    }
    BYTE body[1280];
    DWORD pos = 0U;
    DWORD n;

    n = kerb_der_write_ctx_int(body + pos, (DWORD)sizeof(body) - pos, 0U, (LONG)KERB_PVNO);
    if (n == 0U) return 0U;
    pos += n;

    n = kerb_der_write_ctx_int(body + pos, (DWORD)sizeof(body) - pos, 1U, (LONG)KRB_AP_REQ);
    if (n == 0U) return 0U;
    pos += n;

    n = kerb_der_write_ctx_bitstring_u32(body + pos, (DWORD)sizeof(body) - pos, 2U, apOptions);
    if (n == 0U) return 0U;
    pos += n;

    n = KerbDerWriteHeader(body + pos, (DWORD)sizeof(body) - pos, ASN1_CTX_TAG(3U), ticketLen);
    if (n == 0U || pos + n + ticketLen > (DWORD)sizeof(body)) return 0U;
    pos += n;
    if (ticketLen > 0U) {
        kerb_copy(body + pos, ticketDer, ticketLen);
        pos += ticketLen;
    }

    n = KerbDerWriteHeader(body + pos, (DWORD)sizeof(body) - pos, ASN1_CTX_TAG(4U), authLen);
    if (n == 0U || pos + n + authLen > (DWORD)sizeof(body)) return 0U;
    pos += n;
    if (authLen > 0U) {
        kerb_copy(body + pos, authDer, authLen);
        pos += authLen;
    }

    DWORD seqHdrLen = 1U + kerb_der_len_size(pos);
    DWORD appHdrLen = KerbDerWriteHeader(outBuf, outCap, ASN1_APP_TAG(KRB_AP_REQ), seqHdrLen + pos);
    if (appHdrLen == 0U || outCap < appHdrLen + seqHdrLen + pos) {
        return 0U;
    }
    DWORD seqHdr = KerbDerWriteHeader(outBuf + appHdrLen, outCap - appHdrLen, ASN1_TAG_SEQUENCE, pos);
    if (seqHdr == 0U) {
        return 0U;
    }
    kerb_copy(outBuf + appHdrLen + seqHdr, body, pos);
    return appHdrLen + seqHdr + pos;
}

/* ---- Credential / ticket cache static pool ---- */

static BOOL kerb_entry_matches_principal(
    const KERB_PRINCIPAL_ENTRY *p,
    LONG nameType,
    DWORD compCount,
    const DWORD *compLens,
    const BYTE comps[KERB_MAX_COMPONENTS][KERB_MAX_COMP_LEN],
    DWORD realmLen,
    const BYTE *realm
) {
    (void)nameType;
    if (p->comp_count != compCount) {
        return FALSE;
    }
    for (DWORD i = 0; i < compCount; i++) {
        if (p->comp_len[i] != compLens[i]) {
            return FALSE;
        }
        if (!kerb_memeq_ci(p->comp[i], comps[i], compLens[i])) {
            return FALSE;
        }
    }
    if (p->realm_len != realmLen) {
        return FALSE;
    }
    if (realmLen > 0U && !kerb_memeq_ci(p->realm, realm, realmLen)) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT void KerbCacheReset(void) {
    kerb_zero(g_cache, (DWORD)sizeof(g_cache));
}

WASM_EXPORT DWORD KerbCacheCount(void) {
    DWORD n = 0U;
    for (DWORD i = 0; i < KERB_TKT_CACHE_MAX; i++) {
        if (g_cache[i].used) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT INT KerbCacheStore(
    INT clientHandle,
    INT serverHandle,
    DWORD flags,
    LONG etype,
    LONGLONG authTime,
    LONGLONG startTime,
    LONGLONG endTime,
    LONGLONG renewTill,
    const BYTE *ticketData,
    DWORD ticketLen
) {
    if (!kerb_valid_principal_handle(clientHandle) ||
        !kerb_valid_principal_handle(serverHandle)) {
        return -2;
    }
    if (ticketLen > KERB_MAX_TICKET_BYTES || (ticketLen > 0U && !ticketData)) {
        return -2;
    }
    if (KerbValidateTicketFlags(flags) != KDC_ERR_NONE) {
        return -2;
    }
    if (startTime > endTime) {
        return -2;
    }

    KERB_PRINCIPAL_ENTRY *c = &g_principals[clientHandle];
    KERB_PRINCIPAL_ENTRY *s = &g_principals[serverHandle];

    /* Replace existing entry for the same (client, server) pair if present. */
    INT slot = -1;
    for (INT i = 0; i < KERB_TKT_CACHE_MAX; i++) {
        if (g_cache[i].used &&
            kerb_entry_matches_principal(c, g_cache[i].client_name_type,
                g_cache[i].client_comp_count, g_cache[i].client_comp_len,
                g_cache[i].client_comp, g_cache[i].client_realm_len,
                g_cache[i].client_realm) &&
            kerb_entry_matches_principal(s, g_cache[i].server_name_type,
                g_cache[i].server_comp_count, g_cache[i].server_comp_len,
                g_cache[i].server_comp, g_cache[i].server_realm_len,
                g_cache[i].server_realm)) {
            slot = i;
            break;
        }
    }

    if (slot < 0) {
        for (INT i = 0; i < KERB_TKT_CACHE_MAX; i++) {
            if (!g_cache[i].used) {
                slot = i;
                break;
            }
        }
    }
    if (slot < 0) {
        return -1;
    }

    KERB_CACHE_ENTRY *e = &g_cache[slot];
    kerb_zero(e, (DWORD)sizeof(*e));
    e->used = TRUE;
    e->flags = flags;
    e->etype = etype;
    e->auth_time = authTime;
    e->start_time = startTime;
    e->end_time = endTime;
    e->renew_till = renewTill;

    e->client_name_type = c->name_type;
    e->client_comp_count = c->comp_count;
    for (DWORD i = 0; i < c->comp_count; i++) {
        e->client_comp_len[i] = c->comp_len[i];
        kerb_copy(e->client_comp[i], c->comp[i], c->comp_len[i]);
    }
    e->client_realm_len = c->realm_len;
    kerb_copy(e->client_realm, c->realm, c->realm_len);

    e->server_name_type = s->name_type;
    e->server_comp_count = s->comp_count;
    for (DWORD i = 0; i < s->comp_count; i++) {
        e->server_comp_len[i] = s->comp_len[i];
        kerb_copy(e->server_comp[i], s->comp[i], s->comp_len[i]);
    }
    e->server_realm_len = s->realm_len;
    kerb_copy(e->server_realm, s->realm, s->realm_len);

    e->ticket_len = ticketLen;
    if (ticketLen > 0U) {
        kerb_copy(e->ticket_data, ticketData, ticketLen);
    }

    return slot;
}

WASM_EXPORT INT KerbCacheLookup(
    INT clientHandle,
    INT serverHandle,
    LONGLONG nowSec,
    INT skewSec
) {
    if (!kerb_valid_principal_handle(clientHandle) ||
        !kerb_valid_principal_handle(serverHandle)) {
        return -1;
    }
    KERB_PRINCIPAL_ENTRY *c = &g_principals[clientHandle];
    KERB_PRINCIPAL_ENTRY *s = &g_principals[serverHandle];

    for (INT i = 0; i < KERB_TKT_CACHE_MAX; i++) {
        KERB_CACHE_ENTRY *e = &g_cache[i];
        if (!e->used) {
            continue;
        }
        if (!kerb_entry_matches_principal(c, e->client_name_type,
                e->client_comp_count, e->client_comp_len, e->client_comp,
                e->client_realm_len, e->client_realm)) {
            continue;
        }
        if (!kerb_entry_matches_principal(s, e->server_name_type,
                e->server_comp_count, e->server_comp_len, e->server_comp,
                e->server_realm_len, e->server_realm)) {
            continue;
        }
        if (KerbIsTicketUsable(e->flags, 0U, 0U, nowSec, e->start_time, e->end_time, skewSec) == KDC_ERR_NONE) {
            return i;
        }
    }
    return -1;
}

WASM_EXPORT INT KerbCacheGetTgt(INT clientHandle, LONGLONG nowSec, INT skewSec) {
    if (!kerb_valid_principal_handle(clientHandle)) {
        return -1;
    }
    static const BYTE k_krbtgt[6] = { 'k', 'r', 'b', 't', 'g', 't' };
    KERB_PRINCIPAL_ENTRY *c = &g_principals[clientHandle];

    for (INT i = 0; i < KERB_TKT_CACHE_MAX; i++) {
        KERB_CACHE_ENTRY *e = &g_cache[i];
        if (!e->used) {
            continue;
        }
        if (!kerb_entry_matches_principal(c, e->client_name_type,
                e->client_comp_count, e->client_comp_len, e->client_comp,
                e->client_realm_len, e->client_realm)) {
            continue;
        }
        if (e->server_comp_count != 2U || e->server_comp_len[0] != 6U) {
            continue;
        }
        if (!kerb_memeq_ci(e->server_comp[0], k_krbtgt, 6U)) {
            continue;
        }
        if (!kerb_memeq_ci(e->server_comp[1], c->realm, c->realm_len) ||
            e->server_comp_len[1] != c->realm_len) {
            continue;
        }
        if (KerbIsTicketUsable(e->flags, 0U, 0U, nowSec, e->start_time, e->end_time, skewSec) == KDC_ERR_NONE) {
            return i;
        }
    }
    return -1;
}

WASM_EXPORT DWORD KerbCacheGetFlags(INT slot) {
    if (slot < 0 || slot >= KERB_TKT_CACHE_MAX || !g_cache[slot].used) {
        return 0U;
    }
    return g_cache[slot].flags;
}

WASM_EXPORT LONG KerbCacheGetEtype(INT slot) {
    if (slot < 0 || slot >= KERB_TKT_CACHE_MAX || !g_cache[slot].used) {
        return KERB_ETYPE_NULL;
    }
    return g_cache[slot].etype;
}

WASM_EXPORT LONGLONG KerbCacheGetEndTime(INT slot) {
    if (slot < 0 || slot >= KERB_TKT_CACHE_MAX || !g_cache[slot].used) {
        return 0LL;
    }
    return g_cache[slot].end_time;
}

WASM_EXPORT DWORD KerbCacheGetTicket(INT slot, BYTE *outBuf, DWORD outCap) {
    if (slot < 0 || slot >= KERB_TKT_CACHE_MAX || !g_cache[slot].used) {
        return 0U;
    }
    KERB_CACHE_ENTRY *e = &g_cache[slot];
    if (!outBuf || outCap == 0U) {
        return e->ticket_len;
    }
    DWORD n = (e->ticket_len < outCap) ? e->ticket_len : outCap;
    if (n > 0U) {
        kerb_copy(outBuf, e->ticket_data, n);
    }
    return n;
}

WASM_EXPORT DWORD KerbCacheEvictExpired(LONGLONG nowSec, INT skewSec) {
    LONGLONG skew = (skewSec < 0) ? 0 : (LONGLONG)skewSec;
    DWORD evicted = 0U;
    for (INT i = 0; i < KERB_TKT_CACHE_MAX; i++) {
        if (!g_cache[i].used) {
            continue;
        }
        if (nowSec > g_cache[i].end_time + skew) {
            kerb_zero(&g_cache[i], (DWORD)sizeof(g_cache[i]));
            evicted++;
        }
    }
    return evicted;
}

WASM_EXPORT BOOL KerbCacheDelete(INT slot) {
    if (slot < 0 || slot >= KERB_TKT_CACHE_MAX || !g_cache[slot].used) {
        return FALSE;
    }
    kerb_zero(&g_cache[slot], (DWORD)sizeof(g_cache[slot]));
    return TRUE;
}
