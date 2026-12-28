/*
 * Standalone freestanding wasm32 VESA E-EDID 1.4 base block and CEA-861
 * (CTA-861) extension block parser and encoder.
 *
 * Standards / origins:
 *   - VESA Enhanced Extended Display Identification Data (E-EDID) Standard,
 *     Release A, Revision 2 (EDID 1.4): 128-byte base block
 *       * Header magic: 00 FF FF FF FF FF FF 00 (bytes 0..7)
 *       * Vendor & product ID: 3-letter PNP ID, product code, serial,
 *         manufacture week/year (+1990), EDID version/revision (bytes 8..19)
 *       * Basic display parameters & features: video input (digital/analog,
 *         bit depth, interface), physical size cm (or aspect ratio), gamma,
 *         DPMS / color space / feature flags (bytes 20..24)
 *       * Color characteristics: 10-bit CIE 1931 chromaticity (bytes 25..34)
 *       * Established timings I & II + manufacturer byte (bytes 35..37)
 *       * Standard timings: 8 x 2-byte entries (bytes 38..53)
 *       * 4 x 18-byte descriptor blocks (bytes 54..125):
 *           Detailed Timing Descriptors (DTD) and Display Descriptors
 *           (0xFC name, 0xFD range limits, 0xFE text, 0xFF serial, etc.)
 *       * Extension flag count (byte 126) and modulo-256 checksum (byte 127)
 *   - CEA-861 / CTA-861 (extension tag 0x02):
 *       * Revision, DTD offset, underscan/audio/YCbCr/native-DTD flags
 *       * Data Block Collection walker (audio, video/VIC, vendor OUI,
 *         speaker allocation, VESA DTC, extended tag)
 *       * Trailing 18-byte Detailed Timing Descriptors
 *       * Modulo-256 checksum
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version & status codes ---- */

#define EDID_ABI_VERSION          0x00010000u

#define EDID_OK                    0
#define EDID_ERR_NULL             (-1)
#define EDID_ERR_SHORT            (-2)
#define EDID_ERR_BAD_HEADER       (-3)
#define EDID_ERR_BAD_CHECKSUM     (-4)
#define EDID_ERR_BAD_VERSION      (-5)
#define EDID_ERR_BAD_PNP          (-6)
#define EDID_ERR_BAD_PARAM        (-7)
#define EDID_ERR_BAD_TAG          (-8)
#define EDID_ERR_BAD_OFFSET       (-9)
#define EDID_ERR_NOT_FOUND        (-10)
#define EDID_ERR_BUFFER_SMALL     (-11)

/* ---- VESA E-EDID 1.4 layout constants ---- */

#define EDID_BLOCK_SIZE           128u
#define EDID_HEADER_OFFSET        0u
#define EDID_HEADER_LEN           8u
#define EDID_MFG_ID_OFFSET        8u
#define EDID_PRODUCT_OFFSET       10u
#define EDID_SERIAL_OFFSET        12u
#define EDID_WEEK_OFFSET          16u
#define EDID_YEAR_OFFSET          17u
#define EDID_VERSION_OFFSET       18u
#define EDID_REVISION_OFFSET      19u
#define EDID_INPUT_OFFSET         20u
#define EDID_WIDTH_CM_OFFSET      21u
#define EDID_HEIGHT_CM_OFFSET     22u
#define EDID_GAMMA_OFFSET         23u
#define EDID_FEATURES_OFFSET      24u
#define EDID_CHROMA_OFFSET        25u
#define EDID_EST_TIMING_OFFSET    35u
#define EDID_STD_TIMING_OFFSET    38u
#define EDID_STD_TIMING_COUNT     8u
#define EDID_DESC_OFFSET          54u
#define EDID_DESC_SIZE            18u
#define EDID_DESC_COUNT           4u
#define EDID_EXT_COUNT_OFFSET     126u
#define EDID_CHECKSUM_OFFSET      127u

/* Display descriptor tags (bytes[0..2] == 0, byte[3] == tag) */
#define EDID_TAG_SERIAL           0xFFu
#define EDID_TAG_TEXT             0xFEu
#define EDID_TAG_RANGE_LIMITS     0xFDu
#define EDID_TAG_NAME             0xFCu
#define EDID_TAG_COLOR_POINT      0xFBu
#define EDID_TAG_STD_TIMING_EXT   0xFAu
#define EDID_TAG_DCM_DATA         0xF9u
#define EDID_TAG_CVT_TIMING       0xF8u
#define EDID_TAG_EST_TIMING_3     0xF7u
#define EDID_TAG_DUMMY            0x10u

/* Digital video input bit depths (byte 20 bits 6..4) */
#define EDID_BPC_UNDEF            0u
#define EDID_BPC_6                1u
#define EDID_BPC_8                2u
#define EDID_BPC_10               3u
#define EDID_BPC_12               4u
#define EDID_BPC_14               5u
#define EDID_BPC_16               6u
#define EDID_BPC_RESERVED         7u

/* Digital video interface types (byte 20 bits 3..0) */
#define EDID_IFACE_UNDEF          0u
#define EDID_IFACE_DVI            1u
#define EDID_IFACE_HDMI_A         2u
#define EDID_IFACE_HDMI_B         3u
#define EDID_IFACE_MDDI           4u
#define EDID_IFACE_DP             5u

/* Feature flags (byte 24) */
#define EDID_FEAT_CONTINUOUS      0x01u
#define EDID_FEAT_PREFERRED_TIM   0x02u
#define EDID_FEAT_SRGB            0x04u
#define EDID_FEAT_ACTIVE_OFF      0x20u
#define EDID_FEAT_SUSPEND         0x40u
#define EDID_FEAT_STANDBY         0x80u

/* Range limits offset flags (descriptor byte 4) */
#define EDID_RANGE_VMAX_OFF       0x01u
#define EDID_RANGE_VMIN_OFF       0x02u
#define EDID_RANGE_HMAX_OFF       0x04u
#define EDID_RANGE_HMIN_OFF       0x08u

/* Extension block tags */
#define EDID_EXT_TAG_CEA861       0x02u
#define EDID_EXT_TAG_VTB          0x10u
#define EDID_EXT_TAG_DI           0x40u
#define EDID_EXT_TAG_LS           0x50u
#define EDID_EXT_TAG_DPVL         0x60u
#define EDID_EXT_TAG_DISPLAYID    0x70u
#define EDID_EXT_TAG_BLOCK_MAP    0xF0u

/* CEA-861 flag bits (extension byte 3) */
#define CEA_FLAG_NATIVE_MASK      0x0Fu
#define CEA_FLAG_YCBCR422         0x10u
#define CEA_FLAG_YCBCR444         0x20u
#define CEA_FLAG_BASIC_AUDIO      0x40u
#define CEA_FLAG_UNDERSCAN        0x80u

/* CEA-861 data block tag codes (bits 7..5 of header byte) */
#define CEA_DB_AUDIO              1u
#define CEA_DB_VIDEO              2u
#define CEA_DB_VENDOR             3u
#define CEA_DB_SPEAKER            4u
#define CEA_DB_VESA_DTC           5u
#define CEA_DB_EXTENDED           7u

