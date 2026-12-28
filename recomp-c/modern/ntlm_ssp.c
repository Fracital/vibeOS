/*
 * Standalone wasm32 MS-NLMP (NTLMSSP) message parser/builder and NTLMv2
 * crypto core (backing msv1_0.dll / secur32.dll).
 *
 * Origins and specifications:
 *   - RFC 1320: The MD4 Message-Digest Algorithm
 *   - RFC 1321: The MD5 Message-Digest Algorithm
 *   - RFC 2104: HMAC: Keyed-Hashing for Message Authentication
 *   - [MS-NLMP]: NT LAN Manager (NTLM) Authentication Protocol
 *       2.2.1.1 NEGOTIATE_MESSAGE (Type 1)
 *       2.2.1.2 CHALLENGE_MESSAGE (Type 2)
 *       2.2.1.3 AUTHENTICATE_MESSAGE (Type 3)
 *       2.2.2.1 AV_PAIR (TLV sequence terminated by MsvAvEOL)
 *       2.2.2.5 Negotiate Flags
 *       2.2.2.7 NTLMv2_CLIENT_CHALLENGE (temp)
 *       2.2.2.10 VERSION
 *       3.3.2   NTLM v2 Authentication (NTOWFv2, LMv2, NTv2, SessionBaseKey)
 *       4.2.4   NTLM v2 Authentication test vectors
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static scratch buffers only (64 KiB wasm32 stack limit).
 *   - No signed char ABI parameters (uint8_t / uint32_t / uint64_t only).
 *   - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and status codes ---- */

#define NTLM_ABI_VERSION    0x00010000u

#define NTLM_OK              0
#define NTLM_ERR_INVAL      (-1)
#define NTLM_ERR_BAD_SIG    (-2)
#define NTLM_ERR_BAD_TYPE   (-3)
#define NTLM_ERR_TRUNCATED  (-4)
#define NTLM_ERR_BAD_RANGE  (-5)
#define NTLM_ERR_BUFFER     (-6)
#define NTLM_ERR_NOT_FOUND  (-7)

/* ---- MS-NLMP constants ---- */

#define NTLM_TYPE1_NEGOTIATE    1u
#define NTLM_TYPE2_CHALLENGE    2u
#define NTLM_TYPE3_AUTHENTICATE 3u

#define NTLMSSP_NEGOTIATE_UNICODE                  0x00000001u
#define NTLM_NEGOTIATE_OEM                         0x00000002u
#define NTLMSSP_REQUEST_TARGET                     0x00000004u
#define NTLMSSP_NEGOTIATE_SIGN                     0x00000010u
#define NTLMSSP_NEGOTIATE_SEAL                     0x00000020u
#define NTLMSSP_NEGOTIATE_DATAGRAM                 0x00000040u
#define NTLMSSP_NEGOTIATE_LM_KEY                   0x00000080u
#define NTLMSSP_NEGOTIATE_NTLM                     0x00000200u
#define NTLMSSP_ANONYMOUS                          0x00000800u
#define NTLMSSP_NEGOTIATE_OEM_DOMAIN_SUPPLIED      0x00001000u
#define NTLMSSP_NEGOTIATE_OEM_WORKSTATION_SUPPLIED 0x00002000u
#define NTLMSSP_NEGOTIATE_ALWAYS_SIGN              0x00008000u
#define NTLMSSP_TARGET_TYPE_DOMAIN                 0x00010000u
#define NTLMSSP_TARGET_TYPE_SERVER                 0x00020000u
#define NTLMSSP_NEGOTIATE_EXTENDED_SESSIONSECURITY 0x00080000u
#define NTLMSSP_NEGOTIATE_IDENTIFY                 0x00100000u
#define NTLMSSP_REQUEST_NON_NT_SESSION_KEY         0x00400000u
#define NTLMSSP_NEGOTIATE_TARGET_INFO              0x00800000u
#define NTLMSSP_NEGOTIATE_VERSION                  0x02000000u
#define NTLMSSP_NEGOTIATE_128                      0x20000000u
#define NTLMSSP_NEGOTIATE_KEY_EXCH                 0x40000000u
#define NTLMSSP_NEGOTIATE_56                       0x80000000u

/* AV_PAIR AvId identifiers (MS-NLMP 2.2.2.1) */
#define NTLM_AV_EOL              0x0000u
#define NTLM_AV_NB_COMPUTER_NAME 0x0001u
#define NTLM_AV_NB_DOMAIN_NAME   0x0002u
#define NTLM_AV_DNS_COMPUTER     0x0003u
#define NTLM_AV_DNS_DOMAIN       0x0004u
#define NTLM_AV_DNS_TREE         0x0005u
#define NTLM_AV_FLAGS            0x0006u
#define NTLM_AV_TIMESTAMP        0x0007u
#define NTLM_AV_SINGLE_HOST      0x0008u
#define NTLM_AV_TARGET_NAME      0x0009u
#define NTLM_AV_CHANNEL_BINDINGS 0x000Au

/* Decoded info buffer sizes */
#define NTLM_TYPE1_INFO_SIZE 36u
#define NTLM_TYPE2_INFO_SIZE 40u
#define NTLM_TYPE3_INFO_SIZE 84u

/* Static scratch and internal work buffer sizes */
#define NTLM_SCRATCH_CAP    16384u
#define NTLM_KEYBUF_CAP     4096u
#define NTLM_MIN_SECBUF_HDR 16u

static const uint8_t NTLM_SIGNATURE[8] = {
    'N', 'T', 'L', 'M', 'S', 'S', 'P', 0
};

/* ---- Static buffers (keep wasm32 stack usage small) ---- */

static uint8_t g_scratch[NTLM_SCRATCH_CAP];
static uint8_t g_work_upper[NTLM_KEYBUF_CAP];
static uint8_t g_hmac_ipad[64];
static uint8_t g_hmac_opad[64];
static uint8_t g_hmac_key_block[64];
static uint8_t g_hmac_inner[16];

/* ---- Freestanding memory helpers ---- */

static void mem_zero(void *dst, size_t n) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    size_t i;
    for (i = 0; i < n; ++i) {
        p[i] = 0;
    }
}

static void mem_copy(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    size_t i;
    for (i = 0; i < n; ++i) {
        d[i] = s[i];
    }
}

static int mem_eq(const uint8_t *a, const uint8_t *b, size_t n) {
    uint8_t diff = 0;
    size_t i;
    for (i = 0; i < n; ++i) {
        diff |= (uint8_t)(a[i] ^ b[i]);
    }
    return diff == 0;
}

/* ---- Unaligned little-endian helpers ---- */

