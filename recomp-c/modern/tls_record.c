/*
 * Modern TLS 1.2 / TLS 1.3 record-layer and handshake message framer ported to
 * standalone C for wasm32-freestanding (backing schannel.dll).
 *
 * Verified references and specifications:
 *   - IETF RFC 8446 (The Transport Layer Security (TLS) Protocol Version 1.3):
 *       Section 4.1.2: ClientHello format
 *       Section 4.1.3: ServerHello format, HRR and downgrade sentinel randoms
 *       Section 4.2:   Extensions TLV, supported_versions (0x002B),
 *                      signature_algorithms (0x000D), key_share (0x0033)
 *       Section 5.1:   Record layer (TLSPlaintext, 5-byte header)
 *       Section 5.2:   TLSCiphertext length limit (2^14 + 256 = 16640)
 *       Section 5.4:   TLSInnerPlaintext padding wrap and strip
 *       Section 6:     Alert protocol (level + description)
 *       Appendix B.4:  TLS 1.3 cipher suites
 *   - IETF RFC 5246 (The Transport Layer Security (TLS) Protocol Version 1.2):
 *       Section 6.2.1: Fragmentation (5-byte record header, 2^14 limit)
 *       Section 7.2:   Alert protocol
 *       Section 7.4:   Handshake 4-byte header (1-byte type, 3-byte length)
 *       Section 7.4.1: Hello messages
 *   - IETF RFC 6066 (TLS Extensions):
 *       Section 3:     Server Name Indication (SNI, 0x0000)
 *   - IETF RFC 7301 (TLS Application-Layer Protocol Negotiation):
 *       Section 3.1:   ALPN extension (0x0010)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version & static scratch buffers ---- */

#define TLS_ABI_VERSION              0x00010000u

#define TLS_IN_BUF_CAP               20480u
#define TLS_OUT_BUF_CAP              20480u
#define TLS_SCRATCH_CAP              16384u
#define TLS_AUX_BUF_CAP              4096u

static BYTE g_in_buf[TLS_IN_BUF_CAP];
static BYTE g_out_buf[TLS_OUT_BUF_CAP];
static BYTE g_scratch_buf[TLS_SCRATCH_CAP];
static BYTE g_aux_buf[TLS_AUX_BUF_CAP];

/* ---- Status / error codes ---- */

#define TLS_OK                        0
#define TLS_ERR_INVALID              -1
#define TLS_ERR_BUFFER_SMALL         -2
#define TLS_ERR_TRUNCATED            -3
#define TLS_ERR_BAD_CONTENT_TYPE     -4
#define TLS_ERR_BAD_VERSION          -5
#define TLS_ERR_RECORD_OVERFLOW      -6
#define TLS_ERR_BAD_HANDSHAKE_TYPE   -7
#define TLS_ERR_BAD_LENGTH           -8
#define TLS_ERR_TRAILING_DATA        -9
#define TLS_ERR_BAD_EXTENSION        -10
#define TLS_ERR_NOT_FOUND            -11
#define TLS_ERR_BAD_ALERT            -12
#define TLS_ERR_UNEXPECTED_MSG       -13
#define TLS_ERR_EMPTY_NAME           -14
#define TLS_ERR_BAD_LIST             -15
#define TLS_ERR_NO_ROOM              -16

/* ---- TLS protocol constants ---- */

#define TLS_RECORD_HEADER_LEN        5u
#define TLS_HANDSHAKE_HEADER_LEN     4u
#define TLS_ALERT_LEN                2u
#define TLS_RANDOM_LEN               32u
#define TLS_MAX_SESSION_ID_LEN       32u
#define TLS_MAX_HANDSHAKE_LEN        0x00FFFFFFu

/* Record size limits (RFC 5246 Section 6.2.1, RFC 8446 Section 5.1/5.2) */
#define TLS_MAX_PLAINTEXT_LEN        16384u
#define TLS_MAX_CIPHERTEXT_EXPAND    256u
#define TLS_MAX_CIPHERTEXT_LEN       (TLS_MAX_PLAINTEXT_LEN + TLS_MAX_CIPHERTEXT_EXPAND) /* 16640 */
#define TLS_MAX_INNER_PLAINTEXT_LEN  (TLS_MAX_PLAINTEXT_LEN + 1u) /* 16385 */

/* Record ContentType (RFC 5246 Section 6.2.1 / RFC 8446 Section 5.1) */
#define TLS_CT_INVALID               0u
#define TLS_CT_CHANGE_CIPHER_SPEC    20u
#define TLS_CT_ALERT                 21u
#define TLS_CT_HANDSHAKE             22u
#define TLS_CT_APPLICATION_DATA      23u

/* Protocol versions */
#define TLS_VERSION_SSL30            0x0300u
#define TLS_VERSION_10               0x0301u
#define TLS_VERSION_11               0x0302u
#define TLS_VERSION_12               0x0303u
#define TLS_VERSION_13               0x0304u

/* HandshakeType (RFC 8446 Section 4) */
#define TLS_HT_HELLO_REQUEST         0u
#define TLS_HT_CLIENT_HELLO          1u
#define TLS_HT_SERVER_HELLO          2u
#define TLS_HT_NEW_SESSION_TICKET    4u
#define TLS_HT_END_OF_EARLY_DATA     5u
#define TLS_HT_ENCRYPTED_EXTENSIONS  8u
#define TLS_HT_CERTIFICATE           11u
#define TLS_HT_SERVER_KEY_EXCHANGE   12u
#define TLS_HT_CERTIFICATE_REQUEST   13u
#define TLS_HT_SERVER_HELLO_DONE     14u
#define TLS_HT_CERTIFICATE_VERIFY    15u
#define TLS_HT_CLIENT_KEY_EXCHANGE   16u
#define TLS_HT_FINISHED              20u
#define TLS_HT_KEY_UPDATE            24u
#define TLS_HT_MESSAGE_HASH          254u

/* ExtensionType IDs */
#define TLS_EXT_SERVER_NAME          0x0000u
#define TLS_EXT_MAX_FRAGMENT_LENGTH  0x0001u
#define TLS_EXT_STATUS_REQUEST       0x0005u
#define TLS_EXT_SUPPORTED_GROUPS     0x000Au
#define TLS_EXT_EC_POINT_FORMATS     0x000Bu
#define TLS_EXT_SIGNATURE_ALGORITHMS 0x000Du
#define TLS_EXT_USE_SRTP             0x000Eu
#define TLS_EXT_HEARTBEAT            0x000Fu
#define TLS_EXT_ALPN                 0x0010u
#define TLS_EXT_SIGNED_CERT_TS       0x0012u
#define TLS_EXT_PADDING              0x0015u
#define TLS_EXT_EXTENDED_MASTER_SEC  0x0017u
#define TLS_EXT_SESSION_TICKET       0x0023u
#define TLS_EXT_PRE_SHARED_KEY       0x0029u
#define TLS_EXT_EARLY_DATA           0x002Au
#define TLS_EXT_SUPPORTED_VERSIONS   0x002Bu
#define TLS_EXT_COOKIE               0x002Cu
#define TLS_EXT_PSK_KEY_EX_MODES     0x002Du
#define TLS_EXT_CERT_AUTHORITIES     0x002Fu
#define TLS_EXT_OID_FILTERS          0x0030u
#define TLS_EXT_POST_HANDSHAKE_AUTH  0x0031u
#define TLS_EXT_SIG_ALGS_CERT        0x0032u
#define TLS_EXT_KEY_SHARE            0x0033u
#define TLS_EXT_RENEGOTIATION_INFO   0xFF01u

/* SNI NameType (RFC 6066 Section 3) */
#define TLS_SNI_HOST_NAME            0u

/* AlertLevel (RFC 8446 Section 6) */
#define TLS_ALERT_LEVEL_WARNING      1u
#define TLS_ALERT_LEVEL_FATAL        2u

/* AlertDescription (RFC 8446 Section 6 / RFC 5246 Section 7.2) */
#define TLS_ALERT_CLOSE_NOTIFY                   0u
#define TLS_ALERT_UNEXPECTED_MESSAGE             10u
#define TLS_ALERT_BAD_RECORD_MAC                 20u
#define TLS_ALERT_DECRYPTION_FAILED_RESERVED     21u
#define TLS_ALERT_RECORD_OVERFLOW                22u
#define TLS_ALERT_DECOMPRESSION_FAILURE_RESERVED 30u
#define TLS_ALERT_HANDSHAKE_FAILURE              40u
#define TLS_ALERT_NO_CERTIFICATE_RESERVED        41u
#define TLS_ALERT_BAD_CERTIFICATE                42u
#define TLS_ALERT_UNSUPPORTED_CERTIFICATE        43u
#define TLS_ALERT_CERTIFICATE_REVOKED            44u
#define TLS_ALERT_CERTIFICATE_EXPIRED            45u
#define TLS_ALERT_CERTIFICATE_UNKNOWN            46u
#define TLS_ALERT_ILLEGAL_PARAMETER              47u
#define TLS_ALERT_UNKNOWN_CA                     48u
#define TLS_ALERT_ACCESS_DENIED                  49u
#define TLS_ALERT_DECODE_ERROR                   50u
#define TLS_ALERT_DECRYPT_ERROR                  51u
#define TLS_ALERT_PROTOCOL_VERSION               70u
#define TLS_ALERT_INSUFFICIENT_SECURITY          71u
#define TLS_ALERT_INTERNAL_ERROR                 80u
#define TLS_ALERT_INAPPROPRIATE_FALLBACK         86u
#define TLS_ALERT_USER_CANCELED                  90u
#define TLS_ALERT_NO_RENEGOTIATION               100u
#define TLS_ALERT_MISSING_EXTENSION              109u
#define TLS_ALERT_UNSUPPORTED_EXTENSION          110u
#define TLS_ALERT_UNRECOGNIZED_NAME              112u
#define TLS_ALERT_BAD_CERTIFICATE_STATUS_RESP    113u
#define TLS_ALERT_UNKNOWN_PSK_IDENTITY           115u
#define TLS_ALERT_CERTIFICATE_REQUIRED           116u
#define TLS_ALERT_NO_APPLICATION_PROTOCOL        120u

