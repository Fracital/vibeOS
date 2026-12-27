/*
 * NT 5.1 (Windows XP) mspaint.exe core image algorithms ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/accesory/mspaint/:
 *   - skew.cpp:     invtan[90], CalcOffset, CmdSkewBrush geometry and shear
 *   - rotate.cpp:   CmdRot90 24-bit row-to-column pixel rotation
 *   - interlac.cpp: Adam7 pass tables, iADAM7CalculateNumberOfScanLines,
 *                   iFindPass, iFindImageLine, ADAM7AddRowToDIB,
 *                   ADAM7AddRowToImageBuffer
 *   - imaging.cpp:  FindDibOffBits (CORE, INFO, V4, V5, BI_BITFIELDS, ICM)
 *   - pcximage.cpp: ReadPCX header validation, DIB stride, RLE 0xC0 decoder
 *   - t_curve.cpp:  CCurveTool anchor ordering and bounding rect adjustment
 *
 * No UI stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- image.h / interlac.h definitions ---- */

#define ADAM7_BLOCK_SIZE 8
#define NUM_PASSES 7

#define IFLCL_BILEVEL     0
#define IFLCL_GRAY        1
#define IFLCL_PALETTE     2
#define IFLCL_RGB         3
#define IFLCL_RGBPLANAR   4
#define IFLCL_RGBA        5
#define IFLCL_GRAYA       11

#define BI_RGB       0u
#define BI_BITFIELDS 3u

#define SIZEOF_BITMAPCOREHEADER 12u
#define SIZEOF_BITMAPINFOHEADER 40u
#define SIZEOF_BITMAPV4HEADER   108u
#define SIZEOF_BITMAPV5HEADER   124u

#define PCX_HEADER_SIZE 128u
#define MAX_ANCHOR_POINTS 4

typedef struct {
    int32_t Class;
    int32_t iImageHeight;
    int32_t iImageWidth;
    int32_t cbPixelSize;

    int32_t cScanBlocks;
    int32_t cPassScanLines[NUM_PASSES];
    int32_t cTotalScanLines;
    int32_t iPass;
    int32_t iPassLine;
    int32_t iScanLine;
    int32_t iImageLine;
} ADAM7_STRUCT;

typedef struct {
    int32_t x;
    int32_t y;
} MSPAINT_POINT;

typedef struct {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} MSPAINT_RECT;

typedef struct {
    int32_t iNumAnchorPoints;
    MSPAINT_POINT polyPoints[MAX_ANCHOR_POINTS];
    MSPAINT_RECT boundingRect;
} CURVE_TOOL_STATE;

/* Freestanding memcpy replacement (no libc required). */
static void msp_memcpy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static int16_t read_i16_le(const uint8_t *p) {
    return (int16_t)read_u16_le(p);
}

static int32_t msp_abs(int32_t v) {
    return v < 0 ? -v : v;
}

static int32_t msp_min(int32_t a, int32_t b) {
    return a < b ? a : b;
}

static int32_t msp_max(int32_t a, int32_t b) {
    return a > b ? a : b;
}

/* ---- skew.cpp ---- */

/* Exact 100000 / tan(angle) table for angles 1..89 degrees from skew.cpp. */
static const int32_t g_skew_invtan[90] = {
         -1, 5728996, 2863625, 1908114, 1430067,
    1143005,  951436,  814436,  711537,  631375,
     567128,  514455,  470463,  433148,  401078,
     373205,  348741,  327085,  307768,  290421,
     274748,  260509,  247509,  235585,  224604,
     214451,  205030,  196261,  188073,  180405,
     173205,  166428,  160034,  153987,  148256,
     142815,  137638,  132705,  127994,  123490,
     119175,  115037,  111061,  107237,  103553,
     100000,   96569,   93252,   90040,   86929,
      83910,   80978,   78129,   75355,   72654,
      70021,   67451,   64941,   62487,   60086,
      57735,   55431,   53171,   50953,   48773,
      46631,   44523,   42448,   40403,   38386,
      36397,   34433,   32492,   30573,   28675,
      26795,   24933,   23087,   21256,   19438,
      17633,   15838,   14054,   12279,   10510,
       8749,    6993,    5241,    3492,    1746
};

