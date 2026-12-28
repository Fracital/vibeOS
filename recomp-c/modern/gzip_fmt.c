/*
 * RFC 1952 GZIP, RFC 1950 ZLIB container/framing, CRC-32/Adler-32 checksums,
 * and RFC 1951 DEFLATE stored + fixed-Huffman codec core for wasm32-freestanding.
 *
 * Specification origins:
 *   - RFC 1952: GZIP file format specification version 4.3
 *       10-byte header (ID1=0x1F, ID2=0x8B, CM=8, FLG, MTIME, XFL, OS),
 *       optional FEXTRA, FNAME, FCOMMENT, FHCRC fields, and 8-byte trailer
 *       (CRC32, ISIZE).
 *   - RFC 1950: ZLIB compressed data format specification version 3.3
 *       2-byte header (CMF, FLG with mod-31 FCHECK), optional 4-byte BE DICTID,
 *       and 4-byte BE Adler-32 trailer.
 *   - RFC 1951: DEFLATE compressed data format specification version 1.3
 *       BTYPE=00 stored blocks (up to 65535 bytes with LEN/NLEN) and
 *       BTYPE=01 fixed Huffman blocks with static literal/length/distance codes.
 *   - ISO 3309 / ITU-T V.42 / IEEE 802.3 CRC-32 (reflected polynomial 0xEDB88320).
 *   - Adler-32 checksum (prime modulus 65521, NMAX 5552 deferred modulo).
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

#define GZFMT_OK                  0
#define GZFMT_ERR_PARAM           (-1)
#define GZFMT_ERR_FORMAT          (-2)
#define GZFMT_ERR_TRUNCATED       (-3)
#define GZFMT_ERR_OVERFLOW        (-4)
#define GZFMT_ERR_CRC             (-5)
#define GZFMT_ERR_ISIZE           (-6)
#define GZFMT_ERR_ADLER           (-7)
#define GZFMT_ERR_UNSUPPORTED     (-8)
#define GZFMT_ERR_NEED_DICT       (-9)

/* ---- RFC 1952 GZIP constants ---- */

#define GZIP_ID1                  0x1Fu
#define GZIP_ID2                  0x8Bu
#define GZIP_CM_DEFLATE           8u
#define GZIP_HEADER_MIN_LEN       10u
#define GZIP_TRAILER_LEN          8u

#define GZIP_FLG_FTEXT            0x01u
#define GZIP_FLG_FHCRC            0x02u
#define GZIP_FLG_FEXTRA           0x04u
#define GZIP_FLG_FNAME            0x08u
#define GZIP_FLG_FCOMMENT         0x10u
#define GZIP_FLG_RESERVED         0xE0u

#define GZIP_OS_FAT               0u
#define GZIP_OS_UNIX              3u
#define GZIP_OS_NTFS              11u
#define GZIP_OS_UNKNOWN           255u

/* ---- RFC 1950 ZLIB constants ---- */

#define ZLIB_CM_DEFLATE           8u
#define ZLIB_HEADER_MIN_LEN       2u
#define ZLIB_DICTID_LEN           4u
#define ZLIB_TRAILER_LEN          4u
#define ZLIB_CINFO_MAX            7u
#define ZLIB_FLG_FDICT            0x20u

/* ---- RFC 1951 DEFLATE constants ---- */

#define DEFLATE_STORED_MAX_BLOCK  65535u
#define DEFLATE_BTYPE_STORED      0u
#define DEFLATE_BTYPE_FIXED       1u
#define DEFLATE_BTYPE_DYNAMIC     2u
#define DEFLATE_BTYPE_RESERVED    3u
#define DEFLATE_WINDOW_SIZE       32768u
#define DEFLATE_MIN_MATCH         3u
#define DEFLATE_MAX_MATCH         258u

/* ---- Checksum constants ---- */

#define CRC32_POLY                0xEDB88320u
#define ADLER32_BASE              65521u
#define ADLER32_NMAX              5552u

/* ---- Public header structures ---- */

typedef struct GzipHeader {
    uint32_t mtime;
    uint32_t flg;
    uint32_t xfl;
    uint32_t os;
    uint32_t header_len;
    uint32_t extra_off;
    uint32_t extra_len;
    uint32_t fname_off;
    uint32_t fname_len;
    uint32_t fcomment_off;
    uint32_t fcomment_len;
    uint32_t hcrc;
    uint32_t has_hcrc;
} GzipHeader;

typedef struct ZlibHeader {
    uint32_t cm;
    uint32_t cinfo;
    uint32_t window_size;
    uint32_t flevel;
    uint32_t fdict;
    uint32_t dictid;
    uint32_t header_len;
} ZlibHeader;

/* ---- Static module state (keeps wasm32 stack tiny) ---- */

#define GZFMT_SCRATCH_SIZE        65536u
#define GZFMT_HASH_BITS           13u
#define GZFMT_HASH_SIZE           (1u << GZFMT_HASH_BITS)
#define GZFMT_HASH_MASK           (GZFMT_HASH_SIZE - 1u)

static uint8_t  g_scratch[GZFMT_SCRATCH_SIZE];
static int32_t  g_hash_head[GZFMT_HASH_SIZE];
static int32_t  g_last_error = GZFMT_OK;
static GzipHeader g_last_gzip_hdr;
static ZlibHeader g_last_zlib_hdr;

/* ---- Freestanding byte helpers (prevent clang memcpy/memset imports) ---- */

static void gz_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
        __asm__ volatile("" ::: "memory");
    }
}

static void gz_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
        __asm__ volatile("" ::: "memory");
    }
}

