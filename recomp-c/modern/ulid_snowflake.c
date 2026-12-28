/*
 * Standalone freestanding wasm32 codec core for:
 *   - ULID (26-char Crockford Base32, 48-bit Unix ms + 80-bit payload)
 *   - Snowflake 64-bit ID (Twitter 41/5/5/12, Discord 42/5/5/12, generic split)
 *   - KSUID (27-char Base62, 32-bit epoch 1400000000 + 128-bit payload)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - All 8-bit character parameters callable from JS wasm use uint8_t.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Status / error codes ---- */

#define ID_OK                  0
#define ID_ERR_NULL            (-1)
#define ID_ERR_LENGTH          (-2)
#define ID_ERR_INVALID_CHAR    (-3)
#define ID_ERR_OVERFLOW        (-4)
#define ID_ERR_RANGE           (-5)
#define ID_ERR_INVALID_LAYOUT  (-6)
#define ID_ERR_BUFFER_SMALL    (-7)

/* ---- Constants ---- */

#define ULID_BYTE_LEN          16u
#define ULID_STR_LEN           26u
#define ULID_TS_LEN            6u
#define ULID_RAND_LEN          10u
#define ULID_MAX_TS_MS         0x0000FFFFFFFFFFFFULL

#define SNOWFLAKE_EPOCH_TWITTER 1288834974657ULL
#define SNOWFLAKE_EPOCH_DISCORD 1420070400000ULL

#define KSUID_EPOCH            1400000000ULL
#define KSUID_BYTE_LEN         20u
#define KSUID_STR_LEN          27u
#define KSUID_TS_LEN           4u
#define KSUID_PAYLOAD_LEN      16u
#define KSUID_LIMBS            5u

/* ---- Freestanding byte helpers (avoid compiler-emitted libc imports) ---- */

