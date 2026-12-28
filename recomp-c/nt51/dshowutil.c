/*
 * NT 5.1 (Windows XP SP1) DirectShow Core Filter Utilities ported to
 * freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - multimedia/dshow/filters/core/util/code/ftype.cpp:
 *       CLSID/GUID comparison and media type matching utilities.
 *   - multimedia/dshow/filters/core/util/code/geterror.cpp:
 *       DirectShow core utility HRESULT conventions (quartz.dll).
 *   - multimedia/dshow/filters/core/util/code/reader.cpp:
 *       CReader stream/sample position handling.
 *   - multimedia/published/dxmdev/dshowdev/base/reftime.h:
 *       MILLISECONDS (1000), NANOSECONDS (1000000000),
 *       UNITS (NANOSECONDS / 100 = 10000000),
 *       MILLISECONDS_TO_100NS_UNITS (lMs * (UNITS / MILLISECONDS)).
 *   - multimedia/published/dxmdev/dshowdev/include/amvideo.h:
 *       tagVIDEOINFOHEADER (88 bytes with standard 40-byte BITMAPINFOHEADER):
 *       rcSource (16B), rcTarget (16B), dwBitRate (4B), dwBitErrorRate (4B),
 *       AvgTimePerFrame (8B), bmiHeader (40B).
 *   - multimedia/published/dxmdev/dshowdev/base/mtype.cpp:
 *       CMediaType::MatchesPartial() wildcard GUID_NULL matching semantics.
 *   - multimedia/published/dxmdev/dshowdev/idl/uuids.h:
 *       MEDIASUBTYPE_YUY2, MEDIASUBTYPE_UYVY, MEDIASUBTYPE_YV12 GUIDs.
 *   - multimedia/published/wmsdk/inc/wmsdkidl.h:
 *       WMMEDIASUBTYPE_I420 GUID.
 *   - multimedia/published/dxmdev/dshowdev/idl/axcore.idl:
 *       tagAM_SAMPLE_PROPERTY_FLAGS:
 *         AM_SAMPLE_SPLICEPOINT       (0x01)
 *         AM_SAMPLE_PREROLL           (0x02)
 *         AM_SAMPLE_DATADISCONTINUITY (0x04)
 *         AM_SAMPLE_TYPECHANGED       (0x08)
 *         AM_SAMPLE_TIMEVALID         (0x10)
 *         AM_SAMPLE_TIMEDISCONTINUITY (0x40)
 *         AM_SAMPLE_FLUSH_ON_PAUSE    (0x80)
 *         AM_SAMPLE_STOPVALID         (0x100)
 *         AM_SAMPLE_ENDOFSTREAM       (0x200)
 *
 * Freestanding rules: zero imports, static buffers only, no memcpy/memset,
 * no 64-bit multiplies/divides that emit __multi3/__udivti3, plain ASCII only.
 * Exported 8-bit/32-bit scalar params use uint8_t/uint32_t to avoid signext i8.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- REFERENCE_TIME constants (reftime.h) ---- */

#define DSHOW_MILLISECONDS          1000U
#define DSHOW_MICROSECONDS          1000000U
#define DSHOW_UNITS_PER_SEC         10000000U   /* UNITS = NANOSECONDS / 100 */
#define DSHOW_UNITS_PER_MS          10000U      /* UNITS / MILLISECONDS */
#define DSHOW_UNITS_PER_US          10U         /* UNITS / MICROSECONDS */

/* ---- FOURCC & compression constants ---- */

#define DSHOW_BI_RGB                0U
#define DSHOW_FOURCC_YUY2           0x32595559U /* 'YUY2' */
#define DSHOW_FOURCC_UYVY           0x59565955U /* 'UYVY' */
#define DSHOW_FOURCC_YV12           0x32315659U /* 'YV12' */
#define DSHOW_FOURCC_NV12           0x3231564EU /* 'NV12' */
#define DSHOW_FOURCC_I420           0x30323449U /* 'I420' */

/* ---- VIDEOINFOHEADER layout constants (amvideo.h) ---- */

#define DSHOW_RECT_SIZE             16U
#define DSHOW_BIH_SIZE              40U
#define DSHOW_VIH_HEADER_SIZE       48U /* rcSource + rcTarget + dwBitRate + dwBitErrorRate + AvgTimePerFrame */
#define DSHOW_VIH_MIN_SIZE          88U /* DSHOW_VIH_HEADER_SIZE + DSHOW_BIH_SIZE */
#define DSHOW_VIH_BUF_SIZE          256U

/* ---- AM_MEDIA_TYPE 32-bit layout constants ---- */

#define DSHOW_GUID_SIZE             16U
#define DSHOW_MT_SIZE               72U
#define DSHOW_MT_OFF_MAJOR          0U
#define DSHOW_MT_OFF_SUBTYPE        16U
#define DSHOW_MT_OFF_FIXED          32U
#define DSHOW_MT_OFF_TEMPORAL       36U
#define DSHOW_MT_OFF_SAMPLE_SIZE    40U
#define DSHOW_MT_OFF_FORMATTYPE     44U
#define DSHOW_MT_OFF_PUNK           60U
#define DSHOW_MT_OFF_CBFORMAT       64U
#define DSHOW_MT_OFF_PBFORMAT       68U

/* ---- Known GUID selector IDs for dshow_mt_init ---- */

#define DSHOW_GUID_NULL             0U
#define DSHOW_MEDIATYPE_VIDEO       1U
#define DSHOW_MEDIATYPE_AUDIO       2U

#define DSHOW_SUBTYPE_NULL          0U
#define DSHOW_SUBTYPE_RGB24         1U
#define DSHOW_SUBTYPE_RGB32         2U
#define DSHOW_SUBTYPE_RGB565        3U
#define DSHOW_SUBTYPE_RGB555        4U
#define DSHOW_SUBTYPE_YUY2          5U
#define DSHOW_SUBTYPE_UYVY          6U
#define DSHOW_SUBTYPE_YV12          7U
#define DSHOW_SUBTYPE_NV12          8U
#define DSHOW_SUBTYPE_I420          9U
#define DSHOW_SUBTYPE_PCM           10U

#define DSHOW_FORMAT_NULL           0U
#define DSHOW_FORMAT_VIDEOINFO      1U
#define DSHOW_FORMAT_WAVEFORMATEX   2U

/* ---- AM_SAMPLE_PROPERTY_FLAGS (axcore.idl) ---- */

