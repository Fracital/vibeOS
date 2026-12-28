/*
 * rassfm.c - Windows XP SP1 RAS Subauthentication / Security Filter Module
 * Freestanding C->WASM port of real NT 5.1 RASSFM constants, MD5-CHAP
 * digest/verification, account restriction validation, cleartext policy
 * evaluation, and UserParameters -> DS attribute delta rules.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/inc/rasfmsub.h
 *     - RAS_SUBAUTH_PROTO_ARAP (1), RAS_SUBAUTH_PROTO_MD5CHAP (2),
 *       RAS_SUBAUTH_PROTO_MD5CHAP_EX (3), RAS_SUBAUTH_PROTO_UNKNOWN (99)
 *   net/rras/ras/rassfm/rassfm.h, rassfm.c
 *     - EMPTY_OWF_PASSWORD (16 bytes)
 *     - Msv1_0SubAuthenticationRoutineEx protocol dispatch
 *   net/rras/ras/rassfm/subauth.h, subauth.c
 *     - ProcessMD5ChapAuthentication: MD5(ChallengeId || AnsiPwd || Challenge)
 *     - Msv1_0SubAuthenticationRoutine account & password expiry checks
 *   net/rras/ras/rassfm/md5port.h, md5port.c
 *     - IsCleartextEnabled (native mode, USER_ENCRYPTED_TEXT_PASSWORD_ALLOWED,
 *       DOMAIN_PASSWORD_STORE_CLEARTEXT)
 *   net/rras/ras/rassfm/cleartxt.h, cleartxt.c
 *     - PRIVATE_KEY_LENGTH (256), USER_KEY_LENGTH (16), FIXED_KEY (63 bytes)
 *   net/rras/ras/rassfm/usrparms.c
 *     - UP_F_Dialin (0x1), UP_F_Callback (0x2), UP_F_Upgrade (0x4)
 *     - SDO_FRAMED (2), SDO_FRAMED_CALLBACK (4)
 *     - UpGenerateDsAttribs / UserParmsConvert delta flag rules
 *   public/sdk/inc/rassapi.h, public/sdk/inc/mprapi.h
 *     - RASPRIV_NoCallback (0x01), RASPRIV_AdminSetCallback (0x02),
 *       RASPRIV_CallerSetCallback (0x04), RASPRIV_DialinPrivilege (0x08)
 *   public/sdk/inc/subauth.h, public/sdk/inc/ntsam.h, public/sdk/inc/ntstatus.h
 *     - USER_ACCOUNT_DISABLED, USER_NORMAL_ACCOUNT,
 *       USER_ENCRYPTED_TEXT_PASSWORD_ALLOWED, DOMAIN_PASSWORD_STORE_CLEARTEXT,
 *       SAM_USERPARMS_DURING_UPGRADE, NTSTATUS codes
 *
 * ABI rules:
 *   - Exported parameters use uint32_t to avoid wasm32 signext i8 issues.
 *   - Large buffers are static to respect the 64 KiB wasm32 stack limit.
 *   - No libc imports: custom byte loops and 32-bit arithmetic only (no __multi3).
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 RASSFM constants                                            */
/* ------------------------------------------------------------------ */

/* net/inc/rasfmsub.h: enum RAS_SUBAUTH_PROTO */
#define RAS_SUBAUTH_PROTO_ARAP               1u
#define RAS_SUBAUTH_PROTO_MD5CHAP            2u
#define RAS_SUBAUTH_PROTO_MD5CHAP_EX         3u
#define RAS_SUBAUTH_PROTO_UNKNOWN            99u

/* NetlogonInformation level (public/sdk/inc/subauth.h) */
#define NETLOGON_NETWORK_INFORMATION         2u

