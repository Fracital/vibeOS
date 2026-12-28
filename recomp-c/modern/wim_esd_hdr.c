/*
 * Standalone freestanding wasm32 Microsoft WIM/ESD (MS-WIM) header and
 * Resource Entry codec.
 *
 * Implements:
 *   1. RESHDR_DISK_SHORT (24 bytes, little-endian):
 *      56-bit compressed size + 8-bit flags (FREE/METADATA/COMPRESSED/SPANNED),
 *      64-bit file offset, 64-bit original uncompressed size.
 *   2. RESHDR_DISK_ENTRY_DISK (50 bytes, little-endian):
 *      24-byte RESHDR_DISK_SHORT + 16-bit part number + 32-bit ref count +
 *      20-byte SHA-1 hash.
 *   3. WIMHEADER_V1_PACKED (208 bytes, little-endian):
 *      "MSWIM\0\0\0" tag, cbSize (208), dwVersion (0x00010D00 WIM or
 *      0x00000E00 ESD/solid), dwFlags, dwCompressionSize, 16-byte WIMGuid,
 *      usPartNumber, usTotalParts, dwImageCount, rhOffsetTable (0x30),
 *      rhXmlData (0x48), rhBootMetadata (0x60), dwBootIndex (0x78),
 *      rhIntegrity (0x7C), and 60-byte reserved tail (0x94..0xCF).
 *   4. Compression type detector (None/XPRESS/LZX/LZMS), format version
 *      classifier, spanned-part validators, resource bounds checker, and
 *      integrity table header validator.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - No 64-bit multiply/divide patterns that emit __multi3 or libcalls.
 *   - Exported scalar parameters use uint8_t/uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define WIM_MODULE_VERSION              0x00010000u

/* ---- Status / error codes ---- */

#define WIM_OK                          0
#define WIM_ERR_NULL                    (-1)
#define WIM_ERR_SIZE                    (-2)
#define WIM_ERR_MAGIC                   (-3)
#define WIM_ERR_VERSION                 (-4)
#define WIM_ERR_FLAGS                   (-5)
#define WIM_ERR_SPANNED                 (-6)
#define WIM_ERR_BOUNDS                  (-7)
#define WIM_ERR_INTEGRITY               (-8)
#define WIM_ERR_GUID                    (-9)
#define WIM_ERR_OVERFLOW                (-10)

/* ---- On-disk structure sizes ---- */

#define WIM_HEADER_SIZE                 208u
#define WIM_RESHDR_SHORT_SIZE           24u
#define WIM_RESHDR_ENTRY_SIZE           50u
#define WIM_GUID_SIZE                   16u
#define WIM_SHA1_SIZE                   20u
#define WIM_TAG_SIZE                    8u
#define WIM_RESERVED_SIZE               60u
#define WIM_INTEGRITY_HDR_SIZE          12u

/* ---- WIM versions ---- */

#define WIM_VERSION_V1_13               0x00010D00u
#define WIM_VERSION_ESD_SOLID           0x00000E00u

#define WIM_FMT_UNKNOWN                 0u
#define WIM_FMT_WIM                     1u
#define WIM_FMT_ESD                     2u

/* ---- WIMHEADER_V1_PACKED field offsets ---- */

#define WIM_OFF_TAG                     0x00u
#define WIM_OFF_CBSIZE                  0x08u
#define WIM_OFF_VERSION                 0x0Cu
#define WIM_OFF_FLAGS                   0x10u
#define WIM_OFF_COMPRESS_SIZE           0x14u
#define WIM_OFF_GUID                    0x18u
#define WIM_OFF_PART_NUMBER             0x28u
#define WIM_OFF_TOTAL_PARTS             0x2Au
#define WIM_OFF_IMAGE_COUNT             0x2Cu
#define WIM_OFF_RH_OFFSET_TABLE         0x30u
#define WIM_OFF_RH_XML_DATA             0x48u
#define WIM_OFF_RH_BOOT_METADATA        0x60u
#define WIM_OFF_BOOT_INDEX              0x78u
#define WIM_OFF_RH_INTEGRITY            0x7Cu
#define WIM_OFF_UNUSED                  0x94u