WASM_EXPORT
int32_t mspaint_skew_calc_offset(int32_t value, int32_t angle) {
    int32_t abs_angle = msp_abs(angle);
    if (abs_angle < 1 || abs_angle > 89) {
        return 0;
    }
    return (int32_t)((((int64_t)value * 1000000) / g_skew_invtan[abs_angle] + 5) / 10);
}

WASM_EXPORT
int32_t mspaint_skew_dimensions(
    int32_t width,
    int32_t height,
    int32_t angle,
    int32_t horz,
    int32_t *out_w,
    int32_t *out_h
) {
    int32_t abs_angle = msp_abs(angle);
    if (width <= 0 || height <= 0 || abs_angle < 1 || abs_angle > 89) {
        return 0;
    }
    if (horz) {
        if (out_w) *out_w = width + mspaint_skew_calc_offset(height, abs_angle);
        if (out_h) *out_h = height;
    } else {
        if (out_w) *out_w = width;
        if (out_h) *out_h = height + mspaint_skew_calc_offset(width, abs_angle);
    }
    return 1;
}

WASM_EXPORT
int32_t mspaint_skew_bgr24(
    const uint8_t *src,
    int32_t src_w,
    int32_t src_h,
    int32_t angle,
    int32_t horz,
    uint32_t bg_bgr,
    uint8_t *dst,
    int32_t dst_w,
    int32_t dst_h
) {
    int32_t x, y, i;
    int32_t abs_angle = msp_abs(angle);
    uint8_t bg_b = (uint8_t)(bg_bgr & 0xFFu);
    uint8_t bg_g = (uint8_t)((bg_bgr >> 8) & 0xFFu);
    uint8_t bg_r = (uint8_t)((bg_bgr >> 16) & 0xFFu);

    if (!src || !dst || src_w <= 0 || src_h <= 0 || dst_w <= 0 || dst_h <= 0) {
        return 0;
    }
    if (abs_angle < 1 || abs_angle > 89) {
        return 0;
    }

    for (i = 0; i < dst_w * dst_h; i++) {
        dst[i * 3 + 0] = bg_b;
        dst[i * 3 + 1] = bg_g;
        dst[i * 3 + 2] = bg_r;
    }

    if (horz) {
        if (angle > 0) {
            for (y = src_h - 1; y >= 0; y--) {
                int32_t mx = mspaint_skew_calc_offset(src_h - y, abs_angle);
                for (x = 0; x < src_w; x++) {
                    int32_t dx = mx + x;
                    if (dx >= 0 && dx < dst_w && y < dst_h) {
                        const uint8_t *sp = &src[(y * src_w + x) * 3];
                        uint8_t *dp = &dst[(y * dst_w + dx) * 3];
                        dp[0] = sp[0];
                        dp[1] = sp[1];
                        dp[2] = sp[2];
                    }
                }
            }
        } else {
            int32_t base_x = dst_w - src_w;
            for (y = src_h - 1; y >= 0; y--) {
                int32_t mx = base_x - mspaint_skew_calc_offset(src_h - y, abs_angle);
                for (x = 0; x < src_w; x++) {
                    int32_t dx = mx + x;
                    if (dx >= 0 && dx < dst_w && y < dst_h) {
                        const uint8_t *sp = &src[(y * src_w + x) * 3];
                        uint8_t *dp = &dst[(y * dst_w + dx) * 3];
                        dp[0] = sp[0];
                        dp[1] = sp[1];
                        dp[2] = sp[2];
                    }
                }
            }
        }
    } else {
        if (angle > 0) {
            for (x = 0; x < src_w; x++) {
                int32_t my = mspaint_skew_calc_offset(src_w - x, abs_angle);
                for (y = 0; y < src_h; y++) {
                    int32_t dy = my + y;
                    if (dy >= 0 && dy < dst_h && x < dst_w) {
                        const uint8_t *sp = &src[(y * src_w + x) * 3];
                        uint8_t *dp = &dst[(dy * dst_w + x) * 3];
                        dp[0] = sp[0];
                        dp[1] = sp[1];
                        dp[2] = sp[2];
                    }
                }
            }
        } else {
            int32_t base_y = dst_h - src_h;
            for (x = 0; x < src_w; x++) {
                int32_t my = base_y - mspaint_skew_calc_offset(src_w - x, abs_angle);
                for (y = 0; y < src_h; y++) {
                    int32_t dy = my + y;
                    if (dy >= 0 && dy < dst_h && x < dst_w) {
                        const uint8_t *sp = &src[(y * src_w + x) * 3];
                        uint8_t *dp = &dst[(dy * dst_w + x) * 3];
                        dp[0] = sp[0];
                        dp[1] = sp[1];
                        dp[2] = sp[2];
                    }
                }
            }
        }
    }

    return 1;
}

