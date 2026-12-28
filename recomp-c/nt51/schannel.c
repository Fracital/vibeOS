/*
 * NT 5.1 (Windows XP SP1) schannel.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - ds/security/protocols/schannel/inc/ssl3.h:
 *       CB_SSL3_*, SSL3_* cipher suites, SSL3_HS_*, SSL3_CT_*,
 *       SSL3_ALERT_*, SSL3_CLIENT_VERSION, TLS1_CLIENT_VERSION,
 *       SSL3_MAX_MESSAGE_LENGTH
 *   - ds/security/protocols/schannel/inc/ssl3msg.h:
 *       SWRAP, SHSH, ALRT, CB_SSL3_CHANGE_CIPHER_SPEC, CB_SSL3_ALERT,
 *       SetWrapNoEncrypt, SetHandshake, BuildAlertMessage, ParseAlertMessage
 *   - ds/security/protocols/schannel/inc/protocol.h:
 *       UNICipherMap, DOMESTIC/EXPORT40/EXPORT56_CIPHER_SUITE,
 *       SP_STATE_*, SSL3_STATE_*, TLS1_STATE_ERROR
 *   - ds/security/protocols/schannel/inc/specmap.h:
 *       CipherInfo, HashInfo, KeyExchangeInfo, CF_* flags
 *   - ds/security/protocols/schannel/inc/spdefs.h:
 *       CALG_NULLCIPHER, SP_EXCH_*, SP_MAX_SESSION_ID,
 *       CB_MD5_DIGEST_LEN, CB_SHA_DIGEST_LEN
 *   - ds/security/protocols/schannel/inc/cache.h:
 *       SP_CACHE_MAGIC, SP_CACHE_FLAG_*, SP_CACHE_*_LIFESPAN,
 *       HasTimeElapsed macro
 *   - ds/security/protocols/schannel/inc/sperr.h:
 *       PCT_ERR_*, PCT_INT_*, SP_FATAL
 *   - ds/security/protocols/schannel/spbase/ssl3msg.c:
 *       Ssl3GetHeaderSize, SetWrapNoEncrypt, SetHandshake,
 *       ParseAlertMessage, BuildAlertMessage
 *   - ds/security/protocols/schannel/spbase/specmap.c:
 *       g_AvailableCiphers, g_AvailableHashes, g_AvailableExch,
 *       GetCipherInfo, GetHashInfo
 *   - ds/security/protocols/schannel/spbase/cliprot.c:
 *       UniAvailableCiphers
 *   - ds/security/protocols/schannel/spbase/cache.c:
 *       SPInitSessionCache, SPCacheReference, SPCacheDereference,
 *       CacheExpireElements semantics (backed by static pool)
 *   - public/sdk/inc/schannel.h:
 *       SP_PROT_*, TLS1_ALERT_*, SECPKG_ATTR_*
 *   - public/sdk/inc/sspi.h:
 *       SECBUFFER_VERSION, SECBUFFER_*, SECBUFFER_ATTRMASK
 *   - public/sdk/inc/wincrypt.h:
 *       ALG_CLASS_*, ALG_TYPE_*, ALG_SID_*, CALG_*
 *   - public/sdk/inc/winerror.h:
 *       SEC_E_*, SEC_I_CONTEXT_EXPIRED, CRYPT_E_REVOKED
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef int32_t  LONG;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef DWORD    ALG_ID;
typedef DWORD    SP_STATUS;
typedef DWORD    SECURITY_STATUS;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Security / SSPI status codes (public/sdk/inc/winerror.h) ---- */

#define SEC_E_OK                    0x00000000U
#define SEC_I_CONTEXT_EXPIRED       0x00090317U
#define SEC_E_INSUFFICIENT_MEMORY   0x80090300U
#define SEC_E_INVALID_HANDLE        0x80090301U
#define SEC_E_UNSUPPORTED_FUNCTION  0x80090302U
#define SEC_E_INTERNAL_ERROR        0x80090304U
#define SEC_E_INVALID_TOKEN         0x80090308U
#define SEC_E_LOGON_DENIED          0x8009030CU
#define SEC_E_MESSAGE_ALTERED       0x8009030FU
#define SEC_E_INCOMPLETE_MESSAGE    0x80090318U
#define SEC_E_BUFFER_TOO_SMALL      0x80090321U
#define SEC_E_UNTRUSTED_ROOT        0x80090325U
#define SEC_E_ILLEGAL_MESSAGE       0x80090326U
#define SEC_E_CERT_UNKNOWN          0x80090327U
#define SEC_E_CERT_EXPIRED          0x80090328U
#define SEC_E_DECRYPT_FAILURE       0x80090330U
#define SEC_E_ALGORITHM_MISMATCH    0x80090331U
#define CRYPT_E_REVOKED             0x80092010U

/* ---- Schannel internal error codes (inc/sperr.h) ---- */

#define PCT_ERR_OK                      0x0000U
#define PCT_ERR_BAD_CERTIFICATE         0x0001U
#define PCT_ERR_CLIENT_AUTH_FAILED      0x0002U
#define PCT_ERR_ILLEGAL_MESSAGE         0x0003U
#define PCT_ERR_INTEGRITY_CHECK_FAILED  0x0004U
#define PCT_ERR_SERVER_AUTH_FAILED      0x0005U
#define PCT_ERR_SPECS_MISMATCH          0x0006U
#define PCT_ERR_RENEGOTIATE             0x0008U
#define PCT_ERR_UNKNOWN_CREDENTIAL      0x0009U
#define PCT_ERR_EXPIRED                 0x000AU

#define PCT_INT_BUFF_TOO_SMALL          0x40000000U
#define PCT_INT_INCOMPLETE_MSG          0x40000001U
#define PCT_INT_DROP_CONNECTION         0x80000000U
#define PCT_INT_BAD_CERT                (PCT_INT_DROP_CONNECTION | PCT_ERR_BAD_CERTIFICATE)
#define PCT_INT_CLI_AUTH                (PCT_INT_DROP_CONNECTION | PCT_ERR_CLIENT_AUTH_FAILED)
#define PCT_INT_ILLEGAL_MSG             (PCT_INT_DROP_CONNECTION | PCT_ERR_ILLEGAL_MESSAGE)
#define PCT_INT_MSG_ALTERED             0x80000101U
#define PCT_INT_DATA_OVERFLOW           0x80000102U
#define PCT_INT_SPECS_MISMATCH          (PCT_INT_DROP_CONNECTION | PCT_ERR_SPECS_MISMATCH)
#define PCT_INT_RENEGOTIATE             (PCT_INT_DROP_CONNECTION | PCT_ERR_RENEGOTIATE)
#define PCT_INT_UNKNOWN_CREDENTIAL      (PCT_INT_DROP_CONNECTION | PCT_ERR_UNKNOWN_CREDENTIAL)
#define PCT_INT_EXPIRED                 (PCT_INT_DROP_CONNECTION | PCT_ERR_EXPIRED)
#define PCT_INT_INTERNAL_ERROR          0xFFFFFFFFU

/* ---- CAPI ALG_ID values (public/sdk/inc/wincrypt.h & inc/spdefs.h) ---- */

#define ALG_CLASS_SIGNATURE     (1U << 13)
#define ALG_CLASS_DATA_ENCRYPT  (3U << 13)
#define ALG_CLASS_HASH          (4U << 13)
#define ALG_CLASS_KEY_EXCHANGE  (5U << 13)

#define ALG_TYPE_ANY            (0U)
#define ALG_TYPE_RSA            (2U << 9)
#define ALG_TYPE_BLOCK          (3U << 9)
#define ALG_TYPE_STREAM         (4U << 9)
#define ALG_TYPE_DH             (5U << 9)

#define ALG_SID_RSA_ANY         0U
#define ALG_SID_DES             1U
#define ALG_SID_3DES            3U
#define ALG_SID_RC2             2U
#define ALG_SID_RC4             1U
#define ALG_SID_DH_EPHEM        2U
#define ALG_SID_MD5             3U
#define ALG_SID_SHA             4U

#define CALG_NULLCIPHER         (ALG_CLASS_DATA_ENCRYPT | ALG_TYPE_ANY | 0U)
#define CALG_DES                (ALG_CLASS_DATA_ENCRYPT | ALG_TYPE_BLOCK | ALG_SID_DES)
#define CALG_3DES               (ALG_CLASS_DATA_ENCRYPT | ALG_TYPE_BLOCK | ALG_SID_3DES)
#define CALG_RC2                (ALG_CLASS_DATA_ENCRYPT | ALG_TYPE_BLOCK | ALG_SID_RC2)
#define CALG_RC4                (ALG_CLASS_DATA_ENCRYPT | ALG_TYPE_STREAM | ALG_SID_RC4)
#define CALG_MD5                (ALG_CLASS_HASH | ALG_TYPE_ANY | ALG_SID_MD5)
#define CALG_SHA                (ALG_CLASS_HASH | ALG_TYPE_ANY | ALG_SID_SHA)
#define CALG_RSA_SIGN           (ALG_CLASS_SIGNATURE | ALG_TYPE_RSA | ALG_SID_RSA_ANY)
#define CALG_RSA_KEYX           (ALG_CLASS_KEY_EXCHANGE | ALG_TYPE_RSA | ALG_SID_RSA_ANY)
#define CALG_DH_EPHEM           (ALG_CLASS_KEY_EXCHANGE | ALG_TYPE_DH | ALG_SID_DH_EPHEM)

/* ---- Protocol flags (public/sdk/inc/schannel.h) ---- */

