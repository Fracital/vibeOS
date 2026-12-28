/*
 * Standalone freestanding wasm32 ISO/IEC 18004 QR Code encoder (versions 1-10).
 *
 * Implements:
 *   - GF(256) arithmetic with primitive polynomial 0x11D (exp/log tables)
 *   - Reed-Solomon generator polynomial and codeword ECC computation
 *   - Complete version 1-10 capacity and EC block tables (L, M, Q, H)
 *   - Numeric, Alphanumeric, and Byte bitstream encoders with auto-mode,
 *     auto-version selection, terminator bits, and 0xEC/0x11 pad bytes
 *   - Data and EC block splitting and interleaving
 *   - Finder, separator, timing, alignment, dark module, format info (BCH 15,5),
 *     and version info (BCH 18,6 for versions 7-10) placement
 *   - All 8 mask patterns with ISO/IEC 18004 N1-N4 penalty evaluation
 *   - Module matrix getter (0=light, 1=dark) and exported matrix buffer
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large buffers and lookup tables are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

/* ---- Constants ---- */

#define QR_API_VERSION      0x00010000u

#define QR_MIN_VERSION      1u
#define QR_MAX_VERSION      10u
#define QR_MAX_SIZE         (17u + 4u * QR_MAX_VERSION) /* 57 */
#define QR_MAX_MODULES      (QR_MAX_SIZE * QR_MAX_SIZE) /* 3249 */
#define QR_MAX_CODEWORDS    346u
#define QR_MAX_EC_PER_BLK   30u
#define QR_MAX_BLOCKS       8u
#define QR_MAX_DATA_PER_BLK 116u
#define QR_INPUT_CAP        4096u

/* Error correction levels */
#define QR_EC_L             0u
#define QR_EC_M             1u
#define QR_EC_Q             2u
#define QR_EC_H             3u

/* Encoding modes (matches ISO/IEC 18004 mode indicators) */
#define QR_MODE_AUTO        0u
#define QR_MODE_NUMERIC     1u
#define QR_MODE_ALNUM       2u
#define QR_MODE_BYTE        4u

/* Status codes */
#define QR_OK               0
#define QR_ERR_INVALID     -1
#define QR_ERR_TOO_LONG    -2
#define QR_ERR_BAD_CHAR    -3
#define QR_ERR_BAD_EC      -4
#define QR_ERR_BAD_MODE    -5
#define QR_ERR_BAD_VERSION -6
#define QR_ERR_NOT_READY   -7

/* Format / version BCH polynomials */
#define QR_FORMAT_POLY      0x537u
#define QR_FORMAT_MASK      0x5412u
#define QR_VERSION_POLY     0x1F25u
#define QR_GF_POLY          0x11Du

/* ---- Version tables ---- */

typedef struct {
    BYTE ec_per_block;
    BYTE g1_blocks;
    BYTE g1_data_cw;
    BYTE g2_blocks;
    BYTE g2_data_cw;
} QrEcSpec;

static const WORD g_total_cw[QR_MAX_VERSION + 1u] = {
    0u, 26u, 44u, 70u, 100u, 134u, 172u, 196u, 242u, 292u, 346u
};

static const BYTE g_rem_bits[QR_MAX_VERSION + 1u] = {
    0u, 0u, 7u, 7u, 7u, 7u, 7u, 0u, 0u, 0u, 0u
};

/* Alignment pattern centers (0 terminates, max 3 for versions 1-10) */
static const BYTE g_align_centers[QR_MAX_VERSION + 1u][3] = {
    { 0u,  0u,  0u }, /* unused */
    { 0u,  0u,  0u }, /* v1 */
    { 6u, 18u,  0u }, /* v2 */
    { 6u, 22u,  0u }, /* v3 */
    { 6u, 26u,  0u }, /* v4 */
    { 6u, 30u,  0u }, /* v5 */
    { 6u, 34u,  0u }, /* v6 */
    { 6u, 22u, 38u }, /* v7 */
    { 6u, 24u, 42u }, /* v8 */
    { 6u, 26u, 46u }, /* v9 */
    { 6u, 28u, 50u }  /* v10 */
};

