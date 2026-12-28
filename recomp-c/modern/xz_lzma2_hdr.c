/*
 * Standalone XZ File Format Specification 1.1.0 container codec:
 *   - Variable-Length Integer (VLI, 1..9 bytes, 7-bit LE groups) with
 *     canonical length enforcement
 *   - CRC-32 (IEEE 802.3) and CRC-64/XZ (ECMA-182 reflected)
 *   - Stream Header (12 bytes) and Stream Footer (12 bytes) encode/decode/verify
 *     plus Stream Flags comparison helper
 *   - Block Header parser with filter ID / properties decoder (LZMA2 0x21,
 *     Delta 0x03, x86/PPC/IA-64/ARM/ARM-Thumb/SPARC/ARM64/RISC-V BCJ filters)
 *   - Index Record walker (indicator 0x00, VLI pairs, 0..3 zero pad, CRC-32)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports; no __multi3 emitted.
 *   - Exported integer params use uint8_t / uint32_t (no signext i8).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- ABI and XZ File Format 1.1.0 constants ---- */

#define XZ_ABI_VERSION              0x00010000u

#define XZ_STREAM_HEADER_SIZE       12u
#define XZ_STREAM_FOOTER_SIZE       12u
#define XZ_VLI_BYTES_MAX            9u
#define XZ_VLI_HI_MAX               0x7FFFFFFFu

#define XZ_INDEX_INDICATOR          0x00u

/* Check types (Stream Flags byte 1 low nibble) */
#define XZ_CHECK_NONE               0x0u
#define XZ_CHECK_CRC32              0x1u
#define XZ_CHECK_CRC64              0x4u
#define XZ_CHECK_SHA256             0xAu

/* Block Flags bits */
#define XZ_BLOCK_FLAG_NUM_FILTERS   0x03u
#define XZ_BLOCK_FLAG_RESERVED      0x3Cu
#define XZ_BLOCK_FLAG_HAS_COMP      0x40u
#define XZ_BLOCK_FLAG_HAS_UNCOMP    0x80u

#define XZ_BLOCK_FILTERS_MAX        4u
#define XZ_BLOCK_HEADER_MIN         8u
#define XZ_BLOCK_HEADER_MAX         1024u

/* Filter IDs (XZ File Format Spec 1.1.0) */
#define XZ_FILTER_DELTA             0x03u
#define XZ_FILTER_X86               0x04u
#define XZ_FILTER_POWERPC           0x05u
#define XZ_FILTER_IA64              0x06u
#define XZ_FILTER_ARM               0x07u
#define XZ_FILTER_ARMTHUMB          0x08u
#define XZ_FILTER_SPARC             0x09u
#define XZ_FILTER_ARM64             0x0Au
#define XZ_FILTER_RISCV             0x0Bu
#define XZ_FILTER_LZMA2             0x21u

/* Decoded filter kinds */
#define XZ_FKIND_UNKNOWN            0u
#define XZ_FKIND_LZMA2              1u
#define XZ_FKIND_DELTA              2u
#define XZ_FKIND_BCJ                3u

/* Status / error codes */
#define XZ_OK                       0
#define XZ_ERR_INVALID             -1
#define XZ_ERR_TRUNCATED           -2
#define XZ_ERR_BAD_MAGIC           -3
#define XZ_ERR_BAD_FLAGS           -4
#define XZ_ERR_BAD_CRC             -5
#define XZ_ERR_BAD_SIZE            -6
#define XZ_ERR_NONCANONICAL        -7
#define XZ_ERR_OVERFLOW            -8
#define XZ_ERR_IS_INDEX            -9
#define XZ_ERR_RESERVED            -10
#define XZ_ERR_BAD_PADDING         -11
#define XZ_ERR_BAD_FILTER          -12
#define XZ_ERR_BAD_PROPS           -13
#define XZ_ERR_BUFFER_SMALL        -14

/* ---- Static state (avoids large stack frames and libc imports) ---- */

