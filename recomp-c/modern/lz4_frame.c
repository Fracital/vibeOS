/*
 * LZ4 block compressor/decompressor, LZ4 frame format (magic 0x184D2204),
 * and XXH32 checksum core for standalone wasm32-freestanding.
 *
 * Specification origins:
 *   - xxHash32 (XXH32) specification by Yann Collet (BSD 2-Clause algorithm spec).
 *     Primes: 0x9E3779B1, 0x85EBCA77, 0xC2B2AE3D, 0x27D4EB2F, 0x165667B1.
 *   - LZ4 Block Format specification v1.6 by Yann Collet:
 *     Sequence token (lit_len nibble | match_len-4 nibble), extended length
 *     bytes (base 255), literals, 16-bit LE offset (1..65535), overlapping copy.
 *   - LZ4 Frame Format specification v1.6.x by Yann Collet:
 *     Magic 0x184D2204 (LE), FLG, BD, optional Content Size (8B LE),
 *     optional DictID (4B LE), Header Checksum ((XXH32(desc, 0) >> 8) & 0xFF),
 *     independent blocks with optional uncompressed flag 0x80000000 and optional
 *     block checksum (4B LE XXH32), EndMark 0x00000000, optional Content
 *     Checksum (4B LE XXH32).
 *
 * Zero imports, static buffers, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Return / error codes ---- */

#define LZ4F_OK                    0
#define LZ4F_ERR_PARAM             (-1)
#define LZ4F_ERR_FORMAT            (-2)
#define LZ4F_ERR_TRUNCATED         (-3)
#define LZ4F_ERR_OVERFLOW          (-4)
#define LZ4F_ERR_HEADER_CHECKSUM   (-5)
#define LZ4F_ERR_BLOCK_CHECKSUM    (-6)
#define LZ4F_ERR_CONTENT_CHECKSUM  (-7)
#define LZ4F_ERR_CONTENT_SIZE      (-8)
#define LZ4F_ERR_CORRUPT_BLOCK     (-9)
#define LZ4F_ERR_UNSUPPORTED       (-10)
#define LZ4F_ERR_INPUT_TOO_LARGE   (-11)
#define LZ4F_ERR_RESERVED          (-12)

/* ---- XXH32 constants ---- */

#define XXH_PRIME32_1  0x9E3779B1u
#define XXH_PRIME32_2  0x85EBCA77u
#define XXH_PRIME32_3  0xC2B2AE3Du
#define XXH_PRIME32_4  0x27D4EB2Fu
#define XXH_PRIME32_5  0x165667B1u

/* ---- LZ4 block constants ---- */

#define LZ4_MIN_MATCH          4u
#define LZ4_LAST_LITERALS      5u
#define LZ4_MF_LIMIT           12u
#define LZ4_MIN_INPUT_FOR_COMP 13u
#define LZ4_MAX_DISTANCE       65535u
#define LZ4_HASH_LOG           14u
#define LZ4_HASH_TABLE_SIZE    (1u << LZ4_HASH_LOG)
#define LZ4_HASH_MULT          2654435761u
#define LZ4_MAX_INPUT_SIZE     0x7E000000u

/* ---- LZ4 frame constants ---- */

#define LZ4F_MAGIC                 0x184D2204u
#define LZ4F_VERSION               1u
#define LZ4F_FLG_VERSION_MASK      0xC0u
#define LZ4F_FLG_VERSION_SHIFT     6u
#define LZ4F_FLG_BLOCK_INDEP       0x20u
#define LZ4F_FLG_BLOCK_CHECKSUM    0x10u
#define LZ4F_FLG_CONTENT_SIZE      0x08u
#define LZ4F_FLG_CONTENT_CHECKSUM  0x04u
#define LZ4F_FLG_RESERVED          0x02u
#define LZ4F_FLG_DICT_ID           0x01u

#define LZ4F_BD_BLOCK_MAX_MASK     0x70u
#define LZ4F_BD_BLOCK_MAX_SHIFT    4u
#define LZ4F_BD_RESERVED           0x8Fu

#define LZ4F_BLOCK_UNCOMPRESSED    0x80000000u
#define LZ4F_BLOCK_SIZE_MASK       0x7FFFFFFFu
#define LZ4F_ENDMARK               0x00000000u

#define LZ4F_BSID_64KB   4u
#define LZ4F_BSID_256KB  5u
#define LZ4F_BSID_1MB    6u
#define LZ4F_BSID_4MB    7u

#define LZ4F_SCRATCH_SIZE  65536u

/* ---- Public state / info structs ---- */

typedef struct XXH32State {
    uint32_t total_len_lo;
    uint32_t total_len_hi;
    uint32_t v1;
    uint32_t v2;
    uint32_t v3;
    uint32_t v4;
    uint32_t memsize;
    BYTE     mem[16];
} XXH32State;