/* Well-known IEEE OUIs in CEA-861 vendor-specific data blocks */
#define CEA_OUI_HDMI_14           0x000C03u
#define CEA_OUI_HDMI_20           0xC45DD8u
#define CEA_OUI_AMD_FREESYNC      0x00001Au

/* Standard timing aspect ratio codes */
#define EDID_AR_16_10             0u
#define EDID_AR_4_3               1u
#define EDID_AR_5_4               2u
#define EDID_AR_16_9              3u

/* Established timing bit count (bytes 35..36 = 16 bits, byte 37 bit 7 = 1) */
#define EDID_EST_TIMING_COUNT     17u

/* ---- Data structures ---- */

typedef struct {
    DWORD width;
    DWORD height;
    DWORD refresh_hz;
    DWORD interlaced;
} edid_timing_t;

typedef struct {
    DWORD valid;
    DWORD rx; /* 10-bit CIE 1931 values (0..1023) */
    DWORD ry;
    DWORD gx;
    DWORD gy;
    DWORD bx;
    DWORD by;
    DWORD wx;
    DWORD wy;
} edid_chroma_t;

typedef struct {
    DWORD valid;
    DWORD pixel_clock_khz;
    DWORD h_active;
    DWORD h_blank;
    DWORD h_front_porch;
    DWORD h_sync_width;
    DWORD h_total;
    DWORD v_active;
    DWORD v_blank;
    DWORD v_front_porch;
    DWORD v_sync_width;
    DWORD v_total;
    DWORD h_size_mm;
    DWORD v_size_mm;
    DWORD h_border;
    DWORD v_border;
    DWORD flags;
    DWORD interlaced;
    DWORD refresh_mhz;
} edid_dtd_t;

typedef struct {
    DWORD valid;
    DWORD offset_flags;
    DWORD v_min_hz;
    DWORD v_max_hz;
    DWORD h_min_khz;
    DWORD h_max_khz;
    DWORD max_pixel_clock_mhz;
    DWORD timing_support_type;
} edid_range_limits_t;

typedef struct {
    DWORD header_valid;
    DWORD checksum_valid;
    BYTE  mfg_id[4];            /* 3 ASCII letters + NUL */
    WORD  mfg_raw;
    WORD  product_code;
    DWORD serial_number;
    DWORD mfg_week;             /* 0=unspec, 1..54=week, 255=model year */
    DWORD mfg_year;             /* byte[17] + 1990 */
    DWORD edid_version;
    DWORD edid_revision;
    DWORD input_byte;
    DWORD is_digital;
    DWORD color_bit_depth;      /* actual bits (6..16) or 0 if undef/analog */
    DWORD color_depth_code;     /* raw 3-bit code 0..7 */
    DWORD digital_interface;    /* 0..5 */
    DWORD width_cm;
    DWORD height_cm;
    DWORD gamma_hundredths;     /* e.g. 220 for 2.20, or 0 if 0xFF/DI-EXT */
    DWORD features;
    DWORD dpms_standby;
    DWORD dpms_suspend;
    DWORD dpms_active_off;
    DWORD srgb_default;
    DWORD preferred_timing_flag;
    DWORD continuous_timings;
    edid_chroma_t chroma;
    DWORD established_mask;     /* bits 0..16 for 17 standard VESA modes */
    DWORD std_timing_count;
    edid_timing_t std_timings[EDID_STD_TIMING_COUNT];
    DWORD dtd_count;
    edid_dtd_t dtds[EDID_DESC_COUNT];
    BYTE  monitor_name[14];     /* tag 0xFC, NUL-terminated */
    BYTE  serial_text[14];      /* tag 0xFF, NUL-terminated */
    BYTE  unspec_text[14];      /* tag 0xFE, NUL-terminated */
    edid_range_limits_t range_limits;
    DWORD ext_block_count;
} edid_base_info_t;

typedef struct {
    DWORD tag;
    DWORD revision;
    DWORD dtd_offset;
    DWORD flags;
    DWORD underscan;
    DWORD basic_audio;
    DWORD ycbcr_444;
    DWORD ycbcr_422;
    DWORD native_dtd_count;
    DWORD checksum_valid;
    DWORD data_block_count;
    DWORD dtd_count;
    DWORD has_hdmi_14;
    DWORD has_hdmi_20;
    DWORD audio_sad_count;
    DWORD video_vic_count;
} edid_cea_header_t;

typedef struct {
    DWORD tag;                  /* 1..5, or 7 for extended */
    DWORD extended_tag;         /* valid when tag == 7 */
    DWORD length;               /* payload length (excluding tag/len byte) */
    DWORD data_offset;          /* offset in 128-byte extension block */
    DWORD oui;                  /* 24-bit IEEE OUI when tag == 3 & len >= 3 */
} edid_cea_block_t;

/* ---- Static buffers (64 KiB wasm32 stack limit) ---- */

#define EDID_SCRATCH_CAP          8192u
#define EDID_MAX_CEA_BLOCKS       32u
#define EDID_MAX_CEA_VICS         64u

static BYTE g_edid_scratch[EDID_SCRATCH_CAP];
static edid_base_info_t g_edid_base;
static edid_dtd_t g_edid_dtd_tmp;
static edid_range_limits_t g_edid_range_tmp;
static edid_cea_header_t g_edid_cea_hdr;
static edid_cea_block_t g_edid_cea_blocks[EDID_MAX_CEA_BLOCKS];
static BYTE g_edid_cea_vics[EDID_MAX_CEA_VICS];
static BYTE g_edid_text_tmp[16];

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void edid_zero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

INTERNAL void edid_copy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL WORD edid_rd_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL WORD edid_rd_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD edid_rd_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void edid_wr_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void edid_wr_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void edid_wr_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

/* ---- Established timing table (bytes 35..37, 17 entries) ---- */

static const edid_timing_t g_est_timings[EDID_EST_TIMING_COUNT] = {
    /* Byte 35 (bits 7..0) */
    {  720u,  400u, 70u, 0u }, /* bit 7 */
    {  720u,  400u, 88u, 0u }, /* bit 6 */
    {  640u,  480u, 60u, 0u }, /* bit 5 */
    {  640u,  480u, 67u, 0u }, /* bit 4 */
    {  640u,  480u, 72u, 0u }, /* bit 3 */
    {  640u,  480u, 75u, 0u }, /* bit 2 */
    {  800u,  600u, 56u, 0u }, /* bit 1 */
    {  800u,  600u, 60u, 0u }, /* bit 0 */
    /* Byte 36 (bits 7..0) */
    {  800u,  600u, 72u, 0u }, /* bit 7 */
    {  800u,  600u, 75u, 0u }, /* bit 6 */
    {  832u,  624u, 75u, 0u }, /* bit 5 */
    { 1024u,  768u, 87u, 1u }, /* bit 4 (interlaced) */
    { 1024u,  768u, 60u, 0u }, /* bit 3 */
    { 1024u,  768u, 70u, 0u }, /* bit 2 */
    { 1024u,  768u, 75u, 0u }, /* bit 1 */
    { 1280u, 1024u, 75u, 0u }, /* bit 0 */
    /* Byte 37 (bit 7) */
    { 1152u,  870u, 75u, 0u }  /* bit 7 */
};