/* ---- rotate.cpp ---- */

WASM_EXPORT
int32_t mspaint_rotate90_bgr24(
    const uint8_t *src,
    int32_t src_w,
    int32_t src_h,
    uint8_t *dst
) {
    int32_t row, col;
    int32_t dst_w = src_h;
    int32_t dst_h = src_w;

    if (!src || !dst || src_w <= 0 || src_h <= 0) {
        return 0;
    }

    /* Matches CmdRot90: row r maps to destination column (src_h - 1 - r),
     * pixel index x maps to reversed row order in the column buffer. */
    for (row = 0; row < src_h; row++) {
        int32_t dst_col = dst_w - 1 - row;
        for (col = 0; col < src_w; col++) {
            int32_t dst_row = dst_h - 1 - col;
            const uint8_t *sp = &src[(row * src_w + col) * 3];
            uint8_t *dp = &dst[(dst_row * dst_w + dst_col) * 3];
            dp[0] = sp[0];
            dp[1] = sp[1];
            dp[2] = sp[2];
        }
    }

    return 1;
}

/* ---- interlac.cpp ---- */

static const int16_t kgacPassScanLines[NUM_PASSES]     = { 1, 1, 1, 2, 2, 4, 4 };
static const int16_t kgacPassStartHorzPosn[NUM_PASSES] = { 0, 4, 0, 2, 0, 1, 0 };
static const int16_t kgacPassStartVertPosn[NUM_PASSES] = { 0, 0, 4, 0, 2, 0, 1 };
static const int16_t kgacPassVertIncrements[NUM_PASSES]= { 8, 8, 8, 4, 4, 2, 2 };
static const int16_t kgacPassHorzIncrements[NUM_PASSES]= { 8, 8, 4, 4, 2, 2, 1 };

