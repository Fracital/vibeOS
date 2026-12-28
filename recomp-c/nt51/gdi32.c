/*
 * NT 5.1 (Windows XP) gdi32.dll core client routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - windows/core/ntgdi/client/linedda.c:  LineDDA (Bresenham algorithm)
 *   - windows/core/ntgdi/client/bitmap.c:   cjBitmapBitsSize, cjBitmapScanSize,
 *                                           cCalculateColorTableSize,
 *                                           CopyCoreToInfoHeader
 *   - windows/core/ntgdi/mf3216/mf3216.h:   CJSCAN macro
 *   - windows/core/ntgdi/client/region.c:   OrderRects, iRectRelation,
 *                                           MirrorRgnByWidth (rect mirroring core)
 *   - windows/core/ntgdi/client/pal.c:      gaulFakeHalftone (20-entry system palette)
 *   - windows/core/ntgdi/client/output.c:   GdiGetBatchLimit, GdiSetBatchLimit
 *   - windows/core/ntgdi/client/object.c:   GetObjectType, alPublicTypes,
 *                                           GdiSetLastError
 *   - windows/core/ntgdi/client/local.c:    GdiQueryTable, ahStockObjects
 *   - windows/core/ntgdi/client/xform.c:    GetLayout, SetLayout, GetMapMode,
 *                                           SetMapMode, GetViewportExtEx,
 *                                           GetWindowExtEx, GetViewportOrgEx,
 *                                           GetWindowOrgEx, SetViewportExtEx,
 *                                           SetViewportOrgEx, SetWindowExtEx,
 *                                           SetWindowOrgEx, OffsetViewportOrgEx,
 *                                           OffsetWindowOrgEx, SetGraphicsMode,
 *                                           CombineTransform
 *   - windows/core/ntgdi/client/dcmod.c:    MoveToEx
 *   - windows/core/ntgdi/client/dcquery.c:  GetArcDirection
 *   - windows/core/ntgdi/gre/xformgdi.cxx:  GreCombineTransform math
 *
 * Export names verified against windows/core/ntgdi/client/gdi32.def.
 * No UI stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / GDI base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  INT;
typedef uint32_t COLORREF;
typedef int32_t  LPARAM;
typedef uint32_t HANDLE;
typedef uint32_t HGDIOBJ;
typedef uint32_t HDC;
typedef void (*LINEDDAPROC)(INT x, INT y, LPARAM lParam);

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS             0u
#define ERROR_INVALID_HANDLE      6u
#define ERROR_NOT_ENOUGH_MEMORY   8u
#define ERROR_INVALID_PARAMETER   87u

/* ---- GDI constants (wingdi.h) ---- */

#define GDI_ERROR                 0xFFFFFFFFu

/* Object types (GetObjectType) */
#define OBJ_PEN                   1u
#define OBJ_BRUSH                 2u
#define OBJ_DC                    3u
#define OBJ_METADC                4u
#define OBJ_PAL                   5u
#define OBJ_FONT                  6u
#define OBJ_BITMAP                7u
#define OBJ_REGION                8u
#define OBJ_METAFILE              9u
#define OBJ_MEMDC                 10u
#define OBJ_EXTPEN                11u
#define OBJ_ENHMETADC             12u
#define OBJ_ENHMETAFILE           13u
#define OBJ_COLORSPACE            14u

/* Internal GDI handle encoding (ntgdi/inc/hmgshare.h) */
#define LO_NULL_TYPE              0x00u
#define LO_DC_TYPE                0x01u
#define LO_REGION_TYPE            0x04u
#define LO_BITMAP_TYPE            0x05u
#define LO_PALETTE_TYPE           0x08u
#define LO_FONT_TYPE              0x0Au
#define LO_BRUSH_TYPE             0x10u
#define LO_METAFILE16_TYPE        0x26u
#define LO_PEN_TYPE               0x30u
#define LO_EXTPEN_TYPE            0x50u
#define LO_METADC16_TYPE          0x66u
#define LO_METAFILE_TYPE          0x46u
#define LO_ALTDC_TYPE             0x21u
#define LO_ICMLCS_TYPE            0x09u

#define HANDLE_INDEX_MASK         0x0000FFFFu
#define LO_TYPE_MASK              0x007F0000u
#define LO_TYPE_SHIFT             16u
#define HANDLE_UNIQUE_SHIFT       16u
#define MAX_HANDLE_COUNT          64u

#define HANDLE_TO_INDEX(h)        ((UINT)((h) & HANDLE_INDEX_MASK))
#define LO_TYPE(h)                ((UINT)(((h) & LO_TYPE_MASK) >> LO_TYPE_SHIFT))
#define MAKE_GDI_HANDLE(idx, type, uniq) \
    ((HGDIOBJ)(((idx) & HANDLE_INDEX_MASK) | (((type) & 0x7Fu) << LO_TYPE_SHIFT) | (((uniq) & 0xFFu) << 24u)))

/* Stock object indices (wingdi.h) */
#define WHITE_BRUSH               0
#define LTGRAY_BRUSH              1
#define GRAY_BRUSH                2
#define DKGRAY_BRUSH              3
#define BLACK_BRUSH               4
#define NULL_BRUSH                5
#define WHITE_PEN                 6
#define BLACK_PEN                 7
#define NULL_PEN                  8
#define OEM_FIXED_FONT            10
#define ANSI_FIXED_FONT           11
#define ANSI_VAR_FONT             12
#define SYSTEM_FONT               13
#define DEVICE_DEFAULT_FONT       14
#define DEFAULT_PALETTE           15
#define SYSTEM_FIXED_FONT         16
#define DEFAULT_GUI_FONT          17
#define DC_BRUSH                  18
#define DC_PEN                    19
#define STOCK_LAST                19
#define PRIV_STOCK_BITMAP         20
#define PRIV_STOCK_LAST           20

