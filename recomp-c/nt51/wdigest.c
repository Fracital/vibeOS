/*
 * NT 5.1 (Windows XP SP1) wdigest.dll core ported to standalone wasm32 C.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - ds/security/protocols/digest/parser.cxx:
 *       MD5_AUTH_NAMES[20], STATE_TYPE state machine (DigestParser2),
 *       DigestProcessEntry, CheckBSlashChar, CheckItemInList.
 *   - ds/security/protocols/digest/auth.h:
 *       DIGEST_TYPE, QOP_TYPE, ALGORITHM_TYPE, CHARSET_TYPE,
 *       MD5_AUTH_NAME enum, COLONSTR, AUTHSTR, AUTHINTSTR, AUTHCONFSTR,
 *       MD5STR, MD5_SESSSTR, ZERO32STR, NCNUM (8), NCFIRST ("00000001").
 *   - ds/security/protocols/digest/auth.cxx:
 *       DigestInit, DigestFree, DigestIsValid, DigestHash7,
 *       DigestCalcHA1 (MD5 and MD5-sess), DigestCalcChalRsp
 *       (qop=auth, auth-int, auth-conf, and RFC 2069 unspecified).
 *   - ds/security/protocols/digest/util.cxx:
 *       BinToHex, HexToBin, BackslashEncodeString.
 *   - ds/security/protocols/digest/nonce.h and nonce.cxx:
 *       NONCE_PRIVATE_KEY_BYTESIZE, RANDDATA_BYTESIZE, MD5_HASH_BYTESIZE,
 *       MD5_HASH_HEX_SIZE, OPAQUE_RANDATA_SIZE, NonceInitialize,
 *       NonceCreate, NonceIsValid, NonceIsExpired, NonceIsTampered,
 *       NonceHash, OpaqueCreate.
 *   - ds/security/protocols/digest/global.h:
 *       CHAR_BACKSLASH, CHAR_DQUOTE, CHAR_EQUAL, CHAR_COMMA, CHAR_NULL.
 *   - RFC 1321 MD5 message-digest algorithm and RFC 2617 HTTP Digest auth.
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / NT types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef int32_t  NTSTATUS;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS / HRESULT codes ---- */

#define STATUS_SUCCESS              ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL         ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_PARAMETER    ((NTSTATUS)0xC000000D)
#define STATUS_BUFFER_TOO_SMALL     ((NTSTATUS)0xC0000023)
#define STATUS_WRONG_PASSWORD       ((NTSTATUS)0xC000006A)
#define STATUS_INVALID_HANDLE       ((NTSTATUS)0xC0000008)
#define STATUS_INSUFFICIENT_RES     ((NTSTATUS)0xC000009A)
#define STATUS_INTERNAL_ERROR       ((NTSTATUS)0xC00000E5)
#define STATUS_UNMAPPABLE_CHAR      ((NTSTATUS)0xC0000161)
#define SEC_E_INVALID_TOKEN         ((NTSTATUS)0x80090308)
#define SEC_E_INSUFFICIENT_MEMORY   ((NTSTATUS)0x80090300)
#define SEC_E_NO_CREDENTIALS        ((NTSTATUS)0x8009030E)
#define SEC_E_UNSUPPORTED_FUNCTION  ((NTSTATUS)0x80090302)
#define E_FAIL                      ((NTSTATUS)0x80004005)
#define STATUS_NONCE_EXPIRED        ((NTSTATUS)0xC0000201)
#define STATUS_NONCE_TAMPERED       ((NTSTATUS)0xC0000202)

#define NT_SUCCESS(s) ((NTSTATUS)(s) >= 0)

/* ---- global.h character constants ---- */

#define CHAR_BACKSLASH '\\'
#define CHAR_DQUOTE    '"'
#define CHAR_EQUAL     '='
#define CHAR_COMMA     ','
#define CHAR_NULL      '\0'
#define CHAR_COLON     ':'

/* ---- auth.h / nonce.h constants ---- */

#define NONCE_PRIVATE_KEY_BYTESIZE  16u
#define RANDDATA_BYTESIZE           16u
#define TIMESTAMP_BYTESIZE          4u
#define MD5_HASH_BYTESIZE           16u
#define MD5_HASH_HEX_SIZE           32u
#define NONCE_TIME_LOC              0u
#define NONCE_RANDDATA_LOC          (2u * TIMESTAMP_BYTESIZE)
#define NONCE_HASH_LOC              (NONCE_RANDDATA_LOC + (2u * RANDDATA_BYTESIZE))
#define NONCE_SIZE                  (NONCE_HASH_LOC + MD5_HASH_HEX_SIZE)
#define OPAQUE_RANDATA_SIZE         16u
#define OPAQUE_SIZE                 (OPAQUE_RANDATA_SIZE * 2u)

#define NCNUM                       8u
#define NCFIRST                     "00000001"
#define ZERO32STR                   "00000000000000000000000000000000"

#define COLONSTR                    ":"
#define COLONSTR_LEN                1u
#define AUTHSTR                     "auth"
#define AUTHSTR_LEN                 4u
#define AUTHINTSTR                  "auth-int"
#define AUTHINTSTR_LEN              8u
#define AUTHCONFSTR                 "auth-conf"
#define AUTHCONFSTR_LEN             9u
#define MD5STR                      "MD5"
#define MD5_SESSSTR                 "MD5-sess"
#define MD5_UTF8STR                 "utf-8"

/* ---- Enums from auth.h ---- */

enum DIGEST_TYPE {
    DIGEST_UNDEFINED    = 0,
    NO_DIGEST_SPECIFIED = 1,
    DIGEST_CLIENT       = 2,
    DIGEST_SERVER       = 3,
    SASL_SERVER         = 4,
    SASL_CLIENT         = 5
};

enum QOP_TYPE {
    QOP_UNDEFINED    = 0,
    NO_QOP_SPECIFIED = 1,
    QOP_AUTH         = 2,
    QOP_AUTH_INT     = 3,
    QOP_AUTH_CONF    = 4
};

enum ALGORITHM_TYPE {
    ALGORITHM_UNDEFINED    = 0,
    NO_ALGORITHM_SPECIFIED = 1,
    ALG_MD5                = 2,
    ALG_MD5_SESS           = 3
};

enum CHARSET_TYPE {
    CHARSET_UNDEFINED = 0,
    ISO_8859_1        = 1,
    UTF_8             = 2,
    UTF_8_SUBSET      = 3
};

/* Keep in sync with MD5_AUTH_NAMES in parser.cxx */
enum MD5_AUTH_NAME {
    MD5_AUTH_USERNAME  = 0,
    MD5_AUTH_REALM     = 1,
    MD5_AUTH_NONCE     = 2,
    MD5_AUTH_CNONCE    = 3,
    MD5_AUTH_NC        = 4,
    MD5_AUTH_ALGORITHM = 5,
    MD5_AUTH_QOP       = 6,
    MD5_AUTH_METHOD    = 7,
    MD5_AUTH_URI       = 8,
    MD5_AUTH_RESPONSE  = 9,
    MD5_AUTH_HENTITY   = 10,
    MD5_AUTH_AUTHZID   = 11,
    MD5_AUTH_DOMAIN    = 12,
    MD5_AUTH_STALE     = 13,
    MD5_AUTH_OPAQUE    = 14,
    MD5_AUTH_MAXBUF    = 15,
    MD5_AUTH_CHARSET   = 16,
    MD5_AUTH_CIPHER    = 17,
    MD5_AUTH_DIGESTURI = 18,
    MD5_AUTH_RSPAUTH   = 19,
    MD5_AUTH_LAST      = 20
};

static const char *const g_auth_names[MD5_AUTH_LAST] = {
    "username",
    "realm",
    "nonce",
    "cnonce",
    "nc",
    "algorithm",
    "qop",
    "method",
    "uri",
    "response",
    "hentity",
    "authzid",
    "domain",
    "stale",
    "opaque",
    "maxbuf",
    "charset",
    "cipher",
    "digest-uri",
    "rspauth"
};

/* ---- Parser state machine from parser.cxx ---- */

enum STATE_TYPE {
    STATE_READY       = 0,
    STATE_DIRECTIVE   = 1,
    STATE_ASSIGNMENT  = 2,
    STATE_QUOTEDVALUE = 3,
    STATE_VALUE       = 4,
    STATE_FAILURE     = 5
};