static uint16_t rd_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t rd_le32(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void wr_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void wr_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void wr_le64(uint8_t *p, uint64_t v) {
    wr_le32(p, (uint32_t)(v & 0xFFFFFFFFu));
    wr_le32(p + 4, (uint32_t)(v >> 32));
}

static uint32_t rotl32(uint32_t x, uint32_t s) {
    return (x << s) | (x >> (32u - s));
}

/* ---- RFC 1320 MD4 ---- */

typedef struct {
    uint32_t state[4];
    uint64_t bit_len;
    uint32_t buf_len;
    uint8_t  buf[64];
} MD4_CTX;

static MD4_CTX g_md4_ctx;

static void md4_transform(uint32_t state[4], const uint8_t block[64]) {
    uint32_t x[16];
    uint32_t a = state[0];
    uint32_t b = state[1];
    uint32_t c = state[2];
    uint32_t d = state[3];
    uint32_t i;

    for (i = 0; i < 16u; ++i) {
        x[i] = rd_le32(block + i * 4u);
    }

    /* Round 1: F(x, y, z) = (x & y) | (~x & z) */
#define MD4_F(x, y, z) (((x) & (y)) | ((~(x)) & (z)))
#define MD4_R1(a, b, c, d, k, s) (a) = rotl32((a) + MD4_F((b), (c), (d)) + x[(k)], (s))
    MD4_R1(a, b, c, d,  0,  3); MD4_R1(d, a, b, c,  1,  7);
    MD4_R1(c, d, a, b,  2, 11); MD4_R1(b, c, d, a,  3, 19);
    MD4_R1(a, b, c, d,  4,  3); MD4_R1(d, a, b, c,  5,  7);
    MD4_R1(c, d, a, b,  6, 11); MD4_R1(b, c, d, a,  7, 19);
    MD4_R1(a, b, c, d,  8,  3); MD4_R1(d, a, b, c,  9,  7);
    MD4_R1(c, d, a, b, 10, 11); MD4_R1(b, c, d, a, 11, 19);
    MD4_R1(a, b, c, d, 12,  3); MD4_R1(d, a, b, c, 13,  7);
    MD4_R1(c, d, a, b, 14, 11); MD4_R1(b, c, d, a, 15, 19);
#undef MD4_R1
#undef MD4_F

    /* Round 2: G(x, y, z) = (x & y) | (x & z) | (y & z) */
#define MD4_G(x, y, z) (((x) & (y)) | ((x) & (z)) | ((y) & (z)))
#define MD4_R2(a, b, c, d, k, s) (a) = rotl32((a) + MD4_G((b), (c), (d)) + x[(k)] + 0x5A827999u, (s))
    MD4_R2(a, b, c, d,  0,  3); MD4_R2(d, a, b, c,  4,  5);
    MD4_R2(c, d, a, b,  8,  9); MD4_R2(b, c, d, a, 12, 13);
    MD4_R2(a, b, c, d,  1,  3); MD4_R2(d, a, b, c,  5,  5);
    MD4_R2(c, d, a, b,  9,  9); MD4_R2(b, c, d, a, 13, 13);
    MD4_R2(a, b, c, d,  2,  3); MD4_R2(d, a, b, c,  6,  5);
    MD4_R2(c, d, a, b, 10,  9); MD4_R2(b, c, d, a, 14, 13);
    MD4_R2(a, b, c, d,  3,  3); MD4_R2(d, a, b, c,  7,  5);
    MD4_R2(c, d, a, b, 11,  9); MD4_R2(b, c, d, a, 15, 13);
#undef MD4_R2
#undef MD4_G

    /* Round 3: H(x, y, z) = x ^ y ^ z */
#define MD4_H(x, y, z) ((x) ^ (y) ^ (z))
#define MD4_R3(a, b, c, d, k, s) (a) = rotl32((a) + MD4_H((b), (c), (d)) + x[(k)] + 0x6ED9EBA1u, (s))
    MD4_R3(a, b, c, d,  0,  3); MD4_R3(d, a, b, c,  8,  9);
    MD4_R3(c, d, a, b,  4, 11); MD4_R3(b, c, d, a, 12, 15);
    MD4_R3(a, b, c, d,  2,  3); MD4_R3(d, a, b, c, 10,  9);
    MD4_R3(c, d, a, b,  6, 11); MD4_R3(b, c, d, a, 14, 15);
    MD4_R3(a, b, c, d,  1,  3); MD4_R3(d, a, b, c,  9,  9);
    MD4_R3(c, d, a, b,  5, 11); MD4_R3(b, c, d, a, 13, 15);
    MD4_R3(a, b, c, d,  3,  3); MD4_R3(d, a, b, c, 11,  9);
    MD4_R3(c, d, a, b,  7, 11); MD4_R3(b, c, d, a, 15, 15);
#undef MD4_R3
#undef MD4_H

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    mem_zero(x, sizeof(x));
}

static void md4_init(MD4_CTX *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->bit_len = 0;
    ctx->buf_len = 0;
}

static void md4_update(MD4_CTX *ctx, const uint8_t *data, uint32_t len) {
    uint32_t i = 0;
    ctx->bit_len += (uint64_t)len * 8u;
    if (ctx->buf_len > 0) {
        uint32_t need = 64u - ctx->buf_len;
        if (len < need) {
            mem_copy(ctx->buf + ctx->buf_len, data, len);
            ctx->buf_len += len;
            return;
        }
        mem_copy(ctx->buf + ctx->buf_len, data, need);
        md4_transform(ctx->state, ctx->buf);
        ctx->buf_len = 0;
        i = need;
    }
    while (i + 64u <= len) {
        md4_transform(ctx->state, data + i);
        i += 64u;
    }
    if (i < len) {
        mem_copy(ctx->buf, data + i, len - i);
        ctx->buf_len = len - i;
    }
}

static void md4_final(MD4_CTX *ctx, uint8_t out[16]) {
    uint8_t bits[8];
    uint32_t pad_len;

    wr_le64(bits, ctx->bit_len);
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        pad_len = 64u - ctx->buf_len;
        mem_zero(ctx->buf + ctx->buf_len, pad_len);
        md4_transform(ctx->state, ctx->buf);
        ctx->buf_len = 0;
    }
    pad_len = 56u - ctx->buf_len;
    mem_zero(ctx->buf + ctx->buf_len, pad_len);
    mem_copy(ctx->buf + 56u, bits, 8u);
    md4_transform(ctx->state, ctx->buf);

    wr_le32(out,      ctx->state[0]);
    wr_le32(out + 4,  ctx->state[1]);
    wr_le32(out + 8,  ctx->state[2]);
    wr_le32(out + 12, ctx->state[3]);
    mem_zero(ctx, sizeof(*ctx));
}

/* ---- RFC 1321 MD5 ---- */

typedef struct {
    uint32_t state[4];
    uint64_t bit_len;
    uint32_t buf_len;
    uint8_t  buf[64];
} MD5_CTX;

static MD5_CTX g_md5_ctx;

static const uint32_t MD5_K[64] = {
    0xD76AA478u, 0xE8C7B756u, 0x242070DBu, 0xC1BDCEEEu,
    0xF57C0FAFu, 0x4787C62Au, 0xA8304613u, 0xFD469501u,
    0x698098D8u, 0x8B44F7AFu, 0xFFFF5BB1u, 0x895CD7BEu,
    0x6B901122u, 0xFD987193u, 0xA679438Eu, 0x49B40821u,
    0xF61E2562u, 0xC040B340u, 0x265E5A51u, 0xE9B6C7AAu,
    0xD62F105Du, 0x02441453u, 0xD8A1E681u, 0xE7D3FBC8u,
    0x21E1CDE6u, 0xC33707D6u, 0xF4D50D87u, 0x455A14EDu,
    0xA9E3E905u, 0xFCEFA3F8u, 0x676F02D9u, 0x8D2A4C8Au,
    0xFFFA3942u, 0x8771F681u, 0x6D9D6122u, 0xFDE5380Cu,
    0xA4BEEA44u, 0x4BDECFA9u, 0xF6BB4B60u, 0xBEBFBC70u,
    0x289B7EC6u, 0xEAA127FAu, 0xD4EF3085u, 0x04881D05u,
    0xD9D4D039u, 0xE6DB99E5u, 0x1FA27CF8u, 0xC4AC5665u,
    0xF4292244u, 0x432AFF97u, 0xAB9423A7u, 0xFC93A039u,
    0x655B59C3u, 0x8F0CCC92u, 0xFFEFF47Du, 0x85845DD1u,
    0x6FA87E4Fu, 0xFE2CE6E0u, 0xA3014314u, 0x4E0811A1u,
    0xF7537E82u, 0xBD3AF235u, 0x2AD7D2BBu, 0xEB86D391u
};