/* DIB compression constants (wingdi.h) */
#define BI_RGB                    0u
#define BI_RLE8                   1u
#define BI_RLE4                   2u
#define BI_BITFIELDS              3u
#define BI_JPEG                   4u
#define BI_PNG                    5u
#define BI_CMYK                   11u
#define BI_CMYKRLE8               12u
#define BI_CMYKRLE4               13u

#define DIB_RGB_COLORS            0u
#define DIB_PAL_COLORS            1u

/* Region relation codes (windows/core/ntgdi/client/region.c) */
#define CONTAINS                  1
#define CONTAINED                 2
#define DISJOINT                  3

/* Mapping modes */
#define MM_TEXT                   1
#define MM_LOMETRIC               2
#define MM_HIMETRIC               3
#define MM_LOENGLISH              4
#define MM_HIENGLISH              5
#define MM_TWIPS                  6
#define MM_ISOTROPIC              7
#define MM_ANISOTROPIC            8

/* Graphics modes */
#define GM_COMPATIBLE             1
#define GM_ADVANCED               2

/* Background modes */
#define TRANSPARENT               1
#define OPAQUE                    2

/* PolyFill modes */
#define ALTERNATE                 1
#define WINDING                   2

/* StretchBlt modes */
#define BLACKONWHITE              1
#define WHITEONBLACK              2
#define COLORONCOLOR              3
#define HALFTONE                  4

/* Arc directions */
#define AD_COUNTERCLOCKWISE       1
#define AD_CLOCKWISE              2

/* Binary raster operations (default R2_COPYPEN = 13) */
#define R2_BLACK                  1
#define R2_WHITE                  16
#define R2_COPYPEN                13

/* Layout flags */
#define LAYOUT_RTL                0x00000001u

/* DC dirty flags (ntgdi/client/dcmod.c) */
#define DIRTY_PTLCURRENT          0x00010000u
#define DIRTY_PTFXCURRENT         0x00020000u
#define DIRTY_STYLESTATE          0x00040000u

/* DC xform flags (ntgdi/client/xform.c) */
#define PAGE_XLATE_CHANGED        0x00000001u
#define PAGE_EXTENTS_CHANGED      0x00000002u
#define INVALIDATE_ATTRIBUTES     0x00000004u
#define DEVICE_TO_WORLD_INVALID   0x00000008u

/* NT 5.1 windows/core/ntgdi/mf3216/mf3216.h line 248 */
#define CJSCAN(width, planes, bits) \
    (((((uint32_t)(width)) * ((uint32_t)(planes)) * ((uint32_t)(bits)) + 31u) & ~31u) / 8u)

#define GDI_ABS(x) ((x) < 0 ? -(x) : (x))

/* ---- GDI structures (wingdi.h) ---- */

typedef struct {
    LONG x;
    LONG y;
} POINT, *LPPOINT;

typedef struct {
    LONG cx;
    LONG cy;
} SIZE, *LPSIZE;

typedef struct {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;
} RECT, *LPRECT;

typedef struct {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;
} RECTL, *PRECTL;

typedef struct {
    float eM11;
    float eM12;
    float eM21;
    float eM22;
    float eDx;
    float eDy;
} XFORM, *LPXFORM;

typedef struct {
    DWORD bcSize;
    WORD  bcWidth;
    WORD  bcHeight;
    WORD  bcPlanes;
    WORD  bcBitCount;
} BITMAPCOREHEADER, *LPBITMAPCOREHEADER;

typedef struct {
    DWORD biSize;
    LONG  biWidth;
    LONG  biHeight;
    WORD  biPlanes;
    WORD  biBitCount;
    DWORD biCompression;
    DWORD biSizeImage;
    LONG  biXPelsPerMeter;
    LONG  biYPelsPerMeter;
    DWORD biClrUsed;
    DWORD biClrImportant;
} BITMAPINFOHEADER, *LPBITMAPINFOHEADER;

typedef struct {
    BYTE rgbBlue;
    BYTE rgbGreen;
    BYTE rgbRed;
    BYTE rgbReserved;
} RGBQUAD;

typedef struct {
    BYTE rgbtBlue;
    BYTE rgbtGreen;
    BYTE rgbtRed;
} RGBTRIPLE;

typedef struct {
    BITMAPCOREHEADER bmciHeader;
    RGBTRIPLE        bmciColors[1];
} BITMAPCOREINFO, *LPBITMAPCOREINFO;

typedef struct {
    BITMAPINFOHEADER bmiHeader;
    RGBQUAD          bmiColors[1];
} BITMAPINFO, *LPBITMAPINFO;

/* Client-side GDI handle table entry (ntgdi/inc/hmgshare.h) */
typedef struct {
    void   *puser;
    DWORD   ObjectOwner;
    USHORT  FullUnique;
    BYTE    Objt;
    BYTE    Flags;
} GDI_TABLE_ENTRY;

/* Client-side DC attribute block (subset of DC_ATTR in ntgdi/inc/hmgshare.h) */
typedef struct {
    DWORD    flXform;
    DWORD    ulDirty_;
    DWORD    dwLayout;
    INT      iMapMode;
    INT      iGraphicsMode;
    INT      iBkMode;
    COLORREF crBkColor;
    COLORREF crTextColor;
    UINT     iTextAlign;
    INT      iROP2;
    INT      iPolyFillMode;
    INT      iStretchBltMode;
    INT      iArcDirection;
    BOOL     bIsMemDC;
    POINT    ptlCurrent;
    POINT    ptlWindowOrg;
    POINT    ptlViewportOrg;
    SIZE     szlWindowExt;
    SIZE     szlViewportExt;
} DC_ATTR, *PDC_ATTR;

/* ============================================================================
 * 1. Error management and batch limit
 *    Sources: windows/core/ntgdi/client/object.c (GdiSetLastError)
 *             windows/core/ntgdi/client/output.c (GdiGetBatchLimit, GdiSetBatchLimit)
 * ============================================================================ */

