/*
 * Modern Windows (Vista / Win7 / Win8.1 / Win10 / Win11) dwmcore.dll core
 * compositor engine ported to standalone C for wasm32-freestanding.
 *
 * Verified origins and specifications:
 *   - Windows DWM compositor architecture (dwmcore.dll / uDWM.dll):
 *       dirty-rect region accumulator with merge/subtract/intersect/bounds,
 *       Z-order visual/surface list with opaque front-to-back occlusion culling
 *       and visible-rect computation, QPC/VSync frame timing and pacing math,
 *       premultiplied RGBA32 Porter-Duff over, 3-pass separable sliding-window
 *       box blur, and Aero Glass / Acrylic / Mica material tinting.
 *   - Windows SDK dwmapi.h DWM_TIMING_INFO and UNSIGNED_RATIO contracts
 *     (matching recomp-c/modern/dwmapi.c).
 *   - Repository overlapping contracts:
 *       rust/crates/vibe-win/src/dwm_exact/aero_blur.rs (box_radii_for_sigma,
 *         3-pass separable box blur, Win7 Sky Aero colorization/afterglow/
 *         125-degree diagonal glass reflection, Win10 Acrylic, Win11 Mica).
 *       rust/crates/vibe-win/src/dwm_exact/mod.rs (dirty-rect bit-exactness
 *         and Glass balance defaults).
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit exported parameters use BYTE (uint8_t) for wasm32 JS ABI safety.
 */

#include <stdint.h>
#include <stddef.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / DWM types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT32;
typedef int32_t  INT32;
typedef int64_t  INT64;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef uint64_t ULONGLONG;
typedef uint64_t QPC_TIME;
typedef uint64_t DWM_FRAME_COUNT;

#define TRUE  1
#define FALSE 0

/* ---- HRESULT codes ---- */

#define S_OK           ((HRESULT)0x00000000)
#define S_FALSE        ((HRESULT)0x00000001)
#define E_POINTER      ((HRESULT)0x80004003)
#define E_FAIL         ((HRESULT)0x80004005)
#define E_HANDLE       ((HRESULT)0x80070006)
#define E_OUTOFMEMORY  ((HRESULT)0x8007000E)
#define E_INVALIDARG   ((HRESULT)0x80070057)

/* ---- Core limits (static pools) ---- */

#define DWM_CORE_ABI_VERSION      1u
#define DWM_MAX_REGIONS           32u
#define DWM_MAX_REGION_RECTS      64u
#define DWM_MAX_VISUALS           64u
#define DWM_MAX_BLUR_DIM          512u
#define DWM_SCRATCH_PIXELS        (256u * 256u)
#define DWM_SCRATCH_BYTES         (DWM_SCRATCH_PIXELS * 4u)
#define DWM_BLUR_TEMP_BYTES       (DWM_MAX_BLUR_DIM * DWM_MAX_BLUR_DIM * 4u)
#define DWM_BLUR_LINE_RGBA        (DWM_MAX_BLUR_DIM * 4u)

/* Default QPC frequency and refresh rate (matches dwmapi.c) */
#define DWM_DEFAULT_QPC_FREQ      10000000ull
#define DWM_DEFAULT_REFRESH_NUM   60u
#define DWM_DEFAULT_REFRESH_DEN   1u

/* Win7 Sky Aero default colorization parameters (from dwm_exact/aero_blur.rs) */
#define DWM_WIN7_SKY_ACTIVE_COLOR     0xFF74B8FCu
#define DWM_WIN7_SKY_INACTIVE_COLOR   0xFF9AC6F0u
#define DWM_WIN7_SKY_COLOR_BAL_PCT    24u
#define DWM_WIN7_SKY_AFTERGLOW_PCT    32u
#define DWM_WIN7_SKY_BLUR_BAL_PCT     52u
#define DWM_WIN7_SKY_REFLECT_PCT      55u

/* Visual flags */
#define DWM_VIS_VISIBLE    0x00000001u
#define DWM_VIS_OPAQUE     0x00000002u
#define DWM_VIS_GLASS      0x00000004u
#define DWM_VIS_BLUR       0x00000008u
#define DWM_VIS_HAS_CLIP   0x00000010u
#define DWM_VIS_DIRTY      0x00000020u

/* ---- Freestanding helpers (no libc imports) ---- */

static void dwm_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void dwm_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static INT32 dwm_min_i32(INT32 a, INT32 b) { return a < b ? a : b; }
static INT32 dwm_max_i32(INT32 a, INT32 b) { return a > b ? a : b; }

