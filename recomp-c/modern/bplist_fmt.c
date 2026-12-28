/*
 * Standalone wasm32 Apple Binary Property List (bplist00) parser, validator,
 * object walker, and dictionary ASCII-key lookup.
 *
 * Format specification:
 *   - Apple CoreFoundation CFBinaryPList.c (bplist00):
 *       * 8-byte header magic: "bplist00"
 *       * Variable-length object stream with marker byte (hi nibble type,
 *         lo nibble info / inline count, 0x0F extended int length)
 *       * Object types: null (0x00), false (0x08), true (0x09), fill (0x0F),
 *         int 1/2/4/8/16-byte BE (0x10..0x14), real float32/float64 BE
 *         (0x22..0x23), date float64 BE seconds since 2001-01-01T00:00:00Z
 *         (0x33), data (0x40), ASCII string (0x50), UTF-16BE string (0x60),
 *         UID 1..16-byte BE (0x80..0x8F), array (0xA0), set (0xC0),
 *         dict (0xD0)
 *       * Offset table of numObjects big-endian offsets of width offsetIntSize
 *       * 32-byte trailer: 6 unused bytes, offsetIntSize (u8),
 *         objectRefSize (u8), numObjects (u64 BE), topObject (u64 BE),
 *         offsetTableOffset (u64 BE)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 warnings (-Wall -Wextra -Werror),
 *     0 imports.
 *   - Iterative container walker with cycle and depth guards (no recursion).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - No libc memcpy/memset/memcmp imports.
 *   - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and constants ---- */

#define BPLIST_ABI_VERSION          0x00010000u
#define BPLIST_HEADER_SIZE          8u
#define BPLIST_TRAILER_SIZE         32u
#define BPLIST_MIN_SIZE             (BPLIST_HEADER_SIZE + BPLIST_TRAILER_SIZE)
#define BPLIST_APPLE_EPOCH_OFFSET   978307200.0 /* 2001-01-01 minus 1970-01-01 */

#define BPLIST_IN_BUF_SIZE          65536u
#define BPLIST_OUT_BUF_SIZE         16384u
#define BPLIST_DEFAULT_MAX_DEPTH    64u
#define BPLIST_HARD_MAX_DEPTH       256u
#define BPLIST_MAX_VISIT_TRACKED    65536u

/* ---- Decoded object type tags ---- */

#define BPLIST_TYPE_INVALID         0u
#define BPLIST_TYPE_NULL            1u
#define BPLIST_TYPE_FALSE           2u
#define BPLIST_TYPE_TRUE            3u
#define BPLIST_TYPE_FILL            4u
#define BPLIST_TYPE_INT             5u
#define BPLIST_TYPE_REAL            6u
#define BPLIST_TYPE_DATE            7u
#define BPLIST_TYPE_DATA            8u
#define BPLIST_TYPE_ASCII           9u
#define BPLIST_TYPE_UTF16BE         10u
#define BPLIST_TYPE_UID             11u
#define BPLIST_TYPE_ARRAY           12u
#define BPLIST_TYPE_SET             13u
#define BPLIST_TYPE_DICT            14u

/* ---- Walk flags ---- */

#define BPLIST_WALK_NONE            0x00u
#define BPLIST_WALK_STRICT_KEYS     0x01u /* require dict keys to be strings */
#define BPLIST_WALK_CHECK_ALL_OFFS  0x02u /* validate every offset table slot */

/* ---- Error codes ---- */

#define BPLIST_OK                   0
#define BPLIST_ERR_NULL             (-1)
#define BPLIST_ERR_TRUNCATED        (-2)
#define BPLIST_ERR_BAD_MAGIC        (-3)
#define BPLIST_ERR_BAD_TRAILER      (-4)
#define BPLIST_ERR_BAD_OFFSET_TABLE (-5)
#define BPLIST_ERR_BAD_OFFSET       (-6)
#define BPLIST_ERR_BAD_REF          (-7)
#define BPLIST_ERR_BAD_MARKER       (-8)
#define BPLIST_ERR_BAD_LENGTH       (-9)
#define BPLIST_ERR_OVERFLOW         (-10)
#define BPLIST_ERR_TYPE_MISMATCH    (-11)
#define BPLIST_ERR_DEPTH            (-12)
#define BPLIST_ERR_CYCLE            (-13)
#define BPLIST_ERR_NOT_FOUND        (-14)
#define BPLIST_ERR_BUF_FULL         (-15)
#define BPLIST_ERR_BAD_INDEX        (-16)
#define BPLIST_ERR_INVALID_KEY_TYPE (-17)
#define BPLIST_ERR_NOT_PARSED       (-18)
#define BPLIST_ERR_BAD_UTF16        (-19)

/* ---- Internal visit states ---- */

#define BPLIST_VISIT_UNVISITED      0u
#define BPLIST_VISIT_VISITING       1u
#define BPLIST_VISIT_DONE           2u

/* ---- Parsed context and descriptor structs ---- */

typedef struct BplistContext {
    uint32_t valid;
    uint32_t data_len;
    uint32_t offset_int_size;
    uint32_t object_ref_size;
    uint64_t num_objects;
    uint64_t top_object;
    uint64_t offset_table_offset;
    uint64_t offset_table_bytes;
} BplistContext;

typedef struct BplistObject {
    uint32_t type;        /* BPLIST_TYPE_* */
    uint32_t marker;      /* raw marker byte */
    uint32_t start_off;   /* byte offset of marker in file */
    uint32_t payload_off; /* byte offset of payload (or refs for containers) */
    uint32_t byte_len;    /* raw payload byte length (or byte count for int/real/uid) */
    uint64_t count;       /* element/pair count for array/set/dict, char count for strings, byte len for data */
    uint64_t val_hi;      /* high 64 bits for 16-byte int/uid */
    uint64_t val_lo;      /* low 64 bits for int/uid, raw float/double bits for real/date */
} BplistObject;

typedef struct BplistWalkFrame {
    uint64_t obj_idx;
    uint32_t kind;        /* BPLIST_TYPE_ARRAY, BPLIST_TYPE_SET, or BPLIST_TYPE_DICT */
    uint32_t refs_off;    /* start byte offset of object refs */
    uint64_t total_refs;  /* count for array/set, 2*count for dict */
    uint64_t next_ref;    /* index of next ref to descend into */
} BplistWalkFrame;

/* ---- Static buffers and module state ---- */

static BYTE g_in_buf[BPLIST_IN_BUF_SIZE];
static BYTE g_out_buf[BPLIST_OUT_BUF_SIZE];
static BplistWalkFrame g_walk_stack[BPLIST_HARD_MAX_DEPTH];
static BYTE g_visit_state[BPLIST_MAX_VISIT_TRACKED];

static BplistContext g_ctx;
static BplistObject g_cur_obj;
static int32_t g_last_err = BPLIST_OK;
static uint32_t g_last_err_obj = 0u;
static uint32_t g_last_max_depth = 0u;
static uint32_t g_last_visited = 0u;
static uint32_t g_last_out_len = 0u;

