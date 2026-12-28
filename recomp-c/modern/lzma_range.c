/*
 * LZMA adaptive binary range coder, probability model, 5-byte LZMA properties
 * codec, IEEE CRC-32, .xz container stream header/footer & VLI codec, and 7z
 * signature header parser for standalone wasm32-freestanding.
 *
 * Specification origins:
 *   - LZMA SDK (Igor Pavlov, public domain):
 *       * Binary range coder: kNumBitModelTotal = 2048 (1 << 11),
 *         kNumMoveBits = 5, kTopValue = 1 << 24, initial prob = 1024.
 *       * Bit-tree (MSB-first), reverse bit-tree (LSB-first), direct bits.
 *       * 5-byte properties: d = (pb * 5 + lp) * 9 + lc, followed by LE32
 *         dictionary size.
 *   - The .xz File Format Specification 1.1.0 (Lasse Collin, public domain):
 *       * Stream Header (12 bytes): magic FD 37 7A 58 5A 00, 2-byte Stream
 *         Flags, LE32 IEEE CRC-32 over Stream Flags.
 *       * Stream Footer (12 bytes): LE32 IEEE CRC-32 over Backward Size +
 *         Stream Flags, LE32 Backward Size (stored as size/4 - 1), 2-byte
 *         Stream Flags, magic 59 5A ("YZ").
 *       * Variable-Length Integer (VLI): 1..9 byte unsigned 63-bit LEB128,
 *         rejecting overlong trailing zero bytes and >63-bit values.
 *   - 7z Format Specification (7zFormat.txt, Igor Pavlov, public domain):
 *       * SignatureHeader (32 bytes): magic 37 7A BC AF 27 1C, major/minor
 *         version bytes, LE32 StartHeaderCRC over bytes 12..31, LE64
 *         NextHeaderOffset, LE64 NextHeaderSize, LE32 NextHeaderCRC.
 *   - IEEE 802.3 CRC-32: reflected poly 0xEDB88320, init 0xFFFFFFFF,
 *     xorout 0xFFFFFFFF. Check value for "123456789" is 0xCBF43926.
 *
 * Build constraints:
 *   - Zero imports, 0 warnings (-Wall -Wextra -Werror), static buffers only.
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - No libc memcpy/memset imports emitted (-fno-builtin + barrier loops).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes ---- */

#define LZMA_OK             0
#define LZMA_ERR_PARAM      (-1)
#define LZMA_ERR_MAGIC      (-2)
#define LZMA_ERR_CRC        (-3)
#define LZMA_ERR_FORMAT     (-4)
#define LZMA_ERR_OVERFLOW   (-5)
#define LZMA_ERR_TRUNCATED  (-6)
#define LZMA_ERR_OVERLONG   (-7)

/* ---- LZMA range coder constants ---- */

#define LZMA_NUM_BIT_MODEL_TOTAL_BITS  11u
#define LZMA_BIT_MODEL_TOTAL           (1u << LZMA_NUM_BIT_MODEL_TOTAL_BITS) /* 2048 */
#define LZMA_PROB_INIT                 (LZMA_BIT_MODEL_TOTAL >> 1u)         /* 1024 */
#define LZMA_NUM_MOVE_BITS             5u
#define LZMA_TOP_VALUE                 (1u << 24u)

#define LZMA_MAX_PROPS_BYTE            224u /* 9 * 5 * 5 - 1 */
#define LZMA_PROPS_SIZE                5u
#define LZMA_PROB_ARRAY_CAP            1024u

#define XZ_HEADER_SIZE                 12u
#define XZ_FOOTER_SIZE                 12u
#define XZ_VLI_MAX_BYTES               9u

#define XZ_CHECK_NONE                  0x00u
#define XZ_CHECK_CRC32                 0x01u
#define XZ_CHECK_CRC64                 0x04u
#define XZ_CHECK_SHA256                0x0Au

#define SZ_SIG_HEADER_SIZE             32u

#define LZMA_CRC32_POLY                0xEDB88320u
#define LZMA_SCRATCH_CAP               65536u
#define LZMA_CODER_BUF_CAP             16384u

/* ---- Data structures ---- */

typedef struct LzmaRangeEnc {
    QWORD low;
    DWORD range;
    DWORD cache_size;
    BYTE  cache;
    BYTE  pad[3];
    BYTE *out_buf;
    DWORD out_cap;
    DWORD out_pos;
    LONG  error;
} LzmaRangeEnc;

typedef struct LzmaRangeDec {
    DWORD       range;
    DWORD       code;
    const BYTE *in_buf;
    DWORD       in_len;
    DWORD       in_pos;
    LONG        error;
} LzmaRangeDec;

typedef struct LzmaProps {
    BYTE  lc;
    BYTE  lp;
    BYTE  pb;
    BYTE  valid;
    DWORD dict_size;
} LzmaProps;

typedef struct XzStreamInfo {
    BYTE  check_type;
    BYTE  flags0;
    BYTE  flags1;
    BYTE  valid;
    DWORD backward_size_raw;
    DWORD backward_size_bytes;
    DWORD crc_stored;
    DWORD crc_computed;
} XzStreamInfo;

typedef struct SzSigHeaderInfo {
    BYTE  major_version;
    BYTE  minor_version;
    BYTE  valid;
    BYTE  pad;
    DWORD start_header_crc_stored;
    DWORD start_header_crc_computed;
    QWORD next_header_offset;
    QWORD next_header_size;
    DWORD next_header_crc;
} SzSigHeaderInfo;

/* ---- Static workspace (keeps wasm32 stack usage minimal) ---- */