/* EDID 1.4 8-byte header magic */
static const BYTE g_edid_magic[EDID_HEADER_LEN] = {
    0x00u, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0x00u
};

/* ---- Scratch & ABI exports ---- */

WASM_EXPORT DWORD edid_get_abi_version(void) {
    return EDID_ABI_VERSION;
}

WASM_EXPORT BYTE *edid_get_scratch_ptr(void) {
    return g_edid_scratch;
}

WASM_EXPORT DWORD edid_get_scratch_size(void) {
    return EDID_SCRATCH_CAP;
}

WASM_EXPORT edid_base_info_t *edid_get_base_info_ptr(void) {
    return &g_edid_base;
}

WASM_EXPORT edid_dtd_t *edid_get_dtd_ptr(void) {
    return &g_edid_dtd_tmp;
}

WASM_EXPORT edid_range_limits_t *edid_get_range_limits_ptr(void) {
    return &g_edid_range_tmp;
}

WASM_EXPORT edid_cea_header_t *edid_get_cea_header_ptr(void) {
    return &g_edid_cea_hdr;
}

WASM_EXPORT edid_cea_block_t *edid_get_cea_blocks_ptr(void) {
    return g_edid_cea_blocks;
}

WASM_EXPORT BYTE *edid_get_cea_vics_ptr(void) {
    return g_edid_cea_vics;
}

WASM_EXPORT BYTE *edid_get_text_tmp_ptr(void) {
    return g_edid_text_tmp;
}

/* ---- Header magic & checksum ---- */

WASM_EXPORT LONG edid_check_header(const BYTE *block, DWORD len) {
    DWORD i;
    if (block == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_HEADER_LEN) {
        return EDID_ERR_SHORT;
    }
    for (i = 0; i < EDID_HEADER_LEN; i++) {
        if (block[i] != g_edid_magic[i]) {
            return EDID_ERR_BAD_HEADER;
        }
    }
    return EDID_OK;
}

WASM_EXPORT LONG edid_write_header(BYTE *block, DWORD len) {
    DWORD i;
    if (block == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_HEADER_LEN) {
        return EDID_ERR_SHORT;
    }
    for (i = 0; i < EDID_HEADER_LEN; i++) {
        block[i] = g_edid_magic[i];
    }
    return EDID_OK;
}

WASM_EXPORT BYTE edid_compute_checksum(const BYTE *block) {
    DWORD sum = 0;
    DWORD i;
    if (block == NULL) {
        return 0;
    }
    for (i = 0; i < EDID_CHECKSUM_OFFSET; i++) {
        sum += block[i];
    }
    return (BYTE)((256u - (sum & 0xFFu)) & 0xFFu);
}

WASM_EXPORT LONG edid_verify_checksum(const BYTE *block, DWORD len) {
    DWORD sum = 0;
    DWORD i;
    if (block == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_BLOCK_SIZE) {
        return EDID_ERR_SHORT;
    }
    for (i = 0; i < EDID_BLOCK_SIZE; i++) {
        sum += block[i];
    }
    if ((sum & 0xFFu) != 0u) {
        return EDID_ERR_BAD_CHECKSUM;
    }
    return EDID_OK;
}

WASM_EXPORT LONG edid_write_checksum(BYTE *block, DWORD len) {
    if (block == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_BLOCK_SIZE) {
        return EDID_ERR_SHORT;
    }
    block[EDID_CHECKSUM_OFFSET] = edid_compute_checksum(block);
    return EDID_OK;
}

/* ---- 3-letter PNP manufacturer ID (packed 5-bit big-endian ASCII) ---- */

WASM_EXPORT LONG edid_decode_pnp_id(WORD raw_be, BYTE *out4) {
    DWORD c0, c1, c2;
    if (out4 == NULL) {
        return EDID_ERR_NULL;
    }
    c0 = (DWORD)((raw_be >> 10) & 0x1Fu);
    c1 = (DWORD)((raw_be >> 5) & 0x1Fu);
    c2 = (DWORD)(raw_be & 0x1Fu);
    if (c0 < 1u || c0 > 26u || c1 < 1u || c1 > 26u || c2 < 1u || c2 > 26u) {
        out4[0] = '?';
        out4[1] = '?';
        out4[2] = '?';
        out4[3] = 0;
        return EDID_ERR_BAD_PNP;
    }
    out4[0] = (BYTE)('A' + (c0 - 1u));
    out4[1] = (BYTE)('A' + (c1 - 1u));
    out4[2] = (BYTE)('A' + (c2 - 1u));
    out4[3] = 0;
    return EDID_OK;
}

WASM_EXPORT LONG edid_encode_pnp_id(BYTE c0, BYTE c1, BYTE c2) {
    DWORD v0, v1, v2;
    if (c0 >= 'a' && c0 <= 'z') { c0 = (BYTE)(c0 - ('a' - 'A')); }
    if (c1 >= 'a' && c1 <= 'z') { c1 = (BYTE)(c1 - ('a' - 'A')); }
    if (c2 >= 'a' && c2 <= 'z') { c2 = (BYTE)(c2 - ('a' - 'A')); }
    if (c0 < 'A' || c0 > 'Z' || c1 < 'A' || c1 > 'Z' || c2 < 'A' || c2 > 'Z') {
        return EDID_ERR_BAD_PNP;
    }
    v0 = (DWORD)(c0 - 'A' + 1u);
    v1 = (DWORD)(c1 - 'A' + 1u);
    v2 = (DWORD)(c2 - 'A' + 1u);
    return (LONG)((v0 << 10) | (v1 << 5) | v2);
}

WASM_EXPORT LONG edid_get_pnp_id(const BYTE *block, DWORD len, BYTE *out4) {
    WORD raw;
    if (block == NULL || out4 == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_MFG_ID_OFFSET + 2u) {
        return EDID_ERR_SHORT;
    }
    raw = edid_rd_be16(block + EDID_MFG_ID_OFFSET);
    return edid_decode_pnp_id(raw, out4);
}

WASM_EXPORT LONG edid_set_pnp_id(BYTE *block, DWORD len, BYTE c0, BYTE c1, BYTE c2) {
    LONG enc;
    if (block == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_MFG_ID_OFFSET + 2u) {
        return EDID_ERR_SHORT;
    }
    enc = edid_encode_pnp_id(c0, c1, c2);
    if (enc < 0) {
        return enc;
    }
    edid_wr_be16(block + EDID_MFG_ID_OFFSET, (WORD)enc);
    return EDID_OK;
}

/* ---- Digital bit depth helper ---- */

INTERNAL DWORD edid_bpc_from_code(DWORD code) {
    switch (code & 0x07u) {
        case EDID_BPC_6:  return 6u;
        case EDID_BPC_8:  return 8u;
        case EDID_BPC_10: return 10u;
        case EDID_BPC_12: return 12u;
        case EDID_BPC_14: return 14u;
        case EDID_BPC_16: return 16u;
        default:          return 0u;
    }
}

WASM_EXPORT DWORD edid_bits_per_color(BYTE input_byte) {
    if ((input_byte & 0x80u) == 0u) {
        return 0u;
    }
    return edid_bpc_from_code((DWORD)((input_byte >> 4) & 0x07u));
}

