/*
 * Standalone freestanding wasm32 RFC 7468 PEM / OpenSSH ASCII-armor encoder,
 * decoder, label classifier, and multi-block scanner.
 *
 * Backing library:
 *   - crypt32.dll (CryptStringToBinaryA/W, CryptBinaryToStringA/W PEM armor)
 *
 * Specifications:
 *   - RFC 7468: Textual Encodings of PKIX, PKCS, and CMS Structures
 *       Section 2: General Syntax (preeb, posteb, label, explanatory text,
 *                  WSP/EOL handling, exact BEGIN/END label matching)
 *       Section 3: Strict vs Lax Encoding Rules
 *       Sections 5-13: CERTIFICATE, X509 CRL, CERTIFICATE REQUEST,
 *                      PUBLIC KEY, PRIVATE KEY, ENCRYPTED PRIVATE KEY,
 *                      PKCS7, CMS
 *   - RFC 1421 / OpenSSL legacy labels:
 *       RSA PRIVATE KEY, RSA PUBLIC KEY, EC PRIVATE KEY
 *   - OpenSSH PROTOCOL.key:
 *       OPENSSH PRIVATE KEY (with openssh-key-v1 binary header inspector)
 *   - RFC 4648 Section 4:
 *       Standard Base64 alphabet, padding rules, 64-char CRLF/LF wrapping
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 warnings (-Wall -Wextra -Werror), 0 imports.
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and limits ---- */

#define PEM_ABI_VERSION          0x00010000u
#define PEM_IN_CAP               262144u /* 256 KiB input buffer */
#define PEM_OUT_CAP              262144u /* 256 KiB output buffer */
#define PEM_DEC_CAP              262144u /* 256 KiB decoded pool */
#define PEM_LABEL_CAP            128u
#define PEM_MAX_BLOCKS           256u
#define PEM_DEFAULT_LINE_WIDTH   64u
#define PEM_MAX_LINE_WIDTH       1024u

/* ---- Error / status codes ---- */

#define PEM_OK                   0
#define PEM_ERR_NULL             (-1)
#define PEM_ERR_BUFFER_SMALL     (-2)
#define PEM_ERR_NO_BLOCK         (-3)
#define PEM_ERR_MISSING_END      (-4)
#define PEM_ERR_LABEL_MISMATCH   (-5)
#define PEM_ERR_BAD_LABEL        (-6)
#define PEM_ERR_BAD_CHAR         (-7)
#define PEM_ERR_BAD_LENGTH       (-8)
#define PEM_ERR_BAD_PADDING      (-9)
#define PEM_ERR_NON_CANONICAL    (-10)
#define PEM_ERR_TOO_MANY_BLOCKS  (-11)
#define PEM_ERR_BAD_INDEX        (-12)
#define PEM_ERR_BAD_ARG          (-13)
#define PEM_ERR_BAD_OPENSSH      (-14)
#define PEM_ERR_OVERFLOW         (-15)

/* ---- Encode / decode flags ---- */

#define PEM_ENC_LF               0x00u /* use '\n' line endings */
#define PEM_ENC_CRLF             0x01u /* use '\r\n' line endings */
#define PEM_ENC_NO_TRAILING_EOL  0x02u /* omit EOL after END line */
#define PEM_ENC_WRAP_64          0x00u /* default RFC 7468 width = 64 */
#define PEM_ENC_NO_WRAP          0x04u /* emit single unbroken base64 line */
#define PEM_ENC_WRAP_70          0x08u /* OpenSSH 70-char line wrapping */

#define PEM_DEC_DEFAULT          0x00u /* ignore CR/LF/SP/HT, reject bad pad */
#define PEM_DEC_STRICT_CANON     0x01u /* reject non-zero unused trailing bits */
#define PEM_DEC_ALLOW_UNPADDED   0x02u /* allow missing trailing '=' padding */
#define PEM_DEC_NO_WS            0x04u /* reject whitespace inside base64 body */
#define PEM_DEC_STRICT_LINE64    0x08u /* require non-final lines <= 64 chars */
#define PEM_DEC_IGNORE_TRAILING  0x10u /* ignore trailing text after END line */
#define PEM_DEC_ALLOW_EMPTY_BODY 0x20u /* allow zero-byte decoded block */

/* ---- Standard RFC 7468 / OpenSSH / legacy PEM label IDs ---- */

#define PEM_LABEL_UNKNOWN               0u
#define PEM_LABEL_CERTIFICATE           1u
#define PEM_LABEL_X509_CRL              2u
#define PEM_LABEL_CERTIFICATE_REQUEST   3u
#define PEM_LABEL_PUBLIC_KEY            4u
#define PEM_LABEL_PRIVATE_KEY           5u
#define PEM_LABEL_ENCRYPTED_PRIVATE_KEY 6u
#define PEM_LABEL_RSA_PRIVATE_KEY       7u
#define PEM_LABEL_RSA_PUBLIC_KEY        8u
#define PEM_LABEL_EC_PRIVATE_KEY        9u
#define PEM_LABEL_OPENSSH_PRIVATE_KEY   10u
#define PEM_LABEL_PKCS7                 11u
#define PEM_LABEL_CMS                   12u
#define PEM_LABEL_STD_COUNT             12u

/* Additional recognized labels */
#define PEM_LABEL_NEW_CERT_REQUEST      13u
#define PEM_LABEL_X509_CERTIFICATE      14u
#define PEM_LABEL_TRUSTED_CERTIFICATE   15u
#define PEM_LABEL_ATTRIBUTE_CERT        16u
#define PEM_LABEL_DSA_PRIVATE_KEY       17u
#define PEM_LABEL_DSA_PUBLIC_KEY        18u
#define PEM_LABEL_EC_PARAMETERS         19u
#define PEM_LABEL_DH_PARAMETERS         20u
#define PEM_LABEL_OPENSSH_PUBLIC_KEY    21u
#define PEM_LABEL_TOTAL_COUNT           21u

/* ---- Label classification bitmask ---- */

#define PEM_CLS_CERT                    0x01u
#define PEM_CLS_CRL                     0x02u
#define PEM_CLS_CSR                     0x04u
#define PEM_CLS_PUBLIC_KEY              0x08u
#define PEM_CLS_PRIVATE_KEY             0x10u
#define PEM_CLS_ENCRYPTED               0x20u
#define PEM_CLS_CONTAINER               0x40u
#define PEM_CLS_PARAMS                  0x80u
#define PEM_CLS_OPENSSH                 0x100u

/* ---- Block descriptor ---- */

typedef struct PemBlockInfo {
    uint32_t block_off;      /* offset of "-----BEGIN " in input */
    uint32_t block_end;      /* offset immediately past posteb (and its EOL) */
    uint32_t preamble_off;   /* explanatory text before this block */
    uint32_t preamble_len;
    uint32_t label_off;      /* offset of BEGIN label text in input */
    uint32_t label_len;
    uint32_t label_kind;     /* PEM_LABEL_* */
    uint32_t label_class;    /* PEM_CLS_* bitmask */
    uint32_t body_off;       /* offset of first byte after preeb EOL */
    uint32_t body_len;       /* bytes up to start of posteb line */
    uint32_t decoded_off;    /* offset in g_dec_buf if decoded */
    uint32_t decoded_len;    /* decoded binary length */
    uint32_t b64_chars;      /* non-whitespace base64 chars seen */
    uint32_t line_count;     /* non-empty lines inside body */
    uint32_t max_line_len;   /* longest base64 content line length */
    uint32_t pad_count;      /* number of '=' padding chars (0..2) */
    uint32_t has_crlf;       /* 1 if preeb/body/posteb used CRLF */
    uint32_t decoded_valid;  /* 1 if decoded into g_dec_buf */
    int32_t  status;         /* PEM_OK or negative error code */
} PemBlockInfo;

/* ---- OpenSSH v1 key header descriptor ---- */

typedef struct PemOpenSshInfo {
    uint32_t valid;
    uint32_t cipher_off;
    uint32_t cipher_len;
    uint32_t kdf_off;
    uint32_t kdf_len;
    uint32_t kdfopts_off;
    uint32_t kdfopts_len;
    uint32_t num_keys;
    uint32_t pubkey_off;
    uint32_t pubkey_len;
    uint32_t priv_off;
    uint32_t priv_len;
    uint32_t is_encrypted;
} PemOpenSshInfo;