static BYTE            g_scratch[LZMA_SCRATCH_CAP];
static BYTE            g_enc_buf[LZMA_CODER_BUF_CAP];
static WORD            g_probs_enc[LZMA_PROB_ARRAY_CAP];
static WORD            g_probs_dec[LZMA_PROB_ARRAY_CAP];
static DWORD           g_crc32_table[256];
static DWORD           g_crc32_ready = 0u;

static LzmaRangeEnc    g_enc;
static LzmaRangeDec    g_dec;
static LzmaProps       g_props;
static XzStreamInfo    g_xz_hdr;
static XzStreamInfo    g_xz_ftr;
static SzSigHeaderInfo g_sz_hdr;
static QWORD           g_vli_last_value = 0u;
static DWORD           g_vli_last_len = 0u;

static const BYTE g_xz_header_magic[6] = { 0xFDu, 0x37u, 0x7Au, 0x58u, 0x5Au, 0x00u };
static const BYTE g_xz_footer_magic[2] = { 0x59u, 0x5Au };
static const BYTE g_sz_sig_magic[6]    = { 0x37u, 0x7Au, 0xBCu, 0xAFu, 0x27u, 0x1Cu };

/* ---- Freestanding helpers (prevent clang memcpy/memset imports) ---- */

INTERNAL void lzma_zero_bytes(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
        __asm__ volatile("" : : : "memory");
    }
}

INTERNAL DWORD lzma_load_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8u)
         | ((DWORD)p[2] << 16u)
         | ((DWORD)p[3] << 24u);
}

INTERNAL QWORD lzma_load_le64(const BYTE *p) {
    DWORD lo = lzma_load_le32(p);
    DWORD hi = lzma_load_le32(p + 4u);
    return (QWORD)lo | ((QWORD)hi << 32u);
}

INTERNAL void lzma_store_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8u) & 0xFFu);
    p[2] = (BYTE)((v >> 16u) & 0xFFu);
    p[3] = (BYTE)((v >> 24u) & 0xFFu);
}

INTERNAL void lzma_store_le64(BYTE *p, QWORD v) {
    lzma_store_le32(p, (DWORD)(v & 0xFFFFFFFFu));
    lzma_store_le32(p + 4u, (DWORD)(v >> 32u));
}

INTERNAL void lzma_init_crc32_table(void) {
    DWORD i;
    DWORD bit;
    if (g_crc32_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        DWORD c = i;
        for (bit = 0u; bit < 8u; bit++) {
            if ((c & 1u) != 0u) {
                c = (c >> 1u) ^ LZMA_CRC32_POLY;
            } else {
                c >>= 1u;
            }
        }
        g_crc32_table[i] = c;
    }
    g_crc32_ready = 1u;
}

INTERNAL DWORD lzma_crc32_internal(DWORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    DWORD c;
    lzma_init_crc32_table();
    c = crc ^ 0xFFFFFFFFu;
    for (i = 0u; i < len; i++) {
        c = g_crc32_table[(c ^ (DWORD)data[i]) & 0xFFu] ^ (c >> 8u);
    }
    return c ^ 0xFFFFFFFFu;
}

INTERNAL void lzma_probs_init_internal(WORD *probs, DWORD count) {
    DWORD i;
    for (i = 0u; i < count; i++) {
        probs[i] = (WORD)LZMA_PROB_INIT;
        __asm__ volatile("" : : : "memory");
    }
}

INTERNAL void lzma_enc_put_byte(LzmaRangeEnc *enc, BYTE b) {
    if (enc->out_pos >= enc->out_cap) {
        enc->error = LZMA_ERR_OVERFLOW;
        return;
    }
    enc->out_buf[enc->out_pos++] = b;
}

INTERNAL void lzma_enc_shift_low(LzmaRangeEnc *enc) {
    DWORD low_lo = (DWORD)(enc->low & 0xFFFFFFFFu);
    DWORD carry  = (DWORD)(enc->low >> 32u);
    if (low_lo < 0xFF000000u || carry != 0u) {
        BYTE temp = enc->cache;
        do {
            lzma_enc_put_byte(enc, (BYTE)(temp + (BYTE)carry));
            temp = 0xFFu;
        } while (--enc->cache_size != 0u);
        enc->cache = (BYTE)(low_lo >> 24u);
    }
    enc->cache_size++;
    enc->low = (QWORD)(low_lo << 8u);
}

INTERNAL void lzma_enc_normalize(LzmaRangeEnc *enc) {
    while (enc->range < LZMA_TOP_VALUE) {
        enc->range <<= 8u;
        lzma_enc_shift_low(enc);
    }
}

INTERNAL void lzma_enc_init_internal(LzmaRangeEnc *enc, BYTE *out, DWORD cap) {
    enc->low        = 0u;
    enc->range      = 0xFFFFFFFFu;
    enc->cache_size = 1u;
    enc->cache      = 0u;
    enc->out_buf    = out;
    enc->out_cap    = cap;
    enc->out_pos    = 0u;
    enc->error      = LZMA_OK;
}

INTERNAL void lzma_enc_bit_internal(LzmaRangeEnc *enc, WORD *prob, DWORD bit) {
    DWORD p     = (DWORD)(*prob);
    DWORD bound = (enc->range >> LZMA_NUM_BIT_MODEL_TOTAL_BITS) * p;
    if ((bit & 1u) == 0u) {
        enc->range = bound;
        *prob = (WORD)(p + ((LZMA_BIT_MODEL_TOTAL - p) >> LZMA_NUM_MOVE_BITS));
    } else {
        enc->low   += (QWORD)bound;
        enc->range -= bound;
        *prob = (WORD)(p - (p >> LZMA_NUM_MOVE_BITS));
    }
    lzma_enc_normalize(enc);
}

