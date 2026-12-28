/*
 * Modern Windows cryptnet.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK wincrypt.h and winerror.h:
 *     CryptRetrieveObjectByUrl flags, timeout rules, CONTEXT_OID_* and
 *     URL_OID_* identifiers, CryptGetObjectUrl scheme/OID compatibility,
 *     CryptInstallCancelRetrieval / CryptUninstallCancelRetrieval /
 *     CryptCancelAsyncRetrieval, CRYPT_E_* / CERT_E_* / ERROR_INTERNET_*
 *     error mapping.
 *   - RFC 5280 Section 5:
 *     X.509 CertificateList / TBSCertList / revokedCertificates ASN.1 DER
 *     framing, UTCTime and GeneralizedTime parsing, CRL Reason Code
 *     extension (2.5.29.21), CRL Number extension (2.5.29.20).
 *   - RFC 6960 Section 4.2:
 *     OCSPResponse, OCSPResponseStatus, ResponseBytes, id-pkix-ocsp-basic
 *     (1.3.6.1.5.5.7.48.1.1), BasicOCSPResponse, ResponseData,
 *     SingleResponse, CertID, CertStatus (good, revoked, unknown),
 *     RevokedInfo.
 *   - Repo contract cross-checked against src/nt/x86hle/winSecurityDlls.ts
 *     (dispatchCryptNet, CRYPT_E_NOT_FOUND).
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings.
 * Plain ASCII only. Static pools only. No fake apps or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 base types (ILP32 wasm32 layout matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef uint64_t ULONGLONG;
typedef const BYTE  *LPCSTR;
typedef const WCHAR *LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 / CryptoAPI / CryptNet / WinINet error codes ---- */

#define ERROR_SUCCESS                       ((DWORD)0x00000000u)
#define ERROR_INVALID_HANDLE                ((DWORD)0x00000006u)
#define ERROR_OUTOFMEMORY                   ((DWORD)0x0000000Eu)
#define ERROR_INVALID_PARAMETER             ((DWORD)0x00000057u)
#define ERROR_INSUFFICIENT_BUFFER           ((DWORD)0x0000007Au)
#define ERROR_NOT_FOUND                     ((DWORD)0x00000490u)
#define ERROR_TIMEOUT                       ((DWORD)0x000005B4u)
#define ERROR_CANCELLED                     ((DWORD)0x000004C7u)

#define ERROR_INTERNET_TIMEOUT              ((DWORD)12002u)
#define ERROR_INTERNET_INVALID_URL          ((DWORD)12005u)
#define ERROR_INTERNET_UNRECOGNIZED_SCHEME  ((DWORD)12006u)
#define ERROR_INTERNET_NAME_NOT_RESOLVED    ((DWORD)12007u)
#define ERROR_INTERNET_CANNOT_CONNECT       ((DWORD)12029u)
#define ERROR_INTERNET_CONNECTION_ABORTED   ((DWORD)12030u)
#define ERROR_INTERNET_CONNECTION_RESET     ((DWORD)12031u)

#define E_FAIL                              ((DWORD)0x80004005u)
#define E_INVALIDARG                        ((DWORD)0x80070057u)

#define CRYPT_E_NOT_FOUND                   ((DWORD)0x80092004u)
#define CRYPT_E_BAD_MSG                     ((DWORD)0x8009200Du)
#define CRYPT_E_REVOKED                     ((DWORD)0x80092010u)
#define CRYPT_E_NO_REVOCATION_CHECK         ((DWORD)0x80092012u)
#define CRYPT_E_REVOCATION_OFFLINE          ((DWORD)0x80092013u)
#define CRYPT_E_SECURITY_SETTINGS           ((DWORD)0x80092026u)

#define CRYPT_E_ASN1_EOD                    ((DWORD)0x80093102u)
#define CRYPT_E_ASN1_CORRUPT                ((DWORD)0x80093103u)
#define CRYPT_E_ASN1_LARGE                  ((DWORD)0x80093104u)
#define CRYPT_E_ASN1_BADTAG                 ((DWORD)0x8009310Bu)

#define CERT_E_EXPIRED                      ((DWORD)0x800B0101u)
#define CERT_E_VALIDITYPERIODNESTING        ((DWORD)0x800B0102u)
#define CERT_E_REVOKED                      ((DWORD)0x800B010Cu)
#define CERT_E_REVOCATION_FAILURE           ((DWORD)0x800B010Eu)

/* ---- CryptRetrieveObjectByUrl flags (wincrypt.h) ---- */

#define CRYPT_RETRIEVE_MULTIPLE_OBJECTS          0x00000001u
#define CRYPT_CACHE_ONLY_RETRIEVAL               0x00000002u
#define CRYPT_WIRE_ONLY_RETRIEVAL                0x00000004u
#define CRYPT_DONT_CACHE_RESULT                  0x00000008u
#define CRYPT_ASYNC_RETRIEVAL                    0x00000010u
#define CRYPT_VERIFY_CONTEXT_SIGNATURE           0x00000020u
#define CRYPT_VERIFY_DATA_HASH                   0x00000040u
#define CRYPT_CREATE_IVR_CONTEXT                 0x00000080u
#define CRYPT_STICKY_CACHE_RETRIEVAL             0x00001000u
#define CRYPT_LDAP_SCOPE_BASE_ONLY_RETRIEVAL     0x00002000u
#define CRYPT_OFFLINE_CHECK_RETRIEVAL            0x00004000u
#define CRYPT_LDAP_INSERT_ENTRY_ATTRIBUTE        0x00008000u
#define CRYPT_LDAP_SIGN_RETRIEVAL                0x00010000u
#define CRYPT_NO_AUTH_RETRIEVAL                  0x00020000u
#define CRYPT_LDAP_AREC_EXCLUSIVE_RETRIEVAL      0x00040000u
#define CRYPT_AIA_RETRIEVAL                      0x00080000u
#define CRYPT_HTTP_POST_RETRIEVAL                0x00100000u
#define CRYPT_PROXY_CACHE_RETRIEVAL              0x00200000u
#define CRYPT_NOT_MODIFIED_RETRIEVAL             0x00400000u
#define CRYPT_ENABLE_SSL_REVOCATION_RETRIEVAL    0x00800000u
#define CRYPT_RANDOM_QUERY_STRING_RETRIEVAL      0x04000000u
#define CRYPT_ENABLE_FILE_RETRIEVAL              0x08000000u

#define CRYPT_LDAP_FLAGS ( \
    CRYPT_LDAP_SCOPE_BASE_ONLY_RETRIEVAL | \
    CRYPT_LDAP_INSERT_ENTRY_ATTRIBUTE | \
    CRYPT_LDAP_SIGN_RETRIEVAL | \
    CRYPT_LDAP_AREC_EXCLUSIVE_RETRIEVAL)

/* ---- CONTEXT_OID_* & URL_OID_* constants (wincrypt.h) ---- */

#define CONTEXT_OID_CERTIFICATE                  1u
#define CONTEXT_OID_CRL                          2u
#define CONTEXT_OID_CTL                          3u
#define CONTEXT_OID_PKCS7                        4u
#define CONTEXT_OID_CAPI2_ANY                    5u
#define CONTEXT_OID_OCSP_RESP                    6u

#define URL_OID_CERTIFICATE_ISSUER               1u
#define URL_OID_CERTIFICATE_CRL_DIST_POINT       2u
#define URL_OID_CTL_USAGE                        3u
#define URL_OID_CERTIFICATE_ONLY_OCSP            4u
#define URL_OID_CERTIFICATE_CRL_DIST_POINT_AND_OCSP 5u
#define URL_OID_CROSS_CERT_DIST_POINT            6u
#define URL_OID_CERTIFICATE_OCSP                 9u
#define URL_OID_CERTIFICATE_AIA                  10u
#define URL_OID_CERTIFICATE_FRESHEST_CRL         11u
#define URL_OID_CRL_FRESHEST_CRL                 12u

/* ---- URL schemes ---- */

#define CN_SCHEME_UNKNOWN 0u
#define CN_SCHEME_HTTP    1u
#define CN_SCHEME_HTTPS   2u
#define CN_SCHEME_LDAP    3u
#define CN_SCHEME_LDAPS   4u
#define CN_SCHEME_FILE    5u
#define CN_SCHEME_FTP     6u
#define CN_SCHEME_DATA    7u

/* ---- Retrieval policy decisions ---- */

#define CN_DECISION_DENY            0u
#define CN_DECISION_CACHE_ONLY      1u
#define CN_DECISION_CACHE_THEN_WIRE 2u
#define CN_DECISION_WIRE_ONLY       3u

/* ---- Timeout bounds (ms) ---- */

#define CN_DEFAULT_TIMEOUT_MS 15000u
#define CN_MAX_TIMEOUT_MS     60000u
#define CN_MAX_URL_LEN        2048u

/* ---- Cache constants ---- */

#define CN_CACHE_MAX_ENTRIES   32u
#define CN_CACHE_MAX_URL_LEN   256u
#define CN_CACHE_MAX_ETAG_LEN  64u
#define CN_CACHE_MAX_DATA_LEN  2048u
#define CN_CACHE_DEFAULT_TTL   3600u
#define CN_CACHE_MAX_TTL       604800u

#define CN_CACHE_MISS             0u
#define CN_CACHE_HIT              1u
#define CN_CACHE_EXPIRED          2u
#define CN_CACHE_BUFFER_TOO_SMALL 3u

/* ---- Time validity results ---- */

#define CN_TIME_VALID          0
#define CN_TIME_NOT_YET_VALID -1
#define CN_TIME_EXPIRED       -2
#define CN_TIME_PARSE_ERROR   -3

/* ---- OCSP constants (RFC 6960 Section 4.2) ---- */

#define CN_OCSP_STATUS_SUCCESSFUL        0u
#define CN_OCSP_STATUS_MALFORMED_REQUEST 1u
#define CN_OCSP_STATUS_INTERNAL_ERROR    2u
#define CN_OCSP_STATUS_TRY_LATER         3u
#define CN_OCSP_STATUS_SIG_REQUIRED      5u
#define CN_OCSP_STATUS_UNAUTHORIZED      6u

#define CN_OCSP_CERT_GOOD    0u
#define CN_OCSP_CERT_REVOKED 1u
#define CN_OCSP_CERT_UNKNOWN 2u

/* ---- ASN.1 DER tags ---- */

#define ASN1_TAG_BOOLEAN         0x01u
#define ASN1_TAG_INTEGER         0x02u
#define ASN1_TAG_BIT_STRING      0x03u
#define ASN1_TAG_OCTET_STRING    0x04u
#define ASN1_TAG_NULL            0x05u
#define ASN1_TAG_OID             0x06u
#define ASN1_TAG_ENUMERATED      0x0Au
#define ASN1_TAG_UTCTIME         0x17u
#define ASN1_TAG_GENERALIZEDTIME 0x18u
#define ASN1_TAG_SEQUENCE        0x30u
#define ASN1_TAG_SET             0x31u
#define ASN1_TAG_CTX_PRIM_0      0x80u
#define ASN1_TAG_CTX_PRIM_2      0x82u
#define ASN1_TAG_CTX_CONS_0      0xA0u
#define ASN1_TAG_CTX_CONS_1      0xA1u

