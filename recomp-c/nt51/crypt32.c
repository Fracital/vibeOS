/*
 * NT 5.1 (Windows XP SP1) crypt32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/wincrypt.h:
 *       CRYPT_STRING_*, CERT_STORE_PROV_*, CERT_STORE_ADD_*, CERT_FIND_*,
 *       CERT_COMPARE_*, X509_ASN_ENCODING, CERT_CONTEXT, CERT_INFO,
 *       CRYPT_DATA_BLOB, CRYPT_BIT_BLOB, CRYPT_ALGORITHM_IDENTIFIER,
 *       CERT_PUBLIC_KEY_INFO
 *   - ds/security/cryptoapi/common/pkifmt/pkifmt.cpp:
 *       CryptBinaryToStringA, CryptStringToBinaryA, SizeBase64Header
 *   - ds/security/cryptoapi/common/pkifmt/base64.cpp:
 *       Base64EncodeA, Base64DecodeA (abEncode, abDecode, 64-char lines)
 *   - ds/security/cryptoapi/common/pkifmt/hex.cpp:
 *       HexEncode, HexDecode (_HexDecodeSimple skip chars)
 *   - ds/security/cryptoapi/pki/certstor/oidconv.cpp:
 *       OID dotted-string <-> DER encoding conventions
 *   - ds/security/cryptoapi/pki/certstor/certhlpr.cpp:
 *       CertCompareIntegerBlob, CertCompareCertificate,
 *       CertCompareCertificateName, CertComparePublicKeyInfo,
 *       CertVerifyTimeValidity
 *   - ds/security/cryptoapi/pki/certstor/newstor.cpp:
 *       CertOpenStore, CertCloseStore, CertAddEncodedCertificateToStore,
 *       CertEnumCertificatesInStore, CertFindCertificateInStore,
 *       CertDeleteCertificateFromStore, CertFreeCertificateContext,
 *       CertDuplicateCertificateContext
 *
 * Also includes X.690 ASN.1/DER TLV encode/decode/validate, minimal X.509 DER
 * certificate field extraction (serial, signature OID, issuer, validity,
 * subject, SubjectPublicKeyInfo), and RFC 3174 SHA-1 thumbprinting for
 * CERT_FIND_SHA1_HASH and store deduplication.
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t       BOOL;
typedef uint8_t       BYTE;
typedef char          CHAR;
typedef uint16_t      WORD;
typedef int32_t       INT;
typedef int32_t       LONG;
typedef uint32_t      DWORD;
typedef uint64_t      ULONGLONG;
typedef int64_t       LONGLONG;
typedef char *        LPSTR;
typedef const char *  LPCSTR;
typedef void *        HCERTSTORE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes ---- */

#define ERROR_SUCCESS            0U
#define ERROR_FILE_NOT_FOUND     2U
#define ERROR_OUTOFMEMORY        14U
#define ERROR_INVALID_PARAMETER  87U
#define ERROR_BUFFER_OVERFLOW    111U
#define ERROR_INVALID_DATA       13U
#define ERROR_MORE_DATA          234U
#define ERROR_NO_MORE_ITEMS      259U
#define ERROR_NOT_SUPPORTED      50U
#define CRYPT_E_EXISTS           0x80092005U
#define CRYPT_E_NOT_FOUND        0x80092004U
#define CRYPT_E_ASN1_BADTAG      0x8009310BU
#define CRYPT_E_ASN1_EOD         0x80093102U
#define CRYPT_E_ASN1_CORRUPT     0x80093103U

/* ---- Encoding types (public/sdk/inc/wincrypt.h) ---- */

#define X509_ASN_ENCODING        0x00000001U
#define PKCS_7_ASN_ENCODING      0x00010000U

/* ---- CRYPT_STRING_* flags (public/sdk/inc/wincrypt.h) ---- */

#define CRYPT_STRING_BASE64HEADER        0x00000000U
#define CRYPT_STRING_BASE64              0x00000001U
#define CRYPT_STRING_BINARY              0x00000002U
#define CRYPT_STRING_BASE64REQUESTHEADER 0x00000003U
#define CRYPT_STRING_HEX                 0x00000004U
#define CRYPT_STRING_HEXASCII            0x00000005U
#define CRYPT_STRING_BASE64_ANY          0x00000006U
#define CRYPT_STRING_HEX_ANY             0x00000008U
#define CRYPT_STRING_BASE64X509CRLHEADER 0x00000009U
#define CRYPT_STRING_HEXADDR             0x0000000AU
#define CRYPT_STRING_HEXASCIIADDR        0x0000000BU
#define CRYPT_STRING_NOCR                0x80000000U
#define CRYPT_STRING_NOCRLF              0x40000000U

/* ---- CERT_STORE_PROV_* constants (public/sdk/inc/wincrypt.h) ---- */

#define CERT_STORE_PROV_MEMORY           2U

/* ---- CERT_STORE_ADD_* dispositions (public/sdk/inc/wincrypt.h) ---- */

#define CERT_STORE_ADD_NEW                                 1U
#define CERT_STORE_ADD_USE_EXISTING                        2U
#define CERT_STORE_ADD_REPLACE_EXISTING                    3U
#define CERT_STORE_ADD_ALWAYS                              4U
#define CERT_STORE_ADD_REPLACE_EXISTING_INHERIT_PROPERTIES 5U
#define CERT_STORE_ADD_NEWER                               6U
#define CERT_STORE_ADD_NEWER_INHERIT_PROPERTIES            7U

/* ---- CERT_COMPARE_* / CERT_FIND_* constants (public/sdk/inc/wincrypt.h) ---- */

#define CERT_COMPARE_MASK            0xFFFFU
#define CERT_COMPARE_SHIFT           16U
#define CERT_COMPARE_ANY             0U
#define CERT_COMPARE_SHA1_HASH       1U
#define CERT_COMPARE_NAME            2U
#define CERT_COMPARE_ATTR            3U
#define CERT_COMPARE_MD5_HASH        4U
#define CERT_COMPARE_PROPERTY        5U
#define CERT_COMPARE_PUBLIC_KEY      6U
#define CERT_COMPARE_SUBJECT_CERT    11U
#define CERT_COMPARE_ISSUER_OF       12U
#define CERT_COMPARE_EXISTING        13U

#define CERT_INFO_VERSION_FLAG       1U
#define CERT_INFO_SERIAL_NUMBER_FLAG 2U
#define CERT_INFO_ISSUER_FLAG        4U
#define CERT_INFO_SUBJECT_FLAG       7U

#define CERT_FIND_ANY                (CERT_COMPARE_ANY << CERT_COMPARE_SHIFT)
#define CERT_FIND_SHA1_HASH          (CERT_COMPARE_SHA1_HASH << CERT_COMPARE_SHIFT)
#define CERT_FIND_HASH               CERT_FIND_SHA1_HASH
#define CERT_FIND_PUBLIC_KEY         (CERT_COMPARE_PUBLIC_KEY << CERT_COMPARE_SHIFT)
#define CERT_FIND_SUBJECT_NAME       ((CERT_COMPARE_NAME << CERT_COMPARE_SHIFT) | CERT_INFO_SUBJECT_FLAG)
#define CERT_FIND_ISSUER_NAME        ((CERT_COMPARE_NAME << CERT_COMPARE_SHIFT) | CERT_INFO_ISSUER_FLAG)
#define CERT_FIND_SUBJECT_CERT       (CERT_COMPARE_SUBJECT_CERT << CERT_COMPARE_SHIFT)
#define CERT_FIND_ISSUER_OF          (CERT_COMPARE_ISSUER_OF << CERT_COMPARE_SHIFT)
#define CERT_FIND_EXISTING           (CERT_COMPARE_EXISTING << CERT_COMPARE_SHIFT)

/* ---- ASN.1 universal tags ---- */

#define ASN1_TAG_BOOLEAN             0x01U
#define ASN1_TAG_INTEGER             0x02U
#define ASN1_TAG_BIT_STRING          0x03U
#define ASN1_TAG_OCTET_STRING        0x04U
#define ASN1_TAG_NULL                0x05U
#define ASN1_TAG_OID                 0x06U
#define ASN1_TAG_UTF8_STRING         0x0CU
#define ASN1_TAG_PRINTABLE_STRING    0x13U
#define ASN1_TAG_IA5_STRING          0x16U
#define ASN1_TAG_UTC_TIME            0x17U
#define ASN1_TAG_GENERALIZED_TIME    0x18U
#define ASN1_TAG_SEQUENCE            0x30U
#define ASN1_TAG_SET                 0x31U
#define ASN1_TAG_CTX_0               0xA0U

/* ---- Structures (32-bit wasm layout matching Win32) ---- */

typedef struct {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} FILETIME;

typedef struct {
    DWORD cbData;
    BYTE *pbData;
} CRYPT_DATA_BLOB;

typedef CRYPT_DATA_BLOB CRYPT_INTEGER_BLOB;
typedef CRYPT_DATA_BLOB CERT_NAME_BLOB;
typedef CRYPT_DATA_BLOB CRYPT_HASH_BLOB;
typedef CRYPT_DATA_BLOB CRYPT_OBJID_BLOB;

typedef struct {
    DWORD cbData;
    BYTE *pbData;
    DWORD cUnusedBits;
} CRYPT_BIT_BLOB;

typedef struct {
    LPCSTR           pszObjId;
    CRYPT_OBJID_BLOB Parameters;
} CRYPT_ALGORITHM_IDENTIFIER;

typedef struct {
    CRYPT_ALGORITHM_IDENTIFIER Algorithm;
    CRYPT_BIT_BLOB             PublicKey;
} CERT_PUBLIC_KEY_INFO;

typedef struct {
    DWORD                      dwVersion;
    CRYPT_INTEGER_BLOB         SerialNumber;
    CRYPT_ALGORITHM_IDENTIFIER SignatureAlgorithm;
    CERT_NAME_BLOB             Issuer;
    FILETIME                   NotBefore;
    FILETIME                   NotAfter;
    CERT_NAME_BLOB             Subject;
    CERT_PUBLIC_KEY_INFO       SubjectPublicKeyInfo;
} CERT_INFO;