static const uint8_t MD5_S[64] = {
    7, 12, 17, 22,  7, 12, 17, 22,  7, 12, 17, 22,  7, 12, 17, 22,
    5,  9, 14, 20,  5,  9, 14, 20,  5,  9, 14, 20,  5,  9, 14, 20,
    4, 11, 16, 23,  4, 11, 16, 23,  4, 11, 16, 23,  4, 11, 16, 23,
    6, 10, 15, 21,  6, 10, 15, 21,  6, 10, 15, 21,  6, 10, 15, 21
};

static void md5_transform(uint32_t state[4], const uint8_t block[64]) {
    uint32_t m[16];
    uint32_t a = state[0];
    uint32_t b = state[1];
    uint32_t c = state[2];
    uint32_t d = state[3];
    uint32_t i;

    for (i = 0; i < 16u; ++i) {
        m[i] = rd_le32(block + i * 4u);
    }

    for (i = 0; i < 64u; ++i) {
        uint32_t f, g, tmp;
        if (i < 16u) {
            f = (b & c) | ((~b) & d);
            g = i;
        } else if (i < 32u) {
            f = (d & b) | ((~d) & c);
            g = (5u * i + 1u) & 15u;
        } else if (i < 48u) {
            f = b ^ c ^ d;
            g = (3u * i + 5u) & 15u;
        } else {
            f = c ^ (b | (~d));
            g = (7u * i) & 15u;
        }
        tmp = d;
        d = c;
        c = b;
        b = b + rotl32(a + f + MD5_K[i] + m[g], MD5_S[i]);
        a = tmp;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    mem_zero(m, sizeof(m));
}

static void md5_init(MD5_CTX *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->bit_len = 0;
    ctx->buf_len = 0;
}

static void md5_update(MD5_CTX *ctx, const uint8_t *data, uint32_t len) {
    uint32_t i = 0;
    ctx->bit_len += (uint64_t)len * 8u;
    if (ctx->buf_len > 0) {
        uint32_t need = 64u - ctx->buf_len;
        if (len < need) {
            mem_copy(ctx->buf + ctx->buf_len, data, len);
            ctx->buf_len += len;
            return;
        }
        mem_copy(ctx->buf + ctx->buf_len, data, need);
        md5_transform(ctx->state, ctx->buf);
        ctx->buf_len = 0;
        i = need;
    }
    while (i + 64u <= len) {
        md5_transform(ctx->state, data + i);
        i += 64u;
    }
    if (i < len) {
        mem_copy(ctx->buf, data + i, len - i);
        ctx->buf_len = len - i;
    }
}

static void md5_final(MD5_CTX *ctx, uint8_t out[16]) {
    uint8_t bits[8];
    uint32_t pad_len;

    wr_le64(bits, ctx->bit_len);
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        pad_len = 64u - ctx->buf_len;
        mem_zero(ctx->buf + ctx->buf_len, pad_len);
        md5_transform(ctx->state, ctx->buf);
        ctx->buf_len = 0;
    }
    pad_len = 56u - ctx->buf_len;
    mem_zero(ctx->buf + ctx->buf_len, pad_len);
    mem_copy(ctx->buf + 56u, bits, 8u);
    md5_transform(ctx->state, ctx->buf);

    wr_le32(out,      ctx->state[0]);
    wr_le32(out + 4,  ctx->state[1]);
    wr_le32(out + 8,  ctx->state[2]);
    wr_le32(out + 12, ctx->state[3]);
    mem_zero(ctx, sizeof(*ctx));
}

/* ---- Internal HMAC-MD5 (supports 2-segment streaming) ---- */

static void hmac_md5_2(
    const uint8_t *key, uint32_t key_len,
    const uint8_t *m1, uint32_t m1_len,
    const uint8_t *m2, uint32_t m2_len,
    uint8_t out16[16]
) {
    uint32_t i;

    mem_zero(g_hmac_key_block, 64u);
    if (key_len > 64u) {
        md5_init(&g_md5_ctx);
        md5_update(&g_md5_ctx, key, key_len);
        md5_final(&g_md5_ctx, g_hmac_key_block);
    } else if (key_len > 0) {
        mem_copy(g_hmac_key_block, key, key_len);
    }

    for (i = 0; i < 64u; ++i) {
        g_hmac_ipad[i] = (uint8_t)(g_hmac_key_block[i] ^ 0x36u);
        g_hmac_opad[i] = (uint8_t)(g_hmac_key_block[i] ^ 0x5Cu);
    }

    md5_init(&g_md5_ctx);
    md5_update(&g_md5_ctx, g_hmac_ipad, 64u);
    if (m1 != NULL && m1_len > 0) {
        md5_update(&g_md5_ctx, m1, m1_len);
    }
    if (m2 != NULL && m2_len > 0) {
        md5_update(&g_md5_ctx, m2, m2_len);
    }
    md5_final(&g_md5_ctx, g_hmac_inner);

    md5_init(&g_md5_ctx);
    md5_update(&g_md5_ctx, g_hmac_opad, 64u);
    md5_update(&g_md5_ctx, g_hmac_inner, 16u);
    md5_final(&g_md5_ctx, out16);

    mem_zero(g_hmac_key_block, 64u);
    mem_zero(g_hmac_ipad, 64u);
    mem_zero(g_hmac_opad, 64u);
    mem_zero(g_hmac_inner, 16u);
}

/* ---- UTF-16LE uppercase helper for NTOWFv2 ---- */

static uint16_t utf16_upper(uint16_t ch) {
    if (ch >= (uint16_t)'a' && ch <= (uint16_t)'z') {
        return (uint16_t)(ch - 32u);
    }
    if ((ch >= 0x00E0u && ch <= 0x00F6u) || (ch >= 0x00F8u && ch <= 0x00FEu)) {
        return (uint16_t)(ch - 32u);
    }
    return ch;
}

static int build_upper_user_domain_utf16le(
    const uint8_t *user_utf16le, uint32_t user_byte_len,
    const uint8_t *domain_utf16le, uint32_t domain_byte_len,
    uint32_t *out_len
) {
    uint32_t i;
    if ((user_byte_len & 1u) != 0 || (domain_byte_len & 1u) != 0) {
        return NTLM_ERR_INVAL;
    }
    if (user_byte_len > NTLM_KEYBUF_CAP || domain_byte_len > NTLM_KEYBUF_CAP - user_byte_len) {
        return NTLM_ERR_BUFFER;
    }
    for (i = 0; i < user_byte_len; i += 2u) {
        uint16_t ch = rd_le16(user_utf16le + i);
        wr_le16(g_work_upper + i, utf16_upper(ch));
    }
    if (domain_utf16le != NULL && domain_byte_len > 0) {
        mem_copy(g_work_upper + user_byte_len, domain_utf16le, domain_byte_len);
    }
    *out_len = user_byte_len + domain_byte_len;
    return NTLM_OK;
}

/* ---- Security buffer validation helper ---- */

static int check_secbuf(
    uint32_t msg_len,
    uint32_t min_header,
    uint16_t len,
    uint16_t max_len,
    uint32_t off
) {
    if (len == 0) {
        return NTLM_OK;
    }
    if (max_len < len) {
        return NTLM_ERR_BAD_RANGE;
    }
    if (off < min_header || off > msg_len) {
        return NTLM_ERR_BAD_RANGE;
    }
    if ((uint32_t)len > msg_len - off) {
        return NTLM_ERR_BAD_RANGE;
    }
    return NTLM_OK;
}

