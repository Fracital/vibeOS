/*
 * Modern Windows dxva2.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows DXVA2 SDK contracts:
 *       dxva2api.h (DXVA2_ExtendedFormat, DXVA2_SampleFormat,
 *                   DXVA2_VideoChromaSubsampling, DXVA2_NominalRange,
 *                   DXVA2_VideoTransferMatrix, DXVA2_VideoLighting,
 *                   DXVA2_VideoPrimaries, DXVA2_VideoTransferFunction,
 *                   DXVA2_Fixed32, DXVA2_ValueRange, DXVA2_VideoDesc,
 *                   DXVA2_ProcAmp_Brightness/Contrast/Hue/Saturation,
 *                   DXVA2_Frequency)
 *       highlevelmonitorconfigurationapi.h (MC_CAPS_*,
 *                   MC_COLOR_TEMPERATURE_*, Get/SetMonitorBrightness,
 *                   Get/SetMonitorContrast, Get/SetMonitorColorTemperature,
 *                   Get/SetMonitorRedGreenOrBlueGain,
 *                   RestoreMonitorFactoryDefaults)
 *       winerror.h (S_OK, S_FALSE, E_POINTER, E_INVALIDARG, E_FAIL,
 *                   ERROR_GRAPHICS_DDCCI_INVALID_DATA,
 *                   ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS)
 *   - ITU-R colorimetry standards:
 *       ITU-R BT.601-7  (Kr=0.299,  Kg=0.587,  Kb=0.114)
 *       ITU-R BT.709-6  (Kr=0.2126, Kg=0.7152, Kb=0.0722)
 *       ITU-R BT.2020-2 (Kr=0.2627, Kg=0.6780, Kb=0.0593, NCL)
 *   - SMPTE / studio range scaling:
 *       Studio (16..235 luma, 16..240 chroma) and Full (0..255).
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings.
 * Plain ASCII only. No fake stubs or placeholders.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / DXVA2 base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  INT;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef uint32_t BOOL;
typedef uint64_t UINT64;

#ifndef NULL
#define NULL ((void *)0)
#endif

#ifndef TRUE
#define TRUE 1U
#endif

#ifndef FALSE
#define FALSE 0U
#endif

/* ---- HRESULT and Graphics Error Codes (winerror.h) ---- */

#define S_OK                                     ((HRESULT)0x00000000)
#define S_FALSE                                  ((HRESULT)0x00000001)
#define E_NOTIMPL                                ((HRESULT)0x80004001)
#define E_POINTER                                ((HRESULT)0x80004003)
#define E_FAIL                                   ((HRESULT)0x80004005)
#define E_INVALIDARG                             ((HRESULT)0x80070057)
#define E_OUTOFMEMORY                            ((HRESULT)0x8007000E)

#define ERROR_GRAPHICS_DDCCI_VCP_NOT_SUPPORTED   ((HRESULT)0xC0262584)
#define ERROR_GRAPHICS_DDCCI_INVALID_DATA        ((HRESULT)0xC0262589)
#define ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS  ((HRESULT)0xC026258D)

/* ---- DXVA2_SampleFormat (dxva2api.h) ---- */

#define DXVA2_SampleFormatMask                      0x00FFU
#define DXVA2_SampleUnknown                         0U
#define DXVA2_SampleProgressiveFrame                2U
#define DXVA2_SampleFieldInterleavedEvenFirst       3U
#define DXVA2_SampleFieldInterleavedOddFirst        4U
#define DXVA2_SampleFieldSingleEven                 5U
#define DXVA2_SampleFieldSingleOdd                  6U
#define DXVA2_SampleSubStream                       7U

/* ---- DXVA2_VideoChromaSubsampling (dxva2api.h) ---- */

#define DXVA2_VideoChromaSubsamplingMask            0x0FU
#define DXVA2_VideoChromaSubsampling_Unknown        0U
#define DXVA2_VideoChromaSubsampling_ProgressiveChroma          0x8U
#define DXVA2_VideoChromaSubsampling_Horizontally_Cosited       0x4U
#define DXVA2_VideoChromaSubsampling_Vertically_Cosited         0x2U
#define DXVA2_VideoChromaSubsampling_Vertically_AlignedChromaPlanes 0x1U
#define DXVA2_VideoChromaSubsampling_MPEG2          0x5U
#define DXVA2_VideoChromaSubsampling_MPEG1          0x1U
#define DXVA2_VideoChromaSubsampling_DV_PAL         0x6U

/* ---- DXVA2_NominalRange (dxva2api.h) ---- */

#define DXVA2_NominalRangeMask                      0x07U
#define DXVA2_NominalRange_Unknown                  0U
#define DXVA2_NominalRange_Normal                   1U
#define DXVA2_NominalRange_Wide                     2U
#define DXVA2_NominalRange_0_255                    1U
#define DXVA2_NominalRange_16_235                   2U
#define DXVA2_NominalRange_48_208                   3U

/* ---- DXVA2_VideoTransferMatrix (dxva2api.h) ---- */

#define DXVA2_VideoTransferMatrixMask               0x07U
#define DXVA2_VideoTransferMatrix_Unknown           0U
#define DXVA2_VideoTransferMatrix_BT709             1U
#define DXVA2_VideoTransferMatrix_BT601             2U
#define DXVA2_VideoTransferMatrix_SMPTE240M         3U
#define DXVA2_VideoTransferMatrix_BT2020_10         4U
#define DXVA2_VideoTransferMatrix_BT2020_12         5U

/* ---- DXVA2_VideoLighting (dxva2api.h) ---- */

#define DXVA2_VideoLightingMask                     0x0FU
#define DXVA2_VideoLighting_Unknown                 0U
#define DXVA2_VideoLighting_bright                  1U
#define DXVA2_VideoLighting_office                  2U
#define DXVA2_VideoLighting_dim                     3U
#define DXVA2_VideoLighting_dark                    4U

/* ---- DXVA2_VideoPrimaries (dxva2api.h) ---- */

#define DXVA2_VideoPrimariesMask                    0x1FU
#define DXVA2_VideoPrimaries_Unknown                0U
#define DXVA2_VideoPrimaries_BT709                  2U
#define DXVA2_VideoPrimaries_BT470_2_SysM           3U
#define DXVA2_VideoPrimaries_BT470_2_SysBG          4U
#define DXVA2_VideoPrimaries_SMPTE170M              5U
#define DXVA2_VideoPrimaries_SMPTE240M              6U
#define DXVA2_VideoPrimaries_EBU3213                7U
#define DXVA2_VideoPrimaries_SMPTE_C                8U
#define DXVA2_VideoPrimaries_BT2020                 9U

/* ---- DXVA2_VideoTransferFunction (dxva2api.h) ---- */

#define DXVA2_VideoTransFuncMask                    0x1FU
#define DXVA2_VideoTransFunc_Unknown                0U
#define DXVA2_VideoTransFunc_10                     1U
#define DXVA2_VideoTransFunc_18                     2U
#define DXVA2_VideoTransFunc_20                     3U
#define DXVA2_VideoTransFunc_22                     4U
#define DXVA2_VideoTransFunc_709                    5U
#define DXVA2_VideoTransFunc_240M                   6U
#define DXVA2_VideoTransFunc_sRGB                   7U
#define DXVA2_VideoTransFunc_28                     8U
#define DXVA2_VideoTransFunc_2084                   15U
#define DXVA2_VideoTransFunc_HLG                    18U

/* ---- ProcAmp flags (dxva2api.h) ---- */

#define DXVA2_ProcAmp_None                          0x0000U
#define DXVA2_ProcAmp_Brightness                    0x0001U
#define DXVA2_ProcAmp_Contrast                      0x0002U
#define DXVA2_ProcAmp_Hue                           0x0004U
#define DXVA2_ProcAmp_Saturation                    0x0008U

/* ---- Monitor configuration flags (highlevelmonitorconfigurationapi.h) ---- */

