/*
 * Modern Windows cryptui.dll / credui.dll / dpapi.dll core routines ported
 * to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK dpapi.h, wincrypt.h, wincred.h, and winerror.h:
 *     DATA_BLOB, CRYPTPROTECT_* flags, CRYPTPROTECTMEMORY_* flags and
 *     16-byte block size, CryptProtectData, CryptUnprotectData,
 *     CryptProtectMemory, CryptUnprotectMemory, CredUIParseUserNameA/W,
 *     CredParseUserNameA/W, CredPackAuthenticationBufferA/W,
 *     CRED_PACK_* flags, SEC_WINNT_AUTH_IDENTITY_EXW layout, and Win32
 *     error codes.
 *   - FIPS 180-4 (SHA-256) and RFC 2104 (HMAC-SHA256) with constant-time
 *     digest comparison.
 *   - Repo contracts cross-checked against src/nt/x86hle/modernWin32Dlls.ts
 *     and src/nt/x86hle/hostOffloadPack.ts.
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings.
 * Plain ASCII only. Static pools only. No fake UI or placeholder stubs.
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
typedef BYTE    *LPSTR;
typedef const BYTE *LPCSTR;
typedef WCHAR   *LPWSTR;
typedef const WCHAR *LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS              ((DWORD)0u)
#define ERROR_INVALID_DATA         ((DWORD)13u)
#define ERROR_OUTOFMEMORY          ((DWORD)14u)
#define ERROR_INVALID_PARAMETER    ((DWORD)87u)
#define ERROR_INSUFFICIENT_BUFFER  ((DWORD)122u)
#define ERROR_INVALID_ACCOUNT_NAME ((DWORD)1315u)
#define NTE_BAD_DATA               ((DWORD)0x80090005u)

/* ---- DPAPI flags (dpapi.h / wincrypt.h) ---- */

#define CRYPTPROTECT_UI_FORBIDDEN      0x00000001u
#define CRYPTPROTECT_LOCAL_MACHINE     0x00000004u
#define CRYPTPROTECT_CRED_SYNC         0x00000008u
#define CRYPTPROTECT_AUDIT             0x00000010u
#define CRYPTPROTECT_NO_RECOVERY       0x00000020u
#define CRYPTPROTECT_VERIFY_PROTECTION 0x00000040u
#define CRYPTPROTECT_CRED_REGENERATE   0x00000080u

#define CRYPTPROTECT_KNOWN_FLAGS ( \
    CRYPTPROTECT_UI_FORBIDDEN | \
    CRYPTPROTECT_LOCAL_MACHINE | \
    CRYPTPROTECT_CRED_SYNC | \
    CRYPTPROTECT_AUDIT | \
    CRYPTPROTECT_NO_RECOVERY | \
    CRYPTPROTECT_VERIFY_PROTECTION | \
    CRYPTPROTECT_CRED_REGENERATE)

#define CRYPTPROTECTMEMORY_BLOCK_SIZE    16u
#define CRYPTPROTECTMEMORY_SAME_PROCESS  0x00000000u
#define CRYPTPROTECTMEMORY_CROSS_PROCESS 0x00000001u
#define CRYPTPROTECTMEMORY_SAME_LOGON    0x00000002u

/* ---- Credential UI / CredAPI constants (wincred.h) ---- */

#define CRED_MAX_USERNAME_LENGTH           513u
#define CRED_MAX_DOMAIN_TARGET_NAME_LENGTH 337u
#define CREDUI_MAX_USERNAME_LENGTH         513u
#define CREDUI_MAX_DOMAIN_TARGET_LENGTH    337u
#define CREDUI_MAX_PASSWORD_LENGTH         256u

#define CRED_PACK_PROTECTED_CREDENTIALS   0x00000001u
#define CRED_PACK_ID_PROVIDER_CREDENTIALS 0x00000002u
#define CRED_PACK_GENERIC_CREDENTIALS     0x00000004u
#define CRED_PACK_WOW_BUFFER              0x00000008u

#define CRED_PACK_KNOWN_FLAGS ( \
    CRED_PACK_PROTECTED_CREDENTIALS | \
    CRED_PACK_ID_PROVIDER_CREDENTIALS | \
    CRED_PACK_GENERIC_CREDENTIALS | \
    CRED_PACK_WOW_BUFFER)

#define SEC_WINNT_AUTH_IDENTITY_VERSION   0x00000200u
#define SEC_WINNT_AUTH_IDENTITY_ANSI      0x00000001u
#define SEC_WINNT_AUTH_IDENTITY_UNICODE   0x00000002u
#define SEC_WINNT_AUTH_IDENTITY_PROTECTED 0x00000010u

#define CALG_SHA_256 0x0000800Cu

/* ---- DPAPI envelope format ---- */
/*
 * Fixed 36-byte header:
 *   [0..7]   magic ("VDP2\x01\x00\x00\x00")
 *   [8..11]  version (1, LE)
 *   [12..15] flags (CRYPTPROTECT_*, LE)
 *   [16..19] nonce_lo (LE)
 *   [20..23] nonce_hi (LE)
 *   [24..27] descr_byte_len (UTF-16LE bytes excluding null, LE)
 *   [28..31] plain_len (bytes, LE)
 *   [32..35] alg_tag (CALG_SHA_256, LE)
 * Variable body:
 *   [36 .. 36 + descr_byte_len)            description UTF-16LE bytes
 *   [36 + descr_byte_len .. +plain_len)    ciphertext (SHA-256 CTR XOR)
 * Fixed 32-byte trailer:
 *   HMAC-SHA256(mac_key, header || descr || ciphertext)
 */
#define DPAPI_HEADER_SIZE   36u
#define DPAPI_TAG_SIZE      32u
#define DPAPI_MIN_BLOB_SIZE (DPAPI_HEADER_SIZE + DPAPI_TAG_SIZE)
#define DPAPI_VERSION       1u
#define DPAPI_MAX_DESCR_CH  1024u
#define DPAPI_MAX_DATA_LEN  65536u
#define DPAPI_KEY_LEN       32u

static const BYTE g_dpapi_magic[8] = {
    'V', 'D', 'P', '2', 0x01u, 0x00u, 0x00u, 0x00u
};

/* Default 32-byte master key derived from ASCII seed string via SHA-256 on reset */
static const BYTE g_default_master_seed[32] = {
    'v','i','b','e','o','s','-','d','p','a','p','i','-',
    'm','a','s','t','e','r','-','k','e','y','-','s','e','e','d','-','v','1',0
};

