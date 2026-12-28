/*
 * NT 5.1 PPP RADIUS Authentication client helpers (standalone C -> WASM).
 *
 * Ported from Windows XP SP1 source tree:
 *   net/rras/ras/ppp/auth/radius/radclnt.h
 *   net/rras/ras/ppp/auth/radius/radclnt.c
 *   net/rras/ras/ppp/auth/radius/packconv.c
 *   net/rras/ras/ppp/auth/radius/radsrvrs.c
 *   net/rras/ras/ppp/auth/radius/md5.c
 *   net/rras/ras/ppp/auth/radius/hmacmd5.c
 *   net/rras/ras/ppp/auth/radius/perfmon.h
 *   public/sdk/inc/raseapif.h
 *
 * Freestanding: zero libc imports, static buffers only (64 KiB wasm stack),
 * explicit byte loops (no memcpy/memset lowering), 32-bit math only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from radclnt.h ---- */
#define RADIUS_MAX_BUFFER_SIZE      4096u
#define RADIUS_HEADER_LEN           20u
#define RADIUS_MAX_AUTHENTICATOR    16u
#define RADIUS_ATTR_HDR_LEN         2u
#define RADIUS_MAX_ATTR_VALUE_LEN   253u
#define RADIUS_SIGNATURE_ATTR_LEN   18u
#define RADIUS_VENDOR_MICROSOFT     311u

#define RADIUS_DEF_TIMEOUT          5u
#define RADIUS_DEF_AUTH_PORT        1812u
#define RADIUS_DEF_ACCT_PORT        1813u
#define RADIUS_DEF_RETRIES          2u

#define RADIUS_MAX_SCORE            30u
#define RADIUS_INC_SCORE            3u
#define RADIUS_DEC_SCORE            2u
#define RADIUS_MIN_SCORE            0u

/* RADIUS_PACKETTYPE (radclnt.h) */
#define PT_MINIMUM                  0u
#define PT_ACCESS_REQUEST           1u
#define PT_ACCESS_ACCEPT            2u
#define PT_ACCESS_REJECT            3u
#define PT_ACCOUNTING_REQUEST       4u
#define PT_ACCOUNTING_RESPONSE      5u
#define PT_ACCESS_CHALLENGE         11u
#define PT_STATUS_SERVER            12u
#define PT_STATUS_CLIENT            13u
#define PT_ACCT_STATUS_TYPE         40u
#define PT_MAXIMUM                  255u

/* RADIUS_ACCOUNTINGTYPE (radclnt.h) */
#define AT_START                    1u
#define AT_STOP                     2u
#define AT_INTERIM_UPDATE           3u
#define AT_ACCOUNTING_ON            7u
#define AT_ACCOUNTING_OFF           8u
#define AT_INVALID                  255u

/* RAS_AUTH_ATTRIBUTE_TYPE subset (public/sdk/inc/raseapif.h) */
#define RAAT_MINIMUM                0u
#define RAAT_USER_NAME              1u
#define RAAT_USER_PASSWORD          2u
#define RAAT_MD5_CHAP_PASSWORD      3u
#define RAAT_NAS_IP_ADDRESS         4u
#define RAAT_NAS_PORT               5u
#define RAAT_SERVICE_TYPE           6u
#define RAAT_FRAMED_PROTOCOL        7u
#define RAAT_FRAMED_IP_ADDRESS      8u
#define RAAT_FRAMED_IP_NETMASK      9u
#define RAAT_FRAMED_ROUTING         10u
#define RAAT_FILTER_ID              11u
#define RAAT_FRAMED_MTU             12u
#define RAAT_FRAMED_COMPRESSION     13u
#define RAAT_LOGIN_IP_HOST          14u
#define RAAT_LOGIN_SERVICE          15u
#define RAAT_LOGIN_TCP_PORT         16u
#define RAAT_REPLY_MESSAGE          18u
#define RAAT_CALLBACK_NUMBER        19u
#define RAAT_CALLBACK_ID            20u
#define RAAT_FRAMED_ROUTE           22u
#define RAAT_FRAMED_IPX_NETWORK     23u
#define RAAT_STATE                  24u
#define RAAT_CLASS                  25u
#define RAAT_VENDOR_SPECIFIC        26u
#define RAAT_SESSION_TIMEOUT        27u
#define RAAT_IDLE_TIMEOUT           28u
#define RAAT_TERMINATION_ACTION     29u
#define RAAT_CALLED_STATION_ID      30u
#define RAAT_CALLING_STATION_ID     31u
#define RAAT_NAS_IDENTIFIER         32u
#define RAAT_PROXY_STATE            33u
#define RAAT_LOGIN_LAT_SERVICE      34u
#define RAAT_LOGIN_LAT_NODE         35u
#define RAAT_LOGIN_LAT_GROUP        36u
#define RAAT_FRAMED_AT_LINK         37u
#define RAAT_FRAMED_AT_NETWORK      38u
#define RAAT_FRAMED_AT_ZONE         39u
#define RAAT_ACCT_STATUS_TYPE       40u
#define RAAT_ACCT_DELAY_TIME        41u
#define RAAT_ACCT_INPUT_OCTETS      42u
#define RAAT_ACCT_OUTPUT_OCTETS     43u
#define RAAT_ACCT_SESSION_ID        44u
#define RAAT_ACCT_AUTHENTIC         45u
#define RAAT_ACCT_SESSION_TIME      46u
#define RAAT_ACCT_INPUT_PACKETS     47u
#define RAAT_ACCT_OUTPUT_PACKETS    48u
#define RAAT_ACCT_TERMINATE_CAUSE   49u
#define RAAT_ACCT_MULTI_SESSION_ID  50u
#define RAAT_ACCT_LINK_COUNT        51u
#define RAAT_ACCT_EVENT_TIMESTAMP   55u
#define RAAT_MD5_CHAP_CHALLENGE     60u
#define RAAT_NAS_PORT_TYPE          61u
#define RAAT_PORT_LIMIT             62u
#define RAAT_LOGIN_LAT_PORT         63u
#define RAAT_TUNNEL_TYPE            64u
#define RAAT_TUNNEL_MEDIUM_TYPE     65u
#define RAAT_TUNNEL_CLIENT_EP       66u
#define RAAT_TUNNEL_SERVER_EP       67u
#define RAAT_ARAP_PASSWORD          70u
#define RAAT_ARAP_FEATURES          71u
#define RAAT_ARAP_ZONE_ACCESS       72u
#define RAAT_ARAP_SECURITY          73u
#define RAAT_ARAP_SECURITY_DATA     74u
#define RAAT_PASSWORD_RETRY         75u
#define RAAT_PROMPT                 76u
#define RAAT_CONNECT_INFO           77u
#define RAAT_CONFIG_TOKEN           78u
#define RAAT_EAP_MESSAGE            79u
#define RAAT_SIGNATURE              80u
#define RAAT_ARAP_CHALLENGE_RESP    84u
#define RAAT_ACCT_INTERIM_INTERVAL  85u