static INT32 dwm_clamp_i32(INT32 v, INT32 lo, INT32 hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static BYTE dwm_clamp_u8(INT32 v) {
    if (v < 0) return 0u;
    if (v > 255) return 255u;
    return (BYTE)v;
}

static UINT32 dwm_isqrt_u32(UINT32 n) {
    UINT32 x = n;
    UINT32 y;
    if (n == 0u) return 0u;
    y = (x + 1u) >> 1;
    while (y < x) {
        x = y;
        y = (x + n / x) >> 1;
    }
    return x;
}

/* ---- Geometry & Region structures ---- */

typedef struct {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;
} DWM_RECT;

typedef struct {
    BOOL     in_use;
    UINT32   count;
    DWM_RECT rects[DWM_MAX_REGION_RECTS];
} DWM_REGION;

typedef struct {
    UINT32 uiNumerator;
    UINT32 uiDenominator;
} DWM_UNSIGNED_RATIO;

/* Matches dwmapi.h DWM_TIMING_INFO field order (all scalar fields, no padding surprises). */
typedef struct {
    UINT32             cbSize;
    DWM_UNSIGNED_RATIO rateRefresh;
    QPC_TIME           qpcRefreshPeriod;
    DWM_UNSIGNED_RATIO rateCompose;
    QPC_TIME           qpcVBlank;
    DWM_FRAME_COUNT    cRefresh;
    UINT32             cDXRefresh;
    QPC_TIME           qpcCompose;
    DWM_FRAME_COUNT    cFrame;
    UINT32             cDXPresent;
    DWM_FRAME_COUNT    cRefreshFrame;
    DWM_FRAME_COUNT    cFrameSubmitted;
    UINT32             cDXPresentSubmitted;
    DWM_FRAME_COUNT    cFrameConfirmed;
    UINT32             cDXPresentConfirmed;
    DWM_FRAME_COUNT    cRefreshConfirmed;
    UINT32             cDXRefreshConfirmed;
    DWM_FRAME_COUNT    cFramesLate;
    UINT32             cFramesOutstanding;
    DWM_FRAME_COUNT    cFrameDisplayed;
    QPC_TIME           qpcFrameDisplayed;
    DWM_FRAME_COUNT    cRefreshFrameDisplayed;
    DWM_FRAME_COUNT    cFrameComplete;
    QPC_TIME           qpcFrameComplete;
    DWM_FRAME_COUNT    cFramePending;
    QPC_TIME           qpcFramePending;
    DWM_FRAME_COUNT    cFramesDisplayed;
    DWM_FRAME_COUNT    cFramesComplete;
    DWM_FRAME_COUNT    cFramesPending;
    DWM_FRAME_COUNT    cFramesAvailable;
    DWM_FRAME_COUNT    cFramesDropped;
    DWM_FRAME_COUNT    cFramesMissed;
    DWM_FRAME_COUNT    cRefreshNextDisplayed;
    DWM_FRAME_COUNT    cRefreshNextPresented;
    DWM_FRAME_COUNT    cRefreshesDisplayed;
    DWM_FRAME_COUNT    cRefreshesPresented;
    DWM_FRAME_COUNT    cRefreshStarted;
    ULONGLONG          cPixelsReceived;
    ULONGLONG          cPixelsDrawn;
    DWM_FRAME_COUNT    cBuffersEmpty;
} DWM_TIMING_INFO;

/* ---- Visual node (scene graph / Z-order culling) ---- */

typedef struct {
    BOOL     in_use;
    UINT32   id;
    DWM_RECT bounds;
    DWM_RECT clip;
    INT32    z_order;
    UINT32   flags;
    BYTE     opacity;
    BYTE     blur_radius;
    UINT32   tint_argb;
    UINT32   surface_id;

    /* Solved outputs */
    DWM_RECT clipped_rect;
    UINT32   visible_region; /* 1-based region handle */
    INT32    visible_area;
    INT32    occluded_area;
    BOOL     fully_occluded;
    BOOL     needs_compose;
    BOOL     needs_blur_backdrop;
} DWM_VISUAL;

/* ---- Static pools ---- */

static DWM_REGION g_regions[DWM_MAX_REGIONS];
static DWM_REGION g_dirty_acc;
static DWM_REGION g_occluder;
static DWM_REGION g_scratch_region;

static DWM_VISUAL g_visuals[DWM_MAX_VISUALS];
static UINT32     g_sorted_front_to_back[DWM_MAX_VISUALS];
static UINT32     g_sorted_count = 0u;
static UINT32     g_culled_count = 0u;
static INT32      g_viewport_w = 1280;
static INT32      g_viewport_h = 720;
static INT32      g_total_visible_area = 0;
static INT32      g_total_occluded_area = 0;

/* Internal timing state */
static QPC_TIME        g_qpc_freq = DWM_DEFAULT_QPC_FREQ;
static QPC_TIME        g_qpc_anchor = 0ull;
static QPC_TIME        g_last_compose_start = 0ull;
static QPC_TIME        g_last_compose_duration = 0ull;
static QPC_TIME        g_avg_compose_duration = 0ull;
static BOOL            g_timing_inited = FALSE;
static DWM_TIMING_INFO g_timing;

/* Static pixel staging buffer (exposed to JS via DwmCoreScratchPtr) */
static BYTE g_pixel_scratch[DWM_SCRATCH_BYTES];
/* Internal blur ping-pong buffer for 3-pass separable box blur */
static BYTE g_blur_buf_a[DWM_BLUR_TEMP_BYTES];
static BYTE g_blur_buf_b[DWM_BLUR_TEMP_BYTES];
static UINT32 g_blur_col_sum_r[DWM_MAX_BLUR_DIM];
static UINT32 g_blur_col_sum_g[DWM_MAX_BLUR_DIM];
static UINT32 g_blur_col_sum_b[DWM_MAX_BLUR_DIM];
static UINT32 g_blur_col_sum_a[DWM_MAX_BLUR_DIM];

/* ---- Internal rect helpers ---- */

static BOOL rect_is_empty(DWM_RECT r) {
    return (r.right <= r.left || r.bottom <= r.top) ? TRUE : FALSE;
}

static INT32 rect_area_i32(DWM_RECT r) {
    INT64 w, h, a;
    if (rect_is_empty(r)) return 0;
    w = (INT64)r.right - (INT64)r.left;
    h = (INT64)r.bottom - (INT64)r.top;
    a = w * h;
    if (a > 0x7FFFFFFFll) return 0x7FFFFFFF;
    return (INT32)a;
}

static BOOL rect_intersects(DWM_RECT a, DWM_RECT b) {
    if (rect_is_empty(a) || rect_is_empty(b)) return FALSE;
    return (a.left < b.right && b.left < a.right &&
            a.top < b.bottom && b.top < a.bottom) ? TRUE : FALSE;
}

static BOOL rect_contains_rect(DWM_RECT outer, DWM_RECT inner) {
    if (rect_is_empty(inner)) return TRUE;
    if (rect_is_empty(outer)) return FALSE;
    return (outer.left <= inner.left && outer.top <= inner.top &&
            outer.right >= inner.right && outer.bottom >= inner.bottom) ? TRUE : FALSE;
}

static DWM_RECT rect_intersect(DWM_RECT a, DWM_RECT b) {
    DWM_RECT out;
    out.left   = dwm_max_i32(a.left, b.left);
    out.top    = dwm_max_i32(a.top, b.top);
    out.right  = dwm_min_i32(a.right, b.right);
    out.bottom = dwm_min_i32(a.bottom, b.bottom);
    if (rect_is_empty(out)) {
        out.left = 0; out.top = 0; out.right = 0; out.bottom = 0;
    }
    return out;
}

static DWM_RECT rect_union_bounds(DWM_RECT a, DWM_RECT b) {
    DWM_RECT out;
    if (rect_is_empty(a)) return b;
    if (rect_is_empty(b)) return a;
    out.left   = dwm_min_i32(a.left, b.left);
    out.top    = dwm_min_i32(a.top, b.top);
    out.right  = dwm_max_i32(a.right, b.right);
    out.bottom = dwm_max_i32(a.bottom, b.bottom);
    return out;
}

static BOOL rect_can_merge_exact(DWM_RECT a, DWM_RECT b) {
    /* Identical vertical span and horizontally touching/overlapping */
    if (a.top == b.top && a.bottom == b.bottom) {
        if (a.left <= b.right && b.left <= a.right) return TRUE;
    }
    /* Identical horizontal span and vertically touching/overlapping */
    if (a.left == b.left && a.right == b.right) {
        if (a.top <= b.bottom && b.top <= a.bottom) return TRUE;
    }
    return FALSE;
}

static DWM_RECT make_rect(LONG l, LONG t, LONG r, LONG b) {
    DWM_RECT out;
    out.left = l; out.top = t; out.right = r; out.bottom = b;
    return out;
}

/* ---- Internal region solver helpers ---- */

static DWM_REGION *region_from_handle(UINT32 handle) {
    if (handle == 0u || handle > DWM_MAX_REGIONS) return NULL;
    if (!g_regions[handle - 1u].in_use) return NULL;
    return &g_regions[handle - 1u];
}

static void region_reset_internal(DWM_REGION *reg) {
    reg->count = 0u;
}

/* Coalesce the pair with minimal bounding-box area overhead when full. */
static void region_coalesce_one(DWM_REGION *reg) {
    UINT32 i, j;
    UINT32 best_i = 0u, best_j = 1u;
    INT64 best_waste = 0x7FFFFFFFFFFFFFFFll;
    if (reg->count < 2u) return;
    for (i = 0u; i < reg->count; i++) {
        INT64 ai = (INT64)rect_area_i32(reg->rects[i]);
        for (j = i + 1u; j < reg->count; j++) {
            DWM_RECT u = rect_union_bounds(reg->rects[i], reg->rects[j]);
            INT64 au = (INT64)(u.right - u.left) * (INT64)(u.bottom - u.top);
            INT64 aj = (INT64)rect_area_i32(reg->rects[j]);
            INT64 waste = au - (ai + aj);
            if (waste < best_waste) {
                best_waste = waste;
                best_i = i;
                best_j = j;
            }
        }
    }
    reg->rects[best_i] = rect_union_bounds(reg->rects[best_i], reg->rects[best_j]);
    reg->count--;
    reg->rects[best_j] = reg->rects[reg->count];
}

static void region_push_raw(DWM_REGION *reg, DWM_RECT r) {
    if (rect_is_empty(r)) return;
    if (reg->count >= DWM_MAX_REGION_RECTS) {
        region_coalesce_one(reg);
    }
    reg->rects[reg->count++] = r;
}

static void region_simplify_internal(DWM_REGION *reg) {
    UINT32 i, j;
    BOOL changed = TRUE;
    UINT32 passes = 0u;

    /* Drop empty rects first */
    i = 0u;
    while (i < reg->count) {
        if (rect_is_empty(reg->rects[i])) {
            reg->count--;
            reg->rects[i] = reg->rects[reg->count];
        } else {
            i++;
        }
    }

    /* Repeatedly remove contained rects and merge exact adjacent/overlapping spans */
    while (changed && passes < 8u) {
        changed = FALSE;
        passes++;
        for (i = 0u; i < reg->count; i++) {
            for (j = i + 1u; j < reg->count; ) {
                DWM_RECT a = reg->rects[i];
                DWM_RECT b = reg->rects[j];
                if (rect_contains_rect(a, b)) {
                    reg->count--;
                    reg->rects[j] = reg->rects[reg->count];
                    changed = TRUE;
                    continue;
                }
                if (rect_contains_rect(b, a)) {
                    reg->rects[i] = b;
                    reg->count--;
                    reg->rects[j] = reg->rects[reg->count];
                    changed = TRUE;
                    continue;
                }
                if (rect_can_merge_exact(a, b)) {
                    reg->rects[i] = rect_union_bounds(a, b);
                    reg->count--;
                    reg->rects[j] = reg->rects[reg->count];
                    changed = TRUE;
                    continue;
                }
                j++;
            }
        }
    }
}

/* Subtract rect `cut` from `reg` in place, producing up to 4 disjoint bands per split. */
static void region_subtract_rect_internal(DWM_REGION *reg, DWM_RECT cut) {
    UINT32 orig_count;
    UINT32 i;
    DWM_RECT out[DWM_MAX_REGION_RECTS];
    UINT32 out_count = 0u;

    if (rect_is_empty(cut) || reg->count == 0u) return;

    orig_count = reg->count;
    for (i = 0u; i < orig_count; i++) {
        DWM_RECT r = reg->rects[i];
        DWM_RECT isect;
        if (!rect_intersects(r, cut)) {
            if (out_count < DWM_MAX_REGION_RECTS) {
                out[out_count++] = r;
            }
            continue;
        }
        isect = rect_intersect(r, cut);
        /* Top band */
        if (r.top < isect.top && out_count < DWM_MAX_REGION_RECTS) {
            out[out_count++] = make_rect(r.left, r.top, r.right, isect.top);
        }
        /* Bottom band */
        if (isect.bottom < r.bottom && out_count < DWM_MAX_REGION_RECTS) {
            out[out_count++] = make_rect(r.left, isect.bottom, r.right, r.bottom);
        }
        /* Left band (between isect.top and isect.bottom) */
        if (r.left < isect.left && out_count < DWM_MAX_REGION_RECTS) {
            out[out_count++] = make_rect(r.left, isect.top, isect.left, isect.bottom);
        }
        /* Right band (between isect.top and isect.bottom) */
        if (isect.right < r.right && out_count < DWM_MAX_REGION_RECTS) {
            out[out_count++] = make_rect(isect.right, isect.top, r.right, isect.bottom);
        }
    }

    reg->count = out_count;
    for (i = 0u; i < out_count; i++) {
        reg->rects[i] = out[i];
    }
    region_simplify_internal(reg);
}

/* Add rect `add` keeping region disjoint (subtract existing coverage first, or merge). */
static void region_add_rect_internal(DWM_REGION *reg, DWM_RECT add) {
    UINT32 i;
    if (rect_is_empty(add)) return;

    /* Fast path: already contained */
    for (i = 0u; i < reg->count; i++) {
        if (rect_contains_rect(reg->rects[i], add)) {
            return;
        }
    }

    /* Fast path: merge directly if exact span match */
    for (i = 0u; i < reg->count; i++) {
        if (rect_can_merge_exact(reg->rects[i], add)) {
            reg->rects[i] = rect_union_bounds(reg->rects[i], add);
            region_simplify_internal(reg);
            return;
        }
    }

    /* Subtract `add` from existing rects to guarantee disjointness, then append `add`. */
    region_subtract_rect_internal(reg, add);
    region_push_raw(reg, add);
    region_simplify_internal(reg);
}

static void region_subtract_region_internal(DWM_REGION *dst, const DWM_REGION *sub) {
    UINT32 i;
    for (i = 0u; i < sub->count; i++) {
        region_subtract_rect_internal(dst, sub->rects[i]);
        if (dst->count == 0u) break;
    }
}

static void region_union_region_internal(DWM_REGION *dst, const DWM_REGION *src) {
    UINT32 i;
    for (i = 0u; i < src->count; i++) {
        region_add_rect_internal(dst, src->rects[i]);
    }
}

static void region_intersect_rect_internal(DWM_REGION *reg, DWM_RECT clip) {
    UINT32 i = 0u;
    if (rect_is_empty(clip)) {
        reg->count = 0u;
        return;
    }
    while (i < reg->count) {
        DWM_RECT isect = rect_intersect(reg->rects[i], clip);
        if (rect_is_empty(isect)) {
            reg->count--;
            reg->rects[i] = reg->rects[reg->count];
        } else {
            reg->rects[i] = isect;
            i++;
        }
    }
    region_simplify_internal(reg);
}

static void region_intersect_region_internal(DWM_REGION *dst, const DWM_REGION *other) {
    DWM_REGION out;
    UINT32 i, j;
    out.in_use = TRUE;
    out.count = 0u;
    for (i = 0u; i < dst->count; i++) {
        for (j = 0u; j < other->count; j++) {
            DWM_RECT isect = rect_intersect(dst->rects[i], other->rects[j]);
            if (!rect_is_empty(isect)) {
                region_add_rect_internal(&out, isect);
            }
        }
    }
    dst->count = out.count;
    for (i = 0u; i < out.count; i++) {
        dst->rects[i] = out.rects[i];
    }
}

static DWM_RECT region_bounds_internal(const DWM_REGION *reg) {
    DWM_RECT b;
    UINT32 i;
    if (reg->count == 0u) {
        return make_rect(0, 0, 0, 0);
    }
    b = reg->rects[0];
    for (i = 1u; i < reg->count; i++) {
        b = rect_union_bounds(b, reg->rects[i]);
    }
    return b;
}

static INT32 region_area_internal(const DWM_REGION *reg) {
    INT64 total = 0;
    UINT32 i;
    for (i = 0u; i < reg->count; i++) {
        total += (INT64)rect_area_i32(reg->rects[i]);
    }
    if (total > 0x7FFFFFFFll) return 0x7FFFFFFF;
    return (INT32)total;
}

static BOOL region_contains_point_internal(const DWM_REGION *reg, INT32 x, INT32 y) {
    UINT32 i;
    for (i = 0u; i < reg->count; i++) {
        DWM_RECT r = reg->rects[i];
        if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) {
            return TRUE;
        }
    }
    return FALSE;
}

