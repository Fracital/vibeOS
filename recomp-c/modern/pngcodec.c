/*
 * Modern PNG chunk and scanline filter codec core for standalone wasm32.
 *
 * Specifications:
 *   - ISO/IEC 15948:2004 / W3C PNG 1.2 Specification
 *     - Section 5.2: PNG signature (8 bytes)
 *     - Section 5.3: Chunk layout (length, type, data, CRC)
 *     - Section 5.4: Chunk naming conventions (ancillary/private/reserved/copy)
 *     - Section 5.5 & Annex D: IEEE 802.3 CRC-32 (polynomial 0xEDB88320)
 *     - Section 8.2 & Annex B: Adam7 interlace pass geometry
 *     - Section 9.2: Filter types 0..4 (None, Sub, Up, Average, Paeth)
 *     - Section 11.2.2: IHDR image header fields and legal combinations
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings, static pools.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 * Plain ASCII only.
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

/* ---- Status / error codes ---- */

#define PNG_OK                 0
#define PNG_ERR_INVALID       -1
#define PNG_ERR_BUFFER_SMALL  -2
#define PNG_ERR_BAD_SIG       -3
#define PNG_ERR_TRUNCATED     -4
#define PNG_ERR_BAD_CRC       -5
#define PNG_ERR_BAD_TYPE      -6
#define PNG_ERR_BAD_LENGTH    -7
#define PNG_ERR_BAD_IHDR      -8
#define PNG_ERR_BAD_FILTER    -9
#define PNG_ERR_BAD_PASS      -10
#define PNG_ERR_NOT_FOUND     -11
#define PNG_ERR_OVERFLOW      -12
#define PNG_ERR_ORDER         -13
#define PNG_ERR_POOL_FULL     -14

/* ---- PNG constants ---- */

#define PNG_SIGNATURE_LEN     8u
#define PNG_CHUNK_HEADER_LEN  8u
#define PNG_CHUNK_CRC_LEN     4u
#define PNG_CHUNK_OVERHEAD    12u
#define PNG_IHDR_LEN          13u
#define PNG_MAX_DIM           0x7FFFFFFFu
#define PNG_MAX_CHUNK_LEN     0x7FFFFFFFu
#define PNG_MAX_CHUNKS        128u
#define PNG_SCRATCH_CAP       65536u
#define PNG_FILTER_ADAPTIVE   255u

/* Well-known chunk FourCCs (big-endian uint32) */
#define PNG_CHUNK_IHDR        0x49484452u
#define PNG_CHUNK_PLTE        0x504C5445u
#define PNG_CHUNK_IDAT        0x49444154u
#define PNG_CHUNK_IEND        0x49454E44u

/* Filter types (ISO/IEC 15948 Section 9.2) */
#define PNG_FILTER_NONE       0u
#define PNG_FILTER_SUB        1u
#define PNG_FILTER_UP         2u
#define PNG_FILTER_AVERAGE    3u
#define PNG_FILTER_PAETH      4u

/* ---- Data structures ---- */

typedef struct {
    DWORD offset;
    DWORD data_offset;
    DWORD length;
    DWORD type_be;
    DWORD crc_stored;
    DWORD crc_calc;
    BYTE  crc_ok;
} PngChunkEntry;

typedef struct {
    DWORD width;
    DWORD height;
    BYTE  bit_depth;
    BYTE  color_type;
    BYTE  compression;
    BYTE  filter;
    BYTE  interlace;
    BYTE  valid;
} PngIhdr;

/* ---- Static pools (zero heap, zero imports) ---- */

static const BYTE g_png_sig[PNG_SIGNATURE_LEN] = {
    0x89u, 0x50u, 0x4Eu, 0x47u, 0x0Du, 0x0Au, 0x1Au, 0x0Au
};

static const BYTE g_adam7_x0[7] = { 0u, 4u, 0u, 2u, 0u, 1u, 0u };
static const BYTE g_adam7_y0[7] = { 0u, 0u, 4u, 0u, 2u, 0u, 1u };
static const BYTE g_adam7_dx[7] = { 8u, 8u, 4u, 4u, 2u, 2u, 1u };
static const BYTE g_adam7_dy[7] = { 8u, 8u, 8u, 4u, 4u, 2u, 2u };

static DWORD g_crc_table[256];
static BYTE  g_crc_ready = 0u;

static PngChunkEntry g_chunks[PNG_MAX_CHUNKS];
static DWORD         g_chunk_count = 0u;

static PngIhdr g_ihdr;

static BYTE g_scratch_a[PNG_SCRATCH_CAP];
static BYTE g_scratch_b[PNG_SCRATCH_CAP];
static BYTE g_scratch_c[PNG_SCRATCH_CAP];

/* ---- Internal helpers ---- */

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL int is_ascii_letter(BYTE c) {
    return ((c >= 0x41u && c <= 0x5Au) || (c >= 0x61u && c <= 0x7Au));
}

INTERNAL void copy_bytes(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; ++i) {
        dst[i] = src[i];
    }
}

INTERNAL void zero_bytes(BYTE *dst, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; ++i) {
        dst[i] = 0u;
    }
}

INTERNAL LONG abs_i32(LONG x) {
    return (x < 0) ? -x : x;
}