/* ---- RESHDR_DISK_SHORT field offsets ---- */

#define RH_OFF_FLAGS_AND_SIZE           0x00u
#define RH_OFF_OFFSET                   0x08u
#define RH_OFF_ORIGINAL_SIZE            0x10u

/* ---- RESHDR_DISK_ENTRY_DISK field offsets ---- */

#define RHE_OFF_RESHDR                  0x00u
#define RHE_OFF_PART_NUMBER             0x18u
#define RHE_OFF_REF_COUNT               0x1Au
#define RHE_OFF_HASH                    0x1Eu

/* ---- Header flags (MS-WIM 2.2.1) ---- */

#define FLAG_HEADER_RESERVED            0x00000001u
#define FLAG_HEADER_COMPRESSION         0x00000002u
#define FLAG_HEADER_READONLY            0x00000004u
#define FLAG_HEADER_SPANNED             0x00000008u
#define FLAG_HEADER_RESOURCE_ONLY       0x00000010u
#define FLAG_HEADER_METADATA_ONLY       0x00000020u
#define FLAG_HEADER_WRITE_IN_PROGRESS   0x00000040u
#define FLAG_HEADER_RP_FIX              0x00000080u
#define FLAG_HEADER_COMPRESS_RESERVED   0x00010000u
#define FLAG_HEADER_COMPRESS_XPRESS     0x00020000u
#define FLAG_HEADER_COMPRESS_LZX        0x00040000u
#define FLAG_HEADER_COMPRESS_LZMS       0x00080000u

#define WIM_COMPRESS_FLAG_MASK          (FLAG_HEADER_COMPRESS_XPRESS | \
                                         FLAG_HEADER_COMPRESS_LZX | \
                                         FLAG_HEADER_COMPRESS_LZMS)

/* ---- Resource header flags (top byte of liFlagsAndSize) ---- */

#define RESHDR_FLAG_FREE                0x01u
#define RESHDR_FLAG_METADATA            0x02u
#define RESHDR_FLAG_COMPRESSED          0x04u
#define RESHDR_FLAG_SPANNED             0x08u
#define RESHDR_FLAG_VALID_MASK          0x0Fu

/* ---- Detected compression types ---- */

#define WIM_COMPRESS_NONE               0u
#define WIM_COMPRESS_XPRESS             1u
#define WIM_COMPRESS_LZX                2u
#define WIM_COMPRESS_LZMS               3u
#define WIM_COMPRESS_INVALID            0xFFFFFFFFu

/* ---- Resource slot selectors ---- */

#define WIM_RH_OFFSET_TABLE             0u
#define WIM_RH_XML_DATA                 1u
#define WIM_RH_BOOT_METADATA            2u
#define WIM_RH_INTEGRITY                3u

/* ---- Static scratch buffer (4 KiB, well clear of stack) ---- */

#define WIM_SCRATCH_CAP                 4096u
static uint8_t g_scratch[WIM_SCRATCH_CAP];

/* ---- Volatile byte helpers (prevent libc memcpy/memset/memcmp) ---- */

INTERNAL void wim_zero(uint8_t *dst, uint32_t len) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void wim_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    const volatile uint8_t *s = (const volatile uint8_t *)src;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL uint32_t wim_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t diff = 0u;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        diff |= (uint32_t)(a[i] ^ b[i]);
    }
    return (diff == 0u) ? 1u : 0u;
}

/* ---- Little-endian integer helpers ---- */

INTERNAL uint32_t rd_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

INTERNAL void wr_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

INTERNAL uint32_t rd_le32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

INTERNAL void wr_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* ---- Tag verification ---- */

INTERNAL uint32_t wim_tag_matches(const uint8_t *p) {
    return (p[0] == (uint8_t)'M' &&
            p[1] == (uint8_t)'S' &&
            p[2] == (uint8_t)'W' &&
            p[3] == (uint8_t)'I' &&
            p[4] == (uint8_t)'M' &&
            p[5] == 0u &&
            p[6] == 0u &&
            p[7] == 0u) ? 1u : 0u;
}