static int validate_sig_and_type(const uint8_t *msg, uint32_t msg_len, uint32_t expected_type) {
    if (msg == NULL) {
        return NTLM_ERR_INVAL;
    }
    if (msg_len < 12u) {
        return NTLM_ERR_TRUNCATED;
    }
    if (!mem_eq(msg, NTLM_SIGNATURE, 8u)) {
        return NTLM_ERR_BAD_SIG;
    }
    if (rd_le32(msg + 8u) != expected_type) {
        return NTLM_ERR_BAD_TYPE;
    }
    return NTLM_OK;
}

/* ---- Exported metadata and scratch buffer ---- */

WASM_EXPORT uint32_t ntlm_abi_version(void) {
    return NTLM_ABI_VERSION;
}

WASM_EXPORT uint8_t *ntlm_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t ntlm_get_scratch_cap(void) {
    return NTLM_SCRATCH_CAP;
}

/* ---- Exported crypto primitives ---- */

WASM_EXPORT int32_t ntlm_md4(const uint8_t *data, uint32_t len, uint8_t *out16) {
    if (out16 == NULL || (data == NULL && len > 0)) {
        return NTLM_ERR_INVAL;
    }
    md4_init(&g_md4_ctx);
    if (len > 0) {
        md4_update(&g_md4_ctx, data, len);
    }
    md4_final(&g_md4_ctx, out16);
    return NTLM_OK;
}

WASM_EXPORT int32_t ntlm_md5(const uint8_t *data, uint32_t len, uint8_t *out16) {
    if (out16 == NULL || (data == NULL && len > 0)) {
        return NTLM_ERR_INVAL;
    }
    md5_init(&g_md5_ctx);
    if (len > 0) {
        md5_update(&g_md5_ctx, data, len);
    }
    md5_final(&g_md5_ctx, out16);
    return NTLM_OK;
}

WASM_EXPORT int32_t ntlm_hmac_md5(
    const uint8_t *key, uint32_t key_len,
    const uint8_t *msg, uint32_t msg_len,
    uint8_t *out16
) {
    if (out16 == NULL || (key == NULL && key_len > 0) || (msg == NULL && msg_len > 0)) {
        return NTLM_ERR_INVAL;
    }
    hmac_md5_2(key, key_len, msg, msg_len, NULL, 0, out16);
    return NTLM_OK;
}

/* ---- Exported MS-NLMP key derivation and response functions ---- */

WASM_EXPORT int32_t ntlm_ntowfv1_utf16le(
    const uint8_t *pwd_utf16le, uint32_t pwd_byte_len,
    uint8_t *out16
) {
    if (out16 == NULL || (pwd_utf16le == NULL && pwd_byte_len > 0)) {
        return NTLM_ERR_INVAL;
    }
    if ((pwd_byte_len & 1u) != 0) {
        return NTLM_ERR_INVAL;
    }
    return ntlm_md4(pwd_utf16le, pwd_byte_len, out16);
}

WASM_EXPORT int32_t ntlm_ntowfv2_from_hash_utf16le(
    const uint8_t *nt_hash16,
    const uint8_t *user_utf16le, uint32_t user_byte_len,
    const uint8_t *domain_utf16le, uint32_t domain_byte_len,
    uint8_t *out16
) {
    uint32_t concat_len = 0;
    int rc;

    if (nt_hash16 == NULL || out16 == NULL) {
        return NTLM_ERR_INVAL;
    }
    if (user_utf16le == NULL && user_byte_len > 0) {
        return NTLM_ERR_INVAL;
    }
    if (domain_utf16le == NULL && domain_byte_len > 0) {
        return NTLM_ERR_INVAL;
    }

    rc = build_upper_user_domain_utf16le(
        user_utf16le, user_byte_len,
        domain_utf16le, domain_byte_len,
        &concat_len
    );
    if (rc != NTLM_OK) {
        return rc;
    }

    hmac_md5_2(nt_hash16, 16u, g_work_upper, concat_len, NULL, 0, out16);
    mem_zero(g_work_upper, concat_len);
    return NTLM_OK;
}

WASM_EXPORT int32_t ntlm_ntowfv2_utf16le(
    const uint8_t *pwd_utf16le, uint32_t pwd_byte_len,
    const uint8_t *user_utf16le, uint32_t user_byte_len,
    const uint8_t *domain_utf16le, uint32_t domain_byte_len,
    uint8_t *out16
) {
    uint8_t nt_hash[16];
    int rc;

    rc = ntlm_ntowfv1_utf16le(pwd_utf16le, pwd_byte_len, nt_hash);
    if (rc != NTLM_OK) {
        return rc;
    }
    rc = ntlm_ntowfv2_from_hash_utf16le(
        nt_hash,
        user_utf16le, user_byte_len,
        domain_utf16le, domain_byte_len,
        out16
    );
    mem_zero(nt_hash, sizeof(nt_hash));
    return rc;
}

WASM_EXPORT int32_t ntlm_lmv2_response(
    const uint8_t *response_key_lm16,
    const uint8_t *server_challenge8,
    const uint8_t *client_challenge8,
    uint8_t *out24
) {
    if (response_key_lm16 == NULL || server_challenge8 == NULL ||
        client_challenge8 == NULL || out24 == NULL) {
        return NTLM_ERR_INVAL;
    }
    hmac_md5_2(response_key_lm16, 16u, server_challenge8, 8u, client_challenge8, 8u, out24);
    mem_copy(out24 + 16u, client_challenge8, 8u);
    return 24;
}

WASM_EXPORT int32_t ntlm_ntv2_build_temp(
    uint64_t timestamp,
    const uint8_t *client_challenge8,
    const uint8_t *av_pairs, uint32_t av_pairs_len,
    uint8_t *out_buf, uint32_t out_cap
) {
    uint32_t total;
    if (client_challenge8 == NULL || out_buf == NULL) {
        return NTLM_ERR_INVAL;
    }
    if (av_pairs == NULL && av_pairs_len > 0) {
        return NTLM_ERR_INVAL;
    }
    if (av_pairs_len > 0xFFFFFFFFu - 28u) {
        return NTLM_ERR_BUFFER;
    }
    total = 28u + av_pairs_len;
    if (total > out_cap) {
        return NTLM_ERR_BUFFER;
    }
    out_buf[0] = 0x01u; /* RespType */
    out_buf[1] = 0x01u; /* HiRespType */
    wr_le16(out_buf + 2u, 0u);  /* Reserved1 */
    wr_le32(out_buf + 4u, 0u);  /* Reserved2 */
    wr_le64(out_buf + 8u, timestamp);
    mem_copy(out_buf + 16u, client_challenge8, 8u);
    wr_le32(out_buf + 24u, 0u); /* Reserved3 */
    if (av_pairs_len > 0) {
        mem_copy(out_buf + 28u, av_pairs, av_pairs_len);
    }
    return (int32_t)total;
}

WASM_EXPORT int32_t ntlm_ntv2_proof(
    const uint8_t *response_key_nt16,
    const uint8_t *server_challenge8,
    const uint8_t *temp, uint32_t temp_len,
    uint8_t *out16
) {
    if (response_key_nt16 == NULL || server_challenge8 == NULL || out16 == NULL) {
        return NTLM_ERR_INVAL;
    }
    if (temp == NULL && temp_len > 0) {
        return NTLM_ERR_INVAL;
    }
    hmac_md5_2(response_key_nt16, 16u, server_challenge8, 8u, temp, temp_len, out16);
    return NTLM_OK;
}

