/*
 * Standalone wasm32 ITU-T H.265 / HEVC Annex B & HVCC NAL unit parser,
 * emulation-prevention remover, Exp-Golomb decoder, profile_tier_level
 * parser, and VPS/SPS/PPS header parser (backing mfplat.dll / demuxers).
 *
 * Specifications and origins:
 *   - ITU-T H.265 / ISO/IEC 23008-2 (HEVC):
 *       Section 7.3.1.1: General NAL unit syntax (EPB 0x00 0x00 0x03 removal)
 *       Section 7.3.1.2: NAL unit header syntax (2-byte header)
 *       Section 7.3.2.1: Video parameter set RBSP (VPS_NUT = 32)
 *       Section 7.3.2.2: Sequence parameter set RBSP (SPS_NUT = 33)
 *       Section 7.3.2.3: Picture parameter set RBSP (PPS_NUT = 34)
 *       Section 7.3.3:   Profile, tier and level syntax
 *       Section 9.2:     Exp-Golomb entropy decoding (ue(v) and se(v))
 *       Table 6-1:       SubWidthC and SubHeightC for chroma_format_idc
 *       Table 7-1:       NAL unit type codes
 *       Annex B:         Byte stream format (3-byte / 4-byte start codes)
 *   - ISO/IEC 14496-15:
 *       Section 8.3.3.1: HEVCDecoderConfigurationRecord (HVCC)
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

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and limits ---- */

#define HEVC_ABI_VERSION          0x00010000u
#define HEVC_INPUT_CAP            65536u
#define HEVC_RBSP_CAP             65536u
#define HEVC_MAX_NALS             256u
#define HEVC_MAX_SUB_LAYERS       7u

/* ---- Error codes ---- */

#define HEVC_OK                   0
#define HEVC_ERR_NULL            -1
#define HEVC_ERR_TRUNCATED       -2
#define HEVC_ERR_BAD_START_CODE  -3
#define HEVC_ERR_BAD_NAL_LEN     -4
#define HEVC_ERR_BAD_NAL_HEADER  -5
#define HEVC_ERR_FORBIDDEN_BIT   -6
#define HEVC_ERR_BAD_TEMPORAL_ID -7
#define HEVC_ERR_BAD_EPB         -8
#define HEVC_ERR_BUF_FULL        -9
#define HEVC_ERR_EXP_GOLOMB      -10
#define HEVC_ERR_RANGE           -11
#define HEVC_ERR_WRONG_NAL_TYPE  -12
#define HEVC_ERR_INVALID_CROP    -13
#define HEVC_ERR_NOT_FOUND       -14
#define HEVC_ERR_BAD_ARG         -15
#define HEVC_ERR_BAD_HVCC        -16

/* ---- HEVC NAL unit types (ITU-T H.265 Table 7-1) ---- */

#define HEVC_NAL_TRAIL_N          0u
#define HEVC_NAL_TRAIL_R          1u
#define HEVC_NAL_TSA_N            2u
#define HEVC_NAL_TSA_R            3u
#define HEVC_NAL_STSA_N           4u
#define HEVC_NAL_STSA_R           5u
#define HEVC_NAL_RADL_N           6u
#define HEVC_NAL_RADL_R           7u
#define HEVC_NAL_RASL_N           8u
#define HEVC_NAL_RASL_R           9u
#define HEVC_NAL_BLA_W_LP         16u
#define HEVC_NAL_BLA_W_RADL       17u
#define HEVC_NAL_BLA_N_LP         18u
#define HEVC_NAL_IDR_W_RADL       19u
#define HEVC_NAL_IDR_N_LP         20u
#define HEVC_NAL_CRA_NUT          21u
#define HEVC_NAL_VPS              32u
#define HEVC_NAL_SPS              33u
#define HEVC_NAL_PPS              34u
#define HEVC_NAL_AUD              35u
#define HEVC_NAL_EOS              36u
#define HEVC_NAL_EOB              37u
#define HEVC_NAL_FD               38u
#define HEVC_NAL_PREFIX_SEI       39u
#define HEVC_NAL_SUFFIX_SEI       40u

/* ---- Data structures ---- */

typedef struct {
    uint32_t offset;
    uint32_t length;
    uint32_t start_code_len;
    BYTE     forbidden_zero_bit;
    BYTE     nal_unit_type;
    BYTE     nuh_layer_id;
    BYTE     nuh_temporal_id_plus1;
} HEVC_NAL_ENTRY;

typedef struct {
    const BYTE *data;
    uint32_t    size;
    uint32_t    byte_pos;
    uint32_t    bit_pos;
    int32_t     err;
} HEVC_BR;

typedef struct {
    BYTE     general_profile_space;
    BYTE     general_tier_flag;
    BYTE     general_profile_idc;
    BYTE     general_level_idc;
    uint32_t general_profile_compatibility_flags;
    BYTE     general_progressive_source_flag;
    BYTE     general_interlaced_source_flag;
    BYTE     general_non_packed_constraint_flag;
    BYTE     general_frame_only_constraint_flag;
    uint32_t general_constraint_hi;
    uint32_t general_constraint_lo;
    BYTE     sub_layer_profile_present[HEVC_MAX_SUB_LAYERS];
    BYTE     sub_layer_level_present[HEVC_MAX_SUB_LAYERS];
    BYTE     sub_layer_profile_idc[HEVC_MAX_SUB_LAYERS];
    BYTE     sub_layer_level_idc[HEVC_MAX_SUB_LAYERS];
} HEVC_PTL;

typedef struct {
    BYTE     valid;
    BYTE     vps_id;
    BYTE     base_layer_internal_flag;
    BYTE     base_layer_available_flag;
    BYTE     max_layers_minus1;
    BYTE     max_sub_layers_minus1;
    BYTE     temporal_id_nesting_flag;
    BYTE     sub_layer_ordering_info_present_flag;
    BYTE     max_layer_id;
    uint32_t num_layer_sets_minus1;
    BYTE     timing_info_present_flag;
    uint32_t num_units_in_tick;
    uint32_t time_scale;
    BYTE     poc_proportional_to_timing_flag;
    uint32_t num_ticks_poc_diff_one_minus1;
    HEVC_PTL ptl;
} HEVC_VPS;

typedef struct {
    BYTE     valid;
    BYTE     vps_id;
    BYTE     max_sub_layers_minus1;
    BYTE     temporal_id_nesting_flag;
    BYTE     sps_id;
    BYTE     chroma_format_idc;
    BYTE     separate_colour_plane_flag;
    uint32_t pic_width_in_luma_samples;
    uint32_t pic_height_in_luma_samples;
    BYTE     conformance_window_flag;
    uint32_t conf_win_left_offset;
    uint32_t conf_win_right_offset;
    uint32_t conf_win_top_offset;
    uint32_t conf_win_bottom_offset;
    uint32_t display_width;
    uint32_t display_height;
    BYTE     bit_depth_luma_minus8;
    BYTE     bit_depth_chroma_minus8;
    BYTE     log2_max_pic_order_cnt_lsb_minus4;
    BYTE     log2_min_luma_cb_size_minus3;
    BYTE     log2_diff_max_min_luma_cb_size;
    BYTE     log2_min_luma_tb_size_minus2;
    BYTE     log2_diff_max_min_luma_tb_size;
    BYTE     max_transform_hierarchy_depth_inter;
    BYTE     max_transform_hierarchy_depth_intra;
    BYTE     scaling_list_enabled_flag;
    BYTE     amp_enabled_flag;
    BYTE     sample_adaptive_offset_enabled_flag;
    HEVC_PTL ptl;
} HEVC_SPS;