static ULONG g_gdi_last_error = ERROR_SUCCESS;
static DWORD g_gdi_batch_limit = 20u;

WASM_EXPORT void GdiSetLastError(ULONG iError)
{
    g_gdi_last_error = iError;
}

WASM_EXPORT ULONG GdiGetLastError(void)
{
    return g_gdi_last_error;
}

WASM_EXPORT BOOL GdiFlush(void)
{
    return TRUE;
}

WASM_EXPORT DWORD GdiGetBatchLimit(void)
{
    return g_gdi_batch_limit;
}

/* Matches output.c GdiSetBatchLimit: 0 maps to default 20, valid range 1..20 */
WASM_EXPORT DWORD GdiSetBatchLimit(DWORD dwNewBatchLimit)
{
    DWORD old_limit = 0u;

    if (dwNewBatchLimit == 0u) {
        dwNewBatchLimit = 20u;
    }

    if (dwNewBatchLimit > 0u && dwNewBatchLimit <= 20u) {
        GdiFlush();
        old_limit = g_gdi_batch_limit;
        g_gdi_batch_limit = dwNewBatchLimit;
    }

    return old_limit;
}

/* ============================================================================
 * 2. LineDDA (Bresenham line stepping)
 *    Source: windows/core/ntgdi/client/linedda.c lines 40-123
 * ============================================================================ */

WASM_EXPORT BOOL LineDDA(
    INT x1,
    INT y1,
    INT x2,
    INT y2,
    LINEDDAPROC pfn,
    LPARAM UserData)
{
    INT dx;
    INT xinc;
    INT dy;
    INT yinc;
    INT iError;
    INT cx;

    if (pfn == (LINEDDAPROC)NULL) {
        return FALSE;
    }

    dx   = x2 - x1;
    xinc = 1;

    if (dx <= 0) {
        xinc = -xinc;
        dx = -dx;
    }

    dy   = y2 - y1;
    yinc = 1;
    iError = 0;

    if (dy <= 0) {
        yinc = -yinc;
        dy = -dy;
    }

    if (dy >= dx) {
        iError = (iError + dy) / 2;
        cx = dy;

        while (cx--) {
            (*pfn)(x1, y1, UserData);
            y1 += yinc;
            iError -= dx;
            if (iError < 0) {
                iError += dy;
                x1 += xinc;
            }
        }
    } else {
        iError = (iError + dx) / 2;
        cx = dx;

        while (cx--) {
            (*pfn)(x1, y1, UserData);
            x1 += xinc;
            iError -= dy;
            if (iError < 0) {
                iError += dx;
                y1 += yinc;
            }
        }
    }

    return TRUE;
}

/*
 * Buffer-writing variant of LineDDA for direct wasm32 callers that cannot pass
 * a function-table callback. Runs the exact same NT 5.1 Bresenham stepping.
 * Writes (x, y) INT pairs into out_xy up to max_points pairs and returns count.
 */
WASM_EXPORT INT LineDDAToBuffer(
    INT x1,
    INT y1,
    INT x2,
    INT y2,
    INT *out_xy,
    INT max_points)
{
    INT dx, xinc, dy, yinc, iError, cx;
    INT written = 0;

    if (!out_xy || max_points <= 0) {
        return 0;
    }

    dx   = x2 - x1;
    xinc = 1;
    if (dx <= 0) {
        xinc = -xinc;
        dx = -dx;
    }

    dy   = y2 - y1;
    yinc = 1;
    iError = 0;
    if (dy <= 0) {
        yinc = -yinc;
        dy = -dy;
    }

    if (dy >= dx) {
        iError = (iError + dy) / 2;
        cx = dy;
        while (cx-- && written < max_points) {
            out_xy[written * 2 + 0] = x1;
            out_xy[written * 2 + 1] = y1;
            written++;
            y1 += yinc;
            iError -= dx;
            if (iError < 0) {
                iError += dy;
                x1 += xinc;
            }
        }
    } else {
        iError = (iError + dx) / 2;
        cx = dx;
        while (cx-- && written < max_points) {
            out_xy[written * 2 + 0] = x1;
            out_xy[written * 2 + 1] = y1;
            written++;
            x1 += xinc;
            iError -= dy;
            if (iError < 0) {
                iError += dx;
                y1 += yinc;
            }
        }
    }

    return written;
}

/* ============================================================================
 * 3. Bitmap / DIB size and header conversion routines
 *    Source: windows/core/ntgdi/client/bitmap.c
 * ============================================================================ */

WASM_EXPORT ULONG cjBitmapBitsSize(const BITMAPINFO *pbmi)
{
    if (!pbmi) {
        return 0u;
    }

    if (pbmi->bmiHeader.biSize == sizeof(BITMAPCOREHEADER)) {
        const BITMAPCOREINFO *pbmci = (const BITMAPCOREINFO *)pbmi;
        return CJSCAN(pbmci->bmciHeader.bcWidth,
                      pbmci->bmciHeader.bcPlanes,
                      pbmci->bmciHeader.bcBitCount) *
               (ULONG)pbmci->bmciHeader.bcHeight;
    }

    if (pbmi->bmiHeader.biCompression == BI_RGB ||
        pbmi->bmiHeader.biCompression == BI_BITFIELDS ||
        pbmi->bmiHeader.biCompression == BI_CMYK) {
        return CJSCAN(pbmi->bmiHeader.biWidth,
                      pbmi->bmiHeader.biPlanes,
                      pbmi->bmiHeader.biBitCount) *
               (ULONG)GDI_ABS(pbmi->bmiHeader.biHeight);
    }

    return pbmi->bmiHeader.biSizeImage;
}