WASM_EXPORT DWORD edid_digital_interface(BYTE input_byte) {
    if ((input_byte & 0x80u) == 0u) {
        return EDID_IFACE_UNDEF;
    }
    return (DWORD)(input_byte & 0x0Fu);
}

/* ---- CIE 1931 10-bit chromaticity decode/encode ---- */

INTERNAL void edid_decode_chroma_internal(const BYTE *b25, edid_chroma_t *out) {
    BYTE lo_rg = b25[0];
    BYTE lo_bw = b25[1];

    out->valid = 1u;
    out->rx = ((DWORD)b25[2] << 2) | (DWORD)((lo_rg >> 6) & 0x03u);
    out->ry = ((DWORD)b25[3] << 2) | (DWORD)((lo_rg >> 4) & 0x03u);
    out->gx = ((DWORD)b25[4] << 2) | (DWORD)((lo_rg >> 2) & 0x03u);
    out->gy = ((DWORD)b25[5] << 2) | (DWORD)(lo_rg & 0x03u);
    out->bx = ((DWORD)b25[6] << 2) | (DWORD)((lo_bw >> 6) & 0x03u);
    out->by = ((DWORD)b25[7] << 2) | (DWORD)((lo_bw >> 4) & 0x03u);
    out->wx = ((DWORD)b25[8] << 2) | (DWORD)((lo_bw >> 2) & 0x03u);
    out->wy = ((DWORD)b25[9] << 2) | (DWORD)(lo_bw & 0x03u);
}

WASM_EXPORT LONG edid_decode_chroma(const BYTE *block, DWORD len, edid_chroma_t *out) {
    if (block == NULL || out == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_CHROMA_OFFSET + 10u) {
        return EDID_ERR_SHORT;
    }
    edid_decode_chroma_internal(block + EDID_CHROMA_OFFSET, out);
    return EDID_OK;
}

WASM_EXPORT LONG edid_encode_chroma(
    BYTE *block, DWORD len,
    DWORD rx, DWORD ry, DWORD gx, DWORD gy,
    DWORD bx, DWORD by, DWORD wx, DWORD wy
) {
    BYTE *b25;
    if (block == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_CHROMA_OFFSET + 10u) {
        return EDID_ERR_SHORT;
    }
    if (rx > 1023u || ry > 1023u || gx > 1023u || gy > 1023u ||
        bx > 1023u || by > 1023u || wx > 1023u || wy > 1023u) {
        return EDID_ERR_BAD_PARAM;
    }
    b25 = block + EDID_CHROMA_OFFSET;
    b25[0] = (BYTE)(((rx & 0x03u) << 6) | ((ry & 0x03u) << 4) |
                    ((gx & 0x03u) << 2) | (gy & 0x03u));
    b25[1] = (BYTE)(((bx & 0x03u) << 6) | ((by & 0x03u) << 4) |
                    ((wx & 0x03u) << 2) | (wy & 0x03u));
    b25[2] = (BYTE)((rx >> 2) & 0xFFu);
    b25[3] = (BYTE)((ry >> 2) & 0xFFu);
    b25[4] = (BYTE)((gx >> 2) & 0xFFu);
    b25[5] = (BYTE)((gy >> 2) & 0xFFu);
    b25[6] = (BYTE)((bx >> 2) & 0xFFu);
    b25[7] = (BYTE)((by >> 2) & 0xFFu);
    b25[8] = (BYTE)((wx >> 2) & 0xFFu);
    b25[9] = (BYTE)((wy >> 2) & 0xFFu);
    return EDID_OK;
}

/* Convert 10-bit CIE coord (0..1023) to ten-thousandths (0..9990) */
WASM_EXPORT DWORD edid_chroma_to_e4(DWORD v10) {
    if (v10 > 1023u) {
        v10 = 1023u;
    }
    return (v10 * 10000u + 512u) / 1024u;
}

/* ---- Established timings ---- */

WASM_EXPORT DWORD edid_get_established_mask(const BYTE *block, DWORD len) {
    DWORD mask = 0u;
    DWORD i;
    BYTE b35, b36, b37;
    if (block == NULL || len < EDID_EST_TIMING_OFFSET + 3u) {
        return 0u;
    }
    b35 = block[EDID_EST_TIMING_OFFSET];
    b36 = block[EDID_EST_TIMING_OFFSET + 1u];
    b37 = block[EDID_EST_TIMING_OFFSET + 2u];
    for (i = 0; i < 8u; i++) {
        if ((b35 & (1u << (7u - i))) != 0u) {
            mask |= (1u << i);
        }
        if ((b36 & (1u << (7u - i))) != 0u) {
            mask |= (1u << (8u + i));
        }
    }
    if ((b37 & 0x80u) != 0u) {
        mask |= (1u << 16u);
    }
    return mask;
}

WASM_EXPORT LONG edid_get_established_timing(DWORD index, edid_timing_t *out) {
    if (out == NULL) {
        return EDID_ERR_NULL;
    }
    if (index >= EDID_EST_TIMING_COUNT) {
        return EDID_ERR_BAD_PARAM;
    }
    edid_copy(out, &g_est_timings[index], sizeof(*out));
    return EDID_OK;
}

/* ---- Standard timings (8 x 2-byte entries at bytes 38..53) ---- */

WASM_EXPORT LONG edid_decode_std_timing(
    BYTE b0, BYTE b1, DWORD edid_ver, DWORD edid_rev, edid_timing_t *out
) {
    DWORD width, height, ar, refresh;
    if (out == NULL) {
        return EDID_ERR_NULL;
    }
    if (b0 == 0x01u && b1 == 0x01u) {
        edid_zero(out, sizeof(*out));
        return EDID_ERR_NOT_FOUND;
    }
    if (b0 == 0x00u && b1 == 0x00u) {
        edid_zero(out, sizeof(*out));
        return EDID_ERR_NOT_FOUND;
    }
    width = ((DWORD)b0 + 31u) * 8u;
    ar = (DWORD)((b1 >> 6) & 0x03u);
    switch (ar) {
        case EDID_AR_16_10:
            if (edid_ver < 1u || (edid_ver == 1u && edid_rev < 3u)) {
                height = width; /* 1:1 prior to EDID 1.3 */
            } else {
                height = (width * 10u) / 16u;
            }
            break;
        case EDID_AR_4_3:
            height = (width * 3u) / 4u;
            break;
        case EDID_AR_5_4:
            height = (width * 4u) / 5u;
            break;
        case EDID_AR_16_9:
        default:
            height = (width * 9u) / 16u;
            break;
    }
    refresh = (DWORD)(b1 & 0x3Fu) + 60u;
    out->width = width;
    out->height = height;
    out->refresh_hz = refresh;
    out->interlaced = 0u;
    return EDID_OK;
}

WASM_EXPORT LONG edid_encode_std_timing(
    DWORD width, DWORD aspect_code, DWORD refresh_hz, BYTE *out2
) {
    if (out2 == NULL) {
        return EDID_ERR_NULL;
    }
    if (width < 248u || width > 2288u || (width % 8u) != 0u) {
        return EDID_ERR_BAD_PARAM;
    }
    if (aspect_code > 3u) {
        return EDID_ERR_BAD_PARAM;
    }
    if (refresh_hz < 60u || refresh_hz > 123u) {
        return EDID_ERR_BAD_PARAM;
    }
    out2[0] = (BYTE)((width / 8u) - 31u);
    out2[1] = (BYTE)((aspect_code << 6) | (refresh_hz - 60u));
    return EDID_OK;
}