WASM_EXPORT
int32_t mspaint_adam7_calc_scanlines(ADAM7_STRUCT *ptAdam7) {
    int32_t i;
    int32_t iExtraLines;

    if (!ptAdam7) {
        return 0;
    }
    if (ptAdam7->iImageHeight == 0 || ptAdam7->iImageWidth == 0) {
        return 0;
    }

    if (ptAdam7->iImageHeight < ADAM7_BLOCK_SIZE) {
        switch (ptAdam7->iImageHeight) {
            case 1:
                ptAdam7->cPassScanLines[0] = 1;
                ptAdam7->cPassScanLines[1] = 1;
                ptAdam7->cPassScanLines[2] = 1;
                ptAdam7->cPassScanLines[3] = 1;
                ptAdam7->cPassScanLines[4] = 1;
                ptAdam7->cPassScanLines[5] = 1;
                ptAdam7->cPassScanLines[6] = 0;
                ptAdam7->cTotalScanLines   = 6;
                break;
            case 2:
                ptAdam7->cPassScanLines[0] = 1;
                ptAdam7->cPassScanLines[1] = 1;
                ptAdam7->cPassScanLines[2] = 1;
                ptAdam7->cPassScanLines[3] = 1;
                ptAdam7->cPassScanLines[4] = 1;
                ptAdam7->cPassScanLines[5] = 1;
                ptAdam7->cPassScanLines[6] = 1;
                ptAdam7->cTotalScanLines   = 7;
                break;
            case 3:
                ptAdam7->cPassScanLines[0] = 1;
                ptAdam7->cPassScanLines[1] = 1;
                ptAdam7->cPassScanLines[2] = 1;
                ptAdam7->cPassScanLines[3] = 1;
                ptAdam7->cPassScanLines[4] = 1;
                ptAdam7->cPassScanLines[5] = 2;
                ptAdam7->cPassScanLines[6] = 1;
                ptAdam7->cTotalScanLines   = 8;
                break;
            case 4:
                ptAdam7->cPassScanLines[0] = 1;
                ptAdam7->cPassScanLines[1] = 1;
                ptAdam7->cPassScanLines[2] = 1;
                ptAdam7->cPassScanLines[3] = 1;
                ptAdam7->cPassScanLines[4] = 1;
                ptAdam7->cPassScanLines[5] = 2;
                ptAdam7->cPassScanLines[6] = 2;
                ptAdam7->cTotalScanLines   = 9;
                break;
            case 5:
                ptAdam7->cPassScanLines[0] = 1;
                ptAdam7->cPassScanLines[1] = 1;
                ptAdam7->cPassScanLines[2] = 1;
                ptAdam7->cPassScanLines[3] = 2;
                ptAdam7->cPassScanLines[4] = 1;
                ptAdam7->cPassScanLines[5] = 3;
                ptAdam7->cPassScanLines[6] = 2;
                ptAdam7->cTotalScanLines   = 11;
                break;
            case 6:
                ptAdam7->cPassScanLines[0] = 1;
                ptAdam7->cPassScanLines[1] = 1;
                ptAdam7->cPassScanLines[2] = 1;
                ptAdam7->cPassScanLines[3] = 2;
                ptAdam7->cPassScanLines[4] = 1;
                ptAdam7->cPassScanLines[5] = 3;
                ptAdam7->cPassScanLines[6] = 3;
                ptAdam7->cTotalScanLines   = 12;
                break;
            case 7:
                ptAdam7->cPassScanLines[0] = 1;
                ptAdam7->cPassScanLines[1] = 1;
                ptAdam7->cPassScanLines[2] = 1;
                ptAdam7->cPassScanLines[3] = 2;
                ptAdam7->cPassScanLines[4] = 2;
                ptAdam7->cPassScanLines[5] = 4;
                ptAdam7->cPassScanLines[6] = 3;
                ptAdam7->cTotalScanLines   = 14;
                break;
            default:
                return 0;
        }
        return ptAdam7->cTotalScanLines;
    }

    ptAdam7->cScanBlocks = ptAdam7->iImageHeight / ADAM7_BLOCK_SIZE;
    iExtraLines = ptAdam7->iImageHeight % ADAM7_BLOCK_SIZE;
    ptAdam7->cTotalScanLines = 0;

    for (i = 0; i < NUM_PASSES; i++) {
        ptAdam7->cPassScanLines[i] = ptAdam7->cScanBlocks * kgacPassScanLines[i];
        ptAdam7->cTotalScanLines += ptAdam7->cPassScanLines[i];
    }

    switch (iExtraLines) {
        case 0:
            break;
        case 1:
            ptAdam7->cPassScanLines[0] += 1;
            ptAdam7->cPassScanLines[1] += 1;
            ptAdam7->cPassScanLines[3] += 1;
            ptAdam7->cPassScanLines[5] += 1;
            ptAdam7->cTotalScanLines += 4;
            break;
        case 2:
            ptAdam7->cPassScanLines[0] += 1;
            ptAdam7->cPassScanLines[1] += 1;
            ptAdam7->cPassScanLines[3] += 1;
            ptAdam7->cPassScanLines[5] += 1;
            ptAdam7->cPassScanLines[6] += 1;
            ptAdam7->cTotalScanLines += 5;
            break;
        case 3:
            ptAdam7->cPassScanLines[0] += 1;
            ptAdam7->cPassScanLines[1] += 1;
            ptAdam7->cPassScanLines[3] += 1;
            ptAdam7->cPassScanLines[4] += 1;
            ptAdam7->cPassScanLines[5] += 2;
            ptAdam7->cPassScanLines[6] += 1;
            ptAdam7->cTotalScanLines += 7;
            break;
        case 4:
            ptAdam7->cPassScanLines[0] += 1;
            ptAdam7->cPassScanLines[1] += 1;
            ptAdam7->cPassScanLines[3] += 1;
            ptAdam7->cPassScanLines[4] += 1;
            ptAdam7->cPassScanLines[5] += 2;
            ptAdam7->cPassScanLines[6] += 2;
            ptAdam7->cTotalScanLines += 8;
            break;
        case 5:
            ptAdam7->cPassScanLines[0] += 1;
            ptAdam7->cPassScanLines[1] += 1;
            ptAdam7->cPassScanLines[2] += 1;
            ptAdam7->cPassScanLines[3] += 2;
            ptAdam7->cPassScanLines[4] += 1;
            ptAdam7->cPassScanLines[5] += 3;
            ptAdam7->cPassScanLines[6] += 2;
            ptAdam7->cTotalScanLines += 11;
            break;
        case 6:
            ptAdam7->cPassScanLines[0] += 1;
            ptAdam7->cPassScanLines[1] += 1;
            ptAdam7->cPassScanLines[2] += 1;
            ptAdam7->cPassScanLines[3] += 2;
            ptAdam7->cPassScanLines[4] += 1;
            ptAdam7->cPassScanLines[5] += 3;
            ptAdam7->cPassScanLines[6] += 3;
            ptAdam7->cTotalScanLines += 12;
            break;
        case 7:
            ptAdam7->cPassScanLines[0] += 1;
            ptAdam7->cPassScanLines[1] += 1;
            ptAdam7->cPassScanLines[2] += 1;
            ptAdam7->cPassScanLines[3] += 2;
            ptAdam7->cPassScanLines[4] += 2;
            ptAdam7->cPassScanLines[5] += 4;
            ptAdam7->cPassScanLines[6] += 3;
            ptAdam7->cTotalScanLines += 14;
            break;
        default:
            break;
    }

    return ptAdam7->cTotalScanLines;
}