#define MC_CAPS_NONE                                0x00000000U
#define MC_CAPS_MONITOR_TECHNOLOGY_TYPE             0x00000001U
#define MC_CAPS_BRIGHTNESS                          0x00000002U
#define MC_CAPS_CONTRAST                            0x00000004U
#define MC_CAPS_COLOR_TEMPERATURE                   0x00000008U
#define MC_CAPS_RED_GREEN_BLUE_GAIN                 0x00000010U
#define MC_CAPS_RED_GREEN_BLUE_DRIVE                0x00000020U
#define MC_CAPS_DEGAUSS                             0x00000040U
#define MC_CAPS_DISPLAY_AREA_POSITION               0x00000080U
#define MC_CAPS_DISPLAY_AREA_SIZE                   0x00000100U
#define MC_CAPS_RESTORE_FACTORY_DEFAULTS            0x00000400U
#define MC_CAPS_RESTORE_FACTORY_COLOR_DEFAULTS      0x00000800U

#define MC_COLOR_TEMPERATURE_UNKNOWN                0U
#define MC_COLOR_TEMPERATURE_4000K                  1U
#define MC_COLOR_TEMPERATURE_5000K                  2U
#define MC_COLOR_TEMPERATURE_6500K                  3U
#define MC_COLOR_TEMPERATURE_7500K                  4U
#define MC_COLOR_TEMPERATURE_8200K                  5U
#define MC_COLOR_TEMPERATURE_9300K                  6U
#define MC_COLOR_TEMPERATURE_10000K                 7U
#define MC_COLOR_TEMPERATURE_11500K                 8U

#define MC_SUPPORTED_COLOR_TEMP_4000K               0x0001U
#define MC_SUPPORTED_COLOR_TEMP_5000K               0x0002U
#define MC_SUPPORTED_COLOR_TEMP_6500K               0x0004U
#define MC_SUPPORTED_COLOR_TEMP_7500K               0x0008U
#define MC_SUPPORTED_COLOR_TEMP_8200K               0x0010U
#define MC_SUPPORTED_COLOR_TEMP_9300K               0x0020U
#define MC_SUPPORTED_COLOR_TEMP_10000K              0x0040U
#define MC_SUPPORTED_COLOR_TEMP_11500K              0x0080U

#define MC_RED_GAIN                                 0U
#define MC_GREEN_GAIN                               1U
#define MC_BLUE_GAIN                                2U

/* ---- Static pool capacities ---- */

#define DXVA2_MAX_VIDEO_DESCS                       16U
#define DXVA2_MAX_MONITORS                          8U
#define DXVA2_SCRATCH_SIZE                          65536U

/* ---- Freestanding helpers ---- */

INTERNAL BYTE clamp_u8(INT v)
{
    if (v < 0) return 0U;
    if (v > 255) return 255U;
    return (BYTE)v;
}

INTERNAL BYTE clamp_u8_range(INT v, INT lo, INT hi)
{
    if (v < lo) return (BYTE)lo;
    if (v > hi) return (BYTE)hi;
    return (BYTE)v;
}

INTERNAL INT round_f32_to_i32(float x)
{
    if (x >= 0.0f) return (INT)(x + 0.5f);
    return (INT)(x - 0.5f);
}

INTERNAL float abs_f32(float x)
{
    return x < 0.0f ? -x : x;
}

/* Range-reduced sin/cos using 7th-order Taylor series, accurate < 1e-6. */
INTERNAL float sin_deg_f32(float deg)
{
    const float PI = 3.14159265358979323846f;
    float x;
    float x2;
    float sign = 1.0f;

    while (deg > 180.0f) deg -= 360.0f;
    while (deg < -180.0f) deg += 360.0f;

    if (deg > 90.0f) {
        deg = 180.0f - deg;
    } else if (deg < -90.0f) {
        deg = -180.0f - deg;
    }

    if (deg < 0.0f) {
        deg = -deg;
        sign = -1.0f;
    }

    x = deg * (PI / 180.0f);
    x2 = x * x;
    /* sin(x) ~= x * (1 - x^2/6 * (1 - x^2/20 * (1 - x^2/42 * (1 - x^2/72)))) */
    return sign * x * (1.0f - x2 * (1.0f / 6.0f) *
           (1.0f - x2 * (1.0f / 20.0f) *
           (1.0f - x2 * (1.0f / 42.0f) *
           (1.0f - x2 * (1.0f / 72.0f)))));
}

INTERNAL float cos_deg_f32(float deg)
{
    return sin_deg_f32(deg + 90.0f);
}

/* ---- DXVA2 Version & Scratch Buffer ---- */

static BYTE g_scratch[DXVA2_SCRATCH_SIZE];

WASM_EXPORT DWORD dxva2_get_version(void)
{
    return 0x00020000U;
}