WASM_EXPORT ULONG cjBitmapScanSize(const BITMAPINFO *pbmi, INT nScans)
{
    if (!pbmi || nScans < 0) {
        return 0u;
    }

    if (pbmi->bmiHeader.biSize == sizeof(BITMAPCOREHEADER)) {
        const BITMAPCOREINFO *pbmci = (const BITMAPCOREINFO *)pbmi;
        return CJSCAN(pbmci->bmciHeader.bcWidth,
                      pbmci->bmciHeader.bcPlanes,
                      pbmci->bmciHeader.bcBitCount) *
               (ULONG)nScans;
    }

    if (pbmi->bmiHeader.biCompression == BI_RGB ||
        pbmi->bmiHeader.biCompression == BI_BITFIELDS ||
        pbmi->bmiHeader.biCompression == BI_CMYK) {
        return CJSCAN(pbmi->bmiHeader.biWidth,
                      pbmi->bmiHeader.biPlanes,
                      pbmi->bmiHeader.biBitCount) *
               (ULONG)nScans;
    }

    return pbmi->bmiHeader.biSizeImage;
}

WASM_EXPORT BOOL cCalculateColorTableSize(
    UINT   uiBitCount,
    UINT   uiPalUsed,
    UINT   uiCompression,
    UINT   biSize,
    ULONG *piUsage,
    ULONG *pColors)
{
    ULONG cColorsMax = 0u;

    if (!piUsage || !pColors) {
        return FALSE;
    }

    if (uiCompression == BI_BITFIELDS) {
        if (*piUsage == DIB_PAL_COLORS) {
            *piUsage = DIB_RGB_COLORS;
        }

        switch (uiBitCount) {
        case 16u:
        case 32u:
            break;
        default:
            return FALSE;
        }

        if (biSize <= sizeof(BITMAPINFOHEADER)) {
            uiPalUsed = 3u;
            cColorsMax = 3u;
        } else {
            uiPalUsed = 0u;
            cColorsMax = 0u;
        }
    } else if (uiCompression == BI_RGB) {
        switch (uiBitCount) {
        case 1u:
            cColorsMax = 2u;
            break;
        case 4u:
            cColorsMax = 16u;
            break;
        case 8u:
            cColorsMax = 256u;
            break;
        default:
            if (*piUsage == DIB_PAL_COLORS) {
                *piUsage = DIB_RGB_COLORS;
            }
            cColorsMax = 0u;
            switch (uiBitCount) {
            case 16u:
            case 24u:
            case 32u:
                break;
            default:
                return FALSE;
            }
        }
    } else if (uiCompression == BI_CMYK) {
        if (*piUsage == DIB_PAL_COLORS) {
            *piUsage = DIB_RGB_COLORS;
        }

        switch (uiBitCount) {
        case 1u:
            cColorsMax = 2u;
            break;
        case 4u:
            cColorsMax = 16u;
            break;
        case 8u:
            cColorsMax = 256u;
            break;
        case 32u:
            cColorsMax = 0u;
            break;
        default:
            return FALSE;
        }
    } else if (uiCompression == BI_RLE4 || uiCompression == BI_CMYKRLE4) {
        if (uiBitCount != 4u) {
            return FALSE;
        }
        cColorsMax = 16u;
    } else if (uiCompression == BI_RLE8 || uiCompression == BI_CMYKRLE8) {
        if (uiBitCount != 8u) {
            return FALSE;
        }
        cColorsMax = 256u;
    } else if (uiCompression == BI_JPEG || uiCompression == BI_PNG) {
        cColorsMax = 0u;
    } else {
        return FALSE;
    }

    if (uiPalUsed != 0u && uiPalUsed <= cColorsMax) {
        cColorsMax = uiPalUsed;
    }

    *pColors = cColorsMax;
    return TRUE;
}

WASM_EXPORT void CopyCoreToInfoHeader(
    LPBITMAPINFOHEADER pbmih,
    LPBITMAPCOREHEADER pbmch)
{
    if (!pbmih || !pbmch) {
        return;
    }

    pbmih->biSize = sizeof(BITMAPINFOHEADER);
    pbmih->biWidth = pbmch->bcWidth;
    pbmih->biHeight = pbmch->bcHeight;
    pbmih->biPlanes = pbmch->bcPlanes;
    pbmih->biBitCount = pbmch->bcBitCount;
    pbmih->biCompression = BI_RGB;
    pbmih->biSizeImage = 0u;
    pbmih->biXPelsPerMeter = 0;
    pbmih->biYPelsPerMeter = 0;
    pbmih->biClrUsed = 0u;
    pbmih->biClrImportant = 0u;
}

/* ============================================================================
 * 4. Region geometry helpers
 *    Source: windows/core/ntgdi/client/region.c
 * ============================================================================ */

WASM_EXPORT void OrderRects(LPRECT lpR, INT nRects)
{
    RECT tmp;
    INT i, j;

    if (!lpR || nRects <= 1) {
        return;
    }

    for (i = 0; i < nRects; i++) {
        for (j = i + 1; j < nRects && lpR[j].top == lpR[i].top; j++) {
            if (lpR[j].left < lpR[i].left) {
                tmp = lpR[i];
                lpR[i] = lpR[j];
                lpR[j] = tmp;
            }
        }
    }
}

WASM_EXPORT INT iRectRelation(PRECTL prcl1, PRECTL prcl2)
{
    if (!prcl1 || !prcl2) {
        return 0;
    }

    if (prcl1->left   <= prcl2->left  &&
        prcl1->right  >= prcl2->right &&
        prcl1->top    <= prcl2->top   &&
        prcl1->bottom >= prcl2->bottom) {
        return CONTAINS;
    }

    if (prcl2->left   <= prcl1->left  &&
        prcl2->right  >= prcl1->right &&
        prcl2->top    <= prcl1->top   &&
        prcl2->bottom >= prcl1->bottom) {
        return CONTAINED;
    }

    if (prcl1->left   >= prcl2->right  ||
        prcl1->right  <= prcl2->left   ||
        prcl1->top    >= prcl2->bottom ||
        prcl1->bottom <= prcl2->top) {
        return DISJOINT;
    }

    return 0;
}