INTERNAL void lzma_enc_direct_internal(LzmaRangeEnc *enc, DWORD value, DWORD num_bits) {
    LONG i;
    if (num_bits > 32u) {
        enc->error = LZMA_ERR_PARAM;
        return;
    }
    for (i = (LONG)num_bits - 1; i >= 0; i--) {
        enc->range >>= 1u;
        if (((value >> (DWORD)i) & 1u) != 0u) {
            enc->low += (QWORD)enc->range;
        }
        lzma_enc_normalize(enc);
    }
}

INTERNAL void lzma_enc_bittree_internal(LzmaRangeEnc *enc, WORD *probs, DWORD num_bits, DWORD symbol) {
    DWORD m = 1u;
    LONG i;
    for (i = (LONG)num_bits - 1; i >= 0; i--) {
        DWORD bit = (symbol >> (DWORD)i) & 1u;
        lzma_enc_bit_internal(enc, &probs[m], bit);
        m = (m << 1u) | bit;
    }
}

INTERNAL void lzma_enc_bittree_rev_internal(LzmaRangeEnc *enc, WORD *probs, DWORD num_bits, DWORD symbol) {
    DWORD m = 1u;
    DWORD i;
    for (i = 0u; i < num_bits; i++) {
        DWORD bit = symbol & 1u;
        lzma_enc_bit_internal(enc, &probs[m], bit);
        m = (m << 1u) | bit;
        symbol >>= 1u;
    }
}

INTERNAL DWORD lzma_enc_flush_internal(LzmaRangeEnc *enc) {
    DWORD i;
    for (i = 0u; i < 5u; i++) {
        lzma_enc_shift_low(enc);
    }
    return enc->out_pos;
}

INTERNAL BYTE lzma_dec_get_byte(LzmaRangeDec *dec) {
    if (dec->in_pos >= dec->in_len) {
        return 0u;
    }
    return dec->in_buf[dec->in_pos++];
}

INTERNAL void lzma_dec_normalize(LzmaRangeDec *dec) {
    while (dec->range < LZMA_TOP_VALUE) {
        dec->range <<= 8u;
        dec->code = (dec->code << 8u) | (DWORD)lzma_dec_get_byte(dec);
    }
}

INTERNAL LONG lzma_dec_init_internal(LzmaRangeDec *dec, const BYTE *in, DWORD len) {
    DWORD i;
    if (in == NULL || len < 5u) {
        dec->error = LZMA_ERR_TRUNCATED;
        return LZMA_ERR_TRUNCATED;
    }
    dec->range  = 0xFFFFFFFFu;
    dec->code   = 0u;
    dec->in_buf = in;
    dec->in_len = len;
    dec->in_pos = 0u;
    dec->error  = LZMA_OK;
    if (in[0] != 0u) {
        dec->error = LZMA_ERR_FORMAT;
        return LZMA_ERR_FORMAT;
    }
    for (i = 0u; i < 5u; i++) {
        dec->code = (dec->code << 8u) | (DWORD)lzma_dec_get_byte(dec);
    }
    return LZMA_OK;
}

INTERNAL DWORD lzma_dec_bit_internal(LzmaRangeDec *dec, WORD *prob) {
    DWORD p     = (DWORD)(*prob);
    DWORD bound = (dec->range >> LZMA_NUM_BIT_MODEL_TOTAL_BITS) * p;
    DWORD bit;
    if (dec->code < bound) {
        dec->range = bound;
        *prob = (WORD)(p + ((LZMA_BIT_MODEL_TOTAL - p) >> LZMA_NUM_MOVE_BITS));
        bit = 0u;
    } else {
        dec->range -= bound;
        dec->code  -= bound;
        *prob = (WORD)(p - (p >> LZMA_NUM_MOVE_BITS));
        bit = 1u;
    }
    lzma_dec_normalize(dec);
    return bit;
}

INTERNAL DWORD lzma_dec_direct_internal(LzmaRangeDec *dec, DWORD num_bits) {
    DWORD result = 0u;
    DWORD i;
    if (num_bits > 32u) {
        dec->error = LZMA_ERR_PARAM;
        return 0u;
    }
    for (i = num_bits; i != 0u; i--) {
        DWORD t;
        dec->range >>= 1u;
        dec->code  -= dec->range;
        t = 0u - (dec->code >> 31u);
        dec->code  += dec->range & t;
        if (dec->range < LZMA_TOP_VALUE) {
            dec->range <<= 8u;
            dec->code = (dec->code << 8u) | (DWORD)lzma_dec_get_byte(dec);
        }
        result = (result << 1u) | (t + 1u);
    }
    return result;
}

INTERNAL DWORD lzma_dec_bittree_internal(LzmaRangeDec *dec, WORD *probs, DWORD num_bits) {
    DWORD m = 1u;
    DWORD i;
    for (i = 0u; i < num_bits; i++) {
        m = (m << 1u) | lzma_dec_bit_internal(dec, &probs[m]);
    }
    return m - (1u << num_bits);
}

INTERNAL DWORD lzma_dec_bittree_rev_internal(LzmaRangeDec *dec, WORD *probs, DWORD num_bits) {
    DWORD m      = 1u;
    DWORD symbol = 0u;
    DWORD i;
    for (i = 0u; i < num_bits; i++) {
        DWORD bit = lzma_dec_bit_internal(dec, &probs[m]);
        m = (m << 1u) | bit;
        symbol |= (bit << i);
    }
    return symbol;
}