/* [version][ec_level]: L=0, M=1, Q=2, H=3 */
static const QrEcSpec g_ec_spec[QR_MAX_VERSION + 1u][4] = {
    { { 0u,0u,0u,0u,0u },   { 0u,0u,0u,0u,0u },   { 0u,0u,0u,0u,0u },   { 0u,0u,0u,0u,0u } },
    /* v1  (26)  */
    { { 7u,1u,19u,0u,0u },  { 10u,1u,16u,0u,0u }, { 13u,1u,13u,0u,0u }, { 17u,1u,9u,0u,0u } },
    /* v2  (44)  */
    { { 10u,1u,34u,0u,0u }, { 16u,1u,28u,0u,0u }, { 22u,1u,22u,0u,0u }, { 28u,1u,16u,0u,0u } },
    /* v3  (70)  */
    { { 15u,1u,55u,0u,0u }, { 26u,1u,44u,0u,0u }, { 18u,2u,17u,0u,0u }, { 22u,2u,13u,0u,0u } },
    /* v4  (100) */
    { { 20u,1u,80u,0u,0u }, { 18u,2u,32u,0u,0u }, { 26u,2u,24u,0u,0u }, { 16u,4u,9u,0u,0u } },
    /* v5  (134) */
    { { 26u,1u,108u,0u,0u },{ 24u,2u,43u,0u,0u }, { 18u,2u,15u,2u,16u },{ 22u,2u,11u,2u,12u } },
    /* v6  (172) */
    { { 18u,2u,68u,0u,0u }, { 16u,4u,27u,0u,0u }, { 24u,4u,19u,0u,0u }, { 28u,4u,15u,0u,0u } },
    /* v7  (196) */
    { { 20u,2u,78u,0u,0u }, { 18u,4u,31u,0u,0u }, { 18u,2u,14u,4u,15u },{ 26u,4u,13u,1u,14u } },
    /* v8  (242) */
    { { 24u,2u,97u,0u,0u }, { 22u,2u,38u,2u,39u },{ 22u,4u,18u,2u,19u },{ 26u,4u,14u,2u,15u } },
    /* v9  (292) */
    { { 30u,2u,116u,0u,0u },{ 22u,3u,36u,2u,37u },{ 20u,4u,16u,4u,17u },{ 24u,4u,12u,4u,13u } },
    /* v10 (346) */
    { { 18u,2u,68u,2u,69u },{ 26u,4u,43u,1u,44u },{ 24u,6u,19u,2u,20u },{ 28u,6u,15u,2u,16u } }
};

/* EC level format bits: L=01, M=00, Q=11, H=10 */
static const BYTE g_ec_format_bits[4] = { 1u, 0u, 3u, 2u };

/* Alphanumeric charset table (45 chars) */
static const char g_alnum_chars[45] =
    "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

/* ---- Static state & buffers (no large stack arrays) ---- */

static BYTE g_gf_ready = 0u;
static BYTE g_gf_exp[512];
static BYTE g_gf_log[256];

static BYTE g_input_buf[QR_INPUT_CAP];
static BYTE g_data_cw[QR_MAX_CODEWORDS];
static BYTE g_interleaved[QR_MAX_CODEWORDS];
static BYTE g_ecc_blocks[QR_MAX_BLOCKS][QR_MAX_EC_PER_BLK];
static BYTE g_rs_gen[QR_MAX_EC_PER_BLK + 1u];
static BYTE g_rs_tmp[QR_MAX_DATA_PER_BLK + QR_MAX_EC_PER_BLK];

static BYTE g_is_func[QR_MAX_MODULES];
static BYTE g_base_mat[QR_MAX_MODULES];
static BYTE g_trial_mat[QR_MAX_MODULES];
static BYTE g_final_mat[QR_MAX_MODULES];

static BYTE g_out_version = 0u;
static BYTE g_out_size = 0u;
static BYTE g_out_mask = 0u;
static BYTE g_out_mode = 0u;
static BYTE g_out_ec = 0u;
static DWORD g_out_penalty = 0u;
static DWORD g_out_interleaved_len = 0u;
static DWORD g_out_data_cw_len = 0u;
static BYTE g_ready = 0u;

/* ---- Volatile memory helpers (avoid clang memcpy/memset imports) ---- */

INTERNAL void qr_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void qr_memcpy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

/* ---- GF(256) and Reed-Solomon ---- */

INTERNAL void qr_gf_init(void) {
    DWORD x = 1u;
    DWORD i;
    if (g_gf_ready) {
        return;
    }
    for (i = 0u; i < 255u; i++) {
        g_gf_exp[i] = (BYTE)x;
        g_gf_exp[i + 255u] = (BYTE)x;
        g_gf_log[x] = (BYTE)i;
        x <<= 1;
        if (x & 0x100u) {
            x ^= QR_GF_POLY;
        }
    }
    g_gf_exp[510u] = g_gf_exp[0u];
    g_gf_exp[511u] = g_gf_exp[1u];
    g_gf_log[0u] = 0u;
    g_gf_ready = 1u;
}

INTERNAL BYTE qr_gf_mul(BYTE a, BYTE b) {
    if (a == 0u || b == 0u) {
        return 0u;
    }
    return g_gf_exp[(DWORD)g_gf_log[a] + (DWORD)g_gf_log[b]];
}

INTERNAL void qr_rs_gen_poly(DWORD ec_len, BYTE *gen_out) {
    DWORD i;
    DWORD j;
    qr_gf_init();
    qr_memzero(gen_out, (size_t)(ec_len + 1u));
    gen_out[0] = 1u;
    for (i = 0u; i < ec_len; i++) {
        BYTE root = g_gf_exp[i];
        /* Multiply current polynomial by (x - root) == (x + root) in GF(256). */
        for (j = i + 1u; j > 0u; j--) {
            gen_out[j] = (BYTE)(gen_out[j - 1u] ^ qr_gf_mul(gen_out[j], root));
        }
        gen_out[0] = qr_gf_mul(gen_out[0], root);
    }
    /* Flip to descending power order: gen[0] is coefficient of x^ec_len (1). */
    for (i = 0u; i < (ec_len + 1u) / 2u; i++) {
        BYTE t = gen_out[i];
        gen_out[i] = gen_out[ec_len - i];
        gen_out[ec_len - i] = t;
    }
}