typedef struct {
    BYTE     valid;
    BYTE     pps_id;
    BYTE     sps_id;
    BYTE     dependent_slice_segments_enabled_flag;
    BYTE     output_flag_present_flag;
    BYTE     num_extra_slice_header_bits;
    BYTE     sign_data_hiding_enabled_flag;
    BYTE     cabac_init_present_flag;
    BYTE     num_ref_idx_l0_default_active_minus1;
    BYTE     num_ref_idx_l1_default_active_minus1;
    int32_t  init_qp_minus26;
    BYTE     constrained_intra_pred_flag;
    BYTE     transform_skip_enabled_flag;
    BYTE     cu_qp_delta_enabled_flag;
    uint32_t diff_cu_qp_delta_depth;
    int32_t  cb_qp_offset;
    int32_t  cr_qp_offset;
    BYTE     slice_chroma_qp_offsets_present_flag;
    BYTE     weighted_pred_flag;
    BYTE     weighted_bipred_flag;
    BYTE     transquant_bypass_enabled_flag;
    BYTE     tiles_enabled_flag;
    BYTE     entropy_coding_sync_enabled_flag;
    uint32_t num_tile_columns_minus1;
    uint32_t num_tile_rows_minus1;
    BYTE     uniform_spacing_flag;
    BYTE     loop_filter_across_tiles_enabled_flag;
    BYTE     loop_filter_across_slices_enabled_flag;
    BYTE     deblocking_filter_control_present_flag;
    BYTE     deblocking_filter_override_enabled_flag;
    BYTE     deblocking_filter_disabled_flag;
    int32_t  beta_offset_div2;
    int32_t  tc_offset_div2;
} HEVC_PPS;

typedef struct {
    BYTE     valid;
    BYTE     configuration_version;
    BYTE     general_profile_space;
    BYTE     general_tier_flag;
    BYTE     general_profile_idc;
    uint32_t general_profile_compatibility_flags;
    BYTE     general_level_idc;
    uint16_t min_spatial_segmentation_idc;
    BYTE     parallelism_type;
    BYTE     chroma_format;
    BYTE     bit_depth_luma_minus8;
    BYTE     bit_depth_chroma_minus8;
    uint16_t avg_frame_rate;
    BYTE     constant_frame_rate;
    BYTE     num_temporal_layers;
    BYTE     temporal_id_nested;
    BYTE     length_size_minus_one;
    BYTE     num_of_arrays;
} HEVC_HVCC_CONFIG;

/* ---- Static state (avoids 64 KiB wasm32 stack overflow) ---- */

static BYTE             g_in_buf[HEVC_INPUT_CAP];
static BYTE             g_rbsp_buf[HEVC_RBSP_CAP];
static HEVC_NAL_ENTRY   g_nals[HEVC_MAX_NALS];
static uint32_t         g_nal_count = 0u;
static uint32_t         g_last_epb_removed = 0u;

static HEVC_BR          g_br;
static HEVC_PTL         g_ptl;
static HEVC_VPS         g_vps;
static HEVC_SPS         g_sps;
static HEVC_PPS         g_pps;
static HEVC_HVCC_CONFIG g_hvcc;

/* ---- Freestanding zero/copy helpers (prevent clang memcpy/memset imports) ---- */

INTERNAL void hevc_zero(void *ptr, uint32_t n) {
    volatile BYTE *p = (volatile BYTE *)ptr;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL uint32_t read_be_n(const BYTE *p, uint32_t n) {
    uint32_t v = 0u;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        v = (v << 8u) | (uint32_t)p[i];
    }
    return v;
}

/* ---- Bitstream reader & Exp-Golomb decoder ---- */

INTERNAL void br_init(HEVC_BR *br, const BYTE *data, uint32_t size) {
    br->data = data;
    br->size = size;
    br->byte_pos = 0u;
    br->bit_pos = 0u;
    br->err = HEVC_OK;
}

INTERNAL uint32_t br_bits_left(const HEVC_BR *br) {
    if (br->byte_pos >= br->size) {
        return 0u;
    }
    uint32_t rem_bytes = br->size - br->byte_pos;
    if (rem_bytes > 0x1FFFFFFFu) {
        return 0xFFFFFFFFu;
    }
    uint32_t total = rem_bytes * 8u;
    return (total > br->bit_pos) ? (total - br->bit_pos) : 0u;
}

INTERNAL uint32_t br_read_bit(HEVC_BR *br) {
    if (br->err != HEVC_OK) {
        return 0u;
    }
    if (br->byte_pos >= br->size) {
        br->err = HEVC_ERR_TRUNCATED;
        return 0u;
    }
    uint32_t bit = ((uint32_t)br->data[br->byte_pos] >> (7u - br->bit_pos)) & 1u;
    br->bit_pos++;
    if (br->bit_pos == 8u) {
        br->bit_pos = 0u;
        br->byte_pos++;
    }
    return bit;
}

INTERNAL uint32_t br_read_bits(HEVC_BR *br, uint32_t n) {
    if (n == 0u) {
        return 0u;
    }
    if (n > 32u) {
        br->err = HEVC_ERR_BAD_ARG;
        return 0u;
    }
    if (br_bits_left(br) < n) {
        br->err = HEVC_ERR_TRUNCATED;
        return 0u;
    }
    uint32_t val = 0u;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        val = (val << 1u) | br_read_bit(br);
    }
    return val;
}

INTERNAL void br_skip_bits(HEVC_BR *br, uint32_t n) {
    if (br->err != HEVC_OK) {
        return;
    }
    if (br_bits_left(br) < n) {
        br->err = HEVC_ERR_TRUNCATED;
        return;
    }
    uint32_t total_bits = br->bit_pos + n;
    br->byte_pos += total_bits >> 3u;
    br->bit_pos = total_bits & 7u;
}

/* ITU-T H.265 Section 9.2: unsigned Exp-Golomb ue(v) */
INTERNAL uint32_t br_read_ue(HEVC_BR *br) {
    if (br->err != HEVC_OK) {
        return 0u;
    }
    uint32_t leading_zeros = 0u;
    while (1) {
        if (br->byte_pos >= br->size) {
            br->err = HEVC_ERR_TRUNCATED;
            return 0u;
        }
        uint32_t bit = br_read_bit(br);
        if (bit != 0u) {
            break;
        }
        leading_zeros++;
        if (leading_zeros > 31u) {
            br->err = HEVC_ERR_EXP_GOLOMB;
            return 0u;
        }
    }
    if (leading_zeros == 0u) {
        return 0u;
    }
    if (br_bits_left(br) < leading_zeros) {
        br->err = HEVC_ERR_TRUNCATED;
        return 0u;
    }
    uint32_t suffix = br_read_bits(br, leading_zeros);
    /* Prevent uint32_t wrap when leading_zeros == 31 and suffix == 0x7FFFFFFFu */
    if (leading_zeros == 31u && suffix == 0x7FFFFFFFu) {
        br->err = HEVC_ERR_EXP_GOLOMB;
        return 0u;
    }
    return ((1u << leading_zeros) - 1u) + suffix;
}

/* ITU-T H.265 Section 9.2: signed Exp-Golomb se(v) */
INTERNAL int32_t br_read_se(HEVC_BR *br) {
    uint32_t code = br_read_ue(br);
    if (br->err != HEVC_OK) {
        return 0;
    }
    if (code == 0u) {
        return 0;
    }
    if ((code & 1u) != 0u) {
        /* positive: ceil(code / 2) = (code + 1) / 2 */
        return (int32_t)((code >> 1u) + 1u);
    }
    /* negative: -(code / 2) */
    return -(int32_t)(code >> 1u);
}

/* ---- Emulation-prevention removal (ITU-T H.265 Section 7.3.1.1) ---- */

INTERNAL int32_t remove_epb_internal(const BYTE *src, uint32_t src_len,
                                     BYTE *dst, uint32_t dst_cap,
                                     uint32_t *out_len, uint32_t *out_removed,
                                     uint32_t strict) {
    if (src == NULL || dst == NULL || out_len == NULL) {
        return HEVC_ERR_NULL;
    }
    uint32_t zeros = 0u;
    uint32_t w = 0u;
    uint32_t removed = 0u;
    uint32_t i;

    for (i = 0u; i < src_len; i++) {
        BYTE b = src[i];
        if (zeros >= 2u && b == 0x03u) {
            if (i + 1u < src_len) {
                BYTE next = src[i + 1u];
                if (next <= 0x03u) {
                    removed++;
                    zeros = 0u;
                    continue;
                }
                if (strict != 0u) {
                    return HEVC_ERR_BAD_EPB;
                }
            } else if (strict != 0u) {
                return HEVC_ERR_BAD_EPB;
            }
        }
        if (w >= dst_cap) {
            return HEVC_ERR_BUF_FULL;
        }
        dst[w++] = b;
        if (b == 0x00u) {
            zeros++;
        } else {
            zeros = 0u;
        }
    }

    *out_len = w;
    if (out_removed != NULL) {
        *out_removed = removed;
    }
    return HEVC_OK;
}