static uint32_t gz_read_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t gz_read_le32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static uint32_t gz_read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static void gz_write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void gz_write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void gz_write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static uint32_t gz_cstr_len(const uint8_t *s) {
    uint32_t n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

/* ---- Module metadata & scratch accessors ---- */

WASM_EXPORT uint32_t gzfmt_version(void) {
    return 0x00010000u; /* 1.0.0 */
}

WASM_EXPORT int32_t gzfmt_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint8_t *gzfmt_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t gzfmt_scratch_size(void) {
    return GZFMT_SCRATCH_SIZE;
}

/* ---- CRC-32 (ISO 3309 / IEEE 802.3 / RFC 1952) ---- */

static uint32_t g_crc32_table[256];
static uint32_t g_crc32_ready = 0u;

static void gz_init_crc32_table(void) {
    uint32_t i;
    uint32_t k;
    if (g_crc32_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        uint32_t c = i;
        for (k = 0u; k < 8u; k++) {
            if ((c & 1u) != 0u) {
                c = CRC32_POLY ^ (c >> 1);
            } else {
                c >>= 1;
            }
        }
        g_crc32_table[i] = c;
    }
    g_crc32_ready = 1u;
}

WASM_EXPORT uint32_t gzip_crc32_init(void) {
    gz_init_crc32_table();
    return 0u;
}

WASM_EXPORT uint32_t gzip_crc32_update(uint32_t crc, const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t c;
    gz_init_crc32_table();
    if (buf == NULL || len == 0u) {
        return crc;
    }
    c = ~crc;
    for (i = 0u; i < len; i++) {
        c = g_crc32_table[(c ^ buf[i]) & 0xFFu] ^ (c >> 8);
    }
    return ~c;
}

WASM_EXPORT uint32_t gzip_crc32(const uint8_t *buf, uint32_t len) {
    return gzip_crc32_update(0u, buf, len);
}

static uint32_t gf2_matrix_times(const uint32_t mat[32], uint32_t vec) {
    uint32_t sum = 0u;
    uint32_t idx = 0u;
    while (vec != 0u) {
        if ((vec & 1u) != 0u) {
            sum ^= mat[idx];
        }
        vec >>= 1;
        idx++;
    }
    return sum;
}

static void gf2_matrix_square(uint32_t square[32], const uint32_t mat[32]) {
    uint32_t n;
    for (n = 0u; n < 32u; n++) {
        square[n] = gf2_matrix_times(mat, mat[n]);
    }
}

WASM_EXPORT uint32_t gzip_crc32_combine(uint32_t crc1, uint32_t crc2, uint32_t len2) {
    uint32_t n;
    uint32_t row;
    uint32_t even[32];
    uint32_t odd[32];

    if (len2 == 0u) {
        return crc1;
    }

    odd[0] = CRC32_POLY;
    row = 1u;
    for (n = 1u; n < 32u; n++) {
        odd[n] = row;
        row <<= 1;
    }

    gf2_matrix_square(even, odd);
    gf2_matrix_square(odd, even);

    do {
        gf2_matrix_square(even, odd);
        if ((len2 & 1u) != 0u) {
            crc1 = gf2_matrix_times(even, crc1);
        }
        len2 >>= 1;
        if (len2 == 0u) {
            break;
        }
        gf2_matrix_square(odd, even);
        if ((len2 & 1u) != 0u) {
            crc1 = gf2_matrix_times(odd, crc1);
        }
        len2 >>= 1;
    } while (len2 != 0u);

    return crc1 ^ crc2;
}

/* ---- Adler-32 (RFC 1950) ---- */

WASM_EXPORT uint32_t zlib_adler32_init(void) {
    return 1u;
}

WASM_EXPORT uint32_t zlib_adler32_update(uint32_t adler, const uint8_t *buf, uint32_t len) {
    uint32_t s1 = adler & 0xFFFFu;
    uint32_t s2 = (adler >> 16) & 0xFFFFu;
    uint32_t pos = 0u;

    if (buf == NULL || len == 0u) {
        return adler;
    }

    while (pos < len) {
        uint32_t n = len - pos;
        uint32_t i;
        if (n > ADLER32_NMAX) {
            n = ADLER32_NMAX;
        }
        for (i = 0u; i < n; i++) {
            s1 += buf[pos + i];
            s2 += s1;
        }
        s1 %= ADLER32_BASE;
        s2 %= ADLER32_BASE;
        pos += n;
    }
    return (s2 << 16) | s1;
}

WASM_EXPORT uint32_t zlib_adler32(const uint8_t *buf, uint32_t len) {
    return zlib_adler32_update(1u, buf, len);
}

WASM_EXPORT uint32_t zlib_adler32_combine(uint32_t adler1, uint32_t adler2, uint32_t len2) {
    uint32_t sum1;
    uint32_t sum2;
    uint32_t rem = len2 % ADLER32_BASE;

    sum1 = adler1 & 0xFFFFu;
    sum2 = (rem * sum1) % ADLER32_BASE;
    sum1 += (adler2 & 0xFFFFu) + ADLER32_BASE - 1u;
    sum2 += ((adler1 >> 16) & 0xFFFFu) + ((adler2 >> 16) & 0xFFFFu) + ADLER32_BASE - rem;
    if (sum1 >= ADLER32_BASE) sum1 -= ADLER32_BASE;
    if (sum1 >= ADLER32_BASE) sum1 -= ADLER32_BASE;
    if (sum2 >= (ADLER32_BASE << 1)) sum2 -= (ADLER32_BASE << 1);
    if (sum2 >= ADLER32_BASE) sum2 -= ADLER32_BASE;
    return sum1 | (sum2 << 16);
}

/* ---- RFC 1951 Bitstream Writer (LSB-first) ---- */

typedef struct BitWriter {
    uint8_t *dst;
    uint32_t cap;
    uint32_t pos;
    uint32_t bit_buf;
    uint32_t bit_cnt;
    int32_t  err;
} BitWriter;

static void bw_init(BitWriter *bw, uint8_t *dst, uint32_t cap) {
    bw->dst = dst;
    bw->cap = cap;
    bw->pos = 0u;
    bw->bit_buf = 0u;
    bw->bit_cnt = 0u;
    bw->err = GZFMT_OK;
}

static void bw_put_byte(BitWriter *bw, BYTE b) {
    if (bw->err != GZFMT_OK) {
        return;
    }
    if (bw->pos >= bw->cap) {
        bw->err = GZFMT_ERR_OVERFLOW;
        return;
    }
    bw->dst[bw->pos++] = b;
}

static void bw_write_bits(BitWriter *bw, uint32_t val, uint32_t nbits) {
    if (bw->err != GZFMT_OK || nbits == 0u) {
        return;
    }
    bw->bit_buf |= (val & ((1u << nbits) - 1u)) << bw->bit_cnt;
    bw->bit_cnt += nbits;
    while (bw->bit_cnt >= 8u) {
        bw_put_byte(bw, (BYTE)(bw->bit_buf & 0xFFu));
        bw->bit_buf >>= 8;
        bw->bit_cnt -= 8u;
    }
}

static uint32_t gz_reverse_bits(uint32_t code, uint32_t nbits) {
    uint32_t res = 0u;
    uint32_t i;
    for (i = 0u; i < nbits; i++) {
        res = (res << 1) | (code & 1u);
        code >>= 1;
    }
    return res;
}

static void bw_write_huff(BitWriter *bw, uint32_t msb_code, uint32_t nbits) {
    bw_write_bits(bw, gz_reverse_bits(msb_code, nbits), nbits);
}

static void bw_flush_align(BitWriter *bw) {
    if (bw->bit_cnt > 0u) {
        bw_put_byte(bw, (BYTE)(bw->bit_buf & 0xFFu));
        bw->bit_buf = 0u;
        bw->bit_cnt = 0u;
    }
}

/* ---- RFC 1951 Bitstream Reader (LSB-first) ---- */

typedef struct BitReader {
    const uint8_t *src;
    uint32_t len;
    uint32_t pos;
    uint32_t bit_buf;
    uint32_t bit_cnt;
} BitReader;

static void br_init(BitReader *br, const uint8_t *src, uint32_t len) {
    br->src = src;
    br->len = len;
    br->pos = 0u;
    br->bit_buf = 0u;
    br->bit_cnt = 0u;
}

static int32_t br_ensure(BitReader *br, uint32_t nbits) {
    while (br->bit_cnt < nbits) {
        if (br->pos >= br->len) {
            return GZFMT_ERR_TRUNCATED;
        }
        br->bit_buf |= ((uint32_t)br->src[br->pos++]) << br->bit_cnt;
        br->bit_cnt += 8u;
    }
    return GZFMT_OK;
}

static int32_t br_read_bits(BitReader *br, uint32_t nbits, uint32_t *out) {
    int32_t rc;
    if (nbits == 0u) {
        *out = 0u;
        return GZFMT_OK;
    }
    rc = br_ensure(br, nbits);
    if (rc != GZFMT_OK) {
        return rc;
    }
    *out = br->bit_buf & ((1u << nbits) - 1u);
    br->bit_buf >>= nbits;
    br->bit_cnt -= nbits;
    return GZFMT_OK;
}

static void br_align_byte(BitReader *br) {
    uint32_t drop = br->bit_cnt & 7u;
    if (drop > 0u) {
        br->bit_buf >>= drop;
        br->bit_cnt -= drop;
    }
}

static int32_t br_read_aligned_bytes(BitReader *br, uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        if (br->bit_cnt >= 8u) {
            dst[i] = (uint8_t)(br->bit_buf & 0xFFu);
            br->bit_buf >>= 8;
            br->bit_cnt -= 8u;
        } else {
            if (br->pos >= br->len) {
                return GZFMT_ERR_TRUNCATED;
            }
            dst[i] = br->src[br->pos++];
        }
    }
    return GZFMT_OK;
}