/* ---- Exported metadata & scratch buffer ---- */

WASM_EXPORT UINT32 DwmCoreGetAbiVersion(void) { return DWM_CORE_ABI_VERSION; }
WASM_EXPORT UINT32 DwmCoreGetMaxRegions(void) { return DWM_MAX_REGIONS; }
WASM_EXPORT UINT32 DwmCoreGetMaxRegionRects(void) { return DWM_MAX_REGION_RECTS; }
WASM_EXPORT UINT32 DwmCoreGetMaxVisuals(void) { return DWM_MAX_VISUALS; }
WASM_EXPORT UINT32 DwmCoreGetTimingInfoSize(void) { return (UINT32)sizeof(DWM_TIMING_INFO); }
WASM_EXPORT UINT32 DwmCoreGetRectSize(void) { return (UINT32)sizeof(DWM_RECT); }
WASM_EXPORT BYTE *DwmCoreScratchPtr(void) { return g_pixel_scratch; }
WASM_EXPORT UINT32 DwmCoreScratchSize(void) { return DWM_SCRATCH_BYTES; }

/* ---- Exported rect helpers ---- */

WASM_EXPORT BOOL DwmCoreRectIsEmpty(LONG l, LONG t, LONG r, LONG b) {
    return rect_is_empty(make_rect(l, t, r, b));
}

WASM_EXPORT INT32 DwmCoreRectArea(LONG l, LONG t, LONG r, LONG b) {
    return rect_area_i32(make_rect(l, t, r, b));
}

WASM_EXPORT BOOL DwmCoreRectIntersects(
    LONG al, LONG at, LONG ar, LONG ab,
    LONG bl, LONG bt, LONG br, LONG bb) {
    return rect_intersects(make_rect(al, at, ar, ab), make_rect(bl, bt, br, bb));
}

WASM_EXPORT BOOL DwmCoreRectIntersect(
    LONG al, LONG at, LONG ar, LONG ab,
    LONG bl, LONG bt, LONG br, LONG bb,
    DWM_RECT *out_rect) {
    DWM_RECT res;
    if (!out_rect) return FALSE;
    res = rect_intersect(make_rect(al, at, ar, ab), make_rect(bl, bt, br, bb));
    *out_rect = res;
    return rect_is_empty(res) ? FALSE : TRUE;
}

WASM_EXPORT BOOL DwmCoreRectUnionBounds(
    LONG al, LONG at, LONG ar, LONG ab,
    LONG bl, LONG bt, LONG br, LONG bb,
    DWM_RECT *out_rect) {
    DWM_RECT res;
    if (!out_rect) return FALSE;
    res = rect_union_bounds(make_rect(al, at, ar, ab), make_rect(bl, bt, br, bb));
    *out_rect = res;
    return rect_is_empty(res) ? FALSE : TRUE;
}

/* ---- Exported region pool API ---- */