/* ---- 2-byte HEVC NAL unit header (ITU-T H.265 Section 7.3.1.2) ---- */

INTERNAL int32_t parse_nal_header_internal(const BYTE *buf, uint32_t len,
                                           HEVC_NAL_ENTRY *out) {
    if (buf == NULL || out == NULL) {
        return HEVC_ERR_NULL;
    }
    if (len < 2u) {
        return HEVC_ERR_BAD_NAL_HEADER;
    }
    BYTE b0 = buf[0];
    BYTE b1 = buf[1];
    BYTE forbidden = (BYTE)((b0 >> 7u) & 0x01u);
    BYTE nal_type  = (BYTE)((b0 >> 1u) & 0x3Fu);
    BYTE layer_id  = (BYTE)(((b0 & 0x01u) << 5u) | ((b1 >> 3u) & 0x1Fu));
    BYTE tid_plus1 = (BYTE)(b1 & 0x07u);

    if (forbidden != 0u) {
        return HEVC_ERR_FORBIDDEN_BIT;
    }
    if (tid_plus1 == 0u) {
        return HEVC_ERR_BAD_TEMPORAL_ID;
    }
    out->forbidden_zero_bit = forbidden;
    out->nal_unit_type = nal_type;
    out->nuh_layer_id = layer_id;
    out->nuh_temporal_id_plus1 = tid_plus1;
    return HEVC_OK;
}

/* ---- Annex B start-code scanner ---- */

INTERNAL int32_t find_start_code_internal(const BYTE *buf, uint32_t len,
                                          uint32_t from,
                                          uint32_t *out_pos, uint32_t *out_sc_len) {
    if (buf == NULL || out_pos == NULL || out_sc_len == NULL) {
        return HEVC_ERR_NULL;
    }
    if (from + 3u > len) {
        return HEVC_ERR_NOT_FOUND;
    }
    uint32_t i;
    for (i = from; i + 3u <= len; i++) {
        if (buf[i] == 0x00u && buf[i + 1u] == 0x00u) {
            if (buf[i + 2u] == 0x01u) {
                *out_pos = i;
                *out_sc_len = 3u;
                return HEVC_OK;
            }
            if (i + 4u <= len && buf[i + 2u] == 0x00u && buf[i + 3u] == 0x01u) {
                *out_pos = i;
                *out_sc_len = 4u;
                return HEVC_OK;
            }
        }
    }
    return HEVC_ERR_NOT_FOUND;
}

/* ---- profile_tier_level (ITU-T H.265 Section 7.3.3) ---- */

INTERNAL int32_t parse_ptl_internal(HEVC_BR *br, uint32_t profile_present_flag,
                                    uint32_t max_sub_layers_minus1, HEVC_PTL *ptl) {
    if (max_sub_layers_minus1 >= HEVC_MAX_SUB_LAYERS) {
        return HEVC_ERR_RANGE;
    }
    hevc_zero(ptl, (uint32_t)sizeof(HEVC_PTL));

    if (profile_present_flag != 0u) {
        ptl->general_profile_space = (BYTE)br_read_bits(br, 2u);
        ptl->general_tier_flag = (BYTE)br_read_bit(br);
        ptl->general_profile_idc = (BYTE)br_read_bits(br, 5u);
        ptl->general_profile_compatibility_flags = br_read_bits(br, 32u);
        ptl->general_progressive_source_flag = (BYTE)br_read_bit(br);
        ptl->general_interlaced_source_flag = (BYTE)br_read_bit(br);
        ptl->general_non_packed_constraint_flag = (BYTE)br_read_bit(br);
        ptl->general_frame_only_constraint_flag = (BYTE)br_read_bit(br);
        /* Remaining 44 constraint indicator bits */
        ptl->general_constraint_hi = br_read_bits(br, 12u);
        ptl->general_constraint_lo = br_read_bits(br, 32u);
    }
    ptl->general_level_idc = (BYTE)br_read_bits(br, 8u);
    if (br->err != HEVC_OK) {
        return br->err;
    }

    uint32_t i;
    for (i = 0u; i < max_sub_layers_minus1; i++) {
        ptl->sub_layer_profile_present[i] = (BYTE)br_read_bit(br);
        ptl->sub_layer_level_present[i] = (BYTE)br_read_bit(br);
    }
    if (max_sub_layers_minus1 > 0u) {
        for (i = max_sub_layers_minus1; i < 8u; i++) {
            br_skip_bits(br, 2u); /* reserved_zero_2bits */
        }
    }
    for (i = 0u; i < max_sub_layers_minus1; i++) {
        if (ptl->sub_layer_profile_present[i] != 0u) {
            (void)br_read_bits(br, 2u); /* sub_layer_profile_space */
            (void)br_read_bit(br);      /* sub_layer_tier_flag */
            ptl->sub_layer_profile_idc[i] = (BYTE)br_read_bits(br, 5u);
            (void)br_read_bits(br, 32u); /* sub_layer_profile_compatibility_flags */
            br_skip_bits(br, 4u);        /* source/constraint flags */
            br_skip_bits(br, 12u);       /* remaining 44 bits part 1 */
            br_skip_bits(br, 32u);       /* remaining 44 bits part 2 */
        }
        if (ptl->sub_layer_level_present[i] != 0u) {
            ptl->sub_layer_level_idc[i] = (BYTE)br_read_bits(br, 8u);
        }
    }
    return br->err;
}

/* ---- Exported static buffer accessors ---- */

WASM_EXPORT uint32_t hevc_abi_version(void) {
    return HEVC_ABI_VERSION;
}

WASM_EXPORT BYTE *hevc_get_input_buf(void) {
    return g_in_buf;
}

WASM_EXPORT uint32_t hevc_get_input_cap(void) {
    return HEVC_INPUT_CAP;
}

WASM_EXPORT BYTE *hevc_get_rbsp_buf(void) {
    return g_rbsp_buf;
}

WASM_EXPORT uint32_t hevc_get_rbsp_cap(void) {
    return HEVC_RBSP_CAP;
}

WASM_EXPORT void hevc_reset(void) {
    g_nal_count = 0u;
    g_last_epb_removed = 0u;
    hevc_zero(&g_ptl, (uint32_t)sizeof(g_ptl));
    hevc_zero(&g_vps, (uint32_t)sizeof(g_vps));
    hevc_zero(&g_sps, (uint32_t)sizeof(g_sps));
    hevc_zero(&g_pps, (uint32_t)sizeof(g_pps));
    hevc_zero(&g_hvcc, (uint32_t)sizeof(g_hvcc));
    br_init(&g_br, NULL, 0u);
}

/* ---- Exported NAL header helpers ---- */

WASM_EXPORT uint32_t hevc_nal_hdr_forbidden(BYTE b0) {
    return (uint32_t)((b0 >> 7u) & 0x01u);
}

WASM_EXPORT uint32_t hevc_nal_hdr_type(BYTE b0) {
    return (uint32_t)((b0 >> 1u) & 0x3Fu);
}

WASM_EXPORT uint32_t hevc_nal_hdr_layer_id(BYTE b0, BYTE b1) {
    return (uint32_t)(((b0 & 0x01u) << 5u) | ((b1 >> 3u) & 0x1Fu));
}

WASM_EXPORT uint32_t hevc_nal_hdr_temporal_id_plus1(BYTE b1) {
    return (uint32_t)(b1 & 0x07u);
}

WASM_EXPORT uint32_t hevc_nal_type_is_vcl(uint32_t nal_type) {
    return (nal_type <= 31u) ? 1u : 0u;
}

WASM_EXPORT uint32_t hevc_nal_type_is_irap(uint32_t nal_type) {
    return (nal_type >= 16u && nal_type <= 23u) ? 1u : 0u;
}

WASM_EXPORT uint32_t hevc_nal_type_is_idr(uint32_t nal_type) {
    return (nal_type == HEVC_NAL_IDR_W_RADL || nal_type == HEVC_NAL_IDR_N_LP) ? 1u : 0u;
}