WASM_EXPORT
int32_t mspaint_adam7_find_pass(ADAM7_STRUCT *ptAdam7) {
    int32_t iSubTotal;

    if (!ptAdam7) {
        return -1;
    }

    ptAdam7->iPass = 0;
    iSubTotal = ptAdam7->cPassScanLines[0];

    while (ptAdam7->iPass < NUM_PASSES) {
        if (ptAdam7->iScanLine < iSubTotal) {
            ptAdam7->iPassLine = ptAdam7->iScanLine -
                                 (iSubTotal - ptAdam7->cPassScanLines[ptAdam7->iPass]);
            return ptAdam7->iPass;
        }
        ptAdam7->iPass += 1;
        if (ptAdam7->iPass < NUM_PASSES) {
            iSubTotal += ptAdam7->cPassScanLines[ptAdam7->iPass];
        }
    }

    return NUM_PASSES - 1;
}

WASM_EXPORT
int32_t mspaint_adam7_find_image_line(ADAM7_STRUCT *ptAdam7) {
    if (!ptAdam7 || ptAdam7->iPass < 0 || ptAdam7->iPass >= NUM_PASSES) {
        return -1;
    }

    if (kgacPassStartHorzPosn[ptAdam7->iPass] >= ptAdam7->iImageWidth) {
        return ptAdam7->iImageHeight + 1;
    }

    ptAdam7->iImageLine = kgacPassStartVertPosn[ptAdam7->iPass] +
                          ptAdam7->iPassLine * kgacPassVertIncrements[ptAdam7->iPass];
    return ptAdam7->iImageLine;
}

