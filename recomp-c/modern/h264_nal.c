/*
 * Standalone wasm32 ITU-T H.264 / AVC (ISO/IEC 14496-10) & AVCC
 * (ISO/IEC 14496-15) NAL unit parser, emulation-prevention remover,
 * Exp-Golomb decoder, and SPS/PPS parser.
 *
 * Backing libraries:
 *   - mfplat.dll (Media Foundation H.264 byte stream and sample framing)
 *   - msmpeg2vdec.dll / mp4demux.dll (AVC parameter set extraction)
 *
 * Specifications implemented:
 *   - Annex B 3-byte (00 00 01) and 4-byte (00 00 00 01) start-code scanner.
 *   - AVCC length-prefixed NAL walker (1, 2, 3, or 4-byte BE lengths) and
 *       AVCDecoderConfigurationRecord parser.
 *   - NAL unit header decoding (forbidden_zero_bit, nal_ref_idc, nal_unit_type).
 *   - Emulation-prevention byte removal (00 00 03 -> 00 00, EBSP to RBSP).
 *   - MSB-first bit reader and Exp-Golomb ue(v) / se(v) decoders.
 *   - Sequence Parameter Set (SPS, NAL type 7) parser:
 *       profile_idc, constraint flags, level_idc, sps_id,
 *       chroma_format_idc, separate_colour_plane_flag, bit_depth_luma/chroma,
 *       scaling list skipping, log2_max_frame_num_minus4, pic_order_cnt_type
 *       (0/1/2), max_num_ref_frames, pic_width/height_in_mbs,
 *       frame_mbs_only_flag, mb_adaptive_frame_field_flag,
 *       frame_cropping_flag and offsets, computed coded and display dimensions,
 *       and basic VUI timing parameters.
 *   - Picture Parameter Set (PPS, NAL type 8) header parser:
 *       pps_id, sps_id, entropy_coding_mode_flag (0=CAVLC, 1=CABAC),
 *       bottom_field_pic_order_in_frame_present_flag, num_slice_groups_minus1,
 *       and trailing core syntax fields when num_slice_groups_minus1 == 0.
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset imports emitted (-fno-builtin).
 *   - Unsigned uint8_t / BYTE for 8-bit ABI parameters (no signed char ABI).
 *   - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

/* ---- ABI version and status codes ---- */

#define H264_ABI_VERSION          0x00010000u

#define H264_OK                   0
#define H264_ERR_INVALID_ARG      (-1)
#define H264_ERR_BOUNDS           (-2)
#define H264_ERR_BAD_NAL_HEADER   (-3)
#define H264_ERR_BAD_NAL_TYPE     (-4)
#define H264_ERR_INVALID_EPB      (-5)
#define H264_ERR_OVERFLOW         (-6)
#define H264_ERR_CAPACITY         (-7)
#define H264_ERR_BITSTREAM_EOF    (-8)
#define H264_ERR_INVALID_VALUE    (-9)
#define H264_ERR_EOF              (-10)
#define H264_ERR_BAD_LENGTH_SIZE  (-11)
#define H264_ERR_BAD_AVCC         (-12)

/* ---- Limits and NAL types ---- */

#define H264_INPUT_BUF_CAP        65536u
#define H264_RBSP_BUF_CAP         65536u
#define H264_MAX_SPS              32u
#define H264_MAX_PPS              256u

#define H264_NAL_SLICE            1u
#define H264_NAL_SLICE_DPA        2u
#define H264_NAL_SLICE_DPB        3u
#define H264_NAL_SLICE_DPC        4u
#define H264_NAL_SLICE_IDR        5u
#define H264_NAL_SEI              6u
#define H264_NAL_SPS              7u
#define H264_NAL_PPS              8u
#define H264_NAL_AUD              9u
#define H264_NAL_END_SEQ          10u
#define H264_NAL_END_STREAM       11u
#define H264_NAL_FILLER           12u
#define H264_NAL_SPS_EXT          13u
#define H264_NAL_PREFIX           14u
#define H264_NAL_SUBSET_SPS       15u

#define H264_EXTENDED_SAR         255u

/* ---- Internal data structures ---- */

typedef struct {
    const BYTE *data;
    uint32_t    len;
    uint32_t    byte_pos;
    uint32_t    bit_pos;  /* 0..7, MSB first */
    int32_t     error;    /* H264_OK or negative error */
} H264BitReader;

typedef struct {
    uint8_t  valid;
    uint8_t  profile_idc;
    uint8_t  constraint_flags;
    uint8_t  level_idc;
    uint8_t  sps_id;
    uint8_t  chroma_format_idc;
    uint8_t  separate_colour_plane_flag;
    uint8_t  bit_depth_luma_minus8;
    uint8_t  bit_depth_chroma_minus8;
    uint8_t  qpprime_y_zero_transform_bypass_flag;
    uint8_t  seq_scaling_matrix_present_flag;
    uint8_t  log2_max_frame_num_minus4;
    uint8_t  pic_order_cnt_type;
    uint8_t  log2_max_pic_order_cnt_lsb_minus4;
    uint8_t  delta_pic_order_always_zero_flag;
    uint8_t  gaps_in_frame_num_value_allowed_flag;
    uint8_t  frame_mbs_only_flag;
    uint8_t  mb_adaptive_frame_field_flag;
    uint8_t  direct_8x8_inference_flag;
    uint8_t  frame_cropping_flag;
    uint8_t  vui_parameters_present_flag;
    uint8_t  timing_info_present_flag;
    uint8_t  fixed_frame_rate_flag;
    int32_t  offset_for_non_ref_pic;
    int32_t  offset_for_top_to_bottom_field;
    uint32_t num_ref_frames_in_poc_cycle;
    uint32_t max_num_ref_frames;
    uint32_t pic_width_in_mbs_minus1;
    uint32_t pic_height_in_map_units_minus1;
    uint32_t frame_crop_left_offset;
    uint32_t frame_crop_right_offset;
    uint32_t frame_crop_top_offset;
    uint32_t frame_crop_bottom_offset;
    uint32_t coded_width;
    uint32_t coded_height;
    uint32_t display_width;
    uint32_t display_height;
    uint32_t num_units_in_tick;
    uint32_t time_scale;
} H264Sps;

typedef struct {
    uint8_t  valid;
    uint8_t  pps_id;
    uint8_t  sps_id;
    uint8_t  entropy_coding_mode_flag;
    uint8_t  bottom_field_pic_order_in_frame_present_flag;
    uint8_t  weighted_pred_flag;
    uint8_t  weighted_bipred_idc;
    uint8_t  deblocking_filter_control_present_flag;
    uint8_t  constrained_intra_pred_flag;
    uint8_t  redundant_pic_cnt_present_flag;
    uint8_t  core_complete;
    uint32_t num_slice_groups_minus1;
    uint32_t num_ref_idx_l0_default_active_minus1;
    uint32_t num_ref_idx_l1_default_active_minus1;
    int32_t  pic_init_qp_minus26;
    int32_t  pic_init_qs_minus26;
    int32_t  chroma_qp_index_offset;
} H264Pps;