#define AM_SAMPLE_SPLICEPOINT        0x0001U
#define AM_SAMPLE_PREROLL            0x0002U
#define AM_SAMPLE_DATADISCONTINUITY  0x0004U
#define AM_SAMPLE_TYPECHANGED        0x0008U
#define AM_SAMPLE_TIMEVALID          0x0010U
#define AM_SAMPLE_TIMEDISCONTINUITY  0x0040U
#define AM_SAMPLE_FLUSH_ON_PAUSE     0x0080U
#define AM_SAMPLE_STOPVALID          0x0100U
#define AM_SAMPLE_ENDOFSTREAM        0x0200U
#define AM_SAMPLE_KNOWN_MASK         0x03DFU

/* ---- Validation error codes ---- */

#define DSHOW_OK                          0U
#define DSHOW_VIH_ERR_TOO_SMALL           1U
#define DSHOW_VIH_ERR_BAD_BISIZE          2U
#define DSHOW_VIH_ERR_BAD_DIMS            3U
#define DSHOW_VIH_ERR_BAD_PLANES          4U
#define DSHOW_VIH_ERR_BAD_BITCOUNT        5U
#define DSHOW_VIH_ERR_BAD_RECT            6U

#define DSHOW_MT_ERR_NULL_MAJOR           1U
#define DSHOW_MT_ERR_BAD_FIXED_SIZE       2U
#define DSHOW_MT_ERR_BAD_FORMAT_CB        3U

#define DSHOW_SAMPLE_ERR_UNKNOWN_FLAG     1U
#define DSHOW_SAMPLE_ERR_STOP_NO_START    2U
#define DSHOW_SAMPLE_ERR_STOP_BEFORE_START 3U
#define DSHOW_SAMPLE_ERR_EMPTY_SAMPLE     4U

#define DSHOW_WFX_ERR_UNSUPPORTED_TAG     1U
#define DSHOW_WFX_ERR_BAD_CHANNELS        2U
#define DSHOW_WFX_ERR_BAD_RATE            3U
#define DSHOW_WFX_ERR_BAD_BPS             4U
#define DSHOW_WFX_ERR_BAD_BLOCK_ALIGN     5U
#define DSHOW_WFX_ERR_BAD_AVG_BYTES       6U

#define WAVE_FORMAT_PCM                   1U

/* ---- Static buffers (keep stack tiny for 64 KiB wasm32 stack) ---- */

static uint8_t g_vih_buf[DSHOW_VIH_BUF_SIZE];
static uint8_t g_mt_buf_a[DSHOW_MT_SIZE];
static uint8_t g_mt_buf_b[DSHOW_MT_SIZE];
static uint8_t g_guid_buf_a[DSHOW_GUID_SIZE];
static uint8_t g_guid_buf_b[DSHOW_GUID_SIZE];

static uint32_t g_out_lo = 0U;
static uint32_t g_out_hi = 0U;

/* ---- Internal little-endian and byte helpers (no libc imports) ---- */

static void dshow_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void dshow_write_u16_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8U) & 0xFFU);
}

static void dshow_write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8U) & 0xFFU);
    p[2] = (uint8_t)((v >> 16U) & 0xFFU);
    p[3] = (uint8_t)((v >> 24U) & 0xFFU);
}

static uint32_t dshow_read_u16_le(const uint8_t *p) {
    return ((uint32_t)p[0]) | (((uint32_t)p[1]) << 8U);
}

static uint32_t dshow_read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0])
         | (((uint32_t)p[1]) << 8U)
         | (((uint32_t)p[2]) << 16U)
         | (((uint32_t)p[3]) << 24U);
}

static uint32_t dshow_abs_i32(uint32_t v) {
    if ((v & 0x80000000U) != 0U) {
        return (uint32_t)(0U - v);
    }
    return v;
}

static int32_t dshow_as_i32(uint32_t v) {
    return (int32_t)v;
}

/* ---- Pure 32-bit multi-precision helpers (avoids __multi3 / __udivti3) ---- */

static void dshow_mul32_to_64(uint32_t a, uint32_t b, uint32_t *out_lo, uint32_t *out_hi) {
    uint32_t a_lo = a & 0xFFFFU;
    uint32_t a_hi = a >> 16U;
    uint32_t b_lo = b & 0xFFFFU;
    uint32_t b_hi = b >> 16U;

    uint32_t p0 = a_lo * b_lo;
    uint32_t p1 = a_lo * b_hi;
    uint32_t p2 = a_hi * b_lo;
    uint32_t p3 = a_hi * b_hi;

    uint32_t mid = (p0 >> 16U) + (p1 & 0xFFFFU) + (p2 & 0xFFFFU);
    uint32_t lo = (p0 & 0xFFFFU) | ((mid & 0xFFFFU) << 16U);
    uint32_t hi = p3 + (p1 >> 16U) + (p2 >> 16U) + (mid >> 16U);

    *out_lo = lo;
    *out_hi = hi;
}

static void dshow_mul64_by_32(
    uint32_t a_lo,
    uint32_t a_hi,
    uint32_t b,
    uint32_t *out_lo,
    uint32_t *out_hi,
    uint32_t *out_ovf
) {
    uint32_t lo0, hi0, lo1, hi1;
    uint32_t res_hi;

    dshow_mul32_to_64(a_lo, b, &lo0, &hi0);
    dshow_mul32_to_64(a_hi, b, &lo1, &hi1);
    res_hi = hi0 + lo1;
    *out_lo = lo0;
    *out_hi = res_hi;
    *out_ovf = hi1 + ((res_hi < hi0) ? 1U : 0U);
}

/*
 * Shift-subtract division of 64-bit (hi:lo) by 32-bit divisor.
 * Uses only 32-bit operations so clang emits no libcalls.
 */
static uint32_t dshow_divmod64_by_32(
    uint32_t lo,
    uint32_t hi,
    uint32_t d,
    uint32_t *q_lo,
    uint32_t *q_hi
) {
    uint32_t rem = 0U;
    uint32_t quo_hi = 0U;
    uint32_t quo_lo = 0U;
    uint32_t i;

    if (d == 0U) {
        *q_lo = 0U;
        *q_hi = 0U;
        return 0U;
    }

    for (i = 0U; i < 64U; i++) {
        uint32_t bit = (i < 32U) ? ((hi >> (31U - i)) & 1U) : ((lo >> (63U - i)) & 1U);
        uint32_t rem_carry = (rem >> 31U) & 1U;
        rem = (rem << 1U) | bit;
        if (rem_carry != 0U || rem >= d) {
            rem = rem - d;
            if (i < 32U) {
                quo_hi |= (1U << (31U - i));
            } else {
                quo_lo |= (1U << (63U - i));
            }
        }
    }

    *q_lo = quo_lo;
    *q_hi = quo_hi;
    return rem;
}