INTERNAL BYTE paeth_calc(BYTE a, BYTE b, BYTE c) {
    LONG ia = (LONG)a;
    LONG ib = (LONG)b;
    LONG ic = (LONG)c;
    LONG p  = ia + ib - ic;
    LONG pa = abs_i32(p - ia);
    LONG pb = abs_i32(p - ib);
    LONG pc = abs_i32(p - ic);
    if (pa <= pb && pa <= pc) {
        return a;
    }
    if (pb <= pc) {
        return b;
    }
    return c;
}

INTERNAL void ensure_crc_table(void) {
    DWORD n;
    DWORD k;
    DWORD c;
    if (g_crc_ready) {
        return;
    }
    for (n = 0u; n < 256u; ++n) {
        c = n;
        for (k = 0u; k < 8u; ++k) {
            if (c & 1u) {
                c = 0xEDB88320u ^ (c >> 1);
            } else {
                c >>= 1;
            }
        }
        g_crc_table[n] = c;
    }
    g_crc_ready = 1u;
}

INTERNAL DWORD crc32_step(DWORD crc, const BYTE *buf, DWORD len) {
    DWORD i;
    ensure_crc_table();
    for (i = 0u; i < len; ++i) {
        crc = g_crc_table[(crc ^ (DWORD)buf[i]) & 0xFFu] ^ (crc >> 8);
    }
    return crc;
}

INTERNAL int ihdr_fields_valid(DWORD width, DWORD height,
                               BYTE bit_depth, BYTE color_type,
                               BYTE compression, BYTE filter, BYTE interlace) {
    if (width == 0u || width > PNG_MAX_DIM) {
        return 0;
    }
    if (height == 0u || height > PNG_MAX_DIM) {
        return 0;
    }
    if (compression != 0u || filter != 0u || interlace > 1u) {
        return 0;
    }
    switch (color_type) {
    case 0u:
        return (bit_depth == 1u || bit_depth == 2u || bit_depth == 4u ||
                bit_depth == 8u || bit_depth == 16u);
    case 2u:
    case 4u:
    case 6u:
        return (bit_depth == 8u || bit_depth == 16u);
    case 3u:
        return (bit_depth == 1u || bit_depth == 2u || bit_depth == 4u ||
                bit_depth == 8u);
    default:
        return 0;
    }
}

INTERNAL DWORD color_type_channels(BYTE color_type) {
    switch (color_type) {
    case 0u: return 1u;
    case 2u: return 3u;
    case 3u: return 1u;
    case 4u: return 2u;
    case 6u: return 4u;
    default: return 0u;
    }
}

INTERNAL DWORD calc_rowbytes(DWORD width, BYTE bit_depth, BYTE color_type) {
    DWORD ch = color_type_channels(color_type);
    DWORD bpp;
    uint64_t total_bits;
    uint64_t bytes;
    if (width == 0u || ch == 0u) {
        return 0u;
    }
    if (bit_depth != 1u && bit_depth != 2u && bit_depth != 4u &&
        bit_depth != 8u && bit_depth != 16u) {
        return 0u;
    }
    bpp = ch * (DWORD)bit_depth;
    total_bits = (uint64_t)width * (uint64_t)bpp;
    bytes = (total_bits + 7u) / 8u;
    if (bytes > 0xFFFFFFFFu) {
        return 0u;
    }
    return (DWORD)bytes;
}

INTERNAL DWORD abs_sum_signed(const BYTE *buf, DWORD len) {
    DWORD i;
    DWORD sum = 0u;
    for (i = 0u; i < len; ++i) {
        BYTE b = buf[i];
        DWORD mag = (b < 128u) ? (DWORD)b : (DWORD)(256u - (DWORD)b);
        sum += mag;
    }
    return sum;
}

/* ---- Core info / scratch buffer exports ---- */

WASM_EXPORT DWORD png_version(void) {
    return 0x00010200u; /* PNG 1.2 */
}

WASM_EXPORT void png_reset(void) {
    DWORD i;
    g_chunk_count = 0u;
    for (i = 0u; i < PNG_MAX_CHUNKS; ++i) {
        g_chunks[i].offset      = 0u;
        g_chunks[i].data_offset = 0u;
        g_chunks[i].length      = 0u;
        g_chunks[i].type_be     = 0u;
        g_chunks[i].crc_stored  = 0u;
        g_chunks[i].crc_calc    = 0u;
        g_chunks[i].crc_ok      = 0u;
    }
    g_ihdr.width       = 0u;
    g_ihdr.height      = 0u;
    g_ihdr.bit_depth   = 0u;
    g_ihdr.color_type  = 0u;
    g_ihdr.compression = 0u;
    g_ihdr.filter      = 0u;
    g_ihdr.interlace   = 0u;
    g_ihdr.valid       = 0u;
}

WASM_EXPORT BYTE *png_scratch_a_ptr(void) { return g_scratch_a; }
WASM_EXPORT BYTE *png_scratch_b_ptr(void) { return g_scratch_b; }
WASM_EXPORT BYTE *png_scratch_c_ptr(void) { return g_scratch_c; }
WASM_EXPORT DWORD png_scratch_cap(void)   { return PNG_SCRATCH_CAP; }

/* ---- Signature exports ---- */