WASM_EXPORT int32_t ntlm_session_base_key_v2(
    const uint8_t *response_key_nt16,
    const uint8_t *nt_proof_str16,
    uint8_t *out16
) {
    if (response_key_nt16 == NULL || nt_proof_str16 == NULL || out16 == NULL) {
        return NTLM_ERR_INVAL;
    }
    hmac_md5_2(response_key_nt16, 16u, nt_proof_str16, 16u, NULL, 0, out16);
    return NTLM_OK;
}

WASM_EXPORT int32_t ntlm_ntv2_response(
    const uint8_t *response_key_nt16,
    const uint8_t *server_challenge8,
    const uint8_t *temp, uint32_t temp_len,
    uint8_t *out_buf, uint32_t out_cap,
    uint8_t *out_session_base_key16
) {
    uint32_t total;
    if (response_key_nt16 == NULL || server_challenge8 == NULL || out_buf == NULL) {
        return NTLM_ERR_INVAL;
    }
    if (temp == NULL && temp_len > 0) {
        return NTLM_ERR_INVAL;
    }
    if (temp_len > 0xFFFFFFFFu - 16u) {
        return NTLM_ERR_BUFFER;
    }
    total = 16u + temp_len;
    if (total > out_cap) {
        return NTLM_ERR_BUFFER;
    }
    hmac_md5_2(response_key_nt16, 16u, server_challenge8, 8u, temp, temp_len, out_buf);
    if (temp_len > 0) {
        mem_copy(out_buf + 16u, temp, temp_len);
    }
    if (out_session_base_key16 != NULL) {
        hmac_md5_2(response_key_nt16, 16u, out_buf, 16u, NULL, 0, out_session_base_key16);
    }
    return (int32_t)total;
}

/* ---- Exported AV_PAIR TLV walker and builder ---- */

WASM_EXPORT int32_t ntlm_av_validate(
    const uint8_t *buf, uint32_t len,
    uint8_t *out_count4
) {
    uint32_t off = 0;
    uint32_t count = 0;

    if (buf == NULL) {
        return NTLM_ERR_INVAL;
    }
    while (off < len) {
        uint16_t av_id;
        uint16_t av_len;
        if (len - off < 4u) {
            return NTLM_ERR_TRUNCATED;
        }
        av_id = rd_le16(buf + off);
        av_len = rd_le16(buf + off + 2u);
        off += 4u;
        if (av_id == NTLM_AV_EOL) {
            if (av_len != 0u) {
                return NTLM_ERR_INVAL;
            }
            if (out_count4 != NULL) {
                wr_le32(out_count4, count);
            }
            return NTLM_OK;
        }
        if ((uint32_t)av_len > len - off) {
            return NTLM_ERR_TRUNCATED;
        }
        off += av_len;
        count++;
    }
    /* Missing MsvAvEOL terminator */
    return NTLM_ERR_TRUNCATED;
}

WASM_EXPORT int32_t ntlm_av_next(
    const uint8_t *buf, uint32_t len, uint32_t cur_off,
    uint8_t *out_entry16
) {
    uint16_t av_id;
    uint16_t av_len;
    uint32_t val_off;
    uint32_t next_off;

    if (buf == NULL || out_entry16 == NULL) {
        return NTLM_ERR_INVAL;
    }
    if (cur_off >= len || len - cur_off < 4u) {
        return NTLM_ERR_TRUNCATED;
    }
    av_id = rd_le16(buf + cur_off);
    av_len = rd_le16(buf + cur_off + 2u);
    val_off = cur_off + 4u;
    if (av_id == NTLM_AV_EOL) {
        if (av_len != 0u) {
            return NTLM_ERR_INVAL;
        }
        wr_le32(out_entry16,      0u);
        wr_le32(out_entry16 + 4u, val_off);
        wr_le32(out_entry16 + 8u, 0u);
        wr_le32(out_entry16 + 12u, val_off);
        return 0; /* end of list */
    }
    if ((uint32_t)av_len > len - val_off) {
        return NTLM_ERR_TRUNCATED;
    }
    next_off = val_off + av_len;
    wr_le32(out_entry16,       (uint32_t)av_id);
    wr_le32(out_entry16 + 4u,  val_off);
    wr_le32(out_entry16 + 8u,  (uint32_t)av_len);
    wr_le32(out_entry16 + 12u, next_off);
    return 1; /* entry available */
}

WASM_EXPORT int32_t ntlm_av_find(
    const uint8_t *buf, uint32_t len, uint32_t target_av_id,
    uint8_t *out_span8
) {
    uint32_t off = 0;

    if (buf == NULL || out_span8 == NULL) {
        return NTLM_ERR_INVAL;
    }
    while (off < len) {
        uint16_t av_id;
        uint16_t av_len;
        if (len - off < 4u) {
            return NTLM_ERR_TRUNCATED;
        }
        av_id = rd_le16(buf + off);
        av_len = rd_le16(buf + off + 2u);
        off += 4u;
        if (av_id == NTLM_AV_EOL) {
            if (av_len != 0u) {
                return NTLM_ERR_INVAL;
            }
            return NTLM_ERR_NOT_FOUND;
        }
        if ((uint32_t)av_len > len - off) {
            return NTLM_ERR_TRUNCATED;
        }
        if ((uint32_t)av_id == target_av_id) {
            wr_le32(out_span8,      off);
            wr_le32(out_span8 + 4u, (uint32_t)av_len);
            return NTLM_OK;
        }
        off += av_len;
    }
    return NTLM_ERR_NOT_FOUND;
}

WASM_EXPORT int32_t ntlm_av_get_timestamp(
    const uint8_t *buf, uint32_t len,
    uint8_t *out_ts8
) {
    uint8_t span[8];
    uint32_t val_off, val_len;
    int rc;

    if (out_ts8 == NULL) {
        return NTLM_ERR_INVAL;
    }
    rc = ntlm_av_find(buf, len, NTLM_AV_TIMESTAMP, span);
    if (rc != NTLM_OK) {
        return rc;
    }
    val_off = rd_le32(span);
    val_len = rd_le32(span + 4u);
    if (val_len != 8u) {
        return NTLM_ERR_INVAL;
    }
    mem_copy(out_ts8, buf + val_off, 8u);
    return NTLM_OK;
}

WASM_EXPORT int32_t ntlm_av_get_flags(
    const uint8_t *buf, uint32_t len,
    uint8_t *out_flags4
) {
    uint8_t span[8];
    uint32_t val_off, val_len;
    int rc;

    if (out_flags4 == NULL) {
        return NTLM_ERR_INVAL;
    }
    rc = ntlm_av_find(buf, len, NTLM_AV_FLAGS, span);
    if (rc != NTLM_OK) {
        return rc;
    }
    val_off = rd_le32(span);
    val_len = rd_le32(span + 4u);
    if (val_len != 4u) {
        return NTLM_ERR_INVAL;
    }
    mem_copy(out_flags4, buf + val_off, 4u);
    return NTLM_OK;
}

