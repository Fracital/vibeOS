/*
 * Modern Windows webauthn.dll CTAP2/CBOR core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows WebAuthn SDK (webauthn.h, winerror.h):
 *     WEBAUTHN_API_VERSION_1..7, WEBAUTHN_COSE_ALGORITHM_* constants,
 *     WebAuthNGetApiVersionNumber,
 *     WebAuthNIsUserVerifyingPlatformAuthenticatorAvailable,
 *     WebAuthNGetErrorName, and Win32/HRESULT error codes.
 *   - W3C WebAuthn Level 2 (and BE/BS flags from Level 3):
 *     authenticatorData 37-byte header, flags (UP/UV/BE/BS/AT/ED),
 *     attestedCredentialData (AAGUID, credentialIdLength, credentialId,
 *     credentialPublicKey), extensions, and CollectedClientData JSON
 *     framing and verification.
 *   - RFC 8949 (CBOR):
 *     Major types 0..7, deterministic/canonical encoding rules (4.2.1),
 *     strict canonical decoding, map key ordering, recursive validation,
 *     and RFC 3629 UTF-8 validation.
 *   - RFC 9052 / RFC 8152 (COSE):
 *     COSE_Key labels (kty, kid, alg, key_ops, base_iv), EC2 (P-256,
 *     P-384, P-521), OKP (Ed25519, Ed448), and RSA key validation and
 *     canonical encoding helpers.
 *   - FIDO CTAP 2.1:
 *     Command byte framing and response status/CBOR payload parsing.
 *   - FIPS 180-4 (SHA-256) and RFC 4648 Section 5 (base64url unpadded).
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
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef const WCHAR *PCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 / HRESULT error codes (winerror.h) ---- */

#define ERROR_SUCCESS                  ((DWORD)0u)
#define ERROR_INVALID_DATA             ((DWORD)13u)
#define ERROR_OUTOFMEMORY              ((DWORD)14u)
#define ERROR_NOT_SUPPORTED            ((DWORD)50u)
#define ERROR_INVALID_PARAMETER        ((DWORD)87u)
#define ERROR_INSUFFICIENT_BUFFER      ((DWORD)122u)

#define S_OK                           ((HRESULT)0x00000000)
#define E_NOTIMPL                      ((HRESULT)0x80004001)
#define E_FAIL                         ((HRESULT)0x80004005)
#define E_OUTOFMEMORY                  ((HRESULT)0x8007000E)
#define E_INVALIDARG                   ((HRESULT)0x80070057)
#define HR_ERROR_INVALID_DATA          ((HRESULT)0x8007000D)
#define HR_ERROR_NOT_SUPPORTED         ((HRESULT)0x80070032)
#define HR_ERROR_INSUFFICIENT_BUFFER   ((HRESULT)0x8007007A)
#define NTE_BAD_DATA                   ((HRESULT)0x80090005)
#define NTE_INVALID_PARAMETER          ((HRESULT)0x80090027)
#define NTE_NOT_SUPPORTED              ((HRESULT)0x80090029)

/* ---- Windows WebAuthn API versions (webauthn.h) ---- */

#define WEBAUTHN_API_VERSION_1         1u
#define WEBAUTHN_API_VERSION_2         2u
#define WEBAUTHN_API_VERSION_3         3u
#define WEBAUTHN_API_VERSION_4         4u
#define WEBAUTHN_API_VERSION_5         5u
#define WEBAUTHN_API_VERSION_6         6u
#define WEBAUTHN_API_VERSION_7         7u
#define WEBAUTHN_API_CURRENT_VERSION   WEBAUTHN_API_VERSION_7

/* ---- RFC 9052 / webauthn.h COSE constants ---- */

#define COSE_KTY_OKP                   1
#define COSE_KTY_EC2                   2
#define COSE_KTY_RSA                   3
#define COSE_KTY_SYMMETRIC             4

#define COSE_CRV_P256                  1
#define COSE_CRV_P384                  2
#define COSE_CRV_P521                  3
#define COSE_CRV_ED25519               6
#define COSE_CRV_ED448                 7

#define COSE_LABEL_KTY                 1
#define COSE_LABEL_KID                 2
#define COSE_LABEL_ALG                 3
#define COSE_LABEL_KEY_OPS             4
#define COSE_LABEL_BASE_IV             5
#define COSE_LABEL_CRV                 (-1)
#define COSE_LABEL_X                   (-2)
#define COSE_LABEL_Y                   (-3)
#define COSE_LABEL_RSA_N               (-1)
#define COSE_LABEL_RSA_E               (-2)

#define WEBAUTHN_COSE_ALG_ES256        (-7)
#define WEBAUTHN_COSE_ALG_EDDSA        (-8)
#define WEBAUTHN_COSE_ALG_ES384        (-35)
#define WEBAUTHN_COSE_ALG_ES512        (-36)
#define WEBAUTHN_COSE_ALG_PS256        (-37)
#define WEBAUTHN_COSE_ALG_PS384        (-38)
#define WEBAUTHN_COSE_ALG_PS512        (-39)
#define WEBAUTHN_COSE_ALG_RS256        (-257)
#define WEBAUTHN_COSE_ALG_RS384        (-258)
#define WEBAUTHN_COSE_ALG_RS512        (-259)
#define WEBAUTHN_COSE_ALG_RS1          (-65535)

/* ---- CBOR major types and status codes (RFC 8949) ---- */

#define CBOR_MT_UINT                   0u
#define CBOR_MT_NINT                   1u
#define CBOR_MT_BSTR                   2u
#define CBOR_MT_TSTR                   3u
#define CBOR_MT_ARRAY                  4u
#define CBOR_MT_MAP                    5u
#define CBOR_MT_TAG                    6u
#define CBOR_MT_SIMPLE                 7u

#define CBOR_SIMPLE_FALSE              20u
#define CBOR_SIMPLE_TRUE               21u
#define CBOR_SIMPLE_NULL               22u
#define CBOR_SIMPLE_UNDEFINED          23u

#define CBOR_OK                        0
#define CBOR_ERR_NULL                  (-1)
#define CBOR_ERR_TRUNCATED             (-2)
#define CBOR_ERR_OVERFLOW              (-3)
#define CBOR_ERR_NON_CANONICAL         (-4)
#define CBOR_ERR_INDEFINITE            (-5)
#define CBOR_ERR_INVALID_SIMPLE        (-6)
#define CBOR_ERR_INVALID_UTF8          (-7)
#define CBOR_ERR_DEPTH                 (-8)
#define CBOR_ERR_TRAILING              (-9)
#define CBOR_ERR_UNSORTED_MAP          (-10)
#define CBOR_ERR_DUPLICATE_KEY         (-11)
#define CBOR_ERR_NOT_FOUND             (-12)
#define CBOR_ERR_BAD_TYPE              (-13)
#define CBOR_ERR_INVALID_ARG           (-14)

/* ---- WebAuthn status codes and flags ---- */

#define WEBAUTHN_AUTH_DATA_HEADER_LEN  37u
#define WEBAUTHN_RP_ID_HASH_LEN        32u
#define WEBAUTHN_AAGUID_LEN            16u

#define WEBAUTHN_FLAG_UP               ((BYTE)0x01u)
#define WEBAUTHN_FLAG_UV               ((BYTE)0x04u)
#define WEBAUTHN_FLAG_BE               ((BYTE)0x08u)
#define WEBAUTHN_FLAG_BS               ((BYTE)0x10u)
#define WEBAUTHN_FLAG_AT               ((BYTE)0x40u)
#define WEBAUTHN_FLAG_ED               ((BYTE)0x80u)

#define WEBAUTHN_CEREMONY_CREATE       0u
#define WEBAUTHN_CEREMONY_GET          1u

#define WEBAUTHN_OK                    0
#define WEBAUTHN_ERR_NULL              (-1)
#define WEBAUTHN_ERR_INVALID_ARG       (-2)
#define WEBAUTHN_ERR_TRUNCATED         (-3)
#define WEBAUTHN_ERR_OVERFLOW          (-4)
#define WEBAUTHN_ERR_BAD_FLAGS         (-5)
#define WEBAUTHN_ERR_BAD_CBOR          (-6)
#define WEBAUTHN_ERR_TRAILING          (-7)
#define WEBAUTHN_ERR_BAD_COSE          (-8)
#define WEBAUTHN_ERR_UNSUPPORTED_ALG   (-9)
#define WEBAUTHN_ERR_BAD_BASE64        (-10)
#define WEBAUTHN_ERR_BAD_JSON          (-11)
#define WEBAUTHN_ERR_MISMATCH          (-12)

/* ---- CTAP 2.1 command and status constants ---- */

#define CTAP2_CMD_MAKE_CREDENTIAL      ((BYTE)0x01u)
#define CTAP2_CMD_GET_ASSERTION        ((BYTE)0x02u)
#define CTAP2_CMD_GET_INFO             ((BYTE)0x04u)
#define CTAP2_CMD_CLIENT_PIN           ((BYTE)0x06u)
#define CTAP2_CMD_RESET                ((BYTE)0x07u)
#define CTAP2_CMD_GET_NEXT_ASSERTION   ((BYTE)0x08u)
#define CTAP2_CMD_BIO_ENROLLMENT       ((BYTE)0x09u)
#define CTAP2_CMD_CREDENTIAL_MGMT      ((BYTE)0x0Au)
#define CTAP2_CMD_SELECTION            ((BYTE)0x0Bu)
#define CTAP2_CMD_LARGE_BLOBS          ((BYTE)0x0Cu)
#define CTAP2_CMD_CONFIG               ((BYTE)0x0Du)

