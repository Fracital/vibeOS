/*
 * NT 5.1 (Windows XP) uxtheme.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/themes/uxtheme/themefile.cpp:  CUxThemeFile::ValidateThemeData,
 *                                          CUxThemeFile::DataCheckSum,
 *                                          CUxThemeFile::IsReady,
 *                                          CUxThemeFile::IsGlobal,
 *                                          CUxThemeFile::HasStockObjects,
 *                                          CUxThemeFile::ValidateObj
 *   - shell/themes/uxtheme/info.cpp:       MatchThemeClass, MatchThemeClassList
 *   - shell/themes/uxtheme/render.cpp:     CRenderObj::GetValueIndex,
 *                                          CRenderObj::GetPropertyOrigin,
 *                                          CRenderObj::IsPartDefined,
 *                                          CRenderObj::GetColor,
 *                                          CRenderObj::GetBool,
 *                                          CRenderObj::GetInt,
 *                                          CRenderObj::GetEnumValue,
 *                                          CRenderObj::GetPosition,
 *                                          CRenderObj::GetMargins,
 *                                          CRenderObj::GetIntList,
 *                                          CRenderObj::GetRect,
 *                                          CRenderObj::GetString,
 *                                          CRenderObj::GetData
 *   - shell/themes/uxtheme/borderfill.cpp: CBorderFill::KeyProperty,
 *                                          CBorderFill::IsBackgroundPartiallyTransparent,
 *                                          CBorderFill::GetBackgroundContentRect,
 *                                          CBorderFill::GetBackgroundExtent,
 *                                          CBorderFill::GetPartSize
 *   - shell/themes/uxtheme/drawhelp.cpp:   _HitTestRectLeft, _HitTestRectTop,
 *                                          _HitTestRectRight, _HitTestRectBottom,
 *                                          _HitTestRectCorner, HitTest9Grid,
 *                                          _HitTestResizingRect, HitTestRect
 *   - shell/themes/uxtheme/rgn.cpp:        IsColorMatch, _IsNormalRect,
 *                                          _IsOnScreenRect, _InPlaceUnionRect
 *   - shell/themes/uxtheme/gradient.cpp:   Linear channel interpolation math from
 *                                          PaintGradientRadialBand
 *   - shell/themes/uxtheme/wrapper.cpp:    API surface and handle/state checks:
 *                                          OpenThemeData, CloseThemeData,
 *                                          IsThemeActive, IsAppThemed,
 *                                          GetThemeAppProperties,
 *                                          SetThemeAppProperties,
 *                                          EnableTheming,
 *                                          EnableThemeDialogTexture,
 *                                          IsThemeDialogTextureEnabled,
 *                                          GetWindowTheme,
 *                                          IsThemePartDefined,
 *                                          IsThemeBackgroundPartiallyTransparent,
 *                                          HitTestThemeBackground,
 *                                          GetThemeBackgroundContentRect,
 *                                          GetThemeBackgroundExtent,
 *                                          GetThemePartSize,
 *                                          GetThemePropertyOrigin,
 *                                          GetThemeColor, GetThemeBool,
 *                                          GetThemeInt, GetThemeEnumValue,
 *                                          GetThemePosition, GetThemeMargins,
 *                                          GetThemeIntList, GetThemeRect,
 *                                          GetThemeString, GetThemeSysColor,
 *                                          GetThemeSysSize, GetThemeSysBool,
 *                                          GetThemeSysInt, GetCurrentThemeName
 *
 * Constants verified against:
 *   - public/sdk/inc/uxtheme.h
 *   - public/sdk/inc/tmschema.h
 *   - shell/themes/inc/loader.h
 *   - shell/themes/inc/parser.h
 *   - shell/themes/uxtheme/uxtheme.src
 *
 * Zero imports. Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t WORD;
typedef int16_t  SHORT;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef uint32_t COLORREF;
typedef uint32_t HANDLE;
typedef HANDLE   HTHEME;
typedef HANDLE   HWND;
typedef HANDLE   HDC;
typedef HANDLE   HRGN;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

#define MAX_PATH 260

#define RGB(r, g, b) \
    ((COLORREF)(((BYTE)(r) | ((WORD)((BYTE)(g)) << 8)) | (((DWORD)(BYTE)(b)) << 16)))
#define GetRValue(rgb) ((BYTE)(rgb))
#define GetGValue(rgb) ((BYTE)(((WORD)(rgb)) >> 8))
#define GetBValue(rgb) ((BYTE)((rgb) >> 16))

/* ---- HRESULT / Win32 error codes ---- */

#define S_OK                    ((HRESULT)0x00000000)
#define E_FAIL                  ((HRESULT)0x80004005u)
#define E_HANDLE                ((HRESULT)0x80070006u)
#define E_INVALIDARG            ((HRESULT)0x80070057u)
#define E_OUTOFMEMORY           ((HRESULT)0x8007000Eu)
#define HRESULT_FROM_WIN32(x)   ((HRESULT)((x) == 0 ? 0 : (((x) & 0x0000FFFFu) | 0x80070000u)))

#define ERROR_BAD_FORMAT        11u
#define ERROR_INSUFFICIENT_BUFFER 122u
#define ERROR_NOT_FOUND         1168u
#define ERROR_INTERNAL_ERROR    1359u

/* ---- Theme file format constants (shell/themes/inc/loader.h) ---- */

#define THEMEDATA_VERSION       0x00010006u
#define SECTION_READY           0x00000001u
#define SECTION_GLOBAL          0x00000002u
#define SECTION_HASSTOCKOBJECTS 0x00000004u

#define KCB_BEGIN_SIGNATURE     8u
#define KCB_END_SIGNATURE       8u

#define ENTRYHDR_SIZE           8u

/* ---- SpecialPropVals (shell/themes/inc/parser.h) ---- */

#define TMT_PARTJUMPTABLE       10u
#define TMT_STATEJUMPTABLE      11u
#define TMT_JUMPTOPARENT        12u

/* ---- BGTYPE / BORDERTYPE / FILLTYPE (public/sdk/inc/tmschema.h) ---- */

#define BT_IMAGEFILE            0
#define BT_BORDERFILL           1
#define BT_NONE                 2

#define BT_RECT                 0
#define BT_ROUNDRECT            1
#define BT_ELLIPSE              2

#define FT_SOLID                0
#define FT_VERTGRADIENT         1
#define FT_HORZGRADIENT         2
#define FT_RADIALGRADIENT       3
#define FT_TILEIMAGE            4

/* ---- TMT_* property IDs (public/sdk/inc/tmschema.h) ---- */

#define TMT_FIRSTFONT           801
#define TMT_LASTFONT            806
#define TMT_FLATMENUS           1001
#define TMT_FIRSTBOOL           1001
#define TMT_LASTBOOL            1001
#define TMT_FIRSTSIZE           1201
#define TMT_LASTSIZE            1209
#define TMT_MINCOLORDEPTH       1301
#define TMT_FIRSTINT            1301
#define TMT_LASTINT             1301
#define TMT_FIRSTSTRING         1401
#define TMT_LASTSTRING          1402
#define TMT_FIRSTCOLOR          1601
#define TMT_LASTCOLOR           1631

#define TMT_BORDERSIZE          2403
#define TMT_ROUNDCORNERWIDTH    2404
#define TMT_ROUNDCORNERHEIGHT   2405
#define TMT_GRADIENTRATIO1      2406
#define TMT_GRADIENTRATIO2      2407
#define TMT_GRADIENTRATIO3      2408
#define TMT_GRADIENTRATIO4      2409
#define TMT_GRADIENTRATIO5      2410

#define TMT_SIZINGMARGINS       3601
#define TMT_CONTENTMARGINS      3602

#define TMT_BORDERCOLOR         3801
#define TMT_FILLCOLOR           3802
#define TMT_GRADIENTCOLOR1      3810
#define TMT_GRADIENTCOLOR2      3811
#define TMT_GRADIENTCOLOR3      3812
#define TMT_GRADIENTCOLOR4      3813
#define TMT_GRADIENTCOLOR5      3814

#define TMT_BGTYPE              4001
#define TMT_BORDERTYPE          4002
#define TMT_FILLTYPE            4003

#define TM_FONTCOUNT            (TMT_LASTFONT - TMT_FIRSTFONT + 1)
#define TM_SIZECOUNT            (TMT_LASTSIZE - TMT_FIRSTSIZE + 1)
#define TM_BOOLCOUNT            (TMT_LASTBOOL - TMT_FIRSTBOOL + 1)
#define TM_STRINGCOUNT          (TMT_LASTSTRING - TMT_FIRSTSTRING + 1)
#define TM_INTCOUNT             (TMT_LASTINT - TMT_FIRSTINT + 1)
#define TM_COLORCOUNT           (TMT_LASTCOLOR - TMT_FIRSTCOLOR + 1)

/* ---- PROPERTYORIGIN (public/sdk/inc/uxtheme.h) ---- */

#define PO_STATE                0
#define PO_PART                 1
#define PO_CLASS                2
#define PO_GLOBAL               3
#define PO_NOTFOUND             4

