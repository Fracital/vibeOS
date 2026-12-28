/*
 * Modern Windows (Vista+) ncrypt.dll (CNG Key Storage Provider) core routines
 * ported to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK ncrypt.h / bcrypt.h / winerror.h ABI, constants, error codes,
 *     property names, blob headers (BCRYPT_ECCKEY_BLOB: ECS1/ECS2/ECK1/ECK2),
 *     and function signatures.
 *   - repo contract cross-checked against src/nt/x86hle/win32ApiCatalog.ts
 *     and src/nt/x86hle/modernWin32Dlls.ts.
 *   - FIPS 180-4 (SHA-256), RFC 2104 (HMAC-SHA256), RFC 5869 (HKDF-SHA256),
 *     RFC 6979 (deterministic ECDSA nonce), FIPS 186-4 / SEC 2 (NIST P-256
 *     secp256r1 curve for ECDSA_P256 and ECDH_P256).
 *
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / CNG base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef int32_t  SECURITY_STATUS;
typedef uint32_t NCRYPT_HANDLE;
typedef uint32_t NCRYPT_PROV_HANDLE;
typedef uint32_t NCRYPT_KEY_HANDLE;
typedef uint32_t NCRYPT_SECRET_HANDLE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- SECURITY_STATUS / NTE_* codes (winerror.h) ---- */

#define ERROR_SUCCESS             ((SECURITY_STATUS)0x00000000)
#define NTE_BAD_KEY               ((SECURITY_STATUS)0x80090003u)
#define NTE_BAD_LEN               ((SECURITY_STATUS)0x80090004u)
#define NTE_BAD_DATA              ((SECURITY_STATUS)0x80090005u)
#define NTE_BAD_SIGNATURE         ((SECURITY_STATUS)0x80090006u)
#define NTE_BAD_ALGID             ((SECURITY_STATUS)0x80090008u)
#define NTE_BAD_FLAGS             ((SECURITY_STATUS)0x80090009u)
#define NTE_BAD_KEY_STATE         ((SECURITY_STATUS)0x8009000Bu)
#define NTE_NO_MEMORY             ((SECURITY_STATUS)0x8009000Eu)
#define NTE_EXISTS                ((SECURITY_STATUS)0x8009000Fu)
#define NTE_NOT_FOUND             ((SECURITY_STATUS)0x80090011u)
#define NTE_INTERNAL_ERROR        ((SECURITY_STATUS)0x80090020u)
#define NTE_INVALID_HANDLE        ((SECURITY_STATUS)0x80090026u)
#define NTE_INVALID_PARAMETER     ((SECURITY_STATUS)0x80090027u)
#define NTE_BUFFER_TOO_SMALL      ((SECURITY_STATUS)0x80090028u)
#define NTE_NOT_SUPPORTED         ((SECURITY_STATUS)0x80090029u)

/* ---- NCrypt flags (ncrypt.h) ---- */

#define NCRYPT_MACHINE_KEY_FLAG           0x00000020u
#define NCRYPT_SILENT_FLAG                0x00000040u
#define NCRYPT_OVERWRITE_KEY_FLAG         0x00000080u
#define NCRYPT_DO_NOT_FINALIZE_FLAG       0x00000400u
#define NCRYPT_PERSIST_ONLY_FLAG          0x40000000u
#define NCRYPT_PERSIST_FLAG               0x80000000u

#define NCRYPT_CIPHER_OPERATION               0x00000001u
#define NCRYPT_HASH_OPERATION                 0x00000002u
#define NCRYPT_ASYMMETRIC_ENCRYPTION_OPERATION 0x00000004u
#define NCRYPT_SECRET_AGREEMENT_OPERATION     0x00000008u
#define NCRYPT_SIGNATURE_OPERATION            0x00000010u
#define NCRYPT_RNG_OPERATION                  0x00000020u

#define NCRYPT_ALLOW_DECRYPT_FLAG         0x00000001u
#define NCRYPT_ALLOW_SIGNING_FLAG         0x00000002u
#define NCRYPT_ALLOW_KEY_AGREEMENT_FLAG   0x00000004u
#define NCRYPT_ALLOW_KEY_IMPORT_FLAG      0x00000008u
#define NCRYPT_ALLOW_ALL_USAGES           0x00FFFFFFu

#define NCRYPT_ALLOW_EXPORT_FLAG              0x00000001u
#define NCRYPT_ALLOW_PLAINTEXT_EXPORT_FLAG    0x00000002u
#define NCRYPT_ALLOW_ARCHIVING_FLAG           0x00000004u
#define NCRYPT_ALLOW_PLAINTEXT_ARCHIVING_FLAG 0x00000008u

#define NCRYPT_IMPL_SOFTWARE_FLAG         0x00000002u

/* ---- BCRYPT_ECCKEY_BLOB magics (bcrypt.h) ---- */

#define BCRYPT_ECDSA_PUBLIC_P256_MAGIC   0x31534345u /* 'ECS1' */
#define BCRYPT_ECDSA_PRIVATE_P256_MAGIC  0x32534345u /* 'ECS2' */
#define BCRYPT_ECDH_PUBLIC_P256_MAGIC    0x314B4345u /* 'ECK1' */
#define BCRYPT_ECDH_PRIVATE_P256_MAGIC   0x324B4345u /* 'ECK2' */

/* ---- NCrypt structs (32-bit wasm pointer layout matching Win32) ---- */

typedef struct {
    WCHAR *pszName;
    WCHAR *pszComment;
} NCryptProviderName;

typedef struct {
    WCHAR *pszName;
    DWORD  dwClass;
    DWORD  dwAlgOperations;
    DWORD  dwFlags;
} NCryptAlgorithmName;

typedef struct {
    WCHAR *pszName;
    WCHAR *pszAlgid;
    DWORD  dwLegacyKeySpec;
    DWORD  dwFlags;
} NCryptKeyName;

typedef struct {
    DWORD dwMagic;
    DWORD cbKey;
} BCRYPT_ECCKEY_BLOB;

typedef struct {
    ULONG cbBuffer;
    ULONG BufferType;
    void *pvBuffer;
} BCryptBuffer;

typedef struct {
    ULONG         ulVersion;
    ULONG         cBuffers;
    BCryptBuffer *pBuffers;
} BCryptBufferDesc;

#define BCRYPTBUFFER_VERSION 0u
#define KDF_HASH_ALGORITHM   0u
#define KDF_SECRET_PREPEND   1u
#define KDF_SECRET_APPEND    2u
#define KDF_HMAC_KEY         3u
#define KDF_HKDF_SALT        19u
#define KDF_HKDF_INFO        20u

/* ---- Freestanding memory helpers ---- */

static void mem_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n > 0) {
        *p++ = 0;
        n--;
    }
}

static void mem_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n > 0) {
        *d++ = *s++;
        n--;
    }
}

static int mem_eq_ct(const BYTE *a, const BYTE *b, size_t n) {
    BYTE diff = 0;
    size_t i;
    for (i = 0; i < n; i++) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return diff == 0;
}

/* ---- UTF-16LE string helpers ---- */

static size_t wlen(const WCHAR *s) {
    size_t n = 0;
    if (!s) return 0;
    while (s[n] != 0) n++;
    return n;
}

static WCHAR wlower(WCHAR c) {
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + ('a' - 'A'));
    }
    return c;
}

static int weq_ascii(const WCHAR *w, const char *a) {
    size_t i = 0;
    if (!w || !a) return 0;
    while (a[i] != '\0') {
        if (w[i] != (WCHAR)(BYTE)a[i]) return 0;
        i++;
    }
    return w[i] == 0;
}

static int wieq_ascii(const WCHAR *w, const char *a) {
    size_t i = 0;
    if (!w || !a) return 0;
    while (a[i] != '\0') {
        WCHAR ac = (WCHAR)(BYTE)a[i];
        if (wlower(w[i]) != wlower(ac)) return 0;
        i++;
    }
    return w[i] == 0;
}

static int weq(const WCHAR *a, const WCHAR *b) {
    size_t i = 0;
    if (!a || !b) return 0;
    while (a[i] != 0 && b[i] != 0) {
        if (a[i] != b[i]) return 0;
        i++;
    }
    return a[i] == b[i];
}

static void wcopy_ascii(WCHAR *dst, size_t max_chars, const char *src) {
    size_t i = 0;
    if (max_chars == 0) return;
    while (src[i] != '\0' && i + 1 < max_chars) {
        dst[i] = (WCHAR)(BYTE)src[i];
        i++;
    }
    dst[i] = 0;
}