/*
 * Divide 96-bit (w2:w1:w0) by 32-bit divisor d.
 * Returns 1 if quotient fits in 64 bits (stored in q_lo/q_hi), else 0.
 */
static uint32_t dshow_div96_by_32(
    uint32_t w0,
    uint32_t w1,
    uint32_t w2,
    uint32_t d,
    uint32_t *q_lo,
    uint32_t *q_hi
) {
    uint32_t rem = 0U;
    uint32_t q2 = 0U;
    uint32_t q1 = 0U;
    uint32_t q0 = 0U;
    uint32_t i;

    if (d == 0U) {
        *q_lo = 0U;
        *q_hi = 0U;
        return 0U;
    }

    for (i = 0U; i < 96U; i++) {
        uint32_t bit;
        uint32_t rem_carry;
        if (i < 32U) {
            bit = (w2 >> (31U - i)) & 1U;
        } else if (i < 64U) {
            bit = (w1 >> (63U - i)) & 1U;
        } else {
            bit = (w0 >> (95U - i)) & 1U;
        }
        rem_carry = (rem >> 31U) & 1U;
        rem = (rem << 1U) | bit;
        if (rem_carry != 0U || rem >= d) {
            rem = rem - d;
            if (i < 32U) {
                q2 |= (1U << (31U - i));
            } else if (i < 64U) {
                q1 |= (1U << (63U - i));
            } else {
                q0 |= (1U << (95U - i));
            }
        }
    }

    if (q2 != 0U) {
        *q_lo = 0xFFFFFFFFU;
        *q_hi = 0xFFFFFFFFU;
        return 0U;
    }
    *q_lo = q0;
    *q_hi = q1;
    return 1U;
}

/* ---- Constant & buffer access exports ---- */

WASM_EXPORT uint32_t dshow_get_units_per_sec(void) {
    return DSHOW_UNITS_PER_SEC;
}

WASM_EXPORT uint32_t dshow_get_units_per_ms(void) {
    return DSHOW_UNITS_PER_MS;
}

WASM_EXPORT uint32_t dshow_get_units_per_us(void) {
    return DSHOW_UNITS_PER_US;
}

WASM_EXPORT uint32_t dshow_get_vih_buf(void) {
    return (uint32_t)(uintptr_t)&g_vih_buf[0];
}

WASM_EXPORT uint32_t dshow_get_mt_buf_a(void) {
    return (uint32_t)(uintptr_t)&g_mt_buf_a[0];
}

WASM_EXPORT uint32_t dshow_get_mt_buf_b(void) {
    return (uint32_t)(uintptr_t)&g_mt_buf_b[0];
}

WASM_EXPORT uint32_t dshow_get_guid_buf_a(void) {
    return (uint32_t)(uintptr_t)&g_guid_buf_a[0];
}

WASM_EXPORT uint32_t dshow_get_guid_buf_b(void) {
    return (uint32_t)(uintptr_t)&g_guid_buf_b[0];
}

WASM_EXPORT uint32_t dshow_get_out_lo(void) {
    return g_out_lo;
}

WASM_EXPORT uint32_t dshow_get_out_hi(void) {
    return g_out_hi;
}

/* ---- REFERENCE_TIME (100-ns units) conversions ---- */

WASM_EXPORT uint32_t dshow_rt_from_ms(uint32_t ms) {
    dshow_mul32_to_64(ms, DSHOW_UNITS_PER_MS, &g_out_lo, &g_out_hi);
    return g_out_lo;
}

WASM_EXPORT uint32_t dshow_rt_from_us(uint32_t us) {
    dshow_mul32_to_64(us, DSHOW_UNITS_PER_US, &g_out_lo, &g_out_hi);
    return g_out_lo;
}

WASM_EXPORT uint32_t dshow_rt_to_ms(uint32_t lo, uint32_t hi) {
    uint32_t q_lo, q_hi;
    (void)dshow_divmod64_by_32(lo, hi, DSHOW_UNITS_PER_MS, &q_lo, &q_hi);
    g_out_lo = q_lo;
    g_out_hi = q_hi;
    return q_lo;
}

WASM_EXPORT uint32_t dshow_rt_to_us(uint32_t lo, uint32_t hi) {
    uint32_t q_lo, q_hi;
    (void)dshow_divmod64_by_32(lo, hi, DSHOW_UNITS_PER_US, &q_lo, &q_hi);
    g_out_lo = q_lo;
    g_out_hi = q_hi;
    return q_lo;
}

/*
 * Convert frame index to 100-ns REFERENCE_TIME:
 *   rt = floor(frame_index * fps_den * UNITS / fps_num)
 * Stores 64-bit result in (g_out_lo, g_out_hi), returns g_out_lo.
 */
WASM_EXPORT uint32_t dshow_rt_from_frames(
    uint32_t frame_index,
    uint32_t fps_num,
    uint32_t fps_den
) {
    uint32_t p_lo, p_hi;
    uint32_t w0, w1, w2;
    uint32_t q_lo, q_hi;

    if (fps_num == 0U || fps_den == 0U) {
        g_out_lo = 0U;
        g_out_hi = 0U;
        return 0U;
    }

    dshow_mul32_to_64(frame_index, fps_den, &p_lo, &p_hi);
    dshow_mul64_by_32(p_lo, p_hi, DSHOW_UNITS_PER_SEC, &w0, &w1, &w2);
    (void)dshow_div96_by_32(w0, w1, w2, fps_num, &q_lo, &q_hi);
    g_out_lo = q_lo;
    g_out_hi = q_hi;
    return q_lo;
}

/*
 * Convert 100-ns REFERENCE_TIME to frame index:
 *   frame = floor(rt * fps_num / (fps_den * UNITS))
 */
WASM_EXPORT uint32_t dshow_rt_to_frame(
    uint32_t lo,
    uint32_t hi,
    uint32_t fps_num,
    uint32_t fps_den
) {
    uint32_t w0, w1, w2;
    uint32_t q_lo, q_hi;
    uint32_t ok;

    if (fps_num == 0U || fps_den == 0U) {
        g_out_lo = 0U;
        g_out_hi = 0U;
        return 0xFFFFFFFFU;
    }

    dshow_mul64_by_32(lo, hi, fps_num, &w0, &w1, &w2);
    ok = dshow_div96_by_32(w0, w1, w2, fps_den, &q_lo, &q_hi);
    if (ok == 0U) {
        g_out_lo = 0xFFFFFFFFU;
        g_out_hi = 0xFFFFFFFFU;
        return 0xFFFFFFFFU;
    }
    (void)dshow_divmod64_by_32(q_lo, q_hi, DSHOW_UNITS_PER_SEC, &g_out_lo, &g_out_hi);
    return g_out_lo;
}