/* ---- THEMESIZE (public/sdk/inc/uxtheme.h) ---- */

#define TS_MIN                  0
#define TS_TRUE                 1
#define TS_DRAW                 2

/* ---- HTTB_* flags (public/sdk/inc/uxtheme.h) ---- */

#define HTTB_BACKGROUNDSEG          0x0000u
#define HTTB_FIXEDBORDER            0x0002u
#define HTTB_CAPTION                0x0004u
#define HTTB_RESIZINGBORDER_LEFT    0x0010u
#define HTTB_RESIZINGBORDER_TOP     0x0020u
#define HTTB_RESIZINGBORDER_RIGHT   0x0040u
#define HTTB_RESIZINGBORDER_BOTTOM  0x0080u
#define HTTB_RESIZINGBORDER         (HTTB_RESIZINGBORDER_LEFT | HTTB_RESIZINGBORDER_TOP | \
                                     HTTB_RESIZINGBORDER_RIGHT | HTTB_RESIZINGBORDER_BOTTOM)
#define HTTB_SIZINGTEMPLATE         0x0100u
#define HTTB_SYSTEMSIZINGMARGINS    0x0200u

/* ---- Win32 WM_NCHITTEST codes ---- */

#define HTNOWHERE               0
#define HTCLIENT                1
#define HTCAPTION               2
#define HTLEFT                  10
#define HTRIGHT                 11
#define HTTOP                   12
#define HTTOPLEFT               13
#define HTTOPRIGHT              14
#define HTBOTTOM                15
#define HTBOTTOMLEFT            16
#define HTBOTTOMRIGHT           17
#define HTBORDER                18

/* ---- ETDT_* / STAP_* flags (public/sdk/inc/uxtheme.h) ---- */

#define ETDT_DISABLE            0x00000001u
#define ETDT_ENABLE             0x00000002u
#define ETDT_USETABTEXTURE      0x00000004u
#define ETDT_ENABLETAB          (ETDT_ENABLE | ETDT_USETABTEXTURE)

#define STAP_ALLOW_NONCLIENT    (1u << 0)
#define STAP_ALLOW_CONTROLS     (1u << 1)
#define STAP_ALLOW_WEBCONTENT   (1u << 2)

#define MAX_INTLIST_COUNT       10

/* ---- Default classic resize metrics for HitTestRect ---- */

#define DEFAULT_CX_RESIZE       4
#define DEFAULT_CY_RESIZE       4
#define DEFAULT_CX_RESIZEPAD    16
#define DEFAULT_CY_RESIZEPAD    16

/* ---- Structs ---- */

typedef struct tagRECT {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;
} RECT;

typedef struct tagPOINT {
    LONG x;
    LONG y;
} POINT;

typedef struct tagSIZE {
    LONG cx;
    LONG cy;
} SIZE;

typedef struct tagMARGINS {
    int cxLeftWidth;
    int cxRightWidth;
    int cyTopHeight;
    int cyBottomHeight;
} MARGINS;

typedef struct tagINTLIST {
    int iValueCount;
    int iValues[MAX_INTLIST_COUNT];
} INTLIST;

typedef struct tagUX_FILETIME {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} UX_FILETIME;

/* Binary layout mirrors THEMEHDR in shell/themes/inc/loader.h */
typedef struct tagTHEMEHDR {
    char        szSignature[8];        /* "BEGINTHM" */
    DWORD       dwVersion;             /* THEMEDATA_VERSION (0x00010006) */
    DWORD       dwFlags;               /* must include SECTION_READY */
    DWORD       dwCheckSum;            /* byte-additive sum after THEMEHDR */
    UX_FILETIME ftModifTimeStamp;
    DWORD       dwTotalLength;
    int32_t     iDllNameOffset;
    int32_t     iColorParamOffset;
    int32_t     iSizeParamOffset;
    DWORD       dwLangID;
    int32_t     iLoadId;
    DWORD       iStringsOffset;
    DWORD       iStringsLength;
    DWORD       iSectionIndexOffset;
    DWORD       iSectionIndexLength;
    DWORD       iGlobalsOffset;
    DWORD       iGlobalsTextObjOffset;
    DWORD       iGlobalsDrawObjOffset;
    DWORD       iSysMetricsOffset;
} THEMEHDR;

/* Mirrors APPCLASSLIVE in shell/themes/inc/loader.h */
typedef struct tagAPPCLASSLIVE {
    DWORD   dwAppNameIndex;
    DWORD   dwClassNameIndex;
    int32_t iIndex;
} APPCLASSLIVE;

typedef struct tagUNPACKED_ENTRYHDR {
    WORD  usTypeNum;
    BYTE  ePrimVal;
    BYTE  bFiller;
    DWORD dwDataLen;
} UNPACKED_ENTRYHDR;

/* ---- Internal handle table (zero dynamic allocation) ---- */

#define MAX_THEME_HANDLES 16
#define MAX_HWND_ENTRIES  16

typedef struct tagUXTHEME_OBJ {
    BOOL    inUse;
    DWORD   dwFlags;
    HWND    hwnd;
    const BYTE *pbThemeData;
    DWORD   dwTotalLength;
    DWORD   dwSectionOffset;
    int32_t iClassNameOffset;
    int32_t iBorderType;
    int32_t iBorderSize;
    int32_t iFillType;
    BOOL    fNoDraw;
    MARGINS contentMargins;
} UXTHEME_OBJ;

typedef struct tagUXWND_STATE {
    BOOL   inUse;
    HWND   hwnd;
    HTHEME hTheme;
    DWORD  dwDialogTextureFlags;
} UXWND_STATE;

static UXTHEME_OBJ g_handles[MAX_THEME_HANDLES];
static UXWND_STATE g_wnds[MAX_HWND_ENTRIES];
static DWORD g_dwAppProps = STAP_ALLOW_NONCLIENT | STAP_ALLOW_CONTROLS | STAP_ALLOW_WEBCONTENT;
static BOOL  g_fThemeActive = FALSE;
static DWORD g_dwLastError = 0;

/* Registered theme data buffer for OpenThemeData / GetCurrentThemeName */
static const BYTE *g_pbActiveTheme = NULL;
static DWORD g_dwActiveThemeLen = 0;

/* Default system colors (XP Luna fallback table for GetThemeSysColor when no theme metric blob is loaded) */
static const COLORREF g_defaultSysColors[TM_COLORCOUNT] = {
    RGB(212, 208, 200), /* 0  SCROLLBAR */
    RGB(58,  110, 165), /* 1  BACKGROUND */
    RGB(0,   84,  227), /* 2  ACTIVECAPTION */
    RGB(122, 150, 223), /* 3  INACTIVECAPTION */
    RGB(236, 233, 216), /* 4  MENU */
    RGB(255, 255, 255), /* 5  WINDOW */
    RGB(0,   0,   0),   /* 6  WINDOWFRAME */
    RGB(0,   0,   0),   /* 7  MENUTEXT */
    RGB(0,   0,   0),   /* 8  WINDOWTEXT */
    RGB(255, 255, 255), /* 9  CAPTIONTEXT */
    RGB(212, 208, 200), /* 10 ACTIVEBORDER */
    RGB(212, 208, 200), /* 11 INACTIVEBORDER */
    RGB(128, 128, 128), /* 12 APPWORKSPACE */
    RGB(49,  106, 197), /* 13 HIGHLIGHT */
    RGB(255, 255, 255), /* 14 HIGHLIGHTTEXT */
    RGB(236, 233, 216), /* 15 BTNFACE */
    RGB(172, 168, 153), /* 16 BTNSHADOW */
    RGB(172, 168, 153), /* 17 GRAYTEXT */
    RGB(0,   0,   0),   /* 18 BTNTEXT */
    RGB(216, 228, 248), /* 19 INACTIVECAPTIONTEXT */
    RGB(255, 255, 255), /* 20 BTNHIGHLIGHT */
    RGB(113, 111, 100), /* 21 DKSHADOW3D */
    RGB(241, 239, 226), /* 22 LIGHT3D */
    RGB(0,   0,   0),   /* 23 INFOTEXT */
    RGB(255, 255, 225), /* 24 INFOBK */
    RGB(181, 181, 181), /* 25 BUTTONALTERNATEFACE */
    RGB(0,   0,   128), /* 26 HOTTRACKING */
    RGB(61,  149, 255), /* 27 GRADIENTACTIVECAPTION */
    RGB(157, 185, 235), /* 28 GRADIENTINACTIVECAPTION */
    RGB(49,  106, 197), /* 29 MENUHILIGHT */
    RGB(236, 233, 216)  /* 30 MENUBAR */
};

static const int g_defaultSysSizes[TM_SIZECOUNT] = {
    1,  /* 1201 SIZINGBORDERWIDTH */
    17, /* 1202 SCROLLBARWIDTH */
    17, /* 1203 SCROLLBARHEIGHT */
    25, /* 1204 CAPTIONBARWIDTH */
    25, /* 1205 CAPTIONBARHEIGHT */
    17, /* 1206 SMCAPTIONBARWIDTH */
    17, /* 1207 SMCAPTIONBARHEIGHT */
    19, /* 1208 MENUBARWIDTH */
    19  /* 1209 MENUBARHEIGHT */
};

