/*
 * Modern zlib / DEFLATE / gzip inflate core ported to standalone wasm32 C.
 *
 * Verified specification origins:
 *   - IETF RFC 1950: ZLIB Compressed Data Format Specification v3.3
 *       (CMF/FLG header validation, CINFO window size, FDICT/DICTID,
 *        FCHECK mod-31 check, Adler-32 checksum mod 65521)
 *   - IETF RFC 1951: DEFLATE Compressed Data Format Specification v1.3
 *       (LSB-first bit reader, BTYPE=0 stored blocks with LEN/NLEN check,
 *        BTYPE=1 fixed Huffman trees, BTYPE=2 dynamic Huffman trees with
 *        code-length alphabet and repeat codes 16/17/18, canonical Huffman
 *        decoding, LZ77 length/distance decoding with overlap copy)
 *   - IETF RFC 1952: GZIP File Format Specification v4.3
 *       (magic 0x1F 0x8B, CM=8, FTEXT/FHCRC/FEXTRA/FNAME/FCOMMENT flags,
 *        CRC-32 IEEE 802.3 reflected polynomial 0xEDB88320, ISIZE mod 2^32,
 *        concatenated gzip members)
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;

/* ---- Status codes (matching zlib conventions) ---- */

#define ZLIB_OK              0
#define ZLIB_STREAM_END      1
#define ZLIB_NEED_DICT       2
#define ZLIB_ERR_PARAM      (-2)
#define ZLIB_ERR_DATA       (-3)
#define ZLIB_ERR_MEM        (-4)
#define ZLIB_ERR_BUF        (-5)
#define ZLIB_ERR_VERSION    (-6)

/* ---- Detected format codes for zlib_auto_uncompress ---- */

#define ZLIB_FMT_UNKNOWN     0u
#define ZLIB_FMT_GZIP        1u
#define ZLIB_FMT_ZLIB        2u
#define ZLIB_FMT_RAW_DEFLATE 3u

/* ---- Protocol constants ---- */

#define ADLER_BASE           65521u
#define ADLER_NMAX           5552u

#define GZIP_ID1             0x1Fu
#define GZIP_ID2             0x8Bu
#define GZIP_CM_DEFLATE      8u
#define GZIP_FLAG_FTEXT      0x01u
#define GZIP_FLAG_FHCRC      0x02u
#define GZIP_FLAG_FEXTRA     0x04u
#define GZIP_FLAG_FNAME      0x08u
#define GZIP_FLAG_FCOMMENT   0x10u
#define GZIP_FLAG_RESERVED   0xE0u

#define ZLIB_CM_DEFLATE      8u
#define ZLIB_MAX_BITS        15
#define ZLIB_MAX_LCODES      286
#define ZLIB_MAX_DCODES      30
#define ZLIB_MAX_CODES       (ZLIB_MAX_LCODES + ZLIB_MAX_DCODES)
#define ZLIB_FIX_LCODES      288

#define ZLIB_IN_POOL_CAP     (64u * 1024u)
#define ZLIB_OUT_POOL_CAP    (256u * 1024u)

/* ---- Static pools (zero heap, zero imports) ---- */

static uint32_t g_crc32_table[256];
static uint32_t g_crc32_ready = 0;
static int32_t  g_last_error = ZLIB_OK;

static BYTE g_in_pool[ZLIB_IN_POOL_CAP];
static BYTE g_out_pool[ZLIB_OUT_POOL_CAP];

/* Canonical Huffman table (RFC 1951 section 3.2.2) */
typedef struct {
    int16_t count[ZLIB_MAX_BITS + 1];
    int16_t symbol[ZLIB_FIX_LCODES];
} z_huffman_t;

/* Scratch Huffman tables in static storage to keep wasm stack tiny */
static z_huffman_t g_fixed_lencode;
static z_huffman_t g_fixed_distcode;
static uint32_t    g_fixed_ready = 0;

static z_huffman_t g_dyn_lencode;
static z_huffman_t g_dyn_distcode;
static int16_t     g_lengths[ZLIB_MAX_CODES];

/* ---- Freestanding helpers ---- */