/* public/sdk/inc/rassapi.h, public/sdk/inc/mprapi.h */
#define RASPRIV_NoCallback                   0x01u
#define RASPRIV_AdminSetCallback             0x02u
#define RASPRIV_CallerSetCallback            0x04u
#define RASPRIV_DialinPrivilege              0x08u
#define RASPRIV_CallbackType \
    (RASPRIV_NoCallback | RASPRIV_AdminSetCallback | RASPRIV_CallerSetCallback)

/* net/rras/ras/rassfm/usrparms.c */
#define UP_F_Dialin                          0x01u
#define UP_F_Callback                        0x02u
#define UP_F_Upgrade                         0x04u

#define SDO_FRAMED                           2u
#define SDO_FRAMED_CALLBACK                  4u

/* Callback attribute target codes returned by rassfm_usrparms_callback_target */
#define UP_CB_TARGET_SAVED                   0u /* msRASSavedCallbackNumber */
#define UP_CB_TARGET_COMMIT                  1u /* msRADIUSCallbackNumber */

/* public/sdk/inc/subauth.h, public/sdk/inc/ntsam.h */
#define USER_ACCOUNT_DISABLED                0x00000001u
#define USER_NORMAL_ACCOUNT                  0x00000010u
#define USER_ENCRYPTED_TEXT_PASSWORD_ALLOWED 0x00000800u
#define DOMAIN_PASSWORD_STORE_CLEARTEXT      0x00000010u
#define SAM_USERPARMS_DURING_UPGRADE         0x00000001u

/* net/rras/ras/rassfm/cleartxt.c */
#define PRIVATE_KEY_LENGTH                   256u
#define USER_KEY_LENGTH                      16u
#define FIXED_KEY_LENGTH                     63u

/* public/sdk/inc/ntstatus.h / subauth.h */
#define STATUS_SUCCESS                       0x00000000u
#define STATUS_INVALID_INFO_CLASS            0xC0000003u
#define STATUS_INVALID_PARAMETER             0xC000000Du
#define STATUS_WRONG_PASSWORD                0xC000006Au
#define STATUS_LOGON_FAILURE                 0xC000006Du
#define STATUS_PASSWORD_EXPIRED              0xC0000071u
#define STATUS_ACCOUNT_DISABLED              0xC0000072u
#define STATUS_NONE_MAPPED                   0xC0000073u
#define STATUS_ACCOUNT_EXPIRED               0xC0000193u
#define STATUS_PASSWORD_MUST_CHANGE          0xC0000224u
#define STATUS_DS_NO_ATTRIBUTE_OR_VALUE      0xC00002A1u

/* Static scratch/IO sizes */
#define RASSFM_IO_BUF_SIZE                   1024u
#define RASSFM_MAX_PHONE_LEN                 48u
#define RASSFM_MD5_DIGEST_LEN                16u
#define RASSFM_MD5_BLOCK_LEN                 64u
#define RASSFM_MD5CHAP_HEADER_SIZE           33u /* 1 id + 16 chal + 16 resp */
#define RASSFM_MD5CHAP_EX_MIN_HEADER_SIZE    18u /* 1 id + 16 resp + >=1 chal */

/* Stat IDs */
#define RASSFM_STAT_MD5_DIGESTS              0u
#define RASSFM_STAT_CHAP_VERIFIED            1u
#define RASSFM_STAT_CHAP_FAILED              2u
#define RASSFM_STAT_ACCOUNT_OK               3u
#define RASSFM_STAT_ACCOUNT_DENIED           4u
#define RASSFM_STAT_CLEARTXT_ALLOWED         5u
#define RASSFM_STAT_CLEARTXT_DENIED          6u
#define RASSFM_STAT_UP_CONVERTS              7u
#define RASSFM_STAT_COUNT                    8u

/* ------------------------------------------------------------------ */
/* Real NT 5.1 static constant tables                                 */
/* ------------------------------------------------------------------ */