/* ---- Public Win32 structures ---- */

typedef struct DATA_BLOB {
    DWORD cbData;
    BYTE *pbData;
} DATA_BLOB;

typedef struct DPAPI_BLOB_INFO {
    DWORD version;
    DWORD flags;
    DWORD nonce_lo;
    DWORD nonce_hi;
    DWORD descr_byte_len;
    DWORD plain_len;
    DWORD alg_tag;
    DWORD total_len;
} DPAPI_BLOB_INFO;

/* ---- Freestanding memory helpers ---- */

INTERNAL void dp_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n > 0u) {
        *p++ = val;
        n--;
    }
}

INTERNAL void dp_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n > 0u) {
        *d++ = *s++;
        n--;
    }
}

INTERNAL void dp_memzero(volatile void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    while (n > 0u) {
        *p++ = 0u;
        n--;
    }
}

INTERNAL int32_t dp_ct_equal(const BYTE *a, const BYTE *b, size_t n) {
    BYTE diff = 0u;
    for (size_t i = 0u; i < n; i++) {
        diff |= (BYTE)(a[i] ^ b[i]);
    }
    return diff == 0u ? 1 : 0;
}

INTERNAL DWORD dp_read_u32_le(const BYTE *p) {
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL void dp_write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL DWORD dp_read_u32_be(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) |
           ((DWORD)p[3]);
}