INTERNAL void qr_rs_compute_ecc(const BYTE *data, DWORD data_len,
                                DWORD ec_len, BYTE *ecc_out) {
    DWORD i;
    DWORD j;
    qr_rs_gen_poly(ec_len, g_rs_gen);
    qr_memzero(g_rs_tmp, (size_t)(data_len + ec_len));
    qr_memcpy(g_rs_tmp, data, (size_t)data_len);
    for (i = 0u; i < data_len; i++) {
        BYTE factor = g_rs_tmp[i];
        if (factor != 0u) {
            for (j = 1u; j <= ec_len; j++) {
                g_rs_tmp[i + j] ^= qr_gf_mul(g_rs_gen[j], factor);
            }
        }
    }
    qr_memcpy(ecc_out, g_rs_tmp + data_len, (size_t)ec_len);
}

/* ---- BCH helpers ---- */

INTERNAL DWORD qr_bch_format(DWORD ec_level, DWORD mask) {
    DWORD data = ((DWORD)g_ec_format_bits[ec_level & 3u] << 3) | (mask & 7u);
    DWORD rem = data << 10;
    DWORD i;
    for (i = 0u; i < 5u; i++) {
        if (rem & (1u << (14u - i))) {
            rem ^= (QR_FORMAT_POLY << (4u - i));
        }
    }
    return ((data << 10) | (rem & 0x3FFu)) ^ QR_FORMAT_MASK;
}

INTERNAL DWORD qr_bch_version(DWORD version) {
    DWORD rem = version << 12;
    DWORD i;
    for (i = 0u; i < 6u; i++) {
        if (rem & (1u << (17u - i))) {
            rem ^= (QR_VERSION_POLY << (5u - i));
        }
    }
    return (version << 12) | (rem & 0xFFFu);
}

/* ---- Mode helpers ---- */

INTERNAL LONG qr_alnum_value(BYTE ch) {
    DWORD i;
    for (i = 0u; i < 45u; i++) {
        if ((BYTE)g_alnum_chars[i] == ch) {
            return (LONG)i;
        }
    }
    return -1;
}

INTERNAL DWORD qr_detect_mode(const BYTE *data, DWORD len) {
    DWORD i;
    BYTE all_num = 1u;
    BYTE all_alnum = 1u;
    for (i = 0u; i < len; i++) {
        BYTE c = data[i];
        if (c < (BYTE)'0' || c > (BYTE)'9') {
            all_num = 0u;
        }
        if (qr_alnum_value(c) < 0) {
            all_alnum = 0u;
            break;
        }
    }
    if (all_num) {
        return QR_MODE_NUMERIC;
    }
    if (all_alnum) {
        return QR_MODE_ALNUM;
    }
    return QR_MODE_BYTE;
}

INTERNAL DWORD qr_cci_bits(DWORD mode, DWORD version) {
    if (version <= 9u) {
        if (mode == QR_MODE_NUMERIC) return 10u;
        if (mode == QR_MODE_ALNUM)   return 9u;
        return 8u;
    }
    /* version 10 */
    if (mode == QR_MODE_NUMERIC) return 12u;
    if (mode == QR_MODE_ALNUM)   return 11u;
    return 16u;
}

INTERNAL DWORD qr_data_cw_capacity(DWORD version, DWORD ec_level) {
    const QrEcSpec *s = &g_ec_spec[version][ec_level];
    return (DWORD)s->g1_blocks * (DWORD)s->g1_data_cw
         + (DWORD)s->g2_blocks * (DWORD)s->g2_data_cw;
}

INTERNAL DWORD qr_payload_bits(DWORD mode, DWORD version, DWORD len) {
    DWORD bits = 4u + qr_cci_bits(mode, version);
    if (mode == QR_MODE_NUMERIC) {
        DWORD groups = len / 3u;
        DWORD rem = len % 3u;
        bits += groups * 10u;
        if (rem == 2u) bits += 7u;
        else if (rem == 1u) bits += 4u;
    } else if (mode == QR_MODE_ALNUM) {
        DWORD pairs = len / 2u;
        DWORD rem = len % 2u;
        bits += pairs * 11u;
        if (rem == 1u) bits += 6u;
    } else {
        bits += len * 8u;
    }
    return bits;
}

INTERNAL LONG qr_validate_input_mode(const BYTE *data, DWORD len, DWORD mode) {
    DWORD i;
    if (mode == QR_MODE_NUMERIC) {
        for (i = 0u; i < len; i++) {
            if (data[i] < (BYTE)'0' || data[i] > (BYTE)'9') {
                return QR_ERR_BAD_CHAR;
            }
        }
    } else if (mode == QR_MODE_ALNUM) {
        for (i = 0u; i < len; i++) {
            if (qr_alnum_value(data[i]) < 0) {
                return QR_ERR_BAD_CHAR;
            }
        }
    } else if (mode != QR_MODE_BYTE) {
        return QR_ERR_BAD_MODE;
    }
    return QR_OK;
}

/* ---- Bit writer ---- */

typedef struct {
    BYTE *buf;
    DWORD cap_bytes;
    DWORD bit_pos;
} QrBitWriter;