typedef struct {
    DWORD      dwCertEncodingType;
    BYTE      *pbCertEncoded;
    DWORD      cbCertEncoded;
    CERT_INFO *pCertInfo;
    HCERTSTORE hCertStore;
} CERT_CONTEXT;

/* ---- Static pools (zero-initialized in .bss) ---- */

#define CRYPT32_SCRATCH_SIZE     (32U * 1024U)
#define CRYPT32_MAX_STORES       8U
#define CRYPT32_MAX_CERTS        64U
#define CRYPT32_MAX_CERT_BYTES   4096U
#define CRYPT32_MAX_OID_STR      128U
#define CRYPT32_MAX_SERIAL_BYTES 64U
#define CRYPT32_MAX_PARAM_BYTES  64U
#define CRYPT32_MAX_ASN1_DEPTH   32U

typedef struct {
    BOOL         in_use;
    DWORD        store_index;
    DWORD        ref_count;
    BOOL         deleted;
    BOOL         parsed_ok;
    CERT_CONTEXT ctx;
    CERT_INFO    info;
    BYTE         sha1[20];
    BYTE         der[CRYPT32_MAX_CERT_BYTES];
    BYTE         serial_le[CRYPT32_MAX_SERIAL_BYTES];
    CHAR         sig_oid[CRYPT32_MAX_OID_STR];
    CHAR         pubkey_oid[CRYPT32_MAX_OID_STR];
} CERT_SLOT;

typedef struct {
    BOOL  in_use;
    DWORD flags;
    DWORD cert_count;
} CERT_STORE_SLOT;

static DWORD g_last_error = ERROR_SUCCESS;
static BYTE g_scratch[CRYPT32_SCRATCH_SIZE];
static CERT_STORE_SLOT g_stores[CRYPT32_MAX_STORES];
static CERT_SLOT g_certs[CRYPT32_MAX_CERTS];

/* ---- Freestanding memory & string helpers ---- */

static void c32_memcpy(void *dst, const void *src, DWORD n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n--) {
        *d++ = *s++;
    }
}

static void c32_memset(void *dst, BYTE val, DWORD n) {
    BYTE *d = (BYTE *)dst;
    while (n--) {
        *d++ = val;
    }
}

static INT c32_memcmp(const void *a, const void *b, DWORD n) {
    const BYTE *p1 = (const BYTE *)a;
    const BYTE *p2 = (const BYTE *)b;
    while (n--) {
        if (*p1 != *p2) {
            return (INT)(*p1) - (INT)(*p2);
        }
        p1++;
        p2++;
    }
    return 0;
}

static DWORD c32_strlen(LPCSTR s) {
    DWORD len = 0;
    if (!s) {
        return 0;
    }
    while (s[len] != '\0') {
        len++;
    }
    return len;
}

static INT c32_strcmp(LPCSTR a, LPCSTR b) {
    if (a == b) {
        return 0;
    }
    if (!a) {
        return -1;
    }
    if (!b) {
        return 1;
    }
    while (*a && (*a == *b)) {
        a++;
        b++;
    }
    return (INT)(BYTE)(*a) - (INT)(BYTE)(*b);
}

static INT c32_strncmp(LPCSTR a, LPCSTR b, DWORD n) {
    while (n--) {
        if (*a != *b) {
            return (INT)(BYTE)(*a) - (INT)(BYTE)(*b);
        }
        if (*a == '\0') {
            return 0;
        }
        a++;
        b++;
    }
    return 0;
}

/* ---- Error and scratch exports ---- */

WASM_EXPORT DWORD GetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void SetLastError(DWORD dwErrCode) {
    g_last_error = dwErrCode;
}

WASM_EXPORT BYTE *Crypt32_GetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT DWORD Crypt32_GetScratchSize(void) {
    return CRYPT32_SCRATCH_SIZE;
}

WASM_EXPORT void Crypt32_Reset(void) {
    g_last_error = ERROR_SUCCESS;
    c32_memset(g_stores, 0, (DWORD)sizeof(g_stores));
    c32_memset(g_certs, 0, (DWORD)sizeof(g_certs));
}

/* ---- RFC 3174 SHA-1 (for cert thumbprints and CERT_FIND_SHA1_HASH) ---- */

static DWORD sha1_rotl(DWORD x, DWORD n) {
    return (x << n) | (x >> (32U - n));
}

static void sha1_process_block(DWORD h[5], const BYTE block[64]) {
    DWORD w[80];
    DWORD i;
    DWORD a, b, c, d, e, f, k, temp;

    for (i = 0; i < 16U; i++) {
        w[i] = ((DWORD)block[i * 4U] << 24) |
               ((DWORD)block[i * 4U + 1U] << 16) |
               ((DWORD)block[i * 4U + 2U] << 8) |
               ((DWORD)block[i * 4U + 3U]);
    }
    for (i = 16U; i < 80U; i++) {
        w[i] = sha1_rotl(w[i - 3U] ^ w[i - 8U] ^ w[i - 14U] ^ w[i - 16U], 1U);
    }

    a = h[0];
    b = h[1];
    c = h[2];
    d = h[3];
    e = h[4];

    for (i = 0; i < 80U; i++) {
        if (i < 20U) {
            f = (b & c) | ((~b) & d);
            k = 0x5A827999U;
        } else if (i < 40U) {
            f = b ^ c ^ d;
            k = 0x6ED9EBA1U;
        } else if (i < 60U) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8F1BBCDCU;
        } else {
            f = b ^ c ^ d;
            k = 0xCA62C1D6U;
        }
        temp = sha1_rotl(a, 5U) + f + e + k + w[i];
        e = d;
        d = c;
        c = sha1_rotl(b, 30U);
        b = a;
        a = temp;
    }

    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
}

static void sha1_compute(const BYTE *data, DWORD len, BYTE out[20]) {
    DWORD h[5] = {
        0x67452301U, 0xEFCDAB89U, 0x98BADCFEU, 0x10325476U, 0xC3D2E1F0U
    };
    BYTE buf[64];
    DWORD pos = 0;
    ULONGLONG bit_len = (ULONGLONG)len * 8ULL;
    DWORD i;

    while (len - pos >= 64U) {
        sha1_process_block(h, data + pos);
        pos += 64U;
    }

    c32_memset(buf, 0, 64U);
    if (len > pos) {
        c32_memcpy(buf, data + pos, len - pos);
    }
    buf[len - pos] = 0x80U;
    if ((len - pos) >= 56U) {
        sha1_process_block(h, buf);
        c32_memset(buf, 0, 64U);
    }
    for (i = 0; i < 8U; i++) {
        buf[56U + i] = (BYTE)((bit_len >> (56U - i * 8U)) & 0xFFU);
    }
    sha1_process_block(h, buf);

    for (i = 0; i < 5U; i++) {
        out[i * 4U]      = (BYTE)((h[i] >> 24) & 0xFFU);
        out[i * 4U + 1U] = (BYTE)((h[i] >> 16) & 0xFFU);
        out[i * 4U + 2U] = (BYTE)((h[i] >> 8) & 0xFFU);
        out[i * 4U + 3U] = (BYTE)(h[i] & 0xFFU);
    }
}

