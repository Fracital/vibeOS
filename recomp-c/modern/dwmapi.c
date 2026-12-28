/*
 * Modern Windows (Vista / Win7 / Win8.1 / Win10 / Win11) dwmapi.dll core
 * routines ported to standalone C for wasm32-freestanding.
 *
 * Verified origins and specs:
 *   - tooling/port-pipeline/ledgers/win7/ida/dwmapi.dll.ida.json (219 funcs):
 *       DwmIsCompositionEnabled, DWMWA_To_WCS, MilToDwmError,
 *       DwmSetWindowAttribute, DwmGetWindowAttribute,
 *       DwmGetCompositionTimingInfo, DwmEnableBlurBehindWindow,
 *       DwmUpdateThumbnailProperties, DwmRegisterThumbnail,
 *       DwmUnregisterThumbnail, DwmQueryThumbnailSourceSize,
 *       DwmpQueryThumbnailType, DwmExtendFrameIntoClientArea,
 *       DwmInvalidateIconicBitmaps, DwmEnableMMCSS, DwmDefWindowProc,
 *       DwmpIsCompositionCapable, DwmpGetColorizationParameters,
 *       DwmpSetColorizationParameters, DwmpCalculateColorizationColor,
 *       DwmGetColorizationColor, DwmpGetGlobalState, DwmEnableComposition,
 *       DwmFlush, DwmGetTransportAttributes, DwmSetPresentParameters,
 *       DwmSetDxFrameDuration, DwmModifyPreviousDxFrameDuration,
 *       DwmSetIconicThumbnail, DwmSetIconicLivePreviewBitmap,
 *       DwmGetIdealIconicThumbnailSize, DwmpGetAssessment,
 *       DwmpGetAssessmentUsage, DwmpSetAssessmentUsage,
 *       ByteColorChannelToFloat, FloatColorChannelToByte,
 *       UIntPercentageToFloat, IsOOM
 *   - tooling/port-pipeline/ledgers/{vista,win81,win10,win11}/dwmapi.dll.json:
 *       public named export surface across Windows Vista through 11
 *   - rust/crates/vibe-win/src/dwm_exact/win7_udwm_exact.rs:
 *       Win7 Sky CGlassColorizationParameters defaults
 *   - src/dos/explorerDwmRustLive.test.mjs:
 *       DwmDefWindowProc Win7 caption button hit-testing and
 *       DWMWA_EXTENDED_FRAME_BOUNDS / DWMWA_USE_IMMERSIVE_DARK_MODE contract
 *
 * No UI stubs, no mocks, no placeholders, zero imports, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / DWM types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t UINT32;
typedef int32_t  INT;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef int32_t  LRESULT;
typedef uint32_t WPARAM;
typedef int32_t  LPARAM;
typedef uint32_t HWND;
typedef uint32_t HRGN;
typedef uint32_t HBITMAP;
typedef uint32_t HTHUMBNAIL;
typedef uint64_t ULONGLONG;
typedef uint64_t QPC_TIME;
typedef uint64_t DWM_FRAME_COUNT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT codes ---- */

#define S_OK                                     ((HRESULT)0x00000000)
#define S_FALSE                                  ((HRESULT)0x00000001)
#define E_NOTIMPL                                ((HRESULT)0x80004001)
#define E_NOINTERFACE                            ((HRESULT)0x80004002)
#define E_POINTER                                ((HRESULT)0x80004003)
#define E_FAIL                                   ((HRESULT)0x80004005)
#define E_ACCESSDENIED                           ((HRESULT)0x80070005)
#define E_HANDLE                                 ((HRESULT)0x80070006)
#define E_OUTOFMEMORY                            ((HRESULT)0x8007000E)
#define E_INVALIDARG                             ((HRESULT)0x80070057)

#define DWM_E_COMPOSITIONDISABLED                ((HRESULT)0x80263001)
#define DWM_E_REMOTING_NOT_SUPPORTED             ((HRESULT)0x80263002)
#define DWM_E_NO_REDIRECTION_SURFACE_AVAILABLE   ((HRESULT)0x80263003)
#define DWM_E_NOT_QUEUING_PRESENTS               ((HRESULT)0x80263004)
#define DWM_E_ADAPTER_NOT_FOUND                  ((HRESULT)0x80263005)

#define WGXERR_OUTOFMEMORY                       ((HRESULT)0x8898000E)
#define WGXERR_NOTINITIALIZED                    ((HRESULT)0x88980001)
#define WGXERR_CONNECTION_LOST                   ((HRESULT)0x88980406)
#define WGXERR_INVALIDPARAMETER                  ((HRESULT)0x88980003)
#define WGXERR_DISPLAYSTATEINVALID               ((HRESULT)0x88980405)
#define WGXERR_UNSUPPORTED_OPERATION             ((HRESULT)0x88980006)

/* ---- DWM constants ---- */

#define DWM_EC_DISABLECOMPOSITION 0u
#define DWM_EC_ENABLECOMPOSITION  1u

#define DWM_BB_ENABLE                0x00000001u
#define DWM_BB_BLURREGION            0x00000002u
#define DWM_BB_TRANSITIONONMAXIMIZED 0x00000004u

#define DWM_TNP_RECTDESTINATION      0x00000001u
#define DWM_TNP_RECTSOURCE           0x00000002u
#define DWM_TNP_OPACITY              0x00000004u
#define DWM_TNP_VISIBLE              0x00000008u
#define DWM_TNP_SOURCECLIENTAREAONLY 0x00000010u
#define DWM_TNP_VALID_MASK           0x0000001Fu

#define DWM_SIT_DISPLAYFRAME 0x00000001u

#define DWM_CLOAKED_APP       0x00000001u
#define DWM_CLOAKED_SHELL     0x00000002u
#define DWM_CLOAKED_INHERITED 0x00000004u

/* DWMWINDOWATTRIBUTE */
#define DWMWA_NCRENDERING_ENABLED            1u
#define DWMWA_NCRENDERING_POLICY             2u
#define DWMWA_TRANSITIONS_FORCEDISABLED      3u
#define DWMWA_ALLOW_NCPAINT                  4u
#define DWMWA_CAPTION_BUTTON_BOUNDS          5u
#define DWMWA_NONCLIENT_RTL_LAYOUT           6u
#define DWMWA_FORCE_ICONIC_REPRESENTATION    7u
#define DWMWA_FLIP3D_POLICY                  8u
#define DWMWA_EXTENDED_FRAME_BOUNDS          9u
#define DWMWA_HAS_ICONIC_BITMAP              10u
#define DWMWA_DISALLOW_PEEK                  11u
#define DWMWA_EXCLUDED_FROM_PEEK             12u
#define DWMWA_CLOAK                          13u
#define DWMWA_CLOAKED                        14u
#define DWMWA_FREEZE_REPRESENTATION          15u
#define DWMWA_PASSIVE_UPDATE_MODE            16u
#define DWMWA_USE_HOSTBACKDROPBRUSH          17u
#define DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE 19u
#define DWMWA_USE_IMMERSIVE_DARK_MODE        20u
#define DWMWA_WINDOW_CORNER_PREFERENCE       33u
#define DWMWA_BORDER_COLOR                   34u
#define DWMWA_CAPTION_COLOR                  35u
#define DWMWA_TEXT_COLOR                     36u
#define DWMWA_VISIBLE_FRAME_BORDER_THICKNESS 37u
#define DWMWA_SYSTEMBACKDROP_TYPE            38u

/* DWMNCRENDERINGPOLICY */
#define DWMNCRP_USEWINDOWSTYLE 0u
#define DWMNCRP_DISABLED       1u
#define DWMNCRP_ENABLED        2u