/* ---- 18-byte Detailed Timing Descriptor (DTD) ---- */

WASM_EXPORT LONG edid_parse_dtd(const BYTE *desc18, edid_dtd_t *out) {
    DWORD pclk_raw;
    QWORD num, den;
    if (desc18 == NULL || out == NULL) {
        return EDID_ERR_NULL;
    }
    edid_zero(out, sizeof(*out));
    pclk_raw = (DWORD)edid_rd_le16(desc18);
    if (pclk_raw == 0u) {
        return EDID_ERR_BAD_TAG; /* Not a DTD: monitor/display descriptor */
    }
    out->valid = 1u;
    out->pixel_clock_khz = pclk_raw * 10u;

    out->h_active = (DWORD)desc18[2] | ((DWORD)(desc18[4] & 0xF0u) << 4);
    out->h_blank  = (DWORD)desc18[3] | ((DWORD)(desc18[4] & 0x0Fu) << 8);
    out->v_active = (DWORD)desc18[5] | ((DWORD)(desc18[7] & 0xF0u) << 4);
    out->v_blank  = (DWORD)desc18[6] | ((DWORD)(desc18[7] & 0x0Fu) << 8);

    out->h_front_porch = (DWORD)desc18[8] | ((DWORD)(desc18[11] & 0xC0u) << 2);
    out->h_sync_width  = (DWORD)desc18[9] | ((DWORD)(desc18[11] & 0x30u) << 4);
    out->v_front_porch = (DWORD)((desc18[10] >> 4) & 0x0Fu) |
                         ((DWORD)(desc18[11] & 0x0Cu) << 2);
    out->v_sync_width  = (DWORD)(desc18[10] & 0x0Fu) |
                         ((DWORD)(desc18[11] & 0x03u) << 4);

    out->h_size_mm = (DWORD)desc18[12] | ((DWORD)(desc18[14] & 0xF0u) << 4);
    out->v_size_mm = (DWORD)desc18[13] | ((DWORD)(desc18[14] & 0x0Fu) << 8);
    out->h_border  = (DWORD)desc18[15];
    out->v_border  = (DWORD)desc18[16];
    out->flags     = (DWORD)desc18[17];
    out->interlaced = (out->flags & 0x80u) ? 1u : 0u;

    out->h_total = out->h_active + out->h_blank;
    out->v_total = out->v_active + out->v_blank;
    if (out->h_total > 0u && out->v_total > 0u) {
        num = (QWORD)out->pixel_clock_khz * 1000000ULL;
        den = (QWORD)out->h_total * (QWORD)out->v_total;
        out->refresh_mhz = (DWORD)(num / den);
    }
    return EDID_OK;
}

WASM_EXPORT LONG edid_encode_dtd(
    BYTE *desc18,
    DWORD pixel_clock_khz,
    DWORD h_active, DWORD h_blank, DWORD h_front_porch, DWORD h_sync_width,
    DWORD v_active, DWORD v_blank, DWORD v_front_porch, DWORD v_sync_width,
    DWORD h_size_mm, DWORD v_size_mm,
    BYTE h_border, BYTE v_border, BYTE flags
) {
    DWORD pclk_raw;
    if (desc18 == NULL) {
        return EDID_ERR_NULL;
    }
    pclk_raw = pixel_clock_khz / 10u;
    if (pclk_raw == 0u || pclk_raw > 65535u) {
        return EDID_ERR_BAD_PARAM;
    }
    if (h_active > 4095u || h_blank > 4095u ||
        v_active > 4095u || v_blank > 4095u ||
        h_front_porch > 1023u || h_sync_width > 1023u ||
        v_front_porch > 63u || v_sync_width > 63u ||
        h_size_mm > 4095u || v_size_mm > 4095u) {
        return EDID_ERR_BAD_PARAM;
    }
    edid_wr_le16(desc18, (WORD)pclk_raw);
    desc18[2]  = (BYTE)(h_active & 0xFFu);
    desc18[3]  = (BYTE)(h_blank & 0xFFu);
    desc18[4]  = (BYTE)(((h_active >> 4) & 0xF0u) | ((h_blank >> 8) & 0x0Fu));
    desc18[5]  = (BYTE)(v_active & 0xFFu);
    desc18[6]  = (BYTE)(v_blank & 0xFFu);
    desc18[7]  = (BYTE)(((v_active >> 4) & 0xF0u) | ((v_blank >> 8) & 0x0Fu));
    desc18[8]  = (BYTE)(h_front_porch & 0xFFu);
    desc18[9]  = (BYTE)(h_sync_width & 0xFFu);
    desc18[10] = (BYTE)(((v_front_porch & 0x0Fu) << 4) | (v_sync_width & 0x0Fu));
    desc18[11] = (BYTE)((((h_front_porch >> 8) & 0x03u) << 6) |
                        (((h_sync_width >> 8) & 0x03u) << 4) |
                        (((v_front_porch >> 4) & 0x03u) << 2) |
                        ((v_sync_width >> 4) & 0x03u));
    desc18[12] = (BYTE)(h_size_mm & 0xFFu);
    desc18[13] = (BYTE)(v_size_mm & 0xFFu);
    desc18[14] = (BYTE)(((h_size_mm >> 4) & 0xF0u) | ((v_size_mm >> 8) & 0x0Fu));
    desc18[15] = h_border;
    desc18[16] = v_border;
    desc18[17] = flags;
    return EDID_OK;
}

/* ---- Monitor / Display descriptors (0xFC name, 0xFD range, 0xFF serial) ---- */

WASM_EXPORT LONG edid_extract_desc_text(const BYTE *desc18, BYTE *out14) {
    DWORD i;
    DWORD len = 0u;
    if (desc18 == NULL || out14 == NULL) {
        return EDID_ERR_NULL;
    }
    if (desc18[0] != 0u || desc18[1] != 0u || desc18[2] != 0u) {
        return EDID_ERR_BAD_TAG;
    }
    for (i = 0; i < 13u; i++) {
        BYTE ch = desc18[5u + i];
        if (ch == 0x0Au || ch == 0x00u) {
            break;
        }
        out14[len++] = ch;
    }
    while (len > 0u && out14[len - 1u] == 0x20u) {
        len--;
    }
    out14[len] = 0;
    return (LONG)len;
}

WASM_EXPORT LONG edid_encode_desc_text(BYTE *desc18, BYTE tag, const BYTE *text, DWORD text_len) {
    DWORD i;
    if (desc18 == NULL || (text == NULL && text_len > 0u)) {
        return EDID_ERR_NULL;
    }
    if (tag != EDID_TAG_NAME && tag != EDID_TAG_SERIAL && tag != EDID_TAG_TEXT) {
        return EDID_ERR_BAD_TAG;
    }
    if (text_len > 13u) {
        text_len = 13u;
    }
    desc18[0] = 0x00u;
    desc18[1] = 0x00u;
    desc18[2] = 0x00u;
    desc18[3] = tag;
    desc18[4] = 0x00u;
    for (i = 0; i < 13u; i++) {
        if (i < text_len) {
            desc18[5u + i] = text[i];
        } else if (i == text_len) {
            desc18[5u + i] = 0x0Au;
        } else {
            desc18[5u + i] = 0x20u;
        }
    }
    return EDID_OK;
}