#define XZ_SCRATCH_SIZE             65536u
#define XZ_INDEX_RECORDS_MAX        256u

static uint8_t  s_scratch[XZ_SCRATCH_SIZE];
static uint32_t s_crc32_tab[256];
static uint32_t s_crc64_hi_tab[256];
static uint32_t s_crc64_lo_tab[256];
static uint32_t s_crc32_ready = 0u;
static uint32_t s_crc64_ready = 0u;

/* Structured parse result buffers (all uint32_t fields for clean wasm32 ABI) */
typedef struct XzFilterInfo {
    uint32_t id_lo;
    uint32_t id_hi;
    uint32_t kind;
    uint32_t props_offset;
    uint32_t props_size;
    uint32_t param;          /* LZMA2 dict_size, Delta distance, BCJ start_offset */
} XzFilterInfo;

typedef struct XzBlockHeaderInfo {
    uint32_t header_size;
    uint32_t num_filters;
    uint32_t has_comp_size;
    uint32_t has_uncomp_size;
    uint32_t comp_size_lo;
    uint32_t comp_size_hi;
    uint32_t uncomp_size_lo;
    uint32_t uncomp_size_hi;
    uint32_t crc32_stored;
    uint32_t crc32_calc;
    uint32_t padding_bytes;
    XzFilterInfo filters[XZ_BLOCK_FILTERS_MAX];
} XzBlockHeaderInfo;

typedef struct XzIndexRecord {
    uint32_t unpadded_lo;
    uint32_t unpadded_hi;
    uint32_t uncomp_lo;
    uint32_t uncomp_hi;
} XzIndexRecord;

typedef struct XzIndexInfo {
    uint32_t index_size;
    uint32_t num_records_lo;
    uint32_t num_records_hi;
    uint32_t records_stored;
    uint32_t padding_bytes;
    uint32_t total_unpadded_lo;
    uint32_t total_unpadded_hi;
    uint32_t total_uncomp_lo;
    uint32_t total_uncomp_hi;
    uint32_t crc32_stored;
    uint32_t crc32_calc;
} XzIndexInfo;

static XzBlockHeaderInfo s_block_hdr;
static XzIndexInfo       s_index_info;
static XzIndexRecord     s_index_records[XZ_INDEX_RECORDS_MAX];

/* ---- Internal freestanding byte helpers ---- */