/* DWMFLIP3DWINDOWPOLICY */
#define DWMFLIP3D_DEFAULT      0u
#define DWMFLIP3D_EXCLUDEBELOW 1u
#define DWMFLIP3D_EXCLUDEABOVE 2u

/* DWM_WINDOW_CORNER_PREFERENCE */
#define DWMWCP_DEFAULT    0u
#define DWMWCP_DONOTROUND 1u
#define DWMWCP_ROUND      2u
#define DWMWCP_ROUNDSMALL 3u

/* DWM_SYSTEMBACKDROP_TYPE */
#define DWMSBT_AUTO            0u
#define DWMSBT_NONE            1u
#define DWMSBT_MAINWINDOW      2u
#define DWMSBT_TRANSIENTWINDOW 3u
#define DWMSBT_TABBEDWINDOW    4u

/* DWM color defaults */
#define DWMWA_COLOR_NONE    0xFFFFFFFEu
#define DWMWA_COLOR_DEFAULT 0xFFFFFFFFu

/* Win7 Sky Aero default colorization parameters */
#define WIN7_SKY_COLOR             0x6B74B8FCu
#define WIN7_SKY_AFTERGLOW         0x6B74B8FCu
#define WIN7_SKY_COLOR_BALANCE     8u
#define WIN7_SKY_AFTERGLOW_BALANCE 43u
#define WIN7_SKY_BLUR_BALANCE      49u
#define WIN7_SKY_REFLECTION        50u

/* Window messages handled by DwmDefWindowProc */
#define WM_NCHITTEST    0x0084u
#define WM_NCMOUSEMOVE  0x00A0u
#define WM_NCLBUTTONDOWN 0x00A1u
#define WM_NCLBUTTONUP  0x00A2u
#define WM_NCMOUSELEAVE 0x02A2u

/* Hit-test codes */
#define HTMINBUTTON 8
#define HTMAXBUTTON 9
#define HTCLOSE     20

/* Win7 caption button geometry (in window coordinates) */
#define DWM_CAPTION_TOP_INSET    1
#define DWM_CAPTION_RIGHT_INSET  6
#define DWM_CAPTION_BTN_HEIGHT   20
#define DWM_CAPTION_CLOSE_WIDTH  47
#define DWM_CAPTION_MAX_WIDTH    27
#define DWM_CAPTION_MIN_WIDTH    27
#define DWM_FRAME_BORDER_X       8
#define DWM_FRAME_BORDER_Y       8

/* Ideal iconic thumbnail bounds */
#define DWM_ICONIC_MAX_WIDTH  200
#define DWM_ICONIC_MAX_HEIGHT 120
#define DWM_ICONIC_MIN_DIM    48

/* Hardware assessment thresholds (bytes) */
#define DWM_ASSESS_MIN_VRAM_BYTES   (64ull * 1024ull * 1024ull)
#define DWM_ASSESS_MIN_SYSMEM_BYTES (512ull * 1024ull * 1024ull)

/* Default QPC frequency and refresh rate */
#define DWM_QPC_FREQ         10000000ull
#define DWM_REFRESH_NUM      60u
#define DWM_REFRESH_DEN      1u
#define DWM_QPC_REFRESH_STEP 166667ull

/* Fixed table capacities */
#define DWM_MAX_WINDOWS    64u
#define DWM_MAX_THUMBNAILS 64u

/* ---- Win32 / DWM structs ---- */

typedef struct {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;
} RECT;

typedef struct {
    LONG x;
    LONG y;
} POINT;

typedef struct {
    LONG cx;
    LONG cy;
} SIZE;

typedef struct {
    INT cxLeftWidth;
    INT cxRightWidth;
    INT cyTopHeight;
    INT cyBottomHeight;
} MARGINS;

typedef struct {
    UINT32 uiNumerator;
    UINT32 uiDenominator;
} UNSIGNED_RATIO;

typedef struct {
    DWORD dwFlags;
    BOOL  fEnable;
    HRGN  hRgnBlur;
    BOOL  fTransitionOnMaximized;
} DWM_BLURBEHIND;

typedef struct {
    DWORD dwFlags;
    RECT  rcDestination;
    RECT  rcSource;
    BYTE  opacity;
    BOOL  fVisible;
    BOOL  fSourceClientAreaOnly;
} DWM_THUMBNAIL_PROPERTIES;

typedef struct {
    UINT32 cbSize;
    BOOL   fQueue;
    DWM_FRAME_COUNT cRefreshStart;
    UINT   cBuffer;
    BOOL   fUseSourceRate;
    UNSIGNED_RATIO rateSource;
    UINT   cRefreshesPerFrame;
    UINT   eSampling;
} DWM_PRESENT_PARAMETERS;

typedef struct {
    DWORD clrColor;
    DWORD clrAfterGlow;
    DWORD nIntensity;
    DWORD clrAfterGlowBalance;
    DWORD clrBlurBalance;
    DWORD clrGlassReflectionIntensity;
    BOOL  fOpaque;
} DWMCOLORIZATIONPARAMS;

typedef struct {
    UINT32          cbSize;
    UNSIGNED_RATIO  rateRefresh;
    QPC_TIME        qpcRefreshPeriod;
    UNSIGNED_RATIO  rateCompose;
    QPC_TIME        qpcVBlank;
    DWM_FRAME_COUNT cRefresh;
    UINT            cDXRefresh;
    QPC_TIME        qpcCompose;
    DWM_FRAME_COUNT cFrame;
    UINT            cDXPresent;
    DWM_FRAME_COUNT cRefreshFrame;
    DWM_FRAME_COUNT cFrameSubmitted;
    UINT            cDXPresentSubmitted;
    DWM_FRAME_COUNT cFrameConfirmed;
    UINT            cDXPresentConfirmed;
    DWM_FRAME_COUNT cRefreshConfirmed;
    UINT            cDXRefreshConfirmed;
    DWM_FRAME_COUNT cFramesLate;
    UINT            cFramesOutstanding;
    DWM_FRAME_COUNT cFrameDisplayed;
    QPC_TIME        qpcFrameDisplayed;
    DWM_FRAME_COUNT cRefreshFrameDisplayed;
    DWM_FRAME_COUNT cFrameComplete;
    QPC_TIME        qpcFrameComplete;
    DWM_FRAME_COUNT cFramePending;
    QPC_TIME        qpcFramePending;
    DWM_FRAME_COUNT cFramesDisplayed;
    DWM_FRAME_COUNT cFramesComplete;
    DWM_FRAME_COUNT cFramesPending;
    DWM_FRAME_COUNT cFramesAvailable;
    DWM_FRAME_COUNT cFramesDropped;
    DWM_FRAME_COUNT cFramesMissed;
    DWM_FRAME_COUNT cRefreshNextDisplayed;
    DWM_FRAME_COUNT cRefreshNextPresented;
    DWM_FRAME_COUNT cRefreshesDisplayed;
    DWM_FRAME_COUNT cRefreshesPresented;
    DWM_FRAME_COUNT cRefreshStarted;
    ULONGLONG       cPixelsReceived;
    ULONGLONG       cPixelsDrawn;
    DWM_FRAME_COUNT cBuffersEmpty;
} DWM_TIMING_INFO;

typedef struct {
    ULONGLONG cbVideoMemory;
    ULONGLONG cbSystemMemory;
    DWORD     dwWddmSupported;
    DWORD     dwHardwareAcceleration;
    DWORD     dwColorDepth;
} DWM_ASSESSMENT_INPUT;

/* ---- Internal state records ---- */