INTERNAL void dp_write_u32_be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD dp_rotr32(DWORD x, uint32_t n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL size_t dp_strlen_a(LPCSTR s, size_t max_len) {
    size_t i = 0u;
    if (!s) return 0u;
    while (i < max_len && s[i] != 0u) i++;
    return i;
}

INTERNAL size_t dp_strlen_w(LPCWSTR s, size_t max_chars) {
    size_t i = 0u;
    if (!s) return 0u;
    while (i < max_chars && s[i] != 0u) i++;
    return i;
}

/* ---- FIPS 180-4 SHA-256 ---- */

static const DWORD g_sha256_k[64] = {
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

typedef struct sha256_ctx {
    DWORD state[8];
    uint64_t bitlen;
    BYTE buf[64];
    size_t buflen;
} sha256_ctx;

INTERNAL void sha256_compress(sha256_ctx *ctx, const BYTE block[64]) {
    DWORD w[64];
    for (uint32_t i = 0u; i < 16u; i++) {
        w[i] = dp_read_u32_be(block + (size_t)i * 4u);
    }
    for (uint32_t i = 16u; i < 64u; i++) {
        DWORD s0 = dp_rotr32(w[i - 15u], 7u) ^ dp_rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3);
        DWORD s1 = dp_rotr32(w[i - 2u], 17u) ^ dp_rotr32(w[i - 2u], 19u) ^ (w[i - 2u] >> 10);
        w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
    }

    DWORD a = ctx->state[0];
    DWORD b = ctx->state[1];
    DWORD c = ctx->state[2];
    DWORD d = ctx->state[3];
    DWORD e = ctx->state[4];
    DWORD f = ctx->state[5];
    DWORD g = ctx->state[6];
    DWORD h = ctx->state[7];

    for (uint32_t i = 0u; i < 64u; i++) {
        DWORD S1 = dp_rotr32(e, 6u) ^ dp_rotr32(e, 11u) ^ dp_rotr32(e, 25u);
        DWORD ch = (e & f) ^ ((~e) & g);
        DWORD temp1 = h + S1 + ch + g_sha256_k[i] + w[i];
        DWORD S0 = dp_rotr32(a, 2u) ^ dp_rotr32(a, 13u) ^ dp_rotr32(a, 22u);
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

INTERNAL void sha256_init(sha256_ctx *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->bitlen = 0u;
    ctx->buflen = 0u;
}

INTERNAL void sha256_update(sha256_ctx *ctx, const BYTE *data, size_t len) {
    if (!data || len == 0u) return;
    ctx->bitlen += (uint64_t)len * 8u;
    size_t off = 0u;
    if (ctx->buflen > 0u) {
        size_t need = 64u - ctx->buflen;
        size_t take = len < need ? len : need;
        dp_memcpy(ctx->buf + ctx->buflen, data, take);
        ctx->buflen += take;
        off += take;
        if (ctx->buflen == 64u) {
            sha256_compress(ctx, ctx->buf);
            ctx->buflen = 0u;
        }
    }
    while (off + 64u <= len) {
        sha256_compress(ctx, data + off);
        off += 64u;
    }
    if (off < len) {
        size_t rem = len - off;
        dp_memcpy(ctx->buf, data + off, rem);
        ctx->buflen = rem;
    }
}

INTERNAL void sha256_final(sha256_ctx *ctx, BYTE out[32]) {
    ctx->buf[ctx->buflen++] = 0x80u;
    if (ctx->buflen > 56u) {
        dp_memset(ctx->buf + ctx->buflen, 0u, 64u - ctx->buflen);
        sha256_compress(ctx, ctx->buf);
        ctx->buflen = 0u;
    }
    dp_memset(ctx->buf + ctx->buflen, 0u, 56u - ctx->buflen);
    dp_write_u32_be(ctx->buf + 56u, (DWORD)(ctx->bitlen >> 32));
    dp_write_u32_be(ctx->buf + 60u, (DWORD)(ctx->bitlen & 0xFFFFFFFFu));
    sha256_compress(ctx, ctx->buf);
    for (uint32_t i = 0u; i < 8u; i++) {
        dp_write_u32_be(out + (size_t)i * 4u, ctx->state[i]);
    }
}

INTERNAL void sha256_oneshot(const BYTE *data, size_t len, BYTE out[32]) {
    sha256_ctx ctx;
    sha256_init(&ctx);
    sha256_update(&ctx, data, len);
    sha256_final(&ctx, out);
}

/* ---- RFC 2104 HMAC-SHA256 ---- */

typedef struct hmac_sha256_ctx {
    sha256_ctx inner;
    BYTE opad[64];
} hmac_sha256_ctx;

INTERNAL void hmac_sha256_init(hmac_sha256_ctx *ctx, const BYTE *key, size_t key_len) {
    BYTE kblock[64];
    BYTE ipad[64];
    dp_memset(kblock, 0u, 64u);
    if (key && key_len > 0u) {
        if (key_len > 64u) {
            sha256_oneshot(key, key_len, kblock);
        } else {
            dp_memcpy(kblock, key, key_len);
        }
    }
    for (size_t i = 0u; i < 64u; i++) {
        ipad[i] = (BYTE)(kblock[i] ^ 0x36u);
        ctx->opad[i] = (BYTE)(kblock[i] ^ 0x5cu);
    }
    sha256_init(&ctx->inner);
    sha256_update(&ctx->inner, ipad, 64u);
    dp_memzero(kblock, 64u);
    dp_memzero(ipad, 64u);
}

INTERNAL void hmac_sha256_update(hmac_sha256_ctx *ctx, const BYTE *data, size_t len) {
    sha256_update(&ctx->inner, data, len);
}

INTERNAL void hmac_sha256_final(hmac_sha256_ctx *ctx, BYTE out[32]) {
    BYTE inner_hash[32];
    sha256_final(&ctx->inner, inner_hash);
    sha256_ctx outer;
    sha256_init(&outer);
    sha256_update(&outer, ctx->opad, 64u);
    sha256_update(&outer, inner_hash, 32u);
    sha256_final(&outer, out);
    dp_memzero(inner_hash, 32u);
    dp_memzero(ctx->opad, 64u);
}

INTERNAL void hmac_sha256_oneshot(
    const BYTE *key, size_t key_len,
    const BYTE *msg, size_t msg_len,
    BYTE out[32])
{
    hmac_sha256_ctx ctx;
    hmac_sha256_init(&ctx, key, key_len);
    hmac_sha256_update(&ctx, msg, msg_len);
    hmac_sha256_final(&ctx, out);
}

/* ---- Static state and allocation pool (0 imports) ---- */

#define DPAPI_POOL_BYTES (256u * 1024u)
#define DPAPI_MAX_ALLOCS 128u

typedef struct pool_slot {
    DWORD offset;
    DWORD size;
    BYTE in_use;
} pool_slot;

static BYTE g_pool[DPAPI_POOL_BYTES];
static DWORD g_pool_cursor = 0u;
static pool_slot g_pool_slots[DPAPI_MAX_ALLOCS];

static BYTE g_master_key[DPAPI_KEY_LEN];
static BYTE g_state_initialized = 0u;
static DWORD g_last_error = ERROR_SUCCESS;
static DWORD g_nonce_lo = 1u;
static DWORD g_nonce_hi = 0x5A17C391u;

INTERNAL void dp_ensure_init(void) {
    if (g_state_initialized) return;
    sha256_oneshot(g_default_master_seed, sizeof(g_default_master_seed), g_master_key);
    g_nonce_lo = 1u;
    g_nonce_hi = 0x5A17C391u;
    g_last_error = ERROR_SUCCESS;
    g_state_initialized = 1u;
}

INTERNAL void dp_next_nonce(DWORD *lo, DWORD *hi) {
    dp_ensure_init();
    DWORD nlo = g_nonce_lo;
    DWORD nhi = g_nonce_hi;
    g_nonce_lo = nlo + 1u;
    if (g_nonce_lo == 0u) g_nonce_hi = nhi + 1u;
    /* Mix counter with Weyl-style multiplier for distinct nonce bytes */
    *lo = (nlo * 0x45D9F3Bu) ^ nhi;
    *hi = ((nlo + 0x9E3779B9u) * 0x119DE1F3u) ^ (nhi * 0x27D4EB2Du);
}

INTERNAL void *dp_alloc(DWORD size) {
    if (size == 0u) size = 1u;
    DWORD aligned = (size + 7u) & ~7u;
    /* First try to reuse a freed slot of adequate size */
    for (uint32_t i = 0u; i < DPAPI_MAX_ALLOCS; i++) {
        if (!g_pool_slots[i].in_use && g_pool_slots[i].size >= aligned) {
            g_pool_slots[i].in_use = 1u;
            return (void *)(g_pool + g_pool_slots[i].offset);
        }
    }
    if (aligned > DPAPI_POOL_BYTES - g_pool_cursor) {
        return NULL;
    }
    for (uint32_t i = 0u; i < DPAPI_MAX_ALLOCS; i++) {
        if (!g_pool_slots[i].in_use && g_pool_slots[i].size == 0u) {
            g_pool_slots[i].offset = g_pool_cursor;
            g_pool_slots[i].size = aligned;
            g_pool_slots[i].in_use = 1u;
            g_pool_cursor += aligned;
            return (void *)(g_pool + g_pool_slots[i].offset);
        }
    }
    return NULL;
}

INTERNAL BOOL dp_free(void *ptr) {
    if (!ptr) return TRUE;
    uintptr_t p = (uintptr_t)ptr;
    uintptr_t base = (uintptr_t)g_pool;
    if (p < base || p >= base + DPAPI_POOL_BYTES) return FALSE;
    DWORD off = (DWORD)(p - base);
    for (uint32_t i = 0u; i < DPAPI_MAX_ALLOCS; i++) {
        if (g_pool_slots[i].in_use && g_pool_slots[i].offset == off) {
            dp_memzero(g_pool + off, g_pool_slots[i].size);
            g_pool_slots[i].in_use = 0u;
            return TRUE;
        }
    }
    return FALSE;
}

/* ---- Key derivation and SHA-256 CTR stream cipher ---- */

INTERNAL void dp_derive_keys(
    DWORD flags,
    DWORD nonce_lo,
    DWORD nonce_hi,
    const BYTE *entropy,
    DWORD entropy_len,
    BYTE enc_key[32],
    BYTE mac_key[32])
{
    dp_ensure_init();
    BYTE hdr[20];
    DWORD scope = flags & CRYPTPROTECT_LOCAL_MACHINE;
    dp_write_u32_le(hdr + 0u, scope);
    dp_write_u32_le(hdr + 4u, nonce_lo);
    dp_write_u32_le(hdr + 8u, nonce_hi);
    dp_write_u32_le(hdr + 12u, flags);
    dp_write_u32_le(hdr + 16u, entropy_len);

    static const BYTE enc_label[4] = { 'E', 'N', 'C', 0x01u };
    static const BYTE mac_label[4] = { 'M', 'A', 'C', 0x02u };

    hmac_sha256_ctx ctx;
    hmac_sha256_init(&ctx, g_master_key, DPAPI_KEY_LEN);
    hmac_sha256_update(&ctx, enc_label, 4u);
    hmac_sha256_update(&ctx, hdr, 20u);
    if (entropy && entropy_len > 0u) {
        hmac_sha256_update(&ctx, entropy, entropy_len);
    }
    hmac_sha256_final(&ctx, enc_key);

    hmac_sha256_init(&ctx, g_master_key, DPAPI_KEY_LEN);
    hmac_sha256_update(&ctx, mac_label, 4u);
    hmac_sha256_update(&ctx, hdr, 20u);
    if (entropy && entropy_len > 0u) {
        hmac_sha256_update(&ctx, entropy, entropy_len);
    }
    hmac_sha256_final(&ctx, mac_key);
}

INTERNAL void dp_xor_ctr_stream(
    const BYTE key[32],
    DWORD nonce_lo,
    DWORD nonce_hi,
    const BYTE *in,
    BYTE *out,
    DWORD len)
{
    BYTE block_in[44];
    BYTE keystream[32];
    dp_memcpy(block_in, key, 32u);
    dp_write_u32_le(block_in + 32u, nonce_lo);
    dp_write_u32_le(block_in + 36u, nonce_hi);

    DWORD off = 0u;
    DWORD counter = 0u;
    while (off < len) {
        dp_write_u32_le(block_in + 40u, counter);
        sha256_oneshot(block_in, sizeof(block_in), keystream);
        DWORD chunk = len - off;
        if (chunk > 32u) chunk = 32u;
        for (DWORD i = 0u; i < chunk; i++) {
            out[off + i] = (BYTE)(in[off + i] ^ keystream[i]);
        }
        off += chunk;
        counter++;
    }
    dp_memzero(block_in, sizeof(block_in));
    dp_memzero(keystream, sizeof(keystream));
}

/* ---- Core DPAPI envelope pack/unpack ---- */

INTERNAL BOOL dp_protect_into(
    const BYTE *plain,
    DWORD plain_len,
    LPCWSTR descr,
    const BYTE *entropy,
    DWORD entropy_len,
    DWORD flags,
    BYTE *out_blob,
    DWORD out_cap,
    DWORD *out_len)
{
    if (!out_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (plain_len > 0u && !plain) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (entropy_len > 0u && !entropy) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (plain_len > DPAPI_MAX_DATA_LEN) {
        g_last_error = ERROR_OUTOFMEMORY;
        return FALSE;
    }

    size_t descr_chars = descr ? dp_strlen_w(descr, DPAPI_MAX_DESCR_CH) : 0u;
    DWORD descr_bytes = (DWORD)(descr_chars * 2u);
    DWORD body_len = DPAPI_HEADER_SIZE + descr_bytes + plain_len;
    DWORD total_len = body_len + DPAPI_TAG_SIZE;
    *out_len = total_len;

    if (!out_blob || out_cap < total_len) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }

    DWORD nonce_lo = 0u;
    DWORD nonce_hi = 0u;
    dp_next_nonce(&nonce_lo, &nonce_hi);

    BYTE enc_key[32];
    BYTE mac_key[32];
    dp_derive_keys(flags, nonce_lo, nonce_hi, entropy, entropy_len, enc_key, mac_key);

    /* Write fixed header */
    dp_memcpy(out_blob, g_dpapi_magic, 8u);
    dp_write_u32_le(out_blob + 8u, DPAPI_VERSION);
    dp_write_u32_le(out_blob + 12u, flags);
    dp_write_u32_le(out_blob + 16u, nonce_lo);
    dp_write_u32_le(out_blob + 20u, nonce_hi);
    dp_write_u32_le(out_blob + 24u, descr_bytes);
    dp_write_u32_le(out_blob + 28u, plain_len);
    dp_write_u32_le(out_blob + 32u, CALG_SHA_256);

    /* Write UTF-16LE description without null terminator */
    for (size_t i = 0u; i < descr_chars; i++) {
        WCHAR ch = descr[i];
        out_blob[DPAPI_HEADER_SIZE + i * 2u] = (BYTE)(ch & 0xFFu);
        out_blob[DPAPI_HEADER_SIZE + i * 2u + 1u] = (BYTE)((ch >> 8) & 0xFFu);
    }

    /* Encrypt payload in CTR mode */
    if (plain_len > 0u) {
        dp_xor_ctr_stream(
            enc_key,
            nonce_lo,
            nonce_hi,
            plain,
            out_blob + DPAPI_HEADER_SIZE + descr_bytes,
            plain_len);
    }

    /* Authenticate header + description + ciphertext */
    hmac_sha256_oneshot(mac_key, 32u, out_blob, body_len, out_blob + body_len);

    dp_memzero(enc_key, 32u);
    dp_memzero(mac_key, 32u);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

INTERNAL BOOL dp_parse_header(const BYTE *blob, DWORD blob_len, DPAPI_BLOB_INFO *info) {
    if (!blob || !info || blob_len < DPAPI_MIN_BLOB_SIZE) return FALSE;
    if (!dp_ct_equal(blob, g_dpapi_magic, 8u)) return FALSE;

    DWORD version = dp_read_u32_le(blob + 8u);
    if (version != DPAPI_VERSION) return FALSE;

    DWORD flags = dp_read_u32_le(blob + 12u);
    DWORD nonce_lo = dp_read_u32_le(blob + 16u);
    DWORD nonce_hi = dp_read_u32_le(blob + 20u);
    DWORD descr_bytes = dp_read_u32_le(blob + 24u);
    DWORD plain_len = dp_read_u32_le(blob + 28u);
    DWORD alg_tag = dp_read_u32_le(blob + 32u);

    if ((descr_bytes & 1u) != 0u) return FALSE;
    if (alg_tag != CALG_SHA_256) return FALSE;
    if (descr_bytes > DPAPI_MAX_DESCR_CH * 2u) return FALSE;
    if (plain_len > DPAPI_MAX_DATA_LEN) return FALSE;
    if (DPAPI_HEADER_SIZE + descr_bytes + plain_len + DPAPI_TAG_SIZE != blob_len) {
        return FALSE;
    }

    info->version = version;
    info->flags = flags;
    info->nonce_lo = nonce_lo;
    info->nonce_hi = nonce_hi;
    info->descr_byte_len = descr_bytes;
    info->plain_len = plain_len;
    info->alg_tag = alg_tag;
    info->total_len = blob_len;
    return TRUE;
}

/* ---- Exported pool and state helpers ---- */

WASM_EXPORT void dpapi_reset_state(void) {
    dp_memzero(g_pool, DPAPI_POOL_BYTES);
    dp_memzero(g_pool_slots, sizeof(g_pool_slots));
    g_pool_cursor = 0u;
    g_state_initialized = 0u;
    dp_ensure_init();
}

WASM_EXPORT void *dpapi_pool_alloc(DWORD size) {
    return dp_alloc(size);
}

WASM_EXPORT BOOL dpapi_pool_free(void *ptr) {
    return dp_free(ptr);
}

WASM_EXPORT DWORD dpapi_get_last_error(void) {
    dp_ensure_init();
    return g_last_error;
}

WASM_EXPORT void dpapi_set_last_error(DWORD err) {
    dp_ensure_init();
    g_last_error = err;
}

WASM_EXPORT BOOL dpapi_set_master_key(const BYTE *key, DWORD key_len) {
    dp_ensure_init();
    if (!key || key_len == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (key_len == DPAPI_KEY_LEN) {
        dp_memcpy(g_master_key, key, DPAPI_KEY_LEN);
    } else {
        sha256_oneshot(key, key_len, g_master_key);
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD dpapi_get_master_key(BYTE *out_key, DWORD out_cap) {
    dp_ensure_init();
    if (!out_key || out_cap < DPAPI_KEY_LEN) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    dp_memcpy(out_key, g_master_key, DPAPI_KEY_LEN);
    g_last_error = ERROR_SUCCESS;
    return DPAPI_KEY_LEN;
}

WASM_EXPORT void dpapi_seed_nonce(DWORD lo, DWORD hi) {
    dp_ensure_init();
    g_nonce_lo = lo;
    g_nonce_hi = hi;
}

/* ---- Exported crypto primitives ---- */

WASM_EXPORT void dpapi_sha256(const BYTE *data, DWORD len, BYTE *out32) {
    if (!out32) return;
    sha256_oneshot(data, len, out32);
}

WASM_EXPORT void dpapi_hmac_sha256(
    const BYTE *key, DWORD key_len,
    const BYTE *msg, DWORD msg_len,
    BYTE *out32)
{
    if (!out32) return;
    hmac_sha256_oneshot(key, key_len, msg, msg_len, out32);
}

WASM_EXPORT BOOL dpapi_blob_inspect(const BYTE *blob, DWORD blob_len, DPAPI_BLOB_INFO *out_info) {
    dp_ensure_init();
    if (!dp_parse_header(blob, blob_len, out_info)) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Exported DPAPI buffer APIs ---- */

WASM_EXPORT BOOL dpapi_protect_buffer(
    const BYTE *plain,
    DWORD plain_len,
    LPCWSTR descr,
    const BYTE *entropy,
    DWORD entropy_len,
    DWORD flags,
    BYTE *out_blob,
    DWORD out_cap,
    DWORD *out_len)
{
    return dp_protect_into(
        plain, plain_len, descr, entropy, entropy_len, flags, out_blob, out_cap, out_len);
}

WASM_EXPORT BOOL dpapi_unprotect_buffer(
    const BYTE *blob,
    DWORD blob_len,
    const BYTE *entropy,
    DWORD entropy_len,
    DWORD flags,
    BYTE *out_plain,
    DWORD out_cap,
    DWORD *out_plain_len,
    WCHAR *out_descr,
    DWORD out_descr_chars)
{
    dp_ensure_init();
    if (!out_plain_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (entropy_len > 0u && !entropy) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    DPAPI_BLOB_INFO info;
    if (!dp_parse_header(blob, blob_len, &info)) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }

    if ((flags & CRYPTPROTECT_VERIFY_PROTECTION) != 0u) {
        DWORD caller_scope = flags & CRYPTPROTECT_LOCAL_MACHINE;
        DWORD blob_scope = info.flags & CRYPTPROTECT_LOCAL_MACHINE;
        if (caller_scope != blob_scope) {
            g_last_error = ERROR_INVALID_DATA;
            return FALSE;
        }
    }

    BYTE enc_key[32];
    BYTE mac_key[32];
    dp_derive_keys(info.flags, info.nonce_lo, info.nonce_hi, entropy, entropy_len, enc_key, mac_key);

    DWORD body_len = blob_len - DPAPI_TAG_SIZE;
    BYTE computed_tag[32];
    hmac_sha256_oneshot(mac_key, 32u, blob, body_len, computed_tag);

    BOOL ok = dp_ct_equal(computed_tag, blob + body_len, DPAPI_TAG_SIZE);
    dp_memzero(computed_tag, 32u);
    dp_memzero(mac_key, 32u);

    if (!ok) {
        dp_memzero(enc_key, 32u);
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }

    *out_plain_len = info.plain_len;
    if (info.plain_len > 0u && (!out_plain || out_cap < info.plain_len)) {
        dp_memzero(enc_key, 32u);
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }

    if (info.plain_len > 0u) {
        dp_xor_ctr_stream(
            enc_key,
            info.nonce_lo,
            info.nonce_hi,
            blob + DPAPI_HEADER_SIZE + info.descr_byte_len,
            out_plain,
            info.plain_len);
    }
    dp_memzero(enc_key, 32u);

    if (out_descr && out_descr_chars > 0u) {
        DWORD descr_chars = info.descr_byte_len / 2u;
        DWORD copy_chars = descr_chars < (out_descr_chars - 1u) ? descr_chars : (out_descr_chars - 1u);
        for (DWORD i = 0u; i < copy_chars; i++) {
            BYTE lo = blob[DPAPI_HEADER_SIZE + i * 2u];
            BYTE hi = blob[DPAPI_HEADER_SIZE + i * 2u + 1u];
            out_descr[i] = (WCHAR)((WORD)lo | ((WORD)hi << 8));
        }
        out_descr[copy_chars] = 0u;
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Exported Win32 CryptProtectData / CryptUnprotectData ---- */

WASM_EXPORT BOOL CryptProtectData(
    DATA_BLOB *pDataIn,
    LPCWSTR szDataDescr,
    DATA_BLOB *pOptionalEntropy,
    void *pvReserved,
    void *pPromptStruct,
    DWORD dwFlags,
    DATA_BLOB *pDataOut)
{
    (void)pvReserved;
    (void)pPromptStruct;
    dp_ensure_init();

    if (!pDataIn || !pDataOut) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (pDataIn->cbData > 0u && !pDataIn->pbData) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    const BYTE *ent = (pOptionalEntropy && pOptionalEntropy->cbData > 0u)
        ? pOptionalEntropy->pbData : NULL;
    DWORD ent_len = pOptionalEntropy ? pOptionalEntropy->cbData : 0u;

    size_t descr_chars = szDataDescr ? dp_strlen_w(szDataDescr, DPAPI_MAX_DESCR_CH) : 0u;
    DWORD total_len = DPAPI_HEADER_SIZE + (DWORD)(descr_chars * 2u) + pDataIn->cbData + DPAPI_TAG_SIZE;
    BYTE *buf = (BYTE *)dp_alloc(total_len);
    if (!buf) {
        g_last_error = ERROR_OUTOFMEMORY;
        return FALSE;
    }

    DWORD written = 0u;
    BOOL ok = dp_protect_into(
        pDataIn->pbData,
        pDataIn->cbData,
        szDataDescr,
        ent,
        ent_len,
        dwFlags,
        buf,
        total_len,
        &written);
    if (!ok) {
        dp_free(buf);
        return FALSE;
    }

    pDataOut->cbData = written;
    pDataOut->pbData = buf;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptUnprotectData(
    DATA_BLOB *pDataIn,
    LPWSTR *ppszDataDescr,
    DATA_BLOB *pOptionalEntropy,
    void *pvReserved,
    void *pPromptStruct,
    DWORD dwFlags,
    DATA_BLOB *pDataOut)
{
    (void)pvReserved;
    (void)pPromptStruct;
    dp_ensure_init();

    if (!pDataIn || !pDataIn->pbData || !pDataOut) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    const BYTE *ent = (pOptionalEntropy && pOptionalEntropy->cbData > 0u)
        ? pOptionalEntropy->pbData : NULL;
    DWORD ent_len = pOptionalEntropy ? pOptionalEntropy->cbData : 0u;

    DPAPI_BLOB_INFO info;
    if (!dp_parse_header(pDataIn->pbData, pDataIn->cbData, &info)) {
        g_last_error = ERROR_INVALID_DATA;
        return FALSE;
    }

    BYTE *plain_buf = (BYTE *)dp_alloc(info.plain_len > 0u ? info.plain_len : 1u);
    if (!plain_buf) {
        g_last_error = ERROR_OUTOFMEMORY;
        return FALSE;
    }

    DWORD descr_alloc_chars = (info.descr_byte_len / 2u) + 1u;
    WCHAR *descr_buf = NULL;
    if (ppszDataDescr) {
        descr_buf = (WCHAR *)dp_alloc(descr_alloc_chars * 2u);
        if (!descr_buf) {
            dp_free(plain_buf);
            g_last_error = ERROR_OUTOFMEMORY;
            return FALSE;
        }
    }

    DWORD out_len = 0u;
    BOOL ok = dpapi_unprotect_buffer(
        pDataIn->pbData,
        pDataIn->cbData,
        ent,
        ent_len,
        dwFlags,
        plain_buf,
        info.plain_len > 0u ? info.plain_len : 1u,
        &out_len,
        descr_buf,
        descr_buf ? descr_alloc_chars : 0u);
    if (!ok) {
        dp_free(plain_buf);
        if (descr_buf) dp_free(descr_buf);
        return FALSE;
    }

    pDataOut->cbData = out_len;
    pDataOut->pbData = plain_buf;
    if (ppszDataDescr) {
        *ppszDataDescr = descr_buf;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Exported CryptProtectMemory / CryptUnprotectMemory ---- */

INTERNAL BOOL dp_crypt_memory_common(BYTE *pDataIn, DWORD cbDataIn, DWORD dwFlags) {
    dp_ensure_init();
    if (!pDataIn || cbDataIn == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    /* Windows contract: cbDataIn must be a multiple of CRYPTPROTECTMEMORY_BLOCK_SIZE (16). */
    if ((cbDataIn % CRYPTPROTECTMEMORY_BLOCK_SIZE) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (dwFlags != CRYPTPROTECTMEMORY_SAME_PROCESS &&
        dwFlags != CRYPTPROTECTMEMORY_CROSS_PROCESS &&
        dwFlags != CRYPTPROTECTMEMORY_SAME_LOGON)
    {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    static const BYTE mem_label[4] = { 'M', 'E', 'M', 0x03u };
    BYTE scope_le[4];
    dp_write_u32_le(scope_le, dwFlags);

    BYTE mem_key[32];
    hmac_sha256_ctx ctx;
    hmac_sha256_init(&ctx, g_master_key, DPAPI_KEY_LEN);
    hmac_sha256_update(&ctx, mem_label, 4u);
    hmac_sha256_update(&ctx, scope_le, 4u);
    hmac_sha256_final(&ctx, mem_key);

    /* Symmetric CTR XOR keyed by master_key + scope flag */
    dp_xor_ctr_stream(mem_key, 0x4D454D31u, dwFlags, pDataIn, pDataIn, cbDataIn);
    dp_memzero(mem_key, 32u);

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptProtectMemory(void *pDataIn, DWORD cbDataIn, DWORD dwFlags) {
    return dp_crypt_memory_common((BYTE *)pDataIn, cbDataIn, dwFlags);
}

WASM_EXPORT BOOL CryptUnprotectMemory(void *pDataIn, DWORD cbDataIn, DWORD dwFlags) {
    return dp_crypt_memory_common((BYTE *)pDataIn, cbDataIn, dwFlags);
}

/* ---- Exported CredParseUserNameW/A and CredUIParseUserNameW/A ---- */

INTERNAL DWORD dp_parse_username_w_impl(
    LPCWSTR pszUserName,
    LPWSTR pszUser,
    ULONG ulUserMaxChars,
    LPWSTR pszDomain,
    ULONG ulDomainMaxChars,
    BOOL split_upn)
{
    if (!pszUserName || !pszUser || !pszDomain) {
        return ERROR_INVALID_PARAMETER;
    }
    if (ulUserMaxChars == 0u || ulDomainMaxChars == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    size_t len = dp_strlen_w(pszUserName, CRED_MAX_USERNAME_LENGTH);
    if (len == 0u || len >= CRED_MAX_USERNAME_LENGTH) {
        return ERROR_INVALID_ACCOUNT_NAME;
    }

    size_t bs_pos = (size_t)-1;
    size_t at_pos = (size_t)-1;
    DWORD bs_count = 0u;
    DWORD at_count = 0u;

    for (size_t i = 0u; i < len; i++) {
        WCHAR ch = pszUserName[i];
        if (ch == (WCHAR)'\\') {
            bs_pos = i;
            bs_count++;
        } else if (ch == (WCHAR)'@') {
            at_pos = i;
            at_count++;
        }
    }

    if (bs_count > 1u || at_count > 1u) {
        return ERROR_INVALID_ACCOUNT_NAME;
    }

    if (bs_count == 1u) {
        /* DOMAIN\user form */
        size_t dom_len = bs_pos;
        size_t usr_len = len - bs_pos - 1u;
        if (dom_len == 0u || usr_len == 0u) {
            return ERROR_INVALID_ACCOUNT_NAME;
        }
        if (dom_len >= ulDomainMaxChars || usr_len >= ulUserMaxChars) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
        for (size_t i = 0u; i < dom_len; i++) pszDomain[i] = pszUserName[i];
        pszDomain[dom_len] = 0u;
        for (size_t i = 0u; i < usr_len; i++) pszUser[i] = pszUserName[bs_pos + 1u + i];
        pszUser[usr_len] = 0u;
        return ERROR_SUCCESS;
    }

    if (at_count == 1u) {
        /* user@domain UPN form */
        size_t usr_len = at_pos;
        size_t dom_len = len - at_pos - 1u;
        if (usr_len == 0u || dom_len == 0u) {
            return ERROR_INVALID_ACCOUNT_NAME;
        }
        if (split_upn) {
            if (usr_len >= ulUserMaxChars || dom_len >= ulDomainMaxChars) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            for (size_t i = 0u; i < usr_len; i++) pszUser[i] = pszUserName[i];
            pszUser[usr_len] = 0u;
            for (size_t i = 0u; i < dom_len; i++) pszDomain[i] = pszUserName[at_pos + 1u + i];
            pszDomain[dom_len] = 0u;
        } else {
            /* Standard CredUIParseUserName rule: keep full UPN in pszUser, empty pszDomain */
            if (len >= ulUserMaxChars || ulDomainMaxChars < 1u) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            for (size_t i = 0u; i < len; i++) pszUser[i] = pszUserName[i];
            pszUser[len] = 0u;
            pszDomain[0] = 0u;
        }
        return ERROR_SUCCESS;
    }

    /* Bare username */
    if (len >= ulUserMaxChars || ulDomainMaxChars < 1u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    for (size_t i = 0u; i < len; i++) pszUser[i] = pszUserName[i];
    pszUser[len] = 0u;
    pszDomain[0] = 0u;
    return ERROR_SUCCESS;
}

INTERNAL DWORD dp_parse_username_a_impl(
    LPCSTR pszUserName,
    LPSTR pszUser,
    ULONG ulUserMaxChars,
    LPSTR pszDomain,
    ULONG ulDomainMaxChars,
    BOOL split_upn)
{
    if (!pszUserName || !pszUser || !pszDomain) {
        return ERROR_INVALID_PARAMETER;
    }
    if (ulUserMaxChars == 0u || ulDomainMaxChars == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    size_t len = dp_strlen_a(pszUserName, CRED_MAX_USERNAME_LENGTH);
    if (len == 0u || len >= CRED_MAX_USERNAME_LENGTH) {
        return ERROR_INVALID_ACCOUNT_NAME;
    }

    size_t bs_pos = (size_t)-1;
    size_t at_pos = (size_t)-1;
    DWORD bs_count = 0u;
    DWORD at_count = 0u;

    for (size_t i = 0u; i < len; i++) {
        BYTE ch = pszUserName[i];
        if (ch == (BYTE)'\\') {
            bs_pos = i;
            bs_count++;
        } else if (ch == (BYTE)'@') {
            at_pos = i;
            at_count++;
        }
    }

    if (bs_count > 1u || at_count > 1u) {
        return ERROR_INVALID_ACCOUNT_NAME;
    }

    if (bs_count == 1u) {
        size_t dom_len = bs_pos;
        size_t usr_len = len - bs_pos - 1u;
        if (dom_len == 0u || usr_len == 0u) {
            return ERROR_INVALID_ACCOUNT_NAME;
        }
        if (dom_len >= ulDomainMaxChars || usr_len >= ulUserMaxChars) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
        dp_memcpy(pszDomain, pszUserName, dom_len);
        pszDomain[dom_len] = 0u;
        dp_memcpy(pszUser, pszUserName + bs_pos + 1u, usr_len);
        pszUser[usr_len] = 0u;
        return ERROR_SUCCESS;
    }

    if (at_count == 1u) {
        size_t usr_len = at_pos;
        size_t dom_len = len - at_pos - 1u;
        if (usr_len == 0u || dom_len == 0u) {
            return ERROR_INVALID_ACCOUNT_NAME;
        }
        if (split_upn) {
            if (usr_len >= ulUserMaxChars || dom_len >= ulDomainMaxChars) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            dp_memcpy(pszUser, pszUserName, usr_len);
            pszUser[usr_len] = 0u;
            dp_memcpy(pszDomain, pszUserName + at_pos + 1u, dom_len);
            pszDomain[dom_len] = 0u;
        } else {
            if (len >= ulUserMaxChars || ulDomainMaxChars < 1u) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            dp_memcpy(pszUser, pszUserName, len);
            pszUser[len] = 0u;
            pszDomain[0] = 0u;
        }
        return ERROR_SUCCESS;
    }

    if (len >= ulUserMaxChars || ulDomainMaxChars < 1u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    dp_memcpy(pszUser, pszUserName, len);
    pszUser[len] = 0u;
    pszDomain[0] = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD CredUIParseUserNameW(
    LPCWSTR pszUserName,
    LPWSTR pszUser,
    ULONG ulUserMaxChars,
    LPWSTR pszDomain,
    ULONG ulDomainMaxChars)
{
    DWORD err = dp_parse_username_w_impl(
        pszUserName, pszUser, ulUserMaxChars, pszDomain, ulDomainMaxChars, FALSE);
    g_last_error = err;
    return err;
}

WASM_EXPORT DWORD CredUIParseUserNameA(
    LPCSTR pszUserName,
    LPSTR pszUser,
    ULONG ulUserMaxChars,
    LPSTR pszDomain,
    ULONG ulDomainMaxChars)
{
    DWORD err = dp_parse_username_a_impl(
        pszUserName, pszUser, ulUserMaxChars, pszDomain, ulDomainMaxChars, FALSE);
    g_last_error = err;
    return err;
}

WASM_EXPORT DWORD CredParseUserNameW(
    LPCWSTR pszUserName,
    LPWSTR pszUser,
    ULONG ulUserMaxChars,
    LPWSTR pszDomain,
    ULONG ulDomainMaxChars)
{
    DWORD err = dp_parse_username_w_impl(
        pszUserName, pszUser, ulUserMaxChars, pszDomain, ulDomainMaxChars, TRUE);
    g_last_error = err;
    return err;
}

WASM_EXPORT DWORD CredParseUserNameA(
    LPCSTR pszUserName,
    LPSTR pszUser,
    ULONG ulUserMaxChars,
    LPSTR pszDomain,
    ULONG ulDomainMaxChars)
{
    DWORD err = dp_parse_username_a_impl(
        pszUserName, pszUser, ulUserMaxChars, pszDomain, ulDomainMaxChars, TRUE);
    g_last_error = err;
    return err;
}

/* ---- Exported CredPackAuthenticationBufferW ---- */
/*
 * Self-contained SEC_WINNT_AUTH_IDENTITY_EXW-compatible relative-offset frame:
 *   [0..3]   Version (0x200)
 *   [4..7]   Length (44)
 *   [8..11]  UserOffset
 *   [12..15] UserLength (bytes, excluding null)
 *   [16..19] DomainOffset
 *   [20..23] DomainLength (bytes, excluding null)
 *   [24..27] PasswordOffset
 *   [28..31] PasswordLength (bytes, excluding null)
 *   [32..35] Flags (SEC_WINNT_AUTH_IDENTITY_UNICODE | optional PROTECTED bit)
 *   [36..39] PackageListOffset (0)
 *   [40..43] PackageListLength (0)
 * Followed by UTF-16LE null-terminated strings: domain, user, password.
 */
#define CRED_PACK_HDR_SIZE 44u

WASM_EXPORT BOOL CredPackAuthenticationBufferW(
    DWORD dwFlags,
    LPWSTR pszUserName,
    LPWSTR pszPassword,
    BYTE *pPackedCredentials,
    DWORD *pcbPackedCredentials)
{
    dp_ensure_init();
    if (!pszUserName || !pcbPackedCredentials) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((dwFlags & ~CRED_PACK_KNOWN_FLAGS) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    WCHAR user_buf[CRED_MAX_USERNAME_LENGTH];
    WCHAR dom_buf[CRED_MAX_DOMAIN_TARGET_NAME_LENGTH];
    dp_memset(user_buf, 0u, sizeof(user_buf));
    dp_memset(dom_buf, 0u, sizeof(dom_buf));

    size_t user_chars = 0u;
    size_t dom_chars = 0u;

    if ((dwFlags & CRED_PACK_GENERIC_CREDENTIALS) != 0u) {
        user_chars = dp_strlen_w(pszUserName, CRED_MAX_USERNAME_LENGTH);
        if (user_chars == 0u || user_chars >= CRED_MAX_USERNAME_LENGTH) {
            g_last_error = ERROR_INVALID_ACCOUNT_NAME;
            return FALSE;
        }
        for (size_t i = 0u; i < user_chars; i++) user_buf[i] = pszUserName[i];
        user_buf[user_chars] = 0u;
    } else {
        DWORD parse_err = dp_parse_username_w_impl(
            pszUserName,
            user_buf,
            CRED_MAX_USERNAME_LENGTH,
            dom_buf,
            CRED_MAX_DOMAIN_TARGET_NAME_LENGTH,
            FALSE);
        if (parse_err != ERROR_SUCCESS) {
            g_last_error = parse_err;
            return FALSE;
        }
        user_chars = dp_strlen_w(user_buf, CRED_MAX_USERNAME_LENGTH);
        dom_chars = dp_strlen_w(dom_buf, CRED_MAX_DOMAIN_TARGET_NAME_LENGTH);
    }

    size_t pass_chars = pszPassword ? dp_strlen_w(pszPassword, CREDUI_MAX_PASSWORD_LENGTH) : 0u;
    DWORD dom_bytes = (DWORD)(dom_chars * 2u);
    DWORD user_bytes = (DWORD)(user_chars * 2u);
    DWORD pass_bytes = (DWORD)(pass_chars * 2u);

    DWORD dom_off = CRED_PACK_HDR_SIZE;
    DWORD user_off = dom_off + dom_bytes + 2u;
    DWORD pass_off = user_off + user_bytes + 2u;
    DWORD total_size = pass_off + pass_bytes + 2u;

    if (!pPackedCredentials || *pcbPackedCredentials < total_size) {
        *pcbPackedCredentials = total_size;
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }

    DWORD id_flags = SEC_WINNT_AUTH_IDENTITY_UNICODE;
    if ((dwFlags & CRED_PACK_PROTECTED_CREDENTIALS) != 0u) {
        id_flags |= SEC_WINNT_AUTH_IDENTITY_PROTECTED;
    }

    dp_memset(pPackedCredentials, 0u, total_size);
    dp_write_u32_le(pPackedCredentials + 0u, SEC_WINNT_AUTH_IDENTITY_VERSION);
    dp_write_u32_le(pPackedCredentials + 4u, CRED_PACK_HDR_SIZE);
    dp_write_u32_le(pPackedCredentials + 8u, user_off);
    dp_write_u32_le(pPackedCredentials + 12u, user_bytes);
    dp_write_u32_le(pPackedCredentials + 16u, dom_off);
    dp_write_u32_le(pPackedCredentials + 20u, dom_bytes);
    dp_write_u32_le(pPackedCredentials + 24u, pass_off);
    dp_write_u32_le(pPackedCredentials + 28u, pass_bytes);
    dp_write_u32_le(pPackedCredentials + 32u, id_flags);
    dp_write_u32_le(pPackedCredentials + 36u, 0u);
    dp_write_u32_le(pPackedCredentials + 40u, 0u);

    for (size_t i = 0u; i < dom_chars; i++) {
        pPackedCredentials[dom_off + i * 2u] = (BYTE)(dom_buf[i] & 0xFFu);
        pPackedCredentials[dom_off + i * 2u + 1u] = (BYTE)((dom_buf[i] >> 8) & 0xFFu);
    }
    for (size_t i = 0u; i < user_chars; i++) {
        pPackedCredentials[user_off + i * 2u] = (BYTE)(user_buf[i] & 0xFFu);
        pPackedCredentials[user_off + i * 2u + 1u] = (BYTE)((user_buf[i] >> 8) & 0xFFu);
    }
    if (pszPassword) {
        for (size_t i = 0u; i < pass_chars; i++) {
            pPackedCredentials[pass_off + i * 2u] = (BYTE)(pszPassword[i] & 0xFFu);
            pPackedCredentials[pass_off + i * 2u + 1u] = (BYTE)((pszPassword[i] >> 8) & 0xFFu);
        }
    }

    *pcbPackedCredentials = total_size;
    dp_memzero(user_buf, sizeof(user_buf));
    dp_memzero(dom_buf, sizeof(dom_buf));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}