/* ---- Local freestanding helpers (zero imports) ---- */

static int ux_memcmp(const void *a, const void *b, uint32_t n)
{
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    uint32_t i;
    for (i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

static int ux_wstrlen(const WCHAR *s)
{
    int n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static HRESULT ux_wstrcpy_n(WCHAR *dst, const WCHAR *src, int cchMax)
{
    int i;
    if (!dst || cchMax <= 0) {
        return E_INVALIDARG;
    }
    if (!src) {
        dst[0] = 0;
        return S_OK;
    }
    for (i = 0; i < cchMax - 1 && src[i] != 0; i++) {
        dst[i] = src[i];
    }
    dst[i] = 0;
    if (src[i] != 0) {
        return HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER);
    }
    return S_OK;
}

static WCHAR ux_ascii_lower(WCHAR c)
{
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + ('a' - 'A'));
    }
    return c;
}

/* Matches AsciiStrCmpI used in shell/themes/uxtheme/info.cpp */
static int ux_ascii_strcmpi(const WCHAR *a, const WCHAR *b)
{
    int i = 0;
    if (!a && !b) {
        return 0;
    }
    if (!a) {
        return -1;
    }
    if (!b) {
        return 1;
    }
    while (a[i] != 0 && b[i] != 0) {
        WCHAR ca = ux_ascii_lower(a[i]);
        WCHAR cb = ux_ascii_lower(b[i]);
        if (ca != cb) {
            return (int)ca - (int)cb;
        }
        i++;
    }
    return (int)ux_ascii_lower(a[i]) - (int)ux_ascii_lower(b[i]);
}

static int ux_ascii_strncmp_i(const WCHAR *a, int aLen, const WCHAR *b)
{
    int i;
    for (i = 0; i < aLen; i++) {
        WCHAR cb = b[i];
        if (cb == 0) {
            return 1;
        }
        WCHAR ca = ux_ascii_lower(a[i]);
        cb = ux_ascii_lower(cb);
        if (ca != cb) {
            return (int)ca - (int)cb;
        }
    }
    return (b[aLen] == 0) ? 0 : -1;
}