INTERNAL void qr_bw_write(QrBitWriter *bw, DWORD val, DWORD nbits) {
    DWORD i;
    for (i = 0u; i < nbits; i++) {
        DWORD byte_idx = bw->bit_pos >> 3;
        DWORD shift = 7u - (bw->bit_pos & 7u);
        DWORD bit = (val >> (nbits - 1u - i)) & 1u;
        if (byte_idx < bw->cap_bytes) {
            if (bit) {
                bw->buf[byte_idx] |= (BYTE)(1u << shift);
            }
        }
        bw->bit_pos++;
    }
}

INTERNAL LONG qr_encode_data_codewords(const BYTE *data, DWORD len,
                                       DWORD mode, DWORD version,
                                       DWORD data_cw_cap) {
    QrBitWriter bw;
    DWORD cap_bits = data_cw_cap * 8u;
    DWORD rem_term;
    DWORD byte_idx;
    DWORD pad_toggle = 0u;
    DWORD i;

    qr_memzero(g_data_cw, (size_t)data_cw_cap);
    bw.buf = g_data_cw;
    bw.cap_bytes = data_cw_cap;
    bw.bit_pos = 0u;

    /* Mode indicator + character count indicator */
    qr_bw_write(&bw, mode, 4u);
    qr_bw_write(&bw, len, qr_cci_bits(mode, version));

    if (mode == QR_MODE_NUMERIC) {
        i = 0u;
        while (i + 3u <= len) {
            DWORD v = (DWORD)(data[i] - '0') * 100u
                    + (DWORD)(data[i + 1u] - '0') * 10u
                    + (DWORD)(data[i + 2u] - '0');
            qr_bw_write(&bw, v, 10u);
            i += 3u;
        }
        if (len - i == 2u) {
            DWORD v = (DWORD)(data[i] - '0') * 10u
                    + (DWORD)(data[i + 1u] - '0');
            qr_bw_write(&bw, v, 7u);
        } else if (len - i == 1u) {
            qr_bw_write(&bw, (DWORD)(data[i] - '0'), 4u);
        }
    } else if (mode == QR_MODE_ALNUM) {
        i = 0u;
        while (i + 2u <= len) {
            DWORD v = (DWORD)qr_alnum_value(data[i]) * 45u
                    + (DWORD)qr_alnum_value(data[i + 1u]);
            qr_bw_write(&bw, v, 11u);
            i += 2u;
        }
        if (len - i == 1u) {
            qr_bw_write(&bw, (DWORD)qr_alnum_value(data[i]), 6u);
        }
    } else {
        for (i = 0u; i < len; i++) {
            qr_bw_write(&bw, (DWORD)data[i], 8u);
        }
    }

    if (bw.bit_pos > cap_bits) {
        return QR_ERR_TOO_LONG;
    }

    /* Terminator (up to 4 zero bits) */
    rem_term = cap_bits - bw.bit_pos;
    if (rem_term > 4u) {
        rem_term = 4u;
    }
    qr_bw_write(&bw, 0u, rem_term);

    /* Pad to byte boundary */
    if (bw.bit_pos & 7u) {
        qr_bw_write(&bw, 0u, 8u - (bw.bit_pos & 7u));
    }

    /* Alternating pad codewords 0xEC, 0x11 */
    byte_idx = bw.bit_pos >> 3;
    while (byte_idx < data_cw_cap) {
        g_data_cw[byte_idx] = pad_toggle ? 0x11u : 0xECu;
        pad_toggle ^= 1u;
        byte_idx++;
    }

    return QR_OK;
}

/* ---- Block splitting and interleaving ---- */

INTERNAL DWORD qr_interleave_blocks(DWORD version, DWORD ec_level) {
    const QrEcSpec *s = &g_ec_spec[version][ec_level];
    DWORD total_blocks = (DWORD)s->g1_blocks + (DWORD)s->g2_blocks;
    DWORD ec_len = (DWORD)s->ec_per_block;
    DWORD blk_offset[QR_MAX_BLOCKS];
    DWORD blk_len[QR_MAX_BLOCKS];
    DWORD max_data_len = 0u;
    DWORD off = 0u;
    DWORD b;
    DWORD i;
    DWORD out_pos = 0u;

    for (b = 0u; b < total_blocks; b++) {
        DWORD dlen = (b < (DWORD)s->g1_blocks) ? (DWORD)s->g1_data_cw : (DWORD)s->g2_data_cw;
        blk_offset[b] = off;
        blk_len[b] = dlen;
        if (dlen > max_data_len) {
            max_data_len = dlen;
        }
        qr_rs_compute_ecc(g_data_cw + off, dlen, ec_len, g_ecc_blocks[b]);
        off += dlen;
    }

    /* Interleave data codewords */
    for (i = 0u; i < max_data_len; i++) {
        for (b = 0u; b < total_blocks; b++) {
            if (i < blk_len[b]) {
                g_interleaved[out_pos++] = g_data_cw[blk_offset[b] + i];
            }
        }
    }

    /* Interleave ECC codewords */
    for (i = 0u; i < ec_len; i++) {
        for (b = 0u; b < total_blocks; b++) {
            g_interleaved[out_pos++] = g_ecc_blocks[b][i];
        }
    }

    return out_pos;
}