/* ---- Freestanding helpers (no libc imports) ---- */

static void bp_zero(BYTE *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void bp_copy(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t bp_read_be32(const BYTE *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static uint64_t bp_read_be64(const BYTE *p) {
    return ((uint64_t)p[0] << 56) |
           ((uint64_t)p[1] << 48) |
           ((uint64_t)p[2] << 40) |
           ((uint64_t)p[3] << 32) |
           ((uint64_t)p[4] << 24) |
           ((uint64_t)p[5] << 16) |
           ((uint64_t)p[6] << 8)  |
           ((uint64_t)p[7]);
}

static uint64_t bp_read_uint_be(const BYTE *p, uint32_t nbytes) {
    uint64_t v = 0u;
    uint32_t i;
    for (i = 0u; i < nbytes; i++) {
        v = (v << 8) | (uint64_t)p[i];
    }
    return v;
}

static float bp_bits_to_f32(uint32_t bits) {
    union {
        uint32_t u;
        float f;
    } conv;
    conv.u = bits;
    return conv.f;
}

static double bp_bits_to_f64(uint64_t bits) {
    union {
        uint64_t u;
        double d;
    } conv;
    conv.u = bits;
    return conv.d;
}

static int32_t bp_fail(int32_t code, uint32_t obj_idx) {
    g_last_err = code;
    g_last_err_obj = obj_idx;
    return code;
}

static int32_t bp_add_u64_ovf(uint64_t a, uint64_t b, uint64_t *out) {
    if (b > UINT64_MAX - a) {
        return 1;
    }
    *out = a + b;
    return 0;
}

static int32_t bp_mul_u64_ovf(uint64_t a, uint64_t b, uint64_t *out) {
    uint64_t a_hi = a >> 32;
    uint64_t a_lo = a & 0xFFFFFFFFULL;
    uint64_t b_hi = b >> 32;
    uint64_t b_lo = b & 0xFFFFFFFFULL;
    uint64_t mid1, mid2, lo, mid_sum, carry;

    if (a_hi != 0u && b_hi != 0u) {
        return 1;
    }
    mid1 = a_hi * b_lo;
    mid2 = a_lo * b_hi;
    if (mid1 > 0xFFFFFFFFULL || mid2 > 0xFFFFFFFFULL) {
        return 1;
    }
    mid_sum = mid1 + mid2;
    if (mid_sum > 0xFFFFFFFFULL) {
        return 1;
    }
    lo = a_lo * b_lo;
    carry = mid_sum << 32;
    if (carry > UINT64_MAX - lo) {
        return 1;
    }
    *out = lo + carry;
    return 0;
}

/* ---- Core internal validators and decoders ---- */

static int32_t bp_check_magic(const BYTE *data, uint32_t len) {
    static const BYTE magic[BPLIST_HEADER_SIZE] = {
        'b', 'p', 'l', 'i', 's', 't', '0', '0'
    };
    uint32_t i;
    if (data == NULL) {
        return BPLIST_ERR_NULL;
    }
    if (len < BPLIST_HEADER_SIZE) {
        return BPLIST_ERR_TRUNCATED;
    }
    for (i = 0u; i < BPLIST_HEADER_SIZE; i++) {
        if (data[i] != magic[i]) {
            return BPLIST_ERR_BAD_MAGIC;
        }
    }
    return BPLIST_OK;
}

static int32_t bp_parse_header_trailer(const BYTE *data, uint32_t len, BplistContext *ctx) {
    const BYTE *tr;
    uint32_t off_size;
    uint32_t ref_size;
    uint64_t num_objs;
    uint64_t top_obj;
    uint64_t off_table_off;
    uint64_t off_table_bytes;
    uint64_t off_table_end;
    uint64_t trailer_start;
    int32_t rc;

    rc = bp_check_magic(data, len);
    if (rc != BPLIST_OK) {
        return rc;
    }
    if (len < BPLIST_MIN_SIZE) {
        return BPLIST_ERR_TRUNCATED;
    }

    trailer_start = (uint64_t)(len - BPLIST_TRAILER_SIZE);
    tr = data + (len - BPLIST_TRAILER_SIZE);

    off_size = (uint32_t)tr[6];
    ref_size = (uint32_t)tr[7];
    num_objs = bp_read_be64(tr + 8);
    top_obj = bp_read_be64(tr + 16);
    off_table_off = bp_read_be64(tr + 24);

    if (off_size < 1u || off_size > 8u) {
        return BPLIST_ERR_BAD_TRAILER;
    }
    if (ref_size < 1u || ref_size > 8u) {
        return BPLIST_ERR_BAD_TRAILER;
    }
    if (num_objs == 0u) {
        return BPLIST_ERR_BAD_TRAILER;
    }
    if (top_obj >= num_objs) {
        return BPLIST_ERR_BAD_TRAILER;
    }

    /* Check that objectRefSize can represent the largest object index. */
    if (ref_size < 8u) {
        uint64_t max_ref = (1ULL << (ref_size * 8u)) - 1ULL;
        if (num_objs - 1ULL > max_ref) {
            return BPLIST_ERR_BAD_TRAILER;
        }
    }

    if (off_table_off < BPLIST_HEADER_SIZE || off_table_off > trailer_start) {
        return BPLIST_ERR_BAD_OFFSET_TABLE;
    }

    if (bp_mul_u64_ovf(num_objs, (uint64_t)off_size, &off_table_bytes)) {
        return BPLIST_ERR_OVERFLOW;
    }
    if (bp_add_u64_ovf(off_table_off, off_table_bytes, &off_table_end)) {
        return BPLIST_ERR_OVERFLOW;
    }
    if (off_table_end > trailer_start) {
        return BPLIST_ERR_BAD_OFFSET_TABLE;
    }

    /* Check that offsetIntSize can represent the maximum object offset. */
    if (off_size < 8u && off_table_off > 0u) {
        uint64_t max_off = (1ULL << (off_size * 8u)) - 1ULL;
        if (off_table_off - 1ULL > max_off) {
            return BPLIST_ERR_BAD_OFFSET_TABLE;
        }
    }

    ctx->valid = 1u;
    ctx->data_len = len;
    ctx->offset_int_size = off_size;
    ctx->object_ref_size = ref_size;
    ctx->num_objects = num_objs;
    ctx->top_object = top_obj;
    ctx->offset_table_offset = off_table_off;
    ctx->offset_table_bytes = off_table_bytes;
    return BPLIST_OK;
}

static int32_t bp_get_offset(const BYTE *data, const BplistContext *ctx,
                             uint64_t obj_idx, uint32_t *out_off) {
    uint64_t entry_pos;
    uint64_t obj_off;

    if (!ctx->valid) {
        return BPLIST_ERR_NOT_PARSED;
    }
    if (obj_idx >= ctx->num_objects) {
        return BPLIST_ERR_BAD_REF;
    }
    entry_pos = ctx->offset_table_offset + obj_idx * (uint64_t)ctx->offset_int_size;
    obj_off = bp_read_uint_be(data + (uint32_t)entry_pos, ctx->offset_int_size);
    if (obj_off < BPLIST_HEADER_SIZE || obj_off >= ctx->offset_table_offset) {
        return BPLIST_ERR_BAD_OFFSET;
    }
    *out_off = (uint32_t)obj_off;
    return BPLIST_OK;
}

static int32_t bp_read_length(const BYTE *data, uint64_t limit, uint32_t marker_off,
                              uint32_t info, uint64_t *out_len, uint32_t *out_payload_off) {
    uint32_t pos = marker_off + 1u;
    uint32_t len_marker;
    uint32_t len_info;
    uint32_t nbytes;

    if (info < 0x0Fu) {
        if ((uint64_t)pos > limit) {
            return BPLIST_ERR_TRUNCATED;
        }
        *out_len = (uint64_t)info;
        *out_payload_off = pos;
        return BPLIST_OK;
    }

    if ((uint64_t)pos >= limit) {
        return BPLIST_ERR_TRUNCATED;
    }
    len_marker = (uint32_t)data[pos];
    if ((len_marker & 0xF0u) != 0x10u) {
        return BPLIST_ERR_BAD_LENGTH;
    }
    len_info = len_marker & 0x0Fu;
    if (len_info > 4u) {
        return BPLIST_ERR_BAD_LENGTH;
    }
    nbytes = 1u << len_info;
    pos += 1u;
    if ((uint64_t)pos + (uint64_t)nbytes > limit) {
        return BPLIST_ERR_TRUNCATED;
    }

    if (nbytes == 16u) {
        uint64_t hi = bp_read_be64(data + pos);
        uint64_t lo = bp_read_be64(data + pos + 8u);
        /* Negative or >64-bit length is invalid. */
        if (hi != 0u) {
            return BPLIST_ERR_OVERFLOW;
        }
        *out_len = lo;
    } else {
        *out_len = bp_read_uint_be(data + pos, nbytes);
    }
    *out_payload_off = pos + nbytes;
    return BPLIST_OK;
}

static int32_t bp_decode_object_at(const BYTE *data, const BplistContext *ctx,
                                   uint64_t obj_idx, BplistObject *out) {
    uint32_t off = 0u;
    uint64_t limit;
    uint32_t marker;
    uint32_t hi;
    uint32_t info;
    uint32_t nbytes;
    uint32_t payload_off;
    uint64_t count;
    uint64_t byte_len;
    uint64_t end_pos;
    int32_t rc;

    rc = bp_get_offset(data, ctx, obj_idx, &off);
    if (rc != BPLIST_OK) {
        return rc;
    }

    limit = ctx->offset_table_offset;
    marker = (uint32_t)data[off];
    hi = marker & 0xF0u;
    info = marker & 0x0Fu;

    out->type = BPLIST_TYPE_INVALID;
    out->marker = marker;
    out->start_off = off;
    out->payload_off = off + 1u;
    out->byte_len = 0u;
    out->count = 0u;
    out->val_hi = 0u;
    out->val_lo = 0u;

    switch (hi) {
        case 0x00u:
            if (info == 0x00u) {
                out->type = BPLIST_TYPE_NULL;
                return BPLIST_OK;
            }
            if (info == 0x08u) {
                out->type = BPLIST_TYPE_FALSE;
                return BPLIST_OK;
            }
            if (info == 0x09u) {
                out->type = BPLIST_TYPE_TRUE;
                return BPLIST_OK;
            }
            if (info == 0x0Fu) {
                out->type = BPLIST_TYPE_FILL;
                return BPLIST_OK;
            }
            return BPLIST_ERR_BAD_MARKER;

        case 0x10u: /* integer: 1, 2, 4, 8, or 16 bytes BE */
            if (info > 4u) {
                return BPLIST_ERR_BAD_MARKER;
            }
            nbytes = 1u << info;
            if ((uint64_t)(off + 1u) + (uint64_t)nbytes > limit) {
                return BPLIST_ERR_TRUNCATED;
            }
            out->type = BPLIST_TYPE_INT;
            out->byte_len = nbytes;
            if (nbytes == 16u) {
                out->val_hi = bp_read_be64(data + off + 1u);
                out->val_lo = bp_read_be64(data + off + 9u);
            } else {
                out->val_lo = bp_read_uint_be(data + off + 1u, nbytes);
            }
            return BPLIST_OK;

        case 0x20u: /* real: float32 (0x22) or float64 (0x23) BE */
            if (info != 2u && info != 3u) {
                return BPLIST_ERR_BAD_MARKER;
            }
            nbytes = 1u << info;
            if ((uint64_t)(off + 1u) + (uint64_t)nbytes > limit) {
                return BPLIST_ERR_TRUNCATED;
            }
            out->type = BPLIST_TYPE_REAL;
            out->byte_len = nbytes;
            if (nbytes == 4u) {
                out->val_lo = (uint64_t)bp_read_be32(data + off + 1u);
            } else {
                out->val_lo = bp_read_be64(data + off + 1u);
            }
            return BPLIST_OK;

        case 0x30u: /* date: 8-byte IEEE-754 double BE, Apple epoch 2001-01-01 */
            if (info != 3u) {
                return BPLIST_ERR_BAD_MARKER;
            }
            if ((uint64_t)(off + 1u) + 8ULL > limit) {
                return BPLIST_ERR_TRUNCATED;
            }
            out->type = BPLIST_TYPE_DATE;
            out->byte_len = 8u;
            out->val_lo = bp_read_be64(data + off + 1u);
            return BPLIST_OK;

        case 0x40u: /* data */
            rc = bp_read_length(data, limit, off, info, &count, &payload_off);
            if (rc != BPLIST_OK) {
                return rc;
            }
            if (bp_add_u64_ovf((uint64_t)payload_off, count, &end_pos) || end_pos > limit) {
                return BPLIST_ERR_TRUNCATED;
            }
            out->type = BPLIST_TYPE_DATA;
            out->payload_off = payload_off;
            out->count = count;
            out->byte_len = (uint32_t)count;
            return BPLIST_OK;

        case 0x50u: /* ASCII string */
            rc = bp_read_length(data, limit, off, info, &count, &payload_off);
            if (rc != BPLIST_OK) {
                return rc;
            }
            if (bp_add_u64_ovf((uint64_t)payload_off, count, &end_pos) || end_pos > limit) {
                return BPLIST_ERR_TRUNCATED;
            }
            out->type = BPLIST_TYPE_ASCII;
            out->payload_off = payload_off;
            out->count = count;
            out->byte_len = (uint32_t)count;
            return BPLIST_OK;

        case 0x60u: /* UTF-16BE string: count is number of 16-bit code units */
            rc = bp_read_length(data, limit, off, info, &count, &payload_off);
            if (rc != BPLIST_OK) {
                return rc;
            }
            if (bp_mul_u64_ovf(count, 2ULL, &byte_len)) {
                return BPLIST_ERR_OVERFLOW;
            }
            if (bp_add_u64_ovf((uint64_t)payload_off, byte_len, &end_pos) || end_pos > limit) {
                return BPLIST_ERR_TRUNCATED;
            }
            out->type = BPLIST_TYPE_UTF16BE;
            out->payload_off = payload_off;
            out->count = count;
            out->byte_len = (uint32_t)byte_len;
            return BPLIST_OK;

        case 0x80u: /* UID: info + 1 bytes BE (1..16) */
            nbytes = info + 1u;
            if ((uint64_t)(off + 1u) + (uint64_t)nbytes > limit) {
                return BPLIST_ERR_TRUNCATED;
            }
            out->type = BPLIST_TYPE_UID;
            out->byte_len = nbytes;
            if (nbytes > 8u) {
                uint32_t hi_len = nbytes - 8u;
                out->val_hi = bp_read_uint_be(data + off + 1u, hi_len);
                out->val_lo = bp_read_be64(data + off + 1u + hi_len);
            } else {
                out->val_lo = bp_read_uint_be(data + off + 1u, nbytes);
            }
            return BPLIST_OK;

        case 0xA0u: /* array */
        case 0xC0u: /* set */
            rc = bp_read_length(data, limit, off, info, &count, &payload_off);
            if (rc != BPLIST_OK) {
                return rc;
            }
            if (bp_mul_u64_ovf(count, (uint64_t)ctx->object_ref_size, &byte_len)) {
                return BPLIST_ERR_OVERFLOW;
            }
            if (bp_add_u64_ovf((uint64_t)payload_off, byte_len, &end_pos) || end_pos > limit) {
                return BPLIST_ERR_TRUNCATED;
            }
            out->type = (hi == 0xA0u) ? BPLIST_TYPE_ARRAY : BPLIST_TYPE_SET;
            out->payload_off = payload_off;
            out->count = count;
            out->byte_len = (uint32_t)byte_len;
            return BPLIST_OK;

        case 0xD0u: /* dict: count key refs followed by count value refs */
            rc = bp_read_length(data, limit, off, info, &count, &payload_off);
            if (rc != BPLIST_OK) {
                return rc;
            }
            if (bp_mul_u64_ovf(count, 2ULL, &byte_len)) {
                return BPLIST_ERR_OVERFLOW;
            }
            if (bp_mul_u64_ovf(byte_len, (uint64_t)ctx->object_ref_size, &byte_len)) {
                return BPLIST_ERR_OVERFLOW;
            }
            if (bp_add_u64_ovf((uint64_t)payload_off, byte_len, &end_pos) || end_pos > limit) {
                return BPLIST_ERR_TRUNCATED;
            }
            out->type = BPLIST_TYPE_DICT;
            out->payload_off = payload_off;
            out->count = count;
            out->byte_len = (uint32_t)byte_len;
            return BPLIST_OK;

        default:
            return BPLIST_ERR_BAD_MARKER;
    }
}

static int32_t bp_read_ref(const BYTE *data, const BplistContext *ctx,
                           uint32_t refs_off, uint64_t ref_slot, uint64_t *out_idx) {
    uint64_t pos;
    uint64_t idx;

    if (bp_mul_u64_ovf(ref_slot, (uint64_t)ctx->object_ref_size, &pos) ||
        bp_add_u64_ovf((uint64_t)refs_off, pos, &pos) ||
        pos + (uint64_t)ctx->object_ref_size > ctx->offset_table_offset) {
        return BPLIST_ERR_TRUNCATED;
    }

    idx = bp_read_uint_be(data + (uint32_t)pos, ctx->object_ref_size);
    if (idx >= ctx->num_objects) {
        return BPLIST_ERR_BAD_REF;
    }
    *out_idx = idx;
    return BPLIST_OK;
}

static int32_t bp_key_matches_ascii(const BYTE *data, const BplistObject *key_obj,
                                    const BYTE *key, uint32_t key_len) {
    uint32_t i;
    if (key_obj->type == BPLIST_TYPE_ASCII) {
        if (key_obj->count != (uint64_t)key_len) {
            return 0;
        }
        for (i = 0u; i < key_len; i++) {
            if (data[key_obj->payload_off + i] != key[i]) {
                return 0;
            }
        }
        return 1;
    }
    if (key_obj->type == BPLIST_TYPE_UTF16BE) {
        if (key_obj->count != (uint64_t)key_len) {
            return 0;
        }
        for (i = 0u; i < key_len; i++) {
            uint32_t p = key_obj->payload_off + i * 2u;
            uint32_t cu = ((uint32_t)data[p] << 8) | (uint32_t)data[p + 1u];
            if (cu >= 0x80u || (BYTE)cu != key[i]) {
                return 0;
            }
        }
        return 1;
    }
    return 0;
}

static uint32_t bp_stack_contains(uint32_t sp, uint64_t obj_idx) {
    uint32_t i;
    for (i = 0u; i < sp; i++) {
        if (g_walk_stack[i].obj_idx == obj_idx) {
            return 1u;
        }
    }
    return 0u;
}

static int32_t bp_walk_tree(const BYTE *data, const BplistContext *ctx,
                            uint64_t root_idx, uint32_t max_depth, uint32_t flags) {
    uint32_t sp = 0u;
    uint32_t visited = 0u;
    uint32_t max_seen_depth = 0u;
    uint32_t use_visit_table = (ctx->num_objects <= (uint64_t)BPLIST_MAX_VISIT_TRACKED) ? 1u : 0u;
    uint64_t cur_idx = root_idx;
    uint32_t descending = 1u;
    BplistObject obj;
    int32_t rc;

    if (max_depth == 0u || max_depth > BPLIST_HARD_MAX_DEPTH) {
        max_depth = BPLIST_DEFAULT_MAX_DEPTH;
    }

    if (flags & BPLIST_WALK_CHECK_ALL_OFFS) {
        uint64_t i;
        uint32_t off_tmp = 0u;
        for (i = 0u; i < ctx->num_objects; i++) {
            rc = bp_get_offset(data, ctx, i, &off_tmp);
            if (rc != BPLIST_OK) {
                return bp_fail(rc, (uint32_t)i);
            }
        }
    }

    if (use_visit_table) {
        bp_zero(g_visit_state, (uint32_t)ctx->num_objects);
    }

    g_last_max_depth = 0u;
    g_last_visited = 0u;

    for (;;) {
        if (descending) {
            if (use_visit_table) {
                BYTE st = g_visit_state[(uint32_t)cur_idx];
                if (st == BPLIST_VISIT_VISITING) {
                    return bp_fail(BPLIST_ERR_CYCLE, (uint32_t)cur_idx);
                }
                if (st == BPLIST_VISIT_DONE) {
                    descending = 0u;
                    continue;
                }
            } else if (bp_stack_contains(sp, cur_idx)) {
                return bp_fail(BPLIST_ERR_CYCLE, (uint32_t)cur_idx);
            }

            rc = bp_decode_object_at(data, ctx, cur_idx, &obj);
            if (rc != BPLIST_OK) {
                return bp_fail(rc, (uint32_t)cur_idx);
            }

            visited += 1u;
            if (sp > max_seen_depth) {
                max_seen_depth = sp;
            }

            if (obj.type == BPLIST_TYPE_ARRAY ||
                obj.type == BPLIST_TYPE_SET ||
                obj.type == BPLIST_TYPE_DICT) {
                uint64_t total_refs = (obj.type == BPLIST_TYPE_DICT) ? (obj.count * 2ULL) : obj.count;
                if (total_refs > 0u) {
                    if (sp + 1u > max_depth) {
                        return bp_fail(BPLIST_ERR_DEPTH, (uint32_t)cur_idx);
                    }
                    if (use_visit_table) {
                        g_visit_state[(uint32_t)cur_idx] = BPLIST_VISIT_VISITING;
                    }
                    g_walk_stack[sp].obj_idx = cur_idx;
                    g_walk_stack[sp].kind = obj.type;
                    g_walk_stack[sp].refs_off = obj.payload_off;
                    g_walk_stack[sp].total_refs = total_refs;
                    g_walk_stack[sp].next_ref = 0u;
                    sp += 1u;
                    if (sp > max_seen_depth) {
                        max_seen_depth = sp;
                    }
                } else if (use_visit_table) {
                    g_visit_state[(uint32_t)cur_idx] = BPLIST_VISIT_DONE;
                }
            } else if (use_visit_table) {
                g_visit_state[(uint32_t)cur_idx] = BPLIST_VISIT_DONE;
            }
            descending = 0u;
        } else {
            BplistWalkFrame *fr;
            uint64_t child_idx = 0u;
            uint64_t slot;

            if (sp == 0u) {
                break;
            }
            fr = &g_walk_stack[sp - 1u];
            if (fr->next_ref >= fr->total_refs) {
                if (use_visit_table) {
                    g_visit_state[(uint32_t)fr->obj_idx] = BPLIST_VISIT_DONE;
                }
                sp -= 1u;
                continue;
            }

            slot = fr->next_ref;
            fr->next_ref += 1u;

            rc = bp_read_ref(data, ctx, fr->refs_off, slot, &child_idx);
            if (rc != BPLIST_OK) {
                return bp_fail(rc, (uint32_t)fr->obj_idx);
            }

            if ((flags & BPLIST_WALK_STRICT_KEYS) &&
                fr->kind == BPLIST_TYPE_DICT &&
                slot < (fr->total_refs / 2ULL)) {
                BplistObject key_obj;
                rc = bp_decode_object_at(data, ctx, child_idx, &key_obj);
                if (rc != BPLIST_OK) {
                    return bp_fail(rc, (uint32_t)child_idx);
                }
                if (key_obj.type != BPLIST_TYPE_ASCII &&
                    key_obj.type != BPLIST_TYPE_UTF16BE) {
                    return bp_fail(BPLIST_ERR_INVALID_KEY_TYPE, (uint32_t)child_idx);
                }
            }

            cur_idx = child_idx;
            descending = 1u;
        }
    }

    g_last_max_depth = max_seen_depth;
    g_last_visited = visited;
    g_last_err = BPLIST_OK;
    g_last_err_obj = 0u;
    return (int32_t)visited;
}

static int32_t bp_encode_utf8(uint32_t cp, BYTE *out, uint32_t cap, uint32_t *pos) {
    uint32_t p = *pos;
    if (cp < 0x80u) {
        if (p + 1u > cap) {
            return BPLIST_ERR_BUF_FULL;
        }
        out[p++] = (BYTE)cp;
    } else if (cp < 0x800u) {
        if (p + 2u > cap) {
            return BPLIST_ERR_BUF_FULL;
        }
        out[p++] = (BYTE)(0xC0u | (cp >> 6));
        out[p++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else if (cp < 0x10000u) {
        if (p + 3u > cap) {
            return BPLIST_ERR_BUF_FULL;
        }
        out[p++] = (BYTE)(0xE0u | (cp >> 12));
        out[p++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[p++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else if (cp <= 0x10FFFFu) {
        if (p + 4u > cap) {
            return BPLIST_ERR_BUF_FULL;
        }
        out[p++] = (BYTE)(0xF0u | (cp >> 18));
        out[p++] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
        out[p++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[p++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else {
        return BPLIST_ERR_BAD_UTF16;
    }
    *pos = p;
    return BPLIST_OK;
}

/* ---- Exported API ---- */

WASM_EXPORT uint32_t bplist_abi_version(void) {
    return BPLIST_ABI_VERSION;
}

WASM_EXPORT BYTE *bplist_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT uint32_t bplist_get_in_buf_size(void) {
    return BPLIST_IN_BUF_SIZE;
}

WASM_EXPORT BYTE *bplist_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t bplist_get_out_buf_size(void) {
    return BPLIST_OUT_BUF_SIZE;
}

WASM_EXPORT uint32_t bplist_get_out_len(void) {
    return g_last_out_len;
}

WASM_EXPORT int32_t bplist_last_error(void) {
    return g_last_err;
}

WASM_EXPORT uint32_t bplist_last_error_obj(void) {
    return g_last_err_obj;
}

WASM_EXPORT uint32_t bplist_last_max_depth(void) {
    return g_last_max_depth;
}

WASM_EXPORT uint32_t bplist_last_visited(void) {
    return g_last_visited;
}

/* Validate magic only ("bplist00"). */
WASM_EXPORT int32_t bplist_validate_magic(const BYTE *data, uint32_t len) {
    int32_t rc = bp_check_magic(data, len);
    g_last_err = rc;
    g_last_err_obj = 0u;
    return rc;
}

/* Parse header, 32-byte trailer, and offset table bounds into global context. */
WASM_EXPORT int32_t bplist_parse(const BYTE *data, uint32_t len) {
    BplistContext tmp;
    int32_t rc;
    g_ctx.valid = 0u;
    rc = bp_parse_header_trailer(data, len, &tmp);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, 0u);
    }
    g_ctx = tmp;
    g_last_err = BPLIST_OK;
    g_last_err_obj = 0u;
    return BPLIST_OK;
}

/* Convenience parse using the internal input buffer. */
WASM_EXPORT int32_t bplist_parse_in_buf(uint32_t len) {
    if (len > BPLIST_IN_BUF_SIZE) {
        return bp_fail(BPLIST_ERR_OVERFLOW, 0u);
    }
    return bplist_parse(g_in_buf, len);
}

/* Validate every slot in the offset table points into [8, offsetTableOffset). */
WASM_EXPORT int32_t bplist_validate_offset_table(const BYTE *data, uint32_t len) {
    BplistContext ctx;
    uint64_t i;
    uint32_t off = 0u;
    int32_t rc = bp_parse_header_trailer(data, len, &ctx);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, 0u);
    }
    for (i = 0u; i < ctx.num_objects; i++) {
        rc = bp_get_offset(data, &ctx, i, &off);
        if (rc != BPLIST_OK) {
            return bp_fail(rc, (uint32_t)i);
        }
    }
    g_last_err = BPLIST_OK;
    g_last_err_obj = 0u;
    return BPLIST_OK;
}

/* Full parse + iterative tree walk from topObject with cycle and depth guards. */
WASM_EXPORT int32_t bplist_validate_tree(const BYTE *data, uint32_t len,
                                         uint32_t max_depth, uint32_t flags) {
    int32_t rc = bplist_parse(data, len);
    if (rc != BPLIST_OK) {
        return rc;
    }
    return bp_walk_tree(data, &g_ctx, g_ctx.top_object, max_depth, flags);
}

WASM_EXPORT int32_t bplist_validate_tree_in_buf(uint32_t len,
                                                uint32_t max_depth, uint32_t flags) {
    if (len > BPLIST_IN_BUF_SIZE) {
        return bp_fail(BPLIST_ERR_OVERFLOW, 0u);
    }
    return bplist_validate_tree(g_in_buf, len, max_depth, flags);
}

/* Trailer getters (valid after bplist_parse). */
WASM_EXPORT uint32_t bplist_offset_int_size(void) {
    return g_ctx.valid ? g_ctx.offset_int_size : 0u;
}

WASM_EXPORT uint32_t bplist_object_ref_size(void) {
    return g_ctx.valid ? g_ctx.object_ref_size : 0u;
}

WASM_EXPORT uint64_t bplist_num_objects(void) {
    return g_ctx.valid ? g_ctx.num_objects : 0u;
}

WASM_EXPORT uint64_t bplist_top_object(void) {
    return g_ctx.valid ? g_ctx.top_object : 0u;
}

WASM_EXPORT uint64_t bplist_offset_table_offset(void) {
    return g_ctx.valid ? g_ctx.offset_table_offset : 0u;
}

/* Return the byte offset of object idx in the input buffer. */
WASM_EXPORT int32_t bplist_object_offset(const BYTE *data, uint32_t obj_idx) {
    uint32_t off = 0u;
    int32_t rc;
    if (data == NULL) {
        return bp_fail(BPLIST_ERR_NULL, obj_idx);
    }
    rc = bp_get_offset(data, &g_ctx, (uint64_t)obj_idx, &off);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, obj_idx);
    }
    g_last_err = BPLIST_OK;
    return (int32_t)off;
}

/* Decode an object into g_cur_obj and return its BPLIST_TYPE_* tag (or <0 error). */
WASM_EXPORT int32_t bplist_inspect_object(const BYTE *data, uint32_t obj_idx) {
    int32_t rc;
    if (data == NULL) {
        return bp_fail(BPLIST_ERR_NULL, obj_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)obj_idx, &g_cur_obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, obj_idx);
    }
    g_last_err = BPLIST_OK;
    return (int32_t)g_cur_obj.type;
}

/* Inspect getters for the most recently inspected object. */
WASM_EXPORT uint32_t bplist_cur_type(void) {
    return g_cur_obj.type;
}

WASM_EXPORT uint32_t bplist_cur_marker(void) {
    return g_cur_obj.marker;
}

WASM_EXPORT uint32_t bplist_cur_start_off(void) {
    return g_cur_obj.start_off;
}

WASM_EXPORT uint32_t bplist_cur_payload_off(void) {
    return g_cur_obj.payload_off;
}

WASM_EXPORT uint32_t bplist_cur_byte_len(void) {
    return g_cur_obj.byte_len;
}

WASM_EXPORT uint64_t bplist_cur_count(void) {
    return g_cur_obj.count;
}

WASM_EXPORT uint64_t bplist_cur_val_lo(void) {
    return g_cur_obj.val_lo;
}

WASM_EXPORT uint64_t bplist_cur_val_hi(void) {
    return g_cur_obj.val_hi;
}

/* Return object type directly without needing to read g_cur_obj. */
WASM_EXPORT int32_t bplist_object_type(const BYTE *data, uint32_t obj_idx) {
    return bplist_inspect_object(data, obj_idx);
}

/* Boolean getter: returns 0 (false), 1 (true), or <0 error. */
WASM_EXPORT int32_t bplist_get_bool(const BYTE *data, uint32_t obj_idx) {
    int32_t t = bplist_inspect_object(data, obj_idx);
    if (t < 0) {
        return t;
    }
    if (t == (int32_t)BPLIST_TYPE_FALSE) {
        return 0;
    }
    if (t == (int32_t)BPLIST_TYPE_TRUE) {
        return 1;
    }
    return bp_fail(BPLIST_ERR_TYPE_MISMATCH, obj_idx);
}

/* Unsigned 64-bit integer getter (1/2/4/8-byte int; 16-byte requires hi==0). */
WASM_EXPORT int32_t bplist_get_uint64(const BYTE *data, uint32_t obj_idx, uint64_t *out) {
    BplistObject obj;
    int32_t rc;
    if (data == NULL || out == NULL) {
        return bp_fail(BPLIST_ERR_NULL, obj_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)obj_idx, &obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, obj_idx);
    }
    if (obj.type != BPLIST_TYPE_INT && obj.type != BPLIST_TYPE_UID) {
        return bp_fail(BPLIST_ERR_TYPE_MISMATCH, obj_idx);
    }
    if (obj.val_hi != 0u) {
        return bp_fail(BPLIST_ERR_OVERFLOW, obj_idx);
    }
    *out = obj.val_lo;
    g_last_err = BPLIST_OK;
    return BPLIST_OK;
}

/* Signed 64-bit integer getter (handles 1/2/4/8-byte and sign-extended 16-byte ints). */
WASM_EXPORT int32_t bplist_get_int64(const BYTE *data, uint32_t obj_idx, int64_t *out) {
    BplistObject obj;
    int32_t rc;
    if (data == NULL || out == NULL) {
        return bp_fail(BPLIST_ERR_NULL, obj_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)obj_idx, &obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, obj_idx);
    }
    if (obj.type != BPLIST_TYPE_INT) {
        return bp_fail(BPLIST_ERR_TYPE_MISMATCH, obj_idx);
    }
    if (obj.byte_len == 16u) {
        /* Valid signed 64-bit range requires matching sign extension in hi. */
        int64_t lo = (int64_t)obj.val_lo;
        uint64_t expected_hi = (lo < 0) ? UINT64_MAX : 0u;
        if (obj.val_hi != expected_hi) {
            return bp_fail(BPLIST_ERR_OVERFLOW, obj_idx);
        }
        *out = lo;
    } else {
        *out = (int64_t)obj.val_lo;
    }
    g_last_err = BPLIST_OK;
    return BPLIST_OK;
}

/* Direct JS-friendly int64 return for inspected object (or 0 if invalid). */
WASM_EXPORT uint64_t bplist_read_int_lo(const BYTE *data, uint32_t obj_idx) {
    BplistObject obj;
    if (data == NULL || bp_decode_object_at(data, &g_ctx, (uint64_t)obj_idx, &obj) != BPLIST_OK) {
        return 0u;
    }
    if (obj.type != BPLIST_TYPE_INT && obj.type != BPLIST_TYPE_UID) {
        return 0u;
    }
    g_cur_obj = obj;
    return obj.val_lo;
}

WASM_EXPORT uint64_t bplist_read_int_hi(const BYTE *data, uint32_t obj_idx) {
    BplistObject obj;
    if (data == NULL || bp_decode_object_at(data, &g_ctx, (uint64_t)obj_idx, &obj) != BPLIST_OK) {
        return 0u;
    }
    if (obj.type != BPLIST_TYPE_INT && obj.type != BPLIST_TYPE_UID) {
        return 0u;
    }
    g_cur_obj = obj;
    return obj.val_hi;
}

/* Real getter (widens float32 to double). */
WASM_EXPORT int32_t bplist_get_real(const BYTE *data, uint32_t obj_idx, double *out) {
    BplistObject obj;
    int32_t rc;
    if (data == NULL || out == NULL) {
        return bp_fail(BPLIST_ERR_NULL, obj_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)obj_idx, &obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, obj_idx);
    }
    if (obj.type != BPLIST_TYPE_REAL) {
        return bp_fail(BPLIST_ERR_TYPE_MISMATCH, obj_idx);
    }
    if (obj.byte_len == 4u) {
        *out = (double)bp_bits_to_f32((uint32_t)obj.val_lo);
    } else {
        *out = bp_bits_to_f64(obj.val_lo);
    }
    g_last_err = BPLIST_OK;
    return BPLIST_OK;
}

WASM_EXPORT double bplist_read_real(const BYTE *data, uint32_t obj_idx) {
    double v = 0.0;
    if (bplist_get_real(data, obj_idx, &v) != BPLIST_OK) {
        return 0.0;
    }
    return v;
}

/* Date getter: raw Apple epoch seconds (2001-01-01T00:00:00Z). */
WASM_EXPORT int32_t bplist_get_date_apple(const BYTE *data, uint32_t obj_idx, double *out) {
    BplistObject obj;
    int32_t rc;
    if (data == NULL || out == NULL) {
        return bp_fail(BPLIST_ERR_NULL, obj_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)obj_idx, &obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, obj_idx);
    }
    if (obj.type != BPLIST_TYPE_DATE) {
        return bp_fail(BPLIST_ERR_TYPE_MISMATCH, obj_idx);
    }
    *out = bp_bits_to_f64(obj.val_lo);
    g_last_err = BPLIST_OK;
    return BPLIST_OK;
}