WASM_EXPORT LONG png_check_signature(const BYTE *buf, DWORD len) {
    DWORD i;
    if (buf == NULL || len < PNG_SIGNATURE_LEN) {
        return PNG_ERR_TRUNCATED;
    }
    for (i = 0u; i < PNG_SIGNATURE_LEN; ++i) {
        if (buf[i] != g_png_sig[i]) {
            return PNG_ERR_BAD_SIG;
        }
    }
    return PNG_OK;
}

WASM_EXPORT LONG png_write_signature(BYTE *out, DWORD cap) {
    if (out == NULL || cap < PNG_SIGNATURE_LEN) {
        return PNG_ERR_BUFFER_SMALL;
    }
    copy_bytes(out, g_png_sig, PNG_SIGNATURE_LEN);
    return (LONG)PNG_SIGNATURE_LEN;
}

/* ---- CRC-32 exports ---- */

WASM_EXPORT void png_crc32_init(void) {
    ensure_crc_table();
}

WASM_EXPORT DWORD png_crc32_update(DWORD crc, const BYTE *buf, DWORD len) {
    if (buf == NULL && len > 0u) {
        return crc;
    }
    return crc32_step(crc, buf, len);
}

WASM_EXPORT DWORD png_crc32(const BYTE *buf, DWORD len) {
    if (buf == NULL && len > 0u) {
        return 0u;
    }
    return crc32_step(0xFFFFFFFFu, buf, len) ^ 0xFFFFFFFFu;
}

WASM_EXPORT DWORD png_chunk_crc32(DWORD type_be, const BYTE *data, DWORD data_len) {
    BYTE type_bytes[4];
    DWORD crc;
    write_be32(type_bytes, type_be);
    crc = crc32_step(0xFFFFFFFFu, type_bytes, 4u);
    if (data != NULL && data_len > 0u) {
        crc = crc32_step(crc, data, data_len);
    }
    return crc ^ 0xFFFFFFFFu;
}

WASM_EXPORT DWORD png_chunk_crc32_raw(const BYTE *type_and_data, DWORD len) {
    if (type_and_data == NULL || len < 4u) {
        return 0u;
    }
    return crc32_step(0xFFFFFFFFu, type_and_data, len) ^ 0xFFFFFFFFu;
}

/* ---- Chunk type helpers ---- */

WASM_EXPORT DWORD png_chunk_type_id(BYTE c0, BYTE c1, BYTE c2, BYTE c3) {
    return ((DWORD)c0 << 24) |
           ((DWORD)c1 << 16) |
           ((DWORD)c2 << 8)  |
           ((DWORD)c3);
}

WASM_EXPORT LONG png_chunk_type_is_valid(DWORD type_be) {
    BYTE c0 = (BYTE)((type_be >> 24) & 0xFFu);
    BYTE c1 = (BYTE)((type_be >> 16) & 0xFFu);
    BYTE c2 = (BYTE)((type_be >> 8)  & 0xFFu);
    BYTE c3 = (BYTE)(type_be & 0xFFu);
    return (is_ascii_letter(c0) && is_ascii_letter(c1) &&
            is_ascii_letter(c2) && is_ascii_letter(c3)) ? 1 : 0;
}

WASM_EXPORT LONG png_chunk_is_ancillary(DWORD type_be) {
    return (((type_be >> 24) & 0x20u) != 0u) ? 1 : 0;
}

WASM_EXPORT LONG png_chunk_is_critical(DWORD type_be) {
    return (((type_be >> 24) & 0x20u) == 0u) ? 1 : 0;
}

WASM_EXPORT LONG png_chunk_is_private(DWORD type_be) {
    return (((type_be >> 16) & 0x20u) != 0u) ? 1 : 0;
}

WASM_EXPORT LONG png_chunk_is_reserved_valid(DWORD type_be) {
    return (((type_be >> 8) & 0x20u) == 0u) ? 1 : 0;
}

WASM_EXPORT LONG png_chunk_is_safe_to_copy(DWORD type_be) {
    return ((type_be & 0x20u) != 0u) ? 1 : 0;
}

/* ---- Chunk validate / write / walk exports ---- */

WASM_EXPORT LONG png_chunk_validate(const BYTE *chunk_buf, DWORD avail_len) {
    DWORD data_len;
    DWORD type_be;
    DWORD crc_stored;
    DWORD crc_calc;
    if (chunk_buf == NULL || avail_len < PNG_CHUNK_OVERHEAD) {
        return PNG_ERR_TRUNCATED;
    }
    data_len = read_be32(chunk_buf);
    if (data_len > PNG_MAX_CHUNK_LEN) {
        return PNG_ERR_BAD_LENGTH;
    }
    if (data_len > avail_len - PNG_CHUNK_OVERHEAD) {
        return PNG_ERR_TRUNCATED;
    }
    type_be = read_be32(chunk_buf + 4u);
    if (!png_chunk_type_is_valid(type_be)) {
        return PNG_ERR_BAD_TYPE;
    }
    crc_stored = read_be32(chunk_buf + 8u + data_len);
    crc_calc   = png_chunk_crc32_raw(chunk_buf + 4u, 4u + data_len);
    if (crc_stored != crc_calc) {
        return PNG_ERR_BAD_CRC;
    }
    return (LONG)(data_len + PNG_CHUNK_OVERHEAD);
}