WASM_EXPORT UINT32 DwmCoreRegionCreate(void) {
    UINT32 i;
    for (i = 0u; i < DWM_MAX_REGIONS; i++) {
        if (!g_regions[i].in_use) {
            g_regions[i].in_use = TRUE;
            g_regions[i].count = 0u;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT HRESULT DwmCoreRegionDestroy(UINT32 handle) {
    DWM_REGION *reg = region_from_handle(handle);
    if (!reg) return E_HANDLE;
    reg->in_use = FALSE;
    reg->count = 0u;
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreRegionReset(UINT32 handle) {
    DWM_REGION *reg = region_from_handle(handle);
    if (!reg) return E_HANDLE;
    region_reset_internal(reg);
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreRegionCopy(UINT32 dst_handle, UINT32 src_handle) {
    DWM_REGION *dst = region_from_handle(dst_handle);
    DWM_REGION *src = region_from_handle(src_handle);
    UINT32 i;
    if (!dst || !src) return E_HANDLE;
    dst->count = src->count;
    for (i = 0u; i < src->count; i++) {
        dst->rects[i] = src->rects[i];
    }
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreRegionAddRect(UINT32 handle, LONG l, LONG t, LONG r, LONG b) {
    DWM_REGION *reg = region_from_handle(handle);
    if (!reg) return E_HANDLE;
    region_add_rect_internal(reg, make_rect(l, t, r, b));
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreRegionSubtractRect(UINT32 handle, LONG l, LONG t, LONG r, LONG b) {
    DWM_REGION *reg = region_from_handle(handle);
    if (!reg) return E_HANDLE;
    region_subtract_rect_internal(reg, make_rect(l, t, r, b));
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreRegionSubtractRegion(UINT32 dst_handle, UINT32 sub_handle) {
    DWM_REGION *dst = region_from_handle(dst_handle);
    DWM_REGION *sub = region_from_handle(sub_handle);
    if (!dst || !sub) return E_HANDLE;
    if (dst == sub) {
        dst->count = 0u;
        return S_OK;
    }
    region_subtract_region_internal(dst, sub);
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreRegionUnionRegion(UINT32 dst_handle, UINT32 src_handle) {
    DWM_REGION *dst = region_from_handle(dst_handle);
    DWM_REGION *src = region_from_handle(src_handle);
    if (!dst || !src) return E_HANDLE;
    if (dst == src) return S_OK;
    region_union_region_internal(dst, src);
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreRegionIntersectRect(UINT32 handle, LONG l, LONG t, LONG r, LONG b) {
    DWM_REGION *reg = region_from_handle(handle);
    if (!reg) return E_HANDLE;
    region_intersect_rect_internal(reg, make_rect(l, t, r, b));
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreRegionIntersectRegion(UINT32 dst_handle, UINT32 other_handle) {
    DWM_REGION *dst = region_from_handle(dst_handle);
    DWM_REGION *other = region_from_handle(other_handle);
    if (!dst || !other) return E_HANDLE;
    if (dst == other) return S_OK;
    region_intersect_region_internal(dst, other);
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreRegionSimplify(UINT32 handle) {
    DWM_REGION *reg = region_from_handle(handle);
    if (!reg) return E_HANDLE;
    region_simplify_internal(reg);
    return S_OK;
}

WASM_EXPORT UINT32 DwmCoreRegionGetRectCount(UINT32 handle) {
    DWM_REGION *reg = region_from_handle(handle);
    return reg ? reg->count : 0u;
}

WASM_EXPORT HRESULT DwmCoreRegionGetRect(UINT32 handle, UINT32 index, DWM_RECT *out_rect) {
    DWM_REGION *reg = region_from_handle(handle);
    if (!reg) return E_HANDLE;
    if (!out_rect) return E_POINTER;
    if (index >= reg->count) return E_INVALIDARG;
    *out_rect = reg->rects[index];
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreRegionGetBounds(UINT32 handle, DWM_RECT *out_rect) {
    DWM_REGION *reg = region_from_handle(handle);
    if (!reg) return E_HANDLE;
    if (!out_rect) return E_POINTER;
    *out_rect = region_bounds_internal(reg);
    return S_OK;
}

WASM_EXPORT INT32 DwmCoreRegionGetTotalArea(UINT32 handle) {
    DWM_REGION *reg = region_from_handle(handle);
    return reg ? region_area_internal(reg) : 0;
}

WASM_EXPORT BOOL DwmCoreRegionIsEmpty(UINT32 handle) {
    DWM_REGION *reg = region_from_handle(handle);
    if (!reg) return TRUE;
    return reg->count == 0u ? TRUE : FALSE;
}

WASM_EXPORT BOOL DwmCoreRegionContainsPoint(UINT32 handle, INT32 x, INT32 y) {
    DWM_REGION *reg = region_from_handle(handle);
    if (!reg) return FALSE;
    return region_contains_point_internal(reg, x, y);
}

/* ---- Global dirty-rect accumulator convenience API ---- */

WASM_EXPORT void DwmCoreDirtyReset(void) {
    g_dirty_acc.in_use = TRUE;
    g_dirty_acc.count = 0u;
}

WASM_EXPORT void DwmCoreDirtyAdd(LONG l, LONG t, LONG r, LONG b) {
    g_dirty_acc.in_use = TRUE;
    region_add_rect_internal(&g_dirty_acc, make_rect(l, t, r, b));
}

WASM_EXPORT void DwmCoreDirtySubtract(LONG l, LONG t, LONG r, LONG b) {
    g_dirty_acc.in_use = TRUE;
    region_subtract_rect_internal(&g_dirty_acc, make_rect(l, t, r, b));
}

WASM_EXPORT void DwmCoreDirtySimplify(void) {
    region_simplify_internal(&g_dirty_acc);
}

WASM_EXPORT UINT32 DwmCoreDirtyGetCount(void) { return g_dirty_acc.count; }
WASM_EXPORT INT32 DwmCoreDirtyGetArea(void) { return region_area_internal(&g_dirty_acc); }

WASM_EXPORT HRESULT DwmCoreDirtyGetRect(UINT32 index, DWM_RECT *out_rect) {
    if (!out_rect) return E_POINTER;
    if (index >= g_dirty_acc.count) return E_INVALIDARG;
    *out_rect = g_dirty_acc.rects[index];
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreDirtyGetBounds(DWM_RECT *out_rect) {
    if (!out_rect) return E_POINTER;
    *out_rect = region_bounds_internal(&g_dirty_acc);
    return S_OK;
}

/* ---- Z-order scene & opaque front-to-back occlusion culling ---- */

static DWM_VISUAL *visual_from_id(UINT32 id) {
    if (id == 0u || id > DWM_MAX_VISUALS) return NULL;
    if (!g_visuals[id - 1u].in_use) return NULL;
    return &g_visuals[id - 1u];
}

WASM_EXPORT void DwmCoreSceneReset(void) {
    UINT32 i;
    for (i = 0u; i < DWM_MAX_VISUALS; i++) {
        if (g_visuals[i].in_use && g_visuals[i].visible_region != 0u) {
            DwmCoreRegionDestroy(g_visuals[i].visible_region);
        }
        dwm_zero(&g_visuals[i], sizeof(DWM_VISUAL));
    }
    g_sorted_count = 0u;
    g_culled_count = 0u;
    g_total_visible_area = 0;
    g_total_occluded_area = 0;
    g_occluder.count = 0u;
}

WASM_EXPORT void DwmCoreSceneSetViewport(INT32 width, INT32 height) {
    g_viewport_w = width > 0 ? width : 0;
    g_viewport_h = height > 0 ? height : 0;
}

WASM_EXPORT UINT32 DwmCoreVisualCreate(
    LONG l, LONG t, LONG r, LONG b, INT32 z_order, UINT32 flags, BYTE opacity) {
    UINT32 i;
    for (i = 0u; i < DWM_MAX_VISUALS; i++) {
        if (!g_visuals[i].in_use) {
            DWM_VISUAL *v = &g_visuals[i];
            UINT32 rgn = DwmCoreRegionCreate();
            dwm_zero(v, sizeof(DWM_VISUAL));
            v->in_use = TRUE;
            v->id = i + 1u;
            v->bounds = make_rect(l, t, r, b);
            v->z_order = z_order;
            v->flags = flags;
            v->opacity = opacity;
            v->tint_argb = DWM_WIN7_SKY_ACTIVE_COLOR;
            v->visible_region = rgn;
            return v->id;
        }
    }
    return 0u;
}

WASM_EXPORT HRESULT DwmCoreVisualDestroy(UINT32 id) {
    DWM_VISUAL *v = visual_from_id(id);
    if (!v) return E_HANDLE;
    if (v->visible_region != 0u) {
        DwmCoreRegionDestroy(v->visible_region);
    }
    dwm_zero(v, sizeof(DWM_VISUAL));
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreVisualSetBounds(UINT32 id, LONG l, LONG t, LONG r, LONG b) {
    DWM_VISUAL *v = visual_from_id(id);
    if (!v) return E_HANDLE;
    v->bounds = make_rect(l, t, r, b);
    v->flags |= DWM_VIS_DIRTY;
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreVisualSetClip(UINT32 id, LONG l, LONG t, LONG r, LONG b) {
    DWM_VISUAL *v = visual_from_id(id);
    if (!v) return E_HANDLE;
    v->clip = make_rect(l, t, r, b);
    v->flags |= (DWM_VIS_HAS_CLIP | DWM_VIS_DIRTY);
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreVisualClearClip(UINT32 id) {
    DWM_VISUAL *v = visual_from_id(id);
    if (!v) return E_HANDLE;
    v->flags &= ~DWM_VIS_HAS_CLIP;
    v->flags |= DWM_VIS_DIRTY;
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreVisualSetZOrder(UINT32 id, INT32 z_order) {
    DWM_VISUAL *v = visual_from_id(id);
    if (!v) return E_HANDLE;
    v->z_order = z_order;
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreVisualSetFlags(UINT32 id, UINT32 flags) {
    DWM_VISUAL *v = visual_from_id(id);
    if (!v) return E_HANDLE;
    v->flags = flags;
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreVisualSetOpacity(UINT32 id, BYTE opacity) {
    DWM_VISUAL *v = visual_from_id(id);
    if (!v) return E_HANDLE;
    v->opacity = opacity;
    v->flags |= DWM_VIS_DIRTY;
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreVisualSetGlassParams(UINT32 id, BYTE blur_radius, UINT32 tint_argb) {
    DWM_VISUAL *v = visual_from_id(id);
    if (!v) return E_HANDLE;
    v->blur_radius = blur_radius;
    v->tint_argb = tint_argb;
    v->flags |= DWM_VIS_DIRTY;
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreVisualSetSurfaceId(UINT32 id, UINT32 surface_id) {
    DWM_VISUAL *v = visual_from_id(id);
    if (!v) return E_HANDLE;
    v->surface_id = surface_id;
    return S_OK;
}

static BOOL visual_comes_before(const DWM_VISUAL *a, const DWM_VISUAL *b) {
    if (a->z_order != b->z_order) {
        return a->z_order > b->z_order ? TRUE : FALSE;
    }
    return a->id > b->id ? TRUE : FALSE;
}

/*
 * Solve front-to-back opaque occlusion culling.
 * If dirty_region_handle == 0, uses the full viewport as the active clip.
 * Returns the number of non-culled visuals that need compositing.
 */
WASM_EXPORT UINT32 DwmCoreSceneSolveOcclusion(UINT32 dirty_region_handle) {
    DWM_RECT vp = make_rect(0, 0, g_viewport_w, g_viewport_h);
    const DWM_REGION *dirty_filter = NULL;
    UINT32 i, j;
    UINT32 compose_count = 0u;

    if (dirty_region_handle != 0u) {
        dirty_filter = region_from_handle(dirty_region_handle);
    }

    g_sorted_count = 0u;
    g_culled_count = 0u;
    g_total_visible_area = 0;
    g_total_occluded_area = 0;
    g_occluder.in_use = TRUE;
    g_occluder.count = 0u;

    /* Collect active visible visuals */
    for (i = 0u; i < DWM_MAX_VISUALS; i++) {
        DWM_VISUAL *v = &g_visuals[i];
        if (!v->in_use) continue;
        v->visible_area = 0;
        v->occluded_area = 0;
        v->fully_occluded = TRUE;
        v->needs_compose = FALSE;
        v->needs_blur_backdrop = FALSE;
        if (v->visible_region != 0u) {
            DwmCoreRegionReset(v->visible_region);
        }
        if ((v->flags & DWM_VIS_VISIBLE) == 0u || v->opacity == 0u) {
            g_culled_count++;
            continue;
        }
        g_sorted_front_to_back[g_sorted_count++] = v->id;
    }

    /* Insertion sort front-to-back (higher z_order first, tie-break higher id) */
    for (i = 1u; i < g_sorted_count; i++) {
        UINT32 key_id = g_sorted_front_to_back[i];
        DWM_VISUAL *key_v = visual_from_id(key_id);
        j = i;
        while (j > 0u) {
            DWM_VISUAL *prev_v = visual_from_id(g_sorted_front_to_back[j - 1u]);
            if (visual_comes_before(key_v, prev_v)) {
                g_sorted_front_to_back[j] = g_sorted_front_to_back[j - 1u];
                j--;
            } else {
                break;
            }
        }
        g_sorted_front_to_back[j] = key_id;
    }

    /* Walk front-to-back, subtract opaque occluders */
    for (i = 0u; i < g_sorted_count; i++) {
        DWM_VISUAL *v = visual_from_id(g_sorted_front_to_back[i]);
        DWM_RECT clipped = rect_intersect(v->bounds, vp);
        INT32 base_area;
        DWM_REGION *vis_reg;
        BOOL is_solid_opaque;

        if (v->flags & DWM_VIS_HAS_CLIP) {
            clipped = rect_intersect(clipped, v->clip);
        }
        v->clipped_rect = clipped;
        base_area = rect_area_i32(clipped);
        if (base_area <= 0) {
            v->fully_occluded = TRUE;
            g_culled_count++;
            continue;
        }

        g_scratch_region.in_use = TRUE;
        g_scratch_region.count = 0u;
        region_add_rect_internal(&g_scratch_region, clipped);

        /* Subtract all solid opaque visuals in front of this one */
        region_subtract_region_internal(&g_scratch_region, &g_occluder);

        /* Compute total visible/occluded area relative to clipped bounds */
        v->visible_area = region_area_internal(&g_scratch_region);
        v->occluded_area = base_area - v->visible_area;
        if (v->occluded_area < 0) v->occluded_area = 0;

        /* Apply optional dirty-region filter to determine compose rects */
        if (dirty_filter != NULL) {
            region_intersect_region_internal(&g_scratch_region, dirty_filter);
        }

        vis_reg = region_from_handle(v->visible_region);
        if (vis_reg != NULL) {
            UINT32 k;
            vis_reg->count = g_scratch_region.count;
            for (k = 0u; k < g_scratch_region.count; k++) {
                vis_reg->rects[k] = g_scratch_region.rects[k];
            }
        }

        if (v->visible_area == 0) {
            v->fully_occluded = TRUE;
            v->needs_compose = FALSE;
            g_culled_count++;
        } else {
            v->fully_occluded = FALSE;
            v->needs_compose = (g_scratch_region.count > 0u) ? TRUE : FALSE;
            if (v->needs_compose) {
                compose_count++;
                if ((v->flags & (DWM_VIS_GLASS | DWM_VIS_BLUR)) != 0u) {
                    v->needs_blur_backdrop = TRUE;
                }
            }
        }

        g_total_visible_area += v->visible_area;
        g_total_occluded_area += v->occluded_area;

        /* Only fully opaque, non-glass, non-blur visuals occlude behind them */
        is_solid_opaque = ((v->flags & DWM_VIS_OPAQUE) != 0u &&
                           v->opacity == 255u &&
                           (v->flags & (DWM_VIS_GLASS | DWM_VIS_BLUR)) == 0u) ? TRUE : FALSE;
        if (is_solid_opaque) {
            region_add_rect_internal(&g_occluder, clipped);
        }
    }

    return compose_count;
}

WASM_EXPORT UINT32 DwmCoreSceneGetSortedCount(void) { return g_sorted_count; }
WASM_EXPORT UINT32 DwmCoreSceneGetCulledCount(void) { return g_culled_count; }
WASM_EXPORT INT32 DwmCoreSceneGetTotalVisibleArea(void) { return g_total_visible_area; }
WASM_EXPORT INT32 DwmCoreSceneGetTotalOccludedArea(void) { return g_total_occluded_area; }

WASM_EXPORT UINT32 DwmCoreSceneGetSortedVisual(UINT32 rank) {
    if (rank >= g_sorted_count) return 0u;
    return g_sorted_front_to_back[rank];
}

WASM_EXPORT UINT32 DwmCoreSceneGetBackToFrontVisual(UINT32 rank) {
    if (rank >= g_sorted_count) return 0u;
    return g_sorted_front_to_back[g_sorted_count - 1u - rank];
}

/* Overdraw ratio in permille (1000 = 1.0x viewport coverage). */
WASM_EXPORT UINT32 DwmCoreSceneGetOverdrawPermille(void) {
    INT64 vp_area = (INT64)g_viewport_w * (INT64)g_viewport_h;
    if (vp_area <= 0) return 0u;
    return (UINT32)(((INT64)g_total_visible_area * 1000ll) / vp_area);
}

WASM_EXPORT BOOL DwmCoreVisualIsFullyOccluded(UINT32 id) {
    DWM_VISUAL *v = visual_from_id(id);
    return v ? v->fully_occluded : TRUE;
}

WASM_EXPORT BOOL DwmCoreVisualNeedsCompose(UINT32 id) {
    DWM_VISUAL *v = visual_from_id(id);
    return v ? v->needs_compose : FALSE;
}

WASM_EXPORT BOOL DwmCoreVisualNeedsBlurBackdrop(UINT32 id) {
    DWM_VISUAL *v = visual_from_id(id);
    return v ? v->needs_blur_backdrop : FALSE;
}

WASM_EXPORT INT32 DwmCoreVisualGetVisibleArea(UINT32 id) {
    DWM_VISUAL *v = visual_from_id(id);
    return v ? v->visible_area : 0;
}

WASM_EXPORT INT32 DwmCoreVisualGetOccludedArea(UINT32 id) {
    DWM_VISUAL *v = visual_from_id(id);
    return v ? v->occluded_area : 0;
}

WASM_EXPORT UINT32 DwmCoreVisualGetVisibleRectCount(UINT32 id) {
    DWM_VISUAL *v = visual_from_id(id);
    if (!v || v->visible_region == 0u) return 0u;
    return DwmCoreRegionGetRectCount(v->visible_region);
}

WASM_EXPORT HRESULT DwmCoreVisualGetVisibleRect(UINT32 id, UINT32 index, DWM_RECT *out_rect) {
    DWM_VISUAL *v = visual_from_id(id);
    if (!v) return E_HANDLE;
    return DwmCoreRegionGetRect(v->visible_region, index, out_rect);
}

/* Front-to-back hit test against last solved sorted list. */
WASM_EXPORT UINT32 DwmCoreSceneHitTest(INT32 x, INT32 y) {
    UINT32 i;
    for (i = 0u; i < g_sorted_count; i++) {
        DWM_VISUAL *v = visual_from_id(g_sorted_front_to_back[i]);
        if (!v || v->fully_occluded) continue;
        if (x >= v->clipped_rect.left && x < v->clipped_rect.right &&
            y >= v->clipped_rect.top && y < v->clipped_rect.bottom) {
            return v->id;
        }
    }
    return 0u;
}

/* ---- QPC / VSync frame timing math (DWM_TIMING_INFO) ---- */

static void timing_update_period(void) {
    UINT32 num = g_timing.rateRefresh.uiNumerator;
    UINT32 den = g_timing.rateRefresh.uiDenominator;
    if (num == 0u) num = DWM_DEFAULT_REFRESH_NUM;
    if (den == 0u) den = DWM_DEFAULT_REFRESH_DEN;
    g_timing.rateRefresh.uiNumerator = num;
    g_timing.rateRefresh.uiDenominator = den;
    g_timing.rateCompose.uiNumerator = num;
    g_timing.rateCompose.uiDenominator = den;
    g_timing.qpcRefreshPeriod = (g_qpc_freq * (ULONGLONG)den + (ULONGLONG)(num / 2u)) / (ULONGLONG)num;
    if (g_timing.qpcRefreshPeriod == 0ull) {
        g_timing.qpcRefreshPeriod = 1ull;
    }
}

WASM_EXPORT HRESULT DwmCoreTimingReset(QPC_TIME qpc_freq, UINT32 refresh_num, UINT32 refresh_den) {
    if (qpc_freq == 0ull || refresh_num == 0u || refresh_den == 0u) {
        return E_INVALIDARG;
    }
    dwm_zero(&g_timing, sizeof(g_timing));
    g_qpc_freq = qpc_freq;
    g_qpc_anchor = 0ull;
    g_last_compose_start = 0ull;
    g_last_compose_duration = 0ull;
    g_avg_compose_duration = 0ull;
    g_timing.cbSize = (UINT32)sizeof(DWM_TIMING_INFO);
    g_timing.rateRefresh.uiNumerator = refresh_num;
    g_timing.rateRefresh.uiDenominator = refresh_den;
    timing_update_period();
    g_timing_inited = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreTimingSetRefreshRate(UINT32 refresh_num, UINT32 refresh_den) {
    if (refresh_num == 0u || refresh_den == 0u) return E_INVALIDARG;
    if (!g_timing_inited) {
        return DwmCoreTimingReset(DWM_DEFAULT_QPC_FREQ, refresh_num, refresh_den);
    }
    g_timing.rateRefresh.uiNumerator = refresh_num;
    g_timing.rateRefresh.uiDenominator = refresh_den;
    timing_update_period();
    return S_OK;
}

static void ensure_timing_inited(void) {
    if (!g_timing_inited) {
        (void)DwmCoreTimingReset(DWM_DEFAULT_QPC_FREQ, DWM_DEFAULT_REFRESH_NUM, DWM_DEFAULT_REFRESH_DEN);
    }
}

WASM_EXPORT QPC_TIME DwmCoreTimingGetRefreshPeriodQpc(void) {
    ensure_timing_inited();
    return g_timing.qpcRefreshPeriod;
}

WASM_EXPORT QPC_TIME DwmCoreTimingGetNextVBlankQpc(QPC_TIME qpc_now) {
    QPC_TIME period;
    QPC_TIME elapsed;
    QPC_TIME ticks;
    ensure_timing_inited();
    period = g_timing.qpcRefreshPeriod;
    if (qpc_now <= g_qpc_anchor) return g_qpc_anchor + period;
    elapsed = qpc_now - g_qpc_anchor;
    ticks = elapsed / period;
    return g_qpc_anchor + (ticks + 1ull) * period;
}

WASM_EXPORT QPC_TIME DwmCoreTimingGetNextComposeQpc(QPC_TIME qpc_now) {
    QPC_TIME next_vb = DwmCoreTimingGetNextVBlankQpc(qpc_now);
    QPC_TIME half_period = g_timing.qpcRefreshPeriod / 2ull;
    if (next_vb > half_period && (next_vb - half_period) > qpc_now) {
        return next_vb - half_period;
    }
    return next_vb;
}

WASM_EXPORT DWM_FRAME_COUNT DwmCoreTimingComputeMissedFrames(QPC_TIME qpc_prev_vblank, QPC_TIME qpc_now) {
    QPC_TIME period;
    QPC_TIME elapsed;
    QPC_TIME intervals;
    ensure_timing_inited();
    if (qpc_now <= qpc_prev_vblank) return 0ull;
    period = g_timing.qpcRefreshPeriod;
    elapsed = qpc_now - qpc_prev_vblank;
    intervals = elapsed / period;
    return intervals > 1ull ? (intervals - 1ull) : 0ull;
}

WASM_EXPORT HRESULT DwmCoreTimingBeginFrame(QPC_TIME qpc_now) {
    QPC_TIME period;
    DWM_FRAME_COUNT missed = 0ull;
    ensure_timing_inited();
    period = g_timing.qpcRefreshPeriod;

    if (g_timing.cFrame == 0ull && g_timing.cRefresh == 0ull && g_qpc_anchor == 0ull) {
        g_qpc_anchor = qpc_now;
        g_timing.cRefresh = 1ull;
        g_timing.cDXRefresh = 1u;
        g_timing.qpcVBlank = qpc_now;
    } else {
        if (qpc_now >= g_timing.qpcVBlank) {
            missed = DwmCoreTimingComputeMissedFrames(g_timing.qpcVBlank, qpc_now);
            if (missed > 0ull) {
                g_timing.cFramesMissed += missed;
                g_timing.cFramesLate += 1ull;
            }
            g_timing.cRefresh += (1ull + missed);
            g_timing.cDXRefresh = (UINT32)g_timing.cRefresh;
            g_timing.qpcVBlank = g_qpc_anchor + (qpc_now - g_qpc_anchor) / period * period;
        } else {
            g_timing.cRefresh += 1ull;
            g_timing.cDXRefresh = (UINT32)g_timing.cRefresh;
        }
    }

    g_last_compose_start = qpc_now;
    g_timing.qpcCompose = qpc_now;
    g_timing.cRefreshStarted = g_timing.cRefresh;
    g_timing.cRefreshFrame = g_timing.cRefresh;
    g_timing.cFramesPending += 1ull;
    g_timing.cFramePending = g_timing.cFrame + 1ull;
    g_timing.qpcFramePending = qpc_now;
    g_timing.cRefreshNextDisplayed = g_timing.cRefresh + 1ull;
    g_timing.cRefreshNextPresented = g_timing.cRefresh + 1ull;
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreTimingEndFrame(QPC_TIME qpc_now, ULONGLONG pixels_drawn, BOOL buffer_empty) {
    QPC_TIME dur;
    ensure_timing_inited();
    dur = (qpc_now >= g_last_compose_start) ? (qpc_now - g_last_compose_start) : 0ull;
    g_last_compose_duration = dur;
    if (g_avg_compose_duration == 0ull) {
        g_avg_compose_duration = dur;
    } else {
        /* Exponential moving average (7/8 old + 1/8 new) */
        g_avg_compose_duration = (g_avg_compose_duration * 7ull + dur) >> 3;
    }

    g_timing.cFrame += 1ull;
    g_timing.cDXPresent += 1u;
    g_timing.cFrameComplete = g_timing.cFrame;
    g_timing.qpcFrameComplete = qpc_now;
    g_timing.cFramesComplete += 1ull;

    if (g_timing.cFramesPending > 0ull) {
        g_timing.cFramesPending -= 1ull;
    }

    g_timing.cPixelsDrawn += pixels_drawn;
    if (buffer_empty) {
        g_timing.cBuffersEmpty += 1ull;
    }

    if (dur > g_timing.qpcRefreshPeriod) {
        g_timing.cFramesDropped += 1ull;
    } else {
        g_timing.cFrameDisplayed = g_timing.cFrame;
        g_timing.qpcFrameDisplayed = qpc_now;
        g_timing.cRefreshFrameDisplayed = g_timing.cRefresh;
        g_timing.cFramesDisplayed += 1ull;
        g_timing.cRefreshesDisplayed += 1ull;
    }
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreTimingSubmitPresent(QPC_TIME qpc_now, ULONGLONG pixels_received) {
    ensure_timing_inited();
    g_timing.cFrameSubmitted = g_timing.cFrame + 1ull;
    g_timing.cDXPresentSubmitted += 1u;
    g_timing.cFramesOutstanding += 1u;
    g_timing.cFramesAvailable += 1ull;
    g_timing.cRefreshesPresented += 1ull;
    g_timing.cPixelsReceived += pixels_received;
    g_timing.qpcFramePending = qpc_now;
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreTimingConfirmPresent(void) {
    ensure_timing_inited();
    g_timing.cFrameConfirmed = g_timing.cFrameSubmitted;
    g_timing.cDXPresentConfirmed = g_timing.cDXPresentSubmitted;
    g_timing.cRefreshConfirmed = g_timing.cRefresh;
    g_timing.cDXRefreshConfirmed = g_timing.cDXRefresh;
    if (g_timing.cFramesOutstanding > 0u) {
        g_timing.cFramesOutstanding -= 1u;
    }
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreTimingGetTimingInfo(DWM_TIMING_INFO *out_info, UINT32 cb_size) {
    ensure_timing_inited();
    if (!out_info) return E_POINTER;
    if (cb_size < (UINT32)sizeof(DWM_TIMING_INFO)) return E_INVALIDARG;
    dwm_copy(out_info, &g_timing, sizeof(DWM_TIMING_INFO));
    return S_OK;
}

WASM_EXPORT QPC_TIME DwmCoreTimingGetLastComposeDurationQpc(void) { return g_last_compose_duration; }
WASM_EXPORT QPC_TIME DwmCoreTimingGetAvgComposeDurationQpc(void) { return g_avg_compose_duration; }
WASM_EXPORT DWM_FRAME_COUNT DwmCoreTimingGetRefreshCount(void) { return g_timing.cRefresh; }
WASM_EXPORT DWM_FRAME_COUNT DwmCoreTimingGetFrameCount(void) { return g_timing.cFrame; }
WASM_EXPORT DWM_FRAME_COUNT DwmCoreTimingGetMissedCount(void) { return g_timing.cFramesMissed; }
WASM_EXPORT DWM_FRAME_COUNT DwmCoreTimingGetLateCount(void) { return g_timing.cFramesLate; }
WASM_EXPORT DWM_FRAME_COUNT DwmCoreTimingGetDroppedCount(void) { return g_timing.cFramesDropped; }

WASM_EXPORT UINT32 DwmCoreTimingGetRefreshRateMilliHz(void) {
    ensure_timing_inited();
    return (UINT32)(((ULONGLONG)g_timing.rateRefresh.uiNumerator * 1000ull) /
                    (ULONGLONG)g_timing.rateRefresh.uiDenominator);
}

/* ---- Premultiplied RGBA32 / Box-blur / Glass-tint compositing helpers ---- */

WASM_EXPORT UINT32 DwmCorePackArgb(BYTE r, BYTE g, BYTE b, BYTE a) {
    return ((UINT32)a << 24) | ((UINT32)r << 16) | ((UINT32)g << 8) | (UINT32)b;
}

WASM_EXPORT UINT32 DwmCorePremultiplyArgb(UINT32 straight_argb) {
    UINT32 a = (straight_argb >> 24) & 0xFFu;
    UINT32 r = (straight_argb >> 16) & 0xFFu;
    UINT32 g = (straight_argb >> 8) & 0xFFu;
    UINT32 b = straight_argb & 0xFFu;
    if (a == 255u) return straight_argb;
    if (a == 0u) return 0u;
    r = (r * a + 127u) / 255u;
    g = (g * a + 127u) / 255u;
    b = (b * a + 127u) / 255u;
    return (a << 24) | (r << 16) | (g << 8) | b;
}

WASM_EXPORT UINT32 DwmCoreUnpremultiplyArgb(UINT32 premul_argb) {
    UINT32 a = (premul_argb >> 24) & 0xFFu;
    UINT32 r = (premul_argb >> 16) & 0xFFu;
    UINT32 g = (premul_argb >> 8) & 0xFFu;
    UINT32 b = premul_argb & 0xFFu;
    if (a == 255u || a == 0u) return premul_argb;
    r = (r * 255u + a / 2u) / a;
    g = (g * 255u + a / 2u) / a;
    b = (b * 255u + a / 2u) / a;
    if (r > 255u) r = 255u;
    if (g > 255u) g = 255u;
    if (b > 255u) b = 255u;
    return (a << 24) | (r << 16) | (g << 8) | b;
}

/* Porter-Duff source-over for premultiplied 0xAARRGGBB pixels. */
WASM_EXPORT UINT32 DwmCoreBlendOverPremulPixel(UINT32 dst_argb, UINT32 src_argb) {
    UINT32 sa = (src_argb >> 24) & 0xFFu;
    UINT32 sr, sg, sb, dr, dg, db, da, inv, out_r, out_g, out_b, out_a;
    if (sa == 0u) return dst_argb;
    if (sa == 255u) return src_argb;
    sr = (src_argb >> 16) & 0xFFu;
    sg = (src_argb >> 8) & 0xFFu;
    sb = src_argb & 0xFFu;
    da = (dst_argb >> 24) & 0xFFu;
    dr = (dst_argb >> 16) & 0xFFu;
    dg = (dst_argb >> 8) & 0xFFu;
    db = dst_argb & 0xFFu;
    inv = 255u - sa;
    out_r = sr + (dr * inv + 127u) / 255u;
    out_g = sg + (dg * inv + 127u) / 255u;
    out_b = sb + (db * inv + 127u) / 255u;
    out_a = sa + (da * inv + 127u) / 255u;
    if (out_r > 255u) out_r = 255u;
    if (out_g > 255u) out_g = 255u;
    if (out_b > 255u) out_b = 255u;
    if (out_a > 255u) out_a = 255u;
    return (out_a << 24) | (out_r << 16) | (out_g << 8) | out_b;
}

/* Straight-alpha Porter-Duff source-over (matches aero_blur.rs::Rgba8::over). */
WASM_EXPORT UINT32 DwmCoreBlendOverStraightPixel(UINT32 dst_argb, UINT32 src_argb) {
    UINT32 sa = (src_argb >> 24) & 0xFFu;
    UINT32 sr, sg, sb, dr, dg, db, da, inv, out_r, out_g, out_b, out_a;
    if (sa == 0u) return dst_argb;
    if (sa == 255u) return src_argb;
    sr = (src_argb >> 16) & 0xFFu;
    sg = (src_argb >> 8) & 0xFFu;
    sb = src_argb & 0xFFu;
    da = (dst_argb >> 24) & 0xFFu;
    dr = (dst_argb >> 16) & 0xFFu;
    dg = (dst_argb >> 8) & 0xFFu;
    db = dst_argb & 0xFFu;
    inv = 255u - sa;
    out_r = (sr * sa + dr * inv + 127u) / 255u;
    out_g = (sg * sa + dg * inv + 127u) / 255u;
    out_b = (sb * sa + db * inv + 127u) / 255u;
    out_a = sa + (da * inv + 127u) / 255u;
    if (out_r > 255u) out_r = 255u;
    if (out_g > 255u) out_g = 255u;
    if (out_b > 255u) out_b = 255u;
    if (out_a > 255u) out_a = 255u;
    return (out_a << 24) | (out_r << 16) | (out_g << 8) | out_b;
}

WASM_EXPORT HRESULT DwmCoreFillRectRgba(
    BYTE *dst, INT32 dst_w, INT32 dst_h,
    INT32 x, INT32 y, INT32 w, INT32 h,
    BYTE r, BYTE g, BYTE b, BYTE a) {
    DWM_RECT clip;
    INT32 py, px;
    if (!dst || dst_w <= 0 || dst_h <= 0) return E_INVALIDARG;
    clip = rect_intersect(make_rect(x, y, x + w, y + h), make_rect(0, 0, dst_w, dst_h));
    if (rect_is_empty(clip)) return S_OK;
    for (py = clip.top; py < clip.bottom; py++) {
        BYTE *row = dst + ((size_t)py * (size_t)dst_w + (size_t)clip.left) * 4u;
        for (px = clip.left; px < clip.right; px++) {
            row[0] = r;
            row[1] = g;
            row[2] = b;
            row[3] = a;
            row += 4;
        }
    }
    return S_OK;
}

/* Blend premultiplied RGBA32 src buffer over dst buffer with global alpha (0..255). */
WASM_EXPORT HRESULT DwmCoreBlendOverPremulRect(
    BYTE *dst, INT32 dst_w, INT32 dst_h,
    const BYTE *src, INT32 src_w, INT32 src_h,
    INT32 dst_x, INT32 dst_y, INT32 w, INT32 h,
    BYTE global_alpha) {
    DWM_RECT region;
    INT32 py, px;
    if (!dst || !src || dst_w <= 0 || dst_h <= 0 || src_w <= 0 || src_h <= 0) {
        return E_INVALIDARG;
    }
    if (global_alpha == 0u || w <= 0 || h <= 0) return S_OK;

    region = rect_intersect(make_rect(dst_x, dst_y, dst_x + w, dst_y + h),
                            make_rect(0, 0, dst_w, dst_h));
    if (rect_is_empty(region)) return S_OK;

    for (py = region.top; py < region.bottom; py++) {
        INT32 sy = py - dst_y;
        if (sy < 0 || sy >= src_h) continue;
        for (px = region.left; px < region.right; px++) {
            INT32 sx = px - dst_x;
            const BYTE *sp;
            BYTE *dp;
            UINT32 sr, sg, sb, sa, inv;
            if (sx < 0 || sx >= src_w) continue;
            sp = src + ((size_t)sy * (size_t)src_w + (size_t)sx) * 4u;
            dp = dst + ((size_t)py * (size_t)dst_w + (size_t)px) * 4u;
            sr = sp[0]; sg = sp[1]; sb = sp[2]; sa = sp[3];
            if (global_alpha < 255u) {
                sr = (sr * global_alpha + 127u) / 255u;
                sg = (sg * global_alpha + 127u) / 255u;
                sb = (sb * global_alpha + 127u) / 255u;
                sa = (sa * global_alpha + 127u) / 255u;
            }
            if (sa == 0u) continue;
            if (sa == 255u) {
                dp[0] = (BYTE)sr;
                dp[1] = (BYTE)sg;
                dp[2] = (BYTE)sb;
                dp[3] = 255u;
                continue;
            }
            inv = 255u - sa;
            dp[0] = dwm_clamp_u8((INT32)(sr + ((UINT32)dp[0] * inv + 127u) / 255u));
            dp[1] = dwm_clamp_u8((INT32)(sg + ((UINT32)dp[1] * inv + 127u) / 255u));
            dp[2] = dwm_clamp_u8((INT32)(sb + ((UINT32)dp[2] * inv + 127u) / 255u));
            dp[3] = dwm_clamp_u8((INT32)(sa + ((UINT32)dp[3] * inv + 127u) / 255u));
        }
    }
    return S_OK;
}

/*
 * Compute 3 box radii approximating Gaussian sigma (sigma_tenths = sigma * 10).
 * Uses integer Kovesi variance matching: for sigma_tenths = 50 (5.0), returns [4, 4, 5].
 */
WASM_EXPORT HRESULT DwmCoreBoxRadiiForSigmaTenths(
    UINT32 sigma_tenths, UINT32 *r0, UINT32 *r1, UINT32 *r2) {
    UINT32 s2_x100, w_ideal_sq_x100, wl, wu;
    INT32 num, den, m;
    UINT32 rl, ru;
    if (!r0 || !r1 || !r2) return E_POINTER;
    if (sigma_tenths <= 3u) {
        *r0 = 0u; *r1 = 0u; *r2 = 0u;
        return S_OK;
    }
    s2_x100 = sigma_tenths * sigma_tenths;
    /* w_ideal = sqrt(4 * sigma^2 + 1) */
    w_ideal_sq_x100 = 4u * s2_x100 + 100u;
    wl = dwm_isqrt_u32(w_ideal_sq_x100) / 10u;
    if ((wl & 1u) == 0u && wl > 0u) wl--;
    if (wl < 1u) wl = 1u;
    wu = wl + 2u;
    /* m = round((12*s^2 - 3*wl^2 - 12*wl - 9) / (-4*wl - 4)) */
    num = (INT32)(12u * s2_x100) - (INT32)(300u * wl * wl + 1200u * wl + 900u);
    den = -(INT32)(400u * (wl + 1u));
    /* Divide with round-to-nearest */
    m = (num + den / 2) / den;
    m = dwm_clamp_i32(m, 0, 3);
    rl = (wl - 1u) / 2u;
    ru = (wu - 1u) / 2u;
    *r0 = (0 < m) ? rl : ru;
    *r1 = (1 < m) ? rl : ru;
    *r2 = (2 < m) ? rl : ru;
    return S_OK;
}

static void box_blur_h_pass(const BYTE *src, BYTE *dst, INT32 w, INT32 h, INT32 radius) {
    INT32 y, x, d;
    UINT32 inv;
    if (radius <= 0) {
        dwm_copy(dst, src, (size_t)w * (size_t)h * 4u);
        return;
    }
    d = radius * 2 + 1;
    inv = (65536u + (UINT32)(d / 2)) / (UINT32)d;
    for (y = 0; y < h; y++) {
        const BYTE *row_s = src + (size_t)y * (size_t)w * 4u;
        BYTE *row_d = dst + (size_t)y * (size_t)w * 4u;
        UINT32 sr = 0u, sg = 0u, sb = 0u, sa = 0u;
        INT32 k;
        for (k = -radius; k <= radius; k++) {
            INT32 sx = dwm_clamp_i32(k, 0, w - 1);
            const BYTE *p = row_s + (size_t)sx * 4u;
            sr += p[0]; sg += p[1]; sb += p[2]; sa += p[3];
        }
        for (x = 0; x < w; x++) {
            BYTE *o = row_d + (size_t)x * 4u;
            INT32 x_rem, x_add;
            const BYTE *p_rem;
            const BYTE *p_add;
            o[0] = dwm_clamp_u8((INT32)((sr * inv + 32768u) >> 16));
            o[1] = dwm_clamp_u8((INT32)((sg * inv + 32768u) >> 16));
            o[2] = dwm_clamp_u8((INT32)((sb * inv + 32768u) >> 16));
            o[3] = dwm_clamp_u8((INT32)((sa * inv + 32768u) >> 16));
            x_rem = dwm_clamp_i32(x - radius, 0, w - 1);
            x_add = dwm_clamp_i32(x + radius + 1, 0, w - 1);
            p_rem = row_s + (size_t)x_rem * 4u;
            p_add = row_s + (size_t)x_add * 4u;
            sr = sr - p_rem[0] + p_add[0];
            sg = sg - p_rem[1] + p_add[1];
            sb = sb - p_rem[2] + p_add[2];
            sa = sa - p_rem[3] + p_add[3];
        }
    }
}

static void box_blur_v_pass(const BYTE *src, BYTE *dst, INT32 w, INT32 h, INT32 radius) {
    INT32 y, x, k, d;
    UINT32 inv;
    if (radius <= 0) {
        dwm_copy(dst, src, (size_t)w * (size_t)h * 4u);
        return;
    }
    d = radius * 2 + 1;
    inv = (65536u + (UINT32)(d / 2)) / (UINT32)d;
    dwm_zero(g_blur_col_sum_r, (size_t)w * sizeof(UINT32));
    dwm_zero(g_blur_col_sum_g, (size_t)w * sizeof(UINT32));
    dwm_zero(g_blur_col_sum_b, (size_t)w * sizeof(UINT32));
    dwm_zero(g_blur_col_sum_a, (size_t)w * sizeof(UINT32));

    for (k = -radius; k <= radius; k++) {
        INT32 sy = dwm_clamp_i32(k, 0, h - 1);
        const BYTE *row_s = src + (size_t)sy * (size_t)w * 4u;
        for (x = 0; x < w; x++) {
            const BYTE *p = row_s + (size_t)x * 4u;
            g_blur_col_sum_r[x] += p[0];
            g_blur_col_sum_g[x] += p[1];
            g_blur_col_sum_b[x] += p[2];
            g_blur_col_sum_a[x] += p[3];
        }
    }

    for (y = 0; y < h; y++) {
        BYTE *row_d = dst + (size_t)y * (size_t)w * 4u;
        INT32 y_rem = dwm_clamp_i32(y - radius, 0, h - 1);
        INT32 y_add = dwm_clamp_i32(y + radius + 1, 0, h - 1);
        const BYTE *row_rem = src + (size_t)y_rem * (size_t)w * 4u;
        const BYTE *row_add = src + (size_t)y_add * (size_t)w * 4u;
        for (x = 0; x < w; x++) {
            BYTE *o = row_d + (size_t)x * 4u;
            const BYTE *pr = row_rem + (size_t)x * 4u;
            const BYTE *pa = row_add + (size_t)x * 4u;
            o[0] = dwm_clamp_u8((INT32)((g_blur_col_sum_r[x] * inv + 32768u) >> 16));
            o[1] = dwm_clamp_u8((INT32)((g_blur_col_sum_g[x] * inv + 32768u) >> 16));
            o[2] = dwm_clamp_u8((INT32)((g_blur_col_sum_b[x] * inv + 32768u) >> 16));
            o[3] = dwm_clamp_u8((INT32)((g_blur_col_sum_a[x] * inv + 32768u) >> 16));
            g_blur_col_sum_r[x] = g_blur_col_sum_r[x] - pr[0] + pa[0];
            g_blur_col_sum_g[x] = g_blur_col_sum_g[x] - pr[1] + pa[1];
            g_blur_col_sum_b[x] = g_blur_col_sum_b[x] - pr[2] + pa[2];
            g_blur_col_sum_a[x] = g_blur_col_sum_a[x] - pr[3] + pa[3];
        }
    }
}

/*
 * 3-pass separable sliding-window box blur over an arbitrary dirty rectangle.
 * Extracts expanded halo region from `src` so dirty-rect output matches a
 * full-surface blur bit-for-bit.
 */
WASM_EXPORT HRESULT DwmCoreBoxBlur3PassDirty(
    const BYTE *src, BYTE *dst, INT32 width, INT32 height,
    LONG dl, LONG dt, LONG dr, LONG db,
    UINT32 radius0, UINT32 radius1, UINT32 radius2) {
    DWM_RECT dirty, padded;
    INT32 halo, pw, ph, py;
    UINT32 radii[3];
    UINT32 pass;

    if (!src || !dst || width <= 0 || height <= 0) return E_INVALIDARG;
    dirty = rect_intersect(make_rect(dl, dt, dr, db), make_rect(0, 0, width, height));
    if (rect_is_empty(dirty)) return S_OK;

    if (radius0 > 32u) radius0 = 32u;
    if (radius1 > 32u) radius1 = 32u;
    if (radius2 > 32u) radius2 = 32u;
    radii[0] = radius0;
    radii[1] = radius1;
    radii[2] = radius2;
    halo = (INT32)(radius0 + radius1 + radius2);

    padded = rect_intersect(
        make_rect(dirty.left - halo, dirty.top - halo, dirty.right + halo, dirty.bottom + halo),
        make_rect(0, 0, width, height));
    pw = padded.right - padded.left;
    ph = padded.bottom - padded.top;
    if (pw <= 0 || ph <= 0) return S_OK;
    if ((UINT32)pw > DWM_MAX_BLUR_DIM || (UINT32)ph > DWM_MAX_BLUR_DIM) {
        return E_OUTOFMEMORY;
    }

    /* Copy padded subrect into g_blur_buf_a */
    for (py = 0; py < ph; py++) {
        const BYTE *srow = src + ((size_t)(padded.top + py) * (size_t)width + (size_t)padded.left) * 4u;
        BYTE *drow = g_blur_buf_a + (size_t)py * (size_t)pw * 4u;
        dwm_copy(drow, srow, (size_t)pw * 4u);
    }

    /* 3 separable horizontal+vertical passes */
    for (pass = 0u; pass < 3u; pass++) {
        box_blur_h_pass(g_blur_buf_a, g_blur_buf_b, pw, ph, (INT32)radii[pass]);
        box_blur_v_pass(g_blur_buf_b, g_blur_buf_a, pw, ph, (INT32)radii[pass]);
    }

    /* Copy only the exact dirty rect back to dst */
    for (py = dirty.top; py < dirty.bottom; py++) {
        INT32 sy = py - padded.top;
        INT32 sx = dirty.left - padded.left;
        const BYTE *srow = g_blur_buf_a + ((size_t)sy * (size_t)pw + (size_t)sx) * 4u;
        BYTE *drow = dst + ((size_t)py * (size_t)width + (size_t)dirty.left) * 4u;
        dwm_copy(drow, srow, (size_t)(dirty.right - dirty.left) * 4u);
    }
    return S_OK;
}

/*
 * Win7 Aero Glass diagonal 125-degree reflection streak intensity (0..255).
 * cos(35 deg) ~= 0.819152 -> 819/1000, sin(35 deg) ~= 0.573576 -> 574/1000.
 */
static INT32 win7_streak_intensity_u8(INT32 x, INT32 y, INT32 win_w) {
    INT32 period = win_w > 120 ? win_w : 120;
    INT32 u = (x * 819 + y * 574) / 1000;
    INT32 pos = u % period;
    INT32 dist1, dist2, s1, s2, val;
    if (pos < 0) pos += period;
    dist1 = pos - (period * 30) / 100;
    if (dist1 < 0) dist1 = -dist1;
    dist2 = pos - (period * 62) / 100;
    if (dist2 < 0) dist2 = -dist2;
    s1 = (dist1 < 18) ? ((18 - dist1) * 140) / 18 : 0;
    s2 = (dist2 < 10) ? ((10 - dist2) * 90) / 10 : 0;
    val = s1 + s2;
    if (val > 255) val = 255;
    return val;
}

/*
 * Win7 Aero Glass shader pixel (integer Rec.709 luminance afterglow +
 * blurred backdrop + colorization tint + 125-degree reflection streak).
 */
WASM_EXPORT UINT32 DwmCoreGlassTintPixel(
    UINT32 bg_argb, UINT32 tint_argb,
    BYTE color_bal_pct, BYTE afterglow_bal_pct, BYTE blur_bal_pct,
    BYTE reflection_pct, INT32 x, INT32 y, INT32 win_w) {
    INT32 br = (INT32)((bg_argb >> 16) & 0xFFu);
    INT32 bg = (INT32)((bg_argb >> 8) & 0xFFu);
    INT32 bb = (INT32)(bg_argb & 0xFFu);
    INT32 tr = (INT32)((tint_argb >> 16) & 0xFFu);
    INT32 tg = (INT32)((tint_argb >> 8) & 0xFFu);
    INT32 tb = (INT32)(tint_argb & 0xFFu);
    /* Rec.709 luminance in 0..255 */
    INT32 lum = (br * 54 + bg * 183 + bb * 19) >> 8;
    INT32 streak = win7_streak_intensity_u8(x, y, win_w);
    INT32 ref_add = (streak * (INT32)reflection_pct) / 255;
    INT32 c_bal = (INT32)color_bal_pct;
    INT32 a_bal = (INT32)afterglow_bal_pct;
    INT32 b_bal = (INT32)blur_bal_pct;
    INT32 out_r = (br * b_bal + tr * c_bal + ((tr * lum) / 255) * a_bal) / 100 + ref_add;
    INT32 out_g = (bg * b_bal + tg * c_bal + ((tg * lum) / 255) * a_bal) / 100 + ref_add;
    INT32 out_b = (bb * b_bal + tb * c_bal + ((tb * lum) / 255) * a_bal) / 100 + ref_add;
    return 0xFF000000u |
           ((UINT32)dwm_clamp_u8(out_r) << 16) |
           ((UINT32)dwm_clamp_u8(out_g) << 8) |
           (UINT32)dwm_clamp_u8(out_b);
}

WASM_EXPORT HRESULT DwmCoreApplyGlassRect(
    BYTE *rgba, INT32 width, INT32 height,
    INT32 x, INT32 y, INT32 w, INT32 h,
    UINT32 tint_argb,
    BYTE color_bal_pct, BYTE afterglow_bal_pct, BYTE blur_bal_pct,
    BYTE reflection_pct, INT32 win_w) {
    DWM_RECT clip;
    INT32 py, px;
    if (!rgba || width <= 0 || height <= 0) return E_INVALIDARG;
    clip = rect_intersect(make_rect(x, y, x + w, y + h), make_rect(0, 0, width, height));
    if (rect_is_empty(clip)) return S_OK;
    for (py = clip.top; py < clip.bottom; py++) {
        BYTE *row = rgba + ((size_t)py * (size_t)width + (size_t)clip.left) * 4u;
        for (px = clip.left; px < clip.right; px++) {
            UINT32 bg = ((UINT32)row[3] << 24) | ((UINT32)row[0] << 16) |
                        ((UINT32)row[1] << 8) | (UINT32)row[2];
            UINT32 out = DwmCoreGlassTintPixel(
                bg, tint_argb, color_bal_pct, afterglow_bal_pct,
                blur_bal_pct, reflection_pct, px, py, win_w);
            row[0] = (BYTE)((out >> 16) & 0xFFu);
            row[1] = (BYTE)((out >> 8) & 0xFFu);
            row[2] = (BYTE)(out & 0xFFu);
            row[3] = 255u;
            row += 4;
        }
    }
    return S_OK;
}

/* Deterministic integer noise hash for Win10 Acrylic grain (-8..+8 scaled by grain_pct). */
static INT32 acrylic_grain_i32(INT32 x, INT32 y, BYTE grain_pct) {
    UINT32 h = (UINT32)x * 374761393u + (UINT32)y * 668265263u;
    INT32 v;
    if (grain_pct == 0u) return 0;
    h = (h ^ (h >> 13)) * 1274126177u;
    h = h ^ (h >> 16);
    v = (INT32)(h & 0xFFu) - 128;
    return (v * (INT32)grain_pct) / 1600;
}

WASM_EXPORT HRESULT DwmCoreApplyAcrylicRect(
    BYTE *rgba, INT32 width, INT32 height,
    INT32 x, INT32 y, INT32 w, INT32 h,
    UINT32 tint_argb, BYTE tint_opacity_pct, BYTE grain_pct) {
    DWM_RECT clip;
    INT32 py, px;
    INT32 tr = (INT32)((tint_argb >> 16) & 0xFFu);
    INT32 tg = (INT32)((tint_argb >> 8) & 0xFFu);
    INT32 tb = (INT32)(tint_argb & 0xFFu);
    INT32 t_op = dwm_clamp_i32((INT32)tint_opacity_pct, 0, 100);
    INT32 inv_op = 100 - t_op;
    if (!rgba || width <= 0 || height <= 0) return E_INVALIDARG;
    clip = rect_intersect(make_rect(x, y, x + w, y + h), make_rect(0, 0, width, height));
    if (rect_is_empty(clip)) return S_OK;
    for (py = clip.top; py < clip.bottom; py++) {
        BYTE *row = rgba + ((size_t)py * (size_t)width + (size_t)clip.left) * 4u;
        for (px = clip.left; px < clip.right; px++) {
            INT32 g = acrylic_grain_i32(px, py, grain_pct);
            INT32 r = ((INT32)row[0] * inv_op + tr * t_op + 50) / 100 + g;
            INT32 gr = ((INT32)row[1] * inv_op + tg * t_op + 50) / 100 + g;
            INT32 b = ((INT32)row[2] * inv_op + tb * t_op + 50) / 100 + g;
            row[0] = dwm_clamp_u8(r);
            row[1] = dwm_clamp_u8(gr);
            row[2] = dwm_clamp_u8(b);
            row[3] = 255u;
            row += 4;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT DwmCoreApplyMicaRect(
    BYTE *rgba, INT32 width, INT32 height,
    INT32 x, INT32 y, INT32 w, INT32 h,
    UINT32 tint_argb, BYTE tint_opacity_pct) {
    return DwmCoreApplyAcrylicRect(rgba, width, height, x, y, w, h, tint_argb, tint_opacity_pct, 0u);
}