/* Date getter: converted to Unix epoch seconds (1970-01-01T00:00:00Z). */
WASM_EXPORT double bplist_read_date_unix(const BYTE *data, uint32_t obj_idx) {
    double apple_sec = 0.0;
    if (bplist_get_date_apple(data, obj_idx, &apple_sec) != BPLIST_OK) {
        return 0.0;
    }
    return apple_sec + BPLIST_APPLE_EPOCH_OFFSET;
}

/* Convert Apple epoch seconds to Unix epoch seconds. */
WASM_EXPORT double bplist_apple_to_unix_time(double apple_sec) {
    return apple_sec + BPLIST_APPLE_EPOCH_OFFSET;
}

/* UID getter (1..16-byte unsigned BE integer; returns error if >64-bit). */
WASM_EXPORT int32_t bplist_get_uid(const BYTE *data, uint32_t obj_idx, uint64_t *out) {
    BplistObject obj;
    int32_t rc;
    if (data == NULL || out == NULL) {
        return bp_fail(BPLIST_ERR_NULL, obj_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)obj_idx, &obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, obj_idx);
    }
    if (obj.type != BPLIST_TYPE_UID) {
        return bp_fail(BPLIST_ERR_TYPE_MISMATCH, obj_idx);
    }
    if (obj.val_hi != 0u) {
        return bp_fail(BPLIST_ERR_OVERFLOW, obj_idx);
    }
    *out = obj.val_lo;
    g_last_err = BPLIST_OK;
    return BPLIST_OK;
}