WASM_EXPORT
int32_t mspaint_adam7_add_row_to_dib(
    uint8_t **ppbDIBPtrs,
    const uint8_t *pbScanLine,
    ADAM7_STRUCT *ptAdam7
) {
    int32_t iCurrentPass;
    int32_t iImageLine;
    int32_t i;
    const uint8_t *pbScan;
    uint8_t *pbImage;
    uint8_t *pbCurrentImageLine;

    if (!ppbDIBPtrs || !pbScanLine || !ptAdam7) {
        return 1;
    }

    iCurrentPass = mspaint_adam7_find_pass(ptAdam7);
    iImageLine = mspaint_adam7_find_image_line(ptAdam7);

    if (iImageLine < 0 || iImageLine >= ptAdam7->iImageHeight) {
        return 1;
    }

    pbCurrentImageLine = ppbDIBPtrs[iImageLine];
    pbImage = pbCurrentImageLine + (kgacPassStartHorzPosn[iCurrentPass] * ptAdam7->cbPixelSize);
    pbScan = pbScanLine;

    for (i = kgacPassStartHorzPosn[iCurrentPass];
         i < ptAdam7->iImageWidth;
         i += kgacPassHorzIncrements[iCurrentPass]) {
        switch (ptAdam7->Class) {
            case IFLCL_GRAY:
            case IFLCL_GRAYA:
            case IFLCL_PALETTE:
                msp_memcpy(pbImage, pbScan, (uint32_t)ptAdam7->cbPixelSize);
                break;
            case IFLCL_RGBA:
                pbImage[3] = pbScan[3];
                /* fall through */
            case IFLCL_RGB:
                pbImage[0] = pbScan[2];
                pbImage[1] = pbScan[1];
                pbImage[2] = pbScan[0];
                break;
            default:
                return 1;
        }
        pbImage += kgacPassHorzIncrements[iCurrentPass] * ptAdam7->cbPixelSize;
        pbScan += ptAdam7->cbPixelSize;
    }

    return 0;
}

WASM_EXPORT
int32_t mspaint_adam7_add_row_to_buffer(
    uint8_t **ppbImageBuffer,
    const uint8_t *pbScanLine,
    ADAM7_STRUCT *ptAdam7
) {
    int32_t iCurrentPass;
    int32_t iImageLine;
    int32_t i;
    const uint8_t *pbScan;
    uint8_t *pbImage;
    uint8_t *pbCurrentImageLine;

    if (!ppbImageBuffer || !pbScanLine || !ptAdam7) {
        return 1;
    }

    iCurrentPass = mspaint_adam7_find_pass(ptAdam7);
    iImageLine = mspaint_adam7_find_image_line(ptAdam7);

    if (iImageLine < 0 || iImageLine >= ptAdam7->iImageHeight) {
        return 1;
    }

    pbCurrentImageLine = ppbImageBuffer[iImageLine];
    pbImage = pbCurrentImageLine + (kgacPassStartHorzPosn[iCurrentPass] * ptAdam7->cbPixelSize);
    pbScan = pbScanLine;

    for (i = kgacPassStartHorzPosn[iCurrentPass];
         i < ptAdam7->iImageWidth;
         i += kgacPassHorzIncrements[iCurrentPass]) {
        switch (ptAdam7->Class) {
            case IFLCL_GRAY:
            case IFLCL_GRAYA:
            case IFLCL_PALETTE:
                msp_memcpy(pbImage, pbScan, (uint32_t)ptAdam7->cbPixelSize);
                break;
            case IFLCL_RGBA:
                pbImage[3] = pbScan[3];
                /* fall through */
            case IFLCL_RGB:
                pbImage[0] = pbScan[0];
                pbImage[1] = pbScan[1];
                pbImage[2] = pbScan[2];
                break;
            default:
                return 1;
        }
        pbImage += kgacPassHorzIncrements[iCurrentPass] * ptAdam7->cbPixelSize;
        pbScan += ptAdam7->cbPixelSize;
    }

    return 0;
}

/* ---- imaging.cpp ---- */