/* Attribute classes returned by pppauth_classify_attr */
#define ATTR_CLASS_UNKNOWN          0u
#define ATTR_CLASS_INTEGER          1u
#define ATTR_CLASS_STRING           2u
#define ATTR_CLASS_PASSWORD         3u
#define ATTR_CLASS_EAP_MESSAGE      4u
#define ATTR_CLASS_SIGNATURE        5u
#define ATTR_CLASS_VSA              6u
#define ATTR_CLASS_NAS_IP           7u

/* Error codes mirroring radclnt.c / packconv.c */
#define ERR_NO_ERROR                0u
#define ERR_INVALID_PACKET          1u
#define ERR_INVALID_LEN_OR_ID       2u
#define ERR_INVALID_ATTR_LEN        3u
#define ERR_AUTHENTICATOR_MISMATCH  4u
#define ERR_NO_SIGNATURE            5u
#define ERR_INVALID_SIG_LEN         6u
#define ERR_INVALID_SIGNATURE       7u
#define ERR_BUFFER_OVERFLOW         8u
#define ERR_INVALID_PARAM           9u

/* Perfmon counter IDs (perfmon.h) */
#define CTR_AUTH_REQ_SENT           2u
#define CTR_AUTH_REQ_FAILED         4u
#define CTR_AUTH_REQ_SUCCEEDED      6u
#define CTR_AUTH_REQ_TIMEOUT        8u
#define CTR_ACCT_REQ_SENT           10u
#define CTR_ACCT_BAD_PACK           12u
#define CTR_ACCT_REQ_SUCCEEDED      14u
#define CTR_ACCT_REQ_TIMEOUT        16u
#define CTR_AUTH_BAD_PACK           18u

#define MAX_SERVERS                 16u

/* ---- Freestanding byte helpers ---- */
static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t byte_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    uint8_t diff = 0u;
    for (i = 0; i < len; i++) {
        diff = (uint8_t)(diff | (a[i] ^ b[i]));
    }
    return diff == 0u ? 1u : 0u;
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xffu);
    p[1] = (uint8_t)(v & 0xffu);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  | (uint32_t)p[3];
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xffu);
    p[1] = (uint8_t)((v >> 16) & 0xffu);
    p[2] = (uint8_t)((v >> 8)  & 0xffu);
    p[3] = (uint8_t)(v & 0xffu);
}

/* ---- Static buffers & state (avoid 64 KiB wasm stack) ---- */
static uint8_t  g_tx_buf[RADIUS_MAX_BUFFER_SIZE];
static uint8_t  g_rx_buf[RADIUS_MAX_BUFFER_SIZE];
static uint8_t  g_aux_buf[1024];

static uint32_t g_tx_len = 0u;
static uint32_t g_last_ext_error = ERR_NO_ERROR;
static uint32_t g_last_attr_count = 0u;

/* Perfmon counters (perfmon.h / radclnt.c) */
static uint32_t g_ctr_auth_sent = 0u;
static uint32_t g_ctr_auth_failed = 0u;
static uint32_t g_ctr_auth_ok = 0u;
static uint32_t g_ctr_auth_timeout = 0u;
static uint32_t g_ctr_acct_sent = 0u;
static uint32_t g_ctr_acct_bad = 0u;
static uint32_t g_ctr_acct_ok = 0u;
static uint32_t g_ctr_acct_timeout = 0u;
static uint32_t g_ctr_auth_bad = 0u;

/* Server entry mirroring RADIUSSERVER (radclnt.h) */
typedef struct {
    uint32_t active;
    uint32_t ip_be;
    uint32_t port;
    uint32_t timeout_sec;
    uint32_t score;
    uint32_t send_signature;
    uint32_t packet_id;
    uint8_t  identifier;
    uint8_t  pad[3];
} server_slot_t;

static server_slot_t g_auth_servers[MAX_SERVERS];
static server_slot_t g_acct_servers[MAX_SERVERS];
static uint32_t g_auth_count = 0u;
static uint32_t g_acct_count = 0u;

/* ---- MD5 (ported from net/rras/ras/ppp/auth/radius/md5.c) ---- */
typedef struct {
    uint32_t hash[4];
    uint32_t bytes[2];
    uint32_t input[16];
} md5_ctx_t;

static md5_ctx_t g_md5_ctx;
static md5_ctx_t g_hmac_md5_ctx;
static uint8_t   g_hmac_opad[64];
static uint8_t   g_hmac_ipad[64];
static uint8_t   g_tmp_digest[16];
static uint8_t   g_tmp_digest2[16];
static uint8_t   g_tmp_cipher[16];

static void md5_byteswap(uint32_t *buf, uint32_t words) {
    uint8_t *p = (uint8_t *)buf;
    uint32_t i;
    for (i = 0; i < words; i++) {
        buf[i] = ((uint32_t)p[3] << 24) | ((uint32_t)p[2] << 16) |
                 ((uint32_t)p[1] << 8)  | (uint32_t)p[0];
        p += 4;
    }
}

#define MD5_F1(x, y, z) ((z) ^ ((x) & ((y) ^ (z))))
#define MD5_F2(x, y, z) MD5_F1((z), (x), (y))
#define MD5_F3(x, y, z) ((x) ^ (y) ^ (z))
#define MD5_F4(x, y, z) ((y) ^ ((x) | ~(z)))
#define MD5_STEP(f, w, x, y, z, in, s) \
    do { (w) += f((x), (y), (z)) + (in); \
         (w) = (((w) << (s)) | ((w) >> (32u - (s)))) + (x); } while (0)