WASM_EXPORT LONG edid_parse_range_limits(const BYTE *desc18, edid_range_limits_t *out) {
    DWORD off_flags;
    if (desc18 == NULL || out == NULL) {
        return EDID_ERR_NULL;
    }
    edid_zero(out, sizeof(*out));
    if (desc18[0] != 0u || desc18[1] != 0u || desc18[2] != 0u ||
        desc18[3] != EDID_TAG_RANGE_LIMITS) {
        return EDID_ERR_BAD_TAG;
    }
    off_flags = (DWORD)desc18[4];
    out->valid = 1u;
    out->offset_flags = off_flags;
    out->v_min_hz = (DWORD)desc18[5] + ((off_flags & EDID_RANGE_VMIN_OFF) ? 255u : 0u);
    out->v_max_hz = (DWORD)desc18[6] + ((off_flags & EDID_RANGE_VMAX_OFF) ? 255u : 0u);
    out->h_min_khz = (DWORD)desc18[7] + ((off_flags & EDID_RANGE_HMIN_OFF) ? 255u : 0u);
    out->h_max_khz = (DWORD)desc18[8] + ((off_flags & EDID_RANGE_HMAX_OFF) ? 255u : 0u);
    out->max_pixel_clock_mhz = (DWORD)desc18[9] * 10u;
    out->timing_support_type = (DWORD)desc18[10];
    return EDID_OK;
}

WASM_EXPORT LONG edid_encode_range_limits(
    BYTE *desc18,
    DWORD v_min_hz, DWORD v_max_hz,
    DWORD h_min_khz, DWORD h_max_khz,
    DWORD max_pixel_clock_mhz,
    BYTE timing_support_type
) {
    BYTE off_flags = 0u;
    DWORD i;
    if (desc18 == NULL) {
        return EDID_ERR_NULL;
    }
    if (v_min_hz > 510u || v_max_hz > 510u ||
        h_min_khz > 510u || h_max_khz > 510u ||
        max_pixel_clock_mhz > 2550u) {
        return EDID_ERR_BAD_PARAM;
    }
    if (v_max_hz > 255u) { off_flags |= EDID_RANGE_VMAX_OFF; v_max_hz -= 255u; }
    if (v_min_hz > 255u) { off_flags |= EDID_RANGE_VMIN_OFF; v_min_hz -= 255u; }
    if (h_max_khz > 255u) { off_flags |= EDID_RANGE_HMAX_OFF; h_max_khz -= 255u; }
    if (h_min_khz > 255u) { off_flags |= EDID_RANGE_HMIN_OFF; h_min_khz -= 255u; }

    desc18[0] = 0x00u;
    desc18[1] = 0x00u;
    desc18[2] = 0x00u;
    desc18[3] = EDID_TAG_RANGE_LIMITS;
    desc18[4] = off_flags;
    desc18[5] = (BYTE)v_min_hz;
    desc18[6] = (BYTE)v_max_hz;
    desc18[7] = (BYTE)h_min_khz;
    desc18[8] = (BYTE)h_max_khz;
    desc18[9] = (BYTE)(max_pixel_clock_mhz / 10u);
    desc18[10] = timing_support_type;
    for (i = 11u; i < 18u; i++) {
        desc18[i] = (i == 11u) ? 0x0Au : 0x20u;
    }
    return EDID_OK;
}

/* ---- Full 128-byte EDID 1.4 base block parser ---- */

WASM_EXPORT LONG edid_parse_base(const BYTE *block, DWORD len, edid_base_info_t *out) {
    DWORD i;
    BYTE gamma_byte;
    if (block == NULL || out == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_BLOCK_SIZE) {
        return EDID_ERR_SHORT;
    }
    edid_zero(out, sizeof(*out));

    out->header_valid = (edid_check_header(block, len) == EDID_OK) ? 1u : 0u;
    out->checksum_valid = (edid_verify_checksum(block, len) == EDID_OK) ? 1u : 0u;
    if (!out->header_valid) {
        return EDID_ERR_BAD_HEADER;
    }

    out->mfg_raw = edid_rd_be16(block + EDID_MFG_ID_OFFSET);
    (void)edid_decode_pnp_id(out->mfg_raw, out->mfg_id);
    out->product_code = edid_rd_le16(block + EDID_PRODUCT_OFFSET);
    out->serial_number = edid_rd_le32(block + EDID_SERIAL_OFFSET);
    out->mfg_week = (DWORD)block[EDID_WEEK_OFFSET];
    out->mfg_year = (DWORD)block[EDID_YEAR_OFFSET] + 1990u;
    out->edid_version = (DWORD)block[EDID_VERSION_OFFSET];
    out->edid_revision = (DWORD)block[EDID_REVISION_OFFSET];

    out->input_byte = (DWORD)block[EDID_INPUT_OFFSET];
    out->is_digital = (out->input_byte & 0x80u) ? 1u : 0u;
    if (out->is_digital) {
        out->color_depth_code = (out->input_byte >> 4) & 0x07u;
        out->color_bit_depth = edid_bpc_from_code(out->color_depth_code);
        out->digital_interface = out->input_byte & 0x0Fu;
    } else {
        out->color_depth_code = 0u;
        out->color_bit_depth = 0u;
        out->digital_interface = EDID_IFACE_UNDEF;
    }

    out->width_cm = (DWORD)block[EDID_WIDTH_CM_OFFSET];
    out->height_cm = (DWORD)block[EDID_HEIGHT_CM_OFFSET];

    gamma_byte = block[EDID_GAMMA_OFFSET];
    out->gamma_hundredths = (gamma_byte == 0xFFu) ? 0u : ((DWORD)gamma_byte + 100u);

    out->features = (DWORD)block[EDID_FEATURES_OFFSET];
    out->dpms_standby = (out->features & EDID_FEAT_STANDBY) ? 1u : 0u;
    out->dpms_suspend = (out->features & EDID_FEAT_SUSPEND) ? 1u : 0u;
    out->dpms_active_off = (out->features & EDID_FEAT_ACTIVE_OFF) ? 1u : 0u;
    out->srgb_default = (out->features & EDID_FEAT_SRGB) ? 1u : 0u;
    out->preferred_timing_flag = (out->features & EDID_FEAT_PREFERRED_TIM) ? 1u : 0u;
    out->continuous_timings = (out->features & EDID_FEAT_CONTINUOUS) ? 1u : 0u;

    edid_decode_chroma_internal(block + EDID_CHROMA_OFFSET, &out->chroma);

    out->established_mask = edid_get_established_mask(block, len);

    for (i = 0; i < EDID_STD_TIMING_COUNT; i++) {
        BYTE b0 = block[EDID_STD_TIMING_OFFSET + i * 2u];
        BYTE b1 = block[EDID_STD_TIMING_OFFSET + i * 2u + 1u];
        edid_timing_t t;
        if (edid_decode_std_timing(b0, b1, out->edid_version, out->edid_revision, &t) == EDID_OK) {
            edid_copy(&out->std_timings[out->std_timing_count++], &t, sizeof(t));
        }
    }

    for (i = 0; i < EDID_DESC_COUNT; i++) {
        const BYTE *d = block + EDID_DESC_OFFSET + i * EDID_DESC_SIZE;
        if (d[0] != 0u || d[1] != 0u) {
            edid_dtd_t dtd;
            if (edid_parse_dtd(d, &dtd) == EDID_OK) {
                edid_copy(&out->dtds[out->dtd_count++], &dtd, sizeof(dtd));
            }
        } else if (d[2] == 0u) {
            switch (d[3]) {
                case EDID_TAG_NAME:
                    (void)edid_extract_desc_text(d, out->monitor_name);
                    break;
                case EDID_TAG_SERIAL:
                    (void)edid_extract_desc_text(d, out->serial_text);
                    break;
                case EDID_TAG_TEXT:
                    (void)edid_extract_desc_text(d, out->unspec_text);
                    break;
                case EDID_TAG_RANGE_LIMITS:
                    (void)edid_parse_range_limits(d, &out->range_limits);
                    break;
                default:
                    break;
            }
        }
    }

    out->ext_block_count = (DWORD)block[EDID_EXT_COUNT_OFFSET];
    if (!out->checksum_valid) {
        return EDID_ERR_BAD_CHECKSUM;
    }
    return EDID_OK;
}