/* ---- Static scratch buffers ---- */

static BYTE g_in_buf[PEM_IN_CAP];
static BYTE g_out_buf[PEM_OUT_CAP];
static BYTE g_dec_buf[PEM_DEC_CAP];
static BYTE g_label_buf[PEM_LABEL_CAP];

static PemBlockInfo   g_blocks[PEM_MAX_BLOCKS];
static uint32_t       g_block_count = 0u;
static uint32_t       g_dec_used = 0u;
static uint32_t       g_last_out_len = 0u;
static uint32_t       g_postamble_off = 0u;
static uint32_t       g_postamble_len = 0u;
static uint32_t       g_error_offset = 0u;
static int32_t        g_last_error = PEM_OK;
static PemOpenSshInfo g_openssh_info;

/* ---- Standard label table ---- */

static const BYTE g_lbl_certificate[]        = "CERTIFICATE";
static const BYTE g_lbl_x509_crl[]           = "X509 CRL";
static const BYTE g_lbl_cert_request[]       = "CERTIFICATE REQUEST";
static const BYTE g_lbl_public_key[]         = "PUBLIC KEY";
static const BYTE g_lbl_private_key[]        = "PRIVATE KEY";
static const BYTE g_lbl_enc_private_key[]    = "ENCRYPTED PRIVATE KEY";
static const BYTE g_lbl_rsa_private_key[]    = "RSA PRIVATE KEY";
static const BYTE g_lbl_rsa_public_key[]     = "RSA PUBLIC KEY";
static const BYTE g_lbl_ec_private_key[]     = "EC PRIVATE KEY";
static const BYTE g_lbl_openssh_priv_key[]   = "OPENSSH PRIVATE KEY";
static const BYTE g_lbl_pkcs7[]              = "PKCS7";
static const BYTE g_lbl_cms[]                = "CMS";
static const BYTE g_lbl_new_cert_request[]   = "NEW CERTIFICATE REQUEST";
static const BYTE g_lbl_x509_certificate[]   = "X509 CERTIFICATE";
static const BYTE g_lbl_trusted_cert[]       = "TRUSTED CERTIFICATE";
static const BYTE g_lbl_attr_cert[]          = "ATTRIBUTE CERTIFICATE";
static const BYTE g_lbl_dsa_private_key[]    = "DSA PRIVATE KEY";
static const BYTE g_lbl_dsa_public_key[]     = "DSA PUBLIC KEY";
static const BYTE g_lbl_ec_params[]          = "EC PARAMETERS";
static const BYTE g_lbl_dh_params[]          = "DH PARAMETERS";
static const BYTE g_lbl_openssh_pub_key[]    = "OPENSSH PUBLIC KEY";

static const BYTE g_b64_alphabet[64] = {
    'A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P',
    'Q','R','S','T','U','V','W','X','Y','Z','a','b','c','d','e','f',
    'g','h','i','j','k','l','m','n','o','p','q','r','s','t','u','v',
    'w','x','y','z','0','1','2','3','4','5','6','7','8','9','+','/'
};

static const BYTE g_pem_begin_prefix[11] = {
    '-','-','-','-','-','B','E','G','I','N',' '
};

static const BYTE g_pem_end_prefix[9] = {
    '-','-','-','-','-','E','N','D',' '
};

static const BYTE g_pem_dashes[5] = { '-','-','-','-','-' };

static const BYTE g_openssh_magic[15] = {
    'o','p','e','n','s','s','h','-','k','e','y','-','v','1',0
};

/* ---- Low-level freestanding helpers (no libc imports) ---- */