INTERNAL void wim_write_tag(uint8_t *p) {
    p[0] = (uint8_t)'M';
    p[1] = (uint8_t)'S';
    p[2] = (uint8_t)'W';
    p[3] = (uint8_t)'I';
    p[4] = (uint8_t)'M';
    p[5] = 0u;
    p[6] = 0u;
    p[7] = 0u;
}

/* ---- 64-bit lo/hi overflow-safe addition ---- */

INTERNAL uint32_t add64_overflow(uint32_t a_lo, uint32_t a_hi,
                                 uint32_t b_lo, uint32_t b_hi,
                                 uint32_t *out_lo, uint32_t *out_hi) {
    uint32_t lo = a_lo + b_lo;
    uint32_t carry = (lo < a_lo) ? 1u : 0u;
    uint32_t hi = a_hi + b_hi;
    uint32_t ov = (hi < a_hi) ? 1u : 0u;
    uint32_t hi2 = hi + carry;
    if (hi2 < hi) {
        ov = 1u;
    }
    *out_lo = lo;
    *out_hi = hi2;
    return ov;
}

INTERNAL uint32_t cmp64_le(uint32_t a_lo, uint32_t a_hi,
                           uint32_t b_lo, uint32_t b_hi) {
    if (a_hi != b_hi) {
        return (a_hi < b_hi) ? 1u : 0u;
    }
    return (a_lo <= b_lo) ? 1u : 0u;
}

/* ---- Scratch & metadata exports ---- */

WASM_EXPORT uint32_t wim_module_version(void) {
    return WIM_MODULE_VERSION;
}

WASM_EXPORT uint32_t wim_header_size(void) {
    return WIM_HEADER_SIZE;
}

WASM_EXPORT uint32_t wim_reshdr_short_size(void) {
    return WIM_RESHDR_SHORT_SIZE;
}

WASM_EXPORT uint32_t wim_reshdr_entry_size(void) {
    return WIM_RESHDR_ENTRY_SIZE;
}

WASM_EXPORT uint32_t wim_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t wim_scratch_cap(void) {
    return WIM_SCRATCH_CAP;
}

/* ---- Classification & flag helpers ---- */

WASM_EXPORT uint32_t wim_version_kind(uint32_t version) {
    if (version == WIM_VERSION_V1_13) {
        return WIM_FMT_WIM;
    }
    if (version == WIM_VERSION_ESD_SOLID) {
        return WIM_FMT_ESD;
    }
    return WIM_FMT_UNKNOWN;
}

WASM_EXPORT uint32_t wim_detect_compression(uint32_t flags) {
    uint32_t mask;
    if ((flags & FLAG_HEADER_COMPRESSION) == 0u) {
        return WIM_COMPRESS_NONE;
    }
    mask = flags & WIM_COMPRESS_FLAG_MASK;
    if (mask == FLAG_HEADER_COMPRESS_XPRESS) {
        return WIM_COMPRESS_XPRESS;
    }
    if (mask == FLAG_HEADER_COMPRESS_LZX) {
        return WIM_COMPRESS_LZX;
    }
    if (mask == FLAG_HEADER_COMPRESS_LZMS) {
        return WIM_COMPRESS_LZMS;
    }
    return WIM_COMPRESS_INVALID;
}