static uint32_t ux_read_u32_le(const BYTE *p)
{
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static uint16_t ux_read_u16_le(const BYTE *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static int32_t ux_read_i32_le(const BYTE *p)
{
    return (int32_t)ux_read_u32_le(p);
}

static void ux_read_entry_hdr(const BYTE *p, UNPACKED_ENTRYHDR *hdr)
{
    hdr->usTypeNum = ux_read_u16_le(p);
    hdr->ePrimVal = p[2];
    hdr->bFiller = p[3];
    hdr->dwDataLen = ux_read_u32_le(p + 4);
}

static int ux_abs(int v)
{
    return v < 0 ? -v : v;
}

static BOOL ux_pt_in_rect(const RECT *prc, POINT pt)
{
    return (pt.x >= prc->left && pt.x < prc->right &&
            pt.y >= prc->top && pt.y < prc->bottom) ? TRUE : FALSE;
}

static UXTHEME_OBJ *ux_handle_obj(HTHEME hTheme)
{
    if (hTheme == 0 || hTheme > MAX_THEME_HANDLES) {
        return NULL;
    }
    UXTHEME_OBJ *obj = &g_handles[hTheme - 1];
    return obj->inUse ? obj : NULL;
}

static UXWND_STATE *ux_find_wnd(HWND hwnd, BOOL create)
{
    int i;
    int freeSlot = -1;
    if (hwnd == 0) {
        return NULL;
    }
    for (i = 0; i < MAX_HWND_ENTRIES; i++) {
        if (g_wnds[i].inUse && g_wnds[i].hwnd == hwnd) {
            return &g_wnds[i];
        }
        if (!g_wnds[i].inUse && freeSlot < 0) {
            freeSlot = i;
        }
    }
    if (create && freeSlot >= 0) {
        g_wnds[freeSlot].inUse = TRUE;
        g_wnds[freeSlot].hwnd = hwnd;
        g_wnds[freeSlot].hTheme = 0;
        g_wnds[freeSlot].dwDialogTextureFlags = 0;
        return &g_wnds[freeSlot];
    }
    return NULL;
}

/* ---- Internal THEMEHDR / class / value lookup ---- */

static HRESULT ux_validate_theme_bytes(const BYTE *pbData, DWORD cbData, BOOL fFullCheck)
{
    static const char kBeginSig[8] = "BEGINTHM";
    static const char kEndSig[8] = "ENDTHEME";
    const THEMEHDR *hdr;

    if (!pbData || cbData < sizeof(THEMEHDR)) {
        return HRESULT_FROM_WIN32(ERROR_BAD_FORMAT);
    }

    hdr = (const THEMEHDR *)pbData;

    if (ux_memcmp(hdr->szSignature, kBeginSig, KCB_BEGIN_SIGNATURE) != 0) {
        return HRESULT_FROM_WIN32(ERROR_BAD_FORMAT);
    }

    if (hdr->dwVersion != THEMEDATA_VERSION) {
        return HRESULT_FROM_WIN32(ERROR_BAD_FORMAT);
    }

    if ((hdr->dwFlags & SECTION_READY) == 0) {
        return HRESULT_FROM_WIN32(ERROR_BAD_FORMAT);
    }

    if (!fFullCheck) {
        return S_OK;
    }

    if (hdr->dwTotalLength < sizeof(THEMEHDR) + KCB_END_SIGNATURE ||
        hdr->dwTotalLength > cbData) {
        return HRESULT_FROM_WIN32(ERROR_BAD_FORMAT);
    }

    if (ux_memcmp(pbData + hdr->dwTotalLength - KCB_END_SIGNATURE,
                  kEndSig, KCB_END_SIGNATURE) != 0) {
        return HRESULT_FROM_WIN32(ERROR_BAD_FORMAT);
    }

    return S_OK;
}

static DWORD ux_data_checksum(const BYTE *pbData, DWORD cbData)
{
    DWORD sum = 0;
    const THEMEHDR *hdr;
    DWORD len;
    DWORD i;

    if (!pbData || cbData < sizeof(THEMEHDR)) {
        return 0;
    }

    hdr = (const THEMEHDR *)pbData;
    if (hdr->dwTotalLength < sizeof(THEMEHDR) || hdr->dwTotalLength > cbData) {
        return 0;
    }

    len = hdr->dwTotalLength - (DWORD)sizeof(THEMEHDR);
    for (i = 0; i < len; i++) {
        sum += pbData[sizeof(THEMEHDR) + i];
    }
    return sum;
}

static const WCHAR *ux_theme_string(const BYTE *pbData, DWORD dwTotalLen, DWORD dwOffset)
{
    if (!pbData || dwOffset == 0 || dwOffset + sizeof(WCHAR) > dwTotalLen) {
        return NULL;
    }
    return (const WCHAR *)(pbData + dwOffset);
}

static HRESULT ux_match_class_n(const WCHAR *pszAppName,
                                const WCHAR *pszClassId,
                                int cchClassId,
                                const BYTE *pbThemeData,
                                DWORD dwTotalLen,
                                int32_t *piOffset,
                                int32_t *piClassNameOffset)
{
    const THEMEHDR *hdr;
    DWORD dwCount;
    DWORD i;
    const BYTE *pIdx;

    if (!pbThemeData || dwTotalLen < sizeof(THEMEHDR) || !pszClassId || cchClassId <= 0) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }

    hdr = (const THEMEHDR *)pbThemeData;
    if (hdr->iSectionIndexOffset > dwTotalLen ||
        hdr->iSectionIndexLength > dwTotalLen - hdr->iSectionIndexOffset) {
        return HRESULT_FROM_WIN32(ERROR_BAD_FORMAT);
    }

    dwCount = hdr->iSectionIndexLength / (DWORD)sizeof(APPCLASSLIVE);
    pIdx = pbThemeData + hdr->iSectionIndexOffset;

    for (i = 0; i < dwCount; i++) {
        const APPCLASSLIVE *acl = (const APPCLASSLIVE *)(pIdx + i * (DWORD)sizeof(APPCLASSLIVE));
        if (acl->dwAppNameIndex != 0) {
            const WCHAR *pszApp;
            if (!pszAppName || pszAppName[0] == 0) {
                continue;
            }
            pszApp = ux_theme_string(pbThemeData, dwTotalLen, acl->dwAppNameIndex);
            if (!pszApp || ux_ascii_strcmpi(pszAppName, pszApp) != 0) {
                continue;
            }
        }
        if (acl->dwClassNameIndex != 0) {
            const WCHAR *pszClass = ux_theme_string(pbThemeData, dwTotalLen, acl->dwClassNameIndex);
            if (pszClass && ux_ascii_strncmp_i(pszClassId, cchClassId, pszClass) == 0) {
                if (piOffset) {
                    *piOffset = acl->iIndex;
                }
                if (piClassNameOffset) {
                    *piClassNameOffset = (int32_t)acl->dwClassNameIndex;
                }
                return S_OK;
            }
        }
    }

    return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
}

static int32_t ux_get_value_index(const BYTE *pbThemeData,
                                  DWORD dwTotalLen,
                                  DWORD dwSectionOffset,
                                  int iPartId,
                                  int iStateId,
                                  int iTarget)
{
    DWORD pos;
    DWORD endPos;
    int steps = 0;

    if (!pbThemeData || iTarget == 0 || dwTotalLen < sizeof(THEMEHDR) + KCB_END_SIGNATURE) {
        return -1;
    }
    if (dwSectionOffset >= dwTotalLen) {
        return -1;
    }

    pos = dwSectionOffset;
    endPos = dwTotalLen - KCB_END_SIGNATURE;

    while (pos + ENTRYHDR_SIZE <= endPos && steps < 4096) {
        UNPACKED_ENTRYHDR eh;
        steps++;
        ux_read_entry_hdr(pbThemeData + pos, &eh);
        pos += ENTRYHDR_SIZE;

        if (eh.usTypeNum == TMT_PARTJUMPTABLE) {
            if (pos + 5 > endPos) {
                return -1;
            }
            pos += 4; /* skip offset to first drawobj */
            BYTE cnt = pbThemeData[pos++];
            int32_t idx;
            if (cnt == 0 || pos + (DWORD)cnt * 4u > endPos) {
                return -1;
            }
            if (iPartId < 0 || iPartId >= (int)cnt) {
                idx = ux_read_i32_le(pbThemeData + pos);
            } else {
                idx = ux_read_i32_le(pbThemeData + pos + (DWORD)iPartId * 4u);
                if (idx == -1) {
                    idx = ux_read_i32_le(pbThemeData + pos);
                }
            }
            if (idx < 0 || (DWORD)idx >= endPos) {
                return -1;
            }
            pos = (DWORD)idx;
            continue;
        }

        if (eh.usTypeNum == TMT_STATEJUMPTABLE) {
            if (pos + 1 > endPos) {
                return -1;
            }
            BYTE cnt = pbThemeData[pos++];
            int32_t idx;
            if (cnt == 0 || pos + (DWORD)cnt * 4u > endPos) {
                return -1;
            }
            if (iStateId < 0 || iStateId >= (int)cnt) {
                idx = ux_read_i32_le(pbThemeData + pos);
            } else {
                idx = ux_read_i32_le(pbThemeData + pos + (DWORD)iStateId * 4u);
                if (idx == -1) {
                    idx = ux_read_i32_le(pbThemeData + pos);
                }
            }
            if (idx < 0 || (DWORD)idx >= endPos) {
                return -1;
            }
            pos = (DWORD)idx;
            continue;
        }

        if ((int)eh.usTypeNum == iTarget) {
            if (pos > 0x7FFFFFFFu) {
                return -1;
            }
            return (int32_t)pos;
        }

        if (eh.ePrimVal == TMT_JUMPTOPARENT) {
            if (pos + 4 > endPos) {
                return -1;
            }
            int32_t idx = ux_read_i32_le(pbThemeData + pos);
            if (idx == -1) {
                return -1;
            }
            if (idx < 0 || (DWORD)idx >= endPos) {
                return -1;
            }
            pos = (DWORD)idx;
            continue;
        }

        if (eh.dwDataLen > endPos - pos) {
            return -1;
        }
        pos += eh.dwDataLen;
    }

    return -1;
}

static HRESULT ux_get_property_origin(const BYTE *pbThemeData,
                                      DWORD dwTotalLen,
                                      DWORD dwSectionOffset,
                                      int iPartId,
                                      int iStateId,
                                      int iTarget,
                                      int *pOrigin)
{
    DWORD pos;
    DWORD endPos;
    int origin = PO_CLASS;
    int steps = 0;

    if (!pbThemeData || iTarget == 0 || !pOrigin) {
        return E_INVALIDARG;
    }
    if (dwTotalLen < sizeof(THEMEHDR) + KCB_END_SIGNATURE || dwSectionOffset >= dwTotalLen) {
        return E_FAIL;
    }

    pos = dwSectionOffset;
    endPos = dwTotalLen - KCB_END_SIGNATURE;

    while (pos + ENTRYHDR_SIZE <= endPos && steps < 4096) {
        UNPACKED_ENTRYHDR eh;
        steps++;
        ux_read_entry_hdr(pbThemeData + pos, &eh);
        pos += ENTRYHDR_SIZE;

        if (eh.usTypeNum == TMT_PARTJUMPTABLE) {
            if (pos + 5 > endPos) {
                return E_FAIL;
            }
            pos += 4;
            BYTE cnt = pbThemeData[pos++];
            int32_t baseIdx;
            int32_t idx;
            if (cnt == 0 || pos + (DWORD)cnt * 4u > endPos) {
                return E_FAIL;
            }
            baseIdx = ux_read_i32_le(pbThemeData + pos);
            if (iPartId <= 0 || iPartId >= (int)cnt) {
                idx = baseIdx;
            } else {
                idx = ux_read_i32_le(pbThemeData + pos + (DWORD)iPartId * 4u);
                if (idx == -1) {
                    idx = baseIdx;
                }
            }
            origin = (idx == baseIdx) ? PO_CLASS : PO_PART;
            if (idx < 0 || (DWORD)idx >= endPos) {
                return E_FAIL;
            }
            pos = (DWORD)idx;
            continue;
        }

        if (eh.usTypeNum == TMT_STATEJUMPTABLE) {
            if (pos + 1 > endPos) {
                return E_FAIL;
            }
            BYTE cnt = pbThemeData[pos++];
            int32_t baseIdx;
            int32_t idx;
            if (cnt == 0 || pos + (DWORD)cnt * 4u > endPos) {
                return E_FAIL;
            }
            baseIdx = ux_read_i32_le(pbThemeData + pos);
            if (iStateId <= 0 || iStateId >= (int)cnt) {
                idx = baseIdx;
            } else {
                idx = ux_read_i32_le(pbThemeData + pos + (DWORD)iStateId * 4u);
                if (idx == -1) {
                    idx = baseIdx;
                }
            }
            if (idx != baseIdx) {
                origin = PO_STATE;
            }
            if (idx < 0 || (DWORD)idx >= endPos) {
                return E_FAIL;
            }
            pos = (DWORD)idx;
            continue;
        }

        if (iTarget == -1 || (int)eh.usTypeNum == iTarget) {
            *pOrigin = origin;
            return S_OK;
        }

        if (eh.ePrimVal == TMT_JUMPTOPARENT) {
            if (pos + 4 > endPos) {
                return E_FAIL;
            }
            int32_t idx = ux_read_i32_le(pbThemeData + pos);
            if (idx == -1) {
                *pOrigin = PO_NOTFOUND;
                return S_OK;
            }
            if (idx < 0 || (DWORD)idx >= endPos) {
                return E_FAIL;
            }
            pos = (DWORD)idx;
            origin++;
            continue;
        }

        if (eh.dwDataLen > endPos - pos) {
            return E_FAIL;
        }
        pos += eh.dwDataLen;
    }

    return E_FAIL;
}

/* ---- Hit-testing helpers (shell/themes/uxtheme/drawhelp.cpp) ---- */

typedef WORD (*HITTESTRECTPROC)(const RECT *, int, int, POINT, WORD);

static WORD ux_ht_left(const RECT *prc, int cxMargin, int cyMargin, POINT pt, WORD wMiss)
{
    (void)cyMargin;
    return (WORD)((pt.x <= (prc->left + cxMargin)) ? HTLEFT : wMiss);
}

static WORD ux_ht_top(const RECT *prc, int cxMargin, int cyMargin, POINT pt, WORD wMiss)
{
    (void)cxMargin;
    return (WORD)((pt.y <= (prc->top + cyMargin)) ? HTTOP : wMiss);
}

static WORD ux_ht_right(const RECT *prc, int cxMargin, int cyMargin, POINT pt, WORD wMiss)
{
    (void)cyMargin;
    return (WORD)((pt.x >= (prc->right - cxMargin)) ? HTRIGHT : wMiss);
}

static WORD ux_ht_bottom(const RECT *prc, int cxMargin, int cyMargin, POINT pt, WORD wMiss)
{
    (void)cxMargin;
    return (WORD)((pt.y >= (prc->bottom - cyMargin)) ? HTBOTTOM : wMiss);
}

static WORD ux_ht_corner(HITTESTRECTPROC pfnX,
                         HITTESTRECTPROC pfnY,
                         const RECT *prc,
                         int cxMargin,
                         int cyMargin,
                         int cxMargin2,
                         int cyMargin2,
                         POINT pt,
                         WORD wHitC,
                         WORD wHitX,
                         WORD wHitY,
                         WORD wMiss)
{
    WORD wRetX = pfnX(prc, cxMargin, cyMargin, pt, wMiss);
    WORD wRetY = pfnY(prc, cxMargin, cyMargin, pt, wMiss);

    if (wMiss != wRetX && wMiss != wRetY) {
        return wHitC;
    }
    if (wMiss != wRetX) {
        wMiss = wHitX;
        if (wMiss != pfnY(prc, cxMargin2, cyMargin2, pt, wMiss)) {
            return wHitC;
        }
    } else if (wMiss != wRetY) {
        wMiss = wHitY;
        if (wMiss != pfnX(prc, cxMargin2, cyMargin2, pt, wMiss)) {
            return wHitC;
        }
    }
    return wMiss;
}

static WORD ux_ht_9grid(const RECT *prc, const MARGINS *margins, POINT pt)
{
    WORD wHit = HTCLIENT;

    if (HTLEFT == ux_ht_left(prc, margins->cxLeftWidth, 0, pt, wHit)) {
        if (HTTOP == ux_ht_top(prc, 0, margins->cyTopHeight, pt, wHit)) {
            return HTTOPLEFT;
        }
        if (HTBOTTOM == ux_ht_bottom(prc, 0, margins->cyBottomHeight, pt, wHit)) {
            return HTBOTTOMLEFT;
        }
        return HTLEFT;
    } else if (HTRIGHT == ux_ht_right(prc, margins->cxRightWidth, 0, pt, wHit)) {
        if (HTTOP == ux_ht_top(prc, 0, margins->cyTopHeight, pt, wHit)) {
            return HTTOPRIGHT;
        }
        if (HTBOTTOM == ux_ht_bottom(prc, 0, margins->cyBottomHeight, pt, wHit)) {
            return HTBOTTOMRIGHT;
        }
        return HTRIGHT;
    } else if (HTTOP == ux_ht_top(prc, 0, margins->cyTopHeight, pt, wHit)) {
        return HTTOP;
    } else if (HTBOTTOM == ux_ht_bottom(prc, 0, margins->cyBottomHeight, pt, wHit)) {
        return HTBOTTOM;
    }
    return wHit;
}

static WORD ux_ht_resizing_rect(DWORD dwHTFlags, const RECT *prc, POINT pt, WORD w9GridHit, WORD wMiss)
{
    WORD wHit = wMiss;
    BOOL fTestLeft = (dwHTFlags & HTTB_RESIZINGBORDER_LEFT) != 0;
    BOOL fTestTop = (dwHTFlags & HTTB_RESIZINGBORDER_TOP) != 0;
    BOOL fTestRight = (dwHTFlags & HTTB_RESIZINGBORDER_RIGHT) != 0;
    BOOL fTestBottom = (dwHTFlags & HTTB_RESIZINGBORDER_BOTTOM) != 0;
    BOOL fTestCaption = (dwHTFlags & HTTB_CAPTION) != 0;

    switch (w9GridHit) {
        case HTLEFT:
            if (fTestLeft) {
                if ((fTestTop && (wHit = ux_ht_corner(ux_ht_left, ux_ht_top, prc,
                        DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                        pt, HTTOPLEFT, HTLEFT, HTTOP, wMiss)) != HTLEFT) ||
                    (fTestBottom && (wHit = ux_ht_corner(ux_ht_left, ux_ht_bottom, prc,
                        DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                        pt, HTBOTTOMLEFT, HTLEFT, HTBOTTOM, wMiss)) != HTLEFT)) {
                    break;
                }
                wHit = ux_ht_left(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            }
            break;
        case HTTOP:
            if (fTestCaption) {
                wHit = wMiss = HTCAPTION;
            }
            if (fTestTop) {
                if ((fTestLeft && (wHit = ux_ht_corner(ux_ht_left, ux_ht_top, prc,
                        DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                        pt, HTTOPLEFT, HTLEFT, HTTOP, wMiss)) != HTTOP) ||
                    (fTestRight && (wHit = ux_ht_corner(ux_ht_right, ux_ht_top, prc,
                        DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                        pt, HTTOPRIGHT, HTRIGHT, HTTOP, wMiss)) != HTTOP)) {
                    break;
                }
                wHit = ux_ht_top(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            }
            break;
        case HTRIGHT:
            if (fTestRight) {
                if ((fTestTop && (wHit = ux_ht_corner(ux_ht_right, ux_ht_top, prc,
                        DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                        pt, HTTOPRIGHT, HTRIGHT, HTTOP, wMiss)) != HTRIGHT) ||
                    (fTestBottom && (wHit = ux_ht_corner(ux_ht_right, ux_ht_bottom, prc,
                        DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                        pt, HTBOTTOMRIGHT, HTRIGHT, HTBOTTOM, wMiss)) != HTRIGHT)) {
                    break;
                }
                wHit = ux_ht_right(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            }
            break;
        case HTBOTTOM:
            if (fTestBottom) {
                if ((fTestLeft && (wHit = ux_ht_corner(ux_ht_left, ux_ht_bottom, prc,
                        DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                        pt, HTBOTTOMLEFT, HTLEFT, HTBOTTOM, wMiss)) != HTBOTTOM) ||
                    (fTestRight && (wHit = ux_ht_corner(ux_ht_right, ux_ht_bottom, prc,
                        DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                        pt, HTBOTTOMRIGHT, HTRIGHT, HTBOTTOM, wMiss)) != HTBOTTOM)) {
                    break;
                }
                wHit = ux_ht_bottom(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            }
            break;
        case HTTOPLEFT:
            if (fTestCaption) {
                wHit = wMiss = HTCAPTION;
            }
            if (fTestTop && fTestLeft) {
                wHit = ux_ht_corner(ux_ht_left, ux_ht_top, prc,
                    DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                    pt, HTTOPLEFT, HTLEFT, HTTOP, wMiss);
            } else if (fTestLeft) {
                wHit = ux_ht_left(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            } else if (fTestTop) {
                wHit = ux_ht_top(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            }
            break;
        case HTTOPRIGHT:
            if (fTestCaption) {
                wHit = wMiss = HTCAPTION;
            }
            if (fTestTop && fTestRight) {
                wHit = ux_ht_corner(ux_ht_right, ux_ht_top, prc,
                    DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                    pt, HTTOPRIGHT, HTRIGHT, HTTOP, wMiss);
            } else if (fTestRight) {
                wHit = ux_ht_right(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            } else if (fTestTop) {
                wHit = ux_ht_top(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            }
            break;
        case HTBOTTOMLEFT:
            if (fTestBottom && fTestLeft) {
                wHit = ux_ht_corner(ux_ht_left, ux_ht_bottom, prc,
                    DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                    pt, HTBOTTOMLEFT, HTLEFT, HTBOTTOM, wMiss);
            } else if (fTestLeft) {
                wHit = ux_ht_left(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            } else if (fTestBottom) {
                wHit = ux_ht_bottom(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            }
            break;
        case HTBOTTOMRIGHT:
            if (fTestBottom && fTestRight) {
                wHit = ux_ht_corner(ux_ht_right, ux_ht_bottom, prc,
                    DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, DEFAULT_CX_RESIZEPAD, DEFAULT_CY_RESIZEPAD,
                    pt, HTBOTTOMRIGHT, HTRIGHT, HTBOTTOM, wMiss);
            } else if (fTestRight) {
                wHit = ux_ht_right(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            } else if (fTestBottom) {
                wHit = ux_ht_bottom(prc, DEFAULT_CX_RESIZE, DEFAULT_CY_RESIZE, pt, wMiss);
            }
            break;
        default:
            break;
    }

    return wHit;
}

/* ---- Exported uxtheme API ---- */

/* Core theme file validation (CUxThemeFile::ValidateThemeData) */
WASM_EXPORT HRESULT ValidateThemeData(const BYTE *pbData, DWORD cbData, BOOL fFullCheck)
{
    return ux_validate_theme_bytes(pbData, cbData, fFullCheck);
}

/* Core theme file checksum (CUxThemeFile::DataCheckSum) */
WASM_EXPORT DWORD ThemeDataCheckSum(const BYTE *pbData, DWORD cbData)
{
    return ux_data_checksum(pbData, cbData);
}

/* Theme section flag queries (CUxThemeFile::IsReady/IsGlobal/HasStockObjects) */
WASM_EXPORT BOOL IsThemeDataReady(const BYTE *pbData, DWORD cbData)
{
    if (!pbData || cbData < sizeof(THEMEHDR)) {
        return FALSE;
    }
    return (((const THEMEHDR *)pbData)->dwFlags & SECTION_READY) != 0 ? TRUE : FALSE;
}

WASM_EXPORT BOOL IsThemeDataGlobal(const BYTE *pbData, DWORD cbData)
{
    if (!pbData || cbData < sizeof(THEMEHDR)) {
        return FALSE;
    }
    return (((const THEMEHDR *)pbData)->dwFlags & SECTION_GLOBAL) != 0 ? TRUE : FALSE;
}

WASM_EXPORT BOOL ThemeDataHasStockObjects(const BYTE *pbData, DWORD cbData)
{
    if (!pbData || cbData < sizeof(THEMEHDR)) {
        return FALSE;
    }
    return (((const THEMEHDR *)pbData)->dwFlags & SECTION_HASSTOCKOBJECTS) != 0 ? TRUE : FALSE;
}

/* Register an in-memory compiled theme blob (from a real .msstyles section) */
WASM_EXPORT HRESULT SetActiveThemeData(const BYTE *pbData, DWORD cbData)
{
    if (!pbData || cbData == 0) {
        g_pbActiveTheme = NULL;
        g_dwActiveThemeLen = 0;
        g_fThemeActive = FALSE;
        return S_OK;
    }
    HRESULT hr = ux_validate_theme_bytes(pbData, cbData, TRUE);
    if (hr != S_OK) {
        return hr;
    }
    g_pbActiveTheme = pbData;
    g_dwActiveThemeLen = ((const THEMEHDR *)pbData)->dwTotalLength;
    g_fThemeActive = TRUE;
    return S_OK;
}

/* MatchThemeClass (shell/themes/uxtheme/info.cpp) */
WASM_EXPORT HRESULT MatchThemeClass(const WCHAR *pszAppName,
                                    const WCHAR *pszClassId,
                                    const BYTE *pbThemeData,
                                    DWORD dwTotalLen,
                                    int32_t *piOffset,
                                    int32_t *piClassNameOffset)
{
    int len = ux_wstrlen(pszClassId);
    return ux_match_class_n(pszAppName, pszClassId, len, pbThemeData, dwTotalLen,
                            piOffset, piClassNameOffset);
}

/* OpenThemeData / CloseThemeData */
WASM_EXPORT HTHEME OpenThemeData(HWND hwnd, const WCHAR *pszClassList)
{
    const WCHAR *p;
    int32_t sectionOff = 0;
    int32_t classNameOff = 0;
    HRESULT hr = HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    int i;

    if (!g_fThemeActive || !g_pbActiveTheme || !pszClassList) {
        g_dwLastError = ERROR_NOT_FOUND;
        return 0;
    }
    if ((g_dwAppProps & STAP_ALLOW_CONTROLS) == 0) {
        g_dwLastError = ERROR_NOT_FOUND;
        return 0;
    }

    p = pszClassList;
    while (*p != 0) {
        const WCHAR *start = p;
        while (*p != 0 && *p != (WCHAR)';') {
            p++;
        }
        int segLen = (int)(p - start);
        if (segLen > 0) {
            hr = ux_match_class_n(NULL, start, segLen, g_pbActiveTheme,
                                  g_dwActiveThemeLen, &sectionOff, &classNameOff);
            if (hr == S_OK) {
                break;
            }
        }
        if (*p == (WCHAR)';') {
            p++;
        }
    }

    if (hr != S_OK) {
        g_dwLastError = ERROR_NOT_FOUND;
        return 0;
    }

    for (i = 0; i < MAX_THEME_HANDLES; i++) {
        if (!g_handles[i].inUse) {
            UXTHEME_OBJ *obj = &g_handles[i];
            int32_t idx;
            obj->inUse = TRUE;
            obj->dwFlags = 0;
            obj->hwnd = hwnd;
            obj->pbThemeData = g_pbActiveTheme;
            obj->dwTotalLength = g_dwActiveThemeLen;
            obj->dwSectionOffset = (DWORD)sectionOff;
            obj->iClassNameOffset = classNameOff;
            obj->fNoDraw = FALSE;
            obj->iBorderType = BT_RECT;
            obj->iBorderSize = 1;
            obj->iFillType = FT_SOLID;

            idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                                     obj->dwSectionOffset, 0, 0, TMT_BGTYPE);
            if (idx >= 0 && (DWORD)idx + 4u <= obj->dwTotalLength) {
                if (ux_read_i32_le(obj->pbThemeData + idx) == BT_NONE) {
                    obj->fNoDraw = TRUE;
                }
            }
            idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                                     obj->dwSectionOffset, 0, 0, TMT_BORDERTYPE);
            if (idx >= 0 && (DWORD)idx + 4u <= obj->dwTotalLength) {
                obj->iBorderType = ux_read_i32_le(obj->pbThemeData + idx);
            }
            idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                                     obj->dwSectionOffset, 0, 0, TMT_BORDERSIZE);
            if (idx >= 0 && (DWORD)idx + 4u <= obj->dwTotalLength) {
                obj->iBorderSize = ux_read_i32_le(obj->pbThemeData + idx);
            }
            idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                                     obj->dwSectionOffset, 0, 0, TMT_FILLTYPE);
            if (idx >= 0 && (DWORD)idx + 4u <= obj->dwTotalLength) {
                obj->iFillType = ux_read_i32_le(obj->pbThemeData + idx);
            }
            idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                                     obj->dwSectionOffset, 0, 0, TMT_CONTENTMARGINS);
            if (idx >= 0 && (DWORD)idx + 16u <= obj->dwTotalLength) {
                obj->contentMargins.cxLeftWidth = ux_read_i32_le(obj->pbThemeData + idx);
                obj->contentMargins.cxRightWidth = ux_read_i32_le(obj->pbThemeData + idx + 4);
                obj->contentMargins.cyTopHeight = ux_read_i32_le(obj->pbThemeData + idx + 8);
                obj->contentMargins.cyBottomHeight = ux_read_i32_le(obj->pbThemeData + idx + 12);
            } else {
                obj->contentMargins.cxLeftWidth = obj->iBorderSize;
                obj->contentMargins.cxRightWidth = obj->iBorderSize;
                obj->contentMargins.cyTopHeight = obj->iBorderSize;
                obj->contentMargins.cyBottomHeight = obj->iBorderSize;
            }

            if (hwnd != 0) {
                UXWND_STATE *ws = ux_find_wnd(hwnd, TRUE);
                if (ws) {
                    ws->hTheme = (HTHEME)(i + 1);
                }
            }
            g_dwLastError = 0;
            return (HTHEME)(i + 1);
        }
    }

    g_dwLastError = ERROR_NOT_FOUND;
    return 0;
}

WASM_EXPORT HRESULT CloseThemeData(HTHEME hTheme)
{
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    if (!obj) {
        return E_HANDLE;
    }
    if (obj->hwnd != 0) {
        UXWND_STATE *ws = ux_find_wnd(obj->hwnd, FALSE);
        if (ws && ws->hTheme == hTheme) {
            ws->hTheme = 0;
        }
    }
    obj->inUse = FALSE;
    obj->pbThemeData = NULL;
    obj->dwTotalLength = 0;
    obj->dwSectionOffset = 0;
    return S_OK;
}

/* Theme control & status */
WASM_EXPORT BOOL IsThemeActive(void)
{
    return g_fThemeActive;
}

WASM_EXPORT BOOL IsAppThemed(void)
{
    return (g_fThemeActive && (g_dwAppProps & STAP_ALLOW_CONTROLS) != 0) ? TRUE : FALSE;
}

WASM_EXPORT DWORD GetThemeAppProperties(void)
{
    return g_dwAppProps;
}

WASM_EXPORT void SetThemeAppProperties(DWORD dwFlags)
{
    g_dwAppProps = dwFlags;
}

WASM_EXPORT HRESULT EnableTheming(BOOL fEnable)
{
    if (fEnable && !g_pbActiveTheme) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }
    g_fThemeActive = fEnable ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT HTHEME GetWindowTheme(HWND hwnd)
{
    UXWND_STATE *ws = ux_find_wnd(hwnd, FALSE);
    return ws ? ws->hTheme : 0;
}

WASM_EXPORT HRESULT EnableThemeDialogTexture(HWND hwnd, DWORD dwFlags)
{
    UXWND_STATE *ws;
    if (hwnd == 0) {
        return E_INVALIDARG;
    }
    ws = ux_find_wnd(hwnd, TRUE);
    if (!ws) {
        return E_OUTOFMEMORY;
    }
    if (dwFlags & ETDT_DISABLE) {
        ws->dwDialogTextureFlags = 0;
    } else {
        ws->dwDialogTextureFlags = dwFlags;
    }
    return S_OK;
}

WASM_EXPORT BOOL IsThemeDialogTextureEnabled(HWND hwnd)
{
    UXWND_STATE *ws = ux_find_wnd(hwnd, FALSE);
    if (!ws) {
        return FALSE;
    }
    return (ws->dwDialogTextureFlags & ETDT_ENABLE) != 0 ? TRUE : FALSE;
}

WASM_EXPORT DWORD UxThemeGetLastError(void)
{
    return g_dwLastError;
}

/* Property getters (shell/themes/uxtheme/render.cpp + wrapper.cpp) */
WASM_EXPORT HRESULT GetThemePropertyOrigin(HTHEME hTheme, int iPartId, int iStateId,
                                           int iPropId, int *pOrigin)
{
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    if (!pOrigin) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    return ux_get_property_origin(obj->pbThemeData, obj->dwTotalLength,
                                  obj->dwSectionOffset, iPartId, iStateId, iPropId, pOrigin);
}

WASM_EXPORT BOOL IsThemePartDefined(HTHEME hTheme, int iPartId, int iStateId)
{
    int origin = PO_NOTFOUND;
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    if (!obj) {
        g_dwLastError = 6;
        return FALSE;
    }
    HRESULT hr = ux_get_property_origin(obj->pbThemeData, obj->dwTotalLength,
                                        obj->dwSectionOffset, iPartId, iStateId, -1, &origin);
    if (hr != S_OK) {
        g_dwLastError = (DWORD)(hr & 0xFFFFu);
        return FALSE;
    }
    g_dwLastError = 0;
    if (iStateId != 0) {
        return origin == PO_STATE ? TRUE : FALSE;
    }
    return origin == PO_PART ? TRUE : FALSE;
}

WASM_EXPORT HRESULT GetThemeColor(HTHEME hTheme, int iPartId, int iStateId,
                                  int iPropId, COLORREF *pColor)
{
    int32_t idx;
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    if (!pColor) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                             obj->dwSectionOffset, iPartId, iStateId, iPropId);
    if (idx < 0 || (DWORD)idx + 4u > obj->dwTotalLength) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }
    *pColor = ux_read_u32_le(obj->pbThemeData + idx);
    return S_OK;
}

WASM_EXPORT HRESULT GetThemeBool(HTHEME hTheme, int iPartId, int iStateId,
                                 int iPropId, BOOL *pfVal)
{
    int32_t idx;
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    if (!pfVal) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                             obj->dwSectionOffset, iPartId, iStateId, iPropId);
    if (idx < 0 || (DWORD)idx + 1u > obj->dwTotalLength) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }
    *pfVal = obj->pbThemeData[idx] ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT GetThemeInt(HTHEME hTheme, int iPartId, int iStateId,
                                int iPropId, int *piVal)
{
    int32_t idx;
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    if (!piVal) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                             obj->dwSectionOffset, iPartId, iStateId, iPropId);
    if (idx < 0 || (DWORD)idx + 4u > obj->dwTotalLength) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }
    *piVal = ux_read_i32_le(obj->pbThemeData + idx);
    return S_OK;
}

WASM_EXPORT HRESULT GetThemeEnumValue(HTHEME hTheme, int iPartId, int iStateId,
                                      int iPropId, int *piVal)
{
    return GetThemeInt(hTheme, iPartId, iStateId, iPropId, piVal);
}

WASM_EXPORT HRESULT GetThemePosition(HTHEME hTheme, int iPartId, int iStateId,
                                     int iPropId, POINT *ppt)
{
    int32_t idx;
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    if (!ppt) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                             obj->dwSectionOffset, iPartId, iStateId, iPropId);
    if (idx < 0 || (DWORD)idx + 8u > obj->dwTotalLength) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }
    ppt->x = ux_read_i32_le(obj->pbThemeData + idx);
    ppt->y = ux_read_i32_le(obj->pbThemeData + idx + 4);
    return S_OK;
}