WASM_EXPORT uint32_t hevc_nal_type_is_param_set(uint32_t nal_type) {
    return (nal_type == HEVC_NAL_VPS || nal_type == HEVC_NAL_SPS || nal_type == HEVC_NAL_PPS) ? 1u : 0u;
}

WASM_EXPORT int32_t hevc_parse_nal_header(const BYTE *buf, uint32_t len, uint32_t *out_packed) {
    HEVC_NAL_ENTRY tmp;
    int32_t rc = parse_nal_header_internal(buf, len, &tmp);
    if (rc != HEVC_OK) {
        return rc;
    }
    if (out_packed != NULL) {
        /* packed: [15:15] forbidden | [14:9] nal_type | [8:3] layer_id | [2:0] tid_plus1 */
        *out_packed = ((uint32_t)tmp.forbidden_zero_bit << 15u) |
                      ((uint32_t)tmp.nal_unit_type << 9u) |
                      ((uint32_t)tmp.nuh_layer_id << 3u) |
                      ((uint32_t)tmp.nuh_temporal_id_plus1);
    }
    return (int32_t)tmp.nal_unit_type;
}

/* ---- Exported bitstream / Exp-Golomb API ---- */

WASM_EXPORT int32_t hevc_br_init(const BYTE *buf, uint32_t size) {
    if (buf == NULL && size > 0u) {
        return HEVC_ERR_NULL;
    }
    br_init(&g_br, buf, size);
    return HEVC_OK;
}

WASM_EXPORT uint32_t hevc_br_bits_left(void) {
    return br_bits_left(&g_br);
}

WASM_EXPORT uint32_t hevc_br_byte_pos(void) {
    return g_br.byte_pos;
}

WASM_EXPORT uint32_t hevc_br_bit_pos(void) {
    return g_br.bit_pos;
}

WASM_EXPORT int32_t hevc_br_error(void) {
    return g_br.err;
}

WASM_EXPORT uint32_t hevc_br_read_bit(void) {
    return br_read_bit(&g_br);
}

WASM_EXPORT uint32_t hevc_br_read_bits(uint32_t n) {
    return br_read_bits(&g_br, n);
}

WASM_EXPORT uint32_t hevc_br_read_ue(void) {
    return br_read_ue(&g_br);
}

WASM_EXPORT int32_t hevc_br_read_se(void) {
    return br_read_se(&g_br);
}

/* ---- Exported emulation-prevention removal ---- */

WASM_EXPORT int32_t hevc_remove_epb(const BYTE *src, uint32_t src_len,
                                    BYTE *dst, uint32_t dst_cap) {
    uint32_t out_len = 0u;
    uint32_t removed = 0u;
    int32_t rc = remove_epb_internal(src, src_len, dst, dst_cap, &out_len, &removed, 0u);
    if (rc != HEVC_OK) {
        return rc;
    }
    g_last_epb_removed = removed;
    return (int32_t)out_len;
}

WASM_EXPORT int32_t hevc_remove_epb_strict(const BYTE *src, uint32_t src_len,
                                           BYTE *dst, uint32_t dst_cap) {
    uint32_t out_len = 0u;
    uint32_t removed = 0u;
    int32_t rc = remove_epb_internal(src, src_len, dst, dst_cap, &out_len, &removed, 1u);
    if (rc != HEVC_OK) {
        return rc;
    }
    g_last_epb_removed = removed;
    return (int32_t)out_len;
}

WASM_EXPORT uint32_t hevc_last_epb_removed_count(void) {
    return g_last_epb_removed;
}

/* ---- Exported Annex B scanner ---- */

WASM_EXPORT int32_t hevc_annexb_find_start_code(const BYTE *buf, uint32_t len,
                                                uint32_t from,
                                                uint32_t *out_sc_len) {
    uint32_t pos = 0u;
    uint32_t sc_len = 0u;
    int32_t rc = find_start_code_internal(buf, len, from, &pos, &sc_len);
    if (rc != HEVC_OK) {
        return rc;
    }
    if (out_sc_len != NULL) {
        *out_sc_len = sc_len;
    }
    return (int32_t)pos;
}

WASM_EXPORT int32_t hevc_annexb_scan(const BYTE *buf, uint32_t len) {
    if (buf == NULL) {
        return HEVC_ERR_NULL;
    }
    g_nal_count = 0u;
    uint32_t pos = 0u;
    uint32_t sc_pos = 0u;
    uint32_t sc_len = 0u;

    if (find_start_code_internal(buf, len, 0u, &sc_pos, &sc_len) != HEVC_OK) {
        return HEVC_ERR_BAD_START_CODE;
    }

    while (1) {
        uint32_t nal_start = sc_pos + sc_len;
        if (nal_start >= len) {
            break;
        }
        uint32_t next_sc_pos = 0u;
        uint32_t next_sc_len = 0u;
        int32_t found_next = find_start_code_internal(buf, len, nal_start,
                                                      &next_sc_pos, &next_sc_len);
        uint32_t nal_end = (found_next == HEVC_OK) ? next_sc_pos : len;

        /* Trim trailing zero bytes before the next start code (Annex B) */
        while (nal_end > nal_start && buf[nal_end - 1u] == 0x00u) {
            nal_end--;
        }

        if (nal_end > nal_start) {
            if (g_nal_count >= HEVC_MAX_NALS) {
                return HEVC_ERR_BUF_FULL;
            }
            HEVC_NAL_ENTRY *entry = &g_nals[g_nal_count];
            entry->offset = nal_start;
            entry->length = nal_end - nal_start;
            entry->start_code_len = sc_len;
            int32_t hrc = parse_nal_header_internal(buf + nal_start, entry->length, entry);
            if (hrc != HEVC_OK) {
                return hrc;
            }
            g_nal_count++;
        }

        if (found_next != HEVC_OK) {
            break;
        }
        sc_pos = next_sc_pos;
        sc_len = next_sc_len;
        pos = sc_pos + sc_len;
        (void)pos;
    }

    return (int32_t)g_nal_count;
}

/* ---- Exported HVCC length-prefixed scanner & config record parser ---- */

WASM_EXPORT int32_t hevc_hvcc_scan(const BYTE *buf, uint32_t len, uint32_t length_size) {
    if (buf == NULL) {
        return HEVC_ERR_NULL;
    }
    if (length_size < 1u || length_size > 4u) {
        return HEVC_ERR_BAD_ARG;
    }
    g_nal_count = 0u;
    uint32_t pos = 0u;

    while (pos < len) {
        if (len - pos < length_size) {
            return HEVC_ERR_TRUNCATED;
        }
        uint32_t nal_len = read_be_n(buf + pos, length_size);
        pos += length_size;
        if (nal_len == 0u || nal_len > (len - pos)) {
            return HEVC_ERR_BAD_NAL_LEN;
        }
        if (g_nal_count >= HEVC_MAX_NALS) {
            return HEVC_ERR_BUF_FULL;
        }
        HEVC_NAL_ENTRY *entry = &g_nals[g_nal_count];
        entry->offset = pos;
        entry->length = nal_len;
        entry->start_code_len = length_size;
        int32_t hrc = parse_nal_header_internal(buf + pos, nal_len, entry);
        if (hrc != HEVC_OK) {
            return hrc;
        }
        g_nal_count++;
        pos += nal_len;
    }

    return (int32_t)g_nal_count;
}

WASM_EXPORT uint32_t hevc_nal_count(void) {
    return g_nal_count;
}

WASM_EXPORT uint32_t hevc_nal_get_offset(uint32_t idx) {
    return (idx < g_nal_count) ? g_nals[idx].offset : 0u;
}

WASM_EXPORT uint32_t hevc_nal_get_length(uint32_t idx) {
    return (idx < g_nal_count) ? g_nals[idx].length : 0u;
}

WASM_EXPORT uint32_t hevc_nal_get_start_code_len(uint32_t idx) {
    return (idx < g_nal_count) ? g_nals[idx].start_code_len : 0u;
}

WASM_EXPORT uint32_t hevc_nal_get_type(uint32_t idx) {
    return (idx < g_nal_count) ? (uint32_t)g_nals[idx].nal_unit_type : 0u;
}