/* net/rras/ras/rassfm/rassfm.c: EMPTY_OWF_PASSWORD */
static const uint8_t g_empty_owf_password[16] = {
    0x31u, 0xD6u, 0xCFu, 0xE0u, 0xD1u, 0x6Au, 0xE9u, 0x31u,
    0xB7u, 0x3Cu, 0x59u, 0xD7u, 0xE0u, 0xC0u, 0x89u, 0xC0u
};

/* net/rras/ras/rassfm/cleartxt.c: FIXED_KEY */
static const uint8_t g_fixed_key[FIXED_KEY_LENGTH] = {
    0x05u, 0x56u, 0xF6u, 0x07u, 0xC6u, 0x56u, 0x02u, 0x94u, 0x02u,
    0xC6u, 0xF6u, 0x67u, 0x56u, 0x02u, 0xC6u, 0x96u, 0xB6u, 0x56u,
    0x02u, 0x34u, 0x86u, 0x16u, 0xE6u, 0x46u, 0x27u, 0x16u, 0xC2u,
    0x02u, 0x14u, 0x46u, 0x96u, 0x47u, 0x96u, 0xC2u, 0x02u, 0x74u,
    0x27u, 0x56u, 0x47u, 0x16u, 0x02u, 0x16u, 0x27u, 0x56u, 0x02u,
    0x47u, 0x86u, 0x56u, 0x02u, 0x07u, 0x56u, 0xF6u, 0x07u, 0xC6u,
    0x56u, 0x02u, 0x94u, 0x02u, 0x47u, 0x27u, 0x57u, 0x37u, 0x47u
};

/* RFC 1321 MD5 sine table (floor(2^32 * abs(sin(i + 1)))) */
static const uint32_t g_md5_k[64] = {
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

static const uint8_t g_md5_s[64] = {
    7u, 12u, 17u, 22u,  7u, 12u, 17u, 22u,  7u, 12u, 17u, 22u,  7u, 12u, 17u, 22u,
    5u,  9u, 14u, 20u,  5u,  9u, 14u, 20u,  5u,  9u, 14u, 20u,  5u,  9u, 14u, 20u,
    4u, 11u, 16u, 23u,  4u, 11u, 16u, 23u,  4u, 11u, 16u, 23u,  4u, 11u, 16u, 23u,
    6u, 10u, 15u, 21u,  6u, 10u, 15u, 21u,  6u, 10u, 15u, 21u,  6u, 10u, 15u, 21u
};

/* ------------------------------------------------------------------ */
/* Module static state (kept off the 64 KiB wasm stack)               */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t state[4];
    uint32_t count_lo; /* bit count low 32 bits */
    uint32_t count_hi; /* bit count high 32 bits */
    uint8_t  buffer[RASSFM_MD5_BLOCK_LEN];
    uint8_t  digest[RASSFM_MD5_DIGEST_LEN];
} RassfmMd5Ctx;

typedef struct {
    uint32_t bf_privilege;
    uint32_t phone_len;
    uint8_t  phone[RASSFM_MAX_PHONE_LEN];
} RassfmRasUser0;

static RassfmMd5Ctx   g_md5_ctx;
static RassfmRasUser0 g_orig_user;
static RassfmRasUser0 g_new_user;
static uint8_t        g_io_buf[RASSFM_IO_BUF_SIZE];
static uint8_t        g_digest_out[RASSFM_MD5_DIGEST_LEN];
static uint32_t       g_stats[RASSFM_STAT_COUNT];
static uint32_t       g_native_mode;
static uint32_t       g_cleartext_initialized;

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (no libc memcpy/memset)                  */
/* ------------------------------------------------------------------ */

static void sf_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static void sf_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = src[i];
    }
}

static uint32_t sf_eq(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t diff = 0u;
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        diff |= (uint32_t)(a[i] ^ b[i]);
    }
    return diff == 0u ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* RFC 1321 MD5 (used by subauth.c ProcessMD5ChapAuthentication)      */
/* ------------------------------------------------------------------ */