WASM_EXPORT uint32_t dshow_rt_add(
    uint32_t a_lo,
    uint32_t a_hi,
    uint32_t b_lo,
    uint32_t b_hi
) {
    uint32_t lo = a_lo + b_lo;
    uint32_t c_lo = (lo < a_lo) ? 1U : 0U;
    uint32_t hi1 = a_hi + b_hi;
    uint32_t c_hi1 = (hi1 < a_hi) ? 1U : 0U;
    uint32_t hi = hi1 + c_lo;
    uint32_t c_hi2 = (hi < hi1) ? 1U : 0U;

    g_out_lo = lo;
    g_out_hi = hi;
    return c_hi1 | c_hi2;
}

WASM_EXPORT uint32_t dshow_rt_sub(
    uint32_t a_lo,
    uint32_t a_hi,
    uint32_t b_lo,
    uint32_t b_hi
) {
    uint32_t lo = a_lo - b_lo;
    uint32_t br_lo = (a_lo < b_lo) ? 1U : 0U;
    uint32_t hi1 = a_hi - b_hi;
    uint32_t br_hi1 = (a_hi < b_hi) ? 1U : 0U;
    uint32_t hi = hi1 - br_lo;
    uint32_t br_hi2 = (hi1 < br_lo) ? 1U : 0U;

    g_out_lo = lo;
    g_out_hi = hi;
    return br_hi1 | br_hi2;
}

WASM_EXPORT uint32_t dshow_rt_cmp(
    uint32_t a_lo,
    uint32_t a_hi,
    uint32_t b_lo,
    uint32_t b_hi
) {
    if (a_hi < b_hi) {
        return 0xFFFFFFFFU;
    }
    if (a_hi > b_hi) {
        return 1U;
    }
    if (a_lo < b_lo) {
        return 0xFFFFFFFFU;
    }
    if (a_lo > b_lo) {
        return 1U;
    }
    return 0U;
}

/* ---- DirectShow FOURCC / uncompressed RGB & YUV format helpers ---- */

WASM_EXPORT uint32_t dshow_fourcc_make(
    uint8_t c0,
    uint8_t c1,
    uint8_t c2,
    uint8_t c3
) {
    return ((uint32_t)c0)
         | (((uint32_t)c1) << 8U)
         | (((uint32_t)c2) << 16U)
         | (((uint32_t)c3) << 24U);
}

WASM_EXPORT uint32_t dshow_fmt_get_bpp(uint32_t compression, uint32_t bit_count) {
    if (compression == DSHOW_BI_RGB) {
        if (bit_count == 1U || bit_count == 4U || bit_count == 8U
            || bit_count == 16U || bit_count == 24U || bit_count == 32U) {
            return bit_count;
        }
        return 0U;
    }
    if (compression == DSHOW_FOURCC_YUY2 || compression == DSHOW_FOURCC_UYVY) {
        return 16U;
    }
    if (compression == DSHOW_FOURCC_YV12
        || compression == DSHOW_FOURCC_NV12
        || compression == DSHOW_FOURCC_I420) {
        return 12U;
    }
    return 0U;
}