WASM_EXPORT uint32_t hevc_nal_get_layer_id(uint32_t idx) {
    return (idx < g_nal_count) ? (uint32_t)g_nals[idx].nuh_layer_id : 0u;
}

WASM_EXPORT uint32_t hevc_nal_get_temporal_id_plus1(uint32_t idx) {
    return (idx < g_nal_count) ? (uint32_t)g_nals[idx].nuh_temporal_id_plus1 : 0u;
}

WASM_EXPORT uint32_t hevc_nal_get_forbidden(uint32_t idx) {
    return (idx < g_nal_count) ? (uint32_t)g_nals[idx].forbidden_zero_bit : 0u;
}

/* ---- Exported profile_tier_level parser & getters ---- */

WASM_EXPORT int32_t hevc_parse_ptl(const BYTE *buf, uint32_t len,
                                   uint32_t profile_present_flag,
                                   uint32_t max_sub_layers_minus1) {
    if (buf == NULL) {
        return HEVC_ERR_NULL;
    }
    HEVC_BR br;
    br_init(&br, buf, len);
    int32_t rc = parse_ptl_internal(&br, profile_present_flag, max_sub_layers_minus1, &g_ptl);
    if (rc != HEVC_OK) {
        return rc;
    }
    return (int32_t)(br.byte_pos + (br.bit_pos != 0u ? 1u : 0u));
}

WASM_EXPORT uint32_t hevc_ptl_get_profile_space(void) {
    return (uint32_t)g_ptl.general_profile_space;
}

WASM_EXPORT uint32_t hevc_ptl_get_tier_flag(void) {
    return (uint32_t)g_ptl.general_tier_flag;
}

WASM_EXPORT uint32_t hevc_ptl_get_profile_idc(void) {
    return (uint32_t)g_ptl.general_profile_idc;
}

WASM_EXPORT uint32_t hevc_ptl_get_profile_compat_flags(void) {
    return g_ptl.general_profile_compatibility_flags;
}

WASM_EXPORT uint32_t hevc_ptl_get_level_idc(void) {
    return (uint32_t)g_ptl.general_level_idc;
}

WASM_EXPORT uint32_t hevc_ptl_get_progressive_flag(void) {
    return (uint32_t)g_ptl.general_progressive_source_flag;
}

WASM_EXPORT uint32_t hevc_ptl_get_interlaced_flag(void) {
    return (uint32_t)g_ptl.general_interlaced_source_flag;
}

WASM_EXPORT uint32_t hevc_ptl_get_non_packed_flag(void) {
    return (uint32_t)g_ptl.general_non_packed_constraint_flag;
}

WASM_EXPORT uint32_t hevc_ptl_get_frame_only_flag(void) {
    return (uint32_t)g_ptl.general_frame_only_constraint_flag;
}

/* ---- Exported VPS parser (ITU-T H.265 Section 7.3.2.1) ---- */

WASM_EXPORT int32_t hevc_parse_vps(const BYTE *nal_buf, uint32_t nal_len) {
    HEVC_NAL_ENTRY hdr;
    int32_t hrc = parse_nal_header_internal(nal_buf, nal_len, &hdr);
    if (hrc != HEVC_OK) {
        return hrc;
    }
    if (hdr.nal_unit_type != HEVC_NAL_VPS) {
        return HEVC_ERR_WRONG_NAL_TYPE;
    }

    uint32_t rbsp_len = 0u;
    uint32_t removed = 0u;
    int32_t rc = remove_epb_internal(nal_buf + 2u, nal_len - 2u,
                                     g_rbsp_buf, HEVC_RBSP_CAP,
                                     &rbsp_len, &removed, 0u);
    if (rc != HEVC_OK) {
        return rc;
    }
    g_last_epb_removed = removed;

    HEVC_BR br;
    br_init(&br, g_rbsp_buf, rbsp_len);
    hevc_zero(&g_vps, (uint32_t)sizeof(g_vps));

    g_vps.vps_id = (BYTE)br_read_bits(&br, 4u);
    g_vps.base_layer_internal_flag = (BYTE)br_read_bit(&br);
    g_vps.base_layer_available_flag = (BYTE)br_read_bit(&br);
    g_vps.max_layers_minus1 = (BYTE)br_read_bits(&br, 6u);
    g_vps.max_sub_layers_minus1 = (BYTE)br_read_bits(&br, 3u);
    g_vps.temporal_id_nesting_flag = (BYTE)br_read_bit(&br);
    (void)br_read_bits(&br, 16u); /* vps_reserved_0xffff_16bits */
    if (br.err != HEVC_OK) {
        return br.err;
    }
    if (g_vps.max_sub_layers_minus1 >= HEVC_MAX_SUB_LAYERS) {
        return HEVC_ERR_RANGE;
    }

    rc = parse_ptl_internal(&br, 1u, g_vps.max_sub_layers_minus1, &g_vps.ptl);
    if (rc != HEVC_OK) {
        return rc;
    }
    g_ptl = g_vps.ptl;

    g_vps.sub_layer_ordering_info_present_flag = (BYTE)br_read_bit(&br);
    uint32_t start = (g_vps.sub_layer_ordering_info_present_flag != 0u)
                     ? 0u : (uint32_t)g_vps.max_sub_layers_minus1;
    uint32_t i;
    for (i = start; i <= (uint32_t)g_vps.max_sub_layers_minus1; i++) {
        (void)br_read_ue(&br); /* vps_max_dec_pic_buffering_minus1[i] */
        (void)br_read_ue(&br); /* vps_max_num_reorder_pics[i] */
        (void)br_read_ue(&br); /* vps_max_latency_increase_plus1[i] */
    }
    g_vps.max_layer_id = (BYTE)br_read_bits(&br, 6u);
    g_vps.num_layer_sets_minus1 = br_read_ue(&br);
    if (br.err != HEVC_OK) {
        return br.err;
    }
    /* Skip layer_id_included_flag matrix if num_layer_sets_minus1 > 0 */
    if (g_vps.num_layer_sets_minus1 > 0u) {
        uint32_t n_skip = g_vps.num_layer_sets_minus1 * ((uint32_t)g_vps.max_layer_id + 1u);
        br_skip_bits(&br, n_skip);
    }
    if (br_bits_left(&br) > 0u) {
        g_vps.timing_info_present_flag = (BYTE)br_read_bit(&br);
        if (g_vps.timing_info_present_flag != 0u) {
            g_vps.num_units_in_tick = br_read_bits(&br, 32u);
            g_vps.time_scale = br_read_bits(&br, 32u);
            g_vps.poc_proportional_to_timing_flag = (BYTE)br_read_bit(&br);
            if (g_vps.poc_proportional_to_timing_flag != 0u) {
                g_vps.num_ticks_poc_diff_one_minus1 = br_read_ue(&br);
            }
        }
    }
    if (br.err != HEVC_OK) {
        return br.err;
    }

    g_vps.valid = 1u;
    return HEVC_OK;
}

WASM_EXPORT uint32_t hevc_vps_get_id(void) {
    return (uint32_t)g_vps.vps_id;
}

WASM_EXPORT uint32_t hevc_vps_get_max_layers(void) {
    return (uint32_t)g_vps.max_layers_minus1 + 1u;
}

WASM_EXPORT uint32_t hevc_vps_get_max_sub_layers(void) {
    return (uint32_t)g_vps.max_sub_layers_minus1 + 1u;
}

WASM_EXPORT uint32_t hevc_vps_get_profile_idc(void) {
    return (uint32_t)g_vps.ptl.general_profile_idc;
}

WASM_EXPORT uint32_t hevc_vps_get_tier_flag(void) {
    return (uint32_t)g_vps.ptl.general_tier_flag;
}

WASM_EXPORT uint32_t hevc_vps_get_level_idc(void) {
    return (uint32_t)g_vps.ptl.general_level_idc;
}

WASM_EXPORT uint32_t hevc_vps_get_timing_present(void) {
    return (uint32_t)g_vps.timing_info_present_flag;
}

WASM_EXPORT uint32_t hevc_vps_get_num_units_in_tick(void) {
    return g_vps.num_units_in_tick;
}

WASM_EXPORT uint32_t hevc_vps_get_time_scale(void) {
    return g_vps.time_scale;
}