static uint32_t br_bytes_consumed(const BitReader *br) {
    return br->pos - (br->bit_cnt >> 3);
}

/* ---- RFC 1951 Length & Distance tables ---- */

static const uint16_t k_len_base[29] = {
    3u, 4u, 5u, 6u, 7u, 8u, 9u, 10u,
    11u, 13u, 15u, 17u, 19u, 23u, 27u, 31u,
    35u, 43u, 51u, 59u, 67u, 83u, 99u, 115u,
    131u, 163u, 195u, 227u, 258u
};

static const uint8_t k_len_extra[29] = {
    0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u,
    1u, 1u, 1u, 1u, 2u, 2u, 2u, 2u,
    3u, 3u, 3u, 3u, 4u, 4u, 4u, 4u,
    5u, 5u, 5u, 5u, 0u
};

static const uint16_t k_dist_base[30] = {
    1u, 2u, 3u, 4u, 5u, 7u, 9u, 13u,
    17u, 25u, 33u, 49u, 65u, 97u, 129u, 193u,
    257u, 385u, 513u, 769u, 1025u, 1537u, 2049u, 3073u,
    4097u, 6145u, 8193u, 12289u, 16385u, 24577u
};

static const uint8_t k_dist_extra[30] = {
    0u, 0u, 0u, 0u, 1u, 1u, 2u, 2u,
    3u, 3u, 4u, 4u, 5u, 5u, 6u, 6u,
    7u, 7u, 8u, 8u, 9u, 9u, 10u, 10u,
    11u, 11u, 12u, 12u, 13u, 13u
};

/* ---- RFC 1951 Fixed Huffman encode helpers ---- */

static void fixed_emit_litlen(BitWriter *bw, uint32_t sym) {
    if (sym <= 143u) {
        bw_write_huff(bw, 0x30u + sym, 8u);
    } else if (sym <= 255u) {
        bw_write_huff(bw, 0x190u + (sym - 144u), 9u);
    } else if (sym <= 279u) {
        bw_write_huff(bw, sym - 256u, 7u);
    } else {
        bw_write_huff(bw, 0xC0u + (sym - 280u), 8u);
    }
}

static void fixed_emit_match(BitWriter *bw, uint32_t length, uint32_t dist) {
    uint32_t i;
    uint32_t lcode = 28u;
    uint32_t dcode = 29u;

    for (i = 0u; i < 28u; i++) {
        uint32_t next_base = k_len_base[i + 1u];
        if (length < next_base) {
            lcode = i;
            break;
        }
    }
    if (length == 258u) {
        lcode = 28u;
    }

    fixed_emit_litlen(bw, 257u + lcode);
    if (k_len_extra[lcode] > 0u) {
        bw_write_bits(bw, length - k_len_base[lcode], k_len_extra[lcode]);
    }

    for (i = 0u; i < 29u; i++) {
        uint32_t next_base = k_dist_base[i + 1u];
        if (dist < next_base) {
            dcode = i;
            break;
        }
    }

    bw_write_huff(bw, dcode, 5u);
    if (k_dist_extra[dcode] > 0u) {
        bw_write_bits(bw, dist - k_dist_base[dcode], k_dist_extra[dcode]);
    }
}

/* ---- RFC 1951 Fixed Huffman decode helpers ---- */

static int32_t fixed_read_litlen(BitReader *br, uint32_t *out_sym) {
    uint32_t code = 0u;
    uint32_t bit = 0u;
    int32_t rc;

    /* First 7 bits (MSB-first) */
    uint32_t i;
    for (i = 0u; i < 7u; i++) {
        rc = br_read_bits(br, 1u, &bit);
        if (rc != GZFMT_OK) {
            return rc;
        }
        code = (code << 1) | bit;
    }

    /* 7-bit range: 0000000..0010111 -> symbols 256..279 */
    if (code <= 0x17u) {
        *out_sym = 256u + code;
        return GZFMT_OK;
    }

    /* 8th bit */
    rc = br_read_bits(br, 1u, &bit);
    if (rc != GZFMT_OK) {
        return rc;
    }
    code = (code << 1) | bit;

    /* 8-bit range: 00110000..10111111 -> symbols 0..143 */
    if (code >= 0x30u && code <= 0xBFu) {
        *out_sym = code - 0x30u;
        return GZFMT_OK;
    }
    /* 8-bit range: 11000000..11000111 -> symbols 280..287 */
    if (code >= 0xC0u && code <= 0xC7u) {
        *out_sym = 280u + (code - 0xC0u);
        return GZFMT_OK;
    }

    /* 9th bit */
    rc = br_read_bits(br, 1u, &bit);
    if (rc != GZFMT_OK) {
        return rc;
    }
    code = (code << 1) | bit;

    /* 9-bit range: 110010000..111111111 -> symbols 144..255 */
    if (code >= 0x190u && code <= 0x1FFu) {
        *out_sym = 144u + (code - 0x190u);
        return GZFMT_OK;
    }

    return GZFMT_ERR_FORMAT;
}

static int32_t fixed_read_dist_code(BitReader *br, uint32_t *out_code) {
    uint32_t raw = 0u;
    int32_t rc = br_read_bits(br, 5u, &raw);
    if (rc != GZFMT_OK) {
        return rc;
    }
    *out_code = gz_reverse_bits(raw, 5u);
    if (*out_code >= 30u) {
        return GZFMT_ERR_FORMAT;
    }
    return GZFMT_OK;
}

/* ---- RFC 1951 DEFLATE Stored Codec ---- */

WASM_EXPORT uint32_t deflate_stored_bound(uint32_t src_len) {
    uint32_t blocks = (src_len == 0u) ? 1u : ((src_len + DEFLATE_STORED_MAX_BLOCK - 1u) / DEFLATE_STORED_MAX_BLOCK);
    return src_len + blocks * 5u;
}

