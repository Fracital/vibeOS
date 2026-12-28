/*
 * Modern Brotli (RFC 7932) compressed stream header and meta-block parser
 * with raw/uncompressed multi-block encoder, decoder, and stream walker.
 * Backs .vds.br, .vext.br, and HTTP Content-Encoding: br inspection.
 *
 * Specifications and origins:
 *   - RFC 7932: Brotli Compressed Data Format
 *       Section 1.4: Bit ordering (LSB-first within bytes)
 *       Section 2:   Window size = (1 << WBITS) - 16
 *       Section 9.1: Stream format and variable-length WBITS (10..24)
 *       Section 9.2: Meta-block header format (ISLAST, ISLASTEMPTY,
 *                    MNIBBLES 4/5/6/0, reserved MSB check, MLEN,
 *                    ISUNCOMPRESSED, MSKIPBYTES / MSKIPLEN metadata block)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI and RFC 7932 constants ---- */

#define BROTLI_ABI_VERSION          0x00010000u

#define BROTLI_MIN_WBITS            10u
#define BROTLI_MAX_WBITS            24u
#define BROTLI_DEFAULT_WBITS        22u
#define BROTLI_MAX_BLOCK_LEN        16777216u /* 1 << 24 (MNIBBLES = 6) */
#define BROTLI_DEFAULT_BLOCK_LEN    65536u    /* 64 KiB default split */

#define BROTLI_SCRATCH_SIZE         262144u   /* 256 KiB BSS scratch */
#define BROTLI_NO_OFFSET            0xFFFFFFFFu

/* Status / error codes */
#define BROTLI_OK                   0
#define BROTLI_ERR_INVALID         -1
#define BROTLI_ERR_TRUNCATED       -2
#define BROTLI_ERR_RESERVED        -3
#define BROTLI_ERR_BUFFER_SMALL    -4
#define BROTLI_ERR_BAD_WBITS       -5
#define BROTLI_ERR_NONZERO_PAD     -6
#define BROTLI_ERR_BAD_MLEN        -7
#define BROTLI_ERR_BAD_MSKIPLEN    -8
#define BROTLI_ERR_COMPRESSED      -9
#define BROTLI_ERR_OVERFLOW        -10

/* ---- Data structures (all DWORD fields for clean wasm32 ABI) ---- */

typedef struct BrotliBitReader {
    const BYTE *data;
    DWORD byte_len;
    DWORD bit_pos;
} BrotliBitReader;

typedef struct BrotliBitWriter {
    BYTE *data;
    DWORD byte_cap;
    DWORD bit_pos;
} BrotliBitWriter;

typedef struct BrotliMetaBlockHeader {
    DWORD is_last;
    DWORD is_last_empty;
    DWORD is_metadata;
    DWORD is_uncompressed;
    DWORD mnibbles;
    DWORD mskipbytes;
    DWORD mlen;
    DWORD header_bit_start;
    DWORD header_bit_end;
    DWORD payload_byte_off;
    DWORD payload_byte_len;
    DWORD next_bit_pos;
} BrotliMetaBlockHeader;

typedef struct BrotliStreamInfo {
    DWORD wbits;
    DWORD window_size;
    DWORD wbits_bits;
    DWORD total_blocks;
    DWORD uncomp_blocks;
    DWORD metadata_blocks;
    DWORD compressed_blocks;
    DWORD has_last_empty;
    DWORD is_complete;
    DWORD total_uncomp_bytes;
    DWORD total_metadata_bytes;
    DWORD first_compressed_bit;
    DWORD first_compressed_mlen;
    DWORD bytes_consumed;
    DWORD last_error;
} BrotliStreamInfo;

/* ---- Static state and BSS scratch ---- */

static BYTE g_scratch[BROTLI_SCRATCH_SIZE];
static LONG g_last_error = BROTLI_OK;

INTERNAL LONG set_err(LONG code) {
    g_last_error = code;
    return code;
}

/* Explicit byte loops prevent clang from lowering to libc memcpy/memset imports. */
INTERNAL void raw_copy(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *vdst = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; ++i) {
        vdst[i] = src[i];
    }
}

INTERNAL void raw_zero(BYTE *dst, DWORD len) {
    volatile BYTE *vdst = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; ++i) {
        vdst[i] = 0u;
    }
}

/* ---- ABI / info / scratch exports ---- */

WASM_EXPORT DWORD brotli_get_abi_version(void) {
    return BROTLI_ABI_VERSION;
}

WASM_EXPORT BYTE *brotli_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD brotli_get_scratch_size(void) {
    return BROTLI_SCRATCH_SIZE;
}