/* ---- Static pool limits ---- */

#define WD_MAX_CONTEXTS   16u
#define WD_MAX_PARAM_LEN  256u
#define WD_SCRATCH_SIZE   4096u

typedef struct _WD_PARAM_BUF {
    uint32_t len;
    BYTE     data[WD_MAX_PARAM_LEN];
} WD_PARAM_BUF;

typedef struct _WD_DIGEST_CTX {
    BOOL         in_use;
    uint32_t     type_digest;
    uint32_t     type_algorithm;
    uint32_t     type_qop;
    uint32_t     type_charset;
    WD_PARAM_BUF params[MD5_AUTH_LAST];
    WD_PARAM_BUF cred_user;
    WD_PARAM_BUF cred_realm;
    WD_PARAM_BUF cred_pass;
    uint32_t     session_key_len;
    BYTE         session_key[MD5_HASH_HEX_SIZE + 1u];
    uint32_t     response_len;
    BYTE         response[MD5_HASH_HEX_SIZE + 1u];
} WD_DIGEST_CTX;

static WD_DIGEST_CTX g_ctxs[WD_MAX_CONTEXTS];
static BYTE          g_scratch[WD_SCRATCH_SIZE];
static BYTE          g_nonce_private_key[(2u * NONCE_PRIVATE_KEY_BYTESIZE) + 1u];
static BOOL          g_nonce_inited = FALSE;
static uint32_t      g_nonce_lifetime = 300u;

/* ---- Freestanding memory and string helpers ---- */

static void wd_zero(void *dst, uint32_t n) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void wd_copy(void *dst, const void *src, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

static int32_t wd_cmp(const void *a, const void *b, uint32_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (int32_t)pa[i] - (int32_t)pb[i];
        }
    }
    return 0;
}

static uint32_t wd_cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static BOOL wd_isspace_byte(BYTE c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\v' || c == '\f');
}

static BYTE wd_tolower_byte(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (BYTE)(c + ('a' - 'A'));
    }
    return c;
}

static int32_t wd_strnicmp(const BYTE *a, const BYTE *b, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        BYTE ca = wd_tolower_byte(a[i]);
        BYTE cb = wd_tolower_byte(b[i]);
        if (ca != cb) {
            return (int32_t)ca - (int32_t)cb;
        }
    }
    return 0;
}

static int32_t wd_hex_nibble(BYTE c) {
    if (c >= '0' && c <= '9') {
        return (int32_t)(c - '0');
    }
    if (c >= 'a' && c <= 'f') {
        return (int32_t)(c - 'a' + 10);
    }
    if (c >= 'A' && c <= 'F') {
        return (int32_t)(c - 'A' + 10);
    }
    return -1;
}

/* ---- RFC 1321 MD5 implementation ---- */

typedef struct _WD_MD5_CTX {
    uint32_t state[4];
    uint32_t count[2];
    BYTE     buffer[64];
} WD_MD5_CTX;

#define S11 7u
#define S12 12u
#define S13 17u
#define S14 22u
#define S21 5u
#define S22 9u
#define S23 14u
#define S24 20u
#define S31 4u
#define S32 11u
#define S33 16u
#define S34 23u
#define S41 6u
#define S42 10u
#define S43 15u
#define S44 21u

#define MD5_F(x, y, z) (((x) & (y)) | ((~(x)) & (z)))
#define MD5_G(x, y, z) (((x) & (z)) | ((y) & (~(z))))
#define MD5_H(x, y, z) ((x) ^ (y) ^ (z))
#define MD5_I(x, y, z) ((y) ^ ((x) | (~(z))))

#define ROTLEFT(x, n) (((x) << (n)) | ((x) >> (32u - (n))))

#define FF(a, b, c, d, x, s, ac) { \
    (a) += MD5_F((b), (c), (d)) + (x) + (uint32_t)(ac); \
    (a) = ROTLEFT((a), (s)); \
    (a) += (b); \
}
#define GG(a, b, c, d, x, s, ac) { \
    (a) += MD5_G((b), (c), (d)) + (x) + (uint32_t)(ac); \
    (a) = ROTLEFT((a), (s)); \
    (a) += (b); \
}
#define HH(a, b, c, d, x, s, ac) { \
    (a) += MD5_H((b), (c), (d)) + (x) + (uint32_t)(ac); \
    (a) = ROTLEFT((a), (s)); \
    (a) += (b); \
}
#define II(a, b, c, d, x, s, ac) { \
    (a) += MD5_I((b), (c), (d)) + (x) + (uint32_t)(ac); \
    (a) = ROTLEFT((a), (s)); \
    (a) += (b); \
}

static const BYTE g_md5_padding[64] = {
    0x80u
};

static void md5_encode(BYTE *out, const uint32_t *in, uint32_t len) {
    uint32_t i, j;
    for (i = 0u, j = 0u; j < len; i++, j += 4u) {
        out[j]      = (BYTE)(in[i] & 0xFFu);
        out[j + 1u] = (BYTE)((in[i] >> 8u) & 0xFFu);
        out[j + 2u] = (BYTE)((in[i] >> 16u) & 0xFFu);
        out[j + 3u] = (BYTE)((in[i] >> 24u) & 0xFFu);
    }
}

static void md5_decode(uint32_t *out, const BYTE *in, uint32_t len) {
    uint32_t i, j;
    for (i = 0u, j = 0u; j < len; i++, j += 4u) {
        out[i] = ((uint32_t)in[j]) |
                 (((uint32_t)in[j + 1u]) << 8u) |
                 (((uint32_t)in[j + 2u]) << 16u) |
                 (((uint32_t)in[j + 3u]) << 24u);
    }
}