INTERNAL void xz_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL uint32_t xz_read_le32(const uint8_t *p) {
    return ((uint32_t)p[0])
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

INTERNAL void xz_write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

INTERNAL int xz_add64(uint32_t *sum_lo, uint32_t *sum_hi, uint32_t add_lo, uint32_t add_hi) {
    uint32_t lo = *sum_lo + add_lo;
    uint32_t carry = (lo < *sum_lo) ? 1u : 0u;
    uint32_t hi = *sum_hi + add_hi + carry;
    if (hi < *sum_hi || (carry != 0u && hi == *sum_hi)) {
        return XZ_ERR_OVERFLOW;
    }
    *sum_lo = lo;
    *sum_hi = hi;
    return XZ_OK;
}

/* ---- CRC-32 (IEEE 802.3, reflected poly 0xEDB88320) ---- */

INTERNAL void xz_crc32_build_table(void) {
    uint32_t i;
    uint32_t k;
    if (s_crc32_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        uint32_t c = i;
        for (k = 0u; k < 8u; k++) {
            if ((c & 1u) != 0u) {
                c = (c >> 1) ^ 0xEDB88320u;
            } else {
                c >>= 1;
            }
        }
        s_crc32_tab[i] = c;
    }
    s_crc32_ready = 1u;
}

WASM_EXPORT uint32_t xz_crc32_init(void) {
    xz_crc32_build_table();
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t xz_crc32_update(uint32_t state, const uint8_t *data, uint32_t len) {
    uint32_t i;
    xz_crc32_build_table();
    if (data == NULL || len == 0u) {
        return state;
    }
    for (i = 0u; i < len; i++) {
        state = s_crc32_tab[(state ^ (uint32_t)data[i]) & 0xFFu] ^ (state >> 8);
    }
    return state;
}

WASM_EXPORT uint32_t xz_crc32_final(uint32_t state) {
    return state ^ 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t xz_crc32(const uint8_t *data, uint32_t len) {
    uint32_t st = xz_crc32_init();
    st = xz_crc32_update(st, data, len);
    return xz_crc32_final(st);
}

/* ---- CRC-64/XZ (ECMA-182 reflected poly 0xC96C5795D7870F42) ---- */

INTERNAL void xz_crc64_build_table(void) {
    uint32_t i;
    uint32_t k;
    if (s_crc64_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        uint32_t hi = 0u;
        uint32_t lo = i;
        for (k = 0u; k < 8u; k++) {
            uint32_t lsb = lo & 1u;
            lo = (lo >> 1) | ((hi & 1u) << 31);
            hi >>= 1;
            if (lsb != 0u) {
                hi ^= 0xC96C5795u;
                lo ^= 0xD7870F42u;
            }
        }
        s_crc64_hi_tab[i] = hi;
        s_crc64_lo_tab[i] = lo;
    }
    s_crc64_ready = 1u;
}

WASM_EXPORT void xz_crc64_init(uint32_t *out_lo, uint32_t *out_hi) {
    xz_crc64_build_table();
    if (out_lo != NULL) {
        *out_lo = 0xFFFFFFFFu;
    }
    if (out_hi != NULL) {
        *out_hi = 0xFFFFFFFFu;
    }
}

WASM_EXPORT void xz_crc64_update(uint32_t *state_lo, uint32_t *state_hi, const uint8_t *data, uint32_t len) {
    uint32_t lo;
    uint32_t hi;
    uint32_t i;
    xz_crc64_build_table();
    if (state_lo == NULL || state_hi == NULL || data == NULL || len == 0u) {
        return;
    }
    lo = *state_lo;
    hi = *state_hi;
    for (i = 0u; i < len; i++) {
        uint32_t idx = (lo ^ (uint32_t)data[i]) & 0xFFu;
        uint32_t next_lo = (lo >> 8) | ((hi & 0xFFu) << 24);
        uint32_t next_hi = hi >> 8;
        lo = next_lo ^ s_crc64_lo_tab[idx];
        hi = next_hi ^ s_crc64_hi_tab[idx];
    }
    *state_lo = lo;
    *state_hi = hi;
}

WASM_EXPORT void xz_crc64_final(uint32_t *state_lo, uint32_t *state_hi) {
    if (state_lo != NULL) {
        *state_lo ^= 0xFFFFFFFFu;
    }
    if (state_hi != NULL) {
        *state_hi ^= 0xFFFFFFFFu;
    }
}

WASM_EXPORT void xz_crc64(const uint8_t *data, uint32_t len, uint32_t *out_lo, uint32_t *out_hi) {
    uint32_t lo = 0xFFFFFFFFu;
    uint32_t hi = 0xFFFFFFFFu;
    xz_crc64_update(&lo, &hi, data, len);
    xz_crc64_final(&lo, &hi);
    if (out_lo != NULL) {
        *out_lo = lo;
    }
    if (out_hi != NULL) {
        *out_hi = hi;
    }
}

/* ---- Variable-Length Integer (VLI, 1..9 bytes, 7-bit LE groups) ---- */

WASM_EXPORT uint32_t xz_vli_size(uint32_t val_lo, uint32_t val_hi) {
    uint32_t lo = val_lo;
    uint32_t hi = val_hi;
    uint32_t n = 1u;
    if (hi > XZ_VLI_HI_MAX) {
        return 0u;
    }
    while (hi != 0u || lo >= 0x80u) {
        lo = (lo >> 7) | ((hi & 0x7Fu) << 25);
        hi >>= 7;
        n++;
        if (n > XZ_VLI_BYTES_MAX) {
            return 0u;
        }
    }
    return n;
}

WASM_EXPORT int xz_vli_encode(uint32_t val_lo, uint32_t val_hi, uint8_t *out, uint32_t cap, uint32_t *out_len) {
    uint32_t lo = val_lo;
    uint32_t hi = val_hi;
    uint32_t i = 0u;
    if (out == NULL || cap == 0u) {
        return XZ_ERR_BUFFER_SMALL;
    }
    if (hi > XZ_VLI_HI_MAX) {
        return XZ_ERR_OVERFLOW;
    }
    while (hi != 0u || lo >= 0x80u) {
        if (i >= cap) {
            return XZ_ERR_BUFFER_SMALL;
        }
        out[i++] = (uint8_t)((lo & 0x7Fu) | 0x80u);
        lo = (lo >> 7) | ((hi & 0x7Fu) << 25);
        hi >>= 7;
        if (i >= XZ_VLI_BYTES_MAX) {
            return XZ_ERR_OVERFLOW;
        }
    }
    if (i >= cap) {
        return XZ_ERR_BUFFER_SMALL;
    }
    out[i++] = (uint8_t)(lo & 0x7Fu);
    if (out_len != NULL) {
        *out_len = i;
    }
    return XZ_OK;
}

WASM_EXPORT int xz_vli_decode(const uint8_t *data, uint32_t len, uint32_t *out_lo, uint32_t *out_hi, uint32_t *out_consumed) {
    uint32_t lo = 0u;
    uint32_t hi = 0u;
    uint32_t i;
    uint32_t shift = 0u;
    if (data == NULL || len == 0u) {
        return XZ_ERR_TRUNCATED;
    }
    for (i = 0u; i < XZ_VLI_BYTES_MAX; i++) {
        uint8_t b;
        uint32_t payload;
        if (i >= len) {
            return XZ_ERR_TRUNCATED;
        }
        b = data[i];
        payload = (uint32_t)(b & 0x7Fu);
        if (i > 0u && b == 0x00u) {
            /* Non-canonical trailing zero continuation byte */
            return XZ_ERR_NONCANONICAL;
        }
        if (shift < 32u) {
            lo |= payload << shift;
            if (shift > 25u) {
                hi |= payload >> (32u - shift);
            }
        } else {
            hi |= payload << (shift - 32u);
        }
        if ((b & 0x80u) == 0u) {
            if (out_lo != NULL) {
                *out_lo = lo;
            }
            if (out_hi != NULL) {
                *out_hi = hi;
            }
            if (out_consumed != NULL) {
                *out_consumed = i + 1u;
            }
            return XZ_OK;
        }
        shift += 7u;
    }
    /* 9th byte still had continuation bit set */
    return XZ_ERR_OVERFLOW;
}

/* ---- Stream Flags, Header, and Footer (12 bytes each) ---- */

WASM_EXPORT uint32_t xz_check_size(uint32_t check_type) {
    switch (check_type) {
        case XZ_CHECK_NONE:   return 0u;
        case XZ_CHECK_CRC32:  return 4u;
        case XZ_CHECK_CRC64:  return 8u;
        case XZ_CHECK_SHA256: return 32u;
        default:              return 0xFFFFFFFFu;
    }
}

INTERNAL int xz_validate_stream_flags(uint8_t f0, uint8_t f1) {
    if (f0 != 0x00u || (f1 & 0xF0u) != 0x00u) {
        return XZ_ERR_BAD_FLAGS;
    }
    return XZ_OK;
}

WASM_EXPORT int xz_stream_header_encode(uint32_t check_type, uint8_t *out, uint32_t cap) {
    uint32_t crc;
    if (out == NULL || cap < XZ_STREAM_HEADER_SIZE) {
        return XZ_ERR_BUFFER_SMALL;
    }
    if (check_type > 0x0Fu) {
        return XZ_ERR_BAD_FLAGS;
    }
    out[0] = 0xFDu;
    out[1] = 0x37u;
    out[2] = 0x7Au;
    out[3] = 0x58u;
    out[4] = 0x5Au;
    out[5] = 0x00u;
    out[6] = 0x00u;
    out[7] = (uint8_t)(check_type & 0x0Fu);
    crc = xz_crc32(out + 6, 2u);
    xz_write_le32(out + 8, crc);
    return XZ_OK;
}

WASM_EXPORT int xz_stream_header_decode(const uint8_t *data, uint32_t len, uint32_t *out_check_type) {
    uint32_t crc_stored;
    uint32_t crc_calc;
    if (data == NULL || len < XZ_STREAM_HEADER_SIZE) {
        return XZ_ERR_TRUNCATED;
    }
    if (data[0] != 0xFDu || data[1] != 0x37u || data[2] != 0x7Au ||
        data[3] != 0x58u || data[4] != 0x5Au || data[5] != 0x00u) {
        return XZ_ERR_BAD_MAGIC;
    }
    if (xz_validate_stream_flags(data[6], data[7]) != XZ_OK) {
        return XZ_ERR_BAD_FLAGS;
    }
    crc_stored = xz_read_le32(data + 8);
    crc_calc = xz_crc32(data + 6, 2u);
    if (crc_stored != crc_calc) {
        return XZ_ERR_BAD_CRC;
    }
    if (out_check_type != NULL) {
        *out_check_type = (uint32_t)(data[7] & 0x0Fu);
    }
    return XZ_OK;
}

WASM_EXPORT int xz_stream_footer_encode(uint32_t backward_size, uint32_t check_type, uint8_t *out, uint32_t cap) {
    uint32_t stored_bs;
    uint32_t crc;
    if (out == NULL || cap < XZ_STREAM_FOOTER_SIZE) {
        return XZ_ERR_BUFFER_SMALL;
    }
    if (backward_size < 4u || (backward_size & 3u) != 0u) {
        return XZ_ERR_BAD_SIZE;
    }
    if (check_type > 0x0Fu) {
        return XZ_ERR_BAD_FLAGS;
    }
    stored_bs = (backward_size >> 2) - 1u;
    xz_write_le32(out + 4, stored_bs);
    out[8] = 0x00u;
    out[9] = (uint8_t)(check_type & 0x0Fu);
    crc = xz_crc32(out + 4, 6u);
    xz_write_le32(out + 0, crc);
    out[10] = 0x59u; /* 'Y' */
    out[11] = 0x5Au; /* 'Z' */
    return XZ_OK;
}

WASM_EXPORT int xz_stream_footer_decode(const uint8_t *data, uint32_t len, uint32_t *out_backward_size, uint32_t *out_check_type) {
    uint32_t crc_stored;
    uint32_t crc_calc;
    uint32_t raw_bs;
    if (data == NULL || len < XZ_STREAM_FOOTER_SIZE) {
        return XZ_ERR_TRUNCATED;
    }
    if (data[10] != 0x59u || data[11] != 0x5Au) {
        return XZ_ERR_BAD_MAGIC;
    }
    if (xz_validate_stream_flags(data[8], data[9]) != XZ_OK) {
        return XZ_ERR_BAD_FLAGS;
    }
    crc_stored = xz_read_le32(data + 0);
    crc_calc = xz_crc32(data + 4, 6u);
    if (crc_stored != crc_calc) {
        return XZ_ERR_BAD_CRC;
    }
    raw_bs = xz_read_le32(data + 4);
    if (raw_bs >= 0x40000000u) {
        return XZ_ERR_OVERFLOW;
    }
    if (out_backward_size != NULL) {
        *out_backward_size = (raw_bs + 1u) << 2;
    }
    if (out_check_type != NULL) {
        *out_check_type = (uint32_t)(data[9] & 0x0Fu);
    }
    return XZ_OK;
}

WASM_EXPORT uint32_t xz_stream_flags_match(const uint8_t *hdr12, const uint8_t *ftr12) {
    if (hdr12 == NULL || ftr12 == NULL) {
        return 0u;
    }
    return (hdr12[6] == ftr12[8] && hdr12[7] == ftr12[9]) ? 1u : 0u;
}

/* ---- Filter properties decoder ---- */

INTERNAL int xz_decode_filter_props(
    uint32_t id_lo,
    uint32_t id_hi,
    const uint8_t *props,
    uint32_t props_size,
    uint32_t *out_kind,
    uint32_t *out_param
) {
    uint32_t kind = XZ_FKIND_UNKNOWN;
    uint32_t param = 0u;

    if (id_hi != 0u) {
        *out_kind = XZ_FKIND_UNKNOWN;
        *out_param = 0u;
        return XZ_OK;
    }

    switch (id_lo) {
        case XZ_FILTER_LZMA2:
            if (props_size != 1u || props == NULL) {
                return XZ_ERR_BAD_PROPS;
            }
            if (props[0] > 40u) {
                return XZ_ERR_BAD_PROPS;
            }
            kind = XZ_FKIND_LZMA2;
            if (props[0] == 40u) {
                param = 0xFFFFFFFFu;
            } else {
                uint32_t p = (uint32_t)props[0];
                param = (2u | (p & 1u)) << ((p >> 1) + 11u);
            }
            break;

        case XZ_FILTER_DELTA:
            if (props_size != 1u || props == NULL) {
                return XZ_ERR_BAD_PROPS;
            }
            kind = XZ_FKIND_DELTA;
            param = (uint32_t)props[0] + 1u; /* distance 1..256 */
            break;

        case XZ_FILTER_X86:
        case XZ_FILTER_POWERPC:
        case XZ_FILTER_IA64:
        case XZ_FILTER_ARM:
        case XZ_FILTER_ARMTHUMB:
        case XZ_FILTER_SPARC:
        case XZ_FILTER_ARM64:
        case XZ_FILTER_RISCV:
            kind = XZ_FKIND_BCJ;
            if (props_size == 0u) {
                param = 0u;
            } else if (props_size == 4u && props != NULL) {
                param = xz_read_le32(props);
            } else {
                return XZ_ERR_BAD_PROPS;
            }
            break;

        default:
            kind = XZ_FKIND_UNKNOWN;
            param = 0u;
            break;
    }

    *out_kind = kind;
    *out_param = param;
    return XZ_OK;
}

WASM_EXPORT int xz_filter_decode_props(
    uint32_t id_lo,
    uint32_t id_hi,
    const uint8_t *props,
    uint32_t props_size,
    uint32_t *out_kind,
    uint32_t *out_param
) {
    uint32_t k = 0u;
    uint32_t p = 0u;
    int rc = xz_decode_filter_props(id_lo, id_hi, props, props_size, &k, &p);
    if (rc == XZ_OK) {
        if (out_kind != NULL) {
            *out_kind = k;
        }
        if (out_param != NULL) {
            *out_param = p;
        }
    }
    return rc;
}

/* ---- XZ Block Header parser ---- */

WASM_EXPORT uint32_t xz_block_header_size_from_byte(uint8_t encoded_size) {
    if (encoded_size == 0u) {
        return 0u; /* Indicator for Index, not Block Header */
    }
    return ((uint32_t)encoded_size + 1u) << 2;
}

WASM_EXPORT int xz_block_header_parse(const uint8_t *data, uint32_t len) {
    uint32_t hdr_size;
    uint32_t payload_end;
    uint32_t crc_stored;
    uint32_t crc_calc;
    uint32_t pos;
    uint8_t  flags;
    uint32_t num_filters;
    uint32_t i;
    int rc;

    xz_zero_bytes((uint8_t *)&s_block_hdr, (uint32_t)sizeof(s_block_hdr));

    if (data == NULL || len == 0u) {
        return XZ_ERR_TRUNCATED;
    }
    if (data[0] == XZ_INDEX_INDICATOR) {
        return XZ_ERR_IS_INDEX;
    }

    hdr_size = xz_block_header_size_from_byte(data[0]);
    if (hdr_size < XZ_BLOCK_HEADER_MIN || hdr_size > XZ_BLOCK_HEADER_MAX) {
        return XZ_ERR_BAD_SIZE;
    }
    if (len < hdr_size) {
        return XZ_ERR_TRUNCATED;
    }

    payload_end = hdr_size - 4u;
    crc_stored = xz_read_le32(data + payload_end);
    crc_calc = xz_crc32(data, payload_end);
    s_block_hdr.header_size = hdr_size;
    s_block_hdr.crc32_stored = crc_stored;
    s_block_hdr.crc32_calc = crc_calc;
    if (crc_stored != crc_calc) {
        return XZ_ERR_BAD_CRC;
    }

    flags = data[1];
    if ((flags & XZ_BLOCK_FLAG_RESERVED) != 0u) {
        return XZ_ERR_RESERVED;
    }
    num_filters = (uint32_t)(flags & XZ_BLOCK_FLAG_NUM_FILTERS) + 1u;
    s_block_hdr.num_filters = num_filters;
    s_block_hdr.has_comp_size = ((flags & XZ_BLOCK_FLAG_HAS_COMP) != 0u) ? 1u : 0u;
    s_block_hdr.has_uncomp_size = ((flags & XZ_BLOCK_FLAG_HAS_UNCOMP) != 0u) ? 1u : 0u;
    pos = 2u;

    if (s_block_hdr.has_comp_size != 0u) {
        uint32_t used = 0u;
        rc = xz_vli_decode(data + pos, payload_end - pos, &s_block_hdr.comp_size_lo, &s_block_hdr.comp_size_hi, &used);
        if (rc != XZ_OK) {
            return rc;
        }
        if (s_block_hdr.comp_size_lo == 0u && s_block_hdr.comp_size_hi == 0u) {
            return XZ_ERR_BAD_SIZE;
        }
        pos += used;
    }

    if (s_block_hdr.has_uncomp_size != 0u) {
        uint32_t used = 0u;
        rc = xz_vli_decode(data + pos, payload_end - pos, &s_block_hdr.uncomp_size_lo, &s_block_hdr.uncomp_size_hi, &used);
        if (rc != XZ_OK) {
            return rc;
        }
        pos += used;
    }

    for (i = 0u; i < num_filters; i++) {
        uint32_t used = 0u;
        uint32_t props_lo = 0u;
        uint32_t props_hi = 0u;
        XzFilterInfo *fi = &s_block_hdr.filters[i];

        rc = xz_vli_decode(data + pos, payload_end - pos, &fi->id_lo, &fi->id_hi, &used);
        if (rc != XZ_OK) {
            return rc;
        }
        pos += used;

        used = 0u;
        rc = xz_vli_decode(data + pos, payload_end - pos, &props_lo, &props_hi, &used);
        if (rc != XZ_OK) {
            return rc;
        }
        pos += used;

        if (props_hi != 0u || props_lo > (payload_end - pos)) {
            return XZ_ERR_TRUNCATED;
        }
        fi->props_offset = pos;
        fi->props_size = props_lo;

        rc = xz_decode_filter_props(fi->id_lo, fi->id_hi, data + pos, props_lo, &fi->kind, &fi->param);
        if (rc != XZ_OK) {
            return rc;
        }
        pos += props_lo;
    }

    s_block_hdr.padding_bytes = payload_end - pos;
    while (pos < payload_end) {
        if (data[pos] != 0x00u) {
            return XZ_ERR_BAD_PADDING;
        }
        pos++;
    }

    return XZ_OK;
}

WASM_EXPORT uint32_t xz_block_header_info_ptr(void) {
    return (uint32_t)(uintptr_t)&s_block_hdr;
}

/* ---- XZ Index Record walker ---- */

WASM_EXPORT int xz_index_walk(const uint8_t *data, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t used = 0u;
    uint32_t num_lo = 0u;
    uint32_t num_hi = 0u;
    uint32_t i;
    uint32_t pad = 0u;
    uint32_t crc_stored;
    uint32_t crc_calc;
    int rc;

    xz_zero_bytes((uint8_t *)&s_index_info, (uint32_t)sizeof(s_index_info));

    if (data == NULL || len < 8u) {
        return XZ_ERR_TRUNCATED;
    }
    if (data[0] != XZ_INDEX_INDICATOR) {
        return XZ_ERR_BAD_MAGIC;
    }
    pos = 1u;

    rc = xz_vli_decode(data + pos, len - pos, &num_lo, &num_hi, &used);
    if (rc != XZ_OK) {
        return rc;
    }
    pos += used;
    s_index_info.num_records_lo = num_lo;
    s_index_info.num_records_hi = num_hi;

    /* Guard against absurd record counts that cannot fit in the buffer */
    if (num_hi != 0u || num_lo > ((len - pos) >> 1)) {
        return XZ_ERR_TRUNCATED;
    }

    for (i = 0u; i < num_lo; i++) {
        uint32_t unp_lo = 0u;
        uint32_t unp_hi = 0u;
        uint32_t unc_lo = 0u;
        uint32_t unc_hi = 0u;

        used = 0u;
        rc = xz_vli_decode(data + pos, len - pos, &unp_lo, &unp_hi, &used);
        if (rc != XZ_OK) {
            return rc;
        }
        if (unp_lo == 0u && unp_hi == 0u) {
            return XZ_ERR_BAD_SIZE;
        }
        pos += used;

        used = 0u;
        rc = xz_vli_decode(data + pos, len - pos, &unc_lo, &unc_hi, &used);
        if (rc != XZ_OK) {
            return rc;
        }
        pos += used;

        rc = xz_add64(&s_index_info.total_unpadded_lo, &s_index_info.total_unpadded_hi, unp_lo, unp_hi);
        if (rc != XZ_OK) {
            return rc;
        }
        rc = xz_add64(&s_index_info.total_uncomp_lo, &s_index_info.total_uncomp_hi, unc_lo, unc_hi);
        if (rc != XZ_OK) {
            return rc;
        }

        if (i < XZ_INDEX_RECORDS_MAX) {
            s_index_records[i].unpadded_lo = unp_lo;
            s_index_records[i].unpadded_hi = unp_hi;
            s_index_records[i].uncomp_lo = unc_lo;
            s_index_records[i].uncomp_hi = unc_hi;
            s_index_info.records_stored = i + 1u;
        }
    }

    /* 0..3 zero pad bytes to 4-byte boundary before CRC-32 */
    while ((pos & 3u) != 0u) {
        if (pos >= len) {
            return XZ_ERR_TRUNCATED;
        }
        if (data[pos] != 0x00u) {
            return XZ_ERR_BAD_PADDING;
        }
        pos++;
        pad++;
    }

    if (len - pos < 4u) {
        return XZ_ERR_TRUNCATED;
    }
    crc_stored = xz_read_le32(data + pos);
    crc_calc = xz_crc32(data, pos);
    s_index_info.padding_bytes = pad;
    s_index_info.crc32_stored = crc_stored;
    s_index_info.crc32_calc = crc_calc;
    s_index_info.index_size = pos + 4u;

    if (crc_stored != crc_calc) {
        return XZ_ERR_BAD_CRC;
    }
    return XZ_OK;
}

WASM_EXPORT uint32_t xz_index_info_ptr(void) {
    return (uint32_t)(uintptr_t)&s_index_info;
}

WASM_EXPORT uint32_t xz_index_records_ptr(void) {
    return (uint32_t)(uintptr_t)&s_index_records[0];
}

/* ---- Module metadata and scratch buffer ---- */

WASM_EXPORT uint32_t xz_abi_version(void) {
    return XZ_ABI_VERSION;
}

WASM_EXPORT uint32_t xz_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&s_scratch[0];
}

WASM_EXPORT uint32_t xz_get_scratch_size(void) {
    return XZ_SCRATCH_SIZE;
}