/* Convenience wrapper parsing directly into g_edid_base */
WASM_EXPORT LONG edid_parse_base_scratch(DWORD len) {
    if (len > EDID_SCRATCH_CAP) {
        return EDID_ERR_BUFFER_SMALL;
    }
    return edid_parse_base(g_edid_scratch, len, &g_edid_base);
}

/* ---- Find descriptor text by tag in a 128-byte base block ---- */

WASM_EXPORT LONG edid_find_desc_text(const BYTE *block, DWORD len, BYTE tag, BYTE *out14) {
    DWORD i;
    if (block == NULL || out14 == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_BLOCK_SIZE) {
        return EDID_ERR_SHORT;
    }
    for (i = 0; i < EDID_DESC_COUNT; i++) {
        const BYTE *d = block + EDID_DESC_OFFSET + i * EDID_DESC_SIZE;
        if (d[0] == 0u && d[1] == 0u && d[2] == 0u && d[3] == tag) {
            return edid_extract_desc_text(d, out14);
        }
    }
    return EDID_ERR_NOT_FOUND;
}

/* ---- Base block field accessors for fast JS inspection ---- */

WASM_EXPORT DWORD edid_base_product_code(void) { return (DWORD)g_edid_base.product_code; }
WASM_EXPORT DWORD edid_base_serial(void)       { return g_edid_base.serial_number; }
WASM_EXPORT DWORD edid_base_mfg_week(void)     { return g_edid_base.mfg_week; }
WASM_EXPORT DWORD edid_base_mfg_year(void)     { return g_edid_base.mfg_year; }
WASM_EXPORT DWORD edid_base_version(void)      { return g_edid_base.edid_version; }
WASM_EXPORT DWORD edid_base_revision(void)     { return g_edid_base.edid_revision; }
WASM_EXPORT DWORD edid_base_is_digital(void)   { return g_edid_base.is_digital; }
WASM_EXPORT DWORD edid_base_bit_depth(void)    { return g_edid_base.color_bit_depth; }
WASM_EXPORT DWORD edid_base_interface(void)    { return g_edid_base.digital_interface; }
WASM_EXPORT DWORD edid_base_width_cm(void)     { return g_edid_base.width_cm; }
WASM_EXPORT DWORD edid_base_height_cm(void)    { return g_edid_base.height_cm; }
WASM_EXPORT DWORD edid_base_gamma_100(void)    { return g_edid_base.gamma_hundredths; }
WASM_EXPORT DWORD edid_base_features(void)     { return g_edid_base.features; }
WASM_EXPORT DWORD edid_base_est_mask(void)     { return g_edid_base.established_mask; }
WASM_EXPORT DWORD edid_base_std_count(void)    { return g_edid_base.std_timing_count; }
WASM_EXPORT DWORD edid_base_dtd_count(void)    { return g_edid_base.dtd_count; }
WASM_EXPORT DWORD edid_base_ext_count(void)    { return g_edid_base.ext_block_count; }
WASM_EXPORT BYTE *edid_base_mfg_ptr(void)      { return g_edid_base.mfg_id; }
WASM_EXPORT BYTE *edid_base_name_ptr(void)     { return g_edid_base.monitor_name; }
WASM_EXPORT BYTE *edid_base_serial_ptr(void)   { return g_edid_base.serial_text; }

WASM_EXPORT edid_dtd_t *edid_base_dtd_ptr(DWORD index) {
    if (index >= g_edid_base.dtd_count) {
        return NULL;
    }
    return &g_edid_base.dtds[index];
}

/* ---- CEA-861 / CTA-861 extension block parser & header writer ---- */