/* ---- Matrix drawing helpers ---- */

INTERNAL void qr_set_func(DWORD size, DWORD r, DWORD c, BYTE val) {
    DWORD idx = r * size + c;
    g_base_mat[idx] = val ? 1u : 0u;
    g_is_func[idx] = 1u;
}

INTERNAL void qr_draw_finder(DWORD size, LONG top, LONG left) {
    LONG dr;
    LONG dc;
    for (dr = -1; dr <= 7; dr++) {
        LONG r = top + dr;
        if (r < 0 || r >= (LONG)size) continue;
        for (dc = -1; dc <= 7; dc++) {
            LONG c = left + dc;
            BYTE dark = 0u;
            if (c < 0 || c >= (LONG)size) continue;
            if (dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6) {
                if (dr == 0 || dr == 6 || dc == 0 || dc == 6) {
                    dark = 1u;
                } else if (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4) {
                    dark = 1u;
                }
            }
            qr_set_func(size, (DWORD)r, (DWORD)c, dark);
        }
    }
}

INTERNAL void qr_draw_alignment(DWORD size, DWORD cr, DWORD cc) {
    LONG dr;
    LONG dc;
    for (dr = -2; dr <= 2; dr++) {
        for (dc = -2; dc <= 2; dc++) {
            BYTE dark = 0u;
            if (dr == -2 || dr == 2 || dc == -2 || dc == 2 || (dr == 0 && dc == 0)) {
                dark = 1u;
            }
            qr_set_func(size, (DWORD)((LONG)cr + dr), (DWORD)((LONG)cc + dc), dark);
        }
    }
}

INTERNAL void qr_reserve_format(DWORD size) {
    DWORD i;
    for (i = 0u; i <= 8u; i++) {
        if (i != 6u) {
            qr_set_func(size, 8u, i, 0u);
            qr_set_func(size, i, 8u, 0u);
        }
    }
    for (i = 0u; i < 8u; i++) {
        qr_set_func(size, 8u, size - 1u - i, 0u);
    }
    for (i = 0u; i < 7u; i++) {
        qr_set_func(size, size - 1u - i, 8u, 0u);
    }
    /* Dark module at (4*version + 9, 8) == (size - 8, 8) */
    qr_set_func(size, size - 8u, 8u, 1u);
}

INTERNAL void qr_write_version_info(DWORD size, DWORD version) {
    DWORD bits;
    DWORD i;
    if (version < 7u) {
        return;
    }
    bits = qr_bch_version(version);
    for (i = 0u; i < 18u; i++) {
        BYTE dark = (BYTE)((bits >> i) & 1u);
        DWORD a = size - 11u + (i % 3u);
        DWORD b = i / 3u;
        /* Bottom-left 3x6 block and top-right 6x3 block */
        qr_set_func(size, a, b, dark);
        qr_set_func(size, b, a, dark);
    }
}

INTERNAL void qr_build_base_matrix(DWORD version, DWORD total_bytes) {
    DWORD size = 17u + 4u * version;
    DWORD n_mods = size * size;
    DWORD i;
    DWORD r;
    DWORD c;
    DWORD bit_idx = 0u;
    DWORD total_bits = total_bytes * 8u;
    LONG right_col;
    BYTE upward = 1u;

    qr_memzero(g_base_mat, (size_t)n_mods);
    qr_memzero(g_is_func, (size_t)n_mods);

    /* Finder patterns + separators */
    qr_draw_finder(size, 0, 0);
    qr_draw_finder(size, 0, (LONG)size - 7);
    qr_draw_finder(size, (LONG)size - 7, 0);

    /* Timing patterns */
    for (i = 8u; i < size - 8u; i++) {
        BYTE dark = (BYTE)((i & 1u) == 0u ? 1u : 0u);
        qr_set_func(size, 6u, i, dark);
        qr_set_func(size, i, 6u, dark);
    }

    /* Alignment patterns (skip corners overlapping finder patterns) */
    for (r = 0u; r < 3u; r++) {
        BYTE cr = g_align_centers[version][r];
        if (cr == 0u) break;
        for (c = 0u; c < 3u; c++) {
            BYTE cc = g_align_centers[version][c];
            if (cc == 0u) break;
            if ((cr <= 8u && cc <= 8u) ||
                (cr <= 8u && cc >= size - 9u) ||
                (cr >= size - 9u && cc <= 8u)) {
                continue;
            }
            qr_draw_alignment(size, cr, cc);
        }
    }

    /* Format info reserve + dark module */
    qr_reserve_format(size);

    /* Version info (versions 7-10) */
    qr_write_version_info(size, version);

    /* Zigzag data placement (remainder bits stay 0) */
    for (right_col = (LONG)size - 1; right_col >= 1; right_col -= 2) {
        DWORD step;
        if (right_col == 6) {
            right_col = 5;
        }
        for (step = 0u; step < size; step++) {
            DWORD row = upward ? (size - 1u - step) : step;
            DWORD dc;
            for (dc = 0u; dc < 2u; dc++) {
                DWORD col = (DWORD)right_col - dc;
                DWORD idx = row * size + col;
                if (!g_is_func[idx]) {
                    BYTE dark = 0u;
                    if (bit_idx < total_bits) {
                        BYTE b = g_interleaved[bit_idx >> 3];
                        dark = (BYTE)((b >> (7u - (bit_idx & 7u))) & 1u);
                        bit_idx++;
                    }
                    g_base_mat[idx] = dark;
                }
            }
        }
        upward ^= 1u;
    }
}