/* Copy raw data bytes into dst; returns byte count or <0 error. */
WASM_EXPORT int32_t bplist_copy_data(const BYTE *data, uint32_t obj_idx,
                                     BYTE *dst, uint32_t dst_cap) {
    BplistObject obj;
    int32_t rc;
    if (data == NULL || dst == NULL) {
        return bp_fail(BPLIST_ERR_NULL, obj_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)obj_idx, &obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, obj_idx);
    }
    if (obj.type != BPLIST_TYPE_DATA) {
        return bp_fail(BPLIST_ERR_TYPE_MISMATCH, obj_idx);
    }
    if (obj.count > (uint64_t)dst_cap) {
        return bp_fail(BPLIST_ERR_BUF_FULL, obj_idx);
    }
    bp_copy(dst, data + obj.payload_off, (uint32_t)obj.count);
    g_last_err = BPLIST_OK;
    return (int32_t)obj.count;
}

/* Decode ASCII or UTF-16BE string into UTF-8 in dst; returns byte count or <0 error. */
WASM_EXPORT int32_t bplist_read_string_utf8(const BYTE *data, uint32_t obj_idx,
                                            BYTE *dst, uint32_t dst_cap) {
    BplistObject obj;
    uint32_t i;
    uint32_t pos = 0u;
    int32_t rc;

    if (data == NULL || dst == NULL) {
        return bp_fail(BPLIST_ERR_NULL, obj_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)obj_idx, &obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, obj_idx);
    }
    if (obj.type == BPLIST_TYPE_ASCII) {
        if (obj.count > (uint64_t)dst_cap) {
            return bp_fail(BPLIST_ERR_BUF_FULL, obj_idx);
        }
        bp_copy(dst, data + obj.payload_off, (uint32_t)obj.count);
        g_last_out_len = (uint32_t)obj.count;
        g_last_err = BPLIST_OK;
        return (int32_t)obj.count;
    }
    if (obj.type == BPLIST_TYPE_UTF16BE) {
        uint32_t units = (uint32_t)obj.count;
        for (i = 0u; i < units; i++) {
            uint32_t p = obj.payload_off + i * 2u;
            uint32_t cu = ((uint32_t)data[p] << 8) | (uint32_t)data[p + 1u];
            uint32_t cp;
            if (cu >= 0xD800u && cu <= 0xDBFFu) {
                uint32_t low;
                if (i + 1u >= units) {
                    return bp_fail(BPLIST_ERR_BAD_UTF16, obj_idx);
                }
                low = ((uint32_t)data[p + 2u] << 8) | (uint32_t)data[p + 3u];
                if (low < 0xDC00u || low > 0xDFFFu) {
                    return bp_fail(BPLIST_ERR_BAD_UTF16, obj_idx);
                }
                cp = 0x10000u + (((cu - 0xD800u) << 10) | (low - 0xDC00u));
                i += 1u;
            } else if (cu >= 0xDC00u && cu <= 0xDFFFu) {
                return bp_fail(BPLIST_ERR_BAD_UTF16, obj_idx);
            } else {
                cp = cu;
            }
            rc = bp_encode_utf8(cp, dst, dst_cap, &pos);
            if (rc != BPLIST_OK) {
                return bp_fail(rc, obj_idx);
            }
        }
        g_last_out_len = pos;
        g_last_err = BPLIST_OK;
        return (int32_t)pos;
    }
    return bp_fail(BPLIST_ERR_TYPE_MISMATCH, obj_idx);
}