WASM_EXPORT HRESULT GetThemeMargins(HTHEME hTheme, HDC hdc, int iPartId, int iStateId,
                                    int iPropId, const RECT *prc, MARGINS *pMargins)
{
    int32_t idx;
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    (void)hdc;
    (void)prc;
    if (!pMargins) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                             obj->dwSectionOffset, iPartId, iStateId, iPropId);
    if (idx < 0 || (DWORD)idx + 16u > obj->dwTotalLength) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }
    pMargins->cxLeftWidth = ux_read_i32_le(obj->pbThemeData + idx);
    pMargins->cxRightWidth = ux_read_i32_le(obj->pbThemeData + idx + 4);
    pMargins->cyTopHeight = ux_read_i32_le(obj->pbThemeData + idx + 8);
    pMargins->cyBottomHeight = ux_read_i32_le(obj->pbThemeData + idx + 12);
    return S_OK;
}

WASM_EXPORT HRESULT GetThemeRect(HTHEME hTheme, int iPartId, int iStateId,
                                 int iPropId, RECT *pRect)
{
    int32_t idx;
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    if (!pRect) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                             obj->dwSectionOffset, iPartId, iStateId, iPropId);
    if (idx < 0 || (DWORD)idx + 16u > obj->dwTotalLength) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }
    pRect->left = ux_read_i32_le(obj->pbThemeData + idx);
    pRect->top = ux_read_i32_le(obj->pbThemeData + idx + 4);
    pRect->right = ux_read_i32_le(obj->pbThemeData + idx + 8);
    pRect->bottom = ux_read_i32_le(obj->pbThemeData + idx + 12);
    return S_OK;
}