typedef struct Lz4FrameInfo {
    uint32_t version;
    uint32_t block_indep;
    uint32_t block_checksum;
    uint32_t has_content_size;
    uint32_t content_checksum;
    uint32_t has_dict_id;
    uint32_t block_size_id;
    uint32_t block_max_size;
    uint32_t header_len;
    uint32_t content_size_lo;
    uint32_t content_size_hi;
    uint32_t dict_id;
    uint32_t header_checksum;
} Lz4FrameInfo;

/* ---- Static module storage (avoid >64 KiB wasm32 stack frames) ---- */

static uint32_t   s_hash_table[LZ4_HASH_TABLE_SIZE];
static XXH32State s_xxh_state;
static BYTE       s_scratch[LZ4F_SCRATCH_SIZE];

/* ---- Freestanding helpers (no libc / no implicit memcpy or memset) ---- */

static inline uint32_t lz4f_rotl32(uint32_t x, uint32_t r) {
    return (x << r) | (x >> (32u - r));
}

static inline uint16_t lz4f_read_le16(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static inline uint32_t lz4f_read_le32(const BYTE *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static inline void lz4f_write_le16(BYTE *p, uint16_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static inline void lz4f_write_le32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

/* Prevent clang -O2 from turning copy/zero loops into libc calls. */
static void lz4f_copy_bytes(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i = 0u;
    for (; i < len; i++) {
        dst[i] = src[i];
        __asm__ volatile("" ::: "memory");
    }
}

static void lz4f_zero_hash_table(void) {
    uint32_t i = 0u;
    for (; i < LZ4_HASH_TABLE_SIZE; i++) {
        s_hash_table[i] = 0u;
        __asm__ volatile("" ::: "memory");
    }
}

static inline uint32_t lz4_hash4(uint32_t v) {
    return (v * LZ4_HASH_MULT) >> (32u - LZ4_HASH_LOG);
}

/* ======================================================================
 * XXH32 checksum (one-shot and streaming)
 * ====================================================================== */

static inline uint32_t xxh32_round(uint32_t acc, uint32_t input) {
    acc += input * XXH_PRIME32_2;
    acc  = lz4f_rotl32(acc, 13u);
    acc *= XXH_PRIME32_1;
    return acc;
}

static inline uint32_t xxh32_avalanche(uint32_t h32) {
    h32 ^= h32 >> 15;
    h32 *= XXH_PRIME32_2;
    h32 ^= h32 >> 13;
    h32 *= XXH_PRIME32_3;
    h32 ^= h32 >> 16;
    return h32;
}

static uint32_t xxh32_finalize(uint32_t h32, const BYTE *p, uint32_t rem) {
    while (rem >= 4u) {
        h32 += lz4f_read_le32(p) * XXH_PRIME32_3;
        h32  = lz4f_rotl32(h32, 17u) * XXH_PRIME32_4;
        p   += 4u;
        rem -= 4u;
    }
    while (rem > 0u) {
        h32 += (uint32_t)(*p++) * XXH_PRIME32_5;
        h32  = lz4f_rotl32(h32, 11u) * XXH_PRIME32_1;
        rem--;
    }
    return xxh32_avalanche(h32);
}

WASM_EXPORT
uint32_t xxh32_one_shot(const BYTE *input, uint32_t length, uint32_t seed) {
    uint32_t h32;
    uint32_t pos = 0u;

    if (input == NULL && length > 0u) {
        return 0u;
    }

    if (length >= 16u) {
        uint32_t v1 = seed + XXH_PRIME32_1 + XXH_PRIME32_2;
        uint32_t v2 = seed + XXH_PRIME32_2;
        uint32_t v3 = seed + 0u;
        uint32_t v4 = seed - XXH_PRIME32_1;
        uint32_t limit = length - 16u;

        do {
            v1 = xxh32_round(v1, lz4f_read_le32(input + pos));
            pos += 4u;
            v2 = xxh32_round(v2, lz4f_read_le32(input + pos));
            pos += 4u;
            v3 = xxh32_round(v3, lz4f_read_le32(input + pos));
            pos += 4u;
            v4 = xxh32_round(v4, lz4f_read_le32(input + pos));
            pos += 4u;
        } while (pos <= limit);

        h32 = lz4f_rotl32(v1, 1u)
            + lz4f_rotl32(v2, 7u)
            + lz4f_rotl32(v3, 12u)
            + lz4f_rotl32(v4, 18u);
    } else {
        h32 = seed + XXH_PRIME32_5;
    }

    h32 += length;
    return xxh32_finalize(h32, input + pos, length - pos);
}

WASM_EXPORT
uint32_t xxh32_state_size(void) {
    return (uint32_t)sizeof(XXH32State);
}

WASM_EXPORT
int32_t xxh32_reset(XXH32State *state, uint32_t seed) {
    uint32_t i;
    if (state == NULL) {
        return LZ4F_ERR_PARAM;
    }
    state->total_len_lo = 0u;
    state->total_len_hi = 0u;
    state->v1 = seed + XXH_PRIME32_1 + XXH_PRIME32_2;
    state->v2 = seed + XXH_PRIME32_2;
    state->v3 = seed + 0u;
    state->v4 = seed - XXH_PRIME32_1;
    state->memsize = 0u;
    for (i = 0u; i < 16u; i++) {
        state->mem[i] = 0u;
        __asm__ volatile("" ::: "memory");
    }
    return LZ4F_OK;
}

WASM_EXPORT
int32_t xxh32_update(XXH32State *state, const BYTE *input, uint32_t length) {
    uint32_t pos = 0u;
    uint32_t new_lo;

    if (state == NULL) {
        return LZ4F_ERR_PARAM;
    }
    if (length == 0u) {
        return LZ4F_OK;
    }
    if (input == NULL) {
        return LZ4F_ERR_PARAM;
    }

    new_lo = state->total_len_lo + length;
    if (new_lo < state->total_len_lo) {
        state->total_len_hi += 1u;
    }
    state->total_len_lo = new_lo;

    if (state->memsize + length < 16u) {
        lz4f_copy_bytes(state->mem + state->memsize, input, length);
        state->memsize += length;
        return LZ4F_OK;
    }

    if (state->memsize > 0u) {
        uint32_t fill = 16u - state->memsize;
        lz4f_copy_bytes(state->mem + state->memsize, input, fill);
        state->v1 = xxh32_round(state->v1, lz4f_read_le32(state->mem + 0u));
        state->v2 = xxh32_round(state->v2, lz4f_read_le32(state->mem + 4u));
        state->v3 = xxh32_round(state->v3, lz4f_read_le32(state->mem + 8u));
        state->v4 = xxh32_round(state->v4, lz4f_read_le32(state->mem + 12u));
        pos += fill;
        state->memsize = 0u;
    }

    if (length - pos >= 16u) {
        uint32_t limit = length - 16u;
        uint32_t v1 = state->v1;
        uint32_t v2 = state->v2;
        uint32_t v3 = state->v3;
        uint32_t v4 = state->v4;

        do {
            v1 = xxh32_round(v1, lz4f_read_le32(input + pos));
            pos += 4u;
            v2 = xxh32_round(v2, lz4f_read_le32(input + pos));
            pos += 4u;
            v3 = xxh32_round(v3, lz4f_read_le32(input + pos));
            pos += 4u;
            v4 = xxh32_round(v4, lz4f_read_le32(input + pos));
            pos += 4u;
        } while (pos <= limit);

        state->v1 = v1;
        state->v2 = v2;
        state->v3 = v3;
        state->v4 = v4;
    }

    if (pos < length) {
        uint32_t rem = length - pos;
        lz4f_copy_bytes(state->mem, input + pos, rem);
        state->memsize = rem;
    }

    return LZ4F_OK;
}

WASM_EXPORT
uint32_t xxh32_digest(const XXH32State *state) {
    uint32_t h32;
    if (state == NULL) {
        return 0u;
    }

    if (state->total_len_hi > 0u || state->total_len_lo >= 16u) {
        h32 = lz4f_rotl32(state->v1, 1u)
            + lz4f_rotl32(state->v2, 7u)
            + lz4f_rotl32(state->v3, 12u)
            + lz4f_rotl32(state->v4, 18u);
    } else {
        h32 = state->v3 + XXH_PRIME32_5;
    }

    h32 += state->total_len_lo;
    return xxh32_finalize(h32, state->mem, state->memsize);
}

WASM_EXPORT
int32_t xxh32_global_reset(uint32_t seed) {
    return xxh32_reset(&s_xxh_state, seed);
}

WASM_EXPORT
int32_t xxh32_global_update(const BYTE *input, uint32_t length) {
    return xxh32_update(&s_xxh_state, input, length);
}

WASM_EXPORT
uint32_t xxh32_global_digest(void) {
    return xxh32_digest(&s_xxh_state);
}

/* ======================================================================
 * LZ4 block format compressor and safe bounds-checked decompressor
 * ====================================================================== */

WASM_EXPORT
uint32_t lz4_compress_bound(uint32_t input_size) {
    uint32_t extra;
    if (input_size > LZ4_MAX_INPUT_SIZE) {
        return 0u;
    }
    extra = (input_size / 255u) + 16u;
    if (input_size > UINT32_MAX - extra) {
        return 0u;
    }
    return input_size + extra;
}

static int32_t lz4_emit_length(BYTE *dst, uint32_t dst_cap, uint32_t *op, uint32_t len) {
    while (len >= 255u) {
        if (*op >= dst_cap) {
            return LZ4F_ERR_OVERFLOW;
        }
        dst[(*op)++] = 255u;
        len -= 255u;
    }
    if (*op >= dst_cap) {
        return LZ4F_ERR_OVERFLOW;
    }
    dst[(*op)++] = (BYTE)len;
    return LZ4F_OK;
}

WASM_EXPORT
int32_t lz4_compress_block(const BYTE *src, uint32_t src_size, BYTE *dst, uint32_t dst_cap) {
    uint32_t ip = 0u;
    uint32_t anchor = 0u;
    uint32_t op = 0u;
    uint32_t mflimit;
    uint32_t matchlimit;

    if (src_size == 0u) {
        return 0;
    }
    if (src == NULL || dst == NULL) {
        return LZ4F_ERR_PARAM;
    }
    if (src_size > LZ4_MAX_INPUT_SIZE) {
        return LZ4F_ERR_INPUT_TOO_LARGE;
    }

    if (src_size < LZ4_MIN_INPUT_FOR_COMP) {
        uint32_t lit_len = src_size;
        uint32_t token_pos = op;
        if (op >= dst_cap) {
            return LZ4F_ERR_OVERFLOW;
        }
        op++;
        if (lit_len >= 15u) {
            dst[token_pos] = (BYTE)(15u << 4);
            if (lz4_emit_length(dst, dst_cap, &op, lit_len - 15u) != LZ4F_OK) {
                return LZ4F_ERR_OVERFLOW;
            }
        } else {
            dst[token_pos] = (BYTE)(lit_len << 4);
        }
        if (op > dst_cap || lit_len > dst_cap - op) {
            return LZ4F_ERR_OVERFLOW;
        }
        lz4f_copy_bytes(dst + op, src, lit_len);
        op += lit_len;
        return (int32_t)op;
    }

    lz4f_zero_hash_table();

    mflimit = src_size - LZ4_MF_LIMIT;
    matchlimit = src_size - LZ4_LAST_LITERALS;

    /* Prime hash table with position 0, then start scanning at 1. */
    s_hash_table[lz4_hash4(lz4f_read_le32(src))] = 1u;
    ip = 1u;

    while (ip < mflimit) {
        uint32_t cur = lz4f_read_le32(src + ip);
        uint32_t h = lz4_hash4(cur);
        uint32_t stored = s_hash_table[h];
        s_hash_table[h] = ip + 1u;

        if (stored != 0u) {
            uint32_t match_pos = stored - 1u;
            uint32_t distance = ip - match_pos;

            if (distance > 0u && distance <= LZ4_MAX_DISTANCE &&
                lz4f_read_le32(src + match_pos) == cur) {
                /* Found a match of at least 4 bytes. */
                uint32_t lit_len = ip - anchor;
                uint32_t token_pos = op;
                uint32_t match_len = LZ4_MIN_MATCH;
                uint32_t ml_code;

                if (op >= dst_cap) {
                    return LZ4F_ERR_OVERFLOW;
                }
                op++;

                /* Encode literal length. */
                if (lit_len >= 15u) {
                    dst[token_pos] = (BYTE)(15u << 4);
                    if (lz4_emit_length(dst, dst_cap, &op, lit_len - 15u) != LZ4F_OK) {
                        return LZ4F_ERR_OVERFLOW;
                    }
                } else {
                    dst[token_pos] = (BYTE)(lit_len << 4);
                }

                /* Copy literals. */
                if (op > dst_cap || lit_len > dst_cap - op) {
                    return LZ4F_ERR_OVERFLOW;
                }
                lz4f_copy_bytes(dst + op, src + anchor, lit_len);
                op += lit_len;

                /* Encode 16-bit LE offset. */
                if (op > dst_cap || dst_cap - op < 2u) {
                    return LZ4F_ERR_OVERFLOW;
                }
                lz4f_write_le16(dst + op, (uint16_t)distance);
                op += 2u;

                /* Extend match forward up to matchlimit. */
                while (ip + match_len < matchlimit &&
                       src[match_pos + match_len] == src[ip + match_len]) {
                    match_len++;
                }

                /* Encode match length (minus LZ4_MIN_MATCH). */
                ml_code = match_len - LZ4_MIN_MATCH;
                if (ml_code >= 15u) {
                    dst[token_pos] |= 15u;
                    if (lz4_emit_length(dst, dst_cap, &op, ml_code - 15u) != LZ4F_OK) {
                        return LZ4F_ERR_OVERFLOW;
                    }
                } else {
                    dst[token_pos] |= (BYTE)ml_code;
                }

                ip += match_len;
                anchor = ip;

                if (ip >= mflimit) {
                    break;
                }

                /* Record position just before new anchor in hash table. */
                if (ip >= 2u) {
                    s_hash_table[lz4_hash4(lz4f_read_le32(src + ip - 2u))] = (ip - 2u) + 1u;
                }
                continue;
            }
        }

        ip++;
    }

    /* Emit last literals sequence (no match offset). */
    {
        uint32_t last_lit_len = src_size - anchor;
        uint32_t token_pos = op;

        if (op >= dst_cap) {
            return LZ4F_ERR_OVERFLOW;
        }
        op++;

        if (last_lit_len >= 15u) {
            dst[token_pos] = (BYTE)(15u << 4);
            if (lz4_emit_length(dst, dst_cap, &op, last_lit_len - 15u) != LZ4F_OK) {
                return LZ4F_ERR_OVERFLOW;
            }
        } else {
            dst[token_pos] = (BYTE)(last_lit_len << 4);
        }

        if (op > dst_cap || last_lit_len > dst_cap - op) {
            return LZ4F_ERR_OVERFLOW;
        }
        lz4f_copy_bytes(dst + op, src + anchor, last_lit_len);
        op += last_lit_len;
    }

    return (int32_t)op;
}

WASM_EXPORT
int32_t lz4_decompress_block(const BYTE *src, uint32_t src_size, BYTE *dst, uint32_t dst_cap) {
    uint32_t ip = 0u;
    uint32_t op = 0u;

    if (src_size == 0u) {
        return 0;
    }
    if (src == NULL || dst == NULL) {
        return LZ4F_ERR_PARAM;
    }

    while (ip < src_size) {
        BYTE token = src[ip++];
        uint32_t lit_len = (uint32_t)(token >> 4);
        uint32_t match_len;
        uint32_t offset;
        uint32_t i;

        /* Decode extended literal length. */
        if (lit_len == 15u) {
            BYTE s;
            do {
                if (ip >= src_size) {
                    return LZ4F_ERR_TRUNCATED;
                }
                s = src[ip++];
                if (lit_len > UINT32_MAX - (uint32_t)s) {
                    return LZ4F_ERR_CORRUPT_BLOCK;
                }
                lit_len += (uint32_t)s;
            } while (s == 255u);
        }

        /* Bounds-check and copy literals. */
        if (lit_len > src_size - ip) {
            return LZ4F_ERR_TRUNCATED;
        }
        if (lit_len > dst_cap - op) {
            return LZ4F_ERR_OVERFLOW;
        }
        lz4f_copy_bytes(dst + op, src + ip, lit_len);
        ip += lit_len;
        op += lit_len;

        /* Last sequence ends after literals with no offset. */
        if (ip == src_size) {
            break;
        }

        /* Read 16-bit LE match offset. */
        if (src_size - ip < 2u) {
            return LZ4F_ERR_TRUNCATED;
        }
        offset = (uint32_t)lz4f_read_le16(src + ip);
        ip += 2u;

        if (offset == 0u || offset > op) {
            return LZ4F_ERR_CORRUPT_BLOCK;
        }

        /* Decode match length. */
        match_len = (uint32_t)(token & 0x0Fu);
        if (match_len == 15u) {
            BYTE s;
            do {
                if (ip >= src_size) {
                    return LZ4F_ERR_TRUNCATED;
                }
                s = src[ip++];
                if (match_len > UINT32_MAX - (uint32_t)s) {
                    return LZ4F_ERR_CORRUPT_BLOCK;
                }
                match_len += (uint32_t)s;
            } while (s == 255u);
        }
        if (match_len > UINT32_MAX - LZ4_MIN_MATCH) {
            return LZ4F_ERR_CORRUPT_BLOCK;
        }
        match_len += LZ4_MIN_MATCH;

        if (match_len > dst_cap - op) {
            return LZ4F_ERR_OVERFLOW;
        }

        /* Byte-by-byte overlapping copy handles offset == 1 RLE and periodic matches. */
        for (i = 0u; i < match_len; i++) {
            dst[op + i] = dst[op + i - offset];
            __asm__ volatile("" ::: "memory");
        }
        op += match_len;
    }

    return (int32_t)op;
}

/* ======================================================================
 * LZ4 frame format (magic 0x184D2204)
 * ====================================================================== */

WASM_EXPORT
BYTE lz4f_header_checksum(const BYTE *desc, uint32_t desc_len) {
    uint32_t h;
    if (desc == NULL && desc_len > 0u) {
        return 0u;
    }
    h = xxh32_one_shot(desc, desc_len, 0u);
    return (BYTE)((h >> 8) & 0xFFu);
}

WASM_EXPORT
uint32_t lz4f_block_max_size_from_id(uint32_t block_size_id) {
    switch (block_size_id) {
        case LZ4F_BSID_64KB:  return 65536u;
        case LZ4F_BSID_256KB: return 262144u;
        case LZ4F_BSID_1MB:   return 1048576u;
        case LZ4F_BSID_4MB:   return 4194304u;
        default:              return 0u;
    }
}

WASM_EXPORT
uint32_t lz4f_info_size(void) {
    return (uint32_t)sizeof(Lz4FrameInfo);
}

WASM_EXPORT
uint32_t lz4f_compress_frame_bound(
    uint32_t src_size,
    uint32_t block_size_id,
    uint32_t content_checksum,
    uint32_t block_checksum,
    uint32_t include_content_size
) {
    uint32_t bsid = (block_size_id == 0u) ? LZ4F_BSID_64KB : block_size_id;
    uint32_t block_max = lz4f_block_max_size_from_id(bsid);
    uint32_t header_len;
    uint32_t num_blocks;
    uint32_t per_block_overhead;
    uint32_t total;

    if (block_max == 0u || src_size > LZ4_MAX_INPUT_SIZE) {
        return 0u;
    }

    header_len = 7u + (include_content_size ? 8u : 0u);
    per_block_overhead = 4u + (block_checksum ? 4u : 0u);
    num_blocks = (src_size == 0u) ? 0u : ((src_size - 1u) / block_max) + 1u;

    total = header_len + 4u + (content_checksum ? 4u : 0u);
    if (num_blocks > 0u) {
        uint32_t block_overhead = num_blocks * per_block_overhead;
        if (src_size > UINT32_MAX - total || block_overhead > UINT32_MAX - total - src_size) {
            return 0u;
        }
        total += src_size + block_overhead;
    }
    return total;
}

WASM_EXPORT
int32_t lz4f_compress_frame(
    const BYTE *src,
    uint32_t src_size,
    BYTE *dst,
    uint32_t dst_cap,
    uint32_t block_size_id,
    uint32_t content_checksum,
    uint32_t block_checksum,
    uint32_t include_content_size
) {
    uint32_t bsid = (block_size_id == 0u) ? LZ4F_BSID_64KB : block_size_id;
    uint32_t block_max = lz4f_block_max_size_from_id(bsid);
    BYTE flg;
    BYTE bd;
    uint32_t op = 0u;
    uint32_t desc_start;
    uint32_t desc_len;
    uint32_t ip = 0u;
    uint32_t trailer_len;

    if (dst == NULL || (src == NULL && src_size > 0u)) {
        return LZ4F_ERR_PARAM;
    }
    if (block_max == 0u) {
        return LZ4F_ERR_PARAM;
    }
    if (src_size > LZ4_MAX_INPUT_SIZE) {
        return LZ4F_ERR_INPUT_TOO_LARGE;
    }

    flg = (BYTE)((LZ4F_VERSION << LZ4F_FLG_VERSION_SHIFT) | LZ4F_FLG_BLOCK_INDEP);
    if (block_checksum) {
        flg |= LZ4F_FLG_BLOCK_CHECKSUM;
    }
    if (include_content_size) {
        flg |= LZ4F_FLG_CONTENT_SIZE;
    }
    if (content_checksum) {
        flg |= LZ4F_FLG_CONTENT_CHECKSUM;
    }
    bd = (BYTE)((bsid << LZ4F_BD_BLOCK_MAX_SHIFT) & LZ4F_BD_BLOCK_MAX_MASK);

    /* Magic + FLG + BD + optional ContentSize(8) + HC(1). */
    desc_len = 2u + (include_content_size ? 8u : 0u);
    if (dst_cap < 4u + desc_len + 1u) {
        return LZ4F_ERR_OVERFLOW;
    }

    lz4f_write_le32(dst + op, LZ4F_MAGIC);
    op += 4u;
    desc_start = op;

    dst[op++] = flg;
    dst[op++] = bd;
    if (include_content_size) {
        lz4f_write_le32(dst + op, src_size);
        lz4f_write_le32(dst + op + 4u, 0u);
        op += 8u;
    }

    dst[op] = lz4f_header_checksum(dst + desc_start, desc_len);
    op++;

    /* Emit independent data blocks. */
    while (ip < src_size) {
        uint32_t remaining = src_size - ip;
        uint32_t chunk_len = (remaining < block_max) ? remaining : block_max;
        uint32_t block_hdr_pos = op;
        uint32_t block_data_pos;
        uint32_t avail_for_data;
        uint32_t stored_len;
        uint32_t block_hdr_val;
        int32_t comp_res;

        if (dst_cap - op < 4u) {
            return LZ4F_ERR_OVERFLOW;
        }
        op += 4u;
        block_data_pos = op;
        avail_for_data = dst_cap - op;

        /* Reserve space for optional block checksum. */
        if (block_checksum) {
            if (avail_for_data < 4u) {
                return LZ4F_ERR_OVERFLOW;
            }
            avail_for_data -= 4u;
        }

        /* Try compressing; fall back to uncompressed block if not smaller. */
        comp_res = lz4_compress_block(src + ip, chunk_len, dst + block_data_pos, avail_for_data);
        if (comp_res > 0 && (uint32_t)comp_res < chunk_len) {
            stored_len = (uint32_t)comp_res;
            block_hdr_val = stored_len;
        } else {
            if (avail_for_data < chunk_len) {
                return LZ4F_ERR_OVERFLOW;
            }
            lz4f_copy_bytes(dst + block_data_pos, src + ip, chunk_len);
            stored_len = chunk_len;
            block_hdr_val = LZ4F_BLOCK_UNCOMPRESSED | stored_len;
        }

        lz4f_write_le32(dst + block_hdr_pos, block_hdr_val);
        op += stored_len;

        if (block_checksum) {
            uint32_t bc = xxh32_one_shot(dst + block_data_pos, stored_len, 0u);
            lz4f_write_le32(dst + op, bc);
            op += 4u;
        }

        ip += chunk_len;
    }

    /* EndMark + optional Content Checksum. */
    trailer_len = 4u + (content_checksum ? 4u : 0u);
    if (dst_cap - op < trailer_len) {
        return LZ4F_ERR_OVERFLOW;
    }

    lz4f_write_le32(dst + op, LZ4F_ENDMARK);
    op += 4u;

    if (content_checksum) {
        uint32_t cc = xxh32_one_shot(src, src_size, 0u);
        lz4f_write_le32(dst + op, cc);
        op += 4u;
    }

    return (int32_t)op;
}

WASM_EXPORT
int32_t lz4f_get_frame_info(const BYTE *src, uint32_t src_size, Lz4FrameInfo *info) {
    uint32_t magic;
    BYTE flg;
    BYTE bd;
    uint32_t version;
    uint32_t block_indep;
    uint32_t block_checksum;
    uint32_t has_content_size;
    uint32_t content_checksum;
    uint32_t has_dict_id;
    uint32_t bsid;
    uint32_t block_max;
    uint32_t pos = 0u;
    uint32_t desc_start;
    uint32_t desc_len;
    uint32_t csize_lo = 0u;
    uint32_t csize_hi = 0u;
    uint32_t dict_id = 0u;
    BYTE expected_hc;
    BYTE actual_hc;

    if (src == NULL || info == NULL) {
        return LZ4F_ERR_PARAM;
    }
    if (src_size < 7u) {
        return LZ4F_ERR_TRUNCATED;
    }

    magic = lz4f_read_le32(src + pos);
    pos += 4u;
    if (magic != LZ4F_MAGIC) {
        return LZ4F_ERR_FORMAT;
    }

    desc_start = pos;
    flg = src[pos++];
    bd  = src[pos++];

    version = (uint32_t)((flg & LZ4F_FLG_VERSION_MASK) >> LZ4F_FLG_VERSION_SHIFT);
    if (version != LZ4F_VERSION) {
        return LZ4F_ERR_FORMAT;
    }
    if ((flg & LZ4F_FLG_RESERVED) != 0u || (bd & LZ4F_BD_RESERVED) != 0u) {
        return LZ4F_ERR_RESERVED;
    }

    block_indep      = (flg & LZ4F_FLG_BLOCK_INDEP) ? 1u : 0u;
    block_checksum   = (flg & LZ4F_FLG_BLOCK_CHECKSUM) ? 1u : 0u;
    has_content_size = (flg & LZ4F_FLG_CONTENT_SIZE) ? 1u : 0u;
    content_checksum = (flg & LZ4F_FLG_CONTENT_CHECKSUM) ? 1u : 0u;
    has_dict_id      = (flg & LZ4F_FLG_DICT_ID) ? 1u : 0u;

    bsid = (uint32_t)((bd & LZ4F_BD_BLOCK_MAX_MASK) >> LZ4F_BD_BLOCK_MAX_SHIFT);
    block_max = lz4f_block_max_size_from_id(bsid);
    if (block_max == 0u) {
        return LZ4F_ERR_FORMAT;
    }

    if (has_content_size) {
        if (src_size - pos < 8u) {
            return LZ4F_ERR_TRUNCATED;
        }
        csize_lo = lz4f_read_le32(src + pos);
        csize_hi = lz4f_read_le32(src + pos + 4u);
        pos += 8u;
    }

    if (has_dict_id) {
        if (src_size - pos < 4u) {
            return LZ4F_ERR_TRUNCATED;
        }
        dict_id = lz4f_read_le32(src + pos);
        pos += 4u;
    }

    if (src_size - pos < 1u) {
        return LZ4F_ERR_TRUNCATED;
    }

    desc_len = pos - desc_start;
    expected_hc = lz4f_header_checksum(src + desc_start, desc_len);
    actual_hc = src[pos++];
    if (actual_hc != expected_hc) {
        return LZ4F_ERR_HEADER_CHECKSUM;
    }

    info->version          = version;
    info->block_indep      = block_indep;
    info->block_checksum   = block_checksum;
    info->has_content_size = has_content_size;
    info->content_checksum = content_checksum;
    info->has_dict_id      = has_dict_id;
    info->block_size_id    = bsid;
    info->block_max_size   = block_max;
    info->header_len       = pos;
    info->content_size_lo  = csize_lo;
    info->content_size_hi  = csize_hi;
    info->dict_id          = dict_id;
    info->header_checksum  = (uint32_t)actual_hc;

    return LZ4F_OK;
}

WASM_EXPORT
int32_t lz4f_decompress_frame(const BYTE *src, uint32_t src_size, BYTE *dst, uint32_t dst_cap) {
    Lz4FrameInfo info;
    int32_t rc;
    uint32_t ip;
    uint32_t op = 0u;

    if (src == NULL || (dst == NULL && dst_cap > 0u)) {
        return LZ4F_ERR_PARAM;
    }

    rc = lz4f_get_frame_info(src, src_size, &info);
    if (rc != LZ4F_OK) {
        return rc;
    }

    if (!info.block_indep) {
        return LZ4F_ERR_UNSUPPORTED;
    }
    if (info.has_dict_id) {
        return LZ4F_ERR_UNSUPPORTED;
    }

    ip = info.header_len;

    for (;;) {
        uint32_t block_hdr;
        uint32_t is_uncompressed;
        uint32_t block_size;
        const BYTE *block_data;

        if (src_size - ip < 4u) {
            return LZ4F_ERR_TRUNCATED;
        }
        block_hdr = lz4f_read_le32(src + ip);
        ip += 4u;

        if (block_hdr == LZ4F_ENDMARK) {
            break;
        }

        is_uncompressed = (block_hdr & LZ4F_BLOCK_UNCOMPRESSED) ? 1u : 0u;
        block_size = block_hdr & LZ4F_BLOCK_SIZE_MASK;

        if (block_size > info.block_max_size) {
            return LZ4F_ERR_CORRUPT_BLOCK;
        }
        if (src_size - ip < block_size) {
            return LZ4F_ERR_TRUNCATED;
        }

        block_data = src + ip;
        ip += block_size;

        if (info.block_checksum) {
            uint32_t expected_bc;
            uint32_t actual_bc;
            if (src_size - ip < 4u) {
                return LZ4F_ERR_TRUNCATED;
            }
            expected_bc = lz4f_read_le32(src + ip);
            ip += 4u;
            actual_bc = xxh32_one_shot(block_data, block_size, 0u);
            if (actual_bc != expected_bc) {
                return LZ4F_ERR_BLOCK_CHECKSUM;
            }
        }

        if (is_uncompressed) {
            if (block_size > dst_cap - op) {
                return LZ4F_ERR_OVERFLOW;
            }
            if (block_size > 0u) {
                lz4f_copy_bytes(dst + op, block_data, block_size);
                op += block_size;
            }
        } else {
            int32_t dec_res = lz4_decompress_block(block_data, block_size, dst + op, dst_cap - op);
            if (dec_res < 0) {
                return dec_res;
            }
            op += (uint32_t)dec_res;
        }
    }

    if (info.content_checksum) {
        uint32_t expected_cc;
        uint32_t actual_cc;
        if (src_size - ip < 4u) {
            return LZ4F_ERR_TRUNCATED;
        }
        expected_cc = lz4f_read_le32(src + ip);
        ip += 4u;
        actual_cc = xxh32_one_shot(dst, op, 0u);
        if (actual_cc != expected_cc) {
            return LZ4F_ERR_CONTENT_CHECKSUM;
        }
    }

    if (info.has_content_size) {
        if (info.content_size_hi != 0u || info.content_size_lo != op) {
            return LZ4F_ERR_CONTENT_SIZE;
        }
    }

    return (int32_t)op;
}

/* ---- Static scratch buffer helpers ---- */

WASM_EXPORT
BYTE *lz4f_scratch_ptr(void) {
    return s_scratch;
}

WASM_EXPORT
uint32_t lz4f_scratch_size(void) {
    return LZ4F_SCRATCH_SIZE;
}