/* Convenience string decoder writing into g_out_buf. */
WASM_EXPORT int32_t bplist_read_string_to_out_buf(const BYTE *data, uint32_t obj_idx) {
    return bplist_read_string_utf8(data, obj_idx, g_out_buf, BPLIST_OUT_BUF_SIZE);
}

/* Container count for array, set, or dict (pair count for dict). */
WASM_EXPORT int32_t bplist_container_count(const BYTE *data, uint32_t obj_idx) {
    BplistObject obj;
    int32_t rc;
    if (data == NULL) {
        return bp_fail(BPLIST_ERR_NULL, obj_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)obj_idx, &obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, obj_idx);
    }
    if (obj.type != BPLIST_TYPE_ARRAY &&
        obj.type != BPLIST_TYPE_SET &&
        obj.type != BPLIST_TYPE_DICT) {
        return bp_fail(BPLIST_ERR_TYPE_MISMATCH, obj_idx);
    }
    if (obj.count > 0x7FFFFFFFULL) {
        return bp_fail(BPLIST_ERR_OVERFLOW, obj_idx);
    }
    g_last_err = BPLIST_OK;
    return (int32_t)obj.count;
}

/* Return child object index at elem_idx for array or set. */
WASM_EXPORT int32_t bplist_array_get(const BYTE *data, uint32_t container_idx, uint32_t elem_idx) {
    BplistObject obj;
    uint64_t child = 0u;
    int32_t rc;
    if (data == NULL) {
        return bp_fail(BPLIST_ERR_NULL, container_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)container_idx, &obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, container_idx);
    }
    if (obj.type != BPLIST_TYPE_ARRAY && obj.type != BPLIST_TYPE_SET) {
        return bp_fail(BPLIST_ERR_TYPE_MISMATCH, container_idx);
    }
    if ((uint64_t)elem_idx >= obj.count) {
        return bp_fail(BPLIST_ERR_BAD_INDEX, container_idx);
    }
    rc = bp_read_ref(data, &g_ctx, obj.payload_off, (uint64_t)elem_idx, &child);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, container_idx);
    }
    g_last_err = BPLIST_OK;
    return (int32_t)child;
}