#define CTAP2_OK                       ((BYTE)0x00u)
#define CTAP2_ERR_INVALID_COMMAND      ((BYTE)0x01u)
#define CTAP2_ERR_INVALID_PARAMETER    ((BYTE)0x02u)
#define CTAP2_ERR_INVALID_LENGTH       ((BYTE)0x03u)
#define CTAP2_ERR_INVALID_SEQ          ((BYTE)0x04u)
#define CTAP2_ERR_TIMEOUT              ((BYTE)0x05u)
#define CTAP2_ERR_INVALID_CBOR         ((BYTE)0x11u)
#define CTAP2_ERR_INVALID_CBOR_TYPE    ((BYTE)0x12u)
#define CTAP2_ERR_MISSING_PARAMETER    ((BYTE)0x14u)
#define CTAP2_ERR_CREDENTIAL_EXCLUDED  ((BYTE)0x19u)
#define CTAP2_ERR_NO_CREDENTIALS       ((BYTE)0x2Eu)
#define CTAP2_ERR_USER_ACTION_PENDING  ((BYTE)0x2Fu)
#define CTAP2_ERR_PIN_AUTH_INVALID     ((BYTE)0x36u)
#define CTAP2_ERR_OPERATION_DENIED     ((BYTE)0x39u)

/* ---- Static state and bump arena (zero imports) ---- */

#define WEBAUTHN_ARENA_CAP             65536u
#define CBOR_DEFAULT_MAX_DEPTH         32u

static BYTE  g_arena[WEBAUTHN_ARENA_CAP];
static DWORD g_arena_off = 0u;
static DWORD g_last_error = ERROR_SUCCESS;

/* ---- POD output structures (ILP32 layout) ---- */

typedef struct {
    uint32_t major;
    uint32_t additional;
    uint32_t header_len;
    uint32_t total_len;
    uint32_t payload_offset;
    uint32_t payload_len;
    uint64_t arg;
} CborItem;

typedef struct {
    uint32_t rp_id_hash_off;
    uint32_t flags;
    uint32_t sign_count;
    uint32_t aaguid_off;
    uint32_t cred_id_off;
    uint32_t cred_id_len;
    uint32_t cose_key_off;
    uint32_t cose_key_len;
    uint32_t ext_off;
    uint32_t ext_len;
    uint32_t total_len;
} AuthDataParsed;

typedef struct {
    int32_t  kty;
    int32_t  alg;
    int32_t  crv;
    uint32_t x_off;
    uint32_t x_len;
    uint32_t y_off;
    uint32_t y_len;
    uint32_t n_off;
    uint32_t n_len;
    uint32_t e_off;
    uint32_t e_len;
} CoseKeyInfo;

/* ---- Freestanding memory helpers ---- */

INTERNAL void wa_memset(void *dst, BYTE val, uint32_t len) {
    BYTE *p = (BYTE *)dst;
    for (uint32_t i = 0u; i < len; i++) {
        p[i] = val;
    }
}