WASM_EXPORT HRESULT GetThemeIntList(HTHEME hTheme, int iPartId, int iStateId,
                                    int iPropId, INTLIST *pIntList)
{
    int32_t idx;
    int iCount;
    int i;
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    if (!pIntList) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                             obj->dwSectionOffset, iPartId, iStateId, iPropId);
    if (idx < 0 || (DWORD)idx + 4u > obj->dwTotalLength) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }
    iCount = ux_read_i32_le(obj->pbThemeData + idx);
    if (iCount < 0 || iCount > MAX_INTLIST_COUNT ||
        (DWORD)idx + 4u + (DWORD)iCount * 4u > obj->dwTotalLength) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }
    pIntList->iValueCount = iCount;
    for (i = 0; i < iCount; i++) {
        pIntList->iValues[i] = ux_read_i32_le(obj->pbThemeData + idx + 4 + i * 4);
    }
    return S_OK;
}

WASM_EXPORT HRESULT GetThemeString(HTHEME hTheme, int iPartId, int iStateId,
                                   int iPropId, WCHAR *pszBuff, int cchMaxBuffChars)
{
    int32_t idx;
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    if (!pszBuff || cchMaxBuffChars <= 0) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                             obj->dwSectionOffset, iPartId, iStateId, iPropId);
    if (idx < 4 || (DWORD)idx >= obj->dwTotalLength) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }
    return ux_wstrcpy_n(pszBuff, (const WCHAR *)(obj->pbThemeData + idx), cchMaxBuffChars);
}