INTERNAL LONG xz_check_type_valid(BYTE check_type) {
    /* Per .xz spec 2.1.1.2, valid check IDs are 0..15; standard ones are 0, 1, 4, 10. */
    if (check_type == XZ_CHECK_NONE ||
        check_type == XZ_CHECK_CRC32 ||
        check_type == XZ_CHECK_CRC64 ||
        check_type == XZ_CHECK_SHA256) {
        return 1;
    }
    return 0;
}

INTERNAL LONG xz_parse_header_internal(const BYTE *buf, DWORD len, XzStreamInfo *out) {
    DWORD i;
    DWORD crc_stored;
    DWORD crc_calc;
    out->valid = 0u;
    if (buf == NULL || len < XZ_HEADER_SIZE) {
        return LZMA_ERR_TRUNCATED;
    }
    for (i = 0u; i < 6u; i++) {
        if (buf[i] != g_xz_header_magic[i]) {
            return LZMA_ERR_MAGIC;
        }
    }
    if (buf[6] != 0x00u || (buf[7] & 0xF0u) != 0x00u) {
        return LZMA_ERR_FORMAT;
    }
    crc_stored = lzma_load_le32(buf + 8u);
    crc_calc   = lzma_crc32_internal(0u, buf + 6u, 2u);
    out->flags0              = buf[6];
    out->flags1              = buf[7];
    out->check_type          = (BYTE)(buf[7] & 0x0Fu);
    out->backward_size_raw   = 0u;
    out->backward_size_bytes = 0u;
    out->crc_stored          = crc_stored;
    out->crc_computed        = crc_calc;
    if (crc_stored != crc_calc) {
        return LZMA_ERR_CRC;
    }
    if (!xz_check_type_valid(out->check_type)) {
        return LZMA_ERR_FORMAT;
    }
    out->valid = 1u;
    return LZMA_OK;
}

INTERNAL LONG xz_parse_footer_internal(const BYTE *buf, DWORD len, XzStreamInfo *out) {
    DWORD crc_stored;
    DWORD crc_calc;
    DWORD bw_raw;
    out->valid = 0u;
    if (buf == NULL || len < XZ_FOOTER_SIZE) {
        return LZMA_ERR_TRUNCATED;
    }
    if (buf[10] != g_xz_footer_magic[0] || buf[11] != g_xz_footer_magic[1]) {
        return LZMA_ERR_MAGIC;
    }
    crc_stored = lzma_load_le32(buf);
    crc_calc   = lzma_crc32_internal(0u, buf + 4u, 6u);
    bw_raw     = lzma_load_le32(buf + 4u);
    out->flags0              = buf[8];
    out->flags1              = buf[9];
    out->check_type          = (BYTE)(buf[9] & 0x0Fu);
    out->backward_size_raw   = bw_raw;
    out->backward_size_bytes = (bw_raw + 1u) * 4u;
    out->crc_stored          = crc_stored;
    out->crc_computed        = crc_calc;
    if (crc_stored != crc_calc) {
        return LZMA_ERR_CRC;
    }
    if (buf[8] != 0x00u || (buf[9] & 0xF0u) != 0x00u) {
        return LZMA_ERR_FORMAT;
    }
    if (!xz_check_type_valid(out->check_type)) {
        return LZMA_ERR_FORMAT;
    }
    out->valid = 1u;
    return LZMA_OK;
}

INTERNAL LONG xz_vli_encode_internal(QWORD value, BYTE *out, DWORD out_cap, DWORD *out_len) {
    DWORD i = 0u;
    if (out == NULL || out_len == NULL || out_cap == 0u) {
        return LZMA_ERR_PARAM;
    }
    if ((value >> 63u) != 0u) {
        return LZMA_ERR_OVERFLOW;
    }
    while (value >= 0x80u) {
        if (i >= out_cap || i >= XZ_VLI_MAX_BYTES - 1u) {
            return LZMA_ERR_OVERFLOW;
        }
        out[i++] = (BYTE)((value & 0x7Fu) | 0x80u);
        value >>= 7u;
    }
    if (i >= out_cap) {
        return LZMA_ERR_OVERFLOW;
    }
    out[i++] = (BYTE)(value & 0x7Fu);
    *out_len = i;
    return LZMA_OK;
}

INTERNAL LONG xz_vli_decode_internal(const BYTE *buf, DWORD len, QWORD *out_val, DWORD *out_len) {
    QWORD result = 0u;
    DWORD i = 0u;
    BYTE  b;
    if (buf == NULL || out_val == NULL || out_len == NULL || len == 0u) {
        return LZMA_ERR_TRUNCATED;
    }
    b = buf[0];
    result = (QWORD)(b & 0x7Fu);
    while ((b & 0x80u) != 0u) {
        i++;
        if (i >= XZ_VLI_MAX_BYTES) {
            return LZMA_ERR_FORMAT;
        }
        if (i >= len) {
            return LZMA_ERR_TRUNCATED;
        }
        b = buf[i];
        if (b == 0x00u) {
            return LZMA_ERR_OVERLONG;
        }
        result |= (QWORD)(b & 0x7Fu) << (i * 7u);
    }
    *out_val = result;
    *out_len = i + 1u;
    return LZMA_OK;
}