WASM_EXPORT int32_t ntlm_av_append(
    uint8_t *buf, uint32_t cap, uint32_t cur_len,
    uint32_t av_id, const uint8_t *val, uint32_t val_len
) {
    if (buf == NULL || (val == NULL && val_len > 0)) {
        return NTLM_ERR_INVAL;
    }
    if (av_id > 0xFFFFu || val_len > 0xFFFFu) {
        return NTLM_ERR_INVAL;
    }
    if (cur_len > cap || cap - cur_len < 4u || cap - cur_len - 4u < val_len) {
        return NTLM_ERR_BUFFER;
    }
    wr_le16(buf + cur_len,      (uint16_t)av_id);
    wr_le16(buf + cur_len + 2u, (uint16_t)val_len);
    if (val_len > 0) {
        mem_copy(buf + cur_len + 4u, val, val_len);
    }
    return (int32_t)(cur_len + 4u + val_len);
}

WASM_EXPORT int32_t ntlm_av_append_eol(uint8_t *buf, uint32_t cap, uint32_t cur_len) {
    return ntlm_av_append(buf, cap, cur_len, NTLM_AV_EOL, NULL, 0u);
}

/* ---- Exported message inspection and Type 1 / Type 2 / Type 3 codecs ---- */

WASM_EXPORT int32_t ntlm_get_msg_type(const uint8_t *msg, uint32_t msg_len) {
    uint32_t mt;
    if (msg == NULL) {
        return NTLM_ERR_INVAL;
    }
    if (msg_len < 12u) {
        return NTLM_ERR_TRUNCATED;
    }
    if (!mem_eq(msg, NTLM_SIGNATURE, 8u)) {
        return NTLM_ERR_BAD_SIG;
    }
    mt = rd_le32(msg + 8u);
    if (mt < NTLM_TYPE1_NEGOTIATE || mt > NTLM_TYPE3_AUTHENTICATE) {
        return NTLM_ERR_BAD_TYPE;
    }
    return (int32_t)mt;
}

/*
 * Type 1 (NEGOTIATE_MESSAGE) decoded info layout (36 bytes):
 *   [0..4]   flags (u32 LE)
 *   [4..8]   domain_off (u32 LE)
 *   [8..12]  domain_len (u32 LE)
 *   [12..16] workstation_off (u32 LE)
 *   [16..20] workstation_len (u32 LE)
 *   [20..24] has_version (u32 LE, 0 or 1)
 *   [24..32] version (8 bytes)
 *   [32..36] reserved (0)
 */
WASM_EXPORT int32_t ntlm_decode_type1(
    const uint8_t *msg, uint32_t msg_len,
    uint8_t *out_info36
) {
    uint32_t flags;
    uint16_t dom_len = 0, dom_max = 0;
    uint32_t dom_off = 0;
    uint16_t ws_len = 0, ws_max = 0;
    uint32_t ws_off = 0;
    uint32_t has_ver = 0;
    uint32_t min_hdr;
    int rc;

    if (out_info36 == NULL) {
        return NTLM_ERR_INVAL;
    }
    rc = validate_sig_and_type(msg, msg_len, NTLM_TYPE1_NEGOTIATE);
    if (rc != NTLM_OK) {
        return rc;
    }
    if (msg_len < 16u) {
        return NTLM_ERR_TRUNCATED;
    }
    flags = rd_le32(msg + 12u);
    mem_zero(out_info36, NTLM_TYPE1_INFO_SIZE);

    if (msg_len >= 32u) {
        dom_len = rd_le16(msg + 16u);
        dom_max = rd_le16(msg + 18u);
        dom_off = rd_le32(msg + 20u);
        ws_len  = rd_le16(msg + 24u);
        ws_max  = rd_le16(msg + 26u);
        ws_off  = rd_le32(msg + 28u);
        min_hdr = 32u;

        if ((flags & NTLMSSP_NEGOTIATE_VERSION) != 0u && msg_len >= 40u) {
            has_ver = 1u;
            min_hdr = 40u;
        }
        rc = check_secbuf(msg_len, min_hdr, dom_len, dom_max, dom_off);
        if (rc != NTLM_OK) {
            return rc;
        }
        rc = check_secbuf(msg_len, min_hdr, ws_len, ws_max, ws_off);
        if (rc != NTLM_OK) {
            return rc;
        }
    }

    wr_le32(out_info36,       flags);
    wr_le32(out_info36 + 4u,  dom_len ? dom_off : 0u);
    wr_le32(out_info36 + 8u,  (uint32_t)dom_len);
    wr_le32(out_info36 + 12u, ws_len ? ws_off : 0u);
    wr_le32(out_info36 + 16u, (uint32_t)ws_len);
    wr_le32(out_info36 + 20u, has_ver);
    if (has_ver) {
        mem_copy(out_info36 + 24u, msg + 32u, 8u);
    }
    return NTLM_OK;
}

WASM_EXPORT int32_t ntlm_encode_type1(
    uint32_t flags,
    const uint8_t *domain, uint32_t domain_len,
    const uint8_t *workstation, uint32_t workstation_len,
    const uint8_t *version8,
    uint8_t *out_buf, uint32_t out_cap
) {
    uint32_t hdr_len;
    uint32_t total;
    uint32_t cursor;

    if (out_buf == NULL) {
        return NTLM_ERR_INVAL;
    }
    if ((domain == NULL && domain_len > 0) || (workstation == NULL && workstation_len > 0)) {
        return NTLM_ERR_INVAL;
    }
    if (domain_len > 0xFFFFu || workstation_len > 0xFFFFu) {
        return NTLM_ERR_INVAL;
    }

    if (domain_len > 0) {
        flags |= NTLMSSP_NEGOTIATE_OEM_DOMAIN_SUPPLIED;
    }
    if (workstation_len > 0) {
        flags |= NTLMSSP_NEGOTIATE_OEM_WORKSTATION_SUPPLIED;
    }
    if (version8 != NULL) {
        flags |= NTLMSSP_NEGOTIATE_VERSION;
        hdr_len = 40u;
    } else {
        hdr_len = 32u;
    }

    if (domain_len > 0xFFFFFFFFu - hdr_len ||
        workstation_len > 0xFFFFFFFFu - hdr_len - domain_len) {
        return NTLM_ERR_BUFFER;
    }
    total = hdr_len + domain_len + workstation_len;
    if (total > out_cap) {
        return NTLM_ERR_BUFFER;
    }

    mem_zero(out_buf, hdr_len);
    mem_copy(out_buf, NTLM_SIGNATURE, 8u);
    wr_le32(out_buf + 8u, NTLM_TYPE1_NEGOTIATE);
    wr_le32(out_buf + 12u, flags);

    cursor = hdr_len;
    if (domain_len > 0) {
        wr_le16(out_buf + 16u, (uint16_t)domain_len);
        wr_le16(out_buf + 18u, (uint16_t)domain_len);
        wr_le32(out_buf + 20u, cursor);
        mem_copy(out_buf + cursor, domain, domain_len);
        cursor += domain_len;
    }
    if (workstation_len > 0) {
        wr_le16(out_buf + 24u, (uint16_t)workstation_len);
        wr_le16(out_buf + 26u, (uint16_t)workstation_len);
        wr_le32(out_buf + 28u, cursor);
        mem_copy(out_buf + cursor, workstation, workstation_len);
        cursor += workstation_len;
    }
    if (version8 != NULL) {
        mem_copy(out_buf + 32u, version8, 8u);
    }
    return (int32_t)cursor;
}

/*
 * Type 2 (CHALLENGE_MESSAGE) decoded info layout (40 bytes):
 *   [0..4]   flags (u32 LE)
 *   [4..12]  server_challenge (8 bytes)
 *   [12..16] target_name_off (u32 LE)
 *   [16..20] target_name_len (u32 LE)
 *   [20..24] target_info_off (u32 LE)
 *   [24..28] target_info_len (u32 LE)
 *   [28..32] has_version (u32 LE, 0 or 1)
 *   [32..40] version (8 bytes)
 */