WASM_EXPORT int32_t deflate_compress_stored(
    const uint8_t *src,
    uint32_t src_len,
    uint8_t *dst,
    uint32_t dst_cap
) {
    uint32_t in_pos = 0u;
    uint32_t out_pos = 0u;

    if (dst == NULL || (src_len > 0u && src == NULL)) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }

    do {
        uint32_t chunk = src_len - in_pos;
        uint32_t bfinal;
        uint32_t nlen;
        if (chunk > DEFLATE_STORED_MAX_BLOCK) {
            chunk = DEFLATE_STORED_MAX_BLOCK;
        }
        bfinal = (in_pos + chunk >= src_len) ? 1u : 0u;
        if (out_pos + 5u + chunk > dst_cap) {
            g_last_error = GZFMT_ERR_OVERFLOW;
            return GZFMT_ERR_OVERFLOW;
        }
        dst[out_pos++] = (uint8_t)bfinal; /* BFINAL | BTYPE=00 */
        gz_write_le16(dst + out_pos, chunk);
        out_pos += 2u;
        nlen = (~chunk) & 0xFFFFu;
        gz_write_le16(dst + out_pos, nlen);
        out_pos += 2u;
        if (chunk > 0u) {
            gz_copy_bytes(dst + out_pos, src + in_pos, chunk);
            out_pos += chunk;
            in_pos += chunk;
        }
    } while (in_pos < src_len);

    g_last_error = GZFMT_OK;
    return (int32_t)out_pos;
}

/* ---- RFC 1951 DEFLATE Fixed-Huffman Encoder (LZ77 hash match) ---- */

static uint32_t gz_hash3(const uint8_t *p) {
    uint32_t v = ((uint32_t)p[0] << 16) | ((uint32_t)p[1] << 8) | (uint32_t)p[2];
    return ((v * 2654435761u) >> (32u - GZFMT_HASH_BITS)) & GZFMT_HASH_MASK;
}

WASM_EXPORT int32_t deflate_compress_fixed(
    const uint8_t *src,
    uint32_t src_len,
    uint8_t *dst,
    uint32_t dst_cap
) {
    BitWriter bw;
    uint32_t i;
    uint32_t pos = 0u;

    if (dst == NULL || (src_len > 0u && src == NULL)) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }

    for (i = 0u; i < GZFMT_HASH_SIZE; i++) {
        g_hash_head[i] = -1;
    }

    bw_init(&bw, dst, dst_cap);
    /* BFINAL=1, BTYPE=01 (fixed Huffman) */
    bw_write_bits(&bw, 1u, 1u);
    bw_write_bits(&bw, DEFLATE_BTYPE_FIXED, 2u);

    while (pos < src_len) {
        uint32_t best_len = 0u;
        uint32_t best_dist = 0u;

        if (pos + DEFLATE_MIN_MATCH <= src_len) {
            uint32_t h = gz_hash3(src + pos);
            int32_t prev = g_hash_head[h];
            g_hash_head[h] = (int32_t)pos;

            if (prev >= 0) {
                uint32_t dist = pos - (uint32_t)prev;
                if (dist > 0u && dist <= DEFLATE_WINDOW_SIZE) {
                    uint32_t max_len = src_len - pos;
                    uint32_t mlen = 0u;
                    if (max_len > DEFLATE_MAX_MATCH) {
                        max_len = DEFLATE_MAX_MATCH;
                    }
                    while (mlen < max_len && src[(uint32_t)prev + mlen] == src[pos + mlen]) {
                        mlen++;
                    }
                    if (mlen >= DEFLATE_MIN_MATCH) {
                        best_len = mlen;
                        best_dist = dist;
                    }
                }
            }
        }

        if (best_len >= DEFLATE_MIN_MATCH) {
            uint32_t k;
            fixed_emit_match(&bw, best_len, best_dist);
            for (k = 1u; k < best_len; k++) {
                if (pos + k + DEFLATE_MIN_MATCH <= src_len) {
                    uint32_t h2 = gz_hash3(src + pos + k);
                    g_hash_head[h2] = (int32_t)(pos + k);
                }
            }
            pos += best_len;
        } else {
            fixed_emit_litlen(&bw, (uint32_t)src[pos]);
            pos++;
        }

        if (bw.err != GZFMT_OK) {
            g_last_error = bw.err;
            return bw.err;
        }
    }

    /* End of block symbol 256 */
    fixed_emit_litlen(&bw, 256u);
    bw_flush_align(&bw);

    if (bw.err != GZFMT_OK) {
        g_last_error = bw.err;
        return bw.err;
    }

    g_last_error = GZFMT_OK;
    return (int32_t)bw.pos;
}

/* ---- RFC 1951 DEFLATE Inflate (Stored + Fixed Huffman) ---- */

static int32_t deflate_inflate_internal(
    const uint8_t *src,
    uint32_t src_len,
    uint8_t *dst,
    uint32_t dst_cap,
    uint32_t *out_written,
    uint32_t *out_consumed
) {
    BitReader br;
    uint32_t out_pos = 0u;
    uint32_t bfinal = 0u;

    if (src == NULL || dst == NULL) {
        return GZFMT_ERR_PARAM;
    }

    br_init(&br, src, src_len);

    do {
        uint32_t btype = 0u;
        int32_t rc;

        rc = br_read_bits(&br, 1u, &bfinal);
        if (rc != GZFMT_OK) {
            return rc;
        }
        rc = br_read_bits(&br, 2u, &btype);
        if (rc != GZFMT_OK) {
            return rc;
        }

        if (btype == DEFLATE_BTYPE_STORED) {
            uint8_t hdr[4];
            uint32_t len;
            uint32_t nlen;
            br_align_byte(&br);
            rc = br_read_aligned_bytes(&br, hdr, 4u);
            if (rc != GZFMT_OK) {
                return rc;
            }
            len = gz_read_le16(hdr);
            nlen = gz_read_le16(hdr + 2u);
            if ((len ^ nlen) != 0xFFFFu) {
                return GZFMT_ERR_FORMAT;
            }
            if (out_pos + len > dst_cap) {
                return GZFMT_ERR_OVERFLOW;
            }
            rc = br_read_aligned_bytes(&br, dst + out_pos, len);
            if (rc != GZFMT_OK) {
                return rc;
            }
            out_pos += len;
        } else if (btype == DEFLATE_BTYPE_FIXED) {
            for (;;) {
                uint32_t sym = 0u;
                rc = fixed_read_litlen(&br, &sym);
                if (rc != GZFMT_OK) {
                    return rc;
                }
                if (sym < 256u) {
                    if (out_pos >= dst_cap) {
                        return GZFMT_ERR_OVERFLOW;
                    }
                    dst[out_pos++] = (uint8_t)sym;
                } else if (sym == 256u) {
                    break;
                } else if (sym <= 285u) {
                    uint32_t lidx = sym - 257u;
                    uint32_t length = k_len_base[lidx];
                    uint32_t lextra = k_len_extra[lidx];
                    uint32_t extra_val = 0u;
                    uint32_t dcode = 0u;
                    uint32_t dist;
                    uint32_t dextra;
                    uint32_t k;

                    if (lextra > 0u) {
                        rc = br_read_bits(&br, lextra, &extra_val);
                        if (rc != GZFMT_OK) {
                            return rc;
                        }
                        length += extra_val;
                    }
                    rc = fixed_read_dist_code(&br, &dcode);
                    if (rc != GZFMT_OK) {
                        return rc;
                    }
                    dist = k_dist_base[dcode];
                    dextra = k_dist_extra[dcode];
                    if (dextra > 0u) {
                        rc = br_read_bits(&br, dextra, &extra_val);
                        if (rc != GZFMT_OK) {
                            return rc;
                        }
                        dist += extra_val;
                    }
                    if (dist == 0u || dist > out_pos) {
                        return GZFMT_ERR_FORMAT;
                    }
                    if (out_pos + length > dst_cap) {
                        return GZFMT_ERR_OVERFLOW;
                    }
                    for (k = 0u; k < length; k++) {
                        dst[out_pos] = dst[out_pos - dist];
                        out_pos++;
                    }
                } else {
                    return GZFMT_ERR_FORMAT;
                }
            }
        } else if (btype == DEFLATE_BTYPE_DYNAMIC) {
            return GZFMT_ERR_UNSUPPORTED;
        } else {
            return GZFMT_ERR_FORMAT;
        }
    } while (bfinal == 0u);

    br_align_byte(&br);
    if (out_written != NULL) {
        *out_written = out_pos;
    }
    if (out_consumed != NULL) {
        *out_consumed = br_bytes_consumed(&br);
    }
    return GZFMT_OK;
}