INTERNAL LONG sz_parse_sig_header_internal(const BYTE *buf, DWORD len, SzSigHeaderInfo *out) {
    DWORD i;
    DWORD crc_stored;
    DWORD crc_calc;
    out->valid = 0u;
    if (buf == NULL || len < SZ_SIG_HEADER_SIZE) {
        return LZMA_ERR_TRUNCATED;
    }
    for (i = 0u; i < 6u; i++) {
        if (buf[i] != g_sz_sig_magic[i]) {
            return LZMA_ERR_MAGIC;
        }
    }
    crc_stored = lzma_load_le32(buf + 8u);
    crc_calc   = lzma_crc32_internal(0u, buf + 12u, 20u);
    out->major_version             = buf[6];
    out->minor_version             = buf[7];
    out->start_header_crc_stored   = crc_stored;
    out->start_header_crc_computed = crc_calc;
    out->next_header_offset        = lzma_load_le64(buf + 12u);
    out->next_header_size          = lzma_load_le64(buf + 20u);
    out->next_header_crc           = lzma_load_le32(buf + 28u);
    if (crc_stored != crc_calc) {
        return LZMA_ERR_CRC;
    }
    out->valid = 1u;
    return LZMA_OK;
}

/* ---- Exported buffer and constant accessors ---- */

WASM_EXPORT BYTE *lzma_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD lzma_get_scratch_cap(void) {
    return LZMA_SCRATCH_CAP;
}

WASM_EXPORT BYTE *lzma_get_enc_buf_ptr(void) {
    return g_enc_buf;
}

WASM_EXPORT DWORD lzma_get_enc_buf_cap(void) {
    return LZMA_CODER_BUF_CAP;
}

WASM_EXPORT WORD *lzma_get_enc_probs_ptr(void) {
    return g_probs_enc;
}

WASM_EXPORT WORD *lzma_get_dec_probs_ptr(void) {
    return g_probs_dec;
}

WASM_EXPORT DWORD lzma_get_prob_cap(void) {
    return LZMA_PROB_ARRAY_CAP;
}

WASM_EXPORT DWORD lzma_get_num_bit_model_total(void) {
    return LZMA_BIT_MODEL_TOTAL;
}

WASM_EXPORT DWORD lzma_get_num_move_bits(void) {
    return LZMA_NUM_MOVE_BITS;
}

WASM_EXPORT DWORD lzma_get_top_value(void) {
    return LZMA_TOP_VALUE;
}

WASM_EXPORT DWORD lzma_get_prob_init_value(void) {
    return LZMA_PROB_INIT;
}

/* ---- IEEE CRC-32 exports ---- */

WASM_EXPORT DWORD lzma_crc32_update(DWORD crc, const BYTE *data, DWORD len) {
    if (data == NULL && len != 0u) {
        return crc;
    }
    return lzma_crc32_internal(crc, data, len);
}

WASM_EXPORT DWORD lzma_crc32(const BYTE *data, DWORD len) {
    return lzma_crc32_update(0u, data, len);
}

/* ---- Probability array initialization exports ---- */

WASM_EXPORT void lzma_probs_init(WORD *probs, DWORD count) {
    if (probs == NULL) {
        return;
    }
    lzma_probs_init_internal(probs, count);
}

WASM_EXPORT void lzma_default_probs_reset(void) {
    lzma_probs_init_internal(g_probs_enc, LZMA_PROB_ARRAY_CAP);
    lzma_probs_init_internal(g_probs_dec, LZMA_PROB_ARRAY_CAP);
}

/* ---- Range encoder exports ---- */

WASM_EXPORT void lzma_enc_init(BYTE *out_buf, DWORD out_cap) {
    if (out_buf == NULL || out_cap == 0u) {
        lzma_enc_init_internal(&g_enc, g_enc_buf, LZMA_CODER_BUF_CAP);
    } else {
        lzma_enc_init_internal(&g_enc, out_buf, out_cap);
    }
}

WASM_EXPORT void lzma_enc_encode_bit(DWORD prob_index, DWORD bit) {
    if (prob_index >= LZMA_PROB_ARRAY_CAP) {
        g_enc.error = LZMA_ERR_PARAM;
        return;
    }
    lzma_enc_bit_internal(&g_enc, &g_probs_enc[prob_index], bit);
}

WASM_EXPORT void lzma_enc_encode_direct_bits(DWORD value, DWORD num_bits) {
    lzma_enc_direct_internal(&g_enc, value, num_bits);
}

WASM_EXPORT void lzma_enc_encode_bittree(DWORD base_prob_index, DWORD num_bits, DWORD symbol) {
    if (num_bits == 0u || num_bits > 9u) {
        g_enc.error = LZMA_ERR_PARAM;
        return;
    }
    if (base_prob_index + (1u << num_bits) > LZMA_PROB_ARRAY_CAP) {
        g_enc.error = LZMA_ERR_PARAM;
        return;
    }
    lzma_enc_bittree_internal(&g_enc, &g_probs_enc[base_prob_index], num_bits, symbol);
}

WASM_EXPORT void lzma_enc_encode_bittree_reverse(DWORD base_prob_index, DWORD num_bits, DWORD symbol) {
    if (num_bits == 0u || num_bits > 9u) {
        g_enc.error = LZMA_ERR_PARAM;
        return;
    }
    if (base_prob_index + (1u << num_bits) > LZMA_PROB_ARRAY_CAP) {
        g_enc.error = LZMA_ERR_PARAM;
        return;
    }
    lzma_enc_bittree_rev_internal(&g_enc, &g_probs_enc[base_prob_index], num_bits, symbol);
}

WASM_EXPORT DWORD lzma_enc_flush(void) {
    return lzma_enc_flush_internal(&g_enc);
}

WASM_EXPORT DWORD lzma_enc_get_pos(void) {
    return g_enc.out_pos;
}

WASM_EXPORT DWORD lzma_enc_get_range(void) {
    return g_enc.range;
}

WASM_EXPORT LONG lzma_enc_get_error(void) {
    return g_enc.error;
}

/* ---- Range decoder exports ---- */

WASM_EXPORT LONG lzma_dec_init(const BYTE *in_buf, DWORD in_len) {
    return lzma_dec_init_internal(&g_dec, in_buf, in_len);
}