static void md5_transform(uint32_t hash[4], const uint32_t in[16]) {
    uint32_t a = hash[0], b = hash[1], c = hash[2], d = hash[3];

    MD5_STEP(MD5_F1, a, b, c, d, in[0]  + 0xd76aa478u, 7u);
    MD5_STEP(MD5_F1, d, a, b, c, in[1]  + 0xe8c7b756u, 12u);
    MD5_STEP(MD5_F1, c, d, a, b, in[2]  + 0x242070dbu, 17u);
    MD5_STEP(MD5_F1, b, c, d, a, in[3]  + 0xc1bdceeeu, 22u);
    MD5_STEP(MD5_F1, a, b, c, d, in[4]  + 0xf57c0fafu, 7u);
    MD5_STEP(MD5_F1, d, a, b, c, in[5]  + 0x4787c62au, 12u);
    MD5_STEP(MD5_F1, c, d, a, b, in[6]  + 0xa8304613u, 17u);
    MD5_STEP(MD5_F1, b, c, d, a, in[7]  + 0xfd469501u, 22u);
    MD5_STEP(MD5_F1, a, b, c, d, in[8]  + 0x698098d8u, 7u);
    MD5_STEP(MD5_F1, d, a, b, c, in[9]  + 0x8b44f7afu, 12u);
    MD5_STEP(MD5_F1, c, d, a, b, in[10] + 0xffff5bb1u, 17u);
    MD5_STEP(MD5_F1, b, c, d, a, in[11] + 0x895cd7beu, 22u);
    MD5_STEP(MD5_F1, a, b, c, d, in[12] + 0x6b901122u, 7u);
    MD5_STEP(MD5_F1, d, a, b, c, in[13] + 0xfd987193u, 12u);
    MD5_STEP(MD5_F1, c, d, a, b, in[14] + 0xa679438eu, 17u);
    MD5_STEP(MD5_F1, b, c, d, a, in[15] + 0x49b40821u, 22u);

    MD5_STEP(MD5_F2, a, b, c, d, in[1]  + 0xf61e2562u, 5u);
    MD5_STEP(MD5_F2, d, a, b, c, in[6]  + 0xc040b340u, 9u);
    MD5_STEP(MD5_F2, c, d, a, b, in[11] + 0x265e5a51u, 14u);
    MD5_STEP(MD5_F2, b, c, d, a, in[0]  + 0xe9b6c7aau, 20u);
    MD5_STEP(MD5_F2, a, b, c, d, in[5]  + 0xd62f105du, 5u);
    MD5_STEP(MD5_F2, d, a, b, c, in[10] + 0x02441453u, 9u);
    MD5_STEP(MD5_F2, c, d, a, b, in[15] + 0xd8a1e681u, 14u);
    MD5_STEP(MD5_F2, b, c, d, a, in[4]  + 0xe7d3fbc8u, 20u);
    MD5_STEP(MD5_F2, a, b, c, d, in[9]  + 0x21e1cde6u, 5u);
    MD5_STEP(MD5_F2, d, a, b, c, in[14] + 0xc33707d6u, 9u);
    MD5_STEP(MD5_F2, c, d, a, b, in[3]  + 0xf4d50d87u, 14u);
    MD5_STEP(MD5_F2, b, c, d, a, in[8]  + 0x455a14edu, 20u);
    MD5_STEP(MD5_F2, a, b, c, d, in[13] + 0xa9e3e905u, 5u);
    MD5_STEP(MD5_F2, d, a, b, c, in[2]  + 0xfcefa3f8u, 9u);
    MD5_STEP(MD5_F2, c, d, a, b, in[7]  + 0x676f02d9u, 14u);
    MD5_STEP(MD5_F2, b, c, d, a, in[12] + 0x8d2a4c8au, 20u);

    MD5_STEP(MD5_F3, a, b, c, d, in[5]  + 0xfffa3942u, 4u);
    MD5_STEP(MD5_F3, d, a, b, c, in[8]  + 0x8771f681u, 11u);
    MD5_STEP(MD5_F3, c, d, a, b, in[11] + 0x6d9d6122u, 16u);
    MD5_STEP(MD5_F3, b, c, d, a, in[14] + 0xfde5380cu, 23u);
    MD5_STEP(MD5_F3, a, b, c, d, in[1]  + 0xa4beea44u, 4u);
    MD5_STEP(MD5_F3, d, a, b, c, in[4]  + 0x4bdecfa9u, 11u);
    MD5_STEP(MD5_F3, c, d, a, b, in[7]  + 0xf6bb4b60u, 16u);
    MD5_STEP(MD5_F3, b, c, d, a, in[10] + 0xbebfbc70u, 23u);
    MD5_STEP(MD5_F3, a, b, c, d, in[13] + 0x289b7ec6u, 4u);
    MD5_STEP(MD5_F3, d, a, b, c, in[0]  + 0xeaa127fau, 11u);
    MD5_STEP(MD5_F3, c, d, a, b, in[3]  + 0xd4ef3085u, 16u);
    MD5_STEP(MD5_F3, b, c, d, a, in[6]  + 0x04881d05u, 23u);
    MD5_STEP(MD5_F3, a, b, c, d, in[9]  + 0xd9d4d039u, 4u);
    MD5_STEP(MD5_F3, d, a, b, c, in[12] + 0xe6db99e5u, 11u);
    MD5_STEP(MD5_F3, c, d, a, b, in[15] + 0x1fa27cf8u, 16u);
    MD5_STEP(MD5_F3, b, c, d, a, in[2]  + 0xc4ac5665u, 23u);

    MD5_STEP(MD5_F4, a, b, c, d, in[0]  + 0xf4292244u, 6u);
    MD5_STEP(MD5_F4, d, a, b, c, in[7]  + 0x432aff97u, 10u);
    MD5_STEP(MD5_F4, c, d, a, b, in[14] + 0xab9423a7u, 15u);
    MD5_STEP(MD5_F4, b, c, d, a, in[5]  + 0xfc93a039u, 21u);
    MD5_STEP(MD5_F4, a, b, c, d, in[12] + 0x655b59c3u, 6u);
    MD5_STEP(MD5_F4, d, a, b, c, in[3]  + 0x8f0ccc92u, 10u);
    MD5_STEP(MD5_F4, c, d, a, b, in[10] + 0xffeff47du, 15u);
    MD5_STEP(MD5_F4, b, c, d, a, in[1]  + 0x85845dd1u, 21u);
    MD5_STEP(MD5_F4, a, b, c, d, in[8]  + 0x6fa87e4fu, 6u);
    MD5_STEP(MD5_F4, d, a, b, c, in[15] + 0xfe2ce6e0u, 10u);
    MD5_STEP(MD5_F4, c, d, a, b, in[6]  + 0xa3014314u, 15u);
    MD5_STEP(MD5_F4, b, c, d, a, in[13] + 0x4e0811a1u, 21u);
    MD5_STEP(MD5_F4, a, b, c, d, in[4]  + 0xf7537e82u, 6u);
    MD5_STEP(MD5_F4, d, a, b, c, in[11] + 0xbd3af235u, 10u);
    MD5_STEP(MD5_F4, c, d, a, b, in[2]  + 0x2ad7d2bbu, 15u);
    MD5_STEP(MD5_F4, b, c, d, a, in[9]  + 0xeb86d391u, 21u);

    hash[0] += a;
    hash[1] += b;
    hash[2] += c;
    hash[3] += d;
}

static void md5_init(md5_ctx_t *ctx) {
    ctx->hash[0] = 0x67452301u;
    ctx->hash[1] = 0xefcdab89u;
    ctx->hash[2] = 0x98badcfeu;
    ctx->hash[3] = 0x10325476u;
    ctx->bytes[0] = 0u;
    ctx->bytes[1] = 0u;
}

static void md5_update(md5_ctx_t *ctx, const uint8_t *buf, uint32_t len) {
    uint32_t t = ctx->bytes[0];
    ctx->bytes[0] = t + len;
    if (ctx->bytes[0] < t) {
        ctx->bytes[1]++;
    }

    t = 64u - (t & 0x3fu);
    if (t > len) {
        byte_copy((uint8_t *)ctx->input + (64u - t), buf, len);
        return;
    }

    byte_copy((uint8_t *)ctx->input + (64u - t), buf, t);
    md5_byteswap(ctx->input, 16u);
    md5_transform(ctx->hash, ctx->input);
    buf += t;
    len -= t;

    while (len >= 64u) {
        byte_copy((uint8_t *)ctx->input, buf, 64u);
        md5_byteswap(ctx->input, 16u);
        md5_transform(ctx->hash, ctx->input);
        buf += 64u;
        len -= 64u;
    }

    byte_copy((uint8_t *)ctx->input, buf, len);
}