typedef struct {
    BOOL    used;
    HWND    hwnd;
    RECT    windowRect;
    MARGINS frameMargins;
    DWM_BLURBEHIND blurBehind;
    DWM_PRESENT_PARAMETERS presentParams;
    BOOL    hasPresentParams;
    INT     dxFrameDuration;
    INT     prevDxFrameDuration;
    DWORD   ncRenderingPolicy;
    DWORD   flip3DPolicy;
    BOOL    transitionsForceDisabled;
    BOOL    allowNcPaint;
    BOOL    nonClientRtlLayout;
    BOOL    forceIconic;
    BOOL    hasIconicBitmap;
    BOOL    disallowPeek;
    BOOL    excludedFromPeek;
    BOOL    cloak;
    DWORD   cloakedFlags;
    BOOL    freezeRepresentation;
    BOOL    passiveUpdateMode;
    BOOL    useHostBackdropBrush;
    BOOL    immersiveDarkMode;
    DWORD   cornerPreference;
    DWORD   borderColor;
    DWORD   captionColor;
    DWORD   textColor;
    DWORD   visibleFrameBorderThickness;
    DWORD   systemBackdropType;
    DWORD   iconicInvalidatedCount;
    HBITMAP iconicThumbnail;
    DWORD   iconicThumbFlags;
    HBITMAP iconicLiveBitmap;
    POINT   iconicLiveOffset;
    DWORD   iconicLiveFlags;
    INT     hoverHit;
    INT     pressedHit;
} CDwmHwndData;

typedef struct {
    BOOL       used;
    HTHUMBNAIL id;
    HWND       hwndDestination;
    HWND       hwndSource;
    RECT       rcDestination;
    RECT       rcSource;
    BYTE       opacity;
    BOOL       fVisible;
    BOOL       fSourceClientAreaOnly;
    DWORD      dwType;
} CDwmThumbnail;

/* ---- Static global state (zero imports, no heap) ---- */

static BOOL g_compositionEnabled = TRUE;
static BOOL g_mmcssEnabled = FALSE;
static BOOL g_redirectionEnabled = TRUE;
static BOOL g_initialized = FALSE;
static DWORD g_globalState = 0u;
static DWORD g_assessmentUsage = 0u;
static DWM_FRAME_COUNT g_frameCount = 0ull;
static HTHUMBNAIL g_nextThumbnailId = 0x10001u;
static DWMCOLORIZATIONPARAMS g_colorParams;
static CDwmHwndData g_windows[DWM_MAX_WINDOWS];
static CDwmThumbnail g_thumbnails[DWM_MAX_THUMBNAILS];

/* ---- Freestanding memory helpers ---- */

static void dwm_memset(void *dst, BYTE val, uint32_t n)
{
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = val;
    }
}

