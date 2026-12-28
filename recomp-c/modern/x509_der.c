/*
 * Standalone ITU-T X.690 ASN.1 DER and RFC 5280 X.509 certificate parser
 * (backing crypt32.dll / wintrust.dll) for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - ITU-T X.690 (02/2021) / ISO/IEC 8825-1:
 *       * Strict DER TLV decoding: rejects indefinite lengths (0x80),
 *         non-minimal long-form lengths, non-minimal long-form tags,
 *         leading continuation 0x80 octets, and truncated/overflowing spans.
 *       * Strict DER INTEGER, BOOLEAN, BIT STRING, and OID checks.
 *   - RFC 5280 (Internet X.509 Public Key Infrastructure Certificate):
 *       * Certificate, TBSCertificate, AlgorithmIdentifier, Name/RDN,
 *         Validity (UTCTime / GeneralizedTime), SubjectPublicKeyInfo,
 *         Extensions (BasicConstraints, KeyUsage, SubjectAltName, ExtKeyUsage).
 *
 * Notes:
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - Zero imports, zero warnings, plain ASCII only.
 *   - All 8-bit parameters use BYTE (uint8_t) to avoid signed-char ABI traps.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;
typedef int64_t  INT64;

/* ---- Error codes ---- */

#define X509_OK                     0
#define X509_ERR_BADARGS            (-1)
#define X509_ERR_TRUNCATED          (-2)
#define X509_ERR_OVERFLOW           (-3)
#define X509_ERR_INDEFINITE_LEN     (-4)
#define X509_ERR_NON_MINIMAL_LEN    (-5)
#define X509_ERR_NON_MINIMAL_TAG    (-6)
#define X509_ERR_INVALID_TAG        (-7)
#define X509_ERR_INVALID_OID        (-8)
#define X509_ERR_INVALID_TIME       (-9)
#define X509_ERR_INVALID_BOOL       (-10)
#define X509_ERR_INVALID_INT        (-11)
#define X509_ERR_INVALID_BITSTR     (-12)
#define X509_ERR_TRAILING_DATA      (-13)
#define X509_ERR_BAD_VERSION        (-14)
#define X509_ERR_BAD_VALIDITY       (-15)
#define X509_ERR_CAPACITY           (-16)
#define X509_ERR_NOT_FOUND          (-17)
#define X509_ERR_FORMAT             (-18)

/* ---- ITU-T X.690 tag classes and forms ---- */

#define DER_CLASS_MASK              0xC0u
#define DER_CLASS_UNIVERSAL         0x00u
#define DER_CLASS_APPLICATION       0x40u
#define DER_CLASS_CONTEXT           0x80u
#define DER_CLASS_PRIVATE           0xC0u

#define DER_FORM_CONSTRUCTED        0x20u
#define DER_FORM_PRIMITIVE          0x00u
#define DER_TAG_NUM_MASK            0x1Fu

#define DER_TAG_BOOLEAN             1u
#define DER_TAG_INTEGER             2u
#define DER_TAG_BIT_STRING          3u
#define DER_TAG_OCTET_STRING        4u
#define DER_TAG_NULL                5u
#define DER_TAG_OID                 6u
#define DER_TAG_UTF8_STRING         12u
#define DER_TAG_SEQUENCE            16u
#define DER_TAG_SET                 17u
#define DER_TAG_PRINTABLE_STRING    19u
#define DER_TAG_T61_STRING          20u
#define DER_TAG_IA5_STRING          22u
#define DER_TAG_UTC_TIME            23u
#define DER_TAG_GENERALIZED_TIME    24u
#define DER_TAG_VISIBLE_STRING      26u
#define DER_TAG_BMP_STRING          30u

/* ---- Common OID identifiers ---- */

#define X509_OID_UNKNOWN            0u

/* DN attributes (2.5.4.*, pkcs9 emailAddress) */
#define X509_OID_CN                 1u
#define X509_OID_C                  2u
#define X509_OID_L                  3u
#define X509_OID_ST                 4u
#define X509_OID_O                  5u
#define X509_OID_OU                 6u
#define X509_OID_SERIAL_NUMBER      7u
#define X509_OID_EMAIL              8u

/* Public key and signature algorithms */
#define X509_OID_RSA                20u
#define X509_OID_MD5_RSA            21u
#define X509_OID_SHA1_RSA           22u
#define X509_OID_SHA256_RSA         23u
#define X509_OID_SHA384_RSA         24u
#define X509_OID_SHA512_RSA         25u
#define X509_OID_EC_PUBLIC_KEY      26u
#define X509_OID_ECDSA_SHA256       27u
#define X509_OID_ECDSA_SHA384       28u
#define X509_OID_ECDSA_SHA512       29u
#define X509_OID_ED25519            30u
#define X509_OID_ED448              31u
#define X509_OID_PRIME256V1         32u
#define X509_OID_SECP384R1          33u
#define X509_OID_SECP521R1          34u

/* X.509 v3 Extensions */
#define X509_OID_EXT_SKI            40u
#define X509_OID_EXT_KEY_USAGE      41u
#define X509_OID_EXT_SAN            42u
#define X509_OID_EXT_IAN            43u
#define X509_OID_EXT_BASIC_CONSTR   44u
#define X509_OID_EXT_CRL_DP         45u
#define X509_OID_EXT_CERT_POLICIES  46u
#define X509_OID_EXT_AKI            47u
#define X509_OID_EXT_EKU            48u
#define X509_OID_EXT_AIA            49u

/* Extended Key Usage (EKU) */
#define X509_OID_EKU_SERVER_AUTH    60u
#define X509_OID_EKU_CLIENT_AUTH    61u
#define X509_OID_EKU_CODE_SIGNING   62u
#define X509_OID_EKU_EMAIL_PROT     63u
#define X509_OID_EKU_TIMESTAMPING   64u
#define X509_OID_EKU_OCSP_SIGNING   65u

/* KeyUsage bitmask (RFC 5280 4.2.1.3) */
#define X509_KU_DIGITAL_SIGNATURE   0x0001u
#define X509_KU_NON_REPUDIATION     0x0002u
#define X509_KU_KEY_ENCIPHERMENT    0x0004u
#define X509_KU_DATA_ENCIPHERMENT   0x0008u
#define X509_KU_KEY_AGREEMENT       0x0010u
#define X509_KU_KEY_CERT_SIGN       0x0020u
#define X509_KU_CRL_SIGN            0x0040u
#define X509_KU_ENCIPHER_ONLY       0x0080u
#define X509_KU_DECIPHER_ONLY       0x0100u

/* EKU bitmask */
#define X509_EKU_BIT_SERVER_AUTH    0x0001u
#define X509_EKU_BIT_CLIENT_AUTH    0x0002u
#define X509_EKU_BIT_CODE_SIGNING   0x0004u
#define X509_EKU_BIT_EMAIL_PROT     0x0008u
#define X509_EKU_BIT_TIMESTAMPING   0x0010u
#define X509_EKU_BIT_OCSP_SIGNING   0x0020u

/* SAN GeneralName types (RFC 5280 4.2.1.6) */
#define X509_SAN_EMAIL              1u
#define X509_SAN_DNS                2u
#define X509_SAN_URI                6u
#define X509_SAN_IP                 7u

/* ---- Static buffer limits ---- */

#define X509_INPUT_CAP              16384u
#define X509_OUTPUT_CAP             4096u
#define X509_MAX_RDNS               24u
#define X509_MAX_EXTS               32u
#define X509_MAX_SANS               32u
#define X509_MAX_EKUS               16u
#define X509_MAX_OID_TEXT           128u

/* ---- Internal structures ---- */

typedef struct {
    BYTE  tag_class;
    BYTE  constructed;
    DWORD tag_num;
    DWORD header_len;
    DWORD content_off;
    DWORD content_len;
    DWORD total_len;
} DerTlv;

typedef struct {
    DWORD oid_id;
    DWORD oid_off;
    DWORD oid_len;
    DWORD val_off;
    DWORD val_len;
    DWORD val_tag;
} X509Rdn;

typedef struct {
    DWORD oid_id;
    DWORD oid_off;
    DWORD oid_len;
    BYTE  critical;
    DWORD val_off;
    DWORD val_len;
} X509Ext;

typedef struct {
    BYTE  type;
    DWORD off;
    DWORD len;
} X509San;

typedef struct {
    WORD year;
    BYTE month;
    BYTE day;
    BYTE hour;
    BYTE minute;
    BYTE second;
    BYTE is_generalized;
    INT64 unix_time;
} X509Time;