INTERNAL void wa_memcpy(void *dst, const void *src, uint32_t len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (uint32_t i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL int32_t wa_memcmp(const void *a, const void *b, uint32_t len) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    for (uint32_t i = 0u; i < len; i++) {
        if (pa[i] != pb[i]) {
            return (int32_t)pa[i] - (int32_t)pb[i];
        }
    }
    return 0;
}

INTERNAL uint32_t wa_ct_memeq(const BYTE *a, const BYTE *b, uint32_t len) {
    uint32_t diff = 0u;
    for (uint32_t i = 0u; i < len; i++) {
        diff |= (uint32_t)(a[i] ^ b[i]);
    }
    return (diff == 0u) ? 1u : 0u;
}

INTERNAL uint32_t wa_read_be16(const BYTE *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

INTERNAL uint32_t wa_read_be32(const BYTE *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

INTERNAL uint64_t wa_read_be64(const BYTE *p) {
    return ((uint64_t)wa_read_be32(p) << 32) | (uint64_t)wa_read_be32(p + 4u);
}

INTERNAL void wa_write_be32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

/* ---- Arena exports for freestanding JS callers ---- */

WASM_EXPORT void webauthn_arena_reset(void) {
    g_arena_off = 0u;
}

WASM_EXPORT uint32_t webauthn_arena_used(void) {
    return g_arena_off;
}

WASM_EXPORT uint32_t webauthn_arena_cap(void) {
    return WEBAUTHN_ARENA_CAP;
}

WASM_EXPORT BYTE *webauthn_alloc(uint32_t size) {
    uint32_t aligned = (size + 7u) & ~7u;
    if (aligned < size || aligned > WEBAUTHN_ARENA_CAP - g_arena_off) {
        g_last_error = ERROR_OUTOFMEMORY;
        return NULL;
    }
    BYTE *ptr = &g_arena[g_arena_off];
    g_arena_off += aligned;
    return ptr;
}

/* ---- FIPS 180-4 SHA-256 ---- */

static const uint32_t g_sha256_k[64] = {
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
    uint32_t state[8];
    uint64_t bitlen;
    BYTE     buf[64];
    uint32_t buflen;
} WaSha256Ctx;

INTERNAL uint32_t wa_rotr32(uint32_t x, uint32_t n) {
    return (x >> n) | (x << (32u - n));
}

INTERNAL void wa_sha256_transform(WaSha256Ctx *ctx, const BYTE block[64]) {
    uint32_t w[64];
    for (uint32_t i = 0u; i < 16u; i++) {
        w[i] = wa_read_be32(block + i * 4u);
    }
    for (uint32_t i = 16u; i < 64u; i++) {
        uint32_t s0 = wa_rotr32(w[i - 15u], 7u) ^ wa_rotr32(w[i - 15u], 18u) ^ (w[i - 15u] >> 3);
        uint32_t s1 = wa_rotr32(w[i - 2u], 17u) ^ wa_rotr32(w[i - 2u], 19u) ^ (w[i - 2u] >> 10);
        w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
    }

    uint32_t a = ctx->state[0];
    uint32_t b = ctx->state[1];
    uint32_t c = ctx->state[2];
    uint32_t d = ctx->state[3];
    uint32_t e = ctx->state[4];
    uint32_t f = ctx->state[5];
    uint32_t g = ctx->state[6];
    uint32_t h = ctx->state[7];

    for (uint32_t i = 0u; i < 64u; i++) {
        uint32_t S1 = wa_rotr32(e, 6u) ^ wa_rotr32(e, 11u) ^ wa_rotr32(e, 25u);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t t1 = h + S1 + ch + g_sha256_k[i] + w[i];
        uint32_t S0 = wa_rotr32(a, 2u) ^ wa_rotr32(a, 13u) ^ wa_rotr32(a, 22u);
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

INTERNAL void wa_sha256_init(WaSha256Ctx *ctx) {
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

INTERNAL void wa_sha256_update(WaSha256Ctx *ctx, const BYTE *data, uint32_t len) {
    for (uint32_t i = 0u; i < len; i++) {
        ctx->buf[ctx->buflen++] = data[i];
        if (ctx->buflen == 64u) {
            wa_sha256_transform(ctx, ctx->buf);
            ctx->bitlen += 512u;
            ctx->buflen = 0u;
        }
    }
}

INTERNAL void wa_sha256_final(WaSha256Ctx *ctx, BYTE out[32]) {
    uint32_t i = ctx->buflen;
    ctx->bitlen += (uint64_t)ctx->buflen * 8u;
    ctx->buf[i++] = 0x80u;
    if (i > 56u) {
        while (i < 64u) {
            ctx->buf[i++] = 0u;
        }
        wa_sha256_transform(ctx, ctx->buf);
        i = 0u;
    }
    while (i < 56u) {
        ctx->buf[i++] = 0u;
    }
    wa_write_be32(ctx->buf + 56u, (uint32_t)(ctx->bitlen >> 32));
    wa_write_be32(ctx->buf + 60u, (uint32_t)(ctx->bitlen & 0xFFFFFFFFu));
    wa_sha256_transform(ctx, ctx->buf);
    for (uint32_t j = 0u; j < 8u; j++) {
        wa_write_be32(out + j * 4u, ctx->state[j]);
    }
}

WASM_EXPORT int32_t webauthn_sha256(const BYTE *data, uint32_t len, BYTE *out32) {
    if (!out32 || (len > 0u && !data)) {
        return WEBAUTHN_ERR_NULL;
    }
    WaSha256Ctx ctx;
    wa_sha256_init(&ctx);
    if (len > 0u) {
        wa_sha256_update(&ctx, data, len);
    }
    wa_sha256_final(&ctx, out32);
    return WEBAUTHN_OK;
}

WASM_EXPORT int32_t webauthn_compute_rp_id_hash(
    const BYTE *rp_id,
    uint32_t rp_id_len,
    BYTE *out32
) {
    if (!rp_id || rp_id_len == 0u || !out32) {
        return WEBAUTHN_ERR_INVALID_ARG;
    }
    return webauthn_sha256(rp_id, rp_id_len, out32);
}

/* ---- RFC 3629 strict UTF-8 validator ---- */

WASM_EXPORT int32_t cbor_utf8_validate(const BYTE *buf, uint32_t len) {
    if (len > 0u && !buf) {
        return CBOR_ERR_NULL;
    }
    uint32_t i = 0u;
    while (i < len) {
        BYTE b0 = buf[i];
        if (b0 <= 0x7Fu) {
            i += 1u;
        } else if (b0 >= 0xC2u && b0 <= 0xDFu) {
            if (i + 1u >= len) {
                return CBOR_ERR_INVALID_UTF8;
            }
            BYTE b1 = buf[i + 1u];
            if ((b1 & 0xC0u) != 0x80u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            i += 2u;
        } else if (b0 >= 0xE0u && b0 <= 0xEFu) {
            if (i + 2u >= len) {
                return CBOR_ERR_INVALID_UTF8;
            }
            BYTE b1 = buf[i + 1u];
            BYTE b2 = buf[i + 2u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            if (b0 == 0xE0u && b1 < 0xA0u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            if (b0 == 0xEDu && b1 >= 0xA0u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            i += 3u;
        } else if (b0 >= 0xF0u && b0 <= 0xF4u) {
            if (i + 3u >= len) {
                return CBOR_ERR_INVALID_UTF8;
            }
            BYTE b1 = buf[i + 1u];
            BYTE b2 = buf[i + 2u];
            BYTE b3 = buf[i + 3u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            if (b0 == 0xF0u && b1 < 0x90u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            if (b0 == 0xF4u && b1 >= 0x90u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            i += 4u;
        } else {
            return CBOR_ERR_INVALID_UTF8;
        }
    }
    return CBOR_OK;
}

/* ---- RFC 8949 CBOR canonical encoder ---- */

INTERNAL int32_t cbor_encode_head(BYTE *out, uint32_t out_cap, uint32_t major, uint64_t arg) {
    if (!out) {
        return CBOR_ERR_NULL;
    }
    BYTE mt = (BYTE)((major & 0x07u) << 5);
    if (arg < 24u) {
        if (out_cap < 1u) {
            return CBOR_ERR_OVERFLOW;
        }
        out[0] = (BYTE)(mt | (BYTE)arg);
        return 1;
    }
    if (arg <= 0xFFu) {
        if (out_cap < 2u) {
            return CBOR_ERR_OVERFLOW;
        }
        out[0] = (BYTE)(mt | 24u);
        out[1] = (BYTE)arg;
        return 2;
    }
    if (arg <= 0xFFFFu) {
        if (out_cap < 3u) {
            return CBOR_ERR_OVERFLOW;
        }
        out[0] = (BYTE)(mt | 25u);
        out[1] = (BYTE)((arg >> 8) & 0xFFu);
        out[2] = (BYTE)(arg & 0xFFu);
        return 3;
    }
    if (arg <= 0xFFFFFFFFu) {
        if (out_cap < 5u) {
            return CBOR_ERR_OVERFLOW;
        }
        out[0] = (BYTE)(mt | 26u);
        wa_write_be32(out + 1u, (uint32_t)arg);
        return 5;
    }
    if (out_cap < 9u) {
        return CBOR_ERR_OVERFLOW;
    }
    out[0] = (BYTE)(mt | 27u);
    wa_write_be32(out + 1u, (uint32_t)(arg >> 32));
    wa_write_be32(out + 5u, (uint32_t)(arg & 0xFFFFFFFFu));
    return 9;
}

WASM_EXPORT int32_t cbor_encode_uint64(BYTE *out, uint32_t out_cap, uint64_t val) {
    return cbor_encode_head(out, out_cap, CBOR_MT_UINT, val);
}

/* Encodes negative integer (-1 - mag). */
WASM_EXPORT int32_t cbor_encode_nint64(BYTE *out, uint32_t out_cap, uint64_t mag) {
    return cbor_encode_head(out, out_cap, CBOR_MT_NINT, mag);
}

WASM_EXPORT int32_t cbor_encode_int64(BYTE *out, uint32_t out_cap, int64_t val) {
    if (val >= 0) {
        return cbor_encode_head(out, out_cap, CBOR_MT_UINT, (uint64_t)val);
    }
    /* Avoid signed overflow on INT64_MIN: -1 - val == ~(uint64_t)val. */
    uint64_t mag = ~(uint64_t)val;
    return cbor_encode_head(out, out_cap, CBOR_MT_NINT, mag);
}

WASM_EXPORT int32_t cbor_encode_bstr(
    BYTE *out,
    uint32_t out_cap,
    const BYTE *data,
    uint32_t len
) {
    if (!out || (len > 0u && !data)) {
        return CBOR_ERR_NULL;
    }
    int32_t hlen = cbor_encode_head(out, out_cap, CBOR_MT_BSTR, (uint64_t)len);
    if (hlen < 0) {
        return hlen;
    }
    if (len > out_cap - (uint32_t)hlen) {
        return CBOR_ERR_OVERFLOW;
    }
    if (len > 0u) {
        wa_memcpy(out + (uint32_t)hlen, data, len);
    }
    return hlen + (int32_t)len;
}

WASM_EXPORT int32_t cbor_encode_tstr(
    BYTE *out,
    uint32_t out_cap,
    const BYTE *utf8,
    uint32_t len
) {
    if (!out || (len > 0u && !utf8)) {
        return CBOR_ERR_NULL;
    }
    int32_t uerr = cbor_utf8_validate(utf8, len);
    if (uerr != CBOR_OK) {
        return uerr;
    }
    int32_t hlen = cbor_encode_head(out, out_cap, CBOR_MT_TSTR, (uint64_t)len);
    if (hlen < 0) {
        return hlen;
    }
    if (len > out_cap - (uint32_t)hlen) {
        return CBOR_ERR_OVERFLOW;
    }
    if (len > 0u) {
        wa_memcpy(out + (uint32_t)hlen, utf8, len);
    }
    return hlen + (int32_t)len;
}

WASM_EXPORT int32_t cbor_encode_array_header(BYTE *out, uint32_t out_cap, uint32_t count) {
    return cbor_encode_head(out, out_cap, CBOR_MT_ARRAY, (uint64_t)count);
}

WASM_EXPORT int32_t cbor_encode_map_header(BYTE *out, uint32_t out_cap, uint32_t pairs) {
    return cbor_encode_head(out, out_cap, CBOR_MT_MAP, (uint64_t)pairs);
}

WASM_EXPORT int32_t cbor_encode_tag(BYTE *out, uint32_t out_cap, uint64_t tag) {
    return cbor_encode_head(out, out_cap, CBOR_MT_TAG, tag);
}

WASM_EXPORT int32_t cbor_encode_bool(BYTE *out, uint32_t out_cap, BYTE b) {
    if (!out) {
        return CBOR_ERR_NULL;
    }
    if (out_cap < 1u) {
        return CBOR_ERR_OVERFLOW;
    }
    out[0] = (BYTE)((7u << 5) | (b ? CBOR_SIMPLE_TRUE : CBOR_SIMPLE_FALSE));
    return 1;
}

WASM_EXPORT int32_t cbor_encode_null(BYTE *out, uint32_t out_cap) {
    if (!out) {
        return CBOR_ERR_NULL;
    }
    if (out_cap < 1u) {
        return CBOR_ERR_OVERFLOW;
    }
    out[0] = (BYTE)((7u << 5) | CBOR_SIMPLE_NULL);
    return 1;
}

WASM_EXPORT int32_t cbor_encode_undefined(BYTE *out, uint32_t out_cap) {
    if (!out) {
        return CBOR_ERR_NULL;
    }
    if (out_cap < 1u) {
        return CBOR_ERR_OVERFLOW;
    }
    out[0] = (BYTE)((7u << 5) | CBOR_SIMPLE_UNDEFINED);
    return 1;
}

WASM_EXPORT int32_t cbor_encode_simple(BYTE *out, uint32_t out_cap, BYTE val) {
    if (!out) {
        return CBOR_ERR_NULL;
    }
    if (val >= 24u && val <= 31u) {
        return CBOR_ERR_INVALID_SIMPLE;
    }
    if (val < 24u) {
        if (out_cap < 1u) {
            return CBOR_ERR_OVERFLOW;
        }
        out[0] = (BYTE)((7u << 5) | val);
        return 1;
    }
    if (out_cap < 2u) {
        return CBOR_ERR_OVERFLOW;
    }
    out[0] = (BYTE)((7u << 5) | 24u);
    out[1] = val;
    return 2;
}

/* RFC 8949 Section 4.2.1 deterministic map key ordering (bytewise lex). */
WASM_EXPORT int32_t cbor_canonical_key_cmp(
    const BYTE *a,
    uint32_t a_len,
    const BYTE *b,
    uint32_t b_len
) {
    uint32_t min_len = (a_len < b_len) ? a_len : b_len;
    if (min_len > 0u) {
        int32_t c = wa_memcmp(a, b, min_len);
        if (c != 0) {
            return c;
        }
    }
    if (a_len < b_len) {
        return -1;
    }
    if (a_len > b_len) {
        return 1;
    }
    return 0;
}

/* ---- RFC 8949 CBOR decoder and validator ---- */

WASM_EXPORT int32_t cbor_decode_item(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t strict_canonical,
    CborItem *out
) {
    if (!buf || !out) {
        return CBOR_ERR_NULL;
    }
    if (buf_len == 0u) {
        return CBOR_ERR_TRUNCATED;
    }

    BYTE ib = buf[0];
    uint32_t major = (uint32_t)(ib >> 5);
    uint32_t ai = (uint32_t)(ib & 0x1Fu);
    uint32_t hlen = 1u;
    uint64_t arg = 0u;

    if (ai < 24u) {
        arg = (uint64_t)ai;
    } else if (ai == 24u) {
        if (buf_len < 2u) {
            return CBOR_ERR_TRUNCATED;
        }
        arg = (uint64_t)buf[1];
        hlen = 2u;
        if (strict_canonical && arg < 24u) {
            return CBOR_ERR_NON_CANONICAL;
        }
        if (major == CBOR_MT_SIMPLE && arg < 32u) {
            return CBOR_ERR_INVALID_SIMPLE;
        }
    } else if (ai == 25u) {
        if (buf_len < 3u) {
            return CBOR_ERR_TRUNCATED;
        }
        arg = (uint64_t)wa_read_be16(buf + 1u);
        hlen = 3u;
        if (strict_canonical && major != CBOR_MT_SIMPLE && arg <= 0xFFu) {
            return CBOR_ERR_NON_CANONICAL;
        }
    } else if (ai == 26u) {
        if (buf_len < 5u) {
            return CBOR_ERR_TRUNCATED;
        }
        arg = (uint64_t)wa_read_be32(buf + 1u);
        hlen = 5u;
        if (strict_canonical && major != CBOR_MT_SIMPLE && arg <= 0xFFFFu) {
            return CBOR_ERR_NON_CANONICAL;
        }
    } else if (ai == 27u) {
        if (buf_len < 9u) {
            return CBOR_ERR_TRUNCATED;
        }
        arg = wa_read_be64(buf + 1u);
        hlen = 9u;
        if (strict_canonical && major != CBOR_MT_SIMPLE && arg <= 0xFFFFFFFFu) {
            return CBOR_ERR_NON_CANONICAL;
        }
    } else if (ai == 31u) {
        return CBOR_ERR_INDEFINITE;
    } else {
        /* Additional info 28, 29, 30 are malformed per RFC 8949. */
        return CBOR_ERR_INVALID_SIMPLE;
    }

    wa_memset(out, 0u, (uint32_t)sizeof(CborItem));
    out->major = major;
    out->additional = ai;
    out->header_len = hlen;
    out->arg = arg;

    if (major == CBOR_MT_BSTR || major == CBOR_MT_TSTR) {
        if (arg > (uint64_t)(buf_len - hlen)) {
            return CBOR_ERR_TRUNCATED;
        }
        uint32_t plen = (uint32_t)arg;
        if (major == CBOR_MT_TSTR) {
            int32_t uerr = cbor_utf8_validate(buf + hlen, plen);
            if (uerr != CBOR_OK) {
                return uerr;
            }
        }
        out->payload_offset = hlen;
        out->payload_len = plen;
        out->total_len = hlen + plen;
    } else if (major == CBOR_MT_ARRAY || major == CBOR_MT_MAP) {
        if (arg > 0xFFFFFFFFu) {
            return CBOR_ERR_OVERFLOW;
        }
        out->payload_len = (uint32_t)arg;
        out->total_len = hlen;
    } else {
        out->total_len = hlen;
    }

    return CBOR_OK;
}

INTERNAL int32_t cbor_skip_item_inner(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t strict_canonical,
    uint32_t depth,
    uint32_t max_depth,
    uint32_t *out_consumed
) {
    if (depth > max_depth) {
        return CBOR_ERR_DEPTH;
    }
    CborItem item;
    int32_t err = cbor_decode_item(buf, buf_len, strict_canonical, &item);
    if (err != CBOR_OK) {
        return err;
    }

    uint32_t pos = item.total_len;

    if (item.major == CBOR_MT_ARRAY) {
        for (uint32_t i = 0u; i < item.payload_len; i++) {
            uint32_t sub = 0u;
            err = cbor_skip_item_inner(
                buf + pos,
                buf_len - pos,
                strict_canonical,
                depth + 1u,
                max_depth,
                &sub
            );
            if (err != CBOR_OK) {
                return err;
            }
            pos += sub;
        }
    } else if (item.major == CBOR_MT_MAP) {
        const BYTE *prev_key = NULL;
        uint32_t prev_key_len = 0u;
        for (uint32_t i = 0u; i < item.payload_len; i++) {
            uint32_t klen = 0u;
            const BYTE *kptr = buf + pos;
            err = cbor_skip_item_inner(
                kptr,
                buf_len - pos,
                strict_canonical,
                depth + 1u,
                max_depth,
                &klen
            );
            if (err != CBOR_OK) {
                return err;
            }
            if (strict_canonical && prev_key != NULL) {
                int32_t cmp = cbor_canonical_key_cmp(prev_key, prev_key_len, kptr, klen);
                if (cmp == 0) {
                    return CBOR_ERR_DUPLICATE_KEY;
                }
                if (cmp > 0) {
                    return CBOR_ERR_UNSORTED_MAP;
                }
            }
            prev_key = kptr;
            prev_key_len = klen;
            pos += klen;

            uint32_t vlen = 0u;
            err = cbor_skip_item_inner(
                buf + pos,
                buf_len - pos,
                strict_canonical,
                depth + 1u,
                max_depth,
                &vlen
            );
            if (err != CBOR_OK) {
                return err;
            }
            pos += vlen;
        }
    } else if (item.major == CBOR_MT_TAG) {
        uint32_t sub = 0u;
        err = cbor_skip_item_inner(
            buf + pos,
            buf_len - pos,
            strict_canonical,
            depth + 1u,
            max_depth,
            &sub
        );
        if (err != CBOR_OK) {
            return err;
        }
        pos += sub;
    }

    *out_consumed = pos;
    return CBOR_OK;
}

WASM_EXPORT int32_t cbor_skip_item(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t strict_canonical,
    uint32_t max_depth,
    uint32_t *out_consumed
) {
    if (!buf || !out_consumed) {
        return CBOR_ERR_NULL;
    }
    uint32_t limit = (max_depth == 0u) ? CBOR_DEFAULT_MAX_DEPTH : max_depth;
    return cbor_skip_item_inner(buf, buf_len, strict_canonical, 0u, limit, out_consumed);
}

WASM_EXPORT int32_t cbor_validate(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t strict_canonical,
    uint32_t max_depth
) {
    if (!buf) {
        return CBOR_ERR_NULL;
    }
    uint32_t consumed = 0u;
    int32_t err = cbor_skip_item(buf, buf_len, strict_canonical, max_depth, &consumed);
    if (err != CBOR_OK) {
        return err;
    }
    if (consumed != buf_len) {
        return CBOR_ERR_TRAILING;
    }
    return CBOR_OK;
}

INTERNAL int32_t cbor_item_to_i64(const CborItem *item, int64_t *out_val) {
    if (item->major == CBOR_MT_UINT) {
        if (item->arg > 0x7FFFFFFFFFFFFFFFull) {
            return CBOR_ERR_OVERFLOW;
        }
        *out_val = (int64_t)item->arg;
        return CBOR_OK;
    }
    if (item->major == CBOR_MT_NINT) {
        if (item->arg > 0x7FFFFFFFFFFFFFFFull) {
            return CBOR_ERR_OVERFLOW;
        }
        *out_val = -1 - (int64_t)item->arg;
        return CBOR_OK;
    }
    return CBOR_ERR_BAD_TYPE;
}

WASM_EXPORT int32_t cbor_map_lookup_int(
    const BYTE *buf,
    uint32_t buf_len,
    int64_t key,
    uint32_t *out_val_off,
    uint32_t *out_val_len
) {
    if (!buf || !out_val_off || !out_val_len) {
        return CBOR_ERR_NULL;
    }
    CborItem map;
    int32_t err = cbor_decode_item(buf, buf_len, 0u, &map);
    if (err != CBOR_OK) {
        return err;
    }
    if (map.major != CBOR_MT_MAP) {
        return CBOR_ERR_BAD_TYPE;
    }
    uint32_t pos = map.header_len;
    for (uint32_t i = 0u; i < map.payload_len; i++) {
        CborItem k;
        err = cbor_decode_item(buf + pos, buf_len - pos, 0u, &k);
        if (err != CBOR_OK) {
            return err;
        }
        uint32_t klen = 0u;
        err = cbor_skip_item(buf + pos, buf_len - pos, 0u, CBOR_DEFAULT_MAX_DEPTH, &klen);
        if (err != CBOR_OK) {
            return err;
        }
        pos += klen;

        uint32_t voff = pos;
        uint32_t vlen = 0u;
        err = cbor_skip_item(buf + voff, buf_len - voff, 0u, CBOR_DEFAULT_MAX_DEPTH, &vlen);
        if (err != CBOR_OK) {
            return err;
        }
        pos += vlen;

        int64_t kv = 0;
        if (cbor_item_to_i64(&k, &kv) == CBOR_OK && kv == key) {
            *out_val_off = voff;
            *out_val_len = vlen;
            return CBOR_OK;
        }
    }
    return CBOR_ERR_NOT_FOUND;
}

WASM_EXPORT int32_t cbor_map_lookup_tstr(
    const BYTE *buf,
    uint32_t buf_len,
    const BYTE *key,
    uint32_t key_len,
    uint32_t *out_val_off,
    uint32_t *out_val_len
) {
    if (!buf || (key_len > 0u && !key) || !out_val_off || !out_val_len) {
        return CBOR_ERR_NULL;
    }
    CborItem map;
    int32_t err = cbor_decode_item(buf, buf_len, 0u, &map);
    if (err != CBOR_OK) {
        return err;
    }
    if (map.major != CBOR_MT_MAP) {
        return CBOR_ERR_BAD_TYPE;
    }
    uint32_t pos = map.header_len;
    for (uint32_t i = 0u; i < map.payload_len; i++) {
        CborItem k;
        err = cbor_decode_item(buf + pos, buf_len - pos, 0u, &k);
        if (err != CBOR_OK) {
            return err;
        }
        const BYTE *kptr = buf + pos;
        uint32_t klen = 0u;
        err = cbor_skip_item(kptr, buf_len - pos, 0u, CBOR_DEFAULT_MAX_DEPTH, &klen);
        if (err != CBOR_OK) {
            return err;
        }
        pos += klen;

        uint32_t voff = pos;
        uint32_t vlen = 0u;
        err = cbor_skip_item(buf + voff, buf_len - voff, 0u, CBOR_DEFAULT_MAX_DEPTH, &vlen);
        if (err != CBOR_OK) {
            return err;
        }
        pos += vlen;

        if (k.major == CBOR_MT_TSTR && k.payload_len == key_len) {
            if (key_len == 0u || wa_memcmp(kptr + k.payload_offset, key, key_len) == 0) {
                *out_val_off = voff;
                *out_val_len = vlen;
                return CBOR_OK;
            }
        }
    }
    return CBOR_ERR_NOT_FOUND;
}

/* ---- RFC 9052 / RFC 8152 COSE algorithm & key validation ---- */

WASM_EXPORT uint32_t cose_alg_is_supported(int32_t alg) {
    switch (alg) {
        case WEBAUTHN_COSE_ALG_ES256:
        case WEBAUTHN_COSE_ALG_ES384:
        case WEBAUTHN_COSE_ALG_ES512:
        case WEBAUTHN_COSE_ALG_EDDSA:
        case WEBAUTHN_COSE_ALG_PS256:
        case WEBAUTHN_COSE_ALG_PS384:
        case WEBAUTHN_COSE_ALG_PS512:
        case WEBAUTHN_COSE_ALG_RS256:
        case WEBAUTHN_COSE_ALG_RS384:
        case WEBAUTHN_COSE_ALG_RS512:
        case WEBAUTHN_COSE_ALG_RS1:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT int32_t cose_alg_get_key_type(int32_t alg) {
    switch (alg) {
        case WEBAUTHN_COSE_ALG_ES256:
        case WEBAUTHN_COSE_ALG_ES384:
        case WEBAUTHN_COSE_ALG_ES512:
            return COSE_KTY_EC2;
        case WEBAUTHN_COSE_ALG_EDDSA:
            return COSE_KTY_OKP;
        case WEBAUTHN_COSE_ALG_PS256:
        case WEBAUTHN_COSE_ALG_PS384:
        case WEBAUTHN_COSE_ALG_PS512:
        case WEBAUTHN_COSE_ALG_RS256:
        case WEBAUTHN_COSE_ALG_RS384:
        case WEBAUTHN_COSE_ALG_RS512:
        case WEBAUTHN_COSE_ALG_RS1:
            return COSE_KTY_RSA;
        default:
            return 0;
    }
}

WASM_EXPORT int32_t cose_alg_get_curve(int32_t alg) {
    switch (alg) {
        case WEBAUTHN_COSE_ALG_ES256: return COSE_CRV_P256;
        case WEBAUTHN_COSE_ALG_ES384: return COSE_CRV_P384;
        case WEBAUTHN_COSE_ALG_ES512: return COSE_CRV_P521;
        case WEBAUTHN_COSE_ALG_EDDSA: return COSE_CRV_ED25519;
        default:                      return 0;
    }
}

INTERNAL int32_t cose_read_i32_field(
    const BYTE *cbor,
    uint32_t cbor_len,
    int64_t label,
    int32_t *out_val
) {
    uint32_t voff = 0u;
    uint32_t vlen = 0u;
    int32_t err = cbor_map_lookup_int(cbor, cbor_len, label, &voff, &vlen);
    if (err != CBOR_OK) {
        return err;
    }
    CborItem item;
    err = cbor_decode_item(cbor + voff, vlen, 0u, &item);
    if (err != CBOR_OK) {
        return err;
    }
    int64_t val64 = 0;
    err = cbor_item_to_i64(&item, &val64);
    if (err != CBOR_OK) {
        return err;
    }
    if (val64 < (int64_t)(-2147483647 - 1) || val64 > (int64_t)2147483647) {
        return CBOR_ERR_OVERFLOW;
    }
    *out_val = (int32_t)val64;
    return CBOR_OK;
}

INTERNAL int32_t cose_read_bstr_field(
    const BYTE *cbor,
    uint32_t cbor_len,
    int64_t label,
    uint32_t *out_off,
    uint32_t *out_len
) {
    uint32_t voff = 0u;
    uint32_t vlen = 0u;
    int32_t err = cbor_map_lookup_int(cbor, cbor_len, label, &voff, &vlen);
    if (err != CBOR_OK) {
        return err;
    }
    CborItem item;
    err = cbor_decode_item(cbor + voff, vlen, 0u, &item);
    if (err != CBOR_OK) {
        return err;
    }
    if (item.major != CBOR_MT_BSTR) {
        return CBOR_ERR_BAD_TYPE;
    }
    *out_off = voff + item.payload_offset;
    *out_len = item.payload_len;
    return CBOR_OK;
}

WASM_EXPORT int32_t cose_validate_key(
    const BYTE *cbor,
    uint32_t cbor_len,
    CoseKeyInfo *out
) {
    if (!cbor || !out) {
        return WEBAUTHN_ERR_NULL;
    }
    wa_memset(out, 0u, (uint32_t)sizeof(CoseKeyInfo));

    if (cbor_validate(cbor, cbor_len, 0u, CBOR_DEFAULT_MAX_DEPTH) != CBOR_OK) {
        return WEBAUTHN_ERR_BAD_CBOR;
    }

    int32_t kty = 0;
    int32_t alg = 0;
    if (cose_read_i32_field(cbor, cbor_len, COSE_LABEL_KTY, &kty) != CBOR_OK) {
        return WEBAUTHN_ERR_BAD_COSE;
    }
    if (cose_read_i32_field(cbor, cbor_len, COSE_LABEL_ALG, &alg) != CBOR_OK) {
        return WEBAUTHN_ERR_BAD_COSE;
    }
    if (!cose_alg_is_supported(alg)) {
        return WEBAUTHN_ERR_UNSUPPORTED_ALG;
    }
    if (cose_alg_get_key_type(alg) != kty) {
        return WEBAUTHN_ERR_BAD_COSE;
    }

    out->kty = kty;
    out->alg = alg;

    if (kty == COSE_KTY_EC2) {
        int32_t crv = 0;
        if (cose_read_i32_field(cbor, cbor_len, COSE_LABEL_CRV, &crv) != CBOR_OK) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        uint32_t expected_coord_len = 0u;
        if (alg == WEBAUTHN_COSE_ALG_ES256 && crv == COSE_CRV_P256) {
            expected_coord_len = 32u;
        } else if (alg == WEBAUTHN_COSE_ALG_ES384 && crv == COSE_CRV_P384) {
            expected_coord_len = 48u;
        } else if (alg == WEBAUTHN_COSE_ALG_ES512 && crv == COSE_CRV_P521) {
            expected_coord_len = 66u;
        } else {
            return WEBAUTHN_ERR_BAD_COSE;
        }

        uint32_t x_off = 0u, x_len = 0u;
        uint32_t y_off = 0u, y_len = 0u;
        if (cose_read_bstr_field(cbor, cbor_len, COSE_LABEL_X, &x_off, &x_len) != CBOR_OK) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        if (cose_read_bstr_field(cbor, cbor_len, COSE_LABEL_Y, &y_off, &y_len) != CBOR_OK) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        if (x_len != expected_coord_len || y_len != expected_coord_len) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        out->crv = crv;
        out->x_off = x_off;
        out->x_len = x_len;
        out->y_off = y_off;
        out->y_len = y_len;
        return WEBAUTHN_OK;
    }

    if (kty == COSE_KTY_OKP) {
        int32_t crv = 0;
        if (cose_read_i32_field(cbor, cbor_len, COSE_LABEL_CRV, &crv) != CBOR_OK) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        uint32_t expected_x_len = 0u;
        if (crv == COSE_CRV_ED25519) {
            expected_x_len = 32u;
        } else if (crv == COSE_CRV_ED448) {
            expected_x_len = 57u;
        } else {
            return WEBAUTHN_ERR_BAD_COSE;
        }

        uint32_t x_off = 0u, x_len = 0u;
        if (cose_read_bstr_field(cbor, cbor_len, COSE_LABEL_X, &x_off, &x_len) != CBOR_OK) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        if (x_len != expected_x_len) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        out->crv = crv;
        out->x_off = x_off;
        out->x_len = x_len;
        return WEBAUTHN_OK;
    }

    if (kty == COSE_KTY_RSA) {
        uint32_t n_off = 0u, n_len = 0u;
        uint32_t e_off = 0u, e_len = 0u;
        if (cose_read_bstr_field(cbor, cbor_len, COSE_LABEL_RSA_N, &n_off, &n_len) != CBOR_OK) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        if (cose_read_bstr_field(cbor, cbor_len, COSE_LABEL_RSA_E, &e_off, &e_len) != CBOR_OK) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        if (n_len < 64u || e_len == 0u || e_len > 8u) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        BYTE e_nz = 0u;
        for (uint32_t i = 0u; i < e_len; i++) {
            e_nz |= cbor[e_off + i];
        }
        if (e_nz == 0u) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        out->n_off = n_off;
        out->n_len = n_len;
        out->e_off = e_off;
        out->e_len = e_len;
        return WEBAUTHN_OK;
    }

    return WEBAUTHN_ERR_BAD_COSE;
}

/*
 * Encodes an ES256 P-256 COSE_Key in RFC 8949 canonical key order:
 *   1 (0x01) -> 2 (EC2)
 *   3 (0x03) -> -7 (ES256)
 *  -1 (0x20) -> 1 (P-256)
 *  -2 (0x21) -> bstr(32) x
 *  -3 (0x22) -> bstr(32) y
 */
WASM_EXPORT int32_t cose_encode_ec2_p256_key(
    BYTE *out,
    uint32_t out_cap,
    const BYTE *x32,
    const BYTE *y32
) {
    if (!out || !x32 || !y32) {
        return WEBAUTHN_ERR_NULL;
    }
    if (out_cap < 77u) {
        return WEBAUTHN_ERR_OVERFLOW;
    }
    uint32_t pos = 0u;
    pos += (uint32_t)cbor_encode_map_header(out + pos, out_cap - pos, 5u);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_LABEL_KTY);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_KTY_EC2);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_LABEL_ALG);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, WEBAUTHN_COSE_ALG_ES256);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_LABEL_CRV);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_CRV_P256);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_LABEL_X);
    pos += (uint32_t)cbor_encode_bstr(out + pos, out_cap - pos, x32, 32u);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_LABEL_Y);
    pos += (uint32_t)cbor_encode_bstr(out + pos, out_cap - pos, y32, 32u);
    return (int32_t)pos;
}

/*
 * Encodes an Ed25519 OKP COSE_Key in RFC 8949 canonical key order:
 *   1 (0x01) -> 1 (OKP)
 *   3 (0x03) -> -8 (EdDSA)
 *  -1 (0x20) -> 6 (Ed25519)
 *  -2 (0x21) -> bstr(32) x
 */
WASM_EXPORT int32_t cose_encode_ed25519_key(
    BYTE *out,
    uint32_t out_cap,
    const BYTE *x32
) {
    if (!out || !x32) {
        return WEBAUTHN_ERR_NULL;
    }
    if (out_cap < 42u) {
        return WEBAUTHN_ERR_OVERFLOW;
    }
    uint32_t pos = 0u;
    pos += (uint32_t)cbor_encode_map_header(out + pos, out_cap - pos, 4u);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_LABEL_KTY);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_KTY_OKP);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_LABEL_ALG);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, WEBAUTHN_COSE_ALG_EDDSA);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_LABEL_CRV);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_CRV_ED25519);
    pos += (uint32_t)cbor_encode_int64(out + pos, out_cap - pos, COSE_LABEL_X);
    pos += (uint32_t)cbor_encode_bstr(out + pos, out_cap - pos, x32, 32u);
    return (int32_t)pos;
}

/* ---- W3C WebAuthn authenticatorData parser and encoder ---- */

WASM_EXPORT int32_t webauthn_check_auth_data_flags(
    BYTE flags,
    BYTE require_up,
    BYTE require_uv,
    BYTE require_at,
    BYTE require_ed
) {
    /* Backup State (BS) cannot be set without Backup Eligibility (BE). */
    if ((flags & WEBAUTHN_FLAG_BS) != 0u && (flags & WEBAUTHN_FLAG_BE) == 0u) {
        return WEBAUTHN_ERR_BAD_FLAGS;
    }
    if (require_up && (flags & WEBAUTHN_FLAG_UP) == 0u) {
        return WEBAUTHN_ERR_BAD_FLAGS;
    }
    if (require_uv && (flags & WEBAUTHN_FLAG_UV) == 0u) {
        return WEBAUTHN_ERR_BAD_FLAGS;
    }
    if (require_at && (flags & WEBAUTHN_FLAG_AT) == 0u) {
        return WEBAUTHN_ERR_BAD_FLAGS;
    }
    if (require_ed && (flags & WEBAUTHN_FLAG_ED) == 0u) {
        return WEBAUTHN_ERR_BAD_FLAGS;
    }
    return WEBAUTHN_OK;
}

WASM_EXPORT int32_t webauthn_encode_auth_data_header(
    BYTE *out,
    uint32_t out_cap,
    const BYTE *rp_id_hash32,
    BYTE flags,
    uint32_t sign_count
) {
    if (!out || !rp_id_hash32) {
        return WEBAUTHN_ERR_NULL;
    }
    if (out_cap < WEBAUTHN_AUTH_DATA_HEADER_LEN) {
        return WEBAUTHN_ERR_OVERFLOW;
    }
    if ((flags & WEBAUTHN_FLAG_BS) != 0u && (flags & WEBAUTHN_FLAG_BE) == 0u) {
        return WEBAUTHN_ERR_BAD_FLAGS;
    }
    wa_memcpy(out, rp_id_hash32, WEBAUTHN_RP_ID_HASH_LEN);
    out[32] = flags;
    wa_write_be32(out + 33u, sign_count);
    return (int32_t)WEBAUTHN_AUTH_DATA_HEADER_LEN;
}

WASM_EXPORT int32_t webauthn_parse_auth_data(
    const BYTE *buf,
    uint32_t len,
    AuthDataParsed *out
) {
    if (!buf || !out) {
        return WEBAUTHN_ERR_NULL;
    }
    if (len < WEBAUTHN_AUTH_DATA_HEADER_LEN) {
        return WEBAUTHN_ERR_TRUNCATED;
    }
    wa_memset(out, 0u, (uint32_t)sizeof(AuthDataParsed));

    BYTE flags = buf[32];
    if ((flags & WEBAUTHN_FLAG_BS) != 0u && (flags & WEBAUTHN_FLAG_BE) == 0u) {
        return WEBAUTHN_ERR_BAD_FLAGS;
    }

    out->rp_id_hash_off = 0u;
    out->flags = (uint32_t)flags;
    out->sign_count = wa_read_be32(buf + 33u);

    uint32_t pos = WEBAUTHN_AUTH_DATA_HEADER_LEN;

    if ((flags & WEBAUTHN_FLAG_AT) != 0u) {
        if (len - pos < WEBAUTHN_AAGUID_LEN + 2u) {
            return WEBAUTHN_ERR_TRUNCATED;
        }
        out->aaguid_off = pos;
        pos += WEBAUTHN_AAGUID_LEN;

        uint32_t cred_id_len = wa_read_be16(buf + pos);
        pos += 2u;
        if (cred_id_len > len - pos) {
            return WEBAUTHN_ERR_TRUNCATED;
        }
        out->cred_id_off = pos;
        out->cred_id_len = cred_id_len;
        pos += cred_id_len;

        uint32_t key_len = 0u;
        int32_t cerr = cbor_skip_item(
            buf + pos,
            len - pos,
            0u,
            CBOR_DEFAULT_MAX_DEPTH,
            &key_len
        );
        if (cerr != CBOR_OK) {
            return WEBAUTHN_ERR_BAD_CBOR;
        }
        CborItem key_hdr;
        if (cbor_decode_item(buf + pos, key_len, 0u, &key_hdr) != CBOR_OK ||
            key_hdr.major != CBOR_MT_MAP) {
            return WEBAUTHN_ERR_BAD_COSE;
        }
        out->cose_key_off = pos;
        out->cose_key_len = key_len;
        pos += key_len;
    }

    if ((flags & WEBAUTHN_FLAG_ED) != 0u) {
        uint32_t ext_len = 0u;
        int32_t cerr = cbor_skip_item(
            buf + pos,
            len - pos,
            0u,
            CBOR_DEFAULT_MAX_DEPTH,
            &ext_len
        );
        if (cerr != CBOR_OK) {
            return WEBAUTHN_ERR_BAD_CBOR;
        }
        CborItem ext_hdr;
        if (cbor_decode_item(buf + pos, ext_len, 0u, &ext_hdr) != CBOR_OK ||
            ext_hdr.major != CBOR_MT_MAP) {
            return WEBAUTHN_ERR_BAD_CBOR;
        }
        out->ext_off = pos;
        out->ext_len = ext_len;
        pos += ext_len;
    }

    if (pos != len) {
        return WEBAUTHN_ERR_TRAILING;
    }
    out->total_len = pos;
    return WEBAUTHN_OK;
}

/* ---- RFC 4648 Section 5 unpadded base64url ---- */

static const BYTE g_b64url_table[64] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

INTERNAL int32_t wa_b64url_val(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (int32_t)(c - 'A');
    }
    if (c >= 'a' && c <= 'z') {
        return (int32_t)(c - 'a' + 26u);
    }
    if (c >= '0' && c <= '9') {
        return (int32_t)(c - '0' + 52u);
    }
    if (c == '-') {
        return 62;
    }
    if (c == '_') {
        return 63;
    }
    return -1;
}