INTERNAL void id_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    for (uint32_t i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL void id_zero_bytes(uint8_t *dst, uint32_t n) {
    for (uint32_t i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void id_fill_bytes(uint8_t *dst, uint8_t val, uint32_t n) {
    for (uint32_t i = 0; i < n; i++) {
        dst[i] = val;
    }
}

INTERNAL int32_t id_cmp_bytes(const uint8_t *a, const uint8_t *b, uint32_t n) {
    for (uint32_t i = 0; i < n; i++) {
        if (a[i] < b[i]) {
            return -1;
        }
        if (a[i] > b[i]) {
            return 1;
        }
    }
    return 0;
}

/* ---- Static scratch buffer for host interop without malloc ---- */

static uint8_t g_id_scratch[256];

WASM_EXPORT uint8_t *id_scratch_ptr(void) {
    return g_id_scratch;
}

WASM_EXPORT uint32_t id_scratch_size(void) {
    return (uint32_t)sizeof(g_id_scratch);
}

/* ============================================================================
 * ULID (Crockford Base32, 48-bit Unix ms + 80-bit random payload)
 * ============================================================================ */

static const uint8_t g_crockford_enc[32] = {
    '0', '1', '2', '3', '4', '5', '6', '7',
    '8', '9', 'A', 'B', 'C', 'D', 'E', 'F',
    'G', 'H', 'J', 'K', 'M', 'N', 'P', 'Q',
    'R', 'S', 'T', 'V', 'W', 'X', 'Y', 'Z'
};

/*
 * Crockford Base32 decode lookup for ASCII bytes 0..127.
 * Case-insensitive; I/L alias to 1, O aliases to 0; U is invalid (0xFF).
 */
INTERNAL uint8_t crockford_decode_char(uint8_t c) {
    if (c >= '0' && c <= '9') {
        return (uint8_t)(c - '0');
    }
    /* Fold ASCII uppercase to lowercase */
    if (c >= 'A' && c <= 'Z') {
        c = (uint8_t)(c + ('a' - 'A'));
    }
    switch (c) {
        case 'a': return 10u;
        case 'b': return 11u;
        case 'c': return 12u;
        case 'd': return 13u;
        case 'e': return 14u;
        case 'f': return 15u;
        case 'g': return 16u;
        case 'h': return 17u;
        case 'i': return 1u;  /* alias I -> 1 */
        case 'j': return 18u;
        case 'k': return 19u;
        case 'l': return 1u;  /* alias L -> 1 */
        case 'm': return 20u;
        case 'n': return 21u;
        case 'o': return 0u;  /* alias O -> 0 */
        case 'p': return 22u;
        case 'q': return 23u;
        case 'r': return 24u;
        case 's': return 25u;
        case 't': return 26u;
        case 'v': return 27u;
        case 'w': return 28u;
        case 'x': return 29u;
        case 'y': return 30u;
        case 'z': return 31u;
        default:  return 0xFFu;
    }
}

WASM_EXPORT int32_t ulid_encode(const uint8_t *bytes16, uint8_t *out26) {
    if (!bytes16 || !out26) {
        return ID_ERR_NULL;
    }

    /* 10-char timestamp (48 bits packed into 50 bits with 2 leading zero bits) */
    out26[0]  = g_crockford_enc[(bytes16[0] & 224u) >> 5];
    out26[1]  = g_crockford_enc[bytes16[0] & 31u];
    out26[2]  = g_crockford_enc[(bytes16[1] & 248u) >> 3];
    out26[3]  = g_crockford_enc[((bytes16[1] & 7u) << 2) | ((bytes16[2] & 192u) >> 6)];
    out26[4]  = g_crockford_enc[(bytes16[2] & 62u) >> 1];
    out26[5]  = g_crockford_enc[((bytes16[2] & 1u) << 4) | ((bytes16[3] & 240u) >> 4)];
    out26[6]  = g_crockford_enc[((bytes16[3] & 15u) << 1) | ((bytes16[4] & 128u) >> 7)];
    out26[7]  = g_crockford_enc[(bytes16[4] & 124u) >> 2];
    out26[8]  = g_crockford_enc[((bytes16[4] & 3u) << 3) | ((bytes16[5] & 224u) >> 5)];
    out26[9]  = g_crockford_enc[bytes16[5] & 31u];

    /* 16-char randomness (80 bits) */
    out26[10] = g_crockford_enc[(bytes16[6] & 248u) >> 3];
    out26[11] = g_crockford_enc[((bytes16[6] & 7u) << 2) | ((bytes16[7] & 192u) >> 6)];
    out26[12] = g_crockford_enc[(bytes16[7] & 62u) >> 1];
    out26[13] = g_crockford_enc[((bytes16[7] & 1u) << 4) | ((bytes16[8] & 240u) >> 4)];
    out26[14] = g_crockford_enc[((bytes16[8] & 15u) << 1) | ((bytes16[9] & 128u) >> 7)];
    out26[15] = g_crockford_enc[(bytes16[9] & 124u) >> 2];
    out26[16] = g_crockford_enc[((bytes16[9] & 3u) << 3) | ((bytes16[10] & 224u) >> 5)];
    out26[17] = g_crockford_enc[bytes16[10] & 31u];
    out26[18] = g_crockford_enc[(bytes16[11] & 248u) >> 3];
    out26[19] = g_crockford_enc[((bytes16[11] & 7u) << 2) | ((bytes16[12] & 192u) >> 6)];
    out26[20] = g_crockford_enc[(bytes16[12] & 62u) >> 1];
    out26[21] = g_crockford_enc[((bytes16[12] & 1u) << 4) | ((bytes16[13] & 240u) >> 4)];
    out26[22] = g_crockford_enc[((bytes16[13] & 15u) << 1) | ((bytes16[14] & 128u) >> 7)];
    out26[23] = g_crockford_enc[(bytes16[14] & 124u) >> 2];
    out26[24] = g_crockford_enc[((bytes16[14] & 3u) << 3) | ((bytes16[15] & 224u) >> 5)];
    out26[25] = g_crockford_enc[bytes16[15] & 31u];

    return ID_OK;
}

WASM_EXPORT int32_t ulid_decode(const uint8_t *str26, uint8_t *out16) {
    uint8_t d[ULID_STR_LEN];
    if (!str26 || !out16) {
        return ID_ERR_NULL;
    }

    for (uint32_t i = 0; i < ULID_STR_LEN; i++) {
        uint8_t v = crockford_decode_char(str26[i]);
        if (v == 0xFFu) {
            return ID_ERR_INVALID_CHAR;
        }
        d[i] = v;
    }

    /* 26 * 5 = 130 bits; top 2 bits must be zero to fit in 128 bits. */
    if (d[0] > 7u) {
        return ID_ERR_OVERFLOW;
    }

    /* Timestamp (6 bytes) */
    out16[0]  = (uint8_t)((d[0] << 5) | d[1]);
    out16[1]  = (uint8_t)((d[2] << 3) | (d[3] >> 2));
    out16[2]  = (uint8_t)((d[3] << 6) | (d[4] << 1) | (d[5] >> 4));
    out16[3]  = (uint8_t)((d[5] << 4) | (d[6] >> 1));
    out16[4]  = (uint8_t)((d[6] << 7) | (d[7] << 2) | (d[8] >> 3));
    out16[5]  = (uint8_t)((d[8] << 5) | d[9]);

    /* Random payload (10 bytes) */
    out16[6]  = (uint8_t)((d[10] << 3) | (d[11] >> 2));
    out16[7]  = (uint8_t)((d[11] << 6) | (d[12] << 1) | (d[13] >> 4));
    out16[8]  = (uint8_t)((d[13] << 4) | (d[14] >> 1));
    out16[9]  = (uint8_t)((d[14] << 7) | (d[15] << 2) | (d[16] >> 3));
    out16[10] = (uint8_t)((d[16] << 5) | d[17]);
    out16[11] = (uint8_t)((d[18] << 3) | (d[19] >> 2));
    out16[12] = (uint8_t)((d[19] << 6) | (d[20] << 1) | (d[21] >> 4));
    out16[13] = (uint8_t)((d[21] << 4) | (d[22] >> 1));
    out16[14] = (uint8_t)((d[22] << 7) | (d[23] << 2) | (d[24] >> 3));
    out16[15] = (uint8_t)((d[24] << 5) | d[25]);

    return ID_OK;
}

WASM_EXPORT int32_t ulid_decode_n(const uint8_t *str, uint32_t len, uint8_t *out16) {
    if (!str || !out16) {
        return ID_ERR_NULL;
    }
    if (len != ULID_STR_LEN) {
        return ID_ERR_LENGTH;
    }
    return ulid_decode(str, out16);
}

WASM_EXPORT int32_t ulid_validate(const uint8_t *str, uint32_t len) {
    if (!str || len != ULID_STR_LEN) {
        return 0;
    }
    uint8_t d0 = crockford_decode_char(str[0]);
    if (d0 == 0xFFu || d0 > 7u) {
        return 0;
    }
    for (uint32_t i = 1; i < ULID_STR_LEN; i++) {
        if (crockford_decode_char(str[i]) == 0xFFu) {
            return 0;
        }
    }
    return 1;
}

WASM_EXPORT int32_t ulid_from_parts(uint64_t ts_ms, const uint8_t *rand10, uint8_t *out16) {
    if (!rand10 || !out16) {
        return ID_ERR_NULL;
    }
    if (ts_ms > ULID_MAX_TS_MS) {
        return ID_ERR_RANGE;
    }
    out16[0] = (uint8_t)((ts_ms >> 40) & 0xFFu);
    out16[1] = (uint8_t)((ts_ms >> 32) & 0xFFu);
    out16[2] = (uint8_t)((ts_ms >> 24) & 0xFFu);
    out16[3] = (uint8_t)((ts_ms >> 16) & 0xFFu);
    out16[4] = (uint8_t)((ts_ms >> 8)  & 0xFFu);
    out16[5] = (uint8_t)(ts_ms & 0xFFu);
    id_copy_bytes(out16 + ULID_TS_LEN, rand10, ULID_RAND_LEN);
    return ID_OK;
}

WASM_EXPORT int32_t ulid_encode_parts(uint64_t ts_ms, const uint8_t *rand10, uint8_t *out26) {
    uint8_t tmp[ULID_BYTE_LEN];
    int32_t rc = ulid_from_parts(ts_ms, rand10, tmp);
    if (rc != ID_OK) {
        return rc;
    }
    return ulid_encode(tmp, out26);
}

WASM_EXPORT uint64_t ulid_get_timestamp_ms(const uint8_t *bytes16) {
    if (!bytes16) {
        return 0ULL;
    }
    return ((uint64_t)bytes16[0] << 40) |
           ((uint64_t)bytes16[1] << 32) |
           ((uint64_t)bytes16[2] << 24) |
           ((uint64_t)bytes16[3] << 16) |
           ((uint64_t)bytes16[4] << 8)  |
           ((uint64_t)bytes16[5]);
}

WASM_EXPORT int32_t ulid_get_random(const uint8_t *bytes16, uint8_t *out10) {
    if (!bytes16 || !out10) {
        return ID_ERR_NULL;
    }
    id_copy_bytes(out10, bytes16 + ULID_TS_LEN, ULID_RAND_LEN);
    return ID_OK;
}

WASM_EXPORT int32_t ulid_str_timestamp_ms(const uint8_t *str26, uint64_t *out_ms) {
    uint8_t tmp[ULID_BYTE_LEN];
    if (!str26 || !out_ms) {
        return ID_ERR_NULL;
    }
    int32_t rc = ulid_decode(str26, tmp);
    if (rc != ID_OK) {
        return rc;
    }
    *out_ms = ulid_get_timestamp_ms(tmp);
    return ID_OK;
}

/*
 * Monotonic 80-bit increment of the randomness portion (bytes 6..15).
 * Timestamp bytes (0..5) are preserved. Returns ID_ERR_OVERFLOW if all
 * 80 bits are already 0xFF. Safe when out16 aliases bytes16.
 */
WASM_EXPORT int32_t ulid_increment(const uint8_t *bytes16, uint8_t *out16) {
    if (!bytes16 || !out16) {
        return ID_ERR_NULL;
    }
    if (out16 != bytes16) {
        id_copy_bytes(out16, bytes16, ULID_BYTE_LEN);
    }
    for (int32_t i = (int32_t)ULID_BYTE_LEN - 1; i >= (int32_t)ULID_TS_LEN; i--) {
        if (out16[i] < 0xFFu) {
            out16[i] = (uint8_t)(out16[i] + 1u);
            return ID_OK;
        }
        out16[i] = 0u;
    }
    /* All 80 bits wrapped: restore 0xFF so caller sees unchanged max value. */
    id_fill_bytes(out16 + ULID_TS_LEN, 0xFFu, ULID_RAND_LEN);
    return ID_ERR_OVERFLOW;
}

WASM_EXPORT int32_t ulid_increment_str(const uint8_t *str26, uint8_t *out26) {
    uint8_t tmp[ULID_BYTE_LEN];
    if (!str26 || !out26) {
        return ID_ERR_NULL;
    }
    int32_t rc = ulid_decode(str26, tmp);
    if (rc != ID_OK) {
        return rc;
    }
    rc = ulid_increment(tmp, tmp);
    if (rc != ID_OK) {
        return rc;
    }
    return ulid_encode(tmp, out26);
}

WASM_EXPORT int32_t ulid_canonicalize(const uint8_t *str26, uint8_t *out26) {
    uint8_t tmp[ULID_BYTE_LEN];
    if (!str26 || !out26) {
        return ID_ERR_NULL;
    }
    int32_t rc = ulid_decode(str26, tmp);
    if (rc != ID_OK) {
        return rc;
    }
    return ulid_encode(tmp, out26);
}

WASM_EXPORT int32_t ulid_compare(const uint8_t *a16, const uint8_t *b16) {
    if (!a16 || !b16) {
        return 0;
    }
    return id_cmp_bytes(a16, b16, ULID_BYTE_LEN);
}

WASM_EXPORT int32_t ulid_min_for_ms(uint64_t ts_ms, uint8_t *out16) {
    uint8_t zeros[ULID_RAND_LEN];
    id_zero_bytes(zeros, ULID_RAND_LEN);
    return ulid_from_parts(ts_ms, zeros, out16);
}

WASM_EXPORT int32_t ulid_max_for_ms(uint64_t ts_ms, uint8_t *out16) {
    uint8_t ones[ULID_RAND_LEN];
    id_fill_bytes(ones, 0xFFu, ULID_RAND_LEN);
    return ulid_from_parts(ts_ms, ones, out16);
}

WASM_EXPORT int32_t ulid_nil(uint8_t *out16) {
    if (!out16) {
        return ID_ERR_NULL;
    }
    id_zero_bytes(out16, ULID_BYTE_LEN);
    return ID_OK;
}

WASM_EXPORT int32_t ulid_max(uint8_t *out16) {
    if (!out16) {
        return ID_ERR_NULL;
    }
    id_fill_bytes(out16, 0xFFu, ULID_BYTE_LEN);
    return ID_OK;
}

/* ============================================================================
 * Snowflake 64-bit ID (Twitter 41/5/5/12, Discord 42/5/5/12, generic split)
 * ============================================================================ */

INTERNAL uint64_t mask_bits(uint32_t bits) {
    if (bits == 0u) {
        return 0ULL;
    }
    if (bits >= 64u) {
        return 0xFFFFFFFFFFFFFFFFULL;
    }
    return (1ULL << bits) - 1ULL;
}

INTERNAL int32_t validate_layout(uint32_t ts_bits, uint32_t dc_bits,
                                 uint32_t worker_bits, uint32_t seq_bits) {
    if (ts_bits == 0u || ts_bits > 64u) {
        return ID_ERR_INVALID_LAYOUT;
    }
    if (dc_bits > 63u || worker_bits > 63u || seq_bits > 63u) {
        return ID_ERR_INVALID_LAYOUT;
    }
    uint32_t total = ts_bits + dc_bits + worker_bits + seq_bits;
    if (total > 64u) {
        return ID_ERR_INVALID_LAYOUT;
    }
    return ID_OK;
}

WASM_EXPORT uint64_t snowflake_twitter_epoch(void) {
    return SNOWFLAKE_EPOCH_TWITTER;
}

WASM_EXPORT uint64_t snowflake_discord_epoch(void) {
    return SNOWFLAKE_EPOCH_DISCORD;
}

WASM_EXPORT int32_t snowflake_pack_custom(uint64_t epoch_ms,
                                          uint32_t ts_bits,
                                          uint32_t dc_bits,
                                          uint32_t worker_bits,
                                          uint32_t seq_bits,
                                          uint64_t unix_ms,
                                          uint64_t dc_id,
                                          uint64_t worker_id,
                                          uint64_t seq,
                                          uint64_t *out_id) {
    if (!out_id) {
        return ID_ERR_NULL;
    }
    int32_t rc = validate_layout(ts_bits, dc_bits, worker_bits, seq_bits);
    if (rc != ID_OK) {
        return rc;
    }
    if (unix_ms < epoch_ms) {
        return ID_ERR_RANGE;
    }

    uint64_t ts_delta = unix_ms - epoch_ms;
    uint64_t ts_mask = mask_bits(ts_bits);
    uint64_t dc_mask = mask_bits(dc_bits);
    uint64_t worker_mask = mask_bits(worker_bits);
    uint64_t seq_mask = mask_bits(seq_bits);

    if (ts_delta > ts_mask) {
        return ID_ERR_OVERFLOW;
    }
    if (dc_id > dc_mask || worker_id > worker_mask || seq > seq_mask) {
        return ID_ERR_RANGE;
    }

    uint32_t worker_shift = seq_bits;
    uint32_t dc_shift = seq_bits + worker_bits;
    uint32_t ts_shift = seq_bits + worker_bits + dc_bits;

    uint64_t id = (seq & seq_mask);
    if (worker_bits > 0u) {
        id |= (worker_id & worker_mask) << worker_shift;
    }
    if (dc_bits > 0u) {
        id |= (dc_id & dc_mask) << dc_shift;
    }
    id |= (ts_delta & ts_mask) << ts_shift;

    *out_id = id;
    return ID_OK;
}

WASM_EXPORT int32_t snowflake_unpack_custom(uint64_t id,
                                            uint64_t epoch_ms,
                                            uint32_t ts_bits,
                                            uint32_t dc_bits,
                                            uint32_t worker_bits,
                                            uint32_t seq_bits,
                                            uint64_t *out_unix_ms,
                                            uint64_t *out_dc_id,
                                            uint64_t *out_worker_id,
                                            uint64_t *out_seq) {
    int32_t rc = validate_layout(ts_bits, dc_bits, worker_bits, seq_bits);
    if (rc != ID_OK) {
        return rc;
    }

    uint64_t ts_mask = mask_bits(ts_bits);
    uint64_t dc_mask = mask_bits(dc_bits);
    uint64_t worker_mask = mask_bits(worker_bits);
    uint64_t seq_mask = mask_bits(seq_bits);

    uint32_t worker_shift = seq_bits;
    uint32_t dc_shift = seq_bits + worker_bits;
    uint32_t ts_shift = seq_bits + worker_bits + dc_bits;

    if (out_unix_ms) {
        uint64_t delta = (ts_shift >= 64u) ? 0ULL : ((id >> ts_shift) & ts_mask);
        *out_unix_ms = epoch_ms + delta;
    }
    if (out_dc_id) {
        *out_dc_id = (dc_bits == 0u) ? 0ULL : ((id >> dc_shift) & dc_mask);
    }
    if (out_worker_id) {
        *out_worker_id = (worker_bits == 0u) ? 0ULL : ((id >> worker_shift) & worker_mask);
    }
    if (out_seq) {
        *out_seq = (seq_bits == 0u) ? 0ULL : (id & seq_mask);
    }
    return ID_OK;
}

/* Standard 41-bit ts / 5-bit dc / 5-bit worker / 12-bit seq layout */
WASM_EXPORT int32_t snowflake_pack(uint64_t epoch_ms,
                                   uint64_t unix_ms,
                                   uint32_t dc_id,
                                   uint32_t worker_id,
                                   uint32_t seq,
                                   uint64_t *out_id) {
    return snowflake_pack_custom(epoch_ms, 41u, 5u, 5u, 12u,
                                 unix_ms, dc_id, worker_id, seq, out_id);
}

WASM_EXPORT int32_t snowflake_unpack(uint64_t id,
                                     uint64_t epoch_ms,
                                     uint64_t *out_unix_ms,
                                     uint32_t *out_dc_id,
                                     uint32_t *out_worker_id,
                                     uint32_t *out_seq) {
    uint64_t ts = 0ULL, dc = 0ULL, wk = 0ULL, sq = 0ULL;
    int32_t rc = snowflake_unpack_custom(id, epoch_ms, 41u, 5u, 5u, 12u,
                                         &ts, &dc, &wk, &sq);
    if (rc != ID_OK) {
        return rc;
    }
    if (out_unix_ms)   *out_unix_ms = ts;
    if (out_dc_id)     *out_dc_id = (uint32_t)dc;
    if (out_worker_id) *out_worker_id = (uint32_t)wk;
    if (out_seq)       *out_seq = (uint32_t)sq;
    return ID_OK;
}

WASM_EXPORT int32_t snowflake_twitter_pack(uint64_t unix_ms,
                                           uint32_t dc_id,
                                           uint32_t worker_id,
                                           uint32_t seq,
                                           uint64_t *out_id) {
    return snowflake_pack_custom(SNOWFLAKE_EPOCH_TWITTER, 41u, 5u, 5u, 12u,
                                 unix_ms, dc_id, worker_id, seq, out_id);
}

WASM_EXPORT int32_t snowflake_twitter_unpack(uint64_t id,
                                             uint64_t *out_unix_ms,
                                             uint32_t *out_dc_id,
                                             uint32_t *out_worker_id,
                                             uint32_t *out_seq) {
    return snowflake_unpack(id, SNOWFLAKE_EPOCH_TWITTER,
                            out_unix_ms, out_dc_id, out_worker_id, out_seq);
}

/* Discord layout: 42-bit ts / 5-bit internal worker / 5-bit internal process / 12-bit seq */
WASM_EXPORT int32_t snowflake_discord_pack(uint64_t unix_ms,
                                           uint32_t worker_id,
                                           uint32_t process_id,
                                           uint32_t seq,
                                           uint64_t *out_id) {
    return snowflake_pack_custom(SNOWFLAKE_EPOCH_DISCORD, 42u, 5u, 5u, 12u,
                                 unix_ms, worker_id, process_id, seq, out_id);
}

WASM_EXPORT int32_t snowflake_discord_unpack(uint64_t id,
                                             uint64_t *out_unix_ms,
                                             uint32_t *out_worker_id,
                                             uint32_t *out_process_id,
                                             uint32_t *out_seq) {
    uint64_t ts = 0ULL, wk = 0ULL, pr = 0ULL, sq = 0ULL;
    int32_t rc = snowflake_unpack_custom(id, SNOWFLAKE_EPOCH_DISCORD,
                                         42u, 5u, 5u, 12u,
                                         &ts, &wk, &pr, &sq);
    if (rc != ID_OK) {
        return rc;
    }
    if (out_unix_ms)    *out_unix_ms = ts;
    if (out_worker_id)  *out_worker_id = (uint32_t)wk;
    if (out_process_id) *out_process_id = (uint32_t)pr;
    if (out_seq)        *out_seq = (uint32_t)sq;
    return ID_OK;
}

WASM_EXPORT uint64_t snowflake_get_timestamp_ms(uint64_t id,
                                                uint64_t epoch_ms,
                                                uint32_t dc_bits,
                                                uint32_t worker_bits,
                                                uint32_t seq_bits) {
    uint32_t shift = dc_bits + worker_bits + seq_bits;
    if (shift >= 64u) {
        return epoch_ms;
    }
    return epoch_ms + (id >> shift);
}

WASM_EXPORT uint32_t snowflake_to_decimal(uint64_t id, uint8_t *out, uint32_t out_cap) {
    uint8_t rev[20];
    uint32_t len = 0u;
    if (!out || out_cap == 0u) {
        return 0u;
    }
    if (id == 0ULL) {
        out[0] = '0';
        return 1u;
    }
    while (id > 0ULL) {
        rev[len++] = (uint8_t)('0' + (id % 10ULL));
        id /= 10ULL;
    }
    if (len > out_cap) {
        return 0u;
    }
    for (uint32_t i = 0u; i < len; i++) {
        out[i] = rev[len - 1u - i];
    }
    return len;
}

WASM_EXPORT int32_t snowflake_from_decimal(const uint8_t *str, uint32_t len, uint64_t *out_id) {
    uint64_t val = 0ULL;
    if (!str || !out_id) {
        return ID_ERR_NULL;
    }
    if (len == 0u) {
        return ID_ERR_LENGTH;
    }
    for (uint32_t i = 0u; i < len; i++) {
        uint8_t c = str[i];
        if (c < '0' || c > '9') {
            return ID_ERR_INVALID_CHAR;
        }
        uint64_t d = (uint64_t)(c - '0');
        if (val > (0xFFFFFFFFFFFFFFFFULL - d) / 10ULL) {
            return ID_ERR_OVERFLOW;
        }
        val = val * 10ULL + d;
    }
    *out_id = val;
    return ID_OK;
}

/* ============================================================================
 * KSUID (20-byte big-endian <-> 27-char Base62, epoch 1400000000)
 * ============================================================================ */

static const uint8_t g_base62_enc[62] = {
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
    'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J',
    'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T',
    'U', 'V', 'W', 'X', 'Y', 'Z',
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j',
    'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't',
    'u', 'v', 'w', 'x', 'y', 'z'
};

INTERNAL uint8_t base62_decode_char(uint8_t c) {
    if (c >= '0' && c <= '9') {
        return (uint8_t)(c - '0');
    }
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(10u + (c - 'A'));
    }
    if (c >= 'a' && c <= 'z') {
        return (uint8_t)(36u + (c - 'a'));
    }
    return 0xFFu;
}

INTERNAL uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

INTERNAL void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8)  & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

WASM_EXPORT uint32_t ksuid_epoch(void) {
    return (uint32_t)KSUID_EPOCH;
}

/*
 * Exact big-endian 160-bit (5 x uint32_t) base conversion from 20 bytes to
 * 27 Base62 characters (always zero-padded on the left).
 */
WASM_EXPORT int32_t ksuid_encode(const uint8_t *bytes20, uint8_t *out27) {
    uint32_t limbs[KSUID_LIMBS];
    if (!bytes20 || !out27) {
        return ID_ERR_NULL;
    }

    for (uint32_t i = 0u; i < KSUID_LIMBS; i++) {
        limbs[i] = read_be32(bytes20 + i * 4u);
    }

    for (int32_t pos = (int32_t)KSUID_STR_LEN - 1; pos >= 0; pos--) {
        uint64_t rem = 0ULL;
        for (uint32_t i = 0u; i < KSUID_LIMBS; i++) {
            uint64_t cur = (rem << 32) | (uint64_t)limbs[i];
            limbs[i] = (uint32_t)(cur / 62ULL);
            rem = cur % 62ULL;
        }
        out27[pos] = g_base62_enc[rem];
    }

    return ID_OK;
}

/*
 * Exact big-endian Base62 (27 chars) to 160-bit (20 bytes) conversion.
 * Rejects invalid characters and values exceeding 2^160 - 1.
 */
WASM_EXPORT int32_t ksuid_decode(const uint8_t *str27, uint8_t *out20) {
    uint32_t limbs[KSUID_LIMBS];
    if (!str27 || !out20) {
        return ID_ERR_NULL;
    }

    for (uint32_t i = 0u; i < KSUID_LIMBS; i++) {
        limbs[i] = 0u;
    }

    for (uint32_t pos = 0u; pos < KSUID_STR_LEN; pos++) {
        uint8_t d = base62_decode_char(str27[pos]);
        if (d == 0xFFu) {
            return ID_ERR_INVALID_CHAR;
        }
        uint64_t carry = (uint64_t)d;
        for (int32_t i = (int32_t)KSUID_LIMBS - 1; i >= 0; i--) {
            uint64_t cur = (uint64_t)limbs[i] * 62ULL + carry;
            limbs[i] = (uint32_t)(cur & 0xFFFFFFFFULL);
            carry = cur >> 32;
        }
        if (carry != 0ULL) {
            return ID_ERR_OVERFLOW;
        }
    }

    for (uint32_t i = 0u; i < KSUID_LIMBS; i++) {
        write_be32(out20 + i * 4u, limbs[i]);
    }
    return ID_OK;
}

WASM_EXPORT int32_t ksuid_decode_n(const uint8_t *str, uint32_t len, uint8_t *out20) {
    if (!str || !out20) {
        return ID_ERR_NULL;
    }
    if (len != KSUID_STR_LEN) {
        return ID_ERR_LENGTH;
    }
    return ksuid_decode(str, out20);
}

WASM_EXPORT int32_t ksuid_validate(const uint8_t *str, uint32_t len) {
    uint8_t tmp[KSUID_BYTE_LEN];
    if (!str || len != KSUID_STR_LEN) {
        return 0;
    }
    return (ksuid_decode(str, tmp) == ID_OK) ? 1 : 0;
}

WASM_EXPORT int32_t ksuid_from_parts(uint64_t unix_sec,
                                     const uint8_t *payload16,
                                     uint8_t *out20) {
    if (!payload16 || !out20) {
        return ID_ERR_NULL;
    }
    if (unix_sec < KSUID_EPOCH) {
        return ID_ERR_RANGE;
    }
    uint64_t raw = unix_sec - KSUID_EPOCH;
    if (raw > 0xFFFFFFFFULL) {
        return ID_ERR_OVERFLOW;
    }
    write_be32(out20, (uint32_t)raw);
    id_copy_bytes(out20 + KSUID_TS_LEN, payload16, KSUID_PAYLOAD_LEN);
    return ID_OK;
}

WASM_EXPORT int32_t ksuid_encode_parts(uint64_t unix_sec,
                                       const uint8_t *payload16,
                                       uint8_t *out27) {
    uint8_t tmp[KSUID_BYTE_LEN];
    int32_t rc = ksuid_from_parts(unix_sec, payload16, tmp);
    if (rc != ID_OK) {
        return rc;
    }
    return ksuid_encode(tmp, out27);
}

WASM_EXPORT uint32_t ksuid_get_raw_timestamp(const uint8_t *bytes20) {
    if (!bytes20) {
        return 0u;
    }
    return read_be32(bytes20);
}

WASM_EXPORT uint64_t ksuid_get_unix_sec(const uint8_t *bytes20) {
    if (!bytes20) {
        return 0ULL;
    }
    return KSUID_EPOCH + (uint64_t)read_be32(bytes20);
}

WASM_EXPORT int32_t ksuid_get_payload(const uint8_t *bytes20, uint8_t *out16) {
    if (!bytes20 || !out16) {
        return ID_ERR_NULL;
    }
    id_copy_bytes(out16, bytes20 + KSUID_TS_LEN, KSUID_PAYLOAD_LEN);
    return ID_OK;
}

WASM_EXPORT int32_t ksuid_str_unix_sec(const uint8_t *str27, uint64_t *out_sec) {
    uint8_t tmp[KSUID_BYTE_LEN];
    if (!str27 || !out_sec) {
        return ID_ERR_NULL;
    }
    int32_t rc = ksuid_decode(str27, tmp);
    if (rc != ID_OK) {
        return rc;
    }
    *out_sec = ksuid_get_unix_sec(tmp);
    return ID_OK;
}

WASM_EXPORT int32_t ksuid_compare(const uint8_t *a20, const uint8_t *b20) {
    if (!a20 || !b20) {
        return 0;
    }
    return id_cmp_bytes(a20, b20, KSUID_BYTE_LEN);
}

WASM_EXPORT int32_t ksuid_nil(uint8_t *out20) {
    if (!out20) {
        return ID_ERR_NULL;
    }
    id_zero_bytes(out20, KSUID_BYTE_LEN);
    return ID_OK;
}

WASM_EXPORT int32_t ksuid_max(uint8_t *out20) {
    if (!out20) {
        return ID_ERR_NULL;
    }
    id_fill_bytes(out20, 0xFFu, KSUID_BYTE_LEN);
    return ID_OK;
}