WASM_EXPORT DWORD lzma_dec_decode_bit(DWORD prob_index) {
    if (prob_index >= LZMA_PROB_ARRAY_CAP) {
        g_dec.error = LZMA_ERR_PARAM;
        return 0u;
    }
    return lzma_dec_bit_internal(&g_dec, &g_probs_dec[prob_index]);
}

WASM_EXPORT DWORD lzma_dec_decode_direct_bits(DWORD num_bits) {
    return lzma_dec_direct_internal(&g_dec, num_bits);
}

WASM_EXPORT DWORD lzma_dec_decode_bittree(DWORD base_prob_index, DWORD num_bits) {
    if (num_bits == 0u || num_bits > 9u) {
        g_dec.error = LZMA_ERR_PARAM;
        return 0u;
    }
    if (base_prob_index + (1u << num_bits) > LZMA_PROB_ARRAY_CAP) {
        g_dec.error = LZMA_ERR_PARAM;
        return 0u;
    }
    return lzma_dec_bittree_internal(&g_dec, &g_probs_dec[base_prob_index], num_bits);
}

WASM_EXPORT DWORD lzma_dec_decode_bittree_reverse(DWORD base_prob_index, DWORD num_bits) {
    if (num_bits == 0u || num_bits > 9u) {
        g_dec.error = LZMA_ERR_PARAM;
        return 0u;
    }
    if (base_prob_index + (1u << num_bits) > LZMA_PROB_ARRAY_CAP) {
        g_dec.error = LZMA_ERR_PARAM;
        return 0u;
    }
    return lzma_dec_bittree_rev_internal(&g_dec, &g_probs_dec[base_prob_index], num_bits);
}

WASM_EXPORT DWORD lzma_dec_get_pos(void) {
    return g_dec.in_pos;
}

WASM_EXPORT DWORD lzma_dec_get_range(void) {
    return g_dec.range;
}

WASM_EXPORT DWORD lzma_dec_get_code(void) {
    return g_dec.code;
}

WASM_EXPORT LONG lzma_dec_get_error(void) {
    return g_dec.error;
}

WASM_EXPORT LONG lzma_dec_is_finished(void) {
    return (g_dec.code == 0u) ? 1 : 0;
}

/* ---- 5-byte LZMA properties exports ---- */

WASM_EXPORT LONG lzma_props_decode(const BYTE *buf, DWORD len) {
    BYTE d;
    g_props.valid = 0u;
    if (buf == NULL || len < LZMA_PROPS_SIZE) {
        return LZMA_ERR_TRUNCATED;
    }
    d = buf[0];
    if (d > LZMA_MAX_PROPS_BYTE) {
        return LZMA_ERR_FORMAT;
    }
    g_props.lc        = (BYTE)(d % 9u);
    d                 = (BYTE)(d / 9u);
    g_props.lp        = (BYTE)(d % 5u);
    g_props.pb        = (BYTE)(d / 5u);
    g_props.dict_size = lzma_load_le32(buf + 1u);
    g_props.valid     = 1u;
    return LZMA_OK;
}

WASM_EXPORT LONG lzma_props_encode(BYTE lc, BYTE lp, BYTE pb, DWORD dict_size, BYTE *out5, DWORD out_cap) {
    if (out5 == NULL || out_cap < LZMA_PROPS_SIZE) {
        return LZMA_ERR_PARAM;
    }
    if (lc > 8u || lp > 4u || pb > 4u) {
        return LZMA_ERR_PARAM;
    }
    out5[0] = (BYTE)((pb * 5u + lp) * 9u + lc);
    lzma_store_le32(out5 + 1u, dict_size);
    return LZMA_OK;
}

WASM_EXPORT BYTE lzma_props_get_lc(void) { return g_props.lc; }
WASM_EXPORT BYTE lzma_props_get_lp(void) { return g_props.lp; }
WASM_EXPORT BYTE lzma_props_get_pb(void) { return g_props.pb; }
WASM_EXPORT DWORD lzma_props_get_dict_size(void) { return g_props.dict_size; }
WASM_EXPORT BYTE lzma_props_is_valid(void) { return g_props.valid; }

/* ---- .xz container header/footer & VLI exports ---- */

WASM_EXPORT LONG xz_parse_header(const BYTE *buf, DWORD len) {
    return xz_parse_header_internal(buf, len, &g_xz_hdr);
}

WASM_EXPORT LONG xz_build_header(BYTE check_type, BYTE *out12, DWORD out_cap) {
    DWORD i;
    DWORD crc;
    if (out12 == NULL || out_cap < XZ_HEADER_SIZE || !xz_check_type_valid(check_type)) {
        return LZMA_ERR_PARAM;
    }
    for (i = 0u; i < 6u; i++) {
        out12[i] = g_xz_header_magic[i];
    }
    out12[6] = 0x00u;
    out12[7] = (BYTE)(check_type & 0x0Fu);
    crc = lzma_crc32_internal(0u, out12 + 6u, 2u);
    lzma_store_le32(out12 + 8u, crc);
    return LZMA_OK;
}

WASM_EXPORT LONG xz_parse_footer(const BYTE *buf, DWORD len) {
    return xz_parse_footer_internal(buf, len, &g_xz_ftr);
}

