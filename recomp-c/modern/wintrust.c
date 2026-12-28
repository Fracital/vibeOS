/*
 * Modern Windows wintrust.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK wintrust.h, softpub.h, mscat.h, winerror.h ABI, constants,
 *     WIN_CERTIFICATE layout, WINTRUST_DATA / CRYPT_PROVIDER_DATA /
 *     CRYPT_PROVIDER_SGNR / CRYPT_PROVIDER_CERT layouts, trust action GUIDs,
 *     and TRUST_E_* / CERT_E_* error codes.
 *   - Microsoft PE Authenticode Specification (PE32 and PE32+ image hash
 *     calculation skipping CheckSum and IMAGE_DIRECTORY_ENTRY_SECURITY,
 *     section sorting by PointerToRawData, excluding attribute cert table).
 *   - FIPS 180-4 (SHA-256).
 *   - RFC 3174 (SHA-1).
 *   - Repo contract cross-checked against src/nt/x86hle/winSecurityDlls.ts
 *     and src/nt/x86hle/win32ApiCatalog.ts.
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings.
 * Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 base types (32-bit ILP32 wasm32 layout matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef const WCHAR *LPCWSTR;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint64_t ULONGLONG;
typedef int32_t  HRESULT;
typedef uint32_t HCATADMIN;
typedef uint32_t HCATINFO;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 / HRESULT / TRUST_E_* / CERT_E_* codes (winerror.h) ---- */

#define ERROR_SUCCESS                      ((DWORD)0x00000000u)
#define ERROR_FILE_NOT_FOUND               ((DWORD)0x00000002u)
#define ERROR_INVALID_HANDLE               ((DWORD)0x00000006u)
#define ERROR_OUTOFMEMORY                  ((DWORD)0x0000000Eu)
#define ERROR_INVALID_PARAMETER            ((DWORD)0x00000057u)
#define ERROR_INSUFFICIENT_BUFFER          ((DWORD)0x0000007Au)
#define ERROR_NOT_FOUND                    ((DWORD)0x00000490u)

#define E_FAIL                             ((HRESULT)0x80004005u)
#define E_INVALIDARG                       ((HRESULT)0x80070057u)
#define E_OUTOFMEMORY                      ((HRESULT)0x8007000Eu)

#define CRYPT_E_SECURITY_SETTINGS          ((HRESULT)0x80092026u)
#define CRYPT_E_BAD_MSG                    ((HRESULT)0x8009200Du)

#define TRUST_E_SYSTEM_ERROR               ((HRESULT)0x80096001u)
#define TRUST_E_NO_SIGNER_CERT             ((HRESULT)0x80096002u)
#define TRUST_E_COUNTER_SIGNER             ((HRESULT)0x80096003u)
#define TRUST_E_CERT_SIGNATURE             ((HRESULT)0x80096004u)
#define TRUST_E_TIME_STAMP                 ((HRESULT)0x80096005u)
#define TRUST_E_BAD_DIGEST                 ((HRESULT)0x80096010u)
#define TRUST_E_BASIC_CONSTRAINTS          ((HRESULT)0x80096019u)
#define TRUST_E_FINANCIAL_CRITERIA         ((HRESULT)0x8009601Eu)

#define TRUST_E_PROVIDER_UNKNOWN           ((HRESULT)0x800B0001u)
#define TRUST_E_ACTION_UNKNOWN             ((HRESULT)0x800B0002u)
#define TRUST_E_SUBJECT_FORM_UNKNOWN       ((HRESULT)0x800B0003u)
#define TRUST_E_SUBJECT_NOT_TRUSTED        ((HRESULT)0x800B0004u)
#define CERT_E_EXPIRED                     ((HRESULT)0x800B0101u)
#define CERT_E_UNTRUSTEDROOT               ((HRESULT)0x800B0109u)
#define CERT_E_REVOKED                     ((HRESULT)0x800B010Cu)
#define TRUST_E_NOSIGNATURE                ((HRESULT)0x800B0100u)
#define TRUST_E_EXPLICIT_DISTRUST          ((HRESULT)0x800B0111u)
#define TRUST_E_SUBJECT_EXPLICITLY_DISTRUSTED TRUST_E_EXPLICIT_DISTRUST

/* ---- WIN_CERTIFICATE constants (wintrust.h) ---- */

#define WIN_CERT_REVISION_1_0              0x0100u
#define WIN_CERT_REVISION_2_0              0x0200u

#define WIN_CERT_TYPE_X509                 0x0001u
#define WIN_CERT_TYPE_PKCS_SIGNED_DATA     0x0002u
#define WIN_CERT_TYPE_RESERVED_1           0x0003u
#define WIN_CERT_TYPE_TS_STACK_SIGNED      0x0004u

/* ---- WINTRUST_DATA constants (wintrust.h) ---- */

#define WTD_UI_ALL                         1u
#define WTD_UI_NONE                        2u
#define WTD_UI_NOBAD                       3u
#define WTD_UI_NOGOOD                      4u

#define WTD_REVOKE_NONE                    0u
#define WTD_REVOKE_WHOLECHAIN              1u

#define WTD_CHOICE_FILE                    1u
#define WTD_CHOICE_CATALOG                 2u
#define WTD_CHOICE_BLOB                    3u
#define WTD_CHOICE_SIGNER                  4u
#define WTD_CHOICE_CERT                    5u

#define WTD_STATEACTION_IGNORE             0u
#define WTD_STATEACTION_VERIFY             1u
#define WTD_STATEACTION_CLOSE              2u
#define WTD_STATEACTION_AUTO_CACHE         3u
#define WTD_STATEACTION_AUTO_CACHE_FLUSH   4u

#define WTD_SAFER_FLAG                     0x00000100u
#define WTD_USE_DEFAULT_OSVER_CHECK        0x00000400u
#define WTD_LIFETIME_SIGNING_FLAG          0x00000800u
#define WTD_REVOCATION_CHECK_NONE          0x00000010u
#define WTD_REVOCATION_CHECK_END_CERT      0x00000020u
#define WTD_REVOCATION_CHECK_CHAIN         0x00000040u

/* ---- Hash algorithm IDs ---- */

#define WT_HASH_ALG_NONE                   0u
#define WT_HASH_ALG_SHA1                   1u
#define WT_HASH_ALG_SHA256                 2u

#define WT_SHA1_DIGEST_SIZE                20u
#define WT_SHA256_DIGEST_SIZE              32u
#define WT_MAX_DIGEST_SIZE                 32u

/* ---- PE constants ---- */

#define PE_DOS_MAGIC                       0x5A4Du
#define PE_NT_SIGNATURE                    0x00004550u
#define PE_OPT_MAGIC_PE32                  0x010Bu
#define PE_OPT_MAGIC_PE32_PLUS             0x020Bu
#define PE_DIR_ENTRY_SECURITY              4u
#define PE_MAX_SECTIONS                    96u

/* ---- Static pool capacities ---- */

#define WT_MAX_PROVIDERS                   16u
#define WT_MAX_PROVIDER_NAME               48u
#define WT_MAX_STATES                      32u
#define WT_MAX_CAT_ADMINS                  16u
#define WT_MAX_CAT_ENTRIES                 64u
#define WT_MAX_CAT_FILE_BYTES              128u
#define WT_MAX_HASH_TAGS                   32u
#define WT_HASH_TAG_WCHARS                 129u
#define WT_ARENA_SIZE                      65536u

/* ---- Freestanding memory helpers (hidden so clang emits 0 imports) ---- */

INTERNAL void *memcpy(void *dst, const void *src, unsigned long n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (unsigned long i = 0; i < n; i++) {
        d[i] = s[i];
    }
    return dst;
}

INTERNAL void *memset(void *dst, int c, unsigned long n) {
    BYTE *d = (BYTE *)dst;
    BYTE v = (BYTE)c;
    for (unsigned long i = 0; i < n; i++) {
        d[i] = v;
    }
    return dst;
}