WASM_EXPORT uint32_t wim_is_spanned(uint32_t flags,
                                    uint32_t part_number,
                                    uint32_t total_parts) {
    if ((flags & FLAG_HEADER_SPANNED) != 0u ||
        total_parts > 1u ||
        part_number > 1u) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT int32_t wim_validate_spanned(uint32_t flags,
                                         uint32_t part_number,
                                         uint32_t total_parts) {
    if (part_number == 0u || total_parts == 0u) {
        return WIM_ERR_SPANNED;
    }
    if (part_number > total_parts) {
        return WIM_ERR_SPANNED;
    }
    if (total_parts > 1u && (flags & FLAG_HEADER_SPANNED) == 0u) {
        return WIM_ERR_SPANNED;
    }
    if (total_parts == 1u && (flags & FLAG_HEADER_SPANNED) != 0u) {
        return WIM_ERR_SPANNED;
    }
    return WIM_OK;
}

WASM_EXPORT uint32_t wim_default_chunk_size(uint32_t compress_type) {
    switch (compress_type) {
    case WIM_COMPRESS_XPRESS:
        return 32768u;
    case WIM_COMPRESS_LZX:
        return 32768u;
    case WIM_COMPRESS_LZMS:
        return 131072u;
    default:
        return 0u;
    }
}

/* ---- RESHDR_DISK_SHORT (24 bytes) encode / decode ---- */

WASM_EXPORT int32_t wim_reshdr_encode(uint8_t *out, uint32_t out_len,
                                      uint32_t flags,
                                      uint32_t size_lo, uint32_t size_hi,
                                      uint32_t off_lo, uint32_t off_hi,
                                      uint32_t orig_lo, uint32_t orig_hi) {
    if (out == NULL) {
        return WIM_ERR_NULL;
    }
    if (out_len < WIM_RESHDR_SHORT_SIZE) {
        return WIM_ERR_SIZE;
    }
    if ((size_hi & 0xFF000000u) != 0u) {
        return WIM_ERR_OVERFLOW;
    }
    if ((flags & ~0xFFu) != 0u) {
        return WIM_ERR_FLAGS;
    }

    wr_le32(out + RH_OFF_FLAGS_AND_SIZE, size_lo);
    wr_le32(out + RH_OFF_FLAGS_AND_SIZE + 4u,
            (size_hi & 0x00FFFFFFu) | ((flags & 0xFFu) << 24));
    wr_le32(out + RH_OFF_OFFSET, off_lo);
    wr_le32(out + RH_OFF_OFFSET + 4u, off_hi);
    wr_le32(out + RH_OFF_ORIGINAL_SIZE, orig_lo);
    wr_le32(out + RH_OFF_ORIGINAL_SIZE + 4u, orig_hi);
    return (int32_t)WIM_RESHDR_SHORT_SIZE;
}

WASM_EXPORT int32_t wim_reshdr_decode(const uint8_t *buf, uint32_t buf_len,
                                      uint32_t *out_words7) {
    uint32_t w_lo, w_hi;
    if (buf == NULL || out_words7 == NULL) {
        return WIM_ERR_NULL;
    }
    if (buf_len < WIM_RESHDR_SHORT_SIZE) {
        return WIM_ERR_SIZE;
    }

    w_lo = rd_le32(buf + RH_OFF_FLAGS_AND_SIZE);
    w_hi = rd_le32(buf + RH_OFF_FLAGS_AND_SIZE + 4u);

    /*
     * out_words7 layout:
     *   [0] flags (8-bit, bits 56..63 of liFlagsAndSize)
     *   [1] size_lo
     *   [2] size_hi (24-bit, bits 32..55 of liFlagsAndSize)
     *   [3] off_lo
     *   [4] off_hi
     *   [5] orig_lo
     *   [6] orig_hi
     */
    out_words7[0] = (w_hi >> 24) & 0xFFu;
    out_words7[1] = w_lo;
    out_words7[2] = w_hi & 0x00FFFFFFu;
    out_words7[3] = rd_le32(buf + RH_OFF_OFFSET);
    out_words7[4] = rd_le32(buf + RH_OFF_OFFSET + 4u);
    out_words7[5] = rd_le32(buf + RH_OFF_ORIGINAL_SIZE);
    out_words7[6] = rd_le32(buf + RH_OFF_ORIGINAL_SIZE + 4u);
    return WIM_OK;
}

WASM_EXPORT int32_t wim_reshdr_fits(const uint8_t *buf, uint32_t buf_len,
                                    uint32_t file_size_lo,
                                    uint32_t file_size_hi) {
    uint32_t w_lo, w_hi;
    uint32_t size_lo, size_hi;
    uint32_t off_lo, off_hi;
    uint32_t end_lo, end_hi;
    uint32_t flags;

    if (buf == NULL) {
        return WIM_ERR_NULL;
    }
    if (buf_len < WIM_RESHDR_SHORT_SIZE) {
        return WIM_ERR_SIZE;
    }

    w_lo = rd_le32(buf + RH_OFF_FLAGS_AND_SIZE);
    w_hi = rd_le32(buf + RH_OFF_FLAGS_AND_SIZE + 4u);
    flags = (w_hi >> 24) & 0xFFu;
    size_lo = w_lo;
    size_hi = w_hi & 0x00FFFFFFu;
    off_lo = rd_le32(buf + RH_OFF_OFFSET);
    off_hi = rd_le32(buf + RH_OFF_OFFSET + 4u);

    if ((flags & RESHDR_FLAG_FREE) != 0u) {
        return WIM_OK;
    }
    if (size_lo == 0u && size_hi == 0u) {
        return WIM_OK;
    }
    if (add64_overflow(off_lo, off_hi, size_lo, size_hi, &end_lo, &end_hi) != 0u) {
        return WIM_ERR_OVERFLOW;
    }
    if (cmp64_le(end_lo, end_hi, file_size_lo, file_size_hi) == 0u) {
        return WIM_ERR_BOUNDS;
    }
    return WIM_OK;
}

/* ---- RESHDR_DISK_ENTRY_DISK (50 bytes) encode / decode ---- */

WASM_EXPORT int32_t wim_entry_encode(uint8_t *out, uint32_t out_len,
                                     uint32_t flags,
                                     uint32_t size_lo, uint32_t size_hi,
                                     uint32_t off_lo, uint32_t off_hi,
                                     uint32_t orig_lo, uint32_t orig_hi,
                                     uint32_t part_number,
                                     uint32_t ref_count,
                                     const uint8_t *hash20) {
    int32_t rc;
    if (out == NULL || hash20 == NULL) {
        return WIM_ERR_NULL;
    }
    if (out_len < WIM_RESHDR_ENTRY_SIZE) {
        return WIM_ERR_SIZE;
    }
    if (part_number > 0xFFFFu) {
        return WIM_ERR_OVERFLOW;
    }

    rc = wim_reshdr_encode(out + RHE_OFF_RESHDR, WIM_RESHDR_SHORT_SIZE,
                           flags, size_lo, size_hi,
                           off_lo, off_hi, orig_lo, orig_hi);
    if (rc < 0) {
        return rc;
    }
    wr_le16(out + RHE_OFF_PART_NUMBER, part_number);
    wr_le32(out + RHE_OFF_REF_COUNT, ref_count);
    wim_copy(out + RHE_OFF_HASH, hash20, WIM_SHA1_SIZE);
    return (int32_t)WIM_RESHDR_ENTRY_SIZE;
}

WASM_EXPORT int32_t wim_entry_decode(const uint8_t *buf, uint32_t buf_len,
                                     uint32_t *out_words9,
                                     uint8_t *out_hash20) {
    int32_t rc;
    if (buf == NULL || out_words9 == NULL || out_hash20 == NULL) {
        return WIM_ERR_NULL;
    }
    if (buf_len < WIM_RESHDR_ENTRY_SIZE) {
        return WIM_ERR_SIZE;
    }

    rc = wim_reshdr_decode(buf + RHE_OFF_RESHDR, WIM_RESHDR_SHORT_SIZE,
                           out_words9);
    if (rc < 0) {
        return rc;
    }
    /*
     * out_words9 layout:
     *   [0..6] RESHDR_DISK_SHORT decoded fields
     *   [7]    part_number (16-bit LE on disk at offset 0x18)
     *   [8]    ref_count   (32-bit LE on disk at offset 0x1A)
     */
    out_words9[7] = rd_le16(buf + RHE_OFF_PART_NUMBER);
    out_words9[8] = rd_le32(buf + RHE_OFF_REF_COUNT);
    wim_copy(out_hash20, buf + RHE_OFF_HASH, WIM_SHA1_SIZE);
    return WIM_OK;
}

/* ---- WIMHEADER_V1_PACKED (208 bytes) encode / decode / validate ---- */

WASM_EXPORT int32_t wim_header_init(uint8_t *out, uint32_t out_len,
                                    uint32_t version,
                                    uint32_t flags,
                                    uint32_t compress_size,
                                    const uint8_t *guid16,
                                    uint32_t part_number,
                                    uint32_t total_parts,
                                    uint32_t image_count,
                                    uint32_t boot_index) {
    int32_t rc;
    if (out == NULL) {
        return WIM_ERR_NULL;
    }
    if (out_len < WIM_HEADER_SIZE) {
        return WIM_ERR_SIZE;
    }
    if (wim_version_kind(version) == WIM_FMT_UNKNOWN) {
        return WIM_ERR_VERSION;
    }
    if (wim_detect_compression(flags) == WIM_COMPRESS_INVALID) {
        return WIM_ERR_FLAGS;
    }
    if (part_number > 0xFFFFu || total_parts > 0xFFFFu) {
        return WIM_ERR_OVERFLOW;
    }
    rc = wim_validate_spanned(flags, part_number, total_parts);
    if (rc != WIM_OK) {
        return rc;
    }

    wim_zero(out, WIM_HEADER_SIZE);
    wim_write_tag(out + WIM_OFF_TAG);
    wr_le32(out + WIM_OFF_CBSIZE, WIM_HEADER_SIZE);
    wr_le32(out + WIM_OFF_VERSION, version);
    wr_le32(out + WIM_OFF_FLAGS, flags);
    wr_le32(out + WIM_OFF_COMPRESS_SIZE, compress_size);
    if (guid16 != NULL) {
        wim_copy(out + WIM_OFF_GUID, guid16, WIM_GUID_SIZE);
    }
    wr_le16(out + WIM_OFF_PART_NUMBER, part_number);
    wr_le16(out + WIM_OFF_TOTAL_PARTS, total_parts);
    wr_le32(out + WIM_OFF_IMAGE_COUNT, image_count);
    wr_le32(out + WIM_OFF_BOOT_INDEX, boot_index);
    return (int32_t)WIM_HEADER_SIZE;
}

INTERNAL uint32_t wim_rh_slot_offset(uint32_t slot) {
    switch (slot) {
    case WIM_RH_OFFSET_TABLE:
        return WIM_OFF_RH_OFFSET_TABLE;
    case WIM_RH_XML_DATA:
        return WIM_OFF_RH_XML_DATA;
    case WIM_RH_BOOT_METADATA:
        return WIM_OFF_RH_BOOT_METADATA;
    case WIM_RH_INTEGRITY:
        return WIM_OFF_RH_INTEGRITY;
    default:
        return 0u;
    }
}

WASM_EXPORT int32_t wim_header_set_rh(uint8_t *hdr, uint32_t hdr_len,
                                      uint32_t slot,
                                      uint32_t flags,
                                      uint32_t size_lo, uint32_t size_hi,
                                      uint32_t off_lo, uint32_t off_hi,
                                      uint32_t orig_lo, uint32_t orig_hi) {
    uint32_t off;
    if (hdr == NULL) {
        return WIM_ERR_NULL;
    }
    if (hdr_len < WIM_HEADER_SIZE) {
        return WIM_ERR_SIZE;
    }
    off = wim_rh_slot_offset(slot);
    if (off == 0u) {
        return WIM_ERR_BOUNDS;
    }
    return wim_reshdr_encode(hdr + off, WIM_RESHDR_SHORT_SIZE,
                             flags, size_lo, size_hi,
                             off_lo, off_hi, orig_lo, orig_hi);
}

WASM_EXPORT int32_t wim_header_get_rh(const uint8_t *hdr, uint32_t hdr_len,
                                      uint32_t slot,
                                      uint32_t *out_words7) {
    uint32_t off;
    if (hdr == NULL || out_words7 == NULL) {
        return WIM_ERR_NULL;
    }
    if (hdr_len < WIM_HEADER_SIZE) {
        return WIM_ERR_SIZE;
    }
    off = wim_rh_slot_offset(slot);
    if (off == 0u) {
        return WIM_ERR_BOUNDS;
    }
    return wim_reshdr_decode(hdr + off, WIM_RESHDR_SHORT_SIZE, out_words7);
}

WASM_EXPORT int32_t wim_header_validate(const uint8_t *hdr, uint32_t hdr_len) {
    uint32_t cb_size;
    uint32_t version;
    uint32_t flags;
    uint32_t part_number;
    uint32_t total_parts;
    uint32_t image_count;
    uint32_t boot_index;
    uint32_t comp_type;
    uint32_t comp_size;
    int32_t rc;

    if (hdr == NULL) {
        return WIM_ERR_NULL;
    }
    if (hdr_len < WIM_HEADER_SIZE) {
        return WIM_ERR_SIZE;
    }
    if (wim_tag_matches(hdr + WIM_OFF_TAG) == 0u) {
        return WIM_ERR_MAGIC;
    }
    cb_size = rd_le32(hdr + WIM_OFF_CBSIZE);
    if (cb_size != WIM_HEADER_SIZE) {
        return WIM_ERR_SIZE;
    }
    version = rd_le32(hdr + WIM_OFF_VERSION);
    if (wim_version_kind(version) == WIM_FMT_UNKNOWN) {
        return WIM_ERR_VERSION;
    }
    flags = rd_le32(hdr + WIM_OFF_FLAGS);
    comp_type = wim_detect_compression(flags);
    if (comp_type == WIM_COMPRESS_INVALID) {
        return WIM_ERR_FLAGS;
    }
    comp_size = rd_le32(hdr + WIM_OFF_COMPRESS_SIZE);
    if (comp_type != WIM_COMPRESS_NONE && comp_size == 0u) {
        return WIM_ERR_FLAGS;
    }
    part_number = rd_le16(hdr + WIM_OFF_PART_NUMBER);
    total_parts = rd_le16(hdr + WIM_OFF_TOTAL_PARTS);
    rc = wim_validate_spanned(flags, part_number, total_parts);
    if (rc != WIM_OK) {
        return rc;
    }
    image_count = rd_le32(hdr + WIM_OFF_IMAGE_COUNT);
    boot_index = rd_le32(hdr + WIM_OFF_BOOT_INDEX);
    if (boot_index > image_count) {
        return WIM_ERR_BOUNDS;
    }
    return WIM_OK;
}

WASM_EXPORT int32_t wim_header_decode_fields(const uint8_t *hdr,
                                             uint32_t hdr_len,
                                             uint32_t *out_words9,
                                             uint8_t *out_guid16) {
    int32_t rc;
    if (hdr == NULL || out_words9 == NULL || out_guid16 == NULL) {
        return WIM_ERR_NULL;
    }
    rc = wim_header_validate(hdr, hdr_len);
    if (rc != WIM_OK) {
        return rc;
    }

    /*
     * out_words9 layout:
     *   [0] cbSize (208)
     *   [1] version (0x00010D00 WIM or 0x00000E00 ESD)
     *   [2] flags
     *   [3] compression_type (NONE/XPRESS/LZX/LZMS)
     *   [4] compression_size
     *   [5] part_number
     *   [6] total_parts
     *   [7] image_count
     *   [8] boot_index
     */
    out_words9[0] = rd_le32(hdr + WIM_OFF_CBSIZE);
    out_words9[1] = rd_le32(hdr + WIM_OFF_VERSION);
    out_words9[2] = rd_le32(hdr + WIM_OFF_FLAGS);
    out_words9[3] = wim_detect_compression(out_words9[2]);
    out_words9[4] = rd_le32(hdr + WIM_OFF_COMPRESS_SIZE);
    out_words9[5] = rd_le16(hdr + WIM_OFF_PART_NUMBER);
    out_words9[6] = rd_le16(hdr + WIM_OFF_TOTAL_PARTS);
    out_words9[7] = rd_le32(hdr + WIM_OFF_IMAGE_COUNT);
    out_words9[8] = rd_le32(hdr + WIM_OFF_BOOT_INDEX);
    wim_copy(out_guid16, hdr + WIM_OFF_GUID, WIM_GUID_SIZE);
    return WIM_OK;
}

/* ---- Spanned pair & integrity helpers ---- */

WASM_EXPORT int32_t wim_check_spanned_pair(const uint8_t *hdr_a,
                                           uint32_t len_a,
                                           const uint8_t *hdr_b,
                                           uint32_t len_b) {
    int32_t rc;
    uint32_t total_a, total_b;
    uint32_t part_a, part_b;
    uint32_t ver_a, ver_b;

    if (hdr_a == NULL || hdr_b == NULL) {
        return WIM_ERR_NULL;
    }
    rc = wim_header_validate(hdr_a, len_a);
    if (rc != WIM_OK) {
        return rc;
    }
    rc = wim_header_validate(hdr_b, len_b);
    if (rc != WIM_OK) {
        return rc;
    }
    if (wim_equal(hdr_a + WIM_OFF_GUID, hdr_b + WIM_OFF_GUID,
                  WIM_GUID_SIZE) == 0u) {
        return WIM_ERR_GUID;
    }
    ver_a = rd_le32(hdr_a + WIM_OFF_VERSION);
    ver_b = rd_le32(hdr_b + WIM_OFF_VERSION);
    if (ver_a != ver_b) {
        return WIM_ERR_VERSION;
    }
    total_a = rd_le16(hdr_a + WIM_OFF_TOTAL_PARTS);
    total_b = rd_le16(hdr_b + WIM_OFF_TOTAL_PARTS);
    if (total_a != total_b || total_a < 2u) {
        return WIM_ERR_SPANNED;
    }
    part_a = rd_le16(hdr_a + WIM_OFF_PART_NUMBER);
    part_b = rd_le16(hdr_b + WIM_OFF_PART_NUMBER);
    if (part_a == part_b) {
        return WIM_ERR_SPANNED;
    }
    return WIM_OK;
}

WASM_EXPORT uint32_t wim_has_integrity(const uint8_t *hdr, uint32_t hdr_len) {
    uint32_t w_lo, w_hi, flags, orig_lo, orig_hi;
    if (hdr == NULL || hdr_len < WIM_HEADER_SIZE) {
        return 0u;
    }
    w_lo = rd_le32(hdr + WIM_OFF_RH_INTEGRITY + RH_OFF_FLAGS_AND_SIZE);
    w_hi = rd_le32(hdr + WIM_OFF_RH_INTEGRITY + RH_OFF_FLAGS_AND_SIZE + 4u);
    flags = (w_hi >> 24) & 0xFFu;
    orig_lo = rd_le32(hdr + WIM_OFF_RH_INTEGRITY + RH_OFF_ORIGINAL_SIZE);
    orig_hi = rd_le32(hdr + WIM_OFF_RH_INTEGRITY + RH_OFF_ORIGINAL_SIZE + 4u);
    if ((flags & RESHDR_FLAG_FREE) != 0u) {
        return 0u;
    }
    if ((w_lo == 0u && (w_hi & 0x00FFFFFFu) == 0u) ||
        (orig_lo == 0u && orig_hi == 0u)) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT int32_t wim_integrity_header_validate(const uint8_t *tbl,
                                                  uint32_t tbl_len,
                                                  uint32_t *out_words3) {
    uint32_t cb_size;
    uint32_t num_elems;
    uint32_t chunk_size;
    uint32_t expected_hashes;
    uint32_t max_elems;

    if (tbl == NULL || out_words3 == NULL) {
        return WIM_ERR_NULL;
    }
    if (tbl_len < WIM_INTEGRITY_HDR_SIZE) {
        return WIM_ERR_SIZE;
    }
    cb_size = rd_le32(tbl + 0u);
    num_elems = rd_le32(tbl + 4u);
    chunk_size = rd_le32(tbl + 8u);

    if (cb_size < WIM_INTEGRITY_HDR_SIZE || cb_size > tbl_len) {
        return WIM_ERR_INTEGRITY;
    }
    if (chunk_size == 0u) {
        return WIM_ERR_INTEGRITY;
    }
    /* Avoid 64-bit multiply: check num_elems * 20 == cb_size - 12 in 32-bit. */
    expected_hashes = cb_size - WIM_INTEGRITY_HDR_SIZE;
    max_elems = 0xFFFFFFFFu / WIM_SHA1_SIZE;
    if (num_elems > max_elems || (num_elems * WIM_SHA1_SIZE) != expected_hashes) {
        return WIM_ERR_INTEGRITY;
    }

    out_words3[0] = cb_size;
    out_words3[1] = num_elems;
    out_words3[2] = chunk_size;
    return WIM_OK;
}

WASM_EXPORT uint32_t wim_hash_equal(const uint8_t *a20, const uint8_t *b20) {
    if (a20 == NULL || b20 == NULL) {
        return 0u;
    }
    return wim_equal(a20, b20, WIM_SHA1_SIZE);
}