WASM_EXPORT LONG brotli_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT DWORD brotli_br_struct_size(void) {
    return (DWORD)sizeof(BrotliBitReader);
}

WASM_EXPORT DWORD brotli_bw_struct_size(void) {
    return (DWORD)sizeof(BrotliBitWriter);
}

WASM_EXPORT DWORD brotli_meta_header_struct_size(void) {
    return (DWORD)sizeof(BrotliMetaBlockHeader);
}

WASM_EXPORT DWORD brotli_stream_info_struct_size(void) {
    return (DWORD)sizeof(BrotliStreamInfo);
}

WASM_EXPORT DWORD brotli_is_valid_wbits(DWORD wbits) {
    return (wbits >= BROTLI_MIN_WBITS && wbits <= BROTLI_MAX_WBITS) ? 1u : 0u;
}

WASM_EXPORT DWORD brotli_window_size_for_wbits(DWORD wbits) {
    if (!brotli_is_valid_wbits(wbits)) {
        return 0u;
    }
    return (1u << wbits) - 16u;
}

WASM_EXPORT DWORD brotli_wbits_bit_len(DWORD wbits) {
    if (wbits == 16u) {
        return 1u;
    }
    if (wbits >= 18u && wbits <= 24u) {
        return 4u;
    }
    if (wbits == 17u || (wbits >= 10u && wbits <= 15u)) {
        return 7u;
    }
    return 0u;
}

/* ---- LSB-first Bit Reader (RFC 7932 Section 1.4) ---- */

WASM_EXPORT LONG brotli_br_init(BrotliBitReader *br, const BYTE *data, DWORD byte_len) {
    if (br == NULL || (data == NULL && byte_len > 0u)) {
        return set_err(BROTLI_ERR_INVALID);
    }
    if (byte_len > 0x1FFFFFFFu) {
        return set_err(BROTLI_ERR_OVERFLOW);
    }
    br->data = data;
    br->byte_len = byte_len;
    br->bit_pos = 0u;
    return set_err(BROTLI_OK);
}

WASM_EXPORT DWORD brotli_br_bit_pos(const BrotliBitReader *br) {
    if (br == NULL) {
        return 0u;
    }
    return br->bit_pos;
}

WASM_EXPORT DWORD brotli_br_byte_pos(const BrotliBitReader *br) {
    if (br == NULL) {
        return 0u;
    }
    return (br->bit_pos + 7u) >> 3;
}

WASM_EXPORT DWORD brotli_br_remaining_bits(const BrotliBitReader *br) {
    DWORD total_bits;
    if (br == NULL) {
        return 0u;
    }
    total_bits = br->byte_len << 3;
    if (br->bit_pos >= total_bits) {
        return 0u;
    }
    return total_bits - br->bit_pos;
}

WASM_EXPORT DWORD brotli_br_peek_bits(const BrotliBitReader *br, DWORD nbits) {
    DWORD total_bits;
    DWORD val = 0u;
    DWORD i;
    DWORD pos;
    if (br == NULL || nbits > 32u) {
        (void)set_err(BROTLI_ERR_INVALID);
        return 0xFFFFFFFFu;
    }
    if (nbits == 0u) {
        return 0u;
    }
    total_bits = br->byte_len << 3;
    if (br->bit_pos > total_bits || nbits > total_bits - br->bit_pos) {
        (void)set_err(BROTLI_ERR_TRUNCATED);
        return 0xFFFFFFFFu;
    }
    pos = br->bit_pos;
    for (i = 0; i < nbits; ++i) {
        DWORD byte_idx = pos >> 3;
        DWORD bit_idx = pos & 7u;
        DWORD bit = (DWORD)((br->data[byte_idx] >> bit_idx) & 1u);
        val |= (bit << i);
        ++pos;
    }
    return val;
}

WASM_EXPORT DWORD brotli_br_read_bits(BrotliBitReader *br, DWORD nbits) {
    DWORD val;
    if (br == NULL || nbits > 32u) {
        (void)set_err(BROTLI_ERR_INVALID);
        return 0xFFFFFFFFu;
    }
    if (nbits == 0u) {
        return 0u;
    }
    val = brotli_br_peek_bits(br, nbits);
    if (val == 0xFFFFFFFFu && nbits < 32u) {
        return 0xFFFFFFFFu;
    }
    if (nbits == 32u) {
        DWORD total_bits = br->byte_len << 3;
        if (br->bit_pos > total_bits || 32u > total_bits - br->bit_pos) {
            return 0xFFFFFFFFu;
        }
    }
    br->bit_pos += nbits;
    return val;
}