WASM_EXPORT int32_t deflate_decompress(
    const uint8_t *src,
    uint32_t src_len,
    uint8_t *dst,
    uint32_t dst_cap,
    uint32_t *out_len
) {
    uint32_t written = 0u;
    uint32_t consumed = 0u;
    int32_t rc = deflate_inflate_internal(src, src_len, dst, dst_cap, &written, &consumed);
    if (rc != GZFMT_OK) {
        g_last_error = rc;
        return rc;
    }
    if (out_len != NULL) {
        *out_len = written;
    }
    g_last_error = GZFMT_OK;
    return (int32_t)written;
}

/* ---- RFC 1952 GZIP Header Build / Parse ---- */

WASM_EXPORT uint32_t gzip_is_valid_magic(const uint8_t *buf, uint32_t len) {
    if (buf == NULL || len < 3u) {
        return 0u;
    }
    return (buf[0] == GZIP_ID1 && buf[1] == GZIP_ID2 && buf[2] == GZIP_CM_DEFLATE) ? 1u : 0u;
}

WASM_EXPORT int32_t gzip_header_parse(
    const uint8_t *src,
    uint32_t src_len,
    GzipHeader *out
) {
    GzipHeader h;
    uint32_t pos = GZIP_HEADER_MIN_LEN;

    if (src == NULL) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    if (src_len < GZIP_HEADER_MIN_LEN) {
        g_last_error = GZFMT_ERR_TRUNCATED;
        return GZFMT_ERR_TRUNCATED;
    }
    if (src[0] != GZIP_ID1 || src[1] != GZIP_ID2) {
        g_last_error = GZFMT_ERR_FORMAT;
        return GZFMT_ERR_FORMAT;
    }
    if (src[2] != GZIP_CM_DEFLATE) {
        g_last_error = GZFMT_ERR_UNSUPPORTED;
        return GZFMT_ERR_UNSUPPORTED;
    }
    if ((src[3] & GZIP_FLG_RESERVED) != 0u) {
        g_last_error = GZFMT_ERR_FORMAT;
        return GZFMT_ERR_FORMAT;
    }

    gz_zero_bytes((uint8_t *)&h, (uint32_t)sizeof(h));
    h.flg = (uint32_t)src[3];
    h.mtime = gz_read_le32(src + 4u);
    h.xfl = (uint32_t)src[8];
    h.os = (uint32_t)src[9];

    if ((h.flg & GZIP_FLG_FEXTRA) != 0u) {
        uint32_t xlen;
        if (pos + 2u > src_len) {
            g_last_error = GZFMT_ERR_TRUNCATED;
            return GZFMT_ERR_TRUNCATED;
        }
        xlen = gz_read_le16(src + pos);
        pos += 2u;
        if (pos + xlen > src_len) {
            g_last_error = GZFMT_ERR_TRUNCATED;
            return GZFMT_ERR_TRUNCATED;
        }
        h.extra_off = pos;
        h.extra_len = xlen;
        pos += xlen;
    }

    if ((h.flg & GZIP_FLG_FNAME) != 0u) {
        uint32_t start = pos;
        while (pos < src_len && src[pos] != 0u) {
            pos++;
        }
        if (pos >= src_len) {
            g_last_error = GZFMT_ERR_TRUNCATED;
            return GZFMT_ERR_TRUNCATED;
        }
        h.fname_off = start;
        h.fname_len = pos - start;
        pos++; /* skip NUL */
    }

    if ((h.flg & GZIP_FLG_FCOMMENT) != 0u) {
        uint32_t start = pos;
        while (pos < src_len && src[pos] != 0u) {
            pos++;
        }
        if (pos >= src_len) {
            g_last_error = GZFMT_ERR_TRUNCATED;
            return GZFMT_ERR_TRUNCATED;
        }
        h.fcomment_off = start;
        h.fcomment_len = pos - start;
        pos++; /* skip NUL */
    }

    if ((h.flg & GZIP_FLG_FHCRC) != 0u) {
        uint32_t calc_crc;
        uint32_t stored_hcrc;
        if (pos + 2u > src_len) {
            g_last_error = GZFMT_ERR_TRUNCATED;
            return GZFMT_ERR_TRUNCATED;
        }
        stored_hcrc = gz_read_le16(src + pos);
        calc_crc = gzip_crc32(src, pos) & 0xFFFFu;
        if (stored_hcrc != calc_crc) {
            g_last_error = GZFMT_ERR_CRC;
            return GZFMT_ERR_CRC;
        }
        h.hcrc = stored_hcrc;
        h.has_hcrc = 1u;
        pos += 2u;
    }

    h.header_len = pos;
    g_last_gzip_hdr = h;
    if (out != NULL) {
        *out = h;
    }
    g_last_error = GZFMT_OK;
    return (int32_t)pos;
}