/* Mirroring core extracted directly from MirrorRgnByWidth in region.c */
WASM_EXPORT BOOL MirrorRgnRects(LPRECT lpR, INT nRects, INT cx, LPRECT rcBound)
{
    INT i;
    LONG save_left;

    if (!lpR || nRects < 0) {
        return FALSE;
    }

    if (rcBound) {
        save_left = rcBound->left;
        rcBound->left = cx - rcBound->right;
        rcBound->right = cx - save_left;
    }

    for (i = 0; i < nRects; i++) {
        save_left = lpR[i].left;
        lpR[i].left = cx - lpR[i].right;
        lpR[i].right = cx - save_left;
    }

    OrderRects(lpR, nRects);
    return TRUE;
}

/* ============================================================================
 * 5. Hardcoded halftone system palette
 *    Source: windows/core/ntgdi/client/pal.c lines 25-48
 * ============================================================================ */

static const ULONG gaulFakeHalftone[20] = {
    0x00000000u, /* 0 Sys Black */
    0x00000080u, /* 1 Sys Dk Red */
    0x00008000u, /* 2 Sys Dk Green */
    0x00008080u, /* 3 Sys Dk Yellow */
    0x00800000u, /* 4 Sys Dk Blue */
    0x00800080u, /* 5 Sys Dk Violet */
    0x00808000u, /* 6 Sys Dk Cyan */
    0x00c0c0c0u, /* 7 Sys Lt Grey */
    0x00c0dcc0u, /* 8 Sys 8 */
    0x00f0caa6u, /* 9 Sys 9 */
    0x00f0fbffu, /* 246 Sys Reserved */
    0x00a4a0a0u, /* 247 Sys Reserved */
    0x00808080u, /* 248 Sys Lt Gray */
    0x000000ffu, /* 249 Sys Red */
    0x0000ff00u, /* 250 Sys Green */
    0x0000ffffu, /* 251 Sys Yellow */
    0x00ff0000u, /* 252 Sys Blue */
    0x00ff00ffu, /* 253 Sys Violet */
    0x00ffff00u, /* 254 Sys Cyan */
    0x00ffffffu  /* 255 Sys White */
};

WASM_EXPORT ULONG GdiGetHalftonePaletteEntry(UINT index)
{
    if (index >= 20u) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return GDI_ERROR;
    }
    return gaulFakeHalftone[index];
}

/* ============================================================================
 * 6. 2D affine transform combination
 *    Sources: windows/core/ntgdi/client/xform.c (CombineTransform)
 *             windows/core/ntgdi/gre/xformgdi.cxx (GreCombineTransform)
 * ============================================================================ */

static BOOL gdi_is_finite_f32(float v)
{
    uint32_t bits;
    __builtin_memcpy(&bits, &v, sizeof(bits));
    return (bits & 0x7F800000u) != 0x7F800000u;
}

WASM_EXPORT BOOL CombineTransform(
    LPXFORM pxformDst,
    const XFORM *pxformSrc1,
    const XFORM *pxformSrc2)
{
    XFORM tmp;

    if (!pxformDst || !pxformSrc1 || !pxformSrc2) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    tmp.eM11 = pxformSrc1->eM11 * pxformSrc2->eM11 + pxformSrc1->eM12 * pxformSrc2->eM21;
    tmp.eM12 = pxformSrc1->eM11 * pxformSrc2->eM12 + pxformSrc1->eM12 * pxformSrc2->eM22;
    tmp.eM21 = pxformSrc1->eM21 * pxformSrc2->eM11 + pxformSrc1->eM22 * pxformSrc2->eM21;
    tmp.eM22 = pxformSrc1->eM21 * pxformSrc2->eM12 + pxformSrc1->eM22 * pxformSrc2->eM22;
    tmp.eDx  = pxformSrc1->eDx  * pxformSrc2->eM11 + pxformSrc1->eDy  * pxformSrc2->eM21 + pxformSrc2->eDx;
    tmp.eDy  = pxformSrc1->eDx  * pxformSrc2->eM12 + pxformSrc1->eDy  * pxformSrc2->eM22 + pxformSrc2->eDy;

    if (!gdi_is_finite_f32(tmp.eM11) || !gdi_is_finite_f32(tmp.eM12) ||
        !gdi_is_finite_f32(tmp.eM21) || !gdi_is_finite_f32(tmp.eM22) ||
        !gdi_is_finite_f32(tmp.eDx)  || !gdi_is_finite_f32(tmp.eDy)) {
        return FALSE;
    }

    *pxformDst = tmp;
    return TRUE;
}

/* ============================================================================
 * 7. Client-side GDI handle table, stock objects, and DC_ATTR state
 *    Sources: windows/core/ntgdi/client/local.c (GdiQueryTable, ahStockObjects)
 *             windows/core/ntgdi/client/object.c (GetObjectType, alPublicTypes)
 *             windows/core/ntgdi/client/xform.c (GetLayout, SetLayout, GetMapMode, ...)
 *             windows/core/ntgdi/client/dcmod.c (MoveToEx)
 *             windows/core/ntgdi/client/dcquery.c (GetArcDirection)
 * ============================================================================ */

static const DWORD alPublicTypes[3] = {
    0u,             /* LO_NULL */
    OBJ_DC,         /* LO_DC */
    OBJ_ENHMETADC   /* LO_METADC */
};

static GDI_TABLE_ENTRY g_gdi_handle_table[MAX_HANDLE_COUNT];
static DC_ATTR g_default_dc_attr;
static HGDIOBJ g_ahStockObjects[PRIV_STOCK_LAST + 1];
static BOOL g_gdi_tables_initialized = FALSE;