static void md5_transform(uint32_t state[4], const BYTE block[64]) {
    uint32_t a = state[0];
    uint32_t b = state[1];
    uint32_t c = state[2];
    uint32_t d = state[3];
    uint32_t x[16];

    md5_decode(x, block, 64u);

    /* Round 1 */
    FF(a, b, c, d, x[ 0], S11, 0xd76aa478u);
    FF(d, a, b, c, x[ 1], S12, 0xe8c7b756u);
    FF(c, d, a, b, x[ 2], S13, 0x242070dbu);
    FF(b, c, d, a, x[ 3], S14, 0xc1bdceeeu);
    FF(a, b, c, d, x[ 4], S11, 0xf57c0fafu);
    FF(d, a, b, c, x[ 5], S12, 0x4787c62au);
    FF(c, d, a, b, x[ 6], S13, 0xa8304613u);
    FF(b, c, d, a, x[ 7], S14, 0xfd469501u);
    FF(a, b, c, d, x[ 8], S11, 0x698098d8u);
    FF(d, a, b, c, x[ 9], S12, 0x8b44f7afu);
    FF(c, d, a, b, x[10], S13, 0xffff5bb1u);
    FF(b, c, d, a, x[11], S14, 0x895cd7beu);
    FF(a, b, c, d, x[12], S11, 0x6b901122u);
    FF(d, a, b, c, x[13], S12, 0xfd987193u);
    FF(c, d, a, b, x[14], S13, 0xa679438eu);
    FF(b, c, d, a, x[15], S14, 0x49b40821u);

    /* Round 2 */
    GG(a, b, c, d, x[ 1], S21, 0xf61e2562u);
    GG(d, a, b, c, x[ 6], S22, 0xc040b340u);
    GG(c, d, a, b, x[11], S23, 0x265e5a51u);
    GG(b, c, d, a, x[ 0], S24, 0xe9b6c7aau);
    GG(a, b, c, d, x[ 5], S21, 0xd62f105du);
    GG(d, a, b, c, x[10], S22, 0x02441453u);
    GG(c, d, a, b, x[15], S23, 0xd8a1e681u);
    GG(b, c, d, a, x[ 4], S24, 0xe7d3fbc8u);
    GG(a, b, c, d, x[ 9], S21, 0x21e1cde6u);
    GG(d, a, b, c, x[14], S22, 0xc33707d6u);
    GG(c, d, a, b, x[ 3], S23, 0xf4d50d87u);
    GG(b, c, d, a, x[ 8], S24, 0x455a14edu);
    GG(a, b, c, d, x[13], S21, 0xa9e3e905u);
    GG(d, a, b, c, x[ 2], S22, 0xfcefa3f8u);
    GG(c, d, a, b, x[ 7], S23, 0x676f02d9u);
    GG(b, c, d, a, x[12], S24, 0x8d2a4c8au);

    /* Round 3 */
    HH(a, b, c, d, x[ 5], S31, 0xfffa3942u);
    HH(d, a, b, c, x[ 8], S32, 0x8771f681u);
    HH(c, d, a, b, x[11], S33, 0x6d9d6122u);
    HH(b, c, d, a, x[14], S34, 0xfde5380cu);
    HH(a, b, c, d, x[ 1], S31, 0xa4beea44u);
    HH(d, a, b, c, x[ 4], S32, 0x4bdecfa9u);
    HH(c, d, a, b, x[ 7], S33, 0xf6bb4b60u);
    HH(b, c, d, a, x[10], S34, 0xbebfbc70u);
    HH(a, b, c, d, x[13], S31, 0x289b7ec6u);
    HH(d, a, b, c, x[ 0], S32, 0xeaa127fau);
    HH(c, d, a, b, x[ 3], S33, 0xd4ef3085u);
    HH(b, c, d, a, x[ 6], S34, 0x04881d05u);
    HH(a, b, c, d, x[ 9], S31, 0xd9d4d039u);
    HH(d, a, b, c, x[12], S32, 0xe6db99e5u);
    HH(c, d, a, b, x[15], S33, 0x1fa27cf8u);
    HH(b, c, d, a, x[ 2], S34, 0xc4ac5665u);

    /* Round 4 */
    II(a, b, c, d, x[ 0], S41, 0xf4292244u);
    II(d, a, b, c, x[ 7], S42, 0x432aff97u);
    II(c, d, a, b, x[14], S43, 0xab9423a7u);
    II(b, c, d, a, x[ 5], S44, 0xfc93a039u);
    II(a, b, c, d, x[12], S41, 0x655b59c3u);
    II(d, a, b, c, x[ 3], S42, 0x8f0ccc92u);
    II(c, d, a, b, x[10], S43, 0xffeff47du);
    II(b, c, d, a, x[ 1], S44, 0x85845dd1u);
    II(a, b, c, d, x[ 8], S41, 0x6fa87e4fu);
    II(d, a, b, c, x[15], S42, 0xfe2ce6e0u);
    II(c, d, a, b, x[ 6], S43, 0xa3014314u);
    II(b, c, d, a, x[13], S44, 0x4e0811a1u);
    II(a, b, c, d, x[ 4], S41, 0xf7537e82u);
    II(d, a, b, c, x[11], S42, 0xbd3af235u);
    II(c, d, a, b, x[ 2], S43, 0x2ad7d2bbu);
    II(b, c, d, a, x[ 9], S44, 0xeb86d391u);

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;

    wd_zero(x, sizeof(x));
}

static void md5_init(WD_MD5_CTX *ctx) {
    ctx->count[0] = 0u;
    ctx->count[1] = 0u;
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xefcdab89u;
    ctx->state[2] = 0x98badcfeu;
    ctx->state[3] = 0x10325476u;
}

static void md5_update(WD_MD5_CTX *ctx, const BYTE *input, uint32_t input_len) {
    uint32_t index = (ctx->count[0] >> 3u) & 0x3Fu;
    uint32_t part_len = 64u - index;
    uint32_t i = 0u;

    ctx->count[0] += (input_len << 3u);
    if (ctx->count[0] < (input_len << 3u)) {
        ctx->count[1]++;
    }
    ctx->count[1] += (input_len >> 29u);

    if (input_len >= part_len) {
        wd_copy(&ctx->buffer[index], input, part_len);
        md5_transform(ctx->state, ctx->buffer);
        for (i = part_len; i + 63u < input_len; i += 64u) {
            md5_transform(ctx->state, &input[i]);
        }
        index = 0u;
    }

    if (input_len > i) {
        wd_copy(&ctx->buffer[index], &input[i], input_len - i);
    }
}

static void md5_final(BYTE digest[MD5_HASH_BYTESIZE], WD_MD5_CTX *ctx) {
    BYTE bits[8];
    uint32_t index = (ctx->count[0] >> 3u) & 0x3Fu;
    uint32_t pad_len = (index < 56u) ? (56u - index) : (120u - index);

    md5_encode(bits, ctx->count, 8u);
    md5_update(ctx, g_md5_padding, pad_len);
    md5_update(ctx, bits, 8u);
    md5_encode(digest, ctx->state, MD5_HASH_BYTESIZE);
    wd_zero(ctx, sizeof(*ctx));
}

/* ---- util.cxx hex and backslash helpers ---- */

static void bin_to_hex_internal(const BYTE *src, uint32_t c_src, BYTE *dst) {
    static const char hex[] = "0123456789abcdef";
    uint32_t x, y = 0u;
    for (x = 0u; x < c_src; x++) {
        dst[y++] = (BYTE)hex[(src[x] >> 4u) & 0x0Fu];
        dst[y++] = (BYTE)hex[src[x] & 0x0Fu];
    }
    dst[y] = '\0';
}

WASM_EXPORT int32_t wdigest_is_space(BYTE ch) {
    return wd_isspace_byte(ch) ? 1 : 0;
}

WASM_EXPORT BYTE wdigest_to_lower(BYTE ch) {
    return wd_tolower_byte(ch);
}

WASM_EXPORT void wdigest_bin_to_hex(const BYTE *src, uint32_t c_src, BYTE *dst) {
    if (!dst) {
        return;
    }
    if (!src && c_src != 0u) {
        dst[0] = '\0';
        return;
    }
    bin_to_hex_internal(src, c_src, dst);
}

WASM_EXPORT int32_t wdigest_hex_to_bin(const BYTE *src, uint32_t c_src, BYTE *dst) {
    uint32_t x, y = 0u;
    if (!dst || (!src && c_src != 0u)) {
        return -1;
    }
    if ((c_src & 1u) != 0u) {
        return -1;
    }
    for (x = 0u; x < c_src; x += 2u) {
        int32_t hi = wd_hex_nibble(src[x]);
        int32_t lo = wd_hex_nibble(src[x + 1u]);
        if (hi < 0 || lo < 0) {
            return -1;
        }
        dst[y++] = (BYTE)((hi << 4) | lo);
    }
    return (int32_t)y;
}

WASM_EXPORT void wdigest_md5(const BYTE *data, uint32_t len, BYTE *out16) {
    WD_MD5_CTX ctx;
    if (!out16) {
        return;
    }
    md5_init(&ctx);
    if (data && len > 0u) {
        md5_update(&ctx, data, len);
    }
    md5_final(out16, &ctx);
}

WASM_EXPORT void wdigest_md5_hex(const BYTE *data, uint32_t len, BYTE *out33) {
    BYTE digest[MD5_HASH_BYTESIZE];
    if (!out33) {
        return;
    }
    wdigest_md5(data, len, digest);
    bin_to_hex_internal(digest, MD5_HASH_BYTESIZE, out33);
}

WASM_EXPORT int32_t wdigest_check_bslash(const BYTE *str, uint32_t len) {
    uint32_t i;
    if (!str) {
        return 0;
    }
    for (i = 0u; i < len; i++) {
        if (str[i] == (BYTE)CHAR_BACKSLASH) {
            return 1;
        }
    }
    return 0;
}

/* BackslashEncodeString from util.cxx (RFC 2616 sect 2.2 / RFC 2831 sect 7.2) */
WASM_EXPORT int32_t wdigest_bslash_encode(
    const BYTE *src,
    uint32_t src_len,
    BYTE *dst,
    uint32_t dst_cap
) {
    uint32_t i;
    uint32_t used = 0u;
    if (!dst || (!src && src_len != 0u)) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0u; i < src_len; i++) {
        BYTE c = src[i];
        if (c == (BYTE)CHAR_DQUOTE || c == (BYTE)CHAR_BACKSLASH) {
            if (used + 2u > dst_cap) {
                return STATUS_BUFFER_TOO_SMALL;
            }
            dst[used++] = (BYTE)CHAR_BACKSLASH;
            dst[used++] = c;
        } else {
            if (used + 1u > dst_cap) {
                return STATUS_BUFFER_TOO_SMALL;
            }
            dst[used++] = c;
        }
    }
    if (used < dst_cap) {
        dst[used] = '\0';
    }
    return (int32_t)used;
}