WASM_EXPORT uint32_t dshow_fmt_is_planar(uint32_t compression) {
    if (compression == DSHOW_FOURCC_YV12
        || compression == DSHOW_FOURCC_NV12
        || compression == DSHOW_FOURCC_I420) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t dshow_fmt_is_yuv(uint32_t compression) {
    if (compression == DSHOW_FOURCC_YUY2
        || compression == DSHOW_FOURCC_UYVY
        || compression == DSHOW_FOURCC_YV12
        || compression == DSHOW_FOURCC_NV12
        || compression == DSHOW_FOURCC_I420) {
        return 1U;
    }
    return 0U;
}

/*
 * DIB DWORD-aligned scanline stride: ((width * bit_count + 31) & ~31) >> 3.
 * Returns 0 on invalid arguments or 32-bit overflow.
 */
WASM_EXPORT uint32_t dshow_vih_calc_stride(uint32_t width, uint32_t bit_count) {
    uint32_t bits_lo, bits_hi;
    if (width == 0U || bit_count == 0U || bit_count > 32U) {
        return 0U;
    }
    dshow_mul32_to_64(width, bit_count, &bits_lo, &bits_hi);
    if (bits_hi != 0U || bits_lo > 0xFFFFFFE0U) {
        return 0U;
    }
    return ((bits_lo + 31U) & ~31U) >> 3U;
}

/*
 * Calculate uncompressed RGB or YUV frame size in bytes.
 * Handles negative biHeight (top-down RGB DIB).
 */
WASM_EXPORT uint32_t dshow_fmt_frame_size(
    uint32_t compression,
    uint32_t width,
    uint32_t height,
    uint32_t bit_count
) {
    uint32_t h = dshow_abs_i32(height);
    uint32_t lo, hi;

    if (width == 0U || h == 0U) {
        return 0U;
    }

    if (compression == DSHOW_BI_RGB) {
        uint32_t stride = dshow_vih_calc_stride(width, bit_count);
        if (stride == 0U) {
            return 0U;
        }
        dshow_mul32_to_64(stride, h, &lo, &hi);
        return (hi == 0U) ? lo : 0U;
    }

    if (compression == DSHOW_FOURCC_YUY2 || compression == DSHOW_FOURCC_UYVY) {
        uint32_t w_aligned = (width + 1U) & ~1U;
        uint32_t row_bytes;
        if (w_aligned < width) {
            return 0U;
        }
        dshow_mul32_to_64(w_aligned, 2U, &lo, &hi);
        if (hi != 0U) {
            return 0U;
        }
        row_bytes = lo;
        dshow_mul32_to_64(row_bytes, h, &lo, &hi);
        return (hi == 0U) ? lo : 0U;
    }

    if (compression == DSHOW_FOURCC_YV12
        || compression == DSHOW_FOURCC_NV12
        || compression == DSHOW_FOURCC_I420) {
        uint32_t y_lo, y_hi;
        uint32_t cw = (width + 1U) >> 1U;
        uint32_t ch = (h + 1U) >> 1U;
        uint32_t c_lo, c_hi;
        uint32_t uv_lo, uv_hi;
        uint32_t total;

        dshow_mul32_to_64(width, h, &y_lo, &y_hi);
        if (y_hi != 0U) {
            return 0U;
        }
        dshow_mul32_to_64(cw, ch, &c_lo, &c_hi);
        if (c_hi != 0U) {
            return 0U;
        }
        dshow_mul32_to_64(c_lo, 2U, &uv_lo, &uv_hi);
        if (uv_hi != 0U) {
            return 0U;
        }
        total = y_lo + uv_lo;
        return (total >= y_lo) ? total : 0U;
    }

    return 0U;
}

/* ---- VIDEOINFOHEADER encode / validate / decode / FPS helpers ---- */

WASM_EXPORT uint32_t dshow_vih_encode(
    uint32_t width,
    uint32_t height,
    uint32_t bit_count,
    uint32_t compression,
    uint32_t avg_time_lo,
    uint32_t avg_time_hi,
    uint32_t bit_rate,
    uint32_t bit_err_rate
) {
    uint32_t h = dshow_abs_i32(height);
    uint32_t bpp = dshow_fmt_get_bpp(compression, bit_count);
    uint32_t img_size;

    if (width == 0U || h == 0U || bpp == 0U) {
        return 0U;
    }

    dshow_zero_bytes(g_vih_buf, DSHOW_VIH_BUF_SIZE);
    img_size = dshow_fmt_frame_size(compression, width, height, bpp);

    /* rcSource (offset 0) and rcTarget (offset 16) */
    dshow_write_u32_le(&g_vih_buf[8], width);
    dshow_write_u32_le(&g_vih_buf[12], h);
    dshow_write_u32_le(&g_vih_buf[24], width);
    dshow_write_u32_le(&g_vih_buf[28], h);

    /* dwBitRate (32), dwBitErrorRate (36), AvgTimePerFrame (40) */
    dshow_write_u32_le(&g_vih_buf[32], bit_rate);
    dshow_write_u32_le(&g_vih_buf[36], bit_err_rate);
    dshow_write_u32_le(&g_vih_buf[40], avg_time_lo);
    dshow_write_u32_le(&g_vih_buf[44], avg_time_hi);

    /* BITMAPINFOHEADER (offset 48, 40 bytes) */
    dshow_write_u32_le(&g_vih_buf[48], DSHOW_BIH_SIZE);
    dshow_write_u32_le(&g_vih_buf[52], width);
    dshow_write_u32_le(&g_vih_buf[56], height);
    dshow_write_u16_le(&g_vih_buf[60], 1U); /* biPlanes */
    dshow_write_u16_le(&g_vih_buf[62], bpp);
    dshow_write_u32_le(&g_vih_buf[64], compression);
    dshow_write_u32_le(&g_vih_buf[68], img_size);

    return DSHOW_VIH_MIN_SIZE;
}

WASM_EXPORT uint32_t dshow_vih_validate(uint32_t buf_len) {
    uint32_t bi_size;
    int32_t bi_width;
    int32_t bi_height;
    uint32_t bi_planes;
    uint32_t bi_bit_count;
    int32_t src_l, src_t, src_r, src_b;
    int32_t dst_l, dst_t, dst_r, dst_b;

    if (buf_len < DSHOW_VIH_MIN_SIZE || buf_len > DSHOW_VIH_BUF_SIZE) {
        return DSHOW_VIH_ERR_TOO_SMALL;
    }

    bi_size = dshow_read_u32_le(&g_vih_buf[48]);
    if (bi_size < DSHOW_BIH_SIZE || bi_size > (buf_len - DSHOW_VIH_HEADER_SIZE)) {
        return DSHOW_VIH_ERR_BAD_BISIZE;
    }

    bi_width = dshow_as_i32(dshow_read_u32_le(&g_vih_buf[52]));
    bi_height = dshow_as_i32(dshow_read_u32_le(&g_vih_buf[56]));
    if (bi_width <= 0 || bi_height == 0) {
        return DSHOW_VIH_ERR_BAD_DIMS;
    }

    bi_planes = dshow_read_u16_le(&g_vih_buf[60]);
    if (bi_planes != 1U) {
        return DSHOW_VIH_ERR_BAD_PLANES;
    }

    bi_bit_count = dshow_read_u16_le(&g_vih_buf[62]);
    if (bi_bit_count == 0U || bi_bit_count > 64U) {
        return DSHOW_VIH_ERR_BAD_BITCOUNT;
    }

    src_l = dshow_as_i32(dshow_read_u32_le(&g_vih_buf[0]));
    src_t = dshow_as_i32(dshow_read_u32_le(&g_vih_buf[4]));
    src_r = dshow_as_i32(dshow_read_u32_le(&g_vih_buf[8]));
    src_b = dshow_as_i32(dshow_read_u32_le(&g_vih_buf[12]));
    if (src_r < src_l || src_b < src_t) {
        return DSHOW_VIH_ERR_BAD_RECT;
    }

    dst_l = dshow_as_i32(dshow_read_u32_le(&g_vih_buf[16]));
    dst_t = dshow_as_i32(dshow_read_u32_le(&g_vih_buf[20]));
    dst_r = dshow_as_i32(dshow_read_u32_le(&g_vih_buf[24]));
    dst_b = dshow_as_i32(dshow_read_u32_le(&g_vih_buf[28]));
    if (dst_r < dst_l || dst_b < dst_t) {
        return DSHOW_VIH_ERR_BAD_RECT;
    }

    return DSHOW_OK;
}

/*
 * field_id:
 *   0=width, 1=abs_height, 2=raw_height, 3=bit_count, 4=compression,
 *   5=size_image, 6=bit_rate, 7=bit_err_rate, 8=avg_time_lo, 9=avg_time_hi,
 *   10=bi_size, 11=bi_planes, 12=src_right, 13=src_bottom,
 *   14=dst_right, 15=dst_bottom.
 */
WASM_EXPORT uint32_t dshow_vih_get_field(uint32_t field_id) {
    switch (field_id) {
        case 0U:  return dshow_read_u32_le(&g_vih_buf[52]);
        case 1U:  return dshow_abs_i32(dshow_read_u32_le(&g_vih_buf[56]));
        case 2U:  return dshow_read_u32_le(&g_vih_buf[56]);
        case 3U:  return dshow_read_u16_le(&g_vih_buf[62]);
        case 4U:  return dshow_read_u32_le(&g_vih_buf[64]);
        case 5U:  return dshow_read_u32_le(&g_vih_buf[68]);
        case 6U:  return dshow_read_u32_le(&g_vih_buf[32]);
        case 7U:  return dshow_read_u32_le(&g_vih_buf[36]);
        case 8U:  return dshow_read_u32_le(&g_vih_buf[40]);
        case 9U:  return dshow_read_u32_le(&g_vih_buf[44]);
        case 10U: return dshow_read_u32_le(&g_vih_buf[48]);
        case 11U: return dshow_read_u16_le(&g_vih_buf[60]);
        case 12U: return dshow_read_u32_le(&g_vih_buf[8]);
        case 13U: return dshow_read_u32_le(&g_vih_buf[12]);
        case 14U: return dshow_read_u32_le(&g_vih_buf[24]);
        case 15U: return dshow_read_u32_le(&g_vih_buf[28]);
        default:  return 0U;
    }
}

/*
 * Return frame rate in milli-FPS (e.g., 30000 for 30.000 fps).
 * Computes round(10_000_000_000 / AvgTimePerFrame).
 */
WASM_EXPORT uint32_t dshow_vih_calc_fps_milli(
    uint32_t avg_time_lo,
    uint32_t avg_time_hi
) {
    uint32_t num_lo, num_hi;
    uint32_t q_lo, q_hi;
    uint32_t half_lo, half_hi;
    uint32_t rem;

    if (avg_time_hi != 0U || avg_time_lo == 0U) {
        return 0U;
    }

    dshow_mul32_to_64(DSHOW_UNITS_PER_SEC, DSHOW_MILLISECONDS, &num_lo, &num_hi);
    rem = dshow_divmod64_by_32(num_lo, num_hi, avg_time_lo, &q_lo, &q_hi);
    half_lo = avg_time_lo >> 1U;
    half_hi = 0U;
    (void)half_hi;
    if (rem >= half_lo && (avg_time_lo > 1U)) {
        q_lo += 1U;
        if (q_lo == 0U) {
            q_hi += 1U;
        }
    }
    return (q_hi == 0U) ? q_lo : 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t dshow_vih_avg_time_from_fps_milli(uint32_t fps_milli) {
    uint32_t num_lo, num_hi;
    uint32_t q_lo, q_hi;
    uint32_t rem;

    if (fps_milli == 0U) {
        g_out_lo = 0U;
        g_out_hi = 0U;
        return 0U;
    }

    dshow_mul32_to_64(DSHOW_UNITS_PER_SEC, DSHOW_MILLISECONDS, &num_lo, &num_hi);
    rem = dshow_divmod64_by_32(num_lo, num_hi, fps_milli, &q_lo, &q_hi);
    if (rem >= (fps_milli >> 1U) && fps_milli > 1U) {
        q_lo += 1U;
        if (q_lo == 0U) {
            q_hi += 1U;
        }
    }
    g_out_lo = q_lo;
    g_out_hi = q_hi;
    return q_lo;
}

/* ---- GUID & AM_MEDIA_TYPE matching helpers (uuids.h, mtype.cpp) ---- */

static void dshow_write_guid_parts(
    uint8_t *dst,
    uint32_t d1,
    uint32_t d2,
    uint32_t d3,
    uint8_t b0, uint8_t b1, uint8_t b2, uint8_t b3,
    uint8_t b4, uint8_t b5, uint8_t b6, uint8_t b7
) {
    dshow_write_u32_le(&dst[0], d1);
    dshow_write_u16_le(&dst[4], d2);
    dshow_write_u16_le(&dst[6], d3);
    dst[8] = b0;
    dst[9] = b1;
    dst[10] = b2;
    dst[11] = b3;
    dst[12] = b4;
    dst[13] = b5;
    dst[14] = b6;
    dst[15] = b7;
}

static void dshow_write_major_guid(uint8_t *dst, uint32_t major_id) {
    switch (major_id) {
        case DSHOW_MEDIATYPE_VIDEO:
            /* 73646976-0000-0010-8000-00AA00389B71 */
            dshow_write_guid_parts(dst, 0x73646976U, 0x0000U, 0x0010U,
                0x80U, 0x00U, 0x00U, 0xAAU, 0x00U, 0x38U, 0x9BU, 0x71U);
            break;
        case DSHOW_MEDIATYPE_AUDIO:
            /* 73647561-0000-0010-8000-00AA00389B71 */
            dshow_write_guid_parts(dst, 0x73647561U, 0x0000U, 0x0010U,
                0x80U, 0x00U, 0x00U, 0xAAU, 0x00U, 0x38U, 0x9BU, 0x71U);
            break;
        default:
            dshow_zero_bytes(dst, DSHOW_GUID_SIZE);
            break;
    }
}

static void dshow_write_subtype_guid(uint8_t *dst, uint32_t subtype_id) {
    uint32_t d1;
    switch (subtype_id) {
        case DSHOW_SUBTYPE_RGB24:  d1 = 0xE436EB7DU; break;
        case DSHOW_SUBTYPE_RGB32:  d1 = 0xE436EB7EU; break;
        case DSHOW_SUBTYPE_RGB565: d1 = 0xE436EB7BU; break;
        case DSHOW_SUBTYPE_RGB555: d1 = 0xE436EB7CU; break;
        case DSHOW_SUBTYPE_YUY2:   d1 = 0x32595559U; break; /* uuids.h */
        case DSHOW_SUBTYPE_UYVY:   d1 = 0x59565955U; break; /* uuids.h */
        case DSHOW_SUBTYPE_YV12:   d1 = 0x32315659U; break; /* uuids.h */
        case DSHOW_SUBTYPE_NV12:   d1 = 0x3231564EU; break;
        case DSHOW_SUBTYPE_I420:   d1 = 0x30323449U; break; /* wmsdkidl.h */
        case DSHOW_SUBTYPE_PCM:    d1 = 0x00000001U; break;
        default:
            dshow_zero_bytes(dst, DSHOW_GUID_SIZE);
            return;
    }
    if (subtype_id >= DSHOW_SUBTYPE_RGB24 && subtype_id <= DSHOW_SUBTYPE_RGB555) {
        /* e436eb7x-524f-11ce-9f53-0020af0ba770 */
        dshow_write_guid_parts(dst, d1, 0x524FU, 0x11CEU,
            0x9FU, 0x53U, 0x00U, 0x20U, 0xAFU, 0x0BU, 0xA7U, 0x70U);
    } else {
        /* xxxxxxxx-0000-0010-8000-00AA00389B71 */
        dshow_write_guid_parts(dst, d1, 0x0000U, 0x0010U,
            0x80U, 0x00U, 0x00U, 0xAAU, 0x00U, 0x38U, 0x9BU, 0x71U);
    }
}

static void dshow_write_format_guid(uint8_t *dst, uint32_t format_id) {
    switch (format_id) {
        case DSHOW_FORMAT_VIDEOINFO:
            /* 05589f80-c356-11ce-bf01-00aa0055595a */
            dshow_write_guid_parts(dst, 0x05589F80U, 0xC356U, 0x11CEU,
                0xBFU, 0x01U, 0x00U, 0xAAU, 0x00U, 0x55U, 0x59U, 0x5AU);
            break;
        case DSHOW_FORMAT_WAVEFORMATEX:
            /* 05589f81-c356-11ce-bf01-00aa0055595a */
            dshow_write_guid_parts(dst, 0x05589F81U, 0xC356U, 0x11CEU,
                0xBFU, 0x01U, 0x00U, 0xAAU, 0x00U, 0x55U, 0x59U, 0x5AU);
            break;
        default:
            dshow_zero_bytes(dst, DSHOW_GUID_SIZE);
            break;
    }
}

static uint32_t dshow_guid_eq_internal(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    for (i = 0U; i < DSHOW_GUID_SIZE; i++) {
        if (a[i] != b[i]) {
            return 0U;
        }
    }
    return 1U;
}

static uint32_t dshow_guid_null_internal(const uint8_t *g) {
    uint32_t i;
    for (i = 0U; i < DSHOW_GUID_SIZE; i++) {
        if (g[i] != 0U) {
            return 0U;
        }
    }
    return 1U;
}

WASM_EXPORT uint32_t dshow_guid_equal(uint32_t ptr_a, uint32_t ptr_b) {
    if (ptr_a == 0U || ptr_b == 0U) {
        return 0U;
    }
    return dshow_guid_eq_internal(
        (const uint8_t *)(uintptr_t)ptr_a,
        (const uint8_t *)(uintptr_t)ptr_b
    );
}

WASM_EXPORT uint32_t dshow_guid_is_null(uint32_t ptr) {
    if (ptr == 0U) {
        return 1U;
    }
    return dshow_guid_null_internal((const uint8_t *)(uintptr_t)ptr);
}

static uint8_t *dshow_select_mt(uint32_t which) {
    return (which == 0U) ? g_mt_buf_a : g_mt_buf_b;
}

WASM_EXPORT uint32_t dshow_mt_init(
    uint32_t which,
    uint32_t major_id,
    uint32_t subtype_id,
    uint32_t fixed_size,
    uint32_t temporal_comp,
    uint32_t sample_size,
    uint32_t format_id,
    uint32_t cb_format
) {
    uint8_t *mt = dshow_select_mt(which);
    dshow_zero_bytes(mt, DSHOW_MT_SIZE);
    dshow_write_major_guid(&mt[DSHOW_MT_OFF_MAJOR], major_id);
    dshow_write_subtype_guid(&mt[DSHOW_MT_OFF_SUBTYPE], subtype_id);
    dshow_write_u32_le(&mt[DSHOW_MT_OFF_FIXED], fixed_size ? 1U : 0U);
    dshow_write_u32_le(&mt[DSHOW_MT_OFF_TEMPORAL], temporal_comp ? 1U : 0U);
    dshow_write_u32_le(&mt[DSHOW_MT_OFF_SAMPLE_SIZE], sample_size);
    dshow_write_format_guid(&mt[DSHOW_MT_OFF_FORMATTYPE], format_id);
    dshow_write_u32_le(&mt[DSHOW_MT_OFF_CBFORMAT], cb_format);
    return (uint32_t)(uintptr_t)mt;
}

/*
 * Check AM_MEDIA_TYPE compatibility between mt_buf_a (candidate) and
 * mt_buf_b (target/partial).
 * When partial_mode != 0, mirrors CMediaType::MatchesPartial() from mtype.cpp:
 * GUID_NULL fields in mt_buf_b act as wildcards.
 */
WASM_EXPORT uint32_t dshow_mt_compatible(uint32_t partial_mode) {
    const uint8_t *a = g_mt_buf_a;
    const uint8_t *b = g_mt_buf_b;

    if (partial_mode != 0U) {
        if (!dshow_guid_null_internal(&b[DSHOW_MT_OFF_MAJOR])
            && !dshow_guid_eq_internal(&a[DSHOW_MT_OFF_MAJOR], &b[DSHOW_MT_OFF_MAJOR])) {
            return 0U;
        }
        if (!dshow_guid_null_internal(&b[DSHOW_MT_OFF_SUBTYPE])
            && !dshow_guid_eq_internal(&a[DSHOW_MT_OFF_SUBTYPE], &b[DSHOW_MT_OFF_SUBTYPE])) {
            return 0U;
        }
        if (!dshow_guid_null_internal(&b[DSHOW_MT_OFF_FORMATTYPE])) {
            if (!dshow_guid_eq_internal(&a[DSHOW_MT_OFF_FORMATTYPE], &b[DSHOW_MT_OFF_FORMATTYPE])) {
                return 0U;
            }
            if (dshow_read_u32_le(&a[DSHOW_MT_OFF_CBFORMAT])
                != dshow_read_u32_le(&b[DSHOW_MT_OFF_CBFORMAT])) {
                return 0U;
            }
        }
        return 1U;
    }

    if (!dshow_guid_eq_internal(&a[DSHOW_MT_OFF_MAJOR], &b[DSHOW_MT_OFF_MAJOR])) {
        return 0U;
    }
    if (!dshow_guid_eq_internal(&a[DSHOW_MT_OFF_SUBTYPE], &b[DSHOW_MT_OFF_SUBTYPE])) {
        return 0U;
    }
    if (!dshow_guid_eq_internal(&a[DSHOW_MT_OFF_FORMATTYPE], &b[DSHOW_MT_OFF_FORMATTYPE])) {
        return 0U;
    }
    if (dshow_read_u32_le(&a[DSHOW_MT_OFF_FIXED]) != dshow_read_u32_le(&b[DSHOW_MT_OFF_FIXED])) {
        return 0U;
    }
    if (dshow_read_u32_le(&a[DSHOW_MT_OFF_TEMPORAL]) != dshow_read_u32_le(&b[DSHOW_MT_OFF_TEMPORAL])) {
        return 0U;
    }
    if (dshow_read_u32_le(&a[DSHOW_MT_OFF_SAMPLE_SIZE]) != dshow_read_u32_le(&b[DSHOW_MT_OFF_SAMPLE_SIZE])) {
        return 0U;
    }
    if (dshow_read_u32_le(&a[DSHOW_MT_OFF_CBFORMAT]) != dshow_read_u32_le(&b[DSHOW_MT_OFF_CBFORMAT])) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t dshow_mt_validate(uint32_t which) {
    const uint8_t *mt = dshow_select_mt(which);
    uint8_t fmt_vih[DSHOW_GUID_SIZE];
    uint8_t fmt_wfx[DSHOW_GUID_SIZE];
    uint32_t fixed = dshow_read_u32_le(&mt[DSHOW_MT_OFF_FIXED]);
    uint32_t sample_size = dshow_read_u32_le(&mt[DSHOW_MT_OFF_SAMPLE_SIZE]);
    uint32_t cb_format = dshow_read_u32_le(&mt[DSHOW_MT_OFF_CBFORMAT]);

    if (dshow_guid_null_internal(&mt[DSHOW_MT_OFF_MAJOR])) {
        return DSHOW_MT_ERR_NULL_MAJOR;
    }
    if (fixed != 0U && sample_size == 0U) {
        return DSHOW_MT_ERR_BAD_FIXED_SIZE;
    }
    dshow_write_format_guid(fmt_vih, DSHOW_FORMAT_VIDEOINFO);
    if (dshow_guid_eq_internal(&mt[DSHOW_MT_OFF_FORMATTYPE], fmt_vih)
        && cb_format < DSHOW_VIH_MIN_SIZE) {
        return DSHOW_MT_ERR_BAD_FORMAT_CB;
    }
    dshow_write_format_guid(fmt_wfx, DSHOW_FORMAT_WAVEFORMATEX);
    if (dshow_guid_eq_internal(&mt[DSHOW_MT_OFF_FORMATTYPE], fmt_wfx)
        && cb_format < 18U) {
        return DSHOW_MT_ERR_BAD_FORMAT_CB;
    }
    return DSHOW_OK;
}

WASM_EXPORT uint32_t dshow_mt_get_field(uint32_t which, uint32_t field_id) {
    const uint8_t *mt = dshow_select_mt(which);
    switch (field_id) {
        case 0U: return dshow_read_u32_le(&mt[DSHOW_MT_OFF_FIXED]);
        case 1U: return dshow_read_u32_le(&mt[DSHOW_MT_OFF_TEMPORAL]);
        case 2U: return dshow_read_u32_le(&mt[DSHOW_MT_OFF_SAMPLE_SIZE]);
        case 3U: return dshow_read_u32_le(&mt[DSHOW_MT_OFF_CBFORMAT]);
        default: return 0U;
    }
}

/* ---- Media sample flags validator (axcore.idl) ---- */

WASM_EXPORT uint32_t dshow_sample_validate(
    uint32_t flags,
    uint32_t start_lo,
    uint32_t start_hi,
    uint32_t stop_lo,
    uint32_t stop_hi,
    uint32_t data_len
) {
    uint32_t time_valid = (flags & AM_SAMPLE_TIMEVALID) != 0U;
    uint32_t stop_valid = (flags & AM_SAMPLE_STOPVALID) != 0U;
    uint32_t time_disc = (flags & AM_SAMPLE_TIMEDISCONTINUITY) != 0U;
    uint32_t eos = (flags & AM_SAMPLE_ENDOFSTREAM) != 0U;
    uint32_t type_chg = (flags & AM_SAMPLE_TYPECHANGED) != 0U;

    if ((flags & ~AM_SAMPLE_KNOWN_MASK) != 0U) {
        return DSHOW_SAMPLE_ERR_UNKNOWN_FLAG;
    }
    if (stop_valid && !time_valid) {
        return DSHOW_SAMPLE_ERR_STOP_NO_START;
    }
    if (time_valid && stop_valid) {
        if (dshow_rt_cmp(stop_lo, stop_hi, start_lo, start_hi) == 0xFFFFFFFFU) {
            return DSHOW_SAMPLE_ERR_STOP_BEFORE_START;
        }
    }
    if (data_len == 0U && !time_disc && !eos && !type_chg) {
        return DSHOW_SAMPLE_ERR_EMPTY_SAMPLE;
    }
    return DSHOW_OK;
}

WASM_EXPORT uint32_t dshow_sample_is_sync_point(uint32_t flags) {
    return ((flags & AM_SAMPLE_SPLICEPOINT) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t dshow_sample_is_preroll(uint32_t flags) {
    return ((flags & AM_SAMPLE_PREROLL) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t dshow_sample_has_discontinuity(uint32_t flags) {
    return ((flags & (AM_SAMPLE_DATADISCONTINUITY | AM_SAMPLE_TIMEDISCONTINUITY)) != 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t dshow_sample_should_render(uint32_t flags, uint32_t data_len) {
    if ((flags & AM_SAMPLE_PREROLL) != 0U) {
        return 0U;
    }
    if (data_len == 0U) {
        return 0U;
    }
    return 1U;
}

/* ---- WAVEFORMATEX PCM helpers ---- */

WASM_EXPORT uint32_t dshow_wfx_calc_block_align(uint32_t channels, uint32_t bits_per_sample) {
    if (channels == 0U || (bits_per_sample & 7U) != 0U || bits_per_sample == 0U) {
        return 0U;
    }
    return channels * (bits_per_sample >> 3U);
}

WASM_EXPORT uint32_t dshow_wfx_calc_avg_bytes(uint32_t samples_per_sec, uint32_t block_align) {
    uint32_t lo, hi;
    dshow_mul32_to_64(samples_per_sec, block_align, &lo, &hi);
    return (hi == 0U) ? lo : 0U;
}

WASM_EXPORT uint32_t dshow_wfx_validate(
    uint32_t format_tag,
    uint32_t channels,
    uint32_t samples_per_sec,
    uint32_t avg_bytes_per_sec,
    uint32_t block_align,
    uint32_t bits_per_sample
) {
    uint32_t exp_align;
    uint32_t exp_avg;

    if (format_tag != WAVE_FORMAT_PCM) {
        return DSHOW_WFX_ERR_UNSUPPORTED_TAG;
    }
    if (channels == 0U || channels > 32U) {
        return DSHOW_WFX_ERR_BAD_CHANNELS;
    }
    if (samples_per_sec == 0U || samples_per_sec > 384000U) {
        return DSHOW_WFX_ERR_BAD_RATE;
    }
    if (bits_per_sample != 8U && bits_per_sample != 16U
        && bits_per_sample != 24U && bits_per_sample != 32U) {
        return DSHOW_WFX_ERR_BAD_BPS;
    }
    exp_align = dshow_wfx_calc_block_align(channels, bits_per_sample);
    if (block_align != exp_align) {
        return DSHOW_WFX_ERR_BAD_BLOCK_ALIGN;
    }
    exp_avg = dshow_wfx_calc_avg_bytes(samples_per_sec, exp_align);
    if (avg_bytes_per_sec != exp_avg) {
        return DSHOW_WFX_ERR_BAD_AVG_BYTES;
    }
    return DSHOW_OK;
}