INTERNAL void qr_write_format_info(BYTE *mat, DWORD size, DWORD ec_level, DWORD mask) {
    DWORD bits = qr_bch_format(ec_level, mask);
    DWORD i;
    /* Around top-left finder: bit 0 is LSB, bit 14 is MSB */
    for (i = 0u; i <= 5u; i++) {
        mat[8u * size + i] = (BYTE)((bits >> (14u - i)) & 1u);
    }
    mat[8u * size + 7u] = (BYTE)((bits >> 8u) & 1u);
    mat[8u * size + 8u] = (BYTE)((bits >> 7u) & 1u);
    mat[7u * size + 8u] = (BYTE)((bits >> 6u) & 1u);
    for (i = 0u; i <= 5u; i++) {
        mat[(5u - i) * size + 8u] = (BYTE)((bits >> (5u - i)) & 1u);
    }
    /* Bottom-left (vertical, bits 14..8 bottom to top) */
    for (i = 0u; i < 7u; i++) {
        mat[(size - 1u - i) * size + 8u] = (BYTE)((bits >> (14u - i)) & 1u);
    }
    /* Top-right (horizontal, bits 7..0 left to right) */
    for (i = 0u; i < 8u; i++) {
        mat[8u * size + (size - 8u + i)] = (BYTE)((bits >> (7u - i)) & 1u);
    }
}

INTERNAL BYTE qr_mask_bit(DWORD mask, DWORD r, DWORD c) {
    switch (mask) {
        case 0u: return (BYTE)(((r + c) % 2u) == 0u);
        case 1u: return (BYTE)((r % 2u) == 0u);
        case 2u: return (BYTE)((c % 3u) == 0u);
        case 3u: return (BYTE)(((r + c) % 3u) == 0u);
        case 4u: return (BYTE)((((r / 2u) + (c / 3u)) % 2u) == 0u);
        case 5u: return (BYTE)((((r * c) % 2u) + ((r * c) % 3u)) == 0u);
        case 6u: return (BYTE)(((((r * c) % 2u) + ((r * c) % 3u)) % 2u) == 0u);
        case 7u: return (BYTE)(((((r + c) % 2u) + ((r * c) % 3u)) % 2u) == 0u);
        default: return 0u;
    }
}

INTERNAL void qr_apply_mask(BYTE *dst, DWORD size, DWORD ec_level, DWORD mask) {
    DWORD r;
    DWORD c;
    for (r = 0u; r < size; r++) {
        for (c = 0u; c < size; c++) {
            DWORD idx = r * size + c;
            BYTE v = g_base_mat[idx];
            if (!g_is_func[idx] && qr_mask_bit(mask, r, c)) {
                v ^= 1u;
            }
            dst[idx] = v;
        }
    }
    qr_write_format_info(dst, size, ec_level, mask);
}

/* ---- ISO/IEC 18004 N1-N4 penalty scoring ---- */

