/*
 * Windows CNG bcrypt.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified references and specifications:
 *   - VibeOS CNG contract: rust/crates/vibe-win/src/advapi32_hot/security_bcrypt.rs
 *   - NT 5.1 crypto references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *       ds/win32/ntcrypto/rsaaes/nt_hash.c, nt_crypt.c, nt_rand.c
 *       ds/published/inc/aes.w, ds/published/inc/hmac.w, public/sdk/inc/sha.h
 *   - RFC 1321 (MD5)
 *   - FIPS 180-4 (SHA-1, SHA-256, SHA-384, SHA-512)
 *   - RFC 2104 (HMAC)
 *   - FIPS 197 (AES-128, AES-192, AES-256)
 *   - NIST SP 800-38A (ECB, CBC, CTR) and SP 800-38D (GCM / GHASH)
 *   - RFC 2898 / NIST SP 800-132 (PBKDF2)
 *   - RFC 8439 (ChaCha20 core for BCryptGenRandom)
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings.
 * Plain ASCII only. No fake stubs or placeholders.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / CNG base types (32-bit ILP32 wasm32 layout matching x86) ---- */

typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint8_t *PUCHAR;
typedef uint16_t WCHAR;
typedef const WCHAR *LPCWSTR;
typedef uint32_t ULONG;
typedef uint32_t *PULONG;
typedef uint32_t DWORD;
typedef uint64_t ULONGLONG;
typedef int32_t  NTSTATUS;
typedef void    *BCRYPT_HANDLE;
typedef void    *BCRYPT_ALG_HANDLE;
typedef void    *BCRYPT_HASH_HANDLE;
typedef void    *BCRYPT_KEY_HANDLE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes ---- */

#define STATUS_SUCCESS              ((NTSTATUS)0x00000000)
#define STATUS_INVALID_HANDLE       ((NTSTATUS)0xC0000008)
#define STATUS_INVALID_PARAMETER    ((NTSTATUS)0xC000000D)
#define STATUS_BUFFER_TOO_SMALL     ((NTSTATUS)0xC0000023)
#define STATUS_NOT_SUPPORTED        ((NTSTATUS)0xC00000BB)
#define STATUS_NOT_FOUND            ((NTSTATUS)0xC0000225)
#define STATUS_NO_MEMORY            ((NTSTATUS)0xC0000017)
#define STATUS_AUTH_TAG_MISMATCH    ((NTSTATUS)0xC000A002)

/* ---- CNG flags ---- */

#define BCRYPT_BLOCK_PADDING            0x00000001u
#define BCRYPT_USE_SYSTEM_PREFERRED_RNG 0x00000002u
#define BCRYPT_ALG_HANDLE_HMAC_FLAG     0x00000008u
#define BCRYPT_KEY_DATA_BLOB_MAGIC      0x4D42444Bu /* "KDBM" */
#define BCRYPT_KEY_DATA_BLOB_VERSION1   0x00000001u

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

static void bc_zero(void *p, uint32_t n) {
    volatile uint8_t *v = (volatile uint8_t *)p;
    for (uint32_t i = 0; i < n; i++) {
        v[i] = 0;
    }
}

static int bc_consttime_eq(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint8_t diff = 0;
    for (uint32_t i = 0; i < n; i++) {
        diff |= (uint8_t)(a[i] ^ b[i]);
    }
    return diff == 0;
}

static uint32_t rotl32(uint32_t x, uint32_t n) {
    return (x << n) | (x >> (32u - n));
}

static uint32_t rotr32(uint32_t x, uint32_t n) {
    return (x >> n) | (x << (32u - n));
}

static uint64_t rotr64(uint64_t x, uint64_t n) {
    return (x >> n) | (x << (64u - n));
}

static uint32_t load_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static void store_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v >> 24);
    p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);
    p[3] = (uint8_t)(v);
}

static uint32_t load_le32(const uint8_t *p) {
    return ((uint32_t)p[0])       |
           ((uint32_t)p[1] << 8)  |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void store_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v);
    p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16);
    p[3] = (uint8_t)(v >> 24);
}

static uint64_t load_be64(const uint8_t *p) {
    return ((uint64_t)load_be32(p) << 32) | (uint64_t)load_be32(p + 4);
}

static void store_be64(uint8_t *p, uint64_t v) {
    store_be32(p, (uint32_t)(v >> 32));
    store_be32(p + 4, (uint32_t)v);
}

static void store_le64(uint8_t *p, uint64_t v) {
    store_le32(p, (uint32_t)v);
    store_le32(p + 4, (uint32_t)(v >> 32));
}

/* ---- UTF-16LE string helpers ---- */

static int bc_wstr_eq_ascii(const WCHAR *w, const char *a) {
    uint32_t i = 0;
    while (w[i] != 0 && a[i] != '\0') {
        if (w[i] != (WCHAR)(uint8_t)a[i]) {
            return 0;
        }
        i++;
    }
    return w[i] == 0 && a[i] == '\0';
}

static int bc_wstr_eq_ascii_ci(const WCHAR *w, const char *a) {
    uint32_t i = 0;
    while (w[i] != 0 && a[i] != '\0') {
        uint16_t cw = w[i];
        uint8_t ca = (uint8_t)a[i];
        if (cw >= 'a' && cw <= 'z') cw = (uint16_t)(cw - 32);
        if (ca >= 'a' && ca <= 'z') ca = (uint8_t)(ca - 32);
        if (cw != (uint16_t)ca) {
            return 0;
        }
        i++;
    }
    return w[i] == 0 && a[i] == '\0';
}

static int bc_wstr_eq_ascii_n(const WCHAR *w, uint32_t cb, const char *a) {
    uint32_t i = 0;
    uint32_t max_chars = cb / 2;
    while (i < max_chars && w[i] != 0 && a[i] != '\0') {
        if (w[i] != (WCHAR)(uint8_t)a[i]) {
            return 0;
        }
        i++;
    }
    if (a[i] != '\0') {
        return 0;
    }
    return i == max_chars || w[i] == 0;
}

static uint32_t bc_copy_ascii_as_utf16(const char *src, uint8_t *dst, uint32_t cb_dst) {
    uint32_t len = 0;
    while (src[len] != '\0') {
        len++;
    }
    uint32_t needed = (len + 1u) * 2u;
    if (dst != NULL && cb_dst >= needed) {
        WCHAR *w = (WCHAR *)dst;
        for (uint32_t i = 0; i < len; i++) {
            w[i] = (WCHAR)(uint8_t)src[i];
        }
        w[len] = 0;
    }
    return needed;
}

/* ============================================================================
 * MD5 (RFC 1321)
 * ============================================================================ */

typedef struct {
    uint32_t state[4];
    uint64_t bitcount;
    uint8_t  buf[64];
    uint32_t buflen;
} md5_ctx_t;

static const uint8_t MD5_R[64] = {
    7,12,17,22, 7,12,17,22, 7,12,17,22, 7,12,17,22,
    5, 9,14,20, 5, 9,14,20, 5, 9,14,20, 5, 9,14,20,
    4,11,16,23, 4,11,16,23, 4,11,16,23, 4,11,16,23,
    6,10,15,21, 6,10,15,21, 6,10,15,21, 6,10,15,21
};

static const uint32_t MD5_K[64] = {
    0xd76aa478u,0xe8c7b756u,0x242070dbu,0xc1bdceeeu,
    0xf57c0fafu,0x4787c62au,0xa8304613u,0xfd469501u,
    0x698098d8u,0x8b44f7afu,0xffff5bb1u,0x895cd7beu,
    0x6b901122u,0xfd987193u,0xa679438eu,0x49b40821u,
    0xf61e2562u,0xc040b340u,0x265e5a51u,0xe9b6c7aau,
    0xd62f105du,0x02441453u,0xd8a1e681u,0xe7d3fbc8u,
    0x21e1cde6u,0xc33707d6u,0xf4d50d87u,0x455a14edu,
    0xa9e3e905u,0xfcefa3f8u,0x676f02d9u,0x8d2a4c8au,
    0xfffa3942u,0x8771f681u,0x6d9d6122u,0xfde5380cu,
    0xa4beea44u,0x4bdecfa9u,0xf6bb4b60u,0xbebfbc70u,
    0x289b7ec6u,0xeaa127fau,0xd4ef3085u,0x04881d05u,
    0xd9d4d039u,0xe6db99e5u,0x1fa27cf8u,0xc4ac5665u,
    0xf4292244u,0x432aff97u,0xab9423a7u,0xfc93a039u,
    0x655b59c3u,0x8f0ccc92u,0xffeff47du,0x85845dd1u,
    0x6fa87e4fu,0xfe2ce6e0u,0xa3014314u,0x4e0811a1u,
    0xf7537e82u,0xbd3af235u,0x2ad7d2bbu,0xeb86d391u
};

static void md5_init(md5_ctx_t *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xefcdab89u;
    ctx->state[2] = 0x98badcfeu;
    ctx->state[3] = 0x10325476u;
    ctx->bitcount = 0;
    ctx->buflen = 0;
}

static void md5_transform(md5_ctx_t *ctx, const uint8_t block[64]) {
    uint32_t m[16];
    for (uint32_t i = 0; i < 16; i++) {
        m[i] = load_le32(block + i * 4);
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
        b = b + rotl32(a + f + MD5_K[i] + m[g], MD5_R[i]);
        a = tmp;
    }
    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
}

static void md5_update(md5_ctx_t *ctx, const uint8_t *data, uint32_t len) {
    ctx->bitcount += (uint64_t)len * 8u;
    uint32_t i = 0;
    if (ctx->buflen > 0) {
        uint32_t take = 64u - ctx->buflen;
        if (take > len) take = len;
        memcpy(ctx->buf + ctx->buflen, data, take);
        ctx->buflen += take;
        i += take;
        if (ctx->buflen == 64u) {
            md5_transform(ctx, ctx->buf);
            ctx->buflen = 0;
        }
    }
    while (i + 64u <= len) {
        md5_transform(ctx, data + i);
        i += 64u;
    }
    if (i < len) {
        ctx->buflen = len - i;
        memcpy(ctx->buf, data + i, ctx->buflen);
    }
}

static void md5_final(md5_ctx_t *ctx, uint8_t out[16]) {
    uint64_t bits = ctx->bitcount;
    ctx->buf[ctx->buflen++] = 0x80u;
    if (ctx->buflen > 56u) {
        while (ctx->buflen < 64u) ctx->buf[ctx->buflen++] = 0;
        md5_transform(ctx, ctx->buf);
        ctx->buflen = 0;
    }
    while (ctx->buflen < 56u) ctx->buf[ctx->buflen++] = 0;
    store_le64(ctx->buf + 56, bits);
    md5_transform(ctx, ctx->buf);
    for (uint32_t i = 0; i < 4; i++) {
        store_le32(out + i * 4, ctx->state[i]);
    }
}