static void md5_final(uint8_t out[16], md5_ctx_t *ctx) {
    uint32_t count = ctx->bytes[0] & 0x3fu;
    uint8_t *p = (uint8_t *)ctx->input + count;
    int32_t pad;

    *p++ = 0x80u;
    pad = 55 - (int32_t)count;
    if (pad < 0) {
        byte_zero(p, (uint32_t)(pad + 8));
        md5_byteswap(ctx->input, 16u);
        md5_transform(ctx->hash, ctx->input);
        p = (uint8_t *)ctx->input;
        pad = 56;
    }
    byte_zero(p, (uint32_t)pad);
    md5_byteswap(ctx->input, 14u);

    ctx->input[14] = ctx->bytes[0] << 3;
    ctx->input[15] = (ctx->bytes[1] << 3) | (ctx->bytes[0] >> 29);
    md5_transform(ctx->hash, ctx->input);

    md5_byteswap(ctx->hash, 4u);
    byte_copy(out, (const uint8_t *)ctx->hash, 16u);
    byte_zero((uint8_t *)ctx, (uint32_t)sizeof(*ctx));
}

/* ---- HMAC-MD5 (ported from net/rras/ras/ppp/auth/radius/hmacmd5.c) ---- */
static void hmac_md5_init(const uint8_t *key, uint32_t key_len) {
    uint32_t i;
    const uint8_t *k = key;
    uint32_t klen = key_len;

    if (klen > 64u) {
        md5_init(&g_hmac_md5_ctx);
        md5_update(&g_hmac_md5_ctx, k, klen);
        md5_final(g_tmp_digest2, &g_hmac_md5_ctx);
        k = g_tmp_digest2;
        klen = 16u;
    }

    byte_zero(g_hmac_ipad, 64u);
    byte_zero(g_hmac_opad, 64u);
    if (klen > 0u) {
        byte_copy(g_hmac_ipad, k, klen);
        byte_copy(g_hmac_opad, k, klen);
    }

    for (i = 0; i < 64u; i++) {
        g_hmac_ipad[i] ^= 0x36u;
        g_hmac_opad[i] ^= 0x5cu;
    }

    md5_init(&g_hmac_md5_ctx);
    md5_update(&g_hmac_md5_ctx, g_hmac_ipad, 64u);
}

static void hmac_md5_update(const uint8_t *text, uint32_t text_len) {
    if (text_len == 0u) {
        return;
    }
    md5_update(&g_hmac_md5_ctx, text, text_len);
}

static void hmac_md5_final(uint8_t out[16]) {
    md5_final(g_tmp_digest2, &g_hmac_md5_ctx);
    md5_init(&g_hmac_md5_ctx);
    md5_update(&g_hmac_md5_ctx, g_hmac_opad, 64u);
    md5_update(&g_hmac_md5_ctx, g_tmp_digest2, 16u);
    md5_final(out, &g_hmac_md5_ctx);
}

/* ---- Exported buffer accessors ---- */
WASM_EXPORT uint32_t pppauth_tx_ptr(void) { return (uint32_t)(uintptr_t)g_tx_buf; }
WASM_EXPORT uint32_t pppauth_rx_ptr(void) { return (uint32_t)(uintptr_t)g_rx_buf; }
WASM_EXPORT uint32_t pppauth_aux_ptr(void) { return (uint32_t)(uintptr_t)g_aux_buf; }
WASM_EXPORT uint32_t pppauth_tx_len(void) { return g_tx_len; }
WASM_EXPORT uint32_t pppauth_last_ext_error(void) { return g_last_ext_error; }
WASM_EXPORT uint32_t pppauth_last_attr_count(void) { return g_last_attr_count; }

/* ---- Exported crypto helpers ---- */
WASM_EXPORT void pppauth_md5(uint32_t in_ptr, uint32_t in_len, uint32_t out16_ptr) {
    md5_init(&g_md5_ctx);
    if (in_len > 0u) {
        md5_update(&g_md5_ctx, (const uint8_t *)(uintptr_t)in_ptr, in_len);
    }
    md5_final((uint8_t *)(uintptr_t)out16_ptr, &g_md5_ctx);
}

WASM_EXPORT void pppauth_hmac_md5(uint32_t key_ptr, uint32_t key_len,
                      uint32_t msg_ptr, uint32_t msg_len,
                      uint32_t out16_ptr) {
    hmac_md5_init((const uint8_t *)(uintptr_t)key_ptr, key_len);
    hmac_md5_update((const uint8_t *)(uintptr_t)msg_ptr, msg_len);
    hmac_md5_final((uint8_t *)(uintptr_t)out16_ptr);
}