/* CBorderFill helpers (shell/themes/uxtheme/borderfill.cpp) */
WASM_EXPORT BOOL BorderFillKeyProperty(int iPropId)
{
    switch (iPropId) {
        case TMT_BGTYPE:
        case TMT_BORDERSIZE:
        case TMT_ROUNDCORNERWIDTH:
        case TMT_ROUNDCORNERHEIGHT:
        case TMT_GRADIENTRATIO1:
        case TMT_GRADIENTRATIO2:
        case TMT_GRADIENTRATIO3:
        case TMT_GRADIENTRATIO4:
        case TMT_GRADIENTRATIO5:
        case TMT_CONTENTMARGINS:
        case TMT_BORDERCOLOR:
        case TMT_FILLCOLOR:
        case TMT_GRADIENTCOLOR1:
        case TMT_GRADIENTCOLOR2:
        case TMT_GRADIENTCOLOR3:
        case TMT_GRADIENTCOLOR4:
        case TMT_GRADIENTCOLOR5:
        case TMT_BORDERTYPE:
        case TMT_FILLTYPE:
            return TRUE;
        default:
            return FALSE;
    }
}

WASM_EXPORT BOOL IsThemeBackgroundPartiallyTransparent(HTHEME hTheme, int iPartId, int iStateId)
{
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    int32_t idx;
    if (!obj) {
        g_dwLastError = 6;
        return FALSE;
    }
    idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                             obj->dwSectionOffset, iPartId, iStateId, TMT_BORDERTYPE);
    if (idx >= 0 && (DWORD)idx + 4u <= obj->dwTotalLength) {
        if (ux_read_i32_le(obj->pbThemeData + idx) != BT_RECT) {
            return TRUE;
        }
    } else if (obj->iBorderType != BT_RECT) {
        return TRUE;
    }
    return obj->fNoDraw ? TRUE : FALSE;
}

WASM_EXPORT HRESULT GetThemeBackgroundContentRect(HTHEME hTheme, HDC hdc, int iPartId,
                                                  int iStateId, const RECT *pBoundingRect,
                                                  RECT *pContentRect)
{
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    MARGINS margins;
    HRESULT hr;
    if (!pBoundingRect || !pContentRect) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    hr = GetThemeMargins(hTheme, hdc, iPartId, iStateId, TMT_CONTENTMARGINS, NULL, &margins);
    if (hr != S_OK) {
        margins = obj->contentMargins;
    }
    pContentRect->left = pBoundingRect->left + margins.cxLeftWidth;
    pContentRect->top = pBoundingRect->top + margins.cyTopHeight;
    pContentRect->right = pBoundingRect->right - margins.cxRightWidth;
    pContentRect->bottom = pBoundingRect->bottom - margins.cyBottomHeight;
    return S_OK;
}