WASM_EXPORT LONG xz_build_footer(DWORD backward_size_bytes, BYTE check_type, BYTE *out12, DWORD out_cap) {
    DWORD bw_raw;
    DWORD crc;
    if (out12 == NULL || out_cap < XZ_FOOTER_SIZE || !xz_check_type_valid(check_type)) {
        return LZMA_ERR_PARAM;
    }
    if (backward_size_bytes < 4u || (backward_size_bytes & 3u) != 0u) {
        return LZMA_ERR_PARAM;
    }
    bw_raw = (backward_size_bytes / 4u) - 1u;
    lzma_store_le32(out12 + 4u, bw_raw);
    out12[8]  = 0x00u;
    out12[9]  = (BYTE)(check_type & 0x0Fu);
    out12[10] = g_xz_footer_magic[0];
    out12[11] = g_xz_footer_magic[1];
    crc = lzma_crc32_internal(0u, out12 + 4u, 6u);
    lzma_store_le32(out12, crc);
    return LZMA_OK;
}

WASM_EXPORT LONG xz_stream_flags_match(void) {
    if (!g_xz_hdr.valid || !g_xz_ftr.valid) {
        return 0;
    }
    return (g_xz_hdr.flags0 == g_xz_ftr.flags0 &&
            g_xz_hdr.flags1 == g_xz_ftr.flags1) ? 1 : 0;
}

WASM_EXPORT BYTE  xz_hdr_get_check_type(void) { return g_xz_hdr.check_type; }
WASM_EXPORT DWORD xz_hdr_get_crc_stored(void) { return g_xz_hdr.crc_stored; }
WASM_EXPORT DWORD xz_hdr_get_crc_computed(void) { return g_xz_hdr.crc_computed; }
WASM_EXPORT BYTE  xz_ftr_get_check_type(void) { return g_xz_ftr.check_type; }
WASM_EXPORT DWORD xz_ftr_get_backward_size_raw(void) { return g_xz_ftr.backward_size_raw; }
WASM_EXPORT DWORD xz_ftr_get_backward_size_bytes(void) { return g_xz_ftr.backward_size_bytes; }
WASM_EXPORT DWORD xz_ftr_get_crc_stored(void) { return g_xz_ftr.crc_stored; }
WASM_EXPORT DWORD xz_ftr_get_crc_computed(void) { return g_xz_ftr.crc_computed; }

WASM_EXPORT LONG xz_vli_encode(QWORD value, BYTE *out, DWORD out_cap) {
    DWORD written = 0u;
    LONG rc = xz_vli_encode_internal(value, out, out_cap, &written);
    if (rc != LZMA_OK) {
        return rc;
    }
    g_vli_last_value = value;
    g_vli_last_len   = written;
    return (LONG)written;
}

WASM_EXPORT LONG xz_vli_decode(const BYTE *buf, DWORD len) {
    QWORD val = 0u;
    DWORD used = 0u;
    LONG rc = xz_vli_decode_internal(buf, len, &val, &used);
    if (rc != LZMA_OK) {
        return rc;
    }
    g_vli_last_value = val;
    g_vli_last_len   = used;
    return (LONG)used;
}

WASM_EXPORT QWORD xz_vli_get_value(void) { return g_vli_last_value; }
WASM_EXPORT DWORD xz_vli_get_value_lo(void) { return (DWORD)(g_vli_last_value & 0xFFFFFFFFu); }
WASM_EXPORT DWORD xz_vli_get_value_hi(void) { return (DWORD)(g_vli_last_value >> 32u); }
WASM_EXPORT DWORD xz_vli_get_len(void) { return g_vli_last_len; }

/* ---- 7z signature header exports ---- */

WASM_EXPORT LONG sz_parse_sig_header(const BYTE *buf, DWORD len) {
    return sz_parse_sig_header_internal(buf, len, &g_sz_hdr);
}

WASM_EXPORT LONG sz_build_sig_header(
    BYTE  major_version,
    BYTE  minor_version,
    QWORD next_header_offset,
    QWORD next_header_size,
    DWORD next_header_crc,
    BYTE *out32,
    DWORD out_cap
) {
    DWORD i;
    DWORD start_crc;
    if (out32 == NULL || out_cap < SZ_SIG_HEADER_SIZE) {
        return LZMA_ERR_PARAM;
    }
    for (i = 0u; i < 6u; i++) {
        out32[i] = g_sz_sig_magic[i];
    }
    out32[6] = major_version;
    out32[7] = minor_version;
    lzma_store_le64(out32 + 12u, next_header_offset);
    lzma_store_le64(out32 + 20u, next_header_size);
    lzma_store_le32(out32 + 28u, next_header_crc);
    start_crc = lzma_crc32_internal(0u, out32 + 12u, 20u);
    lzma_store_le32(out32 + 8u, start_crc);
    return LZMA_OK;
}

WASM_EXPORT BYTE  sz_hdr_get_major_version(void) { return g_sz_hdr.major_version; }
WASM_EXPORT BYTE  sz_hdr_get_minor_version(void) { return g_sz_hdr.minor_version; }
WASM_EXPORT DWORD sz_hdr_get_start_crc_stored(void) { return g_sz_hdr.start_header_crc_stored; }
WASM_EXPORT DWORD sz_hdr_get_start_crc_computed(void) { return g_sz_hdr.start_header_crc_computed; }
WASM_EXPORT QWORD sz_hdr_get_next_offset(void) { return g_sz_hdr.next_header_offset; }
WASM_EXPORT DWORD sz_hdr_get_next_offset_lo(void) { return (DWORD)(g_sz_hdr.next_header_offset & 0xFFFFFFFFu); }
WASM_EXPORT DWORD sz_hdr_get_next_offset_hi(void) { return (DWORD)(g_sz_hdr.next_header_offset >> 32u); }
WASM_EXPORT QWORD sz_hdr_get_next_size(void) { return g_sz_hdr.next_header_size; }
WASM_EXPORT DWORD sz_hdr_get_next_size_lo(void) { return (DWORD)(g_sz_hdr.next_header_size & 0xFFFFFFFFu); }
WASM_EXPORT DWORD sz_hdr_get_next_size_hi(void) { return (DWORD)(g_sz_hdr.next_header_size >> 32u); }
WASM_EXPORT DWORD sz_hdr_get_next_crc(void) { return g_sz_hdr.next_header_crc; }
WASM_EXPORT BYTE  sz_hdr_is_valid(void) { return g_sz_hdr.valid; }