WASM_EXPORT int32_t ntlm_decode_type2(
    const uint8_t *msg, uint32_t msg_len,
    uint8_t *out_info40
) {
    uint16_t tname_len, tname_max;
    uint32_t tname_off;
    uint32_t flags;
    uint16_t tinfo_len = 0, tinfo_max = 0;
    uint32_t tinfo_off = 0;
    uint32_t has_ver = 0;
    uint32_t min_hdr;
    int rc;

    if (out_info40 == NULL) {
        return NTLM_ERR_INVAL;
    }
    rc = validate_sig_and_type(msg, msg_len, NTLM_TYPE2_CHALLENGE);
    if (rc != NTLM_OK) {
        return rc;
    }
    if (msg_len < 32u) {
        return NTLM_ERR_TRUNCATED;
    }
    tname_len = rd_le16(msg + 12u);
    tname_max = rd_le16(msg + 14u);
    tname_off = rd_le32(msg + 16u);
    flags     = rd_le32(msg + 20u);
    min_hdr   = 32u;

    if (msg_len >= 48u) {
        tinfo_len = rd_le16(msg + 40u);
        tinfo_max = rd_le16(msg + 42u);
        tinfo_off = rd_le32(msg + 44u);
        min_hdr   = 48u;
        if ((flags & NTLMSSP_NEGOTIATE_VERSION) != 0u && msg_len >= 56u) {
            has_ver = 1u;
            min_hdr = 56u;
        }
    }

    rc = check_secbuf(msg_len, min_hdr, tname_len, tname_max, tname_off);
    if (rc != NTLM_OK) {
        return rc;
    }
    if (tinfo_len > 0) {
        rc = check_secbuf(msg_len, min_hdr, tinfo_len, tinfo_max, tinfo_off);
        if (rc != NTLM_OK) {
            return rc;
        }
    }

    mem_zero(out_info40, NTLM_TYPE2_INFO_SIZE);
    wr_le32(out_info40, flags);
    mem_copy(out_info40 + 4u, msg + 24u, 8u);
    wr_le32(out_info40 + 12u, tname_len ? tname_off : 0u);
    wr_le32(out_info40 + 16u, (uint32_t)tname_len);
    wr_le32(out_info40 + 20u, tinfo_len ? tinfo_off : 0u);
    wr_le32(out_info40 + 24u, (uint32_t)tinfo_len);
    wr_le32(out_info40 + 28u, has_ver);
    if (has_ver) {
        mem_copy(out_info40 + 32u, msg + 48u, 8u);
    }
    return NTLM_OK;
}

WASM_EXPORT int32_t ntlm_encode_type2(
    uint32_t flags,
    const uint8_t *server_challenge8,
    const uint8_t *target_name, uint32_t target_name_len,
    const uint8_t *target_info, uint32_t target_info_len,
    const uint8_t *version8,
    uint8_t *out_buf, uint32_t out_cap
) {
    uint32_t hdr_len;
    uint32_t total;
    uint32_t cursor;

    if (server_challenge8 == NULL || out_buf == NULL) {
        return NTLM_ERR_INVAL;
    }
    if ((target_name == NULL && target_name_len > 0) ||
        (target_info == NULL && target_info_len > 0)) {
        return NTLM_ERR_INVAL;
    }
    if (target_name_len > 0xFFFFu || target_info_len > 0xFFFFu) {
        return NTLM_ERR_INVAL;
    }

    if (target_info_len > 0) {
        flags |= NTLMSSP_NEGOTIATE_TARGET_INFO;
    }
    if (version8 != NULL) {
        flags |= NTLMSSP_NEGOTIATE_VERSION;
        hdr_len = 56u;
    } else {
        hdr_len = 48u;
    }

    if (target_name_len > 0xFFFFFFFFu - hdr_len ||
        target_info_len > 0xFFFFFFFFu - hdr_len - target_name_len) {
        return NTLM_ERR_BUFFER;
    }
    total = hdr_len + target_name_len + target_info_len;
    if (total > out_cap) {
        return NTLM_ERR_BUFFER;
    }

    mem_zero(out_buf, hdr_len);
    mem_copy(out_buf, NTLM_SIGNATURE, 8u);
    wr_le32(out_buf + 8u, NTLM_TYPE2_CHALLENGE);
    wr_le32(out_buf + 20u, flags);
    mem_copy(out_buf + 24u, server_challenge8, 8u);

    cursor = hdr_len;
    if (target_name_len > 0) {
        wr_le16(out_buf + 12u, (uint16_t)target_name_len);
        wr_le16(out_buf + 14u, (uint16_t)target_name_len);
        wr_le32(out_buf + 16u, cursor);
        mem_copy(out_buf + cursor, target_name, target_name_len);
        cursor += target_name_len;
    }
    if (target_info_len > 0) {
        wr_le16(out_buf + 40u, (uint16_t)target_info_len);
        wr_le16(out_buf + 42u, (uint16_t)target_info_len);
        wr_le32(out_buf + 44u, cursor);
        mem_copy(out_buf + cursor, target_info, target_info_len);
        cursor += target_info_len;
    }
    if (version8 != NULL) {
        mem_copy(out_buf + 48u, version8, 8u);
    }
    return (int32_t)cursor;
}

/*
 * Type 3 (AUTHENTICATE_MESSAGE) decoded info layout (84 bytes):
 *   [0..4]   flags (u32 LE)
 *   [4..8]   lm_off,          [8..12]  lm_len
 *   [12..16] nt_off,          [16..20] nt_len
 *   [20..24] domain_off,      [24..28] domain_len
 *   [28..32] user_off,        [32..36] user_len
 *   [36..40] workstation_off, [40..44] workstation_len
 *   [44..48] session_key_off, [48..52] session_key_len
 *   [52..56] has_version (u32 LE, 0 or 1)
 *   [56..64] version (8 bytes)
 *   [64..68] has_mic (u32 LE, 0 or 1)
 *   [68..84] mic (16 bytes)
 */