/* id-pkix-ocsp-basic: 1.3.6.1.5.5.7.48.1.1 */
static const BYTE g_oid_ocsp_basic[9] = {
    0x2Bu, 0x06u, 0x01u, 0x05u, 0x05u, 0x07u, 0x30u, 0x01u, 0x01u
};

/* id-ce-cRLReasons: 2.5.29.21 */
static const BYTE g_oid_crl_reasons[3] = {
    0x55u, 0x1Du, 0x15u
};

/* id-ce-cRLNumber: 2.5.29.20 */
static const BYTE g_oid_crl_number[3] = {
    0x55u, 0x1Du, 0x14u
};

/* ---- Cancel retrieval pool ---- */

#define CN_MAX_ASYNC_SLOTS 16u

typedef struct {
    BYTE  used;
    BYTE  cancelled;
    BYTE  reserved[2];
    DWORD flags;
} CnAsyncSlot;

/* ---- URL cache entry pool ---- */

typedef struct {
    BYTE     used;
    BYTE     reserved[3];
    DWORD    flags;
    DWORD    oid;
    DWORD    url_hash;
    DWORD    url_len;
    BYTE     url[CN_CACHE_MAX_URL_LEN];
    DWORD    etag_len;
    BYTE     etag[CN_CACHE_MAX_ETAG_LEN];
    uint64_t inserted_at_sec;
    uint64_t expires_at_sec;
    uint64_t last_access_sec;
    DWORD    hit_count;
    DWORD    data_len;
    DWORD    data_hash;
    BYTE     data[CN_CACHE_MAX_DATA_LEN];
} CnCacheEntry;

/* ---- Global static state ---- */

#define CN_SCRATCH_SIZE 16384u

static BYTE         g_scratch[CN_SCRATCH_SIZE];
static DWORD        g_last_error = ERROR_SUCCESS;
static BYTE         g_cancel_installed = 0u;
static DWORD        g_cancel_fn = 0u;
static DWORD        g_cancel_arg = 0u;
static DWORD        g_cancel_flags = 0u;
static CnAsyncSlot  g_async_slots[CN_MAX_ASYNC_SLOTS];
static CnCacheEntry g_cache[CN_CACHE_MAX_ENTRIES];
static DWORD        g_cache_hits = 0u;
static DWORD        g_cache_misses = 0u;
static DWORD        g_cache_expired_hits = 0u;
static DWORD        g_cache_evictions = 0u;

/* ---- Freestanding utility helpers ---- */

INTERNAL void cn_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (size_t i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL void cn_memset(void *dst, BYTE val, size_t n) {
    BYTE *d = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) {
        d[i] = val;
    }
}