/* Hash algorithm IDs for cipher suite info */
#define TLS_HASH_NONE                0u
#define TLS_HASH_SHA1                1u
#define TLS_HASH_SHA256              2u
#define TLS_HASH_SHA384              3u

/* Cipher mode IDs for cipher suite info */
#define TLS_CIPHER_NONE              0u
#define TLS_CIPHER_AES_128_GCM       1u
#define TLS_CIPHER_AES_256_GCM       2u
#define TLS_CIPHER_CHACHA20_POLY1305 3u
#define TLS_CIPHER_AES_128_CCM       4u
#define TLS_CIPHER_AES_128_CCM_8     5u
#define TLS_CIPHER_AES_128_CBC       6u
#define TLS_CIPHER_AES_256_CBC       7u

/* Key exchange IDs for cipher suite info */
#define TLS_KX_NONE                  0u
#define TLS_KX_ANY_TLS13             1u
#define TLS_KX_ECDHE_ECDSA           2u
#define TLS_KX_ECDHE_RSA             3u
#define TLS_KX_DHE_RSA               4u
#define TLS_KX_RSA                   5u

/* Sentinel values (RFC 8446 Section 4.1.3) */
static const BYTE g_hrr_random[TLS_RANDOM_LEN] = {
    0xCFu, 0x21u, 0xADu, 0x74u, 0xE5u, 0x9Au, 0x61u, 0x11u,
    0xBEu, 0x1Du, 0x8Cu, 0x02u, 0x1Eu, 0x65u, 0xB8u, 0x91u,
    0xC2u, 0xA2u, 0x11u, 0x16u, 0x7Au, 0xBBu, 0x8Cu, 0x5Eu,
    0x07u, 0x9Eu, 0x09u, 0xE2u, 0xC8u, 0xA8u, 0x33u, 0x9Cu
};

static const BYTE g_downgrade_tls12[8] = {
    0x44u, 0x4Fu, 0x57u, 0x4Eu, 0x47u, 0x52u, 0x44u, 0x01u
};

static const BYTE g_downgrade_tls11[8] = {
    0x44u, 0x4Fu, 0x57u, 0x4Eu, 0x47u, 0x52u, 0x44u, 0x00u
};

/* ---- Public ABI structs ---- */

typedef struct {
    BYTE content_type;
    BYTE reserved;
    WORD version;
    WORD length;
} TlsRecordHeader;

typedef struct {
    BYTE  msg_type;
    BYTE  pad0;
    BYTE  pad1;
    BYTE  pad2;
    DWORD length;
} TlsHandshakeHeader;

typedef struct {
    BYTE level;
    BYTE description;
} TlsAlert;

typedef struct {
    WORD        legacy_version;
    WORD        cipher_suites_count;
    const BYTE *random_ptr;          /* 32 bytes */
    BYTE        session_id_len;
    BYTE        compression_count;
    BYTE        has_extensions;
    BYTE        pad;
    const BYTE *session_id_ptr;      /* session_id_len bytes */
    const BYTE *cipher_suites_ptr;   /* cipher_suites_count * 2 bytes (BE u16) */
    const BYTE *compression_ptr;     /* compression_count bytes */
    const BYTE *extensions_ptr;      /* extensions_len bytes */
    DWORD       extensions_len;
} TlsClientHello;

typedef struct {
    WORD        legacy_version;
    WORD        cipher_suite;
    const BYTE *random_ptr;          /* 32 bytes */
    BYTE        session_id_len;
    BYTE        compression_method;
    BYTE        has_extensions;
    BYTE        is_hrr;
    const BYTE *session_id_ptr;      /* session_id_len bytes */
    const BYTE *extensions_ptr;      /* extensions_len bytes */
    DWORD       extensions_len;
} TlsServerHello;

typedef struct {
    const BYTE *data;
    DWORD       len;
    DWORD       pos;
} TlsExtWalker;

typedef struct {
    WORD        ext_type;
    WORD        ext_len;
    const BYTE *ext_data;
} TlsExtEntry;

typedef struct {
    WORD        group;
    WORD        key_len;
    const BYTE *key_data;
} TlsKeyShareEntry;

typedef struct {
    WORD        id;
    WORD        is_tls13;
    BYTE        is_aead;
    BYTE        key_len;
    BYTE        iv_len;
    BYTE        tag_len;
    BYTE        hash_alg;
    BYTE        hash_len;
    BYTE        cipher_mode;
    BYTE        kx_type;
    const char *name;
} TlsCipherInfo;

/* ---- Cipher suite table ---- */

static const TlsCipherInfo g_cipher_suites[] = {
    /* TLS 1.3 (RFC 8446 Appendix B.4) */
    { 0x1301u, 1u, 1u, 16u, 12u, 16u, TLS_HASH_SHA256, 32u, TLS_CIPHER_AES_128_GCM,       TLS_KX_ANY_TLS13,   "TLS_AES_128_GCM_SHA256" },
    { 0x1302u, 1u, 1u, 32u, 12u, 16u, TLS_HASH_SHA384, 48u, TLS_CIPHER_AES_256_GCM,       TLS_KX_ANY_TLS13,   "TLS_AES_256_GCM_SHA384" },
    { 0x1303u, 1u, 1u, 32u, 12u, 16u, TLS_HASH_SHA256, 32u, TLS_CIPHER_CHACHA20_POLY1305, TLS_KX_ANY_TLS13,   "TLS_CHACHA20_POLY1305_SHA256" },
    { 0x1304u, 1u, 1u, 16u, 12u, 16u, TLS_HASH_SHA256, 32u, TLS_CIPHER_AES_128_CCM,       TLS_KX_ANY_TLS13,   "TLS_AES_128_CCM_SHA256" },
    { 0x1305u, 1u, 1u, 16u, 12u,  8u, TLS_HASH_SHA256, 32u, TLS_CIPHER_AES_128_CCM_8,     TLS_KX_ANY_TLS13,   "TLS_AES_128_CCM_8_SHA256" },

    /* TLS 1.2 ECDHE AEAD (RFC 5289 / RFC 7905) */
    { 0xC02Bu, 0u, 1u, 16u,  4u, 16u, TLS_HASH_SHA256, 32u, TLS_CIPHER_AES_128_GCM,       TLS_KX_ECDHE_ECDSA, "TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256" },
    { 0xC02Cu, 0u, 1u, 32u,  4u, 16u, TLS_HASH_SHA384, 48u, TLS_CIPHER_AES_256_GCM,       TLS_KX_ECDHE_ECDSA, "TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384" },
    { 0xC02Fu, 0u, 1u, 16u,  4u, 16u, TLS_HASH_SHA256, 32u, TLS_CIPHER_AES_128_GCM,       TLS_KX_ECDHE_RSA,   "TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256" },
    { 0xC030u, 0u, 1u, 32u,  4u, 16u, TLS_HASH_SHA384, 48u, TLS_CIPHER_AES_256_GCM,       TLS_KX_ECDHE_RSA,   "TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384" },
    { 0xCCA8u, 0u, 1u, 32u, 12u, 16u, TLS_HASH_SHA256, 32u, TLS_CIPHER_CHACHA20_POLY1305, TLS_KX_ECDHE_RSA,   "TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256" },
    { 0xCCA9u, 0u, 1u, 32u, 12u, 16u, TLS_HASH_SHA256, 32u, TLS_CIPHER_CHACHA20_POLY1305, TLS_KX_ECDHE_ECDSA, "TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256" },

    /* TLS 1.2 DHE AEAD (RFC 5288 / RFC 7905) */
    { 0x009Eu, 0u, 1u, 16u,  4u, 16u, TLS_HASH_SHA256, 32u, TLS_CIPHER_AES_128_GCM,       TLS_KX_DHE_RSA,     "TLS_DHE_RSA_WITH_AES_128_GCM_SHA256" },
    { 0x009Fu, 0u, 1u, 32u,  4u, 16u, TLS_HASH_SHA384, 48u, TLS_CIPHER_AES_256_GCM,       TLS_KX_DHE_RSA,     "TLS_DHE_RSA_WITH_AES_256_GCM_SHA384" },
    { 0xCCAAu, 0u, 1u, 32u, 12u, 16u, TLS_HASH_SHA256, 32u, TLS_CIPHER_CHACHA20_POLY1305, TLS_KX_DHE_RSA,     "TLS_DHE_RSA_WITH_CHACHA20_POLY1305_SHA256" },

    /* TLS 1.2 RSA AEAD (RFC 5288) */
    { 0x009Cu, 0u, 1u, 16u,  4u, 16u, TLS_HASH_SHA256, 32u, TLS_CIPHER_AES_128_GCM,       TLS_KX_RSA,         "TLS_RSA_WITH_AES_128_GCM_SHA256" },
    { 0x009Du, 0u, 1u, 32u,  4u, 16u, TLS_HASH_SHA384, 48u, TLS_CIPHER_AES_256_GCM,       TLS_KX_RSA,         "TLS_RSA_WITH_AES_256_GCM_SHA384" },

    /* TLS 1.2 ECDHE CBC */
    { 0xC009u, 0u, 0u, 16u, 16u, 20u, TLS_HASH_SHA1,   20u, TLS_CIPHER_AES_128_CBC,       TLS_KX_ECDHE_ECDSA, "TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA" },
    { 0xC00Au, 0u, 0u, 32u, 16u, 20u, TLS_HASH_SHA1,   20u, TLS_CIPHER_AES_256_CBC,       TLS_KX_ECDHE_ECDSA, "TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA" },
    { 0xC013u, 0u, 0u, 16u, 16u, 20u, TLS_HASH_SHA1,   20u, TLS_CIPHER_AES_128_CBC,       TLS_KX_ECDHE_RSA,   "TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA" },
    { 0xC014u, 0u, 0u, 32u, 16u, 20u, TLS_HASH_SHA1,   20u, TLS_CIPHER_AES_256_CBC,       TLS_KX_ECDHE_RSA,   "TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA" },
    { 0xC023u, 0u, 0u, 16u, 16u, 32u, TLS_HASH_SHA256, 32u, TLS_CIPHER_AES_128_CBC,       TLS_KX_ECDHE_ECDSA, "TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA256" },
    { 0xC024u, 0u, 0u, 32u, 16u, 48u, TLS_HASH_SHA384, 48u, TLS_CIPHER_AES_256_CBC,       TLS_KX_ECDHE_ECDSA, "TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA384" },
    { 0xC027u, 0u, 0u, 16u, 16u, 32u, TLS_HASH_SHA256, 32u, TLS_CIPHER_AES_128_CBC,       TLS_KX_ECDHE_RSA,   "TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA256" },
    { 0xC028u, 0u, 0u, 32u, 16u, 48u, TLS_HASH_SHA384, 48u, TLS_CIPHER_AES_256_CBC,       TLS_KX_ECDHE_RSA,   "TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA384" },

    /* TLS 1.2 RSA CBC */
    { 0x002Fu, 0u, 0u, 16u, 16u, 20u, TLS_HASH_SHA1,   20u, TLS_CIPHER_AES_128_CBC,       TLS_KX_RSA,         "TLS_RSA_WITH_AES_128_CBC_SHA" },
    { 0x0035u, 0u, 0u, 32u, 16u, 20u, TLS_HASH_SHA1,   20u, TLS_CIPHER_AES_256_CBC,       TLS_KX_RSA,         "TLS_RSA_WITH_AES_256_CBC_SHA" },
    { 0x003Cu, 0u, 0u, 16u, 16u, 32u, TLS_HASH_SHA256, 32u, TLS_CIPHER_AES_128_CBC,       TLS_KX_RSA,         "TLS_RSA_WITH_AES_128_CBC_SHA256" },
    { 0x003Du, 0u, 0u, 32u, 16u, 32u, TLS_HASH_SHA256, 32u, TLS_CIPHER_AES_256_CBC,       TLS_KX_RSA,         "TLS_RSA_WITH_AES_256_CBC_SHA256" },

    /* Signaling cipher suite values */
    { 0x00FFu, 0u, 0u,  0u,  0u,  0u, TLS_HASH_NONE,    0u, TLS_CIPHER_NONE,              TLS_KX_NONE,        "TLS_EMPTY_RENEGOTIATION_INFO_SCSV" },
    { 0x5600u, 0u, 0u,  0u,  0u,  0u, TLS_HASH_NONE,    0u, TLS_CIPHER_NONE,              TLS_KX_NONE,        "TLS_FALLBACK_SCSV" }
};