WASM_EXPORT int32_t ntlm_decode_type3(
    const uint8_t *msg, uint32_t msg_len,
    uint8_t *out_info84
) {
    uint16_t lm_len, lm_max, nt_len, nt_max;
    uint16_t dom_len, dom_max, user_len, user_max;
    uint16_t ws_len, ws_max, sk_len, sk_max;
    uint32_t lm_off, nt_off, dom_off, user_off, ws_off, sk_off;
    uint32_t flags;
    uint32_t has_ver = 0;
    uint32_t has_mic = 0;
    uint32_t min_hdr;
    int rc;

    if (out_info84 == NULL) {
        return NTLM_ERR_INVAL;
    }
    rc = validate_sig_and_type(msg, msg_len, NTLM_TYPE3_AUTHENTICATE);
    if (rc != NTLM_OK) {
        return rc;
    }
    if (msg_len < 64u) {
        return NTLM_ERR_TRUNCATED;
    }

    lm_len   = rd_le16(msg + 12u); lm_max   = rd_le16(msg + 14u); lm_off   = rd_le32(msg + 16u);
    nt_len   = rd_le16(msg + 20u); nt_max   = rd_le16(msg + 22u); nt_off   = rd_le32(msg + 24u);
    dom_len  = rd_le16(msg + 28u); dom_max  = rd_le16(msg + 30u); dom_off  = rd_le32(msg + 32u);
    user_len = rd_le16(msg + 36u); user_max = rd_le16(msg + 38u); user_off = rd_le32(msg + 40u);
    ws_len   = rd_le16(msg + 44u); ws_max   = rd_le16(msg + 46u); ws_off   = rd_le32(msg + 48u);
    sk_len   = rd_le16(msg + 52u); sk_max   = rd_le16(msg + 54u); sk_off   = rd_le32(msg + 56u);
    flags    = rd_le32(msg + 60u);
    min_hdr  = 64u;

    if ((flags & NTLMSSP_NEGOTIATE_VERSION) != 0u && msg_len >= 72u) {
        has_ver = 1u;
        min_hdr = 72u;
    }
    if (msg_len >= 88u &&
        (lm_len == 0 || lm_off >= 88u) &&
        (nt_len == 0 || nt_off >= 88u) &&
        (dom_len == 0 || dom_off >= 88u) &&
        (user_len == 0 || user_off >= 88u) &&
        (ws_len == 0 || ws_off >= 88u) &&
        (sk_len == 0 || sk_off >= 88u)) {
        has_mic = 1u;
        min_hdr = 88u;
    }

    if ((rc = check_secbuf(msg_len, min_hdr, lm_len,   lm_max,   lm_off))   != NTLM_OK) return rc;
    if ((rc = check_secbuf(msg_len, min_hdr, nt_len,   nt_max,   nt_off))   != NTLM_OK) return rc;
    if ((rc = check_secbuf(msg_len, min_hdr, dom_len,  dom_max,  dom_off))  != NTLM_OK) return rc;
    if ((rc = check_secbuf(msg_len, min_hdr, user_len, user_max, user_off)) != NTLM_OK) return rc;
    if ((rc = check_secbuf(msg_len, min_hdr, ws_len,   ws_max,   ws_off))   != NTLM_OK) return rc;
    if ((rc = check_secbuf(msg_len, min_hdr, sk_len,   sk_max,   sk_off))   != NTLM_OK) return rc;

    mem_zero(out_info84, NTLM_TYPE3_INFO_SIZE);
    wr_le32(out_info84,       flags);
    wr_le32(out_info84 + 4u,  lm_len   ? lm_off   : 0u); wr_le32(out_info84 + 8u,  (uint32_t)lm_len);
    wr_le32(out_info84 + 12u, nt_len   ? nt_off   : 0u); wr_le32(out_info84 + 16u, (uint32_t)nt_len);
    wr_le32(out_info84 + 20u, dom_len  ? dom_off  : 0u); wr_le32(out_info84 + 24u, (uint32_t)dom_len);
    wr_le32(out_info84 + 28u, user_len ? user_off : 0u); wr_le32(out_info84 + 32u, (uint32_t)user_len);
    wr_le32(out_info84 + 36u, ws_len   ? ws_off   : 0u); wr_le32(out_info84 + 40u, (uint32_t)ws_len);
    wr_le32(out_info84 + 44u, sk_len   ? sk_off   : 0u); wr_le32(out_info84 + 48u, (uint32_t)sk_len);
    wr_le32(out_info84 + 52u, has_ver);
    if (has_ver) {
        mem_copy(out_info84 + 56u, msg + 64u, 8u);
    }
    wr_le32(out_info84 + 64u, has_mic);
    if (has_mic) {
        mem_copy(out_info84 + 68u, msg + 72u, 16u);
    }
    return NTLM_OK;
}

static void write_secbuf_hdr(uint8_t *hdr_slot, uint32_t off, uint32_t len) {
    wr_le16(hdr_slot,      (uint16_t)len);
    wr_le16(hdr_slot + 2u, (uint16_t)len);
    wr_le32(hdr_slot + 4u, len ? off : 0u);
}

WASM_EXPORT int32_t ntlm_encode_type3(
    uint32_t flags,
    const uint8_t *lm_resp, uint32_t lm_len,
    const uint8_t *nt_resp, uint32_t nt_len,
    const uint8_t *domain, uint32_t domain_len,
    const uint8_t *user, uint32_t user_len,
    const uint8_t *workstation, uint32_t workstation_len,
    const uint8_t *session_key, uint32_t session_key_len,
    const uint8_t *version8,
    const uint8_t *mic16,
    uint8_t *out_buf, uint32_t out_cap
) {
    uint32_t hdr_len;
    uint32_t payload = 0;
    uint32_t cursor;
    uint32_t lens[6];
    uint32_t i;

    if (out_buf == NULL) {
        return NTLM_ERR_INVAL;
    }
    if ((lm_resp == NULL && lm_len > 0) ||
        (nt_resp == NULL && nt_len > 0) ||
        (domain == NULL && domain_len > 0) ||
        (user == NULL && user_len > 0) ||
        (workstation == NULL && workstation_len > 0) ||
        (session_key == NULL && session_key_len > 0)) {
        return NTLM_ERR_INVAL;
    }

    lens[0] = lm_len;
    lens[1] = nt_len;
    lens[2] = domain_len;
    lens[3] = user_len;
    lens[4] = workstation_len;
    lens[5] = session_key_len;

    for (i = 0; i < 6u; ++i) {
        if (lens[i] > 0xFFFFu) {
            return NTLM_ERR_INVAL;
        }
        if (lens[i] > 0xFFFFFFFFu - payload) {
            return NTLM_ERR_BUFFER;
        }
        payload += lens[i];
    }

    if (mic16 != NULL) {
        hdr_len = 88u;
        if (version8 != NULL) {
            flags |= NTLMSSP_NEGOTIATE_VERSION;
        }
    } else if (version8 != NULL) {
        flags |= NTLMSSP_NEGOTIATE_VERSION;
        hdr_len = 72u;
    } else {
        hdr_len = 64u;
    }

    if (payload > 0xFFFFFFFFu - hdr_len || hdr_len + payload > out_cap) {
        return NTLM_ERR_BUFFER;
    }

    mem_zero(out_buf, hdr_len);
    mem_copy(out_buf, NTLM_SIGNATURE, 8u);
    wr_le32(out_buf + 8u, NTLM_TYPE3_AUTHENTICATE);
    wr_le32(out_buf + 60u, flags);

    cursor = hdr_len;
    write_secbuf_hdr(out_buf + 28u, cursor, domain_len);
    if (domain_len > 0) {
        mem_copy(out_buf + cursor, domain, domain_len);
        cursor += domain_len;
    }
    write_secbuf_hdr(out_buf + 36u, cursor, user_len);
    if (user_len > 0) {
        mem_copy(out_buf + cursor, user, user_len);
        cursor += user_len;
    }
    write_secbuf_hdr(out_buf + 44u, cursor, workstation_len);
    if (workstation_len > 0) {
        mem_copy(out_buf + cursor, workstation, workstation_len);
        cursor += workstation_len;
    }
    write_secbuf_hdr(out_buf + 12u, cursor, lm_len);
    if (lm_len > 0) {
        mem_copy(out_buf + cursor, lm_resp, lm_len);
        cursor += lm_len;
    }
    write_secbuf_hdr(out_buf + 20u, cursor, nt_len);
    if (nt_len > 0) {
        mem_copy(out_buf + cursor, nt_resp, nt_len);
        cursor += nt_len;
    }
    write_secbuf_hdr(out_buf + 52u, cursor, session_key_len);
    if (session_key_len > 0) {
        mem_copy(out_buf + cursor, session_key, session_key_len);
        cursor += session_key_len;
    }
    if (version8 != NULL && hdr_len >= 72u) {
        mem_copy(out_buf + 64u, version8, 8u);
    }
    if (mic16 != NULL && hdr_len >= 88u) {
        mem_copy(out_buf + 72u, mic16, 16u);
    }
    return (int32_t)cursor;
}