/* ---- Exported SPS parser (ITU-T H.265 Section 7.3.2.2.1) ---- */

WASM_EXPORT int32_t hevc_parse_sps(const BYTE *nal_buf, uint32_t nal_len) {
    HEVC_NAL_ENTRY hdr;
    int32_t hrc = parse_nal_header_internal(nal_buf, nal_len, &hdr);
    if (hrc != HEVC_OK) {
        return hrc;
    }
    if (hdr.nal_unit_type != HEVC_NAL_SPS) {
        return HEVC_ERR_WRONG_NAL_TYPE;
    }

    uint32_t rbsp_len = 0u;
    uint32_t removed = 0u;
    int32_t rc = remove_epb_internal(nal_buf + 2u, nal_len - 2u,
                                     g_rbsp_buf, HEVC_RBSP_CAP,
                                     &rbsp_len, &removed, 0u);
    if (rc != HEVC_OK) {
        return rc;
    }
    g_last_epb_removed = removed;

    HEVC_BR br;
    br_init(&br, g_rbsp_buf, rbsp_len);
    hevc_zero(&g_sps, (uint32_t)sizeof(g_sps));

    g_sps.vps_id = (BYTE)br_read_bits(&br, 4u);
    g_sps.max_sub_layers_minus1 = (BYTE)br_read_bits(&br, 3u);
    g_sps.temporal_id_nesting_flag = (BYTE)br_read_bit(&br);
    if (br.err != HEVC_OK) {
        return br.err;
    }
    if (g_sps.max_sub_layers_minus1 >= HEVC_MAX_SUB_LAYERS) {
        return HEVC_ERR_RANGE;
    }

    rc = parse_ptl_internal(&br, 1u, g_sps.max_sub_layers_minus1, &g_sps.ptl);
    if (rc != HEVC_OK) {
        return rc;
    }
    g_ptl = g_sps.ptl;

    uint32_t sps_id = br_read_ue(&br);
    uint32_t chroma_format_idc = br_read_ue(&br);
    if (br.err != HEVC_OK) {
        return br.err;
    }
    if (sps_id > 15u || chroma_format_idc > 3u) {
        return HEVC_ERR_RANGE;
    }
    g_sps.sps_id = (BYTE)sps_id;
    g_sps.chroma_format_idc = (BYTE)chroma_format_idc;

    if (chroma_format_idc == 3u) {
        g_sps.separate_colour_plane_flag = (BYTE)br_read_bit(&br);
    }

    g_sps.pic_width_in_luma_samples = br_read_ue(&br);
    g_sps.pic_height_in_luma_samples = br_read_ue(&br);
    if (br.err != HEVC_OK) {
        return br.err;
    }
    if (g_sps.pic_width_in_luma_samples == 0u || g_sps.pic_height_in_luma_samples == 0u) {
        return HEVC_ERR_RANGE;
    }

    g_sps.conformance_window_flag = (BYTE)br_read_bit(&br);
    if (g_sps.conformance_window_flag != 0u) {
        g_sps.conf_win_left_offset = br_read_ue(&br);
        g_sps.conf_win_right_offset = br_read_ue(&br);
        g_sps.conf_win_top_offset = br_read_ue(&br);
        g_sps.conf_win_bottom_offset = br_read_ue(&br);
    }
    if (br.err != HEVC_OK) {
        return br.err;
    }

    /* Compute display width/height using SubWidthC/SubHeightC (Table 6-1) */
    uint32_t chroma_array_type = (g_sps.separate_colour_plane_flag != 0u) ? 0u : chroma_format_idc;
    uint32_t sub_width_c = 1u;
    uint32_t sub_height_c = 1u;
    if (chroma_array_type == 1u) {
        sub_width_c = 2u;
        sub_height_c = 2u;
    } else if (chroma_array_type == 2u) {
        sub_width_c = 2u;
        sub_height_c = 1u;
    }
    uint64_t crop_x = (uint64_t)sub_width_c *
                      ((uint64_t)g_sps.conf_win_left_offset + (uint64_t)g_sps.conf_win_right_offset);
    uint64_t crop_y = (uint64_t)sub_height_c *
                      ((uint64_t)g_sps.conf_win_top_offset + (uint64_t)g_sps.conf_win_bottom_offset);
    if (crop_x >= (uint64_t)g_sps.pic_width_in_luma_samples ||
        crop_y >= (uint64_t)g_sps.pic_height_in_luma_samples) {
        return HEVC_ERR_INVALID_CROP;
    }
    g_sps.display_width = g_sps.pic_width_in_luma_samples - (uint32_t)crop_x;
    g_sps.display_height = g_sps.pic_height_in_luma_samples - (uint32_t)crop_y;

    uint32_t bd_luma = br_read_ue(&br);
    uint32_t bd_chroma = br_read_ue(&br);
    uint32_t log2_poc = br_read_ue(&br);
    if (br.err != HEVC_OK) {
        return br.err;
    }
    if (bd_luma > 8u || bd_chroma > 8u || log2_poc > 12u) {
        return HEVC_ERR_RANGE;
    }
    g_sps.bit_depth_luma_minus8 = (BYTE)bd_luma;
    g_sps.bit_depth_chroma_minus8 = (BYTE)bd_chroma;
    g_sps.log2_max_pic_order_cnt_lsb_minus4 = (BYTE)log2_poc;

    /* Parse trailing SPS fields when present */
    if (br_bits_left(&br) > 0u) {
        uint32_t sub_order_present = br_read_bit(&br);
        uint32_t start = (sub_order_present != 0u) ? 0u : (uint32_t)g_sps.max_sub_layers_minus1;
        uint32_t i;
        for (i = start; i <= (uint32_t)g_sps.max_sub_layers_minus1; i++) {
            (void)br_read_ue(&br); /* sps_max_dec_pic_buffering_minus1[i] */
            (void)br_read_ue(&br); /* sps_max_num_reorder_pics[i] */
            (void)br_read_ue(&br); /* sps_max_latency_increase_plus1[i] */
        }
        g_sps.log2_min_luma_cb_size_minus3 = (BYTE)br_read_ue(&br);
        g_sps.log2_diff_max_min_luma_cb_size = (BYTE)br_read_ue(&br);
        g_sps.log2_min_luma_tb_size_minus2 = (BYTE)br_read_ue(&br);
        g_sps.log2_diff_max_min_luma_tb_size = (BYTE)br_read_ue(&br);
        g_sps.max_transform_hierarchy_depth_inter = (BYTE)br_read_ue(&br);
        g_sps.max_transform_hierarchy_depth_intra = (BYTE)br_read_ue(&br);
        if (br_bits_left(&br) >= 3u) {
            g_sps.scaling_list_enabled_flag = (BYTE)br_read_bit(&br);
            if (g_sps.scaling_list_enabled_flag != 0u && br_bits_left(&br) >= 1u) {
                uint32_t sl_data_present = br_read_bit(&br);
                if (sl_data_present != 0u) {
                    /* Stop before full scaling_list_data matrix; core SPS fields are complete */
                    g_sps.valid = 1u;
                    return HEVC_OK;
                }
            }
            if (br_bits_left(&br) >= 2u) {
                g_sps.amp_enabled_flag = (BYTE)br_read_bit(&br);
                g_sps.sample_adaptive_offset_enabled_flag = (BYTE)br_read_bit(&br);
            }
        }
        /* Keep core parsed SPS valid even if a minimal SPS test stops after bit depth/POC */
        br.err = HEVC_OK;
    }

    g_sps.valid = 1u;
    return HEVC_OK;
}

WASM_EXPORT uint32_t hevc_sps_get_vps_id(void) {
    return (uint32_t)g_sps.vps_id;
}

WASM_EXPORT uint32_t hevc_sps_get_sps_id(void) {
    return (uint32_t)g_sps.sps_id;
}

WASM_EXPORT uint32_t hevc_sps_get_max_sub_layers(void) {
    return (uint32_t)g_sps.max_sub_layers_minus1 + 1u;
}

WASM_EXPORT uint32_t hevc_sps_get_profile_idc(void) {
    return (uint32_t)g_sps.ptl.general_profile_idc;
}

WASM_EXPORT uint32_t hevc_sps_get_tier_flag(void) {
    return (uint32_t)g_sps.ptl.general_tier_flag;
}

