/*
 * Modern Windows (Win8 / Win8.1 / Win10 / Win11) dcomp.dll DirectComposition
 * visual tree, target, transform/clip/opacity, surface handle, and batch
 * Commit transaction core ported to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows DirectComposition SDK contracts:
 *       dcomp.h (IDCompositionDevice, IDCompositionTarget, IDCompositionVisual,
 *                IDCompositionTransform, IDCompositionMatrixTransform,
 *                IDCompositionMatrixTransform3D, IDCompositionRectangleClip,
 *                DCompositionCreateDevice, DCompositionCreateDevice2,
 *                DCompositionCreateDevice3, DCompositionCreateSurfaceHandle,
 *                DCompositionAttachMouseDragToHwnd,
 *                DCompositionAttachMouseWheelToHwnd)
 *       dcomptypes.h (DCOMPOSITION_BITMAP_INTERPOLATION_MODE,
 *                     DCOMPOSITION_BORDER_MODE, DCOMPOSITION_COMPOSITE_MODE,
 *                     DCOMPOSITION_BACKFACE_VISIBILITY,
 *                     DCOMPOSITION_OPACITY_MODE, DCOMPOSITION_DEPTH_MODE,
 *                     DCOMPOSITION_FRAME_STATISTICS)
 *       dcompanimation.h (animation curve binding slot reserved on offset)
 *       winerror.h (HRESULT and DCOMPOSITION_ERROR_* codes)
 *   - Repository overlapping contracts:
 *       src/nt/x86hle/win32ApiCatalog.ts (dcomp export table:
 *         DCompositionAttachMouseDragToHwnd, DCompositionAttachMouseWheelToHwnd,
 *         DCompositionCreateDevice, DCompositionCreateDevice2,
 *         DCompositionCreateDevice3, DCompositionCreateSurfaceHandle,
 *         DllGetClassObject)
 *       src/nt/x86hle/explorerDlls.ts (NtDCompositionGetFrameStatistics)
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / DirectComposition types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint32_t UINT32;
typedef int32_t  INT32;
typedef uint64_t UINT64;
typedef uint32_t HRESULT;
typedef uint32_t HANDLE;
typedef uint32_t HWND;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT codes (winerror.h) ---- */

#define S_OK                                         0x00000000u
#define S_FALSE                                      0x00000001u
#define E_NOTIMPL                                    0x80004001u
#define E_NOINTERFACE                                0x80004002u
#define E_POINTER                                    0x80004003u
#define E_FAIL                                       0x80004005u
#define E_ACCESSDENIED                               0x80070005u
#define E_HANDLE                                     0x80070006u
#define E_OUTOFMEMORY                                0x8007000Eu
#define E_INVALIDARG                                 0x80070057u

#define DCOMPOSITION_ERROR_WINDOW_ALREADY_COMPOSED   0x88980800u
#define DCOMPOSITION_ERROR_SURFACE_BEING_RENDERED    0x88980801u
#define DCOMPOSITION_ERROR_SURFACE_NOT_BEING_RENDERED 0x88980802u
#define DCOMPOSITION_ERROR_ACCESS_DENIED             0x88980803u

/* ---- DirectComposition enumerations (dcomptypes.h) ---- */

#define DCOMPOSITION_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR 0u
#define DCOMPOSITION_BITMAP_INTERPOLATION_MODE_LINEAR           1u
#define DCOMPOSITION_BITMAP_INTERPOLATION_MODE_INHERIT          0xFFFFFFFFu

#define DCOMPOSITION_BORDER_MODE_SOFT    0u
#define DCOMPOSITION_BORDER_MODE_HARD    1u
#define DCOMPOSITION_BORDER_MODE_INHERIT 0xFFFFFFFFu

#define DCOMPOSITION_COMPOSITE_MODE_SOURCE_OVER        0u
#define DCOMPOSITION_COMPOSITE_MODE_DESTINATION_INVERT 1u
#define DCOMPOSITION_COMPOSITE_MODE_MIN_BLEND          2u
#define DCOMPOSITION_COMPOSITE_MODE_INHERIT            0xFFFFFFFFu

#define DCOMPOSITION_BACKFACE_VISIBILITY_VISIBLE 0u
#define DCOMPOSITION_BACKFACE_VISIBILITY_HIDDEN  1u
#define DCOMPOSITION_BACKFACE_VISIBILITY_INHERIT 0xFFFFFFFFu

#define DCOMPOSITION_OPACITY_MODE_LAYER    0u
#define DCOMPOSITION_OPACITY_MODE_MULTIPLY 1u
#define DCOMPOSITION_OPACITY_MODE_INHERIT  0xFFFFFFFFu

#define DCOMPOSITION_DEPTH_MODE_NONE    0u
#define DCOMPOSITION_DEPTH_MODE_TREE    1u
#define DCOMPOSITION_DEPTH_MODE_SORTED  2u
#define DCOMPOSITION_DEPTH_MODE_INHERIT 0xFFFFFFFFu

#define DCOMPOSITION_TRANSFORM_KIND_NONE       0u
#define DCOMPOSITION_TRANSFORM_KIND_MATRIX_3X2 1u
#define DCOMPOSITION_TRANSFORM_KIND_MATRIX_4X4 2u
#define DCOMPOSITION_TRANSFORM_KIND_TRANSLATE  3u
#define DCOMPOSITION_TRANSFORM_KIND_SCALE      4u
#define DCOMPOSITION_TRANSFORM_KIND_ROTATE     5u

#define DCOMPOSITION_OBJECT_DEVICE    1u
#define DCOMPOSITION_OBJECT_TARGET    2u
#define DCOMPOSITION_OBJECT_VISUAL    3u
#define DCOMPOSITION_OBJECT_TRANSFORM 4u
#define DCOMPOSITION_OBJECT_CLIP      5u
#define DCOMPOSITION_OBJECT_SURFACE   6u

/* ---- Dirty flags ---- */

#define DIRTY_OFFSET          (1u << 0)
#define DIRTY_TRANSFORM       (1u << 1)
#define DIRTY_CLIP            (1u << 2)
#define DIRTY_OPACITY         (1u << 3)
#define DIRTY_CONTENT         (1u << 4)
#define DIRTY_MODES           (1u << 5)
#define DIRTY_TREE            (1u << 6)
#define DIRTY_VISIBLE         (1u << 7)
#define DIRTY_MOUSE_ATTACH    (1u << 8)
#define DIRTY_ALL             0x1FFu

/* ---- Composed node flags ---- */

#define COMPOSED_FLAG_VISIBLE     (1u << 0)
#define COMPOSED_FLAG_HAS_CONTENT (1u << 1)
#define COMPOSED_FLAG_CLIPPED_OUT (1u << 2)
#define COMPOSED_FLAG_HAS_CLIP    (1u << 3)
#define COMPOSED_FLAG_HAS_XFORM   (1u << 4)

/* ---- Static pool capacities ---- */

#define MAX_DEVICES         8u
#define MAX_TARGETS         32u
#define MAX_VISUALS         256u
#define MAX_TRANSFORMS      128u
#define MAX_CLIPS           128u
#define MAX_SURFACES        128u
#define MAX_DIRTY_ENTRIES   512u
#define MAX_TRAVERSE_DEPTH  64u
#define MAX_TRAVERSE_NODES  256u
#define SCRATCH_BYTES       4096u

#define DCOMP_PI_F 3.14159265358979323846f
#define DCOMP_TWO_PI_F 6.28318530717958647692f
#define DCOMP_HALF_PI_F 1.57079632679489661923f

/* ---- Freestanding helpers ---- */

__attribute__((visibility("hidden")))
void *memcpy(void *dst, const void *src, unsigned long n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    unsigned long i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
    return dst;
}

__attribute__((visibility("hidden")))
void *memset(void *dst, int c, unsigned long n) {
    BYTE *d = (BYTE *)dst;
    BYTE v = (BYTE)c;
    unsigned long i;
    for (i = 0; i < n; i++) {
        d[i] = v;
    }
    return dst;
}

static void dcomp_zero(void *dst, UINT32 bytes) {
    BYTE *p = (BYTE *)dst;
    UINT32 i;
    for (i = 0u; i < bytes; i++) {
        p[i] = 0u;
    }
}