/* Unescape backslash-quoted string into dst */
WASM_EXPORT int32_t wdigest_bslash_decode(
    const BYTE *src,
    uint32_t src_len,
    BYTE *dst,
    uint32_t dst_cap
) {
    uint32_t i = 0u;
    uint32_t used = 0u;
    if (!dst || (!src && src_len != 0u)) {
        return STATUS_INVALID_PARAMETER;
    }
    while (i < src_len) {
        BYTE c = src[i++];
        if (c == (BYTE)CHAR_BACKSLASH) {
            if (i >= src_len) {
                return E_FAIL;
            }
            c = src[i++];
        }
        if (used + 1u > dst_cap) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        dst[used++] = c;
    }
    if (used < dst_cap) {
        dst[used] = '\0';
    }
    return (int32_t)used;
}

/* CheckItemInList from parser.cxx */
WASM_EXPORT int32_t wdigest_check_item_in_list(
    const BYTE *item,
    uint32_t item_len,
    const BYTE *list,
    uint32_t list_len,
    int32_t one_item
) {
    uint32_t pos = 0u;
    if (!item || !list || item_len == 0u || list_len == 0u) {
        return E_FAIL;
    }
    if (one_item) {
        if (item_len == list_len && wd_strnicmp(item, list, item_len) == 0) {
            return STATUS_SUCCESS;
        }
        return E_FAIL;
    }
    while (pos < list_len && list[pos] != '\0') {
        uint32_t start;
        uint32_t end;
        uint32_t tok_len;
        while (pos < list_len && (wd_isspace_byte(list[pos]) || list[pos] == (BYTE)CHAR_COMMA)) {
            pos++;
        }
        if (pos >= list_len || list[pos] == '\0') {
            break;
        }
        start = pos;
        while (pos < list_len && list[pos] != (BYTE)CHAR_COMMA && list[pos] != '\0') {
            pos++;
        }
        end = pos;
        while (end > start && wd_isspace_byte(list[end - 1u])) {
            end--;
        }
        tok_len = end - start;
        if (tok_len == item_len && wd_strnicmp(item, &list[start], item_len) == 0) {
            return STATUS_SUCCESS;
        }
        if (pos < list_len && list[pos] == (BYTE)CHAR_COMMA) {
            pos++;
        }
    }
    return E_FAIL;
}

/* ---- DigestHash7 from auth.cxx ---- */

static void hash7_feed(
    WD_MD5_CTX *ctx,
    BOOL *need_colon,
    const BYTE *s,
    uint32_t len
) {
    if (!s) {
        return;
    }
    if (*need_colon) {
        BYTE colon = (BYTE)CHAR_COLON;
        md5_update(ctx, &colon, 1u);
    }
    if (len > 0u) {
        md5_update(ctx, s, len);
    }
    *need_colon = TRUE;
}