static void z_zero_i16(int16_t *p, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static uint16_t z_read_le16(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t z_read_le32(const BYTE *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static uint32_t z_read_be32(const BYTE *p) {
    return ((uint32_t)p[0] << 24)
         | ((uint32_t)p[1] << 16)
         | ((uint32_t)p[2] << 8)
         | (uint32_t)p[3];
}

static void z_write_le16(BYTE *p, uint16_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static void z_write_le32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static void z_write_be32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

static int32_t z_set_err(int32_t code) {
    g_last_error = code;
    return code;
}

/* ---- Module metadata & static pool accessors ---- */

WASM_EXPORT uint32_t zlib_version(void) {
    /* Encodes version 1.3.1.0 */
    return 0x01030100u;
}

WASM_EXPORT int32_t zlib_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void zlib_reset(void) {
    g_last_error = ZLIB_OK;
}

WASM_EXPORT BYTE *zlib_get_in_buf(void) {
    return g_in_pool;
}

WASM_EXPORT uint32_t zlib_get_in_cap(void) {
    return ZLIB_IN_POOL_CAP;
}

WASM_EXPORT BYTE *zlib_get_out_buf(void) {
    return g_out_pool;
}

WASM_EXPORT uint32_t zlib_get_out_cap(void) {
    return ZLIB_OUT_POOL_CAP;
}

/* ---- RFC 1950 Adler-32 checksum ---- */

WASM_EXPORT uint32_t zlib_adler32(uint32_t adler, const BYTE *buf, uint32_t len) {
    uint32_t s1 = adler & 0xFFFFu;
    uint32_t s2 = (adler >> 16) & 0xFFFFu;
    uint32_t pos = 0;

    if (buf == NULL) {
        return 1u;
    }

    while (len > 0) {
        uint32_t chunk = (len < ADLER_NMAX) ? len : ADLER_NMAX;
        uint32_t i;
        for (i = 0; i < chunk; i++) {
            s1 += (uint32_t)buf[pos + i];
            s2 += s1;
        }
        s1 %= ADLER_BASE;
        s2 %= ADLER_BASE;
        pos += chunk;
        len -= chunk;
    }
    return (s2 << 16) | s1;
}

WASM_EXPORT uint32_t zlib_adler32_combine(uint32_t adler1, uint32_t adler2, uint32_t len2) {
    uint32_t rem = len2 % ADLER_BASE;
    uint32_t sum1 = adler1 & 0xFFFFu;
    uint32_t sum2 = (rem * sum1) % ADLER_BASE;

    sum1 += (adler2 & 0xFFFFu) + ADLER_BASE - 1u;
    sum2 += ((adler1 >> 16) & 0xFFFFu) + ((adler2 >> 16) & 0xFFFFu) + ADLER_BASE - rem;
    if (sum1 >= ADLER_BASE) sum1 -= ADLER_BASE;
    if (sum1 >= ADLER_BASE) sum1 -= ADLER_BASE;
    if (sum2 >= (ADLER_BASE << 1)) sum2 -= (ADLER_BASE << 1);
    if (sum2 >= ADLER_BASE) sum2 -= ADLER_BASE;
    return sum1 | (sum2 << 16);
}

/* ---- RFC 1952 CRC-32 checksum (IEEE 802.3, reflected 0xEDB88320) ---- */

WASM_EXPORT void zlib_crc32_init(void) {
    uint32_t i;
    if (g_crc32_ready) {
        return;
    }
    for (i = 0; i < 256u; i++) {
        uint32_t c = i;
        uint32_t k;
        for (k = 0; k < 8u; k++) {
            if (c & 1u) {
                c = 0xEDB88320u ^ (c >> 1);
            } else {
                c >>= 1;
            }
        }
        g_crc32_table[i] = c;
    }
    g_crc32_ready = 1u;
}

WASM_EXPORT uint32_t zlib_crc32(uint32_t crc, const BYTE *buf, uint32_t len) {
    uint32_t c = ~crc;
    uint32_t i;

    if (buf == NULL) {
        return 0u;
    }
    if (!g_crc32_ready) {
        zlib_crc32_init();
    }
    for (i = 0; i < len; i++) {
        c = g_crc32_table[(c ^ (uint32_t)buf[i]) & 0xFFu] ^ (c >> 8);
    }
    return ~c;
}

/* ---- RFC 1951 DEFLATE inflate engine ---- */

typedef struct {
    const BYTE *in;
    uint32_t    in_len;
    uint32_t    in_pos;

    BYTE       *out;
    uint32_t    out_cap;
    uint32_t    out_pos;

    uint32_t    bitbuf;
    int32_t     bitcnt;
} z_state_t;

static int32_t z_bits(z_state_t *s, int32_t need) {
    uint32_t val = s->bitbuf;

    while (s->bitcnt < need) {
        if (s->in_pos >= s->in_len) {
            return ZLIB_ERR_DATA;
        }
        val |= ((uint32_t)s->in[s->in_pos++]) << s->bitcnt;
        s->bitcnt += 8;
    }
    s->bitbuf = val >> need;
    s->bitcnt -= need;
    return (int32_t)(val & ((1u << need) - 1u));
}

/*
 * Build canonical Huffman table from symbol code lengths.
 * Returns 0 for a complete code, >0 for incomplete, <0 for oversubscribed.
 */
static int32_t z_construct(z_huffman_t *h, const int16_t *length, int32_t n) {
    int32_t offs[ZLIB_MAX_BITS + 1];
    int32_t len;
    int32_t symbol;
    int32_t left;

    z_zero_i16(h->count, ZLIB_MAX_BITS + 1);
    for (symbol = 0; symbol < n; symbol++) {
        int32_t l = length[symbol];
        if (l < 0 || l > ZLIB_MAX_BITS) {
            return -1;
        }
        h->count[l]++;
    }
    if (h->count[0] == n) {
        return 0;
    }

    left = 1;
    for (len = 1; len <= ZLIB_MAX_BITS; len++) {
        left <<= 1;
        left -= h->count[len];
        if (left < 0) {
            return left;
        }
    }

    offs[1] = 0;
    for (len = 1; len < ZLIB_MAX_BITS; len++) {
        offs[len + 1] = offs[len] + h->count[len];
    }

    for (symbol = 0; symbol < n; symbol++) {
        if (length[symbol] != 0) {
            h->symbol[offs[length[symbol]]++] = (int16_t)symbol;
        }
    }

    return left;
}

static int32_t z_decode(z_state_t *s, const z_huffman_t *h) {
    int32_t len = 1;
    int32_t code = 0;
    int32_t first = 0;
    int32_t index = 0;
    int32_t bitbuf = (int32_t)s->bitbuf;
    int32_t left = s->bitcnt;
    const int16_t *next = h->count + 1;

    for (;;) {
        while (left-- > 0) {
            code |= bitbuf & 1;
            bitbuf >>= 1;
            {
                int32_t count = *next++;
                if (code - count < first) {
                    s->bitbuf = (uint32_t)bitbuf;
                    s->bitcnt = (s->bitcnt - len) & 7;
                    return h->symbol[index + (code - first)];
                }
                index += count;
                first += count;
                first <<= 1;
                code <<= 1;
                len++;
            }
        }
        left = (ZLIB_MAX_BITS + 1) - len;
        if (left == 0) {
            break;
        }
        if (s->in_pos >= s->in_len) {
            return ZLIB_ERR_DATA;
        }
        bitbuf = (int32_t)s->in[s->in_pos++];
        if (left > 8) {
            left = 8;
        }
    }
    return ZLIB_ERR_DATA;
}

static void z_init_fixed_tables(void) {
    int16_t lengths[ZLIB_FIX_LCODES];
    int32_t symbol;

    if (g_fixed_ready) {
        return;
    }

    for (symbol = 0; symbol < 144; symbol++) lengths[symbol] = 8;
    for (; symbol < 256; symbol++) lengths[symbol] = 9;
    for (; symbol < 280; symbol++) lengths[symbol] = 7;
    for (; symbol < 288; symbol++) lengths[symbol] = 8;
    z_construct(&g_fixed_lencode, lengths, ZLIB_FIX_LCODES);

    for (symbol = 0; symbol < ZLIB_MAX_DCODES; symbol++) lengths[symbol] = 5;
    z_construct(&g_fixed_distcode, lengths, ZLIB_MAX_DCODES);

    g_fixed_ready = 1u;
}

static int32_t z_stored(z_state_t *s) {
    uint32_t len;
    uint32_t nlen;
    uint32_t i;

    s->bitbuf = 0;
    s->bitcnt = 0;

    if (s->in_pos + 4u > s->in_len) {
        return ZLIB_ERR_DATA;
    }
    len = (uint32_t)z_read_le16(s->in + s->in_pos);
    nlen = (uint32_t)z_read_le16(s->in + s->in_pos + 2u);
    s->in_pos += 4u;

    if ((len ^ 0xFFFFu) != nlen) {
        return ZLIB_ERR_DATA;
    }
    if (s->in_pos + len > s->in_len) {
        return ZLIB_ERR_DATA;
    }
    if (s->out_pos + len > s->out_cap) {
        return ZLIB_ERR_BUF;
    }

    for (i = 0; i < len; i++) {
        s->out[s->out_pos++] = s->in[s->in_pos++];
    }
    return ZLIB_OK;
}

static int32_t z_codes(z_state_t *s,
                       const z_huffman_t *lencode,
                       const z_huffman_t *distcode) {
    static const uint16_t lens[29] = {
        3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
        35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258
    };
    static const uint8_t lext[29] = {
        0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
        3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0
    };
    static const uint16_t dists[30] = {
        1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
        257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
        8193, 12289, 16385, 24577
    };
    static const uint8_t dext[30] = {
        0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
        7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13
    };

    for (;;) {
        int32_t symbol = z_decode(s, lencode);
        if (symbol < 0) {
            return symbol;
        }
        if (symbol < 256) {
            if (s->out_pos >= s->out_cap) {
                return ZLIB_ERR_BUF;
            }
            s->out[s->out_pos++] = (BYTE)symbol;
        } else if (symbol == 256) {
            return ZLIB_OK;
        } else {
            uint32_t len;
            uint32_t dist;
            int32_t extra;
            uint32_t i;

            symbol -= 257;
            if (symbol >= 29) {
                return ZLIB_ERR_DATA;
            }
            extra = (int32_t)lext[symbol];
            if (extra > 0) {
                int32_t b = z_bits(s, extra);
                if (b < 0) {
                    return b;
                }
                len = (uint32_t)lens[symbol] + (uint32_t)b;
            } else {
                len = (uint32_t)lens[symbol];
            }

            symbol = z_decode(s, distcode);
            if (symbol < 0 || symbol >= 30) {
                return ZLIB_ERR_DATA;
            }
            extra = (int32_t)dext[symbol];
            if (extra > 0) {
                int32_t b = z_bits(s, extra);
                if (b < 0) {
                    return b;
                }
                dist = (uint32_t)dists[symbol] + (uint32_t)b;
            } else {
                dist = (uint32_t)dists[symbol];
            }

            if (dist == 0u || dist > s->out_pos) {
                return ZLIB_ERR_DATA;
            }
            if (s->out_pos + len > s->out_cap) {
                return ZLIB_ERR_BUF;
            }
            for (i = 0; i < len; i++) {
                s->out[s->out_pos] = s->out[s->out_pos - dist];
                s->out_pos++;
            }
        }
    }
}

static int32_t z_fixed(z_state_t *s) {
    z_init_fixed_tables();
    return z_codes(s, &g_fixed_lencode, &g_fixed_distcode);
}

static int32_t z_dynamic(z_state_t *s) {
    static const uint8_t order[19] = {
        16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15
    };
    int32_t nlen;
    int32_t ndist;
    int32_t ncode;
    int32_t index;
    int32_t err;

    nlen = z_bits(s, 5);
    if (nlen < 0) return ZLIB_ERR_DATA;
    nlen += 257;

    ndist = z_bits(s, 5);
    if (ndist < 0) return ZLIB_ERR_DATA;
    ndist += 1;

    ncode = z_bits(s, 4);
    if (ncode < 0) return ZLIB_ERR_DATA;
    ncode += 4;

    if (nlen > ZLIB_MAX_LCODES || ndist > ZLIB_MAX_DCODES) {
        return ZLIB_ERR_DATA;
    }

    z_zero_i16(g_lengths, 19);
    for (index = 0; index < ncode; index++) {
        int32_t b = z_bits(s, 3);
        if (b < 0) return ZLIB_ERR_DATA;
        g_lengths[order[index]] = (int16_t)b;
    }

    err = z_construct(&g_dyn_lencode, g_lengths, 19);
    if (err != 0) {
        return ZLIB_ERR_DATA;
    }

    index = 0;
    while (index < nlen + ndist) {
        int32_t symbol = z_decode(s, &g_dyn_lencode);
        if (symbol < 0) {
            return ZLIB_ERR_DATA;
        }
        if (symbol < 16) {
            g_lengths[index++] = (int16_t)symbol;
        } else {
            int32_t len = 0;
            int32_t rep;
            if (symbol == 16) {
                if (index == 0) {
                    return ZLIB_ERR_DATA;
                }
                len = g_lengths[index - 1];
                rep = z_bits(s, 2);
                if (rep < 0) return ZLIB_ERR_DATA;
                rep += 3;
            } else if (symbol == 17) {
                rep = z_bits(s, 3);
                if (rep < 0) return ZLIB_ERR_DATA;
                rep += 3;
            } else {
                rep = z_bits(s, 7);
                if (rep < 0) return ZLIB_ERR_DATA;
                rep += 11;
            }
            if (index + rep > nlen + ndist) {
                return ZLIB_ERR_DATA;
            }
            while (rep-- > 0) {
                g_lengths[index++] = (int16_t)len;
            }
        }
    }

    if (g_lengths[256] == 0) {
        return ZLIB_ERR_DATA;
    }

    err = z_construct(&g_dyn_lencode, g_lengths, nlen);
    if (err < 0 || (err > 0 && nlen - g_dyn_lencode.count[0] != 1)) {
        return ZLIB_ERR_DATA;
    }

    err = z_construct(&g_dyn_distcode, g_lengths + nlen, ndist);
    if (err < 0 || (err > 0 && ndist - g_dyn_distcode.count[0] != 1)) {
        return ZLIB_ERR_DATA;
    }

    return z_codes(s, &g_dyn_lencode, &g_dyn_distcode);
}

WASM_EXPORT int32_t deflate_inflate(BYTE *dst,
                                    uint32_t dst_cap,
                                    const BYTE *src,
                                    uint32_t src_len,
                                    uint32_t *out_len,
                                    uint32_t *out_consumed) {
    z_state_t s;
    int32_t last;
    int32_t err = ZLIB_OK;

    if (src == NULL || (dst == NULL && dst_cap > 0u)) {
        return z_set_err(ZLIB_ERR_PARAM);
    }

    s.in = src;
    s.in_len = src_len;
    s.in_pos = 0;
    s.out = dst;
    s.out_cap = dst_cap;
    s.out_pos = 0;
    s.bitbuf = 0;
    s.bitcnt = 0;

    do {
        int32_t type;
        last = z_bits(&s, 1);
        if (last < 0) {
            err = ZLIB_ERR_DATA;
            break;
        }
        type = z_bits(&s, 2);
        if (type == 0) {
            err = z_stored(&s);
        } else if (type == 1) {
            err = z_fixed(&s);
        } else if (type == 2) {
            err = z_dynamic(&s);
        } else {
            err = ZLIB_ERR_DATA;
        }
        if (err != ZLIB_OK) {
            break;
        }
    } while (!last);

    if (out_len != NULL) {
        *out_len = s.out_pos;
    }
    if (out_consumed != NULL) {
        *out_consumed = s.in_pos;
    }
    return z_set_err(err);
}

/* Emit valid RFC 1951 stored (uncompressed) DEFLATE blocks */
WASM_EXPORT int32_t deflate_stored(BYTE *dst,
                                   uint32_t dst_cap,
                                   const BYTE *src,
                                   uint32_t src_len,
                                   uint32_t *out_len) {
    uint32_t in_pos = 0;
    uint32_t out_pos = 0;

    if (dst == NULL || (src == NULL && src_len > 0u)) {
        return z_set_err(ZLIB_ERR_PARAM);
    }

    do {
        uint32_t remain = src_len - in_pos;
        uint32_t chunk = (remain > 65535u) ? 65535u : remain;
        uint32_t bfinal = (in_pos + chunk >= src_len) ? 1u : 0u;
        uint32_t i;

        if (out_pos + 5u + chunk > dst_cap) {
            return z_set_err(ZLIB_ERR_BUF);
        }
        dst[out_pos++] = (BYTE)bfinal; /* BFINAL | (BTYPE=0 << 1) */
        z_write_le16(dst + out_pos, (uint16_t)chunk);
        out_pos += 2u;
        z_write_le16(dst + out_pos, (uint16_t)(chunk ^ 0xFFFFu));
        out_pos += 2u;
        for (i = 0; i < chunk; i++) {
            dst[out_pos++] = src[in_pos++];
        }
    } while (in_pos < src_len);

    if (out_len != NULL) {
        *out_len = out_pos;
    }
    return z_set_err(ZLIB_OK);
}

/* ---- RFC 1950 zlib header & wrapper ---- */

WASM_EXPORT int32_t zlib_parse_header(const BYTE *src,
                                      uint32_t src_len,
                                      uint32_t *out_hdr_len,
                                      uint32_t *out_window_bits,
                                      uint32_t *out_fdict,
                                      uint32_t *out_flevel,
                                      uint32_t *out_dictid) {
    uint32_t cmf;
    uint32_t flg;
    uint32_t cm;
    uint32_t cinfo;
    uint32_t fdict;
    uint32_t hdr_len = 2u;
    uint32_t dictid = 0u;

    if (src == NULL || src_len < 2u) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    cmf = (uint32_t)src[0];
    flg = (uint32_t)src[1];
    cm = cmf & 0x0Fu;
    cinfo = (cmf >> 4) & 0x0Fu;

    if (cm != ZLIB_CM_DEFLATE || cinfo > 7u) {
        return z_set_err(ZLIB_ERR_DATA);
    }
    if ((((cmf << 8) | flg) % 31u) != 0u) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    fdict = (flg >> 5) & 1u;
    if (fdict) {
        if (src_len < 6u) {
            return z_set_err(ZLIB_ERR_DATA);
        }
        dictid = z_read_be32(src + 2u);
        hdr_len = 6u;
    }

    if (out_hdr_len != NULL)     *out_hdr_len = hdr_len;
    if (out_window_bits != NULL) *out_window_bits = cinfo + 8u;
    if (out_fdict != NULL)       *out_fdict = fdict;
    if (out_flevel != NULL)      *out_flevel = (flg >> 6) & 3u;
    if (out_dictid != NULL)      *out_dictid = dictid;

    return z_set_err(ZLIB_OK);
}

WASM_EXPORT int32_t zlib_write_header(BYTE *dst,
                                      uint32_t dst_cap,
                                      BYTE window_bits,
                                      BYTE flevel) {
    uint32_t cinfo;
    uint32_t cmf;
    uint32_t flg;
    uint32_t header;

    if (dst == NULL || dst_cap < 2u) {
        return z_set_err(ZLIB_ERR_BUF);
    }
    if (window_bits < 8u || window_bits > 15u || flevel > 3u) {
        return z_set_err(ZLIB_ERR_PARAM);
    }

    cinfo = (uint32_t)window_bits - 8u;
    cmf = (cinfo << 4) | ZLIB_CM_DEFLATE;
    flg = ((uint32_t)flevel << 6);
    header = (cmf << 8) | flg;
    header += 31u - (header % 31u);

    dst[0] = (BYTE)((header >> 8) & 0xFFu);
    dst[1] = (BYTE)(header & 0xFFu);
    return z_set_err(2);
}

WASM_EXPORT int32_t zlib_uncompress_ex(BYTE *dst,
                                       uint32_t dst_cap,
                                       const BYTE *src,
                                       uint32_t src_len,
                                       uint32_t *out_len,
                                       uint32_t *out_consumed) {
    uint32_t hdr_len = 0;
    uint32_t fdict = 0;
    uint32_t dec_len = 0;
    uint32_t dec_consumed = 0;
    uint32_t trailer_pos;
    uint32_t expected_adler;
    uint32_t actual_adler;
    int32_t err;

    err = zlib_parse_header(src, src_len, &hdr_len, NULL, &fdict, NULL, NULL);
    if (err != ZLIB_OK) {
        return err;
    }
    if (fdict) {
        return z_set_err(ZLIB_NEED_DICT);
    }
    if (src_len < hdr_len + 4u) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    err = deflate_inflate(dst,
                          dst_cap,
                          src + hdr_len,
                          src_len - hdr_len - 4u,
                          &dec_len,
                          &dec_consumed);
    if (err != ZLIB_OK) {
        return err;
    }

    trailer_pos = hdr_len + dec_consumed;
    if (trailer_pos + 4u > src_len) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    expected_adler = z_read_be32(src + trailer_pos);
    actual_adler = zlib_adler32(1u, dst, dec_len);
    if (actual_adler != expected_adler) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    if (out_len != NULL) {
        *out_len = dec_len;
    }
    if (out_consumed != NULL) {
        *out_consumed = trailer_pos + 4u;
    }
    return z_set_err(ZLIB_OK);
}

WASM_EXPORT int32_t zlib_uncompress(BYTE *dst,
                                    uint32_t dst_cap,
                                    const BYTE *src,
                                    uint32_t src_len,
                                    uint32_t *out_len) {
    return zlib_uncompress_ex(dst, dst_cap, src, src_len, out_len, NULL);
}

WASM_EXPORT int32_t zlib_wrap_stored(BYTE *dst,
                                     uint32_t dst_cap,
                                     const BYTE *src,
                                     uint32_t src_len,
                                     uint32_t *out_len) {
    uint32_t deflate_len = 0;
    uint32_t adler;
    int32_t hdr_len;
    int32_t err;

    if (dst == NULL || dst_cap < 6u || (src == NULL && src_len > 0u)) {
        return z_set_err(ZLIB_ERR_BUF);
    }

    hdr_len = zlib_write_header(dst, dst_cap, 15u, 0u);
    if (hdr_len < 0) {
        return hdr_len;
    }

    err = deflate_stored(dst + (uint32_t)hdr_len,
                         dst_cap - (uint32_t)hdr_len - 4u,
                         src,
                         src_len,
                         &deflate_len);
    if (err != ZLIB_OK) {
        return err;
    }

    adler = zlib_adler32(1u, src, src_len);
    z_write_be32(dst + (uint32_t)hdr_len + deflate_len, adler);

    if (out_len != NULL) {
        *out_len = (uint32_t)hdr_len + deflate_len + 4u;
    }
    return z_set_err(ZLIB_OK);
}

/* ---- RFC 1952 gzip header & wrapper ---- */

WASM_EXPORT int32_t gzip_parse_header(const BYTE *src,
                                      uint32_t src_len,
                                      uint32_t *out_hdr_len,
                                      uint32_t *out_flags,
                                      uint32_t *out_mtime,
                                      uint32_t *out_xfl,
                                      uint32_t *out_os) {
    uint32_t pos = 10u;
    uint32_t flags;

    if (src == NULL || src_len < 10u) {
        return z_set_err(ZLIB_ERR_DATA);
    }
    if (src[0] != GZIP_ID1 || src[1] != GZIP_ID2 || src[2] != GZIP_CM_DEFLATE) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    flags = (uint32_t)src[3];
    if (flags & GZIP_FLAG_RESERVED) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    if (flags & GZIP_FLAG_FEXTRA) {
        uint32_t xlen;
        if (pos + 2u > src_len) {
            return z_set_err(ZLIB_ERR_DATA);
        }
        xlen = (uint32_t)z_read_le16(src + pos);
        pos += 2u;
        if (pos + xlen > src_len) {
            return z_set_err(ZLIB_ERR_DATA);
        }
        pos += xlen;
    }

    if (flags & GZIP_FLAG_FNAME) {
        while (pos < src_len && src[pos] != 0u) {
            pos++;
        }
        if (pos >= src_len) {
            return z_set_err(ZLIB_ERR_DATA);
        }
        pos++;
    }

    if (flags & GZIP_FLAG_FCOMMENT) {
        while (pos < src_len && src[pos] != 0u) {
            pos++;
        }
        if (pos >= src_len) {
            return z_set_err(ZLIB_ERR_DATA);
        }
        pos++;
    }

    if (flags & GZIP_FLAG_FHCRC) {
        uint32_t expected_hcrc;
        uint32_t actual_hcrc;
        if (pos + 2u > src_len) {
            return z_set_err(ZLIB_ERR_DATA);
        }
        expected_hcrc = (uint32_t)z_read_le16(src + pos);
        actual_hcrc = zlib_crc32(0u, src, pos) & 0xFFFFu;
        if (actual_hcrc != expected_hcrc) {
            return z_set_err(ZLIB_ERR_DATA);
        }
        pos += 2u;
    }

    if (out_hdr_len != NULL) *out_hdr_len = pos;
    if (out_flags != NULL)   *out_flags = flags;
    if (out_mtime != NULL)   *out_mtime = z_read_le32(src + 4u);
    if (out_xfl != NULL)     *out_xfl = (uint32_t)src[8];
    if (out_os != NULL)      *out_os = (uint32_t)src[9];

    return z_set_err(ZLIB_OK);
}

WASM_EXPORT int32_t gzip_uncompress_ex(BYTE *dst,
                                       uint32_t dst_cap,
                                       const BYTE *src,
                                       uint32_t src_len,
                                       uint32_t *out_len,
                                       uint32_t *out_consumed) {
    uint32_t hdr_len = 0;
    uint32_t dec_len = 0;
    uint32_t dec_consumed = 0;
    uint32_t trailer_pos;
    uint32_t expected_crc;
    uint32_t expected_isize;
    uint32_t actual_crc;
    int32_t err;

    err = gzip_parse_header(src, src_len, &hdr_len, NULL, NULL, NULL, NULL);
    if (err != ZLIB_OK) {
        return err;
    }
    if (src_len < hdr_len + 8u) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    err = deflate_inflate(dst,
                          dst_cap,
                          src + hdr_len,
                          src_len - hdr_len - 8u,
                          &dec_len,
                          &dec_consumed);
    if (err != ZLIB_OK) {
        return err;
    }

    trailer_pos = hdr_len + dec_consumed;
    if (trailer_pos + 8u > src_len) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    expected_crc = z_read_le32(src + trailer_pos);
    expected_isize = z_read_le32(src + trailer_pos + 4u);
    actual_crc = zlib_crc32(0u, dst, dec_len);
    if (actual_crc != expected_crc || (dec_len & 0xFFFFFFFFu) != expected_isize) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    if (out_len != NULL) {
        *out_len = dec_len;
    }
    if (out_consumed != NULL) {
        *out_consumed = trailer_pos + 8u;
    }
    return z_set_err(ZLIB_OK);
}

WASM_EXPORT int32_t gzip_uncompress(BYTE *dst,
                                    uint32_t dst_cap,
                                    const BYTE *src,
                                    uint32_t src_len,
                                    uint32_t *out_len) {
    uint32_t in_pos = 0;
    uint32_t total_out = 0;

    if (src == NULL || src_len == 0u) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    while (in_pos < src_len) {
        uint32_t member_out = 0;
        uint32_t member_in = 0;
        int32_t err = gzip_uncompress_ex(dst + total_out,
                                         dst_cap - total_out,
                                         src + in_pos,
                                         src_len - in_pos,
                                         &member_out,
                                         &member_in);
        if (err != ZLIB_OK) {
            return err;
        }
        if (member_in == 0u) {
            return z_set_err(ZLIB_ERR_DATA);
        }
        in_pos += member_in;
        total_out += member_out;
    }

    if (out_len != NULL) {
        *out_len = total_out;
    }
    return z_set_err(ZLIB_OK);
}

WASM_EXPORT int32_t gzip_wrap_stored(BYTE *dst,
                                     uint32_t dst_cap,
                                     const BYTE *src,
                                     uint32_t src_len,
                                     uint32_t *out_len) {
    uint32_t deflate_len = 0;
    uint32_t crc;
    int32_t err;

    if (dst == NULL || dst_cap < 18u || (src == NULL && src_len > 0u)) {
        return z_set_err(ZLIB_ERR_BUF);
    }

    /* Standard 10-byte gzip header */
    dst[0] = GZIP_ID1;
    dst[1] = GZIP_ID2;
    dst[2] = GZIP_CM_DEFLATE;
    dst[3] = 0u; /* FLG */
    dst[4] = 0u; /* MTIME */
    dst[5] = 0u;
    dst[6] = 0u;
    dst[7] = 0u;
    dst[8] = 0u; /* XFL */
    dst[9] = 255u; /* OS: unknown */

    err = deflate_stored(dst + 10u, dst_cap - 18u, src, src_len, &deflate_len);
    if (err != ZLIB_OK) {
        return err;
    }

    crc = zlib_crc32(0u, src, src_len);
    z_write_le32(dst + 10u + deflate_len, crc);
    z_write_le32(dst + 14u + deflate_len, src_len);

    if (out_len != NULL) {
        *out_len = 18u + deflate_len;
    }
    return z_set_err(ZLIB_OK);
}

/* ---- Format-detecting convenience wrapper ---- */

WASM_EXPORT int32_t zlib_auto_uncompress(BYTE *dst,
                                         uint32_t dst_cap,
                                         const BYTE *src,
                                         uint32_t src_len,
                                         uint32_t *out_len,
                                         uint32_t *out_format) {
    if (src == NULL || src_len == 0u) {
        return z_set_err(ZLIB_ERR_DATA);
    }

    if (src_len >= 2u && src[0] == GZIP_ID1 && src[1] == GZIP_ID2) {
        if (out_format != NULL) *out_format = ZLIB_FMT_GZIP;
        return gzip_uncompress(dst, dst_cap, src, src_len, out_len);
    }

    if (src_len >= 2u &&
        (src[0] & 0x0Fu) == ZLIB_CM_DEFLATE &&
        ((src[0] >> 4) & 0x0Fu) <= 7u &&
        ((((uint32_t)src[0] << 8) | (uint32_t)src[1]) % 31u) == 0u) {
        if (out_format != NULL) *out_format = ZLIB_FMT_ZLIB;
        return zlib_uncompress(dst, dst_cap, src, src_len, out_len);
    }

    if (out_format != NULL) *out_format = ZLIB_FMT_RAW_DEFLATE;
    return deflate_inflate(dst, dst_cap, src, src_len, out_len, NULL);
}