WASM_EXPORT
uint32_t mspaint_find_dib_offbits(const uint8_t *dib, uint32_t size) {
    uint32_t header_size;
    uint32_t off_bits;

    if (!dib || size < 4u) {
        return 0;
    }

    header_size = read_u32_le(dib);

    if (header_size != SIZEOF_BITMAPCOREHEADER &&
        header_size != SIZEOF_BITMAPINFOHEADER &&
        header_size != SIZEOF_BITMAPV4HEADER &&
        header_size != SIZEOF_BITMAPV5HEADER) {
        return 0;
    }
    if (size < header_size) {
        return 0;
    }

    off_bits = header_size;

    if (header_size == SIZEOF_BITMAPCOREHEADER) {
        uint16_t bc_bit_count = read_u16_le(dib + 10);
        if (bc_bit_count <= 8) {
            off_bits += 3u * (1u << bc_bit_count);
        }
    } else {
        uint16_t bi_bit_count = read_u16_le(dib + 14);
        uint32_t bi_compression = read_u32_le(dib + 16);
        uint32_t bi_clr_used = read_u32_le(dib + 32);

        if (bi_clr_used != 0) {
            off_bits += 4u * bi_clr_used;
        } else if (bi_bit_count <= 8) {
            off_bits += 4u * (1u << bi_bit_count);
        }

        if (header_size == SIZEOF_BITMAPINFOHEADER) {
            if (bi_compression == BI_BITFIELDS) {
                off_bits += 3u * 4u;
            }
        } else if (header_size >= SIZEOF_BITMAPV5HEADER) {
            uint32_t profile_data = read_u32_le(dib + 112);
            uint32_t profile_size = read_u32_le(dib + 116);
            if (profile_data <= off_bits) {
                off_bits += profile_size;
            }
        }
    }

    return off_bits;
}

/* ---- pcximage.cpp ---- */

WASM_EXPORT
int32_t mspaint_dib_stride(int32_t width, int32_t bpp) {
    int32_t bytes_per_line;
    if (width <= 0 || bpp <= 0) {
        return 0;
    }
    bytes_per_line = (width * bpp + 7) / 8;
    if (bytes_per_line % 4) {
        bytes_per_line = 4 * (bytes_per_line / 4 + 1);
    }
    return bytes_per_line;
}

WASM_EXPORT
int32_t mspaint_pcx_validate_header(
    const uint8_t *hdr,
    uint32_t hdr_len,
    int32_t *out_w,
    int32_t *out_h,
    int32_t *out_bpp
) {
    uint8_t manufacturer;
    uint8_t bpp_per_plane;
    uint8_t nplanes;
    int16_t xmin, ymin, xmax, ymax;
    int32_t bpp;

    if (!hdr || hdr_len < PCX_HEADER_SIZE) {
        return 0;
    }

    manufacturer = hdr[0];
    if (manufacturer != 0x0au) {
        return 0;
    }

    bpp_per_plane = hdr[3];
    nplanes = hdr[65];
    bpp = (int32_t)nplanes * (int32_t)bpp_per_plane;

    if (bpp != 1 && bpp != 4 && bpp != 8 && bpp != 24) {
        return 0;
    }

    xmin = read_i16_le(hdr + 4);
    ymin = read_i16_le(hdr + 6);
    xmax = read_i16_le(hdr + 8);
    ymax = read_i16_le(hdr + 10);

    if (xmax < xmin || ymax < ymin) {
        return 0;
    }

    if (out_w) *out_w = (int32_t)(xmax - xmin + 1);
    if (out_h) *out_h = (int32_t)(ymax - ymin + 1);
    if (out_bpp) *out_bpp = bpp;
    return 1;
}