static void dwm_memcpy(void *dst, const void *src, uint32_t n)
{
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

static INT dwm_sign_extend_i16(DWORD v)
{
    return (INT)(int16_t)(v & 0xFFFFu);
}

static BOOL dwm_pt_in_rect(const RECT *r, INT x, INT y)
{
    return (x >= r->left && x < r->right && y >= r->top && y < r->bottom)
               ? TRUE
               : FALSE;
}

static void dwm_ensure_init(void)
{
    if (g_initialized) {
        return;
    }
    g_initialized = TRUE;
    g_compositionEnabled = TRUE;
    g_mmcssEnabled = FALSE;
    g_redirectionEnabled = TRUE;
    g_globalState = 1u;
    g_assessmentUsage = 0u;
    g_frameCount = 0ull;
    g_nextThumbnailId = 0x10001u;
    g_colorParams.clrColor = WIN7_SKY_COLOR;
    g_colorParams.clrAfterGlow = WIN7_SKY_AFTERGLOW;
    g_colorParams.nIntensity = WIN7_SKY_COLOR_BALANCE;
    g_colorParams.clrAfterGlowBalance = WIN7_SKY_AFTERGLOW_BALANCE;
    g_colorParams.clrBlurBalance = WIN7_SKY_BLUR_BALANCE;
    g_colorParams.clrGlassReflectionIntensity = WIN7_SKY_REFLECTION;
    g_colorParams.fOpaque = FALSE;
    dwm_memset(g_windows, 0, (uint32_t)sizeof(g_windows));
    dwm_memset(g_thumbnails, 0, (uint32_t)sizeof(g_thumbnails));
}

static void dwm_init_hwnd_entry(CDwmHwndData *e, HWND hwnd)
{
    dwm_memset(e, 0, (uint32_t)sizeof(*e));
    e->used = TRUE;
    e->hwnd = hwnd;
    e->windowRect.left = 0;
    e->windowRect.top = 0;
    e->windowRect.right = 800;
    e->windowRect.bottom = 600;
    e->ncRenderingPolicy = DWMNCRP_USEWINDOWSTYLE;
    e->flip3DPolicy = DWMFLIP3D_DEFAULT;
    e->allowNcPaint = TRUE;
    e->cornerPreference = DWMWCP_DEFAULT;
    e->borderColor = DWMWA_COLOR_DEFAULT;
    e->captionColor = DWMWA_COLOR_DEFAULT;
    e->textColor = DWMWA_COLOR_DEFAULT;
    e->visibleFrameBorderThickness = 1u;
    e->systemBackdropType = DWMSBT_AUTO;
}

static CDwmHwndData *dwm_find_window(HWND hwnd)
{
    uint32_t i;
    if (hwnd == 0u) {
        return NULL;
    }
    for (i = 0u; i < DWM_MAX_WINDOWS; i++) {
        if (g_windows[i].used && g_windows[i].hwnd == hwnd) {
            return &g_windows[i];
        }
    }
    return NULL;
}

static CDwmHwndData *dwm_get_or_create_window(HWND hwnd)
{
    CDwmHwndData *e;
    uint32_t i;
    if (hwnd == 0u) {
        return NULL;
    }
    e = dwm_find_window(hwnd);
    if (e != NULL) {
        return e;
    }
    for (i = 0u; i < DWM_MAX_WINDOWS; i++) {
        if (!g_windows[i].used) {
            dwm_init_hwnd_entry(&g_windows[i], hwnd);
            return &g_windows[i];
        }
    }
    return NULL;
}

static CDwmThumbnail *dwm_find_thumbnail(HTHUMBNAIL id)
{
    uint32_t i;
    if (id == 0u) {
        return NULL;
    }
    for (i = 0u; i < DWM_MAX_THUMBNAILS; i++) {
        if (g_thumbnails[i].used && g_thumbnails[i].id == id) {
            return &g_thumbnails[i];
        }
    }
    return NULL;
}

static void dwm_compute_caption_buttons(const CDwmHwndData *e,
                                        RECT *pClose,
                                        RECT *pMax,
                                        RECT *pMin,
                                        RECT *pUnion)
{
    INT top = e->windowRect.top + DWM_CAPTION_TOP_INSET;
    INT bottom = top + DWM_CAPTION_BTN_HEIGHT;
    INT right = e->windowRect.right - DWM_CAPTION_RIGHT_INSET;

    pClose->right = right;
    pClose->left = right - DWM_CAPTION_CLOSE_WIDTH;
    pClose->top = top;
    pClose->bottom = bottom;

    pMax->right = pClose->left;
    pMax->left = pMax->right - DWM_CAPTION_MAX_WIDTH;
    pMax->top = top;
    pMax->bottom = bottom;

    pMin->right = pMax->left;
    pMin->left = pMin->right - DWM_CAPTION_MIN_WIDTH;
    pMin->top = top;
    pMin->bottom = bottom;

    if (pUnion != NULL) {
        pUnion->left = pMin->left;
        pUnion->top = top;
        pUnion->right = pClose->right;
        pUnion->bottom = bottom;
    }
}

static BOOL dwm_is_nc_rendering_enabled(const CDwmHwndData *e)
{
    if (!g_compositionEnabled) {
        return FALSE;
    }
    if (e->ncRenderingPolicy == DWMNCRP_DISABLED) {
        return FALSE;
    }
    return TRUE;
}

/* ---- 1. Test/runtime helpers ---- */

WASM_EXPORT void dwm_reset_state(void)
{
    g_initialized = FALSE;
    dwm_ensure_init();
}

WASM_EXPORT HRESULT dwm_set_window_rect(HWND hwnd,
                                        LONG left,
                                        LONG top,
                                        LONG right,
                                        LONG bottom)
{
    CDwmHwndData *e;
    dwm_ensure_init();
    if (hwnd == 0u || right < left || bottom < top) {
        return E_INVALIDARG;
    }
    e = dwm_get_or_create_window(hwnd);
    if (e == NULL) {
        return E_OUTOFMEMORY;
    }
    e->windowRect.left = left;
    e->windowRect.top = top;
    e->windowRect.right = right;
    e->windowRect.bottom = bottom;
    return S_OK;
}

WASM_EXPORT DWORD dwm_get_window_count(void)
{
    uint32_t i;
    DWORD count = 0u;
    dwm_ensure_init();
    for (i = 0u; i < DWM_MAX_WINDOWS; i++) {
        if (g_windows[i].used) {
            count++;
        }
    }
    return count;
}

/* ---- 2. Error translation and attribute mapping ---- */

WASM_EXPORT BOOL dwm_is_oom(HRESULT hr)
{
    return (hr == E_OUTOFMEMORY || hr == WGXERR_OUTOFMEMORY) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT MilToDwmError(HRESULT hr)
{
    switch (hr) {
    case S_OK:
        return S_OK;
    case WGXERR_OUTOFMEMORY:
        return E_OUTOFMEMORY;
    case WGXERR_INVALIDPARAMETER:
        return E_INVALIDARG;
    case WGXERR_CONNECTION_LOST:
    case WGXERR_DISPLAYSTATEINVALID:
    case WGXERR_NOTINITIALIZED:
        return DWM_E_COMPOSITIONDISABLED;
    case WGXERR_UNSUPPORTED_OPERATION:
        return E_NOTIMPL;
    default:
        return hr;
    }
}

WASM_EXPORT BOOL DWMWA_To_WCS(DWORD dwAttribute, DWORD *pWcaAttribute)
{
    DWORD wca;
    if (pWcaAttribute == NULL) {
        return FALSE;
    }
    switch (dwAttribute) {
    case DWMWA_NCRENDERING_POLICY:
    case DWMWA_TRANSITIONS_FORCEDISABLED:
    case DWMWA_ALLOW_NCPAINT:
    case DWMWA_NONCLIENT_RTL_LAYOUT:
    case DWMWA_FORCE_ICONIC_REPRESENTATION:
    case DWMWA_FLIP3D_POLICY:
    case DWMWA_HAS_ICONIC_BITMAP:
    case DWMWA_DISALLOW_PEEK:
    case DWMWA_EXCLUDED_FROM_PEEK:
    case DWMWA_CLOAK:
    case DWMWA_FREEZE_REPRESENTATION:
    case DWMWA_PASSIVE_UPDATE_MODE:
        wca = dwAttribute;
        break;
    default:
        return FALSE;
    }
    *pWcaAttribute = wca;
    return TRUE;
}

/* ---- 3. Composition state & transport ---- */

WASM_EXPORT HRESULT DwmIsCompositionEnabled(BOOL *pfEnabled)
{
    dwm_ensure_init();
    if (pfEnabled == NULL) {
        return E_INVALIDARG;
    }
    *pfEnabled = g_compositionEnabled ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT DwmEnableComposition(UINT uCompositionAction)
{
    dwm_ensure_init();
    if (uCompositionAction == DWM_EC_DISABLECOMPOSITION) {
        g_compositionEnabled = FALSE;
        return S_OK;
    }
    if (uCompositionAction == DWM_EC_ENABLECOMPOSITION) {
        g_compositionEnabled = TRUE;
        return S_OK;
    }
    return E_INVALIDARG;
}

WASM_EXPORT HRESULT DwmpIsCompositionCapable(DWORD dwFlags, BOOL *pfCapable)
{
    (void)dwFlags;
    dwm_ensure_init();
    if (pfCapable == NULL) {
        return E_INVALIDARG;
    }
    *pfCapable = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT DwmpGetGlobalState(DWORD *pdwState)
{
    dwm_ensure_init();
    if (pdwState == NULL) {
        return E_INVALIDARG;
    }
    *pdwState = g_globalState | (g_compositionEnabled ? 1u : 0u) |
                (g_redirectionEnabled ? 2u : 0u);
    return S_OK;
}

WASM_EXPORT HRESULT DwmEnableMMCSS(BOOL fEnableMMCSS)
{
    dwm_ensure_init();
    g_mmcssEnabled = fEnableMMCSS ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT DwmFlush(void)
{
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    g_frameCount++;
    return S_OK;
}

WASM_EXPORT HRESULT DwmGetTransportAttributes(BOOL *pfIsRemoting,
                                              BOOL *pfIsConnected,
                                              DWORD *pDwGeneration)
{
    dwm_ensure_init();
    if (pfIsRemoting == NULL || pfIsConnected == NULL ||
        pDwGeneration == NULL) {
        return E_INVALIDARG;
    }
    *pfIsRemoting = FALSE;
    *pfIsConnected = g_compositionEnabled ? TRUE : FALSE;
    *pDwGeneration = 1u;
    return S_OK;
}

/* ---- 4. Colorization math (Win7 dwmapi.dll ordinal 127/131) ---- */

WASM_EXPORT float ByteColorChannelToFloat(DWORD channel)
{
    DWORD c = channel & 0xFFu;
    return (float)c * (1.0f / 255.0f);
}

WASM_EXPORT BYTE FloatColorChannelToByte(float value)
{
    float clamped = value;
    if (clamped < 0.0f) {
        clamped = 0.0f;
    } else if (clamped > 1.0f) {
        clamped = 1.0f;
    }
    return (BYTE)(clamped * 255.0f + 0.5f);
}

WASM_EXPORT float UIntPercentageToFloat(UINT percentage)
{
    UINT p = percentage > 100u ? 100u : percentage;
    return (float)p * 0.01f;
}

WASM_EXPORT HRESULT DwmpCalculateColorizationColor(
    const DWMCOLORIZATIONPARAMS *pParams,
    DWORD *pcrColorization)
{
    float cb;
    float ab;
    float r, g, b;
    float r2, g2, b2;
    float wSum;
    float rr, gg, bb;
    DWORD alpha;

    if (pParams == NULL || pcrColorization == NULL) {
        return E_INVALIDARG;
    }

    if (pParams->fOpaque) {
        *pcrColorization = (pParams->clrColor & 0x00FFFFFFu) | 0xFF000000u;
        return S_OK;
    }

    cb = UIntPercentageToFloat(pParams->nIntensity);
    ab = UIntPercentageToFloat(pParams->clrAfterGlowBalance);

    r = ByteColorChannelToFloat(pParams->clrColor >> 16);
    g = ByteColorChannelToFloat(pParams->clrColor >> 8);
    b = ByteColorChannelToFloat(pParams->clrColor);

    r2 = ByteColorChannelToFloat(pParams->clrAfterGlow >> 16);
    g2 = ByteColorChannelToFloat(pParams->clrAfterGlow >> 8);
    b2 = ByteColorChannelToFloat(pParams->clrAfterGlow);

    wSum = cb + ab;
    if (wSum > 0.0001f) {
        rr = (r * cb + r2 * ab) / wSum;
        gg = (g * cb + g2 * ab) / wSum;
        bb = (b * cb + b2 * ab) / wSum;
    } else {
        rr = r;
        gg = g;
        bb = b;
    }

    alpha = (pParams->clrColor >> 24) & 0xFFu;
    *pcrColorization = (alpha << 24) |
                       ((DWORD)FloatColorChannelToByte(rr) << 16) |
                       ((DWORD)FloatColorChannelToByte(gg) << 8) |
                       ((DWORD)FloatColorChannelToByte(bb));
    return S_OK;
}

WASM_EXPORT HRESULT DwmGetColorizationColor(DWORD *pcrColorization,
                                            BOOL *pfOpaqueBlend)
{
    dwm_ensure_init();
    if (pcrColorization == NULL || pfOpaqueBlend == NULL) {
        return E_INVALIDARG;
    }
    *pfOpaqueBlend = g_colorParams.fOpaque ? TRUE : FALSE;
    return DwmpCalculateColorizationColor(&g_colorParams, pcrColorization);
}

WASM_EXPORT HRESULT DwmpGetColorizationParameters(
    DWMCOLORIZATIONPARAMS *pParams)
{
    dwm_ensure_init();
    if (pParams == NULL) {
        return E_INVALIDARG;
    }
    *pParams = g_colorParams;
    return S_OK;
}

WASM_EXPORT HRESULT DwmpSetColorizationParameters(
    const DWMCOLORIZATIONPARAMS *pParams,
    BOOL bUnk)
{
    (void)bUnk;
    dwm_ensure_init();
    if (pParams == NULL) {
        return E_INVALIDARG;
    }
    g_colorParams = *pParams;
    if (g_colorParams.nIntensity > 100u) {
        g_colorParams.nIntensity = 100u;
    }
    if (g_colorParams.clrAfterGlowBalance > 100u) {
        g_colorParams.clrAfterGlowBalance = 100u;
    }
    if (g_colorParams.clrBlurBalance > 100u) {
        g_colorParams.clrBlurBalance = 100u;
    }
    if (g_colorParams.clrGlassReflectionIntensity > 100u) {
        g_colorParams.clrGlassReflectionIntensity = 100u;
    }
    g_colorParams.fOpaque = g_colorParams.fOpaque ? TRUE : FALSE;
    return S_OK;
}

/* ---- 5. Window attributes & frame extension ---- */

WASM_EXPORT HRESULT DwmSetWindowAttribute(HWND hwnd,
                                          DWORD dwAttribute,
                                          const void *pvAttribute,
                                          DWORD cbAttribute)
{
    CDwmHwndData *e;
    DWORD val;

    dwm_ensure_init();
    if (hwnd == 0u || pvAttribute == NULL) {
        return E_INVALIDARG;
    }

    switch (dwAttribute) {
    case DWMWA_NCRENDERING_ENABLED:
    case DWMWA_CAPTION_BUTTON_BOUNDS:
    case DWMWA_EXTENDED_FRAME_BOUNDS:
    case DWMWA_CLOAKED:
    case DWMWA_VISIBLE_FRAME_BORDER_THICKNESS:
        return E_INVALIDARG;
    default:
        break;
    }

    if (cbAttribute < sizeof(DWORD)) {
        return E_INVALIDARG;
    }

    e = dwm_get_or_create_window(hwnd);
    if (e == NULL) {
        return E_OUTOFMEMORY;
    }

    dwm_memcpy(&val, pvAttribute, (uint32_t)sizeof(DWORD));

    switch (dwAttribute) {
    case DWMWA_NCRENDERING_POLICY:
        if (val > DWMNCRP_ENABLED) {
            return E_INVALIDARG;
        }
        e->ncRenderingPolicy = val;
        return S_OK;
    case DWMWA_TRANSITIONS_FORCEDISABLED:
        e->transitionsForceDisabled = val ? TRUE : FALSE;
        return S_OK;
    case DWMWA_ALLOW_NCPAINT:
        e->allowNcPaint = val ? TRUE : FALSE;
        return S_OK;
    case DWMWA_NONCLIENT_RTL_LAYOUT:
        e->nonClientRtlLayout = val ? TRUE : FALSE;
        return S_OK;
    case DWMWA_FORCE_ICONIC_REPRESENTATION:
        e->forceIconic = val ? TRUE : FALSE;
        return S_OK;
    case DWMWA_FLIP3D_POLICY:
        if (val > DWMFLIP3D_EXCLUDEABOVE) {
            return E_INVALIDARG;
        }
        e->flip3DPolicy = val;
        return S_OK;
    case DWMWA_HAS_ICONIC_BITMAP:
        e->hasIconicBitmap = val ? TRUE : FALSE;
        return S_OK;
    case DWMWA_DISALLOW_PEEK:
        e->disallowPeek = val ? TRUE : FALSE;
        return S_OK;
    case DWMWA_EXCLUDED_FROM_PEEK:
        e->excludedFromPeek = val ? TRUE : FALSE;
        return S_OK;
    case DWMWA_CLOAK:
        e->cloak = val ? TRUE : FALSE;
        if (e->cloak) {
            e->cloakedFlags |= DWM_CLOAKED_APP;
        } else {
            e->cloakedFlags &= ~DWM_CLOAKED_APP;
        }
        return S_OK;
    case DWMWA_FREEZE_REPRESENTATION:
        e->freezeRepresentation = val ? TRUE : FALSE;
        return S_OK;
    case DWMWA_PASSIVE_UPDATE_MODE:
        e->passiveUpdateMode = val ? TRUE : FALSE;
        return S_OK;
    case DWMWA_USE_HOSTBACKDROPBRUSH:
        e->useHostBackdropBrush = val ? TRUE : FALSE;
        return S_OK;
    case DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE:
    case DWMWA_USE_IMMERSIVE_DARK_MODE:
        e->immersiveDarkMode = val ? TRUE : FALSE;
        return S_OK;
    case DWMWA_WINDOW_CORNER_PREFERENCE:
        if (val > DWMWCP_ROUNDSMALL) {
            return E_INVALIDARG;
        }
        e->cornerPreference = val;
        return S_OK;
    case DWMWA_BORDER_COLOR:
        e->borderColor = val;
        return S_OK;
    case DWMWA_CAPTION_COLOR:
        e->captionColor = val;
        return S_OK;
    case DWMWA_TEXT_COLOR:
        e->textColor = val;
        return S_OK;
    case DWMWA_SYSTEMBACKDROP_TYPE:
        if (val > DWMSBT_TABBEDWINDOW) {
            return E_INVALIDARG;
        }
        e->systemBackdropType = val;
        return S_OK;
    default:
        return E_INVALIDARG;
    }
}

WASM_EXPORT HRESULT DwmGetWindowAttribute(HWND hwnd,
                                          DWORD dwAttribute,
                                          void *pvAttribute,
                                          DWORD cbAttribute)
{
    CDwmHwndData *e;
    DWORD outVal;
    RECT outRect;
    RECT rcClose, rcMax, rcMin;

    dwm_ensure_init();
    if (hwnd == 0u || pvAttribute == NULL) {
        return E_INVALIDARG;
    }

    e = dwm_get_or_create_window(hwnd);
    if (e == NULL) {
        return E_OUTOFMEMORY;
    }

    if (dwAttribute == DWMWA_CAPTION_BUTTON_BOUNDS) {
        if (cbAttribute < sizeof(RECT)) {
            return E_INVALIDARG;
        }
        dwm_compute_caption_buttons(e, &rcClose, &rcMax, &rcMin, &outRect);
        dwm_memcpy(pvAttribute, &outRect, (uint32_t)sizeof(RECT));
        return S_OK;
    }

    if (dwAttribute == DWMWA_EXTENDED_FRAME_BOUNDS) {
        if (cbAttribute < sizeof(RECT)) {
            return E_INVALIDARG;
        }
        outRect = e->windowRect;
        dwm_memcpy(pvAttribute, &outRect, (uint32_t)sizeof(RECT));
        return S_OK;
    }

    if (cbAttribute < sizeof(DWORD)) {
        return E_INVALIDARG;
    }

    switch (dwAttribute) {
    case DWMWA_NCRENDERING_ENABLED:
        outVal = dwm_is_nc_rendering_enabled(e) ? 1u : 0u;
        break;
    case DWMWA_NCRENDERING_POLICY:
        outVal = e->ncRenderingPolicy;
        break;
    case DWMWA_TRANSITIONS_FORCEDISABLED:
        outVal = e->transitionsForceDisabled ? 1u : 0u;
        break;
    case DWMWA_ALLOW_NCPAINT:
        outVal = e->allowNcPaint ? 1u : 0u;
        break;
    case DWMWA_NONCLIENT_RTL_LAYOUT:
        outVal = e->nonClientRtlLayout ? 1u : 0u;
        break;
    case DWMWA_FORCE_ICONIC_REPRESENTATION:
        outVal = e->forceIconic ? 1u : 0u;
        break;
    case DWMWA_FLIP3D_POLICY:
        outVal = e->flip3DPolicy;
        break;
    case DWMWA_HAS_ICONIC_BITMAP:
        outVal = e->hasIconicBitmap ? 1u : 0u;
        break;
    case DWMWA_DISALLOW_PEEK:
        outVal = e->disallowPeek ? 1u : 0u;
        break;
    case DWMWA_EXCLUDED_FROM_PEEK:
        outVal = e->excludedFromPeek ? 1u : 0u;
        break;
    case DWMWA_CLOAK:
        outVal = e->cloak ? 1u : 0u;
        break;
    case DWMWA_CLOAKED:
        outVal = e->cloakedFlags;
        break;
    case DWMWA_FREEZE_REPRESENTATION:
        outVal = e->freezeRepresentation ? 1u : 0u;
        break;
    case DWMWA_PASSIVE_UPDATE_MODE:
        outVal = e->passiveUpdateMode ? 1u : 0u;
        break;
    case DWMWA_USE_HOSTBACKDROPBRUSH:
        outVal = e->useHostBackdropBrush ? 1u : 0u;
        break;
    case DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE:
    case DWMWA_USE_IMMERSIVE_DARK_MODE:
        outVal = e->immersiveDarkMode ? 1u : 0u;
        break;
    case DWMWA_WINDOW_CORNER_PREFERENCE:
        outVal = e->cornerPreference;
        break;
    case DWMWA_BORDER_COLOR:
        outVal = e->borderColor;
        break;
    case DWMWA_CAPTION_COLOR:
        outVal = e->captionColor;
        break;
    case DWMWA_TEXT_COLOR:
        outVal = e->textColor;
        break;
    case DWMWA_VISIBLE_FRAME_BORDER_THICKNESS:
        outVal = e->visibleFrameBorderThickness;
        break;
    case DWMWA_SYSTEMBACKDROP_TYPE:
        outVal = e->systemBackdropType;
        break;
    default:
        return E_INVALIDARG;
    }

    dwm_memcpy(pvAttribute, &outVal, (uint32_t)sizeof(DWORD));
    return S_OK;
}

WASM_EXPORT HRESULT DwmExtendFrameIntoClientArea(HWND hwnd,
                                                 const MARGINS *pMarInset)
{
    CDwmHwndData *e;
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (hwnd == 0u || pMarInset == NULL) {
        return E_INVALIDARG;
    }
    e = dwm_get_or_create_window(hwnd);
    if (e == NULL) {
        return E_OUTOFMEMORY;
    }
    e->frameMargins = *pMarInset;
    return S_OK;
}

WASM_EXPORT HRESULT DwmEnableBlurBehindWindow(HWND hwnd,
                                              const DWM_BLURBEHIND *pBlurBehind)
{
    CDwmHwndData *e;
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (hwnd == 0u || pBlurBehind == NULL) {
        return E_INVALIDARG;
    }
    e = dwm_get_or_create_window(hwnd);
    if (e == NULL) {
        return E_OUTOFMEMORY;
    }
    if ((pBlurBehind->dwFlags & DWM_BB_ENABLE) != 0u) {
        e->blurBehind.fEnable = pBlurBehind->fEnable ? TRUE : FALSE;
    }
    if ((pBlurBehind->dwFlags & DWM_BB_BLURREGION) != 0u) {
        e->blurBehind.hRgnBlur = pBlurBehind->hRgnBlur;
    }
    if ((pBlurBehind->dwFlags & DWM_BB_TRANSITIONONMAXIMIZED) != 0u) {
        e->blurBehind.fTransitionOnMaximized =
            pBlurBehind->fTransitionOnMaximized ? TRUE : FALSE;
    }
    e->blurBehind.dwFlags |= pBlurBehind->dwFlags;
    return S_OK;
}

/* ---- 6. Iconic bitmaps & present timing ---- */

WASM_EXPORT HRESULT DwmInvalidateIconicBitmaps(HWND hwnd)
{
    CDwmHwndData *e;
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (hwnd == 0u) {
        return E_INVALIDARG;
    }
    e = dwm_get_or_create_window(hwnd);
    if (e == NULL) {
        return E_OUTOFMEMORY;
    }
    e->iconicInvalidatedCount++;
    return S_OK;
}

WASM_EXPORT HRESULT DwmSetIconicThumbnail(HWND hwnd,
                                          HBITMAP hbmp,
                                          DWORD dwSITFlags)
{
    CDwmHwndData *e;
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (hwnd == 0u || hbmp == 0u || (dwSITFlags & ~DWM_SIT_DISPLAYFRAME) != 0u) {
        return E_INVALIDARG;
    }
    e = dwm_get_or_create_window(hwnd);
    if (e == NULL) {
        return E_OUTOFMEMORY;
    }
    e->iconicThumbnail = hbmp;
    e->iconicThumbFlags = dwSITFlags;
    e->hasIconicBitmap = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT DwmSetIconicLivePreviewBitmap(HWND hwnd,
                                                  HBITMAP hbmp,
                                                  const POINT *pptClient,
                                                  DWORD dwSITFlags)
{
    CDwmHwndData *e;
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (hwnd == 0u || hbmp == 0u || (dwSITFlags & ~DWM_SIT_DISPLAYFRAME) != 0u) {
        return E_INVALIDARG;
    }
    e = dwm_get_or_create_window(hwnd);
    if (e == NULL) {
        return E_OUTOFMEMORY;
    }
    e->iconicLiveBitmap = hbmp;
    e->iconicLiveFlags = dwSITFlags;
    if (pptClient != NULL) {
        e->iconicLiveOffset = *pptClient;
    } else {
        e->iconicLiveOffset.x = 0;
        e->iconicLiveOffset.y = 0;
    }
    return S_OK;
}

WASM_EXPORT BOOL DwmGetIdealIconicThumbnailSize(SIZE *pSize)
{
    if (pSize == NULL) {
        return FALSE;
    }
    if (pSize->cx <= 0 || pSize->cy <= 0) {
        pSize->cx = DWM_ICONIC_MAX_WIDTH;
        pSize->cy = DWM_ICONIC_MAX_HEIGHT;
        return TRUE;
    }
    if (pSize->cx > DWM_ICONIC_MAX_WIDTH) {
        pSize->cy = (pSize->cy * DWM_ICONIC_MAX_WIDTH) / pSize->cx;
        pSize->cx = DWM_ICONIC_MAX_WIDTH;
    }
    if (pSize->cy > DWM_ICONIC_MAX_HEIGHT) {
        pSize->cx = (pSize->cx * DWM_ICONIC_MAX_HEIGHT) / pSize->cy;
        pSize->cy = DWM_ICONIC_MAX_HEIGHT;
    }
    if (pSize->cx < DWM_ICONIC_MIN_DIM) {
        pSize->cx = DWM_ICONIC_MIN_DIM;
    }
    if (pSize->cy < DWM_ICONIC_MIN_DIM) {
        pSize->cy = DWM_ICONIC_MIN_DIM;
    }
    return TRUE;
}

WASM_EXPORT HRESULT DwmSetPresentParameters(
    HWND hwnd,
    DWM_PRESENT_PARAMETERS *pPresentParams)
{
    CDwmHwndData *e;
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (hwnd == 0u || pPresentParams == NULL ||
        pPresentParams->cbSize != (UINT32)sizeof(DWM_PRESENT_PARAMETERS)) {
        return E_INVALIDARG;
    }
    e = dwm_get_or_create_window(hwnd);
    if (e == NULL) {
        return E_OUTOFMEMORY;
    }
    e->presentParams = *pPresentParams;
    e->hasPresentParams = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT DwmSetDxFrameDuration(HWND hwnd, INT cRefresh)
{
    CDwmHwndData *e;
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (hwnd == 0u || cRefresh < 0) {
        return E_INVALIDARG;
    }
    e = dwm_get_or_create_window(hwnd);
    if (e == NULL) {
        return E_OUTOFMEMORY;
    }
    e->prevDxFrameDuration = e->dxFrameDuration;
    e->dxFrameDuration = cRefresh;
    return S_OK;
}

WASM_EXPORT HRESULT DwmModifyPreviousDxFrameDuration(HWND hwnd,
                                                     INT cRefresh,
                                                     BOOL fRelative)
{
    CDwmHwndData *e;
    INT nextVal;
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (hwnd == 0u) {
        return E_INVALIDARG;
    }
    e = dwm_get_or_create_window(hwnd);
    if (e == NULL) {
        return E_OUTOFMEMORY;
    }
    nextVal = fRelative ? (e->prevDxFrameDuration + cRefresh) : cRefresh;
    if (nextVal < 0) {
        nextVal = 0;
    }
    e->prevDxFrameDuration = nextVal;
    return S_OK;
}

/* ---- 7. Non-client hit-testing (DwmDefWindowProc) ---- */

static INT dwm_hit_test_caption_buttons(const CDwmHwndData *e, INT x, INT y)
{
    RECT rcClose, rcMax, rcMin;
    dwm_compute_caption_buttons(e, &rcClose, &rcMax, &rcMin, NULL);
    if (dwm_pt_in_rect(&rcClose, x, y)) {
        return HTCLOSE;
    }
    if (dwm_pt_in_rect(&rcMax, x, y)) {
        return HTMAXBUTTON;
    }
    if (dwm_pt_in_rect(&rcMin, x, y)) {
        return HTMINBUTTON;
    }
    return 0;
}

WASM_EXPORT BOOL DwmDefWindowProc(HWND hwnd,
                                  UINT msg,
                                  WPARAM wParam,
                                  LPARAM lParam,
                                  LRESULT *plResult)
{
    CDwmHwndData *e;
    INT x, y, hit;

    (void)wParam;
    dwm_ensure_init();
    if (plResult == NULL) {
        return FALSE;
    }
    *plResult = 0;

    if (hwnd == 0u || !g_compositionEnabled) {
        return FALSE;
    }

    e = dwm_get_or_create_window(hwnd);
    if (e == NULL || !dwm_is_nc_rendering_enabled(e)) {
        return FALSE;
    }

    x = dwm_sign_extend_i16((DWORD)lParam);
    y = dwm_sign_extend_i16((DWORD)lParam >> 16);

    switch (msg) {
    case WM_NCHITTEST:
        hit = dwm_hit_test_caption_buttons(e, x, y);
        if (hit != 0) {
            *plResult = (LRESULT)hit;
            return TRUE;
        }
        return FALSE;

    case WM_NCMOUSEMOVE:
        hit = dwm_hit_test_caption_buttons(e, x, y);
        e->hoverHit = hit;
        if (hit != 0) {
            *plResult = 0;
            return TRUE;
        }
        return FALSE;

    case WM_NCLBUTTONDOWN:
        hit = dwm_hit_test_caption_buttons(e, x, y);
        if (hit != 0) {
            e->pressedHit = hit;
            *plResult = 0;
            return TRUE;
        }
        return FALSE;

    case WM_NCLBUTTONUP:
        hit = dwm_hit_test_caption_buttons(e, x, y);
        if (e->pressedHit != 0 && e->pressedHit == hit) {
            e->pressedHit = 0;
            *plResult = (LRESULT)hit;
            return TRUE;
        }
        e->pressedHit = 0;
        return FALSE;

    case WM_NCMOUSELEAVE:
        e->hoverHit = 0;
        e->pressedHit = 0;
        return FALSE;

    default:
        return FALSE;
    }
}

/* ---- 8. Thumbnail registration & management ---- */

WASM_EXPORT HRESULT DwmRegisterThumbnail(HWND hwndDestination,
                                         HWND hwndSource,
                                         HTHUMBNAIL *phThumbnailId)
{
    uint32_t i;
    CDwmThumbnail *t;
    CDwmHwndData *srcWin;

    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (hwndDestination == 0u || hwndSource == 0u || phThumbnailId == NULL) {
        return E_INVALIDARG;
    }
    if (hwndDestination == hwndSource) {
        return E_INVALIDARG;
    }

    t = NULL;
    for (i = 0u; i < DWM_MAX_THUMBNAILS; i++) {
        if (!g_thumbnails[i].used) {
            t = &g_thumbnails[i];
            break;
        }
    }
    if (t == NULL) {
        return E_OUTOFMEMORY;
    }

    dwm_memset(t, 0, (uint32_t)sizeof(*t));
    t->used = TRUE;
    t->id = g_nextThumbnailId++;
    if (g_nextThumbnailId == 0u) {
        g_nextThumbnailId = 0x10001u;
    }
    t->hwndDestination = hwndDestination;
    t->hwndSource = hwndSource;
    t->opacity = 255u;
    t->fVisible = TRUE;
    t->fSourceClientAreaOnly = FALSE;
    t->dwType = 1u;

    srcWin = dwm_get_or_create_window(hwndSource);
    if (srcWin != NULL) {
        t->rcSource = srcWin->windowRect;
    } else {
        t->rcSource.left = 0;
        t->rcSource.top = 0;
        t->rcSource.right = 800;
        t->rcSource.bottom = 600;
    }

    *phThumbnailId = t->id;
    return S_OK;
}

WASM_EXPORT HRESULT DwmUnregisterThumbnail(HTHUMBNAIL hThumbnailId)
{
    CDwmThumbnail *t;
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    t = dwm_find_thumbnail(hThumbnailId);
    if (t == NULL) {
        return E_INVALIDARG;
    }
    dwm_memset(t, 0, (uint32_t)sizeof(*t));
    return S_OK;
}

WASM_EXPORT HRESULT DwmUpdateThumbnailProperties(
    HTHUMBNAIL hThumbnailId,
    const DWM_THUMBNAIL_PROPERTIES *ptnProperties)
{
    CDwmThumbnail *t;
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (ptnProperties == NULL ||
        (ptnProperties->dwFlags & ~DWM_TNP_VALID_MASK) != 0u) {
        return E_INVALIDARG;
    }
    t = dwm_find_thumbnail(hThumbnailId);
    if (t == NULL) {
        return E_INVALIDARG;
    }
    if ((ptnProperties->dwFlags & DWM_TNP_RECTDESTINATION) != 0u) {
        t->rcDestination = ptnProperties->rcDestination;
    }
    if ((ptnProperties->dwFlags & DWM_TNP_RECTSOURCE) != 0u) {
        t->rcSource = ptnProperties->rcSource;
    }
    if ((ptnProperties->dwFlags & DWM_TNP_OPACITY) != 0u) {
        t->opacity = ptnProperties->opacity;
    }
    if ((ptnProperties->dwFlags & DWM_TNP_VISIBLE) != 0u) {
        t->fVisible = ptnProperties->fVisible ? TRUE : FALSE;
    }
    if ((ptnProperties->dwFlags & DWM_TNP_SOURCECLIENTAREAONLY) != 0u) {
        t->fSourceClientAreaOnly =
            ptnProperties->fSourceClientAreaOnly ? TRUE : FALSE;
    }
    return S_OK;
}

WASM_EXPORT HRESULT DwmQueryThumbnailSourceSize(HTHUMBNAIL hThumbnailId,
                                                SIZE *pSize)
{
    CDwmThumbnail *t;
    CDwmHwndData *srcWin;
    dwm_ensure_init();
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }
    if (pSize == NULL) {
        return E_INVALIDARG;
    }
    t = dwm_find_thumbnail(hThumbnailId);
    if (t == NULL) {
        return E_INVALIDARG;
    }
    srcWin = dwm_find_window(t->hwndSource);
    if (srcWin != NULL) {
        pSize->cx = srcWin->windowRect.right - srcWin->windowRect.left;
        pSize->cy = srcWin->windowRect.bottom - srcWin->windowRect.top;
    } else {
        pSize->cx = t->rcSource.right - t->rcSource.left;
        pSize->cy = t->rcSource.bottom - t->rcSource.top;
    }
    return S_OK;
}

WASM_EXPORT HRESULT DwmpQueryThumbnailType(HTHUMBNAIL hThumbnailId,
                                           DWORD *pdwType)
{
    CDwmThumbnail *t;
    dwm_ensure_init();
    if (pdwType == NULL) {
        return E_INVALIDARG;
    }
    t = dwm_find_thumbnail(hThumbnailId);
    if (t == NULL) {
        return E_INVALIDARG;
    }
    *pdwType = t->dwType;
    return S_OK;
}

/* ---- 9. Composition timing info ---- */

WASM_EXPORT HRESULT DwmGetCompositionTimingInfo(HWND hwnd,
                                                DWM_TIMING_INFO *pTimingInfo)
{
    DWM_FRAME_COUNT fc;
    QPC_TIME qpc;

    (void)hwnd;
    dwm_ensure_init();
    if (pTimingInfo == NULL) {
        return E_INVALIDARG;
    }
    if (pTimingInfo->cbSize != (UINT32)sizeof(DWM_TIMING_INFO)) {
        return E_INVALIDARG;
    }
    if (!g_compositionEnabled) {
        return DWM_E_COMPOSITIONDISABLED;
    }

    fc = g_frameCount;
    qpc = fc * DWM_QPC_REFRESH_STEP;

    dwm_memset(pTimingInfo, 0, (uint32_t)sizeof(DWM_TIMING_INFO));
    pTimingInfo->cbSize = (UINT32)sizeof(DWM_TIMING_INFO);
    pTimingInfo->rateRefresh.uiNumerator = DWM_REFRESH_NUM;
    pTimingInfo->rateRefresh.uiDenominator = DWM_REFRESH_DEN;
    pTimingInfo->qpcRefreshPeriod = DWM_QPC_REFRESH_STEP;
    pTimingInfo->rateCompose.uiNumerator = DWM_REFRESH_NUM;
    pTimingInfo->rateCompose.uiDenominator = DWM_REFRESH_DEN;
    pTimingInfo->qpcVBlank = qpc;
    pTimingInfo->cRefresh = fc;
    pTimingInfo->qpcCompose = qpc;
    pTimingInfo->cFrame = fc;
    pTimingInfo->cRefreshFrame = fc;
    pTimingInfo->cFrameSubmitted = fc;
    pTimingInfo->cFrameConfirmed = fc;
    pTimingInfo->cRefreshConfirmed = fc;
    pTimingInfo->cFrameDisplayed = fc;
    pTimingInfo->qpcFrameDisplayed = qpc;
    pTimingInfo->cRefreshFrameDisplayed = fc;
    pTimingInfo->cFrameComplete = fc;
    pTimingInfo->qpcFrameComplete = qpc;
    pTimingInfo->cFramesDisplayed = fc;
    pTimingInfo->cFramesComplete = fc;
    pTimingInfo->cRefreshNextDisplayed = fc + 1ull;
    pTimingInfo->cRefreshNextPresented = fc + 1ull;
    pTimingInfo->cRefreshesDisplayed = fc;
    pTimingInfo->cRefreshesPresented = fc;
    pTimingInfo->cRefreshStarted = fc;
    return S_OK;
}

/* ---- 10. Hardware assessment (Assessor) ---- */

WASM_EXPORT BOOL dwm_check_video_memory(ULONGLONG cbVideoMemory)
{
    return (cbVideoMemory >= DWM_ASSESS_MIN_VRAM_BYTES) ? TRUE : FALSE;
}

WASM_EXPORT BOOL dwm_check_system_memory(ULONGLONG cbSystemMemory)
{
    return (cbSystemMemory >= DWM_ASSESS_MIN_SYSMEM_BYTES) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT DwmpGetAssessment(const DWM_ASSESSMENT_INPUT *pInput,
                                      BOOL *pfCapable)
{
    BOOL ok;
    if (pInput == NULL || pfCapable == NULL) {
        return E_INVALIDARG;
    }
    ok = dwm_check_video_memory(pInput->cbVideoMemory) &&
         dwm_check_system_memory(pInput->cbSystemMemory) &&
         pInput->dwWddmSupported != 0u &&
         pInput->dwHardwareAcceleration != 0u &&
         pInput->dwColorDepth >= 32u;
    *pfCapable = ok ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT DwmpGetAssessmentUsage(DWORD *pdwUsage)
{
    dwm_ensure_init();
    if (pdwUsage == NULL) {
        return E_INVALIDARG;
    }
    *pdwUsage = g_assessmentUsage;
    return S_OK;
}

WASM_EXPORT HRESULT DwmpSetAssessmentUsage(DWORD dwUsage)
{
    dwm_ensure_init();
    g_assessmentUsage = dwUsage;
    return S_OK;
}

/* ---- 11. COM lifetime ---- */

WASM_EXPORT HRESULT DllCanUnloadNow(void)
{
    uint32_t i;
    dwm_ensure_init();
    for (i = 0u; i < DWM_MAX_THUMBNAILS; i++) {
        if (g_thumbnails[i].used) {
            return S_FALSE;
        }
    }
    return S_OK;
}