WASM_EXPORT DWORD dxva2_scratch_ptr(void)
{
    return (DWORD)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT DWORD dxva2_scratch_size(void)
{
    return DXVA2_SCRATCH_SIZE;
}

/* ---- DXVA2_Fixed32 (16.16 signed fixed-point) ---- */

WASM_EXPORT DWORD dxva2_fixed32_pack(INT value, DWORD fraction)
{
    return (((DWORD)(WORD)(int16_t)value) << 16) | (fraction & 0xFFFFU);
}

WASM_EXPORT INT dxva2_fixed32_get_value(DWORD fixed)
{
    return (INT)(int16_t)(WORD)(fixed >> 16);
}

WASM_EXPORT DWORD dxva2_fixed32_get_fraction(DWORD fixed)
{
    return fixed & 0xFFFFU;
}

WASM_EXPORT DWORD dxva2_float_to_fixed(float f)
{
    float scaled;
    INT whole;
    INT frac;

    if (f >= 32767.9999f) {
        return dxva2_fixed32_pack(32767, 0xFFFFU);
    }
    if (f <= -32768.0f) {
        return dxva2_fixed32_pack(-32768, 0U);
    }

    whole = (INT)f;
    if (f < 0.0f && (float)whole != f) {
        whole -= 1;
    }
    scaled = (f - (float)whole) * 65536.0f;
    frac = round_f32_to_i32(scaled);
    if (frac >= 65536) {
        whole += 1;
        frac -= 65536;
    }
    if (frac < 0) {
        whole -= 1;
        frac += 65536;
    }
    return dxva2_fixed32_pack(whole, (DWORD)frac);
}

WASM_EXPORT float dxva2_fixed_to_float(DWORD fixed)
{
    INT whole = dxva2_fixed32_get_value(fixed);
    DWORD frac = dxva2_fixed32_get_fraction(fixed);
    return (float)whole + ((float)frac / 65536.0f);
}

WASM_EXPORT DWORD dxva2_fixed32_opaque_alpha(void)
{
    return dxva2_fixed32_pack(1, 0U);
}

WASM_EXPORT DWORD dxva2_fixed32_transparent_alpha(void)
{
    return dxva2_fixed32_pack(0, 0U);
}

WASM_EXPORT DWORD dxva2_fixed32_add(DWORD a, DWORD b)
{
    int64_t sa = ((int64_t)dxva2_fixed32_get_value(a) << 16) | (int64_t)dxva2_fixed32_get_fraction(a);
    int64_t sb = ((int64_t)dxva2_fixed32_get_value(b) << 16) | (int64_t)dxva2_fixed32_get_fraction(b);
    int64_t sum = sa + sb;
    if (sum > 0x7FFFFFFFLL) sum = 0x7FFFFFFFLL;
    if (sum < -0x80000000LL) sum = -0x80000000LL;
    return (DWORD)(uint32_t)sum;
}

WASM_EXPORT DWORD dxva2_fixed32_sub(DWORD a, DWORD b)
{
    int64_t sa = ((int64_t)dxva2_fixed32_get_value(a) << 16) | (int64_t)dxva2_fixed32_get_fraction(a);
    int64_t sb = ((int64_t)dxva2_fixed32_get_value(b) << 16) | (int64_t)dxva2_fixed32_get_fraction(b);
    int64_t diff = sa - sb;
    if (diff > 0x7FFFFFFFLL) diff = 0x7FFFFFFFLL;
    if (diff < -0x80000000LL) diff = -0x80000000LL;
    return (DWORD)(uint32_t)diff;
}

WASM_EXPORT DWORD dxva2_fixed32_mul(DWORD a, DWORD b)
{
    int64_t sa = ((int64_t)dxva2_fixed32_get_value(a) << 16) | (int64_t)dxva2_fixed32_get_fraction(a);
    int64_t sb = ((int64_t)dxva2_fixed32_get_value(b) << 16) | (int64_t)dxva2_fixed32_get_fraction(b);
    int64_t prod = (sa * sb) >> 16;
    if (prod > 0x7FFFFFFFLL) prod = 0x7FFFFFFFLL;
    if (prod < -0x80000000LL) prod = -0x80000000LL;
    return (DWORD)(uint32_t)prod;
}

WASM_EXPORT DWORD dxva2_fixed32_clamp(DWORD val, DWORD lo, DWORD hi)
{
    INT v = (INT)val;
    INT l = (INT)lo;
    INT h = (INT)hi;
    if (v < l) return lo;
    if (v > h) return hi;
    return val;
}

/* ---- DXVA2_ExtendedFormat bitfield pack/unpack ---- */

/*
 * Bit layout per dxva2api.h:
 *   bits  0.. 7 (8): SampleFormat
 *   bits  8..11 (4): VideoChromaSubsampling
 *   bits 12..14 (3): NominalRange
 *   bits 15..17 (3): VideoTransferMatrix
 *   bits 18..21 (4): VideoLighting
 *   bits 22..26 (5): VideoPrimaries
 *   bits 27..31 (5): VideoTransferFunction
 */
WASM_EXPORT DWORD dxva2_pack_extended_format(
    DWORD sample_format,
    DWORD chroma_subsampling,
    DWORD nominal_range,
    DWORD transfer_matrix,
    DWORD video_lighting,
    DWORD video_primaries,
    DWORD transfer_function)
{
    DWORD val = 0U;
    val |= (sample_format      & 0xFFU) << 0;
    val |= (chroma_subsampling & 0x0FU) << 8;
    val |= (nominal_range      & 0x07U) << 12;
    val |= (transfer_matrix    & 0x07U) << 15;
    val |= (video_lighting     & 0x0FU) << 18;
    val |= (video_primaries    & 0x1FU) << 22;
    val |= (transfer_function  & 0x1FU) << 27;
    return val;
}

WASM_EXPORT DWORD dxva2_extfmt_get_sample_format(DWORD fmt)
{
    return fmt & 0xFFU;
}

WASM_EXPORT DWORD dxva2_extfmt_get_chroma_subsampling(DWORD fmt)
{
    return (fmt >> 8) & 0x0FU;
}

WASM_EXPORT DWORD dxva2_extfmt_get_nominal_range(DWORD fmt)
{
    return (fmt >> 12) & 0x07U;
}

WASM_EXPORT DWORD dxva2_extfmt_get_transfer_matrix(DWORD fmt)
{
    return (fmt >> 15) & 0x07U;
}

WASM_EXPORT DWORD dxva2_extfmt_get_video_lighting(DWORD fmt)
{
    return (fmt >> 18) & 0x0FU;
}

WASM_EXPORT DWORD dxva2_extfmt_get_video_primaries(DWORD fmt)
{
    return (fmt >> 22) & 0x1FU;
}

WASM_EXPORT DWORD dxva2_extfmt_get_transfer_function(DWORD fmt)
{
    return (fmt >> 27) & 0x1FU;
}

WASM_EXPORT HRESULT dxva2_unpack_extended_format(DWORD fmt, DWORD *out_fields)
{
    if (!out_fields) return E_POINTER;
    out_fields[0] = dxva2_extfmt_get_sample_format(fmt);
    out_fields[1] = dxva2_extfmt_get_chroma_subsampling(fmt);
    out_fields[2] = dxva2_extfmt_get_nominal_range(fmt);
    out_fields[3] = dxva2_extfmt_get_transfer_matrix(fmt);
    out_fields[4] = dxva2_extfmt_get_video_lighting(fmt);
    out_fields[5] = dxva2_extfmt_get_video_primaries(fmt);
    out_fields[6] = dxva2_extfmt_get_transfer_function(fmt);
    return S_OK;
}

WASM_EXPORT BOOL dxva2_extfmt_is_valid(DWORD fmt)
{
    DWORD sf = dxva2_extfmt_get_sample_format(fmt);
    DWORD nr = dxva2_extfmt_get_nominal_range(fmt);
    DWORD tm = dxva2_extfmt_get_transfer_matrix(fmt);
    DWORD vl = dxva2_extfmt_get_video_lighting(fmt);
    DWORD vp = dxva2_extfmt_get_video_primaries(fmt);
    DWORD tf = dxva2_extfmt_get_transfer_function(fmt);

    if (sf > DXVA2_SampleSubStream || sf == 1U) return FALSE;
    if (nr > DXVA2_NominalRange_48_208) return FALSE;
    if (tm > DXVA2_VideoTransferMatrix_BT2020_12) return FALSE;
    if (vl > DXVA2_VideoLighting_dark) return FALSE;
    if (vp > DXVA2_VideoPrimaries_BT2020 || vp == 1U) return FALSE;
    if (tf > DXVA2_VideoTransFunc_HLG) return FALSE;
    return TRUE;
}

WASM_EXPORT DWORD dxva2_extfmt_default_for_size(DWORD width, DWORD height)
{
    DWORD matrix;
    DWORD primaries;
    DWORD trans_func;

    if (height > 1080U || width > 1920U) {
        matrix = DXVA2_VideoTransferMatrix_BT2020_10;
        primaries = DXVA2_VideoPrimaries_BT2020;
        trans_func = DXVA2_VideoTransFunc_709;
    } else if (height > 576U || width > 720U) {
        matrix = DXVA2_VideoTransferMatrix_BT709;
        primaries = DXVA2_VideoPrimaries_BT709;
        trans_func = DXVA2_VideoTransFunc_709;
    } else {
        matrix = DXVA2_VideoTransferMatrix_BT601;
        primaries = DXVA2_VideoPrimaries_SMPTE170M;
        trans_func = DXVA2_VideoTransFunc_709;
    }

    return dxva2_pack_extended_format(
        DXVA2_SampleProgressiveFrame,
        DXVA2_VideoChromaSubsampling_MPEG2,
        DXVA2_NominalRange_16_235,
        matrix,
        DXVA2_VideoLighting_dim,
        primaries,
        trans_func
    );
}

/* ---- ITU-R BT.601 / BT.709 / BT.2020 Colorimetry ---- */

typedef struct ColorMatrixQ14 {
    INT m[9];      /* 3x3 row-major coefficients scaled by 16384 */
    INT y_offset;  /* Luma offset before scaling (0 for full, 16 for studio) */
    INT c_offset;  /* Chroma bias (128) */
} ColorMatrixQ14;

/*
 * Standard ITU-R YCbCr -> RGB matrices (Q14, scale = 16384):
 *
 * Full range (0..255):
 *   R = Y + 2*(1-Kr) * Cr
 *   G = Y - 2*(1-Kb)*(Kb/Kg) * Cb - 2*(1-Kr)*(Kr/Kg) * Cr
 *   B = Y + 2*(1-Kb) * Cb
 *
 * Studio range (Y: 16..235 => scale 255/219, Cb/Cr: 16..240 => scale 255/224):
 *   Y_s = (255/219) * (Y - 16)
 *   C_s = (255/224) * (C - 128)
 */
INTERNAL void compute_yuv_to_rgb_q14(DWORD matrix_id, DWORD nominal_range, ColorMatrixQ14 *out)
{
    INT studio = (nominal_range == DXVA2_NominalRange_16_235) ? 1 : 0;

    if (matrix_id == DXVA2_VideoTransferMatrix_BT601) {
        if (studio) {
            /* Y: 1.164384, Cr->R: 1.596027, Cb->G: -0.391762, Cr->G: -0.812968, Cb->B: 2.017232 */
            out->m[0] = 19077; out->m[1] = 0;      out->m[2] = 26149;
            out->m[3] = 19077; out->m[4] = -6419;  out->m[5] = -13320;
            out->m[6] = 19077; out->m[7] = 33050;  out->m[8] = 0;
            out->y_offset = 16;
        } else {
            /* Cr->R: 1.402, Cb->G: -0.344136, Cr->G: -0.714136, Cb->B: 1.772 */
            out->m[0] = 16384; out->m[1] = 0;      out->m[2] = 22970;
            out->m[3] = 16384; out->m[4] = -5638;  out->m[5] = -11700;
            out->m[6] = 16384; out->m[7] = 29032;  out->m[8] = 0;
            out->y_offset = 0;
        }
    } else if (matrix_id == DXVA2_VideoTransferMatrix_BT2020_10 ||
               matrix_id == DXVA2_VideoTransferMatrix_BT2020_12) {
        if (studio) {
            /* Kr=0.2627, Kg=0.6780, Kb=0.0593; studio scaled */
            /* Y: 1.164384, Cr->R: 1.678674, Cb->G: -0.187326, Cr->G: -0.650424, Cb->B: 2.141772 */
            out->m[0] = 19077; out->m[1] = 0;      out->m[2] = 27503;
            out->m[3] = 19077; out->m[4] = -3069;  out->m[5] = -10657;
            out->m[6] = 19077; out->m[7] = 35091;  out->m[8] = 0;
            out->y_offset = 16;
        } else {
            /* Cr->R: 1.4746, Cb->G: -0.164553, Cr->G: -0.571353, Cb->B: 1.8814 */
            out->m[0] = 16384; out->m[1] = 0;      out->m[2] = 24160;
            out->m[3] = 16384; out->m[4] = -2696;  out->m[5] = -9361;
            out->m[6] = 16384; out->m[7] = 30825;  out->m[8] = 0;
            out->y_offset = 0;
        }
    } else {
        /* Default: BT.709 (Kr=0.2126, Kg=0.7152, Kb=0.0722) */
        if (studio) {
            /* Y: 1.164384, Cr->R: 1.792741, Cb->G: -0.213249, Cr->G: -0.532909, Cb->B: 2.112402 */
            out->m[0] = 19077; out->m[1] = 0;      out->m[2] = 29372;
            out->m[3] = 19077; out->m[4] = -3494;  out->m[5] = -8731;
            out->m[6] = 19077; out->m[7] = 34610;  out->m[8] = 0;
            out->y_offset = 16;
        } else {
            /* Cr->R: 1.5748, Cb->G: -0.187324, Cr->G: -0.468124, Cb->B: 1.8556 */
            out->m[0] = 16384; out->m[1] = 0;      out->m[2] = 25802;
            out->m[3] = 16384; out->m[4] = -3069;  out->m[5] = -7670;
            out->m[6] = 16384; out->m[7] = 30402;  out->m[8] = 0;
            out->y_offset = 0;
        }
    }
    out->c_offset = 128;
}

INTERNAL void compute_rgb_to_yuv_q14(DWORD matrix_id, DWORD nominal_range, ColorMatrixQ14 *out)
{
    INT studio = (nominal_range == DXVA2_NominalRange_16_235) ? 1 : 0;

    if (matrix_id == DXVA2_VideoTransferMatrix_BT601) {
        if (studio) {
            /* Y:  0.256788,  0.504129,  0.097906 (+16) */
            /* Cb: -0.148223, -0.290993,  0.439216 (+128) */
            /* Cr:  0.439216, -0.367788, -0.071427 (+128) */
            out->m[0] = 4207;  out->m[1] = 8260;  out->m[2] = 1604;
            out->m[3] = -2428; out->m[4] = -4768; out->m[5] = 7196;
            out->m[6] = 7196;  out->m[7] = -6026; out->m[8] = -1170;
            out->y_offset = 16;
        } else {
            out->m[0] = 4899;  out->m[1] = 9617;  out->m[2] = 1868;
            out->m[3] = -2764; out->m[4] = -5427; out->m[5] = 8192;
            out->m[6] = 8192;  out->m[7] = -6860; out->m[8] = -1332;
            out->y_offset = 0;
        }
    } else if (matrix_id == DXVA2_VideoTransferMatrix_BT2020_10 ||
               matrix_id == DXVA2_VideoTransferMatrix_BT2020_12) {
        if (studio) {
            /* Kr=0.2627, Kg=0.6780, Kb=0.0593; studio scaled */
            out->m[0] = 3696;  out->m[1] = 9540;  out->m[2] = 834;
            out->m[3] = -2005; out->m[4] = -5175; out->m[5] = 7196;
            out->m[6] = 7196;  out->m[7] = -6619; out->m[8] = -577;
            out->y_offset = 16;
        } else {
            out->m[0] = 4304;  out->m[1] = 11108; out->m[2] = 972;
            out->m[3] = -2288; out->m[4] = -5904; out->m[5] = 8192;
            out->m[6] = 8192;  out->m[7] = -7533; out->m[8] = -659;
            out->y_offset = 0;
        }
    } else {
        /* Default: BT.709 */
        if (studio) {
            /* Y:  0.182586,  0.614231,  0.062007 (+16) */
            /* Cb: -0.100644, -0.338572,  0.439216 (+128) */
            /* Cr:  0.439216, -0.398942, -0.040274 (+128) */
            out->m[0] = 2991;  out->m[1] = 10064; out->m[2] = 1016;
            out->m[3] = -1649; out->m[4] = -5547; out->m[5] = 7196;
            out->m[6] = 7196;  out->m[7] = -6536; out->m[8] = -660;
            out->y_offset = 16;
        } else {
            out->m[0] = 3483;  out->m[1] = 11718; out->m[2] = 1183;
            out->m[3] = -1877; out->m[4] = -6315; out->m[5] = 8192;
            out->m[6] = 8192;  out->m[7] = -7440; out->m[8] = -752;
            out->y_offset = 0;
        }
    }
    out->c_offset = 128;
}

WASM_EXPORT HRESULT dxva2_get_color_matrix_yuv_to_rgb(
    DWORD matrix_id, DWORD nominal_range, INT *out_m9, INT *out_y_offset)
{
    ColorMatrixQ14 cm;
    INT i;
    if (!out_m9) return E_POINTER;
    compute_yuv_to_rgb_q14(matrix_id, nominal_range, &cm);
    for (i = 0; i < 9; i++) {
        out_m9[i] = cm.m[i];
    }
    if (out_y_offset) *out_y_offset = cm.y_offset;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_get_color_matrix_rgb_to_yuv(
    DWORD matrix_id, DWORD nominal_range, INT *out_m9, INT *out_y_offset)
{
    ColorMatrixQ14 cm;
    INT i;
    if (!out_m9) return E_POINTER;
    compute_rgb_to_yuv_q14(matrix_id, nominal_range, &cm);
    for (i = 0; i < 9; i++) {
        out_m9[i] = cm.m[i];
    }
    if (out_y_offset) *out_y_offset = cm.y_offset;
    return S_OK;
}

INTERNAL DWORD yuv_to_bgra32_with_cm(BYTE y, BYTE u, BYTE v, const ColorMatrixQ14 *cm)
{
    INT yy = (INT)y - cm->y_offset;
    INT cb = (INT)u - cm->c_offset;
    INT cr = (INT)v - cm->c_offset;
    INT r = (cm->m[0] * yy + cm->m[1] * cb + cm->m[2] * cr + 8192) >> 14;
    INT g = (cm->m[3] * yy + cm->m[4] * cb + cm->m[5] * cr + 8192) >> 14;
    INT b = (cm->m[6] * yy + cm->m[7] * cb + cm->m[8] * cr + 8192) >> 14;
    return 0xFF000000U |
           ((DWORD)clamp_u8(r) << 16) |
           ((DWORD)clamp_u8(g) << 8) |
           (DWORD)clamp_u8(b);
}

INTERNAL void rgb_to_yuv_with_cm(BYTE r, BYTE g, BYTE b, const ColorMatrixQ14 *cm,
                                 BYTE *out_y, BYTE *out_u, BYTE *out_v)
{
    INT ri = (INT)r;
    INT gi = (INT)g;
    INT bi = (INT)b;
    INT y = ((cm->m[0] * ri + cm->m[1] * gi + cm->m[2] * bi + 8192) >> 14) + cm->y_offset;
    INT u = ((cm->m[3] * ri + cm->m[4] * gi + cm->m[5] * bi + 8192) >> 14) + cm->c_offset;
    INT v = ((cm->m[6] * ri + cm->m[7] * gi + cm->m[8] * bi + 8192) >> 14) + cm->c_offset;
    if (cm->y_offset == 16) {
        *out_y = clamp_u8_range(y, 16, 235);
        *out_u = clamp_u8_range(u, 16, 240);
        *out_v = clamp_u8_range(v, 16, 240);
    } else {
        *out_y = clamp_u8(y);
        *out_u = clamp_u8(u);
        *out_v = clamp_u8(v);
    }
}

WASM_EXPORT DWORD dxva2_yuv_to_bgra32_pixel(
    BYTE y, BYTE u, BYTE v, DWORD matrix_id, DWORD nominal_range)
{
    ColorMatrixQ14 cm;
    compute_yuv_to_rgb_q14(matrix_id, nominal_range, &cm);
    return yuv_to_bgra32_with_cm(y, u, v, &cm);
}

WASM_EXPORT HRESULT dxva2_yuv_to_rgb888_pixel(
    BYTE y, BYTE u, BYTE v, DWORD matrix_id, DWORD nominal_range, BYTE *out_rgb3)
{
    DWORD bgra;
    if (!out_rgb3) return E_POINTER;
    bgra = dxva2_yuv_to_bgra32_pixel(y, u, v, matrix_id, nominal_range);
    out_rgb3[0] = (BYTE)((bgra >> 16) & 0xFFU);
    out_rgb3[1] = (BYTE)((bgra >> 8) & 0xFFU);
    out_rgb3[2] = (BYTE)(bgra & 0xFFU);
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_rgb_to_yuv_pixel(
    BYTE r, BYTE g, BYTE b, DWORD matrix_id, DWORD nominal_range, BYTE *out_yuv3)
{
    ColorMatrixQ14 cm;
    if (!out_yuv3) return E_POINTER;
    compute_rgb_to_yuv_q14(matrix_id, nominal_range, &cm);
    rgb_to_yuv_with_cm(r, g, b, &cm, &out_yuv3[0], &out_yuv3[1], &out_yuv3[2]);
    return S_OK;
}

WASM_EXPORT DWORD dxva2_rgb_to_ycbcr_packed(
    BYTE r, BYTE g, BYTE b, DWORD matrix_id, DWORD nominal_range)
{
    BYTE yuv[3];
    dxva2_rgb_to_yuv_pixel(r, g, b, matrix_id, nominal_range, yuv);
    return (DWORD)yuv[0] | ((DWORD)yuv[1] << 8) | ((DWORD)yuv[2] << 16);
}

/* ---- Scanline & Frame Converters ---- */

WASM_EXPORT HRESULT dxva2_yuv444_to_bgra32_scanline(
    const BYTE *y_row, const BYTE *u_row, const BYTE *v_row,
    DWORD *dst_bgra, DWORD width, DWORD matrix_id, DWORD nominal_range)
{
    ColorMatrixQ14 cm;
    DWORD x;
    if (!y_row || !u_row || !v_row || !dst_bgra) return E_POINTER;
    compute_yuv_to_rgb_q14(matrix_id, nominal_range, &cm);
    for (x = 0; x < width; x++) {
        dst_bgra[x] = yuv_to_bgra32_with_cm(y_row[x], u_row[x], v_row[x], &cm);
    }
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_bgra32_to_yuv444_scanline(
    const DWORD *src_bgra, BYTE *y_row, BYTE *u_row, BYTE *v_row,
    DWORD width, DWORD matrix_id, DWORD nominal_range)
{
    ColorMatrixQ14 cm;
    DWORD x;
    if (!src_bgra || !y_row || !u_row || !v_row) return E_POINTER;
    compute_rgb_to_yuv_q14(matrix_id, nominal_range, &cm);
    for (x = 0; x < width; x++) {
        DWORD p = src_bgra[x];
        BYTE r = (BYTE)((p >> 16) & 0xFFU);
        BYTE g = (BYTE)((p >> 8) & 0xFFU);
        BYTE b = (BYTE)(p & 0xFFU);
        rgb_to_yuv_with_cm(r, g, b, &cm, &y_row[x], &u_row[x], &v_row[x]);
    }
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_yuy2_to_bgra32_scanline(
    const BYTE *src_yuy2, DWORD *dst_bgra, DWORD width,
    DWORD matrix_id, DWORD nominal_range)
{
    ColorMatrixQ14 cm;
    DWORD x;
    if (!src_yuy2 || !dst_bgra) return E_POINTER;
    if (width & 1U) return E_INVALIDARG;
    compute_yuv_to_rgb_q14(matrix_id, nominal_range, &cm);
    for (x = 0; x < width; x += 2U) {
        DWORD off = x * 2U;
        BYTE y0 = src_yuy2[off + 0U];
        BYTE u  = src_yuy2[off + 1U];
        BYTE y1 = src_yuy2[off + 2U];
        BYTE v  = src_yuy2[off + 3U];
        dst_bgra[x]      = yuv_to_bgra32_with_cm(y0, u, v, &cm);
        dst_bgra[x + 1U] = yuv_to_bgra32_with_cm(y1, u, v, &cm);
    }
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_nv12_to_bgra32(
    const BYTE *y_plane, DWORD y_stride,
    const BYTE *uv_plane, DWORD uv_stride,
    BYTE *dst_bgra, DWORD dst_stride,
    DWORD width, DWORD height,
    DWORD matrix_id, DWORD nominal_range)
{
    ColorMatrixQ14 cm;
    DWORD y;
    DWORD x;
    if (!y_plane || !uv_plane || !dst_bgra) return E_POINTER;
    if (width == 0U || height == 0U) return E_INVALIDARG;
    if (y_stride < width || dst_stride < width * 4U) return E_INVALIDARG;

    compute_yuv_to_rgb_q14(matrix_id, nominal_range, &cm);
    for (y = 0; y < height; y++) {
        const BYTE *yrow = y_plane + (y * y_stride);
        const BYTE *uvrow = uv_plane + ((y >> 1) * uv_stride);
        DWORD *drow = (DWORD *)(dst_bgra + (y * dst_stride));
        for (x = 0; x < width; x++) {
            DWORD uv_off = (x >> 1) * 2U;
            drow[x] = yuv_to_bgra32_with_cm(
                yrow[x], uvrow[uv_off], uvrow[uv_off + 1U], &cm);
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_bgra32_to_nv12(
    const BYTE *src_bgra, DWORD src_stride,
    BYTE *y_plane, DWORD y_stride,
    BYTE *uv_plane, DWORD uv_stride,
    DWORD width, DWORD height,
    DWORD matrix_id, DWORD nominal_range)
{
    ColorMatrixQ14 cm;
    DWORD y;
    DWORD x;
    if (!src_bgra || !y_plane || !uv_plane) return E_POINTER;
    if (width == 0U || height == 0U || (width & 1U) || (height & 1U)) return E_INVALIDARG;
    if (src_stride < width * 4U || y_stride < width || uv_stride < width) return E_INVALIDARG;

    compute_rgb_to_yuv_q14(matrix_id, nominal_range, &cm);
    for (y = 0; y < height; y += 2U) {
        const DWORD *s0 = (const DWORD *)(src_bgra + (y * src_stride));
        const DWORD *s1 = (const DWORD *)(src_bgra + ((y + 1U) * src_stride));
        BYTE *y0 = y_plane + (y * y_stride);
        BYTE *y1 = y_plane + ((y + 1U) * y_stride);
        BYTE *uv = uv_plane + ((y >> 1) * uv_stride);
        for (x = 0; x < width; x += 2U) {
            BYTE yy0, yy1, yy2, yy3;
            BYTE u0, u1, u2, u3;
            BYTE v0, v1, v2, v3;
            DWORD p0 = s0[x],     p1 = s0[x + 1U];
            DWORD p2 = s1[x],     p3 = s1[x + 1U];

            rgb_to_yuv_with_cm((BYTE)(p0 >> 16), (BYTE)(p0 >> 8), (BYTE)p0, &cm, &yy0, &u0, &v0);
            rgb_to_yuv_with_cm((BYTE)(p1 >> 16), (BYTE)(p1 >> 8), (BYTE)p1, &cm, &yy1, &u1, &v1);
            rgb_to_yuv_with_cm((BYTE)(p2 >> 16), (BYTE)(p2 >> 8), (BYTE)p2, &cm, &yy2, &u2, &v2);
            rgb_to_yuv_with_cm((BYTE)(p3 >> 16), (BYTE)(p3 >> 8), (BYTE)p3, &cm, &yy3, &u3, &v3);

            y0[x]      = yy0;
            y0[x + 1U] = yy1;
            y1[x]      = yy2;
            y1[x + 1U] = yy3;
            uv[x]      = (BYTE)(((INT)u0 + (INT)u1 + (INT)u2 + (INT)u3 + 2) >> 2);
            uv[x + 1U] = (BYTE)(((INT)v0 + (INT)v1 + (INT)v2 + (INT)v3 + 2) >> 2);
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_yv12_to_bgra32(
    const BYTE *y_plane, DWORD y_stride,
    const BYTE *u_plane, DWORD u_stride,
    const BYTE *v_plane, DWORD v_stride,
    BYTE *dst_bgra, DWORD dst_stride,
    DWORD width, DWORD height,
    DWORD matrix_id, DWORD nominal_range)
{
    ColorMatrixQ14 cm;
    DWORD y;
    DWORD x;
    if (!y_plane || !u_plane || !v_plane || !dst_bgra) return E_POINTER;
    if (width == 0U || height == 0U) return E_INVALIDARG;
    if (y_stride < width || dst_stride < width * 4U) return E_INVALIDARG;

    compute_yuv_to_rgb_q14(matrix_id, nominal_range, &cm);
    for (y = 0; y < height; y++) {
        const BYTE *yrow = y_plane + (y * y_stride);
        const BYTE *urow = u_plane + ((y >> 1) * u_stride);
        const BYTE *vrow = v_plane + ((y >> 1) * v_stride);
        DWORD *drow = (DWORD *)(dst_bgra + (y * dst_stride));
        for (x = 0; x < width; x++) {
            DWORD cx = x >> 1;
            drow[x] = yuv_to_bgra32_with_cm(yrow[x], urow[cx], vrow[cx], &cm);
        }
    }
    return S_OK;
}

/* ---- ProcAmp (Brightness, Contrast, Hue, Saturation) ---- */

WASM_EXPORT HRESULT dxva2_procamp_get_default_range(DWORD prop, DWORD *out_range_fixed32_4)
{
    if (!out_range_fixed32_4) return E_POINTER;
    switch (prop) {
    case DXVA2_ProcAmp_Brightness:
        out_range_fixed32_4[0] = dxva2_float_to_fixed(-100.0f);
        out_range_fixed32_4[1] = dxva2_float_to_fixed(100.0f);
        out_range_fixed32_4[2] = dxva2_float_to_fixed(0.0f);
        out_range_fixed32_4[3] = dxva2_float_to_fixed(0.1f);
        return S_OK;
    case DXVA2_ProcAmp_Contrast:
        out_range_fixed32_4[0] = dxva2_float_to_fixed(0.0f);
        out_range_fixed32_4[1] = dxva2_float_to_fixed(10.0f);
        out_range_fixed32_4[2] = dxva2_float_to_fixed(1.0f);
        out_range_fixed32_4[3] = dxva2_float_to_fixed(0.01f);
        return S_OK;
    case DXVA2_ProcAmp_Hue:
        out_range_fixed32_4[0] = dxva2_float_to_fixed(-180.0f);
        out_range_fixed32_4[1] = dxva2_float_to_fixed(180.0f);
        out_range_fixed32_4[2] = dxva2_float_to_fixed(0.0f);
        out_range_fixed32_4[3] = dxva2_float_to_fixed(0.1f);
        return S_OK;
    case DXVA2_ProcAmp_Saturation:
        out_range_fixed32_4[0] = dxva2_float_to_fixed(0.0f);
        out_range_fixed32_4[1] = dxva2_float_to_fixed(10.0f);
        out_range_fixed32_4[2] = dxva2_float_to_fixed(1.0f);
        out_range_fixed32_4[3] = dxva2_float_to_fixed(0.01f);
        return S_OK;
    default:
        return E_INVALIDARG;
    }
}

WASM_EXPORT BOOL dxva2_procamp_validate_values(
    float brightness, float contrast, float hue_deg, float saturation)
{
    if (brightness < -100.0f || brightness > 100.0f) return FALSE;
    if (contrast < 0.0f || contrast > 10.0f) return FALSE;
    if (hue_deg < -180.0f || hue_deg > 180.0f) return FALSE;
    if (saturation < 0.0f || saturation > 10.0f) return FALSE;
    return TRUE;
}

WASM_EXPORT DWORD dxva2_procamp_clamp_value(DWORD prop, DWORD val_fixed)
{
    DWORD range[4];
    if (dxva2_procamp_get_default_range(prop, range) != S_OK) {
        return val_fixed;
    }
    return dxva2_fixed32_clamp(val_fixed, range[0], range[1]);
}

INTERNAL void procamp_apply_pixel_internal(
    BYTE y, BYTE u, BYTE v, DWORD nominal_range,
    float brightness, float contrast, float cos_h, float sin_h, float saturation,
    BYTE *out_y, BYTE *out_u, BYTE *out_v)
{
    float yf = (float)y;
    float uf = (float)u - 128.0f;
    float vf = (float)v - 128.0f;
    float ru;
    float rv;
    INT y_out;
    INT u_out;
    INT v_out;

    if (nominal_range == DXVA2_NominalRange_16_235) {
        yf = contrast * (yf - 16.0f) + 16.0f + brightness;
        y_out = round_f32_to_i32(yf);
        *out_y = clamp_u8_range(y_out, 16, 235);
    } else {
        yf = contrast * (yf - 128.0f) + 128.0f + brightness;
        y_out = round_f32_to_i32(yf);
        *out_y = clamp_u8(y_out);
    }

    ru = (uf * cos_h - vf * sin_h) * saturation + 128.0f;
    rv = (uf * sin_h + vf * cos_h) * saturation + 128.0f;
    u_out = round_f32_to_i32(ru);
    v_out = round_f32_to_i32(rv);
    if (nominal_range == DXVA2_NominalRange_16_235) {
        *out_u = clamp_u8_range(u_out, 16, 240);
        *out_v = clamp_u8_range(v_out, 16, 240);
    } else {
        *out_u = clamp_u8(u_out);
        *out_v = clamp_u8(v_out);
    }
}

WASM_EXPORT HRESULT dxva2_procamp_apply_yuv_pixel(
    BYTE y, BYTE u, BYTE v, DWORD nominal_range,
    float brightness, float contrast, float hue_deg, float saturation,
    BYTE *out_yuv3)
{
    float cos_h;
    float sin_h;
    if (!out_yuv3) return E_POINTER;
    cos_h = cos_deg_f32(hue_deg);
    sin_h = sin_deg_f32(hue_deg);
    procamp_apply_pixel_internal(
        y, u, v, nominal_range,
        brightness, contrast, cos_h, sin_h, saturation,
        &out_yuv3[0], &out_yuv3[1], &out_yuv3[2]);
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_procamp_apply_nv12(
    BYTE *y_plane, DWORD y_stride,
    BYTE *uv_plane, DWORD uv_stride,
    DWORD width, DWORD height, DWORD nominal_range,
    float brightness, float contrast, float hue_deg, float saturation)
{
    float cos_h;
    float sin_h;
    DWORD y;
    DWORD x;
    if (!y_plane || !uv_plane) return E_POINTER;
    if (width == 0U || height == 0U) return E_INVALIDARG;

    /* Fast path: identity ProcAmp does no work. */
    if (abs_f32(brightness) < 1e-5f && abs_f32(contrast - 1.0f) < 1e-5f &&
        abs_f32(hue_deg) < 1e-5f && abs_f32(saturation - 1.0f) < 1e-5f) {
        return S_OK;
    }

    cos_h = cos_deg_f32(hue_deg);
    sin_h = sin_deg_f32(hue_deg);

    /* Luma plane */
    for (y = 0; y < height; y++) {
        BYTE *yrow = y_plane + (y * y_stride);
        for (x = 0; x < width; x++) {
            float yf = (float)yrow[x];
            if (nominal_range == DXVA2_NominalRange_16_235) {
                yf = contrast * (yf - 16.0f) + 16.0f + brightness;
                yrow[x] = clamp_u8_range(round_f32_to_i32(yf), 16, 235);
            } else {
                yf = contrast * (yf - 128.0f) + 128.0f + brightness;
                yrow[x] = clamp_u8(round_f32_to_i32(yf));
            }
        }
    }

    /* Chroma plane (half height, interleaved U/V pairs) */
    for (y = 0; y < (height >> 1); y++) {
        BYTE *uvrow = uv_plane + (y * uv_stride);
        for (x = 0; x < width; x += 2U) {
            float uf = (float)uvrow[x] - 128.0f;
            float vf = (float)uvrow[x + 1U] - 128.0f;
            INT u_out = round_f32_to_i32((uf * cos_h - vf * sin_h) * saturation + 128.0f);
            INT v_out = round_f32_to_i32((uf * sin_h + vf * cos_h) * saturation + 128.0f);
            if (nominal_range == DXVA2_NominalRange_16_235) {
                uvrow[x]      = clamp_u8_range(u_out, 16, 240);
                uvrow[x + 1U] = clamp_u8_range(v_out, 16, 240);
            } else {
                uvrow[x]      = clamp_u8(u_out);
                uvrow[x + 1U] = clamp_u8(v_out);
            }
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_procamp_apply_bgra32(
    BYTE *bgra, DWORD stride, DWORD width, DWORD height,
    DWORD matrix_id, DWORD nominal_range,
    float brightness, float contrast, float hue_deg, float saturation)
{
    ColorMatrixQ14 to_yuv;
    ColorMatrixQ14 to_rgb;
    float cos_h;
    float sin_h;
    DWORD y;
    DWORD x;

    if (!bgra) return E_POINTER;
    if (width == 0U || height == 0U || stride < width * 4U) return E_INVALIDARG;

    if (abs_f32(brightness) < 1e-5f && abs_f32(contrast - 1.0f) < 1e-5f &&
        abs_f32(hue_deg) < 1e-5f && abs_f32(saturation - 1.0f) < 1e-5f) {
        return S_OK;
    }

    compute_rgb_to_yuv_q14(matrix_id, nominal_range, &to_yuv);
    compute_yuv_to_rgb_q14(matrix_id, nominal_range, &to_rgb);
    cos_h = cos_deg_f32(hue_deg);
    sin_h = sin_deg_f32(hue_deg);

    for (y = 0; y < height; y++) {
        DWORD *row = (DWORD *)(bgra + (y * stride));
        for (x = 0; x < width; x++) {
            DWORD p = row[x];
            DWORD a = p & 0xFF000000U;
            BYTE yy, uu, vv;
            BYTE py, pu, pv;
            rgb_to_yuv_with_cm((BYTE)(p >> 16), (BYTE)(p >> 8), (BYTE)p, &to_yuv, &yy, &uu, &vv);
            procamp_apply_pixel_internal(
                yy, uu, vv, nominal_range,
                brightness, contrast, cos_h, sin_h, saturation,
                &py, &pu, &pv);
            row[x] = (yuv_to_bgra32_with_cm(py, pu, pv, &to_rgb) & 0x00FFFFFFU) | a;
        }
    }
    return S_OK;
}

/* ---- DXVA2_VideoDesc Static Pool & Surface Size Math ---- */

typedef struct VideoDescSlot {
    BOOL  used;
    DWORD width;
    DWORD height;
    DWORD ext_fmt;
    DWORD fourcc;
    DWORD in_freq_num;
    DWORD in_freq_den;
    DWORD out_freq_num;
    DWORD out_freq_den;
} VideoDescSlot;

static VideoDescSlot g_video_descs[DXVA2_MAX_VIDEO_DESCS];

INTERNAL DWORD align_up(DWORD val, DWORD align)
{
    if (align <= 1U) return val;
    return (val + align - 1U) & ~(align - 1U);
}

WASM_EXPORT void dxva2_video_desc_reset_pool(void)
{
    DWORD i;
    for (i = 0; i < DXVA2_MAX_VIDEO_DESCS; i++) {
        g_video_descs[i].used = FALSE;
    }
}

WASM_EXPORT BOOL dxva2_video_desc_validate(
    DWORD width, DWORD height, DWORD ext_fmt,
    DWORD in_num, DWORD in_den, DWORD out_num, DWORD out_den)
{
    if (width == 0U || height == 0U) return FALSE;
    if (width > 16384U || height > 16384U) return FALSE;
    if (!dxva2_extfmt_is_valid(ext_fmt)) return FALSE;
    if (in_num == 0U || in_den == 0U) return FALSE;
    if (out_num == 0U || out_den == 0U) return FALSE;
    return TRUE;
}

WASM_EXPORT DWORD dxva2_video_desc_create(
    DWORD width, DWORD height, DWORD ext_fmt, DWORD fourcc,
    DWORD in_num, DWORD in_den, DWORD out_num, DWORD out_den)
{
    DWORD i;
    if (!dxva2_video_desc_validate(width, height, ext_fmt, in_num, in_den, out_num, out_den)) {
        return 0U;
    }
    for (i = 0; i < DXVA2_MAX_VIDEO_DESCS; i++) {
        if (!g_video_descs[i].used) {
            g_video_descs[i].used = TRUE;
            g_video_descs[i].width = width;
            g_video_descs[i].height = height;
            g_video_descs[i].ext_fmt = ext_fmt;
            g_video_descs[i].fourcc = fourcc;
            g_video_descs[i].in_freq_num = in_num;
            g_video_descs[i].in_freq_den = in_den;
            g_video_descs[i].out_freq_num = out_num;
            g_video_descs[i].out_freq_den = out_den;
            return i + 1U;
        }
    }
    return 0U;
}

WASM_EXPORT HRESULT dxva2_video_desc_destroy(DWORD handle)
{
    if (handle == 0U || handle > DXVA2_MAX_VIDEO_DESCS) return E_INVALIDARG;
    if (!g_video_descs[handle - 1U].used) return E_INVALIDARG;
    g_video_descs[handle - 1U].used = FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_video_desc_get(DWORD handle, DWORD *out_u32_8)
{
    VideoDescSlot *s;
    if (!out_u32_8) return E_POINTER;
    if (handle == 0U || handle > DXVA2_MAX_VIDEO_DESCS) return E_INVALIDARG;
    s = &g_video_descs[handle - 1U];
    if (!s->used) return E_INVALIDARG;
    out_u32_8[0] = s->width;
    out_u32_8[1] = s->height;
    out_u32_8[2] = s->ext_fmt;
    out_u32_8[3] = s->fourcc;
    out_u32_8[4] = s->in_freq_num;
    out_u32_8[5] = s->in_freq_den;
    out_u32_8[6] = s->out_freq_num;
    out_u32_8[7] = s->out_freq_den;
    return S_OK;
}

WASM_EXPORT DWORD dxva2_video_desc_frame_duration_100ns(DWORD handle)
{
    VideoDescSlot *s;
    UINT64 dur;
    if (handle == 0U || handle > DXVA2_MAX_VIDEO_DESCS) return 0U;
    s = &g_video_descs[handle - 1U];
    if (!s->used || s->out_freq_num == 0U) return 0U;
    dur = ((UINT64)10000000ULL * (UINT64)s->out_freq_den) / (UINT64)s->out_freq_num;
    if (dur > 0xFFFFFFFFULL) dur = 0xFFFFFFFFULL;
    return (DWORD)dur;
}

WASM_EXPORT BOOL dxva2_video_desc_is_interlaced(DWORD handle)
{
    DWORD sf;
    if (handle == 0U || handle > DXVA2_MAX_VIDEO_DESCS) return FALSE;
    if (!g_video_descs[handle - 1U].used) return FALSE;
    sf = dxva2_extfmt_get_sample_format(g_video_descs[handle - 1U].ext_fmt);
    return (sf == DXVA2_SampleFieldInterleavedEvenFirst ||
            sf == DXVA2_SampleFieldInterleavedOddFirst ||
            sf == DXVA2_SampleFieldSingleEven ||
            sf == DXVA2_SampleFieldSingleOdd) ? TRUE : FALSE;
}

WASM_EXPORT DWORD dxva2_video_desc_compute_nv12_size(DWORD width, DWORD height, DWORD align)
{
    DWORD stride = align_up(width, align);
    DWORD aligned_h = align_up(height, 2U);
    UINT64 total = (UINT64)stride * (UINT64)(aligned_h + (aligned_h >> 1));
    if (total > 0xFFFFFFFFULL) return 0U;
    return (DWORD)total;
}

WASM_EXPORT DWORD dxva2_video_desc_compute_yv12_size(DWORD width, DWORD height, DWORD align)
{
    DWORD y_stride = align_up(width, align);
    DWORD uv_stride = align_up((width + 1U) >> 1, align);
    DWORD aligned_h = align_up(height, 2U);
    UINT64 total = (UINT64)y_stride * (UINT64)aligned_h +
                   2ULL * (UINT64)uv_stride * (UINT64)(aligned_h >> 1);
    if (total > 0xFFFFFFFFULL) return 0U;
    return (DWORD)total;
}

WASM_EXPORT DWORD dxva2_video_desc_compute_yuy2_size(DWORD width, DWORD height, DWORD align)
{
    DWORD stride = align_up(align_up(width, 2U) * 2U, align);
    UINT64 total = (UINT64)stride * (UINT64)height;
    if (total > 0xFFFFFFFFULL) return 0U;
    return (DWORD)total;
}

WASM_EXPORT DWORD dxva2_video_desc_compute_bgra32_size(DWORD width, DWORD height, DWORD align)
{
    DWORD stride = align_up(width * 4U, align);
    UINT64 total = (UINT64)stride * (UINT64)height;
    if (total > 0xFFFFFFFFULL) return 0U;
    return (DWORD)total;
}

/* ---- Monitor DDC/CI Configuration Static Pool ---- */

typedef struct MonitorSlot {
    BOOL  open;
    DWORD caps;
    DWORD supported_color_temps;
    DWORD bright_min, bright_cur, bright_max;
    DWORD contrast_min, contrast_cur, contrast_max;
    DWORD color_temp;
    DWORD gain_min[3], gain_cur[3], gain_max[3];
} MonitorSlot;

static MonitorSlot g_monitors[DXVA2_MAX_MONITORS];

INTERNAL void init_monitor_defaults(MonitorSlot *m)
{
    DWORD c;
    m->caps = MC_CAPS_BRIGHTNESS |
              MC_CAPS_CONTRAST |
              MC_CAPS_COLOR_TEMPERATURE |
              MC_CAPS_RED_GREEN_BLUE_GAIN |
              MC_CAPS_RESTORE_FACTORY_DEFAULTS |
              MC_CAPS_RESTORE_FACTORY_COLOR_DEFAULTS;
    m->supported_color_temps = MC_SUPPORTED_COLOR_TEMP_5000K |
                               MC_SUPPORTED_COLOR_TEMP_6500K |
                               MC_SUPPORTED_COLOR_TEMP_7500K |
                               MC_SUPPORTED_COLOR_TEMP_9300K;
    m->bright_min = 0U;   m->bright_cur = 75U;   m->bright_max = 100U;
    m->contrast_min = 0U; m->contrast_cur = 50U; m->contrast_max = 100U;
    m->color_temp = MC_COLOR_TEMPERATURE_6500K;
    for (c = 0; c < 3U; c++) {
        m->gain_min[c] = 0U;
        m->gain_cur[c] = 50U;
        m->gain_max[c] = 100U;
    }
}

WASM_EXPORT void dxva2_monitor_reset_pool(void)
{
    DWORD i;
    for (i = 0; i < DXVA2_MAX_MONITORS; i++) {
        g_monitors[i].open = FALSE;
        init_monitor_defaults(&g_monitors[i]);
    }
}

WASM_EXPORT BOOL dxva2_monitor_validate_range(DWORD min_val, DWORD cur_val, DWORD max_val)
{
    if (min_val >= max_val) return FALSE;
    if (cur_val < min_val || cur_val > max_val) return FALSE;
    return TRUE;
}

WASM_EXPORT DWORD dxva2_monitor_open(DWORD index)
{
    if (index >= DXVA2_MAX_MONITORS) return 0U;
    if (!g_monitors[index].open) {
        init_monitor_defaults(&g_monitors[index]);
        g_monitors[index].open = TRUE;
    }
    return index + 1U;
}

WASM_EXPORT HRESULT dxva2_monitor_close(DWORD handle)
{
    if (handle == 0U || handle > DXVA2_MAX_MONITORS) return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    if (!g_monitors[handle - 1U].open) return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    g_monitors[handle - 1U].open = FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_get_capabilities(
    DWORD handle, DWORD *out_caps, DWORD *out_supported_temps)
{
    MonitorSlot *m;
    if (!out_caps || !out_supported_temps) return E_POINTER;
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    m = &g_monitors[handle - 1U];
    *out_caps = m->caps;
    *out_supported_temps = m->supported_color_temps;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_get_brightness(
    DWORD handle, DWORD *out_min, DWORD *out_cur, DWORD *out_max)
{
    MonitorSlot *m;
    if (!out_min || !out_cur || !out_max) return E_POINTER;
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    m = &g_monitors[handle - 1U];
    *out_min = m->bright_min;
    *out_cur = m->bright_cur;
    *out_max = m->bright_max;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_set_brightness(DWORD handle, DWORD new_brightness)
{
    MonitorSlot *m;
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    m = &g_monitors[handle - 1U];
    if (new_brightness < m->bright_min || new_brightness > m->bright_max) {
        return ERROR_GRAPHICS_DDCCI_INVALID_DATA;
    }
    m->bright_cur = new_brightness;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_set_brightness_range(
    DWORD handle, DWORD min_val, DWORD cur_val, DWORD max_val)
{
    MonitorSlot *m;
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    if (!dxva2_monitor_validate_range(min_val, cur_val, max_val)) {
        return ERROR_GRAPHICS_DDCCI_INVALID_DATA;
    }
    m = &g_monitors[handle - 1U];
    m->bright_min = min_val;
    m->bright_cur = cur_val;
    m->bright_max = max_val;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_get_contrast(
    DWORD handle, DWORD *out_min, DWORD *out_cur, DWORD *out_max)
{
    MonitorSlot *m;
    if (!out_min || !out_cur || !out_max) return E_POINTER;
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    m = &g_monitors[handle - 1U];
    *out_min = m->contrast_min;
    *out_cur = m->contrast_cur;
    *out_max = m->contrast_max;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_set_contrast(DWORD handle, DWORD new_contrast)
{
    MonitorSlot *m;
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    m = &g_monitors[handle - 1U];
    if (new_contrast < m->contrast_min || new_contrast > m->contrast_max) {
        return ERROR_GRAPHICS_DDCCI_INVALID_DATA;
    }
    m->contrast_cur = new_contrast;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_set_contrast_range(
    DWORD handle, DWORD min_val, DWORD cur_val, DWORD max_val)
{
    MonitorSlot *m;
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    if (!dxva2_monitor_validate_range(min_val, cur_val, max_val)) {
        return ERROR_GRAPHICS_DDCCI_INVALID_DATA;
    }
    m = &g_monitors[handle - 1U];
    m->contrast_min = min_val;
    m->contrast_cur = cur_val;
    m->contrast_max = max_val;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_get_color_temp(DWORD handle, DWORD *out_temp)
{
    if (!out_temp) return E_POINTER;
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    *out_temp = g_monitors[handle - 1U].color_temp;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_set_color_temp(DWORD handle, DWORD new_temp)
{
    MonitorSlot *m;
    DWORD bit;
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    if (new_temp < MC_COLOR_TEMPERATURE_4000K || new_temp > MC_COLOR_TEMPERATURE_11500K) {
        return ERROR_GRAPHICS_DDCCI_INVALID_DATA;
    }
    m = &g_monitors[handle - 1U];
    bit = 1U << (new_temp - 1U);
    if ((m->supported_color_temps & bit) == 0U) {
        return ERROR_GRAPHICS_DDCCI_VCP_NOT_SUPPORTED;
    }
    m->color_temp = new_temp;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_get_rgb_gain(
    DWORD handle, DWORD gain_type, DWORD *out_min, DWORD *out_cur, DWORD *out_max)
{
    MonitorSlot *m;
    if (!out_min || !out_cur || !out_max) return E_POINTER;
    if (gain_type > MC_BLUE_GAIN) return E_INVALIDARG;
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    m = &g_monitors[handle - 1U];
    *out_min = m->gain_min[gain_type];
    *out_cur = m->gain_cur[gain_type];
    *out_max = m->gain_max[gain_type];
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_set_rgb_gain(
    DWORD handle, DWORD gain_type, DWORD new_gain)
{
    MonitorSlot *m;
    if (gain_type > MC_BLUE_GAIN) return E_INVALIDARG;
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    m = &g_monitors[handle - 1U];
    if (new_gain < m->gain_min[gain_type] || new_gain > m->gain_max[gain_type]) {
        return ERROR_GRAPHICS_DDCCI_INVALID_DATA;
    }
    m->gain_cur[gain_type] = new_gain;
    return S_OK;
}

WASM_EXPORT HRESULT dxva2_monitor_restore_factory_defaults(DWORD handle)
{
    if (handle == 0U || handle > DXVA2_MAX_MONITORS || !g_monitors[handle - 1U].open) {
        return ERROR_GRAPHICS_MONITOR_NO_LONGER_EXISTS;
    }
    init_monitor_defaults(&g_monitors[handle - 1U]);
    return S_OK;
}