WASM_EXPORT int32_t webauthn_base64url_encode(
    const BYTE *src,
    uint32_t src_len,
    BYTE *dst,
    uint32_t dst_cap
) {
    if (!dst || (src_len > 0u && !src)) {
        return WEBAUTHN_ERR_NULL;
    }
    uint32_t full = src_len / 3u;
    uint32_t rem = src_len % 3u;
    uint32_t needed = full * 4u + (rem == 0u ? 0u : (rem + 1u));
    if (needed > dst_cap) {
        return WEBAUTHN_ERR_OVERFLOW;
    }
    uint32_t si = 0u;
    uint32_t di = 0u;
    for (uint32_t i = 0u; i < full; i++) {
        uint32_t n = ((uint32_t)src[si] << 16) |
                     ((uint32_t)src[si + 1u] << 8) |
                     (uint32_t)src[si + 2u];
        dst[di++] = g_b64url_table[(n >> 18) & 0x3Fu];
        dst[di++] = g_b64url_table[(n >> 12) & 0x3Fu];
        dst[di++] = g_b64url_table[(n >> 6)  & 0x3Fu];
        dst[di++] = g_b64url_table[n & 0x3Fu];
        si += 3u;
    }
    if (rem == 1u) {
        uint32_t n = (uint32_t)src[si] << 16;
        dst[di++] = g_b64url_table[(n >> 18) & 0x3Fu];
        dst[di++] = g_b64url_table[(n >> 12) & 0x3Fu];
    } else if (rem == 2u) {
        uint32_t n = ((uint32_t)src[si] << 16) | ((uint32_t)src[si + 1u] << 8);
        dst[di++] = g_b64url_table[(n >> 18) & 0x3Fu];
        dst[di++] = g_b64url_table[(n >> 12) & 0x3Fu];
        dst[di++] = g_b64url_table[(n >> 6)  & 0x3Fu];
    }
    return (int32_t)di;
}