INTERNAL LONG br_read_bits_checked(BrotliBitReader *br, DWORD nbits, DWORD *out_val) {
    DWORD total_bits;
    DWORD val = 0u;
    DWORD i;
    DWORD pos;
    if (br == NULL || out_val == NULL || nbits > 32u) {
        return set_err(BROTLI_ERR_INVALID);
    }
    if (nbits == 0u) {
        *out_val = 0u;
        return BROTLI_OK;
    }
    total_bits = br->byte_len << 3;
    if (br->bit_pos > total_bits || nbits > total_bits - br->bit_pos) {
        return set_err(BROTLI_ERR_TRUNCATED);
    }
    pos = br->bit_pos;
    for (i = 0; i < nbits; ++i) {
        DWORD byte_idx = pos >> 3;
        DWORD bit_idx = pos & 7u;
        DWORD bit = (DWORD)((br->data[byte_idx] >> bit_idx) & 1u);
        val |= (bit << i);
        ++pos;
    }
    br->bit_pos = pos;
    *out_val = val;
    return BROTLI_OK;
}

WASM_EXPORT LONG brotli_br_align_byte(BrotliBitReader *br, DWORD check_zero) {
    DWORD rem;
    DWORD pad_bits;
    DWORD pad_val = 0u;
    LONG rc;
    if (br == NULL) {
        return set_err(BROTLI_ERR_INVALID);
    }
    rem = br->bit_pos & 7u;
    if (rem == 0u) {
        return BROTLI_OK;
    }
    pad_bits = 8u - rem;
    rc = br_read_bits_checked(br, pad_bits, &pad_val);
    if (rc != BROTLI_OK) {
        return rc;
    }
    if (check_zero != 0u && pad_val != 0u) {
        return set_err(BROTLI_ERR_NONZERO_PAD);
    }
    return BROTLI_OK;
}

WASM_EXPORT LONG brotli_br_read_bytes(BrotliBitReader *br, BYTE *out, DWORD len) {
    DWORD byte_off;
    if (br == NULL || (out == NULL && len > 0u)) {
        return set_err(BROTLI_ERR_INVALID);
    }
    if ((br->bit_pos & 7u) != 0u) {
        return set_err(BROTLI_ERR_INVALID);
    }
    byte_off = br->bit_pos >> 3;
    if (byte_off > br->byte_len || len > br->byte_len - byte_off) {
        return set_err(BROTLI_ERR_TRUNCATED);
    }
    if (len > 0u) {
        raw_copy(out, br->data + byte_off, len);
    }
    br->bit_pos += len << 3;
    return BROTLI_OK;
}

/* ---- LSB-first Bit Writer (RFC 7932 Section 1.4) ---- */

WASM_EXPORT LONG brotli_bw_init(BrotliBitWriter *bw, BYTE *out, DWORD byte_cap) {
    if (bw == NULL || (out == NULL && byte_cap > 0u)) {
        return set_err(BROTLI_ERR_INVALID);
    }
    if (byte_cap > 0x1FFFFFFFu) {
        return set_err(BROTLI_ERR_OVERFLOW);
    }
    bw->data = out;
    bw->byte_cap = byte_cap;
    bw->bit_pos = 0u;
    if (byte_cap > 0u) {
        raw_zero(out, byte_cap);
    }
    return set_err(BROTLI_OK);
}

WASM_EXPORT DWORD brotli_bw_bit_pos(const BrotliBitWriter *bw) {
    if (bw == NULL) {
        return 0u;
    }
    return bw->bit_pos;
}

WASM_EXPORT LONG brotli_bw_write_bits(BrotliBitWriter *bw, DWORD val, DWORD nbits) {
    DWORD total_bits;
    DWORD i;
    DWORD pos;
    if (bw == NULL || nbits > 32u) {
        return set_err(BROTLI_ERR_INVALID);
    }
    if (nbits == 0u) {
        return BROTLI_OK;
    }
    total_bits = bw->byte_cap << 3;
    if (bw->bit_pos > total_bits || nbits > total_bits - bw->bit_pos) {
        return set_err(BROTLI_ERR_BUFFER_SMALL);
    }
    pos = bw->bit_pos;
    for (i = 0; i < nbits; ++i) {
        DWORD byte_idx = pos >> 3;
        DWORD bit_idx = pos & 7u;
        BYTE mask = (BYTE)(1u << bit_idx);
        if (((val >> i) & 1u) != 0u) {
            bw->data[byte_idx] |= mask;
        } else {
            bw->data[byte_idx] &= (BYTE)(~mask);
        }
        ++pos;
    }
    bw->bit_pos = pos;
    return BROTLI_OK;
}