static void dcomp_copy_f32(float *dst, const float *src, UINT32 count) {
    UINT32 i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

static int32_t dcomp_is_nan(float x) {
    return x != x;
}

static int32_t dcomp_is_finite(float x) {
    union {
        float f;
        UINT32 u;
    } v;
    v.f = x;
    return ((v.u >> 23) & 0xFFu) != 0xFFu;
}

static float dcomp_clampf(float x, float lo, float hi) {
    if (x < lo) {
        return lo;
    }
    if (x > hi) {
        return hi;
    }
    return x;
}

static float dcomp_minf(float a, float b) {
    return a < b ? a : b;
}

static float dcomp_maxf(float a, float b) {
    return a > b ? a : b;
}

static float dcomp_fabsf(float x) {
    return x < 0.0f ? -x : x;
}

/* Range-reduced Taylor polynomial sin/cos for freestanding 2D rotation. */
static float dcomp_reduce_angle(float rad) {
    int32_t k;
    if (!dcomp_is_finite(rad)) {
        return 0.0f;
    }
    k = (int32_t)(rad / DCOMP_TWO_PI_F);
    rad -= (float)k * DCOMP_TWO_PI_F;
    while (rad > DCOMP_PI_F) {
        rad -= DCOMP_TWO_PI_F;
    }
    while (rad < -DCOMP_PI_F) {
        rad += DCOMP_TWO_PI_F;
    }
    return rad;
}

static float dcomp_sinf(float rad) {
    float x = dcomp_reduce_angle(rad);
    float sign = 1.0f;
    float x2;
    if (x < 0.0f) {
        x = -x;
        sign = -1.0f;
    }
    if (x > DCOMP_HALF_PI_F) {
        x = DCOMP_PI_F - x;
    }
    x2 = x * x;
    /* Minimax-accurate order 9 Taylor around 0 on [0, pi/2]. */
    return sign * x * (1.0f + x2 * (-1.0f / 6.0f + x2 * (1.0f / 120.0f +
        x2 * (-1.0f / 5040.0f + x2 * (1.0f / 362880.0f)))));
}

static float dcomp_cosf(float rad) {
    return dcomp_sinf(rad + DCOMP_HALF_PI_F);
}

/* ---- 4x4 row-vector matrix helpers (translation at indices 12, 13, 14) ---- */

static void mat4_identity(float m[16]) {
    dcomp_zero(m, sizeof(float) * 16u);
    m[0] = 1.0f;
    m[5] = 1.0f;
    m[10] = 1.0f;
    m[15] = 1.0f;
}

static void mat4_from_3x2(float dst[16], float m11, float m12, float m21, float m22,
                          float m31, float m32) {
    mat4_identity(dst);
    dst[0] = m11;
    dst[1] = m12;
    dst[4] = m21;
    dst[5] = m22;
    dst[12] = m31;
    dst[13] = m32;
}

static void mat4_mul(float out[16], const float a[16], const float b[16]) {
    float tmp[16];
    UINT32 r, c;
    for (r = 0u; r < 4u; r++) {
        for (c = 0u; c < 4u; c++) {
            tmp[r * 4u + c] =
                a[r * 4u + 0u] * b[0u * 4u + c] +
                a[r * 4u + 1u] * b[1u * 4u + c] +
                a[r * 4u + 2u] * b[2u * 4u + c] +
                a[r * 4u + 3u] * b[3u * 4u + c];
        }
    }
    dcomp_copy_f32(out, tmp, 16u);
}

static void mat4_transform_point_2d(const float m[16], float x, float y,
                                    float *ox, float *oy) {
    float w = x * m[3] + y * m[7] + m[15];
    float rx = x * m[0] + y * m[4] + m[12];
    float ry = x * m[1] + y * m[5] + m[13];
    if (dcomp_fabsf(w) > 1e-6f && dcomp_fabsf(w - 1.0f) > 1e-6f) {
        rx /= w;
        ry /= w;
    }
    *ox = rx;
    *oy = ry;
}

static void mat4_transform_rect_aabb(const float m[16], const float rect[4],
                                     float out[4]) {
    float xs[4];
    float ys[4];
    float minx, maxx, miny, maxy;
    UINT32 i;
    mat4_transform_point_2d(m, rect[0], rect[1], &xs[0], &ys[0]);
    mat4_transform_point_2d(m, rect[2], rect[1], &xs[1], &ys[1]);
    mat4_transform_point_2d(m, rect[0], rect[3], &xs[2], &ys[2]);
    mat4_transform_point_2d(m, rect[2], rect[3], &xs[3], &ys[3]);
    minx = xs[0];
    maxx = xs[0];
    miny = ys[0];
    maxy = ys[0];
    for (i = 1u; i < 4u; i++) {
        if (xs[i] < minx) minx = xs[i];
        if (xs[i] > maxx) maxx = xs[i];
        if (ys[i] < miny) miny = ys[i];
        if (ys[i] > maxy) maxy = ys[i];
    }
    out[0] = minx;
    out[1] = miny;
    out[2] = maxx;
    out[3] = maxy;
}

/* Invert affine 2D submatrix of row-vector 4x4 matrix for hit-testing. */
static int32_t mat4_invert_point_2d(const float m[16], float wx, float wy,
                                    float *lx, float *ly) {
    float a = m[0];
    float b = m[1];
    float c = m[4];
    float d = m[5];
    float tx = m[12];
    float ty = m[13];
    float det = a * d - b * c;
    float dx, dy;
    if (dcomp_fabsf(det) < 1e-8f) {
        return 0;
    }
    dx = wx - tx;
    dy = wy - ty;
    *lx = (dx * d - dy * c) / det;
    *ly = (a * dy - b * dx) / det;
    return 1;
}

static int32_t rect_is_empty(const float r[4]) {
    return (r[2] <= r[0]) || (r[3] <= r[1]);
}

static int32_t rect_intersect(float out[4], const float a[4], const float b[4]) {
    float l = dcomp_maxf(a[0], b[0]);
    float t = dcomp_maxf(a[1], b[1]);
    float r = dcomp_minf(a[2], b[2]);
    float bt = dcomp_minf(a[3], b[3]);
    out[0] = l;
    out[1] = t;
    out[2] = r;
    out[3] = bt;
    return (r > l) && (bt > t);
}

/* ---- Handle encoding: high 8 bits = object kind, low 24 bits = (slot+1) ---- */

static UINT32 make_handle(UINT32 kind, UINT32 index) {
    return (kind << 24) | ((index + 1u) & 0x00FFFFFFu);
}

static UINT32 handle_kind(UINT32 h) {
    return h >> 24;
}

static int32_t handle_slot(UINT32 h, UINT32 expected_kind, UINT32 max_count) {
    UINT32 raw;
    if (h == 0u || handle_kind(h) != expected_kind) {
        return -1;
    }
    raw = h & 0x00FFFFFFu;
    if (raw == 0u || raw > max_count) {
        return -1;
    }
    return (int32_t)(raw - 1u);
}

/* ---- Data structures ---- */

typedef struct {
    UINT32 kind;
    float  m3x2[6];
    float  m4x4[16];
} DCompTransformState;

typedef struct {
    UINT32 has_clip;
    float  rect[4]; /* left, top, right, bottom */
    float  radius_x;
    float  radius_y;
} DCompClipState;

typedef struct {
    float  offset_x;
    float  offset_y;
    UINT32 transform_handle;
    UINT32 has_inline_xform;
    float  inline_xform[16];
    UINT32 clip_handle;
    UINT32 has_inline_clip;
    float  inline_clip[4];
    float  opacity;
    UINT32 opacity_mode;
    UINT32 content_surface;
    UINT32 interp_mode;
    UINT32 border_mode;
    UINT32 composite_mode;
    UINT32 backface_visibility;
    UINT32 depth_mode;
    BYTE   visible;
    BYTE   mouse_wheel_attached;
    BYTE   mouse_drag_attached;
    BYTE   pad0;
    HWND   mouse_wheel_hwnd;
    HWND   mouse_drag_hwnd;

    /* Snapshot of resolved transform & clip at Commit time */
    UINT32 resolved_has_xform;
    float  resolved_xform[16];
    UINT32 resolved_has_clip;
    float  resolved_clip[4];

    /* Doubly-linked z-order sibling list (bottom = first_child, top = last_child) */
    UINT32 parent;
    UINT32 first_child;
    UINT32 last_child;
    UINT32 prev_sibling;
    UINT32 next_sibling;
    UINT32 child_count;
} DCompVisualSnapshot;

typedef struct {
    BYTE   in_use;
    BYTE   dirty_queued;
    UINT32 ref_count;
    UINT32 device_handle;
    UINT32 dirty_flags;
    DCompVisualSnapshot staged;
    DCompVisualSnapshot committed;
} DCompVisual;

typedef struct {
    BYTE   in_use;
    BYTE   dirty_queued;
    UINT32 ref_count;
    UINT32 device_handle;
    UINT32 dirty_flags;
    DCompTransformState staged;
    DCompTransformState committed;
} DCompTransform;

typedef struct {
    BYTE   in_use;
    BYTE   dirty_queued;
    UINT32 ref_count;
    UINT32 device_handle;
    UINT32 dirty_flags;
    DCompClipState staged;
    DCompClipState committed;
} DCompClip;

typedef struct {
    BYTE   in_use;
    BYTE   is_drawing;
    UINT32 ref_count;
    UINT32 desired_access;
    float  width;
    float  height;
    UINT32 draw_count;
    UINT32 device_handle;
} DCompSurface;

typedef struct {
    BYTE   in_use;
    BYTE   dirty_queued;
    BYTE   topmost;
    BYTE   pad0;
    UINT32 ref_count;
    UINT32 device_handle;
    HWND   hwnd;
    UINT32 staged_root;
    UINT32 committed_root;
    UINT32 dirty_flags;
} DCompTarget;

typedef struct {
    UINT32 obj_handle;
    UINT32 flags;
} DCompDirtyEntry;

typedef struct {
    UINT32 visual_handle;
    UINT32 parent_handle;
    UINT32 surface_handle;
    UINT32 depth;
    float  world_matrix[16];
    float  local_bounds[4];
    float  world_bounds[4];
    float  clipped_bounds[4];
    float  effective_opacity;
    UINT32 interp_mode;
    UINT32 border_mode;
    UINT32 composite_mode;
    UINT32 opacity_mode;
    UINT32 flags;
} DCompComposedNode;

typedef struct {
    UINT64 last_frame_time;
    UINT32 rate_numerator;
    UINT32 rate_denominator;
    UINT64 current_time;
    UINT64 time_frequency;
    UINT64 next_estimated_frame_time;
} DCompFrameStatistics;

typedef struct {
    BYTE   in_use;
    BYTE   commit_pending;
    UINT32 ref_count;
    UINT32 dxgi_device;
    UINT32 api_version; /* 1, 2, or 3 */
    UINT64 frame_count;
    UINT64 committed_seq;
    UINT64 completed_seq;
    UINT64 last_commit_dirty_count;
    UINT32 dirty_count;
    DCompDirtyEntry dirty_queue[MAX_DIRTY_ENTRIES];
    UINT32 composed_count;
    DCompComposedNode composed[MAX_TRAVERSE_NODES];
} DCompDevice;

/* ---- Global static pools ---- */

static DCompDevice    g_devices[MAX_DEVICES];
static DCompTarget    g_targets[MAX_TARGETS];
static DCompVisual    g_visuals[MAX_VISUALS];
static DCompTransform g_transforms[MAX_TRANSFORMS];
static DCompClip      g_clips[MAX_CLIPS];
static DCompSurface   g_surfaces[MAX_SURFACES];
static BYTE           g_scratch[SCRATCH_BYTES];

/* ---- Internal lookup helpers ---- */

static DCompDevice *get_device(UINT32 h) {
    int32_t s = handle_slot(h, DCOMPOSITION_OBJECT_DEVICE, MAX_DEVICES);
    if (s < 0 || !g_devices[s].in_use) return NULL;
    return &g_devices[s];
}

static DCompTarget *get_target(UINT32 h) {
    int32_t s = handle_slot(h, DCOMPOSITION_OBJECT_TARGET, MAX_TARGETS);
    if (s < 0 || !g_targets[s].in_use) return NULL;
    return &g_targets[s];
}

static DCompVisual *get_visual(UINT32 h) {
    int32_t s = handle_slot(h, DCOMPOSITION_OBJECT_VISUAL, MAX_VISUALS);
    if (s < 0 || !g_visuals[s].in_use) return NULL;
    return &g_visuals[s];
}

static DCompTransform *get_transform(UINT32 h) {
    int32_t s = handle_slot(h, DCOMPOSITION_OBJECT_TRANSFORM, MAX_TRANSFORMS);
    if (s < 0 || !g_transforms[s].in_use) return NULL;
    return &g_transforms[s];
}

static DCompClip *get_clip(UINT32 h) {
    int32_t s = handle_slot(h, DCOMPOSITION_OBJECT_CLIP, MAX_CLIPS);
    if (s < 0 || !g_clips[s].in_use) return NULL;
    return &g_clips[s];
}

static DCompSurface *get_surface(UINT32 h) {
    int32_t s = handle_slot(h, DCOMPOSITION_OBJECT_SURFACE, MAX_SURFACES);
    if (s < 0 || !g_surfaces[s].in_use) return NULL;
    return &g_surfaces[s];
}

static void enqueue_dirty(DCompDevice *dev, UINT32 obj_handle, BYTE *queued_flag,
                          UINT32 *obj_flags, UINT32 add_flags) {
    UINT32 i;
    *obj_flags |= add_flags;
    if (!dev) return;
    if (*queued_flag) {
        for (i = 0u; i < dev->dirty_count; i++) {
            if (dev->dirty_queue[i].obj_handle == obj_handle) {
                dev->dirty_queue[i].flags |= add_flags;
                return;
            }
        }
    }
    if (dev->dirty_count < MAX_DIRTY_ENTRIES) {
        dev->dirty_queue[dev->dirty_count].obj_handle = obj_handle;
        dev->dirty_queue[dev->dirty_count].flags = add_flags;
        dev->dirty_count++;
        *queued_flag = 1u;
    }
}

static void init_visual_snapshot(DCompVisualSnapshot *snap) {
    dcomp_zero(snap, sizeof(*snap));
    mat4_identity(snap->inline_xform);
    mat4_identity(snap->resolved_xform);
    snap->opacity = 1.0f;
    snap->opacity_mode = DCOMPOSITION_OPACITY_MODE_INHERIT;
    snap->interp_mode = DCOMPOSITION_BITMAP_INTERPOLATION_MODE_INHERIT;
    snap->border_mode = DCOMPOSITION_BORDER_MODE_INHERIT;
    snap->composite_mode = DCOMPOSITION_COMPOSITE_MODE_INHERIT;
    snap->backface_visibility = DCOMPOSITION_BACKFACE_VISIBILITY_INHERIT;
    snap->depth_mode = DCOMPOSITION_DEPTH_MODE_INHERIT;
    snap->visible = 1u;
}

static void resolve_visual_transform(const DCompVisualSnapshot *snap,
                                     BYTE use_committed,
                                     UINT32 *out_has_xform,
                                     float out_m[16]) {
    const DCompTransform *xf;
    if (use_committed) {
        *out_has_xform = snap->resolved_has_xform;
        dcomp_copy_f32(out_m, snap->resolved_xform, 16u);
        return;
    }
    if (snap->transform_handle != 0u) {
        xf = get_transform(snap->transform_handle);
        if (xf != NULL && xf->staged.kind != DCOMPOSITION_TRANSFORM_KIND_NONE) {
            *out_has_xform = 1u;
            dcomp_copy_f32(out_m, xf->staged.m4x4, 16u);
            return;
        }
    }
    if (snap->has_inline_xform) {
        *out_has_xform = 1u;
        dcomp_copy_f32(out_m, snap->inline_xform, 16u);
        return;
    }
    *out_has_xform = 0u;
    mat4_identity(out_m);
}

static void resolve_visual_clip(const DCompVisualSnapshot *snap,
                                BYTE use_committed,
                                UINT32 *out_has_clip,
                                float out_rect[4]) {
    const DCompClip *cp;
    if (use_committed) {
        *out_has_clip = snap->resolved_has_clip;
        dcomp_copy_f32(out_rect, snap->resolved_clip, 4u);
        return;
    }
    if (snap->clip_handle != 0u) {
        cp = get_clip(snap->clip_handle);
        if (cp != NULL && cp->staged.has_clip) {
            *out_has_clip = 1u;
            dcomp_copy_f32(out_rect, cp->staged.rect, 4u);
            return;
        }
    }
    if (snap->has_inline_clip) {
        *out_has_clip = 1u;
        dcomp_copy_f32(out_rect, snap->inline_clip, 4u);
        return;
    }
    *out_has_clip = 0u;
    dcomp_zero(out_rect, sizeof(float) * 4u);
}

/* Check whether candidate_ancestor is equal to node or an ancestor of node. */
static int32_t visual_is_ancestor_or_self(UINT32 node_handle, UINT32 candidate_ancestor) {
    UINT32 cur = node_handle;
    UINT32 steps = 0u;
    while (cur != 0u && steps < MAX_VISUALS) {
        DCompVisual *v;
        if (cur == candidate_ancestor) {
            return 1;
        }
        v = get_visual(cur);
        if (!v) break;
        cur = v->staged.parent;
        steps++;
    }
    return 0;
}

static void unlink_visual_from_parent(DCompVisual *parent, DCompVisual *child, UINT32 child_handle) {
    DCompVisual *prev_v;
    DCompVisual *next_v;
    (void)child_handle;
    prev_v = child->staged.prev_sibling ? get_visual(child->staged.prev_sibling) : NULL;
    next_v = child->staged.next_sibling ? get_visual(child->staged.next_sibling) : NULL;
    if (prev_v) {
        prev_v->staged.next_sibling = child->staged.next_sibling;
    } else if (parent->staged.first_child == child_handle) {
        parent->staged.first_child = child->staged.next_sibling;
    }
    if (next_v) {
        next_v->staged.prev_sibling = child->staged.prev_sibling;
    } else if (parent->staged.last_child == child_handle) {
        parent->staged.last_child = child->staged.prev_sibling;
    }
    child->staged.parent = 0u;
    child->staged.prev_sibling = 0u;
    child->staged.next_sibling = 0u;
    if (parent->staged.child_count > 0u) {
        parent->staged.child_count--;
    }
}

/* ---- Exported utility & scratch buffer ---- */

WASM_EXPORT UINT32 dcomp_get_scratch_ptr(void) {
    return (UINT32)(uintptr_t)g_scratch;
}

WASM_EXPORT UINT32 dcomp_get_scratch_size(void) {
    return SCRATCH_BYTES;
}

WASM_EXPORT void dcomp_reset_all(void) {
    dcomp_zero(g_devices, sizeof(g_devices));
    dcomp_zero(g_targets, sizeof(g_targets));
    dcomp_zero(g_visuals, sizeof(g_visuals));
    dcomp_zero(g_transforms, sizeof(g_transforms));
    dcomp_zero(g_clips, sizeof(g_clips));
    dcomp_zero(g_surfaces, sizeof(g_surfaces));
    dcomp_zero(g_scratch, sizeof(g_scratch));
}

/* ---- Exported device lifecycle (dcomp.h) ---- */

static HRESULT create_device_internal(UINT32 dxgi_device, UINT32 api_version,
                                      UINT32 *out_device) {
    UINT32 i;
    if (!out_device) {
        return E_POINTER;
    }
    *out_device = 0u;
    for (i = 0u; i < MAX_DEVICES; i++) {
        if (!g_devices[i].in_use) {
            dcomp_zero(&g_devices[i], sizeof(g_devices[i]));
            g_devices[i].in_use = 1u;
            g_devices[i].ref_count = 1u;
            g_devices[i].dxgi_device = dxgi_device;
            g_devices[i].api_version = api_version;
            *out_device = make_handle(DCOMPOSITION_OBJECT_DEVICE, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT DCompositionCreateDevice(UINT32 dxgi_device, UINT32 iid_kind,
                                             UINT32 *out_device) {
    (void)iid_kind;
    return create_device_internal(dxgi_device, 1u, out_device);
}

WASM_EXPORT HRESULT DCompositionCreateDevice2(UINT32 rendering_device, UINT32 iid_kind,
                                              UINT32 *out_device) {
    (void)iid_kind;
    return create_device_internal(rendering_device, 2u, out_device);
}

WASM_EXPORT HRESULT DCompositionCreateDevice3(UINT32 rendering_device, UINT32 iid_kind,
                                              UINT32 *out_device) {
    (void)iid_kind;
    return create_device_internal(rendering_device, 3u, out_device);
}

WASM_EXPORT HRESULT DllGetClassObject(UINT32 rclsid_kind, UINT32 riid_kind, UINT32 *out_obj) {
    (void)rclsid_kind;
    (void)riid_kind;
    if (!out_obj) {
        return E_POINTER;
    }
    *out_obj = 0u;
    return E_NOINTERFACE;
}

WASM_EXPORT UINT32 dcomp_device_addref(UINT32 dev_h) {
    DCompDevice *dev = get_device(dev_h);
    if (!dev) return 0u;
    return ++dev->ref_count;
}

WASM_EXPORT UINT32 dcomp_device_release(UINT32 dev_h) {
    DCompDevice *dev = get_device(dev_h);
    UINT32 i;
    if (!dev) return 0u;
    if (dev->ref_count > 1u) {
        return --dev->ref_count;
    }
    /* Tear down child objects owned by this device. */
    for (i = 0u; i < MAX_TARGETS; i++) {
        if (g_targets[i].in_use && g_targets[i].device_handle == dev_h) {
            dcomp_zero(&g_targets[i], sizeof(g_targets[i]));
        }
    }
    for (i = 0u; i < MAX_VISUALS; i++) {
        if (g_visuals[i].in_use && g_visuals[i].device_handle == dev_h) {
            dcomp_zero(&g_visuals[i], sizeof(g_visuals[i]));
        }
    }
    for (i = 0u; i < MAX_TRANSFORMS; i++) {
        if (g_transforms[i].in_use && g_transforms[i].device_handle == dev_h) {
            dcomp_zero(&g_transforms[i], sizeof(g_transforms[i]));
        }
    }
    for (i = 0u; i < MAX_CLIPS; i++) {
        if (g_clips[i].in_use && g_clips[i].device_handle == dev_h) {
            dcomp_zero(&g_clips[i], sizeof(g_clips[i]));
        }
    }
    for (i = 0u; i < MAX_SURFACES; i++) {
        if (g_surfaces[i].in_use && g_surfaces[i].device_handle == dev_h) {
            dcomp_zero(&g_surfaces[i], sizeof(g_surfaces[i]));
        }
    }
    dcomp_zero(dev, sizeof(*dev));
    return 0u;
}

WASM_EXPORT UINT32 dcomp_device_is_valid(UINT32 dev_h) {
    return get_device(dev_h) != NULL ? 1u : 0u;
}

WASM_EXPORT UINT32 dcomp_device_get_api_version(UINT32 dev_h) {
    DCompDevice *dev = get_device(dev_h);
    return dev ? dev->api_version : 0u;
}

WASM_EXPORT HRESULT dcomp_device_check_device_state(UINT32 dev_h, UINT32 *out_valid) {
    if (!out_valid) return E_POINTER;
    if (!get_device(dev_h)) {
        *out_valid = 0u;
        return E_HANDLE;
    }
    *out_valid = 1u;
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_device_get_frame_statistics(UINT32 dev_h,
                                                      DCompFrameStatistics *out_stats) {
    DCompDevice *dev = get_device(dev_h);
    UINT64 qpc_freq = 10000000ull; /* 10 MHz QPC frequency */
    UINT64 frame_ticks = 166667ull; /* ~60 Hz */
    if (!out_stats) return E_POINTER;
    if (!dev) return E_HANDLE;
    out_stats->time_frequency = qpc_freq;
    out_stats->rate_numerator = 60u;
    out_stats->rate_denominator = 1u;
    out_stats->last_frame_time = dev->frame_count * frame_ticks;
    out_stats->current_time = out_stats->last_frame_time + (frame_ticks / 2ull);
    out_stats->next_estimated_frame_time = (dev->frame_count + 1ull) * frame_ticks;
    return S_OK;
}

WASM_EXPORT HRESULT NtDCompositionGetFrameStatistics(UINT32 dev_h,
                                                     DCompFrameStatistics *out_stats) {
    return dcomp_device_get_frame_statistics(dev_h, out_stats);
}

/* ---- Batch Commit transaction core ---- */

WASM_EXPORT HRESULT dcomp_device_commit(UINT32 dev_h) {
    DCompDevice *dev = get_device(dev_h);
    UINT32 i;
    UINT32 flushed = 0u;
    if (!dev) return E_HANDLE;

    /* Pass 1: commit transforms and clips so visual snapshot resolution sees them. */
    for (i = 0u; i < dev->dirty_count; i++) {
        UINT32 h = dev->dirty_queue[i].obj_handle;
        UINT32 k = handle_kind(h);
        if (k == DCOMPOSITION_OBJECT_TRANSFORM) {
            DCompTransform *xf = get_transform(h);
            if (xf) {
                xf->committed = xf->staged;
                xf->dirty_flags = 0u;
                xf->dirty_queued = 0u;
                flushed++;
            }
        } else if (k == DCOMPOSITION_OBJECT_CLIP) {
            DCompClip *cp = get_clip(h);
            if (cp) {
                cp->committed = cp->staged;
                cp->dirty_flags = 0u;
                cp->dirty_queued = 0u;
                flushed++;
            }
        }
    }

    /* Pass 2: commit visuals (with resolved transform/clip snapshots). */
    for (i = 0u; i < dev->dirty_count; i++) {
        UINT32 h = dev->dirty_queue[i].obj_handle;
        if (handle_kind(h) == DCOMPOSITION_OBJECT_VISUAL) {
            DCompVisual *v = get_visual(h);
            if (v) {
                v->committed = v->staged;
                resolve_visual_transform(&v->staged, 0u,
                                         &v->committed.resolved_has_xform,
                                         v->committed.resolved_xform);
                resolve_visual_clip(&v->staged, 0u,
                                    &v->committed.resolved_has_clip,
                                    v->committed.resolved_clip);
                v->dirty_flags = 0u;
                v->dirty_queued = 0u;
                flushed++;
            }
        }
    }

    /* Pass 3: commit targets. */
    for (i = 0u; i < dev->dirty_count; i++) {
        UINT32 h = dev->dirty_queue[i].obj_handle;
        if (handle_kind(h) == DCOMPOSITION_OBJECT_TARGET) {
            DCompTarget *t = get_target(h);
            if (t) {
                t->committed_root = t->staged_root;
                t->dirty_flags = 0u;
                t->dirty_queued = 0u;
                flushed++;
            }
        }
    }

    /* Pass 4: refresh resolved transform/clip on any committed visual referencing
       a transform or clip that was mutated in this batch, even if the visual
       itself was not directly mutated. */
    for (i = 0u; i < MAX_VISUALS; i++) {
        if (g_visuals[i].in_use && g_visuals[i].device_handle == dev_h) {
            DCompVisual *v = &g_visuals[i];
            UINT32 xf_h = v->committed.transform_handle;
            UINT32 cp_h = v->committed.clip_handle;
            if (xf_h != 0u) {
                DCompTransform *xf = get_transform(xf_h);
                if (xf) {
                    v->committed.resolved_has_xform =
                        (xf->committed.kind != DCOMPOSITION_TRANSFORM_KIND_NONE) ? 1u : 0u;
                    dcomp_copy_f32(v->committed.resolved_xform, xf->committed.m4x4, 16u);
                }
            }
            if (cp_h != 0u) {
                DCompClip *cp = get_clip(cp_h);
                if (cp) {
                    v->committed.resolved_has_clip = cp->committed.has_clip ? 1u : 0u;
                    dcomp_copy_f32(v->committed.resolved_clip, cp->committed.rect, 4u);
                }
            }
        }
    }

    dev->last_commit_dirty_count = (UINT64)flushed;
    dev->dirty_count = 0u;
    dev->committed_seq++;
    dev->commit_pending = 1u;
    dev->frame_count++;
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_device_wait_for_commit_completion(UINT32 dev_h) {
    DCompDevice *dev = get_device(dev_h);
    if (!dev) return E_HANDLE;
    dev->completed_seq = dev->committed_seq;
    dev->commit_pending = 0u;
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_device_get_commit_state(UINT32 dev_h,
                                                  UINT32 *out_committed_seq,
                                                  UINT32 *out_completed_seq,
                                                  UINT32 *out_pending_dirty,
                                                  UINT32 *out_frame_count) {
    DCompDevice *dev = get_device(dev_h);
    if (!dev) return E_HANDLE;
    if (out_committed_seq) *out_committed_seq = (UINT32)dev->committed_seq;
    if (out_completed_seq) *out_completed_seq = (UINT32)dev->completed_seq;
    if (out_pending_dirty) *out_pending_dirty = dev->dirty_count;
    if (out_frame_count) *out_frame_count = (UINT32)dev->frame_count;
    return dev->commit_pending ? S_FALSE : S_OK;
}

WASM_EXPORT UINT32 dcomp_device_is_commit_pending(UINT32 dev_h) {
    DCompDevice *dev = get_device(dev_h);
    return (dev && dev->commit_pending) ? 1u : 0u;
}

WASM_EXPORT UINT32 dcomp_device_get_dirty_count(UINT32 dev_h) {
    DCompDevice *dev = get_device(dev_h);
    return dev ? dev->dirty_count : 0u;
}

WASM_EXPORT UINT32 dcomp_device_get_last_commit_flushed(UINT32 dev_h) {
    DCompDevice *dev = get_device(dev_h);
    return dev ? (UINT32)dev->last_commit_dirty_count : 0u;
}

WASM_EXPORT HRESULT dcomp_device_get_pool_stats(UINT32 dev_h,
                                                UINT32 *out_targets,
                                                UINT32 *out_visuals,
                                                UINT32 *out_transforms,
                                                UINT32 *out_clips,
                                                UINT32 *out_surfaces) {
    UINT32 i;
    UINT32 nt = 0u, nv = 0u, nx = 0u, nc = 0u, ns = 0u;
    if (!get_device(dev_h)) return E_HANDLE;
    for (i = 0u; i < MAX_TARGETS; i++) {
        if (g_targets[i].in_use && g_targets[i].device_handle == dev_h) nt++;
    }
    for (i = 0u; i < MAX_VISUALS; i++) {
        if (g_visuals[i].in_use && g_visuals[i].device_handle == dev_h) nv++;
    }
    for (i = 0u; i < MAX_TRANSFORMS; i++) {
        if (g_transforms[i].in_use && g_transforms[i].device_handle == dev_h) nx++;
    }
    for (i = 0u; i < MAX_CLIPS; i++) {
        if (g_clips[i].in_use && g_clips[i].device_handle == dev_h) nc++;
    }
    for (i = 0u; i < MAX_SURFACES; i++) {
        if (g_surfaces[i].in_use && g_surfaces[i].device_handle == dev_h) ns++;
    }
    if (out_targets) *out_targets = nt;
    if (out_visuals) *out_visuals = nv;
    if (out_transforms) *out_transforms = nx;
    if (out_clips) *out_clips = nc;
    if (out_surfaces) *out_surfaces = ns;
    return S_OK;
}

/* ---- Surface handles ---- */

WASM_EXPORT HRESULT DCompositionCreateSurfaceHandle(UINT32 desired_access,
                                                    UINT32 security_attributes,
                                                    UINT32 *out_handle) {
    UINT32 i;
    (void)security_attributes;
    if (!out_handle) return E_POINTER;
    *out_handle = 0u;
    for (i = 0u; i < MAX_SURFACES; i++) {
        if (!g_surfaces[i].in_use) {
            dcomp_zero(&g_surfaces[i], sizeof(g_surfaces[i]));
            g_surfaces[i].in_use = 1u;
            g_surfaces[i].ref_count = 1u;
            g_surfaces[i].desired_access = desired_access;
            *out_handle = make_handle(DCOMPOSITION_OBJECT_SURFACE, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT dcomp_surface_create(UINT32 dev_h, float width, float height,
                                         UINT32 *out_surface) {
    HRESULT hr;
    DCompSurface *s;
    if (!get_device(dev_h)) return E_HANDLE;
    if (!out_surface) return E_POINTER;
    if (dcomp_is_nan(width) || dcomp_is_nan(height) || width < 0.0f || height < 0.0f) {
        return E_INVALIDARG;
    }
    hr = DCompositionCreateSurfaceHandle(0u, 0u, out_surface);
    if (hr != S_OK) return hr;
    s = get_surface(*out_surface);
    if (s) {
        s->device_handle = dev_h;
        s->width = width;
        s->height = height;
    }
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_surface_set_size(UINT32 surface_h, float width, float height) {
    DCompSurface *s = get_surface(surface_h);
    if (!s) return E_HANDLE;
    if (dcomp_is_nan(width) || dcomp_is_nan(height) || width < 0.0f || height < 0.0f) {
        return E_INVALIDARG;
    }
    if (s->is_drawing) return DCOMPOSITION_ERROR_SURFACE_BEING_RENDERED;
    s->width = width;
    s->height = height;
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_surface_get_size(UINT32 surface_h, float *out_w, float *out_h) {
    DCompSurface *s = get_surface(surface_h);
    if (!s) return E_HANDLE;
    if (out_w) *out_w = s->width;
    if (out_h) *out_h = s->height;
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_surface_begin_draw(UINT32 surface_h) {
    DCompSurface *s = get_surface(surface_h);
    if (!s) return E_HANDLE;
    if (s->is_drawing) return DCOMPOSITION_ERROR_SURFACE_BEING_RENDERED;
    s->is_drawing = 1u;
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_surface_end_draw(UINT32 surface_h) {
    DCompSurface *s = get_surface(surface_h);
    if (!s) return E_HANDLE;
    if (!s->is_drawing) return DCOMPOSITION_ERROR_SURFACE_NOT_BEING_RENDERED;
    s->is_drawing = 0u;
    s->draw_count++;
    return S_OK;
}

WASM_EXPORT UINT32 dcomp_surface_get_draw_count(UINT32 surface_h) {
    DCompSurface *s = get_surface(surface_h);
    return s ? s->draw_count : 0u;
}

WASM_EXPORT UINT32 dcomp_surface_release(UINT32 surface_h) {
    DCompSurface *s = get_surface(surface_h);
    if (!s) return 0u;
    if (s->ref_count > 1u) return --s->ref_count;
    dcomp_zero(s, sizeof(*s));
    return 0u;
}

/* ---- Targets (HWND binding) ---- */

WASM_EXPORT HRESULT dcomp_target_create(UINT32 dev_h, HWND hwnd, BYTE topmost,
                                        UINT32 *out_target) {
    UINT32 i;
    if (!out_target) return E_POINTER;
    *out_target = 0u;
    if (!get_device(dev_h)) return E_HANDLE;
    if (hwnd == 0u) return E_INVALIDARG;
    for (i = 0u; i < MAX_TARGETS; i++) {
        if (g_targets[i].in_use && g_targets[i].hwnd == hwnd &&
            g_targets[i].topmost == (topmost ? 1u : 0u)) {
            return DCOMPOSITION_ERROR_WINDOW_ALREADY_COMPOSED;
        }
    }
    for (i = 0u; i < MAX_TARGETS; i++) {
        if (!g_targets[i].in_use) {
            dcomp_zero(&g_targets[i], sizeof(g_targets[i]));
            g_targets[i].in_use = 1u;
            g_targets[i].ref_count = 1u;
            g_targets[i].device_handle = dev_h;
            g_targets[i].hwnd = hwnd;
            g_targets[i].topmost = topmost ? 1u : 0u;
            *out_target = make_handle(DCOMPOSITION_OBJECT_TARGET, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT UINT32 dcomp_target_release(UINT32 target_h) {
    DCompTarget *t = get_target(target_h);
    if (!t) return 0u;
    if (t->ref_count > 1u) return --t->ref_count;
    dcomp_zero(t, sizeof(*t));
    return 0u;
}

WASM_EXPORT HRESULT dcomp_target_set_root(UINT32 target_h, UINT32 visual_h) {
    DCompTarget *t = get_target(target_h);
    DCompVisual *v;
    DCompDevice *dev;
    if (!t) return E_HANDLE;
    if (visual_h != 0u) {
        v = get_visual(visual_h);
        if (!v || v->device_handle != t->device_handle) {
            return E_INVALIDARG;
        }
    }
    if (t->staged_root != visual_h) {
        t->staged_root = visual_h;
        dev = get_device(t->device_handle);
        enqueue_dirty(dev, target_h, &t->dirty_queued, &t->dirty_flags, DIRTY_TREE);
    }
    return S_OK;
}

WASM_EXPORT UINT32 dcomp_target_get_root(UINT32 target_h, BYTE use_committed) {
    DCompTarget *t = get_target(target_h);
    if (!t) return 0u;
    return use_committed ? t->committed_root : t->staged_root;
}

WASM_EXPORT HWND dcomp_target_get_hwnd(UINT32 target_h) {
    DCompTarget *t = get_target(target_h);
    return t ? t->hwnd : 0u;
}

WASM_EXPORT UINT32 dcomp_target_is_topmost(UINT32 target_h) {
    DCompTarget *t = get_target(target_h);
    return t ? (UINT32)t->topmost : 0u;
}

/* ---- Transform objects (3x2 and 4x4) ---- */

static HRESULT create_transform_internal(UINT32 dev_h, UINT32 kind, UINT32 *out_xf) {
    UINT32 i;
    if (!out_xf) return E_POINTER;
    *out_xf = 0u;
    if (!get_device(dev_h)) return E_HANDLE;
    for (i = 0u; i < MAX_TRANSFORMS; i++) {
        if (!g_transforms[i].in_use) {
            dcomp_zero(&g_transforms[i], sizeof(g_transforms[i]));
            g_transforms[i].in_use = 1u;
            g_transforms[i].ref_count = 1u;
            g_transforms[i].device_handle = dev_h;
            g_transforms[i].staged.kind = kind;
            g_transforms[i].staged.m3x2[0] = 1.0f;
            g_transforms[i].staged.m3x2[3] = 1.0f;
            mat4_identity(g_transforms[i].staged.m4x4);
            g_transforms[i].committed = g_transforms[i].staged;
            *out_xf = make_handle(DCOMPOSITION_OBJECT_TRANSFORM, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT dcomp_transform_create_3x2(UINT32 dev_h, UINT32 *out_xf) {
    return create_transform_internal(dev_h, DCOMPOSITION_TRANSFORM_KIND_MATRIX_3X2, out_xf);
}

WASM_EXPORT HRESULT dcomp_transform_create_4x4(UINT32 dev_h, UINT32 *out_xf) {
    return create_transform_internal(dev_h, DCOMPOSITION_TRANSFORM_KIND_MATRIX_4X4, out_xf);
}

WASM_EXPORT UINT32 dcomp_transform_release(UINT32 xf_h) {
    DCompTransform *xf = get_transform(xf_h);
    if (!xf) return 0u;
    if (xf->ref_count > 1u) return --xf->ref_count;
    dcomp_zero(xf, sizeof(*xf));
    return 0u;
}

WASM_EXPORT HRESULT dcomp_transform_set_matrix_3x2(UINT32 xf_h, float m11, float m12,
                                                   float m21, float m22,
                                                   float m31, float m32) {
    DCompTransform *xf = get_transform(xf_h);
    DCompDevice *dev;
    if (!xf) return E_HANDLE;
    if (!dcomp_is_finite(m11) || !dcomp_is_finite(m12) ||
        !dcomp_is_finite(m21) || !dcomp_is_finite(m22) ||
        !dcomp_is_finite(m31) || !dcomp_is_finite(m32)) {
        return E_INVALIDARG;
    }
    xf->staged.kind = DCOMPOSITION_TRANSFORM_KIND_MATRIX_3X2;
    xf->staged.m3x2[0] = m11;
    xf->staged.m3x2[1] = m12;
    xf->staged.m3x2[2] = m21;
    xf->staged.m3x2[3] = m22;
    xf->staged.m3x2[4] = m31;
    xf->staged.m3x2[5] = m32;
    mat4_from_3x2(xf->staged.m4x4, m11, m12, m21, m22, m31, m32);
    dev = get_device(xf->device_handle);
    enqueue_dirty(dev, xf_h, &xf->dirty_queued, &xf->dirty_flags, DIRTY_TRANSFORM);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_transform_get_matrix_3x2(UINT32 xf_h, float *out_6,
                                                   BYTE use_committed) {
    DCompTransform *xf = get_transform(xf_h);
    const DCompTransformState *st;
    if (!xf) return E_HANDLE;
    if (!out_6) return E_POINTER;
    st = use_committed ? &xf->committed : &xf->staged;
    dcomp_copy_f32(out_6, st->m3x2, 6u);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_transform_set_matrix_4x4(UINT32 xf_h, const float *in_16) {
    DCompTransform *xf = get_transform(xf_h);
    DCompDevice *dev;
    UINT32 i;
    if (!xf) return E_HANDLE;
    if (!in_16) return E_POINTER;
    for (i = 0u; i < 16u; i++) {
        if (!dcomp_is_finite(in_16[i])) return E_INVALIDARG;
    }
    xf->staged.kind = DCOMPOSITION_TRANSFORM_KIND_MATRIX_4X4;
    dcomp_copy_f32(xf->staged.m4x4, in_16, 16u);
    xf->staged.m3x2[0] = in_16[0];
    xf->staged.m3x2[1] = in_16[1];
    xf->staged.m3x2[2] = in_16[4];
    xf->staged.m3x2[3] = in_16[5];
    xf->staged.m3x2[4] = in_16[12];
    xf->staged.m3x2[5] = in_16[13];
    dev = get_device(xf->device_handle);
    enqueue_dirty(dev, xf_h, &xf->dirty_queued, &xf->dirty_flags, DIRTY_TRANSFORM);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_transform_get_matrix_4x4(UINT32 xf_h, float *out_16,
                                                   BYTE use_committed) {
    DCompTransform *xf = get_transform(xf_h);
    const DCompTransformState *st;
    if (!xf) return E_HANDLE;
    if (!out_16) return E_POINTER;
    st = use_committed ? &xf->committed : &xf->staged;
    dcomp_copy_f32(out_16, st->m4x4, 16u);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_transform_set_translate_2d(UINT32 xf_h, float tx, float ty) {
    HRESULT hr = dcomp_transform_set_matrix_3x2(xf_h, 1.0f, 0.0f, 0.0f, 1.0f, tx, ty);
    if (hr == S_OK) {
        DCompTransform *xf = get_transform(xf_h);
        if (xf) xf->staged.kind = DCOMPOSITION_TRANSFORM_KIND_TRANSLATE;
    }
    return hr;
}

WASM_EXPORT HRESULT dcomp_transform_set_scale_2d(UINT32 xf_h, float sx, float sy,
                                                 float cx, float cy) {
    float tx = cx - sx * cx;
    float ty = cy - sy * cy;
    HRESULT hr = dcomp_transform_set_matrix_3x2(xf_h, sx, 0.0f, 0.0f, sy, tx, ty);
    if (hr == S_OK) {
        DCompTransform *xf = get_transform(xf_h);
        if (xf) xf->staged.kind = DCOMPOSITION_TRANSFORM_KIND_SCALE;
    }
    return hr;
}

WASM_EXPORT HRESULT dcomp_transform_set_rotate_2d(UINT32 xf_h, float angle_deg,
                                                  float cx, float cy) {
    float rad = angle_deg * (DCOMP_PI_F / 180.0f);
    float c = dcomp_cosf(rad);
    float s = dcomp_sinf(rad);
    float tx = cx - (cx * c - cy * s);
    float ty = cy - (cx * s + cy * c);
    HRESULT hr = dcomp_transform_set_matrix_3x2(xf_h, c, s, -s, c, tx, ty);
    if (hr == S_OK) {
        DCompTransform *xf = get_transform(xf_h);
        if (xf) xf->staged.kind = DCOMPOSITION_TRANSFORM_KIND_ROTATE;
    }
    return hr;
}

/* ---- Clip objects ---- */

WASM_EXPORT HRESULT dcomp_clip_create_rect(UINT32 dev_h, float left, float top,
                                           float right, float bottom, UINT32 *out_clip) {
    UINT32 i;
    if (!out_clip) return E_POINTER;
    *out_clip = 0u;
    if (!get_device(dev_h)) return E_HANDLE;
    if (!dcomp_is_finite(left) || !dcomp_is_finite(top) ||
        !dcomp_is_finite(right) || !dcomp_is_finite(bottom)) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < MAX_CLIPS; i++) {
        if (!g_clips[i].in_use) {
            dcomp_zero(&g_clips[i], sizeof(g_clips[i]));
            g_clips[i].in_use = 1u;
            g_clips[i].ref_count = 1u;
            g_clips[i].device_handle = dev_h;
            g_clips[i].staged.has_clip = 1u;
            g_clips[i].staged.rect[0] = left;
            g_clips[i].staged.rect[1] = top;
            g_clips[i].staged.rect[2] = right;
            g_clips[i].staged.rect[3] = bottom;
            g_clips[i].committed = g_clips[i].staged;
            *out_clip = make_handle(DCOMPOSITION_OBJECT_CLIP, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT dcomp_clip_set_rect(UINT32 clip_h, float left, float top,
                                        float right, float bottom) {
    DCompClip *cp = get_clip(clip_h);
    DCompDevice *dev;
    if (!cp) return E_HANDLE;
    if (!dcomp_is_finite(left) || !dcomp_is_finite(top) ||
        !dcomp_is_finite(right) || !dcomp_is_finite(bottom)) {
        return E_INVALIDARG;
    }
    cp->staged.has_clip = 1u;
    cp->staged.rect[0] = left;
    cp->staged.rect[1] = top;
    cp->staged.rect[2] = right;
    cp->staged.rect[3] = bottom;
    dev = get_device(cp->device_handle);
    enqueue_dirty(dev, clip_h, &cp->dirty_queued, &cp->dirty_flags, DIRTY_CLIP);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_clip_set_corner_radius(UINT32 clip_h, float rx, float ry) {
    DCompClip *cp = get_clip(clip_h);
    DCompDevice *dev;
    if (!cp) return E_HANDLE;
    if (!dcomp_is_finite(rx) || !dcomp_is_finite(ry) || rx < 0.0f || ry < 0.0f) {
        return E_INVALIDARG;
    }
    cp->staged.radius_x = rx;
    cp->staged.radius_y = ry;
    dev = get_device(cp->device_handle);
    enqueue_dirty(dev, clip_h, &cp->dirty_queued, &cp->dirty_flags, DIRTY_CLIP);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_clip_get_rect(UINT32 clip_h, float *out_4, BYTE use_committed) {
    DCompClip *cp = get_clip(clip_h);
    const DCompClipState *st;
    if (!cp) return E_HANDLE;
    if (!out_4) return E_POINTER;
    st = use_committed ? &cp->committed : &cp->staged;
    dcomp_copy_f32(out_4, st->rect, 4u);
    return S_OK;
}

WASM_EXPORT UINT32 dcomp_clip_release(UINT32 clip_h) {
    DCompClip *cp = get_clip(clip_h);
    if (!cp) return 0u;
    if (cp->ref_count > 1u) return --cp->ref_count;
    dcomp_zero(cp, sizeof(*cp));
    return 0u;
}

/* ---- Visual objects & tree operations ---- */

WASM_EXPORT HRESULT dcomp_visual_create(UINT32 dev_h, UINT32 *out_visual) {
    UINT32 i;
    if (!out_visual) return E_POINTER;
    *out_visual = 0u;
    if (!get_device(dev_h)) return E_HANDLE;
    for (i = 0u; i < MAX_VISUALS; i++) {
        if (!g_visuals[i].in_use) {
            dcomp_zero(&g_visuals[i], sizeof(g_visuals[i]));
            g_visuals[i].in_use = 1u;
            g_visuals[i].ref_count = 1u;
            g_visuals[i].device_handle = dev_h;
            init_visual_snapshot(&g_visuals[i].staged);
            init_visual_snapshot(&g_visuals[i].committed);
            *out_visual = make_handle(DCOMPOSITION_OBJECT_VISUAL, i);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT UINT32 dcomp_visual_release(UINT32 visual_h) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return 0u;
    if (v->ref_count > 1u) return --v->ref_count;
    /* Unlink from parent if still attached. */
    if (v->staged.parent != 0u) {
        DCompVisual *p = get_visual(v->staged.parent);
        if (p) unlink_visual_from_parent(p, v, visual_h);
    }
    /* Detach children. */
    while (v->staged.first_child != 0u) {
        UINT32 ch = v->staged.first_child;
        DCompVisual *cv = get_visual(ch);
        if (!cv) {
            v->staged.first_child = 0u;
            break;
        }
        unlink_visual_from_parent(v, cv, ch);
    }
    dcomp_zero(v, sizeof(*v));
    return 0u;
}

WASM_EXPORT HRESULT dcomp_visual_add_visual(UINT32 parent_h, UINT32 child_h,
                                            BYTE insert_above, UINT32 ref_h) {
    DCompVisual *parent = get_visual(parent_h);
    DCompVisual *child = get_visual(child_h);
    DCompVisual *ref_v = NULL;
    DCompDevice *dev;
    if (!parent || !child) return E_HANDLE;
    if (parent->device_handle != child->device_handle) return E_INVALIDARG;
    /* Reject self-parenting and cycle creation. */
    if (parent_h == child_h || visual_is_ancestor_or_self(parent_h, child_h)) {
        return E_INVALIDARG;
    }
    /* DirectComposition rejects adding a visual that already has a parent. */
    if (child->staged.parent != 0u) {
        return E_INVALIDARG;
    }
    if (ref_h != 0u) {
        ref_v = get_visual(ref_h);
        if (!ref_v || ref_v->staged.parent != parent_h) {
            return E_INVALIDARG;
        }
    }

    if (ref_h == 0u) {
        if (insert_above) {
            /* Insert at top of z-order (last_child). */
            child->staged.prev_sibling = parent->staged.last_child;
            child->staged.next_sibling = 0u;
            if (parent->staged.last_child != 0u) {
                DCompVisual *tail = get_visual(parent->staged.last_child);
                if (tail) tail->staged.next_sibling = child_h;
            } else {
                parent->staged.first_child = child_h;
            }
            parent->staged.last_child = child_h;
        } else {
            /* Insert at bottom of z-order (first_child). */
            child->staged.prev_sibling = 0u;
            child->staged.next_sibling = parent->staged.first_child;
            if (parent->staged.first_child != 0u) {
                DCompVisual *head = get_visual(parent->staged.first_child);
                if (head) head->staged.prev_sibling = child_h;
            } else {
                parent->staged.last_child = child_h;
            }
            parent->staged.first_child = child_h;
        }
    } else if (insert_above) {
        /* Insert immediately after ref_v. */
        UINT32 after_h = ref_v->staged.next_sibling;
        child->staged.prev_sibling = ref_h;
        child->staged.next_sibling = after_h;
        ref_v->staged.next_sibling = child_h;
        if (after_h != 0u) {
            DCompVisual *after_v = get_visual(after_h);
            if (after_v) after_v->staged.prev_sibling = child_h;
        } else {
            parent->staged.last_child = child_h;
        }
    } else {
        /* Insert immediately before ref_v. */
        UINT32 before_h = ref_v->staged.prev_sibling;
        child->staged.prev_sibling = before_h;
        child->staged.next_sibling = ref_h;
        ref_v->staged.prev_sibling = child_h;
        if (before_h != 0u) {
            DCompVisual *before_v = get_visual(before_h);
            if (before_v) before_v->staged.next_sibling = child_h;
        } else {
            parent->staged.first_child = child_h;
        }
    }

    child->staged.parent = parent_h;
    parent->staged.child_count++;

    dev = get_device(parent->device_handle);
    enqueue_dirty(dev, parent_h, &parent->dirty_queued, &parent->dirty_flags, DIRTY_TREE);
    enqueue_dirty(dev, child_h, &child->dirty_queued, &child->dirty_flags, DIRTY_TREE);
    /* Neighbor links changed too; mark direct siblings dirty for committed snapshot parity. */
    if (child->staged.prev_sibling != 0u) {
        DCompVisual *pv = get_visual(child->staged.prev_sibling);
        if (pv) enqueue_dirty(dev, child->staged.prev_sibling, &pv->dirty_queued, &pv->dirty_flags, DIRTY_TREE);
    }
    if (child->staged.next_sibling != 0u) {
        DCompVisual *nv = get_visual(child->staged.next_sibling);
        if (nv) enqueue_dirty(dev, child->staged.next_sibling, &nv->dirty_queued, &nv->dirty_flags, DIRTY_TREE);
    }
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_remove_visual(UINT32 parent_h, UINT32 child_h) {
    DCompVisual *parent = get_visual(parent_h);
    DCompVisual *child = get_visual(child_h);
    DCompDevice *dev;
    UINT32 prev_h, next_h;
    if (!parent || !child) return E_HANDLE;
    if (child->staged.parent != parent_h) return E_INVALIDARG;

    prev_h = child->staged.prev_sibling;
    next_h = child->staged.next_sibling;
    unlink_visual_from_parent(parent, child, child_h);

    dev = get_device(parent->device_handle);
    enqueue_dirty(dev, parent_h, &parent->dirty_queued, &parent->dirty_flags, DIRTY_TREE);
    enqueue_dirty(dev, child_h, &child->dirty_queued, &child->dirty_flags, DIRTY_TREE);
    if (prev_h != 0u) {
        DCompVisual *pv = get_visual(prev_h);
        if (pv) enqueue_dirty(dev, prev_h, &pv->dirty_queued, &pv->dirty_flags, DIRTY_TREE);
    }
    if (next_h != 0u) {
        DCompVisual *nv = get_visual(next_h);
        if (nv) enqueue_dirty(dev, next_h, &nv->dirty_queued, &nv->dirty_flags, DIRTY_TREE);
    }
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_remove_all_visuals(UINT32 parent_h) {
    DCompVisual *parent = get_visual(parent_h);
    DCompDevice *dev;
    if (!parent) return E_HANDLE;
    dev = get_device(parent->device_handle);
    while (parent->staged.first_child != 0u) {
        UINT32 ch = parent->staged.first_child;
        DCompVisual *cv = get_visual(ch);
        if (!cv) {
            parent->staged.first_child = 0u;
            parent->staged.last_child = 0u;
            parent->staged.child_count = 0u;
            break;
        }
        unlink_visual_from_parent(parent, cv, ch);
        enqueue_dirty(dev, ch, &cv->dirty_queued, &cv->dirty_flags, DIRTY_TREE);
    }
    enqueue_dirty(dev, parent_h, &parent->dirty_queued, &parent->dirty_flags, DIRTY_TREE);
    return S_OK;
}

WASM_EXPORT UINT32 dcomp_visual_get_parent(UINT32 visual_h, BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return 0u;
    return use_committed ? v->committed.parent : v->staged.parent;
}

WASM_EXPORT UINT32 dcomp_visual_get_child_count(UINT32 visual_h, BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return 0u;
    return use_committed ? v->committed.child_count : v->staged.child_count;
}

WASM_EXPORT UINT32 dcomp_visual_get_first_child(UINT32 visual_h, BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return 0u;
    return use_committed ? v->committed.first_child : v->staged.first_child;
}

WASM_EXPORT UINT32 dcomp_visual_get_last_child(UINT32 visual_h, BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return 0u;
    return use_committed ? v->committed.last_child : v->staged.last_child;
}

WASM_EXPORT UINT32 dcomp_visual_get_next_sibling(UINT32 visual_h, BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return 0u;
    return use_committed ? v->committed.next_sibling : v->staged.next_sibling;
}

WASM_EXPORT UINT32 dcomp_visual_get_prev_sibling(UINT32 visual_h, BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return 0u;
    return use_committed ? v->committed.prev_sibling : v->staged.prev_sibling;
}

/* ---- Visual properties ---- */

WASM_EXPORT HRESULT dcomp_visual_set_offset_x(UINT32 visual_h, float x) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (!dcomp_is_finite(x)) return E_INVALIDARG;
    v->staged.offset_x = x;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_OFFSET);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_set_offset_y(UINT32 visual_h, float y) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (!dcomp_is_finite(y)) return E_INVALIDARG;
    v->staged.offset_y = y;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_OFFSET);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_get_offset(UINT32 visual_h, float *out_x, float *out_y,
                                            BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    const DCompVisualSnapshot *s;
    if (!v) return E_HANDLE;
    s = use_committed ? &v->committed : &v->staged;
    if (out_x) *out_x = s->offset_x;
    if (out_y) *out_y = s->offset_y;
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_set_transform_object(UINT32 visual_h, UINT32 xf_h) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (xf_h != 0u) {
        DCompTransform *xf = get_transform(xf_h);
        if (!xf || xf->device_handle != v->device_handle) return E_INVALIDARG;
    }
    v->staged.transform_handle = xf_h;
    v->staged.has_inline_xform = 0u;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_TRANSFORM);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_set_transform_3x2(UINT32 visual_h, float m11, float m12,
                                                   float m21, float m22,
                                                   float m31, float m32) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (!dcomp_is_finite(m11) || !dcomp_is_finite(m12) ||
        !dcomp_is_finite(m21) || !dcomp_is_finite(m22) ||
        !dcomp_is_finite(m31) || !dcomp_is_finite(m32)) {
        return E_INVALIDARG;
    }
    v->staged.transform_handle = 0u;
    v->staged.has_inline_xform = 1u;
    mat4_from_3x2(v->staged.inline_xform, m11, m12, m21, m22, m31, m32);
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_TRANSFORM);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_set_transform_4x4(UINT32 visual_h, const float *in_16) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    UINT32 i;
    if (!v) return E_HANDLE;
    if (!in_16) return E_POINTER;
    for (i = 0u; i < 16u; i++) {
        if (!dcomp_is_finite(in_16[i])) return E_INVALIDARG;
    }
    v->staged.transform_handle = 0u;
    v->staged.has_inline_xform = 1u;
    dcomp_copy_f32(v->staged.inline_xform, in_16, 16u);
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_TRANSFORM);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_clear_transform(UINT32 visual_h) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    v->staged.transform_handle = 0u;
    v->staged.has_inline_xform = 0u;
    mat4_identity(v->staged.inline_xform);
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_TRANSFORM);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_set_clip_object(UINT32 visual_h, UINT32 clip_h) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (clip_h != 0u) {
        DCompClip *cp = get_clip(clip_h);
        if (!cp || cp->device_handle != v->device_handle) return E_INVALIDARG;
    }
    v->staged.clip_handle = clip_h;
    v->staged.has_inline_clip = 0u;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_CLIP);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_set_clip_rect(UINT32 visual_h, float left, float top,
                                               float right, float bottom) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (!dcomp_is_finite(left) || !dcomp_is_finite(top) ||
        !dcomp_is_finite(right) || !dcomp_is_finite(bottom)) {
        return E_INVALIDARG;
    }
    v->staged.clip_handle = 0u;
    v->staged.has_inline_clip = 1u;
    v->staged.inline_clip[0] = left;
    v->staged.inline_clip[1] = top;
    v->staged.inline_clip[2] = right;
    v->staged.inline_clip[3] = bottom;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_CLIP);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_clear_clip(UINT32 visual_h) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    v->staged.clip_handle = 0u;
    v->staged.has_inline_clip = 0u;
    dcomp_zero(v->staged.inline_clip, sizeof(v->staged.inline_clip));
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_CLIP);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_set_opacity(UINT32 visual_h, float opacity) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (dcomp_is_nan(opacity)) return E_INVALIDARG;
    v->staged.opacity = dcomp_clampf(opacity, 0.0f, 1.0f);
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_OPACITY);
    return S_OK;
}

WASM_EXPORT float dcomp_visual_get_opacity(UINT32 visual_h, BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return 0.0f;
    return use_committed ? v->committed.opacity : v->staged.opacity;
}

WASM_EXPORT HRESULT dcomp_visual_set_opacity_mode(UINT32 visual_h, UINT32 mode) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (mode != DCOMPOSITION_OPACITY_MODE_LAYER &&
        mode != DCOMPOSITION_OPACITY_MODE_MULTIPLY &&
        mode != DCOMPOSITION_OPACITY_MODE_INHERIT) {
        return E_INVALIDARG;
    }
    v->staged.opacity_mode = mode;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_MODES);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_set_content(UINT32 visual_h, UINT32 surface_h) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (surface_h != 0u && !get_surface(surface_h)) return E_HANDLE;
    v->staged.content_surface = surface_h;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_CONTENT);
    return S_OK;
}

WASM_EXPORT UINT32 dcomp_visual_get_content(UINT32 visual_h, BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return 0u;
    return use_committed ? v->committed.content_surface : v->staged.content_surface;
}

WASM_EXPORT HRESULT dcomp_visual_set_bitmap_interpolation_mode(UINT32 visual_h, UINT32 mode) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (mode != DCOMPOSITION_BITMAP_INTERPOLATION_MODE_NEAREST_NEIGHBOR &&
        mode != DCOMPOSITION_BITMAP_INTERPOLATION_MODE_LINEAR &&
        mode != DCOMPOSITION_BITMAP_INTERPOLATION_MODE_INHERIT) {
        return E_INVALIDARG;
    }
    v->staged.interp_mode = mode;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_MODES);
    return S_OK;
}

WASM_EXPORT UINT32 dcomp_visual_get_bitmap_interpolation_mode(UINT32 visual_h,
                                                              BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return DCOMPOSITION_BITMAP_INTERPOLATION_MODE_INHERIT;
    return use_committed ? v->committed.interp_mode : v->staged.interp_mode;
}

WASM_EXPORT HRESULT dcomp_visual_set_border_mode(UINT32 visual_h, UINT32 mode) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (mode != DCOMPOSITION_BORDER_MODE_SOFT &&
        mode != DCOMPOSITION_BORDER_MODE_HARD &&
        mode != DCOMPOSITION_BORDER_MODE_INHERIT) {
        return E_INVALIDARG;
    }
    v->staged.border_mode = mode;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_MODES);
    return S_OK;
}

WASM_EXPORT UINT32 dcomp_visual_get_border_mode(UINT32 visual_h, BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return DCOMPOSITION_BORDER_MODE_INHERIT;
    return use_committed ? v->committed.border_mode : v->staged.border_mode;
}

WASM_EXPORT HRESULT dcomp_visual_set_composite_mode(UINT32 visual_h, UINT32 mode) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (mode != DCOMPOSITION_COMPOSITE_MODE_SOURCE_OVER &&
        mode != DCOMPOSITION_COMPOSITE_MODE_DESTINATION_INVERT &&
        mode != DCOMPOSITION_COMPOSITE_MODE_MIN_BLEND &&
        mode != DCOMPOSITION_COMPOSITE_MODE_INHERIT) {
        return E_INVALIDARG;
    }
    v->staged.composite_mode = mode;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_MODES);
    return S_OK;
}

WASM_EXPORT UINT32 dcomp_visual_get_composite_mode(UINT32 visual_h, BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return DCOMPOSITION_COMPOSITE_MODE_INHERIT;
    return use_committed ? v->committed.composite_mode : v->staged.composite_mode;
}

WASM_EXPORT HRESULT dcomp_visual_set_backface_visibility(UINT32 visual_h, UINT32 vis) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (vis != DCOMPOSITION_BACKFACE_VISIBILITY_VISIBLE &&
        vis != DCOMPOSITION_BACKFACE_VISIBILITY_HIDDEN &&
        vis != DCOMPOSITION_BACKFACE_VISIBILITY_INHERIT) {
        return E_INVALIDARG;
    }
    v->staged.backface_visibility = vis;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_MODES);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_set_depth_mode(UINT32 visual_h, UINT32 mode) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (mode != DCOMPOSITION_DEPTH_MODE_NONE &&
        mode != DCOMPOSITION_DEPTH_MODE_TREE &&
        mode != DCOMPOSITION_DEPTH_MODE_SORTED &&
        mode != DCOMPOSITION_DEPTH_MODE_INHERIT) {
        return E_INVALIDARG;
    }
    v->staged.depth_mode = mode;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_MODES);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_visual_set_visible(UINT32 visual_h, BYTE visible) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    v->staged.visible = visible ? 1u : 0u;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_VISIBLE);
    return S_OK;
}

WASM_EXPORT UINT32 dcomp_visual_get_visible(UINT32 visual_h, BYTE use_committed) {
    DCompVisual *v = get_visual(visual_h);
    if (!v) return 0u;
    return use_committed ? (UINT32)v->committed.visible : (UINT32)v->staged.visible;
}

/* ---- DirectComposition mouse attachment exports ---- */

WASM_EXPORT HRESULT DCompositionAttachMouseWheelToHwnd(UINT32 visual_h, HWND hwnd,
                                                       BYTE enable) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (enable && hwnd == 0u) return E_INVALIDARG;
    v->staged.mouse_wheel_attached = enable ? 1u : 0u;
    v->staged.mouse_wheel_hwnd = enable ? hwnd : 0u;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_MOUSE_ATTACH);
    return S_OK;
}

WASM_EXPORT HRESULT DCompositionAttachMouseDragToHwnd(UINT32 visual_h, HWND hwnd,
                                                      BYTE enable) {
    DCompVisual *v = get_visual(visual_h);
    DCompDevice *dev;
    if (!v) return E_HANDLE;
    if (enable && hwnd == 0u) return E_INVALIDARG;
    v->staged.mouse_drag_attached = enable ? 1u : 0u;
    v->staged.mouse_drag_hwnd = enable ? hwnd : 0u;
    dev = get_device(v->device_handle);
    enqueue_dirty(dev, visual_h, &v->dirty_queued, &v->dirty_flags, DIRTY_MOUSE_ATTACH);
    return S_OK;
}

/* ---- World transform & bounds composition traversal ---- */

typedef struct {
    UINT32 visual_h;
    UINT32 parent_h;
    UINT32 depth;
    float  world_m[16];
    float  opacity;
    BYTE   visible;
    BYTE   has_clip;
    UINT32 interp_mode;
    UINT32 border_mode;
    UINT32 composite_mode;
    UINT32 opacity_mode;
    float  clip_world[4];
} TraverseFrame;

static TraverseFrame g_trav_stack[MAX_TRAVERSE_NODES];

WASM_EXPORT UINT32 dcomp_target_compose_traversal(UINT32 target_h, BYTE use_committed) {
    DCompTarget *t = get_target(target_h);
    DCompDevice *dev;
    UINT32 root_h;
    UINT32 sp = 0u;

    if (!t) return 0u;
    dev = get_device(t->device_handle);
    if (!dev) return 0u;
    dev->composed_count = 0u;

    root_h = use_committed ? t->committed_root : t->staged_root;
    if (root_h == 0u || !get_visual(root_h)) {
        return 0u;
    }

    mat4_identity(g_trav_stack[0].world_m);
    g_trav_stack[0].visual_h = root_h;
    g_trav_stack[0].parent_h = 0u;
    g_trav_stack[0].depth = 0u;
    g_trav_stack[0].opacity = 1.0f;
    g_trav_stack[0].visible = 1u;
    g_trav_stack[0].has_clip = 0u;
    g_trav_stack[0].interp_mode = DCOMPOSITION_BITMAP_INTERPOLATION_MODE_LINEAR;
    g_trav_stack[0].border_mode = DCOMPOSITION_BORDER_MODE_SOFT;
    g_trav_stack[0].composite_mode = DCOMPOSITION_COMPOSITE_MODE_SOURCE_OVER;
    g_trav_stack[0].opacity_mode = DCOMPOSITION_OPACITY_MODE_LAYER;
    dcomp_zero(g_trav_stack[0].clip_world, sizeof(float) * 4u);
    sp = 1u;

    while (sp > 0u && dev->composed_count < MAX_TRAVERSE_NODES) {
        TraverseFrame cur = g_trav_stack[--sp];
        DCompVisual *v = get_visual(cur.visual_h);
        const DCompVisualSnapshot *s;
        UINT32 has_xform = 0u;
        float local_xform[16];
        float local_m[16];
        float world_m[16];
        UINT32 has_clip = 0u;
        float local_clip[4];
        float eff_clip[4];
        BYTE eff_has_clip = cur.has_clip;
        BYTE clipped_out = 0u;
        float eff_opacity;
        BYTE eff_visible;
        UINT32 eff_interp, eff_border, eff_comp, eff_opmode;
        DCompComposedNode *node;
        UINT32 child_h;
        UINT32 children_buf[MAX_VISUALS];
        UINT32 child_n = 0u;
        INT32 ci;

        if (!v) continue;
        s = use_committed ? &v->committed : &v->staged;

        /* Build local matrix: local_transform * translate(offset_x, offset_y). */
        resolve_visual_transform(s, use_committed, &has_xform, local_xform);
        mat4_identity(local_m);
        if (has_xform) {
            dcomp_copy_f32(local_m, local_xform, 16u);
        }
        local_m[12] += s->offset_x;
        local_m[13] += s->offset_y;
        mat4_mul(world_m, local_m, cur.world_m);

        /* Resolve clip in world AABB space and intersect with inherited clip. */
        dcomp_copy_f32(eff_clip, cur.clip_world, 4u);
        resolve_visual_clip(s, use_committed, &has_clip, local_clip);
        if (has_clip) {
            float node_clip_world[4];
            mat4_transform_rect_aabb(world_m, local_clip, node_clip_world);
            if (!eff_has_clip) {
                dcomp_copy_f32(eff_clip, node_clip_world, 4u);
                eff_has_clip = 1u;
                if (rect_is_empty(eff_clip)) {
                    clipped_out = 1u;
                }
            } else {
                float inter[4];
                if (!rect_intersect(inter, eff_clip, node_clip_world)) {
                    clipped_out = 1u;
                }
                dcomp_copy_f32(eff_clip, inter, 4u);
            }
        } else if (eff_has_clip && rect_is_empty(eff_clip)) {
            clipped_out = 1u;
        }

        eff_opacity = cur.opacity * s->opacity;
        eff_visible = (cur.visible && s->visible) ? 1u : 0u;
        eff_interp = (s->interp_mode == DCOMPOSITION_BITMAP_INTERPOLATION_MODE_INHERIT)
            ? cur.interp_mode : s->interp_mode;
        eff_border = (s->border_mode == DCOMPOSITION_BORDER_MODE_INHERIT)
            ? cur.border_mode : s->border_mode;
        eff_comp = (s->composite_mode == DCOMPOSITION_COMPOSITE_MODE_INHERIT)
            ? cur.composite_mode : s->composite_mode;
        eff_opmode = (s->opacity_mode == DCOMPOSITION_OPACITY_MODE_INHERIT)
            ? cur.opacity_mode : s->opacity_mode;

        node = &dev->composed[dev->composed_count++];
        dcomp_zero(node, sizeof(*node));
        node->visual_handle = cur.visual_h;
        node->parent_handle = cur.parent_h;
        node->surface_handle = s->content_surface;
        node->depth = cur.depth;
        dcomp_copy_f32(node->world_matrix, world_m, 16u);
        node->effective_opacity = eff_opacity;
        node->interp_mode = eff_interp;
        node->border_mode = eff_border;
        node->composite_mode = eff_comp;
        node->opacity_mode = eff_opmode;
        if (eff_visible) node->flags |= COMPOSED_FLAG_VISIBLE;
        if (eff_has_clip) node->flags |= COMPOSED_FLAG_HAS_CLIP;
        if (has_xform) node->flags |= COMPOSED_FLAG_HAS_XFORM;

        if (s->content_surface != 0u) {
            DCompSurface *surf = get_surface(s->content_surface);
            if (surf) {
                node->flags |= COMPOSED_FLAG_HAS_CONTENT;
                node->local_bounds[0] = 0.0f;
                node->local_bounds[1] = 0.0f;
                node->local_bounds[2] = surf->width;
                node->local_bounds[3] = surf->height;
                mat4_transform_rect_aabb(world_m, node->local_bounds, node->world_bounds);
                if (eff_has_clip) {
                    if (!rect_intersect(node->clipped_bounds, node->world_bounds, eff_clip)) {
                        clipped_out = 1u;
                    }
                } else {
                    dcomp_copy_f32(node->clipped_bounds, node->world_bounds, 4u);
                }
            }
        } else if (eff_has_clip) {
            dcomp_copy_f32(node->clipped_bounds, eff_clip, 4u);
        }
        if (clipped_out) node->flags |= COMPOSED_FLAG_CLIPPED_OUT;

        /* Push children in reverse order so first_child (bottom) is visited first. */
        if (cur.depth + 1u < MAX_TRAVERSE_DEPTH) {
            child_h = s->first_child;
            while (child_h != 0u && child_n < MAX_VISUALS) {
                DCompVisual *cv = get_visual(child_h);
                if (!cv) break;
                children_buf[child_n++] = child_h;
                child_h = use_committed ? cv->committed.next_sibling : cv->staged.next_sibling;
            }
            for (ci = (INT32)child_n - 1; ci >= 0; ci--) {
                if (sp >= MAX_TRAVERSE_NODES) break;
                g_trav_stack[sp].visual_h = children_buf[ci];
                g_trav_stack[sp].parent_h = cur.visual_h;
                g_trav_stack[sp].depth = cur.depth + 1u;
                dcomp_copy_f32(g_trav_stack[sp].world_m, world_m, 16u);
                g_trav_stack[sp].opacity = eff_opacity;
                g_trav_stack[sp].visible = eff_visible;
                g_trav_stack[sp].has_clip = eff_has_clip;
                g_trav_stack[sp].interp_mode = eff_interp;
                g_trav_stack[sp].border_mode = eff_border;
                g_trav_stack[sp].composite_mode = eff_comp;
                g_trav_stack[sp].opacity_mode = eff_opmode;
                dcomp_copy_f32(g_trav_stack[sp].clip_world, eff_clip, 4u);
                sp++;
            }
        }
    }

    return dev->composed_count;
}

WASM_EXPORT UINT32 dcomp_get_composed_node_count(UINT32 dev_h) {
    DCompDevice *dev = get_device(dev_h);
    return dev ? dev->composed_count : 0u;
}

WASM_EXPORT UINT32 dcomp_get_composed_node_visual(UINT32 dev_h, UINT32 index) {
    DCompDevice *dev = get_device(dev_h);
    if (!dev || index >= dev->composed_count) return 0u;
    return dev->composed[index].visual_handle;
}

WASM_EXPORT UINT32 dcomp_get_composed_node_depth(UINT32 dev_h, UINT32 index) {
    DCompDevice *dev = get_device(dev_h);
    if (!dev || index >= dev->composed_count) return 0u;
    return dev->composed[index].depth;
}

WASM_EXPORT UINT32 dcomp_get_composed_node_flags(UINT32 dev_h, UINT32 index) {
    DCompDevice *dev = get_device(dev_h);
    if (!dev || index >= dev->composed_count) return 0u;
    return dev->composed[index].flags;
}

WASM_EXPORT float dcomp_get_composed_node_effective_opacity(UINT32 dev_h, UINT32 index) {
    DCompDevice *dev = get_device(dev_h);
    if (!dev || index >= dev->composed_count) return 0.0f;
    return dev->composed[index].effective_opacity;
}

WASM_EXPORT HRESULT dcomp_get_composed_node_matrix_4x4(UINT32 dev_h, UINT32 index,
                                                       float *out_16) {
    DCompDevice *dev = get_device(dev_h);
    if (!dev) return E_HANDLE;
    if (!out_16) return E_POINTER;
    if (index >= dev->composed_count) return E_INVALIDARG;
    dcomp_copy_f32(out_16, dev->composed[index].world_matrix, 16u);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_get_composed_node_bounds(UINT32 dev_h, UINT32 index,
                                                   float *out_world_4,
                                                   float *out_clipped_4) {
    DCompDevice *dev = get_device(dev_h);
    if (!dev) return E_HANDLE;
    if (index >= dev->composed_count) return E_INVALIDARG;
    if (out_world_4) dcomp_copy_f32(out_world_4, dev->composed[index].world_bounds, 4u);
    if (out_clipped_4) dcomp_copy_f32(out_clipped_4, dev->composed[index].clipped_bounds, 4u);
    return S_OK;
}

WASM_EXPORT HRESULT dcomp_get_composed_node_effective_modes(UINT32 dev_h, UINT32 index,
                                                            UINT32 *out_4) {
    DCompDevice *dev = get_device(dev_h);
    if (!dev) return E_HANDLE;
    if (!out_4) return E_POINTER;
    if (index >= dev->composed_count) return E_INVALIDARG;
    out_4[0] = dev->composed[index].interp_mode;
    out_4[1] = dev->composed[index].border_mode;
    out_4[2] = dev->composed[index].composite_mode;
    out_4[3] = dev->composed[index].opacity_mode;
    return S_OK;
}

WASM_EXPORT UINT32 dcomp_hit_test_target(UINT32 target_h, float x, float y,
                                         BYTE use_committed) {
    DCompTarget *t = get_target(target_h);
    DCompDevice *dev;
    UINT32 count;
    INT32 i;
    if (!t) return 0u;
    dev = get_device(t->device_handle);
    if (!dev) return 0u;
    count = dcomp_target_compose_traversal(target_h, use_committed);
    for (i = (INT32)count - 1; i >= 0; i--) {
        const DCompComposedNode *node = &dev->composed[i];
        float lx, ly;
        if (!(node->flags & COMPOSED_FLAG_VISIBLE)) continue;
        if (!(node->flags & COMPOSED_FLAG_HAS_CONTENT)) continue;
        if (node->flags & COMPOSED_FLAG_CLIPPED_OUT) continue;
        if (node->effective_opacity <= 0.0f) continue;
        if (node->flags & COMPOSED_FLAG_HAS_CLIP) {
            if (x < node->clipped_bounds[0] || x >= node->clipped_bounds[2] ||
                y < node->clipped_bounds[1] || y >= node->clipped_bounds[3]) {
                continue;
            }
        }
        if (mat4_invert_point_2d(node->world_matrix, x, y, &lx, &ly)) {
            if (lx >= node->local_bounds[0] && lx < node->local_bounds[2] &&
                ly >= node->local_bounds[1] && ly < node->local_bounds[3]) {
                return node->visual_handle;
            }
        }
    }
    return 0u;
}