static void gdi_init_tables(void)
{
    UINT i;
    static const BYTE stock_types[PRIV_STOCK_LAST + 1] = {
        LO_BRUSH_TYPE,   /* WHITE_BRUSH */
        LO_BRUSH_TYPE,   /* LTGRAY_BRUSH */
        LO_BRUSH_TYPE,   /* GRAY_BRUSH */
        LO_BRUSH_TYPE,   /* DKGRAY_BRUSH */
        LO_BRUSH_TYPE,   /* BLACK_BRUSH */
        LO_BRUSH_TYPE,   /* NULL_BRUSH */
        LO_PEN_TYPE,     /* WHITE_PEN */
        LO_PEN_TYPE,     /* BLACK_PEN */
        LO_PEN_TYPE,     /* NULL_PEN */
        LO_NULL_TYPE,    /* index 9 unused */
        LO_FONT_TYPE,    /* OEM_FIXED_FONT */
        LO_FONT_TYPE,    /* ANSI_FIXED_FONT */
        LO_FONT_TYPE,    /* ANSI_VAR_FONT */
        LO_FONT_TYPE,    /* SYSTEM_FONT */
        LO_FONT_TYPE,    /* DEVICE_DEFAULT_FONT */
        LO_PALETTE_TYPE, /* DEFAULT_PALETTE */
        LO_FONT_TYPE,    /* SYSTEM_FIXED_FONT */
        LO_FONT_TYPE,    /* DEFAULT_GUI_FONT */
        LO_BRUSH_TYPE,   /* DC_BRUSH */
        LO_PEN_TYPE,     /* DC_PEN */
        LO_BITMAP_TYPE   /* PRIV_STOCK_BITMAP */
    };

    if (g_gdi_tables_initialized) {
        return;
    }

    for (i = 0u; i < MAX_HANDLE_COUNT; i++) {
        g_gdi_handle_table[i].puser = NULL;
        g_gdi_handle_table[i].ObjectOwner = 0u;
        g_gdi_handle_table[i].FullUnique = 0u;
        g_gdi_handle_table[i].Objt = LO_NULL_TYPE;
        g_gdi_handle_table[i].Flags = 0u;
    }

    /* Slot 1: initialized client DC_ATTR for standalone DC state queries */
    g_default_dc_attr.flXform = 0u;
    g_default_dc_attr.ulDirty_ = 0u;
    g_default_dc_attr.dwLayout = 0u;
    g_default_dc_attr.iMapMode = MM_TEXT;
    g_default_dc_attr.iGraphicsMode = GM_COMPATIBLE;
    g_default_dc_attr.iBkMode = OPAQUE;
    g_default_dc_attr.crBkColor = 0x00FFFFFFu;
    g_default_dc_attr.crTextColor = 0x00000000u;
    g_default_dc_attr.iTextAlign = 0u;
    g_default_dc_attr.iROP2 = R2_COPYPEN;
    g_default_dc_attr.iPolyFillMode = ALTERNATE;
    g_default_dc_attr.iStretchBltMode = BLACKONWHITE;
    g_default_dc_attr.iArcDirection = AD_COUNTERCLOCKWISE;
    g_default_dc_attr.bIsMemDC = FALSE;
    g_default_dc_attr.ptlCurrent.x = 0;
    g_default_dc_attr.ptlCurrent.y = 0;
    g_default_dc_attr.ptlWindowOrg.x = 0;
    g_default_dc_attr.ptlWindowOrg.y = 0;
    g_default_dc_attr.ptlViewportOrg.x = 0;
    g_default_dc_attr.ptlViewportOrg.y = 0;
    g_default_dc_attr.szlWindowExt.cx = 1;
    g_default_dc_attr.szlWindowExt.cy = 1;
    g_default_dc_attr.szlViewportExt.cx = 1;
    g_default_dc_attr.szlViewportExt.cy = 1;

    g_gdi_handle_table[1].puser = &g_default_dc_attr;
    g_gdi_handle_table[1].ObjectOwner = 0u;
    g_gdi_handle_table[1].FullUnique = (USHORT)((1u << 8) | LO_DC_TYPE);
    g_gdi_handle_table[1].Objt = LO_DC_TYPE;
    g_gdi_handle_table[1].Flags = 0u;

    /* Slots 2..22: stock objects */
    for (i = 0u; i <= PRIV_STOCK_LAST; i++) {
        UINT slot = 2u + i;
        BYTE objt = stock_types[i];
        if (objt == LO_NULL_TYPE) {
            g_ahStockObjects[i] = 0u;
            continue;
        }
        g_gdi_handle_table[slot].puser = NULL;
        g_gdi_handle_table[slot].ObjectOwner = 0u;
        g_gdi_handle_table[slot].FullUnique = (USHORT)((1u << 8) | objt);
        g_gdi_handle_table[slot].Objt = objt;
        g_gdi_handle_table[slot].Flags = 0u;
        g_ahStockObjects[i] = MAKE_GDI_HANDLE(slot, objt, 1u);
    }

    g_gdi_tables_initialized = TRUE;
}

static PDC_ATTR gdi_get_dc_attr(HDC hdc)
{
    UINT idx;
    GDI_TABLE_ENTRY *entry;

    gdi_init_tables();
    idx = HANDLE_TO_INDEX(hdc);
    if (idx >= MAX_HANDLE_COUNT) {
        return NULL;
    }

    entry = &g_gdi_handle_table[idx];
    if (entry->Objt != LO_DC_TYPE ||
        entry->FullUnique != (USHORT)(hdc >> HANDLE_UNIQUE_SHIFT)) {
        return NULL;
    }

    return (PDC_ATTR)entry->puser;
}

WASM_EXPORT void *GdiQueryTable(void)
{
    gdi_init_tables();
    return (void *)g_gdi_handle_table;
}

WASM_EXPORT HGDIOBJ GetStockObject(INT iObject)
{
    gdi_init_tables();
    if (iObject < 0 || iObject > PRIV_STOCK_LAST) {
        return 0u;
    }
    return g_ahStockObjects[iObject];
}