WASM_EXPORT LONG brotli_bw_align_byte(BrotliBitWriter *bw) {
    DWORD rem;
    if (bw == NULL) {
        return set_err(BROTLI_ERR_INVALID);
    }
    rem = bw->bit_pos & 7u;
    if (rem == 0u) {
        return BROTLI_OK;
    }
    return brotli_bw_write_bits(bw, 0u, 8u - rem);
}

WASM_EXPORT LONG brotli_bw_write_bytes(BrotliBitWriter *bw, const BYTE *in, DWORD len) {
    DWORD byte_off;
    if (bw == NULL || (in == NULL && len > 0u)) {
        return set_err(BROTLI_ERR_INVALID);
    }
    if ((bw->bit_pos & 7u) != 0u) {
        return set_err(BROTLI_ERR_INVALID);
    }
    byte_off = bw->bit_pos >> 3;
    if (byte_off > bw->byte_cap || len > bw->byte_cap - byte_off) {
        return set_err(BROTLI_ERR_BUFFER_SMALL);
    }
    if (len > 0u) {
        raw_copy(bw->data + byte_off, in, len);
    }
    bw->bit_pos += len << 3;
    return BROTLI_OK;
}

WASM_EXPORT LONG brotli_bw_finish(BrotliBitWriter *bw) {
    LONG rc;
    if (bw == NULL) {
        return set_err(BROTLI_ERR_INVALID);
    }
    rc = brotli_bw_align_byte(bw);
    if (rc != BROTLI_OK) {
        return rc;
    }
    return (LONG)(bw->bit_pos >> 3);
}

/* ---- RFC 7932 Section 9.1: WBITS encode / decode ---- */

WASM_EXPORT LONG brotli_decode_wbits_at(BrotliBitReader *br, DWORD *out_wbits) {
    DWORD b0 = 0u;
    DWORD n = 0u;
    DWORD m = 0u;
    LONG rc;
    if (br == NULL || out_wbits == NULL) {
        return set_err(BROTLI_ERR_INVALID);
    }
    rc = br_read_bits_checked(br, 1u, &b0);
    if (rc != BROTLI_OK) {
        return rc;
    }
    if (b0 == 0u) {
        *out_wbits = 16u;
        return BROTLI_OK;
    }
    rc = br_read_bits_checked(br, 3u, &n);
    if (rc != BROTLI_OK) {
        return rc;
    }
    if (n != 0u) {
        *out_wbits = 17u + n;
        return BROTLI_OK;
    }
    rc = br_read_bits_checked(br, 3u, &m);
    if (rc != BROTLI_OK) {
        return rc;
    }
    if (m == 0u) {
        *out_wbits = 17u;
        return BROTLI_OK;
    }
    if (m == 1u) {
        /* Reserved 7-bit pattern 0x11 (b0=1, n=000, m=001). */
        return set_err(BROTLI_ERR_RESERVED);
    }
    *out_wbits = 8u + m; /* 10..15 */
    return BROTLI_OK;
}

WASM_EXPORT LONG brotli_decode_wbits(
    const BYTE *data,
    DWORD byte_len,
    DWORD *out_wbits,
    DWORD *out_bits_used
) {
    BrotliBitReader br;
    DWORD wbits = 0u;
    LONG rc;
    if (out_wbits == NULL) {
        return set_err(BROTLI_ERR_INVALID);
    }
    rc = brotli_br_init(&br, data, byte_len);
    if (rc != BROTLI_OK) {
        return rc;
    }
    rc = brotli_decode_wbits_at(&br, &wbits);
    if (rc != BROTLI_OK) {
        return rc;
    }
    *out_wbits = wbits;
    if (out_bits_used != NULL) {
        *out_bits_used = br.bit_pos;
    }
    return BROTLI_OK;
}

WASM_EXPORT LONG brotli_encode_wbits(DWORD wbits, BrotliBitWriter *bw) {
    if (bw == NULL) {
        return set_err(BROTLI_ERR_INVALID);
    }
    if (wbits == 16u) {
        return brotli_bw_write_bits(bw, 0u, 1u);
    }
    if (wbits >= 18u && wbits <= 24u) {
        DWORD code = 1u | ((wbits - 17u) << 1);
        return brotli_bw_write_bits(bw, code, 4u);
    }
    if (wbits == 17u) {
        return brotli_bw_write_bits(bw, 0x01u, 7u);
    }
    if (wbits >= 10u && wbits <= 15u) {
        DWORD code = 1u | ((wbits - 8u) << 4);
        return brotli_bw_write_bits(bw, code, 7u);
    }
    return set_err(BROTLI_ERR_BAD_WBITS);
}