WASM_EXPORT int32_t webauthn_base64url_decode(
    const BYTE *src,
    uint32_t src_len,
    BYTE *dst,
    uint32_t dst_cap
) {
    if (!dst || (src_len > 0u && !src)) {
        return WEBAUTHN_ERR_NULL;
    }
    uint32_t rem = src_len % 4u;
    if (rem == 1u) {
        return WEBAUTHN_ERR_BAD_BASE64;
    }
    uint32_t full = src_len / 4u;
    uint32_t needed = full * 3u + (rem == 0u ? 0u : (rem - 1u));
    if (needed > dst_cap) {
        return WEBAUTHN_ERR_OVERFLOW;
    }
    uint32_t si = 0u;
    uint32_t di = 0u;
    for (uint32_t i = 0u; i < full; i++) {
        int32_t v0 = wa_b64url_val(src[si]);
        int32_t v1 = wa_b64url_val(src[si + 1u]);
        int32_t v2 = wa_b64url_val(src[si + 2u]);
        int32_t v3 = wa_b64url_val(src[si + 3u]);
        if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
            return WEBAUTHN_ERR_BAD_BASE64;
        }
        uint32_t n = ((uint32_t)v0 << 18) |
                     ((uint32_t)v1 << 12) |
                     ((uint32_t)v2 << 6)  |
                     (uint32_t)v3;
        dst[di++] = (BYTE)((n >> 16) & 0xFFu);
        dst[di++] = (BYTE)((n >> 8)  & 0xFFu);
        dst[di++] = (BYTE)(n & 0xFFu);
        si += 4u;
    }
    if (rem == 2u) {
        int32_t v0 = wa_b64url_val(src[si]);
        int32_t v1 = wa_b64url_val(src[si + 1u]);
        if (v0 < 0 || v1 < 0 || (v1 & 0x0F) != 0) {
            return WEBAUTHN_ERR_BAD_BASE64;
        }
        uint32_t n = ((uint32_t)v0 << 18) | ((uint32_t)v1 << 12);
        dst[di++] = (BYTE)((n >> 16) & 0xFFu);
    } else if (rem == 3u) {
        int32_t v0 = wa_b64url_val(src[si]);
        int32_t v1 = wa_b64url_val(src[si + 1u]);
        int32_t v2 = wa_b64url_val(src[si + 2u]);
        if (v0 < 0 || v1 < 0 || v2 < 0 || (v2 & 0x03) != 0) {
            return WEBAUTHN_ERR_BAD_BASE64;
        }
        uint32_t n = ((uint32_t)v0 << 18) | ((uint32_t)v1 << 12) | ((uint32_t)v2 << 6);
        dst[di++] = (BYTE)((n >> 16) & 0xFFu);
        dst[di++] = (BYTE)((n >> 8)  & 0xFFu);
    }
    return (int32_t)di;
}