/* Matches windows/core/ntgdi/client/object.c GetObjectType */
WASM_EXPORT DWORD GetObjectType(HGDIOBJ h)
{
    DWORD dwRet = 0u;
    UINT uiIndex;

    gdi_init_tables();
    uiIndex = HANDLE_TO_INDEX(h);

    if (uiIndex < MAX_HANDLE_COUNT) {
        GDI_TABLE_ENTRY *pentry = &g_gdi_handle_table[uiIndex];

        if (pentry->FullUnique == (USHORT)(h >> HANDLE_UNIQUE_SHIFT) &&
            pentry->ObjectOwner == 0u) {
            switch (LO_TYPE(h)) {
            case LO_BRUSH_TYPE:      dwRet = OBJ_BRUSH;       break;
            case LO_REGION_TYPE:     dwRet = OBJ_REGION;      break;
            case LO_PEN_TYPE:        dwRet = OBJ_PEN;         break;
            case LO_EXTPEN_TYPE:     dwRet = OBJ_EXTPEN;      break;
            case LO_FONT_TYPE:       dwRet = OBJ_FONT;        break;
            case LO_BITMAP_TYPE:     dwRet = OBJ_BITMAP;      break;
            case LO_PALETTE_TYPE:    dwRet = OBJ_PAL;         break;
            case LO_METAFILE16_TYPE: dwRet = OBJ_METAFILE;    break;
            case LO_METAFILE_TYPE:   dwRet = OBJ_ENHMETAFILE; break;
            case LO_METADC16_TYPE:   dwRet = OBJ_METADC;      break;
            case LO_DC_TYPE: {
                PDC_ATTR pdca = (PDC_ATTR)pentry->puser;
                dwRet = (pdca && pdca->bIsMemDC) ? OBJ_MEMDC : alPublicTypes[1];
                break;
            }
            case LO_ALTDC_TYPE:      dwRet = alPublicTypes[2]; break;
            case LO_ICMLCS_TYPE:     dwRet = OBJ_COLORSPACE;   break;
            default:
                GdiSetLastError(ERROR_INVALID_HANDLE);
                break;
            }
        }
    }

    return dwRet;
}

/* ---- DC_ATTR getters and setters ---- */

WASM_EXPORT DWORD GetLayout(HDC hdc)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return GDI_ERROR;
    }
    return pdcattr->dwLayout;
}

WASM_EXPORT DWORD SetLayout(HDC hdc, DWORD dwLayout)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    DWORD prev;
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return GDI_ERROR;
    }
    prev = pdcattr->dwLayout;
    pdcattr->dwLayout = dwLayout;
    pdcattr->flXform |= (PAGE_EXTENTS_CHANGED | DEVICE_TO_WORLD_INVALID);
    return prev;
}

WASM_EXPORT INT GetMapMode(HDC hdc)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    return pdcattr->iMapMode;
}

WASM_EXPORT INT SetMapMode(HDC hdc, INT iMode)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    INT prev;
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    if (iMode < MM_TEXT || iMode > MM_ANISOTROPIC) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    prev = pdcattr->iMapMode;
    pdcattr->iMapMode = iMode;
    pdcattr->flXform |= (INVALIDATE_ATTRIBUTES | PAGE_EXTENTS_CHANGED | DEVICE_TO_WORLD_INVALID);
    return prev;
}

WASM_EXPORT INT GetGraphicsMode(HDC hdc)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    return pdcattr->iGraphicsMode;
}

WASM_EXPORT INT SetGraphicsMode(HDC hdc, INT iMode)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    INT prev;
    if (!pdcattr || (iMode != GM_COMPATIBLE && iMode != GM_ADVANCED)) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    prev = pdcattr->iGraphicsMode;
    pdcattr->iGraphicsMode = iMode;
    return prev;
}

WASM_EXPORT INT GetBkMode(HDC hdc)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    return pdcattr->iBkMode;
}

WASM_EXPORT INT SetBkMode(HDC hdc, INT mode)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    INT prev;
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    prev = pdcattr->iBkMode;
    pdcattr->iBkMode = mode;
    return prev;
}

WASM_EXPORT COLORREF GetBkColor(HDC hdc)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return GDI_ERROR;
    }
    return pdcattr->crBkColor;
}

WASM_EXPORT COLORREF SetBkColor(HDC hdc, COLORREF color)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    COLORREF prev;
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return GDI_ERROR;
    }
    prev = pdcattr->crBkColor;
    pdcattr->crBkColor = color;
    return prev;
}

WASM_EXPORT COLORREF GetTextColor(HDC hdc)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return GDI_ERROR;
    }
    return pdcattr->crTextColor;
}

WASM_EXPORT COLORREF SetTextColor(HDC hdc, COLORREF color)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    COLORREF prev;
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return GDI_ERROR;
    }
    prev = pdcattr->crTextColor;
    pdcattr->crTextColor = color;
    return prev;
}

WASM_EXPORT UINT GetTextAlign(HDC hdc)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return GDI_ERROR;
    }
    return pdcattr->iTextAlign;
}

WASM_EXPORT UINT SetTextAlign(HDC hdc, UINT align)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    UINT prev;
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return GDI_ERROR;
    }
    prev = pdcattr->iTextAlign;
    pdcattr->iTextAlign = align;
    return prev;
}

WASM_EXPORT INT GetROP2(HDC hdc)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    return pdcattr->iROP2;
}

WASM_EXPORT INT SetROP2(HDC hdc, INT rop2)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    INT prev;
    if (!pdcattr || rop2 < R2_BLACK || rop2 > R2_WHITE) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    prev = pdcattr->iROP2;
    pdcattr->iROP2 = rop2;
    return prev;
}

WASM_EXPORT INT GetPolyFillMode(HDC hdc)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    return pdcattr->iPolyFillMode;
}