#define TLS_CIPHER_SUITE_COUNT (sizeof(g_cipher_suites) / sizeof(g_cipher_suites[0]))

/* ---- Memory and endian helpers (zero libc imports) ---- */

INTERNAL void tls_copy(BYTE *dst, const BYTE *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < n; i++) {
        d[i] = src[i];
    }
}

INTERNAL void tls_move(BYTE *dst, const BYTE *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    if (dst == src || n == 0u) {
        return;
    }
    if (dst < src) {
        for (i = 0u; i < n; i++) {
            d[i] = src[i];
        }
    } else {
        i = n;
        while (i > 0u) {
            i--;
            d[i] = src[i];
        }
    }
}

INTERNAL void tls_zero(BYTE *dst, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < n; i++) {
        d[i] = 0u;
    }
}

INTERNAL int tls_eq(const BYTE *a, const BYTE *b, DWORD n) {
    BYTE diff = 0u;
    DWORD i;
    for (i = 0u; i < n; i++) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return diff == 0u ? 1 : 0;
}

INTERNAL WORD load_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL void store_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD load_be24(const BYTE *p) {
    return ((DWORD)p[0] << 16) | ((DWORD)p[1] << 8) | (DWORD)p[2];
}

INTERNAL void store_be24(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 16) & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)(v & 0xFFu);
}

/* ---- Module info & scratch buffer exports ---- */

WASM_EXPORT DWORD tls_abi_version(void) {
    return TLS_ABI_VERSION;
}