/* ---- RFC 7932 Section 9.2: Meta-block header parser & writers ---- */

INTERNAL void zero_meta_header(BrotliMetaBlockHeader *hdr) {
    raw_zero((BYTE *)hdr, (DWORD)sizeof(BrotliMetaBlockHeader));
}

WASM_EXPORT LONG brotli_parse_meta_header(BrotliBitReader *br, BrotliMetaBlockHeader *out_hdr) {
    DWORD is_last = 0u;
    DWORD is_last_empty = 0u;
    DWORD mnibbles_raw = 0u;
    LONG rc;

    if (br == NULL || out_hdr == NULL) {
        return set_err(BROTLI_ERR_INVALID);
    }

    zero_meta_header(out_hdr);
    out_hdr->header_bit_start = br->bit_pos;
    out_hdr->next_bit_pos = BROTLI_NO_OFFSET;

    rc = br_read_bits_checked(br, 1u, &is_last);
    if (rc != BROTLI_OK) {
        return rc;
    }
    out_hdr->is_last = is_last;

    if (is_last != 0u) {
        rc = br_read_bits_checked(br, 1u, &is_last_empty);
        if (rc != BROTLI_OK) {
            return rc;
        }
        out_hdr->is_last_empty = is_last_empty;
        if (is_last_empty != 0u) {
            out_hdr->header_bit_end = br->bit_pos;
            rc = brotli_br_align_byte(br, 1u);
            if (rc != BROTLI_OK) {
                return rc;
            }
            out_hdr->payload_byte_off = br->bit_pos >> 3;
            out_hdr->payload_byte_len = 0u;
            out_hdr->next_bit_pos = br->bit_pos;
            return BROTLI_OK;
        }
    }

    rc = br_read_bits_checked(br, 2u, &mnibbles_raw);
    if (rc != BROTLI_OK) {
        return rc;
    }

    if (mnibbles_raw == 3u) {
        /* Metadata block (MNIBBLES == 0). */
        DWORD reserved = 0u;
        DWORD mskipbytes = 0u;
        DWORD mskiplen = 0u;

        out_hdr->is_metadata = 1u;
        out_hdr->mnibbles = 0u;

        rc = br_read_bits_checked(br, 1u, &reserved);
        if (rc != BROTLI_OK) {
            return rc;
        }
        if (reserved != 0u) {
            return set_err(BROTLI_ERR_RESERVED);
        }

        rc = br_read_bits_checked(br, 2u, &mskipbytes);
        if (rc != BROTLI_OK) {
            return rc;
        }
        out_hdr->mskipbytes = mskipbytes;

        if (mskipbytes > 0u) {
            DWORD val = 0u;
            rc = br_read_bits_checked(br, mskipbytes * 8u, &val);
            if (rc != BROTLI_OK) {
                return rc;
            }
            if (mskipbytes > 1u && (val >> ((mskipbytes - 1u) * 8u)) == 0u) {
                return set_err(BROTLI_ERR_BAD_MSKIPLEN);
            }
            mskiplen = val + 1u;
        }

        out_hdr->mlen = mskiplen;
        out_hdr->header_bit_end = br->bit_pos;

        rc = brotli_br_align_byte(br, 1u);
        if (rc != BROTLI_OK) {
            return rc;
        }
        out_hdr->payload_byte_off = br->bit_pos >> 3;
        out_hdr->payload_byte_len = mskiplen;

        if (out_hdr->payload_byte_off > br->byte_len ||
            mskiplen > br->byte_len - out_hdr->payload_byte_off) {
            return set_err(BROTLI_ERR_TRUNCATED);
        }
        out_hdr->next_bit_pos = (out_hdr->payload_byte_off + mskiplen) << 3;
        return BROTLI_OK;
    }

    /* Data meta-block: MNIBBLES in {4, 5, 6}. */
    {
        DWORD mnibbles = mnibbles_raw + 4u;
        DWORD mlen_minus_1 = 0u;
        DWORD mlen;

        out_hdr->mnibbles = mnibbles;
        rc = br_read_bits_checked(br, mnibbles * 4u, &mlen_minus_1);
        if (rc != BROTLI_OK) {
            return rc;
        }
        if (mnibbles > 4u && (mlen_minus_1 >> ((mnibbles - 1u) * 4u)) == 0u) {
            return set_err(BROTLI_ERR_BAD_MLEN);
        }
        mlen = mlen_minus_1 + 1u;
        out_hdr->mlen = mlen;

        if (is_last == 0u) {
            DWORD is_uncomp = 0u;
            rc = br_read_bits_checked(br, 1u, &is_uncomp);
            if (rc != BROTLI_OK) {
                return rc;
            }
            out_hdr->is_uncompressed = is_uncomp;
            out_hdr->header_bit_end = br->bit_pos;

            if (is_uncomp != 0u) {
                rc = brotli_br_align_byte(br, 1u);
                if (rc != BROTLI_OK) {
                    return rc;
                }
                out_hdr->payload_byte_off = br->bit_pos >> 3;
                out_hdr->payload_byte_len = mlen;
                if (out_hdr->payload_byte_off > br->byte_len ||
                    mlen > br->byte_len - out_hdr->payload_byte_off) {
                    return set_err(BROTLI_ERR_TRUNCATED);
                }
                out_hdr->next_bit_pos = (out_hdr->payload_byte_off + mlen) << 3;
            }
        } else {
            out_hdr->header_bit_end = br->bit_pos;
        }
    }

    return BROTLI_OK;
}