WASM_EXPORT
uint32_t mspaint_pcx_decode_rle(
    const uint8_t *src,
    uint32_t src_len,
    uint8_t *dst,
    uint32_t dst_cap
) {
    uint32_t src_pos = 0;
    uint32_t dst_pos = 0;

    if (!src || !dst) {
        return 0;
    }

    while (src_pos < src_len && dst_pos < dst_cap) {
        uint8_t byte = src[src_pos++];
        if ((byte & 0xc0u) == 0xc0u) {
            uint32_t count = (uint32_t)(byte & 0x3fu);
            if (src_pos < src_len) {
                uint8_t value = src[src_pos++];
                uint32_t i;
                for (i = 0; i < count; i++) {
                    if (dst_pos >= dst_cap) {
                        break;
                    }
                    dst[dst_pos++] = value;
                }
            }
        } else {
            dst[dst_pos++] = byte;
        }
    }

    return dst_pos;
}

/* ---- t_curve.cpp ---- */

WASM_EXPORT
void mspaint_curve_init(CURVE_TOOL_STATE *s) {
    int32_t i;
    if (!s) {
        return;
    }
    s->iNumAnchorPoints = 0;
    for (i = 0; i < MAX_ANCHOR_POINTS; i++) {
        s->polyPoints[i].x = 0;
        s->polyPoints[i].y = 0;
    }
    s->boundingRect.left = 0;
    s->boundingRect.top = 0;
    s->boundingRect.right = 0;
    s->boundingRect.bottom = 0;
}

WASM_EXPORT
void mspaint_curve_adjust_bounding_rect(CURVE_TOOL_STATE *s, int32_t stroke_width) {
    int32_t i;
    if (!s || s->iNumAnchorPoints < 1) {
        return;
    }

    s->boundingRect.left = s->polyPoints[0].x;
    s->boundingRect.top = s->polyPoints[0].y;
    s->boundingRect.right = s->polyPoints[0].x;
    s->boundingRect.bottom = s->polyPoints[0].y;

    for (i = 1; i < s->iNumAnchorPoints; i++) {
        s->boundingRect.left = msp_min(s->polyPoints[i].x, s->boundingRect.left);
        s->boundingRect.top = msp_min(s->polyPoints[i].y, s->boundingRect.top);
        s->boundingRect.right = msp_max(s->polyPoints[i].x, s->boundingRect.right);
        s->boundingRect.bottom = msp_max(s->polyPoints[i].y, s->boundingRect.bottom);
    }

    /* Non-inclusive right/bottom per Windows GDI convention in t_curve.cpp. */
    s->boundingRect.right += 1;
    s->boundingRect.bottom += 1;

    s->boundingRect.left -= stroke_width / 2;
    s->boundingRect.top -= stroke_width / 2;
    s->boundingRect.right += stroke_width - stroke_width / 2;
    s->boundingRect.bottom += stroke_width - stroke_width / 2;
}

WASM_EXPORT
void mspaint_curve_add_point(CURVE_TOOL_STATE *s, int32_t x, int32_t y, int32_t stroke_width) {
    if (!s) {
        return;
    }
    if (s->iNumAnchorPoints == 0) {
        s->polyPoints[0].x = x;
        s->polyPoints[0].y = y;
        s->iNumAnchorPoints = 1;
    } else if (s->iNumAnchorPoints < MAX_ANCHOR_POINTS) {
        s->polyPoints[s->iNumAnchorPoints] = s->polyPoints[s->iNumAnchorPoints - 1];
        s->polyPoints[s->iNumAnchorPoints - 1].x = x;
        s->polyPoints[s->iNumAnchorPoints - 1].y = y;
        s->iNumAnchorPoints += 1;
    }
    mspaint_curve_adjust_bounding_rect(s, stroke_width);
}

WASM_EXPORT
void mspaint_curve_set_current_point(CURVE_TOOL_STATE *s, int32_t x, int32_t y, int32_t stroke_width) {
    if (!s) {
        return;
    }
    if (s->iNumAnchorPoints == 2) {
        s->polyPoints[1].x = x;
        s->polyPoints[1].y = y;
    } else if (s->iNumAnchorPoints > 2) {
        s->polyPoints[s->iNumAnchorPoints - 2].x = x;
        s->polyPoints[s->iNumAnchorPoints - 2].y = y;
    }
    mspaint_curve_adjust_bounding_rect(s, stroke_width);
}