INTERNAL void pem_zero(BYTE *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void pem_copy(BYTE *dst, const BYTE *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL uint32_t pem_bytes_eq(const BYTE *a, const BYTE *b, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

INTERNAL uint32_t pem_read_be32(const BYTE *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

/* ---- Label table access ---- */

typedef struct PemLabelEntry {
    uint32_t id;
    uint32_t cls;
    const BYTE *name;
    uint32_t len;
} PemLabelEntry;

#define LBL_ENTRY(id, cls, arr) { (id), (cls), (arr), (uint32_t)(sizeof(arr) - 1u) }

static const PemLabelEntry g_label_table[] = {
    LBL_ENTRY(PEM_LABEL_CERTIFICATE,           PEM_CLS_CERT,                                 g_lbl_certificate),
    LBL_ENTRY(PEM_LABEL_X509_CRL,              PEM_CLS_CRL,                                  g_lbl_x509_crl),
    LBL_ENTRY(PEM_LABEL_CERTIFICATE_REQUEST,   PEM_CLS_CSR,                                  g_lbl_cert_request),
    LBL_ENTRY(PEM_LABEL_PUBLIC_KEY,            PEM_CLS_PUBLIC_KEY,                           g_lbl_public_key),
    LBL_ENTRY(PEM_LABEL_PRIVATE_KEY,           PEM_CLS_PRIVATE_KEY,                          g_lbl_private_key),
    LBL_ENTRY(PEM_LABEL_ENCRYPTED_PRIVATE_KEY, PEM_CLS_PRIVATE_KEY | PEM_CLS_ENCRYPTED,      g_lbl_enc_private_key),
    LBL_ENTRY(PEM_LABEL_RSA_PRIVATE_KEY,       PEM_CLS_PRIVATE_KEY,                          g_lbl_rsa_private_key),
    LBL_ENTRY(PEM_LABEL_RSA_PUBLIC_KEY,        PEM_CLS_PUBLIC_KEY,                           g_lbl_rsa_public_key),
    LBL_ENTRY(PEM_LABEL_EC_PRIVATE_KEY,        PEM_CLS_PRIVATE_KEY,                          g_lbl_ec_private_key),
    LBL_ENTRY(PEM_LABEL_OPENSSH_PRIVATE_KEY,   PEM_CLS_PRIVATE_KEY | PEM_CLS_OPENSSH,        g_lbl_openssh_priv_key),
    LBL_ENTRY(PEM_LABEL_PKCS7,                 PEM_CLS_CONTAINER,                            g_lbl_pkcs7),
    LBL_ENTRY(PEM_LABEL_CMS,                   PEM_CLS_CONTAINER,                            g_lbl_cms),
    LBL_ENTRY(PEM_LABEL_NEW_CERT_REQUEST,      PEM_CLS_CSR,                                  g_lbl_new_cert_request),
    LBL_ENTRY(PEM_LABEL_X509_CERTIFICATE,      PEM_CLS_CERT,                                 g_lbl_x509_certificate),
    LBL_ENTRY(PEM_LABEL_TRUSTED_CERTIFICATE,   PEM_CLS_CERT,                                 g_lbl_trusted_cert),
    LBL_ENTRY(PEM_LABEL_ATTRIBUTE_CERT,        PEM_CLS_CERT,                                 g_lbl_attr_cert),
    LBL_ENTRY(PEM_LABEL_DSA_PRIVATE_KEY,       PEM_CLS_PRIVATE_KEY,                          g_lbl_dsa_private_key),
    LBL_ENTRY(PEM_LABEL_DSA_PUBLIC_KEY,        PEM_CLS_PUBLIC_KEY,                           g_lbl_dsa_public_key),
    LBL_ENTRY(PEM_LABEL_EC_PARAMETERS,         PEM_CLS_PARAMS,                               g_lbl_ec_params),
    LBL_ENTRY(PEM_LABEL_DH_PARAMETERS,         PEM_CLS_PARAMS,                               g_lbl_dh_params),
    LBL_ENTRY(PEM_LABEL_OPENSSH_PUBLIC_KEY,    PEM_CLS_PUBLIC_KEY | PEM_CLS_OPENSSH,         g_lbl_openssh_pub_key),
};

#define PEM_LABEL_TABLE_LEN ((uint32_t)(sizeof(g_label_table) / sizeof(g_label_table[0])))

/* ---- Character classification ---- */

INTERNAL int32_t pem_b64_val(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (int32_t)(c - 'A');
    }
    if (c >= 'a' && c <= 'z') {
        return (int32_t)(c - 'a' + 26u);
    }
    if (c >= '0' && c <= '9') {
        return (int32_t)(c - '0' + 52u);
    }
    if (c == '+') {
        return 62;
    }
    if (c == '/') {
        return 63;
    }
    return -1;
}

INTERNAL uint32_t pem_is_wsp(BYTE c) {
    return (c == ' ' || c == '\t') ? 1u : 0u;
}

INTERNAL uint32_t pem_is_eol_byte(BYTE c) {
    return (c == '\r' || c == '\n') ? 1u : 0u;
}

/* RFC 7468 Section 2: labelchar = %x21-2C / %x2E-7E (printable ASCII minus '-') */
INTERNAL uint32_t pem_is_labelchar(BYTE c) {
    if (c >= 0x21u && c <= 0x2Cu) {
        return 1u;
    }
    if (c >= 0x2Eu && c <= 0x7Eu) {
        return 1u;
    }
    return 0u;
}

INTERNAL uint32_t pem_validate_label_internal(const BYTE *lbl, uint32_t len) {
    uint32_t i;
    BYTE prev;
    if (len == 0u || len > PEM_LABEL_CAP) {
        return 0u;
    }
    /* First and last char must be labelchar (cannot start/end with SP or '-'). */
    if (!pem_is_labelchar(lbl[0]) || !pem_is_labelchar(lbl[len - 1u])) {
        return 0u;
    }
    prev = lbl[0];
    for (i = 1u; i < len; i++) {
        BYTE c = lbl[i];
        if (pem_is_labelchar(c)) {
            prev = c;
            continue;
        }
        if (c == ' ' || c == '-') {
            /* Consecutive spaces/hyphens or combinations violate label ABNF. */
            if (prev == ' ' || prev == '-') {
                return 0u;
            }
            prev = c;
            continue;
        }
        return 0u;
    }
    return 1u;
}

INTERNAL uint32_t pem_classify_internal(const BYTE *lbl, uint32_t len) {
    uint32_t i;
    if (len == 0u) {
        return PEM_LABEL_UNKNOWN;
    }
    for (i = 0u; i < PEM_LABEL_TABLE_LEN; i++) {
        if (g_label_table[i].len == len &&
            pem_bytes_eq(lbl, g_label_table[i].name, len)) {
            return g_label_table[i].id;
        }
    }
    return PEM_LABEL_UNKNOWN;
}

INTERNAL uint32_t pem_class_bits_for_id(uint32_t id) {
    uint32_t i;
    for (i = 0u; i < PEM_LABEL_TABLE_LEN; i++) {
        if (g_label_table[i].id == id) {
            return g_label_table[i].cls;
        }
    }
    return 0u;
}

/* ---- Boundary line matching ---- */

/*
 * Check if `src[pos..len)` starts with `-----BEGIN <label>-----`
 * (optionally followed by SP/HT and EOL or EOF).
 * Must be called at start of input or immediately after an EOL.
 * On match, writes label offset/length, line end offset, and CRLF flag.
 */
INTERNAL uint32_t pem_match_begin_line(
    const BYTE *src,
    uint32_t len,
    uint32_t pos,
    uint32_t *out_label_off,
    uint32_t *out_label_len,
    uint32_t *out_after_eol,
    uint32_t *out_crlf
) {
    uint32_t i;
    uint32_t label_start;
    uint32_t label_end;
    uint32_t p;
    uint32_t crlf = 0u;

    if (pos + 16u > len) {
        return 0u;
    }
    if (!pem_bytes_eq(src + pos, g_pem_begin_prefix, 11u)) {
        return 0u;
    }
    label_start = pos + 11u;
    /* Scan to end of line. */
    p = label_start;
    while (p < len && !pem_is_eol_byte(src[p])) {
        p++;
    }
    /* Trim trailing SP/HT after the closing "-----". */
    label_end = p;
    while (label_end > label_start && pem_is_wsp(src[label_end - 1u])) {
        label_end--;
    }
    if (label_end < label_start + 5u) {
        return 0u;
    }
    if (!pem_bytes_eq(src + label_end - 5u, g_pem_dashes, 5u)) {
        return 0u;
    }
    label_end -= 5u;
    i = label_end - label_start;
    if (i == 0u || i > PEM_LABEL_CAP) {
        return 0u;
    }
    /* Advance past EOL. */
    if (p < len) {
        if (src[p] == '\r') {
            p++;
            if (p < len && src[p] == '\n') {
                p++;
                crlf = 1u;
            }
        } else if (src[p] == '\n') {
            p++;
        }
    }
    *out_label_off = label_start;
    *out_label_len = i;
    *out_after_eol = p;
    *out_crlf = crlf;
    return 1u;
}

/*
 * Check if `src[pos..len)` starts with `-----END <label>-----`
 * (optionally followed by SP/HT and EOL or EOF).
 */
INTERNAL uint32_t pem_match_end_line(
    const BYTE *src,
    uint32_t len,
    uint32_t pos,
    uint32_t *out_label_off,
    uint32_t *out_label_len,
    uint32_t *out_after_eol,
    uint32_t *out_crlf
) {
    uint32_t label_start;
    uint32_t label_end;
    uint32_t label_len;
    uint32_t p;
    uint32_t crlf = 0u;

    if (pos + 14u > len) {
        return 0u;
    }
    if (!pem_bytes_eq(src + pos, g_pem_end_prefix, 9u)) {
        return 0u;
    }
    label_start = pos + 9u;
    p = label_start;
    while (p < len && !pem_is_eol_byte(src[p])) {
        p++;
    }
    label_end = p;
    while (label_end > label_start && pem_is_wsp(src[label_end - 1u])) {
        label_end--;
    }
    if (label_end < label_start + 5u) {
        return 0u;
    }
    if (!pem_bytes_eq(src + label_end - 5u, g_pem_dashes, 5u)) {
        return 0u;
    }
    label_end -= 5u;
    label_len = label_end - label_start;
    if (label_len == 0u || label_len > PEM_LABEL_CAP) {
        return 0u;
    }
    if (p < len) {
        if (src[p] == '\r') {
            p++;
            if (p < len && src[p] == '\n') {
                p++;
                crlf = 1u;
            }
        } else if (src[p] == '\n') {
            p++;
        }
    }
    *out_label_off = label_start;
    *out_label_len = label_len;
    *out_after_eol = p;
    *out_crlf = crlf;
    return 1u;
}

/* Advance `pos` to start of the next line (past one EOL). */
INTERNAL uint32_t pem_next_line(const BYTE *src, uint32_t len, uint32_t pos) {
    while (pos < len && !pem_is_eol_byte(src[pos])) {
        pos++;
    }
    if (pos < len) {
        if (src[pos] == '\r') {
            pos++;
            if (pos < len && src[pos] == '\n') {
                pos++;
            }
        } else if (src[pos] == '\n') {
            pos++;
        }
    }
    return pos;
}

/* ---- Core RFC 4648 Base64 encode/decode ---- */

INTERNAL int32_t pem_b64_encode_internal(
    const BYTE *src,
    uint32_t src_len,
    BYTE *dst,
    uint32_t dst_cap,
    uint32_t line_width,
    uint32_t use_crlf,
    uint32_t trailing_eol,
    uint32_t *out_written
) {
    uint32_t i = 0u;
    uint32_t out = 0u;
    uint32_t col = 0u;
    uint32_t eol_len = use_crlf ? 2u : 1u;
    uint32_t quad_idx;

    if (out_written == NULL) {
        return PEM_ERR_NULL;
    }
    *out_written = 0u;

    if (src_len > 0u && src == NULL) {
        return PEM_ERR_NULL;
    }
    if (dst == NULL && dst_cap > 0u) {
        return PEM_ERR_NULL;
    }

    while (i < src_len) {
        uint32_t rem = src_len - i;
        uint32_t b0 = (uint32_t)src[i++];
        uint32_t b1 = (rem > 1u) ? (uint32_t)src[i++] : 0u;
        uint32_t b2 = (rem > 2u) ? (uint32_t)src[i++] : 0u;
        uint32_t triple = (b0 << 16) | (b1 << 8) | b2;
        BYTE quad[4];

        quad[0] = g_b64_alphabet[(triple >> 18) & 0x3Fu];
        quad[1] = g_b64_alphabet[(triple >> 12) & 0x3Fu];
        quad[2] = (rem > 1u) ? g_b64_alphabet[(triple >> 6) & 0x3Fu] : (BYTE)'=';
        quad[3] = (rem > 2u) ? g_b64_alphabet[triple & 0x3Fu] : (BYTE)'=';

        for (quad_idx = 0u; quad_idx < 4u; quad_idx++) {
            if (line_width > 0u && col == line_width) {
                if (out + eol_len > dst_cap) {
                    return PEM_ERR_BUFFER_SMALL;
                }
                if (use_crlf) {
                    dst[out++] = '\r';
                }
                dst[out++] = '\n';
                col = 0u;
            }
            if (out + 1u > dst_cap) {
                return PEM_ERR_BUFFER_SMALL;
            }
            dst[out++] = quad[quad_idx];
            col++;
        }
    }

    if (trailing_eol && src_len > 0u) {
        if (out + eol_len > dst_cap) {
            return PEM_ERR_BUFFER_SMALL;
        }
        if (use_crlf) {
            dst[out++] = '\r';
        }
        dst[out++] = '\n';
    }

    *out_written = out;
    return PEM_OK;
}

typedef struct PemB64Stats {
    uint32_t b64_chars;
    uint32_t line_count;
    uint32_t max_line_len;
    uint32_t pad_count;
    uint32_t has_crlf;
    uint32_t err_off;
} PemB64Stats;

INTERNAL int32_t pem_b64_decode_internal(
    const BYTE *src,
    uint32_t src_len,
    BYTE *dst,
    uint32_t dst_cap,
    uint32_t flags,
    uint32_t *out_written,
    PemB64Stats *stats
) {
    uint32_t i = 0u;
    uint32_t out = 0u;
    uint32_t q[4];
    uint32_t qlen = 0u;
    uint32_t pad_seen = 0u;
    uint32_t pad_total = 0u;
    uint32_t b64_chars = 0u;
    uint32_t line_chars = 0u;
    uint32_t lines = 0u;
    uint32_t max_line = 0u;
    uint32_t has_crlf = 0u;
    uint32_t strict_canon = (flags & PEM_DEC_STRICT_CANON) ? 1u : 0u;
    uint32_t allow_unpad = (flags & PEM_DEC_ALLOW_UNPADDED) ? 1u : 0u;
    uint32_t no_ws = (flags & PEM_DEC_NO_WS) ? 1u : 0u;
    uint32_t strict_64 = (flags & PEM_DEC_STRICT_LINE64) ? 1u : 0u;

    if (out_written == NULL) {
        return PEM_ERR_NULL;
    }
    *out_written = 0u;
    if (stats != NULL) {
        stats->b64_chars = 0u;
        stats->line_count = 0u;
        stats->max_line_len = 0u;
        stats->pad_count = 0u;
        stats->has_crlf = 0u;
        stats->err_off = 0u;
    }

    for (i = 0u; i < src_len; i++) {
        BYTE c = src[i];
        int32_t v;

        if (c == '\r' || c == '\n') {
            if (no_ws) {
                if (stats != NULL) { stats->err_off = i; }
                return PEM_ERR_BAD_CHAR;
            }
            if (c == '\r' && (i + 1u < src_len) && src[i + 1u] == '\n') {
                has_crlf = 1u;
                i++;
            }
            if (line_chars > 0u) {
                lines++;
                if (line_chars > max_line) {
                    max_line = line_chars;
                }
                if (strict_64 && line_chars > 64u) {
                    if (stats != NULL) { stats->err_off = i; }
                    return PEM_ERR_BAD_LENGTH;
                }
                line_chars = 0u;
            }
            continue;
        }
        if (c == ' ' || c == '\t') {
            if (no_ws) {
                if (stats != NULL) { stats->err_off = i; }
                return PEM_ERR_BAD_CHAR;
            }
            continue;
        }
        if (c == '=') {
            pad_seen = 1u;
            pad_total++;
            if (pad_total > 2u) {
                if (stats != NULL) { stats->err_off = i; }
                return PEM_ERR_BAD_PADDING;
            }
            if (qlen < 2u) {
                /* '=' cannot appear in position 0 or 1 of a quartet. */
                if (stats != NULL) { stats->err_off = i; }
                return PEM_ERR_BAD_PADDING;
            }
            q[qlen++] = 0u;
            b64_chars++;
            line_chars++;
            if (qlen == 4u) {
                if (pad_total == 2u) {
                    if (strict_canon && ((q[1] & 0x0Fu) != 0u)) {
                        if (stats != NULL) { stats->err_off = i; }
                        return PEM_ERR_NON_CANONICAL;
                    }
                    if (out + 1u > dst_cap) {
                        if (stats != NULL) { stats->err_off = i; }
                        return PEM_ERR_BUFFER_SMALL;
                    }
                    dst[out++] = (BYTE)((q[0] << 2) | (q[1] >> 4));
                } else {
                    /* pad_total == 1 */
                    if (strict_canon && ((q[2] & 0x03u) != 0u)) {
                        if (stats != NULL) { stats->err_off = i; }
                        return PEM_ERR_NON_CANONICAL;
                    }
                    if (out + 2u > dst_cap) {
                        if (stats != NULL) { stats->err_off = i; }
                        return PEM_ERR_BUFFER_SMALL;
                    }
                    dst[out++] = (BYTE)((q[0] << 2) | (q[1] >> 4));
                    dst[out++] = (BYTE)(((q[1] & 0x0Fu) << 4) | (q[2] >> 2));
                }
                qlen = 0u;
            }
            continue;
        }

        /* Non-padding base64 character after '=' is always illegal. */
        if (pad_seen) {
            if (stats != NULL) { stats->err_off = i; }
            return PEM_ERR_BAD_PADDING;
        }

        v = pem_b64_val(c);
        if (v < 0) {
            if (stats != NULL) { stats->err_off = i; }
            return PEM_ERR_BAD_CHAR;
        }
        q[qlen++] = (uint32_t)v;
        b64_chars++;
        line_chars++;

        if (qlen == 4u) {
            if (out + 3u > dst_cap) {
                if (stats != NULL) { stats->err_off = i; }
                return PEM_ERR_BUFFER_SMALL;
            }
            dst[out++] = (BYTE)((q[0] << 2) | (q[1] >> 4));
            dst[out++] = (BYTE)(((q[1] & 0x0Fu) << 4) | (q[2] >> 2));
            dst[out++] = (BYTE)(((q[2] & 0x03u) << 6) | q[3]);
            qlen = 0u;
        }
    }

    if (line_chars > 0u) {
        lines++;
        if (line_chars > max_line) {
            max_line = line_chars;
        }
        if (strict_64 && line_chars > 64u) {
            if (stats != NULL) { stats->err_off = src_len; }
            return PEM_ERR_BAD_LENGTH;
        }
    }

    if (qlen != 0u) {
        if (pad_seen) {
            /* Incomplete padded quartet (e.g. "AB="). */
            if (stats != NULL) { stats->err_off = src_len; }
            return PEM_ERR_BAD_PADDING;
        }
        if (qlen == 1u) {
            /* 1 base64 char (6 bits) can never encode a full byte. */
            if (stats != NULL) { stats->err_off = src_len; }
            return PEM_ERR_BAD_LENGTH;
        }
        if (!allow_unpad) {
            if (stats != NULL) { stats->err_off = src_len; }
            return PEM_ERR_BAD_PADDING;
        }
        if (qlen == 2u) {
            if (strict_canon && ((q[1] & 0x0Fu) != 0u)) {
                if (stats != NULL) { stats->err_off = src_len; }
                return PEM_ERR_NON_CANONICAL;
            }
            if (out + 1u > dst_cap) {
                return PEM_ERR_BUFFER_SMALL;
            }
            dst[out++] = (BYTE)((q[0] << 2) | (q[1] >> 4));
        } else {
            /* qlen == 3 */
            if (strict_canon && ((q[2] & 0x03u) != 0u)) {
                if (stats != NULL) { stats->err_off = src_len; }
                return PEM_ERR_NON_CANONICAL;
            }
            if (out + 2u > dst_cap) {
                return PEM_ERR_BUFFER_SMALL;
            }
            dst[out++] = (BYTE)((q[0] << 2) | (q[1] >> 4));
            dst[out++] = (BYTE)(((q[1] & 0x0Fu) << 4) | (q[2] >> 2));
        }
    }

    if (stats != NULL) {
        stats->b64_chars = b64_chars;
        stats->line_count = lines;
        stats->max_line_len = max_line;
        stats->pad_count = pad_total;
        stats->has_crlf = has_crlf;
    }

    *out_written = out;
    return PEM_OK;
}

/* ---- Internal scanner for a single block starting at line start `pos` ---- */

INTERNAL int32_t pem_scan_buffer_internal(
    const BYTE *src,
    uint32_t src_len,
    uint32_t flags,
    uint32_t decode_into_pool
) {
    uint32_t pos = 0u;
    uint32_t preamble_start = 0u;
    uint32_t count = 0u;
    uint32_t dec_used = 0u;
    uint32_t allow_empty = (flags & PEM_DEC_ALLOW_EMPTY_BODY) ? 1u : 0u;

    g_block_count = 0u;
    g_dec_used = 0u;
    g_postamble_off = 0u;
    g_postamble_len = 0u;
    g_error_offset = 0u;
    g_last_error = PEM_OK;

    if (src == NULL && src_len > 0u) {
        g_last_error = PEM_ERR_NULL;
        return PEM_ERR_NULL;
    }

    while (pos < src_len) {
        uint32_t b_lbl_off = 0u;
        uint32_t b_lbl_len = 0u;
        uint32_t body_start = 0u;
        uint32_t begin_crlf = 0u;

        if (pem_match_begin_line(src, src_len, pos, &b_lbl_off, &b_lbl_len, &body_start, &begin_crlf)) {
            uint32_t scan_p = body_start;
            uint32_t found_end = 0u;
            uint32_t end_line_start = 0u;
            uint32_t e_lbl_off = 0u;
            uint32_t e_lbl_len = 0u;
            uint32_t after_end = 0u;
            uint32_t end_crlf = 0u;
            uint32_t cls_id;
            PemBlockInfo *bi;

            if (!pem_validate_label_internal(src + b_lbl_off, b_lbl_len)) {
                g_error_offset = b_lbl_off;
                g_last_error = PEM_ERR_BAD_LABEL;
                return PEM_ERR_BAD_LABEL;
            }

            if (count >= PEM_MAX_BLOCKS) {
                g_error_offset = pos;
                g_last_error = PEM_ERR_TOO_MANY_BLOCKS;
                return PEM_ERR_TOO_MANY_BLOCKS;
            }

            /* Find the matching END line (or detect mismatched END / nested BEGIN). */
            while (scan_p < src_len) {
                if (pem_match_end_line(src, src_len, scan_p, &e_lbl_off, &e_lbl_len, &after_end, &end_crlf)) {
                    found_end = 1u;
                    end_line_start = scan_p;
                    break;
                }
                /* If another BEGIN line appears before END, previous block is missing END. */
                {
                    uint32_t nb_off = 0u, nb_len = 0u, nb_after = 0u, nb_crlf = 0u;
                    if (pem_match_begin_line(src, src_len, scan_p, &nb_off, &nb_len, &nb_after, &nb_crlf)) {
                        g_error_offset = scan_p;
                        g_last_error = PEM_ERR_MISSING_END;
                        return PEM_ERR_MISSING_END;
                    }
                }
                scan_p = pem_next_line(src, src_len, scan_p);
            }

            if (!found_end) {
                g_error_offset = pos;
                g_last_error = PEM_ERR_MISSING_END;
                return PEM_ERR_MISSING_END;
            }

            if (e_lbl_len != b_lbl_len ||
                !pem_bytes_eq(src + b_lbl_off, src + e_lbl_off, b_lbl_len)) {
                g_error_offset = e_lbl_off;
                g_last_error = PEM_ERR_LABEL_MISMATCH;
                return PEM_ERR_LABEL_MISMATCH;
            }

            cls_id = pem_classify_internal(src + b_lbl_off, b_lbl_len);
            bi = &g_blocks[count];
            bi->block_off = pos;
            bi->block_end = after_end;
            bi->preamble_off = preamble_start;
            bi->preamble_len = pos - preamble_start;
            bi->label_off = b_lbl_off;
            bi->label_len = b_lbl_len;
            bi->label_kind = cls_id;
            bi->label_class = pem_class_bits_for_id(cls_id);
            bi->body_off = body_start;
            bi->body_len = end_line_start - body_start;
            bi->decoded_off = 0u;
            bi->decoded_len = 0u;
            bi->b64_chars = 0u;
            bi->line_count = 0u;
            bi->max_line_len = 0u;
            bi->pad_count = 0u;
            bi->has_crlf = (begin_crlf | end_crlf);
            bi->decoded_valid = 0u;
            bi->status = PEM_OK;

            if (decode_into_pool) {
                PemB64Stats st;
                uint32_t written = 0u;
                int32_t rc = pem_b64_decode_internal(
                    src + bi->body_off,
                    bi->body_len,
                    g_dec_buf + dec_used,
                    PEM_DEC_CAP - dec_used,
                    flags,
                    &written,
                    &st
                );
                bi->b64_chars = st.b64_chars;
                bi->line_count = st.line_count;
                bi->max_line_len = st.max_line_len;
                bi->pad_count = st.pad_count;
                bi->has_crlf |= st.has_crlf;
                if (rc != PEM_OK) {
                    bi->status = rc;
                    g_error_offset = bi->body_off + st.err_off;
                    g_last_error = rc;
                    return rc;
                }
                if (written == 0u && !allow_empty) {
                    bi->status = PEM_ERR_BAD_LENGTH;
                    g_error_offset = bi->body_off;
                    g_last_error = PEM_ERR_BAD_LENGTH;
                    return PEM_ERR_BAD_LENGTH;
                }
                bi->decoded_off = dec_used;
                bi->decoded_len = written;
                bi->decoded_valid = 1u;
                dec_used += written;
            }

            count++;
            pos = after_end;
            preamble_start = after_end;
            continue;
        }

        /* Standalone END line outside a block. */
        {
            uint32_t e_off = 0u, e_len = 0u, e_after = 0u, e_crlf = 0u;
            if (pem_match_end_line(src, src_len, pos, &e_off, &e_len, &e_after, &e_crlf)) {
                g_error_offset = pos;
                g_last_error = PEM_ERR_LABEL_MISMATCH;
                return PEM_ERR_LABEL_MISMATCH;
            }
        }

        pos = pem_next_line(src, src_len, pos);
    }

    if (preamble_start < src_len) {
        g_postamble_off = preamble_start;
        g_postamble_len = src_len - preamble_start;
    }

    g_block_count = count;
    g_dec_used = dec_used;
    g_last_error = PEM_OK;
    return (int32_t)count;
}

/* ---- Exported buffer accessors ---- */

WASM_EXPORT uint32_t pem_abi_version(void) {
    return PEM_ABI_VERSION;
}

WASM_EXPORT BYTE *pem_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT uint32_t pem_in_cap(void) {
    return PEM_IN_CAP;
}

WASM_EXPORT BYTE *pem_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t pem_out_cap(void) {
    return PEM_OUT_CAP;
}

WASM_EXPORT BYTE *pem_dec_buf(void) {
    return g_dec_buf;
}

WASM_EXPORT uint32_t pem_dec_cap(void) {
    return PEM_DEC_CAP;
}

WASM_EXPORT BYTE *pem_label_buf(void) {
    return g_label_buf;
}

WASM_EXPORT uint32_t pem_label_cap(void) {
    return PEM_LABEL_CAP;
}

WASM_EXPORT int32_t pem_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t pem_last_error_offset(void) {
    return g_error_offset;
}

WASM_EXPORT uint32_t pem_last_out_len(void) {
    return g_last_out_len;
}

WASM_EXPORT void pem_reset(void) {
    g_block_count = 0u;
    g_dec_used = 0u;
    g_last_out_len = 0u;
    g_postamble_off = 0u;
    g_postamble_len = 0u;
    g_error_offset = 0u;
    g_last_error = PEM_OK;
    pem_zero((BYTE *)&g_openssh_info, (uint32_t)sizeof(g_openssh_info));
}

/* ---- Exported label classifier API ---- */

WASM_EXPORT uint32_t pem_validate_label(const BYTE *label, uint32_t label_len) {
    if (label == NULL) {
        return 0u;
    }
    return pem_validate_label_internal(label, label_len);
}

WASM_EXPORT uint32_t pem_classify_label(const BYTE *label, uint32_t label_len) {
    if (label == NULL) {
        return PEM_LABEL_UNKNOWN;
    }
    return pem_classify_internal(label, label_len);
}

WASM_EXPORT uint32_t pem_label_class_bits(uint32_t label_kind) {
    return pem_class_bits_for_id(label_kind);
}

WASM_EXPORT uint32_t pem_label_name_copy(uint32_t label_kind, BYTE *dst, uint32_t dst_cap) {
    uint32_t i;
    if (dst == NULL || dst_cap == 0u) {
        return 0u;
    }
    for (i = 0u; i < PEM_LABEL_TABLE_LEN; i++) {
        if (g_label_table[i].id == label_kind) {
            uint32_t len = g_label_table[i].len;
            if (len + 1u > dst_cap) {
                return 0u;
            }
            pem_copy(dst, g_label_table[i].name, len);
            dst[len] = 0u;
            return len;
        }
    }
    dst[0] = 0u;
    return 0u;
}

WASM_EXPORT uint32_t pem_label_name_to_buf(uint32_t label_kind) {
    return pem_label_name_copy(label_kind, g_label_buf, PEM_LABEL_CAP);
}

WASM_EXPORT uint32_t pem_label_is_private_key(uint32_t label_kind) {
    return (pem_class_bits_for_id(label_kind) & PEM_CLS_PRIVATE_KEY) ? 1u : 0u;
}

WASM_EXPORT uint32_t pem_label_is_encrypted(uint32_t label_kind) {
    return (pem_class_bits_for_id(label_kind) & PEM_CLS_ENCRYPTED) ? 1u : 0u;
}

WASM_EXPORT uint32_t pem_label_table_count(void) {
    return PEM_LABEL_TABLE_LEN;
}

/* ---- Exported Base64 encode/decode API ---- */

WASM_EXPORT uint32_t pem_b64_encoded_size(uint32_t raw_len, uint32_t line_width, uint32_t flags) {
    uint32_t raw_b64;
    uint32_t eol_len;
    uint32_t breaks = 0u;
    uint32_t total;

    if (raw_len == 0u) {
        return 0u;
    }
    if (flags & PEM_ENC_NO_WRAP) {
        line_width = 0u;
    } else if (flags & PEM_ENC_WRAP_70) {
        line_width = 70u;
    } else if (line_width == 0u) {
        line_width = PEM_DEFAULT_LINE_WIDTH;
    }
    /* Guard overflow for very large inputs. */
    if (raw_len > 0x3FFFFFFCu) {
        return 0u;
    }
    raw_b64 = ((raw_len + 2u) / 3u) * 4u;
    eol_len = (flags & PEM_ENC_CRLF) ? 2u : 1u;
    if (line_width > 0u && raw_b64 > line_width) {
        breaks = (raw_b64 - 1u) / line_width;
    }
    total = raw_b64 + breaks * eol_len;
    if (!(flags & PEM_ENC_NO_TRAILING_EOL)) {
        total += eol_len;
    }
    return total;
}

WASM_EXPORT int32_t pem_b64_encode(
    const BYTE *src,
    uint32_t src_len,
    BYTE *dst,
    uint32_t dst_cap,
    uint32_t flags
) {
    uint32_t width = PEM_DEFAULT_LINE_WIDTH;
    uint32_t use_crlf = (flags & PEM_ENC_CRLF) ? 1u : 0u;
    uint32_t trailing = (flags & PEM_ENC_NO_TRAILING_EOL) ? 0u : 1u;
    uint32_t written = 0u;
    int32_t rc;

    if (flags & PEM_ENC_NO_WRAP) {
        width = 0u;
    } else if (flags & PEM_ENC_WRAP_70) {
        width = 70u;
    }

    rc = pem_b64_encode_internal(src, src_len, dst, dst_cap, width, use_crlf, trailing, &written);
    g_last_error = rc;
    g_last_out_len = written;
    if (rc != PEM_OK) {
        return rc;
    }
    return (int32_t)written;
}

WASM_EXPORT int32_t pem_b64_encode_buf(uint32_t src_len, uint32_t flags) {
    if (src_len > PEM_IN_CAP) {
        g_last_error = PEM_ERR_BUFFER_SMALL;
        return PEM_ERR_BUFFER_SMALL;
    }
    return pem_b64_encode(g_in_buf, src_len, g_out_buf, PEM_OUT_CAP, flags);
}

WASM_EXPORT int32_t pem_b64_decode(
    const BYTE *src,
    uint32_t src_len,
    BYTE *dst,
    uint32_t dst_cap,
    uint32_t flags
) {
    PemB64Stats st;
    uint32_t written = 0u;
    int32_t rc;

    if (src == NULL && src_len > 0u) {
        g_last_error = PEM_ERR_NULL;
        return PEM_ERR_NULL;
    }
    if (dst == NULL && dst_cap > 0u) {
        g_last_error = PEM_ERR_NULL;
        return PEM_ERR_NULL;
    }

    rc = pem_b64_decode_internal(src, src_len, dst, dst_cap, flags, &written, &st);
    g_last_error = rc;
    g_error_offset = st.err_off;
    g_last_out_len = written;
    if (rc != PEM_OK) {
        return rc;
    }
    return (int32_t)written;
}

WASM_EXPORT int32_t pem_b64_decode_buf(uint32_t src_len, uint32_t flags) {
    if (src_len > PEM_IN_CAP) {
        g_last_error = PEM_ERR_BUFFER_SMALL;
        return PEM_ERR_BUFFER_SMALL;
    }
    return pem_b64_decode(g_in_buf, src_len, g_dec_buf, PEM_DEC_CAP, flags);
}

/* ---- Exported PEM block encode API ---- */

WASM_EXPORT int32_t pem_encode_block(
    const BYTE *label,
    uint32_t label_len,
    const BYTE *der,
    uint32_t der_len,
    BYTE *dst,
    uint32_t dst_cap,
    uint32_t flags
) {
    uint32_t out = 0u;
    uint32_t use_crlf = (flags & PEM_ENC_CRLF) ? 1u : 0u;
    uint32_t trailing = (flags & PEM_ENC_NO_TRAILING_EOL) ? 0u : 1u;
    uint32_t eol_len = use_crlf ? 2u : 1u;
    uint32_t width = PEM_DEFAULT_LINE_WIDTH;
    uint32_t body_written = 0u;
    uint32_t need_header;
    uint32_t need_footer;
    int32_t rc;

    g_last_out_len = 0u;
    if (label == NULL || dst == NULL) {
        g_last_error = PEM_ERR_NULL;
        return PEM_ERR_NULL;
    }
    if (der == NULL && der_len > 0u) {
        g_last_error = PEM_ERR_NULL;
        return PEM_ERR_NULL;
    }
    if (!pem_validate_label_internal(label, label_len)) {
        g_last_error = PEM_ERR_BAD_LABEL;
        return PEM_ERR_BAD_LABEL;
    }

    if (flags & PEM_ENC_NO_WRAP) {
        width = 0u;
    } else if (flags & PEM_ENC_WRAP_70) {
        width = 70u;
    }

    need_header = 11u + label_len + 5u + eol_len;
    need_footer = 9u + label_len + 5u + (trailing ? eol_len : 0u);
    if (need_header > dst_cap) {
        g_last_error = PEM_ERR_BUFFER_SMALL;
        return PEM_ERR_BUFFER_SMALL;
    }

    /* -----BEGIN <label>-----<EOL> */
    pem_copy(dst + out, g_pem_begin_prefix, 11u);
    out += 11u;
    pem_copy(dst + out, label, label_len);
    out += label_len;
    pem_copy(dst + out, g_pem_dashes, 5u);
    out += 5u;
    if (use_crlf) {
        dst[out++] = '\r';
    }
    dst[out++] = '\n';

    if (der_len > 0u) {
        if (out + need_footer > dst_cap) {
            g_last_error = PEM_ERR_BUFFER_SMALL;
            return PEM_ERR_BUFFER_SMALL;
        }
        rc = pem_b64_encode_internal(
            der,
            der_len,
            dst + out,
            dst_cap - out - need_footer,
            width,
            use_crlf,
            1u,
            &body_written
        );
        if (rc != PEM_OK) {
            g_last_error = rc;
            return rc;
        }
        out += body_written;
    }

    if (out + need_footer > dst_cap) {
        g_last_error = PEM_ERR_BUFFER_SMALL;
        return PEM_ERR_BUFFER_SMALL;
    }

    /* -----END <label>-----[<EOL>] */
    pem_copy(dst + out, g_pem_end_prefix, 9u);
    out += 9u;
    pem_copy(dst + out, label, label_len);
    out += label_len;
    pem_copy(dst + out, g_pem_dashes, 5u);
    out += 5u;
    if (trailing) {
        if (use_crlf) {
            dst[out++] = '\r';
        }
        dst[out++] = '\n';
    }

    g_last_out_len = out;
    g_last_error = PEM_OK;
    return (int32_t)out;
}

WASM_EXPORT int32_t pem_encode_block_by_kind(
    uint32_t label_kind,
    const BYTE *der,
    uint32_t der_len,
    BYTE *dst,
    uint32_t dst_cap,
    uint32_t flags
) {
    uint32_t i;
    for (i = 0u; i < PEM_LABEL_TABLE_LEN; i++) {
        if (g_label_table[i].id == label_kind) {
            return pem_encode_block(
                g_label_table[i].name,
                g_label_table[i].len,
                der,
                der_len,
                dst,
                dst_cap,
                flags
            );
        }
    }
    g_last_error = PEM_ERR_BAD_LABEL;
    return PEM_ERR_BAD_LABEL;
}

WASM_EXPORT int32_t pem_encode_block_buf(uint32_t label_len, uint32_t der_len, uint32_t flags) {
    if (label_len > PEM_LABEL_CAP || der_len > PEM_IN_CAP) {
        g_last_error = PEM_ERR_BUFFER_SMALL;
        return PEM_ERR_BUFFER_SMALL;
    }
    return pem_encode_block(g_label_buf, label_len, g_in_buf, der_len, g_out_buf, PEM_OUT_CAP, flags);
}

WASM_EXPORT int32_t pem_encode_kind_buf(uint32_t label_kind, uint32_t der_len, uint32_t flags) {
    if (der_len > PEM_IN_CAP) {
        g_last_error = PEM_ERR_BUFFER_SMALL;
        return PEM_ERR_BUFFER_SMALL;
    }
    return pem_encode_block_by_kind(label_kind, g_in_buf, der_len, g_out_buf, PEM_OUT_CAP, flags);
}

/* ---- Exported multi-block scanner / parser API ---- */

WASM_EXPORT int32_t pem_scan_all(const BYTE *src, uint32_t src_len, uint32_t flags) {
    return pem_scan_buffer_internal(src, src_len, flags, 1u);
}

WASM_EXPORT int32_t pem_scan_all_buf(uint32_t src_len, uint32_t flags) {
    if (src_len > PEM_IN_CAP) {
        g_last_error = PEM_ERR_BUFFER_SMALL;
        return PEM_ERR_BUFFER_SMALL;
    }
    return pem_scan_buffer_internal(g_in_buf, src_len, flags, 1u);
}

WASM_EXPORT int32_t pem_scan_headers_buf(uint32_t src_len, uint32_t flags) {
    if (src_len > PEM_IN_CAP) {
        g_last_error = PEM_ERR_BUFFER_SMALL;
        return PEM_ERR_BUFFER_SMALL;
    }
    return pem_scan_buffer_internal(g_in_buf, src_len, flags, 0u);
}

/* Convenience single-block decoder: parses first block and copies label + DER. */
WASM_EXPORT int32_t pem_decode_single(
    const BYTE *src,
    uint32_t src_len,
    BYTE *der_out,
    uint32_t der_cap,
    uint32_t *out_label_kind,
    uint32_t flags
) {
    int32_t n;
    PemBlockInfo *bi;

    if (out_label_kind != NULL) {
        *out_label_kind = PEM_LABEL_UNKNOWN;
    }
    n = pem_scan_buffer_internal(src, src_len, flags, 1u);
    if (n < 0) {
        return n;
    }
    if (n == 0) {
        g_last_error = PEM_ERR_NO_BLOCK;
        return PEM_ERR_NO_BLOCK;
    }
    bi = &g_blocks[0];
    if (bi->decoded_len > der_cap) {
        g_last_error = PEM_ERR_BUFFER_SMALL;
        return PEM_ERR_BUFFER_SMALL;
    }
    if (bi->decoded_len > 0u && der_out != NULL) {
        pem_copy(der_out, g_dec_buf + bi->decoded_off, bi->decoded_len);
    }
    if (out_label_kind != NULL) {
        *out_label_kind = bi->label_kind;
    }
    return (int32_t)bi->decoded_len;
}

WASM_EXPORT uint32_t pem_block_count(void) {
    return g_block_count;
}

WASM_EXPORT uint32_t pem_postamble_off(void) {
    return g_postamble_off;
}

WASM_EXPORT uint32_t pem_postamble_len(void) {
    return g_postamble_len;
}

WASM_EXPORT uint32_t pem_decoded_pool_used(void) {
    return g_dec_used;
}

WASM_EXPORT int32_t pem_find_first_by_kind(uint32_t label_kind) {
    uint32_t i;
    for (i = 0u; i < g_block_count; i++) {
        if (g_blocks[i].label_kind == label_kind) {
            return (int32_t)i;
        }
    }
    return PEM_ERR_NO_BLOCK;
}

WASM_EXPORT int32_t pem_find_next_by_kind(uint32_t label_kind, uint32_t start_index) {
    uint32_t i;
    for (i = start_index; i < g_block_count; i++) {
        if (g_blocks[i].label_kind == label_kind) {
            return (int32_t)i;
        }
    }
    return PEM_ERR_NO_BLOCK;
}

WASM_EXPORT uint32_t pem_count_by_kind(uint32_t label_kind) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < g_block_count; i++) {
        if (g_blocks[i].label_kind == label_kind) {
            n++;
        }
    }
    return n;
}

/* ---- Block field getters ---- */

#define CHECK_IDX(idx, ret_err) \
    if ((idx) >= g_block_count) { g_last_error = PEM_ERR_BAD_INDEX; return (ret_err); }

WASM_EXPORT uint32_t pem_block_off(uint32_t idx)          { CHECK_IDX(idx, 0u); return g_blocks[idx].block_off; }
WASM_EXPORT uint32_t pem_block_end(uint32_t idx)          { CHECK_IDX(idx, 0u); return g_blocks[idx].block_end; }
WASM_EXPORT uint32_t pem_block_preamble_off(uint32_t idx) { CHECK_IDX(idx, 0u); return g_blocks[idx].preamble_off; }
WASM_EXPORT uint32_t pem_block_preamble_len(uint32_t idx) { CHECK_IDX(idx, 0u); return g_blocks[idx].preamble_len; }
WASM_EXPORT uint32_t pem_block_label_off(uint32_t idx)    { CHECK_IDX(idx, 0u); return g_blocks[idx].label_off; }
WASM_EXPORT uint32_t pem_block_label_len(uint32_t idx)    { CHECK_IDX(idx, 0u); return g_blocks[idx].label_len; }
WASM_EXPORT uint32_t pem_block_label_kind(uint32_t idx)   { CHECK_IDX(idx, 0u); return g_blocks[idx].label_kind; }
WASM_EXPORT uint32_t pem_block_label_class(uint32_t idx)  { CHECK_IDX(idx, 0u); return g_blocks[idx].label_class; }
WASM_EXPORT uint32_t pem_block_body_off(uint32_t idx)     { CHECK_IDX(idx, 0u); return g_blocks[idx].body_off; }
WASM_EXPORT uint32_t pem_block_body_len(uint32_t idx)     { CHECK_IDX(idx, 0u); return g_blocks[idx].body_len; }
WASM_EXPORT uint32_t pem_block_decoded_off(uint32_t idx)  { CHECK_IDX(idx, 0u); return g_blocks[idx].decoded_off; }
WASM_EXPORT uint32_t pem_block_decoded_len(uint32_t idx)  { CHECK_IDX(idx, 0u); return g_blocks[idx].decoded_len; }
WASM_EXPORT uint32_t pem_block_b64_chars(uint32_t idx)    { CHECK_IDX(idx, 0u); return g_blocks[idx].b64_chars; }
WASM_EXPORT uint32_t pem_block_line_count(uint32_t idx)   { CHECK_IDX(idx, 0u); return g_blocks[idx].line_count; }
WASM_EXPORT uint32_t pem_block_max_line_len(uint32_t idx) { CHECK_IDX(idx, 0u); return g_blocks[idx].max_line_len; }
WASM_EXPORT uint32_t pem_block_pad_count(uint32_t idx)    { CHECK_IDX(idx, 0u); return g_blocks[idx].pad_count; }
WASM_EXPORT uint32_t pem_block_has_crlf(uint32_t idx)     { CHECK_IDX(idx, 0u); return g_blocks[idx].has_crlf; }
WASM_EXPORT int32_t  pem_block_status(uint32_t idx)       { CHECK_IDX(idx, PEM_ERR_BAD_INDEX); return g_blocks[idx].status; }

/* ---- OpenSSH private key v1 binary header parser ---- */

/*
 * Format (PROTOCOL.key):
 *   "openssh-key-v1\0" (15 bytes)
 *   string ciphername
 *   string kdfname
 *   string kdfoptions
 *   uint32 number of keys N
 *   string publickey1 .. publickeyN
 *   string encrypted_padded_private_list
 */
INTERNAL int32_t pem_parse_openssh_v1_internal(const BYTE *data, uint32_t len) {
    uint32_t p = 0u;
    uint32_t slen = 0u;
    uint32_t i;

    pem_zero((BYTE *)&g_openssh_info, (uint32_t)sizeof(g_openssh_info));
    if (data == NULL || len < 15u + 4u * 4u) {
        g_last_error = PEM_ERR_BAD_OPENSSH;
        return PEM_ERR_BAD_OPENSSH;
    }
    if (!pem_bytes_eq(data, g_openssh_magic, 15u)) {
        g_last_error = PEM_ERR_BAD_OPENSSH;
        return PEM_ERR_BAD_OPENSSH;
    }
    p = 15u;

    /* ciphername */
    if (p + 4u > len) { g_last_error = PEM_ERR_BAD_OPENSSH; return PEM_ERR_BAD_OPENSSH; }
    slen = pem_read_be32(data + p);
    p += 4u;
    if (slen > len - p) { g_last_error = PEM_ERR_BAD_OPENSSH; return PEM_ERR_BAD_OPENSSH; }
    g_openssh_info.cipher_off = p;
    g_openssh_info.cipher_len = slen;
    p += slen;

    /* kdfname */
    if (p + 4u > len) { g_last_error = PEM_ERR_BAD_OPENSSH; return PEM_ERR_BAD_OPENSSH; }
    slen = pem_read_be32(data + p);
    p += 4u;
    if (slen > len - p) { g_last_error = PEM_ERR_BAD_OPENSSH; return PEM_ERR_BAD_OPENSSH; }
    g_openssh_info.kdf_off = p;
    g_openssh_info.kdf_len = slen;
    p += slen;

    /* kdfoptions */
    if (p + 4u > len) { g_last_error = PEM_ERR_BAD_OPENSSH; return PEM_ERR_BAD_OPENSSH; }
    slen = pem_read_be32(data + p);
    p += 4u;
    if (slen > len - p) { g_last_error = PEM_ERR_BAD_OPENSSH; return PEM_ERR_BAD_OPENSSH; }
    g_openssh_info.kdfopts_off = p;
    g_openssh_info.kdfopts_len = slen;
    p += slen;

    /* num_keys */
    if (p + 4u > len) { g_last_error = PEM_ERR_BAD_OPENSSH; return PEM_ERR_BAD_OPENSSH; }
    g_openssh_info.num_keys = pem_read_be32(data + p);
    p += 4u;
    if (g_openssh_info.num_keys > 64u) {
        g_last_error = PEM_ERR_BAD_OPENSSH;
        return PEM_ERR_BAD_OPENSSH;
    }

    for (i = 0u; i < g_openssh_info.num_keys; i++) {
        if (p + 4u > len) { g_last_error = PEM_ERR_BAD_OPENSSH; return PEM_ERR_BAD_OPENSSH; }
        slen = pem_read_be32(data + p);
        p += 4u;
        if (slen > len - p) { g_last_error = PEM_ERR_BAD_OPENSSH; return PEM_ERR_BAD_OPENSSH; }
        if (i == 0u) {
            g_openssh_info.pubkey_off = p;
            g_openssh_info.pubkey_len = slen;
        }
        p += slen;
    }

    /* private payload */
    if (p + 4u > len) { g_last_error = PEM_ERR_BAD_OPENSSH; return PEM_ERR_BAD_OPENSSH; }
    slen = pem_read_be32(data + p);
    p += 4u;
    if (slen > len - p) { g_last_error = PEM_ERR_BAD_OPENSSH; return PEM_ERR_BAD_OPENSSH; }
    g_openssh_info.priv_off = p;
    g_openssh_info.priv_len = slen;

    /* Encrypted iff ciphername != "none". */
    if (g_openssh_info.cipher_len == 4u &&
        data[g_openssh_info.cipher_off + 0u] == 'n' &&
        data[g_openssh_info.cipher_off + 1u] == 'o' &&
        data[g_openssh_info.cipher_off + 2u] == 'n' &&
        data[g_openssh_info.cipher_off + 3u] == 'e') {
        g_openssh_info.is_encrypted = 0u;
    } else {
        g_openssh_info.is_encrypted = 1u;
    }

    g_openssh_info.valid = 1u;
    g_last_error = PEM_OK;
    return PEM_OK;
}

WASM_EXPORT int32_t pem_parse_openssh_block(uint32_t idx) {
    CHECK_IDX(idx, PEM_ERR_BAD_INDEX);
    if (!g_blocks[idx].decoded_valid) {
        g_last_error = PEM_ERR_NO_BLOCK;
        return PEM_ERR_NO_BLOCK;
    }
    return pem_parse_openssh_v1_internal(
        g_dec_buf + g_blocks[idx].decoded_off,
        g_blocks[idx].decoded_len
    );
}

WASM_EXPORT uint32_t pem_openssh_valid(void)        { return g_openssh_info.valid; }
WASM_EXPORT uint32_t pem_openssh_cipher_off(void)   { return g_openssh_info.cipher_off; }
WASM_EXPORT uint32_t pem_openssh_cipher_len(void)   { return g_openssh_info.cipher_len; }
WASM_EXPORT uint32_t pem_openssh_kdf_off(void)      { return g_openssh_info.kdf_off; }
WASM_EXPORT uint32_t pem_openssh_kdf_len(void)      { return g_openssh_info.kdf_len; }
WASM_EXPORT uint32_t pem_openssh_num_keys(void)     { return g_openssh_info.num_keys; }
WASM_EXPORT uint32_t pem_openssh_pubkey_off(void)   { return g_openssh_info.pubkey_off; }
WASM_EXPORT uint32_t pem_openssh_pubkey_len(void)   { return g_openssh_info.pubkey_len; }
WASM_EXPORT uint32_t pem_openssh_priv_off(void)     { return g_openssh_info.priv_off; }
WASM_EXPORT uint32_t pem_openssh_priv_len(void)     { return g_openssh_info.priv_len; }
WASM_EXPORT uint32_t pem_openssh_is_encrypted(void) { return g_openssh_info.is_encrypted; }