INTERNAL DWORD qr_penalty_score(const BYTE *mat, DWORD size) {
    DWORD score = 0u;
    DWORD r;
    DWORD c;
    DWORD dark = 0u;
    DWORD total = size * size;

    /* N1: runs of 5+ identical modules in rows and columns */
    for (r = 0u; r < size; r++) {
        DWORD run = 1u;
        BYTE prev = mat[r * size];
        for (c = 1u; c < size; c++) {
            BYTE v = mat[r * size + c];
            if (v == prev) {
                run++;
            } else {
                if (run >= 5u) {
                    score += 3u + (run - 5u);
                }
                prev = v;
                run = 1u;
            }
        }
        if (run >= 5u) {
            score += 3u + (run - 5u);
        }
    }
    for (c = 0u; c < size; c++) {
        DWORD run = 1u;
        BYTE prev = mat[c];
        for (r = 1u; r < size; r++) {
            BYTE v = mat[r * size + c];
            if (v == prev) {
                run++;
            } else {
                if (run >= 5u) {
                    score += 3u + (run - 5u);
                }
                prev = v;
                run = 1u;
            }
        }
        if (run >= 5u) {
            score += 3u + (run - 5u);
        }
    }

    /* N2: 2x2 blocks of identical modules */
    for (r = 0u; r + 1u < size; r++) {
        for (c = 0u; c + 1u < size; c++) {
            BYTE v = mat[r * size + c];
            if (v == mat[r * size + c + 1u] &&
                v == mat[(r + 1u) * size + c] &&
                v == mat[(r + 1u) * size + c + 1u]) {
                score += 3u;
            }
        }
    }

    /* N3: finder-like pattern 10111010000 or 00001011101 (40 points each) */
    for (r = 0u; r < size; r++) {
        for (c = 0u; c + 10u < size; c++) {
            const BYTE *p = &mat[r * size + c];
            if ((p[0] == 1u && p[1] == 0u && p[2] == 1u && p[3] == 1u &&
                 p[4] == 1u && p[5] == 0u && p[6] == 1u && p[7] == 0u &&
                 p[8] == 0u && p[9] == 0u && p[10] == 0u) ||
                (p[0] == 0u && p[1] == 0u && p[2] == 0u && p[3] == 0u &&
                 p[4] == 1u && p[5] == 0u && p[6] == 1u && p[7] == 1u &&
                 p[8] == 1u && p[9] == 0u && p[10] == 1u)) {
                score += 40u;
            }
        }
    }
    for (c = 0u; c < size; c++) {
        for (r = 0u; r + 10u < size; r++) {
            if ((mat[(r + 0u) * size + c] == 1u &&
                 mat[(r + 1u) * size + c] == 0u &&
                 mat[(r + 2u) * size + c] == 1u &&
                 mat[(r + 3u) * size + c] == 1u &&
                 mat[(r + 4u) * size + c] == 1u &&
                 mat[(r + 5u) * size + c] == 0u &&
                 mat[(r + 6u) * size + c] == 1u &&
                 mat[(r + 7u) * size + c] == 0u &&
                 mat[(r + 8u) * size + c] == 0u &&
                 mat[(r + 9u) * size + c] == 0u &&
                 mat[(r + 10u) * size + c] == 0u) ||
                (mat[(r + 0u) * size + c] == 0u &&
                 mat[(r + 1u) * size + c] == 0u &&
                 mat[(r + 2u) * size + c] == 0u &&
                 mat[(r + 3u) * size + c] == 0u &&
                 mat[(r + 4u) * size + c] == 1u &&
                 mat[(r + 5u) * size + c] == 0u &&
                 mat[(r + 6u) * size + c] == 1u &&
                 mat[(r + 7u) * size + c] == 1u &&
                 mat[(r + 8u) * size + c] == 1u &&
                 mat[(r + 9u) * size + c] == 0u &&
                 mat[(r + 10u) * size + c] == 1u)) {
                score += 40u;
            }
        }
    }

    /* N4: dark module balance */
    for (r = 0u; r < total; r++) {
        dark += (DWORD)mat[r];
    }
    {
        DWORD pct = (dark * 100u) / total;
        DWORD prev_m = (pct / 5u) * 5u;
        DWORD next_m = prev_m + 5u;
        DWORD d1 = (prev_m >= 50u) ? (prev_m - 50u) : (50u - prev_m);
        DWORD d2 = (next_m >= 50u) ? (next_m - 50u) : (50u - next_m);
        DWORD dmin = (d1 < d2) ? d1 : d2;
        score += (dmin / 5u) * 10u;
    }

    return score;
}

/* ---- Core encode entry point ---- */

INTERNAL LONG qr_encode_internal(const BYTE *data, DWORD len,
                                   DWORD ec_level, DWORD mode_req,
                                   DWORD min_ver, LONG forced_mask) {
    DWORD mode;
    DWORD version = 0u;
    DWORD v;
    DWORD data_cw_cap;
    DWORD total_interleaved;
    DWORD size;
    DWORD best_mask = 0u;
    DWORD best_penalty = 0xFFFFFFFFu;
    LONG rc;

    if (ec_level > QR_EC_H) {
        return QR_ERR_BAD_EC;
    }
    if (len > QR_INPUT_CAP) {
        return QR_ERR_TOO_LONG;
    }
    if (min_ver < QR_MIN_VERSION || min_ver > QR_MAX_VERSION) {
        min_ver = QR_MIN_VERSION;
    }

    qr_gf_init();

    if (mode_req == QR_MODE_AUTO) {
        mode = qr_detect_mode(data, len);
    } else {
        mode = mode_req;
        rc = qr_validate_input_mode(data, len, mode);
        if (rc != QR_OK) {
            return rc;
        }
    }

    for (v = min_ver; v <= QR_MAX_VERSION; v++) {
        DWORD cap_bits = qr_data_cw_capacity(v, ec_level) * 8u;
        DWORD need_bits = qr_payload_bits(mode, v, len);
        if (need_bits <= cap_bits) {
            version = v;
            break;
        }
    }
    if (version == 0u) {
        return QR_ERR_TOO_LONG;
    }

    data_cw_cap = qr_data_cw_capacity(version, ec_level);
    rc = qr_encode_data_codewords(data, len, mode, version, data_cw_cap);
    if (rc != QR_OK) {
        return rc;
    }

    total_interleaved = qr_interleave_blocks(version, ec_level);
    size = 17u + 4u * version;
    qr_build_base_matrix(version, total_interleaved);

    if (forced_mask >= 0 && forced_mask <= 7) {
        best_mask = (DWORD)forced_mask;
        qr_apply_mask(g_final_mat, size, ec_level, best_mask);
        best_penalty = qr_penalty_score(g_final_mat, size);
    } else {
        DWORD m;
        for (m = 0u; m < 8u; m++) {
            DWORD pen;
            qr_apply_mask(g_trial_mat, size, ec_level, m);
            pen = qr_penalty_score(g_trial_mat, size);
            if (pen < best_penalty) {
                best_penalty = pen;
                best_mask = m;
                qr_memcpy(g_final_mat, g_trial_mat, (size_t)(size * size));
            }
        }
    }

    g_out_version = (BYTE)version;
    g_out_size = (BYTE)size;
    g_out_mask = (BYTE)best_mask;
    g_out_mode = (BYTE)mode;
    g_out_ec = (BYTE)ec_level;
    g_out_penalty = best_penalty;
    g_out_interleaved_len = total_interleaved;
    g_out_data_cw_len = data_cw_cap;
    g_ready = 1u;

    return (LONG)size;
}