/* Return key object index at pair_idx for dict. */
WASM_EXPORT int32_t bplist_dict_key_at(const BYTE *data, uint32_t dict_idx, uint32_t pair_idx) {
    BplistObject obj;
    uint64_t key_ref = 0u;
    int32_t rc;
    if (data == NULL) {
        return bp_fail(BPLIST_ERR_NULL, dict_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)dict_idx, &obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, dict_idx);
    }
    if (obj.type != BPLIST_TYPE_DICT) {
        return bp_fail(BPLIST_ERR_TYPE_MISMATCH, dict_idx);
    }
    if ((uint64_t)pair_idx >= obj.count) {
        return bp_fail(BPLIST_ERR_BAD_INDEX, dict_idx);
    }
    rc = bp_read_ref(data, &g_ctx, obj.payload_off, (uint64_t)pair_idx, &key_ref);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, dict_idx);
    }
    g_last_err = BPLIST_OK;
    return (int32_t)key_ref;
}

/* Return value object index at pair_idx for dict. */
WASM_EXPORT int32_t bplist_dict_val_at(const BYTE *data, uint32_t dict_idx, uint32_t pair_idx) {
    BplistObject obj;
    uint64_t val_ref = 0u;
    int32_t rc;
    if (data == NULL) {
        return bp_fail(BPLIST_ERR_NULL, dict_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)dict_idx, &obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, dict_idx);
    }
    if (obj.type != BPLIST_TYPE_DICT) {
        return bp_fail(BPLIST_ERR_TYPE_MISMATCH, dict_idx);
    }
    if ((uint64_t)pair_idx >= obj.count) {
        return bp_fail(BPLIST_ERR_BAD_INDEX, dict_idx);
    }
    rc = bp_read_ref(data, &g_ctx, obj.payload_off, obj.count + (uint64_t)pair_idx, &val_ref);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, dict_idx);
    }
    g_last_err = BPLIST_OK;
    return (int32_t)val_ref;
}