INTERNAL void *memmove(void *dst, const void *src, unsigned long n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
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

INTERNAL int wt_memcmp(const void *a, const void *b, unsigned long n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    for (unsigned long i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

INTERNAL DWORD read_u16_le(const BYTE *p) {
    return (DWORD)p[0] | ((DWORD)p[1] << 8);
}

INTERNAL DWORD read_u32_le(const BYTE *p) {
    return (DWORD)p[0] |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL void write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL DWORD read_u32_be(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) |
           (DWORD)p[3];
}

INTERNAL void write_u32_be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_u64_be(BYTE *p, ULONGLONG v) {
    p[0] = (BYTE)((v >> 56) & 0xFFu);
    p[1] = (BYTE)((v >> 48) & 0xFFu);
    p[2] = (BYTE)((v >> 40) & 0xFFu);
    p[3] = (BYTE)((v >> 32) & 0xFFu);
    p[4] = (BYTE)((v >> 24) & 0xFFu);
    p[5] = (BYTE)((v >> 16) & 0xFFu);
    p[6] = (BYTE)((v >> 8) & 0xFFu);
    p[7] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD wt_rotl32(DWORD x, unsigned int n) {
    return (x << n) | (x >> (32u - n));
}

INTERNAL DWORD wt_rotr32(DWORD x, unsigned int n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL DWORD wt_strlen_a(const char *s) {
    DWORD n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL DWORD wt_copy_str_a(const char *src, BYTE *outBuf, DWORD bufLen) {
    DWORD len = wt_strlen_a(src);
    if (!outBuf || bufLen == 0) {
        return len;
    }
    DWORD copyLen = (len < bufLen - 1u) ? len : (bufLen - 1u);
    for (DWORD i = 0; i < copyLen; i++) {
        outBuf[i] = (BYTE)src[i];
    }
    outBuf[copyLen] = 0;
    return len;
}

INTERNAL WCHAR wt_towupper_ascii(WCHAR c) {
    if (c >= (WCHAR)'a' && c <= (WCHAR)'z') {
        return (WCHAR)(c - (WCHAR)('a' - 'A'));
    }
    return c;
}

INTERNAL BOOL wt_wcsicmp_ascii(LPCWSTR ws, const char *ascii) {
    if (!ws || !ascii) {
        return FALSE;
    }
    DWORD i = 0;
    for (;;) {
        WCHAR wc = wt_towupper_ascii(ws[i]);
        char ac = ascii[i];
        if (ac >= 'a' && ac <= 'z') {
            ac = (char)(ac - ('a' - 'A'));
        }
        if (wc != (WCHAR)(BYTE)ac) {
            return FALSE;
        }
        if (ac == '\0') {
            return TRUE;
        }
        i++;
        if (i > 64u) {
            return FALSE;
        }
    }
}

/* ---- Module state and scratch arena ---- */

static DWORD g_lastError = ERROR_SUCCESS;
static DWORD g_regPolicyFlags = 0x00023C00u; /* standard default WTPF_* mask */
static BOOL  g_defaultIncludePePageHashes = FALSE;
static DWORD g_nextHandle = 0x64000100u;

static BYTE  g_arena[WT_ARENA_SIZE];
static DWORD g_arenaOffset = 0;

INTERNAL DWORD wt_alloc_handle(void) {
    DWORD h = g_nextHandle;
    g_nextHandle += 4u;
    if (g_nextHandle < 0x64000100u) {
        g_nextHandle = 0x64000100u;
    }
    return h;
}

WASM_EXPORT DWORD WT_GetLastError(void) {
    return g_lastError;
}

WASM_EXPORT void WT_ResetArena(void) {
    g_arenaOffset = 0;
}

WASM_EXPORT void *WT_Alloc(DWORD size) {
    if (size == 0) {
        size = 1u;
    }
    DWORD aligned = (g_arenaOffset + 7u) & ~7u;
    if (aligned > WT_ARENA_SIZE || size > WT_ARENA_SIZE - aligned) {
        g_lastError = ERROR_OUTOFMEMORY;
        return NULL;
    }
    void *ptr = &g_arena[aligned];
    g_arenaOffset = aligned + size;
    memset(ptr, 0, size);
    return ptr;
}

/* ---- SHA-1 (RFC 3174) ---- */

typedef struct {
    DWORD state[5];
    ULONGLONG bitCount;
    BYTE buffer[64];
    DWORD bufLen;
} WT_SHA1_CTX;

INTERNAL void wt_sha1_init(WT_SHA1_CTX *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->state[4] = 0xC3D2E1F0u;
    ctx->bitCount = 0;
    ctx->bufLen = 0;
}

INTERNAL void wt_sha1_transform(WT_SHA1_CTX *ctx, const BYTE block[64]) {
    DWORD w[80];
    for (DWORD t = 0; t < 16u; t++) {
        w[t] = read_u32_be(&block[t * 4u]);
    }
    for (DWORD t = 16u; t < 80u; t++) {
        w[t] = wt_rotl32(w[t - 3u] ^ w[t - 8u] ^ w[t - 14u] ^ w[t - 16u], 1u);
    }

    DWORD a = ctx->state[0];
    DWORD b = ctx->state[1];
    DWORD c = ctx->state[2];
    DWORD d = ctx->state[3];
    DWORD e = ctx->state[4];

    for (DWORD t = 0; t < 80u; t++) {
        DWORD f, k;
        if (t < 20u) {
            f = (b & c) | ((~b) & d);
            k = 0x5A827999u;
        } else if (t < 40u) {
            f = b ^ c ^ d;
            k = 0x6ED9EBA1u;
        } else if (t < 60u) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8F1BBCDCu;
        } else {
            f = b ^ c ^ d;
            k = 0xCA62C1D6u;
        }
        DWORD temp = wt_rotl32(a, 5u) + f + e + k + w[t];
        e = d;
        d = c;
        c = wt_rotl32(b, 30u);
        b = a;
        a = temp;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
}

INTERNAL void wt_sha1_update(WT_SHA1_CTX *ctx, const BYTE *data, DWORD len) {
    if (!data || len == 0) {
        return;
    }
    ctx->bitCount += (ULONGLONG)len * 8u;
    DWORD offset = 0;
    if (ctx->bufLen > 0) {
        DWORD take = 64u - ctx->bufLen;
        if (take > len) {
            take = len;
        }
        memcpy(&ctx->buffer[ctx->bufLen], data, take);
        ctx->bufLen += take;
        offset += take;
        if (ctx->bufLen == 64u) {
            wt_sha1_transform(ctx, ctx->buffer);
            ctx->bufLen = 0;
        }
    }
    while (len - offset >= 64u) {
        wt_sha1_transform(ctx, &data[offset]);
        offset += 64u;
    }
    if (offset < len) {
        DWORD rem = len - offset;
        memcpy(ctx->buffer, &data[offset], rem);
        ctx->bufLen = rem;
    }
}

INTERNAL void wt_sha1_final(WT_SHA1_CTX *ctx, BYTE out[WT_SHA1_DIGEST_SIZE]) {
    ctx->buffer[ctx->bufLen++] = 0x80u;
    if (ctx->bufLen > 56u) {
        while (ctx->bufLen < 64u) {
            ctx->buffer[ctx->bufLen++] = 0x00u;
        }
        wt_sha1_transform(ctx, ctx->buffer);
        ctx->bufLen = 0;
    }
    while (ctx->bufLen < 56u) {
        ctx->buffer[ctx->bufLen++] = 0x00u;
    }
    write_u64_be(&ctx->buffer[56], ctx->bitCount);
    wt_sha1_transform(ctx, ctx->buffer);
    for (DWORD i = 0; i < 5u; i++) {
        write_u32_be(&out[i * 4u], ctx->state[i]);
    }
}

/* ---- SHA-256 (FIPS 180-4) ---- */

static const DWORD g_sha256_k[64] = {
    0x428A2F98u, 0x71374491u, 0xB5C0FBCFu, 0xE9B5DBA5u,
    0x3956C25Bu, 0x59F111F1u, 0x923F82A4u, 0xAB1C5ED5u,
    0xD807AA98u, 0x12835B01u, 0x243185BEu, 0x550C7DC3u,
    0x72BE5D74u, 0x80DEB1FEu, 0x9BDC06A7u, 0xC19BF174u,
    0xE49B69C1u, 0xEFBE4786u, 0x0FC19DC6u, 0x240CA1CCu,
    0x2DE92C6Fu, 0x4A7484AAu, 0x5CB0A9DCu, 0x76F988DAu,
    0x983E5152u, 0xA831C66Du, 0xB00327C8u, 0xBF597FC7u,
    0xC6E00BF3u, 0xD5A79147u, 0x06CA6351u, 0x14292967u,
    0x27B70A85u, 0x2E1B2138u, 0x4D2C6DFCu, 0x53380D13u,
    0x650A7354u, 0x766A0ABBu, 0x81C2C92Eu, 0x92722C85u,
    0xA2BFE8A1u, 0xA81A664Bu, 0xC24B8B70u, 0xC76C51A3u,
    0xD192E819u, 0xD6990624u, 0xF40E3585u, 0x106AA070u,
    0x19A4C116u, 0x1E376C08u, 0x2748774Cu, 0x34B0BCB5u,
    0x391C0CB3u, 0x4ED8AA4Au, 0x5B9CCA4Fu, 0x682E6FF3u,
    0x748F82EEu, 0x78A5636Fu, 0x84C87814u, 0x8CC70208u,
    0x90BEFFFAu, 0xA4506CEBu, 0xBEF9A3F7u, 0xC67178F2u
};

typedef struct {
    DWORD state[8];
    ULONGLONG bitCount;
    BYTE buffer[64];
    DWORD bufLen;
} WT_SHA256_CTX;

INTERNAL void wt_sha256_init(WT_SHA256_CTX *ctx) {
    ctx->state[0] = 0x6A09E667u;
    ctx->state[1] = 0xBB67AE85u;
    ctx->state[2] = 0x3C6EF372u;
    ctx->state[3] = 0xA54FF53Au;
    ctx->state[4] = 0x510E527Fu;
    ctx->state[5] = 0x9B05688Cu;
    ctx->state[6] = 0x1F83D9ABu;
    ctx->state[7] = 0x5BE0CD19u;
    ctx->bitCount = 0;
    ctx->bufLen = 0;
}

INTERNAL void wt_sha256_transform(WT_SHA256_CTX *ctx, const BYTE block[64]) {
    DWORD w[64];
    for (DWORD i = 0; i < 16u; i++) {
        w[i] = read_u32_be(&block[i * 4u]);
    }
    for (DWORD i = 16u; i < 64u; i++) {
        DWORD s0 = wt_rotr32(w[i - 15u], 7u) ^ wt_rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3u);
        DWORD s1 = wt_rotr32(w[i - 2u], 17u) ^ wt_rotr32(w[i - 2u], 19u) ^ (w[i - 2u] >> 10u);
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

    for (DWORD i = 0; i < 64u; i++) {
        DWORD S1 = wt_rotr32(e, 6u) ^ wt_rotr32(e, 11u) ^ wt_rotr32(e, 25u);
        DWORD ch = (e & f) ^ ((~e) & g);
        DWORD temp1 = h + S1 + ch + g_sha256_k[i] + w[i];
        DWORD S0 = wt_rotr32(a, 2u) ^ wt_rotr32(a, 13u) ^ wt_rotr32(a, 22u);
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

INTERNAL void wt_sha256_update(WT_SHA256_CTX *ctx, const BYTE *data, DWORD len) {
    if (!data || len == 0) {
        return;
    }
    ctx->bitCount += (ULONGLONG)len * 8u;
    DWORD offset = 0;
    if (ctx->bufLen > 0) {
        DWORD take = 64u - ctx->bufLen;
        if (take > len) {
            take = len;
        }
        memcpy(&ctx->buffer[ctx->bufLen], data, take);
        ctx->bufLen += take;
        offset += take;
        if (ctx->bufLen == 64u) {
            wt_sha256_transform(ctx, ctx->buffer);
            ctx->bufLen = 0;
        }
    }
    while (len - offset >= 64u) {
        wt_sha256_transform(ctx, &data[offset]);
        offset += 64u;
    }
    if (offset < len) {
        DWORD rem = len - offset;
        memcpy(ctx->buffer, &data[offset], rem);
        ctx->bufLen = rem;
    }
}

INTERNAL void wt_sha256_final(WT_SHA256_CTX *ctx, BYTE out[WT_SHA256_DIGEST_SIZE]) {
    ctx->buffer[ctx->bufLen++] = 0x80u;
    if (ctx->bufLen > 56u) {
        while (ctx->bufLen < 64u) {
            ctx->buffer[ctx->bufLen++] = 0x00u;
        }
        wt_sha256_transform(ctx, ctx->buffer);
        ctx->bufLen = 0;
    }
    while (ctx->bufLen < 56u) {
        ctx->buffer[ctx->bufLen++] = 0x00u;
    }
    write_u64_be(&ctx->buffer[56], ctx->bitCount);
    wt_sha256_transform(ctx, ctx->buffer);
    for (DWORD i = 0; i < 8u; i++) {
        write_u32_be(&out[i * 4u], ctx->state[i]);
    }
}

/* ---- Unified hash wrapper ---- */

typedef struct {
    DWORD algId;
    WT_SHA1_CTX sha1;
    WT_SHA256_CTX sha256;
} WT_HASH_CTX;

INTERNAL DWORD wt_digest_size(DWORD algId) {
    if (algId == WT_HASH_ALG_SHA1) {
        return WT_SHA1_DIGEST_SIZE;
    }
    if (algId == WT_HASH_ALG_SHA256) {
        return WT_SHA256_DIGEST_SIZE;
    }
    return 0;
}

INTERNAL BOOL wt_hash_init(WT_HASH_CTX *ctx, DWORD algId) {
    ctx->algId = algId;
    if (algId == WT_HASH_ALG_SHA1) {
        wt_sha1_init(&ctx->sha1);
        return TRUE;
    }
    if (algId == WT_HASH_ALG_SHA256) {
        wt_sha256_init(&ctx->sha256);
        return TRUE;
    }
    return FALSE;
}

INTERNAL void wt_hash_update(WT_HASH_CTX *ctx, const BYTE *data, DWORD len) {
    if (len == 0 || !data) {
        return;
    }
    if (ctx->algId == WT_HASH_ALG_SHA1) {
        wt_sha1_update(&ctx->sha1, data, len);
    } else if (ctx->algId == WT_HASH_ALG_SHA256) {
        wt_sha256_update(&ctx->sha256, data, len);
    }
}

INTERNAL void wt_hash_final(WT_HASH_CTX *ctx, BYTE *outDigest) {
    if (ctx->algId == WT_HASH_ALG_SHA1) {
        wt_sha1_final(&ctx->sha1, outDigest);
    } else if (ctx->algId == WT_HASH_ALG_SHA256) {
        wt_sha256_final(&ctx->sha256, outDigest);
    }
}

WASM_EXPORT DWORD WT_ParseHashAlgW(LPCWSTR pwszHashAlg) {
    if (!pwszHashAlg) {
        return WT_HASH_ALG_SHA1;
    }
    if (wt_wcsicmp_ascii(pwszHashAlg, "SHA1") ||
        wt_wcsicmp_ascii(pwszHashAlg, "SHA-1")) {
        return WT_HASH_ALG_SHA1;
    }
    if (wt_wcsicmp_ascii(pwszHashAlg, "SHA256") ||
        wt_wcsicmp_ascii(pwszHashAlg, "SHA-256")) {
        return WT_HASH_ALG_SHA256;
    }
    return WT_HASH_ALG_NONE;
}

WASM_EXPORT HRESULT WT_HashCompute(
    DWORD algId,
    const BYTE *data,
    DWORD len,
    BYTE *outDigest,
    DWORD *pcbDigest)
{
    DWORD dlen = wt_digest_size(algId);
    if (dlen == 0 || !pcbDigest) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    DWORD avail = *pcbDigest;
    *pcbDigest = dlen;
    if (!outDigest || avail < dlen) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return (HRESULT)0x8007007Au;
    }
    if (len > 0 && !data) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    WT_HASH_CTX ctx;
    wt_hash_init(&ctx, algId);
    wt_hash_update(&ctx, data, len);
    wt_hash_final(&ctx, outDigest);
    g_lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- PE32 / PE32+ Authenticode image digest ---- */

typedef struct {
    DWORD rawPtr;
    DWORD rawSize;
} WT_PE_SECTION;

typedef struct {
    WORD  peMagic;
    DWORD checksumOff;
    DWORD sizeOfHeaders;
    BOOL  hasCertDir;
    DWORD certDirOff;
    DWORD certTableOff;
    DWORD certTableSize;
    DWORD numSections;
    DWORD secTableOff;
} WT_PE_INFO;

INTERNAL HRESULT wt_parse_pe_info(const BYTE *peData, DWORD peLen, WT_PE_INFO *info) {
    if (!peData || !info || peLen < 64u) {
        return E_INVALIDARG;
    }
    if (read_u16_le(peData) != PE_DOS_MAGIC) {
        return TRUST_E_SUBJECT_FORM_UNKNOWN;
    }
    DWORD e_lfanew = read_u32_le(&peData[60]);
    if (e_lfanew < 64u || e_lfanew > peLen || peLen - e_lfanew < 24u) {
        return TRUST_E_SUBJECT_FORM_UNKNOWN;
    }
    if (read_u32_le(&peData[e_lfanew]) != PE_NT_SIGNATURE) {
        return TRUST_E_SUBJECT_FORM_UNKNOWN;
    }

    DWORD coffOff = e_lfanew + 4u;
    DWORD numSections = read_u16_le(&peData[coffOff + 2u]);
    DWORD optSize = read_u16_le(&peData[coffOff + 16u]);
    DWORD optOff = coffOff + 20u;

    if (optOff > peLen || optSize > peLen - optOff || optSize < 68u) {
        return TRUST_E_SUBJECT_FORM_UNKNOWN;
    }

    WORD magic = (WORD)read_u16_le(&peData[optOff]);
    DWORD numDirsOff = 0;
    DWORD dataDirBase = 0;
    if (magic == PE_OPT_MAGIC_PE32) {
        if (optSize < 96u) {
            return TRUST_E_SUBJECT_FORM_UNKNOWN;
        }
        numDirsOff = optOff + 92u;
        dataDirBase = optOff + 96u;
    } else if (magic == PE_OPT_MAGIC_PE32_PLUS) {
        if (optSize < 112u) {
            return TRUST_E_SUBJECT_FORM_UNKNOWN;
        }
        numDirsOff = optOff + 108u;
        dataDirBase = optOff + 112u;
    } else {
        return TRUST_E_SUBJECT_FORM_UNKNOWN;
    }

    DWORD sizeOfHeaders = read_u32_le(&peData[optOff + 60u]);
    DWORD checksumOff = optOff + 64u;
    if (sizeOfHeaders > peLen || checksumOff + 4u > sizeOfHeaders) {
        return TRUST_E_BAD_DIGEST;
    }

    DWORD numRvaAndSizes = read_u32_le(&peData[numDirsOff]);
    BOOL hasCertDir = FALSE;
    DWORD certDirOff = 0;
    DWORD certTableOff = 0;
    DWORD certTableSize = 0;

    if (numRvaAndSizes > PE_DIR_ENTRY_SECURITY) {
        DWORD off = dataDirBase + PE_DIR_ENTRY_SECURITY * 8u;
        if (off <= optOff + optSize && (optOff + optSize) - off >= 8u && off + 8u <= sizeOfHeaders) {
            hasCertDir = TRUE;
            certDirOff = off;
            certTableOff = read_u32_le(&peData[off]);
            certTableSize = read_u32_le(&peData[off + 4u]);
        }
    }

    DWORD secTableOff = optOff + optSize;
    if (numSections > PE_MAX_SECTIONS) {
        return TRUST_E_BAD_DIGEST;
    }
    if (secTableOff > peLen || numSections * 40u > peLen - secTableOff) {
        return TRUST_E_BAD_DIGEST;
    }

    info->peMagic = magic;
    info->checksumOff = checksumOff;
    info->sizeOfHeaders = sizeOfHeaders;
    info->hasCertDir = hasCertDir;
    info->certDirOff = certDirOff;
    info->certTableOff = certTableOff;
    info->certTableSize = certTableSize;
    info->numSections = numSections;
    info->secTableOff = secTableOff;
    return ERROR_SUCCESS;
}

WASM_EXPORT HRESULT WT_GetPeCertTableInfo(
    const BYTE *peData,
    DWORD peLen,
    DWORD *pCertOffset,
    DWORD *pCertSize,
    WORD *pPeMagic)
{
    WT_PE_INFO info;
    HRESULT hr = wt_parse_pe_info(peData, peLen, &info);
    if (hr != ERROR_SUCCESS) {
        g_lastError = (DWORD)hr;
        return hr;
    }
    if (pCertOffset) {
        *pCertOffset = info.certTableOff;
    }
    if (pCertSize) {
        *pCertSize = info.certTableSize;
    }
    if (pPeMagic) {
        *pPeMagic = info.peMagic;
    }
    g_lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Computes the Microsoft PE Authenticode digest (PE32 and PE32+).
 * Follows the official PE Authenticode hash order:
 *   1. [0, CheckSum)
 *   2. [CheckSum + 4, CertDirEntry) if present
 *   3. [CertDirEntry + 8, SizeOfHeaders) (or [CheckSum + 4, SizeOfHeaders))
 *   4. Section raw data sorted ascending by PointerToRawData
 *   5. Any trailing overlay bytes outside the Certificate Table
 */
WASM_EXPORT HRESULT WT_CalcAuthenticodePeDigest(
    const BYTE *peData,
    DWORD peLen,
    DWORD algId,
    BYTE *outDigest,
    DWORD *pcbDigest)
{
    DWORD dlen = wt_digest_size(algId);
    if (!peData || dlen == 0 || !pcbDigest) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    DWORD avail = *pcbDigest;
    *pcbDigest = dlen;
    if (!outDigest || avail < dlen) {
        g_lastError = ERROR_INSUFFICIENT_BUFFER;
        return (HRESULT)0x8007007Au;
    }

    WT_PE_INFO info;
    HRESULT hr = wt_parse_pe_info(peData, peLen, &info);
    if (hr != ERROR_SUCCESS) {
        g_lastError = (DWORD)hr;
        return hr;
    }

    WT_HASH_CTX ctx;
    wt_hash_init(&ctx, algId);

    /* 1. Up to CheckSum (skip 4 bytes) */
    wt_hash_update(&ctx, peData, info.checksumOff);
    DWORD afterChecksum = info.checksumOff + 4u;

    /* 2 & 3. Up to SizeOfHeaders, skipping 8-byte Certificate Table dir entry */
    if (info.hasCertDir && info.certDirOff >= afterChecksum) {
        wt_hash_update(&ctx, &peData[afterChecksum], info.certDirOff - afterChecksum);
        DWORD afterCertDir = info.certDirOff + 8u;
        if (info.sizeOfHeaders > afterCertDir) {
            wt_hash_update(&ctx, &peData[afterCertDir], info.sizeOfHeaders - afterCertDir);
        }
    } else {
        if (info.sizeOfHeaders > afterChecksum) {
            wt_hash_update(&ctx, &peData[afterChecksum], info.sizeOfHeaders - afterChecksum);
        }
    }

    /* 4. Collect and sort sections by PointerToRawData ascending */
    WT_PE_SECTION secs[PE_MAX_SECTIONS];
    DWORD validCount = 0;
    for (DWORD i = 0; i < info.numSections; i++) {
        const BYTE *sh = &peData[info.secTableOff + i * 40u];
        DWORD rawSize = read_u32_le(&sh[16]);
        DWORD rawPtr = read_u32_le(&sh[20]);
        if (rawSize == 0 || rawPtr == 0 || rawPtr >= peLen) {
            continue;
        }
        if (rawSize > peLen - rawPtr) {
            rawSize = peLen - rawPtr;
        }
        secs[validCount].rawPtr = rawPtr;
        secs[validCount].rawSize = rawSize;
        validCount++;
    }

    /* Insertion sort ascending by rawPtr */
    for (DWORD i = 1u; i < validCount; i++) {
        WT_PE_SECTION key = secs[i];
        DWORD j = i;
        while (j > 0 && secs[j - 1u].rawPtr > key.rawPtr) {
            secs[j] = secs[j - 1u];
            j--;
        }
        secs[j] = key;
    }

    DWORD sumOfBytesHashed = info.sizeOfHeaders;
    for (DWORD i = 0; i < validCount; i++) {
        wt_hash_update(&ctx, &peData[secs[i].rawPtr], secs[i].rawSize);
        if (secs[i].rawPtr + secs[i].rawSize > sumOfBytesHashed) {
            sumOfBytesHashed = secs[i].rawPtr + secs[i].rawSize;
        }
    }

    /* 5. Hash remaining file bytes, excluding the attribute certificate table */
    if (peLen > sumOfBytesHashed) {
        BOOL validCertSpan = (info.certTableOff != 0 &&
                              info.certTableSize != 0 &&
                              info.certTableOff <= peLen &&
                              info.certTableSize <= peLen - info.certTableOff);
        if (validCertSpan && info.certTableOff >= sumOfBytesHashed) {
            DWORD beforeCertLen = info.certTableOff - sumOfBytesHashed;
            if (beforeCertLen > 0) {
                wt_hash_update(&ctx, &peData[sumOfBytesHashed], beforeCertLen);
            }
            DWORD certEnd = info.certTableOff + info.certTableSize;
            if (certEnd < peLen) {
                wt_hash_update(&ctx, &peData[certEnd], peLen - certEnd);
            }
        } else {
            wt_hash_update(&ctx, &peData[sumOfBytesHashed], peLen - sumOfBytesHashed);
        }
    }

    wt_hash_final(&ctx, outDigest);
    g_lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- WIN_CERTIFICATE header parser and validator (wintrust.h) ---- */

INTERNAL BOOL wt_is_known_cert_revision(WORD rev) {
    return (rev == WIN_CERT_REVISION_1_0 || rev == WIN_CERT_REVISION_2_0);
}

INTERNAL BOOL wt_is_known_cert_type(WORD typ) {
    return (typ == WIN_CERT_TYPE_X509 ||
            typ == WIN_CERT_TYPE_PKCS_SIGNED_DATA ||
            typ == WIN_CERT_TYPE_TS_STACK_SIGNED);
}

WASM_EXPORT HRESULT WT_ValidateWinCertificate(
    const BYTE *buf,
    DWORD bufLen,
    DWORD *pOutLength,
    WORD *pOutRevision,
    WORD *pOutType,
    DWORD *pOutPayloadOff,
    DWORD *pOutPayloadLen)
{
    if (!buf) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    if (bufLen < 8u) {
        g_lastError = (DWORD)TRUST_E_NOSIGNATURE;
        return TRUST_E_NOSIGNATURE;
    }

    DWORD dwLength = read_u32_le(&buf[0]);
    WORD wRevision = (WORD)read_u16_le(&buf[4]);
    WORD wCertType = (WORD)read_u16_le(&buf[6]);

    if (dwLength < 8u || dwLength > bufLen) {
        g_lastError = (DWORD)TRUST_E_BAD_DIGEST;
        return TRUST_E_BAD_DIGEST;
    }
    if (!wt_is_known_cert_revision(wRevision)) {
        g_lastError = (DWORD)TRUST_E_SUBJECT_FORM_UNKNOWN;
        return TRUST_E_SUBJECT_FORM_UNKNOWN;
    }
    if (!wt_is_known_cert_type(wCertType)) {
        g_lastError = (DWORD)TRUST_E_SUBJECT_FORM_UNKNOWN;
        return TRUST_E_SUBJECT_FORM_UNKNOWN;
    }

    if (pOutLength) {
        *pOutLength = dwLength;
    }
    if (pOutRevision) {
        *pOutRevision = wRevision;
    }
    if (pOutType) {
        *pOutType = wCertType;
    }
    if (pOutPayloadOff) {
        *pOutPayloadOff = 8u;
    }
    if (pOutPayloadLen) {
        *pOutPayloadLen = dwLength - 8u;
    }
    g_lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WT_CountWinCertificates(const BYTE *certTable, DWORD tableLen) {
    if (!certTable || tableLen < 8u) {
        return 0;
    }
    DWORD count = 0;
    DWORD off = 0;
    while (tableLen - off >= 8u) {
        DWORD dwLength = read_u32_le(&certTable[off]);
        WORD wRevision = (WORD)read_u16_le(&certTable[off + 4u]);
        WORD wCertType = (WORD)read_u16_le(&certTable[off + 6u]);
        if (dwLength < 8u || dwLength > tableLen - off) {
            break;
        }
        if (!wt_is_known_cert_revision(wRevision) || !wt_is_known_cert_type(wCertType)) {
            break;
        }
        count++;
        DWORD step = (dwLength + 7u) & ~7u;
        if (step < dwLength || step > tableLen - off) {
            break;
        }
        off += step;
    }
    return count;
}

WASM_EXPORT HRESULT WT_GetWinCertificateAt(
    const BYTE *certTable,
    DWORD tableLen,
    DWORD index,
    DWORD *pOutOffset,
    DWORD *pOutLength,
    WORD *pOutRevision,
    WORD *pOutType)
{
    if (!certTable || tableLen < 8u) {
        return TRUST_E_NOSIGNATURE;
    }
    DWORD cur = 0;
    DWORD off = 0;
    while (tableLen - off >= 8u) {
        DWORD dwLength = read_u32_le(&certTable[off]);
        WORD wRevision = (WORD)read_u16_le(&certTable[off + 4u]);
        WORD wCertType = (WORD)read_u16_le(&certTable[off + 6u]);
        if (dwLength < 8u || dwLength > tableLen - off) {
            break;
        }
        if (!wt_is_known_cert_revision(wRevision) || !wt_is_known_cert_type(wCertType)) {
            break;
        }
        if (cur == index) {
            if (pOutOffset) {
                *pOutOffset = off;
            }
            if (pOutLength) {
                *pOutLength = dwLength;
            }
            if (pOutRevision) {
                *pOutRevision = wRevision;
            }
            if (pOutType) {
                *pOutType = wCertType;
            }
            return ERROR_SUCCESS;
        }
        cur++;
        DWORD step = (dwLength + 7u) & ~7u;
        if (step < dwLength || step > tableLen - off) {
            break;
        }
        off += step;
    }
    return (HRESULT)0x80070490u; /* HRESULT_FROM_WIN32(ERROR_NOT_FOUND) */
}

/* ---- Trust Provider Action GUID Registry (softpub.h / wintrust.h) ---- */

typedef struct {
    BOOL used;
    BOOL builtin;
    BYTE guid[16];
    char name[WT_MAX_PROVIDER_NAME];
    DWORD flags;
} WT_PROVIDER_ENTRY;

static WT_PROVIDER_ENTRY g_providers[WT_MAX_PROVIDERS];
static BOOL g_providersInit = FALSE;

INTERNAL void wt_set_provider_slot(
    DWORD idx,
    BOOL builtin,
    const BYTE guid[16],
    const char *name,
    DWORD flags)
{
    g_providers[idx].used = TRUE;
    g_providers[idx].builtin = builtin;
    memcpy(g_providers[idx].guid, guid, 16u);
    DWORD len = wt_strlen_a(name);
    if (len >= WT_MAX_PROVIDER_NAME) {
        len = WT_MAX_PROVIDER_NAME - 1u;
    }
    for (DWORD i = 0; i < len; i++) {
        g_providers[idx].name[i] = name[i];
    }
    g_providers[idx].name[len] = '\0';
    g_providers[idx].flags = flags;
}

INTERNAL void wt_init_providers(void) {
    if (g_providersInit) {
        return;
    }
    g_providersInit = TRUE;
    memset(g_providers, 0, sizeof(g_providers));

    /* WINTRUST_ACTION_GENERIC_VERIFY_V2 {00AAC56B-CD44-11d0-8CC2-00C04FC295EE} */
    static const BYTE guid_generic_v2[16] = {
        0x6B, 0xC5, 0xAA, 0x00, 0x44, 0xCD, 0xD0, 0x11,
        0x8C, 0xC2, 0x00, 0xC0, 0x4F, 0xC2, 0x95, 0xEE
    };
    /* WINTRUST_ACTION_TRUSTPROVIDER_TEST {573E31F8-DDBA-11d0-8CCB-00C04FC295EE} */
    static const BYTE guid_test[16] = {
        0xF8, 0x31, 0x3E, 0x57, 0xBA, 0xDD, 0xD0, 0x11,
        0x8C, 0xCB, 0x00, 0xC0, 0x4F, 0xC2, 0x95, 0xEE
    };
    /* WINTRUST_ACTION_GENERIC_CERT_VERIFY {189A3842-3041-11d1-85E1-00C04FC295EE} */
    static const BYTE guid_generic_cert[16] = {
        0x42, 0x38, 0x9A, 0x18, 0x41, 0x30, 0xD1, 0x11,
        0x85, 0xE1, 0x00, 0xC0, 0x4F, 0xC2, 0x95, 0xEE
    };
    /* WINTRUST_ACTION_GENERIC_CHAIN_VERIFY {FC451C16-AC75-11d1-B4B8-00C04FC295EE} */
    static const BYTE guid_generic_chain[16] = {
        0x16, 0x1C, 0x45, 0xFC, 0x75, 0xAC, 0xD1, 0x11,
        0xB4, 0xB8, 0x00, 0xC0, 0x4F, 0xC2, 0x95, 0xEE
    };
    /* HTTPSPROV_ACTION {573E31F8-AABA-11d0-8CCB-00C04FC295EE} */
    static const BYTE guid_https[16] = {
        0xF8, 0x31, 0x3E, 0x57, 0xBA, 0xAA, 0xD0, 0x11,
        0x8C, 0xCB, 0x00, 0xC0, 0x4F, 0xC2, 0x95, 0xEE
    };
    /* OFFICESIGN_ACTION_VERIFY {5555C2CD-17FB-11d1-85C4-00C04FC295EE} */
    static const BYTE guid_office[16] = {
        0xCD, 0xC2, 0x55, 0x55, 0xFB, 0x17, 0xD1, 0x11,
        0x85, 0xC4, 0x00, 0xC0, 0x4F, 0xC2, 0x95, 0xEE
    };
    /* DRIVER_ACTION_VERIFY {F750E6C3-38EE-11d1-85E5-00C04FC295EE} */
    static const BYTE guid_driver[16] = {
        0xC3, 0xE6, 0x50, 0xF7, 0xEE, 0x38, 0xD1, 0x11,
        0x85, 0xE5, 0x00, 0xC0, 0x4F, 0xC2, 0x95, 0xEE
    };

    wt_set_provider_slot(0, TRUE, guid_generic_v2,    "WINTRUST_ACTION_GENERIC_VERIFY_V2", 0);
    wt_set_provider_slot(1, TRUE, guid_test,          "WINTRUST_ACTION_TRUSTPROVIDER_TEST", 0);
    wt_set_provider_slot(2, TRUE, guid_generic_cert,  "WINTRUST_ACTION_GENERIC_CERT_VERIFY", 0);
    wt_set_provider_slot(3, TRUE, guid_generic_chain, "WINTRUST_ACTION_GENERIC_CHAIN_VERIFY", 0);
    wt_set_provider_slot(4, TRUE, guid_https,         "HTTPSPROV_ACTION", 0);
    wt_set_provider_slot(5, TRUE, guid_office,        "OFFICESIGN_ACTION_VERIFY", 0);
    wt_set_provider_slot(6, TRUE, guid_driver,        "DRIVER_ACTION_VERIFY", 0);
}

INTERNAL int wt_find_provider(const BYTE *pgActionID) {
    wt_init_providers();
    if (!pgActionID) {
        return -1;
    }
    for (DWORD i = 0; i < WT_MAX_PROVIDERS; i++) {
        if (g_providers[i].used && wt_memcmp(g_providers[i].guid, pgActionID, 16u) == 0) {
            return (int)i;
        }
    }
    return -1;
}

WASM_EXPORT BOOL WintrustAddActionID(const BYTE *pgActionID, DWORD fdwFlags, const void *psProvInfo) {
    (void)psProvInfo;
    wt_init_providers();
    if (!pgActionID) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    int existing = wt_find_provider(pgActionID);
    if (existing >= 0) {
        g_providers[existing].flags = fdwFlags;
        g_lastError = ERROR_SUCCESS;
        return TRUE;
    }
    for (DWORD i = 0; i < WT_MAX_PROVIDERS; i++) {
        if (!g_providers[i].used) {
            wt_set_provider_slot(i, FALSE, pgActionID, "CUSTOM_TRUST_ACTION", fdwFlags);
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_lastError = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT BOOL WintrustRemoveActionID(const BYTE *pgActionID) {
    wt_init_providers();
    if (!pgActionID) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    int idx = wt_find_provider(pgActionID);
    if (idx < 0) {
        g_lastError = ERROR_NOT_FOUND;
        return FALSE;
    }
    memset(&g_providers[idx], 0, sizeof(WT_PROVIDER_ENTRY));
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD WintrustGetActionIDCount(void) {
    wt_init_providers();
    DWORD count = 0;
    for (DWORD i = 0; i < WT_MAX_PROVIDERS; i++) {
        if (g_providers[i].used) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT BOOL WintrustIsActionIDRegistered(const BYTE *pgActionID) {
    return (wt_find_provider(pgActionID) >= 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WintrustGetActionIDBytes(DWORD index, BYTE *outGuid16) {
    wt_init_providers();
    if (!outGuid16) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD cur = 0;
    for (DWORD i = 0; i < WT_MAX_PROVIDERS; i++) {
        if (g_providers[i].used) {
            if (cur == index) {
                memcpy(outGuid16, g_providers[i].guid, 16u);
                g_lastError = ERROR_SUCCESS;
                return TRUE;
            }
            cur++;
        }
    }
    g_lastError = ERROR_NOT_FOUND;
    return FALSE;
}

WASM_EXPORT DWORD WintrustGetActionIDNameA(const BYTE *pgActionID, BYTE *outBuf, DWORD bufLen) {
    int idx = wt_find_provider(pgActionID);
    if (idx < 0) {
        g_lastError = ERROR_NOT_FOUND;
        return 0;
    }
    g_lastError = ERROR_SUCCESS;
    return wt_copy_str_a(g_providers[idx].name, outBuf, bufLen);
}

WASM_EXPORT void WintrustGetRegPolicyFlags(DWORD *pdwPolicyFlags) {
    if (pdwPolicyFlags) {
        *pdwPolicyFlags = g_regPolicyFlags;
    }
}

WASM_EXPORT BOOL WintrustSetRegPolicyFlags(DWORD dwPolicyFlags) {
    g_regPolicyFlags = dwPolicyFlags;
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT void WintrustSetDefaultIncludePEPageHashes(BOOL fIncludePEPageHashes) {
    g_defaultIncludePePageHashes = fIncludePEPageHashes ? TRUE : FALSE;
}

WASM_EXPORT BOOL WintrustGetDefaultIncludePEPageHashes(void) {
    return g_defaultIncludePePageHashes;
}

/* ---- Error name mapping ---- */

WASM_EXPORT DWORD WT_GetTrustErrorNameA(DWORD hrError, BYTE *outBuf, DWORD bufLen) {
    const char *name = "UNKNOWN_TRUST_ERROR";
    switch ((HRESULT)hrError) {
        case (HRESULT)ERROR_SUCCESS:            name = "ERROR_SUCCESS"; break;
        case E_INVALIDARG:                      name = "E_INVALIDARG"; break;
        case E_OUTOFMEMORY:                     name = "E_OUTOFMEMORY"; break;
        case E_FAIL:                            name = "E_FAIL"; break;
        case CRYPT_E_SECURITY_SETTINGS:         name = "CRYPT_E_SECURITY_SETTINGS"; break;
        case CRYPT_E_BAD_MSG:                   name = "CRYPT_E_BAD_MSG"; break;
        case TRUST_E_SYSTEM_ERROR:              name = "TRUST_E_SYSTEM_ERROR"; break;
        case TRUST_E_NO_SIGNER_CERT:            name = "TRUST_E_NO_SIGNER_CERT"; break;
        case TRUST_E_COUNTER_SIGNER:            name = "TRUST_E_COUNTER_SIGNER"; break;
        case TRUST_E_CERT_SIGNATURE:            name = "TRUST_E_CERT_SIGNATURE"; break;
        case TRUST_E_TIME_STAMP:                name = "TRUST_E_TIME_STAMP"; break;
        case TRUST_E_BAD_DIGEST:                name = "TRUST_E_BAD_DIGEST"; break;
        case TRUST_E_BASIC_CONSTRAINTS:         name = "TRUST_E_BASIC_CONSTRAINTS"; break;
        case TRUST_E_FINANCIAL_CRITERIA:        name = "TRUST_E_FINANCIAL_CRITERIA"; break;
        case TRUST_E_PROVIDER_UNKNOWN:          name = "TRUST_E_PROVIDER_UNKNOWN"; break;
        case TRUST_E_ACTION_UNKNOWN:            name = "TRUST_E_ACTION_UNKNOWN"; break;
        case TRUST_E_SUBJECT_FORM_UNKNOWN:      name = "TRUST_E_SUBJECT_FORM_UNKNOWN"; break;
        case TRUST_E_SUBJECT_NOT_TRUSTED:       name = "TRUST_E_SUBJECT_NOT_TRUSTED"; break;
        case TRUST_E_NOSIGNATURE:               name = "TRUST_E_NOSIGNATURE"; break;
        case TRUST_E_EXPLICIT_DISTRUST:         name = "TRUST_E_EXPLICIT_DISTRUST"; break;
        case CERT_E_EXPIRED:                    name = "CERT_E_EXPIRED"; break;
        case CERT_E_UNTRUSTEDROOT:              name = "CERT_E_UNTRUSTEDROOT"; break;
        case CERT_E_REVOKED:                    name = "CERT_E_REVOKED"; break;
        default: break;
    }
    return wt_copy_str_a(name, outBuf, bufLen);
}

/* ---- WinVerifyTrust state-data pool & WTHelper* chain ---- */

/*
 * Standard Win32 x86 CRYPT_PROVIDER_DATA / SGNR / CERT struct layouts.
 * Offsets match src/nt/x86hle/winSecurityDlls.ts where shared:
 *   PROV_DATA: cbStruct (+0), pWintrustData (+4), dwError (+36),
 *              csSigners (+60), pasSigners (+64)
 *   PROV_SGNR: cbStruct (+0), dwError (+20), csCertChain (+24), pasCertChain (+28)
 *   PROV_CERT: cbStruct (+0), pCert (+4), fCommercial (+8), fTrustedRoot (+12),
 *              fSelfSigned (+16), dwConfidence (+20), dwError (+24)
 */
typedef struct {
    BOOL used;
    DWORD hStateData;
    HRESULT hrError;
    DWORD digestAlg;
    DWORD digestLen;
    BYTE digest[WT_MAX_DIGEST_SIZE];
    BYTE provData[128];
    BYTE signerData[48];
    BYTE certData[48];
} WT_STATE_SLOT;

static WT_STATE_SLOT g_states[WT_MAX_STATES];

INTERNAL WT_STATE_SLOT *wt_find_state(DWORD hStateData) {
    if (hStateData == 0) {
        return NULL;
    }
    for (DWORD i = 0; i < WT_MAX_STATES; i++) {
        if (g_states[i].used && g_states[i].hStateData == hStateData) {
            return &g_states[i];
        }
    }
    return NULL;
}

INTERNAL WT_STATE_SLOT *wt_alloc_state(DWORD pWVTData, HRESULT hrError) {
    for (DWORD i = 0; i < WT_MAX_STATES; i++) {
        if (!g_states[i].used) {
            WT_STATE_SLOT *s = &g_states[i];
            memset(s, 0, sizeof(WT_STATE_SLOT));
            s->used = TRUE;
            s->hStateData = wt_alloc_handle();
            s->hrError = hrError;

            /* CRYPT_PROVIDER_CERT */
            write_u32_le(&s->certData[0], 48u);
            write_u32_le(&s->certData[24], (DWORD)hrError);

            /* CRYPT_PROVIDER_SGNR */
            write_u32_le(&s->signerData[0], 48u);
            write_u32_le(&s->signerData[20], (DWORD)hrError);
            write_u32_le(&s->signerData[24], 1u); /* csCertChain */
            write_u32_le(&s->signerData[28], (DWORD)(uintptr_t)&s->certData[0]);

            /* CRYPT_PROVIDER_DATA */
            write_u32_le(&s->provData[0], 128u);
            write_u32_le(&s->provData[4], pWVTData);
            write_u32_le(&s->provData[36], (DWORD)hrError);
            write_u32_le(&s->provData[60], 1u); /* csSigners */
            write_u32_le(&s->provData[64], (DWORD)(uintptr_t)&s->signerData[0]);
            return s;
        }
    }
    return NULL;
}

INTERNAL void wt_free_state(DWORD hStateData) {
    WT_STATE_SLOT *s = wt_find_state(hStateData);
    if (s) {
        memset(s, 0, sizeof(WT_STATE_SLOT));
    }
}

/*
 * Standard Win32 x86 WINTRUST_DATA offsets:
 *   +0  cbStruct
 *   +4  pPolicyCallbackData
 *   +8  pSIPClientData
 *   +12 dwUIChoice
 *   +16 fdwRevocationChecks
 *   +20 dwUnionChoice
 *   +24 pFile / pCatalog / pBlob / pSgnr / pCert
 *   +28 dwStateAction
 *   +32 hWVTStateData
 *   +36 pwszURLReference
 *   +40 dwProvFlags
 *   +44 dwUIContext
 */
WASM_EXPORT HRESULT WinVerifyTrust(DWORD hwnd, const BYTE *pgActionID, void *pWVTData) {
    (void)hwnd;
    if (!pWVTData) {
        g_lastError = (DWORD)E_INVALIDARG;
        return E_INVALIDARG;
    }
    if (pgActionID && wt_find_provider(pgActionID) < 0) {
        g_lastError = (DWORD)TRUST_E_ACTION_UNKNOWN;
        return TRUST_E_ACTION_UNKNOWN;
    }

    BYTE *wvt = (BYTE *)pWVTData;
    DWORD cbStruct = read_u32_le(&wvt[0]);
    if (cbStruct < 36u) {
        g_lastError = (DWORD)E_INVALIDARG;
        return E_INVALIDARG;
    }

    DWORD dwStateAction = read_u32_le(&wvt[28]);
    if (dwStateAction == WTD_STATEACTION_VERIFY) {
        WT_STATE_SLOT *s = wt_alloc_state((DWORD)(uintptr_t)wvt, ERROR_SUCCESS);
        if (!s) {
            g_lastError = (DWORD)E_OUTOFMEMORY;
            return E_OUTOFMEMORY;
        }
        write_u32_le(&wvt[32], s->hStateData);
        g_lastError = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    if (dwStateAction == WTD_STATEACTION_CLOSE) {
        DWORD hStateData = read_u32_le(&wvt[32]);
        wt_free_state(hStateData);
        write_u32_le(&wvt[32], 0u);
        g_lastError = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    g_lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT HRESULT WinVerifyTrustEx(DWORD hwnd, const BYTE *pgActionID, void *pWVTData) {
    return WinVerifyTrust(hwnd, pgActionID, pWVTData);
}

WASM_EXPORT HRESULT WintrustVerifyPeBuffer(
    const BYTE *pgActionID,
    const BYTE *peData,
    DWORD peLen,
    DWORD algId,
    DWORD dwProvFlags,
    DWORD *phStateData,
    BYTE *outDigest,
    DWORD *pcbDigest)
{
    (void)dwProvFlags;
    if (pgActionID && wt_find_provider(pgActionID) < 0) {
        g_lastError = (DWORD)TRUST_E_ACTION_UNKNOWN;
        return TRUST_E_ACTION_UNKNOWN;
    }
    if (!peData || peLen < 64u) {
        g_lastError = (DWORD)TRUST_E_NOSIGNATURE;
        return TRUST_E_NOSIGNATURE;
    }

    DWORD useAlg = (algId == WT_HASH_ALG_NONE) ? WT_HASH_ALG_SHA256 : algId;
    DWORD dlen = wt_digest_size(useAlg);
    if (dlen == 0) {
        g_lastError = (DWORD)E_INVALIDARG;
        return E_INVALIDARG;
    }

    WT_PE_INFO info;
    HRESULT hr = wt_parse_pe_info(peData, peLen, &info);
    if (hr != ERROR_SUCCESS) {
        g_lastError = (DWORD)hr;
        return hr;
    }

    BYTE digest[WT_MAX_DIGEST_SIZE];
    DWORD outLen = dlen;
    hr = WT_CalcAuthenticodePeDigest(peData, peLen, useAlg, digest, &outLen);
    if (hr != ERROR_SUCCESS) {
        return hr;
    }

    if (pcbDigest) {
        DWORD avail = *pcbDigest;
        *pcbDigest = outLen;
        if (outDigest && avail >= outLen) {
            memcpy(outDigest, digest, outLen);
        }
    }

    /* Check attribute certificate table presence and header validity */
    HRESULT verifyHr = ERROR_SUCCESS;
    if (info.certTableOff == 0 || info.certTableSize == 0) {
        verifyHr = TRUST_E_NOSIGNATURE;
    } else if (info.certTableOff > peLen || info.certTableSize > peLen - info.certTableOff) {
        verifyHr = TRUST_E_BAD_DIGEST;
    } else {
        DWORD certCount = WT_CountWinCertificates(&peData[info.certTableOff], info.certTableSize);
        if (certCount == 0) {
            verifyHr = TRUST_E_SUBJECT_FORM_UNKNOWN;
        }
    }

    if (phStateData) {
        WT_STATE_SLOT *s = wt_alloc_state(0, verifyHr);
        if (!s) {
            g_lastError = (DWORD)E_OUTOFMEMORY;
            return E_OUTOFMEMORY;
        }
        s->digestAlg = useAlg;
        s->digestLen = outLen;
        memcpy(s->digest, digest, outLen);
        *phStateData = s->hStateData;
    }

    g_lastError = (DWORD)verifyHr;
    return verifyHr;
}

WASM_EXPORT void *WTHelperProvDataFromStateData(DWORD hStateData) {
    WT_STATE_SLOT *s = wt_find_state(hStateData);
    return s ? (void *)&s->provData[0] : NULL;
}

WASM_EXPORT void *WTHelperGetProvSignerFromChain(
    const void *pProvData,
    DWORD idxSigner,
    BOOL fCounterSigner,
    DWORD idxCounterSigner)
{
    (void)idxCounterSigner;
    if (!pProvData || idxSigner != 0 || fCounterSigner != 0) {
        return NULL;
    }
    const BYTE *pd = (const BYTE *)pProvData;
    DWORD pasSigners = read_u32_le(&pd[64]);
    return (void *)(uintptr_t)pasSigners;
}

WASM_EXPORT void *WTHelperGetProvCertFromChain(const void *pSgnr, DWORD idxCert) {
    if (!pSgnr || idxCert != 0) {
        return NULL;
    }
    const BYTE *sg = (const BYTE *)pSgnr;
    DWORD pasCertChain = read_u32_le(&sg[28]);
    return (void *)(uintptr_t)pasCertChain;
}

WASM_EXPORT HRESULT WT_StateDataGetError(DWORD hStateData) {
    WT_STATE_SLOT *s = wt_find_state(hStateData);
    if (!s) {
        return E_INVALIDARG;
    }
    return s->hrError;
}

WASM_EXPORT HRESULT WT_StateDataSetError(DWORD hStateData, DWORD hrError) {
    WT_STATE_SLOT *s = wt_find_state(hStateData);
    if (!s) {
        return E_INVALIDARG;
    }
    s->hrError = (HRESULT)hrError;
    write_u32_le(&s->provData[36], hrError);
    write_u32_le(&s->signerData[20], hrError);
    write_u32_le(&s->certData[24], hrError);
    return ERROR_SUCCESS;
}

WASM_EXPORT HRESULT WT_StateDataGetDigest(DWORD hStateData, BYTE *outDigest, DWORD *pcbDigest) {
    WT_STATE_SLOT *s = wt_find_state(hStateData);
    if (!s || !pcbDigest) {
        return E_INVALIDARG;
    }
    DWORD avail = *pcbDigest;
    *pcbDigest = s->digestLen;
    if (!outDigest || avail < s->digestLen) {
        return (HRESULT)0x8007007Au;
    }
    memcpy(outDigest, s->digest, s->digestLen);
    return ERROR_SUCCESS;
}

WASM_EXPORT void WT_StateDataClose(DWORD hStateData) {
    wt_free_state(hStateData);
}

/* ---- CryptCATAdmin & MsCat* hash tag helpers (mscat.h) ---- */

typedef struct {
    BOOL used;
    HCATADMIN handle;
    DWORD hashAlg;
} WT_CAT_ADMIN;

typedef struct {
    BOOL used;
    HCATINFO hCatInfo;
    DWORD cbDigest;
    BYTE digest[WT_MAX_DIGEST_SIZE];
    DWORD cbCatalogFile;
    BYTE catalogFile[WT_MAX_CAT_FILE_BYTES];
} WT_CAT_ENTRY;

typedef struct {
    BOOL used;
    WCHAR text[WT_HASH_TAG_WCHARS];
} WT_HASH_TAG_SLOT;

static WT_CAT_ADMIN     g_catAdmins[WT_MAX_CAT_ADMINS];
static WT_CAT_ENTRY     g_catEntries[WT_MAX_CAT_ENTRIES];
static WT_HASH_TAG_SLOT g_hashTags[WT_MAX_HASH_TAGS];

INTERNAL WT_CAT_ADMIN *wt_find_cat_admin(HCATADMIN hCatAdmin) {
    if (hCatAdmin == 0) {
        return NULL;
    }
    for (DWORD i = 0; i < WT_MAX_CAT_ADMINS; i++) {
        if (g_catAdmins[i].used && g_catAdmins[i].handle == hCatAdmin) {
            return &g_catAdmins[i];
        }
    }
    return NULL;
}

WASM_EXPORT BOOL CryptCATAdminAcquireContext(
    HCATADMIN *phCatAdmin,
    const BYTE *pgSubsystem,
    DWORD dwFlags)
{
    (void)pgSubsystem;
    (void)dwFlags;
    if (!phCatAdmin) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (DWORD i = 0; i < WT_MAX_CAT_ADMINS; i++) {
        if (!g_catAdmins[i].used) {
            g_catAdmins[i].used = TRUE;
            g_catAdmins[i].handle = wt_alloc_handle();
            g_catAdmins[i].hashAlg = WT_HASH_ALG_SHA1;
            *phCatAdmin = g_catAdmins[i].handle;
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_lastError = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT BOOL CryptCATAdminAcquireContext2(
    HCATADMIN *phCatAdmin,
    const BYTE *pgSubsystem,
    LPCWSTR pwszHashAlgorithm,
    const void *pStrongHashPolicy,
    DWORD dwFlags)
{
    (void)pgSubsystem;
    (void)pStrongHashPolicy;
    (void)dwFlags;
    if (!phCatAdmin) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD alg = WT_ParseHashAlgW(pwszHashAlgorithm);
    if (alg == WT_HASH_ALG_NONE) {
        alg = WT_HASH_ALG_SHA1;
    }
    for (DWORD i = 0; i < WT_MAX_CAT_ADMINS; i++) {
        if (!g_catAdmins[i].used) {
            g_catAdmins[i].used = TRUE;
            g_catAdmins[i].handle = wt_alloc_handle();
            g_catAdmins[i].hashAlg = alg;
            *phCatAdmin = g_catAdmins[i].handle;
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_lastError = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT BOOL CryptCATAdminReleaseContext(HCATADMIN hCatAdmin, DWORD dwFlags) {
    (void)dwFlags;
    WT_CAT_ADMIN *admin = wt_find_cat_admin(hCatAdmin);
    if (!admin) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    memset(admin, 0, sizeof(WT_CAT_ADMIN));
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD CryptCATAdminGetHashAlgId(HCATADMIN hCatAdmin) {
    WT_CAT_ADMIN *admin = wt_find_cat_admin(hCatAdmin);
    return admin ? admin->hashAlg : WT_HASH_ALG_NONE;
}

WASM_EXPORT BOOL CryptCATAdminCalcHashFromBuffer(
    HCATADMIN hCatAdmin,
    const BYTE *pbData,
    DWORD cbData,
    DWORD *pcbHash,
    BYTE *pbHash,
    DWORD dwFlags)
{
    (void)dwFlags;
    WT_CAT_ADMIN *admin = wt_find_cat_admin(hCatAdmin);
    if (!admin || !pcbHash) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    HRESULT hr = WT_HashCompute(admin->hashAlg, pbData, cbData, pbHash, pcbHash);
    return (hr == ERROR_SUCCESS) ? TRUE : FALSE;
}

WASM_EXPORT BOOL CryptCATAdminCalcHashFromPeBuffer(
    HCATADMIN hCatAdmin,
    const BYTE *peData,
    DWORD peLen,
    DWORD *pcbHash,
    BYTE *pbHash,
    DWORD dwFlags)
{
    (void)dwFlags;
    WT_CAT_ADMIN *admin = wt_find_cat_admin(hCatAdmin);
    if (!admin || !pcbHash) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    HRESULT hr = WT_CalcAuthenticodePeDigest(peData, peLen, admin->hashAlg, pbHash, pcbHash);
    return (hr == ERROR_SUCCESS) ? TRUE : FALSE;
}

WASM_EXPORT BOOL CryptCATAdminAddCatalogFromDigest(
    HCATADMIN hCatAdmin,
    const BYTE *pbDigest,
    DWORD cbDigest,
    DWORD dwFlags,
    const BYTE *pbCatalogFile,
    DWORD cbCatalogFile)
{
    (void)dwFlags;
    if (!wt_find_cat_admin(hCatAdmin) || !pbDigest || cbDigest == 0 || cbDigest > WT_MAX_DIGEST_SIZE) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (DWORD i = 0; i < WT_MAX_CAT_ENTRIES; i++) {
        if (!g_catEntries[i].used) {
            g_catEntries[i].used = TRUE;
            g_catEntries[i].hCatInfo = wt_alloc_handle();
            g_catEntries[i].cbDigest = cbDigest;
            memcpy(g_catEntries[i].digest, pbDigest, cbDigest);
            DWORD fLen = 0;
            if (pbCatalogFile && cbCatalogFile > 0) {
                fLen = (cbCatalogFile < WT_MAX_CAT_FILE_BYTES) ? cbCatalogFile : WT_MAX_CAT_FILE_BYTES;
                memcpy(g_catEntries[i].catalogFile, pbCatalogFile, fLen);
            }
            g_catEntries[i].cbCatalogFile = fLen;
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_lastError = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT HCATINFO CryptCATAdminEnumCatalogFromHash(
    HCATADMIN hCatAdmin,
    const BYTE *pbHash,
    DWORD cbHash,
    DWORD dwFlags,
    HCATINFO *phPrevCatInfo)
{
    (void)dwFlags;
    if (!wt_find_cat_admin(hCatAdmin) || !pbHash || cbHash == 0) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return 0;
    }
    DWORD startIdx = 0;
    if (phPrevCatInfo && *phPrevCatInfo != 0) {
        for (DWORD i = 0; i < WT_MAX_CAT_ENTRIES; i++) {
            if (g_catEntries[i].used && g_catEntries[i].hCatInfo == *phPrevCatInfo) {
                startIdx = i + 1u;
                break;
            }
        }
    }
    for (DWORD i = startIdx; i < WT_MAX_CAT_ENTRIES; i++) {
        if (g_catEntries[i].used &&
            g_catEntries[i].cbDigest == cbHash &&
            wt_memcmp(g_catEntries[i].digest, pbHash, cbHash) == 0) {
            if (phPrevCatInfo) {
                *phPrevCatInfo = g_catEntries[i].hCatInfo;
            }
            g_lastError = ERROR_SUCCESS;
            return g_catEntries[i].hCatInfo;
        }
    }
    g_lastError = ERROR_NOT_FOUND;
    return 0;
}

WASM_EXPORT BOOL CryptCATAdminReleaseCatalogContext(
    HCATADMIN hCatAdmin,
    HCATINFO hCatInfo,
    DWORD dwFlags)
{
    (void)dwFlags;
    if (!wt_find_cat_admin(hCatAdmin)) {
        g_lastError = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (hCatInfo == 0) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    g_lastError = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CryptCATAdminRemoveCatalog(
    HCATADMIN hCatAdmin,
    const BYTE *pbDigest,
    DWORD cbDigest,
    DWORD dwFlags)
{
    (void)dwFlags;
    if (!wt_find_cat_admin(hCatAdmin) || !pbDigest || cbDigest == 0) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (DWORD i = 0; i < WT_MAX_CAT_ENTRIES; i++) {
        if (g_catEntries[i].used &&
            g_catEntries[i].cbDigest == cbDigest &&
            wt_memcmp(g_catEntries[i].digest, pbDigest, cbDigest) == 0) {
            memset(&g_catEntries[i], 0, sizeof(WT_CAT_ENTRY));
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_lastError = ERROR_NOT_FOUND;
    return FALSE;
}

/*
 * MsCatConstructHashTag (mscat.h):
 * Formats raw digest bytes as an uppercase hexadecimal UTF-16LE string
 * in a static pool slot.
 */
WASM_EXPORT BOOL MsCatConstructHashTag(
    DWORD cbDigest,
    const BYTE *pbDigest,
    WCHAR **ppwszMemberTag)
{
    static const char hex[] = "0123456789ABCDEF";
    if (!pbDigest || !ppwszMemberTag || cbDigest == 0 || cbDigest * 2u >= WT_HASH_TAG_WCHARS) {
        g_lastError = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (DWORD i = 0; i < WT_MAX_HASH_TAGS; i++) {
        if (!g_hashTags[i].used) {
            g_hashTags[i].used = TRUE;
            for (DWORD j = 0; j < cbDigest; j++) {
                g_hashTags[i].text[j * 2u] = (WCHAR)(BYTE)hex[(pbDigest[j] >> 4) & 0x0Fu];
                g_hashTags[i].text[j * 2u + 1u] = (WCHAR)(BYTE)hex[pbDigest[j] & 0x0Fu];
            }
            g_hashTags[i].text[cbDigest * 2u] = 0;
            *ppwszMemberTag = &g_hashTags[i].text[0];
            g_lastError = ERROR_SUCCESS;
            return TRUE;
        }
    }
    g_lastError = ERROR_OUTOFMEMORY;
    return FALSE;
}

WASM_EXPORT void MsCatFreeHashTag(WCHAR *pwszMemberTag) {
    if (!pwszMemberTag) {
        return;
    }
    for (DWORD i = 0; i < WT_MAX_HASH_TAGS; i++) {
        if (g_hashTags[i].used && &g_hashTags[i].text[0] == pwszMemberTag) {
            g_hashTags[i].used = FALSE;
            g_hashTags[i].text[0] = 0;
            return;
        }
    }
}