/* ---- Exported WASM API ---- */

WASM_EXPORT DWORD qr_api_version(void) {
    return QR_API_VERSION;
}

WASM_EXPORT BYTE *qr_get_input_buf(void) {
    return g_input_buf;
}

WASM_EXPORT DWORD qr_get_input_cap(void) {
    return QR_INPUT_CAP;
}

WASM_EXPORT const BYTE *qr_get_matrix_buf(void) {
    return g_final_mat;
}

WASM_EXPORT const BYTE *qr_get_data_cw_buf(void) {
    return g_data_cw;
}

WASM_EXPORT DWORD qr_get_data_cw_len(void) {
    return g_out_data_cw_len;
}

WASM_EXPORT const BYTE *qr_get_interleaved_buf(void) {
    return g_interleaved;
}

WASM_EXPORT DWORD qr_get_interleaved_len(void) {
    return g_out_interleaved_len;
}

WASM_EXPORT LONG qr_encode(DWORD len, DWORD ec_level, DWORD mode) {
    return qr_encode_internal(g_input_buf, len, ec_level, mode, QR_MIN_VERSION, -1);
}

WASM_EXPORT LONG qr_encode_ex(DWORD len, DWORD ec_level, DWORD mode,
                              DWORD min_version, LONG forced_mask) {
    return qr_encode_internal(g_input_buf, len, ec_level, mode, min_version, forced_mask);
}

WASM_EXPORT LONG qr_encode_ptr(const BYTE *data, DWORD len, DWORD ec_level, DWORD mode) {
    if (!data && len > 0u) {
        return QR_ERR_INVALID;
    }
    return qr_encode_internal(data, len, ec_level, mode, QR_MIN_VERSION, -1);
}

WASM_EXPORT DWORD qr_get_version(void) {
    return (DWORD)g_out_version;
}

WASM_EXPORT DWORD qr_get_size(void) {
    return (DWORD)g_out_size;
}

WASM_EXPORT DWORD qr_get_mask(void) {
    return (DWORD)g_out_mask;
}

WASM_EXPORT DWORD qr_get_mode(void) {
    return (DWORD)g_out_mode;
}

WASM_EXPORT DWORD qr_get_ec_level(void) {
    return (DWORD)g_out_ec;
}

WASM_EXPORT DWORD qr_get_penalty(void) {
    return g_out_penalty;
}

WASM_EXPORT LONG qr_get_module(DWORD row, DWORD col) {
    DWORD size = (DWORD)g_out_size;
    if (!g_ready || row >= size || col >= size) {
        return QR_ERR_INVALID;
    }
    return (LONG)g_final_mat[row * size + col];
}

/* Direct GF(256) / RS / BCH / capacity helpers for verification & reuse */

WASM_EXPORT BYTE qr_gf_exp_at(BYTE i) {
    qr_gf_init();
    return g_gf_exp[i];
}

WASM_EXPORT BYTE qr_gf_log_at(BYTE x) {
    qr_gf_init();
    return g_gf_log[x];
}

WASM_EXPORT BYTE qr_gf_multiply(BYTE a, BYTE b) {
    qr_gf_init();
    return qr_gf_mul(a, b);
}

WASM_EXPORT LONG qr_rs_ecc(const BYTE *data, DWORD data_len,
                          DWORD ec_len, BYTE *ecc_out) {
    if (!data || !ecc_out || data_len > QR_MAX_DATA_PER_BLK ||
        ec_len == 0u || ec_len > QR_MAX_EC_PER_BLK) {
        return QR_ERR_INVALID;
    }
    qr_rs_compute_ecc(data, data_len, ec_len, ecc_out);
    return QR_OK;
}

WASM_EXPORT DWORD qr_format_bits(DWORD ec_level, DWORD mask) {
    return qr_bch_format(ec_level, mask);
}

WASM_EXPORT DWORD qr_version_bits(DWORD version) {
    if (version < 7u || version > QR_MAX_VERSION) {
        return 0u;
    }
    return qr_bch_version(version);
}

WASM_EXPORT DWORD qr_get_capacity_codewords(DWORD version, DWORD ec_level) {
    if (version < QR_MIN_VERSION || version > QR_MAX_VERSION || ec_level > QR_EC_H) {
        return 0u;
    }
    return qr_data_cw_capacity(version, ec_level);
}

WASM_EXPORT DWORD qr_get_total_codewords(DWORD version) {
    if (version < QR_MIN_VERSION || version > QR_MAX_VERSION) {
        return 0u;
    }
    return (DWORD)g_total_cw[version];
}

WASM_EXPORT DWORD qr_get_remainder_bits(DWORD version) {
    if (version < QR_MIN_VERSION || version > QR_MAX_VERSION) {
        return 0u;
    }
    return (DWORD)g_rem_bits[version];
}