INTERNAL int cn_memcmp(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    for (size_t i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

INTERNAL DWORD cn_strlen(const BYTE *s, DWORD max_len) {
    if (s == NULL) {
        return 0u;
    }
    DWORD i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

INTERNAL DWORD cn_wcslen(const WCHAR *s, DWORD max_len) {
    if (s == NULL) {
        return 0u;
    }
    DWORD i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

INTERNAL BYTE cn_tolower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL BOOL cn_memicmp_ascii(const BYTE *a, const BYTE *b, DWORD len) {
    for (DWORD i = 0u; i < len; i++) {
        if (cn_tolower(a[i]) != cn_tolower(b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL DWORD cn_fnv1a_lower(const BYTE *data, DWORD len) {
    DWORD h = 2166136261u;
    for (DWORD i = 0u; i < len; i++) {
        h ^= (DWORD)cn_tolower(data[i]);
        h *= 16777619u;
    }
    return h;
}

INTERNAL DWORD cn_fnv1a(const BYTE *data, DWORD len) {
    DWORD h = 2166136261u;
    for (DWORD i = 0u; i < len; i++) {
        h ^= (DWORD)data[i];
        h *= 16777619u;
    }
    return h;
}

INTERNAL BOOL cn_wcs_to_ascii(const WCHAR *w, DWORD max_chars, BYTE *out, DWORD *out_len) {
    if (w == NULL || out == NULL || out_len == NULL) {
        return FALSE;
    }
    DWORD i = 0u;
    while (i < max_chars && w[i] != 0u) {
        if (w[i] > 0x7Fu) {
            return FALSE;
        }
        out[i] = (BYTE)w[i];
        i++;
    }
    if (i < max_chars) {
        out[i] = 0u;
    }
    *out_len = i;
    return TRUE;
}

/* ---- Scratch buffer and error state exports ---- */

WASM_EXPORT DWORD CryptNetGetVersion(void) {
    return 0x00010000u;
}

WASM_EXPORT BYTE *CryptNetGetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD CryptNetGetScratchSize(void) {
    return CN_SCRATCH_SIZE;
}

WASM_EXPORT DWORD CryptNetGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void CryptNetSetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT void CryptNetReset(void) {
    g_last_error = ERROR_SUCCESS;
    g_cancel_installed = 0u;
    g_cancel_fn = 0u;
    g_cancel_arg = 0u;
    g_cancel_flags = 0u;
    cn_memset(g_async_slots, 0, sizeof(g_async_slots));
    cn_memset(g_cache, 0, sizeof(g_cache));
    g_cache_hits = 0u;
    g_cache_misses = 0u;
    g_cache_expired_hits = 0u;
    g_cache_evictions = 0u;
    cn_memset(g_scratch, 0, sizeof(g_scratch));
}

/* ---- Error mapping helpers ---- */

WASM_EXPORT DWORD CryptNetMapError(DWORD code) {
    switch (code) {
        case ERROR_SUCCESS:
        case 200u:
            return ERROR_SUCCESS;
        case 304u:
            return ERROR_SUCCESS;
        case 400u:
            return ERROR_INVALID_PARAMETER;
        case 401u:
        case 403u:
            return CRYPT_E_SECURITY_SETTINGS;
        case 404u:
        case 410u:
            return CRYPT_E_NOT_FOUND;
        case 408u:
        case 504u:
        case ERROR_TIMEOUT:
        case ERROR_INTERNET_TIMEOUT:
            return CRYPT_E_REVOCATION_OFFLINE;
        case 429u:
        case 500u:
        case 502u:
        case 503u:
        case ERROR_INTERNET_NAME_NOT_RESOLVED:
        case ERROR_INTERNET_CANNOT_CONNECT:
        case ERROR_INTERNET_CONNECTION_ABORTED:
        case ERROR_INTERNET_CONNECTION_RESET:
            return CRYPT_E_REVOCATION_OFFLINE;
        case ERROR_INTERNET_INVALID_URL:
            return ERROR_INVALID_PARAMETER;
        case ERROR_INTERNET_UNRECOGNIZED_SCHEME:
            return CRYPT_E_NOT_FOUND;
        case ERROR_CANCELLED:
            return ERROR_CANCELLED;
        case CRYPT_E_NOT_FOUND:
        case CRYPT_E_BAD_MSG:
        case CRYPT_E_REVOKED:
        case CRYPT_E_NO_REVOCATION_CHECK:
        case CRYPT_E_REVOCATION_OFFLINE:
        case CRYPT_E_SECURITY_SETTINGS:
        case CRYPT_E_ASN1_EOD:
        case CRYPT_E_ASN1_CORRUPT:
        case CRYPT_E_ASN1_LARGE:
        case CRYPT_E_ASN1_BADTAG:
        case CERT_E_EXPIRED:
        case CERT_E_REVOKED:
        case CERT_E_REVOCATION_FAILURE:
            return code;
        default:
            return E_FAIL;
    }
}

WASM_EXPORT BOOL CryptNetIsRetryableError(DWORD code) {
    switch (code) {
        case 408u:
        case 429u:
        case 500u:
        case 502u:
        case 503u:
        case 504u:
        case ERROR_TIMEOUT:
        case ERROR_INTERNET_TIMEOUT:
        case ERROR_INTERNET_NAME_NOT_RESOLVED:
        case ERROR_INTERNET_CANNOT_CONNECT:
        case ERROR_INTERNET_CONNECTION_ABORTED:
        case ERROR_INTERNET_CONNECTION_RESET:
        case CRYPT_E_REVOCATION_OFFLINE:
            return TRUE;
        default:
            return FALSE;
    }
}

/* ---- URL scheme, OID, flag, and timeout rules ---- */

INTERNAL DWORD cn_classify_scheme_bytes(const BYTE *url, DWORD len) {
    if (url == NULL || len == 0u) {
        return CN_SCHEME_UNKNOWN;
    }
    if (len >= 8u && cn_memicmp_ascii(url, (const BYTE *)"https://", 8u)) {
        return CN_SCHEME_HTTPS;
    }
    if (len >= 7u && cn_memicmp_ascii(url, (const BYTE *)"http://", 7u)) {
        return CN_SCHEME_HTTP;
    }
    if (len >= 8u && cn_memicmp_ascii(url, (const BYTE *)"ldaps://", 8u)) {
        return CN_SCHEME_LDAPS;
    }
    if (len >= 7u && cn_memicmp_ascii(url, (const BYTE *)"ldap://", 7u)) {
        return CN_SCHEME_LDAP;
    }
    if (len >= 7u && cn_memicmp_ascii(url, (const BYTE *)"file://", 7u)) {
        return CN_SCHEME_FILE;
    }
    if (len >= 6u && cn_memicmp_ascii(url, (const BYTE *)"ftp://", 6u)) {
        return CN_SCHEME_FTP;
    }
    if (len >= 5u && cn_memicmp_ascii(url, (const BYTE *)"data:", 5u)) {
        return CN_SCHEME_DATA;
    }
    return CN_SCHEME_UNKNOWN;
}

WASM_EXPORT DWORD CryptNetClassifyUrlSchemeA(const BYTE *url) {
    if (url == NULL) {
        return CN_SCHEME_UNKNOWN;
    }
    DWORD len = cn_strlen(url, CN_MAX_URL_LEN);
    return cn_classify_scheme_bytes(url, len);
}

WASM_EXPORT DWORD CryptNetClassifyUrlSchemeW(const WCHAR *url) {
    if (url == NULL) {
        return CN_SCHEME_UNKNOWN;
    }
    BYTE ascii[16];
    DWORD len = 0u;
    if (!cn_wcs_to_ascii(url, 15u, ascii, &len)) {
        return CN_SCHEME_UNKNOWN;
    }
    return cn_classify_scheme_bytes(ascii, len);
}

WASM_EXPORT BOOL CryptNetValidateContextOid(DWORD oid) {
    switch (oid) {
        case CONTEXT_OID_CERTIFICATE:
        case CONTEXT_OID_CRL:
        case CONTEXT_OID_CTL:
        case CONTEXT_OID_PKCS7:
        case CONTEXT_OID_CAPI2_ANY:
        case CONTEXT_OID_OCSP_RESP:
            return TRUE;
        default:
            return FALSE;
    }
}

WASM_EXPORT BOOL CryptNetValidateUrlOid(DWORD oid) {
    switch (oid) {
        case URL_OID_CERTIFICATE_ISSUER:
        case URL_OID_CERTIFICATE_CRL_DIST_POINT:
        case URL_OID_CTL_USAGE:
        case URL_OID_CERTIFICATE_ONLY_OCSP:
        case URL_OID_CERTIFICATE_CRL_DIST_POINT_AND_OCSP:
        case URL_OID_CROSS_CERT_DIST_POINT:
        case URL_OID_CERTIFICATE_OCSP:
        case URL_OID_CERTIFICATE_AIA:
        case URL_OID_CERTIFICATE_FRESHEST_CRL:
        case URL_OID_CRL_FRESHEST_CRL:
            return TRUE;
        default:
            return FALSE;
    }
}

WASM_EXPORT BOOL CryptNetValidateRetrievalFlags(DWORD dwRetrievalFlags) {
    /* Cache-only and wire-only are mutually exclusive. */
    if ((dwRetrievalFlags & CRYPT_CACHE_ONLY_RETRIEVAL) != 0u &&
        (dwRetrievalFlags & CRYPT_WIRE_ONLY_RETRIEVAL) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    /* Offline check cannot be combined with explicit wire-only. */
    if ((dwRetrievalFlags & CRYPT_OFFLINE_CHECK_RETRIEVAL) != 0u &&
        (dwRetrievalFlags & CRYPT_WIRE_ONLY_RETRIEVAL) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD CryptNetComputeTimeout(DWORD dwTimeoutMs, DWORD dwRetrievalFlags) {
    if ((dwRetrievalFlags & CRYPT_CACHE_ONLY_RETRIEVAL) != 0u ||
        (dwRetrievalFlags & CRYPT_OFFLINE_CHECK_RETRIEVAL) != 0u) {
        return 0u;
    }
    if (dwTimeoutMs == 0u) {
        return CN_DEFAULT_TIMEOUT_MS;
    }
    if (dwTimeoutMs > CN_MAX_TIMEOUT_MS) {
        return CN_MAX_TIMEOUT_MS;
    }
    return dwTimeoutMs;
}

INTERNAL BOOL cn_validate_url_chars(const BYTE *url, DWORD len) {
    if (url == NULL || len == 0u || len >= CN_MAX_URL_LEN) {
        return FALSE;
    }
    for (DWORD i = 0u; i < len; i++) {
        BYTE c = url[i];
        if (c < 0x20u || c == 0x7Fu) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL CryptNetValidateUrlA(const BYTE *url, DWORD dwRetrievalFlags) {
    if (!CryptNetValidateRetrievalFlags(dwRetrievalFlags)) {
        return FALSE;
    }
    if (url == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD len = cn_strlen(url, CN_MAX_URL_LEN);
    if (!cn_validate_url_chars(url, len)) {
        g_last_error = ERROR_INTERNET_INVALID_URL;
        return FALSE;
    }
    DWORD scheme = cn_classify_scheme_bytes(url, len);
    if (scheme == CN_SCHEME_UNKNOWN) {
        g_last_error = ERROR_INTERNET_UNRECOGNIZED_SCHEME;
        return FALSE;
    }
    /* Reject empty authority on hierarchical schemes. */
    if (scheme == CN_SCHEME_HTTP || scheme == CN_SCHEME_HTTPS ||
        scheme == CN_SCHEME_LDAP || scheme == CN_SCHEME_LDAPS ||
        scheme == CN_SCHEME_FTP) {
        DWORD prefix_len = (scheme == CN_SCHEME_HTTPS || scheme == CN_SCHEME_LDAPS) ? 8u
                         : (scheme == CN_SCHEME_FTP) ? 6u : 7u;
        if (len <= prefix_len || url[prefix_len] == (BYTE)'/' || url[prefix_len] == (BYTE)' ') {
            g_last_error = ERROR_INTERNET_INVALID_URL;
            return FALSE;
        }
    }
    if (scheme == CN_SCHEME_FILE) {
        if ((dwRetrievalFlags & CRYPT_AIA_RETRIEVAL) != 0u &&
            (dwRetrievalFlags & CRYPT_ENABLE_FILE_RETRIEVAL) == 0u) {
            g_last_error = CRYPT_E_SECURITY_SETTINGS;
            return FALSE;
        }
    }
    if ((dwRetrievalFlags & CRYPT_AIA_RETRIEVAL) != 0u) {
        if (scheme == CN_SCHEME_FTP || scheme == CN_SCHEME_DATA) {
            g_last_error = ERROR_INTERNET_UNRECOGNIZED_SCHEME;
            return FALSE;
        }
    }
    if ((dwRetrievalFlags & CRYPT_HTTP_POST_RETRIEVAL) != 0u &&
        scheme != CN_SCHEME_HTTP && scheme != CN_SCHEME_HTTPS) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((dwRetrievalFlags & CRYPT_LDAP_FLAGS) != 0u &&
        scheme != CN_SCHEME_LDAP && scheme != CN_SCHEME_LDAPS) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptNetValidateUrlW(const WCHAR *url, DWORD dwRetrievalFlags) {
    if (url == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    BYTE buf[CN_MAX_URL_LEN];
    DWORD len = 0u;
    if (!cn_wcs_to_ascii(url, CN_MAX_URL_LEN - 1u, buf, &len)) {
        g_last_error = ERROR_INTERNET_INVALID_URL;
        return FALSE;
    }
    if (len >= CN_MAX_URL_LEN - 1u && url[len] != 0u) {
        g_last_error = ERROR_INTERNET_INVALID_URL;
        return FALSE;
    }
    return CryptNetValidateUrlA(buf, dwRetrievalFlags);
}

WASM_EXPORT BOOL CryptGetObjectUrlCheck(DWORD pszUrlOid, const BYTE *url, DWORD dwFlags) {
    if (!CryptNetValidateUrlOid(pszUrlOid)) {
        g_last_error = CRYPT_E_NOT_FOUND;
        return FALSE;
    }
    if (!CryptNetValidateUrlA(url, dwFlags)) {
        return FALSE;
    }
    DWORD scheme = CryptNetClassifyUrlSchemeA(url);
    if (pszUrlOid == URL_OID_CERTIFICATE_OCSP ||
        pszUrlOid == URL_OID_CERTIFICATE_ONLY_OCSP) {
        if (scheme != CN_SCHEME_HTTP && scheme != CN_SCHEME_HTTPS) {
            g_last_error = CRYPT_E_NOT_FOUND;
            return FALSE;
        }
    } else if (pszUrlOid == URL_OID_CERTIFICATE_CRL_DIST_POINT ||
               pszUrlOid == URL_OID_CERTIFICATE_FRESHEST_CRL ||
               pszUrlOid == URL_OID_CRL_FRESHEST_CRL) {
        if (scheme != CN_SCHEME_HTTP && scheme != CN_SCHEME_HTTPS &&
            scheme != CN_SCHEME_LDAP && scheme != CN_SCHEME_LDAPS &&
            scheme != CN_SCHEME_FILE) {
            g_last_error = CRYPT_E_NOT_FOUND;
            return FALSE;
        }
    } else if (pszUrlOid == URL_OID_CERTIFICATE_ISSUER ||
               pszUrlOid == URL_OID_CERTIFICATE_AIA) {
        if (scheme != CN_SCHEME_HTTP && scheme != CN_SCHEME_HTTPS &&
            scheme != CN_SCHEME_LDAP && scheme != CN_SCHEME_LDAPS) {
            g_last_error = CRYPT_E_NOT_FOUND;
            return FALSE;
        }
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD CryptNetEvaluateRetrievalPolicy(
    const BYTE *url,
    DWORD pszObjectOid,
    DWORD dwRetrievalFlags,
    DWORD dwTimeoutMs,
    DWORD *pEffectiveTimeoutMs,
    DWORD *pSchemeOut,
    DWORD *pDecisionOut)
{
    if (pEffectiveTimeoutMs != NULL) {
        *pEffectiveTimeoutMs = 0u;
    }
    if (pSchemeOut != NULL) {
        *pSchemeOut = CN_SCHEME_UNKNOWN;
    }
    if (pDecisionOut != NULL) {
        *pDecisionOut = CN_DECISION_DENY;
    }
    if (!CryptNetValidateContextOid(pszObjectOid)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return g_last_error;
    }
    if (!CryptNetValidateUrlA(url, dwRetrievalFlags)) {
        return g_last_error;
    }
    DWORD scheme = CryptNetClassifyUrlSchemeA(url);
    DWORD timeout = CryptNetComputeTimeout(dwTimeoutMs, dwRetrievalFlags);
    DWORD decision = CN_DECISION_CACHE_THEN_WIRE;

    if ((dwRetrievalFlags & CRYPT_CACHE_ONLY_RETRIEVAL) != 0u ||
        (dwRetrievalFlags & CRYPT_OFFLINE_CHECK_RETRIEVAL) != 0u) {
        decision = CN_DECISION_CACHE_ONLY;
    } else if ((dwRetrievalFlags & CRYPT_WIRE_ONLY_RETRIEVAL) != 0u) {
        decision = CN_DECISION_WIRE_ONLY;
    }

    if (pEffectiveTimeoutMs != NULL) {
        *pEffectiveTimeoutMs = timeout;
    }
    if (pSchemeOut != NULL) {
        *pSchemeOut = scheme;
    }
    if (pDecisionOut != NULL) {
        *pDecisionOut = decision;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- Cancel retrieval pool ---- */

WASM_EXPORT BOOL CryptInstallCancelRetrieval(
    DWORD pfnCancel,
    DWORD pvArg,
    DWORD dwFlags,
    DWORD pvReserved)
{
    (void)pvReserved;
    g_cancel_installed = 1u;
    g_cancel_fn = pfnCancel;
    g_cancel_arg = pvArg;
    g_cancel_flags = dwFlags;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptUninstallCancelRetrieval(DWORD dwFlags, DWORD pvReserved) {
    (void)dwFlags;
    (void)pvReserved;
    g_cancel_installed = 0u;
    g_cancel_fn = 0u;
    g_cancel_arg = 0u;
    g_cancel_flags = 0u;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD CryptNetRegisterAsyncRetrieval(DWORD dwFlags) {
    for (DWORD i = 0u; i < CN_MAX_ASYNC_SLOTS; i++) {
        if (g_async_slots[i].used == 0u) {
            g_async_slots[i].used = 1u;
            g_async_slots[i].cancelled = 0u;
            g_async_slots[i].flags = dwFlags;
            g_last_error = ERROR_SUCCESS;
            return i + 1u;
        }
    }
    g_last_error = ERROR_OUTOFMEMORY;
    return 0u;
}

WASM_EXPORT BOOL CryptCancelAsyncRetrieval(DWORD hAsyncRetrieval) {
    if (hAsyncRetrieval == 0u || hAsyncRetrieval > CN_MAX_ASYNC_SLOTS) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    CnAsyncSlot *slot = &g_async_slots[hAsyncRetrieval - 1u];
    if (slot->used == 0u) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    slot->cancelled = 1u;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptNetIsRetrievalCancelled(DWORD hAsyncRetrieval) {
    if (hAsyncRetrieval == 0u || hAsyncRetrieval > CN_MAX_ASYNC_SLOTS) {
        return FALSE;
    }
    CnAsyncSlot *slot = &g_async_slots[hAsyncRetrieval - 1u];
    return (slot->used != 0u && slot->cancelled != 0u) ? TRUE : FALSE;
}

WASM_EXPORT BOOL CryptNetCloseAsyncRetrieval(DWORD hAsyncRetrieval) {
    if (hAsyncRetrieval == 0u || hAsyncRetrieval > CN_MAX_ASYNC_SLOTS) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    CnAsyncSlot *slot = &g_async_slots[hAsyncRetrieval - 1u];
    if (slot->used == 0u) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    cn_memset(slot, 0, sizeof(*slot));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptNetIsCancelHandlerInstalled(void) {
    return g_cancel_installed ? TRUE : FALSE;
}

/* ---- URL Cache Entry Pool ---- */

INTERNAL int cn_cache_find_slot(const BYTE *url, DWORD url_len, DWORD url_hash, DWORD oid) {
    for (DWORD i = 0u; i < CN_CACHE_MAX_ENTRIES; i++) {
        CnCacheEntry *e = &g_cache[i];
        if (e->used != 0u && e->oid == oid && e->url_hash == url_hash && e->url_len == url_len) {
            if (cn_memicmp_ascii(e->url, url, url_len)) {
                return (int)i;
            }
        }
    }
    return -1;
}

INTERNAL DWORD cn_cache_pick_victim(uint64_t now_sec) {
    /* First prefer any free slot. */
    for (DWORD i = 0u; i < CN_CACHE_MAX_ENTRIES; i++) {
        if (g_cache[i].used == 0u) {
            return i;
        }
    }
    /* Next prefer an expired slot (non-sticky first, then any expired). */
    for (DWORD i = 0u; i < CN_CACHE_MAX_ENTRIES; i++) {
        CnCacheEntry *e = &g_cache[i];
        if (now_sec >= e->expires_at_sec && (e->flags & CRYPT_STICKY_CACHE_RETRIEVAL) == 0u) {
            g_cache_evictions++;
            return i;
        }
    }
    for (DWORD i = 0u; i < CN_CACHE_MAX_ENTRIES; i++) {
        if (now_sec >= g_cache[i].expires_at_sec) {
            g_cache_evictions++;
            return i;
        }
    }
    /* Finally LRU non-sticky, else LRU overall. */
    int best = -1;
    uint64_t best_ts = 0u;
    for (DWORD i = 0u; i < CN_CACHE_MAX_ENTRIES; i++) {
        CnCacheEntry *e = &g_cache[i];
        if ((e->flags & CRYPT_STICKY_CACHE_RETRIEVAL) == 0u) {
            if (best < 0 || e->last_access_sec < best_ts) {
                best = (int)i;
                best_ts = e->last_access_sec;
            }
        }
    }
    if (best < 0) {
        best = 0;
        best_ts = g_cache[0].last_access_sec;
        for (DWORD i = 1u; i < CN_CACHE_MAX_ENTRIES; i++) {
            if (g_cache[i].last_access_sec < best_ts) {
                best = (int)i;
                best_ts = g_cache[i].last_access_sec;
            }
        }
    }
    g_cache_evictions++;
    return (DWORD)best;
}

WASM_EXPORT DWORD CryptNetCachePut(
    const BYTE *url,
    DWORD oid,
    const BYTE *data,
    DWORD data_len,
    uint64_t now_sec,
    uint64_t ttl_sec,
    DWORD flags)
{
    if (url == NULL || (data == NULL && data_len > 0u)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if ((flags & CRYPT_DONT_CACHE_RESULT) != 0u) {
        g_last_error = ERROR_SUCCESS;
        return 0u;
    }
    DWORD url_len = cn_strlen(url, CN_CACHE_MAX_URL_LEN);
    if (url_len == 0u || url_len >= CN_CACHE_MAX_URL_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (data_len > CN_CACHE_MAX_DATA_LEN) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    if (ttl_sec == 0u) {
        ttl_sec = CN_CACHE_DEFAULT_TTL;
    } else if (ttl_sec > CN_CACHE_MAX_TTL) {
        ttl_sec = CN_CACHE_MAX_TTL;
    }

    DWORD url_hash = cn_fnv1a_lower(url, url_len);
    int idx = cn_cache_find_slot(url, url_len, url_hash, oid);
    DWORD slot_idx = (idx >= 0) ? (DWORD)idx : cn_cache_pick_victim(now_sec);

    CnCacheEntry *e = &g_cache[slot_idx];
    cn_memset(e, 0, sizeof(*e));
    e->used = 1u;
    e->flags = flags;
    e->oid = oid;
    e->url_hash = url_hash;
    e->url_len = url_len;
    cn_memcpy(e->url, url, url_len);
    e->inserted_at_sec = now_sec;
    e->expires_at_sec = now_sec + ttl_sec;
    e->last_access_sec = now_sec;
    e->hit_count = 0u;
    e->data_len = data_len;
    if (data_len > 0u) {
        cn_memcpy(e->data, data, data_len);
        e->data_hash = cn_fnv1a(data, data_len);
    }
    g_last_error = ERROR_SUCCESS;
    return slot_idx + 1u;
}

WASM_EXPORT DWORD CryptNetCacheLookup(
    const BYTE *url,
    DWORD oid,
    uint64_t now_sec,
    BYTE *out_buf,
    DWORD *inout_len,
    DWORD *out_flags)
{
    if (url == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return CN_CACHE_MISS;
    }
    DWORD url_len = cn_strlen(url, CN_CACHE_MAX_URL_LEN);
    if (url_len == 0u || url_len >= CN_CACHE_MAX_URL_LEN) {
        g_cache_misses++;
        g_last_error = CRYPT_E_NOT_FOUND;
        return CN_CACHE_MISS;
    }
    DWORD url_hash = cn_fnv1a_lower(url, url_len);
    int idx = cn_cache_find_slot(url, url_len, url_hash, oid);
    if (idx < 0) {
        g_cache_misses++;
        g_last_error = CRYPT_E_NOT_FOUND;
        return CN_CACHE_MISS;
    }
    CnCacheEntry *e = &g_cache[idx];
    if (now_sec >= e->expires_at_sec) {
        g_cache_expired_hits++;
        g_last_error = CERT_E_EXPIRED;
        return CN_CACHE_EXPIRED;
    }
    if (out_flags != NULL) {
        *out_flags = e->flags;
    }
    if (inout_len != NULL) {
        DWORD cap = *inout_len;
        *inout_len = e->data_len;
        if (out_buf != NULL) {
            if (cap < e->data_len) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return CN_CACHE_BUFFER_TOO_SMALL;
            }
            if (e->data_len > 0u) {
                cn_memcpy(out_buf, e->data, e->data_len);
            }
        }
    }
    e->last_access_sec = now_sec;
    e->hit_count++;
    g_cache_hits++;
    g_last_error = ERROR_SUCCESS;
    return CN_CACHE_HIT;
}

WASM_EXPORT BOOL CryptNetCacheSetEtag(
    const BYTE *url,
    DWORD oid,
    const BYTE *etag,
    DWORD etag_len)
{
    if (url == NULL || (etag == NULL && etag_len > 0u) || etag_len >= CN_CACHE_MAX_ETAG_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD url_len = cn_strlen(url, CN_CACHE_MAX_URL_LEN);
    DWORD url_hash = cn_fnv1a_lower(url, url_len);
    int idx = cn_cache_find_slot(url, url_len, url_hash, oid);
    if (idx < 0) {
        g_last_error = CRYPT_E_NOT_FOUND;
        return FALSE;
    }
    CnCacheEntry *e = &g_cache[idx];
    cn_memset(e->etag, 0, sizeof(e->etag));
    if (etag_len > 0u) {
        cn_memcpy(e->etag, etag, etag_len);
    }
    e->etag_len = etag_len;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptNetCacheGetEtag(
    const BYTE *url,
    DWORD oid,
    BYTE *out_buf,
    DWORD *inout_len)
{
    if (url == NULL || inout_len == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD url_len = cn_strlen(url, CN_CACHE_MAX_URL_LEN);
    DWORD url_hash = cn_fnv1a_lower(url, url_len);
    int idx = cn_cache_find_slot(url, url_len, url_hash, oid);
    if (idx < 0) {
        g_last_error = CRYPT_E_NOT_FOUND;
        return FALSE;
    }
    CnCacheEntry *e = &g_cache[idx];
    DWORD cap = *inout_len;
    *inout_len = e->etag_len;
    if (out_buf != NULL) {
        if (cap < e->etag_len) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        if (e->etag_len > 0u) {
            cn_memcpy(out_buf, e->etag, e->etag_len);
        }
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptNetCacheEvict(const BYTE *url, DWORD oid) {
    if (url == NULL) {
        return FALSE;
    }
    DWORD url_len = cn_strlen(url, CN_CACHE_MAX_URL_LEN);
    DWORD url_hash = cn_fnv1a_lower(url, url_len);
    int idx = cn_cache_find_slot(url, url_len, url_hash, oid);
    if (idx < 0) {
        return FALSE;
    }
    cn_memset(&g_cache[idx], 0, sizeof(CnCacheEntry));
    g_cache_evictions++;
    return TRUE;
}

WASM_EXPORT DWORD CryptNetCacheFlushExpired(uint64_t now_sec) {
    DWORD evicted = 0u;
    for (DWORD i = 0u; i < CN_CACHE_MAX_ENTRIES; i++) {
        if (g_cache[i].used != 0u && now_sec >= g_cache[i].expires_at_sec) {
            cn_memset(&g_cache[i], 0, sizeof(CnCacheEntry));
            evicted++;
            g_cache_evictions++;
        }
    }
    return evicted;
}

WASM_EXPORT DWORD CryptNetCacheFlushAll(BOOL include_sticky) {
    DWORD evicted = 0u;
    for (DWORD i = 0u; i < CN_CACHE_MAX_ENTRIES; i++) {
        if (g_cache[i].used != 0u) {
            if (include_sticky || (g_cache[i].flags & CRYPT_STICKY_CACHE_RETRIEVAL) == 0u) {
                cn_memset(&g_cache[i], 0, sizeof(CnCacheEntry));
                evicted++;
                g_cache_evictions++;
            }
        }
    }
    return evicted;
}

WASM_EXPORT DWORD CryptNetCacheCount(void) {
    DWORD count = 0u;
    for (DWORD i = 0u; i < CN_CACHE_MAX_ENTRIES; i++) {
        if (g_cache[i].used != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT void CryptNetCacheStats(
    DWORD *out_hits,
    DWORD *out_misses,
    DWORD *out_expired_hits,
    DWORD *out_evictions)
{
    if (out_hits != NULL) {
        *out_hits = g_cache_hits;
    }
    if (out_misses != NULL) {
        *out_misses = g_cache_misses;
    }
    if (out_expired_hits != NULL) {
        *out_expired_hits = g_cache_expired_hits;
    }
    if (out_evictions != NULL) {
        *out_evictions = g_cache_evictions;
    }
}

/* ---- Strict ASN.1 DER TLV reader ---- */

typedef struct {
    BYTE  tag;
    DWORD val_off;
    DWORD val_len;
    DWORD next_off;
} CnDerTlv;

INTERNAL DWORD cn_der_read_tlv(const BYTE *buf, DWORD buf_len, DWORD off, CnDerTlv *out) {
    if (buf == NULL || out == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (off + 2u > buf_len || off >= buf_len) {
        return CRYPT_E_ASN1_EOD;
    }
    BYTE tag = buf[off];
    BYTE len_b = buf[off + 1u];
    DWORD hdr_end = off + 2u;
    DWORD val_len = 0u;

    if ((len_b & 0x80u) == 0u) {
        val_len = (DWORD)len_b;
    } else {
        DWORD nbytes = (DWORD)(len_b & 0x7Fu);
        /* Reject indefinite length (0x80) and lengths > 4 bytes. */
        if (nbytes == 0u) {
            return CRYPT_E_ASN1_CORRUPT;
        }
        if (nbytes > 4u) {
            return CRYPT_E_ASN1_LARGE;
        }
        if (hdr_end + nbytes > buf_len) {
            return CRYPT_E_ASN1_EOD;
        }
        /* Reject non-minimal leading zero byte in long form. */
        if (buf[hdr_end] == 0u) {
            return CRYPT_E_ASN1_CORRUPT;
        }
        for (DWORD i = 0u; i < nbytes; i++) {
            val_len = (val_len << 8u) | (DWORD)buf[hdr_end + i];
        }
        hdr_end += nbytes;
        /* Reject long form encoding for values < 128. */
        if (val_len < 128u) {
            return CRYPT_E_ASN1_CORRUPT;
        }
    }

    if (val_len > buf_len - hdr_end) {
        return CRYPT_E_ASN1_EOD;
    }

    out->tag = tag;
    out->val_off = hdr_end;
    out->val_len = val_len;
    out->next_off = hdr_end + val_len;
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL CryptNetDerReadTlv(
    const BYTE *buf,
    DWORD buf_len,
    DWORD offset,
    DWORD *out_tag,
    DWORD *out_val_off,
    DWORD *out_val_len,
    DWORD *out_next_off)
{
    CnDerTlv tlv;
    DWORD err = cn_der_read_tlv(buf, buf_len, offset, &tlv);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return FALSE;
    }
    if (out_tag != NULL) {
        *out_tag = (DWORD)tlv.tag;
    }
    if (out_val_off != NULL) {
        *out_val_off = tlv.val_off;
    }
    if (out_val_len != NULL) {
        *out_val_len = tlv.val_len;
    }
    if (out_next_off != NULL) {
        *out_next_off = tlv.next_off;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- ASN.1 UTCTime / GeneralizedTime parser ---- */

INTERNAL BOOL cn_is_leap_year(uint32_t y) {
    return ((y % 4u == 0u) && (y % 100u != 0u)) || (y % 400u == 0u);
}

INTERNAL uint32_t cn_days_in_month(uint32_t y, uint32_t m) {
    static const uint8_t days[12] = {
        31u, 28u, 31u, 30u, 31u, 30u, 31u, 31u, 30u, 31u, 30u, 31u
    };
    if (m < 1u || m > 12u) {
        return 0u;
    }
    if (m == 2u && cn_is_leap_year(y)) {
        return 29u;
    }
    return (uint32_t)days[m - 1u];
}

INTERNAL BOOL cn_parse_digits(const BYTE *p, DWORD count, uint32_t *out) {
    uint32_t v = 0u;
    for (DWORD i = 0u; i < count; i++) {
        if (p[i] < (BYTE)'0' || p[i] > (BYTE)'9') {
            return FALSE;
        }
        v = v * 10u + (uint32_t)(p[i] - (BYTE)'0');
    }
    *out = v;
    return TRUE;
}

INTERNAL BOOL cn_calendar_to_epoch(
    uint32_t year,
    uint32_t month,
    uint32_t day,
    uint32_t hour,
    uint32_t minute,
    uint32_t second,
    uint64_t *out_epoch)
{
    if (year < 1970u || year > 9999u) {
        return FALSE;
    }
    if (month < 1u || month > 12u) {
        return FALSE;
    }
    uint32_t dim = cn_days_in_month(year, month);
    if (day < 1u || day > dim) {
        return FALSE;
    }
    if (hour > 23u || minute > 59u || second > 59u) {
        return FALSE;
    }

    uint64_t days = 0u;
    for (uint32_t y = 1970u; y < year; y++) {
        days += cn_is_leap_year(y) ? 366u : 365u;
    }
    for (uint32_t m = 1u; m < month; m++) {
        days += (uint64_t)cn_days_in_month(year, m);
    }
    days += (uint64_t)(day - 1u);

    *out_epoch = days * 86400u + (uint64_t)hour * 3600u + (uint64_t)minute * 60u + (uint64_t)second;
    return TRUE;
}

INTERNAL BOOL cn_parse_asn1_time_tlv(const BYTE *buf, const CnDerTlv *tlv, uint64_t *out_epoch) {
    if (buf == NULL || tlv == NULL || out_epoch == NULL) {
        return FALSE;
    }
    const BYTE *p = buf + tlv->val_off;
    uint32_t year = 0u, mon = 0u, day = 0u, hour = 0u, min = 0u, sec = 0u;

    if (tlv->tag == ASN1_TAG_UTCTIME) {
        /* RFC 5280 requires YYMMDDHHMMSSZ (13 bytes). */
        if (tlv->val_len != 13u || p[12] != (BYTE)'Z') {
            return FALSE;
        }
        uint32_t yy = 0u;
        if (!cn_parse_digits(p, 2u, &yy) ||
            !cn_parse_digits(p + 2u, 2u, &mon) ||
            !cn_parse_digits(p + 4u, 2u, &day) ||
            !cn_parse_digits(p + 6u, 2u, &hour) ||
            !cn_parse_digits(p + 8u, 2u, &min) ||
            !cn_parse_digits(p + 10u, 2u, &sec)) {
            return FALSE;
        }
        /* RFC 5280 Section 4.1.2.5.1: >= 50 -> 19xx, < 50 -> 20xx. */
        year = (yy >= 50u) ? (1900u + yy) : (2000u + yy);
    } else if (tlv->tag == ASN1_TAG_GENERALIZEDTIME) {
        /* RFC 5280 requires YYYYMMDDHHMMSSZ (15 bytes). */
        if (tlv->val_len != 15u || p[14] != (BYTE)'Z') {
            return FALSE;
        }
        if (!cn_parse_digits(p, 4u, &year) ||
            !cn_parse_digits(p + 4u, 2u, &mon) ||
            !cn_parse_digits(p + 6u, 2u, &day) ||
            !cn_parse_digits(p + 8u, 2u, &hour) ||
            !cn_parse_digits(p + 10u, 2u, &min) ||
            !cn_parse_digits(p + 12u, 2u, &sec)) {
            return FALSE;
        }
    } else {
        return FALSE;
    }

    return cn_calendar_to_epoch(year, mon, day, hour, min, sec, out_epoch);
}

WASM_EXPORT BOOL CryptNetParseAsn1Time(const BYTE *buf, DWORD buf_len, uint64_t *out_epoch_sec) {
    CnDerTlv tlv;
    DWORD err = cn_der_read_tlv(buf, buf_len, 0u, &tlv);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return FALSE;
    }
    if (!cn_parse_asn1_time_tlv(buf, &tlv, out_epoch_sec)) {
        g_last_error = CRYPT_E_ASN1_CORRUPT;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Serial comparison helper (strips single leading DER 0x00 sign byte) ---- */

INTERNAL BOOL cn_serial_equal(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    while (a_len > 1u && a[0] == 0u) {
        a++;
        a_len--;
    }
    while (b_len > 1u && b[0] == 0u) {
        b++;
        b_len--;
    }
    if (a_len != b_len) {
        return FALSE;
    }
    return cn_memcmp(a, b, a_len) == 0 ? TRUE : FALSE;
}

/* ---- RFC 5280 CRL Reason Code extension parser ---- */

INTERNAL void cn_parse_crl_entry_reason(
    const BYTE *der,
    DWORD ext_seq_off,
    DWORD ext_seq_end,
    DWORD *out_reason)
{
    if (out_reason == NULL) {
        return;
    }
    *out_reason = 0u; /* unspecified */
    DWORD off = ext_seq_off;
    while (off < ext_seq_end) {
        CnDerTlv ext;
        if (cn_der_read_tlv(der, ext_seq_end, off, &ext) != ERROR_SUCCESS ||
            ext.tag != ASN1_TAG_SEQUENCE) {
            return;
        }
        off = ext.next_off;

        DWORD eo = ext.val_off;
        DWORD ee = ext.val_off + ext.val_len;
        CnDerTlv oid_tlv;
        if (cn_der_read_tlv(der, ee, eo, &oid_tlv) != ERROR_SUCCESS ||
            oid_tlv.tag != ASN1_TAG_OID) {
            continue;
        }
        if (oid_tlv.val_len != sizeof(g_oid_crl_reasons) ||
            cn_memcmp(der + oid_tlv.val_off, g_oid_crl_reasons, sizeof(g_oid_crl_reasons)) != 0) {
            continue;
        }
        eo = oid_tlv.next_off;
        CnDerTlv next_tlv;
        if (cn_der_read_tlv(der, ee, eo, &next_tlv) != ERROR_SUCCESS) {
            return;
        }
        if (next_tlv.tag == ASN1_TAG_BOOLEAN) {
            eo = next_tlv.next_off;
            if (cn_der_read_tlv(der, ee, eo, &next_tlv) != ERROR_SUCCESS) {
                return;
            }
        }
        if (next_tlv.tag != ASN1_TAG_OCTET_STRING) {
            return;
        }
        CnDerTlv enum_tlv;
        if (cn_der_read_tlv(der, next_tlv.val_off + next_tlv.val_len, next_tlv.val_off, &enum_tlv) != ERROR_SUCCESS) {
            return;
        }
        if (enum_tlv.tag == ASN1_TAG_ENUMERATED && enum_tlv.val_len == 1u) {
            *out_reason = (DWORD)der[enum_tlv.val_off];
        }
        return;
    }
}

/* ---- RFC 5280 X.509 CRL ASN.1/DER framing & lookup ---- */

typedef struct {
    DWORD    version;
    uint64_t this_update;
    uint64_t next_update;
    DWORD    has_next_update;
    DWORD    revoked_off;
    DWORD    revoked_end;
    DWORD    has_revoked;
    DWORD    revoked_count;
    DWORD    crl_ext_present;
} CnCrlInfo;

INTERNAL DWORD cn_crl_parse_internal(const BYTE *der, DWORD der_len, CnCrlInfo *info) {
    if (der == NULL || info == NULL || der_len == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    cn_memset(info, 0, sizeof(*info));

    CnDerTlv cert_list;
    DWORD err = cn_der_read_tlv(der, der_len, 0u, &cert_list);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (cert_list.tag != ASN1_TAG_SEQUENCE) {
        return CRYPT_E_ASN1_BADTAG;
    }
    if (cert_list.next_off != der_len) {
        return CRYPT_E_ASN1_CORRUPT;
    }

    DWORD off = cert_list.val_off;
    DWORD end = cert_list.val_off + cert_list.val_len;

    /* TBSCertList SEQUENCE */
    CnDerTlv tbs;
    err = cn_der_read_tlv(der, end, off, &tbs);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (tbs.tag != ASN1_TAG_SEQUENCE) {
        return CRYPT_E_ASN1_BADTAG;
    }
    off = tbs.next_off;

    /* signatureAlgorithm SEQUENCE */
    CnDerTlv sig_alg;
    err = cn_der_read_tlv(der, end, off, &sig_alg);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (sig_alg.tag != ASN1_TAG_SEQUENCE) {
        return CRYPT_E_ASN1_BADTAG;
    }
    off = sig_alg.next_off;

    /* signatureValue BIT STRING */
    CnDerTlv sig_val;
    err = cn_der_read_tlv(der, end, off, &sig_val);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (sig_val.tag != ASN1_TAG_BIT_STRING || sig_val.val_len < 1u) {
        return CRYPT_E_ASN1_BADTAG;
    }
    if (der[sig_val.val_off] > 7u) {
        return CRYPT_E_ASN1_CORRUPT;
    }
    if (sig_val.next_off != end) {
        return CRYPT_E_ASN1_CORRUPT;
    }

    /* Parse inside TBSCertList */
    DWORD to = tbs.val_off;
    DWORD te = tbs.val_off + tbs.val_len;
    CnDerTlv t;

    err = cn_der_read_tlv(der, te, to, &t);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    /* Optional version INTEGER (default v1 = 0, v2 = 1) */
    if (t.tag == ASN1_TAG_INTEGER) {
        if (t.val_len != 1u || der[t.val_off] > 1u) {
            return CRYPT_E_ASN1_CORRUPT;
        }
        info->version = (DWORD)der[t.val_off];
        to = t.next_off;
        err = cn_der_read_tlv(der, te, to, &t);
        if (err != ERROR_SUCCESS) {
            return err;
        }
    } else {
        info->version = 0u;
    }

    /* signature AlgorithmIdentifier SEQUENCE */
    if (t.tag != ASN1_TAG_SEQUENCE) {
        return CRYPT_E_ASN1_BADTAG;
    }
    to = t.next_off;

    /* issuer Name SEQUENCE */
    err = cn_der_read_tlv(der, te, to, &t);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (t.tag != ASN1_TAG_SEQUENCE) {
        return CRYPT_E_ASN1_BADTAG;
    }
    to = t.next_off;

    /* thisUpdate Time */
    err = cn_der_read_tlv(der, te, to, &t);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (!cn_parse_asn1_time_tlv(der, &t, &info->this_update)) {
        return CRYPT_E_ASN1_CORRUPT;
    }
    to = t.next_off;

    /* Optional nextUpdate Time */
    if (to < te) {
        err = cn_der_read_tlv(der, te, to, &t);
        if (err != ERROR_SUCCESS) {
            return err;
        }
        if (t.tag == ASN1_TAG_UTCTIME || t.tag == ASN1_TAG_GENERALIZEDTIME) {
            if (!cn_parse_asn1_time_tlv(der, &t, &info->next_update)) {
                return CRYPT_E_ASN1_CORRUPT;
            }
            if (info->next_update < info->this_update) {
                return CERT_E_VALIDITYPERIODNESTING;
            }
            info->has_next_update = 1u;
            to = t.next_off;
        }
    }

    /* Optional revokedCertificates SEQUENCE OF SEQUENCE */
    if (to < te) {
        err = cn_der_read_tlv(der, te, to, &t);
        if (err != ERROR_SUCCESS) {
            return err;
        }
        if (t.tag == ASN1_TAG_SEQUENCE) {
            info->has_revoked = 1u;
            info->revoked_off = t.val_off;
            info->revoked_end = t.val_off + t.val_len;

            DWORD ro = info->revoked_off;
            while (ro < info->revoked_end) {
                CnDerTlv entry;
                err = cn_der_read_tlv(der, info->revoked_end, ro, &entry);
                if (err != ERROR_SUCCESS) {
                    return err;
                }
                if (entry.tag != ASN1_TAG_SEQUENCE) {
                    return CRYPT_E_ASN1_BADTAG;
                }
                DWORD eo = entry.val_off;
                DWORD ee = entry.val_off + entry.val_len;
                CnDerTlv serial_tlv;
                err = cn_der_read_tlv(der, ee, eo, &serial_tlv);
                if (err != ERROR_SUCCESS || serial_tlv.tag != ASN1_TAG_INTEGER) {
                    return CRYPT_E_ASN1_BADTAG;
                }
                eo = serial_tlv.next_off;
                CnDerTlv revdate_tlv;
                uint64_t dummy_ts = 0u;
                err = cn_der_read_tlv(der, ee, eo, &revdate_tlv);
                if (err != ERROR_SUCCESS || !cn_parse_asn1_time_tlv(der, &revdate_tlv, &dummy_ts)) {
                    return CRYPT_E_ASN1_CORRUPT;
                }
                info->revoked_count++;
                ro = entry.next_off;
            }
            to = t.next_off;
        }
    }

    /* Optional crlExtensions [0] EXPLICIT Extensions */
    if (to < te) {
        err = cn_der_read_tlv(der, te, to, &t);
        if (err != ERROR_SUCCESS) {
            return err;
        }
        if (t.tag != ASN1_TAG_CTX_CONS_0) {
            return CRYPT_E_ASN1_BADTAG;
        }
        info->crl_ext_present = 1u;
        to = t.next_off;
    }

    if (to != te) {
        return CRYPT_E_ASN1_CORRUPT;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL CryptNetCrlParseHeader(
    const BYTE *der,
    DWORD der_len,
    DWORD *out_version,
    uint64_t *out_this_update,
    uint64_t *out_next_update,
    DWORD *out_revoked_count,
    DWORD *out_crl_ext_present)
{
    CnCrlInfo info;
    DWORD err = cn_crl_parse_internal(der, der_len, &info);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return FALSE;
    }
    if (out_version != NULL) {
        *out_version = info.version;
    }
    if (out_this_update != NULL) {
        *out_this_update = info.this_update;
    }
    if (out_next_update != NULL) {
        *out_next_update = info.has_next_update ? info.next_update : 0u;
    }
    if (out_revoked_count != NULL) {
        *out_revoked_count = info.revoked_count;
    }
    if (out_crl_ext_present != NULL) {
        *out_crl_ext_present = info.crl_ext_present;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT int32_t CryptNetCrlCheckTimeValidity(
    const BYTE *der,
    DWORD der_len,
    uint64_t now_sec)
{
    CnCrlInfo info;
    DWORD err = cn_crl_parse_internal(der, der_len, &info);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return CN_TIME_PARSE_ERROR;
    }
    if (now_sec < info.this_update) {
        g_last_error = CERT_E_EXPIRED;
        return CN_TIME_NOT_YET_VALID;
    }
    if (info.has_next_update && now_sec > info.next_update) {
        g_last_error = CERT_E_EXPIRED;
        return CN_TIME_EXPIRED;
    }
    g_last_error = ERROR_SUCCESS;
    return CN_TIME_VALID;
}

/*
 * Returns:
 *   1 if serial is revoked (populates out_revocation_sec and out_reason_code)
 *   0 if serial is not listed in CRL
 *  -1 if CRL is malformed
 */
WASM_EXPORT int32_t CryptNetCrlLookupSerial(
    const BYTE *der,
    DWORD der_len,
    const BYTE *serial,
    DWORD serial_len,
    uint64_t *out_revocation_sec,
    DWORD *out_reason_code)
{
    if (serial == NULL || serial_len == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return -1;
    }
    CnCrlInfo info;
    DWORD err = cn_crl_parse_internal(der, der_len, &info);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return -1;
    }
    if (!info.has_revoked) {
        g_last_error = ERROR_SUCCESS;
        return 0;
    }
    DWORD ro = info.revoked_off;
    while (ro < info.revoked_end) {
        CnDerTlv entry;
        if (cn_der_read_tlv(der, info.revoked_end, ro, &entry) != ERROR_SUCCESS) {
            g_last_error = CRYPT_E_ASN1_CORRUPT;
            return -1;
        }
        DWORD eo = entry.val_off;
        DWORD ee = entry.val_off + entry.val_len;

        CnDerTlv serial_tlv;
        if (cn_der_read_tlv(der, ee, eo, &serial_tlv) != ERROR_SUCCESS) {
            g_last_error = CRYPT_E_ASN1_CORRUPT;
            return -1;
        }
        eo = serial_tlv.next_off;

        if (cn_serial_equal(der + serial_tlv.val_off, serial_tlv.val_len, serial, serial_len)) {
            CnDerTlv revdate_tlv;
            uint64_t rev_ts = 0u;
            if (cn_der_read_tlv(der, ee, eo, &revdate_tlv) != ERROR_SUCCESS ||
                !cn_parse_asn1_time_tlv(der, &revdate_tlv, &rev_ts)) {
                g_last_error = CRYPT_E_ASN1_CORRUPT;
                return -1;
            }
            if (out_revocation_sec != NULL) {
                *out_revocation_sec = rev_ts;
            }
            if (out_reason_code != NULL) {
                *out_reason_code = 0u;
                eo = revdate_tlv.next_off;
                if (eo < ee) {
                    CnDerTlv ext_seq;
                    if (cn_der_read_tlv(der, ee, eo, &ext_seq) == ERROR_SUCCESS &&
                        ext_seq.tag == ASN1_TAG_SEQUENCE) {
                        cn_parse_crl_entry_reason(der, ext_seq.val_off, ext_seq.val_off + ext_seq.val_len, out_reason_code);
                    }
                }
            }
            g_last_error = CRYPT_E_REVOKED;
            return 1;
        }
        ro = entry.next_off;
    }
    g_last_error = ERROR_SUCCESS;
    return 0;
}

/*
 * Extracts the RFC 5280 id-ce-cRLNumber (2.5.29.20) extension INTEGER
 * from a CRL's crlExtensions block, returning its byte length (big-endian)
 * into out_buf (up to *inout_len). Returns TRUE if present, FALSE otherwise.
 */
WASM_EXPORT BOOL CryptNetCrlGetCrlNumber(
    const BYTE *der,
    DWORD der_len,
    BYTE *out_buf,
    DWORD *inout_len)
{
    if (inout_len == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    CnCrlInfo info;
    DWORD err = cn_crl_parse_internal(der, der_len, &info);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return FALSE;
    }
    if (!info.crl_ext_present) {
        g_last_error = CRYPT_E_NOT_FOUND;
        return FALSE;
    }

    /* Locate crlExtensions [0] EXPLICIT inside TBSCertList. */
    CnDerTlv cert_list, tbs;
    if (cn_der_read_tlv(der, der_len, 0u, &cert_list) != ERROR_SUCCESS ||
        cn_der_read_tlv(der, cert_list.val_off + cert_list.val_len, cert_list.val_off, &tbs) != ERROR_SUCCESS) {
        g_last_error = CRYPT_E_ASN1_CORRUPT;
        return FALSE;
    }
    DWORD to = tbs.val_off;
    DWORD te = tbs.val_off + tbs.val_len;
    CnDerTlv last_tlv;
    cn_memset(&last_tlv, 0, sizeof(last_tlv));
    while (to < te) {
        if (cn_der_read_tlv(der, te, to, &last_tlv) != ERROR_SUCCESS) {
            g_last_error = CRYPT_E_ASN1_CORRUPT;
            return FALSE;
        }
        to = last_tlv.next_off;
    }
    if (last_tlv.tag != ASN1_TAG_CTX_CONS_0) {
        g_last_error = CRYPT_E_NOT_FOUND;
        return FALSE;
    }
    CnDerTlv exts_seq;
    if (cn_der_read_tlv(der, last_tlv.val_off + last_tlv.val_len, last_tlv.val_off, &exts_seq) != ERROR_SUCCESS ||
        exts_seq.tag != ASN1_TAG_SEQUENCE) {
        g_last_error = CRYPT_E_ASN1_CORRUPT;
        return FALSE;
    }

    DWORD off = exts_seq.val_off;
    DWORD end = exts_seq.val_off + exts_seq.val_len;
    while (off < end) {
        CnDerTlv ext;
        if (cn_der_read_tlv(der, end, off, &ext) != ERROR_SUCCESS || ext.tag != ASN1_TAG_SEQUENCE) {
            g_last_error = CRYPT_E_ASN1_CORRUPT;
            return FALSE;
        }
        off = ext.next_off;
        DWORD eo = ext.val_off;
        DWORD ee = ext.val_off + ext.val_len;
        CnDerTlv oid_tlv, val_tlv;
        if (cn_der_read_tlv(der, ee, eo, &oid_tlv) != ERROR_SUCCESS || oid_tlv.tag != ASN1_TAG_OID) {
            continue;
        }
        if (oid_tlv.val_len != sizeof(g_oid_crl_number) ||
            cn_memcmp(der + oid_tlv.val_off, g_oid_crl_number, sizeof(g_oid_crl_number)) != 0) {
            continue;
        }
        eo = oid_tlv.next_off;
        if (cn_der_read_tlv(der, ee, eo, &val_tlv) != ERROR_SUCCESS) {
            g_last_error = CRYPT_E_ASN1_CORRUPT;
            return FALSE;
        }
        if (val_tlv.tag == ASN1_TAG_BOOLEAN) {
            eo = val_tlv.next_off;
            if (cn_der_read_tlv(der, ee, eo, &val_tlv) != ERROR_SUCCESS) {
                g_last_error = CRYPT_E_ASN1_CORRUPT;
                return FALSE;
            }
        }
        if (val_tlv.tag != ASN1_TAG_OCTET_STRING) {
            g_last_error = CRYPT_E_ASN1_BADTAG;
            return FALSE;
        }
        CnDerTlv num_tlv;
        if (cn_der_read_tlv(der, val_tlv.val_off + val_tlv.val_len, val_tlv.val_off, &num_tlv) != ERROR_SUCCESS ||
            num_tlv.tag != ASN1_TAG_INTEGER) {
            g_last_error = CRYPT_E_ASN1_CORRUPT;
            return FALSE;
        }
        DWORD cap = *inout_len;
        *inout_len = num_tlv.val_len;
        if (out_buf != NULL) {
            if (cap < num_tlv.val_len) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            cn_memcpy(out_buf, der + num_tlv.val_off, num_tlv.val_len);
        }
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    g_last_error = CRYPT_E_NOT_FOUND;
    return FALSE;
}

/* ---- RFC 6960 OCSP Response ASN.1/DER framing parser ---- */

WASM_EXPORT BOOL CryptNetOcspParseResponseStatus(
    const BYTE *der,
    DWORD der_len,
    DWORD *out_status,
    DWORD *out_is_basic,
    DWORD *out_basic_off,
    DWORD *out_basic_len)
{
    if (out_status != NULL) {
        *out_status = 0xFFFFFFFFu;
    }
    if (out_is_basic != NULL) {
        *out_is_basic = 0u;
    }
    if (out_basic_off != NULL) {
        *out_basic_off = 0u;
    }
    if (out_basic_len != NULL) {
        *out_basic_len = 0u;
    }
    if (der == NULL || der_len == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    CnDerTlv outer;
    DWORD err = cn_der_read_tlv(der, der_len, 0u, &outer);
    if (err != ERROR_SUCCESS || outer.tag != ASN1_TAG_SEQUENCE || outer.next_off != der_len) {
        g_last_error = (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
        return FALSE;
    }

    DWORD off = outer.val_off;
    DWORD end = outer.val_off + outer.val_len;

    /* responseStatus ENUMERATED */
    CnDerTlv status_tlv;
    err = cn_der_read_tlv(der, end, off, &status_tlv);
    if (err != ERROR_SUCCESS || status_tlv.tag != ASN1_TAG_ENUMERATED || status_tlv.val_len != 1u) {
        g_last_error = (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
        return FALSE;
    }
    DWORD status = (DWORD)der[status_tlv.val_off];
    if (status > CN_OCSP_STATUS_UNAUTHORIZED || status == 4u) {
        g_last_error = CRYPT_E_ASN1_CORRUPT;
        return FALSE;
    }
    if (out_status != NULL) {
        *out_status = status;
    }
    off = status_tlv.next_off;

    /* Optional responseBytes [0] EXPLICIT ResponseBytes */
    if (off < end) {
        CnDerTlv ctx0;
        err = cn_der_read_tlv(der, end, off, &ctx0);
        if (err != ERROR_SUCCESS || ctx0.tag != ASN1_TAG_CTX_CONS_0 || ctx0.next_off != end) {
            g_last_error = (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
            return FALSE;
        }
        CnDerTlv resp_bytes;
        err = cn_der_read_tlv(der, ctx0.val_off + ctx0.val_len, ctx0.val_off, &resp_bytes);
        if (err != ERROR_SUCCESS || resp_bytes.tag != ASN1_TAG_SEQUENCE) {
            g_last_error = (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
            return FALSE;
        }
        DWORD ro = resp_bytes.val_off;
        DWORD re = resp_bytes.val_off + resp_bytes.val_len;
        CnDerTlv oid_tlv;
        err = cn_der_read_tlv(der, re, ro, &oid_tlv);
        if (err != ERROR_SUCCESS || oid_tlv.tag != ASN1_TAG_OID) {
            g_last_error = (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
            return FALSE;
        }
        ro = oid_tlv.next_off;
        CnDerTlv oct_tlv;
        err = cn_der_read_tlv(der, re, ro, &oct_tlv);
        if (err != ERROR_SUCCESS || oct_tlv.tag != ASN1_TAG_OCTET_STRING) {
            g_last_error = (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
            return FALSE;
        }
        if (oid_tlv.val_len == sizeof(g_oid_ocsp_basic) &&
            cn_memcmp(der + oid_tlv.val_off, g_oid_ocsp_basic, sizeof(g_oid_ocsp_basic)) == 0) {
            if (out_is_basic != NULL) {
                *out_is_basic = 1u;
            }
            if (out_basic_off != NULL) {
                *out_basic_off = oct_tlv.val_off;
            }
            if (out_basic_len != NULL) {
                *out_basic_len = oct_tlv.val_len;
            }
        }
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

INTERNAL DWORD cn_ocsp_parse_basic_internal(
    const BYTE *basic_der,
    DWORD basic_len,
    DWORD *out_version,
    uint64_t *out_produced_at,
    DWORD *out_responses_off,
    DWORD *out_responses_end,
    DWORD *out_single_count)
{
    if (basic_der == NULL || basic_len == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    CnDerTlv basic;
    DWORD err = cn_der_read_tlv(basic_der, basic_len, 0u, &basic);
    if (err != ERROR_SUCCESS || basic.tag != ASN1_TAG_SEQUENCE || basic.next_off != basic_len) {
        return (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
    }

    DWORD bo = basic.val_off;
    DWORD be = basic.val_off + basic.val_len;

    /* tbsResponseData SEQUENCE */
    CnDerTlv tbs;
    err = cn_der_read_tlv(basic_der, be, bo, &tbs);
    if (err != ERROR_SUCCESS || tbs.tag != ASN1_TAG_SEQUENCE) {
        return (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
    }
    bo = tbs.next_off;

    /* signatureAlgorithm SEQUENCE */
    CnDerTlv sig_alg;
    err = cn_der_read_tlv(basic_der, be, bo, &sig_alg);
    if (err != ERROR_SUCCESS || sig_alg.tag != ASN1_TAG_SEQUENCE) {
        return (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
    }
    bo = sig_alg.next_off;

    /* signature BIT STRING */
    CnDerTlv sig_val;
    err = cn_der_read_tlv(basic_der, be, bo, &sig_val);
    if (err != ERROR_SUCCESS || sig_val.tag != ASN1_TAG_BIT_STRING || sig_val.val_len < 1u) {
        return (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
    }

    /* Parse ResponseData */
    DWORD to = tbs.val_off;
    DWORD te = tbs.val_off + tbs.val_len;
    CnDerTlv t;
    err = cn_der_read_tlv(basic_der, te, to, &t);
    if (err != ERROR_SUCCESS) {
        return err;
    }

    DWORD version = 0u;
    if (t.tag == ASN1_TAG_CTX_CONS_0) {
        CnDerTlv ver_int;
        err = cn_der_read_tlv(basic_der, t.val_off + t.val_len, t.val_off, &ver_int);
        if (err != ERROR_SUCCESS || ver_int.tag != ASN1_TAG_INTEGER || ver_int.val_len != 1u) {
            return CRYPT_E_ASN1_CORRUPT;
        }
        version = (DWORD)basic_der[ver_int.val_off];
        to = t.next_off;
        err = cn_der_read_tlv(basic_der, te, to, &t);
        if (err != ERROR_SUCCESS) {
            return err;
        }
    }

    /* responderID: [1] Name or [2] KeyHash (context tag 0xA1 or 0xA2) */
    if (t.tag != 0xA1u && t.tag != 0xA2u) {
        return CRYPT_E_ASN1_BADTAG;
    }
    to = t.next_off;

    /* producedAt GeneralizedTime */
    err = cn_der_read_tlv(basic_der, te, to, &t);
    if (err != ERROR_SUCCESS || t.tag != ASN1_TAG_GENERALIZEDTIME) {
        return (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
    }
    uint64_t produced_at = 0u;
    if (!cn_parse_asn1_time_tlv(basic_der, &t, &produced_at)) {
        return CRYPT_E_ASN1_CORRUPT;
    }
    to = t.next_off;

    /* responses SEQUENCE OF SingleResponse */
    err = cn_der_read_tlv(basic_der, te, to, &t);
    if (err != ERROR_SUCCESS || t.tag != ASN1_TAG_SEQUENCE) {
        return (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
    }

    DWORD count = 0u;
    DWORD ro = t.val_off;
    DWORD re = t.val_off + t.val_len;
    while (ro < re) {
        CnDerTlv sr;
        err = cn_der_read_tlv(basic_der, re, ro, &sr);
        if (err != ERROR_SUCCESS || sr.tag != ASN1_TAG_SEQUENCE) {
            return (err != ERROR_SUCCESS) ? err : CRYPT_E_ASN1_BADTAG;
        }
        count++;
        ro = sr.next_off;
    }

    if (out_version != NULL) {
        *out_version = version;
    }
    if (out_produced_at != NULL) {
        *out_produced_at = produced_at;
    }
    if (out_responses_off != NULL) {
        *out_responses_off = t.val_off;
    }
    if (out_responses_end != NULL) {
        *out_responses_end = t.val_off + t.val_len;
    }
    if (out_single_count != NULL) {
        *out_single_count = count;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL CryptNetOcspParseBasicInfo(
    const BYTE *basic_der,
    DWORD basic_len,
    DWORD *out_version,
    uint64_t *out_produced_at,
    DWORD *out_single_count)
{
    DWORD err = cn_ocsp_parse_basic_internal(
        basic_der, basic_len, out_version, out_produced_at, NULL, NULL, out_single_count);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/*
 * Parses full OCSPResponse DER and searches SingleResponse entries by serial.
 * Returns:
 *   1 if serial found (populates out_cert_status, out_this_update,
 *     out_next_update, out_revocation_sec, out_reason_code)
 *   0 if serial not found
 *  -1 if malformed, non-successful status, or non-basic responseType
 */
WASM_EXPORT int32_t CryptNetOcspLookupSerial(
    const BYTE *der,
    DWORD der_len,
    const BYTE *serial,
    DWORD serial_len,
    DWORD *out_cert_status,
    uint64_t *out_this_update,
    uint64_t *out_next_update,
    uint64_t *out_revocation_sec,
    DWORD *out_reason_code)
{
    if (serial == NULL || serial_len == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return -1;
    }
    DWORD status = 0u, is_basic = 0u, basic_off = 0u, basic_len = 0u;
    if (!CryptNetOcspParseResponseStatus(der, der_len, &status, &is_basic, &basic_off, &basic_len)) {
        return -1;
    }
    if (status != CN_OCSP_STATUS_SUCCESSFUL || is_basic == 0u) {
        g_last_error = CRYPT_E_BAD_MSG;
        return -1;
    }

    const BYTE *basic = der + basic_off;
    DWORD resp_off = 0u, resp_end = 0u;
    DWORD err = cn_ocsp_parse_basic_internal(basic, basic_len, NULL, NULL, &resp_off, &resp_end, NULL);
    if (err != ERROR_SUCCESS) {
        g_last_error = err;
        return -1;
    }

    DWORD ro = resp_off;
    while (ro < resp_end) {
        CnDerTlv sr;
        if (cn_der_read_tlv(basic, resp_end, ro, &sr) != ERROR_SUCCESS || sr.tag != ASN1_TAG_SEQUENCE) {
            g_last_error = CRYPT_E_ASN1_CORRUPT;
            return -1;
        }
        DWORD so = sr.val_off;
        DWORD se = sr.val_off + sr.val_len;

        /* CertID ::= SEQUENCE { hashAlg, issuerNameHash, issuerKeyHash, serialNumber } */
        CnDerTlv cert_id;
        if (cn_der_read_tlv(basic, se, so, &cert_id) != ERROR_SUCCESS || cert_id.tag != ASN1_TAG_SEQUENCE) {
            g_last_error = CRYPT_E_ASN1_BADTAG;
            return -1;
        }
        DWORD co = cert_id.val_off;
        DWORD ce = cert_id.val_off + cert_id.val_len;
        CnDerTlv hash_alg, name_hash, key_hash, sr_serial;
        if (cn_der_read_tlv(basic, ce, co, &hash_alg) != ERROR_SUCCESS ||
            hash_alg.tag != ASN1_TAG_SEQUENCE ||
            cn_der_read_tlv(basic, ce, hash_alg.next_off, &name_hash) != ERROR_SUCCESS ||
            name_hash.tag != ASN1_TAG_OCTET_STRING ||
            cn_der_read_tlv(basic, ce, name_hash.next_off, &key_hash) != ERROR_SUCCESS ||
            key_hash.tag != ASN1_TAG_OCTET_STRING ||
            cn_der_read_tlv(basic, ce, key_hash.next_off, &sr_serial) != ERROR_SUCCESS ||
            sr_serial.tag != ASN1_TAG_INTEGER) {
            g_last_error = CRYPT_E_ASN1_CORRUPT;
            return -1;
        }

        if (cn_serial_equal(basic + sr_serial.val_off, sr_serial.val_len, serial, serial_len)) {
            so = cert_id.next_off;

            /* certStatus CHOICE: [0] good, [1] revoked, [2] unknown */
            CnDerTlv cs_tlv;
            if (cn_der_read_tlv(basic, se, so, &cs_tlv) != ERROR_SUCCESS) {
                g_last_error = CRYPT_E_ASN1_CORRUPT;
                return -1;
            }
            DWORD cert_status = CN_OCSP_CERT_UNKNOWN;
            uint64_t rev_ts = 0u;
            DWORD reason = 0u;

            if (cs_tlv.tag == ASN1_TAG_CTX_PRIM_0) {
                cert_status = CN_OCSP_CERT_GOOD;
            } else if (cs_tlv.tag == ASN1_TAG_CTX_CONS_1) {
                cert_status = CN_OCSP_CERT_REVOKED;
                CnDerTlv rev_time;
                DWORD revo = cs_tlv.val_off;
                DWORD reve = cs_tlv.val_off + cs_tlv.val_len;
                if (cn_der_read_tlv(basic, reve, revo, &rev_time) != ERROR_SUCCESS ||
                    !cn_parse_asn1_time_tlv(basic, &rev_time, &rev_ts)) {
                    g_last_error = CRYPT_E_ASN1_CORRUPT;
                    return -1;
                }
                revo = rev_time.next_off;
                if (revo < reve) {
                    CnDerTlv reason_ctx;
                    if (cn_der_read_tlv(basic, reve, revo, &reason_ctx) == ERROR_SUCCESS &&
                        reason_ctx.tag == ASN1_TAG_CTX_CONS_0) {
                        CnDerTlv reason_enum;
                        if (cn_der_read_tlv(basic, reason_ctx.val_off + reason_ctx.val_len, reason_ctx.val_off, &reason_enum) == ERROR_SUCCESS &&
                            reason_enum.tag == ASN1_TAG_ENUMERATED && reason_enum.val_len == 1u) {
                            reason = (DWORD)basic[reason_enum.val_off];
                        }
                    }
                }
            } else if (cs_tlv.tag == ASN1_TAG_CTX_PRIM_2) {
                cert_status = CN_OCSP_CERT_UNKNOWN;
            } else {
                g_last_error = CRYPT_E_ASN1_BADTAG;
                return -1;
            }

            so = cs_tlv.next_off;

            /* thisUpdate GeneralizedTime */
            CnDerTlv this_tlv;
            uint64_t this_ts = 0u;
            if (cn_der_read_tlv(basic, se, so, &this_tlv) != ERROR_SUCCESS ||
                this_tlv.tag != ASN1_TAG_GENERALIZEDTIME ||
                !cn_parse_asn1_time_tlv(basic, &this_tlv, &this_ts)) {
                g_last_error = CRYPT_E_ASN1_CORRUPT;
                return -1;
            }
            so = this_tlv.next_off;

            /* Optional nextUpdate [0] EXPLICIT GeneralizedTime */
            uint64_t next_ts = 0u;
            if (so < se) {
                CnDerTlv next_ctx;
                if (cn_der_read_tlv(basic, se, so, &next_ctx) == ERROR_SUCCESS &&
                    next_ctx.tag == ASN1_TAG_CTX_CONS_0) {
                    CnDerTlv next_tlv;
                    if (cn_der_read_tlv(basic, next_ctx.val_off + next_ctx.val_len, next_ctx.val_off, &next_tlv) != ERROR_SUCCESS ||
                        next_tlv.tag != ASN1_TAG_GENERALIZEDTIME ||
                        !cn_parse_asn1_time_tlv(basic, &next_tlv, &next_ts)) {
                        g_last_error = CRYPT_E_ASN1_CORRUPT;
                        return -1;
                    }
                }
            }

            if (out_cert_status != NULL) {
                *out_cert_status = cert_status;
            }
            if (out_this_update != NULL) {
                *out_this_update = this_ts;
            }
            if (out_next_update != NULL) {
                *out_next_update = next_ts;
            }
            if (out_revocation_sec != NULL) {
                *out_revocation_sec = rev_ts;
            }
            if (out_reason_code != NULL) {
                *out_reason_code = reason;
            }
            g_last_error = (cert_status == CN_OCSP_CERT_REVOKED) ? CRYPT_E_REVOKED : ERROR_SUCCESS;
            return 1;
        }
        ro = sr.next_off;
    }

    g_last_error = CRYPT_E_NOT_FOUND;
    return 0;
}