WASM_EXPORT LONG brotli_write_uncompressed_meta_header(BrotliBitWriter *bw, DWORD mlen) {
    DWORD mlen_minus_1;
    DWORD mnibbles;
    DWORD mnibbles_raw;
    LONG rc;

    if (bw == NULL || mlen == 0u || mlen > BROTLI_MAX_BLOCK_LEN) {
        return set_err(BROTLI_ERR_BAD_MLEN);
    }

    mlen_minus_1 = mlen - 1u;
    if (mlen_minus_1 <= 0xFFFFu) {
        mnibbles = 4u;
        mnibbles_raw = 0u;
    } else if (mlen_minus_1 <= 0xFFFFFu) {
        mnibbles = 5u;
        mnibbles_raw = 1u;
    } else {
        mnibbles = 6u;
        mnibbles_raw = 2u;
    }

    rc = brotli_bw_write_bits(bw, 0u, 1u); /* ISLAST = 0 */
    if (rc != BROTLI_OK) {
        return rc;
    }
    rc = brotli_bw_write_bits(bw, mnibbles_raw, 2u); /* MNIBBLES */
    if (rc != BROTLI_OK) {
        return rc;
    }
    rc = brotli_bw_write_bits(bw, mlen_minus_1, mnibbles * 4u); /* MLEN - 1 */
    if (rc != BROTLI_OK) {
        return rc;
    }
    rc = brotli_bw_write_bits(bw, 1u, 1u); /* ISUNCOMPRESSED = 1 */
    if (rc != BROTLI_OK) {
        return rc;
    }
    return brotli_bw_align_byte(bw);
}

WASM_EXPORT LONG brotli_write_metadata_block(
    BrotliBitWriter *bw,
    const BYTE *meta,
    DWORD meta_len
) {
    DWORD mskipbytes = 0u;
    DWORD val = 0u;
    LONG rc;

    if (bw == NULL || (meta == NULL && meta_len > 0u)) {
        return set_err(BROTLI_ERR_INVALID);
    }
    if (meta_len > BROTLI_MAX_BLOCK_LEN) {
        return set_err(BROTLI_ERR_BAD_MSKIPLEN);
    }

    rc = brotli_bw_write_bits(bw, 0u, 1u); /* ISLAST = 0 */
    if (rc != BROTLI_OK) {
        return rc;
    }
    rc = brotli_bw_write_bits(bw, 3u, 2u); /* MNIBBLES = 0 (metadata) */
    if (rc != BROTLI_OK) {
        return rc;
    }
    rc = brotli_bw_write_bits(bw, 0u, 1u); /* RESERVED = 0 */
    if (rc != BROTLI_OK) {
        return rc;
    }

    if (meta_len > 0u) {
        val = meta_len - 1u;
        if (val <= 0xFFu) {
            mskipbytes = 1u;
        } else if (val <= 0xFFFFu) {
            mskipbytes = 2u;
        } else {
            mskipbytes = 3u;
        }
    }

    rc = brotli_bw_write_bits(bw, mskipbytes, 2u);
    if (rc != BROTLI_OK) {
        return rc;
    }
    if (mskipbytes > 0u) {
        rc = brotli_bw_write_bits(bw, val, mskipbytes * 8u);
        if (rc != BROTLI_OK) {
            return rc;
        }
    }
    rc = brotli_bw_align_byte(bw);
    if (rc != BROTLI_OK) {
        return rc;
    }
    if (meta_len > 0u) {
        return brotli_bw_write_bytes(bw, meta, meta_len);
    }
    return BROTLI_OK;
}