WASM_EXPORT LONG png_chunk_write(BYTE *out, DWORD cap,
                                 DWORD type_be,
                                 const BYTE *data, DWORD data_len) {
    DWORD total;
    DWORD crc;
    if (out == NULL) {
        return PNG_ERR_INVALID;
    }
    if (data_len > PNG_MAX_CHUNK_LEN) {
        return PNG_ERR_BAD_LENGTH;
    }
    if (!png_chunk_type_is_valid(type_be)) {
        return PNG_ERR_BAD_TYPE;
    }
    if (data == NULL && data_len > 0u) {
        return PNG_ERR_INVALID;
    }
    total = data_len + PNG_CHUNK_OVERHEAD;
    if (total < data_len || cap < total) {
        return PNG_ERR_BUFFER_SMALL;
    }
    write_be32(out, data_len);
    write_be32(out + 4u, type_be);
    if (data_len > 0u) {
        copy_bytes(out + 8u, data, data_len);
    }
    crc = png_chunk_crc32_raw(out + 4u, 4u + data_len);
    write_be32(out + 8u + data_len, crc);
    return (LONG)total;
}

WASM_EXPORT LONG png_walk_chunks(const BYTE *png, DWORD len, DWORD verify_crc) {
    DWORD pos;
    DWORD count = 0u;
    int   saw_iend = 0;
    LONG  sig_rc;

    g_chunk_count = 0u;
    sig_rc = png_check_signature(png, len);
    if (sig_rc != PNG_OK) {
        return sig_rc;
    }

    pos = PNG_SIGNATURE_LEN;
    while (pos < len) {
        DWORD data_len;
        DWORD type_be;
        DWORD crc_stored;
        DWORD crc_calc;
        DWORD total;
        BYTE  ok;

        if (len - pos < PNG_CHUNK_OVERHEAD) {
            return PNG_ERR_TRUNCATED;
        }
        data_len = read_be32(png + pos);
        if (data_len > PNG_MAX_CHUNK_LEN) {
            return PNG_ERR_BAD_LENGTH;
        }
        if (data_len > (len - pos) - PNG_CHUNK_OVERHEAD) {
            return PNG_ERR_TRUNCATED;
        }
        type_be = read_be32(png + pos + 4u);
        if (!png_chunk_type_is_valid(type_be)) {
            return PNG_ERR_BAD_TYPE;
        }
        crc_stored = read_be32(png + pos + 8u + data_len);
        crc_calc   = crc_stored;
        ok         = 1u;
        if (verify_crc) {
            crc_calc = png_chunk_crc32_raw(png + pos + 4u, 4u + data_len);
            ok = (crc_calc == crc_stored) ? 1u : 0u;
        }

        if (count >= PNG_MAX_CHUNKS) {
            return PNG_ERR_POOL_FULL;
        }
        g_chunks[count].offset      = pos;
        g_chunks[count].data_offset = pos + 8u;
        g_chunks[count].length      = data_len;
        g_chunks[count].type_be     = type_be;
        g_chunks[count].crc_stored  = crc_stored;
        g_chunks[count].crc_calc    = crc_calc;
        g_chunks[count].crc_ok      = ok;
        count++;

        total = data_len + PNG_CHUNK_OVERHEAD;
        pos += total;

        if (verify_crc && !ok) {
            g_chunk_count = count;
            return PNG_ERR_BAD_CRC;
        }
        if (type_be == PNG_CHUNK_IEND) {
            saw_iend = 1;
            break;
        }
    }

    g_chunk_count = count;
    if (count == 0u || !saw_iend) {
        return PNG_ERR_TRUNCATED;
    }
    if (pos != len) {
        return PNG_ERR_ORDER;
    }
    return (LONG)count;
}

WASM_EXPORT DWORD png_chunk_count(void) {
    return g_chunk_count;
}

WASM_EXPORT DWORD png_chunk_get_type(DWORD index) {
    return (index < g_chunk_count) ? g_chunks[index].type_be : 0u;
}

WASM_EXPORT DWORD png_chunk_get_offset(DWORD index) {
    return (index < g_chunk_count) ? g_chunks[index].offset : 0u;
}

WASM_EXPORT DWORD png_chunk_get_data_offset(DWORD index) {
    return (index < g_chunk_count) ? g_chunks[index].data_offset : 0u;
}

WASM_EXPORT DWORD png_chunk_get_length(DWORD index) {
    return (index < g_chunk_count) ? g_chunks[index].length : 0u;
}

WASM_EXPORT DWORD png_chunk_get_crc_stored(DWORD index) {
    return (index < g_chunk_count) ? g_chunks[index].crc_stored : 0u;
}

WASM_EXPORT DWORD png_chunk_get_crc_calc(DWORD index) {
    return (index < g_chunk_count) ? g_chunks[index].crc_calc : 0u;
}

WASM_EXPORT LONG png_chunk_get_crc_ok(DWORD index) {
    return (index < g_chunk_count) ? (LONG)g_chunks[index].crc_ok : 0;
}

WASM_EXPORT LONG png_find_chunk(DWORD type_be, DWORD start_index) {
    DWORD i;
    for (i = start_index; i < g_chunk_count; ++i) {
        if (g_chunks[i].type_be == type_be) {
            return (LONG)i;
        }
    }
    return PNG_ERR_NOT_FOUND;
}