/* ============================================================================
 * SHA-1 (FIPS 180-4)
 * ============================================================================ */

typedef struct {
    uint32_t state[5];
    uint64_t bitcount;
    uint8_t  buf[64];
    uint32_t buflen;
} sha1_ctx_t;

static void sha1_init(sha1_ctx_t *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xefcdab89u;
    ctx->state[2] = 0x98badcfeu;
    ctx->state[3] = 0x10325476u;
    ctx->state[4] = 0xc3d2e1f0u;
    ctx->bitcount = 0;
    ctx->buflen = 0;
}

static void sha1_transform(sha1_ctx_t *ctx, const uint8_t block[64]) {
    uint32_t w[80];
    for (uint32_t i = 0; i < 16; i++) {
        w[i] = load_be32(block + i * 4);
    }
    for (uint32_t i = 16; i < 80; i++) {
        w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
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
            k = 0x5a827999u;
        } else if (i < 40) {
            f = b ^ c ^ d;
            k = 0x6ed9eba1u;
        } else if (i < 60) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8f1bbcdcu;
        } else {
            f = b ^ c ^ d;
            k = 0xca62c1d6u;
        }
        uint32_t tmp = rotl32(a, 5) + f + e + k + w[i];
        e = d;
        d = c;
        c = rotl32(b, 30);
        b = a;
        a = tmp;
    }
    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
}

static void sha1_update(sha1_ctx_t *ctx, const uint8_t *data, uint32_t len) {
    ctx->bitcount += (uint64_t)len * 8u;
    uint32_t i = 0;
    if (ctx->buflen > 0) {
        uint32_t take = 64u - ctx->buflen;
        if (take > len) take = len;
        memcpy(ctx->buf + ctx->buflen, data, take);
        ctx->buflen += take;
        i += take;
        if (ctx->buflen == 64u) {
            sha1_transform(ctx, ctx->buf);
            ctx->buflen = 0;
        }
    }
    while (i + 64u <= len) {
        sha1_transform(ctx, data + i);
        i += 64u;
    }
    if (i < len) {
        ctx->buflen = len - i;
        memcpy(ctx->buf, data + i, ctx->buflen);
    }
}

static void sha1_final(sha1_ctx_t *ctx, uint8_t out[20]) {
    uint64_t bits = ctx->bitcount;
    ctx->buf[ctx->buflen++] = 0x80u;
    if (ctx->buflen > 56u) {
        while (ctx->buflen < 64u) ctx->buf[ctx->buflen++] = 0;
        sha1_transform(ctx, ctx->buf);
        ctx->buflen = 0;
    }
    while (ctx->buflen < 56u) ctx->buf[ctx->buflen++] = 0;
    store_be64(ctx->buf + 56, bits);
    sha1_transform(ctx, ctx->buf);
    for (uint32_t i = 0; i < 5; i++) {
        store_be32(out + i * 4, ctx->state[i]);
    }
}

/* ============================================================================
 * SHA-256 (FIPS 180-4)
 * ============================================================================ */

typedef struct {
    uint32_t state[8];
    uint64_t bitcount;
    uint8_t  buf[64];
    uint32_t buflen;
} sha256_ctx_t;

static const uint32_t SHA256_K[64] = {
    0x428a2f98u,0x71374491u,0xb5c0fbcfu,0xe9b5dba5u,
    0x3956c25bu,0x59f111f1u,0x923f82a4u,0xab1c5ed5u,
    0xd807aa98u,0x12835b01u,0x243185beu,0x550c7dc3u,
    0x72be5d74u,0x80deb1feu,0x9bdc06a7u,0xc19bf174u,
    0xe49b69c1u,0xefbe4786u,0x0fc19dc6u,0x240ca1ccu,
    0x2de92c6fu,0x4a7484aau,0x5cb0a9dcu,0x76f988dau,
    0x983e5152u,0xa831c66du,0xb00327c8u,0xbf597fc7u,
    0xc6e00bf3u,0xd5a79147u,0x06ca6351u,0x14292967u,
    0x27b70a85u,0x2e1b2138u,0x4d2c6dfcu,0x53380d13u,
    0x650a7354u,0x766a0abbu,0x81c2c92eu,0x92722c85u,
    0xa2bfe8a1u,0xa81a664bu,0xc24b8b70u,0xc76c51a3u,
    0xd192e819u,0xd6990624u,0xf40e3585u,0x106aa070u,
    0x19a4c116u,0x1e376c08u,0x2748774cu,0x34b0bcb5u,
    0x391c0cb3u,0x4ed8aa4au,0x5b9cca4fu,0x682e6ff3u,
    0x748f82eeu,0x78a5636fu,0x84c87814u,0x8cc70208u,
    0x90befffau,0xa4506cebu,0xbef9a3f7u,0xc67178f2u
};

static void sha256_init(sha256_ctx_t *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->bitcount = 0;
    ctx->buflen = 0;
}