WASM_EXPORT LONG brotli_write_last_empty(BrotliBitWriter *bw) {
    LONG rc;
    if (bw == NULL) {
        return set_err(BROTLI_ERR_INVALID);
    }
    rc = brotli_bw_write_bits(bw, 1u, 1u); /* ISLAST = 1 */
    if (rc != BROTLI_OK) {
        return rc;
    }
    rc = brotli_bw_write_bits(bw, 1u, 1u); /* ISLASTEMPTY = 1 */
    if (rc != BROTLI_OK) {
        return rc;
    }
    return brotli_bw_align_byte(bw);
}

/* ---- High-level uncompressed multi-block wrap / unwrap ---- */

WASM_EXPORT DWORD brotli_uncompressed_bound(
    DWORD in_len,
    DWORD wbits,
    DWORD max_block_size
) {
    DWORD block_sz;
    DWORD blocks;
    DWORD header_bytes_per_block = 5u; /* worst case: 1 + 2 + 24 + 1 = 28 bits + 7 pad = 35 bits */
    if (!brotli_is_valid_wbits(wbits)) {
        return 0u;
    }
    block_sz = (max_block_size == 0u) ? BROTLI_DEFAULT_BLOCK_LEN : max_block_size;
    if (block_sz > BROTLI_MAX_BLOCK_LEN) {
        block_sz = BROTLI_MAX_BLOCK_LEN;
    }
    blocks = (in_len == 0u) ? 0u : ((in_len - 1u) / block_sz + 1u);
    /* 1 byte WBITS + per-block header + payload + 2 bytes trailing ISLASTEMPTY + pad */
    return 3u + in_len + blocks * header_bytes_per_block;
}

WASM_EXPORT LONG brotli_wrap_uncompressed(
    const BYTE *in,
    DWORD in_len,
    DWORD wbits,
    DWORD max_block_size,
    BYTE *out,
    DWORD out_cap
) {
    BrotliBitWriter bw;
    DWORD block_sz;
    DWORD offset = 0u;
    LONG rc;

    if ((in == NULL && in_len > 0u) || out == NULL) {
        return set_err(BROTLI_ERR_INVALID);
    }
    if (!brotli_is_valid_wbits(wbits)) {
        return set_err(BROTLI_ERR_BAD_WBITS);
    }

    block_sz = (max_block_size == 0u) ? BROTLI_DEFAULT_BLOCK_LEN : max_block_size;
    if (block_sz > BROTLI_MAX_BLOCK_LEN) {
        block_sz = BROTLI_MAX_BLOCK_LEN;
    }

    rc = brotli_bw_init(&bw, out, out_cap);
    if (rc != BROTLI_OK) {
        return rc;
    }
    rc = brotli_encode_wbits(wbits, &bw);
    if (rc != BROTLI_OK) {
        return rc;
    }

    while (offset < in_len) {
        DWORD rem = in_len - offset;
        DWORD chunk = (rem < block_sz) ? rem : block_sz;

        rc = brotli_write_uncompressed_meta_header(&bw, chunk);
        if (rc != BROTLI_OK) {
            return rc;
        }
        rc = brotli_bw_write_bytes(&bw, in + offset, chunk);
        if (rc != BROTLI_OK) {
            return rc;
        }
        offset += chunk;
    }

    rc = brotli_write_last_empty(&bw);
    if (rc != BROTLI_OK) {
        return rc;
    }
    return brotli_bw_finish(&bw);
}

WASM_EXPORT LONG brotli_unwrap_uncompressed(
    const BYTE *in,
    DWORD in_len,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_wbits
) {
    BrotliBitReader br;
    BrotliMetaBlockHeader hdr;
    DWORD wbits = 0u;
    DWORD out_pos = 0u;
    LONG rc;

    if (in == NULL || (out == NULL && out_cap > 0u)) {
        return set_err(BROTLI_ERR_INVALID);
    }

    rc = brotli_br_init(&br, in, in_len);
    if (rc != BROTLI_OK) {
        return rc;
    }
    rc = brotli_decode_wbits_at(&br, &wbits);
    if (rc != BROTLI_OK) {
        return rc;
    }
    if (out_wbits != NULL) {
        *out_wbits = wbits;
    }

    for (;;) {
        rc = brotli_parse_meta_header(&br, &hdr);
        if (rc != BROTLI_OK) {
            return rc;
        }
        if (hdr.is_last_empty != 0u) {
            return (LONG)out_pos;
        }
        if (hdr.is_metadata != 0u) {
            br.bit_pos = hdr.next_bit_pos;
            continue;
        }
        if (hdr.is_uncompressed == 0u) {
            return set_err(BROTLI_ERR_COMPRESSED);
        }
        if (hdr.payload_byte_len > out_cap || out_pos > out_cap - hdr.payload_byte_len) {
            return set_err(BROTLI_ERR_BUFFER_SMALL);
        }
        if (hdr.payload_byte_len > 0u) {
            raw_copy(out + out_pos, in + hdr.payload_byte_off, hdr.payload_byte_len);
            out_pos += hdr.payload_byte_len;
        }
        br.bit_pos = hdr.next_bit_pos;
    }
}