/* ---- W3C WebAuthn CollectedClientData JSON framing ---- */

INTERNAL int32_t wa_append_bytes(
    BYTE *out,
    uint32_t out_cap,
    uint32_t *pos,
    const BYTE *src,
    uint32_t len
) {
    if (len > out_cap - *pos) {
        return WEBAUTHN_ERR_OVERFLOW;
    }
    wa_memcpy(out + *pos, src, len);
    *pos += len;
    return WEBAUTHN_OK;
}

INTERNAL int32_t wa_append_json_escaped(
    BYTE *out,
    uint32_t out_cap,
    uint32_t *pos,
    const BYTE *src,
    uint32_t len
) {
    static const BYTE hex[16] = "0123456789abcdef";
    for (uint32_t i = 0u; i < len; i++) {
        BYTE c = src[i];
        if (c == '"' || c == '\\') {
            BYTE esc[2];
            esc[0] = '\\';
            esc[1] = c;
            if (wa_append_bytes(out, out_cap, pos, esc, 2u) != WEBAUTHN_OK) {
                return WEBAUTHN_ERR_OVERFLOW;
            }
        } else if (c < 0x20u) {
            BYTE esc[6];
            esc[0] = '\\';
            esc[1] = 'u';
            esc[2] = '0';
            esc[3] = '0';
            esc[4] = hex[(c >> 4) & 0x0Fu];
            esc[5] = hex[c & 0x0Fu];
            if (wa_append_bytes(out, out_cap, pos, esc, 6u) != WEBAUTHN_OK) {
                return WEBAUTHN_ERR_OVERFLOW;
            }
        } else {
            if (wa_append_bytes(out, out_cap, pos, &c, 1u) != WEBAUTHN_OK) {
                return WEBAUTHN_ERR_OVERFLOW;
            }
        }
    }
    return WEBAUTHN_OK;
}