WASM_EXPORT HRESULT GetThemeBackgroundExtent(HTHEME hTheme, HDC hdc, int iPartId,
                                             int iStateId, const RECT *pContentRect,
                                             RECT *pExtentRect)
{
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    MARGINS margins;
    HRESULT hr;
    if (!pContentRect || !pExtentRect) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    hr = GetThemeMargins(hTheme, hdc, iPartId, iStateId, TMT_CONTENTMARGINS, NULL, &margins);
    if (hr != S_OK) {
        margins = obj->contentMargins;
    }
    pExtentRect->left = pContentRect->left - margins.cxLeftWidth;
    pExtentRect->top = pContentRect->top - margins.cyTopHeight;
    pExtentRect->right = pContentRect->right + margins.cxRightWidth;
    pExtentRect->bottom = pContentRect->bottom + margins.cyBottomHeight;
    return S_OK;
}

WASM_EXPORT HRESULT GetThemePartSize(HTHEME hTheme, HDC hdc, int iPartId, int iStateId,
                                     const RECT *prc, int eSize, SIZE *psz)
{
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    int borderSize;
    int32_t idx;
    (void)hdc;
    (void)prc;
    if (!psz) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    borderSize = obj->iBorderSize;
    idx = ux_get_value_index(obj->pbThemeData, obj->dwTotalLength,
                             obj->dwSectionOffset, iPartId, iStateId, TMT_BORDERSIZE);
    if (idx >= 0 && (DWORD)idx + 4u <= obj->dwTotalLength) {
        borderSize = ux_read_i32_le(obj->pbThemeData + idx);
    }
    if (eSize == TS_MIN) {
        int m = borderSize * 2;
        psz->cx = m > 1 ? m : 1;
        psz->cy = m > 1 ? m : 1;
        return S_OK;
    }
    if (eSize == TS_TRUE) {
        psz->cx = borderSize * 2 + 1;
        psz->cy = borderSize * 2 + 1;
        return S_OK;
    }
    return E_INVALIDARG;
}

/* Hit-testing API (shell/themes/uxtheme/drawhelp.cpp) */
WASM_EXPORT WORD HitTest9Grid(const RECT *prc, const MARGINS *margins, int ptX, int ptY)
{
    POINT pt;
    pt.x = ptX;
    pt.y = ptY;
    if (!prc || !margins) {
        return HTNOWHERE;
    }
    return ux_ht_9grid(prc, margins, pt);
}

WASM_EXPORT WORD HitTestRect(DWORD dwHTFlags, const RECT *prc, const MARGINS *margins, int ptX, int ptY)
{
    WORD wHit = HTNOWHERE;
    POINT pt;
    pt.x = ptX;
    pt.y = ptY;

    if (!prc || !margins) {
        return HTNOWHERE;
    }

    if (ux_pt_in_rect(prc, pt)) {
        wHit = ux_ht_9grid(prc, margins, pt);
        if (wHit != HTCLIENT) {
            if (dwHTFlags & HTTB_RESIZINGBORDER) {
                wHit = ux_ht_resizing_rect(dwHTFlags, prc, pt, wHit, HTBORDER);
            } else if (dwHTFlags & (HTTB_CAPTION | HTTB_FIXEDBORDER)) {
                switch (wHit) {
                    case HTTOP:
                    case HTTOPLEFT:
                    case HTTOPRIGHT:
                        wHit = (WORD)((dwHTFlags & HTTB_CAPTION) ? HTCAPTION : HTBORDER);
                        break;
                    default:
                        wHit = HTBORDER;
                        break;
                }
            }
        }
    }
    return wHit;
}

WASM_EXPORT HRESULT HitTestThemeBackground(HTHEME hTheme, HDC hdc, int iPartId, int iStateId,
                                           DWORD dwOptions, const RECT *pRect, HRGN hrgn,
                                           int ptX, int ptY, WORD *pwHitTestCode)
{
    UXTHEME_OBJ *obj = ux_handle_obj(hTheme);
    MARGINS margins;
    HRESULT hr;
    (void)hrgn;
    if (!pRect || !pwHitTestCode) {
        return E_INVALIDARG;
    }
    if (!obj) {
        return E_HANDLE;
    }
    hr = GetThemeMargins(hTheme, hdc, iPartId, iStateId, TMT_CONTENTMARGINS, NULL, &margins);
    if (hr != S_OK) {
        margins = obj->contentMargins;
    }
    *pwHitTestCode = HitTestRect(dwOptions, pRect, &margins, ptX, ptY);
    return S_OK;
}

/* Color match & rect helpers (shell/themes/uxtheme/rgn.cpp) */
WASM_EXPORT BOOL IsColorMatch(COLORREF rgb1, COLORREF rgb2, int nTolerance)
{
    if (nTolerance == 0) {
        return ((rgb1 << 8) == (rgb2 << 8)) ? TRUE : FALSE;
    }
    return (ux_abs((int)GetRValue(rgb1) - (int)GetRValue(rgb2)) <= nTolerance &&
            ux_abs((int)GetGValue(rgb1) - (int)GetGValue(rgb2)) <= nTolerance &&
            ux_abs((int)GetBValue(rgb1) - (int)GetBValue(rgb2)) <= nTolerance) ? TRUE : FALSE;
}

WASM_EXPORT COLORREF LerpGradientColor(COLORREF color1, COLORREF color2, int pos, int radius)
{
    int r1, g1, b1, r2, g2, b2, r, g, b;
    if (radius <= 0) {
        return color1;
    }
    if (pos <= 0) {
        return color1;
    }
    if (pos >= radius) {
        return color2;
    }
    r1 = GetRValue(color1);
    g1 = GetGValue(color1);
    b1 = GetBValue(color1);
    r2 = GetRValue(color2);
    g2 = GetGValue(color2);
    b2 = GetBValue(color2);
    r = (r2 * pos + r1 * (radius - pos)) / radius;
    g = (g2 * pos + g1 * (radius - pos)) / radius;
    b = (b2 * pos + b1 * (radius - pos)) / radius;
    return RGB(r, g, b);
}

/* System metric getters (GetThemeSysColor / GetThemeSysSize / GetThemeSysBool / GetThemeSysInt) */
WASM_EXPORT COLORREF GetThemeSysColor(HTHEME hTheme, int iColorID)
{
    (void)hTheme;
    if (iColorID < 0 || iColorID >= TM_COLORCOUNT) {
        g_dwLastError = 87;
        return 0;
    }
    g_dwLastError = 0;
    return g_defaultSysColors[iColorID];
}

WASM_EXPORT int GetThemeSysSize(HTHEME hTheme, int iSizeID)
{
    (void)hTheme;
    if (iSizeID < TMT_FIRSTSIZE || iSizeID > TMT_LASTSIZE) {
        g_dwLastError = 87;
        return 0;
    }
    g_dwLastError = 0;
    return g_defaultSysSizes[iSizeID - TMT_FIRSTSIZE];
}

WASM_EXPORT BOOL GetThemeSysBool(HTHEME hTheme, int iBoolID)
{
    (void)hTheme;
    if (iBoolID == TMT_FLATMENUS) {
        g_dwLastError = 0;
        return g_fThemeActive ? TRUE : FALSE;
    }
    g_dwLastError = 87;
    return FALSE;
}

WASM_EXPORT HRESULT GetThemeSysInt(HTHEME hTheme, int iIntID, int *piValue)
{
    (void)hTheme;
    if (!piValue) {
        return E_INVALIDARG;
    }
    if (iIntID == TMT_MINCOLORDEPTH) {
        *piValue = 16;
        return S_OK;
    }
    return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
}

WASM_EXPORT HRESULT GetCurrentThemeName(WCHAR *pszThemeFileName, int cchMaxNameChars,
                                        WCHAR *pszColorBuff, int cchMaxColorChars,
                                        WCHAR *pszSizeBuff, int cchMaxSizeChars)
{
    const THEMEHDR *hdr;
    if (!g_fThemeActive || !g_pbActiveTheme || g_dwActiveThemeLen < sizeof(THEMEHDR)) {
        return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
    }
    hdr = (const THEMEHDR *)g_pbActiveTheme;
    if (pszThemeFileName && cchMaxNameChars > 0) {
        const WCHAR *s = ux_theme_string(g_pbActiveTheme, g_dwActiveThemeLen,
                                         (DWORD)hdr->iDllNameOffset);
        ux_wstrcpy_n(pszThemeFileName, s ? s : (const WCHAR *)L"", cchMaxNameChars);
    }
    if (pszColorBuff && cchMaxColorChars > 0) {
        const WCHAR *s = ux_theme_string(g_pbActiveTheme, g_dwActiveThemeLen,
                                         (DWORD)hdr->iColorParamOffset);
        ux_wstrcpy_n(pszColorBuff, s ? s : (const WCHAR *)L"", cchMaxColorChars);
    }
    if (pszSizeBuff && cchMaxSizeChars > 0) {
        const WCHAR *s = ux_theme_string(g_pbActiveTheme, g_dwActiveThemeLen,
                                         (DWORD)hdr->iSizeParamOffset);
        ux_wstrcpy_n(pszSizeBuff, s ? s : (const WCHAR *)L"", cchMaxSizeChars);
    }
    return S_OK;
}