WASM_EXPORT BOOL CertGetCertificateThumbprintSha1(
    const BYTE *pbCertEncoded,
    DWORD cbCertEncoded,
    BYTE *pbHash20)
{
    if (!pbCertEncoded || !pbHash20) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    sha1_compute(pbCertEncoded, cbCertEncoded, pbHash20);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ========================================================================
 * Base64 / Hex / PEM Formatting
 * Ported from ds/security/cryptoapi/common/pkifmt/{pkifmt,base64,hex}.cpp
 * ======================================================================== */

#define CB_BASE64LINEMAX 64U

static const BYTE g_abDecode[256] = {
    64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64,
    64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64,
    64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 62, 64, 64, 64, 63,
    52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 64, 64, 64, 64, 64, 64,
    64,  0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14,
    15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 64, 64, 64, 64, 64,
    64, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40,
    41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 64, 64, 64, 64, 64,
    64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64,
    64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64,
    64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64,
    64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64,
    64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64,
    64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64,
    64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64,
    64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64, 64
};

static const CHAR g_abEncode[] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    "abcdefghijklmnopqrstuvwxyz"
    "0123456789+/";

static const CHAR g_hexDigits[] = "0123456789abcdef";

typedef struct {
    LPCSTR pszBegin;
    DWORD  cbBegin;
    LPCSTR pszEnd;
    DWORD  cbEnd;
} CERT_HEADER;

static const CERT_HEADER g_hdrCert = {
    "-----BEGIN CERTIFICATE-----", 27U,
    "-----END CERTIFICATE-----", 25U
};

static const CERT_HEADER g_hdrReq = {
    "-----BEGIN NEW CERTIFICATE REQUEST-----", 39U,
    "-----END NEW CERTIFICATE REQUEST-----", 37U
};

static const CERT_HEADER g_hdrCrl = {
    "-----BEGIN X509 CRL-----", 24U,
    "-----END X509 CRL-----", 22U
};

static BOOL is_b64_ws(BYTE ch) {
    return (ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n');
}

static BOOL is_hex_skip(BYTE ch) {
    return (ch == ' ' || ch == '\t' || ch == '\r' ||
            ch == '\n' || ch == ',' || ch == '-');
}

static BOOL hex_val(BYTE ch, BYTE *pb) {
    if (ch >= '0' && ch <= '9') {
        *pb = (BYTE)(ch - '0');
        return TRUE;
    }
    if (ch >= 'A' && ch <= 'F') {
        *pb = (BYTE)(ch - 'A' + 10U);
        return TRUE;
    }
    if (ch >= 'a' && ch <= 'f') {
        *pb = (BYTE)(ch - 'a' + 10U);
        return TRUE;
    }
    return FALSE;
}

static DWORD base64_encode_a(
    const BYTE *pbIn,
    DWORD cbIn,
    DWORD dwFlags,
    LPSTR pchOut,
    DWORD *pcchOut)
{
    BOOL fNoCR = (dwFlags & CRYPT_STRING_NOCR) != 0;
    BOOL fNoCRLF = (dwFlags & CRYPT_STRING_NOCRLF) != 0;
    DWORD cchLineMax = CB_BASE64LINEMAX;
    DWORD cchLine = 0;
    DWORD cchNeed = 0;
    DWORD i = 0;
    DWORD pos = 0;

    while (i < cbIn) {
        if (!fNoCRLF && cchLine >= cchLineMax) {
            cchNeed += fNoCR ? 1U : 2U;
            cchLine = 0;
        }
        cchNeed += 4U;
        cchLine += 4U;
        i += (cbIn - i >= 3U) ? 3U : (cbIn - i);
    }
    if (!fNoCRLF && cbIn > 0U) {
        cchNeed += fNoCR ? 1U : 2U;
    }

    if (!pchOut) {
        *pcchOut = cchNeed;
        return ERROR_SUCCESS;
    }
    if (*pcchOut < cchNeed) {
        *pcchOut = cchNeed;
        return ERROR_MORE_DATA;
    }

    cchLine = 0;
    i = 0;
    while (i < cbIn) {
        BYTE b0 = pbIn[i];
        BYTE b1 = (i + 1U < cbIn) ? pbIn[i + 1U] : 0U;
        BYTE b2 = (i + 2U < cbIn) ? pbIn[i + 2U] : 0U;
        DWORD rem = cbIn - i;

        if (!fNoCRLF && cchLine >= cchLineMax) {
            if (!fNoCR) {
                pchOut[pos++] = '\r';
            }
            pchOut[pos++] = '\n';
            cchLine = 0;
        }

        pchOut[pos++] = g_abEncode[b0 >> 2];
        pchOut[pos++] = g_abEncode[((b0 & 0x03U) << 4) | (b1 >> 4)];
        if (rem >= 2U) {
            pchOut[pos++] = g_abEncode[((b1 & 0x0FU) << 2) | (b2 >> 6)];
        } else {
            pchOut[pos++] = '=';
        }
        if (rem >= 3U) {
            pchOut[pos++] = g_abEncode[b2 & 0x3FU];
        } else {
            pchOut[pos++] = '=';
        }
        cchLine += 4U;
        i += (rem >= 3U) ? 3U : rem;
    }
    if (!fNoCRLF && cbIn > 0U) {
        if (!fNoCR) {
            pchOut[pos++] = '\r';
        }
        pchOut[pos++] = '\n';
    }

    *pcchOut = pos;
    return ERROR_SUCCESS;
}

static DWORD base64_decode_a(
    LPCSTR pchIn,
    DWORD cchIn,
    BYTE *pbOut,
    DWORD *pcbOut)
{
    DWORD i;
    DWORD cchValid = 0;
    DWORD cchPad = 0;
    BOOL seenPad = FALSE;
    DWORD cbOut;
    DWORD qpos = 0;
    DWORD outpos = 0;
    BYTE quad[4];

    for (i = 0; i < cchIn; i++) {
        BYTE ch = (BYTE)pchIn[i];
        if (is_b64_ws(ch)) {
            continue;
        }
        if (ch == '=') {
            seenPad = TRUE;
            cchPad++;
            cchValid++;
            if (cchPad > 2U) {
                return ERROR_INVALID_DATA;
            }
            continue;
        }
        if (seenPad || g_abDecode[ch] > 63U) {
            return ERROR_INVALID_DATA;
        }
        cchValid++;
    }

    if (cchValid == 0U || (cchValid & 3U) != 0U) {
        return ERROR_INVALID_DATA;
    }

    cbOut = (cchValid / 4U) * 3U - cchPad;
    if (!pbOut) {
        *pcbOut = cbOut;
        return ERROR_SUCCESS;
    }
    if (*pcbOut < cbOut) {
        *pcbOut = cbOut;
        return ERROR_MORE_DATA;
    }

    for (i = 0; i < cchIn; i++) {
        BYTE ch = (BYTE)pchIn[i];
        if (is_b64_ws(ch)) {
            continue;
        }
        quad[qpos++] = (ch == '=') ? 0x40U : g_abDecode[ch];
        if (qpos == 4U) {
            pbOut[outpos++] = (BYTE)((quad[0] << 2) | (quad[1] >> 4));
            if (quad[2] < 64U) {
                pbOut[outpos++] = (BYTE)(((quad[1] & 0x0FU) << 4) | (quad[2] >> 2));
                if (quad[3] < 64U) {
                    pbOut[outpos++] = (BYTE)(((quad[2] & 0x03U) << 6) | quad[3]);
                }
            }
            qpos = 0U;
        }
    }

    *pcbOut = outpos;
    return ERROR_SUCCESS;
}

static DWORD hex_encode_a(
    const BYTE *pbIn,
    DWORD cbIn,
    DWORD dwFlags,
    LPSTR pchOut,
    DWORD *pcchOut)
{
    BOOL fNoCR = (dwFlags & CRYPT_STRING_NOCR) != 0;
    DWORD cchNl = fNoCR ? 1U : 2U;
    DWORD cchNeed = 0;
    DWORD i;
    DWORD pos = 0;

    for (i = 0; i < cbIn; i++) {
        if (i > 0U) {
            if ((i & 0x0FU) == 0U) {
                cchNeed += cchNl;
            } else {
                cchNeed += 1U;
            }
        }
        cchNeed += 2U;
    }
    if (cbIn > 0U) {
        cchNeed += cchNl;
    }

    if (!pchOut) {
        *pcchOut = cchNeed;
        return ERROR_SUCCESS;
    }
    if (*pcchOut < cchNeed) {
        *pcchOut = cchNeed;
        return ERROR_MORE_DATA;
    }

    for (i = 0; i < cbIn; i++) {
        if (i > 0U) {
            if ((i & 0x0FU) == 0U) {
                if (!fNoCR) {
                    pchOut[pos++] = '\r';
                }
                pchOut[pos++] = '\n';
            } else {
                pchOut[pos++] = ' ';
            }
        }
        pchOut[pos++] = g_hexDigits[(pbIn[i] >> 4) & 0x0FU];
        pchOut[pos++] = g_hexDigits[pbIn[i] & 0x0FU];
    }
    if (cbIn > 0U) {
        if (!fNoCR) {
            pchOut[pos++] = '\r';
        }
        pchOut[pos++] = '\n';
    }

    *pcchOut = pos;
    return ERROR_SUCCESS;
}

static DWORD hex_decode_a(
    LPCSTR pchIn,
    DWORD cchIn,
    BYTE *pbOut,
    DWORD *pcbOut)
{
    DWORD i;
    DWORD nibCount = 0;
    BYTE hi = 0;
    DWORD outpos = 0;

    for (i = 0; i < cchIn; i++) {
        BYTE ch = (BYTE)pchIn[i];
        BYTE nib;
        if (is_hex_skip(ch)) {
            continue;
        }
        if (!hex_val(ch, &nib)) {
            return ERROR_INVALID_DATA;
        }
        nibCount++;
    }

    if (nibCount == 0U || (nibCount & 1U) != 0U) {
        return ERROR_INVALID_DATA;
    }

    if (!pbOut) {
        *pcbOut = nibCount / 2U;
        return ERROR_SUCCESS;
    }
    if (*pcbOut < nibCount / 2U) {
        *pcbOut = nibCount / 2U;
        return ERROR_MORE_DATA;
    }

    nibCount = 0;
    for (i = 0; i < cchIn; i++) {
        BYTE ch = (BYTE)pchIn[i];
        BYTE nib;
        if (is_hex_skip(ch)) {
            continue;
        }
        if (!hex_val(ch, &nib)) {
            return ERROR_INVALID_DATA;
        }
        if ((nibCount & 1U) == 0U) {
            hi = nib;
        } else {
            pbOut[outpos++] = (BYTE)((hi << 4) | nib);
        }
        nibCount++;
    }

    *pcbOut = outpos;
    return ERROR_SUCCESS;
}

static DWORD find_pem_line(
    LPCSTR pchIn,
    DWORD cchIn,
    BOOL fBegin,
    DWORD *pcchSkip)
{
    LPCSTR marker = fBegin ? "-----BEGIN " : "-----END ";
    DWORD mlen = fBegin ? 11U : 9U;
    DWORD i;

    for (i = 0; i + mlen + 5U <= cchIn; i++) {
        if (c32_strncmp(pchIn + i, marker, mlen) == 0) {
            DWORD j = i + mlen;
            while (j < cchIn && pchIn[j] != '\r' && pchIn[j] != '\n') {
                j++;
            }
            if (j >= i + mlen + 5U && c32_strncmp(pchIn + j - 5U, "-----", 5U) == 0) {
                while (j < cchIn && (pchIn[j] == '\r' || pchIn[j] == '\n')) {
                    j++;
                }
                if (pcchSkip) {
                    *pcchSkip = j - i;
                }
                return i;
            }
        }
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT BOOL CryptBinaryToStringA(
    const BYTE *pbBinary,
    DWORD cbBinary,
    DWORD dwFlags,
    LPSTR pszString,
    DWORD *pcchString)
{
    const CERT_HEADER *pHdr = NULL;
    DWORD baseFlags = dwFlags & ~(CRYPT_STRING_NOCR | CRYPT_STRING_NOCRLF);
    BOOL fNoCR = (dwFlags & CRYPT_STRING_NOCR) != 0;
    DWORD cchNl = fNoCR ? 1U : 2U;
    DWORD cchMax;
    DWORD cchOut;
    DWORD cchHdrTotal = 0;
    DWORD dwErr;
    LPSTR pch = pszString;

    if (!pbBinary || cbBinary == 0U || !pcchString) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    switch (baseFlags) {
        case CRYPT_STRING_BASE64HEADER:
            pHdr = &g_hdrCert;
            break;
        case CRYPT_STRING_BASE64REQUESTHEADER:
            pHdr = &g_hdrReq;
            break;
        case CRYPT_STRING_BASE64X509CRLHEADER:
            pHdr = &g_hdrCrl;
            break;
        default:
            break;
    }

    if (baseFlags == CRYPT_STRING_BINARY) {
        if (!pszString) {
            *pcchString = cbBinary;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
        if (*pcchString < cbBinary) {
            *pcchString = cbBinary;
            g_last_error = ERROR_MORE_DATA;
            return FALSE;
        }
        c32_memcpy(pszString, pbBinary, cbBinary);
        *pcchString = cbBinary;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    if (pHdr) {
        cchHdrTotal = pHdr->cbBegin + cchNl + pHdr->cbEnd + cchNl;
    }

    cchMax = pszString ? *pcchString : 0U;
    if (pszString && pHdr) {
        if (pHdr->cbBegin + cchNl > cchMax) {
            g_last_error = ERROR_MORE_DATA;
            return FALSE;
        }
        c32_memcpy(pch, pHdr->pszBegin, pHdr->cbBegin);
        pch += pHdr->cbBegin;
        if (!fNoCR) {
            *pch++ = '\r';
        }
        *pch++ = '\n';
        cchOut = cchMax - (pHdr->cbBegin + cchNl);
    } else {
        cchOut = cchMax;
    }

    if (baseFlags == CRYPT_STRING_HEX ||
        baseFlags == CRYPT_STRING_HEXASCII ||
        baseFlags == CRYPT_STRING_HEXADDR ||
        baseFlags == CRYPT_STRING_HEXASCIIADDR) {
        dwErr = hex_encode_a(pbBinary, cbBinary, dwFlags, pch, &cchOut);
    } else {
        dwErr = base64_encode_a(pbBinary, cbBinary, dwFlags, pch, &cchOut);
    }

    if (dwErr != ERROR_SUCCESS) {
        *pcchString = cchOut + cchHdrTotal + 1U;
        g_last_error = dwErr;
        return FALSE;
    }

    if (!pszString) {
        *pcchString = cchOut + cchHdrTotal + 1U;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    if (pHdr) {
        DWORD used = pHdr->cbBegin + cchNl + cchOut;
        if (used + pHdr->cbEnd + cchNl + 1U > cchMax) {
            *pcchString = used + pHdr->cbEnd + cchNl + 1U;
            g_last_error = ERROR_MORE_DATA;
            return FALSE;
        }
        c32_memcpy(pszString + used, pHdr->pszEnd, pHdr->cbEnd);
        used += pHdr->cbEnd;
        if (!fNoCR) {
            pszString[used++] = '\r';
        }
        pszString[used++] = '\n';
        pszString[used] = '\0';
        *pcchString = used;
    } else {
        if (cchOut + 1U > cchMax) {
            *pcchString = cchOut + 1U;
            g_last_error = ERROR_MORE_DATA;
            return FALSE;
        }
        pszString[cchOut] = '\0';
        *pcchString = cchOut;
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static DWORD decode_cert_sub(
    LPCSTR pchIn,
    DWORD cchIn,
    DWORD dwFlag,
    BYTE *pbOut,
    DWORD *pcbOut,
    DWORD *pdwSkip)
{
    DWORD cbOut = pbOut ? *pcbOut : 0U;
    DWORD dwErr = ERROR_INVALID_DATA;

    if (pdwSkip) {
        *pdwSkip = 0U;
    }

    switch (dwFlag) {
        case CRYPT_STRING_BASE64HEADER:
        case CRYPT_STRING_BASE64REQUESTHEADER:
        case CRYPT_STRING_BASE64X509CRLHEADER: {
            DWORD cchSkip = 0;
            DWORD start = find_pem_line(pchIn, cchIn, TRUE, &cchSkip);
            DWORD bodyLen;
            if (start == 0xFFFFFFFFU) {
                return ERROR_INVALID_DATA;
            }
            if (pdwSkip) {
                *pdwSkip = start;
            }
            pchIn += start + cchSkip;
            cchIn -= start + cchSkip;
            bodyLen = find_pem_line(pchIn, cchIn, FALSE, &cchSkip);
            if (bodyLen == 0xFFFFFFFFU) {
                return ERROR_INVALID_DATA;
            }
            dwErr = base64_decode_a(pchIn, bodyLen, pbOut, &cbOut);
            break;
        }
        case CRYPT_STRING_BASE64:
            dwErr = base64_decode_a(pchIn, cchIn, pbOut, &cbOut);
            break;
        case CRYPT_STRING_HEX:
        case CRYPT_STRING_HEXASCII:
        case CRYPT_STRING_HEXADDR:
        case CRYPT_STRING_HEXASCIIADDR:
            dwErr = hex_decode_a(pchIn, cchIn, pbOut, &cbOut);
            break;
        case CRYPT_STRING_BINARY:
            if (!pbOut) {
                cbOut = cchIn;
                dwErr = ERROR_SUCCESS;
            } else if (*pcbOut < cchIn) {
                cbOut = cchIn;
                dwErr = ERROR_MORE_DATA;
            } else {
                c32_memcpy(pbOut, pchIn, cchIn);
                cbOut = cchIn;
                dwErr = ERROR_SUCCESS;
            }
            break;
        default:
            return ERROR_INVALID_DATA;
    }

    *pcbOut = cbOut;
    return dwErr;
}

WASM_EXPORT BOOL CryptStringToBinaryA(
    LPCSTR pszString,
    DWORD cchString,
    DWORD dwFlags,
    BYTE *pbBinary,
    DWORD *pcbBinary,
    DWORD *pdwSkip,
    DWORD *pdwFlags)
{
    static const DWORD s_b64Any[] = {
        CRYPT_STRING_BASE64HEADER,
        CRYPT_STRING_BASE64
    };
    static const DWORD s_hexAny[] = {
        CRYPT_STRING_HEX
    };
    DWORD dwErr = ERROR_INVALID_DATA;
    DWORD usedFlag = dwFlags;

    if (!pszString || !pcbBinary) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (cchString == 0U) {
        cchString = c32_strlen(pszString);
    }

    if (dwFlags == CRYPT_STRING_BASE64_ANY) {
        DWORD i;
        for (i = 0; i < 2U; i++) {
            dwErr = decode_cert_sub(pszString, cchString, s_b64Any[i],
                                    pbBinary, pcbBinary, pdwSkip);
            if (dwErr == ERROR_SUCCESS || dwErr == ERROR_MORE_DATA) {
                usedFlag = s_b64Any[i];
                break;
            }
        }
    } else if (dwFlags == CRYPT_STRING_HEX_ANY) {
        dwErr = decode_cert_sub(pszString, cchString, s_hexAny[0],
                                pbBinary, pcbBinary, pdwSkip);
        if (dwErr == ERROR_SUCCESS || dwErr == ERROR_MORE_DATA) {
            usedFlag = s_hexAny[0];
        }
    } else {
        dwErr = decode_cert_sub(pszString, cchString, dwFlags,
                                pbBinary, pcbBinary, pdwSkip);
    }

    if (dwErr == ERROR_SUCCESS && pdwFlags) {
        *pdwFlags = usedFlag;
    }
    g_last_error = dwErr;
    return (dwErr == ERROR_SUCCESS) ? TRUE : FALSE;
}

/* ========================================================================
 * ASN.1 / DER TLV Length, Tag, Integer, and Validation Routines
 * ======================================================================== */

WASM_EXPORT DWORD Asn1EncodeLength(DWORD len, BYTE *pbOut, DWORD cbOut) {
    DWORD needed;
    DWORD i;

    if (len < 0x80U) {
        needed = 1U;
        if (pbOut && cbOut >= needed) {
            pbOut[0] = (BYTE)len;
        }
        return (!pbOut || cbOut >= needed) ? needed : 0U;
    }
    if (len <= 0xFFU) {
        needed = 2U;
    } else if (len <= 0xFFFFU) {
        needed = 3U;
    } else if (len <= 0xFFFFFFU) {
        needed = 4U;
    } else {
        needed = 5U;
    }
    if (!pbOut) {
        return needed;
    }
    if (cbOut < needed) {
        g_last_error = ERROR_MORE_DATA;
        return 0U;
    }
    pbOut[0] = (BYTE)(0x80U | (needed - 1U));
    for (i = 1U; i < needed; i++) {
        pbOut[i] = (BYTE)((len >> ((needed - 1U - i) * 8U)) & 0xFFU);
    }
    return needed;
}

WASM_EXPORT BOOL Asn1DecodeLength(
    const BYTE *pbIn,
    DWORD cbIn,
    DWORD *pdwLen,
    DWORD *pdwHeaderLen)
{
    BYTE b0;
    DWORD numBytes;
    DWORD len = 0;
    DWORD i;

    if (!pbIn || cbIn == 0U || !pdwLen || !pdwHeaderLen) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    b0 = pbIn[0];
    if ((b0 & 0x80U) == 0U) {
        *pdwLen = (DWORD)b0;
        *pdwHeaderLen = 1U;
        return TRUE;
    }
    numBytes = (DWORD)(b0 & 0x7FU);
    if (numBytes == 0U || numBytes > 4U || 1U + numBytes > cbIn) {
        g_last_error = CRYPT_E_ASN1_CORRUPT;
        return FALSE;
    }
    for (i = 0U; i < numBytes; i++) {
        len = (len << 8) | (DWORD)pbIn[1U + i];
    }
    /* Reject non-minimal DER length encodings. */
    if (len < 0x80U || (numBytes > 1U && pbIn[1] == 0U)) {
        g_last_error = CRYPT_E_ASN1_CORRUPT;
        return FALSE;
    }
    *pdwLen = len;
    *pdwHeaderLen = 1U + numBytes;
    return TRUE;
}

WASM_EXPORT DWORD Asn1WriteTlv(
    BYTE tag,
    const BYTE *pbVal,
    DWORD cbVal,
    BYTE *pbOut,
    DWORD cbOut)
{
    DWORD lenSize = Asn1EncodeLength(cbVal, NULL, 0U);
    DWORD total = 1U + lenSize + cbVal;

    if (!pbOut) {
        return total;
    }
    if (cbOut < total || (cbVal > 0U && !pbVal)) {
        g_last_error = ERROR_MORE_DATA;
        return 0U;
    }
    pbOut[0] = tag;
    Asn1EncodeLength(cbVal, pbOut + 1U, cbOut - 1U);
    if (cbVal > 0U) {
        c32_memcpy(pbOut + 1U + lenSize, pbVal, cbVal);
    }
    return total;
}

WASM_EXPORT BOOL Asn1ReadTlv(
    const BYTE *pbIn,
    DWORD cbIn,
    BYTE *pTag,
    DWORD *pdwValOffset,
    DWORD *pdwValLen,
    DWORD *pdwTotalLen)
{
    DWORD valLen = 0;
    DWORD lenHdr = 0;
    DWORD valOff;

    if (!pbIn || cbIn < 2U) {
        g_last_error = CRYPT_E_ASN1_EOD;
        return FALSE;
    }
    if (!Asn1DecodeLength(pbIn + 1U, cbIn - 1U, &valLen, &lenHdr)) {
        return FALSE;
    }
    valOff = 1U + lenHdr;
    if (valLen > cbIn - valOff) {
        g_last_error = CRYPT_E_ASN1_EOD;
        return FALSE;
    }
    if (pTag) {
        *pTag = pbIn[0];
    }
    if (pdwValOffset) {
        *pdwValOffset = valOff;
    }
    if (pdwValLen) {
        *pdwValLen = valLen;
    }
    if (pdwTotalLen) {
        *pdwTotalLen = valOff + valLen;
    }
    return TRUE;
}

WASM_EXPORT DWORD Asn1EncodeInteger(
    const BYTE *pbBigEndian,
    DWORD cbLen,
    BYTE *pbOut,
    DWORD cbOut)
{
    DWORD start = 0;
    DWORD effLen;
    BOOL needZero;
    DWORD contentLen;
    DWORD lenSize;
    DWORD total;

    if (!pbBigEndian || cbLen == 0U) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0U;
    }
    while (start + 1U < cbLen && pbBigEndian[start] == 0U &&
           (pbBigEndian[start + 1U] & 0x80U) == 0U) {
        start++;
    }
    effLen = cbLen - start;
    needZero = (pbBigEndian[start] & 0x80U) != 0U;
    contentLen = effLen + (needZero ? 1U : 0U);
    lenSize = Asn1EncodeLength(contentLen, NULL, 0U);
    total = 1U + lenSize + contentLen;

    if (!pbOut) {
        return total;
    }
    if (cbOut < total) {
        g_last_error = ERROR_MORE_DATA;
        return 0U;
    }
    pbOut[0] = ASN1_TAG_INTEGER;
    Asn1EncodeLength(contentLen, pbOut + 1U, cbOut - 1U);
    if (needZero) {
        pbOut[1U + lenSize] = 0U;
        c32_memcpy(pbOut + 2U + lenSize, pbBigEndian + start, effLen);
    } else {
        c32_memcpy(pbOut + 1U + lenSize, pbBigEndian + start, effLen);
    }
    return total;
}

static BOOL validate_der_node(const BYTE *pbIn, DWORD cbIn, DWORD depth) {
    DWORD pos = 0;
    if (depth > CRYPT32_MAX_ASN1_DEPTH) {
        g_last_error = CRYPT_E_ASN1_CORRUPT;
        return FALSE;
    }
    while (pos < cbIn) {
        BYTE tag = 0;
        DWORD valOff = 0;
        DWORD valLen = 0;
        DWORD total = 0;
        if (!Asn1ReadTlv(pbIn + pos, cbIn - pos, &tag, &valOff, &valLen, &total)) {
            return FALSE;
        }
        /* Constructed bit (0x20) indicates nested TLVs. */
        if ((tag & 0x20U) != 0U) {
            if (!validate_der_node(pbIn + pos + valOff, valLen, depth + 1U)) {
                return FALSE;
            }
        }
        pos += total;
    }
    return TRUE;
}

WASM_EXPORT BOOL Asn1ValidateDer(const BYTE *pbIn, DWORD cbIn) {
    if (!pbIn || cbIn == 0U) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!validate_der_node(pbIn, cbIn, 0U)) {
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ========================================================================
 * OID Dotted String <-> DER Encoding
 * Matches ds/security/cryptoapi/pki/certstor/oidconv.cpp and X.690 8.19
 * ======================================================================== */

static DWORD write_base128(DWORD val, BYTE *pbOut, DWORD cbOut) {
    BYTE tmp[5];
    DWORD n = 0;
    DWORD i;

    do {
        tmp[n++] = (BYTE)(val & 0x7FU);
        val >>= 7;
    } while (val != 0U && n < 5U);

    if (pbOut) {
        if (cbOut < n) {
            return 0U;
        }
        for (i = 0U; i < n; i++) {
            BYTE b = tmp[n - 1U - i];
            if (i + 1U < n) {
                b |= 0x80U;
            }
            pbOut[i] = b;
        }
    }
    return n;
}

WASM_EXPORT BOOL CryptOidDotToDer(LPCSTR pszDotOid, BYTE *pbOut, DWORD *pcbOut) {
    DWORD arcs[32];
    DWORD nArcs = 0;
    DWORD i = 0;
    DWORD needed = 0;
    DWORD pos = 0;
    DWORD first;

    if (!pszDotOid || pszDotOid[0] == '\0' || !pcbOut) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    while (pszDotOid[i] != '\0') {
        DWORD val = 0;
        DWORD digits = 0;
        if (nArcs >= 32U) {
            g_last_error = ERROR_INVALID_DATA;
            return FALSE;
        }
        while (pszDotOid[i] >= '0' && pszDotOid[i] <= '9') {
            DWORD d = (DWORD)(pszDotOid[i] - '0');
            if (val > (0xFFFFFFFFU - d) / 10U) {
                g_last_error = ERROR_INVALID_DATA;
                return FALSE;
            }
            val = val * 10U + d;
            digits++;
            i++;
        }
        if (digits == 0U) {
            g_last_error = ERROR_INVALID_DATA;
            return FALSE;
        }
        arcs[nArcs++] = val;
        if (pszDotOid[i] == '.') {
            i++;
            if (pszDotOid[i] == '\0') {
                g_last_error = ERROR_INVALID_DATA;
                return FALSE;
            }
        } else if (pszDotOid[i] != '\0') {
            g_last_error = ERROR_INVALID_DATA;
            return FALSE;
        }
    }

    if (nArcs < 2U || arcs[0] > 2U || (arcs[0] < 2U && arcs[1] >= 40U)) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }

    first = arcs[0] * 40U + arcs[1];
    needed = write_base128(first, NULL, 0U);
    for (i = 2U; i < nArcs; i++) {
        needed += write_base128(arcs[i], NULL, 0U);
    }

    if (!pbOut) {
        *pcbOut = needed;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (*pcbOut < needed) {
        *pcbOut = needed;
        g_last_error = ERROR_MORE_DATA;
        return FALSE;
    }

    pos += write_base128(first, pbOut + pos, *pcbOut - pos);
    for (i = 2U; i < nArcs; i++) {
        pos += write_base128(arcs[i], pbOut + pos, *pcbOut - pos);
    }

    *pcbOut = pos;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

static DWORD append_uint(DWORD val, LPSTR pszOut, DWORD maxLen, DWORD pos, DWORD *pNeed) {
    CHAR tmp[12];
    DWORD n = 0;
    DWORD i;

    do {
        tmp[n++] = (CHAR)('0' + (val % 10U));
        val /= 10U;
    } while (val != 0U && n < 12U);

    *pNeed += n;
    if (pszOut && pos + n < maxLen) {
        for (i = 0U; i < n; i++) {
            pszOut[pos + i] = tmp[n - 1U - i];
        }
    }
    return pos + n;
}

WASM_EXPORT BOOL CryptOidDerToDot(
    const BYTE *pbOid,
    DWORD cbOid,
    LPSTR pszOut,
    DWORD *pcchOut)
{
    DWORD i = 0;
    DWORD pos = 0;
    DWORD need = 0;
    BOOL first = TRUE;

    if (!pbOid || cbOid == 0U || !pcchOut) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    while (i < cbOid) {
        DWORD val = 0;
        DWORD shiftCount = 0;
        BYTE b;
        do {
            if (i >= cbOid || shiftCount >= 5U) {
                g_last_error = ERROR_INVALID_DATA;
                return FALSE;
            }
            b = pbOid[i++];
            val = (val << 7) | (DWORD)(b & 0x7FU);
            shiftCount++;
        } while ((b & 0x80U) != 0U);

        if (first) {
            DWORD a0, a1;
            if (val < 40U) {
                a0 = 0U;
                a1 = val;
            } else if (val < 80U) {
                a0 = 1U;
                a1 = val - 40U;
            } else {
                a0 = 2U;
                a1 = val - 80U;
            }
            pos = append_uint(a0, pszOut, pszOut ? *pcchOut : 0U, pos, &need);
            need++;
            if (pszOut && pos < *pcchOut) {
                pszOut[pos] = '.';
            }
            pos++;
            pos = append_uint(a1, pszOut, pszOut ? *pcchOut : 0U, pos, &need);
            first = FALSE;
        } else {
            need++;
            if (pszOut && pos < *pcchOut) {
                pszOut[pos] = '.';
            }
            pos++;
            pos = append_uint(val, pszOut, pszOut ? *pcchOut : 0U, pos, &need);
        }
    }

    need++; /* trailing NUL */
    if (!pszOut) {
        *pcchOut = need;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (*pcchOut < need) {
        *pcchOut = need;
        g_last_error = ERROR_MORE_DATA;
        return FALSE;
    }
    pszOut[need - 1U] = '\0';
    *pcchOut = need - 1U;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptOidDotToTlv(LPCSTR pszDotOid, BYTE *pbOut, DWORD *pcbOut) {
    BYTE body[128];
    DWORD cbBody = (DWORD)sizeof(body);
    DWORD total;

    if (!pcbOut || !CryptOidDotToDer(pszDotOid, body, &cbBody)) {
        return FALSE;
    }
    total = Asn1WriteTlv(ASN1_TAG_OID, body, cbBody, NULL, 0U);
    if (!pbOut) {
        *pcbOut = total;
        return TRUE;
    }
    if (*pcbOut < total) {
        *pcbOut = total;
        g_last_error = ERROR_MORE_DATA;
        return FALSE;
    }
    *pcbOut = Asn1WriteTlv(ASN1_TAG_OID, body, cbBody, pbOut, *pcbOut);
    return (*pcbOut != 0U) ? TRUE : FALSE;
}

WASM_EXPORT BOOL CryptOidTlvToDot(
    const BYTE *pbTlv,
    DWORD cbTlv,
    LPSTR pszOut,
    DWORD *pcchOut)
{
    BYTE tag = 0;
    DWORD valOff = 0;
    DWORD valLen = 0;
    DWORD total = 0;

    if (!Asn1ReadTlv(pbTlv, cbTlv, &tag, &valOff, &valLen, &total)) {
        return FALSE;
    }
    if (tag != ASN1_TAG_OID) {
        g_last_error = CRYPT_E_ASN1_BADTAG;
        return FALSE;
    }
    return CryptOidDerToDot(pbTlv + valOff, valLen, pszOut, pcchOut);
}

/* ========================================================================
 * FILETIME Conversion and Cert* Helper Routines
 * Ported from ds/security/cryptoapi/pki/certstor/certhlpr.cpp
 * ======================================================================== */

static BOOL parse_2digits(const BYTE *p, DWORD *out) {
    if (p[0] < '0' || p[0] > '9' || p[1] < '0' || p[1] > '9') {
        return FALSE;
    }
    *out = (DWORD)(p[0] - '0') * 10U + (DWORD)(p[1] - '0');
    return TRUE;
}

static BOOL is_leap_year(DWORD y) {
    return ((y % 4U == 0U && y % 100U != 0U) || (y % 400U == 0U));
}

static ULONGLONG ymdhms_to_filetime(
    DWORD year, DWORD month, DWORD day,
    DWORD hour, DWORD min, DWORD sec)
{
    static const DWORD mdays[12] = {
        31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31
    };
    ULONGLONG days = 0;
    DWORD y, m;

    if (year < 1601U || month < 1U || month > 12U ||
        day < 1U || day > 31U || hour > 23U || min > 59U || sec > 59U) {
        return 0ULL;
    }
    for (y = 1601U; y < year; y++) {
        days += is_leap_year(y) ? 366ULL : 365ULL;
    }
    for (m = 1U; m < month; m++) {
        days += mdays[m - 1U];
        if (m == 2U && is_leap_year(year)) {
            days += 1ULL;
        }
    }
    days += (ULONGLONG)(day - 1U);
    return (days * 86400ULL + (ULONGLONG)hour * 3600ULL +
            (ULONGLONG)min * 60ULL + (ULONGLONG)sec) * 10000000ULL;
}

WASM_EXPORT BOOL CertParseTimeToFileTime(
    const BYTE *pbTime,
    DWORD cbTime,
    BYTE tag,
    FILETIME *pFt)
{
    DWORD year, mon, day, hour, min, sec;
    ULONGLONG ft;

    if (!pbTime || !pFt) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (tag == ASN1_TAG_UTC_TIME) {
        if (cbTime < 13U || pbTime[12] != 'Z') {
            return FALSE;
        }
        if (!parse_2digits(pbTime, &year) ||
            !parse_2digits(pbTime + 2U, &mon) ||
            !parse_2digits(pbTime + 4U, &day) ||
            !parse_2digits(pbTime + 6U, &hour) ||
            !parse_2digits(pbTime + 8U, &min) ||
            !parse_2digits(pbTime + 10U, &sec)) {
            return FALSE;
        }
        year += (year >= 50U) ? 1900U : 2000U;
    } else if (tag == ASN1_TAG_GENERALIZED_TIME) {
        DWORD yh, yl;
        if (cbTime < 15U || pbTime[14] != 'Z') {
            return FALSE;
        }
        if (!parse_2digits(pbTime, &yh) ||
            !parse_2digits(pbTime + 2U, &yl) ||
            !parse_2digits(pbTime + 4U, &mon) ||
            !parse_2digits(pbTime + 6U, &day) ||
            !parse_2digits(pbTime + 8U, &hour) ||
            !parse_2digits(pbTime + 10U, &min) ||
            !parse_2digits(pbTime + 12U, &sec)) {
            return FALSE;
        }
        year = yh * 100U + yl;
    } else {
        return FALSE;
    }

    ft = ymdhms_to_filetime(year, mon, day, hour, min, sec);
    if (ft == 0ULL) {
        return FALSE;
    }
    pFt->dwLowDateTime = (DWORD)(ft & 0xFFFFFFFFULL);
    pFt->dwHighDateTime = (DWORD)(ft >> 32);
    return TRUE;
}

WASM_EXPORT LONG CertCompareFileTime(const FILETIME *pFt1, const FILETIME *pFt2) {
    if (!pFt1 || !pFt2) {
        return 0;
    }
    if (pFt1->dwHighDateTime < pFt2->dwHighDateTime) {
        return -1;
    }
    if (pFt1->dwHighDateTime > pFt2->dwHighDateTime) {
        return 1;
    }
    if (pFt1->dwLowDateTime < pFt2->dwLowDateTime) {
        return -1;
    }
    if (pFt1->dwLowDateTime > pFt2->dwLowDateTime) {
        return 1;
    }
    return 0;
}

/* Exact port of certhlpr.cpp!CertCompareIntegerBlob */
WASM_EXPORT BOOL CertCompareIntegerBlob(
    const CRYPT_INTEGER_BLOB *pInt1,
    const CRYPT_INTEGER_BLOB *pInt2)
{
    const BYTE *pb1;
    DWORD cb1;
    const BYTE *pb2;
    DWORD cb2;

    if (!pInt1 || !pInt2) {
        return FALSE;
    }
    pb1 = pInt1->pbData;
    cb1 = pInt1->cbData;
    pb2 = pInt2->pbData;
    cb2 = pInt2->cbData;

    while (cb1 > 1U) {
        BYTE bEnd = pb1[cb1 - 1U];
        BYTE bPrev = pb1[cb1 - 2U];
        if ((bEnd == 0U && (bPrev & 0x80U) == 0U) ||
            (bEnd == 0xFFU && (bPrev & 0x80U) != 0U)) {
            cb1--;
        } else {
            break;
        }
    }

    while (cb2 > 1U) {
        BYTE bEnd = pb2[cb2 - 1U];
        BYTE bPrev = pb2[cb2 - 2U];
        if ((bEnd == 0U && (bPrev & 0x80U) == 0U) ||
            (bEnd == 0xFFU && (bPrev & 0x80U) != 0U)) {
            cb2--;
        } else {
            break;
        }
    }

    if (cb1 == cb2 && (cb1 == 0U || c32_memcmp(pb1, pb2, cb1) == 0)) {
        return TRUE;
    }
    return FALSE;
}

/* Exact port of certhlpr.cpp!CertCompareCertificateName */
WASM_EXPORT BOOL CertCompareCertificateName(
    DWORD dwCertEncodingType,
    const CERT_NAME_BLOB *pCertName1,
    const CERT_NAME_BLOB *pCertName2)
{
    (void)dwCertEncodingType;
    if (!pCertName1 || !pCertName2) {
        return FALSE;
    }
    if (pCertName1->cbData == pCertName2->cbData &&
        (pCertName1->cbData == 0U ||
         c32_memcmp(pCertName1->pbData, pCertName2->pbData, pCertName1->cbData) == 0)) {
        return TRUE;
    }
    return FALSE;
}

/* Exact port of certhlpr.cpp!CertCompareCertificate */
WASM_EXPORT BOOL CertCompareCertificate(
    DWORD dwCertEncodingType,
    const CERT_INFO *pCertId1,
    const CERT_INFO *pCertId2)
{
    (void)dwCertEncodingType;
    if (!pCertId1 || !pCertId2) {
        return FALSE;
    }
    if (CertCompareIntegerBlob(&pCertId1->SerialNumber, &pCertId2->SerialNumber) &&
        pCertId1->Issuer.cbData == pCertId2->Issuer.cbData &&
        (pCertId1->Issuer.cbData == 0U ||
         c32_memcmp(pCertId1->Issuer.pbData, pCertId2->Issuer.pbData,
                    pCertId1->Issuer.cbData) == 0)) {
        return TRUE;
    }
    return FALSE;
}

/* Port of certhlpr.cpp!CertComparePublicKeyInfo */
WASM_EXPORT BOOL CertComparePublicKeyInfo(
    DWORD dwCertEncodingType,
    const CERT_PUBLIC_KEY_INFO *pPublicKey1,
    const CERT_PUBLIC_KEY_INFO *pPublicKey2)
{
    (void)dwCertEncodingType;
    if (!pPublicKey1 || !pPublicKey2) {
        return FALSE;
    }
    if (pPublicKey1->PublicKey.cbData != pPublicKey2->PublicKey.cbData) {
        return FALSE;
    }
    if (pPublicKey1->PublicKey.cbData > 0U &&
        c32_memcmp(pPublicKey1->PublicKey.pbData,
                   pPublicKey2->PublicKey.pbData,
                   pPublicKey1->PublicKey.cbData) != 0) {
        return FALSE;
    }
    if (pPublicKey1->Algorithm.Parameters.cbData !=
        pPublicKey2->Algorithm.Parameters.cbData) {
        return FALSE;
    }
    if (pPublicKey1->Algorithm.Parameters.cbData > 0U &&
        c32_memcmp(pPublicKey1->Algorithm.Parameters.pbData,
                   pPublicKey2->Algorithm.Parameters.pbData,
                   pPublicKey1->Algorithm.Parameters.cbData) != 0) {
        return FALSE;
    }
    if (c32_strcmp(pPublicKey1->Algorithm.pszObjId,
                   pPublicKey2->Algorithm.pszObjId) != 0) {
        return FALSE;
    }
    return TRUE;
}

/* Port of certhlpr.cpp!CertVerifyTimeValidity */
WASM_EXPORT LONG CertVerifyTimeValidity(
    const FILETIME *pTimeToVerify,
    const CERT_INFO *pCertInfo)
{
    if (!pTimeToVerify || !pCertInfo) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0;
    }
    if (CertCompareFileTime(pTimeToVerify, &pCertInfo->NotBefore) < 0) {
        return -1;
    }
    if (CertCompareFileTime(pTimeToVerify, &pCertInfo->NotAfter) > 0) {
        return 1;
    }
    return 0;
}

WASM_EXPORT LONG CertVerifyTimeValidityRaw(
    DWORD notBeforeLo,
    DWORD notBeforeHi,
    DWORD notAfterLo,
    DWORD notAfterHi,
    DWORD verifyLo,
    DWORD verifyHi)
{
    FILETIME nb = { notBeforeLo, notBeforeHi };
    FILETIME na = { notAfterLo, notAfterHi };
    FILETIME tv = { verifyLo, verifyHi };
    if (CertCompareFileTime(&tv, &nb) < 0) {
        return -1;
    }
    if (CertCompareFileTime(&tv, &na) > 0) {
        return 1;
    }
    return 0;
}

/* ========================================================================
 * Minimal X.509 DER Certificate Parser (populates CERT_INFO for store ops)
 * ======================================================================== */

static BOOL parse_alg_id(
    const BYTE *pb,
    DWORD cb,
    CHAR *oidOut,
    DWORD oidCap,
    CRYPT_ALGORITHM_IDENTIFIER *pAlg)
{
    BYTE tag = 0;
    DWORD off = 0, len = 0, tot = 0;
    const BYTE *inner;
    DWORD innerLen;
    DWORD cch;

    if (!Asn1ReadTlv(pb, cb, &tag, &off, &len, &tot) || tag != ASN1_TAG_SEQUENCE) {
        return FALSE;
    }
    inner = pb + off;
    innerLen = len;

    if (!Asn1ReadTlv(inner, innerLen, &tag, &off, &len, &tot) || tag != ASN1_TAG_OID) {
        return FALSE;
    }
    cch = oidCap;
    if (!CryptOidDerToDot(inner + off, len, oidOut, &cch)) {
        return FALSE;
    }
    pAlg->pszObjId = oidOut;

    if (tot < innerLen) {
        pAlg->Parameters.pbData = (BYTE *)(inner + tot);
        pAlg->Parameters.cbData = innerLen - tot;
    } else {
        pAlg->Parameters.pbData = NULL;
        pAlg->Parameters.cbData = 0U;
    }
    return TRUE;
}

static BOOL parse_x509_into_slot(CERT_SLOT *slot, DWORD cbCert) {
    BYTE *pb = slot->der;
    BYTE tag = 0;
    DWORD off = 0, len = 0, tot = 0;
    BYTE *tbs;
    DWORD tbsLen;
    DWORD pos = 0;
    DWORD i;

    slot->parsed_ok = FALSE;
    c32_memset(&slot->info, 0, (DWORD)sizeof(CERT_INFO));

    /* Outer Certificate SEQUENCE and TBSCertificate SEQUENCE */
    {
        DWORD outerOff = 0, outerLen = 0, outerTot = 0;
        if (!Asn1ReadTlv(pb, cbCert, &tag, &outerOff, &outerLen, &outerTot) ||
            tag != ASN1_TAG_SEQUENCE) {
            return FALSE;
        }
        if (!Asn1ReadTlv(pb + outerOff, outerLen, &tag, &off, &len, &tot) ||
            tag != ASN1_TAG_SEQUENCE) {
            return FALSE;
        }
        tbs = pb + outerOff + off;
        tbsLen = len;
    }

    /* Optional [0] EXPLICIT version */
    if (pos < tbsLen && tbs[pos] == ASN1_TAG_CTX_0) {
        DWORD vOff = 0, vLen = 0, vTot = 0;
        if (!Asn1ReadTlv(tbs + pos, tbsLen - pos, &tag, &off, &len, &tot)) {
            return FALSE;
        }
        if (Asn1ReadTlv(tbs + pos + off, len, &tag, &vOff, &vLen, &vTot) &&
            tag == ASN1_TAG_INTEGER && vLen == 1U) {
            slot->info.dwVersion = (DWORD)tbs[pos + off + vOff];
        }
        pos += tot;
    }

    /* serialNumber INTEGER (store little-endian like Win32) */
    if (!Asn1ReadTlv(tbs + pos, tbsLen - pos, &tag, &off, &len, &tot) ||
        tag != ASN1_TAG_INTEGER) {
        return FALSE;
    }
    {
        DWORD slen = (len <= CRYPT32_MAX_SERIAL_BYTES) ? len : CRYPT32_MAX_SERIAL_BYTES;
        for (i = 0U; i < slen; i++) {
            slot->serial_le[i] = tbs[pos + off + len - 1U - i];
        }
        slot->info.SerialNumber.pbData = slot->serial_le;
        slot->info.SerialNumber.cbData = slen;
    }
    pos += tot;

    /* signature AlgorithmIdentifier */
    if (!Asn1ReadTlv(tbs + pos, tbsLen - pos, &tag, &off, &len, &tot) ||
        tag != ASN1_TAG_SEQUENCE) {
        return FALSE;
    }
    if (!parse_alg_id(tbs + pos, tot, slot->sig_oid, CRYPT32_MAX_OID_STR,
                      &slot->info.SignatureAlgorithm)) {
        return FALSE;
    }
    pos += tot;

    /* issuer Name (keep raw DER TLV) */
    if (!Asn1ReadTlv(tbs + pos, tbsLen - pos, &tag, &off, &len, &tot) ||
        tag != ASN1_TAG_SEQUENCE) {
        return FALSE;
    }
    slot->info.Issuer.pbData = tbs + pos;
    slot->info.Issuer.cbData = tot;
    pos += tot;

    /* validity SEQUENCE { notBefore, notAfter } */
    if (!Asn1ReadTlv(tbs + pos, tbsLen - pos, &tag, &off, &len, &tot) ||
        tag != ASN1_TAG_SEQUENCE) {
        return FALSE;
    }
    {
        const BYTE *val = tbs + pos + off;
        DWORD valLen = len;
        DWORD tOff = 0, tLen = 0, tTot = 0, firstTot = 0;
        BYTE tTag = 0;
        if (!Asn1ReadTlv(val, valLen, &tTag, &tOff, &tLen, &firstTot)) {
            return FALSE;
        }
        if (!CertParseTimeToFileTime(val + tOff, tLen, tTag, &slot->info.NotBefore)) {
            return FALSE;
        }
        if (!Asn1ReadTlv(val + firstTot, valLen - firstTot, &tTag, &tOff, &tLen, &tTot)) {
            return FALSE;
        }
        if (!CertParseTimeToFileTime(val + firstTot + tOff, tLen, tTag, &slot->info.NotAfter)) {
            return FALSE;
        }
    }
    pos += tot;

    /* subject Name (keep raw DER TLV) */
    if (!Asn1ReadTlv(tbs + pos, tbsLen - pos, &tag, &off, &len, &tot) ||
        tag != ASN1_TAG_SEQUENCE) {
        return FALSE;
    }
    slot->info.Subject.pbData = tbs + pos;
    slot->info.Subject.cbData = tot;
    pos += tot;

    /* subjectPublicKeyInfo SEQUENCE { algorithm, subjectPublicKey BIT STRING } */
    if (pos < tbsLen &&
        Asn1ReadTlv(tbs + pos, tbsLen - pos, &tag, &off, &len, &tot) &&
        tag == ASN1_TAG_SEQUENCE) {
        const BYTE *spki = tbs + pos + off;
        DWORD spkiLen = len;
        DWORD aOff = 0, aLen = 0, aTot = 0;
        if (Asn1ReadTlv(spki, spkiLen, &tag, &aOff, &aLen, &aTot) &&
            tag == ASN1_TAG_SEQUENCE) {
            parse_alg_id(spki, aTot, slot->pubkey_oid, CRYPT32_MAX_OID_STR,
                         &slot->info.SubjectPublicKeyInfo.Algorithm);
            if (aTot < spkiLen &&
                Asn1ReadTlv(spki + aTot, spkiLen - aTot, &tag, &aOff, &aLen, &aTot) &&
                tag == ASN1_TAG_BIT_STRING && aLen >= 1U) {
                slot->info.SubjectPublicKeyInfo.PublicKey.cUnusedBits =
                    (DWORD)spki[spkiLen - aLen];
                slot->info.SubjectPublicKeyInfo.PublicKey.pbData =
                    (BYTE *)(spki + spkiLen - aLen + 1U);
                slot->info.SubjectPublicKeyInfo.PublicKey.cbData = aLen - 1U;
            }
        }
    }

    slot->parsed_ok = TRUE;
    return TRUE;
}

/* ========================================================================
 * Certificate Memory Store Pool
 * Ported from ds/security/cryptoapi/pki/certstor/newstor.cpp
 * ======================================================================== */

static DWORD handle_to_store_index(HCERTSTORE hStore, BOOL *ok) {
    DWORD idx = (DWORD)(uintptr_t)hStore;
    if (idx == 0U || idx > CRYPT32_MAX_STORES || !g_stores[idx - 1U].in_use) {
        *ok = FALSE;
        return 0U;
    }
    *ok = TRUE;
    return idx - 1U;
}

static CERT_SLOT *ctx_to_slot(const CERT_CONTEXT *pCtx) {
    DWORD i;
    if (!pCtx) {
        return NULL;
    }
    for (i = 0U; i < CRYPT32_MAX_CERTS; i++) {
        if (g_certs[i].in_use && &g_certs[i].ctx == pCtx) {
            return &g_certs[i];
        }
    }
    return NULL;
}

WASM_EXPORT HCERTSTORE CertOpenStore(
    DWORD dwStoreProvider,
    DWORD dwMsgAndCertEncodingType,
    DWORD hCryptProv,
    DWORD dwFlags,
    const void *pvPara)
{
    DWORD i;
    (void)dwMsgAndCertEncodingType;
    (void)hCryptProv;
    (void)pvPara;

    if (dwStoreProvider != CERT_STORE_PROV_MEMORY) {
        g_last_error = ERROR_NOT_SUPPORTED;
        return NULL;
    }
    for (i = 0U; i < CRYPT32_MAX_STORES; i++) {
        if (!g_stores[i].in_use) {
            g_stores[i].in_use = TRUE;
            g_stores[i].flags = dwFlags;
            g_stores[i].cert_count = 0U;
            g_last_error = ERROR_SUCCESS;
            return (HCERTSTORE)(uintptr_t)(i + 1U);
        }
    }
    g_last_error = ERROR_OUTOFMEMORY;
    return NULL;
}

WASM_EXPORT BOOL CertCloseStore(HCERTSTORE hCertStore, DWORD dwFlags) {
    BOOL ok = FALSE;
    DWORD sidx = handle_to_store_index(hCertStore, &ok);
    DWORD i;
    (void)dwFlags;

    if (!ok) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0U; i < CRYPT32_MAX_CERTS; i++) {
        if (g_certs[i].in_use && g_certs[i].store_index == sidx) {
            c32_memset(&g_certs[i], 0, (DWORD)sizeof(CERT_SLOT));
        }
    }
    g_stores[sidx].in_use = FALSE;
    g_stores[sidx].flags = 0U;
    g_stores[sidx].cert_count = 0U;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD CertGetStoreCount(HCERTSTORE hCertStore) {
    BOOL ok = FALSE;
    DWORD sidx = handle_to_store_index(hCertStore, &ok);
    if (!ok) {
        return 0U;
    }
    return g_stores[sidx].cert_count;
}

WASM_EXPORT BOOL CertAddEncodedCertificateToStore(
    HCERTSTORE hCertStore,
    DWORD dwCertEncodingType,
    const BYTE *pbCertEncoded,
    DWORD cbCertEncoded,
    DWORD dwAddDisposition,
    CERT_CONTEXT **ppCertContext)
{
    BOOL ok = FALSE;
    DWORD sidx = handle_to_store_index(hCertStore, &ok);
    BYTE hash[20];
    DWORD i;
    CERT_SLOT *existing = NULL;
    CERT_SLOT *slot = NULL;

    if (!ok || !pbCertEncoded || cbCertEncoded == 0U ||
        cbCertEncoded > CRYPT32_MAX_CERT_BYTES) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    sha1_compute(pbCertEncoded, cbCertEncoded, hash);

    if (dwAddDisposition != CERT_STORE_ADD_ALWAYS) {
        for (i = 0U; i < CRYPT32_MAX_CERTS; i++) {
            if (g_certs[i].in_use && !g_certs[i].deleted &&
                g_certs[i].store_index == sidx &&
                c32_memcmp(g_certs[i].sha1, hash, 20U) == 0) {
                existing = &g_certs[i];
                break;
            }
        }
    }

    if (existing) {
        if (dwAddDisposition == CERT_STORE_ADD_NEW) {
            g_last_error = CRYPT_E_EXISTS;
            return FALSE;
        }
        if (dwAddDisposition == CERT_STORE_ADD_USE_EXISTING ||
            dwAddDisposition == CERT_STORE_ADD_NEWER ||
            dwAddDisposition == CERT_STORE_ADD_NEWER_INHERIT_PROPERTIES) {
            if (ppCertContext) {
                existing->ref_count++;
                *ppCertContext = &existing->ctx;
            }
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
        slot = existing;
    } else {
        for (i = 0U; i < CRYPT32_MAX_CERTS; i++) {
            if (!g_certs[i].in_use) {
                slot = &g_certs[i];
                break;
            }
        }
        if (!slot) {
            g_last_error = ERROR_OUTOFMEMORY;
            return FALSE;
        }
        c32_memset(slot, 0, (DWORD)sizeof(CERT_SLOT));
        slot->in_use = TRUE;
        slot->store_index = sidx;
        slot->ref_count = 1U;
        g_stores[sidx].cert_count++;
    }

    c32_memcpy(slot->der, pbCertEncoded, cbCertEncoded);
    c32_memcpy(slot->sha1, hash, 20U);
    slot->ctx.dwCertEncodingType = dwCertEncodingType;
    slot->ctx.pbCertEncoded = slot->der;
    slot->ctx.cbCertEncoded = cbCertEncoded;
    slot->ctx.pCertInfo = &slot->info;
    slot->ctx.hCertStore = hCertStore;
    parse_x509_into_slot(slot, cbCertEncoded);

    if (ppCertContext) {
        slot->ref_count++;
        *ppCertContext = &slot->ctx;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT CERT_CONTEXT *CertEnumCertificatesInStore(
    HCERTSTORE hCertStore,
    const CERT_CONTEXT *pPrevCertContext)
{
    BOOL ok = FALSE;
    DWORD sidx = handle_to_store_index(hCertStore, &ok);
    DWORD start = 0U;
    DWORD i;

    if (!ok) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return NULL;
    }
    if (pPrevCertContext) {
        CERT_SLOT *prev = ctx_to_slot(pPrevCertContext);
        if (!prev || prev->store_index != sidx) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return NULL;
        }
        start = (DWORD)(prev - g_certs) + 1U;
    }

    for (i = start; i < CRYPT32_MAX_CERTS; i++) {
        if (g_certs[i].in_use && !g_certs[i].deleted &&
            g_certs[i].store_index == sidx) {
            g_certs[i].ref_count++;
            g_last_error = ERROR_SUCCESS;
            return &g_certs[i].ctx;
        }
    }

    g_last_error = CRYPT_E_NOT_FOUND;
    return NULL;
}

WASM_EXPORT CERT_CONTEXT *CertFindCertificateInStore(
    HCERTSTORE hCertStore,
    DWORD dwCertEncodingType,
    DWORD dwFindFlags,
    DWORD dwFindType,
    const void *pvFindPara,
    const CERT_CONTEXT *pPrevCertContext)
{
    BOOL ok = FALSE;
    DWORD sidx = handle_to_store_index(hCertStore, &ok);
    DWORD start = 0U;
    DWORD i;
    (void)dwFindFlags;

    if (!ok) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return NULL;
    }
    if (pPrevCertContext) {
        CERT_SLOT *prev = ctx_to_slot(pPrevCertContext);
        if (!prev || prev->store_index != sidx) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return NULL;
        }
        start = (DWORD)(prev - g_certs) + 1U;
    }

    for (i = start; i < CRYPT32_MAX_CERTS; i++) {
        CERT_SLOT *s = &g_certs[i];
        BOOL match = FALSE;
        if (!s->in_use || s->deleted || s->store_index != sidx) {
            continue;
        }
        switch (dwFindType) {
            case CERT_FIND_ANY:
                match = TRUE;
                break;
            case CERT_FIND_SHA1_HASH: {
                const CRYPT_HASH_BLOB *hb = (const CRYPT_HASH_BLOB *)pvFindPara;
                if (hb && hb->pbData && hb->cbData == 20U &&
                    c32_memcmp(s->sha1, hb->pbData, 20U) == 0) {
                    match = TRUE;
                }
                break;
            }
            case CERT_FIND_SUBJECT_NAME: {
                const CERT_NAME_BLOB *nb = (const CERT_NAME_BLOB *)pvFindPara;
                if (s->parsed_ok && nb &&
                    CertCompareCertificateName(dwCertEncodingType,
                                               &s->info.Subject, nb)) {
                    match = TRUE;
                }
                break;
            }
            case CERT_FIND_ISSUER_NAME: {
                const CERT_NAME_BLOB *nb = (const CERT_NAME_BLOB *)pvFindPara;
                if (s->parsed_ok && nb &&
                    CertCompareCertificateName(dwCertEncodingType,
                                               &s->info.Issuer, nb)) {
                    match = TRUE;
                }
                break;
            }
            case CERT_FIND_SUBJECT_CERT: {
                const CERT_INFO *ci = (const CERT_INFO *)pvFindPara;
                if (s->parsed_ok && ci &&
                    CertCompareCertificate(dwCertEncodingType, &s->info, ci)) {
                    match = TRUE;
                }
                break;
            }
            case CERT_FIND_ISSUER_OF: {
                const CERT_CONTEXT *child = (const CERT_CONTEXT *)pvFindPara;
                if (s->parsed_ok && child && child->pCertInfo &&
                    CertCompareCertificateName(dwCertEncodingType,
                                               &s->info.Subject,
                                               &child->pCertInfo->Issuer)) {
                    match = TRUE;
                }
                break;
            }
            case CERT_FIND_PUBLIC_KEY: {
                const CERT_PUBLIC_KEY_INFO *pk =
                    (const CERT_PUBLIC_KEY_INFO *)pvFindPara;
                if (s->parsed_ok && pk &&
                    CertComparePublicKeyInfo(dwCertEncodingType,
                                             &s->info.SubjectPublicKeyInfo, pk)) {
                    match = TRUE;
                }
                break;
            }
            case CERT_FIND_EXISTING: {
                const CERT_CONTEXT *target = (const CERT_CONTEXT *)pvFindPara;
                if (target && target->pbCertEncoded &&
                    target->cbCertEncoded == s->ctx.cbCertEncoded &&
                    c32_memcmp(target->pbCertEncoded, s->der,
                               s->ctx.cbCertEncoded) == 0) {
                    match = TRUE;
                }
                break;
            }
            default:
                g_last_error = ERROR_NOT_SUPPORTED;
                return NULL;
        }
        if (match) {
            s->ref_count++;
            g_last_error = ERROR_SUCCESS;
            return &s->ctx;
        }
    }

    g_last_error = CRYPT_E_NOT_FOUND;
    return NULL;
}

WASM_EXPORT CERT_CONTEXT *CertDuplicateCertificateContext(
    const CERT_CONTEXT *pCertContext)
{
    CERT_SLOT *slot = ctx_to_slot(pCertContext);
    if (!slot) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return NULL;
    }
    slot->ref_count++;
    g_last_error = ERROR_SUCCESS;
    return &slot->ctx;
}

WASM_EXPORT BOOL CertFreeCertificateContext(const CERT_CONTEXT *pCertContext) {
    CERT_SLOT *slot = ctx_to_slot(pCertContext);
    if (!slot) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (slot->ref_count > 0U) {
        slot->ref_count--;
    }
    if (slot->deleted && slot->ref_count == 0U) {
        c32_memset(slot, 0, (DWORD)sizeof(CERT_SLOT));
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CertDeleteCertificateFromStore(
    const CERT_CONTEXT *pCertContext)
{
    CERT_SLOT *slot = ctx_to_slot(pCertContext);
    if (!slot || slot->deleted) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    slot->deleted = TRUE;
    if (g_stores[slot->store_index].cert_count > 0U) {
        g_stores[slot->store_index].cert_count--;
    }
    if (slot->ref_count > 0U) {
        slot->ref_count--;
    }
    if (slot->ref_count == 0U) {
        c32_memset(slot, 0, (DWORD)sizeof(CERT_SLOT));
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}