/* ---- IHDR parser / validator / writer ---- */

WASM_EXPORT LONG png_ihdr_validate_fields(DWORD width, DWORD height,
                                          BYTE bit_depth, BYTE color_type,
                                          BYTE compression, BYTE filter,
                                          BYTE interlace) {
    return ihdr_fields_valid(width, height, bit_depth, color_type,
                             compression, filter, interlace)
           ? PNG_OK : PNG_ERR_BAD_IHDR;
}

WASM_EXPORT LONG png_parse_ihdr(const BYTE *data, DWORD len) {
    DWORD width;
    DWORD height;
    BYTE  bit_depth;
    BYTE  color_type;
    BYTE  compression;
    BYTE  filter;
    BYTE  interlace;

    g_ihdr.valid = 0u;
    if (data == NULL || len != PNG_IHDR_LEN) {
        return PNG_ERR_BAD_IHDR;
    }
    width       = read_be32(data);
    height      = read_be32(data + 4u);
    bit_depth   = data[8];
    color_type  = data[9];
    compression = data[10];
    filter      = data[11];
    interlace   = data[12];

    if (!ihdr_fields_valid(width, height, bit_depth, color_type,
                           compression, filter, interlace)) {
        return PNG_ERR_BAD_IHDR;
    }
    g_ihdr.width       = width;
    g_ihdr.height      = height;
    g_ihdr.bit_depth   = bit_depth;
    g_ihdr.color_type  = color_type;
    g_ihdr.compression = compression;
    g_ihdr.filter      = filter;
    g_ihdr.interlace   = interlace;
    g_ihdr.valid       = 1u;
    return PNG_OK;
}

WASM_EXPORT LONG png_parse_ihdr_from_file(const BYTE *png, DWORD len) {
    LONG sig_rc;
    DWORD data_len;
    DWORD type_be;
    DWORD crc_stored;
    DWORD crc_calc;

    sig_rc = png_check_signature(png, len);
    if (sig_rc != PNG_OK) {
        return sig_rc;
    }
    if (len < PNG_SIGNATURE_LEN + PNG_CHUNK_OVERHEAD + PNG_IHDR_LEN) {
        return PNG_ERR_TRUNCATED;
    }
    data_len = read_be32(png + PNG_SIGNATURE_LEN);
    type_be  = read_be32(png + PNG_SIGNATURE_LEN + 4u);
    if (type_be != PNG_CHUNK_IHDR || data_len != PNG_IHDR_LEN) {
        return PNG_ERR_BAD_IHDR;
    }
    crc_stored = read_be32(png + PNG_SIGNATURE_LEN + 8u + PNG_IHDR_LEN);
    crc_calc   = png_chunk_crc32_raw(png + PNG_SIGNATURE_LEN + 4u, 4u + PNG_IHDR_LEN);
    if (crc_stored != crc_calc) {
        return PNG_ERR_BAD_CRC;
    }
    return png_parse_ihdr(png + PNG_SIGNATURE_LEN + 8u, PNG_IHDR_LEN);
}

WASM_EXPORT LONG png_ihdr_write(BYTE *out, DWORD cap,
                                DWORD width, DWORD height,
                                BYTE bit_depth, BYTE color_type,
                                BYTE compression, BYTE filter,
                                BYTE interlace) {
    if (out == NULL || cap < PNG_IHDR_LEN) {
        return PNG_ERR_BUFFER_SMALL;
    }
    if (!ihdr_fields_valid(width, height, bit_depth, color_type,
                           compression, filter, interlace)) {
        return PNG_ERR_BAD_IHDR;
    }
    write_be32(out, width);
    write_be32(out + 4u, height);
    out[8]  = bit_depth;
    out[9]  = color_type;
    out[10] = compression;
    out[11] = filter;
    out[12] = interlace;
    return (LONG)PNG_IHDR_LEN;
}

WASM_EXPORT DWORD png_ihdr_width(void)       { return g_ihdr.width; }
WASM_EXPORT DWORD png_ihdr_height(void)      { return g_ihdr.height; }
WASM_EXPORT DWORD png_ihdr_bit_depth(void)   { return (DWORD)g_ihdr.bit_depth; }
WASM_EXPORT DWORD png_ihdr_color_type(void)  { return (DWORD)g_ihdr.color_type; }
WASM_EXPORT DWORD png_ihdr_compression(void) { return (DWORD)g_ihdr.compression; }
WASM_EXPORT DWORD png_ihdr_filter(void)      { return (DWORD)g_ihdr.filter; }
WASM_EXPORT DWORD png_ihdr_interlace(void)   { return (DWORD)g_ihdr.interlace; }
WASM_EXPORT LONG  png_ihdr_valid(void)       { return (LONG)g_ihdr.valid; }

WASM_EXPORT DWORD png_ihdr_channels(BYTE color_type) {
    return color_type_channels(color_type);
}

WASM_EXPORT DWORD png_ihdr_bits_per_pixel(BYTE bit_depth, BYTE color_type) {
    DWORD ch = color_type_channels(color_type);
    return ch * (DWORD)bit_depth;
}