WASM_EXPORT BYTE *tls_in_buf_ptr(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD tls_in_buf_size(void) {
    return TLS_IN_BUF_CAP;
}

WASM_EXPORT BYTE *tls_out_buf_ptr(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD tls_out_buf_size(void) {
    return TLS_OUT_BUF_CAP;
}

WASM_EXPORT BYTE *tls_scratch_ptr(void) {
    return g_scratch_buf;
}

WASM_EXPORT DWORD tls_scratch_size(void) {
    return TLS_SCRATCH_CAP;
}

WASM_EXPORT BYTE *tls_aux_buf_ptr(void) {
    return g_aux_buf;
}

WASM_EXPORT DWORD tls_aux_buf_size(void) {
    return TLS_AUX_BUF_CAP;
}

/* ---- ContentType and version helpers ---- */

WASM_EXPORT LONG tls_content_type_valid(BYTE ct) {
    switch (ct) {
        case TLS_CT_CHANGE_CIPHER_SPEC:
        case TLS_CT_ALERT:
        case TLS_CT_HANDSHAKE:
        case TLS_CT_APPLICATION_DATA:
            return 1;
        default:
            return 0;
    }
}

WASM_EXPORT const char *tls_content_type_name(BYTE ct) {
    switch (ct) {
        case TLS_CT_CHANGE_CIPHER_SPEC: return "change_cipher_spec";
        case TLS_CT_ALERT:              return "alert";
        case TLS_CT_HANDSHAKE:          return "handshake";
        case TLS_CT_APPLICATION_DATA:   return "application_data";
        default:                        return "unknown";
    }
}

WASM_EXPORT LONG tls_version_valid(WORD ver) {
    switch (ver) {
        case TLS_VERSION_SSL30:
        case TLS_VERSION_10:
        case TLS_VERSION_11:
        case TLS_VERSION_12:
        case TLS_VERSION_13:
            return 1;
        default:
            return 0;
    }
}

WASM_EXPORT const char *tls_version_name(WORD ver) {
    switch (ver) {
        case TLS_VERSION_SSL30: return "SSL 3.0";
        case TLS_VERSION_10:    return "TLS 1.0";
        case TLS_VERSION_11:    return "TLS 1.1";
        case TLS_VERSION_12:    return "TLS 1.2";
        case TLS_VERSION_13:    return "TLS 1.3";
        default:                return "unknown";
    }
}

/* ---- 5-byte TLS record header encode / decode ---- */

WASM_EXPORT LONG tls_record_encode_header(
    BYTE *out,
    DWORD out_cap,
    BYTE content_type,
    WORD legacy_version,
    DWORD length
) {
    if (out == NULL) {
        return TLS_ERR_INVALID;
    }
    if (out_cap < TLS_RECORD_HEADER_LEN) {
        return TLS_ERR_BUFFER_SMALL;
    }
    if (!tls_content_type_valid(content_type)) {
        return TLS_ERR_BAD_CONTENT_TYPE;
    }
    if (!tls_version_valid(legacy_version)) {
        return TLS_ERR_BAD_VERSION;
    }
    if (length > TLS_MAX_CIPHERTEXT_LEN) {
        return TLS_ERR_RECORD_OVERFLOW;
    }
    out[0] = content_type;
    store_be16(out + 1, legacy_version);
    store_be16(out + 3, (WORD)length);
    return (LONG)TLS_RECORD_HEADER_LEN;
}

WASM_EXPORT LONG tls_record_decode_header(
    const BYTE *in,
    DWORD in_len,
    TlsRecordHeader *out_hdr
) {
    BYTE ct;
    WORD ver;
    WORD rlen;
    if (in == NULL || out_hdr == NULL) {
        return TLS_ERR_INVALID;
    }
    if (in_len < TLS_RECORD_HEADER_LEN) {
        return TLS_ERR_TRUNCATED;
    }
    ct = in[0];
    ver = load_be16(in + 1);
    rlen = load_be16(in + 3);
    if (!tls_content_type_valid(ct)) {
        return TLS_ERR_BAD_CONTENT_TYPE;
    }
    if (rlen > TLS_MAX_CIPHERTEXT_LEN) {
        return TLS_ERR_RECORD_OVERFLOW;
    }
    out_hdr->content_type = ct;
    out_hdr->reserved = 0u;
    out_hdr->version = ver;
    out_hdr->length = rlen;
    return (LONG)TLS_RECORD_HEADER_LEN;
}

WASM_EXPORT LONG tls_record_encode(
    BYTE *out,
    DWORD out_cap,
    BYTE content_type,
    WORD legacy_version,
    const BYTE *payload,
    DWORD payload_len
) {
    DWORD total;
    LONG rc;
    if (out == NULL || (payload_len > 0u && payload == NULL)) {
        return TLS_ERR_INVALID;
    }
    if (payload_len > TLS_MAX_CIPHERTEXT_LEN) {
        return TLS_ERR_RECORD_OVERFLOW;
    }
    total = TLS_RECORD_HEADER_LEN + payload_len;
    if (out_cap < total) {
        return TLS_ERR_BUFFER_SMALL;
    }
    rc = tls_record_encode_header(out, out_cap, content_type, legacy_version, payload_len);
    if (rc < 0) {
        return rc;
    }
    if (payload_len > 0u) {
        tls_move(out + TLS_RECORD_HEADER_LEN, payload, payload_len);
    }
    return (LONG)total;
}

WASM_EXPORT LONG tls_record_decode(
    const BYTE *in,
    DWORD in_len,
    TlsRecordHeader *out_hdr,
    BYTE *out_payload,
    DWORD out_cap
) {
    LONG rc;
    if (in == NULL || out_hdr == NULL) {
        return TLS_ERR_INVALID;
    }
    rc = tls_record_decode_header(in, in_len, out_hdr);
    if (rc < 0) {
        return rc;
    }
    if (in_len < TLS_RECORD_HEADER_LEN + (DWORD)out_hdr->length) {
        return TLS_ERR_TRUNCATED;
    }
    if (out_payload != NULL) {
        if (out_cap < (DWORD)out_hdr->length) {
            return TLS_ERR_BUFFER_SMALL;
        }
        if (out_hdr->length > 0u) {
            tls_move(out_payload, in + TLS_RECORD_HEADER_LEN, (DWORD)out_hdr->length);
        }
    }
    return (LONG)(TLS_RECORD_HEADER_LEN + (DWORD)out_hdr->length);
}

/* ---- 4-byte Handshake header encode / decode ---- */

WASM_EXPORT const char *tls_handshake_type_name(BYTE msg_type) {
    switch (msg_type) {
        case TLS_HT_HELLO_REQUEST:        return "hello_request";
        case TLS_HT_CLIENT_HELLO:         return "client_hello";
        case TLS_HT_SERVER_HELLO:         return "server_hello";
        case TLS_HT_NEW_SESSION_TICKET:   return "new_session_ticket";
        case TLS_HT_END_OF_EARLY_DATA:    return "end_of_early_data";
        case TLS_HT_ENCRYPTED_EXTENSIONS: return "encrypted_extensions";
        case TLS_HT_CERTIFICATE:          return "certificate";
        case TLS_HT_SERVER_KEY_EXCHANGE:  return "server_key_exchange";
        case TLS_HT_CERTIFICATE_REQUEST:  return "certificate_request";
        case TLS_HT_SERVER_HELLO_DONE:    return "server_hello_done";
        case TLS_HT_CERTIFICATE_VERIFY:   return "certificate_verify";
        case TLS_HT_CLIENT_KEY_EXCHANGE:  return "client_key_exchange";
        case TLS_HT_FINISHED:             return "finished";
        case TLS_HT_KEY_UPDATE:           return "key_update";
        case TLS_HT_MESSAGE_HASH:         return "message_hash";
        default:                          return "unknown";
    }
}

WASM_EXPORT LONG tls_handshake_encode_header(
    BYTE *out,
    DWORD out_cap,
    BYTE msg_type,
    DWORD body_len
) {
    if (out == NULL) {
        return TLS_ERR_INVALID;
    }
    if (out_cap < TLS_HANDSHAKE_HEADER_LEN) {
        return TLS_ERR_BUFFER_SMALL;
    }
    if (body_len > TLS_MAX_HANDSHAKE_LEN) {
        return TLS_ERR_BAD_LENGTH;
    }
    out[0] = msg_type;
    store_be24(out + 1, body_len);
    return (LONG)TLS_HANDSHAKE_HEADER_LEN;
}

WASM_EXPORT LONG tls_handshake_decode_header(
    const BYTE *in,
    DWORD in_len,
    TlsHandshakeHeader *out_hdr
) {
    if (in == NULL || out_hdr == NULL) {
        return TLS_ERR_INVALID;
    }
    if (in_len < TLS_HANDSHAKE_HEADER_LEN) {
        return TLS_ERR_TRUNCATED;
    }
    out_hdr->msg_type = in[0];
    out_hdr->pad0 = 0u;
    out_hdr->pad1 = 0u;
    out_hdr->pad2 = 0u;
    out_hdr->length = load_be24(in + 1);
    return (LONG)TLS_HANDSHAKE_HEADER_LEN;
}

WASM_EXPORT LONG tls_handshake_encode(
    BYTE *out,
    DWORD out_cap,
    BYTE msg_type,
    const BYTE *body,
    DWORD body_len
) {
    DWORD total;
    LONG rc;
    if (out == NULL || (body_len > 0u && body == NULL)) {
        return TLS_ERR_INVALID;
    }
    if (body_len > TLS_MAX_HANDSHAKE_LEN) {
        return TLS_ERR_BAD_LENGTH;
    }
    total = TLS_HANDSHAKE_HEADER_LEN + body_len;
    if (out_cap < total) {
        return TLS_ERR_BUFFER_SMALL;
    }
    rc = tls_handshake_encode_header(out, out_cap, msg_type, body_len);
    if (rc < 0) {
        return rc;
    }
    if (body_len > 0u) {
        tls_move(out + TLS_HANDSHAKE_HEADER_LEN, body, body_len);
    }
    return (LONG)total;
}

WASM_EXPORT LONG tls_handshake_decode(
    const BYTE *in,
    DWORD in_len,
    TlsHandshakeHeader *out_hdr,
    BYTE *out_body,
    DWORD out_cap
) {
    LONG rc;
    if (in == NULL || out_hdr == NULL) {
        return TLS_ERR_INVALID;
    }
    rc = tls_handshake_decode_header(in, in_len, out_hdr);
    if (rc < 0) {
        return rc;
    }
    if (in_len - TLS_HANDSHAKE_HEADER_LEN < out_hdr->length) {
        return TLS_ERR_TRUNCATED;
    }
    if (out_body != NULL) {
        if (out_cap < out_hdr->length) {
            return TLS_ERR_BUFFER_SMALL;
        }
        if (out_hdr->length > 0u) {
            tls_move(out_body, in + TLS_HANDSHAKE_HEADER_LEN, out_hdr->length);
        }
    }
    return (LONG)(TLS_HANDSHAKE_HEADER_LEN + out_hdr->length);
}

/* ---- Extension TLV walker and builder ---- */

WASM_EXPORT LONG tls_ext_walk_init(
    TlsExtWalker *walker,
    const BYTE *exts,
    DWORD exts_len
) {
    if (walker == NULL || (exts_len > 0u && exts == NULL)) {
        return TLS_ERR_INVALID;
    }
    walker->data = exts;
    walker->len = exts_len;
    walker->pos = 0u;
    return TLS_OK;
}

/*
 * Returns:
 *   1 if an extension was read into out_entry,
 *   0 when at exact end of extension block,
 *   negative TLS_ERR_* on truncation or malformed entry.
 */
WASM_EXPORT LONG tls_ext_walk_next(
    TlsExtWalker *walker,
    TlsExtEntry *out_entry
) {
    DWORD rem;
    WORD etype;
    WORD elen;
    if (walker == NULL || out_entry == NULL) {
        return TLS_ERR_INVALID;
    }
    if (walker->pos == walker->len) {
        return 0;
    }
    rem = walker->len - walker->pos;
    if (rem < 4u) {
        return TLS_ERR_TRUNCATED;
    }
    etype = load_be16(walker->data + walker->pos);
    elen = load_be16(walker->data + walker->pos + 2u);
    if ((DWORD)elen > rem - 4u) {
        return TLS_ERR_TRUNCATED;
    }
    out_entry->ext_type = etype;
    out_entry->ext_len = elen;
    out_entry->ext_data = walker->data + walker->pos + 4u;
    walker->pos += 4u + (DWORD)elen;
    return 1;
}

WASM_EXPORT LONG tls_ext_find(
    const BYTE *exts,
    DWORD exts_len,
    WORD target_type,
    TlsExtEntry *out_entry
) {
    TlsExtWalker w;
    TlsExtEntry e;
    LONG rc;
    if (out_entry == NULL) {
        return TLS_ERR_INVALID;
    }
    rc = tls_ext_walk_init(&w, exts, exts_len);
    if (rc < 0) {
        return rc;
    }
    for (;;) {
        rc = tls_ext_walk_next(&w, &e);
        if (rc < 0) {
            return rc;
        }
        if (rc == 0) {
            return TLS_ERR_NOT_FOUND;
        }
        if (e.ext_type == target_type) {
            *out_entry = e;
            return TLS_OK;
        }
    }
}

WASM_EXPORT LONG tls_ext_append(
    BYTE *out,
    DWORD out_cap,
    DWORD pos,
    WORD ext_type,
    const BYTE *data,
    DWORD data_len
) {
    if (out == NULL || (data_len > 0u && data == NULL)) {
        return TLS_ERR_INVALID;
    }
    if (data_len > 0xFFFFu) {
        return TLS_ERR_BAD_LENGTH;
    }
    if (pos > out_cap || out_cap - pos < 4u + data_len) {
        return TLS_ERR_BUFFER_SMALL;
    }
    store_be16(out + pos, ext_type);
    store_be16(out + pos + 2u, (WORD)data_len);
    if (data_len > 0u) {
        tls_move(out + pos + 4u, data, data_len);
    }
    return (LONG)(pos + 4u + data_len);
}

WASM_EXPORT const char *tls_ext_name(WORD ext_type) {
    switch (ext_type) {
        case TLS_EXT_SERVER_NAME:          return "server_name";
        case TLS_EXT_MAX_FRAGMENT_LENGTH:  return "max_fragment_length";
        case TLS_EXT_STATUS_REQUEST:       return "status_request";
        case TLS_EXT_SUPPORTED_GROUPS:     return "supported_groups";
        case TLS_EXT_EC_POINT_FORMATS:     return "ec_point_formats";
        case TLS_EXT_SIGNATURE_ALGORITHMS: return "signature_algorithms";
        case TLS_EXT_USE_SRTP:             return "use_srtp";
        case TLS_EXT_HEARTBEAT:            return "heartbeat";
        case TLS_EXT_ALPN:                 return "application_layer_protocol_negotiation";
        case TLS_EXT_SIGNED_CERT_TS:       return "signed_certificate_timestamp";
        case TLS_EXT_PADDING:              return "padding";
        case TLS_EXT_EXTENDED_MASTER_SEC:  return "extended_master_secret";
        case TLS_EXT_SESSION_TICKET:       return "session_ticket";
        case TLS_EXT_PRE_SHARED_KEY:       return "pre_shared_key";
        case TLS_EXT_EARLY_DATA:           return "early_data";
        case TLS_EXT_SUPPORTED_VERSIONS:   return "supported_versions";
        case TLS_EXT_COOKIE:               return "cookie";
        case TLS_EXT_PSK_KEY_EX_MODES:     return "psk_key_exchange_modes";
        case TLS_EXT_CERT_AUTHORITIES:     return "certificate_authorities";
        case TLS_EXT_OID_FILTERS:          return "oid_filters";
        case TLS_EXT_POST_HANDSHAKE_AUTH:  return "post_handshake_auth";
        case TLS_EXT_SIG_ALGS_CERT:        return "signature_algorithms_cert";
        case TLS_EXT_KEY_SHARE:            return "key_share";
        case TLS_EXT_RENEGOTIATION_INFO:   return "renegotiation_info";
        default:                           return "unknown";
    }
}

/* ---- Sentinel random checks (RFC 8446 Section 4.1.3) ---- */

WASM_EXPORT LONG tls_is_hello_retry_request(const BYTE *random32) {
    if (random32 == NULL) {
        return 0;
    }
    return tls_eq(random32, g_hrr_random, TLS_RANDOM_LEN);
}

WASM_EXPORT LONG tls_check_downgrade_sentinel(const BYTE *random32) {
    if (random32 == NULL) {
        return 0;
    }
    if (tls_eq(random32 + 24, g_downgrade_tls12, 8u)) {
        return (LONG)TLS_VERSION_12;
    }
    if (tls_eq(random32 + 24, g_downgrade_tls11, 8u)) {
        return (LONG)TLS_VERSION_11;
    }
    return 0;
}

/* ---- ClientHello parser / builder (RFC 5246 7.4.1.2 / RFC 8446 4.1.2) ---- */

WASM_EXPORT LONG tls_parse_client_hello(
    const BYTE *body,
    DWORD body_len,
    TlsClientHello *out
) {
    DWORD pos = 0u;
    BYTE sid_len;
    WORD cs_len;
    BYTE comp_len;
    WORD ext_total_len;
    TlsExtWalker w;
    TlsExtEntry e;
    LONG rc;

    if (body == NULL || out == NULL) {
        return TLS_ERR_INVALID;
    }
    tls_zero((BYTE *)out, (DWORD)sizeof(*out));

    /* legacy_version (2) + random (32) + session_id_len (1) */
    if (body_len < 35u) {
        return TLS_ERR_TRUNCATED;
    }
    out->legacy_version = load_be16(body + pos);
    pos += 2u;
    out->random_ptr = body + pos;
    pos += TLS_RANDOM_LEN;

    sid_len = body[pos++];
    if (sid_len > TLS_MAX_SESSION_ID_LEN) {
        return TLS_ERR_BAD_LENGTH;
    }
    if (body_len - pos < (DWORD)sid_len + 2u) {
        return TLS_ERR_TRUNCATED;
    }
    out->session_id_len = sid_len;
    out->session_id_ptr = (sid_len > 0u) ? (body + pos) : NULL;
    pos += (DWORD)sid_len;

    cs_len = load_be16(body + pos);
    pos += 2u;
    if (cs_len < 2u || (cs_len & 1u) != 0u) {
        return TLS_ERR_BAD_LIST;
    }
    if (body_len - pos < (DWORD)cs_len + 1u) {
        return TLS_ERR_TRUNCATED;
    }
    out->cipher_suites_count = (WORD)(cs_len / 2u);
    out->cipher_suites_ptr = body + pos;
    pos += (DWORD)cs_len;

    comp_len = body[pos++];
    if (comp_len < 1u) {
        return TLS_ERR_BAD_LIST;
    }
    if (body_len - pos < (DWORD)comp_len) {
        return TLS_ERR_TRUNCATED;
    }
    out->compression_count = comp_len;
    out->compression_ptr = body + pos;
    pos += (DWORD)comp_len;

    if (pos == body_len) {
        out->has_extensions = 0u;
        out->extensions_ptr = NULL;
        out->extensions_len = 0u;
        return TLS_OK;
    }
    if (body_len - pos < 2u) {
        return TLS_ERR_TRUNCATED;
    }
    ext_total_len = load_be16(body + pos);
    pos += 2u;
    if (body_len - pos != (DWORD)ext_total_len) {
        return (body_len - pos < (DWORD)ext_total_len) ? TLS_ERR_TRUNCATED : TLS_ERR_TRAILING_DATA;
    }

    /* Validate all extension TLV boundaries up front */
    rc = tls_ext_walk_init(&w, body + pos, (DWORD)ext_total_len);
    if (rc < 0) {
        return rc;
    }
    for (;;) {
        rc = tls_ext_walk_next(&w, &e);
        if (rc < 0) {
            return rc;
        }
        if (rc == 0) {
            break;
        }
    }

    out->has_extensions = 1u;
    out->extensions_ptr = body + pos;
    out->extensions_len = (DWORD)ext_total_len;
    return TLS_OK;
}

WASM_EXPORT LONG tls_build_client_hello(
    BYTE *out,
    DWORD out_cap,
    WORD legacy_version,
    const BYTE *random32,
    const BYTE *session_id,
    BYTE session_id_len,
    const BYTE *cipher_suites_be,
    WORD cipher_suites_count,
    const BYTE *compression_methods,
    BYTE compression_count,
    const BYTE *extensions,
    DWORD extensions_len,
    BYTE include_extensions_len
) {
    DWORD pos = 0u;
    DWORD cs_bytes;
    DWORD needed;

    if (out == NULL || random32 == NULL || cipher_suites_be == NULL || compression_methods == NULL) {
        return TLS_ERR_INVALID;
    }
    if (session_id_len > TLS_MAX_SESSION_ID_LEN) {
        return TLS_ERR_BAD_LENGTH;
    }
    if (session_id_len > 0u && session_id == NULL) {
        return TLS_ERR_INVALID;
    }
    if (cipher_suites_count == 0u || cipher_suites_count > 32767u) {
        return TLS_ERR_BAD_LIST;
    }
    if (compression_count == 0u) {
        return TLS_ERR_BAD_LIST;
    }
    if (extensions_len > 0xFFFFu) {
        return TLS_ERR_BAD_LENGTH;
    }
    if (extensions_len > 0u && extensions == NULL) {
        return TLS_ERR_INVALID;
    }

    cs_bytes = (DWORD)cipher_suites_count * 2u;
    needed = 2u + TLS_RANDOM_LEN + 1u + (DWORD)session_id_len + 2u + cs_bytes + 1u + (DWORD)compression_count;
    if (include_extensions_len || extensions_len > 0u) {
        needed += 2u + extensions_len;
    }
    if (out_cap < needed) {
        return TLS_ERR_BUFFER_SMALL;
    }

    store_be16(out + pos, legacy_version);
    pos += 2u;
    tls_move(out + pos, random32, TLS_RANDOM_LEN);
    pos += TLS_RANDOM_LEN;

    out[pos++] = session_id_len;
    if (session_id_len > 0u) {
        tls_move(out + pos, session_id, (DWORD)session_id_len);
        pos += (DWORD)session_id_len;
    }

    store_be16(out + pos, (WORD)cs_bytes);
    pos += 2u;
    tls_move(out + pos, cipher_suites_be, cs_bytes);
    pos += cs_bytes;

    out[pos++] = compression_count;
    tls_move(out + pos, compression_methods, (DWORD)compression_count);
    pos += (DWORD)compression_count;

    if (include_extensions_len || extensions_len > 0u) {
        store_be16(out + pos, (WORD)extensions_len);
        pos += 2u;
        if (extensions_len > 0u) {
            tls_move(out + pos, extensions, extensions_len);
            pos += extensions_len;
        }
    }
    return (LONG)pos;
}

/* ---- ServerHello parser / builder (RFC 5246 7.4.1.3 / RFC 8446 4.1.3) ---- */

WASM_EXPORT LONG tls_parse_server_hello(
    const BYTE *body,
    DWORD body_len,
    TlsServerHello *out
) {
    DWORD pos = 0u;
    BYTE sid_len;
    WORD ext_total_len;
    TlsExtWalker w;
    TlsExtEntry e;
    LONG rc;

    if (body == NULL || out == NULL) {
        return TLS_ERR_INVALID;
    }
    tls_zero((BYTE *)out, (DWORD)sizeof(*out));

    /* legacy_version (2) + random (32) + session_id_len (1) */
    if (body_len < 35u) {
        return TLS_ERR_TRUNCATED;
    }
    out->legacy_version = load_be16(body + pos);
    pos += 2u;
    out->random_ptr = body + pos;
    out->is_hrr = (BYTE)tls_is_hello_retry_request(out->random_ptr);
    pos += TLS_RANDOM_LEN;

    sid_len = body[pos++];
    if (sid_len > TLS_MAX_SESSION_ID_LEN) {
        return TLS_ERR_BAD_LENGTH;
    }
    /* session_id + cipher_suite (2) + compression_method (1) */
    if (body_len - pos < (DWORD)sid_len + 3u) {
        return TLS_ERR_TRUNCATED;
    }
    out->session_id_len = sid_len;
    out->session_id_ptr = (sid_len > 0u) ? (body + pos) : NULL;
    pos += (DWORD)sid_len;

    out->cipher_suite = load_be16(body + pos);
    pos += 2u;
    out->compression_method = body[pos++];

    if (pos == body_len) {
        out->has_extensions = 0u;
        out->extensions_ptr = NULL;
        out->extensions_len = 0u;
        return TLS_OK;
    }
    if (body_len - pos < 2u) {
        return TLS_ERR_TRUNCATED;
    }
    ext_total_len = load_be16(body + pos);
    pos += 2u;
    if (body_len - pos != (DWORD)ext_total_len) {
        return (body_len - pos < (DWORD)ext_total_len) ? TLS_ERR_TRUNCATED : TLS_ERR_TRAILING_DATA;
    }

    rc = tls_ext_walk_init(&w, body + pos, (DWORD)ext_total_len);
    if (rc < 0) {
        return rc;
    }
    for (;;) {
        rc = tls_ext_walk_next(&w, &e);
        if (rc < 0) {
            return rc;
        }
        if (rc == 0) {
            break;
        }
    }

    out->has_extensions = 1u;
    out->extensions_ptr = body + pos;
    out->extensions_len = (DWORD)ext_total_len;
    return TLS_OK;
}

WASM_EXPORT LONG tls_build_server_hello(
    BYTE *out,
    DWORD out_cap,
    WORD legacy_version,
    const BYTE *random32,
    const BYTE *session_id,
    BYTE session_id_len,
    WORD cipher_suite,
    BYTE compression_method,
    const BYTE *extensions,
    DWORD extensions_len,
    BYTE include_extensions_len
) {
    DWORD pos = 0u;
    DWORD needed;

    if (out == NULL || random32 == NULL) {
        return TLS_ERR_INVALID;
    }
    if (session_id_len > TLS_MAX_SESSION_ID_LEN) {
        return TLS_ERR_BAD_LENGTH;
    }
    if (session_id_len > 0u && session_id == NULL) {
        return TLS_ERR_INVALID;
    }
    if (extensions_len > 0xFFFFu) {
        return TLS_ERR_BAD_LENGTH;
    }
    if (extensions_len > 0u && extensions == NULL) {
        return TLS_ERR_INVALID;
    }

    needed = 2u + TLS_RANDOM_LEN + 1u + (DWORD)session_id_len + 2u + 1u;
    if (include_extensions_len || extensions_len > 0u) {
        needed += 2u + extensions_len;
    }
    if (out_cap < needed) {
        return TLS_ERR_BUFFER_SMALL;
    }

    store_be16(out + pos, legacy_version);
    pos += 2u;
    tls_move(out + pos, random32, TLS_RANDOM_LEN);
    pos += TLS_RANDOM_LEN;

    out[pos++] = session_id_len;
    if (session_id_len > 0u) {
        tls_move(out + pos, session_id, (DWORD)session_id_len);
        pos += (DWORD)session_id_len;
    }

    store_be16(out + pos, cipher_suite);
    pos += 2u;
    out[pos++] = compression_method;

    if (include_extensions_len || extensions_len > 0u) {
        store_be16(out + pos, (WORD)extensions_len);
        pos += 2u;
        if (extensions_len > 0u) {
            tls_move(out + pos, extensions, extensions_len);
            pos += extensions_len;
        }
    }
    return (LONG)pos;
}

/* ---- SNI (0x0000) parser / builder (RFC 6066 Section 3) ---- */

WASM_EXPORT LONG tls_parse_sni(
    const BYTE *ext_data,
    DWORD ext_len,
    BYTE *out_host,
    DWORD out_cap
) {
    WORD list_len;
    DWORD pos = 2u;
    DWORD end;
    LONG found = 0;
    LONG written = 0;

    if (ext_data == NULL) {
        return TLS_ERR_INVALID;
    }
    if (ext_len < 2u) {
        return TLS_ERR_TRUNCATED;
    }
    list_len = load_be16(ext_data);
    if (list_len == 0u || (DWORD)list_len != ext_len - 2u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    end = 2u + (DWORD)list_len;
    while (pos < end) {
        BYTE name_type;
        WORD name_len;
        if (end - pos < 3u) {
            return TLS_ERR_TRUNCATED;
        }
        name_type = ext_data[pos++];
        name_len = load_be16(ext_data + pos);
        pos += 2u;
        if (name_len == 0u) {
            return TLS_ERR_EMPTY_NAME;
        }
        if ((DWORD)name_len > end - pos) {
            return TLS_ERR_TRUNCATED;
        }
        if (name_type == TLS_SNI_HOST_NAME && !found) {
            found = 1;
            if (out_host != NULL) {
                if (out_cap < (DWORD)name_len) {
                    return TLS_ERR_BUFFER_SMALL;
                }
                tls_move(out_host, ext_data + pos, (DWORD)name_len);
            }
            written = (LONG)name_len;
        }
        pos += (DWORD)name_len;
    }
    return found ? written : TLS_ERR_NOT_FOUND;
}

WASM_EXPORT LONG tls_build_sni(
    BYTE *out,
    DWORD out_cap,
    const BYTE *host,
    DWORD host_len
) {
    DWORD needed;
    if (out == NULL || host == NULL) {
        return TLS_ERR_INVALID;
    }
    if (host_len == 0u || host_len > 65530u) {
        return TLS_ERR_BAD_LENGTH;
    }
    needed = 5u + host_len;
    if (out_cap < needed) {
        return TLS_ERR_BUFFER_SMALL;
    }
    store_be16(out, (WORD)(3u + host_len));
    out[2] = TLS_SNI_HOST_NAME;
    store_be16(out + 3, (WORD)host_len);
    tls_move(out + 5, host, host_len);
    return (LONG)needed;
}

/* ---- ALPN (0x0010) parser / builder (RFC 7301 Section 3.1) ---- */

WASM_EXPORT LONG tls_parse_alpn_count(
    const BYTE *ext_data,
    DWORD ext_len
) {
    WORD list_len;
    DWORD pos = 2u;
    DWORD end;
    LONG count = 0;

    if (ext_data == NULL) {
        return TLS_ERR_INVALID;
    }
    if (ext_len < 2u) {
        return TLS_ERR_TRUNCATED;
    }
    list_len = load_be16(ext_data);
    if (list_len == 0u || (DWORD)list_len != ext_len - 2u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    end = 2u + (DWORD)list_len;
    while (pos < end) {
        BYTE plen = ext_data[pos++];
        if (plen == 0u) {
            return TLS_ERR_EMPTY_NAME;
        }
        if ((DWORD)plen > end - pos) {
            return TLS_ERR_TRUNCATED;
        }
        pos += (DWORD)plen;
        count++;
    }
    return count;
}

WASM_EXPORT LONG tls_parse_alpn_get(
    const BYTE *ext_data,
    DWORD ext_len,
    DWORD index,
    BYTE *out_proto,
    DWORD out_cap
) {
    WORD list_len;
    DWORD pos = 2u;
    DWORD end;
    DWORD cur = 0u;

    if (ext_data == NULL) {
        return TLS_ERR_INVALID;
    }
    if (ext_len < 2u) {
        return TLS_ERR_TRUNCATED;
    }
    list_len = load_be16(ext_data);
    if (list_len == 0u || (DWORD)list_len != ext_len - 2u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    end = 2u + (DWORD)list_len;
    while (pos < end) {
        BYTE plen = ext_data[pos++];
        if (plen == 0u) {
            return TLS_ERR_EMPTY_NAME;
        }
        if ((DWORD)plen > end - pos) {
            return TLS_ERR_TRUNCATED;
        }
        if (cur == index) {
            if (out_proto != NULL) {
                if (out_cap < (DWORD)plen) {
                    return TLS_ERR_BUFFER_SMALL;
                }
                tls_move(out_proto, ext_data + pos, (DWORD)plen);
            }
            return (LONG)plen;
        }
        pos += (DWORD)plen;
        cur++;
    }
    return TLS_ERR_NOT_FOUND;
}

WASM_EXPORT LONG tls_build_alpn_single(
    BYTE *out,
    DWORD out_cap,
    const BYTE *proto,
    BYTE proto_len
) {
    DWORD needed;
    if (out == NULL || proto == NULL) {
        return TLS_ERR_INVALID;
    }
    if (proto_len == 0u) {
        return TLS_ERR_EMPTY_NAME;
    }
    needed = 3u + (DWORD)proto_len;
    if (out_cap < needed) {
        return TLS_ERR_BUFFER_SMALL;
    }
    store_be16(out, (WORD)(1u + (DWORD)proto_len));
    out[2] = proto_len;
    tls_move(out + 3, proto, (DWORD)proto_len);
    return (LONG)needed;
}

/* ---- supported_versions (0x002B) parser / builder (RFC 8446 4.2.1) ---- */

WASM_EXPORT LONG tls_parse_supported_versions_client(
    const BYTE *ext_data,
    DWORD ext_len,
    WORD *out_versions,
    DWORD max_versions
) {
    BYTE list_len;
    DWORD count;
    DWORD i;

    if (ext_data == NULL) {
        return TLS_ERR_INVALID;
    }
    if (ext_len < 1u) {
        return TLS_ERR_TRUNCATED;
    }
    list_len = ext_data[0];
    if (list_len < 2u || (list_len & 1u) != 0u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    if ((DWORD)list_len != ext_len - 1u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    count = (DWORD)list_len / 2u;
    if (out_versions != NULL) {
        DWORD limit = (count < max_versions) ? count : max_versions;
        for (i = 0u; i < limit; i++) {
            out_versions[i] = load_be16(ext_data + 1u + i * 2u);
        }
    }
    return (LONG)count;
}

WASM_EXPORT LONG tls_parse_supported_versions_server(
    const BYTE *ext_data,
    DWORD ext_len
) {
    if (ext_data == NULL) {
        return TLS_ERR_INVALID;
    }
    if (ext_len != 2u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    return (LONG)load_be16(ext_data);
}

WASM_EXPORT LONG tls_build_supported_versions_client(
    BYTE *out,
    DWORD out_cap,
    const WORD *versions,
    DWORD count
) {
    DWORD needed;
    DWORD i;
    if (out == NULL || versions == NULL) {
        return TLS_ERR_INVALID;
    }
    if (count == 0u || count > 127u) {
        return TLS_ERR_BAD_LIST;
    }
    needed = 1u + count * 2u;
    if (out_cap < needed) {
        return TLS_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)(count * 2u);
    for (i = 0u; i < count; i++) {
        store_be16(out + 1u + i * 2u, versions[i]);
    }
    return (LONG)needed;
}

WASM_EXPORT LONG tls_build_supported_versions_server(
    BYTE *out,
    DWORD out_cap,
    WORD selected_version
) {
    if (out == NULL) {
        return TLS_ERR_INVALID;
    }
    if (out_cap < 2u) {
        return TLS_ERR_BUFFER_SMALL;
    }
    store_be16(out, selected_version);
    return 2;
}

/* ---- signature_algorithms (0x000D) parser / builder (RFC 8446 4.2.3) ---- */

WASM_EXPORT LONG tls_parse_signature_algorithms(
    const BYTE *ext_data,
    DWORD ext_len,
    WORD *out_algs,
    DWORD max_algs
) {
    WORD list_len;
    DWORD count;
    DWORD i;

    if (ext_data == NULL) {
        return TLS_ERR_INVALID;
    }
    if (ext_len < 2u) {
        return TLS_ERR_TRUNCATED;
    }
    list_len = load_be16(ext_data);
    if (list_len < 2u || (list_len & 1u) != 0u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    if ((DWORD)list_len != ext_len - 2u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    count = (DWORD)list_len / 2u;
    if (out_algs != NULL) {
        DWORD limit = (count < max_algs) ? count : max_algs;
        for (i = 0u; i < limit; i++) {
            out_algs[i] = load_be16(ext_data + 2u + i * 2u);
        }
    }
    return (LONG)count;
}

WASM_EXPORT LONG tls_build_signature_algorithms(
    BYTE *out,
    DWORD out_cap,
    const WORD *algs,
    DWORD count
) {
    DWORD needed;
    DWORD i;
    if (out == NULL || algs == NULL) {
        return TLS_ERR_INVALID;
    }
    if (count == 0u || count > 32767u) {
        return TLS_ERR_BAD_LIST;
    }
    needed = 2u + count * 2u;
    if (out_cap < needed) {
        return TLS_ERR_BUFFER_SMALL;
    }
    store_be16(out, (WORD)(count * 2u));
    for (i = 0u; i < count; i++) {
        store_be16(out + 2u + i * 2u, algs[i]);
    }
    return (LONG)needed;
}

WASM_EXPORT const char *tls_sigalg_name(WORD scheme) {
    switch (scheme) {
        case 0x0401u: return "rsa_pkcs1_sha256";
        case 0x0501u: return "rsa_pkcs1_sha384";
        case 0x0601u: return "rsa_pkcs1_sha512";
        case 0x0403u: return "ecdsa_secp256r1_sha256";
        case 0x0503u: return "ecdsa_secp384r1_sha384";
        case 0x0603u: return "ecdsa_secp521r1_sha512";
        case 0x0804u: return "rsa_pss_rsae_sha256";
        case 0x0805u: return "rsa_pss_rsae_sha384";
        case 0x0806u: return "rsa_pss_rsae_sha512";
        case 0x0807u: return "ed25519";
        case 0x0808u: return "ed448";
        case 0x0809u: return "rsa_pss_pss_sha256";
        case 0x080Au: return "rsa_pss_pss_sha384";
        case 0x080Bu: return "rsa_pss_pss_sha512";
        default:      return "unknown";
    }
}

/* ---- key_share (0x0033) parser / builder (RFC 8446 4.2.8) ---- */

WASM_EXPORT const char *tls_named_group_name(WORD group) {
    switch (group) {
        case 0x0017u: return "secp256r1";
        case 0x0018u: return "secp384r1";
        case 0x0019u: return "secp521r1";
        case 0x001Du: return "x25519";
        case 0x001Eu: return "x448";
        case 0x0100u: return "ffdhe2048";
        case 0x0101u: return "ffdhe3072";
        case 0x0102u: return "ffdhe4096";
        case 0x0103u: return "ffdhe6144";
        case 0x0104u: return "ffdhe8192";
        default:      return "unknown";
    }
}

WASM_EXPORT LONG tls_parse_key_share_client_count(
    const BYTE *ext_data,
    DWORD ext_len
) {
    WORD shares_len;
    DWORD pos = 2u;
    DWORD end;
    LONG count = 0;

    if (ext_data == NULL) {
        return TLS_ERR_INVALID;
    }
    if (ext_len < 2u) {
        return TLS_ERR_TRUNCATED;
    }
    shares_len = load_be16(ext_data);
    if ((DWORD)shares_len != ext_len - 2u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    end = 2u + (DWORD)shares_len;
    while (pos < end) {
        WORD klen;
        if (end - pos < 4u) {
            return TLS_ERR_TRUNCATED;
        }
        klen = load_be16(ext_data + pos + 2u);
        pos += 4u;
        if (klen == 0u || (DWORD)klen > end - pos) {
            return TLS_ERR_BAD_EXTENSION;
        }
        pos += (DWORD)klen;
        count++;
    }
    return count;
}

WASM_EXPORT LONG tls_parse_key_share_client_get(
    const BYTE *ext_data,
    DWORD ext_len,
    DWORD index,
    TlsKeyShareEntry *out_entry
) {
    WORD shares_len;
    DWORD pos = 2u;
    DWORD end;
    DWORD cur = 0u;

    if (ext_data == NULL || out_entry == NULL) {
        return TLS_ERR_INVALID;
    }
    if (ext_len < 2u) {
        return TLS_ERR_TRUNCATED;
    }
    shares_len = load_be16(ext_data);
    if ((DWORD)shares_len != ext_len - 2u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    end = 2u + (DWORD)shares_len;
    while (pos < end) {
        WORD grp;
        WORD klen;
        if (end - pos < 4u) {
            return TLS_ERR_TRUNCATED;
        }
        grp = load_be16(ext_data + pos);
        klen = load_be16(ext_data + pos + 2u);
        pos += 4u;
        if (klen == 0u || (DWORD)klen > end - pos) {
            return TLS_ERR_BAD_EXTENSION;
        }
        if (cur == index) {
            out_entry->group = grp;
            out_entry->key_len = klen;
            out_entry->key_data = ext_data + pos;
            return TLS_OK;
        }
        pos += (DWORD)klen;
        cur++;
    }
    return TLS_ERR_NOT_FOUND;
}

WASM_EXPORT LONG tls_parse_key_share_server(
    const BYTE *ext_data,
    DWORD ext_len,
    TlsKeyShareEntry *out_entry
) {
    WORD grp;
    WORD klen;
    if (ext_data == NULL || out_entry == NULL) {
        return TLS_ERR_INVALID;
    }
    if (ext_len < 4u) {
        return TLS_ERR_TRUNCATED;
    }
    grp = load_be16(ext_data);
    klen = load_be16(ext_data + 2u);
    if (klen == 0u || (DWORD)klen != ext_len - 4u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    out_entry->group = grp;
    out_entry->key_len = klen;
    out_entry->key_data = ext_data + 4u;
    return TLS_OK;
}

WASM_EXPORT LONG tls_parse_key_share_hrr(
    const BYTE *ext_data,
    DWORD ext_len
) {
    if (ext_data == NULL) {
        return TLS_ERR_INVALID;
    }
    if (ext_len != 2u) {
        return TLS_ERR_BAD_EXTENSION;
    }
    return (LONG)load_be16(ext_data);
}

WASM_EXPORT LONG tls_build_key_share_server(
    BYTE *out,
    DWORD out_cap,
    WORD group,
    const BYTE *key_data,
    WORD key_len
) {
    DWORD needed;
    if (out == NULL || key_data == NULL) {
        return TLS_ERR_INVALID;
    }
    if (key_len == 0u) {
        return TLS_ERR_BAD_LENGTH;
    }
    needed = 4u + (DWORD)key_len;
    if (out_cap < needed) {
        return TLS_ERR_BUFFER_SMALL;
    }
    store_be16(out, group);
    store_be16(out + 2u, key_len);
    tls_move(out + 4u, key_data, (DWORD)key_len);
    return (LONG)needed;
}

WASM_EXPORT LONG tls_build_key_share_client_single(
    BYTE *out,
    DWORD out_cap,
    WORD group,
    const BYTE *key_data,
    WORD key_len
) {
    DWORD needed;
    if (out == NULL || key_data == NULL) {
        return TLS_ERR_INVALID;
    }
    if (key_len == 0u || key_len > 65531u) {
        return TLS_ERR_BAD_LENGTH;
    }
    needed = 6u + (DWORD)key_len;
    if (out_cap < needed) {
        return TLS_ERR_BUFFER_SMALL;
    }
    store_be16(out, (WORD)(4u + (DWORD)key_len));
    store_be16(out + 2u, group);
    store_be16(out + 4u, key_len);
    tls_move(out + 6u, key_data, (DWORD)key_len);
    return (LONG)needed;
}

/* ---- Cipher suite lookup ---- */

INTERNAL const TlsCipherInfo *tls_find_cipher(WORD id) {
    DWORD i;
    for (i = 0u; i < (DWORD)TLS_CIPHER_SUITE_COUNT; i++) {
        if (g_cipher_suites[i].id == id) {
            return &g_cipher_suites[i];
        }
    }
    return NULL;
}

WASM_EXPORT DWORD tls_cipher_suite_count(void) {
    return (DWORD)TLS_CIPHER_SUITE_COUNT;
}

WASM_EXPORT LONG tls_cipher_suite_id_at(DWORD index) {
    if (index >= (DWORD)TLS_CIPHER_SUITE_COUNT) {
        return TLS_ERR_NOT_FOUND;
    }
    return (LONG)g_cipher_suites[index].id;
}

WASM_EXPORT const char *tls_cipher_suite_name_at(DWORD index) {
    if (index >= (DWORD)TLS_CIPHER_SUITE_COUNT) {
        return "unknown";
    }
    return g_cipher_suites[index].name;
}

WASM_EXPORT const char *tls_cipher_suite_name(WORD id) {
    const TlsCipherInfo *ci = tls_find_cipher(id);
    return ci != NULL ? ci->name : "unknown";
}

WASM_EXPORT LONG tls_cipher_suite_info(WORD id, TlsCipherInfo *out) {
    const TlsCipherInfo *ci;
    if (out == NULL) {
        return TLS_ERR_INVALID;
    }
    ci = tls_find_cipher(id);
    if (ci == NULL) {
        return TLS_ERR_NOT_FOUND;
    }
    *out = *ci;
    return TLS_OK;
}

WASM_EXPORT LONG tls_cipher_suite_key_len(WORD id) {
    const TlsCipherInfo *ci = tls_find_cipher(id);
    return ci != NULL ? (LONG)ci->key_len : TLS_ERR_NOT_FOUND;
}

WASM_EXPORT LONG tls_cipher_suite_iv_len(WORD id) {
    const TlsCipherInfo *ci = tls_find_cipher(id);
    return ci != NULL ? (LONG)ci->iv_len : TLS_ERR_NOT_FOUND;
}

WASM_EXPORT LONG tls_cipher_suite_tag_len(WORD id) {
    const TlsCipherInfo *ci = tls_find_cipher(id);
    return ci != NULL ? (LONG)ci->tag_len : TLS_ERR_NOT_FOUND;
}

WASM_EXPORT LONG tls_cipher_suite_hash_len(WORD id) {
    const TlsCipherInfo *ci = tls_find_cipher(id);
    return ci != NULL ? (LONG)ci->hash_len : TLS_ERR_NOT_FOUND;
}

WASM_EXPORT LONG tls_cipher_suite_is_tls13(WORD id) {
    const TlsCipherInfo *ci = tls_find_cipher(id);
    return ci != NULL ? (LONG)ci->is_tls13 : 0;
}

WASM_EXPORT LONG tls_cipher_suite_is_aead(WORD id) {
    const TlsCipherInfo *ci = tls_find_cipher(id);
    return ci != NULL ? (LONG)ci->is_aead : 0;
}

/* ---- Alert encode / decode (RFC 8446 Section 6 / RFC 5246 7.2) ---- */

WASM_EXPORT LONG tls_alert_decode(
    const BYTE *in,
    DWORD in_len,
    TlsAlert *out_alert
) {
    BYTE level;
    if (in == NULL || out_alert == NULL) {
        return TLS_ERR_INVALID;
    }
    if (in_len < TLS_ALERT_LEN) {
        return TLS_ERR_TRUNCATED;
    }
    if (in_len != TLS_ALERT_LEN) {
        return TLS_ERR_BAD_ALERT;
    }
    level = in[0];
    if (level != TLS_ALERT_LEVEL_WARNING && level != TLS_ALERT_LEVEL_FATAL) {
        return TLS_ERR_BAD_ALERT;
    }
    out_alert->level = level;
    out_alert->description = in[1];
    return TLS_OK;
}

WASM_EXPORT LONG tls_alert_encode(
    BYTE *out,
    DWORD out_cap,
    BYTE level,
    BYTE description
) {
    if (out == NULL) {
        return TLS_ERR_INVALID;
    }
    if (out_cap < TLS_ALERT_LEN) {
        return TLS_ERR_BUFFER_SMALL;
    }
    if (level != TLS_ALERT_LEVEL_WARNING && level != TLS_ALERT_LEVEL_FATAL) {
        return TLS_ERR_BAD_ALERT;
    }
    out[0] = level;
    out[1] = description;
    return (LONG)TLS_ALERT_LEN;
}

WASM_EXPORT const char *tls_alert_level_name(BYTE level) {
    switch (level) {
        case TLS_ALERT_LEVEL_WARNING: return "warning";
        case TLS_ALERT_LEVEL_FATAL:   return "fatal";
        default:                      return "unknown";
    }
}

WASM_EXPORT const char *tls_alert_description_name(BYTE desc) {
    switch (desc) {
        case TLS_ALERT_CLOSE_NOTIFY:                   return "close_notify";
        case TLS_ALERT_UNEXPECTED_MESSAGE:             return "unexpected_message";
        case TLS_ALERT_BAD_RECORD_MAC:                 return "bad_record_mac";
        case TLS_ALERT_DECRYPTION_FAILED_RESERVED:     return "decryption_failed";
        case TLS_ALERT_RECORD_OVERFLOW:                return "record_overflow";
        case TLS_ALERT_DECOMPRESSION_FAILURE_RESERVED: return "decompression_failure";
        case TLS_ALERT_HANDSHAKE_FAILURE:              return "handshake_failure";
        case TLS_ALERT_NO_CERTIFICATE_RESERVED:        return "no_certificate";
        case TLS_ALERT_BAD_CERTIFICATE:                return "bad_certificate";
        case TLS_ALERT_UNSUPPORTED_CERTIFICATE:        return "unsupported_certificate";
        case TLS_ALERT_CERTIFICATE_REVOKED:            return "certificate_revoked";
        case TLS_ALERT_CERTIFICATE_EXPIRED:            return "certificate_expired";
        case TLS_ALERT_CERTIFICATE_UNKNOWN:            return "certificate_unknown";
        case TLS_ALERT_ILLEGAL_PARAMETER:              return "illegal_parameter";
        case TLS_ALERT_UNKNOWN_CA:                     return "unknown_ca";
        case TLS_ALERT_ACCESS_DENIED:                  return "access_denied";
        case TLS_ALERT_DECODE_ERROR:                   return "decode_error";
        case TLS_ALERT_DECRYPT_ERROR:                  return "decrypt_error";
        case TLS_ALERT_PROTOCOL_VERSION:               return "protocol_version";
        case TLS_ALERT_INSUFFICIENT_SECURITY:          return "insufficient_security";
        case TLS_ALERT_INTERNAL_ERROR:                 return "internal_error";
        case TLS_ALERT_INAPPROPRIATE_FALLBACK:         return "inappropriate_fallback";
        case TLS_ALERT_USER_CANCELED:                  return "user_canceled";
        case TLS_ALERT_NO_RENEGOTIATION:               return "no_renegotiation";
        case TLS_ALERT_MISSING_EXTENSION:              return "missing_extension";
        case TLS_ALERT_UNSUPPORTED_EXTENSION:          return "unsupported_extension";
        case TLS_ALERT_UNRECOGNIZED_NAME:              return "unrecognized_name";
        case TLS_ALERT_BAD_CERTIFICATE_STATUS_RESP:    return "bad_certificate_status_response";
        case TLS_ALERT_UNKNOWN_PSK_IDENTITY:           return "unknown_psk_identity";
        case TLS_ALERT_CERTIFICATE_REQUIRED:           return "certificate_required";
        case TLS_ALERT_NO_APPLICATION_PROTOCOL:        return "no_application_protocol";
        default:                                       return "unknown";
    }
}

/* ---- TLS 1.3 TLSInnerPlaintext wrap / pad-strip (RFC 8446 Section 5.4) ---- */

WASM_EXPORT LONG tls13_inner_wrap(
    BYTE *out,
    DWORD out_cap,
    const BYTE *content,
    DWORD content_len,
    BYTE content_type,
    DWORD pad_len
) {
    DWORD total;
    if (out == NULL || (content_len > 0u && content == NULL)) {
        return TLS_ERR_INVALID;
    }
    /* RFC 8446 Section 5.1/5.2: CCS is never encrypted as inner plaintext */
    if (content_type != TLS_CT_ALERT &&
        content_type != TLS_CT_HANDSHAKE &&
        content_type != TLS_CT_APPLICATION_DATA) {
        return TLS_ERR_BAD_CONTENT_TYPE;
    }
    if (content_len > TLS_MAX_PLAINTEXT_LEN) {
        return TLS_ERR_RECORD_OVERFLOW;
    }
    if (pad_len > TLS_MAX_CIPHERTEXT_LEN ||
        content_len + 1u + pad_len > TLS_MAX_CIPHERTEXT_LEN) {
        return TLS_ERR_RECORD_OVERFLOW;
    }
    total = content_len + 1u + pad_len;
    if (out_cap < total) {
        return TLS_ERR_BUFFER_SMALL;
    }
    if (content_len > 0u) {
        tls_move(out, content, content_len);
    }
    out[content_len] = content_type;
    if (pad_len > 0u) {
        tls_zero(out + content_len + 1u, pad_len);
    }
    return (LONG)total;
}

/*
 * Scans backward skipping trailing 0x00 padding bytes.
 * Returns stripped content length (>= 0) and writes inner content_type to
 * *out_content_type. Returns TLS_ERR_UNEXPECTED_MSG if all bytes are zero or
 * input is empty (RFC 8446 Section 5.4).
 */
WASM_EXPORT LONG tls13_inner_strip(
    const BYTE *inner,
    DWORD inner_len,
    BYTE *out_content_type,
    BYTE *out_content,
    DWORD out_cap
) {
    DWORD i;
    BYTE ct;
    if (inner == NULL || out_content_type == NULL) {
        return TLS_ERR_INVALID;
    }
    if (inner_len == 0u) {
        return TLS_ERR_UNEXPECTED_MSG;
    }
    if (inner_len > TLS_MAX_CIPHERTEXT_LEN) {
        return TLS_ERR_RECORD_OVERFLOW;
    }
    i = inner_len;
    while (i > 0u && inner[i - 1u] == 0u) {
        i--;
    }
    if (i == 0u) {
        return TLS_ERR_UNEXPECTED_MSG;
    }
    ct = inner[i - 1u];
    if (ct != TLS_CT_ALERT &&
        ct != TLS_CT_HANDSHAKE &&
        ct != TLS_CT_APPLICATION_DATA) {
        return TLS_ERR_BAD_CONTENT_TYPE;
    }
    i--; /* content length before ContentType byte */
    if (out_content != NULL) {
        if (out_cap < i) {
            return TLS_ERR_BUFFER_SMALL;
        }
        if (i > 0u) {
            tls_move(out_content, inner, i);
        }
    }
    *out_content_type = ct;
    return (LONG)i;
}