WASM_EXPORT int32_t webauthn_build_client_data_json(
    BYTE *out,
    uint32_t out_cap,
    uint32_t ceremony_type,
    const BYTE *challenge,
    uint32_t challenge_len,
    const BYTE *origin,
    uint32_t origin_len,
    BYTE cross_origin
) {
    if (!out || (challenge_len > 0u && !challenge) || !origin || origin_len == 0u) {
        return WEBAUTHN_ERR_INVALID_ARG;
    }
    if (ceremony_type != WEBAUTHN_CEREMONY_CREATE && ceremony_type != WEBAUTHN_CEREMONY_GET) {
        return WEBAUTHN_ERR_INVALID_ARG;
    }

    static const BYTE p_create[] = "{\"type\":\"webauthn.create\",\"challenge\":\"";
    static const BYTE p_get[]    = "{\"type\":\"webauthn.get\",\"challenge\":\"";
    static const BYTE p_origin[] = "\",\"origin\":\"";
    static const BYTE p_co_t[]   = "\",\"crossOrigin\":true}";
    static const BYTE p_co_f[]   = "\",\"crossOrigin\":false}";

    uint32_t pos = 0u;
    const BYTE *hdr = (ceremony_type == WEBAUTHN_CEREMONY_CREATE) ? p_create : p_get;
    uint32_t hdr_len = (ceremony_type == WEBAUTHN_CEREMONY_CREATE)
        ? (uint32_t)(sizeof(p_create) - 1u)
        : (uint32_t)(sizeof(p_get) - 1u);

    if (wa_append_bytes(out, out_cap, &pos, hdr, hdr_len) != WEBAUTHN_OK) {
        return WEBAUTHN_ERR_OVERFLOW;
    }
    int32_t b64_len = webauthn_base64url_encode(challenge, challenge_len, out + pos, out_cap - pos);
    if (b64_len < 0) {
        return b64_len;
    }
    pos += (uint32_t)b64_len;

    if (wa_append_bytes(out, out_cap, &pos, p_origin, (uint32_t)(sizeof(p_origin) - 1u)) != WEBAUTHN_OK) {
        return WEBAUTHN_ERR_OVERFLOW;
    }
    if (wa_append_json_escaped(out, out_cap, &pos, origin, origin_len) != WEBAUTHN_OK) {
        return WEBAUTHN_ERR_OVERFLOW;
    }
    if (cross_origin) {
        if (wa_append_bytes(out, out_cap, &pos, p_co_t, (uint32_t)(sizeof(p_co_t) - 1u)) != WEBAUTHN_OK) {
            return WEBAUTHN_ERR_OVERFLOW;
        }
    } else {
        if (wa_append_bytes(out, out_cap, &pos, p_co_f, (uint32_t)(sizeof(p_co_f) - 1u)) != WEBAUTHN_OK) {
            return WEBAUTHN_ERR_OVERFLOW;
        }
    }
    return (int32_t)pos;
}

INTERNAL void wa_json_skip_ws(const BYTE *s, uint32_t len, uint32_t *pos) {
    while (*pos < len) {
        BYTE c = s[*pos];
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') {
            (*pos)++;
        } else {
            break;
        }
    }
}

INTERNAL int32_t wa_json_parse_string(
    const BYTE *s,
    uint32_t len,
    uint32_t *pos,
    uint32_t *out_start,
    uint32_t *out_len
) {
    if (*pos >= len || s[*pos] != '"') {
        return WEBAUTHN_ERR_BAD_JSON;
    }
    (*pos)++;
    uint32_t start = *pos;
    while (*pos < len) {
        BYTE c = s[*pos];
        if (c == '"') {
            *out_start = start;
            *out_len = *pos - start;
            (*pos)++;
            return WEBAUTHN_OK;
        }
        if (c == '\\') {
            (*pos)++;
            if (*pos >= len) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
        } else if (c < 0x20u) {
            return WEBAUTHN_ERR_BAD_JSON;
        }
        (*pos)++;
    }
    return WEBAUTHN_ERR_BAD_JSON;
}

INTERNAL int32_t wa_json_skip_value(const BYTE *s, uint32_t len, uint32_t *pos, uint32_t depth) {
    if (depth > 8u) {
        return WEBAUTHN_ERR_BAD_JSON;
    }
    wa_json_skip_ws(s, len, pos);
    if (*pos >= len) {
        return WEBAUTHN_ERR_BAD_JSON;
    }
    BYTE c = s[*pos];
    if (c == '"') {
        uint32_t st = 0u, sl = 0u;
        return wa_json_parse_string(s, len, pos, &st, &sl);
    }
    if (c == 't' && len - *pos >= 4u && wa_memcmp(s + *pos, "true", 4u) == 0) {
        *pos += 4u;
        return WEBAUTHN_OK;
    }
    if (c == 'f' && len - *pos >= 5u && wa_memcmp(s + *pos, "false", 5u) == 0) {
        *pos += 5u;
        return WEBAUTHN_OK;
    }
    if (c == 'n' && len - *pos >= 4u && wa_memcmp(s + *pos, "null", 4u) == 0) {
        *pos += 4u;
        return WEBAUTHN_OK;
    }
    if (c == '{') {
        (*pos)++;
        wa_json_skip_ws(s, len, pos);
        if (*pos < len && s[*pos] == '}') {
            (*pos)++;
            return WEBAUTHN_OK;
        }
        for (;;) {
            wa_json_skip_ws(s, len, pos);
            uint32_t kt = 0u, kl = 0u;
            if (wa_json_parse_string(s, len, pos, &kt, &kl) != WEBAUTHN_OK) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
            wa_json_skip_ws(s, len, pos);
            if (*pos >= len || s[*pos] != ':') {
                return WEBAUTHN_ERR_BAD_JSON;
            }
            (*pos)++;
            if (wa_json_skip_value(s, len, pos, depth + 1u) != WEBAUTHN_OK) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
            wa_json_skip_ws(s, len, pos);
            if (*pos < len && s[*pos] == ',') {
                (*pos)++;
                continue;
            }
            if (*pos < len && s[*pos] == '}') {
                (*pos)++;
                return WEBAUTHN_OK;
            }
            return WEBAUTHN_ERR_BAD_JSON;
        }
    }
    if (c == '[') {
        (*pos)++;
        wa_json_skip_ws(s, len, pos);
        if (*pos < len && s[*pos] == ']') {
            (*pos)++;
            return WEBAUTHN_OK;
        }
        for (;;) {
            if (wa_json_skip_value(s, len, pos, depth + 1u) != WEBAUTHN_OK) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
            wa_json_skip_ws(s, len, pos);
            if (*pos < len && s[*pos] == ',') {
                (*pos)++;
                continue;
            }
            if (*pos < len && s[*pos] == ']') {
                (*pos)++;
                return WEBAUTHN_OK;
            }
            return WEBAUTHN_ERR_BAD_JSON;
        }
    }
    if (c == '-' || (c >= '0' && c <= '9')) {
        while (*pos < len) {
            BYTE d = s[*pos];
            if ((d >= '0' && d <= '9') || d == '-' || d == '+' || d == '.' || d == 'e' || d == 'E') {
                (*pos)++;
            } else {
                break;
            }
        }
        return WEBAUTHN_OK;
    }
    return WEBAUTHN_ERR_BAD_JSON;
}