#define SP_PROT_PCT1_SERVER     0x00000001U
#define SP_PROT_PCT1_CLIENT     0x00000002U
#define SP_PROT_PCT1            (SP_PROT_PCT1_SERVER | SP_PROT_PCT1_CLIENT)
#define SP_PROT_SSL2_SERVER     0x00000004U
#define SP_PROT_SSL2_CLIENT     0x00000008U
#define SP_PROT_SSL2            (SP_PROT_SSL2_SERVER | SP_PROT_SSL2_CLIENT)
#define SP_PROT_SSL3_SERVER     0x00000010U
#define SP_PROT_SSL3_CLIENT     0x00000020U
#define SP_PROT_SSL3            (SP_PROT_SSL3_SERVER | SP_PROT_SSL3_CLIENT)
#define SP_PROT_TLS1_SERVER     0x00000040U
#define SP_PROT_TLS1_CLIENT     0x00000080U
#define SP_PROT_TLS1            (SP_PROT_TLS1_SERVER | SP_PROT_TLS1_CLIENT)
#define SP_PROT_SSL3TLS1        (SP_PROT_SSL3 | SP_PROT_TLS1)
#define SP_PROT_ALL             0xFFFFFFFFU

/* ---- Cipher / hash / key exchange constants (inc/specmap.h, inc/spdefs.h) ---- */

#define CF_EXPORT               0x00000001U
#define CF_DOMESTIC             0x00000002U
#define CF_SGC                  0x00000004U

#define DOMESTIC_CIPHER_SUITE   0x00000001U
#define EXPORT40_CIPHER_SUITE   0x00000002U
#define EXPORT56_CIPHER_SUITE   0x00000004U

#define SP_EXCH_RSA_PKCS1       0x0001U
#define SP_EXCH_DH_PKCS3        0x0006U
#define SP_EXCH_UNKNOWN         0xFFFFU

#define CB_MD5_DIGEST_LEN       16U
#define CB_SHA_DIGEST_LEN       20U
#define DES_BLOCKLEN            8U
#define DES_KEYSIZE             8U
#define DES3_KEYSIZE            24U
#define RC2_BLOCKLEN            8U

/* ---- SSL3 / TLS1 wire constants (inc/ssl3.h) ---- */

#define CB_SSL3_SESSION_ID      32U
#define CB_SSL3_RANDOM          32U
#define CB_SSL3_HEADER_SIZE     5U
#define CB_SSL3_HS_HEADER_SIZE  4U
#define CB_SSL3_ALERT_BODY      2U
#define CB_SSL3_ALERT_RECORD    (CB_SSL3_HEADER_SIZE + CB_SSL3_ALERT_BODY)

#define SSL3_CLIENT_VERSION_MSB 0x03U
#define SSL3_CLIENT_VERSION_LSB 0x00U
#define TLS1_CLIENT_VERSION_LSB 0x01U
#define SSL3_CLIENT_VERSION     0x0300U
#define TLS1_CLIENT_VERSION     0x0301U

#define SSL3_MAX_PLAINTEXT_LEN  16384U
#define SSL3_MAX_MESSAGE_LENGTH (16384U - CB_SSL3_HEADER_SIZE)
#define TLS1_MAX_CIPHERTEXT_LEN (16384U + 2048U)

/* Record content types */
#define SSL3_CT_CHANGE_CIPHER_SPEC  20U
#define SSL3_CT_ALERT               21U
#define SSL3_CT_HANDSHAKE           22U
#define SSL3_CT_APPLICATIONDATA     23U

/* Handshake types */
#define SSL3_HS_HELLO_REQUEST       0x00U
#define SSL3_HS_CLIENT_HELLO        0x01U
#define SSL3_HS_SERVER_HELLO        0x02U
#define SSL3_HS_CERTIFICATE         0x0BU
#define SSL3_HS_SERVER_KEY_EXCHANGE 0x0CU
#define SSL3_HS_CERTIFICATE_REQUEST 0x0DU
#define SSL3_HS_SERVER_HELLO_DONE   0x0EU
#define SSL3_HS_CERTIFICATE_VERIFY  0x0FU
#define SSL3_HS_CLIENT_KEY_EXCHANGE 0x10U
#define SSL3_HS_FINISHED            0x14U

/* Cipher suite IDs (inc/ssl3.h) */
#define SSL3_NULL_WITH_NULL_NULL                0x0000U
#define SSL3_RSA_WITH_NULL_MD5                  0x0001U
#define SSL3_RSA_WITH_NULL_SHA                  0x0002U
#define SSL3_RSA_EXPORT_WITH_RC4_40_MD5         0x0003U
#define SSL3_RSA_WITH_RC4_128_MD5               0x0004U
#define SSL3_RSA_WITH_RC4_128_SHA               0x0005U
#define SSL3_RSA_EXPORT_WITH_RC2_CBC_40_MD5     0x0006U
#define SSL3_RSA_WITH_DES_CBC_SHA               0x0009U
#define SSL3_RSA_WITH_3DES_EDE_CBC_SHA          0x000AU
#define SSL3_DHE_DSS_EXPORT_WITH_DES40_CBC_SHA  0x0011U
#define SSL3_DHE_DSS_WITH_DES_CBC_SHA           0x0012U
#define SSL3_DHE_DSS_WITH_3DES_EDE_CBC_SHA      0x0013U
#define TLS_RSA_EXPORT1024_WITH_DES_CBC_SHA     0x0062U
#define TLS_DHE_DSS_EXPORT1024_WITH_DES_CBC_SHA 0x0063U
#define TLS_RSA_EXPORT1024_WITH_RC4_56_SHA      0x0064U
#define TLS_DHE_DSS_EXPORT1024_WITH_RC4_56_SHA  0x0065U
#define TLS_DHE_DSS_WITH_RC4_128_SHA            0x0066U

/* Alert levels and descriptions (inc/ssl3.h & public/sdk/inc/schannel.h) */
#define TLS1_ALERT_WARNING              1U
#define TLS1_ALERT_FATAL                2U

#define TLS1_ALERT_CLOSE_NOTIFY         0U
#define TLS1_ALERT_UNEXPECTED_MESSAGE   10U
#define TLS1_ALERT_BAD_RECORD_MAC       20U
#define TLS1_ALERT_DECRYPTION_FAILED    21U
#define TLS1_ALERT_RECORD_OVERFLOW      22U
#define TLS1_ALERT_DECOMPRESSION_FAIL   30U
#define TLS1_ALERT_HANDSHAKE_FAILURE    40U
#define SSL3_ALERT_NO_CERTIFICATE       41U
#define TLS1_ALERT_BAD_CERTIFICATE      42U
#define TLS1_ALERT_UNSUPPORTED_CERT     43U
#define TLS1_ALERT_CERTIFICATE_REVOKED  44U
#define TLS1_ALERT_CERTIFICATE_EXPIRED  45U
#define TLS1_ALERT_CERTIFICATE_UNKNOWN  46U
#define TLS1_ALERT_ILLEGAL_PARAMETER    47U
#define TLS1_ALERT_UNKNOWN_CA           48U
#define TLS1_ALERT_ACCESS_DENIED        49U
#define TLS1_ALERT_DECODE_ERROR         50U
#define TLS1_ALERT_DECRYPT_ERROR        51U
#define TLS1_ALERT_EXPORT_RESTRICTION   60U
#define TLS1_ALERT_PROTOCOL_VERSION     70U
#define TLS1_ALERT_INSUFFIENT_SECURITY  71U
#define TLS1_ALERT_INTERNAL_ERROR       80U
#define TLS1_ALERT_USER_CANCELED        90U
#define TLS1_ALERT_NO_RENEGOTIATION     100U

/* ---- State machine states (inc/protocol.h) ---- */

#define SP_STATE_NONE                           0x0000U
#define SSL3_STATE_CLIENT_HELLO                 0x001BU
#define SSL3_STATE_CHANGE_CIPHER_SPEC           0x001CU
#define SSL3_STATE_SERVER_FINISH                0x001FU
#define SSL3_STATE_CLIENT_FINISH                0x0021U
#define SSL3_STATE_SERVER_CERTIFICATE           0x0025U
#define SSL3_STATE_SERVER_KEY_XCHANGE           0x0026U
#define SSL3_STATE_SERVER_CERTREQ               0x0027U
#define SSL3_STATE_SERVER_HELLO                 0x0029U
#define SSL3_STATE_CLIENT_KEY_XCHANGE           0x0031U
#define SSL3_STATE_CERT_VERIFY                  0x0032U
#define SSL3_STATE_FINISHED                     0x0033U
#define SSL3_STATE_CHANGE_CIPHER_SPEC_CLIENT    0x0038U
#define SSL3_STATE_CHANGE_CIPHER_SPEC_SERVER    0x0039U
#define SSL3_STATE_NO_CERT_ALERT                0x003AU
#define TLS1_STATE_ERROR                        0x0089U
#define SP_STATE_SHUTDOWN_PENDING               0xFFFDU
#define SP_STATE_SHUTDOWN                       0xFFFEU
#define SP_STATE_CONNECTED                      0xFFFFU

/* ---- SSPI SecBuffer constants (public/sdk/inc/sspi.h) ---- */

#define SECBUFFER_VERSION           0U
#define SECBUFFER_EMPTY             0U
#define SECBUFFER_DATA              1U
#define SECBUFFER_TOKEN             2U
#define SECBUFFER_PKG_PARAMS        3U
#define SECBUFFER_MISSING           4U
#define SECBUFFER_EXTRA             5U
#define SECBUFFER_STREAM_TRAILER    6U
#define SECBUFFER_STREAM_HEADER     7U
#define SECBUFFER_PADDING           9U
#define SECBUFFER_STREAM            10U
#define SECBUFFER_ATTRMASK          0xF0000000U
#define SECBUFFER_READONLY          0x80000000U

/* ---- Session cache constants (inc/cache.h) ---- */

#define SP_CACHE_MAGIC              0xCACEU
#define SP_CACHE_FLAG_EMPTY         0x00000001U
#define SP_CACHE_FLAG_READONLY      0x00000002U
#define SP_CACHE_CLIENT_LIFESPAN    (10U * 3600U * 1000U)
#define SP_CACHE_SERVER_LIFESPAN    (10U * 3600U * 1000U)
#define SP_CACHE_CLEANUP_INTERVAL   (5U * 60U * 1000U)
#define SC_CACHE_MAX_ENTRIES        32U
#define MAXULONG_VAL                0xFFFFFFFFU