WASM_EXPORT DWORD png_ihdr_bytes_per_pixel(BYTE bit_depth, BYTE color_type) {
    DWORD bpp = png_ihdr_bits_per_pixel(bit_depth, color_type);
    if (bpp == 0u) {
        return 0u;
    }
    return (bpp + 7u) / 8u;
}

WASM_EXPORT DWORD png_ihdr_rowbytes(DWORD width, BYTE bit_depth, BYTE color_type) {
    return calc_rowbytes(width, bit_depth, color_type);
}

/* ---- Full PNG stream validation ---- */

WASM_EXPORT LONG png_validate_stream(const BYTE *png, DWORD len) {
    LONG  rc;
    DWORD i;
    int   saw_plte = 0;
    int   saw_idat = 0;
    int   idat_ended = 0;

    rc = png_walk_chunks(png, len, 1u);
    if (rc < 0) {
        return rc;
    }
    if (g_chunk_count < 3u) {
        return PNG_ERR_ORDER;
    }
    if (g_chunks[0].type_be != PNG_CHUNK_IHDR || g_chunks[0].length != PNG_IHDR_LEN) {
        return PNG_ERR_BAD_IHDR;
    }
    rc = png_parse_ihdr(png + g_chunks[0].data_offset, PNG_IHDR_LEN);
    if (rc != PNG_OK) {
        return rc;
    }
    if (g_chunks[g_chunk_count - 1u].type_be != PNG_CHUNK_IEND ||
        g_chunks[g_chunk_count - 1u].length != 0u) {
        return PNG_ERR_ORDER;
    }

    for (i = 1u; i < g_chunk_count - 1u; ++i) {
        DWORD t = g_chunks[i].type_be;
        DWORD l = g_chunks[i].length;
        if (t == PNG_CHUNK_IHDR || t == PNG_CHUNK_IEND) {
            return PNG_ERR_ORDER;
        }
        if (t == PNG_CHUNK_PLTE) {
            if (saw_plte || saw_idat) {
                return PNG_ERR_ORDER;
            }
            if (g_ihdr.color_type == 0u || g_ihdr.color_type == 4u) {
                return PNG_ERR_ORDER;
            }
            if (l == 0u || (l % 3u) != 0u || (l / 3u) > 256u) {
                return PNG_ERR_BAD_LENGTH;
            }
            if (g_ihdr.color_type == 3u && (l / 3u) > (1u << g_ihdr.bit_depth)) {
                return PNG_ERR_BAD_LENGTH;
            }
            saw_plte = 1;
        } else if (t == PNG_CHUNK_IDAT) {
            if (idat_ended) {
                return PNG_ERR_ORDER;
            }
            saw_idat = 1;
        } else {
            if (saw_idat) {
                idat_ended = 1;
            }
        }
    }

    if (!saw_idat) {
        return PNG_ERR_ORDER;
    }
    if (g_ihdr.color_type == 3u && !saw_plte) {
        return PNG_ERR_ORDER;
    }
    return (LONG)g_chunk_count;
}

/* ---- Adam7 interlace pass geometry exports ---- */

WASM_EXPORT LONG png_adam7_x_start(DWORD pass) {
    return (pass < 7u) ? (LONG)g_adam7_x0[pass] : PNG_ERR_BAD_PASS;
}

WASM_EXPORT LONG png_adam7_y_start(DWORD pass) {
    return (pass < 7u) ? (LONG)g_adam7_y0[pass] : PNG_ERR_BAD_PASS;
}

WASM_EXPORT LONG png_adam7_x_step(DWORD pass) {
    return (pass < 7u) ? (LONG)g_adam7_dx[pass] : PNG_ERR_BAD_PASS;
}

WASM_EXPORT LONG png_adam7_y_step(DWORD pass) {
    return (pass < 7u) ? (LONG)g_adam7_dy[pass] : PNG_ERR_BAD_PASS;
}

WASM_EXPORT DWORD png_adam7_pass_width(DWORD width, DWORD pass) {
    DWORD x0;
    DWORD dx;
    if (pass >= 7u || width == 0u) {
        return 0u;
    }
    x0 = (DWORD)g_adam7_x0[pass];
    dx = (DWORD)g_adam7_dx[pass];
    if (width <= x0) {
        return 0u;
    }
    return (width - 1u - x0) / dx + 1u;
}

WASM_EXPORT DWORD png_adam7_pass_height(DWORD height, DWORD pass) {
    DWORD y0;
    DWORD dy;
    if (pass >= 7u || height == 0u) {
        return 0u;
    }
    y0 = (DWORD)g_adam7_y0[pass];
    dy = (DWORD)g_adam7_dy[pass];
    if (height <= y0) {
        return 0u;
    }
    return (height - 1u - y0) / dy + 1u;
}

WASM_EXPORT DWORD png_adam7_pass_rowbytes(DWORD width, BYTE bit_depth,
                                          BYTE color_type, DWORD pass) {
    DWORD pw = png_adam7_pass_width(width, pass);
    if (pw == 0u) {
        return 0u;
    }
    return calc_rowbytes(pw, bit_depth, color_type);
}

WASM_EXPORT DWORD png_adam7_total_pixels(DWORD width, DWORD height) {
    DWORD p;
    uint64_t total = 0u;
    for (p = 0u; p < 7u; ++p) {
        DWORD pw = png_adam7_pass_width(width, p);
        DWORD ph = png_adam7_pass_height(height, p);
        total += (uint64_t)pw * (uint64_t)ph;
    }
    return (total > 0xFFFFFFFFu) ? 0u : (DWORD)total;
}