typedef struct {
    BYTE  parsed;
    DWORD input_len;

    /* Top-level Certificate spans */
    DWORD tbs_off;
    DWORD tbs_len;
    DWORD sig_alg_outer_id;
    DWORD sig_alg_outer_oid_off;
    DWORD sig_alg_outer_oid_len;
    DWORD sig_val_off;
    DWORD sig_val_len;
    BYTE  sig_val_unused_bits;

    /* TBSCertificate fields */
    DWORD version;              /* 1, 2, or 3 */
    DWORD serial_off;
    DWORD serial_len;
    DWORD sig_alg_id;
    DWORD sig_alg_oid_off;
    DWORD sig_alg_oid_len;
    DWORD sig_alg_params_off;
    DWORD sig_alg_params_len;

    /* Issuer / Subject */
    DWORD issuer_off;
    DWORD issuer_len;
    DWORD issuer_rdn_count;
    X509Rdn issuer_rdns[X509_MAX_RDNS];

    DWORD subject_off;
    DWORD subject_len;
    DWORD subject_rdn_count;
    X509Rdn subject_rdns[X509_MAX_RDNS];

    /* Validity */
    X509Time not_before;
    X509Time not_after;

    /* SubjectPublicKeyInfo */
    DWORD spki_off;
    DWORD spki_len;
    DWORD spki_alg_id;
    DWORD spki_alg_oid_off;
    DWORD spki_alg_oid_len;
    DWORD spki_alg_params_off;
    DWORD spki_alg_params_len;
    DWORD spki_key_off;
    DWORD spki_key_len;
    BYTE  spki_key_unused_bits;

    /* Extensions */
    DWORD ext_count;
    X509Ext exts[X509_MAX_EXTS];

    /* Parsed BasicConstraints */
    BYTE  has_basic_constraints;
    BYTE  bc_is_ca;
    BYTE  bc_has_path_len;
    DWORD bc_path_len;

    /* Parsed KeyUsage */
    BYTE  has_key_usage;
    DWORD key_usage_mask;

    /* Parsed ExtKeyUsage */
    BYTE  has_eku;
    DWORD eku_mask;
    DWORD eku_count;
    DWORD eku_ids[X509_MAX_EKUS];

    /* Parsed SubjectAltName */
    BYTE  has_san;
    DWORD san_count;
    X509San sans[X509_MAX_SANS];
} X509Cert;

/* ---- Static state ---- */

static BYTE     g_input[X509_INPUT_CAP];
static BYTE     g_output[X509_OUTPUT_CAP];
static X509Cert g_cert;
static DerTlv   g_last_tlv;
static X509Time g_last_time;

/* ---- Minimal freestanding helpers (zero imports) ---- */