#define HasTimeElapsed(StartTime, CurrentTime, Interval)            \
    (((CurrentTime) > (StartTime) &&                                \
      (CurrentTime) - (StartTime) > (Interval)) ||                  \
     ((CurrentTime) < (StartTime) &&                                \
      (CurrentTime) + (MAXULONG_VAL - (StartTime)) >= (Interval)))

/* ---- Freestanding memory helpers ---- */

static void sc_memset(void *dst, BYTE val, DWORD n) {
    BYTE *p = (BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        p[i] = val;
    }
}

static void sc_memcpy(void *dst, const void *src, DWORD n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static BOOL sc_memeq(const BYTE *a, const BYTE *b, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

/* ---- Static scratch buffer for JS/wasm callers ---- */

#define SC_SCRATCH_SIZE 16384U
static BYTE g_sc_scratch[SC_SCRATCH_SIZE];

WASM_EXPORT BYTE *SchannelGetScratchBuffer(void) {
    return g_sc_scratch;
}

WASM_EXPORT DWORD SchannelGetScratchSize(void) {
    return SC_SCRATCH_SIZE;
}

/* ---- Static cipher, hash, and cipher suite tables ---- */

typedef struct {
    DWORD  fProtocol;
    ALG_ID aiCipher;
    DWORD  dwBlockSize;
    DWORD  dwStrength;
    DWORD  cbKey;
    DWORD  cbSecret;
    DWORD  dwFlags;
} ScCipherInfo;

typedef struct {
    DWORD  fProtocol;
    ALG_ID aiHash;
    DWORD  cbCheckSum;
} ScHashInfo;

typedef struct {
    WORD   wSuiteId;
    DWORD  fProt;
    ALG_ID aiHash;
    ALG_ID aiCipher;
    DWORD  dwStrength;
    DWORD  KeyExch;
    ALG_ID aiExch;
    DWORD  dwFlags;
} ScCipherSuite;

/* Ported from spbase/specmap.c g_AvailableCiphers */
static const ScCipherInfo g_AvailableCiphers[] = {
    { SP_PROT_ALL,      CALG_RC4,        1U,           128U, 16U,          16U,          CF_DOMESTIC | CF_SGC },
    { SP_PROT_ALL,      CALG_3DES,       DES_BLOCKLEN, 168U, DES3_KEYSIZE, DES3_KEYSIZE, CF_DOMESTIC | CF_SGC },
    { SP_PROT_ALL,      CALG_RC2,        RC2_BLOCKLEN, 128U, 16U,          16U,          CF_DOMESTIC | CF_SGC },
    { SP_PROT_SSL3TLS1, CALG_RC4,        1U,           56U,  16U,          7U,           CF_EXPORT },
    { SP_PROT_SSL3TLS1, CALG_RC2,        RC2_BLOCKLEN, 56U,  16U,          7U,           CF_EXPORT },
    { SP_PROT_ALL,      CALG_DES,        DES_BLOCKLEN, 56U,  DES_KEYSIZE,  DES_KEYSIZE,  CF_EXPORT },
    { SP_PROT_ALL,      CALG_RC4,        1U,           40U,  16U,          5U,           CF_EXPORT },
    { SP_PROT_ALL,      CALG_RC2,        RC2_BLOCKLEN, 40U,  16U,          5U,           CF_EXPORT },
    { SP_PROT_SSL3TLS1, CALG_NULLCIPHER, 1U,           0U,   0U,           1U,           CF_EXPORT },
};

static const DWORD g_cAvailableCiphers =
    (DWORD)(sizeof(g_AvailableCiphers) / sizeof(g_AvailableCiphers[0]));

/* Ported from spbase/specmap.c g_AvailableHashes */
static const ScHashInfo g_AvailableHashes[] = {
    { SP_PROT_ALL, CALG_MD5, CB_MD5_DIGEST_LEN },
    { SP_PROT_ALL, CALG_SHA, CB_SHA_DIGEST_LEN },
};

static const DWORD g_cAvailableHashes =
    (DWORD)(sizeof(g_AvailableHashes) / sizeof(g_AvailableHashes[0]));

/* SSL3/TLS1 subset of spbase/cliprot.c UniAvailableCiphers in NT 5.1 preference order */
static const ScCipherSuite g_Ssl3Tls1Suites[] = {
    { SSL3_RSA_WITH_RC4_128_MD5,               SP_PROT_SSL3TLS1, CALG_MD5, CALG_RC4,        128U, SP_EXCH_RSA_PKCS1, CALG_RSA_KEYX, DOMESTIC_CIPHER_SUITE },
    { SSL3_RSA_WITH_RC4_128_SHA,               SP_PROT_SSL3TLS1, CALG_SHA, CALG_RC4,        128U, SP_EXCH_RSA_PKCS1, CALG_RSA_KEYX, DOMESTIC_CIPHER_SUITE },
    { SSL3_RSA_WITH_3DES_EDE_CBC_SHA,          SP_PROT_SSL3TLS1, CALG_SHA, CALG_3DES,       168U, SP_EXCH_RSA_PKCS1, CALG_RSA_KEYX, DOMESTIC_CIPHER_SUITE },
    { SSL3_DHE_DSS_WITH_3DES_EDE_CBC_SHA,      SP_PROT_SSL3TLS1, CALG_SHA, CALG_3DES,       168U, SP_EXCH_DH_PKCS3,  CALG_DH_EPHEM, DOMESTIC_CIPHER_SUITE },
    { SSL3_RSA_WITH_DES_CBC_SHA,               SP_PROT_SSL3TLS1, CALG_SHA, CALG_DES,        56U,  SP_EXCH_RSA_PKCS1, CALG_RSA_KEYX, DOMESTIC_CIPHER_SUITE },
    { SSL3_DHE_DSS_WITH_DES_CBC_SHA,           SP_PROT_SSL3TLS1, CALG_SHA, CALG_DES,        56U,  SP_EXCH_DH_PKCS3,  CALG_DH_EPHEM, DOMESTIC_CIPHER_SUITE },
    { TLS_RSA_EXPORT1024_WITH_RC4_56_SHA,      SP_PROT_SSL3TLS1, CALG_SHA, CALG_RC4,        56U,  SP_EXCH_RSA_PKCS1, CALG_RSA_KEYX, EXPORT56_CIPHER_SUITE },
    { TLS_RSA_EXPORT1024_WITH_DES_CBC_SHA,     SP_PROT_SSL3TLS1, CALG_SHA, CALG_DES,        56U,  SP_EXCH_RSA_PKCS1, CALG_RSA_KEYX, EXPORT56_CIPHER_SUITE },
    { TLS_DHE_DSS_EXPORT1024_WITH_DES_CBC_SHA, SP_PROT_SSL3TLS1, CALG_SHA, CALG_DES,        56U,  SP_EXCH_DH_PKCS3,  CALG_DH_EPHEM, EXPORT56_CIPHER_SUITE },
    { SSL3_RSA_EXPORT_WITH_RC4_40_MD5,         SP_PROT_SSL3TLS1, CALG_MD5, CALG_RC4,        40U,  SP_EXCH_RSA_PKCS1, CALG_RSA_KEYX, EXPORT40_CIPHER_SUITE },
    { SSL3_RSA_EXPORT_WITH_RC2_CBC_40_MD5,     SP_PROT_SSL3TLS1, CALG_MD5, CALG_RC2,        40U,  SP_EXCH_RSA_PKCS1, CALG_RSA_KEYX, EXPORT40_CIPHER_SUITE },
    { SSL3_RSA_WITH_NULL_MD5,                  SP_PROT_SSL3TLS1, CALG_MD5, CALG_NULLCIPHER, 0U,   SP_EXCH_RSA_PKCS1, CALG_RSA_KEYX, DOMESTIC_CIPHER_SUITE },
    { SSL3_RSA_WITH_NULL_SHA,                  SP_PROT_SSL3TLS1, CALG_SHA, CALG_NULLCIPHER, 0U,   SP_EXCH_RSA_PKCS1, CALG_RSA_KEYX, DOMESTIC_CIPHER_SUITE },
};

static const DWORD g_cSsl3Tls1Suites =
    (DWORD)(sizeof(g_Ssl3Tls1Suites) / sizeof(g_Ssl3Tls1Suites[0]));

/* ---- Internal lookup helpers ---- */

static const ScCipherInfo *find_cipher_info(ALG_ID aiCipher, DWORD dwStrength) {
    DWORD i;
    for (i = 0; i < g_cAvailableCiphers; i++) {
        if (g_AvailableCiphers[i].aiCipher == aiCipher &&
            g_AvailableCiphers[i].dwStrength == dwStrength) {
            return &g_AvailableCiphers[i];
        }
    }
    return NULL;
}

static const ScHashInfo *find_hash_info(ALG_ID aiHash) {
    DWORD i;
    for (i = 0; i < g_cAvailableHashes; i++) {
        if (g_AvailableHashes[i].aiHash == aiHash) {
            return &g_AvailableHashes[i];
        }
    }
    return NULL;
}

static const ScCipherSuite *find_suite(WORD suiteId) {
    DWORD i;
    for (i = 0; i < g_cSsl3Tls1Suites; i++) {
        if (g_Ssl3Tls1Suites[i].wSuiteId == suiteId) {
            return &g_Ssl3Tls1Suites[i];
        }
    }
    return NULL;
}

/* ---- Record Layer (spbase/ssl3msg.c, inc/ssl3.h, inc/ssl3msg.h) ---- */

WASM_EXPORT SP_STATUS Ssl3GetHeaderSize(DWORD *pcbHeaderSize) {
    if (pcbHeaderSize == NULL) {
        return PCT_INT_INTERNAL_ERROR;
    }
    *pcbHeaderSize = CB_SSL3_HEADER_SIZE;
    return PCT_ERR_OK;
}

WASM_EXPORT BOOL SchannelIsValidContentType(BYTE contentType) {
    return (contentType >= SSL3_CT_CHANGE_CIPHER_SPEC &&
            contentType <= SSL3_CT_APPLICATIONDATA) ? TRUE : FALSE;
}

WASM_EXPORT BOOL SchannelIsSupportedVersion(BYTE major, BYTE minor) {
    return (major == SSL3_CLIENT_VERSION_MSB &&
            (minor == SSL3_CLIENT_VERSION_LSB ||
             minor == TLS1_CLIENT_VERSION_LSB)) ? TRUE : FALSE;
}

/* Port of SetWrapNoEncrypt from spbase/ssl3msg.c */
WASM_EXPORT void SchannelSetWrapNoEncrypt(BYTE *out, BYTE contentType, DWORD payloadLen) {
    if (out == NULL) {
        return;
    }
    out[0] = contentType;
    out[1] = SSL3_CLIENT_VERSION_MSB;
    out[2] = SSL3_CLIENT_VERSION_LSB;
    out[3] = (BYTE)((payloadLen >> 8) & 0xFFU);
    out[4] = (BYTE)(payloadLen & 0xFFU);
}

WASM_EXPORT SECURITY_STATUS SchannelPackRecordHeader(
    BYTE *out,
    DWORD cbOut,
    BYTE contentType,
    BYTE major,
    BYTE minor,
    DWORD payloadLen
) {
    if (out == NULL || cbOut < CB_SSL3_HEADER_SIZE) {
        return SEC_E_BUFFER_TOO_SMALL;
    }
    if (!SchannelIsValidContentType(contentType)) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    if (!SchannelIsSupportedVersion(major, minor)) {
        return SEC_E_UNSUPPORTED_FUNCTION;
    }
    if (payloadLen > TLS1_MAX_CIPHERTEXT_LEN) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    out[0] = contentType;
    out[1] = major;
    out[2] = minor;
    out[3] = (BYTE)((payloadLen >> 8) & 0xFFU);
    out[4] = (BYTE)(payloadLen & 0xFFU);
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS SchannelParseRecordHeader(
    const BYTE *buf,
    DWORD cbBuf,
    BYTE *pContentType,
    WORD *pVersion,
    WORD *pPayloadLen
) {
    BYTE ct;
    BYTE major;
    BYTE minor;
    WORD len;

    if (buf == NULL) {
        return SEC_E_INVALID_TOKEN;
    }
    if (cbBuf < CB_SSL3_HEADER_SIZE) {
        return SEC_E_INCOMPLETE_MESSAGE;
    }
    ct = buf[0];
    major = buf[1];
    minor = buf[2];
    len = (WORD)(((WORD)buf[3] << 8) | (WORD)buf[4]);

    if (!SchannelIsValidContentType(ct)) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    if (!SchannelIsSupportedVersion(major, minor)) {
        return SEC_E_UNSUPPORTED_FUNCTION;
    }
    if (len > TLS1_MAX_CIPHERTEXT_LEN) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    if (pContentType != NULL) {
        *pContentType = ct;
    }
    if (pVersion != NULL) {
        *pVersion = (WORD)(((WORD)major << 8) | (WORD)minor);
    }
    if (pPayloadLen != NULL) {
        *pPayloadLen = len;
    }
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS SchannelValidateRecordFrame(
    const BYTE *buf,
    DWORD cbBuf,
    DWORD *pTotalRecordLen
) {
    BYTE ct = 0;
    WORD version = 0;
    WORD payloadLen = 0;
    DWORD totalLen;
    SECURITY_STATUS st;

    st = SchannelParseRecordHeader(buf, cbBuf, &ct, &version, &payloadLen);
    if (st != SEC_E_OK) {
        return st;
    }
    if (ct == SSL3_CT_CHANGE_CIPHER_SPEC && payloadLen != 1U) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    if (ct == SSL3_CT_ALERT && payloadLen < CB_SSL3_ALERT_BODY) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    totalLen = CB_SSL3_HEADER_SIZE + (DWORD)payloadLen;
    if (pTotalRecordLen != NULL) {
        *pTotalRecordLen = totalLen;
    }
    if (cbBuf < totalLen) {
        return SEC_E_INCOMPLETE_MESSAGE;
    }
    return SEC_E_OK;
}

/* Port of SetHandshake from spbase/ssl3msg.c, with full 24-bit length encoding */
WASM_EXPORT SECURITY_STATUS SchannelSetHandshakeHeader(
    BYTE *out,
    DWORD cbOut,
    BYTE hsType,
    const BYTE *data,
    DWORD cbData
) {
    if (out == NULL || cbData > 0x00FFFFFFU) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    if (cbOut < CB_SSL3_HS_HEADER_SIZE + (data != NULL ? cbData : 0U)) {
        return SEC_E_BUFFER_TOO_SMALL;
    }
    out[0] = hsType;
    out[1] = (BYTE)((cbData >> 16) & 0xFFU);
    out[2] = (BYTE)((cbData >> 8) & 0xFFU);
    out[3] = (BYTE)(cbData & 0xFFU);
    if (data != NULL && cbData > 0U) {
        sc_memcpy(out + CB_SSL3_HS_HEADER_SIZE, data, cbData);
    }
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS SchannelParseHandshakeHeader(
    const BYTE *buf,
    DWORD cbBuf,
    BYTE *pHsType,
    DWORD *pBodyLen
) {
    DWORD bodyLen;
    if (buf == NULL) {
        return SEC_E_INVALID_TOKEN;
    }
    if (cbBuf < CB_SSL3_HS_HEADER_SIZE) {
        return SEC_E_INCOMPLETE_MESSAGE;
    }
    bodyLen = ((DWORD)buf[1] << 16) | ((DWORD)buf[2] << 8) | (DWORD)buf[3];
    if (pHsType != NULL) {
        *pHsType = buf[0];
    }
    if (pBodyLen != NULL) {
        *pBodyLen = bodyLen;
    }
    if (cbBuf < CB_SSL3_HS_HEADER_SIZE + bodyLen) {
        return SEC_E_INCOMPLETE_MESSAGE;
    }
    return SEC_E_OK;
}

WASM_EXPORT DWORD SchannelGetRecordOverhead(DWORD aiCipher, DWORD aiHash) {
    const ScHashInfo *hi = find_hash_info(aiHash);
    DWORD macSize = (hi != NULL) ? hi->cbCheckSum : 0U;
    DWORD blockPad = 0U;
    DWORD i;

    for (i = 0; i < g_cAvailableCiphers; i++) {
        if (g_AvailableCiphers[i].aiCipher == aiCipher) {
            if (g_AvailableCiphers[i].dwBlockSize > 1U) {
                blockPad = g_AvailableCiphers[i].dwBlockSize;
            }
            break;
        }
    }
    return CB_SSL3_HEADER_SIZE + macSize + blockPad;
}

WASM_EXPORT DWORD SchannelGetMaxPlaintextLength(void) {
    return SSL3_MAX_PLAINTEXT_LEN;
}

/* ---- Alert Layer (spbase/ssl3msg.c BuildAlertMessage & ParseAlertMessage) ---- */

WASM_EXPORT SECURITY_STATUS SchannelBuildAlertRecord(
    BYTE *out,
    DWORD cbOut,
    BYTE major,
    BYTE minor,
    BYTE level,
    BYTE desc,
    DWORD *pWritten
) {
    if (out == NULL || cbOut < CB_SSL3_ALERT_RECORD) {
        return SEC_E_BUFFER_TOO_SMALL;
    }
    if (!SchannelIsSupportedVersion(major, minor)) {
        return SEC_E_UNSUPPORTED_FUNCTION;
    }
    if (level != TLS1_ALERT_WARNING && level != TLS1_ALERT_FATAL) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    out[0] = SSL3_CT_ALERT;
    out[1] = major;
    out[2] = minor;
    out[3] = 0U;
    out[4] = 2U;
    out[5] = level;
    out[6] = desc;
    if (pWritten != NULL) {
        *pWritten = CB_SSL3_ALERT_RECORD;
    }
    return SEC_E_OK;
}

/* Exact SSL3 alert record layout from BuildAlertMessage in spbase/ssl3msg.c */
WASM_EXPORT SECURITY_STATUS SchannelBuildAlertMessage(
    BYTE *out,
    DWORD cbOut,
    BYTE level,
    BYTE desc,
    DWORD *pWritten
) {
    return SchannelBuildAlertRecord(
        out,
        cbOut,
        SSL3_CLIENT_VERSION_MSB,
        SSL3_CLIENT_VERSION_LSB,
        level,
        desc,
        pWritten
    );
}

/* Exact alert-to-SEC_STATUS mapping from ParseAlertMessage in spbase/ssl3msg.c */
WASM_EXPORT SECURITY_STATUS SchannelParseAlertMessage(
    const BYTE *alertBody,
    DWORD cbMessage,
    BYTE *pLevel,
    BYTE *pDesc,
    DWORD *pNextState
) {
    BYTE level;
    BYTE desc;
    SECURITY_STATUS status = SEC_E_OK;

    if (alertBody == NULL || cbMessage != CB_SSL3_ALERT_BODY) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    level = alertBody[0];
    desc = alertBody[1];
    if (level != TLS1_ALERT_WARNING && level != TLS1_ALERT_FATAL) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    if (pLevel != NULL) {
        *pLevel = level;
    }
    if (pDesc != NULL) {
        *pDesc = desc;
    }

    if (level == TLS1_ALERT_WARNING) {
        switch (desc) {
        case SSL3_ALERT_NO_CERTIFICATE:
            if (pNextState != NULL) {
                *pNextState = SSL3_STATE_NO_CERT_ALERT;
            }
            status = SEC_E_OK;
            break;
        case TLS1_ALERT_CLOSE_NOTIFY:
            if (pNextState != NULL) {
                *pNextState = SP_STATE_SHUTDOWN;
            }
            status = SEC_I_CONTEXT_EXPIRED;
            break;
        default:
            status = SEC_E_OK;
            break;
        }
    } else {
        if (pNextState != NULL) {
            *pNextState = TLS1_STATE_ERROR;
        }
        switch (desc) {
        case TLS1_ALERT_UNEXPECTED_MESSAGE:
        case TLS1_ALERT_RECORD_OVERFLOW:
        case TLS1_ALERT_HANDSHAKE_FAILURE:
        case TLS1_ALERT_ILLEGAL_PARAMETER:
        case TLS1_ALERT_DECODE_ERROR:
        case TLS1_ALERT_EXPORT_RESTRICTION:
            status = SEC_E_ILLEGAL_MESSAGE;
            break;
        case TLS1_ALERT_BAD_RECORD_MAC:
        case TLS1_ALERT_DECOMPRESSION_FAIL:
            status = SEC_E_MESSAGE_ALTERED;
            break;
        case TLS1_ALERT_DECRYPTION_FAILED:
        case TLS1_ALERT_DECRYPT_ERROR:
            status = SEC_E_DECRYPT_FAILURE;
            break;
        case TLS1_ALERT_BAD_CERTIFICATE:
        case TLS1_ALERT_UNSUPPORTED_CERT:
        case TLS1_ALERT_CERTIFICATE_UNKNOWN:
            status = SEC_E_CERT_UNKNOWN;
            break;
        case TLS1_ALERT_CERTIFICATE_REVOKED:
            status = CRYPT_E_REVOKED;
            break;
        case TLS1_ALERT_CERTIFICATE_EXPIRED:
            status = SEC_E_CERT_EXPIRED;
            break;
        case TLS1_ALERT_UNKNOWN_CA:
            status = SEC_E_UNTRUSTED_ROOT;
            break;
        case TLS1_ALERT_ACCESS_DENIED:
            status = SEC_E_LOGON_DENIED;
            break;
        case TLS1_ALERT_PROTOCOL_VERSION:
            status = SEC_E_UNSUPPORTED_FUNCTION;
            break;
        case TLS1_ALERT_INSUFFIENT_SECURITY:
            status = SEC_E_ALGORITHM_MISMATCH;
            break;
        case TLS1_ALERT_INTERNAL_ERROR:
            status = SEC_E_INTERNAL_ERROR;
            break;
        default:
            status = SEC_E_ILLEGAL_MESSAGE;
            break;
        }
    }
    return status;
}

/* ---- Cipher, Hash, and Negotiation Tables (specmap.c, cliprot.c) ---- */

WASM_EXPORT DWORD SchannelGetCipherCount(void) {
    return g_cAvailableCiphers;
}

WASM_EXPORT BOOL SchannelGetCipherInfoByIndex(
    DWORD index,
    DWORD *pAiCipher,
    DWORD *pStrength,
    DWORD *pBlockSize,
    DWORD *pCbKey,
    DWORD *pCbSecret,
    DWORD *pFlags
) {
    const ScCipherInfo *ci;
    if (index >= g_cAvailableCiphers) {
        return FALSE;
    }
    ci = &g_AvailableCiphers[index];
    if (pAiCipher != NULL) {
        *pAiCipher = ci->aiCipher;
    }
    if (pStrength != NULL) {
        *pStrength = ci->dwStrength;
    }
    if (pBlockSize != NULL) {
        *pBlockSize = ci->dwBlockSize;
    }
    if (pCbKey != NULL) {
        *pCbKey = ci->cbKey;
    }
    if (pCbSecret != NULL) {
        *pCbSecret = ci->cbSecret;
    }
    if (pFlags != NULL) {
        *pFlags = ci->dwFlags;
    }
    return TRUE;
}

WASM_EXPORT BOOL SchannelLookupCipherInfo(
    DWORD aiCipher,
    DWORD dwStrength,
    DWORD *pBlockSize,
    DWORD *pCbKey,
    DWORD *pCbSecret,
    DWORD *pFlags
) {
    const ScCipherInfo *ci = find_cipher_info(aiCipher, dwStrength);
    if (ci == NULL) {
        return FALSE;
    }
    if (pBlockSize != NULL) {
        *pBlockSize = ci->dwBlockSize;
    }
    if (pCbKey != NULL) {
        *pCbKey = ci->cbKey;
    }
    if (pCbSecret != NULL) {
        *pCbSecret = ci->cbSecret;
    }
    if (pFlags != NULL) {
        *pFlags = ci->dwFlags;
    }
    return TRUE;
}

WASM_EXPORT DWORD SchannelLookupHashSize(DWORD aiHash) {
    const ScHashInfo *hi = find_hash_info(aiHash);
    return (hi != NULL) ? hi->cbCheckSum : 0U;
}

WASM_EXPORT DWORD SchannelGetCipherSuiteCount(void) {
    return g_cSsl3Tls1Suites;
}

WASM_EXPORT BOOL SchannelGetCipherSuiteByIndex(
    DWORD index,
    WORD *pSuiteId,
    DWORD *pProt,
    DWORD *pAiCipher,
    DWORD *pStrength,
    DWORD *pAiHash,
    DWORD *pAiExch,
    DWORD *pFlags
) {
    const ScCipherSuite *cs;
    if (index >= g_cSsl3Tls1Suites) {
        return FALSE;
    }
    cs = &g_Ssl3Tls1Suites[index];
    if (pSuiteId != NULL) {
        *pSuiteId = cs->wSuiteId;
    }
    if (pProt != NULL) {
        *pProt = cs->fProt;
    }
    if (pAiCipher != NULL) {
        *pAiCipher = cs->aiCipher;
    }
    if (pStrength != NULL) {
        *pStrength = cs->dwStrength;
    }
    if (pAiHash != NULL) {
        *pAiHash = cs->aiHash;
    }
    if (pAiExch != NULL) {
        *pAiExch = cs->aiExch;
    }
    if (pFlags != NULL) {
        *pFlags = cs->dwFlags;
    }
    return TRUE;
}

WASM_EXPORT BOOL SchannelLookupCipherSuite(
    WORD suiteId,
    DWORD *pProt,
    DWORD *pAiCipher,
    DWORD *pStrength,
    DWORD *pAiHash,
    DWORD *pAiExch,
    DWORD *pFlags
) {
    const ScCipherSuite *cs = find_suite(suiteId);
    if (cs == NULL) {
        return FALSE;
    }
    if (pProt != NULL) {
        *pProt = cs->fProt;
    }
    if (pAiCipher != NULL) {
        *pAiCipher = cs->aiCipher;
    }
    if (pStrength != NULL) {
        *pStrength = cs->dwStrength;
    }
    if (pAiHash != NULL) {
        *pAiHash = cs->aiHash;
    }
    if (pAiExch != NULL) {
        *pAiExch = cs->aiExch;
    }
    if (pFlags != NULL) {
        *pFlags = cs->dwFlags;
    }
    return TRUE;
}

WASM_EXPORT SECURITY_STATUS SchannelNegotiateCipherSuite(
    const WORD *clientSuites,
    DWORD clientCount,
    DWORD fProt,
    DWORD minStrength,
    DWORD maxStrength,
    WORD *pSelectedSuite
) {
    DWORD i;
    DWORD j;

    if (clientSuites == NULL || clientCount == 0U || pSelectedSuite == NULL) {
        return SEC_E_ALGORITHM_MISMATCH;
    }
    if (maxStrength != 0U && minStrength > maxStrength) {
        return SEC_E_ALGORITHM_MISMATCH;
    }

    for (i = 0; i < g_cSsl3Tls1Suites; i++) {
        const ScCipherSuite *cs = &g_Ssl3Tls1Suites[i];
        if ((cs->fProt & fProt) == 0U) {
            continue;
        }
        if (cs->dwStrength < minStrength) {
            continue;
        }
        if (maxStrength != 0U && cs->dwStrength > maxStrength) {
            continue;
        }
        for (j = 0; j < clientCount; j++) {
            if (clientSuites[j] == cs->wSuiteId) {
                *pSelectedSuite = cs->wSuiteId;
                return SEC_E_OK;
            }
        }
    }
    return SEC_E_ALGORITHM_MISMATCH;
}

/* ---- ClientHello / ServerHello Builders & Parsers ---- */

WASM_EXPORT SECURITY_STATUS SchannelBuildClientHello(
    BYTE *out,
    DWORD cbOut,
    BYTE major,
    BYTE minor,
    const BYTE *random32,
    const BYTE *sessionId,
    BYTE cbSessionId,
    const WORD *suites,
    DWORD cSuites,
    DWORD *pWritten
) {
    DWORD cipherBytes;
    DWORD bodyLen;
    DWORD totalLen;
    DWORD pos;
    DWORD i;

    if (out == NULL || random32 == NULL || suites == NULL || cSuites == 0U) {
        return SEC_E_INVALID_TOKEN;
    }
    if (!SchannelIsSupportedVersion(major, minor)) {
        return SEC_E_UNSUPPORTED_FUNCTION;
    }
    if (cbSessionId > CB_SSL3_SESSION_ID || cSuites > 256U) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    if (cbSessionId > 0U && sessionId == NULL) {
        return SEC_E_INVALID_TOKEN;
    }

    cipherBytes = cSuites * 2U;
    bodyLen = 2U + CB_SSL3_RANDOM + 1U + (DWORD)cbSessionId + 2U + cipherBytes + 2U;
    totalLen = CB_SSL3_HEADER_SIZE + CB_SSL3_HS_HEADER_SIZE + bodyLen;

    if (cbOut < totalLen) {
        return SEC_E_BUFFER_TOO_SMALL;
    }

    /* Record header */
    out[0] = SSL3_CT_HANDSHAKE;
    out[1] = major;
    out[2] = minor;
    out[3] = (BYTE)(((CB_SSL3_HS_HEADER_SIZE + bodyLen) >> 8) & 0xFFU);
    out[4] = (BYTE)((CB_SSL3_HS_HEADER_SIZE + bodyLen) & 0xFFU);

    /* Handshake header */
    out[5] = SSL3_HS_CLIENT_HELLO;
    out[6] = (BYTE)((bodyLen >> 16) & 0xFFU);
    out[7] = (BYTE)((bodyLen >> 8) & 0xFFU);
    out[8] = (BYTE)(bodyLen & 0xFFU);

    pos = 9U;
    out[pos++] = major;
    out[pos++] = minor;
    sc_memcpy(out + pos, random32, CB_SSL3_RANDOM);
    pos += CB_SSL3_RANDOM;

    out[pos++] = cbSessionId;
    if (cbSessionId > 0U) {
        sc_memcpy(out + pos, sessionId, cbSessionId);
        pos += cbSessionId;
    }

    out[pos++] = (BYTE)((cipherBytes >> 8) & 0xFFU);
    out[pos++] = (BYTE)(cipherBytes & 0xFFU);
    for (i = 0; i < cSuites; i++) {
        out[pos++] = (BYTE)((suites[i] >> 8) & 0xFFU);
        out[pos++] = (BYTE)(suites[i] & 0xFFU);
    }

    /* Compression methods: length=1, null=0 */
    out[pos++] = 1U;
    out[pos++] = 0U;

    if (pWritten != NULL) {
        *pWritten = pos;
    }
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS SchannelParseClientHello(
    const BYTE *hsBody,
    DWORD cbBody,
    WORD *pVersion,
    BYTE *pRandom32,
    BYTE *pSessionId,
    BYTE *pCbSessionId,
    WORD *pSuites,
    DWORD maxSuites,
    DWORD *pSuiteCount
) {
    DWORD pos = 0U;
    BYTE sidLen;
    WORD cipherBytes;
    DWORD suiteCount;
    BYTE compLen;
    DWORD i;

    if (hsBody == NULL) {
        return SEC_E_INVALID_TOKEN;
    }
    if (cbBody < 2U + CB_SSL3_RANDOM + 1U) {
        return SEC_E_INCOMPLETE_MESSAGE;
    }
    if (!SchannelIsSupportedVersion(hsBody[0], hsBody[1])) {
        return SEC_E_UNSUPPORTED_FUNCTION;
    }
    if (pVersion != NULL) {
        *pVersion = (WORD)(((WORD)hsBody[0] << 8) | (WORD)hsBody[1]);
    }
    pos = 2U;

    if (pRandom32 != NULL) {
        sc_memcpy(pRandom32, hsBody + pos, CB_SSL3_RANDOM);
    }
    pos += CB_SSL3_RANDOM;

    sidLen = hsBody[pos++];
    if (sidLen > CB_SSL3_SESSION_ID) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    if (pos + sidLen + 2U > cbBody) {
        return SEC_E_INCOMPLETE_MESSAGE;
    }
    if (pCbSessionId != NULL) {
        *pCbSessionId = sidLen;
    }
    if (pSessionId != NULL && sidLen > 0U) {
        sc_memcpy(pSessionId, hsBody + pos, sidLen);
    }
    pos += sidLen;

    cipherBytes = (WORD)(((WORD)hsBody[pos] << 8) | (WORD)hsBody[pos + 1U]);
    pos += 2U;
    if (cipherBytes == 0U || (cipherBytes & 1U) != 0U) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    if (pos + cipherBytes + 1U > cbBody) {
        return SEC_E_INCOMPLETE_MESSAGE;
    }
    suiteCount = cipherBytes / 2U;
    if (pSuiteCount != NULL) {
        *pSuiteCount = suiteCount;
    }
    if (pSuites != NULL) {
        DWORD toCopy = (suiteCount < maxSuites) ? suiteCount : maxSuites;
        for (i = 0; i < toCopy; i++) {
            pSuites[i] = (WORD)(((WORD)hsBody[pos + i * 2U] << 8) |
                                (WORD)hsBody[pos + i * 2U + 1U]);
        }
    }
    pos += cipherBytes;

    compLen = hsBody[pos++];
    if (compLen == 0U || pos + compLen > cbBody) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS SchannelBuildServerHello(
    BYTE *out,
    DWORD cbOut,
    BYTE major,
    BYTE minor,
    const BYTE *random32,
    const BYTE *sessionId,
    BYTE cbSessionId,
    WORD selectedSuite,
    BYTE compression,
    DWORD *pWritten
) {
    DWORD bodyLen;
    DWORD totalLen;
    DWORD pos;

    if (out == NULL || random32 == NULL) {
        return SEC_E_INVALID_TOKEN;
    }
    if (!SchannelIsSupportedVersion(major, minor)) {
        return SEC_E_UNSUPPORTED_FUNCTION;
    }
    if (cbSessionId > CB_SSL3_SESSION_ID) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    if (cbSessionId > 0U && sessionId == NULL) {
        return SEC_E_INVALID_TOKEN;
    }

    bodyLen = 2U + CB_SSL3_RANDOM + 1U + (DWORD)cbSessionId + 2U + 1U;
    totalLen = CB_SSL3_HEADER_SIZE + CB_SSL3_HS_HEADER_SIZE + bodyLen;
    if (cbOut < totalLen) {
        return SEC_E_BUFFER_TOO_SMALL;
    }

    out[0] = SSL3_CT_HANDSHAKE;
    out[1] = major;
    out[2] = minor;
    out[3] = (BYTE)(((CB_SSL3_HS_HEADER_SIZE + bodyLen) >> 8) & 0xFFU);
    out[4] = (BYTE)((CB_SSL3_HS_HEADER_SIZE + bodyLen) & 0xFFU);

    out[5] = SSL3_HS_SERVER_HELLO;
    out[6] = (BYTE)((bodyLen >> 16) & 0xFFU);
    out[7] = (BYTE)((bodyLen >> 8) & 0xFFU);
    out[8] = (BYTE)(bodyLen & 0xFFU);

    pos = 9U;
    out[pos++] = major;
    out[pos++] = minor;
    sc_memcpy(out + pos, random32, CB_SSL3_RANDOM);
    pos += CB_SSL3_RANDOM;

    out[pos++] = cbSessionId;
    if (cbSessionId > 0U) {
        sc_memcpy(out + pos, sessionId, cbSessionId);
        pos += cbSessionId;
    }

    out[pos++] = (BYTE)((selectedSuite >> 8) & 0xFFU);
    out[pos++] = (BYTE)(selectedSuite & 0xFFU);
    out[pos++] = compression;

    if (pWritten != NULL) {
        *pWritten = pos;
    }
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS SchannelParseServerHello(
    const BYTE *hsBody,
    DWORD cbBody,
    WORD *pVersion,
    BYTE *pRandom32,
    BYTE *pSessionId,
    BYTE *pCbSessionId,
    WORD *pSelectedSuite,
    BYTE *pCompression
) {
    DWORD pos = 0U;
    BYTE sidLen;

    if (hsBody == NULL) {
        return SEC_E_INVALID_TOKEN;
    }
    if (cbBody < 2U + CB_SSL3_RANDOM + 1U + 3U) {
        return SEC_E_INCOMPLETE_MESSAGE;
    }
    if (!SchannelIsSupportedVersion(hsBody[0], hsBody[1])) {
        return SEC_E_UNSUPPORTED_FUNCTION;
    }
    if (pVersion != NULL) {
        *pVersion = (WORD)(((WORD)hsBody[0] << 8) | (WORD)hsBody[1]);
    }
    pos = 2U;

    if (pRandom32 != NULL) {
        sc_memcpy(pRandom32, hsBody + pos, CB_SSL3_RANDOM);
    }
    pos += CB_SSL3_RANDOM;

    sidLen = hsBody[pos++];
    if (sidLen > CB_SSL3_SESSION_ID) {
        return SEC_E_ILLEGAL_MESSAGE;
    }
    if (pos + sidLen + 3U > cbBody) {
        return SEC_E_INCOMPLETE_MESSAGE;
    }
    if (pCbSessionId != NULL) {
        *pCbSessionId = sidLen;
    }
    if (pSessionId != NULL && sidLen > 0U) {
        sc_memcpy(pSessionId, hsBody + pos, sidLen);
    }
    pos += sidLen;

    if (pSelectedSuite != NULL) {
        *pSelectedSuite = (WORD)(((WORD)hsBody[pos] << 8) | (WORD)hsBody[pos + 1U]);
    }
    pos += 2U;

    if (pCompression != NULL) {
        *pCompression = hsBody[pos];
    }
    return SEC_E_OK;
}

/* ---- Handshake State Machine Helpers (inc/protocol.h) ---- */

WASM_EXPORT SECURITY_STATUS SchannelValidateStateTransition(
    DWORD currentState,
    BYTE contentType,
    BYTE hsType,
    BOOL isClient,
    DWORD *pNextState
) {
    DWORD next = TLS1_STATE_ERROR;
    SECURITY_STATUS st = SEC_E_ILLEGAL_MESSAGE;

    if (contentType == SSL3_CT_ALERT) {
        if (pNextState != NULL) {
            *pNextState = SP_STATE_SHUTDOWN;
        }
        return SEC_E_OK;
    }

    if (isClient) {
        if (contentType == SSL3_CT_HANDSHAKE) {
            if (currentState == SSL3_STATE_CLIENT_HELLO && hsType == SSL3_HS_SERVER_HELLO) {
                next = SSL3_STATE_SERVER_HELLO;
                st = SEC_E_OK;
            } else if (currentState == SSL3_STATE_SERVER_HELLO && hsType == SSL3_HS_CERTIFICATE) {
                next = SSL3_STATE_SERVER_CERTIFICATE;
                st = SEC_E_OK;
            } else if ((currentState == SSL3_STATE_SERVER_CERTIFICATE ||
                        currentState == SSL3_STATE_SERVER_HELLO) &&
                       hsType == SSL3_HS_SERVER_KEY_EXCHANGE) {
                next = SSL3_STATE_SERVER_KEY_XCHANGE;
                st = SEC_E_OK;
            } else if ((currentState == SSL3_STATE_SERVER_CERTIFICATE ||
                        currentState == SSL3_STATE_SERVER_KEY_XCHANGE) &&
                       hsType == SSL3_HS_CERTIFICATE_REQUEST) {
                next = SSL3_STATE_SERVER_CERTREQ;
                st = SEC_E_OK;
            } else if ((currentState == SSL3_STATE_SERVER_CERTIFICATE ||
                        currentState == SSL3_STATE_SERVER_KEY_XCHANGE ||
                        currentState == SSL3_STATE_SERVER_CERTREQ ||
                        currentState == SSL3_STATE_SERVER_HELLO) &&
                       hsType == SSL3_HS_SERVER_HELLO_DONE) {
                next = SSL3_STATE_CLIENT_KEY_XCHANGE;
                st = SEC_E_OK;
            } else if (currentState == SSL3_STATE_CHANGE_CIPHER_SPEC_SERVER &&
                       hsType == SSL3_HS_FINISHED) {
                next = SP_STATE_CONNECTED;
                st = SEC_E_OK;
            }
        } else if (contentType == SSL3_CT_CHANGE_CIPHER_SPEC) {
            if (currentState == SSL3_STATE_CLIENT_FINISH ||
                currentState == SSL3_STATE_SERVER_HELLO ||
                currentState == SSL3_STATE_CHANGE_CIPHER_SPEC) {
                next = SSL3_STATE_CHANGE_CIPHER_SPEC_SERVER;
                st = SEC_E_OK;
            }
        } else if (contentType == SSL3_CT_APPLICATIONDATA) {
            if (currentState == SP_STATE_CONNECTED) {
                next = SP_STATE_CONNECTED;
                st = SEC_E_OK;
            }
        }
    } else {
        if (contentType == SSL3_CT_HANDSHAKE) {
            if (currentState == SP_STATE_NONE && hsType == SSL3_HS_CLIENT_HELLO) {
                next = SSL3_STATE_CLIENT_HELLO;
                st = SEC_E_OK;
            } else if (currentState == SSL3_STATE_SERVER_HELLO &&
                       hsType == SSL3_HS_CLIENT_KEY_EXCHANGE) {
                next = SSL3_STATE_CLIENT_KEY_XCHANGE;
                st = SEC_E_OK;
            } else if (currentState == SSL3_STATE_CLIENT_KEY_XCHANGE &&
                       hsType == SSL3_HS_CERTIFICATE_VERIFY) {
                next = SSL3_STATE_CERT_VERIFY;
                st = SEC_E_OK;
            } else if (currentState == SSL3_STATE_CHANGE_CIPHER_SPEC_CLIENT &&
                       hsType == SSL3_HS_FINISHED) {
                next = SP_STATE_CONNECTED;
                st = SEC_E_OK;
            }
        } else if (contentType == SSL3_CT_CHANGE_CIPHER_SPEC) {
            if (currentState == SSL3_STATE_CLIENT_KEY_XCHANGE ||
                currentState == SSL3_STATE_CERT_VERIFY ||
                currentState == SSL3_STATE_CHANGE_CIPHER_SPEC) {
                next = SSL3_STATE_CHANGE_CIPHER_SPEC_CLIENT;
                st = SEC_E_OK;
            }
        } else if (contentType == SSL3_CT_APPLICATIONDATA) {
            if (currentState == SP_STATE_CONNECTED) {
                next = SP_STATE_CONNECTED;
                st = SEC_E_OK;
            }
        }
    }

    if (pNextState != NULL) {
        *pNextState = next;
    }
    return st;
}

WASM_EXPORT BOOL SchannelIsHandshakeComplete(DWORD state) {
    return (state == SP_STATE_CONNECTED) ? TRUE : FALSE;
}

WASM_EXPORT BOOL SchannelIsShutdownState(DWORD state) {
    return (state == SP_STATE_SHUTDOWN_PENDING || state == SP_STATE_SHUTDOWN) ? TRUE : FALSE;
}

/* ---- Session Cache Pool (inc/cache.h & spbase/cache.c) ---- */

typedef struct {
    DWORD magic;
    DWORD dwFlags;
    LONG  cRef;
    DWORD fProtocol;
    DWORD creationTime;
    DWORD lifespan;
    WORD  cipherSuite;
    ALG_ID aiCipher;
    DWORD dwStrength;
    ALG_ID aiHash;
    BYTE  cbSessionID;
    BYTE  sessionID[CB_SSL3_SESSION_ID];
} ScCacheEntry;

static ScCacheEntry g_cache_pool[SC_CACHE_MAX_ENTRIES];
static BOOL  g_cache_inited = FALSE;
static DWORD g_cache_hits = 0U;
static DWORD g_cache_misses = 0U;
static DWORD g_cache_expired = 0U;
static DWORD g_cache_evicted = 0U;

WASM_EXPORT void SchannelCacheInit(void) {
    DWORD i;
    sc_memset(g_cache_pool, 0, (DWORD)sizeof(g_cache_pool));
    for (i = 0; i < SC_CACHE_MAX_ENTRIES; i++) {
        g_cache_pool[i].magic = SP_CACHE_MAGIC;
        g_cache_pool[i].dwFlags = SP_CACHE_FLAG_EMPTY;
        g_cache_pool[i].cRef = 0;
    }
    g_cache_hits = 0U;
    g_cache_misses = 0U;
    g_cache_expired = 0U;
    g_cache_evicted = 0U;
    g_cache_inited = TRUE;
}

static void cache_clear_slot(ScCacheEntry *e) {
    sc_memset(e, 0, (DWORD)sizeof(*e));
    e->magic = SP_CACHE_MAGIC;
    e->dwFlags = SP_CACHE_FLAG_EMPTY;
    e->cRef = 0;
}

static BOOL cache_is_valid_handle(DWORD handle) {
    return (g_cache_inited &&
            handle < SC_CACHE_MAX_ENTRIES &&
            g_cache_pool[handle].magic == SP_CACHE_MAGIC) ? TRUE : FALSE;
}

WASM_EXPORT DWORD SchannelCacheExpire(DWORD nowMs) {
    DWORD i;
    DWORD purged = 0U;

    if (!g_cache_inited) {
        return 0U;
    }
    for (i = 0; i < SC_CACHE_MAX_ENTRIES; i++) {
        ScCacheEntry *e = &g_cache_pool[i];
        if ((e->dwFlags & SP_CACHE_FLAG_EMPTY) != 0U) {
            continue;
        }
        if (HasTimeElapsed(e->creationTime, nowMs, e->lifespan)) {
            if (e->cRef == 0) {
                cache_clear_slot(e);
                g_cache_expired++;
                purged++;
            } else {
                /* Mark readonly so new lookups skip it until last ref drops */
                e->dwFlags |= SP_CACHE_FLAG_READONLY;
            }
        }
    }
    return purged;
}

WASM_EXPORT SECURITY_STATUS SchannelCacheInsert(
    const BYTE *sessionId,
    BYTE cbSessionId,
    DWORD fProtocol,
    WORD cipherSuite,
    DWORD aiCipher,
    DWORD dwStrength,
    DWORD aiHash,
    DWORD nowMs,
    DWORD lifespanMs,
    DWORD *pHandle
) {
    DWORD i;
    DWORD chosen = SC_CACHE_MAX_ENTRIES;
    DWORD oldestAge = 0U;
    DWORD oldestIdx = SC_CACHE_MAX_ENTRIES;
    ScCacheEntry *e;

    if (!g_cache_inited) {
        SchannelCacheInit();
    }
    if (sessionId == NULL || cbSessionId == 0U || cbSessionId > CB_SSL3_SESSION_ID) {
        return SEC_E_INVALID_TOKEN;
    }

    (void)SchannelCacheExpire(nowMs);

    /* Reuse matching session ID slot if present and unreferenced */
    for (i = 0; i < SC_CACHE_MAX_ENTRIES; i++) {
        e = &g_cache_pool[i];
        if ((e->dwFlags & SP_CACHE_FLAG_EMPTY) == 0U &&
            e->cbSessionID == cbSessionId &&
            sc_memeq(e->sessionID, sessionId, cbSessionId)) {
            chosen = i;
            break;
        }
    }

    if (chosen == SC_CACHE_MAX_ENTRIES) {
        for (i = 0; i < SC_CACHE_MAX_ENTRIES; i++) {
            if ((g_cache_pool[i].dwFlags & SP_CACHE_FLAG_EMPTY) != 0U) {
                chosen = i;
                break;
            }
        }
    }

    /* Evict oldest unreferenced entry when full */
    if (chosen == SC_CACHE_MAX_ENTRIES) {
        for (i = 0; i < SC_CACHE_MAX_ENTRIES; i++) {
            e = &g_cache_pool[i];
            if (e->cRef == 0) {
                DWORD age = nowMs - e->creationTime;
                if (oldestIdx == SC_CACHE_MAX_ENTRIES || age >= oldestAge) {
                    oldestAge = age;
                    oldestIdx = i;
                }
            }
        }
        if (oldestIdx == SC_CACHE_MAX_ENTRIES) {
            return SEC_E_INSUFFICIENT_MEMORY;
        }
        chosen = oldestIdx;
        g_cache_evicted++;
    }

    e = &g_cache_pool[chosen];
    e->magic = SP_CACHE_MAGIC;
    e->dwFlags = 0U;
    e->cRef = 1;
    e->fProtocol = fProtocol;
    e->creationTime = nowMs;
    e->lifespan = (lifespanMs != 0U) ? lifespanMs : SP_CACHE_CLIENT_LIFESPAN;
    e->cipherSuite = cipherSuite;
    e->aiCipher = aiCipher;
    e->dwStrength = dwStrength;
    e->aiHash = aiHash;
    e->cbSessionID = cbSessionId;
    sc_memset(e->sessionID, 0, CB_SSL3_SESSION_ID);
    sc_memcpy(e->sessionID, sessionId, cbSessionId);

    if (pHandle != NULL) {
        *pHandle = chosen;
    }
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS SchannelCacheLookup(
    const BYTE *sessionId,
    BYTE cbSessionId,
    DWORD nowMs,
    DWORD *pHandle,
    WORD *pCipherSuite,
    DWORD *pProtocol
) {
    DWORD i;

    if (!g_cache_inited || sessionId == NULL ||
        cbSessionId == 0U || cbSessionId > CB_SSL3_SESSION_ID) {
        g_cache_misses++;
        return SEC_E_INVALID_HANDLE;
    }

    for (i = 0; i < SC_CACHE_MAX_ENTRIES; i++) {
        ScCacheEntry *e = &g_cache_pool[i];
        if ((e->dwFlags & (SP_CACHE_FLAG_EMPTY | SP_CACHE_FLAG_READONLY)) != 0U) {
            continue;
        }
        if (e->cbSessionID == cbSessionId &&
            sc_memeq(e->sessionID, sessionId, cbSessionId)) {
            if (HasTimeElapsed(e->creationTime, nowMs, e->lifespan)) {
                if (e->cRef == 0) {
                    cache_clear_slot(e);
                    g_cache_expired++;
                } else {
                    e->dwFlags |= SP_CACHE_FLAG_READONLY;
                }
                g_cache_misses++;
                return SEC_E_CERT_EXPIRED;
            }
            e->cRef++;
            g_cache_hits++;
            if (pHandle != NULL) {
                *pHandle = i;
            }
            if (pCipherSuite != NULL) {
                *pCipherSuite = e->cipherSuite;
            }
            if (pProtocol != NULL) {
                *pProtocol = e->fProtocol;
            }
            return SEC_E_OK;
        }
    }
    g_cache_misses++;
    return SEC_E_INVALID_HANDLE;
}

WASM_EXPORT LONG SchannelCacheReference(DWORD handle) {
    if (!cache_is_valid_handle(handle)) {
        return 0;
    }
    if ((g_cache_pool[handle].dwFlags & SP_CACHE_FLAG_EMPTY) != 0U) {
        return 0;
    }
    g_cache_pool[handle].cRef++;
    return g_cache_pool[handle].cRef;
}

WASM_EXPORT LONG SchannelCacheDereference(DWORD handle) {
    ScCacheEntry *e;
    if (!cache_is_valid_handle(handle)) {
        return -1;
    }
    e = &g_cache_pool[handle];
    if (e->cRef <= 0) {
        return 0;
    }
    e->cRef--;
    if (e->cRef == 0 && (e->dwFlags & SP_CACHE_FLAG_READONLY) != 0U) {
        cache_clear_slot(e);
        g_cache_expired++;
        return 0;
    }
    return e->cRef;
}

WASM_EXPORT DWORD SchannelCacheGetUsedCount(void) {
    DWORD i;
    DWORD used = 0U;
    if (!g_cache_inited) {
        return 0U;
    }
    for (i = 0; i < SC_CACHE_MAX_ENTRIES; i++) {
        if ((g_cache_pool[i].dwFlags & SP_CACHE_FLAG_EMPTY) == 0U) {
            used++;
        }
    }
    return used;
}

WASM_EXPORT void SchannelCacheGetStats(
    DWORD *pUsed,
    DWORD *pHits,
    DWORD *pMisses,
    DWORD *pExpired,
    DWORD *pEvicted
) {
    if (pUsed != NULL) {
        *pUsed = SchannelCacheGetUsedCount();
    }
    if (pHits != NULL) {
        *pHits = g_cache_hits;
    }
    if (pMisses != NULL) {
        *pMisses = g_cache_misses;
    }
    if (pExpired != NULL) {
        *pExpired = g_cache_expired;
    }
    if (pEvicted != NULL) {
        *pEvicted = g_cache_evicted;
    }
}

/* ---- SSPI SecBuffer Validation & Status Mapping (sspi.h, sperr.h) ---- */

WASM_EXPORT LONG SchannelFindSecBuffer(
    DWORD cBuffers,
    const DWORD *bufferTypes,
    DWORD targetType
) {
    DWORD i;
    if (bufferTypes == NULL) {
        return -1;
    }
    for (i = 0; i < cBuffers; i++) {
        if ((bufferTypes[i] & ~SECBUFFER_ATTRMASK) == targetType) {
            return (LONG)i;
        }
    }
    return -1;
}

WASM_EXPORT SECURITY_STATUS SchannelValidateSecBufferDesc(
    DWORD version,
    DWORD cBuffers,
    const DWORD *cbBuffers,
    const DWORD *bufferTypes,
    const DWORD *pvBuffers
) {
    DWORD i;
    if (version != SECBUFFER_VERSION) {
        return SEC_E_INVALID_TOKEN;
    }
    if (cBuffers == 0U || cbBuffers == NULL || bufferTypes == NULL || pvBuffers == NULL) {
        return SEC_E_INVALID_TOKEN;
    }
    for (i = 0; i < cBuffers; i++) {
        DWORD type = bufferTypes[i] & ~SECBUFFER_ATTRMASK;
        if (type > 14U) {
            return SEC_E_INVALID_TOKEN;
        }
        if (type != SECBUFFER_EMPTY && cbBuffers[i] > 0U && pvBuffers[i] == 0U) {
            return SEC_E_INVALID_TOKEN;
        }
    }
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS SchannelCheckEncryptBuffers(
    DWORD cBuffers,
    const DWORD *bufferTypes,
    const DWORD *cbBuffers,
    DWORD payloadLen,
    DWORD headerSize,
    DWORD trailerSize
) {
    LONG hdrIdx;
    LONG dataIdx;
    LONG trlIdx;

    if (bufferTypes == NULL || cbBuffers == NULL) {
        return SEC_E_INVALID_TOKEN;
    }
    hdrIdx = SchannelFindSecBuffer(cBuffers, bufferTypes, SECBUFFER_STREAM_HEADER);
    dataIdx = SchannelFindSecBuffer(cBuffers, bufferTypes, SECBUFFER_DATA);
    trlIdx = SchannelFindSecBuffer(cBuffers, bufferTypes, SECBUFFER_STREAM_TRAILER);

    if (hdrIdx < 0 || dataIdx < 0 || trlIdx < 0) {
        return SEC_E_INVALID_TOKEN;
    }
    if ((bufferTypes[hdrIdx] & SECBUFFER_READONLY) != 0U ||
        (bufferTypes[dataIdx] & SECBUFFER_READONLY) != 0U ||
        (bufferTypes[trlIdx] & SECBUFFER_READONLY) != 0U) {
        return SEC_E_INVALID_TOKEN;
    }
    if (cbBuffers[hdrIdx] < headerSize || cbBuffers[trlIdx] < trailerSize) {
        return SEC_E_BUFFER_TOO_SMALL;
    }
    if (cbBuffers[dataIdx] < payloadLen || payloadLen > SSL3_MAX_PLAINTEXT_LEN) {
        return SEC_E_BUFFER_TOO_SMALL;
    }
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS SchannelCheckDecryptBuffers(
    DWORD cBuffers,
    const DWORD *bufferTypes,
    const DWORD *cbBuffers
) {
    LONG dataIdx;
    if (bufferTypes == NULL || cbBuffers == NULL || cBuffers == 0U) {
        return SEC_E_INVALID_TOKEN;
    }
    dataIdx = SchannelFindSecBuffer(cBuffers, bufferTypes, SECBUFFER_DATA);
    if (dataIdx < 0) {
        return SEC_E_INVALID_TOKEN;
    }
    if (cbBuffers[dataIdx] < CB_SSL3_HEADER_SIZE) {
        return SEC_E_INCOMPLETE_MESSAGE;
    }
    return SEC_E_OK;
}

WASM_EXPORT SECURITY_STATUS SchannelMapSpStatusToSecStatus(SP_STATUS spStatus) {
    switch (spStatus) {
    case PCT_ERR_OK:
        return SEC_E_OK;
    case PCT_INT_BUFF_TOO_SMALL:
        return SEC_E_BUFFER_TOO_SMALL;
    case PCT_INT_INCOMPLETE_MSG:
        return SEC_E_INCOMPLETE_MESSAGE;
    case PCT_INT_BAD_CERT:
    case PCT_ERR_BAD_CERTIFICATE:
        return SEC_E_CERT_UNKNOWN;
    case PCT_INT_EXPIRED:
    case PCT_ERR_EXPIRED:
        return SEC_E_CERT_EXPIRED;
    case PCT_INT_SPECS_MISMATCH:
    case PCT_ERR_SPECS_MISMATCH:
        return SEC_E_ALGORITHM_MISMATCH;
    case PCT_INT_MSG_ALTERED:
    case PCT_ERR_INTEGRITY_CHECK_FAILED:
        return SEC_E_MESSAGE_ALTERED;
    case PCT_INT_ILLEGAL_MSG:
    case PCT_INT_DATA_OVERFLOW:
    case PCT_ERR_ILLEGAL_MESSAGE:
        return SEC_E_ILLEGAL_MESSAGE;
    case PCT_INT_CLI_AUTH:
    case PCT_ERR_CLIENT_AUTH_FAILED:
    case PCT_ERR_SERVER_AUTH_FAILED:
        return SEC_E_LOGON_DENIED;
    case PCT_INT_UNKNOWN_CREDENTIAL:
    case PCT_ERR_UNKNOWN_CREDENTIAL:
        return SEC_E_INVALID_HANDLE;
    case PCT_INT_INTERNAL_ERROR:
    default:
        return SEC_E_INTERNAL_ERROR;
    }
}