/* Convenience accessors for the last parsed gzip header */
WASM_EXPORT uint32_t gzip_last_flg(void) { return g_last_gzip_hdr.flg; }
WASM_EXPORT uint32_t gzip_last_mtime(void) { return g_last_gzip_hdr.mtime; }
WASM_EXPORT uint32_t gzip_last_xfl(void) { return g_last_gzip_hdr.xfl; }
WASM_EXPORT uint32_t gzip_last_os(void) { return g_last_gzip_hdr.os; }
WASM_EXPORT uint32_t gzip_last_header_len(void) { return g_last_gzip_hdr.header_len; }
WASM_EXPORT uint32_t gzip_last_extra_off(void) { return g_last_gzip_hdr.extra_off; }
WASM_EXPORT uint32_t gzip_last_extra_len(void) { return g_last_gzip_hdr.extra_len; }
WASM_EXPORT uint32_t gzip_last_fname_off(void) { return g_last_gzip_hdr.fname_off; }
WASM_EXPORT uint32_t gzip_last_fname_len(void) { return g_last_gzip_hdr.fname_len; }
WASM_EXPORT uint32_t gzip_last_fcomment_off(void) { return g_last_gzip_hdr.fcomment_off; }
WASM_EXPORT uint32_t gzip_last_fcomment_len(void) { return g_last_gzip_hdr.fcomment_len; }
WASM_EXPORT uint32_t gzip_last_hcrc(void) { return g_last_gzip_hdr.hcrc; }
WASM_EXPORT uint32_t gzip_last_has_hcrc(void) { return g_last_gzip_hdr.has_hcrc; }