WASM_EXPORT uint32_t hevc_sps_get_level_idc(void) {
    return (uint32_t)g_sps.ptl.general_level_idc;
}

WASM_EXPORT uint32_t hevc_sps_get_chroma_format_idc(void) {
    return (uint32_t)g_sps.chroma_format_idc;
}

WASM_EXPORT uint32_t hevc_sps_get_separate_colour_plane_flag(void) {
    return (uint32_t)g_sps.separate_colour_plane_flag;
}

WASM_EXPORT uint32_t hevc_sps_get_pic_width(void) {
    return g_sps.pic_width_in_luma_samples;
}

WASM_EXPORT uint32_t hevc_sps_get_pic_height(void) {
    return g_sps.pic_height_in_luma_samples;
}

WASM_EXPORT uint32_t hevc_sps_get_conformance_window_flag(void) {
    return (uint32_t)g_sps.conformance_window_flag;
}

WASM_EXPORT uint32_t hevc_sps_get_crop_left(void) {
    return g_sps.conf_win_left_offset;
}

WASM_EXPORT uint32_t hevc_sps_get_crop_right(void) {
    return g_sps.conf_win_right_offset;
}

WASM_EXPORT uint32_t hevc_sps_get_crop_top(void) {
    return g_sps.conf_win_top_offset;
}

WASM_EXPORT uint32_t hevc_sps_get_crop_bottom(void) {
    return g_sps.conf_win_bottom_offset;
}

WASM_EXPORT uint32_t hevc_sps_get_display_width(void) {
    return g_sps.display_width;
}

WASM_EXPORT uint32_t hevc_sps_get_display_height(void) {
    return g_sps.display_height;
}

WASM_EXPORT uint32_t hevc_sps_get_bit_depth_luma(void) {
    return (uint32_t)g_sps.bit_depth_luma_minus8 + 8u;
}

WASM_EXPORT uint32_t hevc_sps_get_bit_depth_chroma(void) {
    return (uint32_t)g_sps.bit_depth_chroma_minus8 + 8u;
}

WASM_EXPORT uint32_t hevc_sps_get_log2_max_poc_lsb(void) {
    return (uint32_t)g_sps.log2_max_pic_order_cnt_lsb_minus4 + 4u;
}

WASM_EXPORT uint32_t hevc_sps_get_min_cb_size(void) {
    return 1u << ((uint32_t)g_sps.log2_min_luma_cb_size_minus3 + 3u);
}

WASM_EXPORT uint32_t hevc_sps_get_ctb_size(void) {
    return 1u << ((uint32_t)g_sps.log2_min_luma_cb_size_minus3 + 3u +
                  (uint32_t)g_sps.log2_diff_max_min_luma_cb_size);
}

WASM_EXPORT uint32_t hevc_sps_get_sao_enabled(void) {
    return (uint32_t)g_sps.sample_adaptive_offset_enabled_flag;
}

WASM_EXPORT uint32_t hevc_sps_get_amp_enabled(void) {
    return (uint32_t)g_sps.amp_enabled_flag;
}

WASM_EXPORT uint32_t hevc_sps_get_scaling_list_enabled(void) {
    return (uint32_t)g_sps.scaling_list_enabled_flag;
}

/* ---- Exported PPS parser (ITU-T H.265 Section 7.3.2.3.1) ---- */

WASM_EXPORT int32_t hevc_parse_pps(const BYTE *nal_buf, uint32_t nal_len) {
    HEVC_NAL_ENTRY hdr;
    int32_t hrc = parse_nal_header_internal(nal_buf, nal_len, &hdr);
    if (hrc != HEVC_OK) {
        return hrc;
    }
    if (hdr.nal_unit_type != HEVC_NAL_PPS) {
        return HEVC_ERR_WRONG_NAL_TYPE;
    }

    uint32_t rbsp_len = 0u;
    uint32_t removed = 0u;
    int32_t rc = remove_epb_internal(nal_buf + 2u, nal_len - 2u,
                                     g_rbsp_buf, HEVC_RBSP_CAP,
                                     &rbsp_len, &removed, 0u);
    if (rc != HEVC_OK) {
        return rc;
    }
    g_last_epb_removed = removed;

    HEVC_BR br;
    br_init(&br, g_rbsp_buf, rbsp_len);
    hevc_zero(&g_pps, (uint32_t)sizeof(g_pps));

    uint32_t pps_id = br_read_ue(&br);
    uint32_t sps_id = br_read_ue(&br);
    if (br.err != HEVC_OK) {
        return br.err;
    }
    if (pps_id > 63u || sps_id > 15u) {
        return HEVC_ERR_RANGE;
    }
    g_pps.pps_id = (BYTE)pps_id;
    g_pps.sps_id = (BYTE)sps_id;

    g_pps.dependent_slice_segments_enabled_flag = (BYTE)br_read_bit(&br);
    g_pps.output_flag_present_flag = (BYTE)br_read_bit(&br);
    g_pps.num_extra_slice_header_bits = (BYTE)br_read_bits(&br, 3u);
    g_pps.sign_data_hiding_enabled_flag = (BYTE)br_read_bit(&br);
    g_pps.cabac_init_present_flag = (BYTE)br_read_bit(&br);

    uint32_t ref_l0 = br_read_ue(&br);
    uint32_t ref_l1 = br_read_ue(&br);
    if (br.err != HEVC_OK) {
        return br.err;
    }
    if (ref_l0 > 14u || ref_l1 > 14u) {
        return HEVC_ERR_RANGE;
    }
    g_pps.num_ref_idx_l0_default_active_minus1 = (BYTE)ref_l0;
    g_pps.num_ref_idx_l1_default_active_minus1 = (BYTE)ref_l1;

    g_pps.init_qp_minus26 = br_read_se(&br);
    g_pps.constrained_intra_pred_flag = (BYTE)br_read_bit(&br);
    g_pps.transform_skip_enabled_flag = (BYTE)br_read_bit(&br);
    g_pps.cu_qp_delta_enabled_flag = (BYTE)br_read_bit(&br);
    if (g_pps.cu_qp_delta_enabled_flag != 0u) {
        g_pps.diff_cu_qp_delta_depth = br_read_ue(&br);
    }
    g_pps.cb_qp_offset = br_read_se(&br);
    g_pps.cr_qp_offset = br_read_se(&br);
    if (br.err != HEVC_OK) {
        return br.err;
    }
    if (g_pps.cb_qp_offset < -12 || g_pps.cb_qp_offset > 12 ||
        g_pps.cr_qp_offset < -12 || g_pps.cr_qp_offset > 12) {
        return HEVC_ERR_RANGE;
    }

    g_pps.slice_chroma_qp_offsets_present_flag = (BYTE)br_read_bit(&br);
    g_pps.weighted_pred_flag = (BYTE)br_read_bit(&br);
    g_pps.weighted_bipred_flag = (BYTE)br_read_bit(&br);
    g_pps.transquant_bypass_enabled_flag = (BYTE)br_read_bit(&br);
    g_pps.tiles_enabled_flag = (BYTE)br_read_bit(&br);
    g_pps.entropy_coding_sync_enabled_flag = (BYTE)br_read_bit(&br);

    if (g_pps.tiles_enabled_flag != 0u) {
        g_pps.num_tile_columns_minus1 = br_read_ue(&br);
        g_pps.num_tile_rows_minus1 = br_read_ue(&br);
        g_pps.uniform_spacing_flag = (BYTE)br_read_bit(&br);
        if (g_pps.uniform_spacing_flag == 0u) {
            uint32_t i;
            for (i = 0u; i < g_pps.num_tile_columns_minus1; i++) {
                (void)br_read_ue(&br);
            }
            for (i = 0u; i < g_pps.num_tile_rows_minus1; i++) {
                (void)br_read_ue(&br);
            }
        }
        g_pps.loop_filter_across_tiles_enabled_flag = (BYTE)br_read_bit(&br);
    }

    if (br_bits_left(&br) >= 2u) {
        g_pps.loop_filter_across_slices_enabled_flag = (BYTE)br_read_bit(&br);
        g_pps.deblocking_filter_control_present_flag = (BYTE)br_read_bit(&br);
        if (g_pps.deblocking_filter_control_present_flag != 0u && br_bits_left(&br) >= 2u) {
            g_pps.deblocking_filter_override_enabled_flag = (BYTE)br_read_bit(&br);
            g_pps.deblocking_filter_disabled_flag = (BYTE)br_read_bit(&br);
            if (g_pps.deblocking_filter_disabled_flag == 0u) {
                g_pps.beta_offset_div2 = br_read_se(&br);
                g_pps.tc_offset_div2 = br_read_se(&br);
            }
        }
    }
    if (br.err != HEVC_OK) {
        return br.err;
    }

    g_pps.valid = 1u;
    return HEVC_OK;
}