/* Look up ASCII key in dict_idx; returns value object index or BPLIST_ERR_NOT_FOUND. */
WASM_EXPORT int32_t bplist_dict_lookup(const BYTE *data, uint32_t dict_idx,
                                       const BYTE *key, uint32_t key_len) {
    BplistObject dict_obj;
    BplistObject key_obj;
    uint64_t i;
    uint64_t key_ref = 0u;
    uint64_t val_ref = 0u;
    int32_t rc;

    if (data == NULL || (key == NULL && key_len > 0u)) {
        return bp_fail(BPLIST_ERR_NULL, dict_idx);
    }
    rc = bp_decode_object_at(data, &g_ctx, (uint64_t)dict_idx, &dict_obj);
    if (rc != BPLIST_OK) {
        return bp_fail(rc, dict_idx);
    }
    if (dict_obj.type != BPLIST_TYPE_DICT) {
        return bp_fail(BPLIST_ERR_TYPE_MISMATCH, dict_idx);
    }

    for (i = 0u; i < dict_obj.count; i++) {
        rc = bp_read_ref(data, &g_ctx, dict_obj.payload_off, i, &key_ref);
        if (rc != BPLIST_OK) {
            return bp_fail(rc, dict_idx);
        }
        rc = bp_decode_object_at(data, &g_ctx, key_ref, &key_obj);
        if (rc != BPLIST_OK) {
            return bp_fail(rc, (uint32_t)key_ref);
        }
        if (bp_key_matches_ascii(data, &key_obj, key, key_len)) {
            rc = bp_read_ref(data, &g_ctx, dict_obj.payload_off, dict_obj.count + i, &val_ref);
            if (rc != BPLIST_OK) {
                return bp_fail(rc, dict_idx);
            }
            g_last_err = BPLIST_OK;
            return (int32_t)val_ref;
        }
    }

    return bp_fail(BPLIST_ERR_NOT_FOUND, dict_idx);
}