/* ---- Classifiers (packconv.c / radclnt.h) ---- */
WASM_EXPORT uint32_t pppauth_is_valid_packet_type(uint32_t code) {
    switch (code) {
    case PT_ACCESS_REQUEST:
    case PT_ACCESS_ACCEPT:
    case PT_ACCESS_REJECT:
    case PT_ACCOUNTING_REQUEST:
    case PT_ACCOUNTING_RESPONSE:
    case PT_ACCESS_CHALLENGE:
    case PT_STATUS_SERVER:
    case PT_STATUS_CLIENT:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t pppauth_is_valid_acct_subtype(uint32_t subcode) {
    switch (subcode) {
    case AT_START:
    case AT_STOP:
    case AT_INTERIM_UPDATE:
    case AT_ACCOUNTING_ON:
    case AT_ACCOUNTING_OFF:
        return 1u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t pppauth_classify_attr(uint32_t attr_type) {
    switch (attr_type) {
    case RAAT_USER_PASSWORD:
        return ATTR_CLASS_PASSWORD;
    case RAAT_EAP_MESSAGE:
        return ATTR_CLASS_EAP_MESSAGE;
    case RAAT_SIGNATURE:
        return ATTR_CLASS_SIGNATURE;
    case RAAT_VENDOR_SPECIFIC:
        return ATTR_CLASS_VSA;
    case RAAT_NAS_IP_ADDRESS:
        return ATTR_CLASS_NAS_IP;

    case RAAT_NAS_PORT:
    case RAAT_SERVICE_TYPE:
    case RAAT_FRAMED_PROTOCOL:
    case RAAT_FRAMED_ROUTING:
    case RAAT_FRAMED_MTU:
    case RAAT_FRAMED_COMPRESSION:
    case RAAT_LOGIN_IP_HOST:
    case RAAT_LOGIN_SERVICE:
    case RAAT_LOGIN_TCP_PORT:
    case RAAT_FRAMED_IPX_NETWORK:
    case RAAT_SESSION_TIMEOUT:
    case RAAT_IDLE_TIMEOUT:
    case RAAT_TERMINATION_ACTION:
    case RAAT_FRAMED_AT_LINK:
    case RAAT_FRAMED_AT_NETWORK:
    case RAAT_NAS_PORT_TYPE:
    case RAAT_PORT_LIMIT:
    case RAAT_TUNNEL_TYPE:
    case RAAT_TUNNEL_MEDIUM_TYPE:
    case RAAT_ACCT_STATUS_TYPE:
    case RAAT_ACCT_DELAY_TIME:
    case RAAT_ACCT_INPUT_OCTETS:
    case RAAT_ACCT_OUTPUT_OCTETS:
    case RAAT_ACCT_AUTHENTIC:
    case RAAT_ACCT_SESSION_TIME:
    case RAAT_ACCT_INPUT_PACKETS:
    case RAAT_ACCT_OUTPUT_PACKETS:
    case RAAT_ACCT_TERMINATE_CAUSE:
    case RAAT_ACCT_LINK_COUNT:
    case RAAT_FRAMED_IP_ADDRESS:
    case RAAT_FRAMED_IP_NETMASK:
    case RAAT_PROMPT:
    case RAAT_PASSWORD_RETRY:
    case RAAT_ARAP_ZONE_ACCESS:
    case RAAT_ARAP_SECURITY:
    case RAAT_ACCT_INTERIM_INTERVAL:
    case RAAT_ACCT_EVENT_TIMESTAMP:
        return ATTR_CLASS_INTEGER;

    case RAAT_USER_NAME:
    case RAAT_MD5_CHAP_PASSWORD:
    case RAAT_FILTER_ID:
    case RAAT_REPLY_MESSAGE:
    case RAAT_CALLBACK_NUMBER:
    case RAAT_CALLBACK_ID:
    case RAAT_FRAMED_ROUTE:
    case RAAT_STATE:
    case RAAT_CLASS:
    case RAAT_CALLED_STATION_ID:
    case RAAT_CALLING_STATION_ID:
    case RAAT_NAS_IDENTIFIER:
    case RAAT_PROXY_STATE:
    case RAAT_LOGIN_LAT_SERVICE:
    case RAAT_LOGIN_LAT_NODE:
    case RAAT_LOGIN_LAT_GROUP:
    case RAAT_FRAMED_AT_ZONE:
    case RAAT_ACCT_SESSION_ID:
    case RAAT_ACCT_MULTI_SESSION_ID:
    case RAAT_MD5_CHAP_CHALLENGE:
    case RAAT_LOGIN_LAT_PORT:
    case RAAT_TUNNEL_CLIENT_EP:
    case RAAT_TUNNEL_SERVER_EP:
    case RAAT_ARAP_PASSWORD:
    case RAAT_ARAP_FEATURES:
    case RAAT_ARAP_SECURITY_DATA:
    case RAAT_CONNECT_INFO:
    case RAAT_CONFIG_TOKEN:
    case RAAT_ARAP_CHALLENGE_RESP:
        return ATTR_CLASS_STRING;

    default:
        return ATTR_CLASS_UNKNOWN;
    }
}

/* ---- Packet builder (radclnt.c SendData2Server + packconv.c Router2Radius) ---- */
WASM_EXPORT uint32_t pppauth_pkt_begin(uint32_t code, uint32_t identifier, uint32_t auth_ptr) {
    byte_zero(g_tx_buf, RADIUS_HEADER_LEN);
    g_tx_buf[0] = (uint8_t)(code & 0xffu);
    g_tx_buf[1] = (uint8_t)(identifier & 0xffu);
    write_be16(&g_tx_buf[2], RADIUS_HEADER_LEN);
    if (code != PT_ACCOUNTING_REQUEST && auth_ptr != 0u) {
        byte_copy(&g_tx_buf[4], (const uint8_t *)(uintptr_t)auth_ptr, RADIUS_MAX_AUTHENTICATOR);
    }
    g_tx_len = RADIUS_HEADER_LEN;
    g_last_ext_error = ERR_NO_ERROR;
    return g_tx_len;
}

WASM_EXPORT uint32_t pppauth_pkt_add_attr(uint32_t attr_type, uint32_t val_ptr, uint32_t val_len) {
    uint32_t tlv_len;
    if (val_len > RADIUS_MAX_ATTR_VALUE_LEN) {
        g_last_ext_error = ERR_INVALID_ATTR_LEN;
        return 0u;
    }
    tlv_len = RADIUS_ATTR_HDR_LEN + val_len;
    if (g_tx_len + tlv_len > RADIUS_MAX_BUFFER_SIZE) {
        g_last_ext_error = ERR_BUFFER_OVERFLOW;
        return 0u;
    }
    g_tx_buf[g_tx_len] = (uint8_t)(attr_type & 0xffu);
    g_tx_buf[g_tx_len + 1u] = (uint8_t)(tlv_len & 0xffu);
    if (val_len > 0u && val_ptr != 0u) {
        byte_copy(&g_tx_buf[g_tx_len + 2u], (const uint8_t *)(uintptr_t)val_ptr, val_len);
    }
    g_tx_len += tlv_len;
    write_be16(&g_tx_buf[2], g_tx_len);
    return g_tx_len;
}

WASM_EXPORT uint32_t pppauth_pkt_add_u32(uint32_t attr_type, uint32_t value) {
    uint8_t tmp[4];
    write_be32(tmp, value);
    return pppauth_pkt_add_attr(attr_type, (uint32_t)(uintptr_t)tmp, 4u);
}

/* Router2Radius accounting prefix: Acct-Status-Type (40) + Acct-Delay-Time (41) */
WASM_EXPORT uint32_t pppauth_pkt_add_acct_header(uint32_t subcode, uint32_t delay_secs) {
    if (!pppauth_is_valid_acct_subtype(subcode)) {
        g_last_ext_error = ERR_INVALID_PARAM;
        return 0u;
    }
    if (pppauth_pkt_add_u32(RAAT_ACCT_STATUS_TYPE, subcode) == 0u) {
        return 0u;
    }
    return pppauth_pkt_add_u32(RAAT_ACCT_DELAY_TIME, delay_secs);
}

/* Router2Radius raatEAPMessage chunking at 253 bytes */
WASM_EXPORT uint32_t pppauth_pkt_add_eap(uint32_t eap_ptr, uint32_t eap_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)eap_ptr;
    uint32_t rem = eap_len;
    if (eap_len == 0u) {
        return g_tx_len;
    }
    while (rem > 0u) {
        uint32_t chunk = rem > RADIUS_MAX_ATTR_VALUE_LEN ? RADIUS_MAX_ATTR_VALUE_LEN : rem;
        if (pppauth_pkt_add_attr(RAAT_EAP_MESSAGE, (uint32_t)(uintptr_t)p, chunk) == 0u) {
            return 0u;
        }
        p += chunk;
        rem -= chunk;
    }
    return g_tx_len;
}

/* EncryptPassword (packconv.c lines 860-920) */
WASM_EXPORT uint32_t pppauth_pkt_add_password(uint32_t pwd_ptr, uint32_t pwd_len,
                                  uint32_t secret_ptr, uint32_t secret_len) {
    uint32_t padded_len;
    uint32_t blocks;
    uint32_t b, i;
    uint8_t *dst;
    const uint8_t *secret = (const uint8_t *)(uintptr_t)secret_ptr;

    if (pwd_len > RADIUS_MAX_ATTR_VALUE_LEN) {
        g_last_ext_error = ERR_INVALID_ATTR_LEN;
        return 0u;
    }
    padded_len = ((pwd_len + 15u) / 16u) * 16u;
    if (padded_len == 0u) {
        padded_len = 16u;
    }
    if (padded_len > 240u) {
        g_last_ext_error = ERR_INVALID_ATTR_LEN;
        return 0u;
    }
    if (g_tx_len + RADIUS_ATTR_HDR_LEN + padded_len > RADIUS_MAX_BUFFER_SIZE) {
        g_last_ext_error = ERR_BUFFER_OVERFLOW;
        return 0u;
    }

    g_tx_buf[g_tx_len] = (uint8_t)RAAT_USER_PASSWORD;
    g_tx_buf[g_tx_len + 1u] = (uint8_t)(RADIUS_ATTR_HDR_LEN + padded_len);
    dst = &g_tx_buf[g_tx_len + 2u];
    byte_zero(dst, padded_len);
    if (pwd_len > 0u && pwd_ptr != 0u) {
        byte_copy(dst, (const uint8_t *)(uintptr_t)pwd_ptr, pwd_len);
    }

    blocks = padded_len / 16u;
    for (b = 0; b < blocks; b++) {
        md5_init(&g_md5_ctx);
        if (secret_len > 0u) {
            md5_update(&g_md5_ctx, secret, secret_len);
        }
        if (b == 0u) {
            md5_update(&g_md5_ctx, &g_tx_buf[4], RADIUS_MAX_AUTHENTICATOR);
        } else {
            md5_update(&g_md5_ctx, dst - 16u, 16u);
        }
        md5_final(g_tmp_digest, &g_md5_ctx);
        for (i = 0; i < 16u; i++) {
            dst[i] ^= g_tmp_digest[i];
        }
        dst += 16u;
    }

    g_tx_len += RADIUS_ATTR_HDR_LEN + padded_len;
    write_be16(&g_tx_buf[2], g_tx_len);
    return g_tx_len;
}

/* Accounting request authenticator: MD5(packet with zeroed auth || secret) (radclnt.c) */
WASM_EXPORT uint32_t pppauth_pkt_finalize_acct(uint32_t secret_ptr, uint32_t secret_len) {
    if (g_tx_len < RADIUS_HEADER_LEN) {
        g_last_ext_error = ERR_INVALID_PACKET;
        return 0u;
    }
    byte_zero(&g_tx_buf[4], RADIUS_MAX_AUTHENTICATOR);
    write_be16(&g_tx_buf[2], g_tx_len);
    md5_init(&g_md5_ctx);
    md5_update(&g_md5_ctx, g_tx_buf, g_tx_len);
    if (secret_len > 0u) {
        md5_update(&g_md5_ctx, (const uint8_t *)(uintptr_t)secret_ptr, secret_len);
    }
    md5_final(&g_tx_buf[4], &g_md5_ctx);
    return g_tx_len;
}

/* Append 18-byte raatSignature (80) and sign packet with HMAC-MD5 (radclnt.c) */
WASM_EXPORT uint32_t pppauth_pkt_add_and_sign_sig(uint32_t secret_ptr, uint32_t secret_len) {
    uint32_t sig_offset = g_tx_len;
    if (g_tx_len + RADIUS_SIGNATURE_ATTR_LEN > RADIUS_MAX_BUFFER_SIZE) {
        g_last_ext_error = ERR_BUFFER_OVERFLOW;
        return 0u;
    }
    g_tx_buf[sig_offset] = (uint8_t)RAAT_SIGNATURE;
    g_tx_buf[sig_offset + 1u] = (uint8_t)RADIUS_SIGNATURE_ATTR_LEN;
    byte_zero(&g_tx_buf[sig_offset + 2u], 16u);
    g_tx_len += RADIUS_SIGNATURE_ATTR_LEN;
    write_be16(&g_tx_buf[2], g_tx_len);

    hmac_md5_init((const uint8_t *)(uintptr_t)secret_ptr, secret_len);
    hmac_md5_update(g_tx_buf, g_tx_len);
    hmac_md5_final(&g_tx_buf[sig_offset + 2u]);
    return g_tx_len;
}

/* ---- VerifyPacketIntegrity (radclnt.c lines 997-1208) ---- */
WASM_EXPORT uint32_t pppauth_verify_packet(uint32_t rx_len, uint32_t expected_id,
                               uint32_t req_auth_ptr,
                               uint32_t secret_ptr, uint32_t secret_len) {
    uint32_t pkt_len;
    uint32_t rem;
    uint32_t off;
    uint32_t code;
    uint32_t attr_count = 0u;

    g_last_ext_error = ERR_NO_ERROR;
    g_last_attr_count = 0u;

    if (rx_len < RADIUS_HEADER_LEN || rx_len > RADIUS_MAX_BUFFER_SIZE) {
        g_last_ext_error = ERR_INVALID_LEN_OR_ID;
        return g_last_ext_error;
    }
    pkt_len = read_be16(&g_rx_buf[2]);
    if (pkt_len != rx_len || g_rx_buf[1] != (uint8_t)(expected_id & 0xffu)) {
        g_last_ext_error = ERR_INVALID_LEN_OR_ID;
        return g_last_ext_error;
    }

    rem = pkt_len - RADIUS_HEADER_LEN;
    off = RADIUS_HEADER_LEN;

    while (rem > 1u) {
        uint32_t a_type = g_rx_buf[off];
        uint32_t a_len = g_rx_buf[off + 1u];
        attr_count++;

        if (a_len < 2u || a_len > rem) {
            g_last_ext_error = ERR_INVALID_ATTR_LEN;
            return g_last_ext_error;
        }

        /* Microsoft VSA (vendor 311) sub-attribute validation */
        if (a_type == RAAT_VENDOR_SPECIFIC && a_len > 6u &&
            read_be32(&g_rx_buf[off + 2u]) == RADIUS_VENDOR_MICROSOFT) {
            uint32_t v_off = off + 6u;
            uint32_t v_rem = a_len - 6u;
            attr_count--;
            while (v_rem > 1u) {
                uint32_t sub_len = g_rx_buf[v_off + 1u];
                attr_count++;
                if (sub_len < 2u || sub_len > v_rem) {
                    g_last_ext_error = ERR_INVALID_ATTR_LEN;
                    return g_last_ext_error;
                }
                v_rem -= sub_len;
                v_off += sub_len;
            }
            if (v_rem != 0u) {
                g_last_ext_error = ERR_INVALID_ATTR_LEN;
                return g_last_ext_error;
            }
        }

        rem -= a_len;
        off += a_len;
    }

    if (rem != 0u) {
        g_last_ext_error = ERR_INVALID_PACKET;
        return g_last_ext_error;
    }

    g_last_attr_count = attr_count;
    code = g_rx_buf[0];

    switch (code) {
    case PT_ACCESS_REJECT:
    case PT_ACCESS_ACCEPT:
    case PT_ACCESS_CHALLENGE:
    case PT_ACCOUNTING_RESPONSE:
        md5_init(&g_md5_ctx);
        md5_update(&g_md5_ctx, g_rx_buf, 4u);
        md5_update(&g_md5_ctx, (const uint8_t *)(uintptr_t)req_auth_ptr, RADIUS_MAX_AUTHENTICATOR);
        if (pkt_len > RADIUS_HEADER_LEN) {
            md5_update(&g_md5_ctx, &g_rx_buf[RADIUS_HEADER_LEN], pkt_len - RADIUS_HEADER_LEN);
        }
        if (secret_len > 0u) {
            md5_update(&g_md5_ctx, (const uint8_t *)(uintptr_t)secret_ptr, secret_len);
        }
        md5_final(g_tmp_digest, &g_md5_ctx);
        if (!byte_equal(g_tmp_digest, &g_rx_buf[4], RADIUS_MAX_AUTHENTICATOR)) {
            g_last_ext_error = ERR_AUTHENTICATOR_MISMATCH;
            if (code == PT_ACCOUNTING_RESPONSE) {
                g_ctr_acct_bad++;
            } else {
                g_ctr_auth_bad++;
            }
            return g_last_ext_error;
        }
        return ERR_NO_ERROR;

    default:
        g_last_ext_error = ERR_INVALID_PACKET;
        return g_last_ext_error;
    }
}

/* Signature verification for raatSignature (80) (packconv.c lines 482-538) */
WASM_EXPORT uint32_t pppauth_verify_signature(uint32_t rx_len, uint32_t req_auth_ptr,
                                  uint32_t secret_ptr, uint32_t secret_len) {
    uint32_t off = RADIUS_HEADER_LEN;
    uint32_t rem;
    uint32_t sig_off = 0u;
    uint32_t ok;

    if (rx_len < RADIUS_HEADER_LEN || rx_len > RADIUS_MAX_BUFFER_SIZE) {
        g_last_ext_error = ERR_INVALID_PACKET;
        return g_last_ext_error;
    }
    rem = rx_len - RADIUS_HEADER_LEN;
    while (rem >= 2u) {
        uint32_t a_type = g_rx_buf[off];
        uint32_t a_len = g_rx_buf[off + 1u];
        if (a_len < 2u || a_len > rem) {
            g_last_ext_error = ERR_INVALID_ATTR_LEN;
            return g_last_ext_error;
        }
        if (a_type == RAAT_SIGNATURE) {
            if (a_len != RADIUS_SIGNATURE_ATTR_LEN) {
                g_last_ext_error = ERR_INVALID_SIG_LEN;
                return g_last_ext_error;
            }
            sig_off = off;
            break;
        }
        off += a_len;
        rem -= a_len;
    }
    if (sig_off == 0u) {
        g_last_ext_error = ERR_NO_SIGNATURE;
        return g_last_ext_error;
    }

    byte_copy(g_tmp_digest, &g_rx_buf[sig_off + 2u], 16u);
    byte_copy(g_tmp_cipher, &g_rx_buf[4], 16u);

    byte_zero(&g_rx_buf[sig_off + 2u], 16u);
    byte_copy(&g_rx_buf[4], (const uint8_t *)(uintptr_t)req_auth_ptr, 16u);

    hmac_md5_init((const uint8_t *)(uintptr_t)secret_ptr, secret_len);
    hmac_md5_update(g_rx_buf, rx_len);
    hmac_md5_final(g_tmp_digest2);

    /* Restore original packet bytes */
    byte_copy(&g_rx_buf[sig_off + 2u], g_tmp_digest, 16u);
    byte_copy(&g_rx_buf[4], g_tmp_cipher, 16u);

    ok = byte_equal(g_tmp_digest, g_tmp_digest2, 16u);
    if (!ok) {
        g_last_ext_error = ERR_INVALID_SIGNATURE;
        return g_last_ext_error;
    }
    g_last_ext_error = ERR_NO_ERROR;
    return ERR_NO_ERROR;
}

/* Read attribute metadata at index from g_rx_buf into out[4] = {type, val_off, val_len, class} */
WASM_EXPORT uint32_t pppauth_rx_get_attr(uint32_t rx_len, uint32_t index, uint32_t out_meta_ptr) {
    uint32_t off = RADIUS_HEADER_LEN;
    uint32_t rem;
    uint32_t cur = 0u;
    uint32_t *out = (uint32_t *)(uintptr_t)out_meta_ptr;

    if (rx_len < RADIUS_HEADER_LEN || rx_len > RADIUS_MAX_BUFFER_SIZE) {
        return 0u;
    }
    rem = rx_len - RADIUS_HEADER_LEN;
    while (rem >= 2u) {
        uint32_t a_type = g_rx_buf[off];
        uint32_t a_len = g_rx_buf[off + 1u];
        if (a_len < 2u || a_len > rem) {
            return 0u;
        }
        if (cur == index) {
            out[0] = a_type;
            out[1] = off + 2u;
            out[2] = a_len - 2u;
            out[3] = pppauth_classify_attr(a_type);
            return 1u;
        }
        cur++;
        off += a_len;
        rem -= a_len;
    }
    return 0u;
}

/* ---- DecryptMPPEKeys (packconv.c lines 923-982) ---- */
WASM_EXPORT uint32_t pppauth_decrypt_mppe_keys(uint32_t secret_ptr, uint32_t secret_len,
                                   uint32_t req_auth_ptr, uint32_t keys32_ptr) {
    uint8_t *pb = (uint8_t *)(uintptr_t)keys32_ptr;
    const uint8_t *secret = (const uint8_t *)(uintptr_t)secret_ptr;
    const uint8_t *req_auth = (const uint8_t *)(uintptr_t)req_auth_ptr;
    uint32_t b, i;

    byte_copy(g_tmp_cipher, pb, 16u);
    for (b = 0; b < 2u; b++) {
        md5_init(&g_md5_ctx);
        if (secret_len > 0u) {
            md5_update(&g_md5_ctx, secret, secret_len);
        }
        if (b == 0u) {
            md5_update(&g_md5_ctx, req_auth, 16u);
        } else {
            md5_update(&g_md5_ctx, g_tmp_cipher, 16u);
        }
        md5_final(g_tmp_digest, &g_md5_ctx);
        for (i = 0; i < 16u; i++) {
            pb[i] ^= g_tmp_digest[i];
        }
        pb += 16u;
    }
    return ERR_NO_ERROR;
}

/* ---- DecryptMPPESendRecvKeys (packconv.c lines 984-1049) ---- */
WASM_EXPORT uint32_t pppauth_decrypt_mppe_send_recv_keys(uint32_t secret_ptr, uint32_t secret_len,
                                             uint32_t req_auth_ptr, uint32_t keys_ptr,
                                             uint32_t keys_len) {
    uint8_t *salt = (uint8_t *)(uintptr_t)keys_ptr;
    uint8_t *pb = salt + 2u;
    const uint8_t *secret = (const uint8_t *)(uintptr_t)secret_ptr;
    const uint8_t *req_auth = (const uint8_t *)(uintptr_t)req_auth_ptr;
    uint32_t blocks, b, i;

    if (keys_len <= 2u || ((keys_len - 2u) % 16u) != 0u) {
        return ERR_INVALID_PARAM;
    }
    blocks = (keys_len - 2u) / 16u;

    for (b = 0; b < blocks; b++) {
        md5_init(&g_md5_ctx);
        if (secret_len > 0u) {
            md5_update(&g_md5_ctx, secret, secret_len);
        }
        if (b == 0u) {
            md5_update(&g_md5_ctx, req_auth, 16u);
            md5_update(&g_md5_ctx, salt, 2u);
        } else {
            md5_update(&g_md5_ctx, g_tmp_cipher, 16u);
        }
        md5_final(g_tmp_digest, &g_md5_ctx);
        byte_copy(g_tmp_cipher, pb, 16u);
        for (i = 0; i < 16u; i++) {
            pb[i] ^= g_tmp_digest[i];
        }
        pb += 16u;
    }
    return ERR_NO_ERROR;
}

/* ---- Server failover & scoring table (radsrvrs.c) ---- */
static server_slot_t *get_server_table(uint32_t is_auth, uint32_t **out_count) {
    if (is_auth) {
        *out_count = &g_auth_count;
        return g_auth_servers;
    }
    *out_count = &g_acct_count;
    return g_acct_servers;
}

WASM_EXPORT void pppauth_server_reset(uint32_t is_auth) {
    uint32_t *cnt;
    server_slot_t *tbl = get_server_table(is_auth, &cnt);
    byte_zero((uint8_t *)tbl, (uint32_t)(sizeof(server_slot_t) * MAX_SERVERS));
    *cnt = 0u;
}

WASM_EXPORT uint32_t pppauth_server_add(uint32_t is_auth, uint32_t ip_be, uint32_t port,
                            uint32_t timeout_sec, uint32_t score, uint32_t send_sig) {
    uint32_t *cnt;
    server_slot_t *tbl = get_server_table(is_auth, &cnt);
    uint32_t idx;

    if (*cnt >= MAX_SERVERS) {
        return 0xffffffffu;
    }
    idx = *cnt;
    tbl[idx].active = 1u;
    tbl[idx].ip_be = ip_be;
    tbl[idx].port = port ? port : (is_auth ? RADIUS_DEF_AUTH_PORT : RADIUS_DEF_ACCT_PORT);
    tbl[idx].timeout_sec = timeout_sec ? timeout_sec : RADIUS_DEF_TIMEOUT;
    tbl[idx].score = score <= RADIUS_MAX_SCORE ? score : RADIUS_MAX_SCORE;
    tbl[idx].send_signature = send_sig ? 1u : 0u;
    tbl[idx].packet_id = 0u;
    tbl[idx].identifier = 0u;
    (*cnt)++;
    return idx;
}

/* ChooseRadiusServer (radsrvrs.c lines 697-796) */
WASM_EXPORT uint32_t pppauth_server_choose(uint32_t is_auth, uint32_t packet_id) {
    uint32_t *cnt;
    server_slot_t *tbl = get_server_table(is_auth, &cnt);
    uint32_t i;
    uint32_t best = 0u;

    if (*cnt == 0u) {
        return 0xffffffffu;
    }
    for (i = 1u; i < *cnt; i++) {
        if (tbl[i].active && tbl[best].score < tbl[i].score) {
            best = i;
        }
    }
    if (!is_auth || tbl[best].packet_id != packet_id) {
        tbl[best].identifier = (uint8_t)(tbl[best].identifier + 1u);
    }
    tbl[best].packet_id = packet_id;
    return best;
}

/* ValidateRadiusServer (radsrvrs.c lines 870-914) */
WASM_EXPORT void pppauth_server_validate(uint32_t is_auth, uint32_t slot, uint32_t responding) {
    uint32_t *cnt;
    server_slot_t *tbl = get_server_table(is_auth, &cnt);
    if (slot >= *cnt || !tbl[slot].active) {
        return;
    }
    if (responding) {
        uint32_t s = tbl[slot].score + RADIUS_INC_SCORE;
        tbl[slot].score = s > RADIUS_MAX_SCORE ? RADIUS_MAX_SCORE : s;
    } else {
        tbl[slot].score = tbl[slot].score > RADIUS_DEC_SCORE
                              ? (tbl[slot].score - RADIUS_DEC_SCORE)
                              : RADIUS_MIN_SCORE;
    }
}

WASM_EXPORT uint32_t pppauth_server_get_score(uint32_t is_auth, uint32_t slot) {
    uint32_t *cnt;
    server_slot_t *tbl = get_server_table(is_auth, &cnt);
    if (slot >= *cnt || !tbl[slot].active) {
        return 0u;
    }
    return tbl[slot].score;
}

WASM_EXPORT uint32_t pppauth_server_get_ident(uint32_t is_auth, uint32_t slot) {
    uint32_t *cnt;
    server_slot_t *tbl = get_server_table(is_auth, &cnt);
    if (slot >= *cnt || !tbl[slot].active) {
        return 0u;
    }
    return (uint32_t)tbl[slot].identifier;
}

WASM_EXPORT uint32_t pppauth_server_count(uint32_t is_auth) {
    uint32_t *cnt;
    (void)get_server_table(is_auth, &cnt);
    return *cnt;
}

/* ---- Perfmon counters (perfmon.h / radclnt.c) ---- */
WASM_EXPORT void pppauth_stats_reset(void) {
    g_ctr_auth_sent = 0u;
    g_ctr_auth_failed = 0u;
    g_ctr_auth_ok = 0u;
    g_ctr_auth_timeout = 0u;
    g_ctr_acct_sent = 0u;
    g_ctr_acct_bad = 0u;
    g_ctr_acct_ok = 0u;
    g_ctr_acct_timeout = 0u;
    g_ctr_auth_bad = 0u;
}

static uint32_t *counter_ptr(uint32_t counter_id) {
    switch (counter_id) {
    case CTR_AUTH_REQ_SENT:      return &g_ctr_auth_sent;
    case CTR_AUTH_REQ_FAILED:    return &g_ctr_auth_failed;
    case CTR_AUTH_REQ_SUCCEEDED: return &g_ctr_auth_ok;
    case CTR_AUTH_REQ_TIMEOUT:   return &g_ctr_auth_timeout;
    case CTR_ACCT_REQ_SENT:      return &g_ctr_acct_sent;
    case CTR_ACCT_BAD_PACK:      return &g_ctr_acct_bad;
    case CTR_ACCT_REQ_SUCCEEDED: return &g_ctr_acct_ok;
    case CTR_ACCT_REQ_TIMEOUT:   return &g_ctr_acct_timeout;
    case CTR_AUTH_BAD_PACK:      return &g_ctr_auth_bad;
    default:                     return (uint32_t *)0;
    }
}

WASM_EXPORT uint32_t pppauth_stats_get(uint32_t counter_id) {
    uint32_t *p = counter_ptr(counter_id);
    return p ? *p : 0u;
}

WASM_EXPORT uint32_t pppauth_stats_inc(uint32_t counter_id) {
    uint32_t *p = counter_ptr(counter_id);
    if (!p) {
        return 0u;
    }
    (*p)++;
    return *p;
}