static void mem_zero(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static void mem_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static int mem_eq(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen) {
    DWORD i;
    if (alen != blen) {
        return 0;
    }
    for (i = 0; i < alen; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

static DWORD str_copy_c(BYTE *dst, DWORD cap, const char *src) {
    DWORD i = 0;
    if (cap == 0) {
        return 0;
    }
    while (src[i] != '\0' && i + 1u < cap) {
        dst[i] = (BYTE)src[i];
        i++;
    }
    dst[i] = 0;
    return i;
}

/* ---- Strict ITU-T X.690 ASN.1 DER TLV decoder ---- */

static int der_decode_tlv_internal(const BYTE *buf, DWORD len, DWORD off, DerTlv *out) {
    DWORD pos;
    BYTE  first;
    BYTE  tag_class;
    BYTE  constructed;
    DWORD tag_num;
    BYTE  len_byte;
    DWORD content_len;
    DWORD header_len;

    if (!buf || !out || off >= len) {
        return X509_ERR_TRUNCATED;
    }

    pos = off;
    first = buf[pos++];
    tag_class = (BYTE)(first & DER_CLASS_MASK);
    constructed = (BYTE)((first & DER_FORM_CONSTRUCTED) ? 1u : 0u);
    tag_num = (DWORD)(first & DER_TAG_NUM_MASK);

    if (tag_num == DER_TAG_NUM_MASK) {
        /* Long-form tag number in base-128 */
        DWORD decoded = 0;
        DWORD count = 0;
        if (pos >= len) {
            return X509_ERR_TRUNCATED;
        }
        /* Reject non-minimal leading 0x80 continuation byte */
        if (buf[pos] == 0x80u) {
            return X509_ERR_NON_MINIMAL_TAG;
        }
        for (;;) {
            BYTE b;
            if (pos >= len) {
                return X509_ERR_TRUNCATED;
            }
            b = buf[pos++];
            count++;
            if (count > 5u) {
                return X509_ERR_OVERFLOW;
            }
            if (decoded > (0xFFFFFFFFu >> 7)) {
                return X509_ERR_OVERFLOW;
            }
            decoded = (decoded << 7) | (DWORD)(b & 0x7Fu);
            if ((b & 0x80u) == 0u) {
                break;
            }
        }
        /* X.690 8.1.2.4.2(c): tag numbers < 31 must use short form */
        if (decoded < 31u) {
            return X509_ERR_NON_MINIMAL_TAG;
        }
        tag_num = decoded;
    }

    if (pos >= len) {
        return X509_ERR_TRUNCATED;
    }

    len_byte = buf[pos++];
    if ((len_byte & 0x80u) == 0u) {
        content_len = (DWORD)len_byte;
    } else if (len_byte == 0x80u) {
        /* DER strictly forbids indefinite lengths */
        return X509_ERR_INDEFINITE_LEN;
    } else if (len_byte == 0xFFu) {
        /* X.690 8.1.3.5(c): 0xFF is reserved */
        return X509_ERR_INVALID_TAG;
    } else {
        DWORD nbytes = (DWORD)(len_byte & 0x7Fu);
        DWORD i;
        if (nbytes > 4u) {
            return X509_ERR_OVERFLOW;
        }
        if (nbytes > len - pos) {
            return X509_ERR_TRUNCATED;
        }
        /* X.690 10.1: reject leading zero byte (non-minimal long form) */
        if (buf[pos] == 0x00u) {
            return X509_ERR_NON_MINIMAL_LEN;
        }
        content_len = 0;
        for (i = 0; i < nbytes; i++) {
            content_len = (content_len << 8) | (DWORD)buf[pos++];
        }
        /* X.690 10.1: length < 128 must use short form */
        if (content_len < 128u) {
            return X509_ERR_NON_MINIMAL_LEN;
        }
    }

    header_len = pos - off;
    if (content_len > len - pos) {
        return X509_ERR_TRUNCATED;
    }
    if (header_len > 0xFFFFFFFFu - content_len) {
        return X509_ERR_OVERFLOW;
    }

    out->tag_class   = tag_class;
    out->constructed = constructed;
    out->tag_num     = tag_num;
    out->header_len  = header_len;
    out->content_off = pos;
    out->content_len = content_len;
    out->total_len   = header_len + content_len;
    return X509_OK;
}

static int der_expect(const BYTE *buf, DWORD len, DWORD off,
                      BYTE tag_class, BYTE constructed, DWORD tag_num,
                      DerTlv *out) {
    int rc = der_decode_tlv_internal(buf, len, off, out);
    if (rc != X509_OK) {
        return rc;
    }
    if (out->tag_class != tag_class ||
        out->constructed != constructed ||
        out->tag_num != tag_num) {
        return X509_ERR_INVALID_TAG;
    }
    return X509_OK;
}

static int der_validate_boolean(const BYTE *buf, DWORD content_off, DWORD content_len, BYTE *out_val) {
    BYTE b;
    if (content_len != 1u) {
        return X509_ERR_INVALID_BOOL;
    }
    b = buf[content_off];
    if (b != 0x00u && b != 0xFFu) {
        /* X.690 11.1: DER BOOLEAN must be 0x00 or 0xFF */
        return X509_ERR_INVALID_BOOL;
    }
    if (out_val) {
        *out_val = (b == 0xFFu) ? 1u : 0u;
    }
    return X509_OK;
}

static int der_validate_integer(const BYTE *buf, DWORD content_off, DWORD content_len) {
    if (content_len == 0u) {
        return X509_ERR_INVALID_INT;
    }
    if (content_len > 1u) {
        BYTE b0 = buf[content_off];
        BYTE b1 = buf[content_off + 1u];
        /* X.690 8.3.2: first 9 bits cannot be all 0s or all 1s */
        if ((b0 == 0x00u && (b1 & 0x80u) == 0u) ||
            (b0 == 0xFFu && (b1 & 0x80u) != 0u)) {
            return X509_ERR_INVALID_INT;
        }
    }
    return X509_OK;
}

static int der_read_uint32_nonneg(const BYTE *buf, DWORD content_off, DWORD content_len, DWORD *out) {
    DWORD i;
    DWORD val = 0;
    int rc = der_validate_integer(buf, content_off, content_len);
    if (rc != X509_OK) {
        return rc;
    }
    if (buf[content_off] & 0x80u) {
        return X509_ERR_INVALID_INT;
    }
    i = 0;
    if (buf[content_off] == 0x00u && content_len > 1u) {
        i = 1u;
    }
    if (content_len - i > 4u) {
        return X509_ERR_OVERFLOW;
    }
    for (; i < content_len; i++) {
        val = (val << 8) | (DWORD)buf[content_off + i];
    }
    *out = val;
    return X509_OK;
}

static int der_validate_bit_string(const BYTE *buf, DWORD content_off, DWORD content_len,
                                   BYTE *out_unused, DWORD *out_bits_off, DWORD *out_bits_len) {
    BYTE unused;
    if (content_len == 0u) {
        return X509_ERR_INVALID_BITSTR;
    }
    unused = buf[content_off];
    if (unused > 7u) {
        return X509_ERR_INVALID_BITSTR;
    }
    if (content_len == 1u) {
        if (unused != 0u) {
            return X509_ERR_INVALID_BITSTR;
        }
    } else if (unused > 0u) {
        BYTE last = buf[content_off + content_len - 1u];
        BYTE mask = (BYTE)((1u << unused) - 1u);
        /* X.690 11.2.1: unused trailing bits must be zero in DER */
        if ((last & mask) != 0u) {
            return X509_ERR_INVALID_BITSTR;
        }
    }
    if (out_unused)   *out_unused   = unused;
    if (out_bits_off) *out_bits_off = content_off + 1u;
    if (out_bits_len) *out_bits_len = content_len - 1u;
    return X509_OK;
}

/* ---- OID table & base-128 decoder ---- */

typedef struct {
    DWORD       id;
    BYTE        len;
    const char *name;
    BYTE        bytes[12];
} OidEntry;

static const OidEntry g_oid_table[] = {
    /* DN attributes */
    { X509_OID_CN,                3, "CN",                      { 0x55, 0x04, 0x03 } },
    { X509_OID_C,                 3, "C",                       { 0x55, 0x04, 0x06 } },
    { X509_OID_L,                 3, "L",                       { 0x55, 0x04, 0x07 } },
    { X509_OID_ST,                3, "ST",                      { 0x55, 0x04, 0x08 } },
    { X509_OID_O,                 3, "O",                       { 0x55, 0x04, 0x0A } },
    { X509_OID_OU,                3, "OU",                      { 0x55, 0x04, 0x0B } },
    { X509_OID_SERIAL_NUMBER,     3, "serialNumber",            { 0x55, 0x04, 0x05 } },
    { X509_OID_EMAIL,             9, "emailAddress",            { 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x01 } },

    /* Public key & signature algorithms */
    { X509_OID_RSA,               9, "rsaEncryption",           { 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x01 } },
    { X509_OID_MD5_RSA,           9, "md5WithRSAEncryption",    { 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x04 } },
    { X509_OID_SHA1_RSA,          9, "sha1WithRSAEncryption",   { 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x05 } },
    { X509_OID_SHA256_RSA,        9, "sha256WithRSAEncryption", { 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0B } },
    { X509_OID_SHA384_RSA,        9, "sha384WithRSAEncryption", { 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0C } },
    { X509_OID_SHA512_RSA,        9, "sha512WithRSAEncryption", { 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0D } },
    { X509_OID_EC_PUBLIC_KEY,     7, "id-ecPublicKey",          { 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01 } },
    { X509_OID_ECDSA_SHA256,      8, "ecdsa-with-SHA256",       { 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02 } },
    { X509_OID_ECDSA_SHA384,      8, "ecdsa-with-SHA384",       { 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x03 } },
    { X509_OID_ECDSA_SHA512,      8, "ecdsa-with-SHA512",       { 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x04 } },
    { X509_OID_ED25519,           3, "Ed25519",                 { 0x2B, 0x65, 0x70 } },
    { X509_OID_ED448,             3, "Ed448",                   { 0x2B, 0x65, 0x71 } },
    { X509_OID_PRIME256V1,        8, "prime256v1",              { 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07 } },
    { X509_OID_SECP384R1,         5, "secp384r1",               { 0x2B, 0x81, 0x04, 0x00, 0x22 } },
    { X509_OID_SECP521R1,         5, "secp521r1",               { 0x2B, 0x81, 0x04, 0x00, 0x23 } },

    /* X.509 v3 Extensions */
    { X509_OID_EXT_SKI,           3, "subjectKeyIdentifier",    { 0x55, 0x1D, 0x0E } },
    { X509_OID_EXT_KEY_USAGE,     3, "keyUsage",                { 0x55, 0x1D, 0x0F } },
    { X509_OID_EXT_SAN,           3, "subjectAltName",          { 0x55, 0x1D, 0x11 } },
    { X509_OID_EXT_IAN,           3, "issuerAltName",           { 0x55, 0x1D, 0x12 } },
    { X509_OID_EXT_BASIC_CONSTR,  3, "basicConstraints",        { 0x55, 0x1D, 0x13 } },
    { X509_OID_EXT_CRL_DP,        3, "cRLDistributionPoints",   { 0x55, 0x1D, 0x1F } },
    { X509_OID_EXT_CERT_POLICIES, 3, "certificatePolicies",     { 0x55, 0x1D, 0x20 } },
    { X509_OID_EXT_AKI,           3, "authorityKeyIdentifier",  { 0x55, 0x1D, 0x23 } },
    { X509_OID_EXT_EKU,           3, "extKeyUsage",             { 0x55, 0x1D, 0x25 } },
    { X509_OID_EXT_AIA,           8, "authorityInfoAccess",     { 0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x01, 0x01 } },

    /* EKU purposes */
    { X509_OID_EKU_SERVER_AUTH,   8, "serverAuth",              { 0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01 } },
    { X509_OID_EKU_CLIENT_AUTH,   8, "clientAuth",              { 0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x02 } },
    { X509_OID_EKU_CODE_SIGNING,  8, "codeSigning",             { 0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x03 } },
    { X509_OID_EKU_EMAIL_PROT,    8, "emailProtection",         { 0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x04 } },
    { X509_OID_EKU_TIMESTAMPING,  8, "timeStamping",            { 0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x08 } },
    { X509_OID_EKU_OCSP_SIGNING,  8, "OCSPSigning",             { 0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x09 } }
};

#define OID_TABLE_LEN ((DWORD)(sizeof(g_oid_table) / sizeof(g_oid_table[0])))

static DWORD oid_identify_internal(const BYTE *buf, DWORD len) {
    DWORD i;
    for (i = 0; i < OID_TABLE_LEN; i++) {
        if (mem_eq(buf, len, g_oid_table[i].bytes, (DWORD)g_oid_table[i].len)) {
            return g_oid_table[i].id;
        }
    }
    return X509_OID_UNKNOWN;
}

static int fmt_u64(BYTE *dst, DWORD cap, DWORD *pos, QWORD val) {
    BYTE tmp[24];
    DWORD n = 0;
    DWORD i;
    if (val == 0) {
        tmp[n++] = (BYTE)'0';
    } else {
        while (val > 0 && n < 24u) {
            tmp[n++] = (BYTE)('0' + (val % 10u));
            val /= 10u;
        }
    }
    if (*pos + n >= cap) {
        return X509_ERR_CAPACITY;
    }
    for (i = 0; i < n; i++) {
        dst[(*pos)++] = tmp[n - 1u - i];
    }
    dst[*pos] = 0;
    return X509_OK;
}

static int oid_format_internal(const BYTE *oid, DWORD oid_len, BYTE *dst, DWORD cap, DWORD *out_len) {
    DWORD i = 0;
    DWORD pos = 0;
    QWORD first_arc;
    QWORD arc0;
    QWORD arc1;
    int rc;

    if (!oid || !dst || cap < 2u || oid_len == 0u) {
        return X509_ERR_INVALID_OID;
    }

    /* Decode first subidentifier (base-128) */
    if (oid[0] == 0x80u) {
        return X509_ERR_INVALID_OID;
    }
    first_arc = 0;
    for (;;) {
        BYTE b;
        if (i >= oid_len) {
            return X509_ERR_INVALID_OID;
        }
        b = oid[i++];
        if (first_arc > (0xFFFFFFFFFFFFFFFFULL >> 7)) {
            return X509_ERR_OVERFLOW;
        }
        first_arc = (first_arc << 7) | (QWORD)(b & 0x7Fu);
        if ((b & 0x80u) == 0u) {
            break;
        }
    }

    if (first_arc < 40u) {
        arc0 = 0;
        arc1 = first_arc;
    } else if (first_arc < 80u) {
        arc0 = 1;
        arc1 = first_arc - 40u;
    } else {
        arc0 = 2;
        arc1 = first_arc - 80u;
    }

    rc = fmt_u64(dst, cap, &pos, arc0);
    if (rc != X509_OK) return rc;
    if (pos + 1u >= cap) return X509_ERR_CAPACITY;
    dst[pos++] = (BYTE)'.';
    rc = fmt_u64(dst, cap, &pos, arc1);
    if (rc != X509_OK) return rc;

    while (i < oid_len) {
        QWORD sub = 0;
        /* X.690 8.19.2: leading 0x80 in subidentifier is invalid */
        if (oid[i] == 0x80u) {
            return X509_ERR_INVALID_OID;
        }
        for (;;) {
            BYTE b;
            if (i >= oid_len) {
                return X509_ERR_INVALID_OID;
            }
            b = oid[i++];
            if (sub > (0xFFFFFFFFFFFFFFFFULL >> 7)) {
                return X509_ERR_OVERFLOW;
            }
            sub = (sub << 7) | (QWORD)(b & 0x7Fu);
            if ((b & 0x80u) == 0u) {
                break;
            }
        }
        if (pos + 1u >= cap) return X509_ERR_CAPACITY;
        dst[pos++] = (BYTE)'.';
        rc = fmt_u64(dst, cap, &pos, sub);
        if (rc != X509_OK) return rc;
    }

    dst[pos] = 0;
    if (out_len) {
        *out_len = pos;
    }
    return X509_OK;
}

static int oid_validate_internal(const BYTE *oid, DWORD oid_len) {
    DWORD i = 0;
    if (!oid || oid_len == 0u) {
        return X509_ERR_INVALID_OID;
    }
    while (i < oid_len) {
        QWORD sub = 0;
        if (oid[i] == 0x80u) {
            return X509_ERR_INVALID_OID;
        }
        for (;;) {
            BYTE b;
            if (i >= oid_len) {
                return X509_ERR_INVALID_OID;
            }
            b = oid[i++];
            if (sub > (0xFFFFFFFFFFFFFFFFULL >> 7)) {
                return X509_ERR_OVERFLOW;
            }
            sub = (sub << 7) | (QWORD)(b & 0x7Fu);
            if ((b & 0x80u) == 0u) {
                break;
            }
        }
    }
    return X509_OK;
}

/* ---- UTCTime & GeneralizedTime parser (RFC 5280 4.1.2.5) ---- */

static int parse_digits(const BYTE *buf, DWORD off, DWORD count, DWORD *out) {
    DWORD i;
    DWORD v = 0;
    for (i = 0; i < count; i++) {
        BYTE c = buf[off + i];
        if (c < (BYTE)'0' || c > (BYTE)'9') {
            return X509_ERR_INVALID_TIME;
        }
        v = v * 10u + (DWORD)(c - (BYTE)'0');
    }
    *out = v;
    return X509_OK;
}

static int is_leap_year(WORD y) {
    return ((y % 4u == 0u) && (y % 100u != 0u)) || (y % 400u == 0u);
}

static BYTE days_in_month(WORD y, BYTE m) {
    static const BYTE mdays[12] = { 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 };
    if (m < 1u || m > 12u) {
        return 0;
    }
    if (m == 2u && is_leap_year(y)) {
        return 29u;
    }
    return mdays[m - 1u];
}

static INT64 civil_to_unix(WORD year, BYTE month, BYTE day, BYTE hour, BYTE minute, BYTE second) {
    INT64 y = (INT64)year - (month <= 2u ? 1 : 0);
    INT64 era = (y >= 0 ? y : y - 399) / 400;
    INT64 yoe = y - era * 400;
    INT64 m = (INT64)month;
    INT64 doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + (INT64)day - 1;
    INT64 doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    INT64 days = era * 146097 + doe - 719468;
    return days * 86400LL + (INT64)hour * 3600LL + (INT64)minute * 60LL + (INT64)second;
}

static int parse_time_internal(const BYTE *buf, DWORD off, DWORD len, BYTE is_gen, X509Time *out) {
    DWORD year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
    DWORD p = off;
    BYTE  dim;

    if (!buf || !out) {
        return X509_ERR_BADARGS;
    }

    if (is_gen) {
        if (len != 15u || buf[off + 14u] != (BYTE)'Z') {
            return X509_ERR_INVALID_TIME;
        }
        if (parse_digits(buf, p, 4u, &year) != X509_OK) return X509_ERR_INVALID_TIME;
        p += 4u;
    } else {
        DWORD yy = 0;
        if (len != 13u || buf[off + 12u] != (BYTE)'Z') {
            return X509_ERR_INVALID_TIME;
        }
        if (parse_digits(buf, p, 2u, &yy) != X509_OK) return X509_ERR_INVALID_TIME;
        year = (yy >= 50u) ? (1900u + yy) : (2000u + yy);
        p += 2u;
    }

    if (parse_digits(buf, p, 2u, &month) != X509_OK) return X509_ERR_INVALID_TIME;
    p += 2u;
    if (parse_digits(buf, p, 2u, &day) != X509_OK) return X509_ERR_INVALID_TIME;
    p += 2u;
    if (parse_digits(buf, p, 2u, &hour) != X509_OK) return X509_ERR_INVALID_TIME;
    p += 2u;
    if (parse_digits(buf, p, 2u, &minute) != X509_OK) return X509_ERR_INVALID_TIME;
    p += 2u;
    if (parse_digits(buf, p, 2u, &second) != X509_OK) return X509_ERR_INVALID_TIME;

    if (month < 1u || month > 12u) return X509_ERR_INVALID_TIME;
    dim = days_in_month((WORD)year, (BYTE)month);
    if (day < 1u || day > dim) return X509_ERR_INVALID_TIME;
    if (hour > 23u || minute > 59u || second > 59u) return X509_ERR_INVALID_TIME;

    out->year = (WORD)year;
    out->month = (BYTE)month;
    out->day = (BYTE)day;
    out->hour = (BYTE)hour;
    out->minute = (BYTE)minute;
    out->second = (BYTE)second;
    out->is_generalized = is_gen;
    out->unix_time = civil_to_unix((WORD)year, (BYTE)month, (BYTE)day,
                                   (BYTE)hour, (BYTE)minute, (BYTE)second);
    return X509_OK;
}

/* ---- X.509 component parsers ---- */

static int parse_alg_id(const BYTE *buf, DWORD len, DWORD off, DWORD *next_off,
                        DWORD *out_oid_id, DWORD *out_oid_off, DWORD *out_oid_len,
                        DWORD *out_params_off, DWORD *out_params_len) {
    DerTlv seq, oid, params;
    DWORD p, end;
    int rc;

    rc = der_expect(buf, len, off, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &seq);
    if (rc != X509_OK) return rc;
    end = seq.content_off + seq.content_len;
    p = seq.content_off;

    rc = der_expect(buf, end, p, DER_CLASS_UNIVERSAL, 0u, DER_TAG_OID, &oid);
    if (rc != X509_OK) return rc;
    rc = oid_validate_internal(buf + oid.content_off, oid.content_len);
    if (rc != X509_OK) return rc;

    *out_oid_id  = oid_identify_internal(buf + oid.content_off, oid.content_len);
    *out_oid_off = oid.content_off;
    *out_oid_len = oid.content_len;
    p += oid.total_len;

    *out_params_off = 0;
    *out_params_len = 0;
    if (p < end) {
        rc = der_decode_tlv_internal(buf, end, p, &params);
        if (rc != X509_OK) return rc;
        *out_params_off = p;
        *out_params_len = params.total_len;
        p += params.total_len;
    }
    if (p != end) {
        return X509_ERR_TRAILING_DATA;
    }
    *next_off = end;
    return X509_OK;
}

static int parse_name(const BYTE *buf, DWORD len, DWORD off, DWORD *next_off,
                      DWORD *out_off, DWORD *out_len,
                      X509Rdn *rdns, DWORD max_rdns, DWORD *out_count) {
    DerTlv seq, rdn_set, atv, oid, val;
    DWORD p, end;
    DWORD count = 0;
    int rc;

    rc = der_expect(buf, len, off, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &seq);
    if (rc != X509_OK) return rc;

    *out_off = seq.content_off;
    *out_len = seq.content_len;
    p = seq.content_off;
    end = seq.content_off + seq.content_len;

    while (p < end) {
        DWORD sp, send;
        rc = der_expect(buf, end, p, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SET, &rdn_set);
        if (rc != X509_OK) return rc;
        sp = rdn_set.content_off;
        send = rdn_set.content_off + rdn_set.content_len;
        if (sp == send) {
            return X509_ERR_FORMAT;
        }
        while (sp < send) {
            DWORD ap, aend;
            rc = der_expect(buf, send, sp, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &atv);
            if (rc != X509_OK) return rc;
            ap = atv.content_off;
            aend = atv.content_off + atv.content_len;

            rc = der_expect(buf, aend, ap, DER_CLASS_UNIVERSAL, 0u, DER_TAG_OID, &oid);
            if (rc != X509_OK) return rc;
            rc = oid_validate_internal(buf + oid.content_off, oid.content_len);
            if (rc != X509_OK) return rc;
            ap += oid.total_len;

            rc = der_decode_tlv_internal(buf, aend, ap, &val);
            if (rc != X509_OK) return rc;
            if (val.tag_class != DER_CLASS_UNIVERSAL || val.constructed != 0u) {
                return X509_ERR_INVALID_TAG;
            }
            ap += val.total_len;
            if (ap != aend) {
                return X509_ERR_TRAILING_DATA;
            }

            if (count < max_rdns) {
                rdns[count].oid_id  = oid_identify_internal(buf + oid.content_off, oid.content_len);
                rdns[count].oid_off = oid.content_off;
                rdns[count].oid_len = oid.content_len;
                rdns[count].val_off = val.content_off;
                rdns[count].val_len = val.content_len;
                rdns[count].val_tag = val.tag_num;
                count++;
            }
            sp += atv.total_len;
        }
        p += rdn_set.total_len;
    }

    *out_count = count;
    *next_off = end;
    return X509_OK;
}

static int parse_x509_time_tlv(const BYTE *buf, DWORD len, DWORD off, DWORD *next_off, X509Time *out) {
    DerTlv t;
    int rc = der_decode_tlv_internal(buf, len, off, &t);
    if (rc != X509_OK) return rc;
    if (t.tag_class != DER_CLASS_UNIVERSAL || t.constructed != 0u) {
        return X509_ERR_INVALID_TAG;
    }
    if (t.tag_num == DER_TAG_UTC_TIME) {
        rc = parse_time_internal(buf, t.content_off, t.content_len, 0u, out);
    } else if (t.tag_num == DER_TAG_GENERALIZED_TIME) {
        rc = parse_time_internal(buf, t.content_off, t.content_len, 1u, out);
    } else {
        return X509_ERR_INVALID_TAG;
    }
    if (rc != X509_OK) return rc;
    *next_off = off + t.total_len;
    return X509_OK;
}

static int parse_basic_constraints(const BYTE *buf, DWORD off, DWORD len, X509Cert *cert) {
    DerTlv seq, elem;
    DWORD p, end;
    int rc;

    rc = der_expect(buf, off + len, off, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &seq);
    if (rc != X509_OK) return rc;
    if (seq.total_len != len) return X509_ERR_TRAILING_DATA;

    cert->has_basic_constraints = 1u;
    cert->bc_is_ca = 0u;
    cert->bc_has_path_len = 0u;
    cert->bc_path_len = 0u;

    p = seq.content_off;
    end = seq.content_off + seq.content_len;
    if (p < end) {
        rc = der_decode_tlv_internal(buf, end, p, &elem);
        if (rc != X509_OK) return rc;
        if (elem.tag_class == DER_CLASS_UNIVERSAL && elem.constructed == 0u && elem.tag_num == DER_TAG_BOOLEAN) {
            BYTE val = 0;
            rc = der_validate_boolean(buf, elem.content_off, elem.content_len, &val);
            if (rc != X509_OK) return rc;
            /* DER: default FALSE must not be encoded */
            if (val == 0u) return X509_ERR_INVALID_BOOL;
            cert->bc_is_ca = 1u;
            p += elem.total_len;
        }
    }
    if (p < end) {
        DWORD plen = 0;
        rc = der_expect(buf, end, p, DER_CLASS_UNIVERSAL, 0u, DER_TAG_INTEGER, &elem);
        if (rc != X509_OK) return rc;
        rc = der_read_uint32_nonneg(buf, elem.content_off, elem.content_len, &plen);
        if (rc != X509_OK) return rc;
        cert->bc_has_path_len = 1u;
        cert->bc_path_len = plen;
        p += elem.total_len;
    }
    if (p != end) return X509_ERR_TRAILING_DATA;
    return X509_OK;
}

static int parse_key_usage(const BYTE *buf, DWORD off, DWORD len, X509Cert *cert) {
    DerTlv bs;
    BYTE unused = 0;
    DWORD bits_off = 0, bits_len = 0;
    DWORD mask = 0;
    int rc;

    rc = der_expect(buf, off + len, off, DER_CLASS_UNIVERSAL, 0u, DER_TAG_BIT_STRING, &bs);
    if (rc != X509_OK) return rc;
    if (bs.total_len != len) return X509_ERR_TRAILING_DATA;

    rc = der_validate_bit_string(buf, bs.content_off, bs.content_len, &unused, &bits_off, &bits_len);
    if (rc != X509_OK) return rc;

    if (bits_len >= 1u) {
        BYTE b0 = buf[bits_off];
        if (b0 & 0x80u) mask |= X509_KU_DIGITAL_SIGNATURE;
        if (b0 & 0x40u) mask |= X509_KU_NON_REPUDIATION;
        if (b0 & 0x20u) mask |= X509_KU_KEY_ENCIPHERMENT;
        if (b0 & 0x10u) mask |= X509_KU_DATA_ENCIPHERMENT;
        if (b0 & 0x08u) mask |= X509_KU_KEY_AGREEMENT;
        if (b0 & 0x04u) mask |= X509_KU_KEY_CERT_SIGN;
        if (b0 & 0x02u) mask |= X509_KU_CRL_SIGN;
        if (b0 & 0x01u) mask |= X509_KU_ENCIPHER_ONLY;
    }
    if (bits_len >= 2u) {
        BYTE b1 = buf[bits_off + 1u];
        if (b1 & 0x80u) mask |= X509_KU_DECIPHER_ONLY;
    }

    cert->has_key_usage = 1u;
    cert->key_usage_mask = mask;
    return X509_OK;
}

static int parse_eku(const BYTE *buf, DWORD off, DWORD len, X509Cert *cert) {
    DerTlv seq, oid;
    DWORD p, end;
    int rc;

    rc = der_expect(buf, off + len, off, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &seq);
    if (rc != X509_OK) return rc;
    if (seq.total_len != len) return X509_ERR_TRAILING_DATA;

    cert->has_eku = 1u;
    cert->eku_mask = 0u;
    cert->eku_count = 0u;
    p = seq.content_off;
    end = seq.content_off + seq.content_len;

    while (p < end) {
        DWORD id;
        rc = der_expect(buf, end, p, DER_CLASS_UNIVERSAL, 0u, DER_TAG_OID, &oid);
        if (rc != X509_OK) return rc;
        rc = oid_validate_internal(buf + oid.content_off, oid.content_len);
        if (rc != X509_OK) return rc;
        id = oid_identify_internal(buf + oid.content_off, oid.content_len);
        if (cert->eku_count < X509_MAX_EKUS) {
            cert->eku_ids[cert->eku_count++] = id;
        }
        switch (id) {
            case X509_OID_EKU_SERVER_AUTH:  cert->eku_mask |= X509_EKU_BIT_SERVER_AUTH; break;
            case X509_OID_EKU_CLIENT_AUTH:  cert->eku_mask |= X509_EKU_BIT_CLIENT_AUTH; break;
            case X509_OID_EKU_CODE_SIGNING: cert->eku_mask |= X509_EKU_BIT_CODE_SIGNING; break;
            case X509_OID_EKU_EMAIL_PROT:   cert->eku_mask |= X509_EKU_BIT_EMAIL_PROT; break;
            case X509_OID_EKU_TIMESTAMPING: cert->eku_mask |= X509_EKU_BIT_TIMESTAMPING; break;
            case X509_OID_EKU_OCSP_SIGNING: cert->eku_mask |= X509_EKU_BIT_OCSP_SIGNING; break;
            default: break;
        }
        p += oid.total_len;
    }
    return X509_OK;
}

static int parse_san(const BYTE *buf, DWORD off, DWORD len, X509Cert *cert) {
    DerTlv seq, gn;
    DWORD p, end;
    int rc;

    rc = der_expect(buf, off + len, off, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &seq);
    if (rc != X509_OK) return rc;
    if (seq.total_len != len) return X509_ERR_TRAILING_DATA;

    cert->has_san = 1u;
    cert->san_count = 0u;
    p = seq.content_off;
    end = seq.content_off + seq.content_len;

    while (p < end) {
        rc = der_decode_tlv_internal(buf, end, p, &gn);
        if (rc != X509_OK) return rc;
        if (gn.tag_class == DER_CLASS_CONTEXT && gn.constructed == 0u) {
            if (gn.tag_num == X509_SAN_IP) {
                if (gn.content_len != 4u && gn.content_len != 16u) {
                    return X509_ERR_FORMAT;
                }
            }
            if ((gn.tag_num == X509_SAN_DNS ||
                 gn.tag_num == X509_SAN_IP ||
                 gn.tag_num == X509_SAN_EMAIL ||
                 gn.tag_num == X509_SAN_URI) &&
                cert->san_count < X509_MAX_SANS) {
                cert->sans[cert->san_count].type = (BYTE)gn.tag_num;
                cert->sans[cert->san_count].off  = gn.content_off;
                cert->sans[cert->san_count].len  = gn.content_len;
                cert->san_count++;
            }
        }
        p += gn.total_len;
    }
    return X509_OK;
}

static int parse_extensions(const BYTE *buf, DWORD off, DWORD len, X509Cert *cert) {
    DerTlv seq, ext, oid, next, val;
    DWORD p, end;
    int rc;

    rc = der_expect(buf, off + len, off, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &seq);
    if (rc != X509_OK) return rc;
    if (seq.total_len != len) return X509_ERR_TRAILING_DATA;

    p = seq.content_off;
    end = seq.content_off + seq.content_len;

    while (p < end) {
        DWORD ep, eend;
        DWORD oid_id;
        BYTE critical = 0u;

        rc = der_expect(buf, end, p, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &ext);
        if (rc != X509_OK) return rc;
        ep = ext.content_off;
        eend = ext.content_off + ext.content_len;

        rc = der_expect(buf, eend, ep, DER_CLASS_UNIVERSAL, 0u, DER_TAG_OID, &oid);
        if (rc != X509_OK) return rc;
        rc = oid_validate_internal(buf + oid.content_off, oid.content_len);
        if (rc != X509_OK) return rc;
        oid_id = oid_identify_internal(buf + oid.content_off, oid.content_len);
        ep += oid.total_len;

        rc = der_decode_tlv_internal(buf, eend, ep, &next);
        if (rc != X509_OK) return rc;
        if (next.tag_class == DER_CLASS_UNIVERSAL && next.constructed == 0u && next.tag_num == DER_TAG_BOOLEAN) {
            rc = der_validate_boolean(buf, next.content_off, next.content_len, &critical);
            if (rc != X509_OK) return rc;
            /* DER: critical DEFAULT FALSE must not be encoded explicitly */
            if (critical == 0u) return X509_ERR_INVALID_BOOL;
            ep += next.total_len;
            rc = der_expect(buf, eend, ep, DER_CLASS_UNIVERSAL, 0u, DER_TAG_OCTET_STRING, &val);
        } else if (next.tag_class == DER_CLASS_UNIVERSAL && next.constructed == 0u && next.tag_num == DER_TAG_OCTET_STRING) {
            val = next;
        } else {
            return X509_ERR_INVALID_TAG;
        }
        if (rc != X509_OK) return rc;
        ep += val.total_len;
        if (ep != eend) return X509_ERR_TRAILING_DATA;

        if (cert->ext_count < X509_MAX_EXTS) {
            X509Ext *ex = &cert->exts[cert->ext_count++];
            ex->oid_id   = oid_id;
            ex->oid_off  = oid.content_off;
            ex->oid_len  = oid.content_len;
            ex->critical = critical;
            ex->val_off  = val.content_off;
            ex->val_len  = val.content_len;
        }

        if (oid_id == X509_OID_EXT_BASIC_CONSTR) {
            rc = parse_basic_constraints(buf, val.content_off, val.content_len, cert);
            if (rc != X509_OK) return rc;
        } else if (oid_id == X509_OID_EXT_KEY_USAGE) {
            rc = parse_key_usage(buf, val.content_off, val.content_len, cert);
            if (rc != X509_OK) return rc;
        } else if (oid_id == X509_OID_EXT_SAN) {
            rc = parse_san(buf, val.content_off, val.content_len, cert);
            if (rc != X509_OK) return rc;
        } else if (oid_id == X509_OID_EXT_EKU) {
            rc = parse_eku(buf, val.content_off, val.content_len, cert);
            if (rc != X509_OK) return rc;
        }

        p += ext.total_len;
    }

    return X509_OK;
}

static int parse_certificate_internal(const BYTE *buf, DWORD len, X509Cert *cert) {
    DerTlv outer, tbs, elem, validity, spki, spki_bs, sig_bs;
    DWORD p, end, tp, tend;
    DWORD params_off = 0, params_len = 0;
    DWORD bits_off = 0, bits_len = 0;
    BYTE  unused = 0;
    int rc;

    mem_zero((BYTE *)cert, (DWORD)sizeof(*cert));
    cert->input_len = len;
    cert->version = 1u;

    /* Certificate ::= SEQUENCE */
    rc = der_expect(buf, len, 0u, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &outer);
    if (rc != X509_OK) return rc;
    if (outer.total_len != len) {
        return X509_ERR_TRAILING_DATA;
    }

    p = outer.content_off;
    end = outer.content_off + outer.content_len;

    /* 1. TBSCertificate ::= SEQUENCE */
    rc = der_expect(buf, end, p, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &tbs);
    if (rc != X509_OK) return rc;
    cert->tbs_off = p;
    cert->tbs_len = tbs.total_len;
    p += tbs.total_len;

    /* 2. signatureAlgorithm AlgorithmIdentifier */
    rc = parse_alg_id(buf, end, p, &p,
                      &cert->sig_alg_outer_id,
                      &cert->sig_alg_outer_oid_off,
                      &cert->sig_alg_outer_oid_len,
                      &params_off, &params_len);
    if (rc != X509_OK) return rc;

    /* 3. signatureValue BIT STRING */
    rc = der_expect(buf, end, p, DER_CLASS_UNIVERSAL, 0u, DER_TAG_BIT_STRING, &sig_bs);
    if (rc != X509_OK) return rc;
    rc = der_validate_bit_string(buf, sig_bs.content_off, sig_bs.content_len,
                                 &cert->sig_val_unused_bits, &bits_off, &bits_len);
    if (rc != X509_OK) return rc;
    cert->sig_val_off = bits_off;
    cert->sig_val_len = bits_len;
    p += sig_bs.total_len;
    if (p != end) return X509_ERR_TRAILING_DATA;

    /* Parse TBSCertificate fields */
    tp = tbs.content_off;
    tend = tbs.content_off + tbs.content_len;

    /* Optional [0] EXPLICIT Version DEFAULT v1 */
    rc = der_decode_tlv_internal(buf, tend, tp, &elem);
    if (rc != X509_OK) return rc;
    if (elem.tag_class == DER_CLASS_CONTEXT && elem.constructed == 1u && elem.tag_num == 0u) {
        DerTlv ver_int;
        DWORD ver_val = 0;
        rc = der_expect(buf, elem.content_off + elem.content_len, elem.content_off,
                        DER_CLASS_UNIVERSAL, 0u, DER_TAG_INTEGER, &ver_int);
        if (rc != X509_OK) return rc;
        if (ver_int.total_len != elem.content_len) return X509_ERR_TRAILING_DATA;
        rc = der_read_uint32_nonneg(buf, ver_int.content_off, ver_int.content_len, &ver_val);
        if (rc != X509_OK) return rc;
        /* DER: v1 (0) is DEFAULT and must not be encoded explicitly */
        if (ver_val == 0u || ver_val > 2u) {
            return X509_ERR_BAD_VERSION;
        }
        cert->version = ver_val + 1u;
        tp += elem.total_len;
    }

    /* serialNumber INTEGER */
    rc = der_expect(buf, tend, tp, DER_CLASS_UNIVERSAL, 0u, DER_TAG_INTEGER, &elem);
    if (rc != X509_OK) return rc;
    rc = der_validate_integer(buf, elem.content_off, elem.content_len);
    if (rc != X509_OK) return rc;
    cert->serial_off = elem.content_off;
    cert->serial_len = elem.content_len;
    tp += elem.total_len;

    /* signature AlgorithmIdentifier */
    rc = parse_alg_id(buf, tend, tp, &tp,
                      &cert->sig_alg_id,
                      &cert->sig_alg_oid_off,
                      &cert->sig_alg_oid_len,
                      &cert->sig_alg_params_off,
                      &cert->sig_alg_params_len);
    if (rc != X509_OK) return rc;

    /* issuer Name */
    rc = parse_name(buf, tend, tp, &tp,
                    &cert->issuer_off, &cert->issuer_len,
                    cert->issuer_rdns, X509_MAX_RDNS, &cert->issuer_rdn_count);
    if (rc != X509_OK) return rc;

    /* validity SEQUENCE { notBefore Time, notAfter Time } */
    rc = der_expect(buf, tend, tp, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &validity);
    if (rc != X509_OK) return rc;
    {
        DWORD vp = validity.content_off;
        DWORD vend = validity.content_off + validity.content_len;
        rc = parse_x509_time_tlv(buf, vend, vp, &vp, &cert->not_before);
        if (rc != X509_OK) return rc;
        rc = parse_x509_time_tlv(buf, vend, vp, &vp, &cert->not_after);
        if (rc != X509_OK) return rc;
        if (vp != vend) return X509_ERR_TRAILING_DATA;
        if (cert->not_before.unix_time > cert->not_after.unix_time) {
            return X509_ERR_BAD_VALIDITY;
        }
    }
    tp += validity.total_len;

    /* subject Name */
    rc = parse_name(buf, tend, tp, &tp,
                    &cert->subject_off, &cert->subject_len,
                    cert->subject_rdns, X509_MAX_RDNS, &cert->subject_rdn_count);
    if (rc != X509_OK) return rc;

    /* subjectPublicKeyInfo SEQUENCE */
    rc = der_expect(buf, tend, tp, DER_CLASS_UNIVERSAL, 1u, DER_TAG_SEQUENCE, &spki);
    if (rc != X509_OK) return rc;
    cert->spki_off = tp;
    cert->spki_len = spki.total_len;
    {
        DWORD sp = spki.content_off;
        DWORD send = spki.content_off + spki.content_len;
        rc = parse_alg_id(buf, send, sp, &sp,
                          &cert->spki_alg_id,
                          &cert->spki_alg_oid_off,
                          &cert->spki_alg_oid_len,
                          &cert->spki_alg_params_off,
                          &cert->spki_alg_params_len);
        if (rc != X509_OK) return rc;
        rc = der_expect(buf, send, sp, DER_CLASS_UNIVERSAL, 0u, DER_TAG_BIT_STRING, &spki_bs);
        if (rc != X509_OK) return rc;
        rc = der_validate_bit_string(buf, spki_bs.content_off, spki_bs.content_len,
                                     &unused, &bits_off, &bits_len);
        if (rc != X509_OK) return rc;
        cert->spki_key_unused_bits = unused;
        cert->spki_key_off = bits_off;
        cert->spki_key_len = bits_len;
        sp += spki_bs.total_len;
        if (sp != send) return X509_ERR_TRAILING_DATA;
    }
    tp += spki.total_len;

    /* Optional [1] issuerUniqueID, [2] subjectUniqueID, [3] extensions */
    if (tp < tend) {
        rc = der_decode_tlv_internal(buf, tend, tp, &elem);
        if (rc != X509_OK) return rc;
        if (elem.tag_class == DER_CLASS_CONTEXT && elem.constructed == 0u && elem.tag_num == 1u) {
            if (cert->version < 2u) return X509_ERR_BAD_VERSION;
            rc = der_validate_bit_string(buf, elem.content_off, elem.content_len, 0, 0, 0);
            if (rc != X509_OK) return rc;
            tp += elem.total_len;
        }
    }
    if (tp < tend) {
        rc = der_decode_tlv_internal(buf, tend, tp, &elem);
        if (rc != X509_OK) return rc;
        if (elem.tag_class == DER_CLASS_CONTEXT && elem.constructed == 0u && elem.tag_num == 2u) {
            if (cert->version < 2u) return X509_ERR_BAD_VERSION;
            rc = der_validate_bit_string(buf, elem.content_off, elem.content_len, 0, 0, 0);
            if (rc != X509_OK) return rc;
            tp += elem.total_len;
        }
    }
    if (tp < tend) {
        rc = der_decode_tlv_internal(buf, tend, tp, &elem);
        if (rc != X509_OK) return rc;
        if (elem.tag_class == DER_CLASS_CONTEXT && elem.constructed == 1u && elem.tag_num == 3u) {
            if (cert->version < 3u) return X509_ERR_BAD_VERSION;
            rc = parse_extensions(buf, elem.content_off, elem.content_len, cert);
            if (rc != X509_OK) return rc;
            tp += elem.total_len;
        }
    }
    if (tp != tend) {
        return X509_ERR_TRAILING_DATA;
    }

    cert->parsed = 1u;
    return X509_OK;
}

static int find_rdn_by_oid(const X509Rdn *rdns, DWORD count, DWORD oid_id, DWORD *out_idx) {
    DWORD i;
    for (i = 0; i < count; i++) {
        if (rdns[i].oid_id == oid_id) {
            *out_idx = i;
            return X509_OK;
        }
    }
    return X509_ERR_NOT_FOUND;
}

/* ---- Exported WebAssembly ABI ---- */

WASM_EXPORT BYTE *x509_get_input_buf(void) {
    return g_input;
}

WASM_EXPORT DWORD x509_get_input_cap(void) {
    return X509_INPUT_CAP;
}

WASM_EXPORT BYTE *x509_get_output_buf(void) {
    return g_output;
}

WASM_EXPORT DWORD x509_get_output_cap(void) {
    return X509_OUTPUT_CAP;
}

WASM_EXPORT INT32 x509_der_decode_tlv(const BYTE *buf, DWORD len, DWORD off) {
    return der_decode_tlv_internal(buf, len, off, &g_last_tlv);
}

WASM_EXPORT DWORD x509_tlv_tag_class(void)   { return (DWORD)g_last_tlv.tag_class; }
WASM_EXPORT DWORD x509_tlv_constructed(void) { return (DWORD)g_last_tlv.constructed; }
WASM_EXPORT DWORD x509_tlv_tag_num(void)     { return g_last_tlv.tag_num; }
WASM_EXPORT DWORD x509_tlv_header_len(void)  { return g_last_tlv.header_len; }
WASM_EXPORT DWORD x509_tlv_content_off(void) { return g_last_tlv.content_off; }
WASM_EXPORT DWORD x509_tlv_content_len(void) { return g_last_tlv.content_len; }
WASM_EXPORT DWORD x509_tlv_total_len(void)   { return g_last_tlv.total_len; }

WASM_EXPORT INT32 x509_oid_format(const BYTE *oid, DWORD oid_len, BYTE *dst, DWORD cap) {
    DWORD out_len = 0;
    int rc = oid_format_internal(oid, oid_len, dst, cap, &out_len);
    if (rc != X509_OK) return rc;
    return (INT32)out_len;
}

WASM_EXPORT DWORD x509_oid_identify(const BYTE *oid, DWORD oid_len) {
    return oid_identify_internal(oid, oid_len);
}

WASM_EXPORT INT32 x509_oid_name(DWORD oid_id, BYTE *dst, DWORD cap) {
    DWORD i;
    for (i = 0; i < OID_TABLE_LEN; i++) {
        if (g_oid_table[i].id == oid_id) {
            return (INT32)str_copy_c(dst, cap, g_oid_table[i].name);
        }
    }
    return X509_ERR_NOT_FOUND;
}

WASM_EXPORT INT32 x509_time_parse(const BYTE *buf, DWORD len, BYTE is_generalized) {
    return parse_time_internal(buf, 0u, len, is_generalized ? 1u : 0u, &g_last_time);
}

WASM_EXPORT DWORD x509_time_year(void)       { return (DWORD)g_last_time.year; }
WASM_EXPORT DWORD x509_time_month(void)      { return (DWORD)g_last_time.month; }
WASM_EXPORT DWORD x509_time_day(void)        { return (DWORD)g_last_time.day; }
WASM_EXPORT DWORD x509_time_hour(void)       { return (DWORD)g_last_time.hour; }
WASM_EXPORT DWORD x509_time_minute(void)     { return (DWORD)g_last_time.minute; }
WASM_EXPORT DWORD x509_time_second(void)     { return (DWORD)g_last_time.second; }
WASM_EXPORT INT64 x509_time_unix(void)       { return g_last_time.unix_time; }

WASM_EXPORT INT32 x509_cert_parse(DWORD len) {
    if (len == 0u || len > X509_INPUT_CAP) {
        return X509_ERR_BADARGS;
    }
    return parse_certificate_internal(g_input, len, &g_cert);
}

WASM_EXPORT INT32 x509_cert_parse_ptr(const BYTE *buf, DWORD len) {
    if (!buf || len == 0u || len > X509_INPUT_CAP) {
        return X509_ERR_BADARGS;
    }
    mem_copy(g_input, buf, len);
    return parse_certificate_internal(g_input, len, &g_cert);
}

WASM_EXPORT DWORD x509_cert_version(void)        { return g_cert.version; }
WASM_EXPORT DWORD x509_cert_serial_off(void)     { return g_cert.serial_off; }
WASM_EXPORT DWORD x509_cert_serial_len(void)     { return g_cert.serial_len; }
WASM_EXPORT DWORD x509_cert_sig_alg_id(void)     { return g_cert.sig_alg_id; }
WASM_EXPORT DWORD x509_cert_sig_alg_outer(void)  { return g_cert.sig_alg_outer_id; }
WASM_EXPORT DWORD x509_cert_sig_val_off(void)    { return g_cert.sig_val_off; }
WASM_EXPORT DWORD x509_cert_sig_val_len(void)    { return g_cert.sig_val_len; }
WASM_EXPORT DWORD x509_cert_tbs_off(void)        { return g_cert.tbs_off; }
WASM_EXPORT DWORD x509_cert_tbs_len(void)        { return g_cert.tbs_len; }
WASM_EXPORT INT64 x509_cert_not_before(void)     { return g_cert.not_before.unix_time; }
WASM_EXPORT INT64 x509_cert_not_after(void)      { return g_cert.not_after.unix_time; }
WASM_EXPORT DWORD x509_cert_is_valid_at(INT64 now_unix) {
    if (!g_cert.parsed) return 0u;
    return (now_unix >= g_cert.not_before.unix_time &&
            now_unix <= g_cert.not_after.unix_time) ? 1u : 0u;
}

WASM_EXPORT DWORD x509_cert_spki_alg_id(void)    { return g_cert.spki_alg_id; }
WASM_EXPORT DWORD x509_cert_spki_key_off(void)   { return g_cert.spki_key_off; }
WASM_EXPORT DWORD x509_cert_spki_key_len(void)   { return g_cert.spki_key_len; }
WASM_EXPORT DWORD x509_cert_spki_unused(void)    { return (DWORD)g_cert.spki_key_unused_bits; }

WASM_EXPORT DWORD x509_cert_issuer_rdn_count(void)  { return g_cert.issuer_rdn_count; }
WASM_EXPORT DWORD x509_cert_subject_rdn_count(void) { return g_cert.subject_rdn_count; }

WASM_EXPORT INT32 x509_cert_issuer_attr(DWORD oid_id, BYTE *dst, DWORD cap) {
    DWORD idx = 0;
    DWORD n;
    if (!g_cert.parsed || !dst || cap == 0u) return X509_ERR_BADARGS;
    if (find_rdn_by_oid(g_cert.issuer_rdns, g_cert.issuer_rdn_count, oid_id, &idx) != X509_OK) {
        return X509_ERR_NOT_FOUND;
    }
    n = g_cert.issuer_rdns[idx].val_len;
    if (n >= cap) n = cap - 1u;
    mem_copy(dst, g_input + g_cert.issuer_rdns[idx].val_off, n);
    dst[n] = 0;
    return (INT32)n;
}

WASM_EXPORT INT32 x509_cert_subject_attr(DWORD oid_id, BYTE *dst, DWORD cap) {
    DWORD idx = 0;
    DWORD n;
    if (!g_cert.parsed || !dst || cap == 0u) return X509_ERR_BADARGS;
    if (find_rdn_by_oid(g_cert.subject_rdns, g_cert.subject_rdn_count, oid_id, &idx) != X509_OK) {
        return X509_ERR_NOT_FOUND;
    }
    n = g_cert.subject_rdns[idx].val_len;
    if (n >= cap) n = cap - 1u;
    mem_copy(dst, g_input + g_cert.subject_rdns[idx].val_off, n);
    dst[n] = 0;
    return (INT32)n;
}

WASM_EXPORT DWORD x509_cert_ext_count(void)      { return g_cert.ext_count; }
WASM_EXPORT DWORD x509_cert_ext_oid_id(DWORD idx) {
    if (idx >= g_cert.ext_count) return 0u;
    return g_cert.exts[idx].oid_id;
}
WASM_EXPORT DWORD x509_cert_ext_critical(DWORD idx) {
    if (idx >= g_cert.ext_count) return 0u;
    return (DWORD)g_cert.exts[idx].critical;
}
WASM_EXPORT DWORD x509_cert_ext_val_off(DWORD idx) {
    if (idx >= g_cert.ext_count) return 0u;
    return g_cert.exts[idx].val_off;
}
WASM_EXPORT DWORD x509_cert_ext_val_len(DWORD idx) {
    if (idx >= g_cert.ext_count) return 0u;
    return g_cert.exts[idx].val_len;
}

WASM_EXPORT DWORD x509_cert_has_basic_constraints(void) { return (DWORD)g_cert.has_basic_constraints; }
WASM_EXPORT DWORD x509_cert_bc_is_ca(void)              { return (DWORD)g_cert.bc_is_ca; }
WASM_EXPORT DWORD x509_cert_bc_has_path_len(void)       { return (DWORD)g_cert.bc_has_path_len; }
WASM_EXPORT DWORD x509_cert_bc_path_len(void)           { return g_cert.bc_path_len; }

WASM_EXPORT DWORD x509_cert_has_key_usage(void)         { return (DWORD)g_cert.has_key_usage; }
WASM_EXPORT DWORD x509_cert_key_usage(void)             { return g_cert.key_usage_mask; }

WASM_EXPORT DWORD x509_cert_has_eku(void)               { return (DWORD)g_cert.has_eku; }
WASM_EXPORT DWORD x509_cert_eku_mask(void)              { return g_cert.eku_mask; }
WASM_EXPORT DWORD x509_cert_eku_count(void)             { return g_cert.eku_count; }

WASM_EXPORT DWORD x509_cert_has_san(void)               { return (DWORD)g_cert.has_san; }
WASM_EXPORT DWORD x509_cert_san_count(void)             { return g_cert.san_count; }
WASM_EXPORT DWORD x509_cert_san_type(DWORD idx) {
    if (idx >= g_cert.san_count) return 0u;
    return (DWORD)g_cert.sans[idx].type;
}
WASM_EXPORT INT32 x509_cert_san_value(DWORD idx, BYTE *dst, DWORD cap) {
    DWORD n;
    if (!g_cert.parsed || idx >= g_cert.san_count || !dst || cap == 0u) return X509_ERR_BADARGS;
    n = g_cert.sans[idx].len;
    if (n > cap) n = cap;
    mem_copy(dst, g_input + g_cert.sans[idx].off, n);
    return (INT32)n;
}

WASM_EXPORT DWORD x509_cert_format_oid_at(DWORD off, DWORD len, BYTE *dst, DWORD cap) {
    DWORD out_len = 0;
    if (off > X509_INPUT_CAP || len > X509_INPUT_CAP - off) return 0u;
    if (oid_format_internal(g_input + off, len, dst, cap, &out_len) != X509_OK) return 0u;
    return out_len;
}