static NTSTATUS digest_hash7_internal(
    const BYTE *s1, uint32_t l1,
    const BYTE *s2, uint32_t l2,
    const BYTE *s3, uint32_t l3,
    const BYTE *s4, uint32_t l4,
    const BYTE *s5, uint32_t l5,
    const BYTE *s6, uint32_t l6,
    const BYTE *s7, uint32_t l7,
    BOOL hex_out,
    BYTE *out,
    uint32_t out_cap
) {
    WD_MD5_CTX ctx;
    BYTE digest[MD5_HASH_BYTESIZE];
    uint32_t need = hex_out ? (MD5_HASH_HEX_SIZE + 1u) : MD5_HASH_BYTESIZE;
    BOOL need_colon = FALSE;

    if (!out || out_cap < need) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    md5_init(&ctx);
    hash7_feed(&ctx, &need_colon, s1, l1);
    hash7_feed(&ctx, &need_colon, s2, l2);
    hash7_feed(&ctx, &need_colon, s3, l3);
    hash7_feed(&ctx, &need_colon, s4, l4);
    hash7_feed(&ctx, &need_colon, s5, l5);
    hash7_feed(&ctx, &need_colon, s6, l6);
    hash7_feed(&ctx, &need_colon, s7, l7);
    md5_final(digest, &ctx);

    if (hex_out) {
        bin_to_hex_internal(digest, MD5_HASH_BYTESIZE, out);
    } else {
        wd_copy(out, digest, MD5_HASH_BYTESIZE);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t wdigest_hash7(
    const BYTE *s1, uint32_t l1,
    const BYTE *s2, uint32_t l2,
    const BYTE *s3, uint32_t l3,
    const BYTE *s4, uint32_t l4,
    const BYTE *s5, uint32_t l5,
    const BYTE *s6, uint32_t l6,
    const BYTE *s7, uint32_t l7,
    int32_t hex_out,
    BYTE *out,
    uint32_t out_cap
) {
    return digest_hash7_internal(
        s1, l1, s2, l2, s3, l3, s4, l4, s5, l5, s6, l6, s7, l7,
        hex_out ? TRUE : FALSE, out, out_cap
    );
}

/* ---- Scratch and context pool exports ---- */

WASM_EXPORT void wdigest_reset(void) {
    wd_zero(g_ctxs, sizeof(g_ctxs));
    wd_zero(g_scratch, sizeof(g_scratch));
    wd_zero(g_nonce_private_key, sizeof(g_nonce_private_key));
    g_nonce_inited = FALSE;
    g_nonce_lifetime = 300u;
}

WASM_EXPORT BYTE *wdigest_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t wdigest_scratch_size(void) {
    return WD_SCRATCH_SIZE;
}

static WD_DIGEST_CTX *get_ctx(int32_t handle) {
    if (handle < 0 || (uint32_t)handle >= WD_MAX_CONTEXTS) {
        return NULL;
    }
    if (!g_ctxs[handle].in_use) {
        return NULL;
    }
    return &g_ctxs[handle];
}

WASM_EXPORT int32_t wdigest_ctx_alloc(void) {
    uint32_t i;
    for (i = 0u; i < WD_MAX_CONTEXTS; i++) {
        if (!g_ctxs[i].in_use) {
            wd_zero(&g_ctxs[i], sizeof(WD_DIGEST_CTX));
            g_ctxs[i].in_use = TRUE;
            g_ctxs[i].type_digest = DIGEST_CLIENT;
            g_ctxs[i].type_algorithm = ALG_MD5;
            g_ctxs[i].type_qop = NO_QOP_SPECIFIED;
            g_ctxs[i].type_charset = ISO_8859_1;
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT int32_t wdigest_ctx_free(int32_t handle) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    wd_zero(ctx, sizeof(WD_DIGEST_CTX));
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t wdigest_ctx_reset(int32_t handle) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    wd_zero(ctx, sizeof(WD_DIGEST_CTX));
    ctx->in_use = TRUE;
    ctx->type_digest = DIGEST_CLIENT;
    ctx->type_algorithm = ALG_MD5;
    ctx->type_qop = NO_QOP_SPECIFIED;
    ctx->type_charset = ISO_8859_1;
    return STATUS_SUCCESS;
}

/* ---- Internal param setter and enum derivation ---- */

static NTSTATUS set_param_buf(WD_PARAM_BUF *pb, const BYTE *val, uint32_t val_len) {
    if (val_len >= WD_MAX_PARAM_LEN) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (val_len > 0u && !val) {
        return STATUS_INVALID_PARAMETER;
    }
    if (val_len > 0u) {
        wd_copy(pb->data, val, val_len);
    }
    pb->data[val_len] = '\0';
    pb->len = val_len;
    return STATUS_SUCCESS;
}

static void derive_enums_from_params(WD_DIGEST_CTX *ctx) {
    const WD_PARAM_BUF *alg = &ctx->params[MD5_AUTH_ALGORITHM];
    const WD_PARAM_BUF *qop = &ctx->params[MD5_AUTH_QOP];
    const WD_PARAM_BUF *cs  = &ctx->params[MD5_AUTH_CHARSET];

    if (alg->len == 0u) {
        ctx->type_algorithm = ALG_MD5;
    } else if (alg->len == 8u && wd_strnicmp(alg->data, (const BYTE *)MD5_SESSSTR, 8u) == 0) {
        ctx->type_algorithm = ALG_MD5_SESS;
    } else if (alg->len == 3u && wd_strnicmp(alg->data, (const BYTE *)MD5STR, 3u) == 0) {
        ctx->type_algorithm = ALG_MD5;
    } else {
        ctx->type_algorithm = ALGORITHM_UNDEFINED;
    }

    if (qop->len == 0u) {
        ctx->type_qop = NO_QOP_SPECIFIED;
    } else if (wdigest_check_item_in_list((const BYTE *)AUTHSTR, AUTHSTR_LEN, qop->data, qop->len, 0) == STATUS_SUCCESS) {
        ctx->type_qop = QOP_AUTH;
    } else if (wdigest_check_item_in_list((const BYTE *)AUTHINTSTR, AUTHINTSTR_LEN, qop->data, qop->len, 0) == STATUS_SUCCESS) {
        ctx->type_qop = QOP_AUTH_INT;
    } else if (wdigest_check_item_in_list((const BYTE *)AUTHCONFSTR, AUTHCONFSTR_LEN, qop->data, qop->len, 0) == STATUS_SUCCESS) {
        ctx->type_qop = QOP_AUTH_CONF;
    } else {
        ctx->type_qop = QOP_UNDEFINED;
    }

    if (cs->len == 5u && wd_strnicmp(cs->data, (const BYTE *)MD5_UTF8STR, 5u) == 0) {
        ctx->type_charset = UTF_8;
    } else {
        ctx->type_charset = ISO_8859_1;
    }
}

/* ---- DigestProcessEntry and DigestParser2 from parser.cxx ---- */

static NTSTATUS digest_process_entry(
    const BYTE *begin_name,
    const BYTE *end_name,
    const BYTE *begin_val,
    const BYTE *end_val,
    BOOL bslash_encoded,
    WD_DIGEST_CTX *ctx
) {
    uint32_t name_len;
    uint32_t val_len = 0u;
    uint32_t i;

    if (!begin_name || !end_name || end_name < begin_name) {
        return STATUS_UNSUCCESSFUL;
    }
    name_len = (uint32_t)(end_name - begin_name) + 1u;
    if (begin_val && end_val && end_val >= begin_val) {
        val_len = (uint32_t)(end_val - begin_val) + 1u;
    }

    for (i = 0u; i < MD5_AUTH_LAST; i++) {
        uint32_t tbl_len = wd_cstr_len(g_auth_names[i]);
        if (name_len == tbl_len && wd_strnicmp((const BYTE *)g_auth_names[i], begin_name, name_len) == 0) {
            break;
        }
    }

    if (i < MD5_AUTH_LAST) {
        if (i == MD5_AUTH_DIGESTURI) {
            i = MD5_AUTH_URI;
        }
        if (val_len > 0u) {
            if (bslash_encoded && wdigest_check_bslash(begin_val, val_len)) {
                BYTE tmp[WD_MAX_PARAM_LEN];
                int32_t dec_len = wdigest_bslash_decode(begin_val, val_len, tmp, WD_MAX_PARAM_LEN - 1u);
                if (dec_len < 0) {
                    return dec_len;
                }
                return set_param_buf(&ctx->params[i], tmp, (uint32_t)dec_len);
            }
            return set_param_buf(&ctx->params[i], begin_val, val_len);
        } else {
            ctx->params[i].len = 0u;
            ctx->params[i].data[0] = '\0';
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t wdigest_parse_challenge(int32_t handle, const BYTE *header, uint32_t len) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    const BYTE *cur;
    const BYTE *end;
    const BYTE *begin_name = NULL;
    const BYTE *end_name = NULL;
    const BYTE *begin_val = NULL;
    const BYTE *end_val = NULL;
    uint32_t state = STATE_READY;
    BOOL escaped = FALSE;
    NTSTATUS status = STATUS_SUCCESS;

    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    if (len > 0u && !header) {
        return SEC_E_INVALID_TOKEN;
    }
    if (len == 0u) {
        return STATUS_SUCCESS;
    }

    cur = header;
    end = header + len;

    /* Skip leading whitespace and optional "Digest " scheme prefix */
    while (cur < end && wd_isspace_byte(*cur)) {
        cur++;
    }
    if ((uint32_t)(end - cur) >= 7u &&
        wd_strnicmp(cur, (const BYTE *)"Digest", 6u) == 0 &&
        wd_isspace_byte(cur[6])) {
        cur += 7u;
    }

    for (; cur < end; cur++) {
        BYTE ch = *cur;
        if (state == STATE_FAILURE) {
            break;
        }
        if (ch == (BYTE)CHAR_NULL) {
            break;
        }
        if (state == STATE_READY) {
            if (wd_isspace_byte(ch) || ch == (BYTE)CHAR_COMMA) {
                continue;
            }
            begin_name = cur;
            end_name = cur;
            begin_val = NULL;
            end_val = NULL;
            state = STATE_DIRECTIVE;
            continue;
        }
        if (state == STATE_DIRECTIVE) {
            if (ch == (BYTE)CHAR_EQUAL) {
                state = STATE_ASSIGNMENT;
                continue;
            }
            if (wd_isspace_byte(ch)) {
                continue;
            }
            end_name = cur;
            continue;
        }
        if (state == STATE_ASSIGNMENT) {
            if (ch == (BYTE)CHAR_DQUOTE) {
                begin_val = NULL;
                end_val = NULL;
                state = STATE_QUOTEDVALUE;
                continue;
            }
            if (wd_isspace_byte(ch)) {
                continue;
            }
            begin_val = cur;
            end_val = cur;
            state = STATE_VALUE;
            continue;
        }
        if (state == STATE_QUOTEDVALUE) {
            if (ch == (BYTE)CHAR_BACKSLASH && !escaped) {
                escaped = TRUE;
                continue;
            }
            if (ch == (BYTE)CHAR_DQUOTE && !escaped) {
                status = digest_process_entry(begin_name, end_name, begin_val, end_val, TRUE, ctx);
                if (!NT_SUCCESS(status)) {
                    return status;
                }
                state = STATE_READY;
                continue;
            }
            escaped = FALSE;
            if (!begin_val) {
                begin_val = cur;
                end_val = cur;
                continue;
            }
            end_val = cur;
            continue;
        }
        if (state == STATE_VALUE) {
            if (wd_isspace_byte(ch)) {
                continue;
            }
            if (ch == (BYTE)CHAR_COMMA) {
                status = digest_process_entry(begin_name, end_name, begin_val, end_val, FALSE, ctx);
                if (!NT_SUCCESS(status)) {
                    return status;
                }
                state = STATE_READY;
                continue;
            }
            end_val = cur;
        }
    }

    if (state == STATE_FAILURE || state == STATE_QUOTEDVALUE ||
        state == STATE_ASSIGNMENT || state == STATE_DIRECTIVE) {
        return E_FAIL;
    }

    if (state == STATE_VALUE) {
        status = digest_process_entry(begin_name, end_name, begin_val, end_val, FALSE, ctx);
        if (!NT_SUCCESS(status)) {
            return status;
        }
    }

    derive_enums_from_params(ctx);
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t wdigest_set_param(int32_t handle, uint32_t name_id, const BYTE *val, uint32_t val_len) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    NTSTATUS status;
    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    if (name_id >= MD5_AUTH_LAST) {
        return STATUS_INVALID_PARAMETER;
    }
    if (name_id == MD5_AUTH_DIGESTURI) {
        name_id = MD5_AUTH_URI;
    }
    status = set_param_buf(&ctx->params[name_id], val, val_len);
    if (NT_SUCCESS(status)) {
        derive_enums_from_params(ctx);
    }
    return status;
}

WASM_EXPORT int32_t wdigest_get_param(int32_t handle, uint32_t name_id, BYTE *out, uint32_t out_cap) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    const WD_PARAM_BUF *pb;
    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    if (name_id >= MD5_AUTH_LAST) {
        return STATUS_INVALID_PARAMETER;
    }
    if (name_id == MD5_AUTH_DIGESTURI) {
        name_id = MD5_AUTH_URI;
    }
    pb = &ctx->params[name_id];
    if (!out) {
        return (int32_t)pb->len;
    }
    if (out_cap < pb->len) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (pb->len > 0u) {
        wd_copy(out, pb->data, pb->len);
    }
    if (out_cap > pb->len) {
        out[pb->len] = '\0';
    }
    return (int32_t)pb->len;
}

WASM_EXPORT int32_t wdigest_set_creds(
    int32_t handle,
    const BYTE *user, uint32_t user_len,
    const BYTE *realm, uint32_t realm_len,
    const BYTE *pass, uint32_t pass_len
) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    NTSTATUS s;
    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    s = set_param_buf(&ctx->cred_user, user, user_len);
    if (!NT_SUCCESS(s)) return s;
    s = set_param_buf(&ctx->cred_realm, realm, realm_len);
    if (!NT_SUCCESS(s)) return s;
    s = set_param_buf(&ctx->cred_pass, pass, pass_len);
    if (!NT_SUCCESS(s)) return s;

    /* Also mirror into username/realm directives if not already set */
    if (ctx->params[MD5_AUTH_USERNAME].len == 0u && user_len > 0u) {
        set_param_buf(&ctx->params[MD5_AUTH_USERNAME], user, user_len);
    }
    if (ctx->params[MD5_AUTH_REALM].len == 0u && realm_len > 0u) {
        set_param_buf(&ctx->params[MD5_AUTH_REALM], realm, realm_len);
    }
    ctx->session_key_len = 0u;
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t wdigest_get_algorithm(int32_t handle) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    return ctx ? (int32_t)ctx->type_algorithm : STATUS_INVALID_HANDLE;
}

WASM_EXPORT int32_t wdigest_get_qop(int32_t handle) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    return ctx ? (int32_t)ctx->type_qop : STATUS_INVALID_HANDLE;
}

WASM_EXPORT int32_t wdigest_set_digest_type(int32_t handle, uint32_t digest_type) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    ctx->type_digest = digest_type;
    return STATUS_SUCCESS;
}

/* ---- Nonce count (nc) helpers ---- */

WASM_EXPORT int32_t wdigest_format_nc(uint32_t nc_val, BYTE *out9) {
    static const char hex[] = "0123456789abcdef";
    int32_t i;
    if (!out9) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 7; i >= 0; i--) {
        out9[i] = (BYTE)hex[nc_val & 0x0Fu];
        nc_val >>= 4u;
    }
    out9[8] = '\0';
    return (int32_t)NCNUM;
}

WASM_EXPORT int32_t wdigest_validate_nc(const BYTE *nc, uint32_t len) {
    uint32_t i;
    uint32_t val = 0u;
    if (!nc || len != NCNUM) {
        return -1;
    }
    for (i = 0u; i < NCNUM; i++) {
        int32_t n = wd_hex_nibble(nc[i]);
        if (n < 0) {
            return -1;
        }
        val = (val << 4u) | (uint32_t)n;
    }
    return (int32_t)val;
}

/* ---- Stateless RFC 2617 calculation helpers ---- */

static const BYTE *qop_type_str(uint32_t qop_type, uint32_t *out_len) {
    switch (qop_type) {
    case QOP_AUTH:
        *out_len = AUTHSTR_LEN;
        return (const BYTE *)AUTHSTR;
    case QOP_AUTH_INT:
        *out_len = AUTHINTSTR_LEN;
        return (const BYTE *)AUTHINTSTR;
    case QOP_AUTH_CONF:
        *out_len = AUTHCONFSTR_LEN;
        return (const BYTE *)AUTHCONFSTR;
    default:
        *out_len = 0u;
        return NULL;
    }
}

WASM_EXPORT int32_t wdigest_compute_ha1(
    const BYTE *user, uint32_t user_len,
    const BYTE *realm, uint32_t realm_len,
    const BYTE *pass, uint32_t pass_len,
    uint32_t alg_type,
    const BYTE *nonce, uint32_t nonce_len,
    const BYTE *cnonce, uint32_t cnonce_len,
    BYTE *out33
) {
    BYTE base[MD5_HASH_HEX_SIZE + 1u];
    NTSTATUS status;

    if (!user || user_len == 0u || !out33) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((realm_len > 0u && !realm) || (pass_len > 0u && !pass)) {
        return STATUS_INVALID_PARAMETER;
    }

    status = digest_hash7_internal(
        user, user_len,
        realm ? realm : (const BYTE *)"", realm_len,
        pass ? pass : (const BYTE *)"", pass_len,
        NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u,
        TRUE, base, sizeof(base)
    );
    if (!NT_SUCCESS(status)) {
        return status;
    }

    if (alg_type == ALG_MD5_SESS) {
        if (!nonce || nonce_len == 0u || !cnonce || cnonce_len == 0u) {
            return STATUS_INVALID_PARAMETER;
        }
        return digest_hash7_internal(
            base, MD5_HASH_HEX_SIZE,
            nonce, nonce_len,
            cnonce, cnonce_len,
            NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u,
            TRUE, out33, MD5_HASH_HEX_SIZE + 1u
        );
    }

    wd_copy(out33, base, MD5_HASH_HEX_SIZE + 1u);
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t wdigest_compute_ha2(
    const BYTE *method, uint32_t method_len,
    const BYTE *uri, uint32_t uri_len,
    uint32_t qop_type,
    const BYTE *hentity, uint32_t hentity_len,
    BYTE *out33
) {
    if (!method || method_len == 0u || !uri || uri_len == 0u || !out33) {
        return STATUS_INVALID_PARAMETER;
    }
    if (qop_type == QOP_AUTH_INT || qop_type == QOP_AUTH_CONF) {
        if (!hentity || hentity_len == 0u) {
            return STATUS_INVALID_PARAMETER;
        }
        return digest_hash7_internal(
            method, method_len,
            uri, uri_len,
            hentity, hentity_len,
            NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u,
            TRUE, out33, MD5_HASH_HEX_SIZE + 1u
        );
    }
    return digest_hash7_internal(
        method, method_len,
        uri, uri_len,
        NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u,
        TRUE, out33, MD5_HASH_HEX_SIZE + 1u
    );
}

WASM_EXPORT int32_t wdigest_compute_response(
    const BYTE *ha1, uint32_t ha1_len,
    const BYTE *nonce, uint32_t nonce_len,
    const BYTE *nc, uint32_t nc_len,
    const BYTE *cnonce, uint32_t cnonce_len,
    uint32_t qop_type,
    const BYTE *ha2, uint32_t ha2_len,
    BYTE *out33
) {
    if (!ha1 || ha1_len == 0u || !nonce || nonce_len == 0u || !ha2 || ha2_len == 0u || !out33) {
        return STATUS_INVALID_PARAMETER;
    }
    if (qop_type != NO_QOP_SPECIFIED && qop_type != QOP_UNDEFINED) {
        uint32_t qop_len = 0u;
        const BYTE *qop_s = qop_type_str(qop_type, &qop_len);
        if (!qop_s || !nc || nc_len == 0u || !cnonce || cnonce_len == 0u) {
            return STATUS_INVALID_PARAMETER;
        }
        return digest_hash7_internal(
            ha1, ha1_len,
            nonce, nonce_len,
            nc, nc_len,
            cnonce, cnonce_len,
            qop_s, qop_len,
            ha2, ha2_len,
            NULL, 0u,
            TRUE, out33, MD5_HASH_HEX_SIZE + 1u
        );
    }
    /* RFC 2069 legacy format (no qop) */
    return digest_hash7_internal(
        ha1, ha1_len,
        nonce, nonce_len,
        ha2, ha2_len,
        NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u,
        TRUE, out33, MD5_HASH_HEX_SIZE + 1u
    );
}

/* ---- Context-based DigestCalcHA1 / DigestCalcChalRsp from auth.cxx ---- */

WASM_EXPORT int32_t wdigest_calc_ha1(int32_t handle, BYTE *out33) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    NTSTATUS status;
    const BYTE *realm;
    uint32_t realm_len;

    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    if (ctx->cred_user.len == 0u) {
        return SEC_E_NO_CREDENTIALS;
    }
    realm = (ctx->cred_realm.len > 0u) ? ctx->cred_realm.data : ctx->params[MD5_AUTH_REALM].data;
    realm_len = (ctx->cred_realm.len > 0u) ? ctx->cred_realm.len : ctx->params[MD5_AUTH_REALM].len;

    status = wdigest_compute_ha1(
        ctx->cred_user.data, ctx->cred_user.len,
        realm, realm_len,
        ctx->cred_pass.data, ctx->cred_pass.len,
        ctx->type_algorithm,
        ctx->params[MD5_AUTH_NONCE].data, ctx->params[MD5_AUTH_NONCE].len,
        ctx->params[MD5_AUTH_CNONCE].data, ctx->params[MD5_AUTH_CNONCE].len,
        ctx->session_key
    );
    if (!NT_SUCCESS(status)) {
        return status;
    }
    ctx->session_key_len = MD5_HASH_HEX_SIZE;
    if (out33) {
        wd_copy(out33, ctx->session_key, MD5_HASH_HEX_SIZE + 1u);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t wdigest_calc_ha2(int32_t handle, BYTE *out33) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    return wdigest_compute_ha2(
        ctx->params[MD5_AUTH_METHOD].data, ctx->params[MD5_AUTH_METHOD].len,
        ctx->params[MD5_AUTH_URI].data, ctx->params[MD5_AUTH_URI].len,
        ctx->type_qop,
        ctx->params[MD5_AUTH_HENTITY].data, ctx->params[MD5_AUTH_HENTITY].len,
        out33
    );
}

static NTSTATUS digest_calc_internal(WD_DIGEST_CTX *ctx, BOOL is_verify, BYTE *out33) {
    BYTE ha2[MD5_HASH_HEX_SIZE + 1u];
    BYTE req[MD5_HASH_HEX_SIZE + 1u];
    NTSTATUS status;

    if (ctx->params[MD5_AUTH_NONCE].len == 0u ||
        ctx->params[MD5_AUTH_METHOD].len == 0u ||
        ctx->params[MD5_AUTH_URI].len == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    if (is_verify && ctx->params[MD5_AUTH_RESPONSE].len == 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    if (ctx->session_key_len == 0u) {
        const BYTE *realm = (ctx->cred_realm.len > 0u) ? ctx->cred_realm.data : ctx->params[MD5_AUTH_REALM].data;
        uint32_t realm_len = (ctx->cred_realm.len > 0u) ? ctx->cred_realm.len : ctx->params[MD5_AUTH_REALM].len;
        if (ctx->cred_user.len == 0u) {
            return SEC_E_NO_CREDENTIALS;
        }
        status = wdigest_compute_ha1(
            ctx->cred_user.data, ctx->cred_user.len,
            realm, realm_len,
            ctx->cred_pass.data, ctx->cred_pass.len,
            ctx->type_algorithm,
            ctx->params[MD5_AUTH_NONCE].data, ctx->params[MD5_AUTH_NONCE].len,
            ctx->params[MD5_AUTH_CNONCE].data, ctx->params[MD5_AUTH_CNONCE].len,
            ctx->session_key
        );
        if (!NT_SUCCESS(status)) {
            return status;
        }
        ctx->session_key_len = MD5_HASH_HEX_SIZE;
    }

    status = wdigest_compute_ha2(
        ctx->params[MD5_AUTH_METHOD].data, ctx->params[MD5_AUTH_METHOD].len,
        ctx->params[MD5_AUTH_URI].data, ctx->params[MD5_AUTH_URI].len,
        ctx->type_qop,
        ctx->params[MD5_AUTH_HENTITY].data, ctx->params[MD5_AUTH_HENTITY].len,
        ha2
    );
    if (!NT_SUCCESS(status)) {
        return status;
    }

    status = wdigest_compute_response(
        ctx->session_key, ctx->session_key_len,
        ctx->params[MD5_AUTH_NONCE].data, ctx->params[MD5_AUTH_NONCE].len,
        ctx->params[MD5_AUTH_NC].data, ctx->params[MD5_AUTH_NC].len,
        ctx->params[MD5_AUTH_CNONCE].data, ctx->params[MD5_AUTH_CNONCE].len,
        ctx->type_qop,
        ha2, MD5_HASH_HEX_SIZE,
        req
    );
    if (!NT_SUCCESS(status)) {
        return status;
    }

    if (is_verify) {
        if (ctx->params[MD5_AUTH_RESPONSE].len == MD5_HASH_HEX_SIZE &&
            wd_strnicmp(ctx->params[MD5_AUTH_RESPONSE].data, req, MD5_HASH_HEX_SIZE) == 0) {
            return STATUS_SUCCESS;
        }
        return STATUS_WRONG_PASSWORD;
    }

    wd_copy(ctx->response, req, MD5_HASH_HEX_SIZE + 1u);
    ctx->response_len = MD5_HASH_HEX_SIZE;
    set_param_buf(&ctx->params[MD5_AUTH_RESPONSE], req, MD5_HASH_HEX_SIZE);
    if (out33) {
        wd_copy(out33, req, MD5_HASH_HEX_SIZE + 1u);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t wdigest_calc_response(int32_t handle, BYTE *out33) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    return digest_calc_internal(ctx, FALSE, out33);
}

WASM_EXPORT int32_t wdigest_verify_response(int32_t handle) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    return digest_calc_internal(ctx, TRUE, NULL);
}

/* ---- RFC 2617 Authorization: Digest header formatter ---- */

static BOOL fmt_append(BYTE *out, uint32_t cap, uint32_t *pos, const BYTE *s, uint32_t len) {
    if (*pos + len > cap) {
        return FALSE;
    }
    if (len > 0u) {
        wd_copy(out + *pos, s, len);
        *pos += len;
    }
    return TRUE;
}

static BOOL fmt_append_cstr(BYTE *out, uint32_t cap, uint32_t *pos, const char *s) {
    return fmt_append(out, cap, pos, (const BYTE *)s, wd_cstr_len(s));
}

static BOOL fmt_append_quoted_kv(
    BYTE *out, uint32_t cap, uint32_t *pos,
    BOOL *first,
    const char *key,
    const BYTE *val, uint32_t val_len
) {
    BYTE esc[WD_MAX_PARAM_LEN * 2u];
    int32_t esc_len;
    if (!*first) {
        if (!fmt_append_cstr(out, cap, pos, ", ")) return FALSE;
    }
    *first = FALSE;
    if (!fmt_append_cstr(out, cap, pos, key)) return FALSE;
    if (!fmt_append_cstr(out, cap, pos, "=\"")) return FALSE;
    if (val_len > 0u) {
        esc_len = wdigest_bslash_encode(val, val_len, esc, sizeof(esc));
        if (esc_len < 0) return FALSE;
        if (!fmt_append(out, cap, pos, esc, (uint32_t)esc_len)) return FALSE;
    }
    if (!fmt_append_cstr(out, cap, pos, "\"")) return FALSE;
    return TRUE;
}

static BOOL fmt_append_token_kv(
    BYTE *out, uint32_t cap, uint32_t *pos,
    BOOL *first,
    const char *key,
    const BYTE *val, uint32_t val_len
) {
    if (!*first) {
        if (!fmt_append_cstr(out, cap, pos, ", ")) return FALSE;
    }
    *first = FALSE;
    if (!fmt_append_cstr(out, cap, pos, key)) return FALSE;
    if (!fmt_append_cstr(out, cap, pos, "=")) return FALSE;
    if (!fmt_append(out, cap, pos, val, val_len)) return FALSE;
    return TRUE;
}

WASM_EXPORT int32_t wdigest_format_auth_header(int32_t handle, BYTE *out, uint32_t out_cap) {
    WD_DIGEST_CTX *ctx = get_ctx(handle);
    uint32_t pos = 0u;
    BOOL first = TRUE;
    const WD_PARAM_BUF *user;
    const WD_PARAM_BUF *realm;
    const WD_PARAM_BUF *nonce;
    const WD_PARAM_BUF *uri;
    const WD_PARAM_BUF *resp;
    const WD_PARAM_BUF *opaque;

    if (!ctx) {
        return STATUS_INVALID_HANDLE;
    }
    if (!out || out_cap == 0u) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    user   = &ctx->params[MD5_AUTH_USERNAME];
    realm  = &ctx->params[MD5_AUTH_REALM];
    nonce  = &ctx->params[MD5_AUTH_NONCE];
    uri    = &ctx->params[MD5_AUTH_URI];
    resp   = &ctx->params[MD5_AUTH_RESPONSE];
    opaque = &ctx->params[MD5_AUTH_OPAQUE];

    if (!fmt_append_cstr(out, out_cap, &pos, "Digest ")) return STATUS_BUFFER_TOO_SMALL;
    if (!fmt_append_quoted_kv(out, out_cap, &pos, &first, "username", user->data, user->len)) return STATUS_BUFFER_TOO_SMALL;
    if (!fmt_append_quoted_kv(out, out_cap, &pos, &first, "realm", realm->data, realm->len)) return STATUS_BUFFER_TOO_SMALL;
    if (!fmt_append_quoted_kv(out, out_cap, &pos, &first, "nonce", nonce->data, nonce->len)) return STATUS_BUFFER_TOO_SMALL;
    if (!fmt_append_quoted_kv(out, out_cap, &pos, &first, "uri", uri->data, uri->len)) return STATUS_BUFFER_TOO_SMALL;

    if (ctx->params[MD5_AUTH_ALGORITHM].len > 0u) {
        const char *alg_s = (ctx->type_algorithm == ALG_MD5_SESS) ? MD5_SESSSTR : MD5STR;
        if (!fmt_append_token_kv(out, out_cap, &pos, &first, "algorithm", (const BYTE *)alg_s, wd_cstr_len(alg_s))) {
            return STATUS_BUFFER_TOO_SMALL;
        }
    }

    if (ctx->type_qop == QOP_AUTH || ctx->type_qop == QOP_AUTH_INT || ctx->type_qop == QOP_AUTH_CONF) {
        uint32_t qop_len = 0u;
        const BYTE *qop_s = qop_type_str(ctx->type_qop, &qop_len);
        const WD_PARAM_BUF *nc = &ctx->params[MD5_AUTH_NC];
        const WD_PARAM_BUF *cnonce = &ctx->params[MD5_AUTH_CNONCE];
        if (!fmt_append_token_kv(out, out_cap, &pos, &first, "qop", qop_s, qop_len)) return STATUS_BUFFER_TOO_SMALL;
        if (nc->len > 0u) {
            if (!fmt_append_token_kv(out, out_cap, &pos, &first, "nc", nc->data, nc->len)) return STATUS_BUFFER_TOO_SMALL;
        }
        if (cnonce->len > 0u) {
            if (!fmt_append_quoted_kv(out, out_cap, &pos, &first, "cnonce", cnonce->data, cnonce->len)) return STATUS_BUFFER_TOO_SMALL;
        }
    }

    if (!fmt_append_quoted_kv(out, out_cap, &pos, &first, "response", resp->data, resp->len)) return STATUS_BUFFER_TOO_SMALL;

    if (opaque->len > 0u) {
        if (!fmt_append_quoted_kv(out, out_cap, &pos, &first, "opaque", opaque->data, opaque->len)) return STATUS_BUFFER_TOO_SMALL;
    }

    if (pos < out_cap) {
        out[pos] = '\0';
    }
    return (int32_t)pos;
}

/* ---- Nonce generation and validation from nonce.cxx ---- */

static NTSTATUS nonce_hash_internal(
    const BYTE *time_hex, uint32_t time_hex_len,
    const BYTE *rand_hex, uint32_t rand_hex_len,
    const BYTE *key_hex,  uint32_t key_hex_len,
    BYTE *out33
) {
    return digest_hash7_internal(
        time_hex, time_hex_len,
        rand_hex, rand_hex_len,
        key_hex,  key_hex_len,
        NULL, 0u, NULL, 0u, NULL, 0u, NULL, 0u,
        TRUE, out33, MD5_HASH_HEX_SIZE + 1u
    );
}

WASM_EXPORT int32_t wdigest_nonce_init(const BYTE *key16, uint32_t lifetime_sec) {
    if (!key16) {
        return STATUS_INVALID_PARAMETER;
    }
    bin_to_hex_internal(key16, NONCE_PRIVATE_KEY_BYTESIZE, g_nonce_private_key);
    g_nonce_lifetime = lifetime_sec;
    g_nonce_inited = TRUE;
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t wdigest_nonce_create(
    uint32_t timestamp,
    const BYTE *rand16,
    BYTE *out,
    uint32_t out_cap
) {
    BYTE ts_bytes[TIMESTAMP_BYTESIZE];
    BYTE rand_hex[(2u * RANDDATA_BYTESIZE) + 1u];
    NTSTATUS status;

    if (!g_nonce_inited) {
        return STATUS_INTERNAL_ERROR;
    }
    if (!rand16 || !out) {
        return STATUS_INVALID_PARAMETER;
    }
    if (out_cap < (NONCE_SIZE + 1u)) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    /* Little-endian timestamp matching Win32 x86 time_t layout */
    ts_bytes[0] = (BYTE)(timestamp & 0xFFu);
    ts_bytes[1] = (BYTE)((timestamp >> 8u) & 0xFFu);
    ts_bytes[2] = (BYTE)((timestamp >> 16u) & 0xFFu);
    ts_bytes[3] = (BYTE)((timestamp >> 24u) & 0xFFu);

    bin_to_hex_internal(ts_bytes, TIMESTAMP_BYTESIZE, out + NONCE_TIME_LOC);
    bin_to_hex_internal(rand16, RANDDATA_BYTESIZE, rand_hex);
    wd_copy(out + NONCE_RANDDATA_LOC, rand_hex, 2u * RANDDATA_BYTESIZE);

    status = nonce_hash_internal(
        out + NONCE_TIME_LOC, 2u * TIMESTAMP_BYTESIZE,
        rand_hex, 2u * RANDDATA_BYTESIZE,
        g_nonce_private_key, 2u * NONCE_PRIVATE_KEY_BYTESIZE,
        out + NONCE_HASH_LOC
    );
    if (!NT_SUCCESS(status)) {
        return status;
    }
    return (int32_t)NONCE_SIZE;
}

WASM_EXPORT int32_t wdigest_nonce_is_tampered(const BYTE *nonce, uint32_t len) {
    BYTE expected[MD5_HASH_HEX_SIZE + 1u];
    if (!g_nonce_inited || !nonce || len != NONCE_SIZE) {
        return 1;
    }
    if (!NT_SUCCESS(nonce_hash_internal(
            nonce + NONCE_TIME_LOC, 2u * TIMESTAMP_BYTESIZE,
            nonce + NONCE_RANDDATA_LOC, 2u * RANDDATA_BYTESIZE,
            g_nonce_private_key, 2u * NONCE_PRIVATE_KEY_BYTESIZE,
            expected))) {
        return 1;
    }
    return (wd_cmp(expected, nonce + NONCE_HASH_LOC, MD5_HASH_HEX_SIZE) != 0) ? 1 : 0;
}

WASM_EXPORT int32_t wdigest_nonce_is_expired(const BYTE *nonce, uint32_t len, uint32_t now_timestamp) {
    BYTE ts_bytes[TIMESTAMP_BYTESIZE];
    uint32_t tnonce;
    if (!nonce || len != NONCE_SIZE) {
        return 1;
    }
    if (wdigest_hex_to_bin(nonce + NONCE_TIME_LOC, 2u * TIMESTAMP_BYTESIZE, ts_bytes) != (int32_t)TIMESTAMP_BYTESIZE) {
        return 1;
    }
    tnonce = ((uint32_t)ts_bytes[0]) |
             (((uint32_t)ts_bytes[1]) << 8u) |
             (((uint32_t)ts_bytes[2]) << 16u) |
             (((uint32_t)ts_bytes[3]) << 24u);
    if (tnonce > now_timestamp) {
        return 1;
    }
    if (g_nonce_lifetime != 0u && (now_timestamp - tnonce) > g_nonce_lifetime) {
        return 1;
    }
    return 0;
}

WASM_EXPORT int32_t wdigest_nonce_validate(const BYTE *nonce, uint32_t len, uint32_t now_timestamp) {
    if (!nonce || len != NONCE_SIZE) {
        return STATUS_UNSUCCESSFUL;
    }
    if (wdigest_nonce_is_tampered(nonce, len)) {
        return STATUS_NONCE_TAMPERED;
    }
    if (wdigest_nonce_is_expired(nonce, len, now_timestamp)) {
        return STATUS_NONCE_EXPIRED;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t wdigest_opaque_create(const BYTE *rand16, BYTE *out, uint32_t out_cap) {
    if (!rand16 || !out) {
        return STATUS_INVALID_PARAMETER;
    }
    if (out_cap < (OPAQUE_SIZE + 1u)) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    bin_to_hex_internal(rand16, OPAQUE_RANDATA_SIZE, out);
    return (int32_t)OPAQUE_SIZE;
}