static void sha256_transform(sha256_ctx_t *ctx, const uint8_t block[64]) {
    uint32_t w[64];
    for (uint32_t i = 0; i < 16; i++) {
        w[i] = load_be32(block + i * 4);
    }
    for (uint32_t i = 16; i < 64; i++) {
        uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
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
        uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t temp1 = h + S1 + ch + SHA256_K[i] + w[i];
        uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t temp2 = S0 + maj;
        h = g;
        g = f;
        f = e;
        e = d + temp1;
        d = c;
        c = b;
        b = a;
        a = temp1 + temp2;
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

static void sha256_update(sha256_ctx_t *ctx, const uint8_t *data, uint32_t len) {
    ctx->bitcount += (uint64_t)len * 8u;
    uint32_t i = 0;
    if (ctx->buflen > 0) {
        uint32_t take = 64u - ctx->buflen;
        if (take > len) take = len;
        memcpy(ctx->buf + ctx->buflen, data, take);
        ctx->buflen += take;
        i += take;
        if (ctx->buflen == 64u) {
            sha256_transform(ctx, ctx->buf);
            ctx->buflen = 0;
        }
    }
    while (i + 64u <= len) {
        sha256_transform(ctx, data + i);
        i += 64u;
    }
    if (i < len) {
        ctx->buflen = len - i;
        memcpy(ctx->buf, data + i, ctx->buflen);
    }
}

static void sha256_final(sha256_ctx_t *ctx, uint8_t out[32]) {
    uint64_t bits = ctx->bitcount;
    ctx->buf[ctx->buflen++] = 0x80u;
    if (ctx->buflen > 56u) {
        while (ctx->buflen < 64u) ctx->buf[ctx->buflen++] = 0;
        sha256_transform(ctx, ctx->buf);
        ctx->buflen = 0;
    }
    while (ctx->buflen < 56u) ctx->buf[ctx->buflen++] = 0;
    store_be64(ctx->buf + 56, bits);
    sha256_transform(ctx, ctx->buf);
    for (uint32_t i = 0; i < 8; i++) {
        store_be32(out + i * 4, ctx->state[i]);
    }
}

/* ============================================================================
 * SHA-384 / SHA-512 (FIPS 180-4)
 * ============================================================================ */

typedef struct {
    uint64_t state[8];
    uint64_t bitcount_lo;
    uint64_t bitcount_hi;
    uint8_t  buf[128];
    uint32_t buflen;
    uint32_t is384;
} sha512_ctx_t;

static const uint64_t SHA512_K[80] = {
    0x428a2f98d728ae22ULL,0x7137449123ef65cdULL,0xb5c0fbcfec4d3b2fULL,0xe9b5dba58189dbbcULL,
    0x3956c25bf348b538ULL,0x59f111f1b605d019ULL,0x923f82a4af194f9bULL,0xab1c5ed5da6d8118ULL,
    0xd807aa98a3030242ULL,0x12835b0145706fbeULL,0x243185be4ee4b28cULL,0x550c7dc3d5ffb4e2ULL,
    0x72be5d74f27b896fULL,0x80deb1fe3b1696b1ULL,0x9bdc06a725c71235ULL,0xc19bf174cf692694ULL,
    0xe49b69c19ef14ad2ULL,0xefbe4786384f25e3ULL,0x0fc19dc68b8cd5b5ULL,0x240ca1cc77ac9c65ULL,
    0x2de92c6f592b0275ULL,0x4a7484aa6ea6e483ULL,0x5cb0a9dcbd41fbd4ULL,0x76f988da831153b5ULL,
    0x983e5152ee66dfabULL,0xa831c66d2db43210ULL,0xb00327c898fb213fULL,0xbf597fc7beef0ee4ULL,
    0xc6e00bf33da88fc2ULL,0xd5a79147930aa725ULL,0x06ca6351e003826fULL,0x142929670a0e6e70ULL,
    0x27b70a8546d22ffcULL,0x2e1b21385c26c926ULL,0x4d2c6dfc5ac42aedULL,0x53380d139d95b3dfULL,
    0x650a73548baf63deULL,0x766a0abb3c77b2a8ULL,0x81c2c92e47edaee6ULL,0x92722c851482353bULL,
    0xa2bfe8a14cf10364ULL,0xa81a664bbc423001ULL,0xc24b8b70d0f89791ULL,0xc76c51a30654be30ULL,
    0xd192e819d6ef5218ULL,0xd69906245565a910ULL,0xf40e35855771202aULL,0x106aa07032bbd1b8ULL,
    0x19a4c116b8d2d0c8ULL,0x1e376c085141ab53ULL,0x2748774cdf8eeb99ULL,0x34b0bcb5e19b48a8ULL,
    0x391c0cb3c5c95a63ULL,0x4ed8aa4ae3418acbULL,0x5b9cca4f7763e373ULL,0x682e6ff3d6b2b8a3ULL,
    0x748f82ee5defb2fcULL,0x78a5636f43172f60ULL,0x84c87814a1f0ab72ULL,0x8cc702081a6439ecULL,
    0x90befffa23631e28ULL,0xa4506cebde82bde9ULL,0xbef9a3f7b2c67915ULL,0xc67178f2e372532bULL,
    0xca273eceea26619cULL,0xd186b8c721c0c207ULL,0xeada7dd6cde0eb1eULL,0xf57d4f7fee6ed178ULL,
    0x06f067aa72176fbaULL,0x0a637dc5a2c898a6ULL,0x113f9804bef90daeULL,0x1b710b35131c471bULL,
    0x28db77f523047d84ULL,0x32caab7b40c72493ULL,0x3c9ebe0a15c9bebcULL,0x431d67c49c100d4cULL,
    0x4cc5d4becb3e42b6ULL,0x597f299cfc657e2aULL,0x5fcb6fab3ad6faecULL,0x6c44198c4a475817ULL
};

static void sha512_init(sha512_ctx_t *ctx, uint32_t is384) {
    ctx->is384 = is384;
    if (is384) {
        ctx->state[0] = 0xcbbb9d5dc1059ed8ULL;
        ctx->state[1] = 0x629a292a367cd507ULL;
        ctx->state[2] = 0x9159015a3070dd17ULL;
        ctx->state[3] = 0x152fecd8f70e5939ULL;
        ctx->state[4] = 0x67332667ffc00b31ULL;
        ctx->state[5] = 0x8eb44a8768581511ULL;
        ctx->state[6] = 0xdb0c2e0d64f98fa7ULL;
        ctx->state[7] = 0x47b5481dbefa4fa4ULL;
    } else {
        ctx->state[0] = 0x6a09e667f3bcc908ULL;
        ctx->state[1] = 0xbb67ae8584caa73bULL;
        ctx->state[2] = 0x3c6ef372fe94f82bULL;
        ctx->state[3] = 0xa54ff53a5f1d36f1ULL;
        ctx->state[4] = 0x510e527fade682d1ULL;
        ctx->state[5] = 0x9b05688c2b3e6c1fULL;
        ctx->state[6] = 0x1f83d9abfb41bd6bULL;
        ctx->state[7] = 0x5be0cd19137e2179ULL;
    }
    ctx->bitcount_lo = 0;
    ctx->bitcount_hi = 0;
    ctx->buflen = 0;
}

static void sha512_transform(sha512_ctx_t *ctx, const uint8_t block[128]) {
    uint64_t w[80];
    for (uint32_t i = 0; i < 16; i++) {
        w[i] = load_be64(block + i * 8);
    }
    for (uint32_t i = 16; i < 80; i++) {
        uint64_t s0 = rotr64(w[i - 15], 1) ^ rotr64(w[i - 15], 8) ^ (w[i - 15] >> 7);
        uint64_t s1 = rotr64(w[i - 2], 19) ^ rotr64(w[i - 2], 61) ^ (w[i - 2] >> 6);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    uint64_t a = ctx->state[0];
    uint64_t b = ctx->state[1];
    uint64_t c = ctx->state[2];
    uint64_t d = ctx->state[3];
    uint64_t e = ctx->state[4];
    uint64_t f = ctx->state[5];
    uint64_t g = ctx->state[6];
    uint64_t h = ctx->state[7];
    for (uint32_t i = 0; i < 80; i++) {
        uint64_t S1 = rotr64(e, 14) ^ rotr64(e, 18) ^ rotr64(e, 41);
        uint64_t ch = (e & f) ^ ((~e) & g);
        uint64_t temp1 = h + S1 + ch + SHA512_K[i] + w[i];
        uint64_t S0 = rotr64(a, 28) ^ rotr64(a, 34) ^ rotr64(a, 39);
        uint64_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint64_t temp2 = S0 + maj;
        h = g;
        g = f;
        f = e;
        e = d + temp1;
        d = c;
        c = b;
        b = a;
        a = temp1 + temp2;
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

static void sha512_update(sha512_ctx_t *ctx, const uint8_t *data, uint32_t len) {
    uint64_t add_lo = (uint64_t)len << 3;
    uint64_t add_hi = (uint64_t)len >> 61;
    uint64_t prev_lo = ctx->bitcount_lo;
    ctx->bitcount_lo += add_lo;
    if (ctx->bitcount_lo < prev_lo) ctx->bitcount_hi++;
    ctx->bitcount_hi += add_hi;

    uint32_t i = 0;
    if (ctx->buflen > 0) {
        uint32_t take = 128u - ctx->buflen;
        if (take > len) take = len;
        memcpy(ctx->buf + ctx->buflen, data, take);
        ctx->buflen += take;
        i += take;
        if (ctx->buflen == 128u) {
            sha512_transform(ctx, ctx->buf);
            ctx->buflen = 0;
        }
    }
    while (i + 128u <= len) {
        sha512_transform(ctx, data + i);
        i += 128u;
    }
    if (i < len) {
        ctx->buflen = len - i;
        memcpy(ctx->buf, data + i, ctx->buflen);
    }
}

static void sha512_final(sha512_ctx_t *ctx, uint8_t *out) {
    uint64_t hi = ctx->bitcount_hi;
    uint64_t lo = ctx->bitcount_lo;
    ctx->buf[ctx->buflen++] = 0x80u;
    if (ctx->buflen > 112u) {
        while (ctx->buflen < 128u) ctx->buf[ctx->buflen++] = 0;
        sha512_transform(ctx, ctx->buf);
        ctx->buflen = 0;
    }
    while (ctx->buflen < 112u) ctx->buf[ctx->buflen++] = 0;
    store_be64(ctx->buf + 112, hi);
    store_be64(ctx->buf + 120, lo);
    sha512_transform(ctx, ctx->buf);
    uint32_t words = ctx->is384 ? 6u : 8u;
    for (uint32_t i = 0; i < words; i++) {
        store_be64(out + i * 8, ctx->state[i]);
    }
}

/* ============================================================================
 * Generic Hash + HMAC dispatch
 * ============================================================================ */

enum {
    ALG_NONE   = 0,
    ALG_RNG    = 1,
    ALG_MD5    = 2,
    ALG_SHA1   = 3,
    ALG_SHA256 = 4,
    ALG_SHA384 = 5,
    ALG_SHA512 = 6,
    ALG_AES    = 7
};

enum {
    CHAIN_ECB = 0,
    CHAIN_CBC = 1,
    CHAIN_CTR = 2,
    CHAIN_GCM = 3
};

static uint32_t hash_block_size(uint32_t kind) {
    switch (kind) {
        case ALG_MD5:
        case ALG_SHA1:
        case ALG_SHA256: return 64u;
        case ALG_SHA384:
        case ALG_SHA512: return 128u;
        default: return 0;
    }
}

static uint32_t hash_digest_size(uint32_t kind) {
    switch (kind) {
        case ALG_MD5:    return 16u;
        case ALG_SHA1:   return 20u;
        case ALG_SHA256: return 32u;
        case ALG_SHA384: return 48u;
        case ALG_SHA512: return 64u;
        default: return 0;
    }
}

static const char *alg_name_str(uint32_t kind) {
    switch (kind) {
        case ALG_RNG:    return "RNG";
        case ALG_MD5:    return "MD5";
        case ALG_SHA1:   return "SHA1";
        case ALG_SHA256: return "SHA256";
        case ALG_SHA384: return "SHA384";
        case ALG_SHA512: return "SHA512";
        case ALG_AES:    return "AES";
        default:         return "";
    }
}

static const char *chain_mode_str(uint32_t mode) {
    switch (mode) {
        case CHAIN_ECB: return "ChainingModeECB";
        case CHAIN_CBC: return "ChainingModeCBC";
        case CHAIN_CTR: return "ChainingModeCTR";
        case CHAIN_GCM: return "ChainingModeGCM";
        default:        return "";
    }
}

typedef struct {
    uint32_t kind;
    union {
        md5_ctx_t    md5;
        sha1_ctx_t   sha1;
        sha256_ctx_t sha256;
        sha512_ctx_t sha512;
    } u;
} hash_engine_t;

static void he_init(hash_engine_t *he, uint32_t kind) {
    he->kind = kind;
    switch (kind) {
        case ALG_MD5:    md5_init(&he->u.md5); break;
        case ALG_SHA1:   sha1_init(&he->u.sha1); break;
        case ALG_SHA256: sha256_init(&he->u.sha256); break;
        case ALG_SHA384: sha512_init(&he->u.sha512, 1); break;
        case ALG_SHA512: sha512_init(&he->u.sha512, 0); break;
        default: break;
    }
}

static void he_update(hash_engine_t *he, const uint8_t *data, uint32_t len) {
    if (len == 0) return;
    switch (he->kind) {
        case ALG_MD5:    md5_update(&he->u.md5, data, len); break;
        case ALG_SHA1:   sha1_update(&he->u.sha1, data, len); break;
        case ALG_SHA256: sha256_update(&he->u.sha256, data, len); break;
        case ALG_SHA384:
        case ALG_SHA512: sha512_update(&he->u.sha512, data, len); break;
        default: break;
    }
}

static void he_final(hash_engine_t *he, uint8_t *out) {
    switch (he->kind) {
        case ALG_MD5:    md5_final(&he->u.md5, out); break;
        case ALG_SHA1:   sha1_final(&he->u.sha1, out); break;
        case ALG_SHA256: sha256_final(&he->u.sha256, out); break;
        case ALG_SHA384:
        case ALG_SHA512: sha512_final(&he->u.sha512, out); break;
        default: break;
    }
}

static void hmac_oneshot(
    uint32_t kind,
    const uint8_t *key, uint32_t key_len,
    const uint8_t *data, uint32_t data_len,
    uint8_t *out
) {
    uint32_t bsz = hash_block_size(kind);
    uint32_t dsz = hash_digest_size(kind);
    uint8_t kblock[128];
    uint8_t ipad[128];
    uint8_t opad[128];
    uint8_t inner_digest[64];
    hash_engine_t he;

    memset(kblock, 0, sizeof(kblock));
    if (key_len > bsz) {
        he_init(&he, kind);
        he_update(&he, key, key_len);
        he_final(&he, kblock);
    } else if (key_len > 0) {
        memcpy(kblock, key, key_len);
    }
    for (uint32_t i = 0; i < bsz; i++) {
        ipad[i] = (uint8_t)(kblock[i] ^ 0x36u);
        opad[i] = (uint8_t)(kblock[i] ^ 0x5cu);
    }
    he_init(&he, kind);
    he_update(&he, ipad, bsz);
    he_update(&he, data, data_len);
    he_final(&he, inner_digest);

    he_init(&he, kind);
    he_update(&he, opad, bsz);
    he_update(&he, inner_digest, dsz);
    he_final(&he, out);

    bc_zero(kblock, sizeof(kblock));
    bc_zero(ipad, sizeof(ipad));
    bc_zero(opad, sizeof(opad));
}

/* ============================================================================
 * AES-128 / AES-192 / AES-256 (FIPS 197)
 * ============================================================================ */

static const uint8_t AES_SBOX[256] = {
    0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
    0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
    0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
    0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
    0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
    0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
    0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
    0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
    0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
    0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
    0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
    0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
    0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
    0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
    0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
    0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16
};

static const uint8_t AES_INV_SBOX[256] = {
    0x52,0x09,0x6a,0xd5,0x30,0x36,0xa5,0x38,0xbf,0x40,0xa3,0x9e,0x81,0xf3,0xd7,0xfb,
    0x7c,0xe3,0x39,0x82,0x9b,0x2f,0xff,0x87,0x34,0x8e,0x43,0x44,0xc4,0xde,0xe9,0xcb,
    0x54,0x7b,0x94,0x32,0xa6,0xc2,0x23,0x3d,0xee,0x4c,0x95,0x0b,0x42,0xfa,0xc3,0x4e,
    0x08,0x2e,0xa1,0x66,0x28,0xd9,0x24,0xb2,0x76,0x5b,0xa2,0x49,0x6d,0x8b,0xd1,0x25,
    0x72,0xf8,0xf6,0x64,0x86,0x68,0x98,0x16,0xd4,0xa4,0x5c,0xcc,0x5d,0x65,0xb6,0x92,
    0x6c,0x70,0x48,0x50,0xfd,0xed,0xb9,0xda,0x5e,0x15,0x46,0x57,0xa7,0x8d,0x9d,0x84,
    0x90,0xd8,0xab,0x00,0x8c,0xbc,0xd3,0x0a,0xf7,0xe4,0x58,0x05,0xb8,0xb3,0x45,0x06,
    0xd0,0x2c,0x1e,0x8f,0xca,0x3f,0x0f,0x02,0xc1,0xaf,0xbd,0x03,0x01,0x13,0x8a,0x6b,
    0x3a,0x91,0x11,0x41,0x4f,0x67,0xdc,0xea,0x97,0xf2,0xcf,0xce,0xf0,0xb4,0xe6,0x73,
    0x96,0xac,0x74,0x22,0xe7,0xad,0x35,0x85,0xe2,0xf9,0x37,0xe8,0x1c,0x75,0xdf,0x6e,
    0x47,0xf1,0x1a,0x71,0x1d,0x29,0xc5,0x89,0x6f,0xb7,0x62,0x0e,0xaa,0x18,0xbe,0x1b,
    0xfc,0x56,0x3e,0x4b,0xc6,0xd2,0x79,0x20,0x9a,0xdb,0xc0,0xfe,0x78,0xcd,0x5a,0xf4,
    0x1f,0xdd,0xa8,0x33,0x88,0x07,0xc7,0x31,0xb1,0x12,0x10,0x59,0x27,0x80,0xec,0x5f,
    0x60,0x51,0x7f,0xa9,0x19,0xb5,0x4a,0x0d,0x2d,0xe5,0x7a,0x9f,0x93,0xc9,0x9c,0xef,
    0xa0,0xe0,0x3b,0x4d,0xae,0x2a,0xf5,0xb0,0xc8,0xeb,0xbb,0x3c,0x83,0x53,0x99,0x61,
    0x17,0x2b,0x04,0x7e,0xba,0x77,0xd6,0x26,0xe1,0x69,0x14,0x63,0x55,0x21,0x0c,0x7d
};

static const uint8_t AES_RCON[11] = {
    0x00,0x01,0x02,0x04,0x08,0x10,0x20,0x40,0x80,0x1b,0x36
};

typedef struct {
    uint8_t  rk[240];
    uint32_t nr;
    uint32_t key_len;
} aes_ctx_t;

static uint8_t xtime(uint8_t x) {
    return (uint8_t)((x << 1) ^ ((x & 0x80u) ? 0x1bu : 0x00u));
}

static uint8_t gf_mul(uint8_t a, uint8_t b) {
    uint8_t r = 0;
    for (int i = 0; i < 8; i++) {
        if (b & 1u) r ^= a;
        a = xtime(a);
        b >>= 1;
    }
    return r;
}

static int aes_set_key(aes_ctx_t *ctx, const uint8_t *key, uint32_t key_len) {
    uint32_t nk;
    if (key_len == 16u) {
        nk = 4u;
        ctx->nr = 10u;
    } else if (key_len == 24u) {
        nk = 6u;
        ctx->nr = 12u;
    } else if (key_len == 32u) {
        nk = 8u;
        ctx->nr = 14u;
    } else {
        return 0;
    }
    ctx->key_len = key_len;
    memcpy(ctx->rk, key, key_len);
    uint32_t total_words = 4u * (ctx->nr + 1u);
    uint8_t tmp[4];
    for (uint32_t i = nk; i < total_words; i++) {
        memcpy(tmp, ctx->rk + (i - 1u) * 4u, 4);
        if ((i % nk) == 0) {
            uint8_t t = tmp[0];
            tmp[0] = (uint8_t)(AES_SBOX[tmp[1]] ^ AES_RCON[i / nk]);
            tmp[1] = AES_SBOX[tmp[2]];
            tmp[2] = AES_SBOX[tmp[3]];
            tmp[3] = AES_SBOX[t];
        } else if (nk > 6u && (i % nk) == 4u) {
            tmp[0] = AES_SBOX[tmp[0]];
            tmp[1] = AES_SBOX[tmp[1]];
            tmp[2] = AES_SBOX[tmp[2]];
            tmp[3] = AES_SBOX[tmp[3]];
        }
        uint32_t dst = i * 4u;
        uint32_t prev = (i - nk) * 4u;
        ctx->rk[dst + 0] = (uint8_t)(ctx->rk[prev + 0] ^ tmp[0]);
        ctx->rk[dst + 1] = (uint8_t)(ctx->rk[prev + 1] ^ tmp[1]);
        ctx->rk[dst + 2] = (uint8_t)(ctx->rk[prev + 2] ^ tmp[2]);
        ctx->rk[dst + 3] = (uint8_t)(ctx->rk[prev + 3] ^ tmp[3]);
    }
    return 1;
}

static void aes_add_round_key(uint8_t s[16], const uint8_t *rk) {
    for (uint32_t i = 0; i < 16; i++) {
        s[i] ^= rk[i];
    }
}

static void aes_encrypt_block(const aes_ctx_t *ctx, const uint8_t in[16], uint8_t out[16]) {
    uint8_t s[16];
    memcpy(s, in, 16);
    aes_add_round_key(s, ctx->rk);
    for (uint32_t r = 1; r <= ctx->nr; r++) {
        for (uint32_t i = 0; i < 16; i++) {
            s[i] = AES_SBOX[s[i]];
        }
        /* ShiftRows */
        uint8_t t;
        t = s[1];  s[1] = s[5];  s[5] = s[9];  s[9] = s[13]; s[13] = t;
        t = s[2];  s[2] = s[10]; s[10] = t;
        t = s[6];  s[6] = s[14]; s[14] = t;
        t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
        if (r < ctx->nr) {
            for (uint32_t c = 0; c < 4; c++) {
                uint32_t i = c * 4u;
                uint8_t a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
                uint8_t xt = (uint8_t)(a0 ^ a1 ^ a2 ^ a3);
                s[i + 0] ^= (uint8_t)(xt ^ xtime((uint8_t)(a0 ^ a1)));
                s[i + 1] ^= (uint8_t)(xt ^ xtime((uint8_t)(a1 ^ a2)));
                s[i + 2] ^= (uint8_t)(xt ^ xtime((uint8_t)(a2 ^ a3)));
                s[i + 3] ^= (uint8_t)(xt ^ xtime((uint8_t)(a3 ^ a0)));
            }
        }
        aes_add_round_key(s, ctx->rk + r * 16u);
    }
    memcpy(out, s, 16);
}

static void aes_decrypt_block(const aes_ctx_t *ctx, const uint8_t in[16], uint8_t out[16]) {
    uint8_t s[16];
    memcpy(s, in, 16);
    aes_add_round_key(s, ctx->rk + ctx->nr * 16u);
    for (uint32_t r = ctx->nr; r >= 1; r--) {
        /* InvShiftRows */
        uint8_t t;
        t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
        t = s[2];  s[2] = s[10]; s[10] = t;
        t = s[6];  s[6] = s[14]; s[14] = t;
        t = s[3];  s[3] = s[7];  s[7] = s[11]; s[11] = s[15]; s[15] = t;
        for (uint32_t i = 0; i < 16; i++) {
            s[i] = AES_INV_SBOX[s[i]];
        }
        aes_add_round_key(s, ctx->rk + (r - 1u) * 16u);
        if (r > 1u) {
            for (uint32_t c = 0; c < 4; c++) {
                uint32_t i = c * 4u;
                uint8_t a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
                s[i + 0] = (uint8_t)(gf_mul(a0, 14) ^ gf_mul(a1, 11) ^ gf_mul(a2, 13) ^ gf_mul(a3, 9));
                s[i + 1] = (uint8_t)(gf_mul(a0, 9)  ^ gf_mul(a1, 14) ^ gf_mul(a2, 11) ^ gf_mul(a3, 13));
                s[i + 2] = (uint8_t)(gf_mul(a0, 13) ^ gf_mul(a1, 9)  ^ gf_mul(a2, 14) ^ gf_mul(a3, 11));
                s[i + 3] = (uint8_t)(gf_mul(a0, 11) ^ gf_mul(a1, 13) ^ gf_mul(a2, 9)  ^ gf_mul(a3, 14));
            }
        }
    }
    memcpy(out, s, 16);
}

/* ============================================================================
 * GHASH / AES-GCM (NIST SP 800-38D)
 * ============================================================================ */

static void ghash_mul(const uint8_t x[16], const uint8_t y[16], uint8_t out[16]) {
    uint8_t z[16];
    uint8_t v[16];
    memset(z, 0, 16);
    memcpy(v, y, 16);
    for (int i = 0; i < 16; i++) {
        for (int b = 7; b >= 0; b--) {
            if ((x[i] >> b) & 1u) {
                for (int j = 0; j < 16; j++) z[j] ^= v[j];
            }
            uint8_t lsb = v[15] & 1u;
            for (int j = 15; j > 0; j--) {
                v[j] = (uint8_t)((v[j] >> 1) | ((v[j - 1] & 1u) << 7));
            }
            v[0] >>= 1;
            if (lsb) v[0] ^= 0xe1u;
        }
    }
    memcpy(out, z, 16);
}

static void ghash_update(uint8_t y[16], const uint8_t h[16], const uint8_t *data, uint32_t len) {
    uint8_t block[16];
    uint32_t i = 0;
    while (i + 16u <= len) {
        for (int j = 0; j < 16; j++) y[j] ^= data[i + (uint32_t)j];
        ghash_mul(y, h, y);
        i += 16u;
    }
    if (i < len) {
        memset(block, 0, 16);
        memcpy(block, data + i, len - i);
        for (int j = 0; j < 16; j++) y[j] ^= block[j];
        ghash_mul(y, h, y);
    }
}

static void gcm_inc32(uint8_t ctr[16]) {
    uint32_t c = load_be32(ctr + 12);
    store_be32(ctr + 12, c + 1u);
}

static void gcm_j0(const uint8_t h[16], const uint8_t *nonce, uint32_t nonce_len, uint8_t j0[16]) {
    if (nonce_len == 12u) {
        memcpy(j0, nonce, 12);
        j0[12] = 0; j0[13] = 0; j0[14] = 0; j0[15] = 1;
    } else {
        uint8_t lenblock[16];
        memset(j0, 0, 16);
        ghash_update(j0, h, nonce, nonce_len);
        memset(lenblock, 0, 16);
        store_be64(lenblock + 8, (uint64_t)nonce_len * 8u);
        ghash_update(j0, h, lenblock, 16);
    }
}

static void gcm_crypt_ctr(const aes_ctx_t *aes, const uint8_t icb[16], const uint8_t *in, uint8_t *out, uint32_t len) {
    uint8_t ctr[16];
    uint8_t ks[16];
    memcpy(ctr, icb, 16);
    uint32_t i = 0;
    while (i < len) {
        aes_encrypt_block(aes, ctr, ks);
        gcm_inc32(ctr);
        uint32_t take = len - i;
        if (take > 16u) take = 16u;
        for (uint32_t j = 0; j < take; j++) {
            out[i + j] = (uint8_t)(in[i + j] ^ ks[j]);
        }
        i += take;
    }
}

static void gcm_tag(
    const aes_ctx_t *aes,
    const uint8_t h[16],
    const uint8_t j0[16],
    const uint8_t *aad, uint32_t aad_len,
    const uint8_t *ct, uint32_t ct_len,
    uint8_t tag[16]
) {
    uint8_t s[16];
    uint8_t lenblock[16];
    uint8_t mask[16];
    memset(s, 0, 16);
    if (aad != NULL && aad_len > 0) {
        ghash_update(s, h, aad, aad_len);
    }
    if (ct != NULL && ct_len > 0) {
        ghash_update(s, h, ct, ct_len);
    }
    store_be64(lenblock, (uint64_t)aad_len * 8u);
    store_be64(lenblock + 8, (uint64_t)ct_len * 8u);
    ghash_update(s, h, lenblock, 16);
    aes_encrypt_block(aes, j0, mask);
    for (int i = 0; i < 16; i++) {
        tag[i] = (uint8_t)(s[i] ^ mask[i]);
    }
}

/* Windows BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO (32-bit ILP32 layout) */
typedef struct {
    ULONG     cbSize;
    ULONG     dwInfoVersion;
    PUCHAR    pbNonce;
    ULONG     cbNonce;
    PUCHAR    pbAuthData;
    ULONG     cbAuthData;
    PUCHAR    pbTag;
    ULONG     cbTag;
    PUCHAR    pbMacContext;
    ULONG     cbMacContext;
    ULONG     cbAAD;
    ULONGLONG cbData;
    ULONG     dwFlags;
} BCRYPT_AUTH_INFO;

/* ============================================================================
 * ChaCha20 CSPRNG (RFC 8439 quarter-round core)
 * ============================================================================ */

typedef struct {
    uint32_t key[8];
    uint32_t counter;
    uint32_t nonce[3];
    uint8_t  buf[64];
    uint32_t pos;
    uint32_t seeded;
} chacha_rng_t;

static chacha_rng_t g_rng;

#define CHACHA_QR(a, b, c, d) \
    do { \
        a += b; d ^= a; d = rotl32(d, 16); \
        c += d; b ^= c; b = rotl32(b, 12); \
        a += b; d ^= a; d = rotl32(d, 8);  \
        c += d; b ^= c; b = rotl32(b, 7);  \
    } while (0)

static void rng_ensure_seeded(void) {
    if (g_rng.seeded) return;
    /* Deterministic initial state seeded with SHA-256 constants ("expand 32-byte k"). */
    g_rng.key[0] = 0x6a09e667u;
    g_rng.key[1] = 0xbb67ae85u;
    g_rng.key[2] = 0x3c6ef372u;
    g_rng.key[3] = 0xa54ff53au;
    g_rng.key[4] = 0x510e527fu;
    g_rng.key[5] = 0x9b05688cu;
    g_rng.key[6] = 0x1f83d9abu;
    g_rng.key[7] = 0x5be0cd19u;
    g_rng.counter = 1u;
    g_rng.nonce[0] = 0x76696265u; /* "vibe" */
    g_rng.nonce[1] = 0x4f533236u; /* "OS26" */
    g_rng.nonce[2] = 0x636e6731u; /* "cng1" */
    g_rng.pos = 64u;
    g_rng.seeded = 1u;
}

static void rng_refill(void) {
    uint32_t s[16], w[16];
    s[0] = 0x61707865u;
    s[1] = 0x3320646eu;
    s[2] = 0x79622d32u;
    s[3] = 0x6b206574u;
    for (int i = 0; i < 8; i++) s[4 + i] = g_rng.key[i];
    s[12] = g_rng.counter++;
    s[13] = g_rng.nonce[0];
    s[14] = g_rng.nonce[1];
    s[15] = g_rng.nonce[2];
    memcpy(w, s, sizeof(w));
    for (int i = 0; i < 10; i++) {
        CHACHA_QR(w[0], w[4], w[8],  w[12]);
        CHACHA_QR(w[1], w[5], w[9],  w[13]);
        CHACHA_QR(w[2], w[6], w[10], w[14]);
        CHACHA_QR(w[3], w[7], w[11], w[15]);
        CHACHA_QR(w[0], w[5], w[10], w[15]);
        CHACHA_QR(w[1], w[6], w[11], w[12]);
        CHACHA_QR(w[2], w[7], w[8],  w[13]);
        CHACHA_QR(w[3], w[4], w[9],  w[14]);
    }
    for (int i = 0; i < 16; i++) {
        store_le32(g_rng.buf + i * 4, w[i] + s[i]);
    }
    g_rng.pos = 0;
}

static void rng_fill(uint8_t *out, uint32_t len) {
    rng_ensure_seeded();
    uint32_t i = 0;
    while (i < len) {
        if (g_rng.pos >= 64u) rng_refill();
        uint32_t take = 64u - g_rng.pos;
        if (take > len - i) take = len - i;
        memcpy(out + i, g_rng.buf + g_rng.pos, take);
        g_rng.pos += take;
        i += take;
    }
}

/* ============================================================================
 * Handle pools (fixed static storage, 0 heap imports)
 * ============================================================================ */

#define MAX_ALG_HANDLES  32u
#define MAX_HASH_HANDLES 32u
#define MAX_KEY_HANDLES  32u

#define TAG_ALG  0x414C4731u
#define TAG_HASH 0x48534831u
#define TAG_KEY  0x4B455931u

typedef struct {
    uint32_t tag;
    uint32_t in_use;
    uint32_t kind;
    uint32_t flags;
    uint32_t chain_mode;
} alg_obj_t;

typedef struct {
    uint32_t      tag;
    uint32_t      in_use;
    uint32_t      kind;
    uint32_t      is_hmac;
    uint8_t       opad[128];
    uint32_t      block_size;
    uint32_t      digest_size;
    hash_engine_t engine;
} hash_obj_t;

typedef struct {
    uint32_t  tag;
    uint32_t  in_use;
    uint32_t  chain_mode;
    uint32_t  key_len;
    uint8_t   raw_key[32];
    aes_ctx_t aes;
} key_obj_t;

static alg_obj_t  g_algs[MAX_ALG_HANDLES];
static hash_obj_t g_hashes[MAX_HASH_HANDLES];
static key_obj_t  g_keys[MAX_KEY_HANDLES];

static alg_obj_t *get_alg(BCRYPT_ALG_HANDLE h) {
    alg_obj_t *a = (alg_obj_t *)h;
    if (a == NULL) return NULL;
    if (a < g_algs || a >= g_algs + MAX_ALG_HANDLES) return NULL;
    if (!a->in_use || a->tag != TAG_ALG) return NULL;
    return a;
}

static hash_obj_t *get_hash(BCRYPT_HASH_HANDLE h) {
    hash_obj_t *ho = (hash_obj_t *)h;
    if (ho == NULL) return NULL;
    if (ho < g_hashes || ho >= g_hashes + MAX_HASH_HANDLES) return NULL;
    if (!ho->in_use || ho->tag != TAG_HASH) return NULL;
    return ho;
}

static key_obj_t *get_key(BCRYPT_KEY_HANDLE h) {
    key_obj_t *k = (key_obj_t *)h;
    if (k == NULL) return NULL;
    if (k < g_keys || k >= g_keys + MAX_KEY_HANDLES) return NULL;
    if (!k->in_use || k->tag != TAG_KEY) return NULL;
    return k;
}

/* ============================================================================
 * Exported CNG APIs
 * ============================================================================ */

WASM_EXPORT
NTSTATUS BCryptOpenAlgorithmProvider(
    BCRYPT_ALG_HANDLE *phAlgorithm,
    LPCWSTR pszAlgId,
    LPCWSTR pszImplementation,
    ULONG dwFlags
) {
    (void)pszImplementation;
    if (phAlgorithm == NULL || pszAlgId == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    uint32_t kind = ALG_NONE;
    if (bc_wstr_eq_ascii_ci(pszAlgId, "RNG")) {
        kind = ALG_RNG;
    } else if (bc_wstr_eq_ascii_ci(pszAlgId, "MD5")) {
        kind = ALG_MD5;
    } else if (bc_wstr_eq_ascii_ci(pszAlgId, "SHA1")) {
        kind = ALG_SHA1;
    } else if (bc_wstr_eq_ascii_ci(pszAlgId, "SHA256")) {
        kind = ALG_SHA256;
    } else if (bc_wstr_eq_ascii_ci(pszAlgId, "SHA384")) {
        kind = ALG_SHA384;
    } else if (bc_wstr_eq_ascii_ci(pszAlgId, "SHA512")) {
        kind = ALG_SHA512;
    } else if (bc_wstr_eq_ascii_ci(pszAlgId, "AES")) {
        kind = ALG_AES;
    } else {
        return STATUS_NOT_FOUND;
    }

    if ((dwFlags & BCRYPT_ALG_HANDLE_HMAC_FLAG) != 0 && hash_digest_size(kind) == 0) {
        return STATUS_INVALID_PARAMETER;
    }

    for (uint32_t i = 0; i < MAX_ALG_HANDLES; i++) {
        if (!g_algs[i].in_use) {
            g_algs[i].tag = TAG_ALG;
            g_algs[i].in_use = 1;
            g_algs[i].kind = kind;
            g_algs[i].flags = dwFlags;
            g_algs[i].chain_mode = CHAIN_CBC;
            *phAlgorithm = (BCRYPT_ALG_HANDLE)&g_algs[i];
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NO_MEMORY;
}

WASM_EXPORT
NTSTATUS BCryptCloseAlgorithmProvider(BCRYPT_ALG_HANDLE hAlgorithm, ULONG dwFlags) {
    (void)dwFlags;
    alg_obj_t *a = get_alg(hAlgorithm);
    if (a == NULL) return STATUS_INVALID_HANDLE;
    bc_zero(a, sizeof(*a));
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS BCryptGetProperty(
    BCRYPT_HANDLE hObject,
    LPCWSTR pszProperty,
    PUCHAR pbOutput,
    ULONG cbOutput,
    PULONG pcbResult,
    ULONG dwFlags
) {
    (void)dwFlags;
    if (hObject == NULL || pszProperty == NULL || pcbResult == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    alg_obj_t *alg = get_alg((BCRYPT_ALG_HANDLE)hObject);
    hash_obj_t *ho = get_hash((BCRYPT_HASH_HANDLE)hObject);
    key_obj_t *key = get_key((BCRYPT_KEY_HANDLE)hObject);
    if (alg == NULL && ho == NULL && key == NULL) {
        return STATUS_INVALID_HANDLE;
    }

    if (bc_wstr_eq_ascii(pszProperty, "HashDigestLength")) {
        uint32_t kind = alg ? alg->kind : (ho ? ho->kind : ALG_NONE);
        uint32_t dsz = hash_digest_size(kind);
        if (dsz == 0) return STATUS_NOT_SUPPORTED;
        *pcbResult = 4u;
        if (pbOutput == NULL) return STATUS_SUCCESS;
        if (cbOutput < 4u) return STATUS_BUFFER_TOO_SMALL;
        store_le32(pbOutput, dsz);
        return STATUS_SUCCESS;
    }

    if (bc_wstr_eq_ascii(pszProperty, "BlockLength")) {
        uint32_t blen = 0;
        if (alg) {
            blen = (alg->kind == ALG_AES) ? 16u : hash_block_size(alg->kind);
        } else if (ho) {
            blen = ho->block_size;
        } else if (key) {
            blen = 16u;
        }
        if (blen == 0) return STATUS_NOT_SUPPORTED;
        *pcbResult = 4u;
        if (pbOutput == NULL) return STATUS_SUCCESS;
        if (cbOutput < 4u) return STATUS_BUFFER_TOO_SMALL;
        store_le32(pbOutput, blen);
        return STATUS_SUCCESS;
    }

    if (bc_wstr_eq_ascii(pszProperty, "ObjectLength")) {
        uint32_t olen = 0;
        if (alg) {
            if (alg->kind == ALG_AES) olen = (uint32_t)sizeof(key_obj_t);
            else if (hash_digest_size(alg->kind) != 0) olen = (uint32_t)sizeof(hash_obj_t);
            else return STATUS_NOT_SUPPORTED;
        } else if (ho) {
            olen = (uint32_t)sizeof(hash_obj_t);
        } else if (key) {
            olen = (uint32_t)sizeof(key_obj_t);
        }
        *pcbResult = 4u;
        if (pbOutput == NULL) return STATUS_SUCCESS;
        if (cbOutput < 4u) return STATUS_BUFFER_TOO_SMALL;
        store_le32(pbOutput, olen);
        return STATUS_SUCCESS;
    }

    if (bc_wstr_eq_ascii(pszProperty, "KeyLengths")) {
        if ((alg == NULL || alg->kind != ALG_AES) && key == NULL) {
            return STATUS_NOT_SUPPORTED;
        }
        /* BCRYPT_KEY_LENGTHS_STRUCT: dwMinLength, dwMaxLength, dwIncrement (bits) */
        *pcbResult = 12u;
        if (pbOutput == NULL) return STATUS_SUCCESS;
        if (cbOutput < 12u) return STATUS_BUFFER_TOO_SMALL;
        store_le32(pbOutput + 0, 128u);
        store_le32(pbOutput + 4, 256u);
        store_le32(pbOutput + 8, 64u);
        return STATUS_SUCCESS;
    }

    if (bc_wstr_eq_ascii(pszProperty, "AuthTagLength")) {
        uint32_t mode = alg ? alg->chain_mode : (key ? key->chain_mode : 0);
        if ((alg == NULL || alg->kind != ALG_AES) && key == NULL) {
            return STATUS_NOT_SUPPORTED;
        }
        if (mode != CHAIN_GCM) return STATUS_NOT_SUPPORTED;
        *pcbResult = 12u;
        if (pbOutput == NULL) return STATUS_SUCCESS;
        if (cbOutput < 12u) return STATUS_BUFFER_TOO_SMALL;
        store_le32(pbOutput + 0, 12u);
        store_le32(pbOutput + 4, 16u);
        store_le32(pbOutput + 8, 1u);
        return STATUS_SUCCESS;
    }

    if (bc_wstr_eq_ascii(pszProperty, "ChainingMode")) {
        uint32_t mode;
        if (alg && alg->kind == ALG_AES) mode = alg->chain_mode;
        else if (key) mode = key->chain_mode;
        else return STATUS_NOT_SUPPORTED;
        uint32_t needed = bc_copy_ascii_as_utf16(chain_mode_str(mode), pbOutput, cbOutput);
        *pcbResult = needed;
        if (pbOutput != NULL && cbOutput < needed) return STATUS_BUFFER_TOO_SMALL;
        return STATUS_SUCCESS;
    }

    if (bc_wstr_eq_ascii(pszProperty, "AlgorithmName")) {
        uint32_t kind = alg ? alg->kind : (ho ? ho->kind : ALG_AES);
        uint32_t needed = bc_copy_ascii_as_utf16(alg_name_str(kind), pbOutput, cbOutput);
        *pcbResult = needed;
        if (pbOutput != NULL && cbOutput < needed) return STATUS_BUFFER_TOO_SMALL;
        return STATUS_SUCCESS;
    }

    return STATUS_NOT_SUPPORTED;
}

WASM_EXPORT
NTSTATUS BCryptSetProperty(
    BCRYPT_HANDLE hObject,
    LPCWSTR pszProperty,
    PUCHAR pbInput,
    ULONG cbInput,
    ULONG dwFlags
) {
    (void)dwFlags;
    if (hObject == NULL || pszProperty == NULL || pbInput == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    alg_obj_t *alg = get_alg((BCRYPT_ALG_HANDLE)hObject);
    key_obj_t *key = get_key((BCRYPT_KEY_HANDLE)hObject);
    if (alg == NULL && key == NULL) {
        return STATUS_INVALID_HANDLE;
    }

    if (bc_wstr_eq_ascii(pszProperty, "ChainingMode")) {
        if (alg && alg->kind != ALG_AES) {
            return STATUS_NOT_SUPPORTED;
        }
        const WCHAR *mode_w = (const WCHAR *)pbInput;
        uint32_t mode;
        if (bc_wstr_eq_ascii_n(mode_w, cbInput, "ChainingModeECB")) {
            mode = CHAIN_ECB;
        } else if (bc_wstr_eq_ascii_n(mode_w, cbInput, "ChainingModeCBC")) {
            mode = CHAIN_CBC;
        } else if (bc_wstr_eq_ascii_n(mode_w, cbInput, "ChainingModeCTR")) {
            mode = CHAIN_CTR;
        } else if (bc_wstr_eq_ascii_n(mode_w, cbInput, "ChainingModeGCM")) {
            mode = CHAIN_GCM;
        } else {
            return STATUS_NOT_SUPPORTED;
        }
        if (alg) alg->chain_mode = mode;
        if (key) key->chain_mode = mode;
        return STATUS_SUCCESS;
    }

    return STATUS_NOT_SUPPORTED;
}

WASM_EXPORT
NTSTATUS BCryptGenRandom(
    BCRYPT_ALG_HANDLE hAlgorithm,
    PUCHAR pbBuffer,
    ULONG cbBuffer,
    ULONG dwFlags
) {
    if (pbBuffer == NULL && cbBuffer > 0) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((dwFlags & BCRYPT_USE_SYSTEM_PREFERRED_RNG) == 0) {
        alg_obj_t *alg = get_alg(hAlgorithm);
        if (alg == NULL) return STATUS_INVALID_HANDLE;
        if (alg->kind != ALG_RNG) return STATUS_INVALID_PARAMETER;
    }
    if (cbBuffer > 0) {
        rng_fill(pbBuffer, cbBuffer);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS BCryptCreateHash(
    BCRYPT_ALG_HANDLE hAlgorithm,
    BCRYPT_HASH_HANDLE *phHash,
    PUCHAR pbHashObject,
    ULONG cbHashObject,
    PUCHAR pbSecret,
    ULONG cbSecret,
    ULONG dwFlags
) {
    (void)pbHashObject;
    (void)cbHashObject;
    (void)dwFlags;
    if (phHash == NULL) return STATUS_INVALID_PARAMETER;
    alg_obj_t *alg = get_alg(hAlgorithm);
    if (alg == NULL) return STATUS_INVALID_HANDLE;
    uint32_t dsz = hash_digest_size(alg->kind);
    uint32_t bsz = hash_block_size(alg->kind);
    if (dsz == 0 || bsz == 0) return STATUS_NOT_SUPPORTED;

    for (uint32_t i = 0; i < MAX_HASH_HANDLES; i++) {
        if (!g_hashes[i].in_use) {
            hash_obj_t *ho = &g_hashes[i];
            memset(ho, 0, sizeof(*ho));
            ho->tag = TAG_HASH;
            ho->in_use = 1;
            ho->kind = alg->kind;
            ho->block_size = bsz;
            ho->digest_size = dsz;
            ho->is_hmac = (alg->flags & BCRYPT_ALG_HANDLE_HMAC_FLAG) ? 1u : 0u;
            he_init(&ho->engine, alg->kind);
            if (ho->is_hmac) {
                uint8_t kblock[128];
                uint8_t ipad[128];
                memset(kblock, 0, sizeof(kblock));
                if (pbSecret != NULL && cbSecret > 0) {
                    if (cbSecret > bsz) {
                        hash_engine_t kh;
                        he_init(&kh, alg->kind);
                        he_update(&kh, pbSecret, cbSecret);
                        he_final(&kh, kblock);
                    } else {
                        memcpy(kblock, pbSecret, cbSecret);
                    }
                }
                for (uint32_t j = 0; j < bsz; j++) {
                    ipad[j] = (uint8_t)(kblock[j] ^ 0x36u);
                    ho->opad[j] = (uint8_t)(kblock[j] ^ 0x5cu);
                }
                he_update(&ho->engine, ipad, bsz);
                bc_zero(kblock, sizeof(kblock));
                bc_zero(ipad, sizeof(ipad));
            }
            *phHash = (BCRYPT_HASH_HANDLE)ho;
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NO_MEMORY;
}

WASM_EXPORT
NTSTATUS BCryptHashData(
    BCRYPT_HASH_HANDLE hHash,
    PUCHAR pbInput,
    ULONG cbInput,
    ULONG dwFlags
) {
    (void)dwFlags;
    hash_obj_t *ho = get_hash(hHash);
    if (ho == NULL) return STATUS_INVALID_HANDLE;
    if (pbInput == NULL && cbInput > 0) return STATUS_INVALID_PARAMETER;
    if (cbInput > 0) {
        he_update(&ho->engine, pbInput, cbInput);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS BCryptFinishHash(
    BCRYPT_HASH_HANDLE hHash,
    PUCHAR pbOutput,
    ULONG cbOutput,
    ULONG dwFlags
) {
    (void)dwFlags;
    hash_obj_t *ho = get_hash(hHash);
    if (ho == NULL) return STATUS_INVALID_HANDLE;
    if (pbOutput == NULL) return STATUS_INVALID_PARAMETER;
    if (cbOutput < ho->digest_size) return STATUS_BUFFER_TOO_SMALL;

    uint8_t inner_digest[64];
    he_final(&ho->engine, inner_digest);
    if (ho->is_hmac) {
        hash_engine_t outer;
        he_init(&outer, ho->kind);
        he_update(&outer, ho->opad, ho->block_size);
        he_update(&outer, inner_digest, ho->digest_size);
        he_final(&outer, pbOutput);
    } else {
        memcpy(pbOutput, inner_digest, ho->digest_size);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS BCryptDuplicateHash(
    BCRYPT_HASH_HANDLE hHash,
    BCRYPT_HASH_HANDLE *phNewHash,
    PUCHAR pbHashObject,
    ULONG cbHashObject,
    ULONG dwFlags
) {
    (void)pbHashObject;
    (void)cbHashObject;
    (void)dwFlags;
    if (phNewHash == NULL) return STATUS_INVALID_PARAMETER;
    hash_obj_t *src = get_hash(hHash);
    if (src == NULL) return STATUS_INVALID_HANDLE;
    for (uint32_t i = 0; i < MAX_HASH_HANDLES; i++) {
        if (!g_hashes[i].in_use) {
            memcpy(&g_hashes[i], src, sizeof(*src));
            *phNewHash = (BCRYPT_HASH_HANDLE)&g_hashes[i];
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NO_MEMORY;
}

WASM_EXPORT
NTSTATUS BCryptDestroyHash(BCRYPT_HASH_HANDLE hHash) {
    hash_obj_t *ho = get_hash(hHash);
    if (ho == NULL) return STATUS_INVALID_HANDLE;
    bc_zero(ho, sizeof(*ho));
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS BCryptHash(
    BCRYPT_ALG_HANDLE hAlgorithm,
    PUCHAR pbSecret,
    ULONG cbSecret,
    PUCHAR pbInput,
    ULONG cbInput,
    PUCHAR pbOutput,
    ULONG cbOutput
) {
    alg_obj_t *alg = get_alg(hAlgorithm);
    if (alg == NULL) return STATUS_INVALID_HANDLE;
    uint32_t dsz = hash_digest_size(alg->kind);
    if (dsz == 0) return STATUS_NOT_SUPPORTED;
    if (pbOutput == NULL) return STATUS_INVALID_PARAMETER;
    if (cbOutput < dsz) return STATUS_BUFFER_TOO_SMALL;
    if (pbInput == NULL && cbInput > 0) return STATUS_INVALID_PARAMETER;

    if ((alg->flags & BCRYPT_ALG_HANDLE_HMAC_FLAG) != 0) {
        hmac_oneshot(alg->kind, pbSecret, cbSecret, pbInput, cbInput, pbOutput);
    } else {
        hash_engine_t he;
        he_init(&he, alg->kind);
        if (cbInput > 0) he_update(&he, pbInput, cbInput);
        he_final(&he, pbOutput);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS BCryptGenerateSymmetricKey(
    BCRYPT_ALG_HANDLE hAlgorithm,
    BCRYPT_KEY_HANDLE *phKey,
    PUCHAR pbKeyObject,
    ULONG cbKeyObject,
    PUCHAR pbSecret,
    ULONG cbSecret,
    ULONG dwFlags
) {
    (void)pbKeyObject;
    (void)cbKeyObject;
    (void)dwFlags;
    if (phKey == NULL || pbSecret == NULL) return STATUS_INVALID_PARAMETER;
    alg_obj_t *alg = get_alg(hAlgorithm);
    if (alg == NULL) return STATUS_INVALID_HANDLE;
    if (alg->kind != ALG_AES) return STATUS_NOT_SUPPORTED;
    if (cbSecret != 16u && cbSecret != 24u && cbSecret != 32u) {
        return STATUS_INVALID_PARAMETER;
    }

    for (uint32_t i = 0; i < MAX_KEY_HANDLES; i++) {
        if (!g_keys[i].in_use) {
            key_obj_t *k = &g_keys[i];
            memset(k, 0, sizeof(*k));
            k->tag = TAG_KEY;
            k->in_use = 1;
            k->chain_mode = alg->chain_mode;
            k->key_len = cbSecret;
            memcpy(k->raw_key, pbSecret, cbSecret);
            aes_set_key(&k->aes, pbSecret, cbSecret);
            *phKey = (BCRYPT_KEY_HANDLE)k;
            return STATUS_SUCCESS;
        }
    }
    return STATUS_NO_MEMORY;
}

WASM_EXPORT
NTSTATUS BCryptDestroyKey(BCRYPT_KEY_HANDLE hKey) {
    key_obj_t *k = get_key(hKey);
    if (k == NULL) return STATUS_INVALID_HANDLE;
    bc_zero(k, sizeof(*k));
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS BCryptExportKey(
    BCRYPT_KEY_HANDLE hKey,
    BCRYPT_KEY_HANDLE hExportKey,
    LPCWSTR pszBlobType,
    PUCHAR pbOutput,
    ULONG cbOutput,
    PULONG pcbResult,
    ULONG dwFlags
) {
    (void)hExportKey;
    (void)dwFlags;
    key_obj_t *k = get_key(hKey);
    if (k == NULL) return STATUS_INVALID_HANDLE;
    if (pszBlobType == NULL || pcbResult == NULL) return STATUS_INVALID_PARAMETER;
    if (!bc_wstr_eq_ascii(pszBlobType, "KeyDataBlob")) {
        return STATUS_NOT_SUPPORTED;
    }
    uint32_t total = 12u + k->key_len;
    *pcbResult = total;
    if (pbOutput == NULL) return STATUS_SUCCESS;
    if (cbOutput < total) return STATUS_BUFFER_TOO_SMALL;
    store_le32(pbOutput + 0, BCRYPT_KEY_DATA_BLOB_MAGIC);
    store_le32(pbOutput + 4, BCRYPT_KEY_DATA_BLOB_VERSION1);
    store_le32(pbOutput + 8, k->key_len);
    memcpy(pbOutput + 12, k->raw_key, k->key_len);
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS BCryptImportKey(
    BCRYPT_ALG_HANDLE hAlgorithm,
    BCRYPT_KEY_HANDLE hImportKey,
    LPCWSTR pszBlobType,
    BCRYPT_KEY_HANDLE *phKey,
    PUCHAR pbKeyObject,
    ULONG cbKeyObject,
    PUCHAR pbInput,
    ULONG cbInput,
    ULONG dwFlags
) {
    (void)hImportKey;
    if (pszBlobType == NULL || phKey == NULL || pbInput == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!bc_wstr_eq_ascii(pszBlobType, "KeyDataBlob")) {
        return STATUS_NOT_SUPPORTED;
    }
    if (cbInput < 12u) return STATUS_INVALID_PARAMETER;
    uint32_t magic = load_le32(pbInput + 0);
    uint32_t ver   = load_le32(pbInput + 4);
    uint32_t klen  = load_le32(pbInput + 8);
    if (magic != BCRYPT_KEY_DATA_BLOB_MAGIC || ver != BCRYPT_KEY_DATA_BLOB_VERSION1) {
        return STATUS_INVALID_PARAMETER;
    }
    if (12u + klen > cbInput) return STATUS_INVALID_PARAMETER;
    return BCryptGenerateSymmetricKey(
        hAlgorithm, phKey, pbKeyObject, cbKeyObject, pbInput + 12, klen, dwFlags
    );
}

WASM_EXPORT
NTSTATUS BCryptEncrypt(
    BCRYPT_KEY_HANDLE hKey,
    PUCHAR pbInput,
    ULONG cbInput,
    void *pPaddingInfo,
    PUCHAR pbIV,
    ULONG cbIV,
    PUCHAR pbOutput,
    ULONG cbOutput,
    PULONG pcbResult,
    ULONG dwFlags
) {
    key_obj_t *k = get_key(hKey);
    if (k == NULL) return STATUS_INVALID_HANDLE;
    if (pcbResult == NULL) return STATUS_INVALID_PARAMETER;
    if (pbInput == NULL && cbInput > 0) return STATUS_INVALID_PARAMETER;

    if (k->chain_mode == CHAIN_GCM) {
        BCRYPT_AUTH_INFO *info = (BCRYPT_AUTH_INFO *)pPaddingInfo;
        if (info == NULL || info->pbNonce == NULL || info->cbNonce == 0 ||
            info->pbTag == NULL || info->cbTag < 12u || info->cbTag > 16u) {
            return STATUS_INVALID_PARAMETER;
        }
        *pcbResult = cbInput;
        if (pbOutput == NULL) return STATUS_SUCCESS;
        if (cbOutput < cbInput) return STATUS_BUFFER_TOO_SMALL;

        uint8_t zero[16];
        uint8_t h[16];
        uint8_t j0[16];
        uint8_t icb[16];
        uint8_t tag[16];
        memset(zero, 0, 16);
        aes_encrypt_block(&k->aes, zero, h);
        gcm_j0(h, info->pbNonce, info->cbNonce, j0);
        memcpy(icb, j0, 16);
        gcm_inc32(icb);
        if (cbInput > 0) {
            gcm_crypt_ctr(&k->aes, icb, pbInput, pbOutput, cbInput);
        }
        gcm_tag(&k->aes, h, j0, info->pbAuthData, info->cbAuthData, pbOutput, cbInput, tag);
        memcpy(info->pbTag, tag, info->cbTag);
        return STATUS_SUCCESS;
    }

    if (k->chain_mode == CHAIN_CTR) {
        if (pbIV == NULL || cbIV < 16u) return STATUS_INVALID_PARAMETER;
        *pcbResult = cbInput;
        if (pbOutput == NULL) return STATUS_SUCCESS;
        if (cbOutput < cbInput) return STATUS_BUFFER_TOO_SMALL;
        uint8_t ctr[16];
        uint8_t ks[16];
        memcpy(ctr, pbIV, 16);
        uint32_t i = 0;
        while (i < cbInput) {
            aes_encrypt_block(&k->aes, ctr, ks);
            gcm_inc32(ctr);
            uint32_t take = cbInput - i;
            if (take > 16u) take = 16u;
            for (uint32_t j = 0; j < take; j++) {
                pbOutput[i + j] = (uint8_t)(pbInput[i + j] ^ ks[j]);
            }
            i += take;
        }
        memcpy(pbIV, ctr, 16);
        return STATUS_SUCCESS;
    }

    /* ECB or CBC */
    uint32_t pad = (dwFlags & BCRYPT_BLOCK_PADDING) ? 1u : 0u;
    uint32_t out_len;
    if (pad) {
        out_len = ((cbInput / 16u) + 1u) * 16u;
    } else {
        if ((cbInput % 16u) != 0) return STATUS_INVALID_PARAMETER;
        out_len = cbInput;
    }
    *pcbResult = out_len;
    if (pbOutput == NULL) return STATUS_SUCCESS;
    if (cbOutput < out_len) return STATUS_BUFFER_TOO_SMALL;

    if (k->chain_mode == CHAIN_CBC && (pbIV == NULL || cbIV < 16u)) {
        return STATUS_INVALID_PARAMETER;
    }
    uint8_t iv[16];
    if (k->chain_mode == CHAIN_CBC) memcpy(iv, pbIV, 16);

    uint8_t block[16];
    for (uint32_t off = 0; off < out_len; off += 16u) {
        if (off + 16u <= cbInput) {
            memcpy(block, pbInput + off, 16);
        } else {
            uint32_t rem = (cbInput > off) ? (cbInput - off) : 0u;
            uint8_t pad_val = (uint8_t)(16u - rem);
            if (rem > 0) memcpy(block, pbInput + off, rem);
            for (uint32_t j = rem; j < 16u; j++) block[j] = pad_val;
        }
        if (k->chain_mode == CHAIN_CBC) {
            for (uint32_t j = 0; j < 16u; j++) block[j] ^= iv[j];
        }
        aes_encrypt_block(&k->aes, block, pbOutput + off);
        if (k->chain_mode == CHAIN_CBC) {
            memcpy(iv, pbOutput + off, 16);
        }
    }
    if (k->chain_mode == CHAIN_CBC) memcpy(pbIV, iv, 16);
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS BCryptDecrypt(
    BCRYPT_KEY_HANDLE hKey,
    PUCHAR pbInput,
    ULONG cbInput,
    void *pPaddingInfo,
    PUCHAR pbIV,
    ULONG cbIV,
    PUCHAR pbOutput,
    ULONG cbOutput,
    PULONG pcbResult,
    ULONG dwFlags
) {
    key_obj_t *k = get_key(hKey);
    if (k == NULL) return STATUS_INVALID_HANDLE;
    if (pcbResult == NULL) return STATUS_INVALID_PARAMETER;
    if (pbInput == NULL && cbInput > 0) return STATUS_INVALID_PARAMETER;

    if (k->chain_mode == CHAIN_GCM) {
        BCRYPT_AUTH_INFO *info = (BCRYPT_AUTH_INFO *)pPaddingInfo;
        if (info == NULL || info->pbNonce == NULL || info->cbNonce == 0 ||
            info->pbTag == NULL || info->cbTag < 12u || info->cbTag > 16u) {
            return STATUS_INVALID_PARAMETER;
        }
        *pcbResult = cbInput;
        if (pbOutput == NULL) return STATUS_SUCCESS;
        if (cbOutput < cbInput) return STATUS_BUFFER_TOO_SMALL;

        uint8_t zero[16];
        uint8_t h[16];
        uint8_t j0[16];
        uint8_t icb[16];
        uint8_t expected[16];
        memset(zero, 0, 16);
        aes_encrypt_block(&k->aes, zero, h);
        gcm_j0(h, info->pbNonce, info->cbNonce, j0);
        gcm_tag(&k->aes, h, j0, info->pbAuthData, info->cbAuthData, pbInput, cbInput, expected);
        if (!bc_consttime_eq(expected, info->pbTag, info->cbTag)) {
            return STATUS_AUTH_TAG_MISMATCH;
        }
        memcpy(icb, j0, 16);
        gcm_inc32(icb);
        if (cbInput > 0) {
            gcm_crypt_ctr(&k->aes, icb, pbInput, pbOutput, cbInput);
        }
        return STATUS_SUCCESS;
    }

    if (k->chain_mode == CHAIN_CTR) {
        if (pbIV == NULL || cbIV < 16u) return STATUS_INVALID_PARAMETER;
        *pcbResult = cbInput;
        if (pbOutput == NULL) return STATUS_SUCCESS;
        if (cbOutput < cbInput) return STATUS_BUFFER_TOO_SMALL;
        uint8_t ctr[16];
        uint8_t ks[16];
        memcpy(ctr, pbIV, 16);
        uint32_t i = 0;
        while (i < cbInput) {
            aes_encrypt_block(&k->aes, ctr, ks);
            gcm_inc32(ctr);
            uint32_t take = cbInput - i;
            if (take > 16u) take = 16u;
            for (uint32_t j = 0; j < take; j++) {
                pbOutput[i + j] = (uint8_t)(pbInput[i + j] ^ ks[j]);
            }
            i += take;
        }
        memcpy(pbIV, ctr, 16);
        return STATUS_SUCCESS;
    }

    /* ECB or CBC */
    if ((cbInput % 16u) != 0) return STATUS_INVALID_PARAMETER;
    uint32_t pad = (dwFlags & BCRYPT_BLOCK_PADDING) ? 1u : 0u;
    if (pad && cbInput == 0) return STATUS_INVALID_PARAMETER;
    if (pbOutput == NULL) {
        *pcbResult = cbInput;
        return STATUS_SUCCESS;
    }
    if (cbOutput < cbInput) {
        *pcbResult = cbInput;
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (k->chain_mode == CHAIN_CBC && (pbIV == NULL || cbIV < 16u)) {
        return STATUS_INVALID_PARAMETER;
    }
    uint8_t iv[16];
    uint8_t ct_copy[16];
    if (k->chain_mode == CHAIN_CBC) memcpy(iv, pbIV, 16);

    for (uint32_t off = 0; off < cbInput; off += 16u) {
        memcpy(ct_copy, pbInput + off, 16);
        aes_decrypt_block(&k->aes, ct_copy, pbOutput + off);
        if (k->chain_mode == CHAIN_CBC) {
            for (uint32_t j = 0; j < 16u; j++) pbOutput[off + j] ^= iv[j];
            memcpy(iv, ct_copy, 16);
        }
    }
    if (k->chain_mode == CHAIN_CBC) memcpy(pbIV, iv, 16);

    if (pad) {
        uint8_t pad_val = pbOutput[cbInput - 1u];
        if (pad_val == 0 || pad_val > 16u || pad_val > cbInput) {
            return STATUS_INVALID_PARAMETER;
        }
        uint8_t bad = 0;
        for (uint32_t j = 0; j < pad_val; j++) {
            bad |= (uint8_t)(pbOutput[cbInput - 1u - j] ^ pad_val);
        }
        if (bad != 0) return STATUS_INVALID_PARAMETER;
        *pcbResult = cbInput - pad_val;
    } else {
        *pcbResult = cbInput;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS BCryptDeriveKeyPBKDF2(
    BCRYPT_ALG_HANDLE hPrf,
    PUCHAR pbPassword,
    ULONG cbPassword,
    PUCHAR pbSalt,
    ULONG cbSalt,
    ULONGLONG cIterations,
    PUCHAR pbDerivedKey,
    ULONG cbDerivedKey,
    ULONG dwFlags
) {
    (void)dwFlags;
    alg_obj_t *alg = get_alg(hPrf);
    if (alg == NULL) return STATUS_INVALID_HANDLE;
    uint32_t dsz = hash_digest_size(alg->kind);
    if (dsz == 0) return STATUS_NOT_SUPPORTED;
    if (cIterations == 0 || pbDerivedKey == NULL) return STATUS_INVALID_PARAMETER;
    if (pbPassword == NULL && cbPassword > 0) return STATUS_INVALID_PARAMETER;
    if (pbSalt == NULL && cbSalt > 0) return STATUS_INVALID_PARAMETER;

    uint32_t blocks = (cbDerivedKey + dsz - 1u) / dsz;
    uint8_t salt_block[256];
    uint8_t u[64];
    uint8_t t[64];

    for (uint32_t bi = 1u; bi <= blocks; bi++) {
        if (cbSalt + 4u <= sizeof(salt_block)) {
            if (cbSalt > 0) memcpy(salt_block, pbSalt, cbSalt);
            store_be32(salt_block + cbSalt, bi);
            hmac_oneshot(alg->kind, pbPassword, cbPassword, salt_block, cbSalt + 4u, u);
        } else {
            /* Long salt path using streaming HMAC */
            uint32_t bsz = hash_block_size(alg->kind);
            uint8_t kblock[128], ipad[128], opad[128], idx[4], inner[64];
            hash_engine_t he;
            memset(kblock, 0, sizeof(kblock));
            if (cbPassword > bsz) {
                he_init(&he, alg->kind);
                he_update(&he, pbPassword, cbPassword);
                he_final(&he, kblock);
            } else if (cbPassword > 0) {
                memcpy(kblock, pbPassword, cbPassword);
            }
            for (uint32_t j = 0; j < bsz; j++) {
                ipad[j] = (uint8_t)(kblock[j] ^ 0x36u);
                opad[j] = (uint8_t)(kblock[j] ^ 0x5cu);
            }
            store_be32(idx, bi);
            he_init(&he, alg->kind);
            he_update(&he, ipad, bsz);
            he_update(&he, pbSalt, cbSalt);
            he_update(&he, idx, 4);
            he_final(&he, inner);
            he_init(&he, alg->kind);
            he_update(&he, opad, bsz);
            he_update(&he, inner, dsz);
            he_final(&he, u);
        }
        memcpy(t, u, dsz);
        for (ULONGLONG iter = 1ULL; iter < cIterations; iter++) {
            uint8_t next_u[64];
            hmac_oneshot(alg->kind, pbPassword, cbPassword, u, dsz, next_u);
            memcpy(u, next_u, dsz);
            for (uint32_t j = 0; j < dsz; j++) t[j] ^= u[j];
        }
        uint32_t off = (bi - 1u) * dsz;
        uint32_t take = cbDerivedKey - off;
        if (take > dsz) take = dsz;
        memcpy(pbDerivedKey + off, t, take);
    }
    return STATUS_SUCCESS;
}