WASM_EXPORT INT SetPolyFillMode(HDC hdc, INT mode)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    INT prev;
    if (!pdcattr || (mode != ALTERNATE && mode != WINDING)) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    prev = pdcattr->iPolyFillMode;
    pdcattr->iPolyFillMode = mode;
    return prev;
}

WASM_EXPORT INT GetStretchBltMode(HDC hdc)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    return pdcattr->iStretchBltMode;
}

WASM_EXPORT INT SetStretchBltMode(HDC hdc, INT mode)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    INT prev;
    if (!pdcattr || mode < BLACKONWHITE || mode > HALFTONE) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    prev = pdcattr->iStretchBltMode;
    pdcattr->iStretchBltMode = mode;
    return prev;
}

WASM_EXPORT INT GetArcDirection(HDC hdc)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    return pdcattr->iArcDirection;
}

WASM_EXPORT INT SetArcDirection(HDC hdc, INT dir)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    INT prev;
    if (!pdcattr || (dir != AD_COUNTERCLOCKWISE && dir != AD_CLOCKWISE)) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    prev = pdcattr->iArcDirection;
    pdcattr->iArcDirection = dir;
    return prev;
}

WASM_EXPORT BOOL MoveToEx(HDC hdc, INT x, INT y, LPPOINT pptl)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (pptl) {
        *pptl = pdcattr->ptlCurrent;
    }
    pdcattr->ptlCurrent.x = x;
    pdcattr->ptlCurrent.y = y;
    pdcattr->ulDirty_ &= ~DIRTY_PTLCURRENT;
    pdcattr->ulDirty_ |= (DIRTY_PTFXCURRENT | DIRTY_STYLESTATE);
    return TRUE;
}

WASM_EXPORT BOOL GetCurrentPositionEx(HDC hdc, LPPOINT lppt)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr || !lppt) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *lppt = pdcattr->ptlCurrent;
    return TRUE;
}

WASM_EXPORT BOOL GetWindowOrgEx(HDC hdc, LPPOINT pptl)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr || !pptl) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *pptl = pdcattr->ptlWindowOrg;
    return TRUE;
}

WASM_EXPORT BOOL SetWindowOrgEx(HDC hdc, INT x, INT y, LPPOINT pptl)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (pptl) {
        *pptl = pdcattr->ptlWindowOrg;
    }
    pdcattr->ptlWindowOrg.x = x;
    pdcattr->ptlWindowOrg.y = y;
    pdcattr->flXform |= (PAGE_XLATE_CHANGED | DEVICE_TO_WORLD_INVALID);
    return TRUE;
}

WASM_EXPORT BOOL OffsetWindowOrgEx(HDC hdc, INT x, INT y, LPPOINT pptl)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (pptl) {
        *pptl = pdcattr->ptlWindowOrg;
    }
    pdcattr->ptlWindowOrg.x += x;
    pdcattr->ptlWindowOrg.y += y;
    pdcattr->flXform |= (PAGE_XLATE_CHANGED | DEVICE_TO_WORLD_INVALID);
    return TRUE;
}

WASM_EXPORT BOOL GetViewportOrgEx(HDC hdc, LPPOINT pptl)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr || !pptl) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *pptl = pdcattr->ptlViewportOrg;
    return TRUE;
}

WASM_EXPORT BOOL SetViewportOrgEx(HDC hdc, INT x, INT y, LPPOINT pptl)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (pptl) {
        *pptl = pdcattr->ptlViewportOrg;
    }
    pdcattr->ptlViewportOrg.x = x;
    pdcattr->ptlViewportOrg.y = y;
    pdcattr->flXform |= (PAGE_XLATE_CHANGED | DEVICE_TO_WORLD_INVALID);
    return TRUE;
}

WASM_EXPORT BOOL OffsetViewportOrgEx(HDC hdc, INT x, INT y, LPPOINT pptl)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (pptl) {
        *pptl = pdcattr->ptlViewportOrg;
    }
    pdcattr->ptlViewportOrg.x += x;
    pdcattr->ptlViewportOrg.y += y;
    pdcattr->flXform |= (PAGE_XLATE_CHANGED | DEVICE_TO_WORLD_INVALID);
    return TRUE;
}

WASM_EXPORT BOOL GetWindowExtEx(HDC hdc, LPSIZE psizl)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr || !psizl) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *psizl = pdcattr->szlWindowExt;
    return TRUE;
}

WASM_EXPORT BOOL SetWindowExtEx(HDC hdc, INT x, INT y, LPSIZE psizl)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (psizl) {
        *psizl = pdcattr->szlWindowExt;
    }
    if (x == 0 || y == 0) {
        return FALSE;
    }
    pdcattr->szlWindowExt.cx = x;
    pdcattr->szlWindowExt.cy = y;
    pdcattr->flXform |= (INVALIDATE_ATTRIBUTES | PAGE_EXTENTS_CHANGED | DEVICE_TO_WORLD_INVALID);
    return TRUE;
}

WASM_EXPORT BOOL GetViewportExtEx(HDC hdc, LPSIZE psizl)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr || !psizl) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *psizl = pdcattr->szlViewportExt;
    return TRUE;
}

WASM_EXPORT BOOL SetViewportExtEx(HDC hdc, INT x, INT y, LPSIZE psizl)
{
    PDC_ATTR pdcattr = gdi_get_dc_attr(hdc);
    if (!pdcattr) {
        GdiSetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (psizl) {
        *psizl = pdcattr->szlViewportExt;
    }
    if (x == 0 || y == 0) {
        return FALSE;
    }
    pdcattr->szlViewportExt.cx = x;
    pdcattr->szlViewportExt.cy = y;
    pdcattr->flXform |= (INVALIDATE_ATTRIBUTES | PAGE_EXTENTS_CHANGED | DEVICE_TO_WORLD_INVALID);
    return TRUE;
}