static uint32_t md5_rotl(uint32_t x, uint32_t n) {
    return (x << n) | (x >> (32u - n));
}

static uint32_t md5_read_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void md5_write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void md5_transform(RassfmMd5Ctx *ctx, const uint8_t block[64]) {
    uint32_t m[16];
    uint32_t a, b, c, d, f, g, temp, i;

    for (i = 0u; i < 16u; ++i) {
        m[i] = md5_read_le32(block + (i << 2));
    }

    a = ctx->state[0];
    b = ctx->state[1];
    c = ctx->state[2];
    d = ctx->state[3];

    for (i = 0u; i < 64u; ++i) {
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
        temp = d;
        d = c;
        c = b;
        b = b + md5_rotl(a + f + g_md5_k[i] + m[g], (uint32_t)g_md5_s[i]);
        a = temp;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
}

static void md5_init(RassfmMd5Ctx *ctx) {
    ctx->state[0] = 0x67452301u;
    ctx->state[1] = 0xEFCDAB89u;
    ctx->state[2] = 0x98BADCFEu;
    ctx->state[3] = 0x10325476u;
    ctx->count_lo = 0u;
    ctx->count_hi = 0u;
    sf_zero(ctx->buffer, RASSFM_MD5_BLOCK_LEN);
    sf_zero(ctx->digest, RASSFM_MD5_DIGEST_LEN);
}

static void md5_update(RassfmMd5Ctx *ctx, const uint8_t *data, uint32_t len) {
    uint32_t idx = (ctx->count_lo >> 3) & 0x3Fu;
    uint32_t bits_lo = len << 3;
    uint32_t bits_hi = len >> 29;
    uint32_t part_len;
    uint32_t i;

    ctx->count_lo += bits_lo;
    if (ctx->count_lo < bits_lo) {
        ctx->count_hi += 1u;
    }
    ctx->count_hi += bits_hi;

    part_len = 64u - idx;
    i = 0u;
    if (len >= part_len) {
        sf_copy(ctx->buffer + idx, data, part_len);
        md5_transform(ctx, ctx->buffer);
        for (i = part_len; i + 63u < len; i += 64u) {
            md5_transform(ctx, data + i);
        }
        idx = 0u;
    }
    if (len > i) {
        sf_copy(ctx->buffer + idx, data + i, len - i);
    }
}

static void md5_final(RassfmMd5Ctx *ctx) {
    uint8_t bits[8];
    uint32_t idx;
    uint32_t pad_len;
    uint8_t pad[64];
    uint32_t i;

    md5_write_le32(bits, ctx->count_lo);
    md5_write_le32(bits + 4, ctx->count_hi);

    idx = (ctx->count_lo >> 3) & 0x3Fu;
    pad_len = (idx < 56u) ? (56u - idx) : (120u - idx);
    pad[0] = 0x80u;
    for (i = 1u; i < pad_len; ++i) {
        pad[i] = 0u;
    }

    md5_update(ctx, pad, pad_len);
    md5_update(ctx, bits, 8u);

    for (i = 0u; i < 4u; ++i) {
        md5_write_le32(ctx->digest + (i << 2), ctx->state[i]);
    }
    sf_copy(g_digest_out, ctx->digest, RASSFM_MD5_DIGEST_LEN);
    g_stats[RASSFM_STAT_MD5_DIGESTS] += 1u;
}

/* ------------------------------------------------------------------ */
/* Exported lifecycle and buffer accessors                            */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rassfm_reset(void) {
    uint32_t i;
    sf_zero((uint8_t *)&g_md5_ctx, (uint32_t)sizeof(g_md5_ctx));
    sf_zero((uint8_t *)&g_orig_user, (uint32_t)sizeof(g_orig_user));
    sf_zero((uint8_t *)&g_new_user, (uint32_t)sizeof(g_new_user));
    sf_zero(g_io_buf, RASSFM_IO_BUF_SIZE);
    sf_zero(g_digest_out, RASSFM_MD5_DIGEST_LEN);
    for (i = 0u; i < RASSFM_STAT_COUNT; ++i) {
        g_stats[i] = 0u;
    }
    g_orig_user.bf_privilege = RASPRIV_NoCallback;
    g_new_user.bf_privilege = RASPRIV_NoCallback;
    g_native_mode = 0u;
    g_cleartext_initialized = 0u;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t rassfm_get_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_io_buf;
}

WASM_EXPORT uint32_t rassfm_get_buf_size(void) {
    return RASSFM_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t rassfm_get_digest_ptr(void) {
    return (uint32_t)(unsigned long)g_digest_out;
}

WASM_EXPORT uint32_t rassfm_get_stat(uint32_t stat_id) {
    if (stat_id >= RASSFM_STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}

WASM_EXPORT uint32_t rassfm_get_empty_owf_byte(uint32_t index) {
    if (index >= 16u) {
        return 0u;
    }
    return (uint32_t)g_empty_owf_password[index];
}

WASM_EXPORT uint32_t rassfm_get_fixed_key_byte(uint32_t index) {
    if (index >= FIXED_KEY_LENGTH) {
        return 0u;
    }
    return (uint32_t)g_fixed_key[index];
}

/* ------------------------------------------------------------------ */
/* MD5 and MD5-CHAP subauthentication (subauth.c)                     */
/* ------------------------------------------------------------------ */

/* Hash first `len` bytes of g_io_buf into g_digest_out. */
WASM_EXPORT uint32_t rassfm_md5_hash_buf(uint32_t len) {
    if (len > RASSFM_IO_BUF_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    md5_init(&g_md5_ctx);
    md5_update(&g_md5_ctx, g_io_buf, len);
    md5_final(&g_md5_ctx);
    return STATUS_SUCCESS;
}

/*
 * Compute MD5-CHAP response per net/rras/ras/rassfm/subauth.c:
 *   MD5(ChallengeId || AnsiPassword || Challenge)
 * Layout in g_io_buf:
 *   [0 .. pwd_len-1]               = ANSI password
 *   [pwd_len .. pwd_len+chal_len-1]= challenge bytes
 */
WASM_EXPORT uint32_t rassfm_md5chap_compute(
    uint32_t challenge_id,
    uint32_t pwd_len,
    uint32_t chal_len
) {
    uint8_t id_byte;
    if (pwd_len > RASSFM_IO_BUF_SIZE || chal_len > RASSFM_IO_BUF_SIZE - pwd_len) {
        return STATUS_INVALID_PARAMETER;
    }
    id_byte = (uint8_t)(challenge_id & 0xFFu);
    md5_init(&g_md5_ctx);
    md5_update(&g_md5_ctx, &id_byte, 1u);
    md5_update(&g_md5_ctx, g_io_buf, pwd_len);
    md5_update(&g_md5_ctx, g_io_buf + pwd_len, chal_len);
    md5_final(&g_md5_ctx);
    return STATUS_SUCCESS;
}

/*
 * Verify MD5-CHAP response per net/rras/ras/rassfm/subauth.c.
 * Layout in g_io_buf:
 *   [0 .. pwd_len-1]                         = ANSI password
 *   [pwd_len .. pwd_len+chal_len-1]          = challenge bytes
 *   [pwd_len+chal_len .. pwd_len+chal_len+15]= expected 16-byte response
 */
WASM_EXPORT uint32_t rassfm_md5chap_verify(
    uint32_t challenge_id,
    uint32_t pwd_len,
    uint32_t chal_len
) {
    uint32_t resp_off;
    uint32_t status;
    if (pwd_len > RASSFM_IO_BUF_SIZE ||
        chal_len > RASSFM_IO_BUF_SIZE - pwd_len ||
        RASSFM_MD5_DIGEST_LEN > RASSFM_IO_BUF_SIZE - pwd_len - chal_len) {
        return STATUS_INVALID_PARAMETER;
    }
    status = rassfm_md5chap_compute(challenge_id, pwd_len, chal_len);
    if (status != STATUS_SUCCESS) {
        return status;
    }
    resp_off = pwd_len + chal_len;
    if (sf_eq(g_digest_out, g_io_buf + resp_off, RASSFM_MD5_DIGEST_LEN)) {
        g_stats[RASSFM_STAT_CHAP_VERIFIED] += 1u;
        return STATUS_SUCCESS;
    }
    g_stats[RASSFM_STAT_CHAP_FAILED] += 1u;
    return STATUS_WRONG_PASSWORD;
}

/* ------------------------------------------------------------------ */
/* Protocol & subauth validation (rassfm.c, subauth.c)                */
/* ------------------------------------------------------------------ */

/*
 * Validate RAS_SUBAUTH_INFO protocol type and payload length.
 * Mirrors Msv1_0SubAuthenticationRoutine / Msv1_0SubAuthenticationRoutineEx.
 */
WASM_EXPORT uint32_t rassfm_subauth_validate_proto(
    uint32_t proto_type,
    uint32_t data_size
) {
    if (proto_type == RAS_SUBAUTH_PROTO_ARAP) {
        return (data_size > 0u) ? STATUS_SUCCESS : STATUS_INVALID_PARAMETER;
    }
    if (proto_type == RAS_SUBAUTH_PROTO_MD5CHAP) {
        return (data_size == RASSFM_MD5CHAP_HEADER_SIZE)
            ? STATUS_SUCCESS
            : STATUS_INVALID_PARAMETER;
    }
    if (proto_type == RAS_SUBAUTH_PROTO_MD5CHAP_EX) {
        return (data_size >= RASSFM_MD5CHAP_EX_MIN_HEADER_SIZE)
            ? STATUS_SUCCESS
            : STATUS_INVALID_PARAMETER;
    }
    return STATUS_INVALID_INFO_CLASS;
}

/*
 * Compare two unsigned 64-bit timestamps supplied as (hi, lo) pairs.
 * Returns 1 if a <= b, else 0. Avoids 64-bit ops.
 */
static uint32_t u64_le(uint32_t a_hi, uint32_t a_lo, uint32_t b_hi, uint32_t b_lo) {
    if (a_hi < b_hi) {
        return 1u;
    }
    if (a_hi > b_hi) {
        return 0u;
    }
    return (a_lo <= b_lo) ? 1u : 0u;
}

/*
 * Account control and expiry checks from subauth.c:
 * Msv1_0SubAuthenticationRoutine (lines 354-376).
 * All timestamps are passed as 32-bit unsigned (hi, lo) halves.
 */
WASM_EXPORT uint32_t rassfm_subauth_validate_account(
    uint32_t logon_level,
    uint32_t user_account_control,
    uint32_t logon_time_hi,
    uint32_t logon_time_lo,
    uint32_t acct_expires_hi,
    uint32_t acct_expires_lo,
    uint32_t pwd_must_change_hi,
    uint32_t pwd_must_change_lo,
    uint32_t pwd_last_set_nonzero
) {
    if (logon_level != NETLOGON_NETWORK_INFORMATION) {
        g_stats[RASSFM_STAT_ACCOUNT_DENIED] += 1u;
        return STATUS_INVALID_INFO_CLASS;
    }
    if (user_account_control & USER_ACCOUNT_DISABLED) {
        g_stats[RASSFM_STAT_ACCOUNT_DENIED] += 1u;
        return STATUS_ACCOUNT_DISABLED;
    }
    if ((acct_expires_hi != 0u || acct_expires_lo != 0u) &&
        u64_le(acct_expires_hi, acct_expires_lo, logon_time_hi, logon_time_lo)) {
        g_stats[RASSFM_STAT_ACCOUNT_DENIED] += 1u;
        return STATUS_ACCOUNT_EXPIRED;
    }
    if (u64_le(pwd_must_change_hi, pwd_must_change_lo, logon_time_hi, logon_time_lo)) {
        g_stats[RASSFM_STAT_ACCOUNT_DENIED] += 1u;
        return pwd_last_set_nonzero
            ? STATUS_PASSWORD_EXPIRED
            : STATUS_PASSWORD_MUST_CHANGE;
    }
    g_stats[RASSFM_STAT_ACCOUNT_OK] += 1u;
    return STATUS_SUCCESS;
}

/* ------------------------------------------------------------------ */
/* Cleartext policy (md5port.c, cleartxt.c)                           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rassfm_set_native_mode(uint32_t native_flag) {
    g_native_mode = native_flag ? 1u : 0u;
    g_cleartext_initialized = 1u;
    return STATUS_SUCCESS;
}

/*
 * Mirrors IsCleartextEnabled in net/rras/ras/rassfm/md5port.c.
 * Returns 1 if cleartext password should be stored in UserParameters, 0 if not.
 */
WASM_EXPORT uint32_t rassfm_is_cleartext_enabled(
    uint32_t user_account_control,
    uint32_t domain_pwd_properties
) {
    if (g_native_mode) {
        g_stats[RASSFM_STAT_CLEARTXT_DENIED] += 1u;
        return 0u;
    }
    if (user_account_control & USER_ENCRYPTED_TEXT_PASSWORD_ALLOWED) {
        g_stats[RASSFM_STAT_CLEARTXT_ALLOWED] += 1u;
        return 1u;
    }
    if (domain_pwd_properties & DOMAIN_PASSWORD_STORE_CLEARTEXT) {
        g_stats[RASSFM_STAT_CLEARTXT_ALLOWED] += 1u;
        return 1u;
    }
    g_stats[RASSFM_STAT_CLEARTXT_DENIED] += 1u;
    return 0u;
}

/*
 * Check whether a user account should be processed by PasswordChangeNotifyWorker
 * (subauth.c: ignores non-normal accounts).
 */
WASM_EXPORT uint32_t rassfm_pwd_change_eligible(uint32_t user_account_control) {
    return (user_account_control & USER_NORMAL_ACCOUNT) ? 1u : 0u;
}

/*
 * Check whether a user key length matches USER_KEY_LENGTH (16) from cleartxt.c.
 */
WASM_EXPORT uint32_t rassfm_cleartxt_check_key_len(uint32_t key_len) {
    return (key_len == USER_KEY_LENGTH) ? STATUS_SUCCESS : STATUS_INVALID_PARAMETER;
}

/* ------------------------------------------------------------------ */
/* UserParameters / RAS_USER_0 delta rules (usrparms.c)               */
/* ------------------------------------------------------------------ */

static void usr_set_record(RassfmRasUser0 *u, uint32_t bf_priv, uint32_t buf_off, uint32_t phone_len) {
    uint32_t n = phone_len;
    if (n > RASSFM_MAX_PHONE_LEN) {
        n = RASSFM_MAX_PHONE_LEN;
    }
    u->bf_privilege = bf_priv;
    u->phone_len = n;
    sf_zero(u->phone, RASSFM_MAX_PHONE_LEN);
    if (n > 0u && buf_off <= RASSFM_IO_BUF_SIZE && n <= RASSFM_IO_BUF_SIZE - buf_off) {
        sf_copy(u->phone, g_io_buf + buf_off, n);
    }
}

WASM_EXPORT uint32_t rassfm_usrparms_set_orig(uint32_t bf_priv, uint32_t phone_len) {
    if (phone_len > RASSFM_IO_BUF_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    usr_set_record(&g_orig_user, bf_priv, 0u, phone_len);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t rassfm_usrparms_set_new(uint32_t bf_priv, uint32_t phone_len) {
    if (phone_len > RASSFM_IO_BUF_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    usr_set_record(&g_new_user, bf_priv, 0u, phone_len);
    return STATUS_SUCCESS;
}

/*
 * Compute UP_F_* flags from g_orig_user and g_new_user per UserParmsConvert
 * and UpGenerateDsAttribs in net/rras/ras/rassfm/usrparms.c.
 */
WASM_EXPORT uint32_t rassfm_usrparms_compute_ds_flags(
    uint32_t sam_flags,
    uint32_t orig_was_null
) {
    uint32_t dw_flags = 0u;
    uint32_t orig_dialin;
    uint32_t new_dialin;
    uint32_t mask = RASPRIV_NoCallback | RASPRIV_CallerSetCallback | RASPRIV_AdminSetCallback;
    uint32_t same_phone;

    g_stats[RASSFM_STAT_UP_CONVERTS] += 1u;

    if (sam_flags & SAM_USERPARMS_DURING_UPGRADE) {
        dw_flags = UP_F_Dialin | UP_F_Callback | UP_F_Upgrade;
        /* pmay: 330184: omit msNPAllowDialin when dialin not granted on upgrade */
        if (!(g_new_user.bf_privilege & RASPRIV_DialinPrivilege)) {
            dw_flags &= ~UP_F_Dialin;
        }
        return dw_flags;
    }

    orig_dialin = (g_orig_user.bf_privilege & RASPRIV_DialinPrivilege) ? 1u : 0u;
    new_dialin = (g_new_user.bf_privilege & RASPRIV_DialinPrivilege) ? 1u : 0u;
    if (orig_dialin != new_dialin) {
        dw_flags |= UP_F_Dialin;
    }
    /* pmay: 264409: adding non-null usrparms when orig was null writes dialin */
    if (orig_was_null) {
        dw_flags |= UP_F_Dialin;
    }

    same_phone = (g_orig_user.phone_len == g_new_user.phone_len) &&
                 sf_eq(g_orig_user.phone, g_new_user.phone, g_orig_user.phone_len);
    if (((g_orig_user.bf_privilege & mask) != (g_new_user.bf_privilege & mask)) ||
        !same_phone) {
        dw_flags |= UP_F_Callback;
    }

    return dw_flags;
}

/*
 * Return msRADIUSServiceType value per UpGenerateDsAttribs (usrparms.c):
 *   0 = delete attribute (RASPRIV_NoCallback set)
 *   4 = SDO_FRAMED_CALLBACK
 */
WASM_EXPORT uint32_t rassfm_usrparms_service_type(uint32_t bf_priv) {
    if (bf_priv & RASPRIV_NoCallback) {
        return 0u;
    }
    return SDO_FRAMED_CALLBACK;
}

/*
 * Return which LDAP callback attribute should be committed (usrparms.c):
 *   UP_CB_TARGET_COMMIT (1) = msRADIUSCallbackNumber (AdminSetCallback)
 *   UP_CB_TARGET_SAVED  (0) = msRASSavedCallbackNumber
 */
WASM_EXPORT uint32_t rassfm_usrparms_callback_target(uint32_t bf_priv) {
    return (bf_priv & RASPRIV_AdminSetCallback)
        ? UP_CB_TARGET_COMMIT
        : UP_CB_TARGET_SAVED;
}

/*
 * Count DS attributes generated for a given UP_F_* flag set and password
 * presence, mirroring UpGenerateDsAttribs in usrparms.c.
 */
WASM_EXPORT uint32_t rassfm_usrparms_attr_count(
    uint32_t up_flags,
    uint32_t has_password
) {
    uint32_t count = 0u;
    if (up_flags & UP_F_Dialin) {
        count += 1u;
    }
    if (up_flags & UP_F_Callback) {
        count += 3u;
    }
    if (has_password) {
        count += 1u;
    }
    return count;
}

WASM_EXPORT uint32_t rassfm_is_initialized(void) {
    return g_cleartext_initialized;
}