static void wcopy(WCHAR *dst, size_t max_chars, const WCHAR *src) {
    size_t i = 0;
    if (max_chars == 0) return;
    if (src) {
        while (src[i] != 0 && i + 1 < max_chars) {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = 0;
}

static DWORD write_u32_le(BYTE *out, DWORD v) {
    out[0] = (BYTE)(v & 0xFFu);
    out[1] = (BYTE)((v >> 8) & 0xFFu);
    out[2] = (BYTE)((v >> 16) & 0xFFu);
    out[3] = (BYTE)((v >> 24) & 0xFFu);
    return 4;
}

static DWORD read_u32_le(const BYTE *in) {
    return ((DWORD)in[0]) |
           ((DWORD)in[1] << 8) |
           ((DWORD)in[2] << 16) |
           ((DWORD)in[3] << 24);
}

static DWORD write_u32_be(BYTE *out, DWORD v) {
    out[0] = (BYTE)((v >> 24) & 0xFFu);
    out[1] = (BYTE)((v >> 16) & 0xFFu);
    out[2] = (BYTE)((v >> 8) & 0xFFu);
    out[3] = (BYTE)(v & 0xFFu);
    return 4;
}

static DWORD read_u32_be(const BYTE *in) {
    return ((DWORD)in[0] << 24) |
           ((DWORD)in[1] << 16) |
           ((DWORD)in[2] << 8) |
           ((DWORD)in[3]);
}

/* =========================================================================
 * SHA-256 (FIPS 180-4)
 * ========================================================================= */

static const DWORD SHA256_K[64] = {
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

typedef struct {
    DWORD state[8];
    uint64_t bitlen;
    BYTE buf[64];
    DWORD buflen;
} SHA256_CTX;

static DWORD rotr32(DWORD x, DWORD n) {
    return (x >> n) | (x << (32u - n));
}

static void sha256_transform(SHA256_CTX *ctx, const BYTE block[64]) {
    DWORD w[64];
    DWORD a, b, c, d, e, f, g, h;
    DWORD i;

    for (i = 0; i < 16; i++) {
        w[i] = read_u32_be(block + i * 4u);
    }
    for (i = 16; i < 64; i++) {
        DWORD s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        DWORD s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    a = ctx->state[0];
    b = ctx->state[1];
    c = ctx->state[2];
    d = ctx->state[3];
    e = ctx->state[4];
    f = ctx->state[5];
    g = ctx->state[6];
    h = ctx->state[7];

    for (i = 0; i < 64; i++) {
        DWORD S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        DWORD ch = (e & f) ^ ((~e) & g);
        DWORD temp1 = h + S1 + ch + SHA256_K[i] + w[i];
        DWORD S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        DWORD maj = (a & b) ^ (a & c) ^ (b & c);
        DWORD temp2 = S0 + maj;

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

static void sha256_init(SHA256_CTX *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->bitlen = 0;
    ctx->buflen = 0;
}

static void sha256_update(SHA256_CTX *ctx, const BYTE *data, size_t len) {
    size_t i = 0;
    if (!data || len == 0) return;
    while (i < len) {
        size_t space = 64u - ctx->buflen;
        size_t take = (len - i < space) ? (len - i) : space;
        mem_copy(ctx->buf + ctx->buflen, data + i, take);
        ctx->buflen += (DWORD)take;
        i += take;
        if (ctx->buflen == 64u) {
            sha256_transform(ctx, ctx->buf);
            ctx->bitlen += 512u;
            ctx->buflen = 0;
        }
    }
}

static void sha256_final(SHA256_CTX *ctx, BYTE out[32]) {
    DWORD i = ctx->buflen;
    ctx->bitlen += ((uint64_t)ctx->buflen) * 8u;
    ctx->buf[i++] = 0x80u;
    if (i > 56u) {
        while (i < 64u) ctx->buf[i++] = 0;
        sha256_transform(ctx, ctx->buf);
        i = 0;
    }
    while (i < 56u) ctx->buf[i++] = 0;
    write_u32_be(ctx->buf + 56, (DWORD)(ctx->bitlen >> 32));
    write_u32_be(ctx->buf + 60, (DWORD)(ctx->bitlen & 0xFFFFFFFFu));
    sha256_transform(ctx, ctx->buf);
    for (i = 0; i < 8; i++) {
        write_u32_be(out + i * 4u, ctx->state[i]);
    }
}

static void sha256_once(const BYTE *data, size_t len, BYTE out[32]) {
    SHA256_CTX ctx;
    sha256_init(&ctx);
    sha256_update(&ctx, data, len);
    sha256_final(&ctx, out);
}

/* ---- HMAC-SHA256 (RFC 2104) ---- */

typedef struct {
    SHA256_CTX inner;
    BYTE opad[64];
} HMAC_SHA256_CTX;

static void hmac_sha256_init(HMAC_SHA256_CTX *ctx, const BYTE *key, size_t key_len) {
    BYTE kblock[64];
    BYTE ipad[64];
    size_t i;

    mem_zero(kblock, sizeof(kblock));
    if (key && key_len > 64u) {
        sha256_once(key, key_len, kblock);
    } else if (key && key_len > 0) {
        mem_copy(kblock, key, key_len);
    }
    for (i = 0; i < 64u; i++) {
        ipad[i] = (BYTE)(kblock[i] ^ 0x36u);
        ctx->opad[i] = (BYTE)(kblock[i] ^ 0x5cu);
    }
    sha256_init(&ctx->inner);
    sha256_update(&ctx->inner, ipad, 64u);
    mem_zero(kblock, sizeof(kblock));
    mem_zero(ipad, sizeof(ipad));
}

static void hmac_sha256_update(HMAC_SHA256_CTX *ctx, const BYTE *data, size_t len) {
    sha256_update(&ctx->inner, data, len);
}

static void hmac_sha256_final(HMAC_SHA256_CTX *ctx, BYTE out[32]) {
    BYTE inner_hash[32];
    SHA256_CTX outer;
    sha256_final(&ctx->inner, inner_hash);
    sha256_init(&outer);
    sha256_update(&outer, ctx->opad, 64u);
    sha256_update(&outer, inner_hash, 32u);
    sha256_final(&outer, out);
    mem_zero(inner_hash, sizeof(inner_hash));
}

static void hmac_sha256_once(const BYTE *key, size_t key_len, const BYTE *data, size_t data_len, BYTE out[32]) {
    HMAC_SHA256_CTX ctx;
    hmac_sha256_init(&ctx, key, key_len);
    hmac_sha256_update(&ctx, data, data_len);
    hmac_sha256_final(&ctx, out);
}

/* ---- HKDF-SHA256 (RFC 5869) ---- */

static void hkdf_sha256(
    const BYTE *salt, size_t salt_len,
    const BYTE *ikm, size_t ikm_len,
    const BYTE *info, size_t info_len,
    BYTE *okm, size_t okm_len
) {
    BYTE zero_salt[32];
    BYTE prk[32];
    BYTE prev[32];
    size_t prev_len = 0;
    size_t pos = 0;
    BYTE counter = 1;

    if (!salt || salt_len == 0) {
        mem_zero(zero_salt, 32);
        salt = zero_salt;
        salt_len = 32;
    }
    hmac_sha256_once(salt, salt_len, ikm, ikm_len, prk);

    while (pos < okm_len) {
        HMAC_SHA256_CTX h;
        BYTE t[32];
        size_t take;
        hmac_sha256_init(&h, prk, 32);
        if (prev_len > 0) hmac_sha256_update(&h, prev, prev_len);
        if (info && info_len > 0) hmac_sha256_update(&h, info, info_len);
        hmac_sha256_update(&h, &counter, 1);
        hmac_sha256_final(&h, t);
        take = (okm_len - pos < 32u) ? (okm_len - pos) : 32u;
        mem_copy(okm + pos, t, take);
        mem_copy(prev, t, 32);
        prev_len = 32;
        pos += take;
        counter++;
    }
    mem_zero(prk, sizeof(prk));
    mem_zero(prev, sizeof(prev));
}

/* =========================================================================
 * NIST P-256 (secp256r1) 256-bit arithmetic
 * Limbs are little-endian uint32_t[8] (w[0] is least significant).
 * ========================================================================= */

typedef struct {
    DWORD w[8];
} u256;

static const u256 P256_P = {{
    0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu, 0x00000000u,
    0x00000000u, 0x00000000u, 0x00000001u, 0xFFFFFFFFu
}};

static const u256 P256_N = {{
    0xFC632551u, 0xF3B9CAC2u, 0xA7179E84u, 0xBCE6FAADu,
    0xFFFFFFFFu, 0xFFFFFFFFu, 0x00000000u, 0xFFFFFFFFu
}};

static const u256 P256_B = {{
    0x27D2604Bu, 0x3BCE3C3Eu, 0xCC53B0F6u, 0x651D06B0u,
    0x769886BCu, 0xB3EBBD55u, 0xAA3A93E7u, 0x5AC635D8u
}};

static const u256 P256_GX = {{
    0xD898C296u, 0xF4A13945u, 0x2DEB33A0u, 0x77037D81u,
    0x63A440F2u, 0xF8BCE6E5u, 0xE12C4247u, 0x6B17D1F2u
}};

static const u256 P256_GY = {{
    0x37BF51F5u, 0xCBB64068u, 0x6B315ECEu, 0x2BCE3357u,
    0x7C0F9E16u, 0x8EE7EB4Au, 0xFE1A7F9Bu, 0x4FE342E2u
}};

static const u256 U256_ZERO = {{0, 0, 0, 0, 0, 0, 0, 0}};
static const u256 U256_ONE  = {{1, 0, 0, 0, 0, 0, 0, 0}};

/* p - 2 for Fermat inversion */
static const u256 P256_PM2 = {{
    0xFFFFFFFDu, 0xFFFFFFFFu, 0xFFFFFFFFu, 0x00000000u,
    0x00000000u, 0x00000000u, 0x00000001u, 0xFFFFFFFFu
}};

/* n - 2 for Fermat inversion */
static const u256 P256_NM2 = {{
    0xFC63254Fu, 0xF3B9CAC2u, 0xA7179E84u, 0xBCE6FAADu,
    0xFFFFFFFFu, 0xFFFFFFFFu, 0x00000000u, 0xFFFFFFFFu
}};

static void u256_from_be(u256 *r, const BYTE b[32]) {
    int i;
    for (i = 0; i < 8; i++) {
        r->w[7 - i] = read_u32_be(b + i * 4);
    }
}

static void u256_to_be(BYTE b[32], const u256 *a) {
    int i;
    for (i = 0; i < 8; i++) {
        write_u32_be(b + i * 4, a->w[7 - i]);
    }
}

static int u256_is_zero(const u256 *a) {
    DWORD acc = 0;
    int i;
    for (i = 0; i < 8; i++) acc |= a->w[i];
    return acc == 0;
}

static int u256_cmp(const u256 *a, const u256 *b) {
    int i;
    for (i = 7; i >= 0; i--) {
        if (a->w[i] < b->w[i]) return -1;
        if (a->w[i] > b->w[i]) return 1;
    }
    return 0;
}

static DWORD u256_add_raw(u256 *r, const u256 *a, const u256 *b) {
    uint64_t c = 0;
    int i;
    for (i = 0; i < 8; i++) {
        uint64_t s = (uint64_t)a->w[i] + (uint64_t)b->w[i] + c;
        r->w[i] = (DWORD)s;
        c = s >> 32;
    }
    return (DWORD)c;
}

static DWORD u256_sub_raw(u256 *r, const u256 *a, const u256 *b) {
    uint64_t borrow = 0;
    int i;
    for (i = 0; i < 8; i++) {
        uint64_t d = (uint64_t)a->w[i] - (uint64_t)b->w[i] - borrow;
        r->w[i] = (DWORD)d;
        borrow = (d >> 63) & 1u;
    }
    return (DWORD)borrow;
}

static void u256_mod_add(u256 *r, const u256 *a, const u256 *b, const u256 *mod) {
    u256 t, s;
    DWORD carry = u256_add_raw(&t, a, b);
    DWORD borrow = u256_sub_raw(&s, &t, mod);
    if (carry || !borrow) {
        *r = s;
    } else {
        *r = t;
    }
}

static void u256_mod_sub(u256 *r, const u256 *a, const u256 *b, const u256 *mod) {
    u256 t;
    DWORD borrow = u256_sub_raw(&t, a, b);
    if (borrow) {
        u256_add_raw(&t, &t, mod);
    }
    *r = t;
}

/* 256x256 -> 512 schoolbook multiply */
static void u256_mul_wide(DWORD out[16], const u256 *a, const u256 *b) {
    int i, j;
    for (i = 0; i < 16; i++) out[i] = 0;
    for (i = 0; i < 8; i++) {
        uint64_t carry = 0;
        for (j = 0; j < 8; j++) {
            uint64_t cur = (uint64_t)out[i + j] + (uint64_t)a->w[i] * (uint64_t)b->w[j] + carry;
            out[i + j] = (DWORD)cur;
            carry = cur >> 32;
        }
        out[i + 8] = (DWORD)carry;
    }
}

/* Fast NIST P-256 reduction (FIPS 186-4 D.2.3) */
static void fp_reduce(u256 *r, const DWORD t[16]) {
    int64_t acc[9];
    int i;
    /* s1  = (c7,  c6,  c5,  c4,  c3,  c2,  c1,  c0) */
    /* s2  = (c15, c14, c13, c12, c11, 0,   0,   0 ) x2 */
    /* s3  = (0,   c15, c14, c13, c12, 0,   0,   0 ) x2 */
    /* s4  = (c15, c14, 0,   0,   0,   c10, c9,  c8) */
    /* s5  = (c8,  c13, c15, c14, c13, c11, c10, c9) */
    /* s6  = (c10, c8,  0,   0,   0,   c13, c12, c11) sub */
    /* s7  = (c11, c9,  0,   0,   c15, c14, c13, c12) sub */
    /* s8  = (c12, 0,   c10, c9,  c8,  c15, c14, c13) sub */
    /* s9  = (c13, 0,   c11, c10, c9,  0,   c15, c14) sub */
    int64_t c0  = t[0],  c1  = t[1],  c2  = t[2],  c3  = t[3];
    int64_t c4  = t[4],  c5  = t[5],  c6  = t[6],  c7  = t[7];
    int64_t c8  = t[8],  c9  = t[9],  c10 = t[10], c11 = t[11];
    int64_t c12 = t[12], c13 = t[13], c14 = t[14], c15 = t[15];

    acc[0] = c0 + c8 + c9 - c11 - c12 - c13 - c14;
    acc[1] = c1 + c9 + c10 - c12 - c13 - c14 - c15;
    acc[2] = c2 + c10 + c11 - c13 - c14 - c15;
    acc[3] = c3 + 2*c11 + 2*c12 + c13 - c8 - c9 - c15;
    acc[4] = c4 + 2*c12 + 2*c13 + c14 - c9 - c10;
    acc[5] = c5 + 2*c13 + 2*c14 + c15 - c10 - c11;
    acc[6] = c6 + 2*c14 + 2*c15 + c14 + c13 - c8 - c9;
    acc[7] = c7 + 2*c15 + c15 + c8 - c10 - c11 - c12 - c13;
    acc[8] = 0;

    /* Propagate signed carries */
    for (i = 0; i < 8; i++) {
        int64_t carry = acc[i] >> 32;
        acc[i] &= 0xFFFFFFFFLL;
        acc[i + 1] += carry;
    }

    for (i = 0; i < 8; i++) r->w[i] = (DWORD)acc[i];

    /* Handle remaining signed top word acc[8] */
    while (acc[8] > 0) {
        DWORD b = u256_sub_raw(r, r, &P256_P);
        acc[8] -= (int64_t)b;
    }
    while (acc[8] < 0) {
        DWORD c = u256_add_raw(r, r, &P256_P);
        acc[8] += (int64_t)c;
    }
    while (u256_cmp(r, &P256_P) >= 0) {
        u256_sub_raw(r, r, &P256_P);
    }
}

static void fp_add(u256 *r, const u256 *a, const u256 *b) {
    u256_mod_add(r, a, b, &P256_P);
}

static void fp_sub(u256 *r, const u256 *a, const u256 *b) {
    u256_mod_sub(r, a, b, &P256_P);
}

static void fp_mul(u256 *r, const u256 *a, const u256 *b) {
    DWORD t[16];
    u256_mul_wide(t, a, b);
    fp_reduce(r, t);
}

static void fp_sqr(u256 *r, const u256 *a) {
    fp_mul(r, a, a);
}

static void fp_inv(u256 *r, const u256 *a) {
    u256 base = *a;
    u256 res = U256_ONE;
    int i, bit;
    for (i = 0; i < 8; i++) {
        DWORD e = P256_PM2.w[i];
        for (bit = 0; bit < 32; bit++) {
            if (e & 1u) fp_mul(&res, &res, &base);
            fp_sqr(&base, &base);
            e >>= 1;
        }
    }
    *r = res;
}

/* Generic bit-by-bit mod n multiplication (used only for ECDSA sign/verify) */
static void fn_add(u256 *r, const u256 *a, const u256 *b) {
    u256_mod_add(r, a, b, &P256_N);
}

static void fn_mul(u256 *r, const u256 *a, const u256 *b) {
    u256 res = U256_ZERO;
    u256 cur = *a;
    int i, bit;
    while (u256_cmp(&cur, &P256_N) >= 0) {
        u256_sub_raw(&cur, &cur, &P256_N);
    }
    for (i = 0; i < 8; i++) {
        DWORD bw = b->w[i];
        for (bit = 0; bit < 32; bit++) {
            if (bw & 1u) fn_add(&res, &res, &cur);
            fn_add(&cur, &cur, &cur);
            bw >>= 1;
        }
    }
    *r = res;
}

static void fn_inv(u256 *r, const u256 *a) {
    u256 base = *a;
    u256 res = U256_ONE;
    int i, bit;
    for (i = 0; i < 8; i++) {
        DWORD e = P256_NM2.w[i];
        for (bit = 0; bit < 32; bit++) {
            if (e & 1u) fn_mul(&res, &res, &base);
            fn_mul(&base, &base, &base);
            e >>= 1;
        }
    }
    *r = res;
}

/* Jacobian point on P-256 (a = -3) */
typedef struct {
    u256 X;
    u256 Y;
    u256 Z;
    int inf;
} p256_jac;

typedef struct {
    u256 x;
    u256 y;
} p256_aff;

static void p256_double(p256_jac *r, const p256_jac *p) {
    u256 delta, gamma, beta, alpha, t1, t2, X3, Y3, Z3;
    if (p->inf || u256_is_zero(&p->Y)) {
        r->inf = 1;
        r->X = U256_ZERO;
        r->Y = U256_ONE;
        r->Z = U256_ZERO;
        return;
    }
    /* dbl-2001-b (a = -3) */
    fp_sqr(&delta, &p->Z);
    fp_sqr(&gamma, &p->Y);
    fp_mul(&beta, &p->X, &gamma);
    fp_sub(&t1, &p->X, &delta);
    fp_add(&t2, &p->X, &delta);
    fp_mul(&alpha, &t1, &t2);
    fp_add(&t1, &alpha, &alpha);
    fp_add(&alpha, &t1, &alpha); /* alpha = 3*(X-delta)*(X+delta) */

    fp_sqr(&X3, &alpha);
    fp_add(&t1, &beta, &beta);   /* 2*beta */
    fp_add(&t1, &t1, &t1);       /* 4*beta */
    fp_add(&t2, &t1, &t1);       /* 8*beta */
    fp_sub(&X3, &X3, &t2);

    fp_add(&Z3, &p->Y, &p->Z);
    fp_sqr(&Z3, &Z3);
    fp_sub(&Z3, &Z3, &gamma);
    fp_sub(&Z3, &Z3, &delta);

    fp_sub(&t1, &t1, &X3);       /* 4*beta - X3 */
    fp_mul(&Y3, &alpha, &t1);
    fp_sqr(&t2, &gamma);
    fp_add(&t2, &t2, &t2);       /* 2*gamma^2 */
    fp_add(&t2, &t2, &t2);       /* 4*gamma^2 */
    fp_add(&t2, &t2, &t2);       /* 8*gamma^2 */
    fp_sub(&Y3, &Y3, &t2);

    r->X = X3;
    r->Y = Y3;
    r->Z = Z3;
    r->inf = 0;
}

static void p256_add_mixed(p256_jac *r, const p256_jac *p, const p256_aff *q) {
    u256 Z1Z1, U2, S2, H, HH, I, J, rr, V, t1, X3, Y3, Z3;
    if (p->inf) {
        r->X = q->x;
        r->Y = q->y;
        r->Z = U256_ONE;
        r->inf = 0;
        return;
    }
    /* madd-2007-bl */
    fp_sqr(&Z1Z1, &p->Z);
    fp_mul(&U2, &q->x, &Z1Z1);
    fp_mul(&S2, &q->y, &p->Z);
    fp_mul(&S2, &S2, &Z1Z1);
    fp_sub(&H, &U2, &p->X);
    fp_sub(&rr, &S2, &p->Y);
    if (u256_is_zero(&H)) {
        if (u256_is_zero(&rr)) {
            p256_double(r, p);
        } else {
            r->inf = 1;
            r->X = U256_ZERO;
            r->Y = U256_ONE;
            r->Z = U256_ZERO;
        }
        return;
    }
    fp_sqr(&HH, &H);
    fp_add(&I, &HH, &HH);
    fp_add(&I, &I, &I);      /* 4*HH */
    fp_mul(&J, &H, &I);
    fp_add(&rr, &rr, &rr);   /* 2*(S2 - Y1) */
    fp_mul(&V, &p->X, &I);

    fp_sqr(&X3, &rr);
    fp_sub(&X3, &X3, &J);
    fp_add(&t1, &V, &V);
    fp_sub(&X3, &X3, &t1);

    fp_sub(&t1, &V, &X3);
    fp_mul(&Y3, &rr, &t1);
    fp_mul(&t1, &p->Y, &J);
    fp_add(&t1, &t1, &t1);
    fp_sub(&Y3, &Y3, &t1);

    fp_add(&Z3, &p->Z, &H);
    fp_sqr(&Z3, &Z3);
    fp_sub(&Z3, &Z3, &Z1Z1);
    fp_sub(&Z3, &Z3, &HH);

    r->X = X3;
    r->Y = Y3;
    r->Z = Z3;
    r->inf = 0;
}

static int p256_jac_to_aff(p256_aff *out, const p256_jac *p) {
    u256 zinv, zinv2, zinv3;
    if (p->inf || u256_is_zero(&p->Z)) return 0;
    fp_inv(&zinv, &p->Z);
    fp_sqr(&zinv2, &zinv);
    fp_mul(&zinv3, &zinv2, &zinv);
    fp_mul(&out->x, &p->X, &zinv2);
    fp_mul(&out->y, &p->Y, &zinv3);
    return 1;
}

static int p256_mul(p256_aff *out, const u256 *k, const p256_aff *base) {
    p256_jac acc;
    int i, bit;
    acc.inf = 1;
    acc.X = U256_ZERO;
    acc.Y = U256_ONE;
    acc.Z = U256_ZERO;
    for (i = 7; i >= 0; i--) {
        DWORD w = k->w[i];
        for (bit = 31; bit >= 0; bit--) {
            p256_double(&acc, &acc);
            if ((w >> (DWORD)bit) & 1u) {
                p256_add_mixed(&acc, &acc, base);
            }
        }
    }
    return p256_jac_to_aff(out, &acc);
}

static int p256_is_on_curve(const p256_aff *pt) {
    u256 lhs, rhs, t;
    if (u256_cmp(&pt->x, &P256_P) >= 0 || u256_cmp(&pt->y, &P256_P) >= 0) {
        return 0;
    }
    /* y^2 == x^3 - 3x + b (mod p) */
    fp_sqr(&lhs, &pt->y);
    fp_sqr(&rhs, &pt->x);
    fp_mul(&rhs, &rhs, &pt->x);
    fp_add(&t, &pt->x, &pt->x);
    fp_add(&t, &t, &pt->x);
    fp_sub(&rhs, &rhs, &t);
    fp_add(&rhs, &rhs, &P256_B);
    return u256_cmp(&lhs, &rhs) == 0;
}

/* RFC 6979 deterministic nonce generation for ECDSA P-256 (SHA-256) */
static void rfc6979_generate_k(u256 *k_out, const u256 *priv, const BYTE hash[32]) {
    BYTE v[32];
    BYTE k[32];
    BYTE x_bytes[32];
    BYTE h_bytes[32];
    BYTE sep;
    HMAC_SHA256_CTX hm;
    int i;
    u256 z;

    u256_from_be(&z, hash);
    if (u256_cmp(&z, &P256_N) >= 0) {
        u256_sub_raw(&z, &z, &P256_N);
    }
    u256_to_be(x_bytes, priv);
    u256_to_be(h_bytes, &z);

    for (i = 0; i < 32; i++) {
        v[i] = 0x01u;
        k[i] = 0x00u;
    }

    sep = 0x00u;
    hmac_sha256_init(&hm, k, 32);
    hmac_sha256_update(&hm, v, 32);
    hmac_sha256_update(&hm, &sep, 1);
    hmac_sha256_update(&hm, x_bytes, 32);
    hmac_sha256_update(&hm, h_bytes, 32);
    hmac_sha256_final(&hm, k);

    hmac_sha256_once(k, 32, v, 32, v);

    sep = 0x01u;
    hmac_sha256_init(&hm, k, 32);
    hmac_sha256_update(&hm, v, 32);
    hmac_sha256_update(&hm, &sep, 1);
    hmac_sha256_update(&hm, x_bytes, 32);
    hmac_sha256_update(&hm, h_bytes, 32);
    hmac_sha256_final(&hm, k);

    hmac_sha256_once(k, 32, v, 32, v);

    for (;;) {
        u256 cand;
        hmac_sha256_once(k, 32, v, 32, v);
        u256_from_be(&cand, v);
        if (!u256_is_zero(&cand) && u256_cmp(&cand, &P256_N) < 0) {
            *k_out = cand;
            mem_zero(k, 32);
            mem_zero(x_bytes, 32);
            return;
        }
        sep = 0x00u;
        hmac_sha256_init(&hm, k, 32);
        hmac_sha256_update(&hm, v, 32);
        hmac_sha256_update(&hm, &sep, 1);
        hmac_sha256_final(&hm, k);
        hmac_sha256_once(k, 32, v, 32, v);
    }
}

static int p256_ecdsa_sign(const u256 *priv, const BYTE hash[32], BYTE sig_out[64]) {
    u256 z, k, kinv, r, s, t;
    p256_aff G, R;

    G.x = P256_GX;
    G.y = P256_GY;
    u256_from_be(&z, hash);
    if (u256_cmp(&z, &P256_N) >= 0) {
        u256_sub_raw(&z, &z, &P256_N);
    }

    rfc6979_generate_k(&k, priv, hash);
    if (!p256_mul(&R, &k, &G)) return 0;

    r = R.x;
    if (u256_cmp(&r, &P256_N) >= 0) {
        u256_sub_raw(&r, &r, &P256_N);
    }
    if (u256_is_zero(&r)) return 0;

    fn_inv(&kinv, &k);
    fn_mul(&t, &r, priv);
    fn_add(&t, &z, &t);
    fn_mul(&s, &kinv, &t);
    if (u256_is_zero(&s)) return 0;

    u256_to_be(sig_out, &r);
    u256_to_be(sig_out + 32, &s);
    return 1;
}

static int p256_ecdsa_verify(const p256_aff *pub, const BYTE hash[32], const BYTE sig[64]) {
    u256 r, s, z, w, u1, u2;
    p256_aff G, P1, P2, R;
    p256_jac acc;
    int ok1, ok2;

    if (!p256_is_on_curve(pub)) return 0;
    u256_from_be(&r, sig);
    u256_from_be(&s, sig + 32);
    if (u256_is_zero(&r) || u256_cmp(&r, &P256_N) >= 0) return 0;
    if (u256_is_zero(&s) || u256_cmp(&s, &P256_N) >= 0) return 0;

    u256_from_be(&z, hash);
    if (u256_cmp(&z, &P256_N) >= 0) {
        u256_sub_raw(&z, &z, &P256_N);
    }

    fn_inv(&w, &s);
    fn_mul(&u1, &z, &w);
    fn_mul(&u2, &r, &w);

    G.x = P256_GX;
    G.y = P256_GY;
    ok1 = p256_mul(&P1, &u1, &G);
    ok2 = p256_mul(&P2, &u2, pub);
    if (!ok1 && !ok2) return 0;

    acc.inf = 1;
    acc.X = U256_ZERO;
    acc.Y = U256_ONE;
    acc.Z = U256_ZERO;
    if (ok1) p256_add_mixed(&acc, &acc, &P1);
    if (ok2) p256_add_mixed(&acc, &acc, &P2);
    if (!p256_jac_to_aff(&R, &acc)) return 0;

    if (u256_cmp(&R.x, &P256_N) >= 0) {
        u256_sub_raw(&R.x, &R.x, &P256_N);
    }
    return u256_cmp(&R.x, &r) == 0;
}

/* =========================================================================
 * Internal handle, provider, key, property, secret, and arena state
 * ========================================================================= */

#define MAX_PROVIDERS  8u
#define MAX_KEYS       32u
#define MAX_SECRETS    16u
#define MAX_PROPS      16u
#define MAX_PROP_NAME  48u
#define MAX_PROP_VAL   128u
#define MAX_OBJ_NAME   64u
#define MAX_ALG_NAME   32u
#define ARENA_SIZE     4096u

#define HANDLE_TAG_MASK  0xF0000000u
#define HANDLE_TAG_PROV  0x10000000u
#define HANDLE_TAG_KEY   0x20000000u
#define HANDLE_TAG_SEC   0x30000000u
#define HANDLE_IDX_MASK  0x000000FFu
#define HANDLE_GEN_SHIFT 8u
#define HANDLE_GEN_MASK  0x000FFFFFu

typedef struct {
    int used;
    WCHAR name[MAX_PROP_NAME];
    DWORD len;
    BYTE val[MAX_PROP_VAL];
} PropEntry;

typedef struct {
    int used;
    DWORD gen;
    WCHAR name[MAX_OBJ_NAME];
    PropEntry props[MAX_PROPS];
} ProviderSlot;

typedef struct {
    int used;
    int persisted;
    int finalized;
    int has_private;
    int has_public;
    DWORD gen;
    NCRYPT_PROV_HANDLE hProvider;
    DWORD legacy_spec;
    DWORD flags;
    DWORD export_policy;
    DWORD key_usage;
    DWORD key_bits;
    WCHAR name[MAX_OBJ_NAME];
    WCHAR alg[MAX_ALG_NAME];
    u256 priv;
    p256_aff pub;
    PropEntry props[MAX_PROPS];
} KeySlot;

typedef struct {
    int used;
    DWORD gen;
    BYTE secret[32];
    DWORD secret_len;
} SecretSlot;

static ProviderSlot g_providers[MAX_PROVIDERS];
static KeySlot      g_keys[MAX_KEYS];
static SecretSlot   g_secrets[MAX_SECRETS];
static DWORD        g_gen_counter = 1;
static DWORD        g_key_entropy_counter = 1;
static BYTE         g_arena[ARENA_SIZE];
static size_t       g_arena_used = 0;

static NCRYPT_HANDLE make_handle(DWORD tag, DWORD idx, DWORD gen) {
    return tag | ((gen & HANDLE_GEN_MASK) << HANDLE_GEN_SHIFT) | (idx & HANDLE_IDX_MASK);
}

static ProviderSlot *get_provider(NCRYPT_HANDLE h) {
    DWORD idx, gen;
    if ((h & HANDLE_TAG_MASK) != HANDLE_TAG_PROV) return NULL;
    idx = h & HANDLE_IDX_MASK;
    gen = (h >> HANDLE_GEN_SHIFT) & HANDLE_GEN_MASK;
    if (idx >= MAX_PROVIDERS || !g_providers[idx].used || g_providers[idx].gen != gen) {
        return NULL;
    }
    return &g_providers[idx];
}

static KeySlot *get_key(NCRYPT_HANDLE h) {
    DWORD idx, gen;
    if ((h & HANDLE_TAG_MASK) != HANDLE_TAG_KEY) return NULL;
    idx = h & HANDLE_IDX_MASK;
    gen = (h >> HANDLE_GEN_SHIFT) & HANDLE_GEN_MASK;
    if (idx >= MAX_KEYS || !g_keys[idx].used || g_keys[idx].gen != gen) {
        return NULL;
    }
    return &g_keys[idx];
}

static SecretSlot *get_secret(NCRYPT_HANDLE h) {
    DWORD idx, gen;
    if ((h & HANDLE_TAG_MASK) != HANDLE_TAG_SEC) return NULL;
    idx = h & HANDLE_IDX_MASK;
    gen = (h >> HANDLE_GEN_SHIFT) & HANDLE_GEN_MASK;
    if (idx >= MAX_SECRETS || !g_secrets[idx].used || g_secrets[idx].gen != gen) {
        return NULL;
    }
    return &g_secrets[idx];
}

static void *arena_alloc(size_t size, size_t align) {
    size_t off = (g_arena_used + (align - 1u)) & ~(align - 1u);
    if (off + size > ARENA_SIZE) {
        return NULL;
    }
    g_arena_used = off + size;
    mem_zero(g_arena + off, size);
    return (void *)(g_arena + off);
}

static WCHAR *arena_wstr(const char *ascii) {
    size_t i = 0;
    size_t len = 0;
    WCHAR *out;
    while (ascii[len] != '\0') len++;
    out = (WCHAR *)arena_alloc((len + 1u) * sizeof(WCHAR), 2u);
    if (!out) return NULL;
    for (i = 0; i < len; i++) out[i] = (WCHAR)(BYTE)ascii[i];
    out[len] = 0;
    return out;
}

static WCHAR *arena_wstr_copy(const WCHAR *src) {
    size_t len = wlen(src);
    WCHAR *out = (WCHAR *)arena_alloc((len + 1u) * sizeof(WCHAR), 2u);
    if (!out) return NULL;
    mem_copy(out, src, (len + 1u) * sizeof(WCHAR));
    return out;
}

static int is_supported_alg(const WCHAR *alg) {
    return wieq_ascii(alg, "ECDSA_P256") ||
           wieq_ascii(alg, "ECDH_P256") ||
           wieq_ascii(alg, "SHA256");
}

static int is_ec_key_alg(const WCHAR *alg) {
    return wieq_ascii(alg, "ECDSA_P256") || wieq_ascii(alg, "ECDH_P256");
}

static void derive_deterministic_p256_key(KeySlot *ks) {
    BYTE seed[64];
    BYTE digest[32];
    u256 d;
    p256_aff G;
    DWORD counter = 0;
    size_t nlen = wlen(ks->name);
    size_t alen = wlen(ks->alg);

    G.x = P256_GX;
    G.y = P256_GY;

    do {
        SHA256_CTX ctx;
        sha256_init(&ctx);
        sha256_update(&ctx, (const BYTE *)"vibeOS-NCrypt-KSP-P256-v1", 25);
        write_u32_be(seed, g_key_entropy_counter++);
        write_u32_be(seed + 4, ks->gen);
        write_u32_be(seed + 8, counter++);
        sha256_update(&ctx, seed, 12);
        if (nlen > 0) sha256_update(&ctx, (const BYTE *)ks->name, nlen * sizeof(WCHAR));
        if (alen > 0) sha256_update(&ctx, (const BYTE *)ks->alg, alen * sizeof(WCHAR));
        sha256_final(&ctx, digest);
        u256_from_be(&d, digest);
    } while (u256_is_zero(&d) || u256_cmp(&d, &P256_N) >= 0);

    ks->priv = d;
    p256_mul(&ks->pub, &ks->priv, &G);
    ks->has_private = 1;
    ks->has_public = 1;
    ks->key_bits = 256;
    mem_zero(digest, sizeof(digest));
}

static PropEntry *find_prop(PropEntry *table, const WCHAR *name) {
    DWORD i;
    for (i = 0; i < MAX_PROPS; i++) {
        if (table[i].used && weq(table[i].name, name)) {
            return &table[i];
        }
    }
    return NULL;
}

static SECURITY_STATUS set_custom_prop(PropEntry *table, const WCHAR *name, const BYTE *val, DWORD len) {
    PropEntry *p = find_prop(table, name);
    DWORD i;
    if (len > MAX_PROP_VAL) return NTE_INVALID_PARAMETER;
    if (!p) {
        for (i = 0; i < MAX_PROPS; i++) {
            if (!table[i].used) {
                p = &table[i];
                break;
            }
        }
        if (!p) return NTE_NO_MEMORY;
        p->used = 1;
        wcopy(p->name, MAX_PROP_NAME, name);
    }
    p->len = len;
    if (len > 0 && val) {
        mem_copy(p->val, val, len);
    }
    return ERROR_SUCCESS;
}

static SECURITY_STATUS copy_prop_out(const BYTE *data, DWORD data_len, BYTE *pbOutput, DWORD cbOutput, DWORD *pcbResult) {
    *pcbResult = data_len;
    if (!pbOutput) {
        return ERROR_SUCCESS;
    }
    if (cbOutput < data_len) {
        return NTE_BUFFER_TOO_SMALL;
    }
    if (data_len > 0) {
        mem_copy(pbOutput, data, data_len);
    }
    return ERROR_SUCCESS;
}

/* =========================================================================
 * Exported ncrypt.dll API
 * ========================================================================= */

WASM_EXPORT SECURITY_STATUS NCryptOpenStorageProvider(
    NCRYPT_PROV_HANDLE *phProvider,
    const WCHAR *pszProviderName,
    DWORD dwFlags
) {
    DWORD i;
    ProviderSlot *slot = NULL;
    if (!phProvider) return NTE_INVALID_PARAMETER;
    if (dwFlags != 0) return NTE_BAD_FLAGS;
    if (pszProviderName && pszProviderName[0] != 0) {
        if (!wieq_ascii(pszProviderName, "Microsoft Software Key Storage Provider")) {
            return NTE_NOT_FOUND;
        }
    }
    for (i = 0; i < MAX_PROVIDERS; i++) {
        if (!g_providers[i].used) {
            slot = &g_providers[i];
            break;
        }
    }
    if (!slot) return NTE_NO_MEMORY;
    mem_zero(slot, sizeof(*slot));
    slot->used = 1;
    slot->gen = g_gen_counter++;
    wcopy_ascii(slot->name, MAX_OBJ_NAME, "Microsoft Software Key Storage Provider");
    *phProvider = make_handle(HANDLE_TAG_PROV, i, slot->gen);
    return ERROR_SUCCESS;
}

WASM_EXPORT SECURITY_STATUS NCryptEnumStorageProviders(
    DWORD *pdwProviderCount,
    NCryptProviderName **ppProviderList,
    DWORD dwFlags
) {
    NCryptProviderName *list;
    WCHAR *name;
    WCHAR *comment;
    if (!pdwProviderCount || !ppProviderList) return NTE_INVALID_PARAMETER;
    if ((dwFlags & ~NCRYPT_SILENT_FLAG) != 0) return NTE_BAD_FLAGS;
    list = (NCryptProviderName *)arena_alloc(sizeof(NCryptProviderName), 4u);
    name = arena_wstr("Microsoft Software Key Storage Provider");
    comment = arena_wstr("vibeOS Software Key Storage Provider");
    if (!list || !name || !comment) return NTE_NO_MEMORY;
    list[0].pszName = name;
    list[0].pszComment = comment;
    *pdwProviderCount = 1;
    *ppProviderList = list;
    return ERROR_SUCCESS;
}

WASM_EXPORT SECURITY_STATUS NCryptFreeBuffer(void *pvInput) {
    (void)pvInput;
    return ERROR_SUCCESS;
}

WASM_EXPORT SECURITY_STATUS NCryptFreeObject(NCRYPT_HANDLE hObject) {
    ProviderSlot *p = get_provider(hObject);
    KeySlot *k;
    SecretSlot *s;
    if (p) {
        mem_zero(p, sizeof(*p));
        return ERROR_SUCCESS;
    }
    k = get_key(hObject);
    if (k) {
        /* Persisted finalized keys remain in storage; free only clears transient handles */
        if (!k->persisted || !k->finalized) {
            mem_zero(k, sizeof(*k));
        }
        return ERROR_SUCCESS;
    }
    s = get_secret(hObject);
    if (s) {
        mem_zero(s, sizeof(*s));
        return ERROR_SUCCESS;
    }
    return NTE_INVALID_HANDLE;
}

WASM_EXPORT BOOL NCryptIsKeyHandle(NCRYPT_HANDLE hKey) {
    return get_key(hKey) != NULL ? TRUE : FALSE;
}

WASM_EXPORT SECURITY_STATUS NCryptIsAlgSupported(
    NCRYPT_PROV_HANDLE hProvider,
    const WCHAR *pszAlgId,
    DWORD dwFlags
) {
    if (!get_provider(hProvider)) return NTE_INVALID_HANDLE;
    if (!pszAlgId || pszAlgId[0] == 0) return NTE_INVALID_PARAMETER;
    if ((dwFlags & ~NCRYPT_SILENT_FLAG) != 0) return NTE_BAD_FLAGS;
    return is_supported_alg(pszAlgId) ? ERROR_SUCCESS : NTE_NOT_SUPPORTED;
}

WASM_EXPORT SECURITY_STATUS NCryptEnumAlgorithms(
    NCRYPT_PROV_HANDLE hProvider,
    DWORD dwAlgOperations,
    DWORD *pdwAlgCount,
    NCryptAlgorithmName **ppAlgList,
    DWORD dwFlags
) {
    static const struct {
        const char *name;
        DWORD cls;
        DWORD ops;
    } ALGS[3] = {
        { "ECDSA_P256", NCRYPT_SIGNATURE_OPERATION,        NCRYPT_SIGNATURE_OPERATION },
        { "ECDH_P256",  NCRYPT_SECRET_AGREEMENT_OPERATION, NCRYPT_SECRET_AGREEMENT_OPERATION },
        { "SHA256",     NCRYPT_HASH_OPERATION,             NCRYPT_HASH_OPERATION }
    };
    DWORD count = 0;
    DWORD i;
    NCryptAlgorithmName *list;
    DWORD idx = 0;

    if (!get_provider(hProvider)) return NTE_INVALID_HANDLE;
    if (!pdwAlgCount || !ppAlgList) return NTE_INVALID_PARAMETER;
    if ((dwFlags & ~NCRYPT_SILENT_FLAG) != 0) return NTE_BAD_FLAGS;

    for (i = 0; i < 3u; i++) {
        if (dwAlgOperations == 0 || (dwAlgOperations & ALGS[i].ops) != 0) {
            count++;
        }
    }
    if (count == 0) {
        *pdwAlgCount = 0;
        *ppAlgList = NULL;
        return NTE_NOT_FOUND;
    }
    list = (NCryptAlgorithmName *)arena_alloc(count * sizeof(NCryptAlgorithmName), 4u);
    if (!list) return NTE_NO_MEMORY;
    for (i = 0; i < 3u; i++) {
        if (dwAlgOperations == 0 || (dwAlgOperations & ALGS[i].ops) != 0) {
            WCHAR *nm = arena_wstr(ALGS[i].name);
            if (!nm) return NTE_NO_MEMORY;
            list[idx].pszName = nm;
            list[idx].dwClass = ALGS[i].cls;
            list[idx].dwAlgOperations = ALGS[i].ops;
            list[idx].dwFlags = 0;
            idx++;
        }
    }
    *pdwAlgCount = count;
    *ppAlgList = list;
    return ERROR_SUCCESS;
}

WASM_EXPORT SECURITY_STATUS NCryptCreatePersistedKey(
    NCRYPT_PROV_HANDLE hProvider,
    NCRYPT_KEY_HANDLE *phKey,
    const WCHAR *pszAlgId,
    const WCHAR *pszKeyName,
    DWORD dwLegacyKeySpec,
    DWORD dwFlags
) {
    DWORD i;
    KeySlot *slot = NULL;
    if (!get_provider(hProvider)) return NTE_INVALID_HANDLE;
    if (!phKey || !pszAlgId || pszAlgId[0] == 0) return NTE_INVALID_PARAMETER;
    if (!is_ec_key_alg(pszAlgId)) return NTE_NOT_SUPPORTED;

    if (pszKeyName && pszKeyName[0] != 0) {
        for (i = 0; i < MAX_KEYS; i++) {
            if (g_keys[i].used && g_keys[i].persisted && weq(g_keys[i].name, pszKeyName)) {
                if ((dwFlags & NCRYPT_OVERWRITE_KEY_FLAG) == 0) {
                    return NTE_EXISTS;
                }
                mem_zero(&g_keys[i], sizeof(g_keys[i]));
                slot = &g_keys[i];
                break;
            }
        }
    }
    if (!slot) {
        for (i = 0; i < MAX_KEYS; i++) {
            if (!g_keys[i].used) {
                slot = &g_keys[i];
                break;
            }
        }
    }
    if (!slot) return NTE_NO_MEMORY;

    mem_zero(slot, sizeof(*slot));
    slot->used = 1;
    slot->persisted = (pszKeyName && pszKeyName[0] != 0) ? 1 : 0;
    slot->finalized = 0;
    slot->gen = g_gen_counter++;
    slot->hProvider = hProvider;
    slot->legacy_spec = dwLegacyKeySpec;
    slot->flags = dwFlags;
    slot->export_policy = 0;
    slot->key_usage = NCRYPT_ALLOW_ALL_USAGES;
    slot->key_bits = 256;
    if (wieq_ascii(pszAlgId, "ECDSA_P256")) {
        wcopy_ascii(slot->alg, MAX_ALG_NAME, "ECDSA_P256");
    } else {
        wcopy_ascii(slot->alg, MAX_ALG_NAME, "ECDH_P256");
    }
    if (pszKeyName && pszKeyName[0] != 0) {
        wcopy(slot->name, MAX_OBJ_NAME, pszKeyName);
    }
    *phKey = make_handle(HANDLE_TAG_KEY, i, slot->gen);
    return ERROR_SUCCESS;
}

WASM_EXPORT SECURITY_STATUS NCryptOpenKey(
    NCRYPT_PROV_HANDLE hProvider,
    NCRYPT_KEY_HANDLE *phKey,
    const WCHAR *pszKeyName,
    DWORD dwLegacyKeySpec,
    DWORD dwFlags
) {
    DWORD i;
    (void)dwLegacyKeySpec;
    if (!get_provider(hProvider)) return NTE_INVALID_HANDLE;
    if (!phKey || !pszKeyName || pszKeyName[0] == 0) return NTE_INVALID_PARAMETER;
    if ((dwFlags & ~(NCRYPT_MACHINE_KEY_FLAG | NCRYPT_SILENT_FLAG)) != 0) return NTE_BAD_FLAGS;
    for (i = 0; i < MAX_KEYS; i++) {
        if (g_keys[i].used && g_keys[i].persisted && g_keys[i].finalized && weq(g_keys[i].name, pszKeyName)) {
            *phKey = make_handle(HANDLE_TAG_KEY, i, g_keys[i].gen);
            return ERROR_SUCCESS;
        }
    }
    return NTE_NOT_FOUND;
}

WASM_EXPORT SECURITY_STATUS NCryptFinalizeKey(NCRYPT_KEY_HANDLE hKey, DWORD dwFlags) {
    KeySlot *ks = get_key(hKey);
    if (!ks) return NTE_INVALID_HANDLE;
    if ((dwFlags & ~(NCRYPT_SILENT_FLAG | NCRYPT_PERSIST_FLAG | NCRYPT_PERSIST_ONLY_FLAG)) != 0) {
        return NTE_BAD_FLAGS;
    }
    if (ks->finalized) return NTE_BAD_KEY_STATE;
    if (!ks->has_private && !ks->has_public) {
        derive_deterministic_p256_key(ks);
    }
    ks->finalized = 1;
    return ERROR_SUCCESS;
}

WASM_EXPORT SECURITY_STATUS NCryptDeleteKey(NCRYPT_KEY_HANDLE hKey, DWORD dwFlags) {
    KeySlot *ks = get_key(hKey);
    if (!ks) return NTE_INVALID_HANDLE;
    if ((dwFlags & ~NCRYPT_SILENT_FLAG) != 0) return NTE_BAD_FLAGS;
    mem_zero(ks, sizeof(*ks));
    return ERROR_SUCCESS;
}

WASM_EXPORT SECURITY_STATUS NCryptEnumKeys(
    NCRYPT_PROV_HANDLE hProvider,
    const WCHAR *pszScope,
    NCryptKeyName **ppKeyName,
    void **ppEnumState,
    DWORD dwFlags
) {
    DWORD idx;
    (void)pszScope;
    if (!get_provider(hProvider)) return NTE_INVALID_HANDLE;
    if (!ppKeyName || !ppEnumState) return NTE_INVALID_PARAMETER;
    if ((dwFlags & ~(NCRYPT_MACHINE_KEY_FLAG | NCRYPT_SILENT_FLAG)) != 0) return NTE_BAD_FLAGS;

    idx = (DWORD)(uintptr_t)(*ppEnumState);
    while (idx < MAX_KEYS) {
        if (g_keys[idx].used && g_keys[idx].persisted && g_keys[idx].finalized) {
            NCryptKeyName *kn = (NCryptKeyName *)arena_alloc(sizeof(NCryptKeyName), 4u);
            WCHAR *nm = arena_wstr_copy(g_keys[idx].name);
            WCHAR *alg = arena_wstr_copy(g_keys[idx].alg);
            if (!kn || !nm || !alg) return NTE_NO_MEMORY;
            kn->pszName = nm;
            kn->pszAlgid = alg;
            kn->dwLegacyKeySpec = g_keys[idx].legacy_spec;
            kn->dwFlags = g_keys[idx].flags;
            *ppKeyName = kn;
            *ppEnumState = (void *)(uintptr_t)(idx + 1u);
            return ERROR_SUCCESS;
        }
        idx++;
    }
    return NTE_NOT_FOUND;
}

WASM_EXPORT SECURITY_STATUS NCryptGetProperty(
    NCRYPT_HANDLE hObject,
    const WCHAR *pszProperty,
    BYTE *pbOutput,
    DWORD cbOutput,
    DWORD *pcbResult,
    DWORD dwFlags
) {
    ProviderSlot *p;
    KeySlot *k;
    PropEntry *custom;
    BYTE tmp[4];

    if (!pszProperty || !pcbResult) return NTE_INVALID_PARAMETER;
    if ((dwFlags & ~(NCRYPT_SILENT_FLAG | NCRYPT_PERSIST_ONLY_FLAG | NCRYPT_PERSIST_FLAG)) != 0) {
        return NTE_BAD_FLAGS;
    }

    p = get_provider(hObject);
    if (p) {
        custom = find_prop(p->props, pszProperty);
        if (custom) {
            return copy_prop_out(custom->val, custom->len, pbOutput, cbOutput, pcbResult);
        }
        if (weq_ascii(pszProperty, "Name")) {
            return copy_prop_out((const BYTE *)p->name, (DWORD)((wlen(p->name) + 1u) * sizeof(WCHAR)), pbOutput, cbOutput, pcbResult);
        }
        if (weq_ascii(pszProperty, "Implementation Type")) {
            write_u32_le(tmp, NCRYPT_IMPL_SOFTWARE_FLAG);
            return copy_prop_out(tmp, 4, pbOutput, cbOutput, pcbResult);
        }
        if (weq_ascii(pszProperty, "Max Name Length")) {
            write_u32_le(tmp, MAX_OBJ_NAME - 1u);
            return copy_prop_out(tmp, 4, pbOutput, cbOutput, pcbResult);
        }
        return NTE_NOT_FOUND;
    }

    k = get_key(hObject);
    if (k) {
        custom = find_prop(k->props, pszProperty);
        if (custom) {
            return copy_prop_out(custom->val, custom->len, pbOutput, cbOutput, pcbResult);
        }
        if (weq_ascii(pszProperty, "Name") || weq_ascii(pszProperty, "Unique Name")) {
            return copy_prop_out((const BYTE *)k->name, (DWORD)((wlen(k->name) + 1u) * sizeof(WCHAR)), pbOutput, cbOutput, pcbResult);
        }
        if (weq_ascii(pszProperty, "Algorithm Name")) {
            return copy_prop_out((const BYTE *)k->alg, (DWORD)((wlen(k->alg) + 1u) * sizeof(WCHAR)), pbOutput, cbOutput, pcbResult);
        }
        if (weq_ascii(pszProperty, "Algorithm Group")) {
            static const WCHAR grp_ecdsa[] = {'E','C','D','S','A',0};
            static const WCHAR grp_ecdh[]  = {'E','C','D','H',0};
            const WCHAR *g = weq_ascii(k->alg, "ECDSA_P256") ? grp_ecdsa : grp_ecdh;
            return copy_prop_out((const BYTE *)g, (DWORD)((wlen(g) + 1u) * sizeof(WCHAR)), pbOutput, cbOutput, pcbResult);
        }
        if (weq_ascii(pszProperty, "Length") || weq_ascii(pszProperty, "Key Length")) {
            write_u32_le(tmp, k->key_bits);
            return copy_prop_out(tmp, 4, pbOutput, cbOutput, pcbResult);
        }
        if (weq_ascii(pszProperty, "Block Length")) {
            write_u32_le(tmp, 256u);
            return copy_prop_out(tmp, 4, pbOutput, cbOutput, pcbResult);
        }
        if (weq_ascii(pszProperty, "Export Policy")) {
            write_u32_le(tmp, k->export_policy);
            return copy_prop_out(tmp, 4, pbOutput, cbOutput, pcbResult);
        }
        if (weq_ascii(pszProperty, "Key Usage")) {
            write_u32_le(tmp, k->key_usage);
            return copy_prop_out(tmp, 4, pbOutput, cbOutput, pcbResult);
        }
        if (weq_ascii(pszProperty, "Provider Handle")) {
            write_u32_le(tmp, k->hProvider);
            return copy_prop_out(tmp, 4, pbOutput, cbOutput, pcbResult);
        }
        return NTE_NOT_FOUND;
    }

    return NTE_INVALID_HANDLE;
}

WASM_EXPORT SECURITY_STATUS NCryptSetProperty(
    NCRYPT_HANDLE hObject,
    const WCHAR *pszProperty,
    const BYTE *pbInput,
    DWORD cbInput,
    DWORD dwFlags
) {
    ProviderSlot *p;
    KeySlot *k;

    if (!pszProperty) return NTE_INVALID_PARAMETER;
    if ((dwFlags & ~(NCRYPT_SILENT_FLAG | NCRYPT_PERSIST_ONLY_FLAG | NCRYPT_PERSIST_FLAG)) != 0) {
        return NTE_BAD_FLAGS;
    }

    p = get_provider(hObject);
    if (p) {
        return set_custom_prop(p->props, pszProperty, pbInput, cbInput);
    }

    k = get_key(hObject);
    if (k) {
        if (weq_ascii(pszProperty, "Export Policy")) {
            if (!pbInput || cbInput < 4u) return NTE_INVALID_PARAMETER;
            if (k->finalized) return NTE_BAD_KEY_STATE;
            k->export_policy = read_u32_le(pbInput);
            return ERROR_SUCCESS;
        }
        if (weq_ascii(pszProperty, "Key Usage")) {
            if (!pbInput || cbInput < 4u) return NTE_INVALID_PARAMETER;
            if (k->finalized) return NTE_BAD_KEY_STATE;
            k->key_usage = read_u32_le(pbInput);
            return ERROR_SUCCESS;
        }
        if (weq_ascii(pszProperty, "Length")) {
            DWORD bits;
            if (!pbInput || cbInput < 4u) return NTE_INVALID_PARAMETER;
            if (k->finalized) return NTE_BAD_KEY_STATE;
            bits = read_u32_le(pbInput);
            if (bits != 256u) return NTE_NOT_SUPPORTED;
            k->key_bits = bits;
            return ERROR_SUCCESS;
        }
        return set_custom_prop(k->props, pszProperty, pbInput, cbInput);
    }

    return NTE_INVALID_HANDLE;
}

WASM_EXPORT SECURITY_STATUS NCryptSignHash(
    NCRYPT_KEY_HANDLE hKey,
    void *pPaddingInfo,
    const BYTE *pbHashValue,
    DWORD cbHashValue,
    BYTE *pbSignature,
    DWORD cbSignature,
    DWORD *pcbResult,
    DWORD dwFlags
) {
    KeySlot *ks = get_key(hKey);
    BYTE hash[32];
    (void)pPaddingInfo;
    if (!ks) return NTE_INVALID_HANDLE;
    if (!pcbResult) return NTE_INVALID_PARAMETER;
    if ((dwFlags & ~NCRYPT_SILENT_FLAG) != 0) return NTE_BAD_FLAGS;
    if (!ks->finalized || !ks->has_private) return NTE_BAD_KEY_STATE;
    if (!weq_ascii(ks->alg, "ECDSA_P256")) return NTE_BAD_ALGID;
    if ((ks->key_usage & NCRYPT_ALLOW_SIGNING_FLAG) == 0) return NTE_BAD_KEY_STATE;

    *pcbResult = 64u;
    if (!pbSignature) return ERROR_SUCCESS;
    if (cbSignature < 64u) return NTE_BUFFER_TOO_SMALL;
    if (!pbHashValue || cbHashValue != 32u) return NTE_BAD_LEN;

    mem_copy(hash, pbHashValue, 32u);
    if (!p256_ecdsa_sign(&ks->priv, hash, pbSignature)) {
        return NTE_INTERNAL_ERROR;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT SECURITY_STATUS NCryptVerifySignature(
    NCRYPT_KEY_HANDLE hKey,
    void *pPaddingInfo,
    const BYTE *pbHashValue,
    DWORD cbHashValue,
    const BYTE *pbSignature,
    DWORD cbSignature,
    DWORD dwFlags
) {
    KeySlot *ks = get_key(hKey);
    BYTE hash[32];
    (void)pPaddingInfo;
    if (!ks) return NTE_INVALID_HANDLE;
    if ((dwFlags & ~NCRYPT_SILENT_FLAG) != 0) return NTE_BAD_FLAGS;
    if (!ks->finalized || !ks->has_public) return NTE_BAD_KEY_STATE;
    if (!weq_ascii(ks->alg, "ECDSA_P256")) return NTE_BAD_ALGID;
    if (!pbHashValue || cbHashValue != 32u) return NTE_BAD_LEN;
    if (!pbSignature || cbSignature != 64u) return NTE_BAD_SIGNATURE;

    mem_copy(hash, pbHashValue, 32u);
    return p256_ecdsa_verify(&ks->pub, hash, pbSignature) ? ERROR_SUCCESS : NTE_BAD_SIGNATURE;
}

WASM_EXPORT SECURITY_STATUS NCryptSecretAgreement(
    NCRYPT_KEY_HANDLE hPrivKey,
    NCRYPT_KEY_HANDLE hPubKey,
    NCRYPT_SECRET_HANDLE *phAgreedSecret,
    DWORD dwFlags
) {
    KeySlot *privk = get_key(hPrivKey);
    KeySlot *pubk = get_key(hPubKey);
    p256_aff shared;
    DWORD i;
    SecretSlot *slot = NULL;

    if (!privk || !pubk) return NTE_INVALID_HANDLE;
    if (!phAgreedSecret) return NTE_INVALID_PARAMETER;
    if ((dwFlags & ~NCRYPT_SILENT_FLAG) != 0) return NTE_BAD_FLAGS;
    if (!privk->finalized || !privk->has_private || !pubk->finalized || !pubk->has_public) {
        return NTE_BAD_KEY_STATE;
    }
    if (!weq_ascii(privk->alg, "ECDH_P256") || !weq_ascii(pubk->alg, "ECDH_P256")) {
        return NTE_BAD_ALGID;
    }
    if ((privk->key_usage & NCRYPT_ALLOW_KEY_AGREEMENT_FLAG) == 0) {
        return NTE_BAD_KEY_STATE;
    }
    if (!p256_is_on_curve(&pubk->pub)) {
        return NTE_BAD_DATA;
    }
    if (!p256_mul(&shared, &privk->priv, &pubk->pub)) {
        return NTE_INTERNAL_ERROR;
    }

    for (i = 0; i < MAX_SECRETS; i++) {
        if (!g_secrets[i].used) {
            slot = &g_secrets[i];
            break;
        }
    }
    if (!slot) return NTE_NO_MEMORY;
    slot->used = 1;
    slot->gen = g_gen_counter++;
    slot->secret_len = 32u;
    u256_to_be(slot->secret, &shared.x);
    *phAgreedSecret = make_handle(HANDLE_TAG_SEC, i, slot->gen);
    return ERROR_SUCCESS;
}

WASM_EXPORT SECURITY_STATUS NCryptDeriveKey(
    NCRYPT_SECRET_HANDLE hSharedSecret,
    const WCHAR *pwszKDF,
    BCryptBufferDesc *pParameterList,
    BYTE *pbDerivedKey,
    DWORD cbDerivedKey,
    DWORD *pcbResult,
    DWORD dwFlags
) {
    SecretSlot *ss = get_secret(hSharedSecret);
    const BYTE *prepend = NULL;
    DWORD prepend_len = 0;
    const BYTE *append = NULL;
    DWORD append_len = 0;
    const BYTE *salt = NULL;
    DWORD salt_len = 0;
    const BYTE *info = NULL;
    DWORD info_len = 0;
    DWORD i;

    if (!ss) return NTE_INVALID_HANDLE;
    if (!pwszKDF || !pcbResult) return NTE_INVALID_PARAMETER;
    if ((dwFlags & ~NCRYPT_SILENT_FLAG) != 0) return NTE_BAD_FLAGS;

    if (pParameterList && pParameterList->pBuffers) {
        for (i = 0; i < pParameterList->cBuffers; i++) {
            BCryptBuffer *b = &pParameterList->pBuffers[i];
            if (b->BufferType == KDF_SECRET_PREPEND) {
                prepend = (const BYTE *)b->pvBuffer;
                prepend_len = b->cbBuffer;
            } else if (b->BufferType == KDF_SECRET_APPEND) {
                append = (const BYTE *)b->pvBuffer;
                append_len = b->cbBuffer;
            } else if (b->BufferType == KDF_HKDF_SALT || b->BufferType == KDF_HMAC_KEY) {
                salt = (const BYTE *)b->pvBuffer;
                salt_len = b->cbBuffer;
            } else if (b->BufferType == KDF_HKDF_INFO) {
                info = (const BYTE *)b->pvBuffer;
                info_len = b->cbBuffer;
            }
        }
    }

    if (wieq_ascii(pwszKDF, "RAW_SECRET")) {
        *pcbResult = ss->secret_len;
        if (!pbDerivedKey) return ERROR_SUCCESS;
        if (cbDerivedKey < ss->secret_len) return NTE_BUFFER_TOO_SMALL;
        /* CNG returns RAW_SECRET in little-endian byte order */
        for (i = 0; i < ss->secret_len; i++) {
            pbDerivedKey[i] = ss->secret[ss->secret_len - 1u - i];
        }
        return ERROR_SUCCESS;
    }

    if (wieq_ascii(pwszKDF, "HASH")) {
        SHA256_CTX ctx;
        *pcbResult = 32u;
        if (!pbDerivedKey) return ERROR_SUCCESS;
        if (cbDerivedKey < 32u) return NTE_BUFFER_TOO_SMALL;
        sha256_init(&ctx);
        if (prepend && prepend_len > 0) sha256_update(&ctx, prepend, prepend_len);
        sha256_update(&ctx, ss->secret, ss->secret_len);
        if (append && append_len > 0) sha256_update(&ctx, append, append_len);
        sha256_final(&ctx, pbDerivedKey);
        return ERROR_SUCCESS;
    }

    if (wieq_ascii(pwszKDF, "HMAC")) {
        HMAC_SHA256_CTX hctx;
        *pcbResult = 32u;
        if (!pbDerivedKey) return ERROR_SUCCESS;
        if (cbDerivedKey < 32u) return NTE_BUFFER_TOO_SMALL;
        hmac_sha256_init(&hctx, salt ? salt : ss->secret, salt ? salt_len : ss->secret_len);
        if (prepend && prepend_len > 0) hmac_sha256_update(&hctx, prepend, prepend_len);
        hmac_sha256_update(&hctx, ss->secret, ss->secret_len);
        if (append && append_len > 0) hmac_sha256_update(&hctx, append, append_len);
        hmac_sha256_final(&hctx, pbDerivedKey);
        return ERROR_SUCCESS;
    }

    if (wieq_ascii(pwszKDF, "HKDF")) {
        if (!pbDerivedKey) {
            *pcbResult = cbDerivedKey > 0 ? cbDerivedKey : 32u;
            return ERROR_SUCCESS;
        }
        if (cbDerivedKey == 0) return NTE_BUFFER_TOO_SMALL;
        *pcbResult = cbDerivedKey;
        hkdf_sha256(salt, salt_len, ss->secret, ss->secret_len, info, info_len, pbDerivedKey, cbDerivedKey);
        return ERROR_SUCCESS;
    }

    return NTE_NOT_SUPPORTED;
}

WASM_EXPORT SECURITY_STATUS NCryptExportKey(
    NCRYPT_KEY_HANDLE hKey,
    NCRYPT_KEY_HANDLE hExportKey,
    const WCHAR *pszBlobType,
    BCryptBufferDesc *pParameterList,
    BYTE *pbOutput,
    DWORD cbOutput,
    DWORD *pcbResult,
    DWORD dwFlags
) {
    KeySlot *ks = get_key(hKey);
    int is_priv = 0;
    DWORD needed;
    DWORD magic;
    (void)pParameterList;

    if (!ks) return NTE_INVALID_HANDLE;
    if (hExportKey != 0) return NTE_NOT_SUPPORTED;
    if (!pszBlobType || !pcbResult) return NTE_INVALID_PARAMETER;
    if ((dwFlags & ~NCRYPT_SILENT_FLAG) != 0) return NTE_BAD_FLAGS;
    if (!ks->finalized) return NTE_BAD_KEY_STATE;

    if (wieq_ascii(pszBlobType, "ECCPUBLICBLOB")) {
        is_priv = 0;
        needed = 8u + 64u;
    } else if (wieq_ascii(pszBlobType, "ECCPRIVATEBLOB")) {
        is_priv = 1;
        needed = 8u + 96u;
        if (!ks->has_private) return NTE_BAD_KEY_STATE;
        if ((ks->export_policy & (NCRYPT_ALLOW_EXPORT_FLAG | NCRYPT_ALLOW_PLAINTEXT_EXPORT_FLAG)) !=
            (NCRYPT_ALLOW_EXPORT_FLAG | NCRYPT_ALLOW_PLAINTEXT_EXPORT_FLAG)) {
            return NTE_BAD_KEY_STATE;
        }
    } else {
        return NTE_NOT_SUPPORTED;
    }

    *pcbResult = needed;
    if (!pbOutput) return ERROR_SUCCESS;
    if (cbOutput < needed) return NTE_BUFFER_TOO_SMALL;

    if (weq_ascii(ks->alg, "ECDSA_P256")) {
        magic = is_priv ? BCRYPT_ECDSA_PRIVATE_P256_MAGIC : BCRYPT_ECDSA_PUBLIC_P256_MAGIC;
    } else {
        magic = is_priv ? BCRYPT_ECDH_PRIVATE_P256_MAGIC : BCRYPT_ECDH_PUBLIC_P256_MAGIC;
    }
    write_u32_le(pbOutput, magic);
    write_u32_le(pbOutput + 4, 32u);
    u256_to_be(pbOutput + 8, &ks->pub.x);
    u256_to_be(pbOutput + 40, &ks->pub.y);
    if (is_priv) {
        u256_to_be(pbOutput + 72, &ks->priv);
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT SECURITY_STATUS NCryptImportKey(
    NCRYPT_PROV_HANDLE hProvider,
    NCRYPT_KEY_HANDLE hImportKey,
    const WCHAR *pszBlobType,
    BCryptBufferDesc *pParameterList,
    NCRYPT_KEY_HANDLE *phKey,
    const BYTE *pbData,
    DWORD cbData,
    DWORD dwFlags
) {
    DWORD magic, cbKey, i;
    int is_priv = 0;
    const char *alg = NULL;
    KeySlot *slot = NULL;
    p256_aff pt;
    u256 priv = U256_ZERO;
    (void)pParameterList;

    if (!get_provider(hProvider)) return NTE_INVALID_HANDLE;
    if (hImportKey != 0) return NTE_NOT_SUPPORTED;
    if (!pszBlobType || !phKey || !pbData || cbData < 8u) return NTE_INVALID_PARAMETER;

    magic = read_u32_le(pbData);
    cbKey = read_u32_le(pbData + 4);
    if (cbKey != 32u) return NTE_BAD_DATA;

    if (wieq_ascii(pszBlobType, "ECCPUBLICBLOB")) {
        if (cbData < 72u) return NTE_BAD_DATA;
        if (magic == BCRYPT_ECDSA_PUBLIC_P256_MAGIC) alg = "ECDSA_P256";
        else if (magic == BCRYPT_ECDH_PUBLIC_P256_MAGIC) alg = "ECDH_P256";
        else return NTE_BAD_DATA;
        is_priv = 0;
    } else if (wieq_ascii(pszBlobType, "ECCPRIVATEBLOB")) {
        if (cbData < 104u) return NTE_BAD_DATA;
        if (magic == BCRYPT_ECDSA_PRIVATE_P256_MAGIC) alg = "ECDSA_P256";
        else if (magic == BCRYPT_ECDH_PRIVATE_P256_MAGIC) alg = "ECDH_P256";
        else return NTE_BAD_DATA;
        is_priv = 1;
    } else {
        return NTE_NOT_SUPPORTED;
    }

    u256_from_be(&pt.x, pbData + 8);
    u256_from_be(&pt.y, pbData + 40);
    if (!p256_is_on_curve(&pt)) return NTE_BAD_DATA;

    if (is_priv) {
        p256_aff G, check;
        u256_from_be(&priv, pbData + 72);
        if (u256_is_zero(&priv) || u256_cmp(&priv, &P256_N) >= 0) return NTE_BAD_DATA;
        G.x = P256_GX;
        G.y = P256_GY;
        if (!p256_mul(&check, &priv, &G)) return NTE_BAD_DATA;
        if (u256_cmp(&check.x, &pt.x) != 0 || u256_cmp(&check.y, &pt.y) != 0) {
            return NTE_BAD_DATA;
        }
    }

    for (i = 0; i < MAX_KEYS; i++) {
        if (!g_keys[i].used) {
            slot = &g_keys[i];
            break;
        }
    }
    if (!slot) return NTE_NO_MEMORY;

    mem_zero(slot, sizeof(*slot));
    slot->used = 1;
    slot->persisted = 0;
    slot->finalized = (dwFlags & NCRYPT_DO_NOT_FINALIZE_FLAG) ? 0 : 1;
    slot->has_public = 1;
    slot->has_private = is_priv;
    slot->gen = g_gen_counter++;
    slot->hProvider = hProvider;
    slot->flags = dwFlags;
    slot->key_usage = NCRYPT_ALLOW_ALL_USAGES;
    slot->key_bits = 256;
    slot->export_policy = is_priv
        ? (NCRYPT_ALLOW_EXPORT_FLAG | NCRYPT_ALLOW_PLAINTEXT_EXPORT_FLAG)
        : 0;
    wcopy_ascii(slot->alg, MAX_ALG_NAME, alg);
    slot->pub = pt;
    if (is_priv) slot->priv = priv;

    *phKey = make_handle(HANDLE_TAG_KEY, i, slot->gen);
    return ERROR_SUCCESS;
}

/* Pure utility verification helper for direct constant-time digest checks */
WASM_EXPORT BOOL NCryptInternalSha256(const BYTE *data, DWORD len, BYTE out32[32]) {
    if (!out32) return FALSE;
    sha256_once(data, len, out32);
    return TRUE;
}

WASM_EXPORT BOOL NCryptInternalEqualCT(const BYTE *a, const BYTE *b, DWORD len) {
    if (!a || !b) return FALSE;
    return mem_eq_ct(a, b, len) ? TRUE : FALSE;
}
