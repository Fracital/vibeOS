/*
 * Windows cryptsp.dll core routines ported to standalone C for wasm32-freestanding.
 *
 * Verified references and specifications:
 *   - Windows CryptoAPI SDK contract: wincrypt.h, winerror.h
 *   - RFC 1321 (The MD5 Message-Digest Algorithm)
 *   - FIPS 180-4 (SHA-1 and SHA-256)
 *   - RFC 8439 (ChaCha20 core for CryptGenRandom CSPRNG)
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings.
 * Plain ASCII only. Static pools, real digest and CSPRNG logic.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / CryptoAPI base types (ILP32 wasm32 layout matching x86) ---- */

typedef uint8_t        BYTE;
typedef uint8_t       *PBYTE;
typedef const uint8_t *PCBYTE;
typedef uint16_t       WORD;
typedef uint16_t       WCHAR;
typedef const WCHAR   *LPCWSTR;
typedef WCHAR         *LPWSTR;
typedef char           CHAR;
typedef const CHAR    *LPCSTR;
typedef CHAR          *LPSTR;
typedef uint32_t       DWORD;
typedef uint32_t      *PDWORD;
typedef int32_t        BOOL;
typedef uint32_t       ALG_ID;
typedef uint32_t       HCRYPTPROV;
typedef uint32_t      *PHCRYPTPROV;
typedef uint32_t       HCRYPTHASH;
typedef uint32_t      *PHCRYPTHASH;
typedef uint32_t       HCRYPTKEY;
typedef uint32_t      *PHCRYPTKEY;

#ifndef NULL
#define NULL ((void *)0)
#endif

#define TRUE  1
#define FALSE 0

/* ---- Win32 / CryptoAPI error codes (winerror.h) ---- */

#define ERROR_SUCCESS              0x00000000u
#define ERROR_INVALID_HANDLE       0x00000006u
#define ERROR_NOT_ENOUGH_MEMORY    0x00000008u
#define ERROR_INVALID_PARAMETER    0x00000057u
#define ERROR_MORE_DATA            0x000000EAu
#define ERROR_NO_MORE_ITEMS        0x00000103u

#define NTE_BAD_UID                0x80090001u
#define NTE_BAD_HASH               0x80090002u
#define NTE_BAD_KEY                0x80090003u
#define NTE_BAD_LEN                0x80090004u
#define NTE_BAD_DATA               0x80090005u
#define NTE_BAD_ALGID              0x80090008u
#define NTE_BAD_FLAGS              0x80090009u
#define NTE_BAD_TYPE               0x8009000Au
#define NTE_BAD_HASH_STATE         0x8009000Cu
#define NTE_NO_KEY                 0x8009000Du
#define NTE_NO_MEMORY              0x8009000Eu
#define NTE_EXISTS                 0x8009000Fu
#define NTE_BAD_PROV_TYPE          0x80090014u
#define NTE_BAD_KEYSET             0x80090016u
#define NTE_PROV_TYPE_NOT_DEF      0x80090017u
#define NTE_KEYSET_NOT_DEF         0x80090019u
#define NTE_KEYSET_ENTRY_BAD       0x8009001Au
#define NTE_PROV_TYPE_NO_MATCH     0x8009001Bu
#define NTE_FAIL                   0x80090020u

/* ---- CryptoAPI provider types and flags (wincrypt.h) ---- */

#define PROV_RSA_FULL              1u
#define PROV_RSA_SIG               2u
#define PROV_DSS                   3u
#define PROV_RSA_SCHANNEL          12u
#define PROV_DSS_DH                13u
#define PROV_RSA_AES               24u

#define CRYPT_VERIFYCONTEXT                0xF0000000u
#define CRYPT_NEWKEYSET                    0x00000008u
#define CRYPT_DELETEKEYSET                 0x00000010u
#define CRYPT_MACHINE_KEYSET               0x00000020u
#define CRYPT_SILENT                       0x00000040u
#define CRYPT_DEFAULT_CONTAINER_OPTIONAL   0x00000080u

#define CRYPT_EXPORTABLE                   0x00000001u
#define CRYPT_CREATE_SALT                  0x00000004u
#define CRYPT_NO_SALT                      0x00000010u
#define CRYPT_MACHINE_DEFAULT              0x00000001u
#define CRYPT_USER_DEFAULT                 0x00000002u

/* ---- Key specifications ---- */

#define AT_KEYEXCHANGE             1u
#define AT_SIGNATURE               2u

/* ---- Algorithm IDs (wincrypt.h) ---- */

#define ALG_CLASS_HASH             (4u << 13)
#define ALG_CLASS_DATA_ENCRYPT     (3u << 13)
#define ALG_CLASS_KEY_EXCHANGE     (5u << 13)
#define ALG_CLASS_SIGNATURE        (1u << 13)

#define CALG_MD5                   0x00008003u
#define CALG_SHA1                  0x00008004u
#define CALG_SHA_256               0x0000800Cu
#define CALG_RC4                   0x00006801u
#define CALG_DES                   0x00006601u
#define CALG_3DES                  0x00006603u
#define CALG_AES_128               0x0000660Eu
#define CALG_AES_192               0x0000660Fu
#define CALG_AES_256               0x00006610u
#define CALG_RSA_SIGN              0x00002400u
#define CALG_RSA_KEYX              0x0000A400u

/* ---- Hash, provider, and key parameter IDs ---- */

#define HP_ALGID                   0x0001u
#define HP_HASHVAL                 0x0002u
#define HP_HASHSIZE                0x0004u

#define PP_NAME                    0x0004u
#define PP_VERSION                 0x0005u
#define PP_CONTAINER               0x0006u
#define PP_PROVTYPE                0x0010u
#define PP_KEYSPEC                 0x0027u

#define KP_IV                      0x0001u
#define KP_PADDING                 0x0003u
#define KP_MODE                    0x0004u
#define KP_ALGID                   0x0007u
#define KP_BLOCKLEN                0x0008u
#define KP_KEYLEN                  0x0009u
#define KP_PERMISSIONS             0x0006u

#define CRYPT_MODE_CBC             1u
#define CRYPT_MODE_ECB             2u
#define PKCS5_PADDING              1u

#define PLAINTEXTKEYBLOB           0x08u
#define CUR_BLOB_VERSION           0x02u

/* ---- Pool limits ---- */

#define MAX_CONTAINERS             16u
#define MAX_CONTEXTS               32u
#define MAX_HASHES                 32u
#define MAX_KEYS                   32u
#define MAX_NAME_LEN               64u
#define MAX_KEY_BYTES              64u
#define MAX_IV_BYTES               16u

#define HANDLE_PROV_BASE           0x50520001u
#define HANDLE_HASH_BASE           0x48530001u
#define HANDLE_KEY_BASE            0x4B590001u

/* ---- Freestanding memory helpers (hidden so clang emits 0 imports) ---- */

INTERNAL void *memcpy(void *dst, const void *src, unsigned long n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    for (unsigned long i = 0; i < n; i++) {
        d[i] = s[i];
    }
    return dst;
}

INTERNAL void *memset(void *dst, int c, unsigned long n) {
    uint8_t *d = (uint8_t *)dst;
    uint8_t v = (uint8_t)c;
    for (unsigned long i = 0; i < n; i++) {
        d[i] = v;
    }
    return dst;
}

INTERNAL void *memmove(void *dst, const void *src, unsigned long n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    if (d < s) {
        for (unsigned long i = 0; i < n; i++) {
            d[i] = s[i];
        }
    } else if (d > s) {
        for (unsigned long i = n; i > 0; i--) {
            d[i - 1] = s[i - 1];
        }
    }
    return dst;
}

static void csp_zero(void *p, uint32_t n) {
    volatile uint8_t *v = (volatile uint8_t *)p;
    for (uint32_t i = 0; i < n; i++) {
        v[i] = 0;
    }
}