WASM_EXPORT LONG edid_parse_cea861(
    const BYTE *ext, DWORD len,
    edid_cea_header_t *hdr,
    edid_cea_block_t *blocks, DWORD max_blocks,
    BYTE *vics, DWORD max_vics
) {
    DWORD d, off, flags;
    if (ext == NULL || hdr == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_BLOCK_SIZE) {
        return EDID_ERR_SHORT;
    }
    edid_zero(hdr, sizeof(*hdr));
    if (ext[0] != EDID_EXT_TAG_CEA861) {
        return EDID_ERR_BAD_TAG;
    }

    hdr->tag = (DWORD)ext[0];
    hdr->revision = (DWORD)ext[1];
    d = (DWORD)ext[2];
    hdr->dtd_offset = d;
    flags = (DWORD)ext[3];
    hdr->flags = flags;
    hdr->underscan = (flags & CEA_FLAG_UNDERSCAN) ? 1u : 0u;
    hdr->basic_audio = (flags & CEA_FLAG_BASIC_AUDIO) ? 1u : 0u;
    hdr->ycbcr_444 = (flags & CEA_FLAG_YCBCR444) ? 1u : 0u;
    hdr->ycbcr_422 = (flags & CEA_FLAG_YCBCR422) ? 1u : 0u;
    hdr->native_dtd_count = flags & CEA_FLAG_NATIVE_MASK;
    hdr->checksum_valid = (edid_verify_checksum(ext, len) == EDID_OK) ? 1u : 0u;

    if (d != 0u && (d < 4u || d > EDID_CHECKSUM_OFFSET)) {
        return EDID_ERR_BAD_OFFSET;
    }

    /* Walk CEA-861 Data Block Collection at bytes 4..(d-1) */
    off = 4u;
    while (d > 4u && off < d) {
        BYTE b = ext[off];
        DWORD tag = (DWORD)((b >> 5) & 0x07u);
        DWORD blk_len = (DWORD)(b & 0x1Fu);
        DWORD data_off = off + 1u;
        DWORD i;

        if (data_off + blk_len > d) {
            return EDID_ERR_BAD_OFFSET;
        }
        if (blocks != NULL && hdr->data_block_count < max_blocks) {
            edid_cea_block_t *cb = &blocks[hdr->data_block_count];
            edid_zero(cb, sizeof(*cb));
            cb->tag = tag;
            cb->length = blk_len;
            cb->data_offset = data_off;
            if (tag == CEA_DB_EXTENDED && blk_len >= 1u) {
                cb->extended_tag = (DWORD)ext[data_off];
            } else if (tag == CEA_DB_VENDOR && blk_len >= 3u) {
                cb->oui = (DWORD)ext[data_off]
                        | ((DWORD)ext[data_off + 1u] << 8)
                        | ((DWORD)ext[data_off + 2u] << 16);
                if (cb->oui == CEA_OUI_HDMI_14) {
                    hdr->has_hdmi_14 = 1u;
                } else if (cb->oui == CEA_OUI_HDMI_20) {
                    hdr->has_hdmi_20 = 1u;
                }
            }
        } else if (tag == CEA_DB_VENDOR && blk_len >= 3u) {
            DWORD oui = (DWORD)ext[data_off]
                      | ((DWORD)ext[data_off + 1u] << 8)
                      | ((DWORD)ext[data_off + 2u] << 16);
            if (oui == CEA_OUI_HDMI_14) {
                hdr->has_hdmi_14 = 1u;
            } else if (oui == CEA_OUI_HDMI_20) {
                hdr->has_hdmi_20 = 1u;
            }
        }

        if (tag == CEA_DB_AUDIO) {
            hdr->audio_sad_count += (blk_len / 3u);
        } else if (tag == CEA_DB_VIDEO) {
            for (i = 0; i < blk_len; i++) {
                BYTE vic = (BYTE)(ext[data_off + i] & 0x7Fu);
                if (vics != NULL && hdr->video_vic_count < max_vics) {
                    vics[hdr->video_vic_count] = vic;
                }
                hdr->video_vic_count++;
            }
        }

        hdr->data_block_count++;
        off = data_off + blk_len;
    }

    /* Count valid trailing 18-byte DTDs starting at d */
    if (d >= 4u) {
        off = d;
        while (off + EDID_DESC_SIZE <= EDID_CHECKSUM_OFFSET) {
            if (ext[off] == 0u && ext[off + 1u] == 0u) {
                break;
            }
            hdr->dtd_count++;
            off += EDID_DESC_SIZE;
        }
    }

    if (!hdr->checksum_valid) {
        return EDID_ERR_BAD_CHECKSUM;
    }
    return EDID_OK;
}

WASM_EXPORT LONG edid_parse_cea861_scratch(DWORD len) {
    if (len > EDID_SCRATCH_CAP) {
        return EDID_ERR_BUFFER_SMALL;
    }
    return edid_parse_cea861(
        g_edid_scratch, len,
        &g_edid_cea_hdr,
        g_edid_cea_blocks, EDID_MAX_CEA_BLOCKS,
        g_edid_cea_vics, EDID_MAX_CEA_VICS
    );
}

WASM_EXPORT LONG edid_write_cea861_header(
    BYTE *ext, DWORD len, BYTE revision, BYTE dtd_offset, BYTE flags
) {
    if (ext == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_BLOCK_SIZE) {
        return EDID_ERR_SHORT;
    }
    if (dtd_offset != 0u && (dtd_offset < 4u || dtd_offset > EDID_CHECKSUM_OFFSET)) {
        return EDID_ERR_BAD_OFFSET;
    }
    ext[0] = EDID_EXT_TAG_CEA861;
    ext[1] = revision;
    ext[2] = dtd_offset;
    ext[3] = flags;
    return EDID_OK;
}

WASM_EXPORT LONG edid_build_sample_base(
    BYTE *out, DWORD len,
    BYTE mfg0, BYTE mfg1, BYTE mfg2,
    WORD product_code, DWORD serial,
    BYTE week, BYTE year_offset,
    BYTE bpc_code, BYTE iface_code,
    BYTE width_cm, BYTE height_cm, BYTE gamma_byte, BYTE features,
    const BYTE *name, DWORD name_len
) {
    BYTE *d;
    LONG rc;
    if (out == NULL) {
        return EDID_ERR_NULL;
    }
    if (len < EDID_BLOCK_SIZE) {
        return EDID_ERR_SHORT;
    }
    edid_zero(out, EDID_BLOCK_SIZE);
    (void)edid_write_header(out, len);
    rc = edid_set_pnp_id(out, len, mfg0, mfg1, mfg2);
    if (rc != EDID_OK) {
        return rc;
    }
    edid_wr_le16(out + EDID_PRODUCT_OFFSET, product_code);
    edid_wr_le32(out + EDID_SERIAL_OFFSET, serial);
    out[EDID_WEEK_OFFSET] = week;
    out[EDID_YEAR_OFFSET] = year_offset;
    out[EDID_VERSION_OFFSET] = 1u;
    out[EDID_REVISION_OFFSET] = 4u;
    out[EDID_INPUT_OFFSET] = (BYTE)(0x80u | ((bpc_code & 0x07u) << 4) | (iface_code & 0x0Fu));
    out[EDID_WIDTH_CM_OFFSET] = width_cm;
    out[EDID_HEIGHT_CM_OFFSET] = height_cm;
    out[EDID_GAMMA_OFFSET] = gamma_byte;
    out[EDID_FEATURES_OFFSET] = features;

    /* Default sRGB chromaticity (10-bit CIE 1931) */
    (void)edid_encode_chroma(
        out, len,
        655u, 338u, /* Red   (0.640, 0.330) */
        307u, 614u, /* Green (0.300, 0.600) */
        154u,  61u, /* Blue  (0.150, 0.060) */
        320u, 337u  /* White (0.3127, 0.3290) */
    );

    /* Unused standard timing slots initialized to 0x01, 0x01 */
    {
        DWORD i;
        for (i = 0; i < EDID_STD_TIMING_COUNT; i++) {
            out[EDID_STD_TIMING_OFFSET + i * 2u] = 0x01u;
            out[EDID_STD_TIMING_OFFSET + i * 2u + 1u] = 0x01u;
        }
    }

    /* Slot 0: 1920x1080@60Hz CVT-RB/CEA-861 (148.5 MHz) */
    d = out + EDID_DESC_OFFSET;
    (void)edid_encode_dtd(
        d, 148500u,
        1920u, 280u, 88u, 44u,
        1080u,  45u,  4u,  5u,
        527u, 296u, 0u, 0u, 0x1Eu
    );
    /* Slot 1: range limits */
    (void)edid_encode_range_limits(d + 18u, 48u, 144u, 30u, 160u, 300u, 0x01u);
    /* Slot 2: monitor name */
    if (name != NULL && name_len > 0u) {
        (void)edid_encode_desc_text(d + 36u, EDID_TAG_NAME, name, name_len);
    } else {
        (void)edid_encode_desc_text(d + 36u, EDID_TAG_NAME, (const BYTE *)"VIBEOS", 6u);
    }
    /* Slot 3: dummy descriptor */
    d[54u] = 0x00u; d[55u] = 0x00u; d[56u] = 0x00u;
    d[57u] = EDID_TAG_DUMMY; d[58u] = 0x00u;

    (void)edid_write_checksum(out, len);
    return EDID_OK;
}