WASM_EXPORT int32_t webauthn_verify_client_data_json(
    const BYTE *json,
    uint32_t json_len,
    uint32_t expected_ceremony,
    const BYTE *expected_challenge_b64,
    uint32_t expected_challenge_b64_len,
    const BYTE *expected_origin,
    uint32_t expected_origin_len,
    BYTE allow_cross_origin
) {
    if (!json || !expected_challenge_b64 || !expected_origin) {
        return WEBAUTHN_ERR_NULL;
    }
    if (expected_ceremony != WEBAUTHN_CEREMONY_CREATE &&
        expected_ceremony != WEBAUTHN_CEREMONY_GET) {
        return WEBAUTHN_ERR_INVALID_ARG;
    }

    uint32_t pos = 0u;
    wa_json_skip_ws(json, json_len, &pos);
    if (pos >= json_len || json[pos] != '{') {
        return WEBAUTHN_ERR_BAD_JSON;
    }
    pos++;

    uint32_t seen_type = 0u;
    uint32_t seen_challenge = 0u;
    uint32_t seen_origin = 0u;
    uint32_t seen_co = 0u;
    uint32_t type_ok = 0u;
    uint32_t chal_ok = 0u;
    uint32_t orig_ok = 0u;
    uint32_t co_val = 0u;

    static const BYTE t_create[] = "webauthn.create";
    static const BYTE t_get[]    = "webauthn.get";
    const BYTE *exp_type = (expected_ceremony == WEBAUTHN_CEREMONY_CREATE) ? t_create : t_get;
    uint32_t exp_type_len = (expected_ceremony == WEBAUTHN_CEREMONY_CREATE)
        ? (uint32_t)(sizeof(t_create) - 1u)
        : (uint32_t)(sizeof(t_get) - 1u);

    wa_json_skip_ws(json, json_len, &pos);
    if (pos >= json_len || json[pos] == '}') {
        return WEBAUTHN_ERR_BAD_JSON;
    }

    for (;;) {
        wa_json_skip_ws(json, json_len, &pos);
        uint32_t kst = 0u, klen = 0u;
        if (wa_json_parse_string(json, json_len, &pos, &kst, &klen) != WEBAUTHN_OK) {
            return WEBAUTHN_ERR_BAD_JSON;
        }
        wa_json_skip_ws(json, json_len, &pos);
        if (pos >= json_len || json[pos] != ':') {
            return WEBAUTHN_ERR_BAD_JSON;
        }
        pos++;
        wa_json_skip_ws(json, json_len, &pos);

        if (klen == 4u && wa_memcmp(json + kst, "type", 4u) == 0) {
            if (seen_type) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
            seen_type = 1u;
            uint32_t vst = 0u, vlen = 0u;
            if (wa_json_parse_string(json, json_len, &pos, &vst, &vlen) != WEBAUTHN_OK) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
            type_ok = (vlen == exp_type_len && wa_memcmp(json + vst, exp_type, exp_type_len) == 0) ? 1u : 0u;
        } else if (klen == 9u && wa_memcmp(json + kst, "challenge", 9u) == 0) {
            if (seen_challenge) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
            seen_challenge = 1u;
            uint32_t vst = 0u, vlen = 0u;
            if (wa_json_parse_string(json, json_len, &pos, &vst, &vlen) != WEBAUTHN_OK) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
            chal_ok = (vlen == expected_challenge_b64_len &&
                       wa_ct_memeq(json + vst, expected_challenge_b64, expected_challenge_b64_len)) ? 1u : 0u;
        } else if (klen == 6u && wa_memcmp(json + kst, "origin", 6u) == 0) {
            if (seen_origin) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
            seen_origin = 1u;
            uint32_t vst = 0u, vlen = 0u;
            if (wa_json_parse_string(json, json_len, &pos, &vst, &vlen) != WEBAUTHN_OK) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
            orig_ok = (vlen == expected_origin_len &&
                       wa_memcmp(json + vst, expected_origin, expected_origin_len) == 0) ? 1u : 0u;
        } else if (klen == 11u && wa_memcmp(json + kst, "crossOrigin", 11u) == 0) {
            if (seen_co) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
            seen_co = 1u;
            if (json_len - pos >= 4u && wa_memcmp(json + pos, "true", 4u) == 0) {
                co_val = 1u;
                pos += 4u;
            } else if (json_len - pos >= 5u && wa_memcmp(json + pos, "false", 5u) == 0) {
                co_val = 0u;
                pos += 5u;
            } else {
                return WEBAUTHN_ERR_BAD_JSON;
            }
        } else {
            if (wa_json_skip_value(json, json_len, &pos, 1u) != WEBAUTHN_OK) {
                return WEBAUTHN_ERR_BAD_JSON;
            }
        }

        wa_json_skip_ws(json, json_len, &pos);
        if (pos < json_len && json[pos] == ',') {
            pos++;
            continue;
        }
        if (pos < json_len && json[pos] == '}') {
            pos++;
            break;
        }
        return WEBAUTHN_ERR_BAD_JSON;
    }

    wa_json_skip_ws(json, json_len, &pos);
    if (pos != json_len) {
        return WEBAUTHN_ERR_BAD_JSON;
    }
    if (!seen_type || !seen_challenge || !seen_origin) {
        return WEBAUTHN_ERR_BAD_JSON;
    }
    if (!type_ok || !chal_ok || !orig_ok) {
        return WEBAUTHN_ERR_MISMATCH;
    }
    if (seen_co && co_val && !allow_cross_origin) {
        return WEBAUTHN_ERR_MISMATCH;
    }
    return WEBAUTHN_OK;
}

/* ---- CTAP 2.1 command framing and response parsing ---- */

INTERNAL uint32_t ctap2_is_valid_cmd(BYTE cmd) {
    switch (cmd) {
        case CTAP2_CMD_MAKE_CREDENTIAL:
        case CTAP2_CMD_GET_ASSERTION:
        case CTAP2_CMD_GET_INFO:
        case CTAP2_CMD_CLIENT_PIN:
        case CTAP2_CMD_RESET:
        case CTAP2_CMD_GET_NEXT_ASSERTION:
        case CTAP2_CMD_BIO_ENROLLMENT:
        case CTAP2_CMD_CREDENTIAL_MGMT:
        case CTAP2_CMD_SELECTION:
        case CTAP2_CMD_LARGE_BLOBS:
        case CTAP2_CMD_CONFIG:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT int32_t ctap2_frame_request(
    BYTE *out,
    uint32_t out_cap,
    BYTE cmd,
    const BYTE *cbor_payload,
    uint32_t payload_len
) {
    if (!out || (payload_len > 0u && !cbor_payload)) {
        return WEBAUTHN_ERR_NULL;
    }
    if (!ctap2_is_valid_cmd(cmd)) {
        return WEBAUTHN_ERR_INVALID_ARG;
    }
    if (payload_len > 0u) {
        if (cbor_validate(cbor_payload, payload_len, 0u, CBOR_DEFAULT_MAX_DEPTH) != CBOR_OK) {
            return WEBAUTHN_ERR_BAD_CBOR;
        }
    }
    if (out_cap < 1u || payload_len > out_cap - 1u) {
        return WEBAUTHN_ERR_OVERFLOW;
    }
    out[0] = cmd;
    if (payload_len > 0u) {
        wa_memcpy(out + 1u, cbor_payload, payload_len);
    }
    return (int32_t)(1u + payload_len);
}

WASM_EXPORT int32_t ctap2_parse_response(
    const BYTE *buf,
    uint32_t len,
    BYTE *out_status,
    uint32_t *out_cbor_off,
    uint32_t *out_cbor_len
) {
    if (!buf || !out_status || !out_cbor_off || !out_cbor_len) {
        return WEBAUTHN_ERR_NULL;
    }
    if (len == 0u) {
        return WEBAUTHN_ERR_TRUNCATED;
    }
    BYTE status = buf[0];
    *out_status = status;
    if (len == 1u) {
        *out_cbor_off = 0u;
        *out_cbor_len = 0u;
        return WEBAUTHN_OK;
    }
    if (cbor_validate(buf + 1u, len - 1u, 0u, CBOR_DEFAULT_MAX_DEPTH) != CBOR_OK) {
        return WEBAUTHN_ERR_BAD_CBOR;
    }
    *out_cbor_off = 1u;
    *out_cbor_len = len - 1u;
    return WEBAUTHN_OK;
}

/* ---- Windows WebAuthn SDK entry points (webauthn.h) ---- */

WASM_EXPORT DWORD WebAuthNGetApiVersionNumber(void) {
    g_last_error = ERROR_SUCCESS;
    return WEBAUTHN_API_CURRENT_VERSION;
}

WASM_EXPORT HRESULT WebAuthNIsUserVerifyingPlatformAuthenticatorAvailable(
    BOOL *pbIsUserVerifyingPlatformAuthenticatorAvailable
) {
    if (!pbIsUserVerifyingPlatformAuthenticatorAvailable) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    /* Freestanding wasm32 has no hardware platform authenticator. */
    *pbIsUserVerifyingPlatformAuthenticatorAvailable = FALSE;
    g_last_error = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT DWORD WebAuthNGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void WebAuthNSetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT PCWSTR WebAuthNGetErrorName(HRESULT hr) {
    static const WCHAR s_ok[]              = u"Success";
    static const WCHAR s_invalid_arg[]     = u"InvalidArgumentError";
    static const WCHAR s_not_supported[]   = u"NotSupportedError";
    static const WCHAR s_bad_data[]        = u"DataError";
    static const WCHAR s_out_of_memory[]   = u"OutOfMemoryError";
    static const WCHAR s_not_impl[]        = u"NotImplementedError";
    static const WCHAR s_unknown[]         = u"UnknownError";

    switch (hr) {
        case S_OK:
            return s_ok;
        case E_INVALIDARG:
        case NTE_INVALID_PARAMETER:
            return s_invalid_arg;
        case HR_ERROR_NOT_SUPPORTED:
        case NTE_NOT_SUPPORTED:
            return s_not_supported;
        case HR_ERROR_INVALID_DATA:
        case NTE_BAD_DATA:
            return s_bad_data;
        case E_OUTOFMEMORY:
            return s_out_of_memory;
        case E_NOTIMPL:
            return s_not_impl;
        default:
            return s_unknown;
    }
}