WASM_EXPORT DWORD png_adam7_total_idat_bytes(DWORD width, DWORD height,
                                             BYTE bit_depth, BYTE color_type) {
    DWORD p;
    uint64_t total = 0u;
    for (p = 0u; p < 7u; ++p) {
        DWORD pw = png_adam7_pass_width(width, p);
        DWORD ph = png_adam7_pass_height(height, p);
        if (pw > 0u && ph > 0u) {
            DWORD rb = calc_rowbytes(pw, bit_depth, color_type);
            if (rb == 0u) {
                return 0u;
            }
            total += (uint64_t)ph * ((uint64_t)1u + (uint64_t)rb);
        }
    }
    return (total > 0xFFFFFFFFu) ? 0u : (DWORD)total;
}

WASM_EXPORT LONG png_adam7_map_x(DWORD pass, DWORD px) {
    if (pass >= 7u) {
        return PNG_ERR_BAD_PASS;
    }
    return (LONG)((DWORD)g_adam7_x0[pass] + px * (DWORD)g_adam7_dx[pass]);
}

WASM_EXPORT LONG png_adam7_map_y(DWORD pass, DWORD py) {
    if (pass >= 7u) {
        return PNG_ERR_BAD_PASS;
    }
    return (LONG)((DWORD)g_adam7_y0[pass] + py * (DWORD)g_adam7_dy[pass]);
}

/* ---- Scanline filter & unfilter exports ---- */

WASM_EXPORT DWORD png_paeth_predictor(BYTE a, BYTE b, BYTE c) {
    return (DWORD)paeth_calc(a, b, c);
}

WASM_EXPORT LONG png_filter_row(BYTE filter_type,
                                const BYTE *raw_row,
                                const BYTE *prev_row,
                                BYTE *out_row,
                                DWORD row_bytes,
                                DWORD bpp) {
    DWORD i;
    if (raw_row == NULL || out_row == NULL) {
        return PNG_ERR_INVALID;
    }
    if (bpp == 0u) {
        bpp = 1u;
    }
    switch (filter_type) {
    case PNG_FILTER_NONE:
        copy_bytes(out_row, raw_row, row_bytes);
        return PNG_OK;

    case PNG_FILTER_SUB:
        for (i = 0u; i < row_bytes; ++i) {
            BYTE a = (i >= bpp) ? raw_row[i - bpp] : 0u;
            out_row[i] = (BYTE)((raw_row[i] - a) & 0xFFu);
        }
        return PNG_OK;

    case PNG_FILTER_UP:
        for (i = 0u; i < row_bytes; ++i) {
            BYTE b = (prev_row != NULL) ? prev_row[i] : 0u;
            out_row[i] = (BYTE)((raw_row[i] - b) & 0xFFu);
        }
        return PNG_OK;

    case PNG_FILTER_AVERAGE:
        for (i = 0u; i < row_bytes; ++i) {
            DWORD a = (i >= bpp) ? (DWORD)raw_row[i - bpp] : 0u;
            DWORD b = (prev_row != NULL) ? (DWORD)prev_row[i] : 0u;
            BYTE pred = (BYTE)((a + b) >> 1);
            out_row[i] = (BYTE)((raw_row[i] - pred) & 0xFFu);
        }
        return PNG_OK;

    case PNG_FILTER_PAETH:
        for (i = 0u; i < row_bytes; ++i) {
            BYTE a = (i >= bpp) ? raw_row[i - bpp] : 0u;
            BYTE b = (prev_row != NULL) ? prev_row[i] : 0u;
            BYTE c = (prev_row != NULL && i >= bpp) ? prev_row[i - bpp] : 0u;
            BYTE pred = paeth_calc(a, b, c);
            out_row[i] = (BYTE)((raw_row[i] - pred) & 0xFFu);
        }
        return PNG_OK;

    default:
        return PNG_ERR_BAD_FILTER;
    }
}

WASM_EXPORT LONG png_unfilter_row(BYTE filter_type,
                                  const BYTE *filt_row,
                                  const BYTE *prev_row,
                                  BYTE *out_row,
                                  DWORD row_bytes,
                                  DWORD bpp) {
    DWORD i;
    if (filt_row == NULL || out_row == NULL) {
        return PNG_ERR_INVALID;
    }
    if (bpp == 0u) {
        bpp = 1u;
    }
    switch (filter_type) {
    case PNG_FILTER_NONE:
        copy_bytes(out_row, filt_row, row_bytes);
        return PNG_OK;

    case PNG_FILTER_SUB:
        for (i = 0u; i < row_bytes; ++i) {
            BYTE a = (i >= bpp) ? out_row[i - bpp] : 0u;
            out_row[i] = (BYTE)((filt_row[i] + a) & 0xFFu);
        }
        return PNG_OK;

    case PNG_FILTER_UP:
        for (i = 0u; i < row_bytes; ++i) {
            BYTE b = (prev_row != NULL) ? prev_row[i] : 0u;
            out_row[i] = (BYTE)((filt_row[i] + b) & 0xFFu);
        }
        return PNG_OK;

    case PNG_FILTER_AVERAGE:
        for (i = 0u; i < row_bytes; ++i) {
            DWORD a = (i >= bpp) ? (DWORD)out_row[i - bpp] : 0u;
            DWORD b = (prev_row != NULL) ? (DWORD)prev_row[i] : 0u;
            BYTE pred = (BYTE)((a + b) >> 1);
            out_row[i] = (BYTE)((filt_row[i] + pred) & 0xFFu);
        }
        return PNG_OK;

    case PNG_FILTER_PAETH:
        for (i = 0u; i < row_bytes; ++i) {
            BYTE a = (i >= bpp) ? out_row[i - bpp] : 0u;
            BYTE b = (prev_row != NULL) ? prev_row[i] : 0u;
            BYTE c = (prev_row != NULL && i >= bpp) ? prev_row[i - bpp] : 0u;
            BYTE pred = paeth_calc(a, b, c);
            out_row[i] = (BYTE)((filt_row[i] + pred) & 0xFFu);
        }
        return PNG_OK;

    default:
        return PNG_ERR_BAD_FILTER;
    }
}