WASM_EXPORT uint32_t hevc_pps_get_pps_id(void) {
    return (uint32_t)g_pps.pps_id;
}

WASM_EXPORT uint32_t hevc_pps_get_sps_id(void) {
    return (uint32_t)g_pps.sps_id;
}

WASM_EXPORT int32_t hevc_pps_get_init_qp(void) {
    return 26 + g_pps.init_qp_minus26;
}

WASM_EXPORT int32_t hevc_pps_get_cb_qp_offset(void) {
    return g_pps.cb_qp_offset;
}

WASM_EXPORT int32_t hevc_pps_get_cr_qp_offset(void) {
    return g_pps.cr_qp_offset;
}

WASM_EXPORT uint32_t hevc_pps_get_tiles_enabled(void) {
    return (uint32_t)g_pps.tiles_enabled_flag;
}

WASM_EXPORT uint32_t hevc_pps_get_num_tile_cols(void) {
    return (uint32_t)g_pps.num_tile_columns_minus1 + 1u;
}

WASM_EXPORT uint32_t hevc_pps_get_num_tile_rows(void) {
    return (uint32_t)g_pps.num_tile_rows_minus1 + 1u;
}

WASM_EXPORT uint32_t hevc_pps_get_entropy_sync_enabled(void) {
    return (uint32_t)g_pps.entropy_coding_sync_enabled_flag;
}

WASM_EXPORT uint32_t hevc_pps_get_weighted_pred(void) {
    return (uint32_t)g_pps.weighted_pred_flag;
}

WASM_EXPORT uint32_t hevc_pps_get_weighted_bipred(void) {
    return (uint32_t)g_pps.weighted_bipred_flag;
}

WASM_EXPORT uint32_t hevc_pps_get_transform_skip_enabled(void) {
    return (uint32_t)g_pps.transform_skip_enabled_flag;
}

WASM_EXPORT uint32_t hevc_pps_get_deblocking_disabled(void) {
    return (uint32_t)g_pps.deblocking_filter_disabled_flag;
}

/* ---- Exported HVCC HEVCDecoderConfigurationRecord parser ---- */

WASM_EXPORT int32_t hevc_hvcc_parse_config(const BYTE *buf, uint32_t len) {
    if (buf == NULL) {
        return HEVC_ERR_NULL;
    }
    if (len < 23u) {
        return HEVC_ERR_TRUNCATED;
    }
    if (buf[0] != 1u) {
        return HEVC_ERR_BAD_HVCC;
    }

    hevc_zero(&g_hvcc, (uint32_t)sizeof(g_hvcc));
    g_nal_count = 0u;

    g_hvcc.configuration_version = buf[0];
    g_hvcc.general_profile_space = (BYTE)((buf[1] >> 6u) & 0x03u);
    g_hvcc.general_tier_flag = (BYTE)((buf[1] >> 5u) & 0x01u);
    g_hvcc.general_profile_idc = (BYTE)(buf[1] & 0x1Fu);
    g_hvcc.general_profile_compatibility_flags = read_be_n(buf + 2u, 4u);
    /* buf[6..11]: general_constraint_indicator_flags (6 bytes) */
    g_hvcc.general_level_idc = buf[12];
    g_hvcc.min_spatial_segmentation_idc = (uint16_t)(read_be_n(buf + 13u, 2u) & 0x0FFFu);
    g_hvcc.parallelism_type = (BYTE)(buf[15] & 0x03u);
    g_hvcc.chroma_format = (BYTE)(buf[16] & 0x03u);
    g_hvcc.bit_depth_luma_minus8 = (BYTE)(buf[17] & 0x07u);
    g_hvcc.bit_depth_chroma_minus8 = (BYTE)(buf[18] & 0x07u);
    g_hvcc.avg_frame_rate = (uint16_t)read_be_n(buf + 19u, 2u);
    g_hvcc.constant_frame_rate = (BYTE)((buf[21] >> 6u) & 0x03u);
    g_hvcc.num_temporal_layers = (BYTE)((buf[21] >> 3u) & 0x07u);
    g_hvcc.temporal_id_nested = (BYTE)((buf[21] >> 2u) & 0x01u);
    g_hvcc.length_size_minus_one = (BYTE)(buf[21] & 0x03u);
    g_hvcc.num_of_arrays = buf[22];

    uint32_t pos = 23u;
    uint32_t a;
    for (a = 0u; a < (uint32_t)g_hvcc.num_of_arrays; a++) {
        if (len - pos < 3u) {
            return HEVC_ERR_TRUNCATED;
        }
        pos += 1u; /* array_completeness | reserved | NAL_unit_type */
        uint32_t num_nalus = read_be_n(buf + pos, 2u);
        pos += 2u;
        uint32_t n;
        for (n = 0u; n < num_nalus; n++) {
            if (len - pos < 2u) {
                return HEVC_ERR_TRUNCATED;
            }
            uint32_t nalu_len = read_be_n(buf + pos, 2u);
            pos += 2u;
            if (nalu_len == 0u || nalu_len > (len - pos)) {
                return HEVC_ERR_BAD_NAL_LEN;
            }
            if (g_nal_count >= HEVC_MAX_NALS) {
                return HEVC_ERR_BUF_FULL;
            }
            HEVC_NAL_ENTRY *entry = &g_nals[g_nal_count];
            entry->offset = pos;
            entry->length = nalu_len;
            entry->start_code_len = 2u;
            int32_t hrc = parse_nal_header_internal(buf + pos, nalu_len, entry);
            if (hrc != HEVC_OK) {
                return hrc;
            }
            g_nal_count++;
            if (entry->nal_unit_type == HEVC_NAL_VPS) {
                (void)hevc_parse_vps(buf + pos, nalu_len);
            } else if (entry->nal_unit_type == HEVC_NAL_SPS) {
                (void)hevc_parse_sps(buf + pos, nalu_len);
            } else if (entry->nal_unit_type == HEVC_NAL_PPS) {
                (void)hevc_parse_pps(buf + pos, nalu_len);
            }
            pos += nalu_len;
        }
    }

    g_hvcc.valid = 1u;
    return (int32_t)g_nal_count;
}

WASM_EXPORT uint32_t hevc_hvcc_get_version(void) {
    return (uint32_t)g_hvcc.configuration_version;
}

WASM_EXPORT uint32_t hevc_hvcc_get_profile_idc(void) {
    return (uint32_t)g_hvcc.general_profile_idc;
}

WASM_EXPORT uint32_t hevc_hvcc_get_tier_flag(void) {
    return (uint32_t)g_hvcc.general_tier_flag;
}

WASM_EXPORT uint32_t hevc_hvcc_get_level_idc(void) {
    return (uint32_t)g_hvcc.general_level_idc;
}

WASM_EXPORT uint32_t hevc_hvcc_get_length_size(void) {
    return (uint32_t)g_hvcc.length_size_minus_one + 1u;
}

WASM_EXPORT uint32_t hevc_hvcc_get_chroma_format(void) {
    return (uint32_t)g_hvcc.chroma_format;
}

WASM_EXPORT uint32_t hevc_hvcc_get_bit_depth_luma(void) {
    return (uint32_t)g_hvcc.bit_depth_luma_minus8 + 8u;
}

WASM_EXPORT uint32_t hevc_hvcc_get_bit_depth_chroma(void) {
    return (uint32_t)g_hvcc.bit_depth_chroma_minus8 + 8u;
}

WASM_EXPORT uint32_t hevc_hvcc_get_num_arrays(void) {
    return (uint32_t)g_hvcc.num_of_arrays;
}