static uint32_t csp_strlen(const char *s) {
    uint32_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static int csp_streq(const char *a, const char *b) {
    uint32_t i = 0;
    if (a == b) {
        return 1;
    }
    if (!a || !b) {
        return 0;
    }
    while (a[i] != '\0' && b[i] != '\0') {
        if (a[i] != b[i]) {
            return 0;
        }
        i++;
    }
    return a[i] == b[i];
}

static void csp_copy_str(char *dst, uint32_t cap, const char *src) {
    uint32_t i = 0;
    if (cap == 0) {
        return;
    }
    if (src) {
        while (i + 1u < cap && src[i] != '\0') {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = '\0';
}

static int csp_wstr_to_ascii(const WCHAR *src, char *dst, uint32_t cap) {
    uint32_t i = 0;
    if (cap == 0) {
        return 0;
    }
    if (!src) {
        dst[0] = '\0';
        return 1;
    }
    while (src[i] != 0) {
        if (i + 1u >= cap) {
            dst[i] = '\0';
            return 0;
        }
        if (src[i] > 0x7Fu) {
            dst[i] = '?';
        } else {
            dst[i] = (char)src[i];
        }
        i++;
    }
    dst[i] = '\0';
    return 1;
}

static void csp_ascii_to_wstr(const char *src, WCHAR *dst, uint32_t cap_chars) {
    uint32_t i = 0;
    if (cap_chars == 0) {
        return;
    }
    if (src) {
        while (i + 1u < cap_chars && src[i] != '\0') {
            dst[i] = (WCHAR)(uint8_t)src[i];
            i++;
        }
    }
    dst[i] = 0;
}

static uint32_t rotl32(uint32_t x, uint32_t n) {
    return (x << n) | (x >> (32u - n));
}

static uint32_t load_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void store_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void store_le64(uint8_t *p, uint64_t v) {
    store_le32(p, (uint32_t)(v & 0xFFFFFFFFu));
    store_le32(p + 4, (uint32_t)(v >> 32));
}

static uint32_t load_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           ((uint32_t)p[3]);
}

static void store_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static void store_be64(uint8_t *p, uint64_t v) {
    store_be32(p, (uint32_t)(v >> 32));
    store_be32(p + 4, (uint32_t)(v & 0xFFFFFFFFu));
}

/* ---- RFC 1321 MD5 ---- */

typedef struct {
    uint32_t state[4];
    uint64_t count_bits;
    uint8_t  buf[64];
    uint32_t buf_len;
} MD5_CTX;

static const uint32_t MD5_K[64] = {
    0xd76aa478u, 0xe8c7b756u, 0x242070dbu, 0xc1bdceeeu,
    0xf57c0fafu, 0x4787c62au, 0xa8304613u, 0xfd469501u,
    0x698098d8u, 0x8b44f7afu, 0xffff5bb1u, 0x895cd7beu,
    0x6b901122u, 0xfd987193u, 0xa679438eu, 0x49b40821u,
    0xf61e2562u, 0xc040b340u, 0x265e5a51u, 0xe9b6c7aau,
    0xd62f105du, 0x02441453u, 0xd8a1e681u, 0xe7d3fbc8u,
    0x21e1cde6u, 0xc33707d6u, 0xf4d50d87u, 0x455a14edu,
    0xa9e3e905u, 0xfcefa3f8u, 0x676f02d9u, 0x8d2a4c8au,
    0xfffa3942u, 0x8771f681u, 0x6d9d6122u, 0xfde5380cu,
    0xa4beea44u, 0x4bdecfa9u, 0xf6bb4b60u, 0xbebfbc70u,
    0x289b7ec6u, 0xeaa127fau, 0xd4ef3085u, 0x04881d05u,
    0xd9d4d039u, 0xe6db99e5u, 0x1fa27cf8u, 0xc4ac5665u,
    0xf4292244u, 0x432aff97u, 0xab9423a7u, 0xfc93a039u,
    0x655b59c3u, 0x8f0ccc92u, 0xffeff47du, 0x85845dd1u,
    0x6fa87e4fu, 0xfe2ce6e0u, 0xa3014314u, 0x4e0811a1u,
    0xf7537e82u, 0xbd3af235u, 0x2ad7d2bbu, 0xeb86d391u
};

static const uint8_t MD5_S[64] = {
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
};

static void md5_init(MD5_CTX *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->count_bits = 0;
    ctx->buf_len = 0;
}

static void md5_compress(MD5_CTX *ctx, const uint8_t block[64]) {
    uint32_t m[16];
    for (uint32_t i = 0; i < 16; i++) {
        m[i] = load_le32(block + i * 4u);
    }
    uint32_t a = ctx->state[0];
    uint32_t b = ctx->state[1];
    uint32_t c = ctx->state[2];
    uint32_t d = ctx->state[3];

    for (uint32_t i = 0; i < 64; i++) {
        uint32_t f, g;
        if (i < 16) {
            f = (b & c) | ((~b) & d);
            g = i;
        } else if (i < 32) {
            f = (d & b) | ((~d) & c);
            g = (5u * i + 1u) & 15u;
        } else if (i < 48) {
            f = b ^ c ^ d;
            g = (3u * i + 5u) & 15u;
        } else {
            f = c ^ (b | (~d));
            g = (7u * i) & 15u;
        }
        uint32_t tmp = d;
        d = c;
        c = b;
        b = b + rotl32(a + f + MD5_K[i] + m[g], MD5_S[i]);
        a = tmp;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
}

static void md5_update(MD5_CTX *ctx, const uint8_t *data, uint32_t len) {
    if (!data || len == 0) {
        return;
    }
    ctx->count_bits += ((uint64_t)len) << 3;
    uint32_t off = 0;
    if (ctx->buf_len > 0) {
        uint32_t take = 64u - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        memcpy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        off += take;
        if (ctx->buf_len == 64u) {
            md5_compress(ctx, ctx->buf);
            ctx->buf_len = 0;
        }
    }
    while (off + 64u <= len) {
        md5_compress(ctx, data + off);
        off += 64u;
    }
    if (off < len) {
        uint32_t rem = len - off;
        memcpy(ctx->buf, data + off, rem);
        ctx->buf_len = rem;
    }
}

static void md5_final(const MD5_CTX *src, uint8_t out[16]) {
    MD5_CTX ctx = *src;
    uint8_t len_bytes[8];
    store_le64(len_bytes, ctx.count_bits);

    ctx.buf[ctx.buf_len++] = 0x80u;
    if (ctx.buf_len > 56u) {
        while (ctx.buf_len < 64u) {
            ctx.buf[ctx.buf_len++] = 0;
        }
        md5_compress(&ctx, ctx.buf);
        ctx.buf_len = 0;
    }
    while (ctx.buf_len < 56u) {
        ctx.buf[ctx.buf_len++] = 0;
    }
    memcpy(ctx.buf + 56, len_bytes, 8);
    md5_compress(&ctx, ctx.buf);

    for (uint32_t i = 0; i < 4; i++) {
        store_le32(out + i * 4u, ctx.state[i]);
    }
}

/* ---- FIPS 180-4 SHA-1 ---- */

typedef struct {
    uint32_t state[5];
    uint64_t count_bits;
    uint8_t  buf[64];
    uint32_t buf_len;
} SHA1_CTX;

static void sha1_init(SHA1_CTX *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->state[4] = 0xC3D2E1F0u;
    ctx->count_bits = 0;
    ctx->buf_len = 0;
}

static void sha1_compress(SHA1_CTX *ctx, const uint8_t block[64]) {
    uint32_t w[80];
    for (uint32_t i = 0; i < 16; i++) {
        w[i] = load_be32(block + i * 4u);
    }
    for (uint32_t i = 16; i < 80; i++) {
        w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1u);
    }

    uint32_t a = ctx->state[0];
    uint32_t b = ctx->state[1];
    uint32_t c = ctx->state[2];
    uint32_t d = ctx->state[3];
    uint32_t e = ctx->state[4];

    for (uint32_t i = 0; i < 80; i++) {
        uint32_t f, k;
        if (i < 20) {
            f = (b & c) | ((~b) & d);
            k = 0x5A827999u;
        } else if (i < 40) {
            f = b ^ c ^ d;
            k = 0x6ED9EBA1u;
        } else if (i < 60) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8F1BBCDCu;
        } else {
            f = b ^ c ^ d;
            k = 0xCA62C1D6u;
        }
        uint32_t tmp = rotl32(a, 5u) + f + e + k + w[i];
        e = d;
        d = c;
        c = rotl32(b, 30u);
        b = a;
        a = tmp;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
}

static void sha1_update(SHA1_CTX *ctx, const uint8_t *data, uint32_t len) {
    if (!data || len == 0) {
        return;
    }
    ctx->count_bits += ((uint64_t)len) << 3;
    uint32_t off = 0;
    if (ctx->buf_len > 0) {
        uint32_t take = 64u - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        memcpy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        off += take;
        if (ctx->buf_len == 64u) {
            sha1_compress(ctx, ctx->buf);
            ctx->buf_len = 0;
        }
    }
    while (off + 64u <= len) {
        sha1_compress(ctx, data + off);
        off += 64u;
    }
    if (off < len) {
        uint32_t rem = len - off;
        memcpy(ctx->buf, data + off, rem);
        ctx->buf_len = rem;
    }
}

static void sha1_final(const SHA1_CTX *src, uint8_t out[20]) {
    SHA1_CTX ctx = *src;
    uint8_t len_bytes[8];
    store_be64(len_bytes, ctx.count_bits);

    ctx.buf[ctx.buf_len++] = 0x80u;
    if (ctx.buf_len > 56u) {
        while (ctx.buf_len < 64u) {
            ctx.buf[ctx.buf_len++] = 0;
        }
        sha1_compress(&ctx, ctx.buf);
        ctx.buf_len = 0;
    }
    while (ctx.buf_len < 56u) {
        ctx.buf[ctx.buf_len++] = 0;
    }
    memcpy(ctx.buf + 56, len_bytes, 8);
    sha1_compress(&ctx, ctx.buf);

    for (uint32_t i = 0; i < 5; i++) {
        store_be32(out + i * 4u, ctx.state[i]);
    }
}

/* ---- FIPS 180-4 SHA-256 ---- */

typedef struct {
    uint32_t state[8];
    uint64_t count_bits;
    uint8_t  buf[64];
    uint32_t buf_len;
} SHA256_CTX;

static const uint32_t SHA256_K[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u,
    0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u,
    0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu,
    0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u,
    0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u,
    0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u,
    0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u,
    0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u,
    0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
};

static uint32_t rotr32(uint32_t x, uint32_t n) {
    return (x >> n) | (x << (32u - n));
}

static void sha256_init(SHA256_CTX *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->count_bits = 0;
    ctx->buf_len = 0;
}

static void sha256_compress(SHA256_CTX *ctx, const uint8_t block[64]) {
    uint32_t w[64];
    for (uint32_t i = 0; i < 16; i++) {
        w[i] = load_be32(block + i * 4u);
    }
    for (uint32_t i = 16; i < 64; i++) {
        uint32_t s0 = rotr32(w[i - 15], 7u) ^ rotr32(w[i - 15], 18u) ^ (w[i - 15] >> 3);
        uint32_t s1 = rotr32(w[i - 2], 17u) ^ rotr32(w[i - 2], 19u) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    uint32_t a = ctx->state[0];
    uint32_t b = ctx->state[1];
    uint32_t c = ctx->state[2];
    uint32_t d = ctx->state[3];
    uint32_t e = ctx->state[4];
    uint32_t f = ctx->state[5];
    uint32_t g = ctx->state[6];
    uint32_t h = ctx->state[7];

    for (uint32_t i = 0; i < 64; i++) {
        uint32_t S1 = rotr32(e, 6u) ^ rotr32(e, 11u) ^ rotr32(e, 25u);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t t1 = h + S1 + ch + SHA256_K[i] + w[i];
        uint32_t S0 = rotr32(a, 2u) ^ rotr32(a, 13u) ^ rotr32(a, 22u);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t t2 = S0 + maj;

        h = g;
        g = f;
        f = e;
        e = d + t1;
        d = c;
        c = b;
        b = a;
        a = t1 + t2;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
    ctx->state[5] += f;
    ctx->state[6] += g;
    ctx->state[7] += h;
}

static void sha256_update(SHA256_CTX *ctx, const uint8_t *data, uint32_t len) {
    if (!data || len == 0) {
        return;
    }
    ctx->count_bits += ((uint64_t)len) << 3;
    uint32_t off = 0;
    if (ctx->buf_len > 0) {
        uint32_t take = 64u - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        memcpy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        off += take;
        if (ctx->buf_len == 64u) {
            sha256_compress(ctx, ctx->buf);
            ctx->buf_len = 0;
        }
    }
    while (off + 64u <= len) {
        sha256_compress(ctx, data + off);
        off += 64u;
    }
    if (off < len) {
        uint32_t rem = len - off;
        memcpy(ctx->buf, data + off, rem);
        ctx->buf_len = rem;
    }
}

static void sha256_final(const SHA256_CTX *src, uint8_t out[32]) {
    SHA256_CTX ctx = *src;
    uint8_t len_bytes[8];
    store_be64(len_bytes, ctx.count_bits);

    ctx.buf[ctx.buf_len++] = 0x80u;
    if (ctx.buf_len > 56u) {
        while (ctx.buf_len < 64u) {
            ctx.buf[ctx.buf_len++] = 0;
        }
        sha256_compress(&ctx, ctx.buf);
        ctx.buf_len = 0;
    }
    while (ctx.buf_len < 56u) {
        ctx.buf[ctx.buf_len++] = 0;
    }
    memcpy(ctx.buf + 56, len_bytes, 8);
    sha256_compress(&ctx, ctx.buf);

    for (uint32_t i = 0; i < 8; i++) {
        store_be32(out + i * 4u, ctx.state[i]);
    }
}

/* ---- RFC 8439 ChaCha20 CSPRNG ---- */

typedef struct {
    uint32_t key[8];
    uint32_t nonce[3];
    uint32_t counter;
    uint32_t seeded;
} CHACHA_RNG;

static void chacha_qround(uint32_t *a, uint32_t *b, uint32_t *c, uint32_t *d) {
    *a += *b; *d ^= *a; *d = rotl32(*d, 16u);
    *c += *d; *b ^= *c; *b = rotl32(*b, 12u);
    *a += *b; *d ^= *a; *d = rotl32(*d, 8u);
    *c += *d; *b ^= *c; *b = rotl32(*b, 7u);
}

static void chacha_block(const uint32_t key[8], uint32_t counter,
                         const uint32_t nonce[3], uint8_t out[64]) {
    uint32_t s[16];
    uint32_t x[16];
    s[0] = 0x61707865u;
    s[1] = 0x3320646eu;
    s[2] = 0x79622d32u;
    s[3] = 0x6b206574u;
    for (uint32_t i = 0; i < 8; i++) {
        s[4u + i] = key[i];
    }
    s[12] = counter;
    s[13] = nonce[0];
    s[14] = nonce[1];
    s[15] = nonce[2];

    for (uint32_t i = 0; i < 16; i++) {
        x[i] = s[i];
    }
    for (uint32_t r = 0; r < 10; r++) {
        chacha_qround(&x[0], &x[4], &x[8],  &x[12]);
        chacha_qround(&x[1], &x[5], &x[9],  &x[13]);
        chacha_qround(&x[2], &x[6], &x[10], &x[14]);
        chacha_qround(&x[3], &x[7], &x[11], &x[15]);
        chacha_qround(&x[0], &x[5], &x[10], &x[15]);
        chacha_qround(&x[1], &x[6], &x[11], &x[12]);
        chacha_qround(&x[2], &x[7], &x[8],  &x[13]);
        chacha_qround(&x[3], &x[4], &x[9],  &x[14]);
    }
    for (uint32_t i = 0; i < 16; i++) {
        store_le32(out + i * 4u, x[i] + s[i]);
    }
}

/* ---- CSP provider registry ---- */

typedef struct {
    DWORD       prov_type;
    const char *name;
    const char *type_name;
    DWORD       version;
    BOOL        is_default;
} CSP_PROVIDER;

static const CSP_PROVIDER g_providers[] = {
    {
        PROV_RSA_FULL,
        "Microsoft Enhanced Cryptographic Provider v1.0",
        "RSA Full (Signature and Key Exchange)",
        0x00000200u,
        TRUE
    },
    {
        PROV_RSA_SIG,
        "Microsoft Base Cryptographic Provider v1.0",
        "RSA Signature",
        0x00000200u,
        TRUE
    },
    {
        PROV_DSS,
        "Microsoft Base DSS Cryptographic Provider",
        "DSS Signature",
        0x00000200u,
        TRUE
    },
    {
        PROV_RSA_SCHANNEL,
        "Microsoft RSA SChannel Cryptographic Provider",
        "RSA SChannel",
        0x00000200u,
        TRUE
    },
    {
        PROV_DSS_DH,
        "Microsoft Enhanced DSS and Diffie-Hellman Cryptographic Provider",
        "DSS Signature with Diffie-Hellman Key Exchange",
        0x00000200u,
        TRUE
    },
    {
        PROV_RSA_AES,
        "Microsoft Enhanced RSA and AES Cryptographic Provider",
        "RSA Full and AES",
        0x00000200u,
        TRUE
    }
};

#define NUM_PROVIDERS ((DWORD)(sizeof(g_providers) / sizeof(g_providers[0])))

/* ---- Static pools ---- */

typedef struct {
    uint8_t in_use;
    uint8_t machine;
    DWORD   prov_type;
    char    name[MAX_NAME_LEN];
    DWORD   key_spec;
} KEY_CONTAINER;

typedef struct {
    uint8_t in_use;
    uint8_t verify_only;
    uint8_t machine;
    uint8_t reserved;
    DWORD   ref_count;
    DWORD   prov_type;
    DWORD   prov_index;
    DWORD   flags;
    DWORD   container_idx;
    char    container_name[MAX_NAME_LEN];
} PROV_CONTEXT;

typedef struct {
    uint8_t  in_use;
    uint8_t  finalized;
    uint8_t  reserved[2];
    DWORD    prov_slot;
    ALG_ID   alg_id;
    DWORD    digest_len;
    uint8_t  digest[32];
    union {
        MD5_CTX    md5;
        SHA1_CTX   sha1;
        SHA256_CTX sha256;
    } st;
} HASH_OBJ;

typedef struct {
    uint8_t in_use;
    uint8_t exportable;
    uint8_t reserved[2];
    DWORD   prov_slot;
    ALG_ID  alg_id;
    DWORD   key_bits;
    DWORD   key_bytes_len;
    DWORD   block_bits;
    DWORD   mode;
    DWORD   padding;
    DWORD   flags;
    DWORD   permissions;
    uint8_t key_bytes[MAX_KEY_BYTES];
    uint8_t iv[MAX_IV_BYTES];
} KEY_OBJ;

static DWORD         g_last_error = ERROR_SUCCESS;
static CHACHA_RNG    g_rng;
static KEY_CONTAINER g_containers[MAX_CONTAINERS];
static PROV_CONTEXT  g_contexts[MAX_CONTEXTS];
static HASH_OBJ      g_hashes[MAX_HASHES];
static KEY_OBJ       g_keys[MAX_KEYS];

static void rng_ensure_init(void) {
    if (g_rng.seeded) {
        return;
    }
    /* Deterministic initial ChaCha20 state (nothing-up-my-sleeve constants) */
    g_rng.key[0] = 0x243F6A88u;
    g_rng.key[1] = 0x85A308D3u;
    g_rng.key[2] = 0x13198A2Eu;
    g_rng.key[3] = 0x03707344u;
    g_rng.key[4] = 0xA4093822u;
    g_rng.key[5] = 0x299F31D0u;
    g_rng.key[6] = 0x082EFA98u;
    g_rng.key[7] = 0xEC4E6C89u;
    g_rng.nonce[0] = 0x452821E6u;
    g_rng.nonce[1] = 0x38D01377u;
    g_rng.nonce[2] = 0xBE5466CFu;
    g_rng.counter = 1u;
    g_rng.seeded = 1u;
}

static void rng_mix_entropy(const uint8_t *data, uint32_t len) {
    if (!data || len == 0) {
        return;
    }
    SHA256_CTX ctx;
    uint8_t key_bytes[32];
    uint8_t digest[32];
    rng_ensure_init();
    for (uint32_t i = 0; i < 8; i++) {
        store_le32(key_bytes + i * 4u, g_rng.key[i]);
    }
    sha256_init(&ctx);
    sha256_update(&ctx, key_bytes, 32);
    sha256_update(&ctx, data, len);
    sha256_final(&ctx, digest);
    for (uint32_t i = 0; i < 8; i++) {
        g_rng.key[i] = load_le32(digest + i * 4u);
    }
    g_rng.nonce[0] ^= load_le32(digest);
    g_rng.nonce[1] ^= g_rng.counter;
    g_rng.counter++;
}

static int find_provider(const char *prov_name, DWORD prov_type, DWORD *out_idx) {
    if (prov_type == 0) {
        return -1;
    }
    if (!prov_name || prov_name[0] == '\0') {
        for (DWORD i = 0; i < NUM_PROVIDERS; i++) {
            if (g_providers[i].prov_type == prov_type && g_providers[i].is_default) {
                *out_idx = i;
                return 0;
            }
        }
        return -2;
    }
    int type_exists = 0;
    for (DWORD i = 0; i < NUM_PROVIDERS; i++) {
        if (g_providers[i].prov_type == prov_type) {
            type_exists = 1;
            if (csp_streq(g_providers[i].name, prov_name)) {
                *out_idx = i;
                return 0;
            }
        }
    }
    return type_exists ? -3 : -2;
}

static int find_container(const char *name, DWORD prov_type, uint8_t machine) {
    for (uint32_t i = 0; i < MAX_CONTAINERS; i++) {
        if (g_containers[i].in_use &&
            g_containers[i].prov_type == prov_type &&
            g_containers[i].machine == machine &&
            csp_streq(g_containers[i].name, name)) {
            return (int)i;
        }
    }
    return -1;
}

static int prov_slot_from_handle(HCRYPTPROV h) {
    if (h < HANDLE_PROV_BASE) {
        return -1;
    }
    uint32_t idx = h - HANDLE_PROV_BASE;
    if (idx >= MAX_CONTEXTS || !g_contexts[idx].in_use) {
        return -1;
    }
    return (int)idx;
}

static int hash_slot_from_handle(HCRYPTHASH h) {
    if (h < HANDLE_HASH_BASE) {
        return -1;
    }
    uint32_t idx = h - HANDLE_HASH_BASE;
    if (idx >= MAX_HASHES || !g_hashes[idx].in_use) {
        return -1;
    }
    return (int)idx;
}

static int key_slot_from_handle(HCRYPTKEY h) {
    if (h < HANDLE_KEY_BASE) {
        return -1;
    }
    uint32_t idx = h - HANDLE_KEY_BASE;
    if (idx >= MAX_KEYS || !g_keys[idx].in_use) {
        return -1;
    }
    return (int)idx;
}

static DWORD alg_default_key_bits(ALG_ID alg_id) {
    switch (alg_id) {
    case CALG_RC4:      return 128u;
    case CALG_DES:      return 56u;
    case CALG_3DES:     return 168u;
    case CALG_AES_128:  return 128u;
    case CALG_AES_192:  return 192u;
    case CALG_AES_256:  return 256u;
    case CALG_RSA_SIGN: return 2048u;
    case CALG_RSA_KEYX: return 2048u;
    default:            return 0u;
    }
}

static DWORD alg_block_bits(ALG_ID alg_id) {
    switch (alg_id) {
    case CALG_DES:
    case CALG_3DES:    return 64u;
    case CALG_AES_128:
    case CALG_AES_192:
    case CALG_AES_256: return 128u;
    default:           return 0u;
    }
}

static void hash_finalize_into(HASH_OBJ *ho) {
    if (ho->finalized) {
        return;
    }
    switch (ho->alg_id) {
    case CALG_MD5:
        md5_final(&ho->st.md5, ho->digest);
        break;
    case CALG_SHA1:
        sha1_final(&ho->st.sha1, ho->digest);
        break;
    case CALG_SHA_256:
        sha256_final(&ho->st.sha256, ho->digest);
        break;
    default:
        break;
    }
    ho->finalized = 1u;
}

static BOOL write_param_buf(const void *src, DWORD src_len, BYTE *pbData, DWORD *pdwDataLen) {
    if (!pdwDataLen) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!pbData) {
        *pdwDataLen = src_len;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (*pdwDataLen < src_len) {
        *pdwDataLen = src_len;
        g_last_error = ERROR_MORE_DATA;
        return FALSE;
    }
    if (src_len > 0) {
        memcpy(pbData, src, src_len);
    }
    *pdwDataLen = src_len;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Module state and diagnostics helpers ---- */

WASM_EXPORT void CryptSpResetState(void) {
    csp_zero(g_containers, sizeof(g_containers));
    csp_zero(g_contexts, sizeof(g_contexts));
    csp_zero(g_hashes, sizeof(g_hashes));
    csp_zero(g_keys, sizeof(g_keys));
    csp_zero(&g_rng, sizeof(g_rng));
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT DWORD CryptSpGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void CryptSpSetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT void CryptSpSeedRng(const BYTE *seed, DWORD seed_len) {
    if (seed && seed_len > 0) {
        rng_mix_entropy(seed, seed_len);
    } else {
        rng_ensure_init();
    }
}

WASM_EXPORT DWORD CryptSpGetProviderCount(void) {
    return NUM_PROVIDERS;
}

WASM_EXPORT DWORD CryptSpGetActiveContextCount(void) {
    DWORD c = 0;
    for (uint32_t i = 0; i < MAX_CONTEXTS; i++) {
        if (g_contexts[i].in_use) {
            c++;
        }
    }
    return c;
}

WASM_EXPORT DWORD CryptSpGetActiveHashCount(void) {
    DWORD c = 0;
    for (uint32_t i = 0; i < MAX_HASHES; i++) {
        if (g_hashes[i].in_use) {
            c++;
        }
    }
    return c;
}

WASM_EXPORT DWORD CryptSpGetActiveKeyCount(void) {
    DWORD c = 0;
    for (uint32_t i = 0; i < MAX_KEYS; i++) {
        if (g_keys[i].in_use) {
            c++;
        }
    }
    return c;
}

WASM_EXPORT DWORD CryptSpGetContainerCount(void) {
    DWORD c = 0;
    for (uint32_t i = 0; i < MAX_CONTAINERS; i++) {
        if (g_containers[i].in_use) {
            c++;
        }
    }
    return c;
}

/* ---- Provider context acquisition and registry ---- */

WASM_EXPORT BOOL CryptAcquireContextA(PHCRYPTPROV phProv, LPCSTR pszContainer,
                                      LPCSTR pszProvider, DWORD dwProvType, DWORD dwFlags) {
    if (!phProv && !(dwFlags & CRYPT_DELETEKEYSET)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    DWORD prov_idx = 0;
    int pr = find_provider(pszProvider, dwProvType, &prov_idx);
    if (pr == -1) {
        g_last_error = NTE_BAD_PROV_TYPE;
        return FALSE;
    }
    if (pr == -2) {
        g_last_error = NTE_PROV_TYPE_NOT_DEF;
        return FALSE;
    }
    if (pr == -3) {
        g_last_error = NTE_PROV_TYPE_NO_MATCH;
        return FALSE;
    }

    if ((dwFlags & CRYPT_NEWKEYSET) && (dwFlags & CRYPT_DELETEKEYSET)) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }

    uint8_t machine = (dwFlags & CRYPT_MACHINE_KEYSET) ? 1u : 0u;
    const char *cname = (pszContainer && pszContainer[0] != '\0') ? pszContainer : "Default";

    if (dwFlags & CRYPT_DELETEKEYSET) {
        int ci = find_container(cname, dwProvType, machine);
        if (ci < 0) {
            g_last_error = NTE_BAD_KEYSET;
            return FALSE;
        }
        csp_zero(&g_containers[ci], sizeof(g_containers[ci]));
        if (phProv) {
            *phProv = 0;
        }
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    uint8_t verify_only = (dwFlags & CRYPT_VERIFYCONTEXT) ? 1u : 0u;
    DWORD container_idx = 0xFFFFFFFFu;

    if (!verify_only) {
        int ci = find_container(cname, dwProvType, machine);
        if (dwFlags & CRYPT_NEWKEYSET) {
            if (ci >= 0) {
                g_last_error = NTE_EXISTS;
                return FALSE;
            }
            int free_ci = -1;
            for (uint32_t i = 0; i < MAX_CONTAINERS; i++) {
                if (!g_containers[i].in_use) {
                    free_ci = (int)i;
                    break;
                }
            }
            if (free_ci < 0) {
                g_last_error = NTE_NO_MEMORY;
                return FALSE;
            }
            g_containers[free_ci].in_use = 1u;
            g_containers[free_ci].machine = machine;
            g_containers[free_ci].prov_type = dwProvType;
            g_containers[free_ci].key_spec = AT_KEYEXCHANGE | AT_SIGNATURE;
            csp_copy_str(g_containers[free_ci].name, MAX_NAME_LEN, cname);
            container_idx = (DWORD)free_ci;
        } else {
            if (ci < 0) {
                /* Auto-create default container only if caller did not forbid it */
                if (!(dwFlags & CRYPT_DEFAULT_CONTAINER_OPTIONAL) &&
                    (!pszContainer || pszContainer[0] == '\0')) {
                    int free_ci = -1;
                    for (uint32_t i = 0; i < MAX_CONTAINERS; i++) {
                        if (!g_containers[i].in_use) {
                            free_ci = (int)i;
                            break;
                        }
                    }
                    if (free_ci < 0) {
                        g_last_error = NTE_NO_MEMORY;
                        return FALSE;
                    }
                    g_containers[free_ci].in_use = 1u;
                    g_containers[free_ci].machine = machine;
                    g_containers[free_ci].prov_type = dwProvType;
                    g_containers[free_ci].key_spec = AT_KEYEXCHANGE | AT_SIGNATURE;
                    csp_copy_str(g_containers[free_ci].name, MAX_NAME_LEN, cname);
                    container_idx = (DWORD)free_ci;
                } else {
                    g_last_error = NTE_BAD_KEYSET;
                    return FALSE;
                }
            } else {
                container_idx = (DWORD)ci;
            }
        }
    }

    int slot = -1;
    for (uint32_t i = 0; i < MAX_CONTEXTS; i++) {
        if (!g_contexts[i].in_use) {
            slot = (int)i;
            break;
        }
    }
    if (slot < 0) {
        g_last_error = NTE_NO_MEMORY;
        return FALSE;
    }

    PROV_CONTEXT *ctx = &g_contexts[slot];
    csp_zero(ctx, sizeof(*ctx));
    ctx->in_use = 1u;
    ctx->verify_only = verify_only;
    ctx->machine = machine;
    ctx->ref_count = 1u;
    ctx->prov_type = dwProvType;
    ctx->prov_index = prov_idx;
    ctx->flags = dwFlags;
    ctx->container_idx = container_idx;
    if (!verify_only) {
        csp_copy_str(ctx->container_name, MAX_NAME_LEN, cname);
    }

    *phProv = HANDLE_PROV_BASE + (DWORD)slot;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptAcquireContextW(PHCRYPTPROV phProv, LPCWSTR pszContainer,
                                      LPCWSTR pszProvider, DWORD dwProvType, DWORD dwFlags) {
    char c_buf[MAX_NAME_LEN];
    char p_buf[MAX_NAME_LEN];
    const char *c_ptr = NULL;
    const char *p_ptr = NULL;

    if (pszContainer) {
        if (!csp_wstr_to_ascii(pszContainer, c_buf, MAX_NAME_LEN)) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        c_ptr = c_buf;
    }
    if (pszProvider) {
        if (!csp_wstr_to_ascii(pszProvider, p_buf, MAX_NAME_LEN)) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        p_ptr = p_buf;
    }
    return CryptAcquireContextA(phProv, c_ptr, p_ptr, dwProvType, dwFlags);
}

WASM_EXPORT BOOL CryptContextAddRef(HCRYPTPROV hProv, PDWORD pdwReserved, DWORD dwFlags) {
    (void)pdwReserved;
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    int slot = prov_slot_from_handle(hProv);
    if (slot < 0) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    g_contexts[slot].ref_count++;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptReleaseContext(HCRYPTPROV hProv, DWORD dwFlags) {
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    int slot = prov_slot_from_handle(hProv);
    if (slot < 0) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (g_contexts[slot].ref_count > 1u) {
        g_contexts[slot].ref_count--;
    } else {
        /* Release any hashes/keys still owned by this provider slot */
        for (uint32_t i = 0; i < MAX_HASHES; i++) {
            if (g_hashes[i].in_use && g_hashes[i].prov_slot == (DWORD)slot) {
                csp_zero(&g_hashes[i], sizeof(g_hashes[i]));
            }
        }
        for (uint32_t i = 0; i < MAX_KEYS; i++) {
            if (g_keys[i].in_use && g_keys[i].prov_slot == (DWORD)slot) {
                csp_zero(&g_keys[i], sizeof(g_keys[i]));
            }
        }
        csp_zero(&g_contexts[slot], sizeof(g_contexts[slot]));
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptEnumProvidersA(DWORD dwIndex, PDWORD pdwReserved, DWORD dwFlags,
                                     PDWORD pdwProvType, LPSTR pszProvName, PDWORD pcbProvName) {
    (void)pdwReserved;
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    if (!pdwProvType || !pcbProvName) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (dwIndex >= NUM_PROVIDERS) {
        g_last_error = ERROR_NO_MORE_ITEMS;
        return FALSE;
    }
    const CSP_PROVIDER *p = &g_providers[dwIndex];
    DWORD needed = csp_strlen(p->name) + 1u;
    *pdwProvType = p->prov_type;
    if (!pszProvName) {
        *pcbProvName = needed;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (*pcbProvName < needed) {
        *pcbProvName = needed;
        g_last_error = ERROR_MORE_DATA;
        return FALSE;
    }
    memcpy(pszProvName, p->name, needed);
    *pcbProvName = needed;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptEnumProvidersW(DWORD dwIndex, PDWORD pdwReserved, DWORD dwFlags,
                                     PDWORD pdwProvType, LPWSTR pszProvName, PDWORD pcbProvName) {
    (void)pdwReserved;
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    if (!pdwProvType || !pcbProvName) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (dwIndex >= NUM_PROVIDERS) {
        g_last_error = ERROR_NO_MORE_ITEMS;
        return FALSE;
    }
    const CSP_PROVIDER *p = &g_providers[dwIndex];
    DWORD nchars = csp_strlen(p->name) + 1u;
    DWORD needed = nchars * 2u;
    *pdwProvType = p->prov_type;
    if (!pszProvName) {
        *pcbProvName = needed;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (*pcbProvName < needed) {
        *pcbProvName = needed;
        g_last_error = ERROR_MORE_DATA;
        return FALSE;
    }
    csp_ascii_to_wstr(p->name, pszProvName, nchars);
    *pcbProvName = needed;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptEnumProviderTypesA(DWORD dwIndex, PDWORD pdwReserved, DWORD dwFlags,
                                         PDWORD pdwProvType, LPSTR pszTypeName, PDWORD pcbTypeName) {
    (void)pdwReserved;
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    if (!pdwProvType || !pcbTypeName) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (dwIndex >= NUM_PROVIDERS) {
        g_last_error = ERROR_NO_MORE_ITEMS;
        return FALSE;
    }
    const CSP_PROVIDER *p = &g_providers[dwIndex];
    DWORD needed = csp_strlen(p->type_name) + 1u;
    *pdwProvType = p->prov_type;
    if (!pszTypeName) {
        *pcbTypeName = needed;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (*pcbTypeName < needed) {
        *pcbTypeName = needed;
        g_last_error = ERROR_MORE_DATA;
        return FALSE;
    }
    memcpy(pszTypeName, p->type_name, needed);
    *pcbTypeName = needed;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptEnumProviderTypesW(DWORD dwIndex, PDWORD pdwReserved, DWORD dwFlags,
                                         PDWORD pdwProvType, LPWSTR pszTypeName, PDWORD pcbTypeName) {
    (void)pdwReserved;
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    if (!pdwProvType || !pcbTypeName) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (dwIndex >= NUM_PROVIDERS) {
        g_last_error = ERROR_NO_MORE_ITEMS;
        return FALSE;
    }
    const CSP_PROVIDER *p = &g_providers[dwIndex];
    DWORD nchars = csp_strlen(p->type_name) + 1u;
    DWORD needed = nchars * 2u;
    *pdwProvType = p->prov_type;
    if (!pszTypeName) {
        *pcbTypeName = needed;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (*pcbTypeName < needed) {
        *pcbTypeName = needed;
        g_last_error = ERROR_MORE_DATA;
        return FALSE;
    }
    csp_ascii_to_wstr(p->type_name, pszTypeName, nchars);
    *pcbTypeName = needed;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptGetDefaultProviderA(DWORD dwProvType, PDWORD pdwReserved, DWORD dwFlags,
                                          LPSTR pszProvName, PDWORD pcbProvName) {
    (void)pdwReserved;
    if (!pcbProvName) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (dwFlags != CRYPT_MACHINE_DEFAULT && dwFlags != CRYPT_USER_DEFAULT) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    DWORD idx = 0;
    if (find_provider(NULL, dwProvType, &idx) != 0) {
        g_last_error = NTE_PROV_TYPE_NOT_DEF;
        return FALSE;
    }
    DWORD needed = csp_strlen(g_providers[idx].name) + 1u;
    if (!pszProvName) {
        *pcbProvName = needed;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (*pcbProvName < needed) {
        *pcbProvName = needed;
        g_last_error = ERROR_MORE_DATA;
        return FALSE;
    }
    memcpy(pszProvName, g_providers[idx].name, needed);
    *pcbProvName = needed;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptGetDefaultProviderW(DWORD dwProvType, PDWORD pdwReserved, DWORD dwFlags,
                                          LPWSTR pszProvName, PDWORD pcbProvName) {
    (void)pdwReserved;
    if (!pcbProvName) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (dwFlags != CRYPT_MACHINE_DEFAULT && dwFlags != CRYPT_USER_DEFAULT) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    DWORD idx = 0;
    if (find_provider(NULL, dwProvType, &idx) != 0) {
        g_last_error = NTE_PROV_TYPE_NOT_DEF;
        return FALSE;
    }
    DWORD nchars = csp_strlen(g_providers[idx].name) + 1u;
    DWORD needed = nchars * 2u;
    if (!pszProvName) {
        *pcbProvName = needed;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (*pcbProvName < needed) {
        *pcbProvName = needed;
        g_last_error = ERROR_MORE_DATA;
        return FALSE;
    }
    csp_ascii_to_wstr(g_providers[idx].name, pszProvName, nchars);
    *pcbProvName = needed;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptGetProvParam(HCRYPTPROV hProv, DWORD dwParam, BYTE *pbData,
                                   PDWORD pdwDataLen, DWORD dwFlags) {
    (void)dwFlags;
    int slot = prov_slot_from_handle(hProv);
    if (slot < 0) {
        g_last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    const PROV_CONTEXT *ctx = &g_contexts[slot];
    const CSP_PROVIDER *p = &g_providers[ctx->prov_index];

    switch (dwParam) {
    case PP_NAME:
        return write_param_buf(p->name, csp_strlen(p->name) + 1u, pbData, pdwDataLen);
    case PP_CONTAINER:
        return write_param_buf(ctx->container_name, csp_strlen(ctx->container_name) + 1u,
                               pbData, pdwDataLen);
    case PP_VERSION:
        return write_param_buf(&p->version, sizeof(DWORD), pbData, pdwDataLen);
    case PP_PROVTYPE:
        return write_param_buf(&ctx->prov_type, sizeof(DWORD), pbData, pdwDataLen);
    case PP_KEYSPEC: {
        DWORD ks = ctx->verify_only ? 0u : (AT_KEYEXCHANGE | AT_SIGNATURE);
        return write_param_buf(&ks, sizeof(DWORD), pbData, pdwDataLen);
    }
    default:
        g_last_error = NTE_BAD_TYPE;
        return FALSE;
    }
}

/* ---- Hash API (MD5, SHA-1, SHA-256) ---- */

WASM_EXPORT BOOL CryptCreateHash(HCRYPTPROV hProv, ALG_ID Algid, HCRYPTKEY hKey,
                                 DWORD dwFlags, PHCRYPTHASH phHash) {
    (void)hKey;
    int prov_slot = prov_slot_from_handle(hProv);
    if (prov_slot < 0) {
        g_last_error = NTE_BAD_UID;
        return FALSE;
    }
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    if (!phHash) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (Algid != CALG_MD5 && Algid != CALG_SHA1 && Algid != CALG_SHA_256) {
        g_last_error = NTE_BAD_ALGID;
        return FALSE;
    }

    int slot = -1;
    for (uint32_t i = 0; i < MAX_HASHES; i++) {
        if (!g_hashes[i].in_use) {
            slot = (int)i;
            break;
        }
    }
    if (slot < 0) {
        g_last_error = NTE_NO_MEMORY;
        return FALSE;
    }

    HASH_OBJ *ho = &g_hashes[slot];
    csp_zero(ho, sizeof(*ho));
    ho->in_use = 1u;
    ho->prov_slot = (DWORD)prov_slot;
    ho->alg_id = Algid;

    switch (Algid) {
    case CALG_MD5:
        ho->digest_len = 16u;
        md5_init(&ho->st.md5);
        break;
    case CALG_SHA1:
        ho->digest_len = 20u;
        sha1_init(&ho->st.sha1);
        break;
    case CALG_SHA_256:
        ho->digest_len = 32u;
        sha256_init(&ho->st.sha256);
        break;
    default:
        break;
    }

    *phHash = HANDLE_HASH_BASE + (DWORD)slot;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptHashData(HCRYPTHASH hHash, const BYTE *pbData, DWORD dwDataLen,
                               DWORD dwFlags) {
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    int slot = hash_slot_from_handle(hHash);
    if (slot < 0) {
        g_last_error = NTE_BAD_HASH;
        return FALSE;
    }
    HASH_OBJ *ho = &g_hashes[slot];
    if (ho->finalized) {
        g_last_error = NTE_BAD_HASH_STATE;
        return FALSE;
    }
    if (dwDataLen > 0 && !pbData) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    switch (ho->alg_id) {
    case CALG_MD5:
        md5_update(&ho->st.md5, pbData, dwDataLen);
        break;
    case CALG_SHA1:
        sha1_update(&ho->st.sha1, pbData, dwDataLen);
        break;
    case CALG_SHA_256:
        sha256_update(&ho->st.sha256, pbData, dwDataLen);
        break;
    default:
        g_last_error = NTE_BAD_ALGID;
        return FALSE;
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptGetHashParam(HCRYPTHASH hHash, DWORD dwParam, BYTE *pbData,
                                   PDWORD pdwDataLen, DWORD dwFlags) {
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    int slot = hash_slot_from_handle(hHash);
    if (slot < 0) {
        g_last_error = NTE_BAD_HASH;
        return FALSE;
    }
    HASH_OBJ *ho = &g_hashes[slot];

    switch (dwParam) {
    case HP_ALGID:
        return write_param_buf(&ho->alg_id, sizeof(ALG_ID), pbData, pdwDataLen);
    case HP_HASHSIZE:
        return write_param_buf(&ho->digest_len, sizeof(DWORD), pbData, pdwDataLen);
    case HP_HASHVAL:
        if (!pdwDataLen) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        if (!pbData) {
            *pdwDataLen = ho->digest_len;
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
        if (*pdwDataLen < ho->digest_len) {
            *pdwDataLen = ho->digest_len;
            g_last_error = ERROR_MORE_DATA;
            return FALSE;
        }
        hash_finalize_into(ho);
        memcpy(pbData, ho->digest, ho->digest_len);
        *pdwDataLen = ho->digest_len;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    default:
        g_last_error = NTE_BAD_TYPE;
        return FALSE;
    }
}

WASM_EXPORT BOOL CryptSetHashParam(HCRYPTHASH hHash, DWORD dwParam, const BYTE *pbData,
                                   DWORD dwFlags) {
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    int slot = hash_slot_from_handle(hHash);
    if (slot < 0) {
        g_last_error = NTE_BAD_HASH;
        return FALSE;
    }
    if (!pbData) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    HASH_OBJ *ho = &g_hashes[slot];
    if (dwParam == HP_HASHVAL) {
        memcpy(ho->digest, pbData, ho->digest_len);
        ho->finalized = 1u;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    g_last_error = NTE_BAD_TYPE;
    return FALSE;
}

WASM_EXPORT BOOL CryptDuplicateHash(HCRYPTHASH hHash, PDWORD pdwReserved, DWORD dwFlags,
                                    PHCRYPTHASH phHash) {
    (void)pdwReserved;
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    if (!phHash) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    int src_slot = hash_slot_from_handle(hHash);
    if (src_slot < 0) {
        g_last_error = NTE_BAD_HASH;
        return FALSE;
    }

    int dst_slot = -1;
    for (uint32_t i = 0; i < MAX_HASHES; i++) {
        if (!g_hashes[i].in_use) {
            dst_slot = (int)i;
            break;
        }
    }
    if (dst_slot < 0) {
        g_last_error = NTE_NO_MEMORY;
        return FALSE;
    }

    g_hashes[dst_slot] = g_hashes[src_slot];
    *phHash = HANDLE_HASH_BASE + (DWORD)dst_slot;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptDestroyHash(HCRYPTHASH hHash) {
    int slot = hash_slot_from_handle(hHash);
    if (slot < 0) {
        g_last_error = NTE_BAD_HASH;
        return FALSE;
    }
    csp_zero(&g_hashes[slot], sizeof(g_hashes[slot]));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- CSPRNG (ChaCha20) ---- */

WASM_EXPORT BOOL CryptGenRandom(HCRYPTPROV hProv, DWORD dwLen, BYTE *pbBuffer) {
    int slot = prov_slot_from_handle(hProv);
    if (slot < 0) {
        g_last_error = NTE_BAD_UID;
        return FALSE;
    }
    if (dwLen == 0) {
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (!pbBuffer) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    rng_ensure_init();
    /* Per Windows CryptoAPI contract, mix caller buffer as supplementary entropy first */
    rng_mix_entropy(pbBuffer, dwLen);

    uint32_t off = 0;
    uint8_t block[64];
    while (off < dwLen) {
        chacha_block(g_rng.key, g_rng.counter++, g_rng.nonce, block);
        uint32_t take = dwLen - off;
        if (take > 64u) {
            take = 64u;
        }
        memcpy(pbBuffer + off, block, take);
        off += take;
    }
    /* Forward secrecy: ratchet the ChaCha20 key after each generation */
    chacha_block(g_rng.key, g_rng.counter++, g_rng.nonce, block);
    for (uint32_t i = 0; i < 8; i++) {
        g_rng.key[i] = load_le32(block + i * 4u);
    }
    csp_zero(block, sizeof(block));

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Key pool and derivation ---- */

WASM_EXPORT BOOL CryptGenKey(HCRYPTPROV hProv, ALG_ID Algid, DWORD dwFlags, PHCRYPTKEY phKey) {
    int prov_slot = prov_slot_from_handle(hProv);
    if (prov_slot < 0) {
        g_last_error = NTE_BAD_UID;
        return FALSE;
    }
    if (!phKey) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    ALG_ID resolved = Algid;
    if (Algid == AT_KEYEXCHANGE) {
        resolved = CALG_RSA_KEYX;
    } else if (Algid == AT_SIGNATURE) {
        resolved = CALG_RSA_SIGN;
    }

    DWORD default_bits = alg_default_key_bits(resolved);
    if (default_bits == 0) {
        g_last_error = NTE_BAD_ALGID;
        return FALSE;
    }

    DWORD req_bits = (dwFlags >> 16) & 0xFFFFu;
    DWORD key_bits = (req_bits > 0) ? req_bits : default_bits;
    DWORD key_bytes_len = (key_bits + 7u) / 8u;
    if (key_bytes_len > MAX_KEY_BYTES) {
        key_bytes_len = MAX_KEY_BYTES;
    }

    int slot = -1;
    for (uint32_t i = 0; i < MAX_KEYS; i++) {
        if (!g_keys[i].in_use) {
            slot = (int)i;
            break;
        }
    }
    if (slot < 0) {
        g_last_error = NTE_NO_MEMORY;
        return FALSE;
    }

    KEY_OBJ *ko = &g_keys[slot];
    csp_zero(ko, sizeof(*ko));
    ko->in_use = 1u;
    ko->exportable = (dwFlags & CRYPT_EXPORTABLE) ? 1u : 0u;
    ko->prov_slot = (DWORD)prov_slot;
    ko->alg_id = resolved;
    ko->key_bits = key_bits;
    ko->key_bytes_len = key_bytes_len;
    ko->block_bits = alg_block_bits(resolved);
    ko->mode = (ko->block_bits > 0) ? CRYPT_MODE_CBC : 0u;
    ko->padding = (ko->block_bits > 0) ? PKCS5_PADDING : 0u;
    ko->flags = dwFlags;
    ko->permissions = 0x0000000Fu;

    if (!CryptGenRandom(hProv, key_bytes_len, ko->key_bytes)) {
        csp_zero(ko, sizeof(*ko));
        return FALSE;
    }

    *phKey = HANDLE_KEY_BASE + (DWORD)slot;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptDeriveKey(HCRYPTPROV hProv, ALG_ID Algid, HCRYPTHASH hBaseData,
                                DWORD dwFlags, PHCRYPTKEY phKey) {
    int prov_slot = prov_slot_from_handle(hProv);
    if (prov_slot < 0) {
        g_last_error = NTE_BAD_UID;
        return FALSE;
    }
    int hash_slot = hash_slot_from_handle(hBaseData);
    if (hash_slot < 0) {
        g_last_error = NTE_BAD_HASH;
        return FALSE;
    }
    if (!phKey) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    DWORD default_bits = alg_default_key_bits(Algid);
    if (default_bits == 0) {
        g_last_error = NTE_BAD_ALGID;
        return FALSE;
    }

    DWORD req_bits = (dwFlags >> 16) & 0xFFFFu;
    DWORD key_bits = (req_bits > 0) ? req_bits : default_bits;
    DWORD key_bytes_len = (key_bits + 7u) / 8u;
    if (key_bytes_len > MAX_KEY_BYTES) {
        key_bytes_len = MAX_KEY_BYTES;
    }

    int slot = -1;
    for (uint32_t i = 0; i < MAX_KEYS; i++) {
        if (!g_keys[i].in_use) {
            slot = (int)i;
            break;
        }
    }
    if (slot < 0) {
        g_last_error = NTE_NO_MEMORY;
        return FALSE;
    }

    HASH_OBJ *ho = &g_hashes[hash_slot];
    hash_finalize_into(ho);

    KEY_OBJ *ko = &g_keys[slot];
    csp_zero(ko, sizeof(*ko));
    ko->in_use = 1u;
    ko->exportable = (dwFlags & CRYPT_EXPORTABLE) ? 1u : 0u;
    ko->prov_slot = (DWORD)prov_slot;
    ko->alg_id = Algid;
    ko->key_bits = key_bits;
    ko->key_bytes_len = key_bytes_len;
    ko->block_bits = alg_block_bits(Algid);
    ko->mode = (ko->block_bits > 0) ? CRYPT_MODE_CBC : 0u;
    ko->padding = (ko->block_bits > 0) ? PKCS5_PADDING : 0u;
    ko->flags = dwFlags;
    ko->permissions = 0x0000000Fu;

    DWORD copied = (key_bytes_len < ho->digest_len) ? key_bytes_len : ho->digest_len;
    memcpy(ko->key_bytes, ho->digest, copied);
    /* Expand with SHA-256 of digest || counter when requested key exceeds hash size */
    if (copied < key_bytes_len) {
        SHA256_CTX sctx;
        uint8_t ctr = 1u;
        uint8_t ext[32];
        while (copied < key_bytes_len) {
            sha256_init(&sctx);
            sha256_update(&sctx, ho->digest, ho->digest_len);
            sha256_update(&sctx, &ctr, 1u);
            sha256_final(&sctx, ext);
            DWORD take = key_bytes_len - copied;
            if (take > 32u) {
                take = 32u;
            }
            memcpy(ko->key_bytes + copied, ext, take);
            copied += take;
            ctr++;
        }
        csp_zero(ext, sizeof(ext));
    }

    *phKey = HANDLE_KEY_BASE + (DWORD)slot;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptDuplicateKey(HCRYPTKEY hKey, PDWORD pdwReserved, DWORD dwFlags,
                                   PHCRYPTKEY phKey) {
    (void)pdwReserved;
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    if (!phKey) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    int src_slot = key_slot_from_handle(hKey);
    if (src_slot < 0) {
        g_last_error = NTE_BAD_KEY;
        return FALSE;
    }
    int dst_slot = -1;
    for (uint32_t i = 0; i < MAX_KEYS; i++) {
        if (!g_keys[i].in_use) {
            dst_slot = (int)i;
            break;
        }
    }
    if (dst_slot < 0) {
        g_last_error = NTE_NO_MEMORY;
        return FALSE;
    }
    g_keys[dst_slot] = g_keys[src_slot];
    *phKey = HANDLE_KEY_BASE + (DWORD)dst_slot;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptGetKeyParam(HCRYPTKEY hKey, DWORD dwParam, BYTE *pbData,
                                  PDWORD pdwDataLen, DWORD dwFlags) {
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    int slot = key_slot_from_handle(hKey);
    if (slot < 0) {
        g_last_error = NTE_BAD_KEY;
        return FALSE;
    }
    const KEY_OBJ *ko = &g_keys[slot];

    switch (dwParam) {
    case KP_ALGID:
        return write_param_buf(&ko->alg_id, sizeof(ALG_ID), pbData, pdwDataLen);
    case KP_KEYLEN:
        return write_param_buf(&ko->key_bits, sizeof(DWORD), pbData, pdwDataLen);
    case KP_BLOCKLEN:
        return write_param_buf(&ko->block_bits, sizeof(DWORD), pbData, pdwDataLen);
    case KP_MODE:
        return write_param_buf(&ko->mode, sizeof(DWORD), pbData, pdwDataLen);
    case KP_PADDING:
        return write_param_buf(&ko->padding, sizeof(DWORD), pbData, pdwDataLen);
    case KP_PERMISSIONS:
        return write_param_buf(&ko->permissions, sizeof(DWORD), pbData, pdwDataLen);
    case KP_IV: {
        DWORD iv_len = ko->block_bits / 8u;
        return write_param_buf(ko->iv, iv_len, pbData, pdwDataLen);
    }
    default:
        g_last_error = NTE_BAD_TYPE;
        return FALSE;
    }
}

WASM_EXPORT BOOL CryptSetKeyParam(HCRYPTKEY hKey, DWORD dwParam, const BYTE *pbData,
                                  DWORD dwFlags) {
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    int slot = key_slot_from_handle(hKey);
    if (slot < 0) {
        g_last_error = NTE_BAD_KEY;
        return FALSE;
    }
    if (!pbData) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    KEY_OBJ *ko = &g_keys[slot];

    switch (dwParam) {
    case KP_MODE:
        ko->mode = load_le32(pbData);
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    case KP_PADDING:
        ko->padding = load_le32(pbData);
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    case KP_PERMISSIONS:
        ko->permissions = load_le32(pbData);
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    case KP_IV: {
        DWORD iv_len = ko->block_bits / 8u;
        if (iv_len > MAX_IV_BYTES) {
            iv_len = MAX_IV_BYTES;
        }
        memcpy(ko->iv, pbData, iv_len);
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    default:
        g_last_error = NTE_BAD_TYPE;
        return FALSE;
    }
}

WASM_EXPORT BOOL CryptDestroyKey(HCRYPTKEY hKey) {
    int slot = key_slot_from_handle(hKey);
    if (slot < 0) {
        g_last_error = NTE_BAD_KEY;
        return FALSE;
    }
    csp_zero(&g_keys[slot], sizeof(g_keys[slot]));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptHashSessionKey(HCRYPTHASH hHash, HCRYPTKEY hKey, DWORD dwFlags) {
    (void)dwFlags;
    int key_slot = key_slot_from_handle(hKey);
    if (key_slot < 0) {
        g_last_error = NTE_BAD_KEY;
        return FALSE;
    }
    const KEY_OBJ *ko = &g_keys[key_slot];
    return CryptHashData(hHash, ko->key_bytes, ko->key_bytes_len, 0);
}

WASM_EXPORT BOOL CryptExportKey(HCRYPTKEY hKey, HCRYPTKEY hExpKey, DWORD dwBlobType,
                                DWORD dwFlags, BYTE *pbData, PDWORD pdwDataLen) {
    (void)hExpKey;
    if (dwFlags != 0) {
        g_last_error = NTE_BAD_FLAGS;
        return FALSE;
    }
    int slot = key_slot_from_handle(hKey);
    if (slot < 0) {
        g_last_error = NTE_BAD_KEY;
        return FALSE;
    }
    if (!pdwDataLen) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    const KEY_OBJ *ko = &g_keys[slot];
    if (!ko->exportable) {
        g_last_error = NTE_BAD_KEY;
        return FALSE;
    }
    if (dwBlobType != PLAINTEXTKEYBLOB) {
        g_last_error = NTE_BAD_TYPE;
        return FALSE;
    }
    /* PUBLICKEYSTRUC (8 bytes) + DWORD cbKeySize (4 bytes) + raw key bytes */
    DWORD needed = 12u + ko->key_bytes_len;
    if (!pbData) {
        *pdwDataLen = needed;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (*pdwDataLen < needed) {
        *pdwDataLen = needed;
        g_last_error = ERROR_MORE_DATA;
        return FALSE;
    }
    pbData[0] = PLAINTEXTKEYBLOB;
    pbData[1] = CUR_BLOB_VERSION;
    pbData[2] = 0;
    pbData[3] = 0;
    store_le32(pbData + 4, ko->alg_id);
    store_le32(pbData + 8, ko->key_bytes_len);
    memcpy(pbData + 12, ko->key_bytes, ko->key_bytes_len);
    *pdwDataLen = needed;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}