typedef struct {
    uint8_t  valid;
    uint8_t  profile_indication;
    uint8_t  profile_compatibility;
    uint8_t  level_indication;
    uint8_t  length_size;
    uint32_t sps_count;
    uint32_t pps_count;
} H264AvccConfig;

/* ---- Static state (no heap, no large stack frames) ---- */

static BYTE           g_input_buf[H264_INPUT_BUF_CAP];
static BYTE           g_rbsp_buf[H264_RBSP_BUF_CAP];
static H264Sps        g_sps_table[H264_MAX_SPS];
static H264Pps        g_pps_table[H264_MAX_PPS];
static H264AvccConfig g_avcc_cfg;
static H264BitReader  g_br;
static int32_t        g_last_error = H264_OK;

/* ---- Freestanding helpers (avoid emitting libc imports) ---- */

INTERNAL void h264_memzero(void *dst, uint32_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void h264_memcopy(void *dst, const void *src, uint32_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL uint32_t h264_read_be(const BYTE *p, uint32_t nbytes) {
    uint32_t v = 0u;
    uint32_t i;
    for (i = 0u; i < nbytes; i++) {
        v = (v << 8) | (uint32_t)p[i];
    }
    return v;
}

INTERNAL int32_t h264_fail(int32_t err) {
    g_last_error = err;
    return err;
}

/* ---- Internal bit reader helpers ---- */

INTERNAL void br_init(H264BitReader *br, const BYTE *data, uint32_t len) {
    br->data = data;
    br->len = len;
    br->byte_pos = 0u;
    br->bit_pos = 0u;
    br->error = H264_OK;
}

INTERNAL uint32_t br_bits_left(const H264BitReader *br) {
    if (br->error != H264_OK || br->byte_pos >= br->len) {
        return 0u;
    }
    return (br->len - br->byte_pos) * 8u - br->bit_pos;
}

INTERNAL uint32_t br_read_bit(H264BitReader *br) {
    uint32_t bit;
    if (br->error != H264_OK) {
        return 0u;
    }
    if (br->byte_pos >= br->len) {
        br->error = H264_ERR_BITSTREAM_EOF;
        return 0u;
    }
    bit = ((uint32_t)br->data[br->byte_pos] >> (7u - br->bit_pos)) & 1u;
    br->bit_pos++;
    if (br->bit_pos == 8u) {
        br->bit_pos = 0u;
        br->byte_pos++;
    }
    return bit;
}

INTERNAL uint32_t br_read_bits(H264BitReader *br, uint32_t n) {
    uint32_t val = 0u;
    uint32_t i;
    if (n == 0u) {
        return 0u;
    }
    if (n > 32u) {
        br->error = H264_ERR_INVALID_ARG;
        return 0u;
    }
    if (br_bits_left(br) < n) {
        br->error = H264_ERR_BITSTREAM_EOF;
        return 0u;
    }
    for (i = 0u; i < n; i++) {
        val = (val << 1) | br_read_bit(br);
    }
    return val;
}

INTERNAL void br_skip_bits(H264BitReader *br, uint32_t n) {
    uint32_t total_bits;
    if (br->error != H264_OK || n == 0u) {
        return;
    }
    if (br_bits_left(br) < n) {
        br->error = H264_ERR_BITSTREAM_EOF;
        return;
    }
    total_bits = br->bit_pos + n;
    br->byte_pos += total_bits >> 3;
    br->bit_pos = total_bits & 7u;
}

/* Unsigned Exp-Golomb ue(v), ITU-T H.264 9.1 */
INTERNAL uint32_t br_read_ue(H264BitReader *br) {
    uint32_t zeros = 0u;
    uint32_t suffix = 0u;
    if (br->error != H264_OK) {
        return 0u;
    }
    while (1) {
        uint32_t bit = br_read_bit(br);
        if (br->error != H264_OK) {
            return 0u;
        }
        if (bit == 1u) {
            break;
        }
        zeros++;
        if (zeros >= 32u) {
            br->error = H264_ERR_OVERFLOW;
            return 0u;
        }
    }
    if (zeros > 0u) {
        suffix = br_read_bits(br, zeros);
        if (br->error != H264_OK) {
            return 0u;
        }
        if (zeros == 31u && suffix == 0x7FFFFFFFu) {
            br->error = H264_ERR_OVERFLOW;
            return 0u;
        }
        return ((1u << zeros) - 1u) + suffix;
    }
    return 0u;
}

/* Signed Exp-Golomb se(v), ITU-T H.264 9.1.1 */
INTERNAL int32_t ue_to_se(uint32_t code_num) {
    uint32_t mag;
    if (code_num == 0u) {
        return 0;
    }
    mag = (code_num + 1u) >> 1;
    if ((code_num & 1u) != 0u) {
        return (int32_t)mag;
    }
    return -(int32_t)mag;
}

INTERNAL int32_t br_read_se(H264BitReader *br) {
    uint32_t code_num = br_read_ue(br);
    if (br->error != H264_OK) {
        return 0;
    }
    return ue_to_se(code_num);
}

/* ---- Profile check for High-profile SPS extensions ---- */

INTERNAL int32_t is_high_profile(uint32_t profile_idc) {
    switch (profile_idc) {
        case 100u: /* High */
        case 110u: /* High 10 */
        case 122u: /* High 4:2:2 */
        case 244u: /* High 4:4:4 Predictive */
        case 44u:  /* CAVLC 4:4:4 Intra */
        case 83u:  /* Scalable Baseline */
        case 86u:  /* Scalable High */
        case 118u: /* Multiview High */
        case 128u: /* Stereo High */
        case 138u: /* Multiview Depth High */
        case 139u: /* Enhanced Multiview Depth High */
        case 134u: /* MFC High */
        case 135u: /* MFC Depth High */
            return 1;
        default:
            return 0;
    }
}

INTERNAL void skip_scaling_list(H264BitReader *br, uint32_t size_of_list) {
    int32_t last_scale = 8;
    int32_t next_scale = 8;
    uint32_t j;
    for (j = 0u; j < size_of_list; j++) {
        if (next_scale != 0) {
            int32_t delta_scale = br_read_se(br);
            if (br->error != H264_OK) {
                return;
            }
            next_scale = (last_scale + delta_scale + 256) % 256;
        }
        last_scale = (next_scale == 0) ? last_scale : next_scale;
    }
}

/* ---- Emulation-prevention removal (internal) ---- */

INTERNAL int32_t ebsp_to_rbsp_internal(const BYTE *src, uint32_t src_len,
                                       BYTE *dst, uint32_t dst_cap,
                                       uint32_t *out_len) {
    uint32_t i = 0u;
    uint32_t o = 0u;
    uint32_t zero_count = 0u;

    if ((src == NULL && src_len > 0u) || dst == NULL || out_len == NULL) {
        return H264_ERR_INVALID_ARG;
    }
    for (i = 0u; i < src_len; i++) {
        BYTE b = src[i];
        if (zero_count >= 2u && b == 0x03u) {
            if (i + 1u < src_len) {
                BYTE next = src[i + 1u];
                if (next > 0x03u) {
                    /* Forbidden emulation-prevention sequence per 7.4.1 */
                    return H264_ERR_INVALID_EPB;
                }
            }
            zero_count = 0u;
            continue;
        }
        if (o >= dst_cap) {
            return H264_ERR_CAPACITY;
        }
        dst[o++] = b;
        if (b == 0x00u) {
            zero_count++;
        } else {
            zero_count = 0u;
        }
    }
    *out_len = o;
    return H264_OK;
}

/* ---- Core SPS RBSP parser (ITU-T H.264 7.3.2.1.1) ---- */

INTERNAL int32_t parse_sps_rbsp_internal(const BYTE *rbsp, uint32_t rbsp_len) {
    H264BitReader br;
    H264Sps sps;
    uint32_t sps_id;
    uint32_t chroma_array_type;
    uint32_t crop_unit_x;
    uint32_t crop_unit_y;
    uint32_t sub_width_c;
    uint32_t sub_height_c;
    uint32_t coded_w;
    uint32_t coded_h;
    uint32_t crop_x;
    uint32_t crop_y;
    uint32_t i;

    if (rbsp == NULL || rbsp_len < 3u) {
        return h264_fail(H264_ERR_BOUNDS);
    }

    h264_memzero(&sps, (uint32_t)sizeof(sps));
    br_init(&br, rbsp, rbsp_len);

    sps.profile_idc = (uint8_t)br_read_bits(&br, 8u);
    sps.constraint_flags = (uint8_t)br_read_bits(&br, 8u);
    sps.level_idc = (uint8_t)br_read_bits(&br, 8u);
    sps_id = br_read_ue(&br);
    if (br.error != H264_OK) {
        return h264_fail(br.error);
    }
    if (sps_id >= H264_MAX_SPS) {
        return h264_fail(H264_ERR_INVALID_VALUE);
    }
    sps.sps_id = (uint8_t)sps_id;

    /* Default chroma format is 4:2:0 (1) for non-high profiles */
    sps.chroma_format_idc = 1u;
    sps.bit_depth_luma_minus8 = 0u;
    sps.bit_depth_chroma_minus8 = 0u;

    if (is_high_profile(sps.profile_idc)) {
        uint32_t cf = br_read_ue(&br);
        if (br.error != H264_OK) {
            return h264_fail(br.error);
        }
        if (cf > 3u) {
            return h264_fail(H264_ERR_INVALID_VALUE);
        }
        sps.chroma_format_idc = (uint8_t)cf;
        if (cf == 3u) {
            sps.separate_colour_plane_flag = (uint8_t)br_read_bit(&br);
        }
        {
            uint32_t bdl = br_read_ue(&br);
            uint32_t bdc = br_read_ue(&br);
            if (br.error != H264_OK) {
                return h264_fail(br.error);
            }
            if (bdl > 6u || bdc > 6u) {
                return h264_fail(H264_ERR_INVALID_VALUE);
            }
            sps.bit_depth_luma_minus8 = (uint8_t)bdl;
            sps.bit_depth_chroma_minus8 = (uint8_t)bdc;
        }
        sps.qpprime_y_zero_transform_bypass_flag = (uint8_t)br_read_bit(&br);
        sps.seq_scaling_matrix_present_flag = (uint8_t)br_read_bit(&br);
        if (br.error != H264_OK) {
            return h264_fail(br.error);
        }
        if (sps.seq_scaling_matrix_present_flag != 0u) {
            uint32_t count = (sps.chroma_format_idc != 3u) ? 8u : 12u;
            for (i = 0u; i < count; i++) {
                uint32_t present = br_read_bit(&br);
                if (br.error != H264_OK) {
                    return h264_fail(br.error);
                }
                if (present != 0u) {
                    skip_scaling_list(&br, (i < 6u) ? 16u : 64u);
                    if (br.error != H264_OK) {
                        return h264_fail(br.error);
                    }
                }
            }
        }
    }

    {
        uint32_t l2mfn = br_read_ue(&br);
        if (br.error != H264_OK) {
            return h264_fail(br.error);
        }
        if (l2mfn > 12u) {
            return h264_fail(H264_ERR_INVALID_VALUE);
        }
        sps.log2_max_frame_num_minus4 = (uint8_t)l2mfn;
    }

    {
        uint32_t poc_type = br_read_ue(&br);
        if (br.error != H264_OK) {
            return h264_fail(br.error);
        }
        if (poc_type > 2u) {
            return h264_fail(H264_ERR_INVALID_VALUE);
        }
        sps.pic_order_cnt_type = (uint8_t)poc_type;
        if (poc_type == 0u) {
            uint32_t l2mpoc = br_read_ue(&br);
            if (br.error != H264_OK) {
                return h264_fail(br.error);
            }
            if (l2mpoc > 12u) {
                return h264_fail(H264_ERR_INVALID_VALUE);
            }
            sps.log2_max_pic_order_cnt_lsb_minus4 = (uint8_t)l2mpoc;
        } else if (poc_type == 1u) {
            sps.delta_pic_order_always_zero_flag = (uint8_t)br_read_bit(&br);
            sps.offset_for_non_ref_pic = br_read_se(&br);
            sps.offset_for_top_to_bottom_field = br_read_se(&br);
            sps.num_ref_frames_in_poc_cycle = br_read_ue(&br);
            if (br.error != H264_OK) {
                return h264_fail(br.error);
            }
            if (sps.num_ref_frames_in_poc_cycle > 255u) {
                return h264_fail(H264_ERR_INVALID_VALUE);
            }
            for (i = 0u; i < sps.num_ref_frames_in_poc_cycle; i++) {
                (void)br_read_se(&br);
                if (br.error != H264_OK) {
                    return h264_fail(br.error);
                }
            }
        }
    }

    sps.max_num_ref_frames = br_read_ue(&br);
    sps.gaps_in_frame_num_value_allowed_flag = (uint8_t)br_read_bit(&br);
    sps.pic_width_in_mbs_minus1 = br_read_ue(&br);
    sps.pic_height_in_map_units_minus1 = br_read_ue(&br);
    sps.frame_mbs_only_flag = (uint8_t)br_read_bit(&br);
    if (br.error != H264_OK) {
        return h264_fail(br.error);
    }

    if (sps.frame_mbs_only_flag == 0u) {
        sps.mb_adaptive_frame_field_flag = (uint8_t)br_read_bit(&br);
    }
    sps.direct_8x8_inference_flag = (uint8_t)br_read_bit(&br);
    sps.frame_cropping_flag = (uint8_t)br_read_bit(&br);
    if (br.error != H264_OK) {
        return h264_fail(br.error);
    }

    if (sps.frame_cropping_flag != 0u) {
        sps.frame_crop_left_offset = br_read_ue(&br);
        sps.frame_crop_right_offset = br_read_ue(&br);
        sps.frame_crop_top_offset = br_read_ue(&br);
        sps.frame_crop_bottom_offset = br_read_ue(&br);
        if (br.error != H264_OK) {
            return h264_fail(br.error);
        }
    }

    /* Check dimension arithmetic overflow before computing geometry */
    if (sps.pic_width_in_mbs_minus1 >= 0x0FFFFFFFu ||
        sps.pic_height_in_map_units_minus1 >= 0x07FFFFFFu) {
        return h264_fail(H264_ERR_OVERFLOW);
    }
    coded_w = (sps.pic_width_in_mbs_minus1 + 1u) * 16u;
    coded_h = (2u - (uint32_t)sps.frame_mbs_only_flag) *
              (sps.pic_height_in_map_units_minus1 + 1u) * 16u;
    sps.coded_width = coded_w;
    sps.coded_height = coded_h;

    chroma_array_type = (sps.separate_colour_plane_flag != 0u)
                            ? 0u
                            : (uint32_t)sps.chroma_format_idc;
    if (chroma_array_type == 0u) {
        crop_unit_x = 1u;
        crop_unit_y = 2u - (uint32_t)sps.frame_mbs_only_flag;
    } else {
        sub_width_c = (sps.chroma_format_idc == 3u) ? 1u : 2u;
        sub_height_c = (sps.chroma_format_idc == 1u) ? 2u : 1u;
        crop_unit_x = sub_width_c;
        crop_unit_y = sub_height_c * (2u - (uint32_t)sps.frame_mbs_only_flag);
    }

    if (sps.frame_crop_left_offset > 0x3FFFFFFFu - sps.frame_crop_right_offset ||
        sps.frame_crop_top_offset > 0x3FFFFFFFu - sps.frame_crop_bottom_offset) {
        return h264_fail(H264_ERR_OVERFLOW);
    }
    crop_x = (sps.frame_crop_left_offset + sps.frame_crop_right_offset) * crop_unit_x;
    crop_y = (sps.frame_crop_top_offset + sps.frame_crop_bottom_offset) * crop_unit_y;
    if (crop_x >= coded_w || crop_y >= coded_h) {
        return h264_fail(H264_ERR_INVALID_VALUE);
    }
    sps.display_width = coded_w - crop_x;
    sps.display_height = coded_h - crop_y;

    /* Optional VUI parameters (best-effort extraction of timing info) */
    if (br_bits_left(&br) > 0u) {
        sps.vui_parameters_present_flag = (uint8_t)br_read_bit(&br);
        if (br.error == H264_OK && sps.vui_parameters_present_flag != 0u) {
            uint32_t ar_present = br_read_bit(&br);
            if (br.error == H264_OK && ar_present != 0u) {
                uint32_t ar_idc = br_read_bits(&br, 8u);
                if (br.error == H264_OK && ar_idc == H264_EXTENDED_SAR) {
                    br_skip_bits(&br, 32u);
                }
            }
            if (br.error == H264_OK) {
                uint32_t os_present = br_read_bit(&br);
                if (br.error == H264_OK && os_present != 0u) {
                    br_skip_bits(&br, 1u);
                }
            }
            if (br.error == H264_OK) {
                uint32_t vs_present = br_read_bit(&br);
                if (br.error == H264_OK && vs_present != 0u) {
                    br_skip_bits(&br, 4u);
                    if (br.error == H264_OK) {
                        uint32_t cd_present = br_read_bit(&br);
                        if (br.error == H264_OK && cd_present != 0u) {
                            br_skip_bits(&br, 24u);
                        }
                    }
                }
            }
            if (br.error == H264_OK) {
                uint32_t cl_present = br_read_bit(&br);
                if (br.error == H264_OK && cl_present != 0u) {
                    (void)br_read_ue(&br);
                    (void)br_read_ue(&br);
                }
            }
            if (br.error == H264_OK) {
                uint32_t timing_present = br_read_bit(&br);
                if (br.error == H264_OK && timing_present != 0u) {
                    uint32_t nu = br_read_bits(&br, 32u);
                    uint32_t ts = br_read_bits(&br, 32u);
                    uint32_t ffr = br_read_bit(&br);
                    if (br.error == H264_OK) {
                        sps.timing_info_present_flag = 1u;
                        sps.num_units_in_tick = nu;
                        sps.time_scale = ts;
                        sps.fixed_frame_rate_flag = (uint8_t)ffr;
                    }
                }
            }
        }
    }

    sps.valid = 1u;
    h264_memcopy(&g_sps_table[sps_id], &sps, (uint32_t)sizeof(sps));
    g_last_error = H264_OK;
    return (int32_t)sps_id;
}

/* ---- Core PPS RBSP parser (ITU-T H.264 7.3.2.2) ---- */

INTERNAL int32_t parse_pps_rbsp_internal(const BYTE *rbsp, uint32_t rbsp_len) {
    H264BitReader br;
    H264Pps pps;
    uint32_t pps_id;
    uint32_t sps_id;

    if (rbsp == NULL || rbsp_len == 0u) {
        return h264_fail(H264_ERR_BOUNDS);
    }

    h264_memzero(&pps, (uint32_t)sizeof(pps));
    br_init(&br, rbsp, rbsp_len);

    pps_id = br_read_ue(&br);
    sps_id = br_read_ue(&br);
    if (br.error != H264_OK) {
        return h264_fail(br.error);
    }
    if (pps_id >= H264_MAX_PPS || sps_id >= H264_MAX_SPS) {
        return h264_fail(H264_ERR_INVALID_VALUE);
    }

    pps.pps_id = (uint8_t)pps_id;
    pps.sps_id = (uint8_t)sps_id;
    pps.entropy_coding_mode_flag = (uint8_t)br_read_bit(&br);
    pps.bottom_field_pic_order_in_frame_present_flag = (uint8_t)br_read_bit(&br);
    pps.num_slice_groups_minus1 = br_read_ue(&br);
    if (br.error != H264_OK) {
        return h264_fail(br.error);
    }
    if (pps.num_slice_groups_minus1 > 7u) {
        return h264_fail(H264_ERR_INVALID_VALUE);
    }

    if (pps.num_slice_groups_minus1 == 0u && br_bits_left(&br) > 0u) {
        uint32_t l0 = br_read_ue(&br);
        uint32_t l1 = br_read_ue(&br);
        uint32_t wp = br_read_bit(&br);
        uint32_t wbp = br_read_bits(&br, 2u);
        int32_t qp = br_read_se(&br);
        int32_t qs = br_read_se(&br);
        int32_t cqp = br_read_se(&br);
        uint32_t deblock = br_read_bit(&br);
        uint32_t cip = br_read_bit(&br);
        uint32_t rpc = br_read_bit(&br);
        if (br.error == H264_OK) {
            pps.num_ref_idx_l0_default_active_minus1 = l0;
            pps.num_ref_idx_l1_default_active_minus1 = l1;
            pps.weighted_pred_flag = (uint8_t)wp;
            pps.weighted_bipred_idc = (uint8_t)wbp;
            pps.pic_init_qp_minus26 = qp;
            pps.pic_init_qs_minus26 = qs;
            pps.chroma_qp_index_offset = cqp;
            pps.deblocking_filter_control_present_flag = (uint8_t)deblock;
            pps.constrained_intra_pred_flag = (uint8_t)cip;
            pps.redundant_pic_cnt_present_flag = (uint8_t)rpc;
            pps.core_complete = 1u;
        }
    }

    pps.valid = 1u;
    h264_memcopy(&g_pps_table[pps_id], &pps, (uint32_t)sizeof(pps));
    g_last_error = H264_OK;
    return (int32_t)pps_id;
}

/* ---- Internal Annex B start-code scanner ---- */

INTERNAL int32_t annexb_find_sc(const BYTE *buf, uint32_t len,
                                uint32_t offset, uint32_t *out_sc_len) {
    uint32_t i;
    if (buf == NULL || offset >= len) {
        return H264_ERR_EOF;
    }
    if (len < 3u || offset > len - 3u) {
        return H264_ERR_EOF;
    }
    for (i = offset; i <= len - 3u; i++) {
        if (buf[i] == 0x00u && buf[i + 1u] == 0x00u) {
            if (buf[i + 2u] == 0x01u) {
                if (out_sc_len != NULL) {
                    *out_sc_len = 3u;
                }
                return (int32_t)i;
            }
            if (buf[i + 2u] == 0x00u && i <= len - 4u && buf[i + 3u] == 0x01u) {
                if (out_sc_len != NULL) {
                    *out_sc_len = 4u;
                }
                return (int32_t)i;
            }
        }
    }
    return H264_ERR_EOF;
}

/* ---- Public WASM exports ---- */

WASM_EXPORT uint32_t h264_abi_version(void) {
    return H264_ABI_VERSION;
}

WASM_EXPORT int32_t h264_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void h264_reset(void) {
    h264_memzero(g_sps_table, (uint32_t)sizeof(g_sps_table));
    h264_memzero(g_pps_table, (uint32_t)sizeof(g_pps_table));
    h264_memzero(&g_avcc_cfg, (uint32_t)sizeof(g_avcc_cfg));
    h264_memzero(&g_br, (uint32_t)sizeof(g_br));
    g_last_error = H264_OK;
}

WASM_EXPORT BYTE *h264_get_input_buf(void) {
    return g_input_buf;
}

WASM_EXPORT uint32_t h264_get_input_cap(void) {
    return H264_INPUT_BUF_CAP;
}

WASM_EXPORT BYTE *h264_get_rbsp_buf(void) {
    return g_rbsp_buf;
}

WASM_EXPORT uint32_t h264_get_rbsp_cap(void) {
    return H264_RBSP_BUF_CAP;
}

/* ---- NAL unit header helpers ---- */

WASM_EXPORT uint32_t h264_nal_forbidden_zero(BYTE header) {
    return ((uint32_t)header >> 7) & 1u;
}

WASM_EXPORT uint32_t h264_nal_ref_idc(BYTE header) {
    return ((uint32_t)header >> 5) & 3u;
}

WASM_EXPORT uint32_t h264_nal_unit_type(BYTE header) {
    return (uint32_t)header & 0x1Fu;
}

WASM_EXPORT int32_t h264_parse_nal_header(const BYTE *nal, uint32_t len,
                                          uint32_t *out_forbidden,
                                          uint32_t *out_ref_idc,
                                          uint32_t *out_type) {
    BYTE h;
    if (nal == NULL || len == 0u) {
        return h264_fail(H264_ERR_BOUNDS);
    }
    h = nal[0];
    if (out_forbidden != NULL) {
        *out_forbidden = h264_nal_forbidden_zero(h);
    }
    if (out_ref_idc != NULL) {
        *out_ref_idc = h264_nal_ref_idc(h);
    }
    if (out_type != NULL) {
        *out_type = h264_nal_unit_type(h);
    }
    g_last_error = H264_OK;
    return H264_OK;
}

/* ---- Annex B start-code scanner exports ---- */

WASM_EXPORT int32_t h264_annexb_find_start_code(const BYTE *buf, uint32_t len,
                                                uint32_t offset,
                                                uint32_t *out_sc_len) {
    return annexb_find_sc(buf, len, offset, out_sc_len);
}

WASM_EXPORT int32_t h264_annexb_next_nal(const BYTE *buf, uint32_t len,
                                         uint32_t *io_cursor,
                                         uint32_t *out_nal_off,
                                         uint32_t *out_nal_len,
                                         uint32_t *out_sc_len) {
    uint32_t sc_len = 0u;
    int32_t sc_pos;
    uint32_t nal_start;
    uint32_t next_sc_len = 0u;
    int32_t next_sc_pos;
    uint32_t nal_end;

    if (buf == NULL || io_cursor == NULL) {
        return h264_fail(H264_ERR_INVALID_ARG);
    }
    if (*io_cursor >= len) {
        return H264_ERR_EOF;
    }

    sc_pos = annexb_find_sc(buf, len, *io_cursor, &sc_len);
    if (sc_pos < 0) {
        *io_cursor = len;
        return H264_ERR_EOF;
    }

    nal_start = (uint32_t)sc_pos + sc_len;
    next_sc_pos = annexb_find_sc(buf, len, nal_start, &next_sc_len);
    if (next_sc_pos < 0) {
        nal_end = len;
        *io_cursor = len;
    } else {
        nal_end = (uint32_t)next_sc_pos;
        *io_cursor = (uint32_t)next_sc_pos;
    }

    /* Strip trailing zero padding bytes before next start code or EOF */
    while (nal_end > nal_start && buf[nal_end - 1u] == 0x00u) {
        nal_end--;
    }

    if (out_nal_off != NULL) {
        *out_nal_off = nal_start;
    }
    if (out_nal_len != NULL) {
        *out_nal_len = nal_end - nal_start;
    }
    if (out_sc_len != NULL) {
        *out_sc_len = sc_len;
    }
    g_last_error = H264_OK;
    return H264_OK;
}

WASM_EXPORT int32_t h264_annexb_count_nals(const BYTE *buf, uint32_t len) {
    uint32_t cursor = 0u;
    uint32_t nal_off = 0u;
    uint32_t nal_len = 0u;
    uint32_t sc_len = 0u;
    int32_t count = 0;

    if (buf == NULL && len > 0u) {
        return h264_fail(H264_ERR_INVALID_ARG);
    }
    while (h264_annexb_next_nal(buf, len, &cursor, &nal_off, &nal_len, &sc_len) == H264_OK) {
        count++;
    }
    return count;
}

WASM_EXPORT int32_t h264_annexb_get_nal_at(const BYTE *buf, uint32_t len,
                                           uint32_t index,
                                           uint32_t *out_nal_off,
                                           uint32_t *out_nal_len,
                                           uint32_t *out_sc_len) {
    uint32_t cursor = 0u;
    uint32_t nal_off = 0u;
    uint32_t nal_len = 0u;
    uint32_t sc_len = 0u;
    uint32_t i = 0u;

    if (buf == NULL && len > 0u) {
        return h264_fail(H264_ERR_INVALID_ARG);
    }
    while (h264_annexb_next_nal(buf, len, &cursor, &nal_off, &nal_len, &sc_len) == H264_OK) {
        if (i == index) {
            if (out_nal_off != NULL) {
                *out_nal_off = nal_off;
            }
            if (out_nal_len != NULL) {
                *out_nal_len = nal_len;
            }
            if (out_sc_len != NULL) {
                *out_sc_len = sc_len;
            }
            return H264_OK;
        }
        i++;
    }
    return H264_ERR_EOF;
}

/* ---- AVCC length-prefixed NAL walker exports ---- */

WASM_EXPORT int32_t h264_avcc_next_nal(const BYTE *buf, uint32_t len,
                                       uint32_t length_size,
                                       uint32_t *io_cursor,
                                       uint32_t *out_nal_off,
                                       uint32_t *out_nal_len) {
    uint32_t cur;
    uint32_t nal_len;

    if (buf == NULL || io_cursor == NULL) {
        return h264_fail(H264_ERR_INVALID_ARG);
    }
    if (length_size < 1u || length_size > 4u) {
        return h264_fail(H264_ERR_BAD_LENGTH_SIZE);
    }
    cur = *io_cursor;
    if (cur >= len) {
        return H264_ERR_EOF;
    }
    if (len - cur < length_size) {
        return h264_fail(H264_ERR_BOUNDS);
    }
    nal_len = h264_read_be(buf + cur, length_size);
    cur += length_size;
    if (len - cur < nal_len) {
        return h264_fail(H264_ERR_BOUNDS);
    }
    if (out_nal_off != NULL) {
        *out_nal_off = cur;
    }
    if (out_nal_len != NULL) {
        *out_nal_len = nal_len;
    }
    *io_cursor = cur + nal_len;
    g_last_error = H264_OK;
    return H264_OK;
}

WASM_EXPORT int32_t h264_avcc_count_nals(const BYTE *buf, uint32_t len,
                                         uint32_t length_size) {
    uint32_t cursor = 0u;
    uint32_t nal_off = 0u;
    uint32_t nal_len = 0u;
    int32_t count = 0;
    int32_t rc;

    if (buf == NULL && len > 0u) {
        return h264_fail(H264_ERR_INVALID_ARG);
    }
    if (length_size < 1u || length_size > 4u) {
        return h264_fail(H264_ERR_BAD_LENGTH_SIZE);
    }
    while ((rc = h264_avcc_next_nal(buf, len, length_size, &cursor,
                                    &nal_off, &nal_len)) == H264_OK) {
        count++;
    }
    if (rc != H264_ERR_EOF) {
        return rc;
    }
    return count;
}

WASM_EXPORT int32_t h264_avcc_get_nal_at(const BYTE *buf, uint32_t len,
                                         uint32_t length_size,
                                         uint32_t index,
                                         uint32_t *out_nal_off,
                                         uint32_t *out_nal_len) {
    uint32_t cursor = 0u;
    uint32_t nal_off = 0u;
    uint32_t nal_len = 0u;
    uint32_t i = 0u;
    int32_t rc;

    if (buf == NULL && len > 0u) {
        return h264_fail(H264_ERR_INVALID_ARG);
    }
    if (length_size < 1u || length_size > 4u) {
        return h264_fail(H264_ERR_BAD_LENGTH_SIZE);
    }
    while ((rc = h264_avcc_next_nal(buf, len, length_size, &cursor,
                                    &nal_off, &nal_len)) == H264_OK) {
        if (i == index) {
            if (out_nal_off != NULL) {
                *out_nal_off = nal_off;
            }
            if (out_nal_len != NULL) {
                *out_nal_len = nal_len;
            }
            return H264_OK;
        }
        i++;
    }
    return rc;
}

/* ---- Emulation-prevention removal exports ---- */

WASM_EXPORT int32_t h264_ebsp_to_rbsp_into(const BYTE *src, uint32_t src_len,
                                           BYTE *dst, uint32_t dst_cap,
                                           uint32_t *out_len) {
    int32_t rc = ebsp_to_rbsp_internal(src, src_len, dst, dst_cap, out_len);
    if (rc != H264_OK) {
        return h264_fail(rc);
    }
    g_last_error = H264_OK;
    return H264_OK;
}

WASM_EXPORT int32_t h264_ebsp_to_rbsp(const BYTE *src, uint32_t src_len) {
    uint32_t out_len = 0u;
    int32_t rc = ebsp_to_rbsp_internal(src, src_len, g_rbsp_buf,
                                       H264_RBSP_BUF_CAP, &out_len);
    if (rc != H264_OK) {
        return h264_fail(rc);
    }
    g_last_error = H264_OK;
    return (int32_t)out_len;
}

/* ---- Stateful bit reader & Exp-Golomb exports ---- */

WASM_EXPORT void h264_br_init(const BYTE *buf, uint32_t len) {
    br_init(&g_br, buf, len);
}

WASM_EXPORT uint32_t h264_br_bits_left(void) {
    return br_bits_left(&g_br);
}

WASM_EXPORT uint32_t h264_br_byte_aligned(void) {
    return (g_br.bit_pos == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t h264_br_read_bit(void) {
    return br_read_bit(&g_br);
}

WASM_EXPORT uint32_t h264_br_read_bits(uint32_t n) {
    return br_read_bits(&g_br, n);
}

WASM_EXPORT void h264_br_skip_bits(uint32_t n) {
    br_skip_bits(&g_br, n);
}

WASM_EXPORT uint32_t h264_br_read_ue(void) {
    return br_read_ue(&g_br);
}

WASM_EXPORT int32_t h264_br_read_se(void) {
    return br_read_se(&g_br);
}

WASM_EXPORT int32_t h264_br_get_error(void) {
    return g_br.error;
}

WASM_EXPORT int32_t h264_ue_to_se(uint32_t code_num) {
    return ue_to_se(code_num);
}

/* ---- SPS / PPS parser exports ---- */

WASM_EXPORT int32_t h264_parse_sps_rbsp(const BYTE *rbsp, uint32_t rbsp_len) {
    return parse_sps_rbsp_internal(rbsp, rbsp_len);
}

WASM_EXPORT int32_t h264_parse_sps(const BYTE *nal, uint32_t nal_len) {
    uint32_t rbsp_len = 0u;
    int32_t rc;
    if (nal == NULL || nal_len < 4u) {
        return h264_fail(H264_ERR_BOUNDS);
    }
    if (h264_nal_forbidden_zero(nal[0]) != 0u) {
        return h264_fail(H264_ERR_BAD_NAL_HEADER);
    }
    if (h264_nal_unit_type(nal[0]) != H264_NAL_SPS) {
        return h264_fail(H264_ERR_BAD_NAL_TYPE);
    }
    rc = ebsp_to_rbsp_internal(nal + 1u, nal_len - 1u,
                               g_rbsp_buf, H264_RBSP_BUF_CAP, &rbsp_len);
    if (rc != H264_OK) {
        return h264_fail(rc);
    }
    return parse_sps_rbsp_internal(g_rbsp_buf, rbsp_len);
}

WASM_EXPORT int32_t h264_parse_pps_rbsp(const BYTE *rbsp, uint32_t rbsp_len) {
    return parse_pps_rbsp_internal(rbsp, rbsp_len);
}

WASM_EXPORT int32_t h264_parse_pps(const BYTE *nal, uint32_t nal_len) {
    uint32_t rbsp_len = 0u;
    int32_t rc;
    if (nal == NULL || nal_len < 2u) {
        return h264_fail(H264_ERR_BOUNDS);
    }
    if (h264_nal_forbidden_zero(nal[0]) != 0u) {
        return h264_fail(H264_ERR_BAD_NAL_HEADER);
    }
    if (h264_nal_unit_type(nal[0]) != H264_NAL_PPS) {
        return h264_fail(H264_ERR_BAD_NAL_TYPE);
    }
    rc = ebsp_to_rbsp_internal(nal + 1u, nal_len - 1u,
                               g_rbsp_buf, H264_RBSP_BUF_CAP, &rbsp_len);
    if (rc != H264_OK) {
        return h264_fail(rc);
    }
    return parse_pps_rbsp_internal(g_rbsp_buf, rbsp_len);
}

WASM_EXPORT int32_t h264_parse_annexb_param_sets(const BYTE *buf, uint32_t len) {
    uint32_t cursor = 0u;
    uint32_t nal_off = 0u;
    uint32_t nal_len = 0u;
    uint32_t sc_len = 0u;
    int32_t parsed = 0;

    if (buf == NULL && len > 0u) {
        return h264_fail(H264_ERR_INVALID_ARG);
    }
    while (h264_annexb_next_nal(buf, len, &cursor, &nal_off, &nal_len, &sc_len) == H264_OK) {
        uint32_t ntype;
        if (nal_len == 0u) {
            continue;
        }
        ntype = h264_nal_unit_type(buf[nal_off]);
        if (ntype == H264_NAL_SPS) {
            if (h264_parse_sps(buf + nal_off, nal_len) >= 0) {
                parsed++;
            }
        } else if (ntype == H264_NAL_PPS) {
            if (h264_parse_pps(buf + nal_off, nal_len) >= 0) {
                parsed++;
            }
        }
    }
    return parsed;
}

/* ---- AVCDecoderConfigurationRecord (ISO/IEC 14496-15) ---- */

WASM_EXPORT int32_t h264_avcc_parse_config(const BYTE *buf, uint32_t len) {
    uint32_t pos;
    uint32_t num_sps;
    uint32_t num_pps;
    uint32_t i;

    if (buf == NULL || len < 7u) {
        return h264_fail(H264_ERR_BAD_AVCC);
    }
    if (buf[0] != 1u) {
        return h264_fail(H264_ERR_BAD_AVCC);
    }

    h264_memzero(&g_avcc_cfg, (uint32_t)sizeof(g_avcc_cfg));
    g_avcc_cfg.profile_indication = buf[1];
    g_avcc_cfg.profile_compatibility = buf[2];
    g_avcc_cfg.level_indication = buf[3];
    g_avcc_cfg.length_size = (uint8_t)((buf[4] & 0x03u) + 1u);
    num_sps = (uint32_t)(buf[5] & 0x1Fu);
    pos = 6u;

    for (i = 0u; i < num_sps; i++) {
        uint32_t slen;
        if (len - pos < 2u) {
            return h264_fail(H264_ERR_BOUNDS);
        }
        slen = h264_read_be(buf + pos, 2u);
        pos += 2u;
        if (len - pos < slen) {
            return h264_fail(H264_ERR_BOUNDS);
        }
        if (slen > 0u && h264_parse_sps(buf + pos, slen) >= 0) {
            g_avcc_cfg.sps_count++;
        }
        pos += slen;
    }

    if (pos >= len) {
        return h264_fail(H264_ERR_BOUNDS);
    }
    num_pps = (uint32_t)buf[pos++];
    for (i = 0u; i < num_pps; i++) {
        uint32_t plen;
        if (len - pos < 2u) {
            return h264_fail(H264_ERR_BOUNDS);
        }
        plen = h264_read_be(buf + pos, 2u);
        pos += 2u;
        if (len - pos < plen) {
            return h264_fail(H264_ERR_BOUNDS);
        }
        if (plen > 0u && h264_parse_pps(buf + pos, plen) >= 0) {
            g_avcc_cfg.pps_count++;
        }
        pos += plen;
    }

    g_avcc_cfg.valid = 1u;
    g_last_error = H264_OK;
    return H264_OK;
}

WASM_EXPORT uint32_t h264_avcc_config_get_length_size(void) {
    return g_avcc_cfg.valid ? (uint32_t)g_avcc_cfg.length_size : 0u;
}

WASM_EXPORT uint32_t h264_avcc_config_get_profile(void) {
    return g_avcc_cfg.valid ? (uint32_t)g_avcc_cfg.profile_indication : 0u;
}

WASM_EXPORT uint32_t h264_avcc_config_get_compat(void) {
    return g_avcc_cfg.valid ? (uint32_t)g_avcc_cfg.profile_compatibility : 0u;
}

WASM_EXPORT uint32_t h264_avcc_config_get_level(void) {
    return g_avcc_cfg.valid ? (uint32_t)g_avcc_cfg.level_indication : 0u;
}

WASM_EXPORT uint32_t h264_avcc_config_get_sps_count(void) {
    return g_avcc_cfg.valid ? g_avcc_cfg.sps_count : 0u;
}

WASM_EXPORT uint32_t h264_avcc_config_get_pps_count(void) {
    return g_avcc_cfg.valid ? g_avcc_cfg.pps_count : 0u;
}

/* ---- SPS getter exports ---- */

#define SPS_GETTER_U32(name, expr)                                        \
    WASM_EXPORT uint32_t name(uint32_t sps_id) {                          \
        if (sps_id >= H264_MAX_SPS || g_sps_table[sps_id].valid == 0u) {  \
            return 0u;                                                    \
        }                                                                 \
        return (uint32_t)(expr);                                          \
    }

WASM_EXPORT uint32_t h264_sps_is_valid(uint32_t sps_id) {
    if (sps_id >= H264_MAX_SPS) {
        return 0u;
    }
    return (uint32_t)g_sps_table[sps_id].valid;
}

SPS_GETTER_U32(h264_sps_get_profile_idc,               g_sps_table[sps_id].profile_idc)
SPS_GETTER_U32(h264_sps_get_constraint_flags,          g_sps_table[sps_id].constraint_flags)
SPS_GETTER_U32(h264_sps_get_level_idc,                 g_sps_table[sps_id].level_idc)
SPS_GETTER_U32(h264_sps_get_chroma_format_idc,         g_sps_table[sps_id].chroma_format_idc)
SPS_GETTER_U32(h264_sps_get_bit_depth_luma,            8u + g_sps_table[sps_id].bit_depth_luma_minus8)
SPS_GETTER_U32(h264_sps_get_bit_depth_chroma,          8u + g_sps_table[sps_id].bit_depth_chroma_minus8)
SPS_GETTER_U32(h264_sps_get_log2_max_frame_num_minus4, g_sps_table[sps_id].log2_max_frame_num_minus4)
SPS_GETTER_U32(h264_sps_get_pic_order_cnt_type,        g_sps_table[sps_id].pic_order_cnt_type)
SPS_GETTER_U32(h264_sps_get_max_num_ref_frames,        g_sps_table[sps_id].max_num_ref_frames)
SPS_GETTER_U32(h264_sps_get_pic_width_in_mbs,          g_sps_table[sps_id].pic_width_in_mbs_minus1 + 1u)
SPS_GETTER_U32(h264_sps_get_pic_height_in_mbs,         (2u - g_sps_table[sps_id].frame_mbs_only_flag) * (g_sps_table[sps_id].pic_height_in_map_units_minus1 + 1u))
SPS_GETTER_U32(h264_sps_get_frame_mbs_only,            g_sps_table[sps_id].frame_mbs_only_flag)
SPS_GETTER_U32(h264_sps_get_mb_aff,                    g_sps_table[sps_id].mb_adaptive_frame_field_flag)
SPS_GETTER_U32(h264_sps_get_crop_flag,                 g_sps_table[sps_id].frame_cropping_flag)
SPS_GETTER_U32(h264_sps_get_crop_left,                 g_sps_table[sps_id].frame_crop_left_offset)
SPS_GETTER_U32(h264_sps_get_crop_right,                g_sps_table[sps_id].frame_crop_right_offset)
SPS_GETTER_U32(h264_sps_get_crop_top,                  g_sps_table[sps_id].frame_crop_top_offset)
SPS_GETTER_U32(h264_sps_get_crop_bottom,               g_sps_table[sps_id].frame_crop_bottom_offset)
SPS_GETTER_U32(h264_sps_get_coded_width,               g_sps_table[sps_id].coded_width)
SPS_GETTER_U32(h264_sps_get_coded_height,              g_sps_table[sps_id].coded_height)
SPS_GETTER_U32(h264_sps_get_display_width,             g_sps_table[sps_id].display_width)
SPS_GETTER_U32(h264_sps_get_display_height,            g_sps_table[sps_id].display_height)
SPS_GETTER_U32(h264_sps_get_vui_present,               g_sps_table[sps_id].vui_parameters_present_flag)
SPS_GETTER_U32(h264_sps_get_timing_present,            g_sps_table[sps_id].timing_info_present_flag)
SPS_GETTER_U32(h264_sps_get_num_units_in_tick,         g_sps_table[sps_id].num_units_in_tick)
SPS_GETTER_U32(h264_sps_get_time_scale,                g_sps_table[sps_id].time_scale)
SPS_GETTER_U32(h264_sps_get_fixed_frame_rate,          g_sps_table[sps_id].fixed_frame_rate_flag)

/* ---- PPS getter exports ---- */

#define PPS_GETTER_U32(name, expr)                                        \
    WASM_EXPORT uint32_t name(uint32_t pps_id) {                          \
        if (pps_id >= H264_MAX_PPS || g_pps_table[pps_id].valid == 0u) {  \
            return 0u;                                                    \
        }                                                                 \
        return (uint32_t)(expr);                                          \
    }

WASM_EXPORT uint32_t h264_pps_is_valid(uint32_t pps_id) {
    if (pps_id >= H264_MAX_PPS) {
        return 0u;
    }
    return (uint32_t)g_pps_table[pps_id].valid;
}

PPS_GETTER_U32(h264_pps_get_sps_id,                           g_pps_table[pps_id].sps_id)
PPS_GETTER_U32(h264_pps_get_entropy_coding_mode,              g_pps_table[pps_id].entropy_coding_mode_flag)
PPS_GETTER_U32(h264_pps_get_pic_order_present,                g_pps_table[pps_id].bottom_field_pic_order_in_frame_present_flag)
PPS_GETTER_U32(h264_pps_get_num_slice_groups_minus1,          g_pps_table[pps_id].num_slice_groups_minus1)
PPS_GETTER_U32(h264_pps_get_num_ref_idx_l0_default_active_m1, g_pps_table[pps_id].num_ref_idx_l0_default_active_minus1)
PPS_GETTER_U32(h264_pps_get_num_ref_idx_l1_default_active_m1, g_pps_table[pps_id].num_ref_idx_l1_default_active_minus1)
PPS_GETTER_U32(h264_pps_get_weighted_pred_flag,               g_pps_table[pps_id].weighted_pred_flag)
PPS_GETTER_U32(h264_pps_get_weighted_bipred_idc,              g_pps_table[pps_id].weighted_bipred_idc)
PPS_GETTER_U32(h264_pps_get_deblocking_filter_control,        g_pps_table[pps_id].deblocking_filter_control_present_flag)
PPS_GETTER_U32(h264_pps_get_constrained_intra_pred,           g_pps_table[pps_id].constrained_intra_pred_flag)
PPS_GETTER_U32(h264_pps_get_redundant_pic_cnt_present,        g_pps_table[pps_id].redundant_pic_cnt_present_flag)

WASM_EXPORT int32_t h264_pps_get_pic_init_qp_minus26(uint32_t pps_id) {
    if (pps_id >= H264_MAX_PPS || g_pps_table[pps_id].valid == 0u) {
        return 0;
    }
    return g_pps_table[pps_id].pic_init_qp_minus26;
}