/* ---- Built-in self-test (returns 0 on full pass, negative bit-stage on failure) ---- */

WASM_EXPORT LONG lzma_selftest_roundtrip(void) {
    static const BYTE crc_vec[9] = { '1', '2', '3', '4', '5', '6', '7', '8', '9' };
    static const BYTE bit_seq[16] = {
        0u, 1u, 1u, 0u, 1u, 1u, 1u, 0u, 0u, 0u, 1u, 0u, 1u, 1u, 0u, 1u
    };
    BYTE buf[64];
    DWORD len;
    DWORD i;
    DWORD v;
    QWORD qv;
    DWORD used;

    /* 1. IEEE CRC-32 vector check */
    if (lzma_crc32_internal(0u, crc_vec, 9u) != 0xCBF43926u) {
        return -1;
    }

    /* 2. Range coder adaptive bits + direct bits + bittree + reverse bittree */
    lzma_zero_bytes(buf, 64u);
    lzma_default_probs_reset();
    lzma_enc_init_internal(&g_enc, g_enc_buf, LZMA_CODER_BUF_CAP);
    for (i = 0u; i < 16u; i++) {
        lzma_enc_bit_internal(&g_enc, &g_probs_enc[i & 3u], (DWORD)bit_seq[i]);
    }
    lzma_enc_direct_internal(&g_enc, 0x05A3Cu, 15u);
    lzma_enc_bittree_internal(&g_enc, &g_probs_enc[64u], 8u, 0xA7u);
    lzma_enc_bittree_rev_internal(&g_enc, &g_probs_enc[384u], 4u, 0x0Bu);
    len = lzma_enc_flush_internal(&g_enc);
    if (g_enc.error != LZMA_OK || len < 5u) {
        return -2;
    }

    if (lzma_dec_init_internal(&g_dec, g_enc_buf, len) != LZMA_OK) {
        return -3;
    }
    for (i = 0u; i < 16u; i++) {
        if (lzma_dec_bit_internal(&g_dec, &g_probs_dec[i & 3u]) != (DWORD)bit_seq[i]) {
            return -4;
        }
    }
    v = lzma_dec_direct_internal(&g_dec, 15u);
    if (v != 0x05A3Cu) {
        return -5;
    }
    v = lzma_dec_bittree_internal(&g_dec, &g_probs_dec[64u], 8u);
    if (v != 0xA7u) {
        return -6;
    }
    v = lzma_dec_bittree_rev_internal(&g_dec, &g_probs_dec[384u], 4u);
    if (v != 0x0Bu) {
        return -7;
    }
    if (g_dec.code != 0u) {
        return -8;
    }

    /* 3. 5-byte LZMA properties roundtrip (default lc=3, lp=0, pb=2 => 0x5D) */
    if (lzma_props_encode(3u, 0u, 2u, 0x00800000u, buf, sizeof(buf)) != LZMA_OK) {
        return -9;
    }
    if (buf[0] != 0x5Du) {
        return -10;
    }
    if (lzma_props_decode(buf, LZMA_PROPS_SIZE) != LZMA_OK ||
        g_props.lc != 3u || g_props.lp != 0u || g_props.pb != 2u ||
        g_props.dict_size != 0x00800000u) {
        return -11;
    }

    /* 4. .xz header + footer + VLI roundtrip */
    if (xz_build_header(XZ_CHECK_CRC64, buf, sizeof(buf)) != LZMA_OK) {
        return -12;
    }
    if (xz_parse_header_internal(buf, XZ_HEADER_SIZE, &g_xz_hdr) != LZMA_OK ||
        g_xz_hdr.check_type != XZ_CHECK_CRC64) {
        return -13;
    }
    if (xz_build_footer(64u, XZ_CHECK_CRC64, buf + 16u, sizeof(buf) - 16u) != LZMA_OK) {
        return -14;
    }
    if (xz_parse_footer_internal(buf + 16u, XZ_FOOTER_SIZE, &g_xz_ftr) != LZMA_OK ||
        g_xz_ftr.backward_size_bytes != 64u ||
        !xz_stream_flags_match()) {
        return -15;
    }
    if (xz_vli_encode_internal(0x123456789ABCDEFULL, buf, sizeof(buf), &used) != LZMA_OK) {
        return -16;
    }
    if (xz_vli_decode_internal(buf, used, &qv, &len) != LZMA_OK ||
        len != used || qv != 0x123456789ABCDEFULL) {
        return -17;
    }

    /* 5. 7z signature header roundtrip */
    if (sz_build_sig_header(0u, 4u, 0x102030ULL, 0x4050ULL, 0xDEADBEEFu, buf, sizeof(buf)) != LZMA_OK) {
        return -18;
    }
    if (sz_parse_sig_header_internal(buf, SZ_SIG_HEADER_SIZE, &g_sz_hdr) != LZMA_OK ||
        g_sz_hdr.major_version != 0u || g_sz_hdr.minor_version != 4u ||
        g_sz_hdr.next_header_offset != 0x102030ULL ||
        g_sz_hdr.next_header_size != 0x4050ULL ||
        g_sz_hdr.next_header_crc != 0xDEADBEEFu) {
        return -19;
    }

    return LZMA_OK;
}