WASM_EXPORT int32_t gzip_header_build(
    uint8_t *dst,
    uint32_t dst_cap,
    uint32_t mtime,
    BYTE xfl,
    BYTE os,
    const uint8_t *extra,
    uint32_t extra_len,
    const uint8_t *fname,
    const uint8_t *fcomment,
    uint32_t flags
) {
    uint32_t flg = 0u;
    uint32_t pos = GZIP_HEADER_MIN_LEN;

    if (dst == NULL || dst_cap < GZIP_HEADER_MIN_LEN) {
        g_last_error = GZFMT_ERR_OVERFLOW;
        return GZFMT_ERR_OVERFLOW;
    }
    if ((flags & GZIP_FLG_FTEXT) != 0u) {
        flg |= GZIP_FLG_FTEXT;
    }
    if (extra != NULL && extra_len > 0u) {
        if (extra_len > 0xFFFFu) {
            g_last_error = GZFMT_ERR_PARAM;
            return GZFMT_ERR_PARAM;
        }
        flg |= GZIP_FLG_FEXTRA;
    }
    if (fname != NULL) {
        flg |= GZIP_FLG_FNAME;
    }
    if (fcomment != NULL) {
        flg |= GZIP_FLG_FCOMMENT;
    }
    if ((flags & GZIP_FLG_FHCRC) != 0u) {
        flg |= GZIP_FLG_FHCRC;
    }

    dst[0] = GZIP_ID1;
    dst[1] = GZIP_ID2;
    dst[2] = GZIP_CM_DEFLATE;
    dst[3] = (uint8_t)flg;
    gz_write_le32(dst + 4u, mtime);
    dst[8] = xfl;
    dst[9] = os;

    if ((flg & GZIP_FLG_FEXTRA) != 0u) {
        if (pos + 2u + extra_len > dst_cap) {
            g_last_error = GZFMT_ERR_OVERFLOW;
            return GZFMT_ERR_OVERFLOW;
        }
        gz_write_le16(dst + pos, extra_len);
        pos += 2u;
        gz_copy_bytes(dst + pos, extra, extra_len);
        pos += extra_len;
    }

    if ((flg & GZIP_FLG_FNAME) != 0u) {
        uint32_t flen = gz_cstr_len(fname);
        if (pos + flen + 1u > dst_cap) {
            g_last_error = GZFMT_ERR_OVERFLOW;
            return GZFMT_ERR_OVERFLOW;
        }
        if (flen > 0u) {
            gz_copy_bytes(dst + pos, fname, flen);
            pos += flen;
        }
        dst[pos++] = 0u;
    }

    if ((flg & GZIP_FLG_FCOMMENT) != 0u) {
        uint32_t clen = gz_cstr_len(fcomment);
        if (pos + clen + 1u > dst_cap) {
            g_last_error = GZFMT_ERR_OVERFLOW;
            return GZFMT_ERR_OVERFLOW;
        }
        if (clen > 0u) {
            gz_copy_bytes(dst + pos, fcomment, clen);
            pos += clen;
        }
        dst[pos++] = 0u;
    }

    if ((flg & GZIP_FLG_FHCRC) != 0u) {
        uint32_t hcrc;
        if (pos + 2u > dst_cap) {
            g_last_error = GZFMT_ERR_OVERFLOW;
            return GZFMT_ERR_OVERFLOW;
        }
        hcrc = gzip_crc32(dst, pos) & 0xFFFFu;
        gz_write_le16(dst + pos, hcrc);
        pos += 2u;
    }

    g_last_error = GZFMT_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t gzip_trailer_parse(
    const uint8_t *src,
    uint32_t src_len,
    uint32_t *out_crc,
    uint32_t *out_isize
) {
    if (src == NULL) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    if (src_len < GZIP_TRAILER_LEN) {
        g_last_error = GZFMT_ERR_TRUNCATED;
        return GZFMT_ERR_TRUNCATED;
    }
    if (out_crc != NULL) {
        *out_crc = gz_read_le32(src);
    }
    if (out_isize != NULL) {
        *out_isize = gz_read_le32(src + 4u);
    }
    g_last_error = GZFMT_OK;
    return (int32_t)GZIP_TRAILER_LEN;
}

WASM_EXPORT int32_t gzip_trailer_write(
    uint8_t *dst,
    uint32_t dst_cap,
    uint32_t crc,
    uint32_t isize
) {
    if (dst == NULL) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    if (dst_cap < GZIP_TRAILER_LEN) {
        g_last_error = GZFMT_ERR_OVERFLOW;
        return GZFMT_ERR_OVERFLOW;
    }
    gz_write_le32(dst, crc);
    gz_write_le32(dst + 4u, isize);
    g_last_error = GZFMT_OK;
    return (int32_t)GZIP_TRAILER_LEN;
}

/* ---- RFC 1952 GZIP Compress / Decompress ---- */

WASM_EXPORT uint32_t gzip_stored_bound(uint32_t src_len, uint32_t hdr_len) {
    if (hdr_len < GZIP_HEADER_MIN_LEN) {
        hdr_len = GZIP_HEADER_MIN_LEN;
    }
    return hdr_len + deflate_stored_bound(src_len) + GZIP_TRAILER_LEN;
}

WASM_EXPORT int32_t gzip_compress_stored(
    const uint8_t *src,
    uint32_t src_len,
    uint8_t *dst,
    uint32_t dst_cap,
    uint32_t mtime,
    BYTE os
) {
    int32_t hlen;
    int32_t dlen;
    uint32_t pos;
    uint32_t crc;

    if (dst == NULL || (src_len > 0u && src == NULL)) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    hlen = gzip_header_build(dst, dst_cap, mtime, 0u, os, NULL, 0u, NULL, NULL, 0u);
    if (hlen < 0) {
        return hlen;
    }
    pos = (uint32_t)hlen;
    if (pos + GZIP_TRAILER_LEN > dst_cap) {
        g_last_error = GZFMT_ERR_OVERFLOW;
        return GZFMT_ERR_OVERFLOW;
    }
    dlen = deflate_compress_stored(src, src_len, dst + pos, dst_cap - pos - GZIP_TRAILER_LEN);
    if (dlen < 0) {
        return dlen;
    }
    pos += (uint32_t)dlen;
    crc = gzip_crc32(src, src_len);
    gz_write_le32(dst + pos, crc);
    gz_write_le32(dst + pos + 4u, src_len);
    pos += GZIP_TRAILER_LEN;

    g_last_error = GZFMT_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t gzip_compress_fixed(
    const uint8_t *src,
    uint32_t src_len,
    uint8_t *dst,
    uint32_t dst_cap,
    uint32_t mtime,
    BYTE os
) {
    int32_t hlen;
    int32_t dlen;
    uint32_t pos;
    uint32_t crc;

    if (dst == NULL || (src_len > 0u && src == NULL)) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    hlen = gzip_header_build(dst, dst_cap, mtime, 0u, os, NULL, 0u, NULL, NULL, 0u);
    if (hlen < 0) {
        return hlen;
    }
    pos = (uint32_t)hlen;
    if (pos + GZIP_TRAILER_LEN > dst_cap) {
        g_last_error = GZFMT_ERR_OVERFLOW;
        return GZFMT_ERR_OVERFLOW;
    }
    dlen = deflate_compress_fixed(src, src_len, dst + pos, dst_cap - pos - GZIP_TRAILER_LEN);
    if (dlen < 0) {
        return dlen;
    }
    pos += (uint32_t)dlen;
    crc = gzip_crc32(src, src_len);
    gz_write_le32(dst + pos, crc);
    gz_write_le32(dst + pos + 4u, src_len);
    pos += GZIP_TRAILER_LEN;

    g_last_error = GZFMT_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t gzip_decompress(
    const uint8_t *src,
    uint32_t src_len,
    uint8_t *dst,
    uint32_t dst_cap,
    uint32_t *out_len
) {
    int32_t hlen;
    uint32_t payload_off;
    uint32_t payload_avail;
    uint32_t written = 0u;
    uint32_t consumed = 0u;
    uint32_t trailer_off;
    uint32_t expected_crc;
    uint32_t expected_isize;
    uint32_t actual_crc;
    int32_t rc;

    if (src == NULL || dst == NULL) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    hlen = gzip_header_parse(src, src_len, NULL);
    if (hlen < 0) {
        return hlen;
    }
    payload_off = (uint32_t)hlen;
    if (src_len < payload_off + GZIP_TRAILER_LEN) {
        g_last_error = GZFMT_ERR_TRUNCATED;
        return GZFMT_ERR_TRUNCATED;
    }
    payload_avail = src_len - payload_off - GZIP_TRAILER_LEN;
    rc = deflate_inflate_internal(src + payload_off, payload_avail, dst, dst_cap, &written, &consumed);
    if (rc != GZFMT_OK) {
        g_last_error = rc;
        return rc;
    }
    trailer_off = payload_off + consumed;
    if (trailer_off + GZIP_TRAILER_LEN > src_len) {
        g_last_error = GZFMT_ERR_TRUNCATED;
        return GZFMT_ERR_TRUNCATED;
    }
    expected_crc = gz_read_le32(src + trailer_off);
    expected_isize = gz_read_le32(src + trailer_off + 4u);
    actual_crc = gzip_crc32(dst, written);
    if (actual_crc != expected_crc) {
        g_last_error = GZFMT_ERR_CRC;
        return GZFMT_ERR_CRC;
    }
    if (written != expected_isize) {
        g_last_error = GZFMT_ERR_ISIZE;
        return GZFMT_ERR_ISIZE;
    }
    if (out_len != NULL) {
        *out_len = written;
    }
    g_last_error = GZFMT_OK;
    return (int32_t)written;
}

/* ---- RFC 1950 ZLIB Header Build / Parse ---- */

WASM_EXPORT uint32_t zlib_header_check(BYTE cmf, BYTE flg) {
    uint32_t cm = (uint32_t)(cmf & 0x0Fu);
    uint32_t cinfo = (uint32_t)((cmf >> 4) & 0x0Fu);
    uint32_t word = ((uint32_t)cmf << 8) | (uint32_t)flg;
    if (cm != ZLIB_CM_DEFLATE || cinfo > ZLIB_CINFO_MAX) {
        return 0u;
    }
    return ((word % 31u) == 0u) ? 1u : 0u;
}

WASM_EXPORT int32_t zlib_header_build(
    uint8_t *dst,
    uint32_t dst_cap,
    BYTE cinfo,
    BYTE flevel,
    uint32_t use_dict,
    uint32_t dictid
) {
    uint32_t cmf;
    uint32_t flg;
    uint32_t hdr_len;
    uint32_t rem;

    if (dst == NULL) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    if (cinfo > ZLIB_CINFO_MAX || flevel > 3u) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    hdr_len = (use_dict != 0u) ? (ZLIB_HEADER_MIN_LEN + ZLIB_DICTID_LEN) : ZLIB_HEADER_MIN_LEN;
    if (dst_cap < hdr_len) {
        g_last_error = GZFMT_ERR_OVERFLOW;
        return GZFMT_ERR_OVERFLOW;
    }

    cmf = ((uint32_t)cinfo << 4) | ZLIB_CM_DEFLATE;
    flg = ((uint32_t)flevel << 6) | ((use_dict != 0u) ? ZLIB_FLG_FDICT : 0u);
    rem = ((cmf << 8) | flg) % 31u;
    if (rem != 0u) {
        flg += 31u - rem;
    }

    dst[0] = (uint8_t)cmf;
    dst[1] = (uint8_t)flg;
    if (use_dict != 0u) {
        gz_write_be32(dst + 2u, dictid);
    }
    g_last_error = GZFMT_OK;
    return (int32_t)hdr_len;
}

WASM_EXPORT int32_t zlib_header_parse(
    const uint8_t *src,
    uint32_t src_len,
    ZlibHeader *out
) {
    ZlibHeader h;
    uint32_t cmf;
    uint32_t flg;
    uint32_t pos = ZLIB_HEADER_MIN_LEN;

    if (src == NULL) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    if (src_len < ZLIB_HEADER_MIN_LEN) {
        g_last_error = GZFMT_ERR_TRUNCATED;
        return GZFMT_ERR_TRUNCATED;
    }
    cmf = (uint32_t)src[0];
    flg = (uint32_t)src[1];
    if (zlib_header_check((BYTE)cmf, (BYTE)flg) == 0u) {
        g_last_error = GZFMT_ERR_FORMAT;
        return GZFMT_ERR_FORMAT;
    }

    gz_zero_bytes((uint8_t *)&h, (uint32_t)sizeof(h));
    h.cm = cmf & 0x0Fu;
    h.cinfo = (cmf >> 4) & 0x0Fu;
    h.window_size = 1u << (h.cinfo + 8u);
    h.flevel = (flg >> 6) & 0x03u;
    h.fdict = (flg & ZLIB_FLG_FDICT) ? 1u : 0u;
    if (h.fdict != 0u) {
        if (src_len < ZLIB_HEADER_MIN_LEN + ZLIB_DICTID_LEN) {
            g_last_error = GZFMT_ERR_TRUNCATED;
            return GZFMT_ERR_TRUNCATED;
        }
        h.dictid = gz_read_be32(src + 2u);
        pos += ZLIB_DICTID_LEN;
    }
    h.header_len = pos;
    g_last_zlib_hdr = h;
    if (out != NULL) {
        *out = h;
    }
    g_last_error = GZFMT_OK;
    return (int32_t)pos;
}

/* Convenience accessors for the last parsed zlib header */
WASM_EXPORT uint32_t zlib_last_cm(void) { return g_last_zlib_hdr.cm; }
WASM_EXPORT uint32_t zlib_last_cinfo(void) { return g_last_zlib_hdr.cinfo; }
WASM_EXPORT uint32_t zlib_last_window_size(void) { return g_last_zlib_hdr.window_size; }
WASM_EXPORT uint32_t zlib_last_flevel(void) { return g_last_zlib_hdr.flevel; }
WASM_EXPORT uint32_t zlib_last_fdict(void) { return g_last_zlib_hdr.fdict; }
WASM_EXPORT uint32_t zlib_last_dictid(void) { return g_last_zlib_hdr.dictid; }
WASM_EXPORT uint32_t zlib_last_header_len(void) { return g_last_zlib_hdr.header_len; }

WASM_EXPORT int32_t zlib_trailer_read(
    const uint8_t *src,
    uint32_t src_len,
    uint32_t *out_adler
) {
    if (src == NULL) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    if (src_len < ZLIB_TRAILER_LEN) {
        g_last_error = GZFMT_ERR_TRUNCATED;
        return GZFMT_ERR_TRUNCATED;
    }
    if (out_adler != NULL) {
        *out_adler = gz_read_be32(src);
    }
    g_last_error = GZFMT_OK;
    return (int32_t)ZLIB_TRAILER_LEN;
}

WASM_EXPORT int32_t zlib_trailer_write(
    uint8_t *dst,
    uint32_t dst_cap,
    uint32_t adler
) {
    if (dst == NULL) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    if (dst_cap < ZLIB_TRAILER_LEN) {
        g_last_error = GZFMT_ERR_OVERFLOW;
        return GZFMT_ERR_OVERFLOW;
    }
    gz_write_be32(dst, adler);
    g_last_error = GZFMT_OK;
    return (int32_t)ZLIB_TRAILER_LEN;
}

/* ---- RFC 1950 ZLIB Compress / Decompress ---- */

WASM_EXPORT uint32_t zlib_stored_bound(uint32_t src_len) {
    return ZLIB_HEADER_MIN_LEN + deflate_stored_bound(src_len) + ZLIB_TRAILER_LEN;
}

WASM_EXPORT int32_t zlib_compress_stored(
    const uint8_t *src,
    uint32_t src_len,
    uint8_t *dst,
    uint32_t dst_cap,
    BYTE flevel
) {
    int32_t hlen;
    int32_t dlen;
    uint32_t pos;
    uint32_t adler;

    if (dst == NULL || (src_len > 0u && src == NULL)) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    if (flevel > 3u) {
        flevel = 0u;
    }
    hlen = zlib_header_build(dst, dst_cap, 7u, flevel, 0u, 0u);
    if (hlen < 0) {
        return hlen;
    }
    pos = (uint32_t)hlen;
    if (pos + ZLIB_TRAILER_LEN > dst_cap) {
        g_last_error = GZFMT_ERR_OVERFLOW;
        return GZFMT_ERR_OVERFLOW;
    }
    dlen = deflate_compress_stored(src, src_len, dst + pos, dst_cap - pos - ZLIB_TRAILER_LEN);
    if (dlen < 0) {
        return dlen;
    }
    pos += (uint32_t)dlen;
    adler = zlib_adler32(src, src_len);
    gz_write_be32(dst + pos, adler);
    pos += ZLIB_TRAILER_LEN;

    g_last_error = GZFMT_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t zlib_compress_fixed(
    const uint8_t *src,
    uint32_t src_len,
    uint8_t *dst,
    uint32_t dst_cap,
    BYTE flevel
) {
    int32_t hlen;
    int32_t dlen;
    uint32_t pos;
    uint32_t adler;

    if (dst == NULL || (src_len > 0u && src == NULL)) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    if (flevel > 3u) {
        flevel = 2u;
    }
    hlen = zlib_header_build(dst, dst_cap, 7u, flevel, 0u, 0u);
    if (hlen < 0) {
        return hlen;
    }
    pos = (uint32_t)hlen;
    if (pos + ZLIB_TRAILER_LEN > dst_cap) {
        g_last_error = GZFMT_ERR_OVERFLOW;
        return GZFMT_ERR_OVERFLOW;
    }
    dlen = deflate_compress_fixed(src, src_len, dst + pos, dst_cap - pos - ZLIB_TRAILER_LEN);
    if (dlen < 0) {
        return dlen;
    }
    pos += (uint32_t)dlen;
    adler = zlib_adler32(src, src_len);
    gz_write_be32(dst + pos, adler);
    pos += ZLIB_TRAILER_LEN;

    g_last_error = GZFMT_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t zlib_decompress(
    const uint8_t *src,
    uint32_t src_len,
    uint8_t *dst,
    uint32_t dst_cap,
    uint32_t *out_len
) {
    int32_t hlen;
    uint32_t payload_off;
    uint32_t payload_avail;
    uint32_t written = 0u;
    uint32_t consumed = 0u;
    uint32_t trailer_off;
    uint32_t expected_adler;
    uint32_t actual_adler;
    int32_t rc;

    if (src == NULL || dst == NULL) {
        g_last_error = GZFMT_ERR_PARAM;
        return GZFMT_ERR_PARAM;
    }
    hlen = zlib_header_parse(src, src_len, NULL);
    if (hlen < 0) {
        return hlen;
    }
    if (g_last_zlib_hdr.fdict != 0u) {
        g_last_error = GZFMT_ERR_NEED_DICT;
        return GZFMT_ERR_NEED_DICT;
    }
    payload_off = (uint32_t)hlen;
    if (src_len < payload_off + ZLIB_TRAILER_LEN) {
        g_last_error = GZFMT_ERR_TRUNCATED;
        return GZFMT_ERR_TRUNCATED;
    }
    payload_avail = src_len - payload_off - ZLIB_TRAILER_LEN;
    rc = deflate_inflate_internal(src + payload_off, payload_avail, dst, dst_cap, &written, &consumed);
    if (rc != GZFMT_OK) {
        g_last_error = rc;
        return rc;
    }
    trailer_off = payload_off + consumed;
    if (trailer_off + ZLIB_TRAILER_LEN > src_len) {
        g_last_error = GZFMT_ERR_TRUNCATED;
        return GZFMT_ERR_TRUNCATED;
    }
    expected_adler = gz_read_be32(src + trailer_off);
    actual_adler = zlib_adler32(dst, written);
    if (actual_adler != expected_adler) {
        g_last_error = GZFMT_ERR_ADLER;
        return GZFMT_ERR_ADLER;
    }
    if (out_len != NULL) {
        *out_len = written;
    }
    g_last_error = GZFMT_OK;
    return (int32_t)written;
}