/* ---- Meta-block walker / stream inspector ---- */

WASM_EXPORT LONG brotli_walk_stream(
    const BYTE *in,
    DWORD in_len,
    BrotliStreamInfo *out_info,
    BrotliMetaBlockHeader *out_entries,
    DWORD max_entries
) {
    BrotliBitReader br;
    BrotliMetaBlockHeader hdr;
    DWORD wbits = 0u;
    LONG rc;

    if (in == NULL || out_info == NULL) {
        return set_err(BROTLI_ERR_INVALID);
    }

    raw_zero((BYTE *)out_info, (DWORD)sizeof(BrotliStreamInfo));
    out_info->first_compressed_bit = BROTLI_NO_OFFSET;

    rc = brotli_br_init(&br, in, in_len);
    if (rc != BROTLI_OK) {
        out_info->last_error = (DWORD)rc;
        return rc;
    }

    rc = brotli_decode_wbits_at(&br, &wbits);
    if (rc != BROTLI_OK) {
        out_info->last_error = (DWORD)rc;
        return rc;
    }

    out_info->wbits = wbits;
    out_info->window_size = brotli_window_size_for_wbits(wbits);
    out_info->wbits_bits = br.bit_pos;

    for (;;) {
        rc = brotli_parse_meta_header(&br, &hdr);
        if (rc != BROTLI_OK) {
            out_info->bytes_consumed = brotli_br_byte_pos(&br);
            out_info->last_error = (DWORD)rc;
            return rc;
        }

        if (out_entries != NULL && out_info->total_blocks < max_entries) {
            raw_copy(
                (BYTE *)(out_entries + out_info->total_blocks),
                (const BYTE *)&hdr,
                (DWORD)sizeof(BrotliMetaBlockHeader)
            );
        }
        out_info->total_blocks += 1u;

        if (hdr.is_last_empty != 0u) {
            out_info->has_last_empty = 1u;
            out_info->is_complete = 1u;
            out_info->bytes_consumed = brotli_br_byte_pos(&br);
            out_info->last_error = (DWORD)BROTLI_OK;
            return set_err(BROTLI_OK);
        }

        if (hdr.is_metadata != 0u) {
            out_info->metadata_blocks += 1u;
            out_info->total_metadata_bytes += hdr.mlen;
            br.bit_pos = hdr.next_bit_pos;
            continue;
        }

        if (hdr.is_uncompressed != 0u) {
            out_info->uncomp_blocks += 1u;
            out_info->total_uncomp_bytes += hdr.mlen;
            br.bit_pos = hdr.next_bit_pos;
            continue;
        }

        /* Compressed meta-block: record boundary and stop walking. */
        out_info->compressed_blocks += 1u;
        out_info->first_compressed_bit = hdr.header_bit_start;
        out_info->first_compressed_mlen = hdr.mlen;
        out_info->bytes_consumed = brotli_br_byte_pos(&br);
        out_info->last_error = (DWORD)BROTLI_OK;
        return set_err(BROTLI_OK);
    }
}

WASM_EXPORT LONG brotli_probe_stream(
    const BYTE *in,
    DWORD in_len,
    DWORD *out_wbits,
    DWORD *out_is_uncomp_only,
    DWORD *out_first_mlen
) {
    BrotliStreamInfo info;
    LONG rc = brotli_walk_stream(in, in_len, &info, NULL, 0u);
    if (rc != BROTLI_OK) {
        return rc;
    }
    if (out_wbits != NULL) {
        *out_wbits = info.wbits;
    }
    if (out_is_uncomp_only != NULL) {
        *out_is_uncomp_only = (info.is_complete != 0u && info.compressed_blocks == 0u) ? 1u : 0u;
    }
    if (out_first_mlen != NULL) {
        *out_first_mlen = info.first_compressed_mlen;
    }
    return BROTLI_OK;
}