WASM_EXPORT LONG png_filter_row_best(const BYTE *raw_row,
                                     const BYTE *prev_row,
                                     BYTE *out_with_type,
                                     DWORD row_bytes,
                                     DWORD bpp) {
    BYTE  cand_type;
    BYTE  best_type = 0u;
    DWORD best_score = 0xFFFFFFFFu;
    BYTE *tmp = g_scratch_c;

    if (raw_row == NULL || out_with_type == NULL) {
        return PNG_ERR_INVALID;
    }
    if (row_bytes > PNG_SCRATCH_CAP) {
        return PNG_ERR_BUFFER_SMALL;
    }
    if (bpp == 0u) {
        bpp = 1u;
    }

    for (cand_type = 0u; cand_type <= 4u; ++cand_type) {
        DWORD score;
        LONG rc = png_filter_row(cand_type, raw_row, prev_row, tmp, row_bytes, bpp);
        if (rc != PNG_OK) {
            return rc;
        }
        score = abs_sum_signed(tmp, row_bytes);
        if (score < best_score) {
            best_score = score;
            best_type  = cand_type;
            out_with_type[0] = best_type;
            copy_bytes(out_with_type + 1u, tmp, row_bytes);
        }
    }
    return (LONG)best_type;
}

WASM_EXPORT LONG png_filter_image(const BYTE *raw,
                                  BYTE *out,
                                  DWORD row_bytes,
                                  DWORD height,
                                  DWORD bpp,
                                  BYTE mode) {
    DWORD y;
    DWORD stride;
    if (raw == NULL || out == NULL) {
        return PNG_ERR_INVALID;
    }
    if (height == 0u || row_bytes == 0u) {
        return PNG_ERR_INVALID;
    }
    if (mode > 4u && mode != PNG_FILTER_ADAPTIVE) {
        return PNG_ERR_BAD_FILTER;
    }
    if (bpp == 0u) {
        bpp = 1u;
    }
    stride = row_bytes + 1u;
    for (y = 0u; y < height; ++y) {
        const BYTE *curr = raw + y * row_bytes;
        const BYTE *prev = (y > 0u) ? (raw + (y - 1u) * row_bytes) : NULL;
        BYTE *dst = out + y * stride;
        if (mode == PNG_FILTER_ADAPTIVE) {
            LONG rc = png_filter_row_best(curr, prev, dst, row_bytes, bpp);
            if (rc < 0) {
                return rc;
            }
        } else {
            LONG rc;
            dst[0] = mode;
            rc = png_filter_row(mode, curr, prev, dst + 1u, row_bytes, bpp);
            if (rc != PNG_OK) {
                return rc;
            }
        }
    }
    return (LONG)(height * stride);
}

WASM_EXPORT LONG png_unfilter_image(const BYTE *filtered,
                                    BYTE *out,
                                    DWORD row_bytes,
                                    DWORD height,
                                    DWORD bpp) {
    DWORD y;
    DWORD stride;
    if (filtered == NULL || out == NULL) {
        return PNG_ERR_INVALID;
    }
    if (height == 0u || row_bytes == 0u) {
        return PNG_ERR_INVALID;
    }
    if (bpp == 0u) {
        bpp = 1u;
    }
    stride = row_bytes + 1u;
    for (y = 0u; y < height; ++y) {
        const BYTE *src  = filtered + y * stride;
        BYTE *curr_out   = out + y * row_bytes;
        const BYTE *prev = (y > 0u) ? (out + (y - 1u) * row_bytes) : NULL;
        BYTE ftype       = src[0];
        LONG rc = png_unfilter_row(ftype, src + 1u, prev, curr_out, row_bytes, bpp);
        if (rc != PNG_OK) {
            return rc;
        }
    }
    return (LONG)(height * row_bytes);
}

/* Unused helper guard kept out; zero_bytes exposed only if needed. */
WASM_EXPORT void png_zero_scratch(void) {
    zero_bytes(g_scratch_a, PNG_SCRATCH_CAP);
    zero_bytes(g_scratch_b, PNG_SCRATCH_CAP);
    zero_bytes(g_scratch_c, PNG_SCRATCH_CAP);
}
